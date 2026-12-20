import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
  type RefObject,
} from "react";
import type { Terminal } from "@xterm/xterm";
import { extractSnippetParams, renderSnippet } from "@terminvox/core";
import { useTerminvoxStore } from "../../store/useTerminvoxStore";
import { CommandSuggestionPopover } from "./CommandSuggestionPopover";
import { STARTER_COMMANDS, type CommandSuggestion, type SuggestionAnchor } from "./xtermHelpers";

export interface SuggestionController {
  handleCustomKey: (ev: KeyboardEvent) => boolean;
  handleInputData: (data: string, term: Terminal) => void;
  handleBufferChange: (isAlt: boolean) => void;
  scheduleAnchor: () => void;
  resetSelection: () => void;
}

export function CommandSuggestionContainer({
  controllerRef,
  sessionId,
  paneRef,
  containerRef,
  termRef,
  isFocused,
  isVisible,
  blockedByOverlay,
  historyOpen,
  isMobileViewport,
  touchBarForced,
  terminalFontSize,
  shellProfile,
  osHint,
  sendTerminalInput,
  onCloseHistory,
}: {
  controllerRef: MutableRefObject<SuggestionController | null>;
  sessionId: string;
  paneRef: RefObject<HTMLElement | null>;
  containerRef: RefObject<HTMLDivElement | null>;
  termRef: RefObject<Terminal | null>;
  isFocused: boolean;
  isVisible: boolean;
  blockedByOverlay: boolean;
  historyOpen: boolean;
  isMobileViewport: boolean;
  touchBarForced: boolean;
  terminalFontSize: number;
  shellProfile?: "auto" | "pwsh" | "cmd" | "wsl" | "bash" | "zsh";
  osHint?: string;
  sendTerminalInput: (sessionId: string, data: string) => void;
  onCloseHistory: () => void;
}) {
  const commandHistory = useTerminvoxStore((s) => s.commandHistory);
  const clearCommandHistory = useTerminvoxStore((s) => s.clearCommandHistory);
  const snippets = useTerminvoxStore((s) => s.snapshot.snippets);

  const [typedLine, setTypedLine] = useState("");
  const [selectedSuggestionIdx, setSelectedSuggestionIdx] = useState(0);
  const [dismissedPrefix, setDismissedPrefix] = useState<string | null>(null);
  const [isAltBuffer, setIsAltBuffer] = useState(false);
  const [suggestionAnchor, setSuggestionAnchor] = useState<SuggestionAnchor>({
    placement: "below",
    top: 46,
    left: 14,
    maxWidth: 460,
    maxHeight: 210,
  });

  const currentLineRef = useRef("");
  const promptEndColRef = useRef<number | null>(null);
  const suggestionsRef = useRef<CommandSuggestion[]>([]);
  const selectedIdxRef = useRef(0);
  const hasMovedSelectionRef = useRef(false);
  const historyOpenRef = useRef(historyOpen);
  const popupVisibleRef = useRef(false);
  const anchorRafRef = useRef<number | null>(null);

  const renderedSnippets = useMemo(() => {
    const out: Array<{ name: string; rendered: string; renderedLower: string; nameLower: string }> = [];
    for (const snip of snippets) {
      if (snip.deleted) continue;
      // Never surface snippets with unresolved required {{param}} placeholders as 1-click completions
      // (expanding them to "" could produce truncated destructive commands like `rm -rf /opt/`).
      const params = extractSnippetParams(snip.script);
      if (params.some((p) => !p.defaultValue)) continue;
      const rendered = renderSnippet(snip.script, {}).trim();
      if (!rendered) continue;
      out.push({
        name: snip.name,
        rendered,
        renderedLower: rendered.toLowerCase(),
        nameLower: snip.name.toLowerCase(),
      });
    }
    return out;
  }, [snippets]);

  const suggestions = useMemo<CommandSuggestion[]>(() => {
    const q = typedLine.trim();
    const qLower = q.toLowerCase();
    const seen = new Set<string>();
    const prefixMatches: CommandSuggestion[] = [];
    const subMatches: CommandSuggestion[] = [];

    if (historyOpen && q.length === 0) {
      for (const cmd of commandHistory) {
        if (seen.has(cmd)) continue;
        seen.add(cmd);
        prefixMatches.push({ cmd, source: "history" });
        if (prefixMatches.length >= 6) break;
      }
      return prefixMatches;
    }

    if (q.length === 0) return [];

    for (const cmd of commandHistory) {
      if (seen.has(cmd)) continue;
      if (cmd.startsWith(typedLine) || cmd.toLowerCase().startsWith(qLower)) {
        seen.add(cmd);
        prefixMatches.push({ cmd, source: "history" });
      } else if (cmd.toLowerCase().includes(qLower)) {
        seen.add(cmd);
        subMatches.push({ cmd, source: "history" });
      }
    }

    for (const snip of renderedSnippets) {
      if (seen.has(snip.rendered)) continue;
      if (snip.renderedLower.startsWith(qLower)) {
        seen.add(snip.rendered);
        prefixMatches.push({ cmd: snip.rendered, source: "snippet", label: snip.name });
      } else if (snip.renderedLower.includes(qLower) || snip.nameLower.includes(qLower)) {
        seen.add(snip.rendered);
        subMatches.push({ cmd: snip.rendered, source: "snippet", label: snip.name });
      }
    }

    if (q.length >= 2 && prefixMatches.length + subMatches.length < 6) {
      for (const starter of STARTER_COMMANDS) {
        if (seen.has(starter)) continue;
        if (starter.toLowerCase().startsWith(qLower)) {
          seen.add(starter);
          subMatches.push({ cmd: starter, source: "starter" });
        }
      }
    }

    const combined = [...prefixMatches, ...subMatches].slice(0, historyOpen ? 6 : 5);
    if (!historyOpen && combined.length === 1 && combined[0].cmd === typedLine) {
      return [];
    }
    return combined;
  }, [commandHistory, renderedSnippets, typedLine, historyOpen]);

  const showEmptyHistory =
    isFocused &&
    historyOpen &&
    typedLine.trim().length === 0 &&
    suggestions.length === 0 &&
    !blockedByOverlay;

  const showSuggestionPopup =
    showEmptyHistory ||
    (isFocused &&
      suggestions.length > 0 &&
      !blockedByOverlay &&
      (historyOpen || (!isAltBuffer && typedLine.trim().length > 0 && dismissedPrefix !== typedLine)));

  const recomputeAnchor = useCallback(() => {
    const paneEl = paneRef.current;
    const hostEl = containerRef.current;
    const term = termRef.current;
    if (!paneEl || !hostEl || !term) return;

    const paneRect = paneEl.getBoundingClientRect();
    const hostRect = hostEl.getBoundingClientRect();
    if (paneRect.width === 0 || paneRect.height === 0) return;

    if (historyOpenRef.current && currentLineRef.current.trim().length === 0) {
      setSuggestionAnchor({
        placement: "toolbar",
        top: 46,
        right: 14,
        maxWidth: Math.round(Math.min(480, Math.max(240, paneRect.width - 28))),
        maxHeight: 260,
      });
      return;
    }

    const screenEl = (hostEl.querySelector(".xterm-screen") as HTMLElement | null) ?? hostEl;
    const screenRect = screenEl.getBoundingClientRect();
    const rows = Math.max(term.rows, 1);
    const cols = Math.max(term.cols, 1);
    const cellH = screenRect.height / rows;
    const cellW = screenRect.width / cols;

    const buf = term.buffer.active;
    const visibleCursorY = Math.max(0, Math.min(rows - 1, buf.cursorY + (buf.baseY - buf.viewportY)));
    let startBufRow = buf.cursorY;
    while (startBufRow > 0 && buf.getLine(buf.baseY + startBufRow)?.isWrapped) {
      startBufRow--;
    }
    const wrappedSpan = buf.cursorY - startBufRow;
    const visibleStartRow = Math.max(0, visibleCursorY - wrappedSpan);

    const inputTopPx = screenRect.top - paneRect.top + visibleStartRow * cellH;
    const inputBottomPx = screenRect.top - paneRect.top + (visibleCursorY + 1) * cellH;

    const topLimit = Math.max(44, hostRect.top - paneRect.top + 4);
    const bottomLimit = hostRect.bottom - paneRect.top - 4;
    const gap = 8;

    const spaceBelow = bottomLimit - (inputBottomPx + gap);
    const spaceAbove = inputTopPx - gap - topLimit;

    const anchorCol =
      wrappedSpan === 0
        ? (promptEndColRef.current ?? Math.max(0, buf.cursorX - currentLineRef.current.length))
        : 0;
    const rawLeft = screenRect.left - paneRect.left + anchorCol * cellW;
    const left = Math.round(Math.max(12, Math.min(rawLeft, Math.max(12, paneRect.width - 300))));
    const maxWidth = Math.round(Math.min(480, Math.max(220, paneRect.width - left - 12)));

    const count = suggestionsRef.current.length;
    const desiredHeight = Math.min(34 + count * 32, 165);
    if (spaceBelow >= desiredHeight || spaceBelow >= spaceAbove) {
      setSuggestionAnchor({
        placement: "below",
        top: Math.round(inputBottomPx + gap),
        left,
        maxWidth,
        maxHeight: Math.max(92, Math.floor(spaceBelow)),
      });
    } else {
      setSuggestionAnchor({
        placement: "above",
        bottom: Math.round(paneRect.height - inputTopPx + gap),
        left,
        maxWidth,
        maxHeight: Math.max(92, Math.floor(spaceAbove)),
      });
    }
  }, [containerRef, paneRef, termRef]);

  useLayoutEffect(() => {
    if (!showSuggestionPopup || !isVisible) return;
    recomputeAnchor();
  }, [
    showSuggestionPopup,
    isVisible,
    typedLine,
    historyOpen,
    suggestions.length,
    isMobileViewport,
    touchBarForced,
    terminalFontSize,
    recomputeAnchor,
  ]);

  const isWindowsShell =
    shellProfile === "cmd" ||
    shellProfile === "pwsh" ||
    (shellProfile === "auto" && /win32|windows/i.test(osHint ?? ""));

  const applySuggestion = useCallback(
    (cmd: string, executeNow: boolean) => {
      const cur = currentLineRef.current;
      const suffix = executeNow ? "\r" : "";
      if (cmd.startsWith(cur)) {
        sendTerminalInput(sessionId, cmd.slice(cur.length) + suffix);
      } else {
        const clearSeq =
          shellProfile === "cmd"
            ? "\b".repeat(cur.length)
            : isWindowsShell
              ? "\x1b"
              : "\x15";
        sendTerminalInput(sessionId, clearSeq + cmd + suffix);
      }

      if (executeNow) {
        useTerminvoxStore.getState().recordCommand(cmd);
        currentLineRef.current = "";
        promptEndColRef.current = null;
        setTypedLine("");
        onCloseHistory();
        setDismissedPrefix(null);
      } else {
        if (promptEndColRef.current === null && termRef.current) {
          promptEndColRef.current = Math.max(0, termRef.current.buffer.active.cursorX - cur.length);
        }
        currentLineRef.current = cmd;
        setTypedLine(cmd);
        setDismissedPrefix(null);
      }
      selectedIdxRef.current = 0;
      setSelectedSuggestionIdx(0);
      hasMovedSelectionRef.current = false;
      termRef.current?.focus();
    },
    [isWindowsShell, onCloseHistory, sendTerminalInput, sessionId, shellProfile, termRef]
  );

  suggestionsRef.current = suggestions;
  selectedIdxRef.current = Math.min(selectedSuggestionIdx, Math.max(suggestions.length - 1, 0));
  historyOpenRef.current = historyOpen;
  popupVisibleRef.current = showSuggestionPopup;

  useEffect(() => {
    controllerRef.current = {
      handleCustomKey: (ev: KeyboardEvent) => {
        const list = suggestionsRef.current;
        const visible = popupVisibleRef.current && list.length > 0;
        if (!visible) return true;

        if (ev.key === "Tab" && !ev.shiftKey && !ev.ctrlKey && !ev.altKey && !ev.metaKey) {
          const item = list[Math.min(selectedIdxRef.current, list.length - 1)];
          const cur = currentLineRef.current;
          // Preserve native shell path completion when user types paths (e.g. /etc/ng<Tab>)
          const shouldAccept =
            Boolean(item) &&
            (hasMovedSelectionRef.current ||
              historyOpenRef.current ||
              (item.cmd.startsWith(cur) && !/[\\/]/.test(cur)));
          if (shouldAccept && item) {
            ev.preventDefault();
            applySuggestion(item.cmd, false);
            return false;
          }
          return true;
        }
        if (ev.key === "ArrowRight" && !ev.shiftKey && !ev.ctrlKey && !ev.altKey && !ev.metaKey) {
          const item = list[Math.min(selectedIdxRef.current, list.length - 1)];
          if (item && currentLineRef.current.length > 0 && item.cmd.startsWith(currentLineRef.current)) {
            ev.preventDefault();
            applySuggestion(item.cmd, false);
            return false;
          }
        }
        if ((ev.key === "ArrowDown" || ev.key === "ArrowUp") && !ev.ctrlKey && !ev.altKey && !ev.metaKey) {
          ev.preventDefault();
          const nextIdx =
            ev.key === "ArrowDown"
              ? (selectedIdxRef.current + 1) % list.length
              : (selectedIdxRef.current - 1 + list.length) % list.length;
          selectedIdxRef.current = nextIdx;
          hasMovedSelectionRef.current = true;
          setSelectedSuggestionIdx(nextIdx);
          return false;
        }
        if (ev.key === "Enter" && (hasMovedSelectionRef.current || historyOpenRef.current)) {
          ev.preventDefault();
          const item = list[Math.min(selectedIdxRef.current, list.length - 1)];
          if (item) applySuggestion(item.cmd, historyOpenRef.current);
          hasMovedSelectionRef.current = false;
          return false;
        }
        if (ev.key === "Escape") {
          ev.preventDefault();
          setDismissedPrefix(currentLineRef.current);
          onCloseHistory();
          return false;
        }
        return true;
      },
      handleInputData: (data: string, term: Terminal) => {
        if (data.startsWith("\x1b")) return;
        // Skip reactive state tracking while fullscreen TUI apps own the alternate buffer
        if (term.buffer.active.type === "alternate") return;

        let line = currentLineRef.current;
        let changed = false;
        for (const ch of data) {
          if (ch === "\r" || ch === "\n") {
            const rawLine = line;
            const submitted = rawLine.trim();
            if (submitted && !rawLine.startsWith(" ")) {
              const buf = term.buffer.active;
              const activeRowText = buf.getLine(buf.baseY + buf.cursorY)?.translateToString(true) ?? "";
              const isSecretPrompt =
                /(?:password|passphrase|passcode|pin|otp|verification\s*code|secret|token|пароль)[^a-z0-9]*$/i.test(
                  activeRowText.trim()
                );
              const echoSample = submitted.slice(0, Math.min(submitted.length, 16));
              const appearsEchoed = submitted.length < 2 || activeRowText.includes(echoSample);
              if (!isSecretPrompt && appearsEchoed) {
                useTerminvoxStore.getState().recordCommand(rawLine);
              }
            }
            line = "";
            promptEndColRef.current = null;
            changed = true;
          } else if (ch === "\x7f" || ch === "\b") {
            if (line.length > 0) {
              line = line.slice(0, -1);
              if (line.length === 0) promptEndColRef.current = null;
              changed = true;
            }
          } else if (ch === "\x15" || ch === "\x03" || ch === "\x04" || ch === "\x0c") {
            line = "";
            promptEndColRef.current = null;
            changed = true;
          } else if (ch === "\x17") {
            line = line.replace(/\s*\S+\s*$/, "");
            if (line.length === 0) promptEndColRef.current = null;
            changed = true;
          } else if (ch >= " ") {
            if (line.length === 0 && promptEndColRef.current === null) {
              promptEndColRef.current = term.buffer.active.cursorX;
            }
            line += ch;
            changed = true;
          }
        }
        if (changed) {
          currentLineRef.current = line;
          hasMovedSelectionRef.current = false;
          setDismissedPrefix(null);
          setSelectedSuggestionIdx(0);
          setTypedLine(line);
        }
      },
      handleBufferChange: (isAlt: boolean) => {
        setIsAltBuffer(isAlt);
      },
      scheduleAnchor: () => {
        if (!popupVisibleRef.current || anchorRafRef.current !== null) return;
        anchorRafRef.current = requestAnimationFrame(() => {
          anchorRafRef.current = null;
          recomputeAnchor();
        });
      },
      resetSelection: () => {
        setSelectedSuggestionIdx(0);
      },
    };
    return () => {
      if (anchorRafRef.current !== null) {
        cancelAnimationFrame(anchorRafRef.current);
        anchorRafRef.current = null;
      }
      controllerRef.current = null;
    };
  }, [applySuggestion, controllerRef, onCloseHistory, recomputeAnchor]);

  if (!showSuggestionPopup) return null;

  return (
    <CommandSuggestionPopover
      suggestions={suggestions}
      selectedIdx={selectedSuggestionIdx}
      historyOpen={historyOpen}
      typedLine={typedLine}
      anchor={suggestionAnchor}
      hasCommandHistory={commandHistory.length > 0}
      onApply={applySuggestion}
      onClearHistory={() => {
        clearCommandHistory();
        onCloseHistory();
      }}
      onDismiss={() => {
        setDismissedPrefix(currentLineRef.current);
        onCloseHistory();
        termRef.current?.focus();
      }}
    />
  );
}
