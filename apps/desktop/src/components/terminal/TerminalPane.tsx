import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Terminal } from "@xterm/xterm";
import { Button } from "glisse";
import { TERMINVOX_THEMES, getThemeById } from "@terminvox/core";
import { useIsMobile } from "../../hooks/useIsMobile";
import {
  getSessionBuffer,
  useTerminvoxStore,
  type LiveSession,
} from "../../store/useTerminvoxStore";
import { downloadTextFile } from "../../utils/downloadBlob";
import { TouchTerminalBar } from "../TouchTerminalBar";
import { CommandSuggestionContainer, type SuggestionController } from "./CommandSuggestionContainer";
import {
  DangerousPasteDialog,
  InlineSnippetPicker,
  InteractiveAuthOverlay,
  MitmVerificationDialog,
  ShareSessionModal,
  TerminalSearchBar,
  VoxAiDrawer,
  VoxPulsePanel,
} from "./TerminalOverlays";
import { TerminalPaneToolbar } from "./TerminalPaneToolbar";
import { useCastRecorder, useSessionShare, useVoxAiSession, useVoxPulsePoller } from "./useTerminalPaneTools";
import { useXtermInstance } from "./useXtermInstance";
import { isDangerousPaste, stripAnsi } from "./xtermHelpers";

const CastReplayModal = lazy(() =>
  import("./CastReplayModal").then((m) => ({ default: m.CastReplayModal }))
);

export const TerminalPane = memo(function TerminalPane({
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
  const suggestionCtrlRef = useRef<SuggestionController | null>(null);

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
  const [historyOpen, setHistoryOpen] = useState(false);
  const [promptPassword, setPromptPassword] = useState("");
  const [promptKeyId, setPromptKeyId] = useState("");
  const [saveCredentials, setSaveCredentials] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);
  const [dangerousPaste, setDangerousPaste] = useState<string | null>(null);
  const [snippetPickerOpen, setSnippetPickerOpen] = useState(false);
  const [replayOpen, setReplayOpen] = useState(false);
  const [autoReconnectLeft, setAutoReconnectLeft] = useState<number | null>(null);

  useEffect(() => {
    setAutoReconnectLeft(null);
  }, [session.id]);

  const isMobileViewport = useIsMobile(860);
  const theme = useMemo(() => getThemeById(session.themeId, customThemes), [session.themeId, customThemes]);
  const themeItems = useMemo(
    () => [...TERMINVOX_THEMES, ...customThemes].map((t) => ({ value: t.id, label: t.name })),
    [customThemes]
  );

  const { recording, lastCastText, toggleRecording, recordResize, recordOutput, resetCastBuffer } =
    useCastRecorder(termRef, session.title);
  const { pulseOpen, setPulseOpen, togglePulse, pulseData, pulseError, loadPulse } =
    useVoxPulsePoller(session.id, session.kind, isVisible);
  const { aiOpen, setAiOpen, toggleAi, aiPrompt, setAiPrompt, aiResult, aiError, aiBusy, runAiRequest } =
    useVoxAiSession(termRef, session.osHint, voxAiConfig);
  const { shareOpen, setShareOpen, shareLink, shareError, handleCreateShare } =
    useSessionShare(session.id);

  const { searchMatch, executeSearch, clearSearch, runPasteWithSafety, clearTerminal } = useXtermInstance({
    sessionId: session.id,
    sessionStatus: session.status,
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
    onDangerousPaste: setDangerousPaste,
    onRecordOutput: recordOutput,
    onRecordResize: recordResize,
    onResetCast: resetCastBuffer,
  });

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
            clearSearch();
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
    clearSearch,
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
    setAiOpen,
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
        clearSearch();
        termRef.current?.focus();
      }
      return !v;
    });
  }, [clearSearch]);
  const handleExportLog = useCallback(() => {
    const cleanText = stripAnsi(getSessionBuffer(session.id));
    downloadTextFile(`${session.title.replace(/[^a-zA-Z0-9_-]/g, "_")}.log`, cleanText);
  }, [session.id, session.title]);
  const handleExportRawLog = useCallback(() => {
    const rawText = getSessionBuffer(session.id);
    downloadTextFile(`${session.title.replace(/[^a-zA-Z0-9_-]/g, "_")}.ansi`, rawText, "text/plain;charset=utf-8");
  }, [session.id, session.title]);
  const handleOpenShare = useCallback(() => setShareOpen(true), [setShareOpen]);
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
        borderTop: isInBroadcast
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
        onToggleAi={toggleAi}
        onTogglePulse={togglePulse}
        onToggleRecording={toggleRecording}
        onExportLog={handleExportLog}
        onExportRawLog={handleExportRawLog}
        onClearTerminal={clearTerminal}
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
            executeSearch(v, "next", { caseSensitive: searchCaseSensitive, regex: searchRegex });
          }}
          onToggleCaseSensitive={() => {
            const next = !searchCaseSensitive;
            setSearchCaseSensitive(next);
            if (searchTerm) executeSearch(searchTerm, "next", { caseSensitive: next, regex: searchRegex });
          }}
          onToggleRegex={() => {
            const next = !searchRegex;
            setSearchRegex(next);
            if (searchTerm) executeSearch(searchTerm, "next", { caseSensitive: searchCaseSensitive, regex: next });
          }}
          onFindPrev={() => executeSearch(searchTerm, "prev", { caseSensitive: searchCaseSensitive, regex: searchRegex })}
          onFindNext={() => executeSearch(searchTerm, "next", { caseSensitive: searchCaseSensitive, regex: searchRegex })}
          onClose={() => {
            setSearchOpen(false);
            clearSearch();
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

export const SplitLeafPane = memo(function SplitLeafPane({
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
