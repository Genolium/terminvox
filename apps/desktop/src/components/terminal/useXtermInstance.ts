import { useCallback, useEffect, useRef, useState, type MutableRefObject, type RefObject } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon, type ISearchOptions } from "@xterm/addon-search";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { WebglAddon } from "@xterm/addon-webgl";
import { TerminalSyntaxHighlighter, type TerminalTheme } from "@terminvox/core";
import {
  backend,
  clearSessionScrollback,
  getSessionBuffer,
  subscribeSessionData,
  useTerminvoxStore,
  type LiveSession,
} from "../../store/useTerminvoxStore";
import { applyTouchModifiers } from "../TouchTerminalBar";
import type { SuggestionController } from "./CommandSuggestionContainer";
import {
  getSearchDecorations,
  isDangerousPaste,
  mapThemeToXterm,
  type SearchMatchState,
} from "./xtermHelpers";

export interface UseXtermInstanceOptions {
  sessionId: string;
  sessionStatus: LiveSession["status"];
  isVisible: boolean;
  isZoomed: boolean;
  theme: TerminalTheme;
  terminalFontSize: number;
  cursorBlink: boolean;
  terminalSyntaxHighlight: boolean;
  containerRef: RefObject<HTMLDivElement | null>;
  termRef: MutableRefObject<Terminal | null>;
  suggestionCtrlRef: RefObject<SuggestionController | null>;
  sendTerminalInput: (sessionId: string, data: string) => void;
  onDangerousPaste: (text: string) => void;
  onRecordOutput: (batch: string) => void;
  onRecordResize: (cols: number, rows: number) => void;
  onResetCast: () => void;
}

export function useXtermInstance({
  sessionId,
  sessionStatus,
  isVisible,
  isZoomed,
  theme,
  terminalFontSize,
  cursorBlink,
  terminalSyntaxHighlight,
  containerRef,
  termRef,
  suggestionCtrlRef,
  sendTerminalInput,
  onDangerousPaste,
  onRecordOutput,
  onRecordResize,
  onResetCast,
}: UseXtermInstanceOptions) {
  const fitRef = useRef<FitAddon | null>(null);
  const searchRef = useRef<SearchAddon | null>(null);
  const highlighterRef = useRef<TerminalSyntaxHighlighter | null>(null);
  const appliedSyntaxRef = useRef<boolean | null>(null);
  const lastSentSizeRef = useRef<{ cols: number; rows: number } | null>(null);
  const optionsMountedRef = useRef(false);

  const isVisibleRef = useRef(isVisible);
  isVisibleRef.current = isVisible;
  const themeRef = useRef(theme);
  themeRef.current = theme;
  const fontSizeRef = useRef(terminalFontSize);
  fontSizeRef.current = terminalFontSize;
  const cursorBlinkRef = useRef(cursorBlink);
  cursorBlinkRef.current = cursorBlink;
  const sendTerminalInputRef = useRef(sendTerminalInput);
  sendTerminalInputRef.current = sendTerminalInput;
  const onDangerousPasteRef = useRef(onDangerousPaste);
  onDangerousPasteRef.current = onDangerousPaste;
  const onRecordOutputRef = useRef(onRecordOutput);
  onRecordOutputRef.current = onRecordOutput;
  const onRecordResizeRef = useRef(onRecordResize);
  onRecordResizeRef.current = onRecordResize;
  const onResetCastRef = useRef(onResetCast);
  onResetCastRef.current = onResetCast;

  const [searchMatch, setSearchMatch] = useState<SearchMatchState | null>(null);

  const runPasteWithSafety = useCallback(
    (text: string) => {
      if (!text) return;
      if (isDangerousPaste(text)) {
        onDangerousPasteRef.current(text);
        return;
      }
      if (termRef.current) {
        termRef.current.paste(text);
      } else {
        sendTerminalInputRef.current(sessionId, text);
      }
    },
    [sessionId, termRef]
  );

  const handleClipboardPaste = useCallback(async () => {
    try {
      const text = await navigator.clipboard?.readText();
      if (text) runPasteWithSafety(text);
    } catch {
      // Clipboard read permission denied in headless/unfocused context
    }
  }, [runPasteWithSafety]);

  const handleClipboardPasteRef = useRef(handleClipboardPaste);
  handleClipboardPasteRef.current = handleClipboardPaste;

  // Mount & manage xterm instance for session lifecycle (depends strictly on [sessionId])
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const term = new Terminal({
      cursorBlink: cursorBlinkRef.current,
      fontFamily: '"Geist Mono", "Cascadia Mono", monospace',
      fontSize: fontSizeRef.current,
      lineHeight: 1.5,
      scrollback: 20000,
      overviewRulerWidth: 8,
      allowProposedApi: true,
      theme: mapThemeToXterm(themeRef.current),
    });

    const fit = new FitAddon();
    const search = new SearchAddon();
    const links = new WebLinksAddon((_event, uri) => {
      try {
        const parsed = new URL(uri);
        if (parsed.protocol === "http:" || parsed.protocol === "https:") {
          window.open(parsed.toString(), "_blank", "noopener,noreferrer");
        }
      } catch {
        // Ignore malformed or unsafe URIs
      }
    });
    term.loadAddon(fit);
    term.loadAddon(search);
    term.loadAddon(links);
    term.open(el);

    fit.fit();
    termRef.current = term;
    fitRef.current = fit;
    searchRef.current = search;

    const initialSyntax = useTerminvoxStore.getState().terminalSyntaxHighlight;
    const highlighter = new TerminalSyntaxHighlighter({ enabled: initialSyntax });
    highlighterRef.current = highlighter;
    appliedSyntaxRef.current = initialSyntax;

    const existingOutput = getSessionBuffer(sessionId);
    if (existingOutput) {
      term.write(highlighter.processChunk(existingOutput, false));
    }

    const searchResultsSub = search.onDidChangeResults((res) => {
      setSearchMatch(res);
    });

    const selectionSub = term.onSelectionChange(() => {
      if (!useTerminvoxStore.getState().copyOnSelect) return;
      const sel = term.getSelection();
      if (sel) {
        void navigator.clipboard?.writeText(sel).catch(() => {});
      }
    });

    const onDomPaste = (e: ClipboardEvent) => {
      const text = e.clipboardData?.getData("text") || "";
      if (isDangerousPaste(text)) {
        e.preventDefault();
        e.stopPropagation();
        onDangerousPasteRef.current(text);
      }
    };

    const onContextMenu = (e: MouseEvent) => {
      if (!useTerminvoxStore.getState().rightClickPaste) return;
      if (term.hasSelection()) return;
      e.preventDefault();
      void handleClipboardPasteRef.current();
    };

    el.addEventListener("paste", onDomPaste, true);
    el.addEventListener("contextmenu", onContextMenu);

    term.attachCustomKeyEventHandler((ev) => {
      if (ev.type !== "keydown") return true;

      if ((ev.ctrlKey || ev.metaKey) && ev.shiftKey && !ev.altKey) {
        const lower = ev.key.toLowerCase();
        if ((ev.code === "KeyC" || lower === "c") && term.hasSelection()) {
          ev.preventDefault();
          void navigator.clipboard?.writeText(term.getSelection()).catch(() => {});
          return false;
        }
        if (ev.code === "KeyV" || lower === "v") {
          ev.preventDefault();
          void handleClipboardPasteRef.current();
          return false;
        }
        if (
          ev.code === "KeyD" ||
          ev.code === "KeyE" ||
          ev.code === "KeyR" ||
          ev.code === "KeyW" ||
          ev.code === "KeyS" ||
          lower === "d" ||
          lower === "e" ||
          lower === "r" ||
          lower === "w" ||
          lower === "s" ||
          ev.key === "Enter"
        ) {
          return false;
        }
      }

      if ((ev.ctrlKey || ev.metaKey) && !ev.altKey && !ev.shiftKey) {
        const lower = ev.key.toLowerCase();
        if (
          ev.code === "KeyF" ||
          ev.code === "KeyI" ||
          ev.code === "Equal" ||
          ev.code === "Minus" ||
          ev.code === "Digit0" ||
          ev.code === "NumpadAdd" ||
          ev.code === "NumpadSubtract" ||
          ev.code === "Numpad0" ||
          lower === "f" ||
          lower === "i" ||
          ev.key === "=" ||
          ev.key === "+" ||
          ev.key === "-" ||
          ev.key === "0"
        ) {
          return false;
        }
      }

      return suggestionCtrlRef.current?.handleCustomKey(ev) ?? true;
    });

    const syncPtySize = (cols: number, rows: number) => {
      if (!isVisibleRef.current) return;
      const prev = lastSentSizeRef.current;
      if (prev && prev.cols === cols && prev.rows === rows) return;
      lastSentSizeRef.current = { cols, rows };
      backend.resizeTerminal(sessionId, cols, rows);
      onRecordResizeRef.current(cols, rows);
    };

    const dataSub = term.onData((rawData) => {
      const data = applyTouchModifiers(sessionId, rawData);
      sendTerminalInputRef.current(sessionId, data);
      suggestionCtrlRef.current?.handleInputData(data, term);
    });

    const bufferSub = term.buffer.onBufferChange((buf) => {
      suggestionCtrlRef.current?.handleBufferChange(buf.type === "alternate");
    });

    const cursorSub = term.onCursorMove(() => {
      suggestionCtrlRef.current?.scheduleAnchor();
    });

    let pendingRaw = "";
    let writeRaf: number | null = null;
    const flushPending = () => {
      writeRaf = null;
      if (!pendingRaw) return;
      const batch = pendingRaw;
      pendingRaw = "";
      const isAlt = term.buffer.active.type === "alternate";
      let output: string;
      if (batch.length > 32_768) {
        highlighter.reset();
        output = batch;
      } else {
        output = highlighter.processChunk(batch, isAlt);
      }
      term.write(output);
      onRecordOutputRef.current(batch);
    };

    const unsubStream = subscribeSessionData(sessionId, (chunk) => {
      pendingRaw += chunk;
      if (pendingRaw.length >= 65_536) {
        if (writeRaf !== null) {
          cancelAnimationFrame(writeRaf);
          writeRaf = null;
        }
        flushPending();
        return;
      }
      if (writeRaf === null) {
        writeRaf = requestAnimationFrame(flushPending);
      }
    });

    let resizeRaf: number | null = null;
    const resizeObs = new ResizeObserver(() => {
      if (!isVisibleRef.current || el.clientWidth === 0 || el.clientHeight === 0) return;
      if (resizeRaf !== null) return;
      resizeRaf = requestAnimationFrame(() => {
        resizeRaf = null;
        if (!isVisibleRef.current || el.clientWidth === 0 || el.clientHeight === 0) return;
        try {
          fit.fit();
          syncPtySize(term.cols, term.rows);
          suggestionCtrlRef.current?.scheduleAnchor();
        } catch {
          // Ignore transient layout ticks
        }
      });
    });
    resizeObs.observe(el);

    return () => {
      if (resizeRaf !== null) cancelAnimationFrame(resizeRaf);
      if (writeRaf !== null) cancelAnimationFrame(writeRaf);
      el.removeEventListener("paste", onDomPaste, true);
      el.removeEventListener("contextmenu", onContextMenu);
      resizeObs.disconnect();
      unsubStream();
      cursorSub.dispose();
      bufferSub.dispose();
      dataSub.dispose();
      selectionSub.dispose();
      searchResultsSub.dispose();
      highlighter.reset();
      highlighterRef.current = null;
      appliedSyntaxRef.current = null;
      lastSentSizeRef.current = null;
      optionsMountedRef.current = false;
      termRef.current = null;
      fitRef.current = null;
      searchRef.current = null;
      onResetCastRef.current();
      term.dispose();
    };
  }, [sessionId]);

  // Attach WebGL renderer ONLY while the pane is actively visible to avoid exhausting GPU contexts across tabs
  useEffect(() => {
    const term = termRef.current;
    if (!isVisible || !term) return;
    let addon: WebglAddon | null = null;
    let disposed = false;
    try {
      addon = new WebglAddon();
      addon.onContextLoss(() => {
        if (!disposed) {
          addon?.dispose();
          addon = null;
        }
      });
      term.loadAddon(addon);
    } catch {
      addon?.dispose();
      addon = null;
    }
    return () => {
      disposed = true;
      addon?.dispose();
      addon = null;
    };
  }, [isVisible, sessionId]);

  // Live syntax-highlighting toggle without losing session or scrollback
  useEffect(() => {
    const highlighter = highlighterRef.current;
    const term = termRef.current;
    if (!highlighter || !term) return;
    if (appliedSyntaxRef.current === terminalSyntaxHighlight) return;
    appliedSyntaxRef.current = terminalSyntaxHighlight;
    highlighter.setEnabled(terminalSyntaxHighlight);
    if (term.buffer.active.type !== "alternate") {
      term.reset();
      highlighter.reset();
      const existingOutput = getSessionBuffer(sessionId);
      if (existingOutput) {
        term.write(highlighter.processChunk(existingOutput, false));
      }
    }
  }, [terminalSyntaxHighlight, sessionId]);

  // Refit & sync PTY geometry when tab becomes visible
  useEffect(() => {
    if (!isVisible || !fitRef.current || !termRef.current || !containerRef.current) return;
    const raf = requestAnimationFrame(() => {
      const el = containerRef.current;
      if (!el || el.clientWidth === 0 || el.clientHeight === 0) return;
      try {
        fitRef.current?.fit();
        const t = termRef.current;
        if (t) {
          const prev = lastSentSizeRef.current;
          if (!prev || prev.cols !== t.cols || prev.rows !== t.rows) {
            lastSentSizeRef.current = { cols: t.cols, rows: t.rows };
            backend.resizeTerminal(sessionId, t.cols, t.rows);
          }
        }
      } catch {
        // Ignore transient layout tick
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [isVisible, isZoomed, sessionId]);

  // Live theme / font / cursor updates without resetting buffer + PTY geometry sync
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    if (!optionsMountedRef.current) {
      optionsMountedRef.current = true;
      return;
    }
    term.options.fontSize = terminalFontSize;
    term.options.cursorBlink = cursorBlink;
    term.options.theme = mapThemeToXterm(theme);
    if (!isVisibleRef.current) return;
    try {
      fitRef.current?.fit();
      const prev = lastSentSizeRef.current;
      if (!prev || prev.cols !== term.cols || prev.rows !== term.rows) {
        lastSentSizeRef.current = { cols: term.cols, rows: term.rows };
        backend.resizeTerminal(sessionId, term.cols, term.rows);
      }
    } catch {
      // Ignore unmounted/zero-size container
    }
  }, [theme, terminalFontSize, cursorBlink, sessionId]);

  // Force PTY geometry sync as soon as SSH session transitions to connected
  useEffect(() => {
    if (sessionStatus !== "connected" || !isVisible || !fitRef.current || !termRef.current) return;
    const raf = requestAnimationFrame(() => {
      const el = containerRef.current;
      const t = termRef.current;
      if (!el || !t || el.clientWidth === 0 || el.clientHeight === 0) return;
      try {
        lastSentSizeRef.current = null;
        fitRef.current?.fit();
        lastSentSizeRef.current = { cols: t.cols, rows: t.rows };
        backend.resizeTerminal(sessionId, t.cols, t.rows);
      } catch {
        // Ignore transient layout tick
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [sessionStatus, sessionId, isVisible]);

  const executeSearch = useCallback(
    (termText: string, direction: "next" | "prev", opts: { caseSensitive: boolean; regex: boolean }) => {
      const addon = searchRef.current;
      if (!addon) return;
      if (!termText) {
        addon.clearDecorations();
        setSearchMatch(null);
        return;
      }
      const searchOpts: ISearchOptions = {
        caseSensitive: opts.caseSensitive,
        regex: opts.regex,
        decorations: getSearchDecorations(themeRef.current),
      };
      try {
        if (direction === "prev") {
          addon.findPrevious(termText, searchOpts);
        } else {
          addon.findNext(termText, searchOpts);
        }
      } catch {
        // Invalid regex while user is typing (e.g. trailing '[')
        setSearchMatch({ resultIndex: -1, resultCount: 0 });
      }
    },
    []
  );

  const clearSearch = useCallback(() => {
    searchRef.current?.clearDecorations();
    setSearchMatch(null);
  }, []);

  const clearTerminal = useCallback(() => {
    clearSessionScrollback(sessionId);
    termRef.current?.clear();
    highlighterRef.current?.reset();
    termRef.current?.focus();
  }, [sessionId, termRef]);

  return { searchMatch, executeSearch, clearSearch, runPasteWithSafety, clearTerminal };
}
