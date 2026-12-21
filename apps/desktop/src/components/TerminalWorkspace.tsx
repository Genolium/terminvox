import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import "@xterm/xterm/css/xterm.css";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon, type ISearchOptions } from "@xterm/addon-search";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { WebglAddon } from "@xterm/addon-webgl";
import { Button, Checkbox, Select } from "glisse";
import { TERMINVOX_THEMES, TerminalSyntaxHighlighter, getThemeById } from "@terminvox/core";
import { isTauriEnvironment, type VoxPulseMetrics } from "@terminvox/transport";
import { useIsMobile } from "../hooks/useIsMobile";
import {
  backend,
  clearSessionScrollback,
  collectLeafPanes,
  getSessionBuffer,
  subscribeSessionData,
  useTerminvoxStore,
  type LiveSession,
} from "../store/useTerminvoxStore";
import { downloadTextFile } from "../utils/downloadBlob";
import { TouchTerminalBar, applyTouchModifiers } from "./TouchTerminalBar";
import { CommandSuggestionContainer, type SuggestionController } from "./terminal/CommandSuggestionContainer";
import { SplitTreeRenderer } from "./terminal/SplitTreeRenderer";
import {
  DangerousPasteDialog,
  InlineSnippetPicker,
  InteractiveAuthOverlay,
  MitmVerificationDialog,
  ShareSessionModal,
  TerminalSearchBar,
  VoxAiDrawer,
  VoxPulsePanel,
} from "./terminal/TerminalOverlays";
import { TerminalPaneToolbar } from "./terminal/TerminalPaneToolbar";

const CastReplayModal = lazy(() =>
  import("./terminal/CastReplayModal").then((m) => ({ default: m.CastReplayModal }))
);
import {
  extractTerminalTail,
  getSearchDecorations,
  isDangerousPaste,
  mapThemeToXterm,
  stripAnsi,
  type AiSuggestionResult,
  type SearchMatchState,
} from "./terminal/xtermHelpers";

const TerminalPane = memo(function TerminalPane({
  tabId,
  paneId,
  activePaneId,
  session,
  isVisible,
  isZoomed,
  onToggleZoom,
}: {
  tabId: string;
  paneId: string;
  activePaneId: string;
  session: LiveSession;
  isVisible: boolean;
  isZoomed: boolean;
  onToggleZoom: (tabId: string, paneId: string) => void;
}) {
  const paneRef = useRef<HTMLElement | null>(null);
  const searchBoxRef = useRef<HTMLDivElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const searchRef = useRef<SearchAddon | null>(null);
  const highlighterRef = useRef<TerminalSyntaxHighlighter | null>(null);
  const appliedSyntaxRef = useRef<boolean | null>(null);
  const suggestionCtrlRef = useRef<SuggestionController | null>(null);
  const lastSentSizeRef = useRef<{ cols: number; rows: number } | null>(null);
  const optionsMountedRef = useRef(false);
  const isVisibleRef = useRef(isVisible);
  isVisibleRef.current = isVisible;

  const setActivePane = useTerminvoxStore((s) => s.setActivePane);
  const sendTerminalInput = useTerminvoxStore((s) => s.sendTerminalInput);
  const splitPane = useTerminvoxStore((s) => s.splitPane);
  const closePane = useTerminvoxStore((s) => s.closePane);
  const reconnectSession = useTerminvoxStore((s) => s.reconnectSession);
  const duplicateSession = useTerminvoxStore((s) => s.duplicateSession);
  const submitPendingCredentials = useTerminvoxStore((s) => s.submitPendingCredentials);
  const openHostModal = useTerminvoxStore((s) => s.openHostModal);
  const openLocationInSftp = useTerminvoxStore((s) => s.openLocationInSftp);
  const toggleBroadcast = useTerminvoxStore((s) => s.toggleBroadcast);
  const isInBroadcast = useTerminvoxStore((s) => s.broadcastEnabled && s.broadcastSessionIds.includes(session.id));
  const broadcastCount = useTerminvoxStore((s) => (s.broadcastEnabled ? s.broadcastSessionIds.length : 0));
  const setSessionTheme = useTerminvoxStore((s) => s.setSessionTheme);
  const customThemes = useTerminvoxStore((s) => s.snapshot.customThemes);
  const keys = useTerminvoxStore((s) => s.snapshot.keys);
  const snippets = useTerminvoxStore((s) => s.snapshot.snippets);
  const openHostSession = useTerminvoxStore((s) => s.openHostSession);
  const voxAiConfig = useTerminvoxStore((s) => s.voxAiConfig);
  const terminalFontSize = useTerminvoxStore((s) => s.terminalFontSize);
  const setTerminalFontSize = useTerminvoxStore((s) => s.setTerminalFontSize);
  const cursorBlink = useTerminvoxStore((s) => s.cursorBlink);
  const terminalSyntaxHighlight = useTerminvoxStore((s) => s.terminalSyntaxHighlight);
  const setTerminalSyntaxHighlight = useTerminvoxStore((s) => s.setTerminalSyntaxHighlight);
  const touchBarForced = useTerminvoxStore((s) => s.touchBarForced);
  const setTouchBarForced = useTerminvoxStore((s) => s.setTouchBarForced);

  const [searchOpen, setSearchOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");
  const [searchCaseSensitive, setSearchCaseSensitive] = useState(false);
  const [searchRegex, setSearchRegex] = useState(false);
  const [searchMatch, setSearchMatch] = useState<SearchMatchState | null>(null);

  const [aiOpen, setAiOpen] = useState(false);
  const [aiPrompt, setAiPrompt] = useState("");
  const [aiResult, setAiResult] = useState<AiSuggestionResult | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiBusy, setAiBusy] = useState(false);

  const [historyOpen, setHistoryOpen] = useState(false);

  const [pulseOpen, setPulseOpen] = useState(false);
  const [pulseData, setPulseData] = useState<VoxPulseMetrics | null>(null);
  const [pulseError, setPulseError] = useState<string | null>(null);

  const [shareOpen, setShareOpen] = useState(false);
  const [shareLink, setShareLink] = useState<string | null>(null);
  const [shareError, setShareError] = useState<string | null>(null);

  const [promptPassword, setPromptPassword] = useState("");
  const [promptKeyId, setPromptKeyId] = useState("");
  const [saveCredentials, setSaveCredentials] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);

  const [dangerousPaste, setDangerousPaste] = useState<string | null>(null);
  const [snippetPickerOpen, setSnippetPickerOpen] = useState(false);
  const [replayOpen, setReplayOpen] = useState(false);
  const [lastCastText, setLastCastText] = useState<string | null>(null);
  const [autoReconnectLeft, setAutoReconnectLeft] = useState<number | null>(null);
  const aiReqSeqRef = useRef(0);
  const mountedRef = useRef(true);

  const [recording, setRecording] = useState(false);
  const castStartRef = useRef<number>(0);
  const castEventsRef = useRef<Array<[number, "o" | "r", string]>>([]);
  const castBytesRef = useRef(0);
  const recordingRef = useRef(false);
  const toggleRecordingRef = useRef<() => void>(() => {});

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Clear stale share room URL when session changes / reconnects
  useEffect(() => {
    setShareLink(null);
    setShareError(null);
    setAutoReconnectLeft(null);
  }, [session.id]);

  const isMobileViewport = useIsMobile(860);
  const theme = useMemo(() => getThemeById(session.themeId, customThemes), [session.themeId, customThemes]);
  const themeRef = useRef(theme);
  themeRef.current = theme;

  const themeItems = useMemo(
    () => [...TERMINVOX_THEMES, ...customThemes].map((t) => ({ value: t.id, label: t.name })),
    [customThemes]
  );
  const isFocused = activePaneId === paneId;
  const wasFocusedRef = useRef(isFocused);

  // Move xterm keyboard focus when switching split panes via Alt+[ / Alt+] or programmatic selection
  useEffect(() => {
    const transitioned = isFocused && !wasFocusedRef.current;
    wasFocusedRef.current = isFocused;
    if (
      transitioned &&
      isVisible &&
      !searchOpen &&
      !aiOpen &&
      !historyOpen &&
      !snippetPickerOpen &&
      !replayOpen &&
      !shareOpen
    ) {
      termRef.current?.focus();
    }
  }, [isFocused, isVisible, searchOpen, aiOpen, historyOpen, snippetPickerOpen, replayOpen, shareOpen]);

  const runPasteWithSafety = useCallback(
    (text: string) => {
      if (!text) return;
      if (isDangerousPaste(text)) {
        setDangerousPaste(text);
        return;
      }
      if (termRef.current) {
        termRef.current.paste(text);
      } else {
        sendTerminalInput(session.id, text);
      }
    },
    [sendTerminalInput, session.id]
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

  // Mount & manage xterm instance for session lifecycle
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const term = new Terminal({
      cursorBlink,
      fontFamily: '"Geist Mono", "Cascadia Mono", monospace',
      fontSize: terminalFontSize,
      lineHeight: 1.5,
      scrollback: 20000,
      overviewRulerWidth: 8,
      allowProposedApi: true,
      theme: mapThemeToXterm(theme),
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

    const existingOutput = getSessionBuffer(session.id);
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
        setDangerousPaste(text);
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
      backend.resizeTerminal(session.id, cols, rows);
      if (recordingRef.current) {
        const dt = (performance.now() - castStartRef.current) / 1000;
        castEventsRef.current.push([Number(dt.toFixed(4)), "r", `${cols}x${rows}`]);
      }
    };

    const dataSub = term.onData((rawData) => {
      const data = applyTouchModifiers(session.id, rawData);
      sendTerminalInput(session.id, data);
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
      if (recordingRef.current) {
        const dt = (performance.now() - castStartRef.current) / 1000;
        castEventsRef.current.push([Number(dt.toFixed(4)), "o", batch]);
        castBytesRef.current += batch.length;
        if (castEventsRef.current.length >= 100_000 || castBytesRef.current >= 25 * 1024 * 1024) {
          toggleRecordingRef.current();
        }
      }
    };

    const unsubStream = subscribeSessionData(session.id, (chunk) => {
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
      castEventsRef.current = [];
      term.dispose();
    };
  }, [session.id]);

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
  }, [isVisible, session.id]);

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
      const existingOutput = getSessionBuffer(session.id);
      if (existingOutput) {
        term.write(highlighter.processChunk(existingOutput, false));
      }
    }
  }, [terminalSyntaxHighlight, session.id]);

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
            backend.resizeTerminal(session.id, t.cols, t.rows);
          }
        }
      } catch {
        // Ignore transient layout tick
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [isVisible, isZoomed, session.id]);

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
        backend.resizeTerminal(session.id, term.cols, term.rows);
      }
    } catch {
      // Ignore unmounted/zero-size container
    }
  }, [theme, terminalFontSize, cursorBlink, session.id]);

  // Search helper executing findNext / findPrevious safely with decorations
  const executeSearch = useCallback(
    (termText: string, direction: "next" | "prev", opts?: { caseSensitive?: boolean; regex?: boolean }) => {
      const addon = searchRef.current;
      if (!addon) return;
      if (!termText) {
        addon.clearDecorations();
        setSearchMatch(null);
        return;
      }
      const searchOpts: ISearchOptions = {
        caseSensitive: opts?.caseSensitive ?? searchCaseSensitive,
        regex: opts?.regex ?? searchRegex,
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
    [searchCaseSensitive, searchRegex]
  );

  // Force PTY geometry sync as soon as SSH session transitions to connected
  useEffect(() => {
    if (session.status !== "connected" || !isVisible || !fitRef.current || !termRef.current) return;
    const raf = requestAnimationFrame(() => {
      const el = containerRef.current;
      const t = termRef.current;
      if (!el || !t || el.clientWidth === 0 || el.clientHeight === 0) return;
      try {
        lastSentSizeRef.current = null;
        fitRef.current?.fit();
        lastSentSizeRef.current = { cols: t.cols, rows: t.rows };
        backend.resizeTerminal(session.id, t.cols, t.rows);
      } catch {
        // Ignore transient layout tick
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [session.status, session.id, isVisible]);

  // Countdown timer for optional smart auto-reconnect
  useEffect(() => {
    if (autoReconnectLeft === null) return;
    if (autoReconnectLeft <= 0) {
      setAutoReconnectLeft(null);
      void reconnectSession(paneId);
      return;
    }
    const timer = window.setTimeout(() => {
      setAutoReconnectLeft((prev) => (prev === null ? null : prev - 1));
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [autoReconnectLeft, paneId, reconnectSession]);

  // Focused pane keyboard shortcuts (physical e.code supports Russian/non-Latin layouts)
  useEffect(() => {
    if (!isFocused || !isVisible) return;
    const onKey = (e: KeyboardEvent) => {
      const st = useTerminvoxStore.getState();
      if (
        st.paletteOpen ||
        st.shortcutsOpen ||
        st.hostModalOpen ||
        st.settingsOpen ||
        shareOpen ||
        replayOpen ||
        Boolean(dangerousPaste) ||
        Boolean(session.pendingMitmCheck) ||
        session.status === "awaiting-credentials"
      ) {
        return;
      }
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const lower = e.key.toLowerCase();

      if (e.shiftKey) {
        if (e.key === "Enter" || e.code === "Enter") {
          e.preventDefault();
          onToggleZoom(tabId, paneId);
        } else if (e.code === "KeyD" || lower === "d") {
          e.preventDefault();
          void splitPane(paneId, "vertical");
        } else if (e.code === "KeyE" || lower === "e") {
          e.preventDefault();
          void splitPane(paneId, "horizontal");
        } else if (e.code === "KeyR" || lower === "r") {
          e.preventDefault();
          void reconnectSession(paneId);
        } else if (e.code === "KeyW" || lower === "w") {
          e.preventDefault();
          void closePane(paneId);
        } else if (e.code === "KeyS" || lower === "s") {
          e.preventDefault();
          setSnippetPickerOpen((v) => !v);
        }
        return;
      }

      if (e.code === "KeyF" || lower === "f") {
        e.preventDefault();
        setSearchOpen((v) => {
          if (v) {
            searchRef.current?.clearDecorations();
            setSearchMatch(null);
            termRef.current?.focus();
          }
          return !v;
        });
      } else if (e.code === "KeyI" || lower === "i") {
        e.preventDefault();
        setAiOpen((v) => !v);
      } else if (e.code === "Equal" || e.code === "NumpadAdd" || e.key === "=" || e.key === "+") {
        e.preventDefault();
        setTerminalFontSize(useTerminvoxStore.getState().terminalFontSize + 1);
      } else if (e.code === "Minus" || e.code === "NumpadSubtract" || e.key === "-") {
        e.preventDefault();
        setTerminalFontSize(useTerminvoxStore.getState().terminalFontSize - 1);
      } else if (e.code === "Digit0" || e.code === "Numpad0" || e.key === "0") {
        e.preventDefault();
        setTerminalFontSize(14);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    closePane,
    dangerousPaste,
    isFocused,
    isVisible,
    onToggleZoom,
    paneId,
    reconnectSession,
    replayOpen,
    session.pendingMitmCheck,
    session.status,
    setTerminalFontSize,
    shareOpen,
    splitPane,
    tabId,
  ]);

  useEffect(() => {
    if (!searchOpen) return;
    const raf = requestAnimationFrame(() => {
      searchBoxRef.current?.querySelector("input")?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [searchOpen]);

  const loadPulse = useCallback(async () => {
    if (session.kind !== "ssh") {
      setPulseError("VoxPulse доступен для активных SSH-сессий");
      return;
    }
    setPulseError(null);
    try {
      const m = await backend.fetchVoxPulse(session.id);
      setPulseData(m);
    } catch (err) {
      setPulseError(err instanceof Error ? err.message : String(err));
    }
  }, [session.id, session.kind]);

  // Fetch immediately and poll sequentially every 5s while VoxPulse is open (prevents overlap & stale unmount sets)
  useEffect(() => {
    if (!pulseOpen || !isVisible) return;
    let cancelled = false;
    let timer: number | undefined;

    const pollLoop = async () => {
      if (cancelled) return;
      if (session.kind !== "ssh") {
        setPulseError("VoxPulse доступен для активных SSH-сессий");
        return;
      }
      setPulseError(null);
      try {
        const m = await backend.fetchVoxPulse(session.id);
        if (!cancelled) setPulseData(m);
      } catch (err) {
        if (!cancelled) setPulseError(err instanceof Error ? err.message : String(err));
      } finally {
        if (!cancelled) {
          timer = window.setTimeout(() => void pollLoop(), 5000);
        }
      }
    };

    void pollLoop();
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [pulseOpen, isVisible, session.id, session.kind]);

  const toggleRecording = useCallback(() => {
    if (!recordingRef.current) {
      recordingRef.current = true;
      castStartRef.current = performance.now();
      castEventsRef.current = [];
      castBytesRef.current = 0;
      setRecording(true);
    } else {
      recordingRef.current = false;
      setRecording(false);
      const cols = termRef.current?.cols ?? 120;
      const rows = termRef.current?.rows ?? 34;
      const header = JSON.stringify({
        version: 2,
        width: cols,
        height: rows,
        timestamp: Math.floor(Date.now() / 1000),
        title: session.title,
      });
      const lines = [header, ...castEventsRef.current.map((ev) => JSON.stringify(ev))].join("\n");
      castEventsRef.current = [];
      castBytesRef.current = 0;
      setLastCastText(lines);
      downloadTextFile(`${session.title.replace(/[^a-zA-Z0-9_-]/g, "_")}.cast`, lines, "application/x-asciicast");
    }
  }, [session.title]);
  toggleRecordingRef.current = toggleRecording;

  const runAiRequest = async (promptText: string) => {
    if (!promptText.trim()) return;
    const reqId = (aiReqSeqRef.current += 1);
    setAiBusy(true);
    setAiError(null);
    try {
      const tail = extractTerminalTail(termRef.current, 35);
      const res = await backend.askVoxAi({
        provider: voxAiConfig.provider,
        apiKey: voxAiConfig.apiKey || undefined,
        endpoint: voxAiConfig.endpoint || undefined,
        model: voxAiConfig.model || undefined,
        prompt: promptText,
        osHint: session.osHint,
        terminalTail: tail || undefined,
      });
      if (mountedRef.current && reqId === aiReqSeqRef.current) {
        setAiResult(res);
      }
    } catch (err) {
      if (mountedRef.current && reqId === aiReqSeqRef.current) {
        setAiError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (mountedRef.current && reqId === aiReqSeqRef.current) {
        setAiBusy(false);
      }
    }
  };

  const handleCreateShare = async (mode: "read-only" | "read-write") => {
    setShareError(null);
    try {
      const res = await backend.createMultiplayerRoom(session.id, mode);
      const basePath = (window.location.pathname || "").replace(/\/index\.html$/i, "").replace(/\/+$/, "");
      const shareBase = isTauriEnvironment()
        ? backend.getBaseUrl()
        : `${window.location.origin}${basePath && basePath !== "/" ? basePath : ""}`;
      setShareLink(`${shareBase}/?room=${encodeURIComponent(res.roomId)}`);
    } catch (err) {
      setShareError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleOpenSftp = useCallback(() => openLocationInSftp(session.id), [openLocationInSftp, session.id]);
  const handleChangeTheme = useCallback((val: string) => setSessionTheme(session.id, val), [setSessionTheme, session.id]);
  const handleDecreaseFont = useCallback(
    () => setTerminalFontSize(useTerminvoxStore.getState().terminalFontSize - 1),
    [setTerminalFontSize]
  );
  const handleIncreaseFont = useCallback(
    () => setTerminalFontSize(useTerminvoxStore.getState().terminalFontSize + 1),
    [setTerminalFontSize]
  );
  const handleToggleSyntaxHighlight = useCallback(
    () => setTerminalSyntaxHighlight(!useTerminvoxStore.getState().terminalSyntaxHighlight),
    [setTerminalSyntaxHighlight]
  );
  const handleToggleHistory = useCallback(() => {
    setHistoryOpen((v) => !v);
    suggestionCtrlRef.current?.resetSelection();
    termRef.current?.focus();
  }, []);
  const handleCloseHistory = useCallback(() => setHistoryOpen(false), []);
  const handleToggleSearch = useCallback(() => {
    setSearchOpen((v) => {
      if (v) {
        searchRef.current?.clearDecorations();
        setSearchMatch(null);
        termRef.current?.focus();
      }
      return !v;
    });
  }, []);
  const handleToggleAi = useCallback(() => setAiOpen((v) => !v), []);
  const handleTogglePulse = useCallback(() => setPulseOpen((v) => !v), []);
  const handleExportLog = useCallback(() => {
    const cleanText = stripAnsi(getSessionBuffer(session.id));
    downloadTextFile(`${session.title.replace(/[^a-zA-Z0-9_-]/g, "_")}.log`, cleanText);
  }, [session.id, session.title]);
  const handleExportRawLog = useCallback(() => {
    const rawText = getSessionBuffer(session.id);
    downloadTextFile(`${session.title.replace(/[^a-zA-Z0-9_-]/g, "_")}.ansi`, rawText, "text/plain;charset=utf-8");
  }, [session.id, session.title]);
  const handleClearTerminal = useCallback(() => {
    clearSessionScrollback(session.id);
    termRef.current?.clear();
    highlighterRef.current?.reset();
    termRef.current?.focus();
  }, [session.id]);
  const handleOpenShare = useCallback(() => setShareOpen(true), []);
  const handleOpenSnippets = useCallback(() => setSnippetPickerOpen((v) => !v), []);
  const handleOpenCastPlayer = useCallback(() => setReplayOpen(true), []);
  const handleSplitVertical = useCallback(() => void splitPane(paneId, "vertical"), [splitPane, paneId]);
  const handleSplitHorizontal = useCallback(() => void splitPane(paneId, "horizontal"), [splitPane, paneId]);
  const handleToggleTouchBar = useCallback(
    () => setTouchBarForced(!touchBarForced),
    [setTouchBarForced, touchBarForced]
  );
  const handleClosePane = useCallback(() => void closePane(paneId), [closePane, paneId]);
  const handleReconnectPane = useCallback(() => void reconnectSession(paneId), [reconnectSession, paneId]);
  const handleDuplicatePane = useCallback(() => void duplicateSession(session.id), [duplicateSession, session.id]);
  const handleToggleZoomPane = useCallback(() => onToggleZoom(tabId, paneId), [onToggleZoom, tabId, paneId]);

  const activeKeys = useMemo(() => keys.filter((k) => !k.deleted), [keys]);

  return (
    <section
      ref={paneRef}
      aria-label={`Терминал ${session.title}`}
      data-tab-id={tabId}
      onMouseDown={() => setActivePane(paneId)}
      style={{
        position: "relative",
        flex: 1,
        height: "100%",
        display: "flex",
        flexDirection: "column",
        background: theme.background,
        borderTop:
          isInBroadcast
            ? "2px solid var(--tvx-warning)"
            : session.environment === "prod"
              ? "2px solid var(--tvx-danger)"
              : "2px solid transparent",
        boxShadow: isInBroadcast ? "inset 0 0 0 1px var(--tvx-warning)" : undefined,
        minWidth: 0,
        minHeight: 0,
      }}
    >
      <TerminalPaneToolbar
        status={session.status}
        environment={session.environment}
        title={session.title}
        routeLabel={session.routeLabel}
        latencyMs={session.rttMs}
        cwd={session.cwd}
        kind={session.kind}
        themeId={session.themeId}
        themeItems={themeItems}
        fontSize={terminalFontSize}
        syntaxHighlight={terminalSyntaxHighlight}
        historyOpen={historyOpen}
        searchOpen={searchOpen}
        recording={recording}
        broadcastEnabled={isInBroadcast}
        broadcastCount={broadcastCount}
        isZoomed={isZoomed}
        onOpenSftp={handleOpenSftp}
        onChangeTheme={handleChangeTheme}
        onDecreaseFont={handleDecreaseFont}
        onIncreaseFont={handleIncreaseFont}
        onToggleSyntaxHighlight={handleToggleSyntaxHighlight}
        onToggleHistory={handleToggleHistory}
        onToggleSearch={handleToggleSearch}
        onToggleAi={handleToggleAi}
        onTogglePulse={handleTogglePulse}
        onToggleRecording={toggleRecording}
        onExportLog={handleExportLog}
        onExportRawLog={handleExportRawLog}
        onClearTerminal={handleClearTerminal}
        onOpenShare={handleOpenShare}
        onOpenSnippets={handleOpenSnippets}
        onOpenCastPlayer={handleOpenCastPlayer}
        onSplitVertical={handleSplitVertical}
        onSplitHorizontal={handleSplitHorizontal}
        onToggleBroadcast={toggleBroadcast}
        onToggleTouchBar={handleToggleTouchBar}
        onToggleZoom={handleToggleZoomPane}
        onDuplicate={handleDuplicatePane}
        onReconnect={handleReconnectPane}
        onClosePane={handleClosePane}
      />

      {session.status === "connecting" && (
        <div
          style={{
            padding: "8px 14px",
            background: "var(--tvx-accent-soft)",
            borderBottom: "1px solid var(--tvx-accent-border)",
            fontSize: 12.5,
            color: "var(--tvx-accent)",
          }}
        >
          Установка зашифрованного соединения с {session.routeLabel}...
        </div>
      )}

      {(session.status === "closed" || (session.status === "error" && !session.pendingMitmCheck)) && (
        <div
          style={{
            padding: "8px 14px",
            background: session.status === "error" ? "var(--tvx-danger-soft)" : "var(--tvx-elevated)",
            borderBottom: "1px solid var(--tvx-border)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
            fontSize: 12.5,
          }}
        >
          <span style={{ color: session.status === "error" ? "var(--tvx-danger)" : "var(--tvx-text-secondary)" }}>
            {session.status === "error" ? `Ошибка: ${session.errorMessage}` : "Сессия завершена."}
          </span>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <Button size="sm" variant="filled" onClick={() => { setAutoReconnectLeft(null); void reconnectSession(paneId); }}>
              Переподключиться
            </Button>
            {autoReconnectLeft !== null ? (
              <Button size="sm" onClick={() => setAutoReconnectLeft(null)}>
                Отменить ({autoReconnectLeft}с)
              </Button>
            ) : (
              <Button size="sm" onClick={() => setAutoReconnectLeft(5)}>
                Автоповтор (5с)
              </Button>
            )}
            {session.hostId && (
              <Button size="sm" onClick={() => openHostModal(session.hostId)}>
                Изменить хост
              </Button>
            )}
            <Button size="sm" onClick={() => void closePane(paneId)}>
              Закрыть
            </Button>
          </div>
        </div>
      )}

      {searchOpen && (
        <TerminalSearchBar
          searchBoxRef={searchBoxRef}
          searchTerm={searchTerm}
          caseSensitive={searchCaseSensitive}
          useRegex={searchRegex}
          matchState={searchMatch}
          onChangeTerm={(v) => {
            setSearchTerm(v);
            executeSearch(v, "next");
          }}
          onToggleCaseSensitive={() => {
            const next = !searchCaseSensitive;
            setSearchCaseSensitive(next);
            if (searchTerm) executeSearch(searchTerm, "next", { caseSensitive: next });
          }}
          onToggleRegex={() => {
            const next = !searchRegex;
            setSearchRegex(next);
            if (searchTerm) executeSearch(searchTerm, "next", { regex: next });
          }}
          onFindPrev={() => executeSearch(searchTerm, "prev")}
          onFindNext={() => executeSearch(searchTerm, "next")}
          onClose={() => {
            setSearchOpen(false);
            searchRef.current?.clearDecorations();
            setSearchMatch(null);
            termRef.current?.focus();
          }}
        />
      )}

      {session.status === "awaiting-credentials" && session.pendingAuthHost && (
        <InteractiveAuthOverlay
          session={session}
          keys={activeKeys}
          promptKeyId={promptKeyId}
          promptPassword={promptPassword}
          saveCredentials={saveCredentials}
          authError={authError}
          authBusy={authBusy}
          isMobileViewport={isMobileViewport}
          onChangeKeyId={setPromptKeyId}
          onChangePassword={setPromptPassword}
          onChangeSaveCredentials={setSaveCredentials}
          onCancel={() => void closePane(paneId)}
          onSubmit={async () => {
            setAuthBusy(true);
            setAuthError(null);
            try {
              await submitPendingCredentials(paneId, {
                password: promptPassword || undefined,
                keyId: promptKeyId || undefined,
                saveToHost: Boolean(session.hostId) && saveCredentials,
              });
              setPromptPassword("");
            } catch (err) {
              setAuthError(err instanceof Error ? err.message : String(err));
            } finally {
              setAuthBusy(false);
            }
          }}
        />
      )}

      {/* Real xterm.js Canvas */}
      <div
        ref={containerRef}
        className="tvx-xterm-host"
        style={{ flex: 1, minHeight: 0, width: "100%", overflow: "hidden", contain: "layout style" }}
      />

      <CommandSuggestionContainer
        controllerRef={suggestionCtrlRef}
        sessionId={session.id}
        paneRef={paneRef}
        containerRef={containerRef}
        termRef={termRef}
        isFocused={isFocused}
        isVisible={isVisible}
        blockedByOverlay={aiOpen || searchOpen || snippetPickerOpen || replayOpen}
        historyOpen={historyOpen}
        isMobileViewport={isMobileViewport}
        touchBarForced={touchBarForced}
        terminalFontSize={terminalFontSize}
        shellProfile={session.shellProfile}
        osHint={session.osHint}
        sendTerminalInput={sendTerminalInput}
        onCloseHistory={handleCloseHistory}
      />

      {(isMobileViewport || touchBarForced) && isFocused && (
        <TouchTerminalBar sessionId={session.id} onPasteText={runPasteWithSafety} />
      )}

      {aiOpen && (
        <VoxAiDrawer
          aiPrompt={aiPrompt}
          aiBusy={aiBusy}
          aiError={aiError}
          aiResult={aiResult}
          osHint={session.osHint}
          onChangePrompt={setAiPrompt}
          onSubmitPrompt={() => void runAiRequest(aiPrompt)}
          onExplainError={() => {
            const p = "Проанализируй последнюю ошибку в выводе терминала и предложи исправляющую команду";
            setAiPrompt(p);
            void runAiRequest(p);
          }}
          onInsertCommand={(cmd) => {
            const cleaned = stripAnsi(cmd).replace(/^[\r\n]+|[\r\n]+$/g, "");
            if (!cleaned) return;
            if (/[\r\n]/.test(cleaned) || aiResult?.risk === "destructive" || isDangerousPaste(`${cleaned}\n`)) {
              setDangerousPaste(cleaned);
              return;
            }
            if (termRef.current) {
              termRef.current.paste(cleaned);
            } else {
              sendTerminalInput(session.id, cleaned);
            }
            setAiOpen(false);
            termRef.current?.focus();
          }}
          onClose={() => {
            setAiOpen(false);
            termRef.current?.focus();
          }}
        />
      )}

      {pulseOpen && (
        <VoxPulsePanel
          pulseData={pulseData}
          pulseError={pulseError}
          onRefresh={() => void loadPulse()}
          onClose={() => setPulseOpen(false)}
        />
      )}

      {session.pendingMitmCheck && (
        <MitmVerificationDialog
          check={session.pendingMitmCheck}
          onReject={() => void closePane(paneId)}
          onTrust={() => {
            const pendingHost = session.pendingMitmCheck!.host;
            const vaultHost =
              useTerminvoxStore.getState().snapshot.hosts.find((h) => !h.deleted && h.id === pendingHost.id) ??
              pendingHost;
            void openHostSession(vaultHost, { trustCurrentKey: true, targetPaneId: paneId });
          }}
        />
      )}

      {dangerousPaste && (
        <DangerousPasteDialog
          text={dangerousPaste}
          onCancel={() => setDangerousPaste(null)}
          onConfirm={() => {
            if (termRef.current) {
              termRef.current.paste(dangerousPaste);
            } else {
              sendTerminalInput(session.id, dangerousPaste);
            }
            setDangerousPaste(null);
          }}
        />
      )}

      <ShareSessionModal
        open={shareOpen}
        shareLink={shareLink}
        shareError={shareError}
        onOpenChange={setShareOpen}
        onCreateShare={(mode) => void handleCreateShare(mode)}
      />

      {snippetPickerOpen && (
        <InlineSnippetPicker
          snippets={snippets}
          hostContext={
            session.hostConfig
              ? { ...session.hostConfig, effectiveUsername: session.title.split("@")[0] }
              : undefined
          }
          onInsert={(rendered, executeNow) => {
            setSnippetPickerOpen(false);
            if (!rendered) return;
            const cleaned = stripAnsi(rendered);
            if (isDangerousPaste(executeNow ? `${cleaned}\n` : cleaned)) {
              setDangerousPaste(cleaned);
              return;
            }
            if (executeNow) {
              sendTerminalInput(session.id, `${cleaned}\r`);
            } else if (termRef.current) {
              termRef.current.paste(cleaned);
            } else {
              sendTerminalInput(session.id, cleaned);
            }
            termRef.current?.focus();
          }}
          onClose={() => {
            setSnippetPickerOpen(false);
            termRef.current?.focus();
          }}
        />
      )}

      <Suspense fallback={null}>
        {replayOpen && (
          <CastReplayModal
            open={replayOpen}
            initialCastText={lastCastText}
            theme={theme}
            onClose={() => setReplayOpen(false)}
          />
        )}
      </Suspense>
    </section>
  );
});

const SplitLeafPane = memo(function SplitLeafPane({
  tabId,
  paneId,
  activePaneId,
  sessionId,
  isVisible,
  isZoomed,
  onToggleZoom,
}: {
  tabId: string;
  paneId: string;
  activePaneId: string;
  sessionId: string;
  isVisible: boolean;
  isZoomed: boolean;
  onToggleZoom: (tabId: string, paneId: string) => void;
}) {
  const session = useTerminvoxStore((s) => s.sessions[sessionId]);
  if (!session) return null;
  return (
    <TerminalPane
      tabId={tabId}
      paneId={paneId}
      activePaneId={activePaneId}
      session={session}
      isVisible={isVisible}
      isZoomed={isZoomed}
      onToggleZoom={onToggleZoom}
    />
  );
});

export function TerminalWorkspace() {
  const isMobile = useIsMobile();
  const tabs = useTerminvoxStore((s) => s.tabs);
  const activeTabId = useTerminvoxStore((s) => s.activeTabId);
  const unreadTabIds = useTerminvoxStore((s) => s.unreadTabIds);
  const section = useTerminvoxStore((s) => s.section);
  const setActiveTab = useTerminvoxStore((s) => s.setActiveTab);
  const renameTab = useTerminvoxStore((s) => s.renameTab);
  const closeTab = useTerminvoxStore((s) => s.closeTab);
  const openLocalShell = useTerminvoxStore((s) => s.openLocalShell);
  const gatewayHostLocalDisabled = useTerminvoxStore((s) => s.gatewayHostLocalDisabled);
  const localShellAvailable = isTauriEnvironment() || !gatewayHostLocalDisabled;
  const setActivePane = useTerminvoxStore((s) => s.setActivePane);
  const setSection = useTerminvoxStore((s) => s.setSection);
  const setPaletteOpen = useTerminvoxStore((s) => s.setPaletteOpen);
  const saveWorkspacePreset = useTerminvoxStore((s) => s.saveWorkspacePreset);
  const broadcastEnabled = useTerminvoxStore((s) => s.broadcastEnabled);
  const broadcastSessionIds = useTerminvoxStore((s) => s.broadcastSessionIds);
  const sessionsMap = useTerminvoxStore((s) => s.sessions);
  const setBroadcastSessionIncluded = useTerminvoxStore((s) => s.setBroadcastSessionIncluded);
  const stopBroadcast = useTerminvoxStore((s) => s.stopBroadcast);

  const [newShellChoice, setNewShellChoice] = useState<"auto" | "pwsh" | "cmd" | "wsl" | "bash" | "zsh">("auto");
  const [zoomedByTab, setZoomedByTab] = useState<Record<string, string | null>>({});
  const [editingTabId, setEditingTabId] = useState<string | null>(null);
  const [editingTabTitle, setEditingTabTitle] = useState("");

  const handleToggleZoom = useCallback((tId: string, pId: string) => {
    setZoomedByTab((prev) => ({
      ...prev,
      [tId]: prev[tId] === pId ? null : pId,
    }));
  }, []);

  // Alt+[ / Alt+] cycles focus between split panes in the active tab
  useEffect(() => {
    if (section !== "shell") return;
    const active = tabs.find((t) => t.id === activeTabId) ?? tabs[0];
    if (!active) return;
    const leaves = collectLeafPanes(active.root);
    if (leaves.length < 2) return;
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (e.code !== "BracketLeft" && e.code !== "BracketRight") return;
      e.preventDefault();
      const idx = Math.max(0, leaves.findIndex((l) => l.paneId === active.activePaneId));
      const nextIdx =
        e.code === "BracketLeft" ? (idx - 1 + leaves.length) % leaves.length : (idx + 1) % leaves.length;
      setActivePane(leaves[nextIdx].paneId);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [activeTabId, section, setActivePane, tabs]);

  // Ctrl+Tab / Ctrl+Shift+Tab switches workspace tabs when shell view is active
  useEffect(() => {
    if (section !== "shell" || tabs.length < 2) return;
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.key !== "Tab") return;
      e.preventDefault();
      const idx = Math.max(0, tabs.findIndex((t) => t.id === activeTabId));
      const nextIdx = e.shiftKey ? (idx - 1 + tabs.length) % tabs.length : (idx + 1) % tabs.length;
      setActiveTab(tabs[nextIdx].id);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [activeTabId, section, setActiveTab, tabs]);

  const activeTab = tabs.find((t) => t.id === activeTabId) ?? tabs[0];

  if (tabs.length === 0 || !activeTab) {
    return (
      <div
        className="tvx-page"
        style={{
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: 16,
          overflowY: "auto",
        }}
      >
        <div style={{ textAlign: "center", maxWidth: 460 }}>
          <h2 style={{ fontSize: 18, fontWeight: 600, marginBottom: 6 }}>Нет открытых вкладок терминала</h2>
          <p style={{ fontSize: 13.5, color: "var(--tvx-muted)", lineHeight: 1.5 }}>
            Откройте SSH-сервер из инвентаря «Хосты» (через ⌘K) или запустите чистую локальную консоль.
          </p>
        </div>
        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", justifyContent: "center" }}>
          {localShellAvailable && (
            <>
              <Select
                aria-label="Профиль шелла"
                size="sm"
                value={newShellChoice}
                onValueChange={(v) => setNewShellChoice(v as typeof newShellChoice)}
                items={[
                  { value: "auto", label: "Авто (Shell)" },
                  { value: "pwsh", label: "PowerShell" },
                  { value: "wsl", label: "WSL" },
                  { value: "cmd", label: "CMD" },
                  { value: "bash", label: "Bash" },
                  { value: "zsh", label: "Zsh" },
                ]}
              />
              <Button variant="filled" onClick={() => void openLocalShell(newShellChoice)}>
                + Локальный терминал
              </Button>
            </>
          )}
          <Button variant={localShellAvailable ? "glass" : "filled"} onClick={() => setSection("hosts")}>
            Перейти к Хостам
          </Button>
          <Button onClick={() => setPaletteOpen(true)}>⌘K Быстрый вход</Button>
        </div>
      </div>
    );
  }

  const leafCount = collectLeafPanes(activeTab.root).length;

  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        paddingTop: isMobile ? "calc(58px + var(--tvx-safe-top))" : "calc(56px + var(--tvx-safe-top))",
        paddingBottom: isMobile ? "calc(62px + var(--tvx-safe-bottom))" : "var(--tvx-safe-bottom)",
        display: "flex",
        flexDirection: "column",
      }}
    >
      <div
        style={{
          minHeight: 36,
          padding: "4px 12px",
          background: "var(--tvx-toolbar-bg)",
          borderBottom: "1px solid var(--tvx-border)",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <div
          role="tablist"
          aria-label="Вкладки терминала"
          className="tvx-no-scrollbar"
          style={{ display: "flex", alignItems: "center", gap: 6, overflowX: "auto", minWidth: 0 }}
        >
          {tabs.map((tab, tabIdx) => {
            const isActive = tab.id === activeTab.id;
            const hasUnread = !isActive && unreadTabIds.includes(tab.id);
            const isRenaming = editingTabId === tab.id;
            return (
              <div
                key={tab.id}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  padding: "4px 8px 4px 10px",
                  borderRadius: 8,
                  background: isActive ? "var(--tvx-accent-soft)" : "var(--tvx-subtle)",
                  border: isActive ? "1px solid var(--tvx-accent-border)" : "1px solid transparent",
                  fontSize: 12,
                  flexShrink: 0,
                }}
              >
                {hasUnread && (
                  <span
                    aria-label="Есть новый вывод во вкладке"
                    title="Новый вывод в фоне"
                    style={{
                      fontSize: 9.5,
                      fontWeight: 700,
                      letterSpacing: "0.04em",
                      padding: "1px 4px",
                      borderRadius: 4,
                      background: "var(--tvx-accent)",
                      color: "var(--tvx-bg)",
                      lineHeight: 1.1,
                      flexShrink: 0,
                    }}
                  >
                    UPD
                  </span>
                )}
                {isRenaming ? (
                  <input
                    autoFocus
                    aria-label="Новое имя вкладки"
                    value={editingTabTitle}
                    onChange={(e) => setEditingTabTitle(e.target.value)}
                    onBlur={() => {
                      renameTab(tab.id, editingTabTitle);
                      setEditingTabId(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        renameTab(tab.id, editingTabTitle);
                        setEditingTabId(null);
                      } else if (e.key === "Escape") {
                        e.preventDefault();
                        setEditingTabId(null);
                      }
                    }}
                    style={{
                      width: Math.max(80, Math.min(200, editingTabTitle.length * 8 + 16)),
                      fontSize: 12,
                      fontWeight: 600,
                      color: "var(--tvx-text)",
                      background: "var(--tvx-surface)",
                      border: "1px solid var(--tvx-accent-border)",
                      borderRadius: 4,
                      padding: "1px 5px",
                      outlineColor: "var(--tvx-accent)",
                    }}
                  />
                ) : (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    tabIndex={isActive ? 0 : -1}
                    title="Двойной клик — переименовать вкладку"
                    onClick={() => setActiveTab(tab.id)}
                    onDoubleClick={() => {
                      setEditingTabId(tab.id);
                      setEditingTabTitle(tab.title);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "ArrowRight") {
                        e.preventDefault();
                        const next = tabs[(tabIdx + 1) % tabs.length];
                        if (next) setActiveTab(next.id);
                      } else if (e.key === "ArrowLeft") {
                        e.preventDefault();
                        const prev = tabs[(tabIdx - 1 + tabs.length) % tabs.length];
                        if (prev) setActiveTab(prev.id);
                      }
                    }}
                    style={{
                      border: "none",
                      background: "transparent",
                      color: isActive ? "var(--tvx-text)" : "var(--tvx-muted)",
                      fontWeight: isActive ? 600 : 400,
                      cursor: "pointer",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {tab.title}
                  </button>
                )}
                <button
                  type="button"
                  aria-label={`Закрыть вкладку ${tab.title}`}
                  onClick={() => void closeTab(tab.id)}
                  style={{
                    border: "none",
                    background: "transparent",
                    color: "var(--tvx-muted)",
                    cursor: "pointer",
                    fontSize: 13,
                    lineHeight: 1,
                  }}
                >
                  ×
                </button>
              </div>
            );
          })}
          {localShellAvailable && (
            <Button size="sm" style={{ whiteSpace: "nowrap", flexShrink: 0 }} onClick={() => void openLocalShell("auto")}>
              + Вкладка
            </Button>
          )}
          <Button size="sm" style={{ whiteSpace: "nowrap", flexShrink: 0 }} onClick={() => setPaletteOpen(true)}>
            {isMobile ? "+ Хост" : "+ Хост (⌘K)"}
          </Button>
        </div>

        {leafCount > 1 && !isMobile && (
          <Button size="sm" style={{ whiteSpace: "nowrap", flexShrink: 0 }} onClick={() => void saveWorkspacePreset(activeTab.title)}>
            Сохранить Workspace
          </Button>
        )}
      </div>

      {/* Tab-scoped Broadcast Safety Bar */}
      {broadcastEnabled && activeTab && (
        <div
          role="region"
          aria-label="Панель мультиввода"
          style={{
            padding: "5px 12px",
            background: "var(--tvx-warning-soft, rgba(245, 158, 11, 0.12))",
            borderBottom: "1px solid var(--tvx-warning)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
            flexWrap: "wrap",
            fontSize: 12,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <span style={{ color: "var(--tvx-warning)", fontWeight: 700 }}>
              Мультиввод активен ({broadcastSessionIds.length}):
            </span>
            {collectLeafPanes(activeTab.root).map((leaf) => {
              const s = sessionsMap[leaf.sessionId];
              if (!s) return null;
              const included = broadcastSessionIds.includes(leaf.sessionId);
              return (
                <label
                  key={leaf.paneId}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 5,
                    cursor: "pointer",
                    color: s.environment === "prod" ? "var(--tvx-danger)" : "var(--tvx-text)",
                    fontWeight: s.environment === "prod" ? 600 : 400,
                  }}
                >
                  <Checkbox
                    checked={included}
                    onCheckedChange={(chk) => setBroadcastSessionIncluded(leaf.sessionId, Boolean(chk))}
                  />
                  <span>
                    {s.environment === "prod" ? "[PROD] " : ""}
                    {s.title}
                  </span>
                </label>
              );
            })}
          </div>
          <Button size="sm" destructive onClick={stopBroadcast}>
            Остановить мультиввод
          </Button>
        </div>
      )}

      {/* Keep-Alive Tab Canvases */}
      <div style={{ flex: 1, minHeight: 0, position: "relative" }}>
        {tabs.map((tab) => {
          const isTabActive = tab.id === activeTab.id;
          const tabLeaves = collectLeafPanes(tab.root);
          const candidateZoomId = zoomedByTab[tab.id] ?? null;
          const zoomedPaneId =
            candidateZoomId && tabLeaves.length > 1 && tabLeaves.some((l) => l.paneId === candidateZoomId)
              ? candidateZoomId
              : null;

          return (
            <div
              key={tab.id}
              style={{
                position: "absolute",
                inset: 0,
                display: isTabActive ? "flex" : "none",
                minWidth: 0,
                minHeight: 0,
              }}
            >
              <SplitTreeRenderer
                tabId={tab.id}
                activePaneId={tab.activePaneId}
                node={tab.root}
                isVisible={section === "shell" && isTabActive}
                zoomedPaneId={zoomedPaneId}
                renderPane={({ tabId: tId, paneId: pId, activePaneId: actId, sessionId, isVisible: vis, isZoomed }) => (
                  <SplitLeafPane
                    tabId={tId}
                    paneId={pId}
                    activePaneId={actId}
                    sessionId={sessionId}
                    isVisible={vis}
                    isZoomed={isZoomed}
                    onToggleZoom={handleToggleZoom}
                  />
                )}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}
