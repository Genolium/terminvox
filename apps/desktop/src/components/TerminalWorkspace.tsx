import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { WebglAddon } from "@xterm/addon-webgl";
import { Button, Checkbox, Dialog, Glass, Input, Modal, Select } from "glisse";
import { FolderOpen, History, X } from "lucide-react";
import { renderSnippet, TerminalSyntaxHighlighter, TERMINVOX_THEMES, getThemeById } from "@terminvox/core";
import type { VoxPulseMetrics } from "@terminvox/transport";
import { useIsMobile } from "../hooks/useIsMobile";
import {
  backend,
  clearSessionScrollback,
  collectLeafPanes,
  getSessionBuffer,
  subscribeSessionData,
  useTerminvoxStore,
  type LiveSession,
  type SplitNode,
} from "../store/useTerminvoxStore";
import { TouchTerminalBar, applyTouchModifiers } from "./TouchTerminalBar";

const STARTER_COMMANDS = [
  "docker ps",
  "docker compose logs -f",
  "systemctl status ",
  "journalctl -xeu ",
  "ss -tulpn",
  "df -h",
  "git status",
  "kubectl get pods -A",
  "ls -la",
];

interface CommandSuggestion {
  cmd: string;
  source: "history" | "snippet" | "starter";
  label?: string;
}

interface SuggestionAnchor {
  placement: "below" | "above" | "toolbar";
  top?: number;
  bottom?: number;
  left?: number;
  right?: number;
  maxWidth: number;
  maxHeight: number;
}

const TerminalPaneToolbar = memo(function TerminalPaneToolbar({
  status,
  environment,
  title,
  routeLabel,
  latencyMs,
  cwd,
  kind,
  themeId,
  themeItems,
  syntaxHighlight,
  historyOpen,
  recording,
  broadcastEnabled,
  onOpenSftp,
  onChangeTheme,
  onToggleSyntaxHighlight,
  onToggleHistory,
  onToggleAi,
  onTogglePulse,
  onToggleRecording,
  onExportLog,
  onClearTerminal,
  onOpenShare,
  onSplitVertical,
  onSplitHorizontal,
  onToggleBroadcast,
  onToggleTouchBar,
  onClosePane,
}: {
  status: LiveSession["status"];
  environment: LiveSession["environment"];
  title: string;
  routeLabel: string;
  latencyMs?: number;
  cwd?: string;
  kind: LiveSession["kind"];
  themeId: string;
  themeItems: Array<{ value: string; label: string }>;
  syntaxHighlight: boolean;
  historyOpen: boolean;
  recording: boolean;
  broadcastEnabled: boolean;
  onOpenSftp: () => void;
  onChangeTheme: (val: string) => void;
  onToggleSyntaxHighlight: () => void;
  onToggleHistory: () => void;
  onToggleAi: () => void;
  onTogglePulse: () => void;
  onToggleRecording: () => void;
  onExportLog: () => void;
  onClearTerminal: () => void;
  onOpenShare: () => void;
  onSplitVertical: () => void;
  onSplitHorizontal: () => void;
  onToggleBroadcast: () => void;
  onToggleTouchBar: () => void;
  onClosePane: () => void;
}) {
  const isMobile = useIsMobile();
  const statusColor =
    status === "connected"
      ? "var(--tvx-emerald)"
      : status === "connecting" || status === "awaiting-credentials"
        ? "var(--tvx-warning)"
        : "var(--tvx-danger)";
  return (
    <div
      className={isMobile ? "tvx-no-scrollbar" : undefined}
      style={{
        height: isMobile ? 40 : undefined,
        minHeight: 40,
        padding: isMobile ? "4px 12px" : "5px 12px",
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        flexWrap: isMobile ? "nowrap" : "wrap",
        borderBottom: "1px solid var(--tvx-border-soft)",
        background: "var(--tvx-toolbar-bg)",
        fontSize: 12,
        color: "var(--tvx-muted)",
        rowGap: 6,
        columnGap: 8,
        overflowX: isMobile ? "auto" : "visible",
        minWidth: 0,
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 7,
          minWidth: 0,
          flexShrink: isMobile ? 0 : 1,
        }}
      >
        <span
          aria-label={`Статус: ${status}`}
          title={`Статус: ${status}`}
          style={{
            width: 8,
            height: 8,
            borderRadius: "50%",
            background: statusColor,
            flexShrink: 0,
          }}
        />
        {environment === "prod" && (
          <span style={{ color: "var(--tvx-danger)", fontWeight: 700, fontSize: 11, flexShrink: 0 }}>PROD</span>
        )}
        <span style={{ color: "var(--tvx-text)", fontWeight: 600, whiteSpace: "nowrap" }}>{title}</span>
        {!isMobile && (
          <span
            style={{
              fontFamily: "var(--tvx-mono)",
              fontSize: 11,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              maxWidth: 165,
            }}
            title={routeLabel}
          >
            {routeLabel}
          </span>
        )}
        {latencyMs != null && (
          <span
            style={{
              fontFamily: "var(--tvx-mono)",
              fontSize: 10.5,
              padding: "1px 6px",
              borderRadius: 999,
              background: "var(--tvx-subtle)",
              color: latencyMs < 120 ? "var(--tvx-emerald)" : latencyMs < 350 ? "var(--tvx-amber)" : "var(--tvx-danger)",
              fontWeight: 600,
            }}
            title="Время отклика (RTT)"
          >
            {latencyMs} мс
          </span>
        )}
        {cwd && (
          <button
            type="button"
            onClick={onOpenSftp}
            title="Открыть текущую директорию в SFTP"
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              padding: "2px 8px",
              borderRadius: 6,
              border: "1px solid var(--tvx-accent-border)",
              background: "var(--tvx-accent-soft)",
              color: "var(--tvx-accent)",
              fontFamily: "var(--tvx-mono)",
              fontSize: 11,
              cursor: "pointer",
              maxWidth: isMobile ? 140 : 180,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            <FolderOpen size={11} strokeWidth={1.8} />
            <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{cwd}</span>
          </button>
        )}
        {broadcastEnabled && (
          <span style={{ color: "var(--tvx-accent)", fontWeight: 600 }}>Мультиввод</span>
        )}
      </div>

      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 5,
          flexWrap: isMobile ? "nowrap" : "wrap",
          flexShrink: isMobile ? 0 : 1,
        }}
      >
        <Select
          aria-label="Тема панели"
          size="sm"
          value={themeId}
          onValueChange={onChangeTheme}
          items={themeItems}
        />
        <Button
          size="sm"
          variant={syntaxHighlight ? "filled" : "glass"}
          onClick={onToggleSyntaxHighlight}
          title="Умная подсветка синтаксиса вывода в цвета текущей темы"
        >
          Синтаксис
        </Button>
        <Button
          size="sm"
          variant={historyOpen ? "filled" : "glass"}
          icon={<History size={12} strokeWidth={1.7} />}
          onClick={onToggleHistory}
          title="История и подсказки предыдущих команд"
        >
          История
        </Button>
        <Button size="sm" onClick={onToggleAi}>
          VoxAI
        </Button>
        {kind === "ssh" && (
          <Button size="sm" onClick={onTogglePulse}>
            VoxPulse
          </Button>
        )}
        <Button size="sm" destructive={recording} onClick={onToggleRecording}>
          {recording ? "Стоп .cast" : "Запись"}
        </Button>
        <Button size="sm" onClick={onExportLog} title="Скачать чистый текстовый лог сессии">
          Лог
        </Button>
        <Button size="sm" onClick={onClearTerminal} title="Очистить буфер терминала">
          Очистить
        </Button>
        <Button size="sm" onClick={onOpenShare}>
          Share
        </Button>
        <Button size="sm" onClick={onSplitVertical} title="Вертикальный сплит">
          Сплит ⫿
        </Button>
        <Button size="sm" onClick={onSplitHorizontal} title="Горизонтальный сплит">
          Сплит ⊟
        </Button>
        <Button size="sm" onClick={onToggleBroadcast}>
          {broadcastEnabled ? "Стоп ввод" : "Мультиввод"}
        </Button>
        <Button size="sm" onClick={onToggleTouchBar} title="Сенсорная панель клавиш">
          Клавиши
        </Button>
        <Button size="sm" aria-label="Закрыть панель" onClick={onClosePane}>
          ×
        </Button>
      </div>
    </div>
  );
});

const TerminalPane = memo(function TerminalPane({
  tabId,
  paneId,
  activePaneId,
  session,
  isVisible,
}: {
  tabId: string;
  paneId: string;
  activePaneId: string;
  session: LiveSession;
  isVisible: boolean;
}) {
  const paneRef = useRef<HTMLElement | null>(null);
  const searchBoxRef = useRef<HTMLDivElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const searchRef = useRef<SearchAddon | null>(null);
  const highlighterRef = useRef<TerminalSyntaxHighlighter | null>(null);
  const appliedSyntaxRef = useRef<boolean | null>(null);

  const setActivePane = useTerminvoxStore((s) => s.setActivePane);
  const sendTerminalInput = useTerminvoxStore((s) => s.sendTerminalInput);
  const splitPane = useTerminvoxStore((s) => s.splitPane);
  const closePane = useTerminvoxStore((s) => s.closePane);
  const reconnectSession = useTerminvoxStore((s) => s.reconnectSession);
  const submitPendingCredentials = useTerminvoxStore((s) => s.submitPendingCredentials);
  const openHostModal = useTerminvoxStore((s) => s.openHostModal);
  const openLocationInSftp = useTerminvoxStore((s) => s.openLocationInSftp);
  const toggleBroadcast = useTerminvoxStore((s) => s.toggleBroadcast);
  const broadcastEnabled = useTerminvoxStore((s) => s.broadcastEnabled);
  const setSessionTheme = useTerminvoxStore((s) => s.setSessionTheme);
  const customThemes = useTerminvoxStore((s) => s.snapshot.customThemes);
  const snippets = useTerminvoxStore((s) => s.snapshot.snippets);
  const commandHistory = useTerminvoxStore((s) => s.commandHistory);
  const clearCommandHistory = useTerminvoxStore((s) => s.clearCommandHistory);
  const keys = useTerminvoxStore((s) => s.snapshot.keys);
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
  const [aiOpen, setAiOpen] = useState(false);
  const [aiPrompt, setAiPrompt] = useState("");
  const [aiResult, setAiResult] = useState<{ command: string; explanation: string; risk: string } | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiBusy, setAiBusy] = useState(false);

  // Command history & live autosuggestion state
  const [typedLine, setTypedLine] = useState("");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [selectedSuggestionIdx, setSelectedSuggestionIdx] = useState(0);
  const [dismissedPrefix, setDismissedPrefix] = useState<string | null>(null);
  const [isAltBuffer, setIsAltBuffer] = useState(false);

  const currentLineRef = useRef("");
  const promptEndColRef = useRef<number | null>(null);
  const suggestionsRef = useRef<CommandSuggestion[]>([]);
  const selectedIdxRef = useRef(0);
  const hasMovedSelectionRef = useRef(false);
  const historyOpenRef = useRef(false);
  const popupVisibleRef = useRef(false);
  const applySuggestionRef = useRef<(cmd: string, executeNow: boolean) => void>(() => {});
  const [suggestionAnchor, setSuggestionAnchor] = useState<SuggestionAnchor>({
    placement: "below",
    top: 46,
    left: 14,
    maxWidth: 460,
    maxHeight: 210,
  });

  const [pulseOpen, setPulseOpen] = useState(false);
  const [pulseData, setPulseData] = useState<VoxPulseMetrics | null>(null);
  const [pulseError, setPulseError] = useState<string | null>(null);

  const [shareOpen, setShareOpen] = useState(false);
  const [shareLink, setShareLink] = useState<string | null>(null);
  const [shareError, setShareError] = useState<string | null>(null);

  // Interactive pending credentials state
  const [promptPassword, setPromptPassword] = useState("");
  const [promptKeyId, setPromptKeyId] = useState("");
  const [saveCredentials, setSaveCredentials] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);

  // Dangerous multiline paste protection
  const [dangerousPaste, setDangerousPaste] = useState<string | null>(null);

  // Asciinema v2 .cast recording
  const [recording, setRecording] = useState(false);
  const castStartRef = useRef<number>(0);
  const castEventsRef = useRef<Array<[number, "o", string]>>([]);
  const recordingRef = useRef(false);
  recordingRef.current = recording;

  const [isMobileViewport, setIsMobileViewport] = useState(() => window.innerWidth <= 860);

  useEffect(() => {
    const onResize = () => setIsMobileViewport(window.innerWidth <= 860);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const theme = useMemo(() => getThemeById(session.themeId, customThemes), [session.themeId, customThemes]);
  const themeItems = useMemo(
    () => [...TERMINVOX_THEMES, ...customThemes].map((t) => ({ value: t.id, label: t.name })),
    [customThemes]
  );
  const isFocused = activePaneId === paneId;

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

    for (const snip of snippets) {
      if (snip.deleted) continue;
      const rendered = renderSnippet(snip.script, {}).trim();
      if (!rendered || seen.has(rendered)) continue;
      if (rendered.toLowerCase().startsWith(qLower)) {
        seen.add(rendered);
        prefixMatches.push({ cmd: rendered, source: "snippet", label: snip.name });
      } else if (rendered.toLowerCase().includes(qLower) || snip.name.toLowerCase().includes(qLower)) {
        seen.add(rendered);
        subMatches.push({ cmd: rendered, source: "snippet", label: snip.name });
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
  }, [commandHistory, snippets, typedLine, historyOpen]);

  const showSuggestionPopup =
    isFocused &&
    suggestions.length > 0 &&
    !aiOpen &&
    !searchOpen &&
    (historyOpen || (!isAltBuffer && typedLine.trim().length > 0 && dismissedPrefix !== typedLine));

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

    const inputTopPx = (screenRect.top - paneRect.top) + visibleStartRow * cellH;
    const inputBottomPx = (screenRect.top - paneRect.top) + (visibleCursorY + 1) * cellH;

    const topLimit = Math.max(44, hostRect.top - paneRect.top + 4);
    const bottomLimit = hostRect.bottom - paneRect.top - 4;
    const gap = 8;

    const spaceBelow = bottomLimit - (inputBottomPx + gap);
    const spaceAbove = inputTopPx - gap - topLimit;

    const anchorCol =
      wrappedSpan === 0
        ? (promptEndColRef.current ?? Math.max(0, buf.cursorX - currentLineRef.current.length))
        : 0;
    const rawLeft = (screenRect.left - paneRect.left) + anchorCol * cellW;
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
  }, []);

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

  const applySuggestion = (cmd: string, executeNow: boolean) => {
    const cur = currentLineRef.current;
    const suffix = executeNow ? "\r" : "";
    if (cmd.startsWith(cur)) {
      sendTerminalInput(session.id, cmd.slice(cur.length) + suffix);
    } else {
      sendTerminalInput(session.id, "\x15" + cmd + suffix);
    }

    if (executeNow) {
      useTerminvoxStore.getState().recordCommand(cmd);
      currentLineRef.current = "";
      promptEndColRef.current = null;
      setTypedLine("");
      setHistoryOpen(false);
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
  };

  suggestionsRef.current = suggestions;
  selectedIdxRef.current = Math.min(selectedSuggestionIdx, Math.max(suggestions.length - 1, 0));
  historyOpenRef.current = historyOpen;
  popupVisibleRef.current = showSuggestionPopup;
  applySuggestionRef.current = applySuggestion;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const term = new Terminal({
      cursorBlink,
      fontFamily: '"Geist Mono", "Cascadia Mono", monospace',
      fontSize: terminalFontSize,
      lineHeight: 1.5,
      scrollback: 20000,
      allowProposedApi: true,
      theme: {
        background: theme.background,
        foreground: theme.foreground,
        cursor: theme.cursor,
        cursorAccent: theme.cursorAccent,
        selectionBackground: theme.selectionBackground,
        black: theme.black,
        red: theme.red,
        green: theme.green,
        yellow: theme.yellow,
        blue: theme.blue,
        magenta: theme.magenta,
        cyan: theme.cyan,
        white: theme.white,
        brightBlack: theme.brightBlack,
        brightRed: theme.brightRed,
        brightGreen: theme.brightGreen,
        brightYellow: theme.brightYellow,
        brightBlue: theme.brightBlue,
        brightMagenta: theme.brightMagenta,
        brightCyan: theme.brightCyan,
        brightWhite: theme.brightWhite,
      },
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
        // Block invalid or unsafe URI schemes (javascript:, file:, etc.)
      }
    });
    term.loadAddon(fit);
    term.loadAddon(search);
    term.loadAddon(links);
    term.open(el);

    let webglAddon: WebglAddon | null = null;
    try {
      webglAddon = new WebglAddon();
      webglAddon.onContextLoss(() => {
        webglAddon?.dispose();
        webglAddon = null;
      });
      term.loadAddon(webglAddon);
    } catch {
      webglAddon?.dispose();
      webglAddon = null;
    }

    fit.fit();
    termRef.current = term;
    fitRef.current = fit;
    searchRef.current = search;

    const initialSyntax = useTerminvoxStore.getState().terminalSyntaxHighlight;
    const highlighter = new TerminalSyntaxHighlighter({ enabled: initialSyntax });
    highlighterRef.current = highlighter;
    appliedSyntaxRef.current = initialSyntax;

    // Replay captured output (banner, initial prompt, prior scrollback across split remounts)
    const existingOutput = getSessionBuffer(session.id);
    if (existingOutput) {
      term.write(highlighter.processChunk(existingOutput, false));
    }

    const onDomPaste = (e: ClipboardEvent) => {
      const text = e.clipboardData?.getData("text") || "";
      if (text.includes("\n") && /(rm\s+-rf|mkfs|dd\s+if=|sudo\s+rm|shutdown|reboot)/i.test(text)) {
        e.preventDefault();
        e.stopPropagation();
        setDangerousPaste(text);
      }
    };
    el.addEventListener("paste", onDomPaste, true);

    term.attachCustomKeyEventHandler((ev) => {
      if (ev.type !== "keydown") return true;
      const list = suggestionsRef.current;
      const visible = popupVisibleRef.current && list.length > 0;
      if (!visible) return true;

      if (ev.key === "Tab" && !ev.shiftKey && !ev.ctrlKey && !ev.altKey && !ev.metaKey) {
        ev.preventDefault();
        const item = list[Math.min(selectedIdxRef.current, list.length - 1)];
        if (item) applySuggestionRef.current(item.cmd, false);
        return false;
      }
      if (ev.key === "ArrowRight" && !ev.shiftKey && !ev.ctrlKey && !ev.altKey && !ev.metaKey) {
        const item = list[Math.min(selectedIdxRef.current, list.length - 1)];
        if (item && currentLineRef.current.length > 0 && item.cmd.startsWith(currentLineRef.current)) {
          ev.preventDefault();
          applySuggestionRef.current(item.cmd, false);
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
        if (item) applySuggestionRef.current(item.cmd, historyOpenRef.current);
        hasMovedSelectionRef.current = false;
        return false;
      }
      if (ev.key === "Escape") {
        ev.preventDefault();
        setDismissedPrefix(currentLineRef.current);
        setHistoryOpen(false);
        return false;
      }
      return true;
    });

    const dataSub = term.onData((rawData) => {
      const data = applyTouchModifiers(session.id, rawData);
      sendTerminalInput(session.id, data);
      if (data.startsWith("\x1b")) return;

      let line = currentLineRef.current;
      let changed = false;
      for (const ch of data) {
        if (ch === "\r" || ch === "\n") {
          const submitted = line.trim();
          if (submitted && term.buffer.active.type !== "alternate") {
            useTerminvoxStore.getState().recordCommand(submitted);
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
    });

    const bufferSub = term.buffer.onBufferChange((buf) => {
      setIsAltBuffer(buf.type === "alternate");
    });

    let anchorRaf: number | null = null;
    const scheduleAnchorUpdate = () => {
      if (!popupVisibleRef.current || anchorRaf !== null) return;
      anchorRaf = requestAnimationFrame(() => {
        anchorRaf = null;
        recomputeAnchor();
      });
    };
    const cursorSub = term.onCursorMove(scheduleAnchorUpdate);

    const unsubStream = subscribeSessionData(session.id, (chunk) => {
      term.write(highlighter.processChunk(chunk, term.buffer.active.type === "alternate"));
      if (recordingRef.current) {
        const dt = (performance.now() - castStartRef.current) / 1000;
        castEventsRef.current.push([Number(dt.toFixed(4)), "o", chunk]);
      }
    });

    let resizeRaf: number | null = null;
    const resizeObs = new ResizeObserver(() => {
      if (el.clientWidth === 0 || el.clientHeight === 0) return;
      if (resizeRaf !== null) return;
      resizeRaf = requestAnimationFrame(() => {
        resizeRaf = null;
        if (el.clientWidth === 0 || el.clientHeight === 0) return;
        try {
          fit.fit();
          backend.resizeTerminal(session.id, term.cols, term.rows);
          scheduleAnchorUpdate();
        } catch {
          // Ignore transient zero-size layout ticks
        }
      });
    });
    resizeObs.observe(el);

    return () => {
      if (resizeRaf !== null) cancelAnimationFrame(resizeRaf);
      if (anchorRaf !== null) cancelAnimationFrame(anchorRaf);
      el.removeEventListener("paste", onDomPaste, true);
      resizeObs.disconnect();
      unsubStream();
      cursorSub.dispose();
      bufferSub.dispose();
      dataSub.dispose();
      highlighter.reset();
      highlighterRef.current = null;
      appliedSyntaxRef.current = null;
      webglAddon?.dispose();
      webglAddon = null;
      termRef.current = null;
      fitRef.current = null;
      searchRef.current = null;
      castEventsRef.current = [];
      term.dispose();
    };
  }, [session.id]);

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

  // Refit & sync PTY geometry when hidden keep-alive tab/section becomes visible again
  useEffect(() => {
    if (!isVisible || !fitRef.current || !termRef.current || !containerRef.current) return;
    const raf = requestAnimationFrame(() => {
      const el = containerRef.current;
      if (!el || el.clientWidth === 0 || el.clientHeight === 0) return;
      try {
        fitRef.current?.fit();
        if (termRef.current) {
          backend.resizeTerminal(session.id, termRef.current.cols, termRef.current.rows);
        }
      } catch {
        // Ignore transient layout tick
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [isVisible, session.id]);

  // Live theme / font / cursor updates without resetting buffer
  useEffect(() => {
    if (!termRef.current) return;
    termRef.current.options.fontSize = terminalFontSize;
    termRef.current.options.cursorBlink = cursorBlink;
    termRef.current.options.theme = {
      background: theme.background,
      foreground: theme.foreground,
      cursor: theme.cursor,
      cursorAccent: theme.cursorAccent,
      selectionBackground: theme.selectionBackground,
      black: theme.black,
      red: theme.red,
      green: theme.green,
      yellow: theme.yellow,
      blue: theme.blue,
      magenta: theme.magenta,
      cyan: theme.cyan,
      white: theme.white,
      brightBlack: theme.brightBlack,
      brightRed: theme.brightRed,
      brightGreen: theme.brightGreen,
      brightYellow: theme.brightYellow,
      brightBlue: theme.brightBlue,
      brightMagenta: theme.brightMagenta,
      brightCyan: theme.brightCyan,
      brightWhite: theme.brightWhite,
    };
    fitRef.current?.fit();
  }, [theme, terminalFontSize, cursorBlink]);

  // Pane keyboard shortcuts (Ctrl+F search, Ctrl+I VoxAI, Ctrl++/-/0 zoom)
  useEffect(() => {
    if (!isFocused || !isVisible) return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const lower = e.key.toLowerCase();
      if (lower === "f") {
        e.preventDefault();
        setSearchOpen((v) => !v);
      } else if (lower === "i") {
        e.preventDefault();
        setAiOpen((v) => !v);
      } else if (e.key === "=" || e.key === "+") {
        e.preventDefault();
        setTerminalFontSize(useTerminvoxStore.getState().terminalFontSize + 1);
      } else if (e.key === "-") {
        e.preventDefault();
        setTerminalFontSize(useTerminvoxStore.getState().terminalFontSize - 1);
      } else if (e.key === "0") {
        e.preventDefault();
        setTerminalFontSize(14);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isFocused, isVisible, setTerminalFontSize]);

  useEffect(() => {
    if (!searchOpen) return;
    const raf = requestAnimationFrame(() => {
      searchBoxRef.current?.querySelector("input")?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [searchOpen]);

  const toggleRecording = () => {
    if (!recording) {
      castStartRef.current = performance.now();
      castEventsRef.current = [];
      setRecording(true);
    } else {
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
      const blob = new Blob([lines], { type: "application/x-asciicast" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${session.title.replace(/[^a-zA-Z0-9_-]/g, "_")}.cast`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  };

  const loadPulse = async () => {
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
  };

  const handleAskAi = async () => {
    if (!aiPrompt.trim()) return;
    setAiBusy(true);
    setAiError(null);
    try {
      const res = await backend.askVoxAi({
        provider: voxAiConfig.provider,
        apiKey: voxAiConfig.apiKey || undefined,
        endpoint: voxAiConfig.endpoint || undefined,
        model: voxAiConfig.model || undefined,
        prompt: aiPrompt,
      });
      setAiResult(res);
    } catch (err) {
      setAiError(err instanceof Error ? err.message : String(err));
    } finally {
      setAiBusy(false);
    }
  };

  const handleCreateShare = async (mode: "read-only" | "read-write") => {
    setShareError(null);
    try {
      const res = await backend.createMultiplayerRoom(session.id, mode);
      setShareLink(`${window.location.origin}/?room=${encodeURIComponent(res.roomId)}`);
    } catch (err) {
      setShareError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleOpenSftp = useCallback(() => openLocationInSftp(session.id), [openLocationInSftp, session.id]);
  const handleChangeTheme = useCallback((val: string) => setSessionTheme(session.id, val), [setSessionTheme, session.id]);
  const handleToggleSyntaxHighlight = useCallback(
    () => setTerminalSyntaxHighlight(!useTerminvoxStore.getState().terminalSyntaxHighlight),
    [setTerminalSyntaxHighlight]
  );
  const handleToggleHistory = useCallback(() => {
    setHistoryOpen((v) => !v);
    setSelectedSuggestionIdx(0);
    termRef.current?.focus();
  }, []);
  const handleToggleAi = useCallback(() => setAiOpen((v) => !v), []);
  const handleTogglePulse = useCallback(() => {
    setPulseOpen((prev) => {
      const next = !prev;
      if (next) void loadPulse();
      return next;
    });
  }, [session.id, session.kind]);
  const handleToggleRecording = useCallback(() => toggleRecording(), [recording, session.id, session.title]);
  const handleExportLog = useCallback(() => {
    const rawBuf = getSessionBuffer(session.id);
    const cleanText = rawBuf
      .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
      .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "");
    const blob = new Blob([cleanText], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${session.title.replace(/[^a-zA-Z0-9_-]/g, "_")}.log`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, [session.id, session.title]);
  const handleClearTerminal = useCallback(() => {
    clearSessionScrollback(session.id);
    termRef.current?.clear();
    highlighterRef.current?.reset();
    termRef.current?.focus();
  }, [session.id]);
  const handleOpenShare = useCallback(() => setShareOpen(true), []);
  const handleSplitVertical = useCallback(() => void splitPane(paneId, "vertical"), [splitPane, paneId]);
  const handleSplitHorizontal = useCallback(() => void splitPane(paneId, "horizontal"), [splitPane, paneId]);
  const handleToggleTouchBar = useCallback(() => setTouchBarForced(!touchBarForced), [setTouchBarForced, touchBarForced]);
  const handleClosePane = useCallback(() => void closePane(paneId), [closePane, paneId]);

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
        borderTop: session.environment === "prod" ? "2px solid var(--tvx-danger)" : "2px solid transparent",
        minWidth: 0,
        minHeight: 0,
      }}
    >
      {/* Pane Toolbar (memoized to prevent keystroke re-renders) */}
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
        syntaxHighlight={terminalSyntaxHighlight}
        historyOpen={historyOpen}
        recording={recording}
        broadcastEnabled={broadcastEnabled}
        onOpenSftp={handleOpenSftp}
        onChangeTheme={handleChangeTheme}
        onToggleSyntaxHighlight={handleToggleSyntaxHighlight}
        onToggleHistory={handleToggleHistory}
        onToggleAi={handleToggleAi}
        onTogglePulse={handleTogglePulse}
        onToggleRecording={handleToggleRecording}
        onExportLog={handleExportLog}
        onClearTerminal={handleClearTerminal}
        onOpenShare={handleOpenShare}
        onSplitVertical={handleSplitVertical}
        onSplitHorizontal={handleSplitHorizontal}
        onToggleBroadcast={toggleBroadcast}
        onToggleTouchBar={handleToggleTouchBar}
        onClosePane={handleClosePane}
      />

      {/* Connecting / Error / Closed Recovery Banners */}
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
          <div style={{ display: "flex", gap: 6 }}>
            <Button size="sm" variant="filled" onClick={() => void reconnectSession(paneId)}>
              Переподключиться
            </Button>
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

      {/* Optional Ctrl+F Search Bar */}
      {searchOpen && (
        <div
          ref={searchBoxRef}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              setSearchOpen(false);
              termRef.current?.focus();
            } else if (e.key === "Enter" && searchTerm) {
              e.preventDefault();
              if (e.shiftKey) {
                searchRef.current?.findPrevious(searchTerm);
              } else {
                searchRef.current?.findNext(searchTerm);
              }
            }
          }}
          style={{
            padding: "6px 14px",
            background: "var(--tvx-surface)",
            borderBottom: "1px solid var(--tvx-border)",
            display: "flex",
            gap: 8,
            alignItems: "center",
          }}
        >
          <Input
            aria-label="Поиск в терминале"
            size="sm"
            value={searchTerm}
            onValueChange={(v) => {
              setSearchTerm(v);
              if (v) searchRef.current?.findNext(v);
            }}
            placeholder="Поиск по выводу терминала (Enter / Shift+Enter / Esc)..."
          />
          <Button size="sm" onClick={() => searchTerm && searchRef.current?.findPrevious(searchTerm)}>
            Назад
          </Button>
          <Button size="sm" onClick={() => searchTerm && searchRef.current?.findNext(searchTerm)}>
            Далее
          </Button>
          <Button
            size="sm"
            onClick={() => {
              setSearchOpen(false);
              termRef.current?.focus();
            }}
          >
            Закрыть
          </Button>
        </div>
      )}

      {/* Interactive Auth Prompt if host had no saved password/key */}
      {session.status === "awaiting-credentials" && session.pendingAuthHost && (
        <div
          style={{
            position: "absolute",
            inset: isMobileViewport ? 12 : 40,
            zIndex: 20,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            background: "var(--tvx-overlay)",
            padding: isMobileViewport ? 10 : 16,
            overflowY: "auto",
          }}
        >
          <Glass variant="regular" style={{ width: 400, maxWidth: "100%", borderRadius: 18, padding: 20, display: "flex", flexDirection: "column", gap: 12 }}>
            <div>
              <h3 style={{ fontSize: 16, fontWeight: 600 }}>Аутентификация: {session.title}</h3>
              <p style={{ fontSize: 12.5, color: "var(--tvx-muted)", marginTop: 4 }}>
                Для этого сервера не заданы учётные данные. Введите пароль или выберите SSH-ключ из Keychain.
              </p>
            </div>
            {keys.filter((k) => !k.deleted).length > 0 && (
              <Select
                aria-label="SSH-ключ"
                size="sm"
                value={promptKeyId}
                onValueChange={setPromptKeyId}
                items={[
                  { value: "", label: "Использовать пароль ниже" },
                  ...keys.filter((k) => !k.deleted).map((k) => ({ value: k.id, label: k.label })),
                ]}
              />
            )}
            <Input
              aria-label="Пароль SSH"
              type="password"
              size="sm"
              value={promptPassword}
              onValueChange={setPromptPassword}
              placeholder="Пароль или passphrase..."
            />
            {session.hostId && (
              <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, color: "var(--tvx-text-secondary)", cursor: "pointer" }}>
                <Checkbox checked={saveCredentials} onCheckedChange={setSaveCredentials} />
                <span>Сохранить в зашифрованном сейфе для этого хоста</span>
              </label>
            )}
            {authError && <div style={{ fontSize: 12, color: "var(--tvx-danger)" }}>{authError}</div>}
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <Button size="sm" onClick={() => void closePane(paneId)}>
                Отмена
              </Button>
              <Button
                size="sm"
                variant="filled"
                loading={authBusy}
                onClick={async () => {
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
              >
                Войти
              </Button>
            </div>
          </Glass>
        </div>
      )}

      {/* Real xterm.js Canvas */}
      <div
        ref={containerRef}
        className="tvx-xterm-host"
        style={{ flex: 1, minHeight: 0, width: "100%", overflow: "hidden", contain: "layout style" }}
      />

      {/* Live Command History & Autosuggestions Popover */}
      {showSuggestionPopup && (
        <div
          role="listbox"
          aria-label="Подсказки команд"
          data-placement={suggestionAnchor.placement}
          style={{
            position: "absolute",
            ...(suggestionAnchor.top !== undefined ? { top: suggestionAnchor.top } : {}),
            ...(suggestionAnchor.bottom !== undefined ? { bottom: suggestionAnchor.bottom } : {}),
            ...(suggestionAnchor.left !== undefined ? { left: suggestionAnchor.left } : {}),
            ...(suggestionAnchor.right !== undefined ? { right: suggestionAnchor.right } : {}),
            width: "max-content",
            minWidth: Math.min(260, suggestionAnchor.maxWidth),
            maxWidth: suggestionAnchor.maxWidth,
            maxHeight: suggestionAnchor.maxHeight,
            overflowY: "auto",
            zIndex: 22,
            background: "var(--tvx-surface)",
            border: "1px solid var(--tvx-border)",
            borderRadius: 10,
            padding: 5,
            boxShadow: "0 12px 32px rgba(0, 0, 0, 0.35)",
            display: "flex",
            flexDirection: "column",
            gap: 2,
          }}
        >
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 10,
              padding: "2px 6px 4px",
              fontSize: 11,
              color: "var(--tvx-muted)",
            }}
          >
            <span>
              {historyOpen && typedLine.trim().length === 0
                ? `Недавние команды (${suggestions.length})`
                : "Подсказки · Tab / → дополнить · ↑↓ выбор · Esc"}
            </span>
            <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
              {historyOpen && commandHistory.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    clearCommandHistory();
                    setHistoryOpen(false);
                  }}
                  style={{
                    border: "none",
                    background: "transparent",
                    color: "var(--tvx-danger)",
                    fontSize: 11,
                    cursor: "pointer",
                  }}
                >
                  Очистить
                </button>
              )}
              <button
                type="button"
                aria-label="Скрыть подсказки"
                title="Скрыть подсказки (Esc)"
                onMouseDown={(e) => {
                  e.preventDefault();
                  setDismissedPrefix(currentLineRef.current);
                  setHistoryOpen(false);
                  termRef.current?.focus();
                }}
                style={{
                  border: "none",
                  background: "transparent",
                  color: "var(--tvx-muted)",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  padding: 2,
                  borderRadius: 4,
                  cursor: "pointer",
                }}
              >
                <X size={12} strokeWidth={1.8} />
              </button>
            </div>
          </div>
          {suggestions.map((item, idx) => {
            const active = idx === Math.min(selectedSuggestionIdx, suggestions.length - 1);
            return (
              <div
                key={`${item.source}-${item.cmd}`}
                role="option"
                aria-selected={active}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  padding: "5px 8px",
                  borderRadius: 8,
                  background: active ? "var(--tvx-accent-soft)" : "transparent",
                  border: active ? "1px solid var(--tvx-accent-border)" : "1px solid transparent",
                }}
              >
                <button
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    applySuggestion(item.cmd, false);
                  }}
                  style={{
                    flex: 1,
                    minWidth: 0,
                    border: "none",
                    background: "transparent",
                    textAlign: "left",
                    cursor: "pointer",
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    color: "var(--tvx-text)",
                    fontFamily: "var(--tvx-mono)",
                    fontSize: 12,
                  }}
                >
                  <span
                    style={{
                      fontFamily: "var(--tvx-sans)",
                      fontSize: 10.5,
                      fontWeight: 600,
                      padding: "1px 6px",
                      borderRadius: 5,
                      background: "var(--tvx-subtle)",
                      color: item.source === "history" ? "var(--tvx-accent)" : "var(--tvx-muted)",
                      flexShrink: 0,
                    }}
                  >
                    {item.source === "history" ? "История" : item.source === "snippet" ? item.label || "Сниппет" : "Шаблон"}
                  </span>
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{item.cmd}</span>
                </button>
                <button
                  type="button"
                  title="Выполнить сразу"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    applySuggestion(item.cmd, true);
                  }}
                  style={{
                    border: "1px solid var(--tvx-border)",
                    background: "var(--tvx-elevated)",
                    color: "var(--tvx-text-secondary)",
                    borderRadius: 6,
                    padding: "2px 7px",
                    fontSize: 11,
                    cursor: "pointer",
                    flexShrink: 0,
                  }}
                >
                  ↵
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* Touch Accessory Bar on mobile or forced */}
      {(isMobileViewport || touchBarForced) && isFocused && <TouchTerminalBar sessionId={session.id} />}

      {/* Ctrl+I VoxAI Popover */}
      {aiOpen && (
        <div style={{ position: "absolute", bottom: 18, left: 18, right: 18, zIndex: 25 }}>
          <Glass variant="regular" style={{ borderRadius: 16, padding: 14, display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <div style={{ flex: 1 }}>
                <Input
                  aria-label="Запрос к VoxAI"
                  size="sm"
                  value={aiPrompt}
                  onValueChange={setAiPrompt}
                  placeholder="Опишите задачу (например: найди процессы на порту 8080)..."
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void handleAskAi();
                  }}
                />
              </div>
              <Button size="sm" variant="filled" loading={aiBusy} onClick={() => void handleAskAi()}>
                Сгенерировать
              </Button>
              <Button size="sm" onClick={() => setAiOpen(false)}>
                Скрыть
              </Button>
            </div>
            {aiError && <div style={{ fontSize: 12, color: "var(--tvx-danger)" }}>{aiError}</div>}
            {aiResult && (
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  padding: "8px 12px",
                  borderRadius: 10,
                  background: "var(--tvx-surface)",
                  border: "1px solid var(--tvx-border)",
                  gap: 12,
                }}
              >
                <div>
                  <div style={{ fontFamily: "var(--tvx-mono)", fontSize: 12.5, color: "var(--tvx-emerald)" }}>
                    {aiResult.command}
                  </div>
                  <div style={{ fontSize: 12, color: "var(--tvx-muted)", marginTop: 2 }}>{aiResult.explanation}</div>
                </div>
                <Button
                  size="sm"
                  variant="filled"
                  onClick={() => {
                    sendTerminalInput(session.id, aiResult.command);
                    setAiOpen(false);
                  }}
                >
                  Вставить
                </Button>
              </div>
            )}
          </Glass>
        </div>
      )}

      {/* On-Demand VoxPulse Telemetry Slide-over */}
      {pulseOpen && (
        <div style={{ position: "absolute", top: 48, right: 14, width: 300, zIndex: 25 }}>
          <Glass variant="regular" style={{ borderRadius: 16, padding: 14, display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <span style={{ fontWeight: 600, fontSize: 13.5 }}>VoxPulse Телеметрия</span>
              <Button size="sm" onClick={() => void loadPulse()}>
                Обновить
              </Button>
            </div>
            {pulseError && <div style={{ fontSize: 12, color: "var(--tvx-danger)" }}>{pulseError}</div>}
            {pulseData && (
              <div style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: 12.5 }}>
                <div style={{ display: "flex", justifyContent: "space-between" }}>
                  <span style={{ color: "var(--tvx-muted)" }}>Загрузка CPU</span>
                  <span style={{ fontFamily: "var(--tvx-mono)" }}>{pulseData.cpuPercent}%</span>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between" }}>
                  <span style={{ color: "var(--tvx-muted)" }}>ОЗУ (RAM)</span>
                  <span style={{ fontFamily: "var(--tvx-mono)" }}>
                    {pulseData.memUsedMb} / {pulseData.memTotalMb} МБ
                  </span>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between" }}>
                  <span style={{ color: "var(--tvx-muted)" }}>Диск ({pulseData.diskMount})</span>
                  <span style={{ fontFamily: "var(--tvx-mono)" }}>{pulseData.diskUsedPercent}%</span>
                </div>
                <div style={{ fontSize: 11.5, color: "var(--tvx-muted)" }}>Uptime: {pulseData.uptimeText}</div>
                {pulseData.containers.length > 0 && (
                  <div style={{ borderTop: "1px solid var(--tvx-border)", paddingTop: 8 }}>
                    <div style={{ fontWeight: 600, marginBottom: 4 }}>Docker ({pulseData.containers.length})</div>
                    {pulseData.containers.map((c) => (
                      <div key={c.name} style={{ fontFamily: "var(--tvx-mono)", fontSize: 11.5, color: "var(--tvx-text-secondary)" }}>
                        {c.name} — {c.status}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </Glass>
        </div>
      )}

      {/* MitM / Unknown Host Key Verification Dialog */}
      {session.pendingMitmCheck && (
        <Dialog
          open
          dismissible={false}
          title={
            session.pendingMitmCheck.isMismatch
              ? "Внимание: ключ удалённого сервера изменился (MitM)"
              : "Подтвердите отпечаток нового SSH-сервера"
          }
          description={`Сервер ${session.pendingMitmCheck.host.address} предъявил отпечаток ${session.pendingMitmCheck.fingerprintSha256}. Доверять этому ключу и сохранить в Known Hosts?`}
          actions={
            <>
              <Button onClick={() => void closePane(paneId)}>Отключиться</Button>
              <Button
                variant="filled"
                destructive={session.pendingMitmCheck.isMismatch}
                onClick={() => {
                  const host = session.pendingMitmCheck!.host;
                  void openHostSession(host, { trustCurrentKey: true, targetPaneId: paneId });
                }}
              >
                Доверять и подключиться
              </Button>
            </>
          }
        />
      )}

      {/* Dangerous Multiline Paste Safety Dialog */}
      {dangerousPaste && (
        <Dialog
          open
          onOpenChange={(o) => {
            if (!o) setDangerousPaste(null);
          }}
          title="Внимание: потенциально опасная многострочная вставка"
          description={`Буфер содержит команды удаления/перезагрузки в несколько строк:\n${dangerousPaste.slice(0, 140)}`}
          actions={
            <>
              <Button onClick={() => setDangerousPaste(null)}>Отменить вставку</Button>
              <Button
                variant="filled"
                destructive
                onClick={() => {
                  sendTerminalInput(session.id, dangerousPaste);
                  setDangerousPaste(null);
                }}
              >
                Всё равно вставить
              </Button>
            </>
          }
        />
      )}

      {/* Multiplayer E2EE Share Modal */}
      <Modal
        open={shareOpen}
        onOpenChange={setShareOpen}
        title="Совместная сессия (Multiplayer)"
        size="sm"
        footer={<Button onClick={() => setShareOpen(false)}>Закрыть</Button>}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <p style={{ fontSize: 13, color: "var(--tvx-muted)" }}>
            Поделитесь живым потоком терминала с коллегой в реальном времени.
          </p>
          <div style={{ display: "flex", gap: 8 }}>
            <Button onClick={() => void handleCreateShare("read-only")}>Ссылка (Только чтение)</Button>
            <Button variant="filled" onClick={() => void handleCreateShare("read-write")}>
              Ссылка (Co-Pilot ввод)
            </Button>
          </div>
          {shareError && <div style={{ fontSize: 12, color: "var(--tvx-danger)" }}>{shareError}</div>}
          {shareLink && <Input aria-label="Ссылка на комнату" value={shareLink} readOnly />}
        </div>
      </Modal>
    </section>
  );
});

function SplitLeafRenderer({
  tabId,
  paneId,
  activePaneId,
  sessionId,
  isVisible,
}: {
  tabId: string;
  paneId: string;
  activePaneId: string;
  sessionId: string;
  isVisible: boolean;
}) {
  const session = useTerminvoxStore((s) => s.sessions[sessionId]);
  if (!session) return null;
  return <TerminalPane tabId={tabId} paneId={paneId} activePaneId={activePaneId} session={session} isVisible={isVisible} />;
}

function SplitTreeRenderer({
  tabId,
  activePaneId,
  node,
  isVisible,
}: {
  tabId: string;
  activePaneId: string;
  node: SplitNode;
  isVisible: boolean;
}) {
  const updateSplitRatio = useTerminvoxStore((s) => s.updateSplitRatio);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
    };
  }, []);

  if (node.kind === "leaf") {
    return (
      <SplitLeafRenderer
        tabId={tabId}
        paneId={node.paneId}
        activePaneId={activePaneId}
        sessionId={node.sessionId}
        isVisible={isVisible}
      />
    );
  }

  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    dragCleanupRef.current?.();
    const box = containerRef.current;
    if (!box) return;
    const rect = box.getBoundingClientRect();
    const onMove = (mv: MouseEvent) => {
      const ratio =
        node.direction === "vertical"
          ? (mv.clientX - rect.left) / Math.max(rect.width, 1)
          : (mv.clientY - rect.top) / Math.max(rect.height, 1);
      updateSplitRatio(tabId, node.id, ratio);
    };
    const cleanup = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", cleanup);
      dragCleanupRef.current = null;
    };
    dragCleanupRef.current = cleanup;
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", cleanup);
  };

  const isVertical = node.direction === "vertical";

  return (
    <div
      ref={containerRef}
      style={{
        flex: 1,
        display: "flex",
        flexDirection: isVertical ? "row" : "column",
        minWidth: 0,
        minHeight: 0,
        height: "100%",
      }}
    >
      <div style={{ flex: node.ratio, display: "flex", minWidth: 0, minHeight: 0 }}>
        <SplitTreeRenderer tabId={tabId} activePaneId={activePaneId} node={node.first} isVisible={isVisible} />
      </div>
      <div
        role="separator"
        aria-orientation={isVertical ? "vertical" : "horizontal"}
        onMouseDown={startResize}
        style={{
          width: isVertical ? 4 : "100%",
          height: isVertical ? "100%" : 4,
          background: "var(--tvx-border)",
          cursor: isVertical ? "col-resize" : "row-resize",
          flexShrink: 0,
        }}
      />
      <div style={{ flex: 1 - node.ratio, display: "flex", minWidth: 0, minHeight: 0 }}>
        <SplitTreeRenderer tabId={tabId} activePaneId={activePaneId} node={node.second} isVisible={isVisible} />
      </div>
    </div>
  );
}

export function TerminalWorkspace() {
  const isMobile = useIsMobile();
  const tabs = useTerminvoxStore((s) => s.tabs);
  const activeTabId = useTerminvoxStore((s) => s.activeTabId);
  const section = useTerminvoxStore((s) => s.section);
  const setActiveTab = useTerminvoxStore((s) => s.setActiveTab);
  const closeTab = useTerminvoxStore((s) => s.closeTab);
  const openLocalShell = useTerminvoxStore((s) => s.openLocalShell);
  const setSection = useTerminvoxStore((s) => s.setSection);
  const setPaletteOpen = useTerminvoxStore((s) => s.setPaletteOpen);
  const saveWorkspacePreset = useTerminvoxStore((s) => s.saveWorkspacePreset);

  const [newShellChoice, setNewShellChoice] = useState<"auto" | "pwsh" | "cmd" | "wsl" | "bash" | "zsh">("auto");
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
          <Button onClick={() => setSection("hosts")}>Перейти к Хостам</Button>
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
        paddingTop: isMobile ? "calc(50px + var(--tvx-safe-top))" : "calc(56px + var(--tvx-safe-top))",
        paddingBottom: isMobile ? "calc(62px + var(--tvx-safe-bottom))" : "var(--tvx-safe-bottom)",
        display: "flex",
        flexDirection: "column",
      }}
    >
      {/* Workspace Tab Strip */}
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
        <div className="tvx-no-scrollbar" style={{ display: "flex", alignItems: "center", gap: 6, overflowX: "auto", minWidth: 0 }}>
          {tabs.map((tab) => {
            const isActive = tab.id === activeTab.id;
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
                <button
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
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
          <Button size="sm" style={{ whiteSpace: "nowrap", flexShrink: 0 }} onClick={() => void openLocalShell("auto")}>
            + Вкладка
          </Button>
          <Button size="sm" style={{ whiteSpace: "nowrap", flexShrink: 0 }} onClick={() => setPaletteOpen(true)}>
            {isMobile ? "+ Хост" : "+ Хост (⌘K)"}
          </Button>
        </div>

        {leafCount > 1 && (
          <Button
            size="sm"
            onClick={() => {
              void saveWorkspacePreset(activeTab.title);
            }}
          >
            Сохранить Workspace
          </Button>
        )}
      </div>

      {/* Keep-Alive Tab Canvases (switching tabs preserves live xterm buffers & state) */}
      <div style={{ flex: 1, minHeight: 0, position: "relative" }}>
        {tabs.map((tab) => {
          const isTabActive = tab.id === activeTab.id;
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
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}
