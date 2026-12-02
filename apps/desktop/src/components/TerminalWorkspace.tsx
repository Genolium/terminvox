import { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { WebglAddon } from "@xterm/addon-webgl";
import { Button, Checkbox, Dialog, Glass, Input, Modal, Select } from "glisse";
import { TERMIUS_THEMES, getThemeById } from "@terminvox/core";
import type { VoxPulseMetrics } from "@terminvox/transport";
import {
  backend,
  collectLeafPanes,
  subscribeSessionData,
  useTerminvoxStore,
  type LiveSession,
  type SplitNode,
} from "../store/useTerminvoxStore";
import { TouchTerminalBar } from "./TouchTerminalBar";

function TerminalPane({
  tabId,
  paneId,
  activePaneId,
  session,
}: {
  tabId: string;
  paneId: string;
  activePaneId: string;
  session: LiveSession;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const searchRef = useRef<SearchAddon | null>(null);

  const setActivePane = useTerminvoxStore((s) => s.setActivePane);
  const sendTerminalInput = useTerminvoxStore((s) => s.sendTerminalInput);
  const splitPane = useTerminvoxStore((s) => s.splitPane);
  const closePane = useTerminvoxStore((s) => s.closePane);
  const reconnectSession = useTerminvoxStore((s) => s.reconnectSession);
  const submitPendingCredentials = useTerminvoxStore((s) => s.submitPendingCredentials);
  const openHostModal = useTerminvoxStore((s) => s.openHostModal);
  const toggleBroadcast = useTerminvoxStore((s) => s.toggleBroadcast);
  const broadcastEnabled = useTerminvoxStore((s) => s.broadcastEnabled);
  const setSessionTheme = useTerminvoxStore((s) => s.setSessionTheme);
  const customThemes = useTerminvoxStore((s) => s.snapshot.customThemes);
  const keys = useTerminvoxStore((s) => s.snapshot.keys);
  const openHostSession = useTerminvoxStore((s) => s.openHostSession);
  const voxAiConfig = useTerminvoxStore((s) => s.voxAiConfig);
  const terminalFontSize = useTerminvoxStore((s) => s.terminalFontSize);
  const cursorBlink = useTerminvoxStore((s) => s.cursorBlink);
  const touchBarForced = useTerminvoxStore((s) => s.touchBarForced);
  const setTouchBarForced = useTerminvoxStore((s) => s.setTouchBarForced);

  const [searchOpen, setSearchOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");
  const [aiOpen, setAiOpen] = useState(false);
  const [aiPrompt, setAiPrompt] = useState("");
  const [aiResult, setAiResult] = useState<{ command: string; explanation: string; risk: string } | null>(null);
  const [aiBusy, setAiBusy] = useState(false);

  const [pulseOpen, setPulseOpen] = useState(false);
  const [pulseData, setPulseData] = useState<VoxPulseMetrics | null>(null);
  const [pulseError, setPulseError] = useState<string | null>(null);

  const [shareOpen, setShareOpen] = useState(false);
  const [shareLink, setShareLink] = useState<string | null>(null);

  // Interactive pending credentials state
  const [promptPassword, setPromptPassword] = useState("");
  const [promptKeyId, setPromptKeyId] = useState("");
  const [saveCredentials, setSaveCredentials] = useState(true);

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

  const theme = getThemeById(session.themeId, customThemes);
  const isFocused = activePaneId === paneId;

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

    try {
      const webgl = new WebglAddon();
      webgl.onContextLoss(() => webgl.dispose());
      term.loadAddon(webgl);
    } catch {
      // Graceful Canvas2D fallback when WebGL2 contexts are exhausted
    }

    fit.fit();
    termRef.current = term;
    fitRef.current = fit;
    searchRef.current = search;

    const onDomPaste = (e: ClipboardEvent) => {
      const text = e.clipboardData?.getData("text") || "";
      if (text.includes("\n") && /(rm\s+-rf|mkfs|dd\s+if=|sudo\s+rm|shutdown|reboot)/i.test(text)) {
        e.preventDefault();
        e.stopPropagation();
        setDangerousPaste(text);
      }
    };
    el.addEventListener("paste", onDomPaste, true);

    const dataSub = term.onData((data) => {
      sendTerminalInput(session.id, data);
    });

    const unsubStream = subscribeSessionData(session.id, (chunk) => {
      term.write(chunk);
      if (recordingRef.current) {
        const dt = (performance.now() - castStartRef.current) / 1000;
        castEventsRef.current.push([Number(dt.toFixed(4)), "o", chunk]);
      }
    });

    const resizeObs = new ResizeObserver(() => {
      try {
        fit.fit();
        backend.resizeTerminal(session.id, term.cols, term.rows);
      } catch {
        // Ignore transient zero-size layout ticks
      }
    });
    resizeObs.observe(el);

    return () => {
      el.removeEventListener("paste", onDomPaste, true);
      resizeObs.disconnect();
      unsubStream();
      dataSub.dispose();
      term.dispose();
    };
  }, [session.id]);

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

  // Pane keyboard shortcuts (Ctrl+F search, Ctrl+I VoxAI)
  useEffect(() => {
    if (!isFocused) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        setSearchOpen((v) => !v);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "i") {
        e.preventDefault();
        setAiOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isFocused]);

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
      URL.revokeObjectURL(url);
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
    try {
      const res = await backend.askVoxAi({
        provider: voxAiConfig.provider,
        apiKey: voxAiConfig.apiKey || undefined,
        endpoint: voxAiConfig.endpoint || undefined,
        model: voxAiConfig.model || undefined,
        prompt: aiPrompt,
      });
      setAiResult(res);
    } finally {
      setAiBusy(false);
    }
  };

  const handleCreateShare = async (mode: "read-only" | "read-write") => {
    const res = await backend.createMultiplayerRoom(session.id, mode);
    setShareLink(`${window.location.origin}/?room=${res.roomId}#e2ee`);
  };

  return (
    <section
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
        borderTop: session.environment === "prod" ? "2px solid #EF4444" : "2px solid transparent",
        minWidth: 0,
        minHeight: 0,
      }}
    >
      {/* Pane Toolbar */}
      <div
        className="tvx-no-scrollbar"
        style={{
          height: 40,
          padding: "4px 12px",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          borderBottom: "1px solid rgba(255, 255, 255, 0.08)",
          background: "rgba(11, 12, 14, 0.72)",
          fontSize: 12,
          color: "#9CA3AF",
          gap: 8,
          overflowX: "auto",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
          {session.environment === "prod" && (
            <span style={{ color: "#FCA5A5", fontWeight: 700, fontSize: 11 }}>PROD</span>
          )}
          <span style={{ color: "#F4F4F5", fontWeight: 600 }}>{session.title}</span>
          <span style={{ fontFamily: "var(--tvx-mono)", fontSize: 11 }}>{session.routeLabel}</span>
          {broadcastEnabled && (
            <span style={{ color: "#38BDF8", fontWeight: 600 }}>Мультиввод</span>
          )}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
          <Select
            aria-label="Тема панели"
            size="sm"
            value={session.themeId}
            onValueChange={(val) => setSessionTheme(session.id, val)}
            items={[...TERMIUS_THEMES, ...customThemes].map((t) => ({ value: t.id, label: t.name }))}
          />
          <Button size="sm" onClick={() => setAiOpen((v) => !v)}>
            VoxAI
          </Button>
          {session.kind === "ssh" && (
            <Button
              size="sm"
              onClick={() => {
                const next = !pulseOpen;
                setPulseOpen(next);
                if (next) void loadPulse();
              }}
            >
              VoxPulse
            </Button>
          )}
          <Button size="sm" destructive={recording} onClick={toggleRecording}>
            {recording ? "Стоп .cast" : "Запись"}
          </Button>
          <Button size="sm" onClick={() => setShareOpen(true)}>
            Share
          </Button>
          <Button size="sm" onClick={() => void splitPane(paneId, "vertical")} title="Вертикальный сплит">
            Сплит ⫿
          </Button>
          <Button size="sm" onClick={() => void splitPane(paneId, "horizontal")} title="Горизонтальный сплит">
            Сплит ⊟
          </Button>
          <Button size="sm" onClick={toggleBroadcast}>
            {broadcastEnabled ? "Стоп ввод" : "Мультиввод"}
          </Button>
          <Button size="sm" onClick={() => setTouchBarForced(!touchBarForced)} title="Сенсорная панель клавиш">
            Клавиши
          </Button>
          <Button size="sm" aria-label="Закрыть панель" onClick={() => void closePane(paneId)}>
            ×
          </Button>
        </div>
      </div>

      {/* Connecting / Error / Closed Recovery Banners */}
      {session.status === "connecting" && (
        <div
          style={{
            padding: "8px 14px",
            background: "rgba(56, 189, 248, 0.12)",
            borderBottom: "1px solid rgba(56, 189, 248, 0.3)",
            fontSize: 12.5,
            color: "#BAE6FD",
          }}
        >
          Установка зашифрованного соединения с {session.routeLabel}...
        </div>
      )}

      {(session.status === "closed" || (session.status === "error" && !session.pendingMitmCheck)) && (
        <div
          style={{
            padding: "8px 14px",
            background: session.status === "error" ? "rgba(239, 68, 68, 0.14)" : "rgba(24, 27, 33, 0.9)",
            borderBottom: "1px solid var(--tvx-border)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
            fontSize: 12.5,
          }}
        >
          <span style={{ color: session.status === "error" ? "#FCA5A5" : "#D1D5DB" }}>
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
          style={{
            padding: "6px 14px",
            background: "#14161B",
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
            placeholder="Поиск по выводу терминала (Regex)..."
          />
          <Button size="sm" onClick={() => searchRef.current?.findPrevious(searchTerm)}>
            Назад
          </Button>
          <Button size="sm" onClick={() => searchRef.current?.findNext(searchTerm)}>
            Далее
          </Button>
          <Button size="sm" onClick={() => setSearchOpen(false)}>
            Закрыть
          </Button>
        </div>
      )}

      {/* Interactive Auth Prompt if host had no saved password/key */}
      {session.status === "awaiting-credentials" && session.pendingAuthHost && (
        <div
          style={{
            position: "absolute",
            inset: 40,
            zIndex: 20,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            background: "rgba(11, 12, 14, 0.84)",
            padding: 16,
          }}
        >
          <Glass variant="regular" style={{ width: 400, maxWidth: "100%", borderRadius: 18, padding: 20, display: "flex", flexDirection: "column", gap: 12 }}>
            <div>
              <h3 style={{ fontSize: 16, fontWeight: 600 }}>Аутентификация: {session.title}</h3>
              <p style={{ fontSize: 12.5, color: "#9CA3AF", marginTop: 4 }}>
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
            <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, color: "#D1D5DB", cursor: "pointer" }}>
              <Checkbox checked={saveCredentials} onCheckedChange={setSaveCredentials} />
              <span>Сохранить в зашифрованном сейфе для этого хоста</span>
            </label>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <Button size="sm" onClick={() => void closePane(paneId)}>
                Отмена
              </Button>
              <Button
                size="sm"
                variant="filled"
                onClick={() =>
                  void submitPendingCredentials(paneId, {
                    password: promptPassword || undefined,
                    keyId: promptKeyId || undefined,
                    saveToHost: saveCredentials,
                  })
                }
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
        style={{ flex: 1, minHeight: 0, width: "100%", overflow: "hidden" }}
      />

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
            {aiResult && (
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  padding: "8px 12px",
                  borderRadius: 10,
                  background: "rgba(9, 10, 12, 0.85)",
                  border: "1px solid rgba(255,255,255,0.12)",
                  gap: 12,
                }}
              >
                <div>
                  <div style={{ fontFamily: "var(--tvx-mono)", fontSize: 12.5, color: "#34D399" }}>
                    {aiResult.command}
                  </div>
                  <div style={{ fontSize: 12, color: "#9CA3AF", marginTop: 2 }}>{aiResult.explanation}</div>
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
            {pulseError && <div style={{ fontSize: 12, color: "#FCA5A5" }}>{pulseError}</div>}
            {pulseData && (
              <div style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: 12.5 }}>
                <div style={{ display: "flex", justifyContent: "space-between" }}>
                  <span style={{ color: "#9CA3AF" }}>Загрузка CPU</span>
                  <span style={{ fontFamily: "var(--tvx-mono)" }}>{pulseData.cpuPercent}%</span>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between" }}>
                  <span style={{ color: "#9CA3AF" }}>ОЗУ (RAM)</span>
                  <span style={{ fontFamily: "var(--tvx-mono)" }}>
                    {pulseData.memUsedMb} / {pulseData.memTotalMb} МБ
                  </span>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between" }}>
                  <span style={{ color: "#9CA3AF" }}>Диск ({pulseData.diskMount})</span>
                  <span style={{ fontFamily: "var(--tvx-mono)" }}>{pulseData.diskUsedPercent}%</span>
                </div>
                <div style={{ fontSize: 11.5, color: "#9CA3AF" }}>Uptime: {pulseData.uptimeText}</div>
                {pulseData.containers.length > 0 && (
                  <div style={{ borderTop: "1px solid rgba(255,255,255,0.12)", paddingTop: 8 }}>
                    <div style={{ fontWeight: 600, marginBottom: 4 }}>Docker ({pulseData.containers.length})</div>
                    {pulseData.containers.map((c) => (
                      <div key={c.name} style={{ fontFamily: "var(--tvx-mono)", fontSize: 11.5, color: "#D1D5DB" }}>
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
          <p style={{ fontSize: 13, color: "#9CA3AF" }}>
            Поделитесь живым потоком терминала с коллегой в реальном времени.
          </p>
          <div style={{ display: "flex", gap: 8 }}>
            <Button onClick={() => void handleCreateShare("read-only")}>Ссылка (Только чтение)</Button>
            <Button variant="filled" onClick={() => void handleCreateShare("read-write")}>
              Ссылка (Co-Pilot ввод)
            </Button>
          </div>
          {shareLink && <Input aria-label="Ссылка на комнату" value={shareLink} readOnly />}
        </div>
      </Modal>
    </section>
  );
}

function SplitTreeRenderer({
  tabId,
  activePaneId,
  node,
}: {
  tabId: string;
  activePaneId: string;
  node: SplitNode;
}) {
  const sessions = useTerminvoxStore((s) => s.sessions);
  const updateSplitRatio = useTerminvoxStore((s) => s.updateSplitRatio);
  const containerRef = useRef<HTMLDivElement | null>(null);

  if (node.kind === "leaf") {
    const session = sessions[node.sessionId];
    if (!session) return null;
    return <TerminalPane tabId={tabId} paneId={node.paneId} activePaneId={activePaneId} session={session} />;
  }

  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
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
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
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
        <SplitTreeRenderer tabId={tabId} activePaneId={activePaneId} node={node.first} />
      </div>
      <div
        role="separator"
        aria-orientation={isVertical ? "vertical" : "horizontal"}
        onMouseDown={startResize}
        style={{
          width: isVertical ? 4 : "100%",
          height: isVertical ? "100%" : 4,
          background: "#1E2028",
          cursor: isVertical ? "col-resize" : "row-resize",
          flexShrink: 0,
        }}
      />
      <div style={{ flex: 1 - node.ratio, display: "flex", minWidth: 0, minHeight: 0 }}>
        <SplitTreeRenderer tabId={tabId} activePaneId={activePaneId} node={node.second} />
      </div>
    </div>
  );
}

export function TerminalWorkspace() {
  const tabs = useTerminvoxStore((s) => s.tabs);
  const activeTabId = useTerminvoxStore((s) => s.activeTabId);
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
        style={{
          height: "100%",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: 16,
          padding: "70px 24px 24px",
        }}
      >
        <div style={{ textAlign: "center", maxWidth: 460 }}>
          <h2 style={{ fontSize: 18, fontWeight: 600, marginBottom: 6 }}>Нет открытых вкладок терминала</h2>
          <p style={{ fontSize: 13.5, color: "#9CA3AF", lineHeight: 1.5 }}>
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
    <div style={{ width: "100%", height: "100%", paddingTop: 56, display: "flex", flexDirection: "column" }}>
      {/* Workspace Tab Strip */}
      <div
        style={{
          height: 36,
          padding: "0 12px",
          background: "#0B0C0E",
          borderBottom: "1px solid var(--tvx-border)",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 6, overflowX: "auto", minWidth: 0 }}>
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
                  background: isActive ? "rgba(56, 189, 248, 0.16)" : "rgba(255, 255, 255, 0.04)",
                  border: isActive ? "1px solid rgba(56, 189, 248, 0.4)" : "1px solid transparent",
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
                    color: isActive ? "#FAFAFA" : "#9CA3AF",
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
                    color: "#9CA3AF",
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
          <Button size="sm" onClick={() => void openLocalShell("auto")}>
            + Вкладка
          </Button>
          <Button size="sm" onClick={() => setPaletteOpen(true)}>
            + Хост (⌘K)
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

      {/* Active Tab Split Canvas */}
      <div style={{ flex: 1, minHeight: 0, display: "flex" }}>
        <SplitTreeRenderer tabId={activeTab.id} activePaneId={activeTab.activePaneId} node={activeTab.root} />
      </div>
    </div>
  );
}
