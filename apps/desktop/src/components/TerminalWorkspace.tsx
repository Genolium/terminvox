import { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { WebglAddon } from "@xterm/addon-webgl";
import { Button, Dialog, Glass, Input, Modal, Select } from "glisse";
import { TERMIUS_THEMES, getThemeById } from "@terminvox/core";
import type { VoxPulseMetrics } from "@terminvox/transport";
import {
  backend,
  subscribeSessionData,
  useTerminvoxStore,
  type LiveSession,
  type SplitNode,
} from "../store/useTerminvoxStore";

function TerminalPane({ paneId, session }: { paneId: string; session: LiveSession }) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const searchRef = useRef<SearchAddon | null>(null);

  const activePaneId = useTerminvoxStore((s) => s.activePaneId);
  const setActivePane = useTerminvoxStore((s) => s.setActivePane);
  const sendTerminalInput = useTerminvoxStore((s) => s.sendTerminalInput);
  const splitPane = useTerminvoxStore((s) => s.splitPane);
  const closePane = useTerminvoxStore((s) => s.closePane);
  const toggleBroadcast = useTerminvoxStore((s) => s.toggleBroadcast);
  const broadcastEnabled = useTerminvoxStore((s) => s.broadcastEnabled);
  const setSessionTheme = useTerminvoxStore((s) => s.setSessionTheme);
  const customThemes = useTerminvoxStore((s) => s.snapshot.customThemes);
  const openHostSession = useTerminvoxStore((s) => s.openHostSession);
  const voxAiConfig = useTerminvoxStore((s) => s.voxAiConfig);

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

  const theme = getThemeById(session.themeId, customThemes);
  const isFocused = activePaneId === paneId;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const term = new Terminal({
      cursorBlink: true,
      fontFamily: '"Geist Mono", "Cascadia Mono", monospace',
      fontSize: 13.5,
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
    const links = new WebLinksAddon();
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

    const dataSub = term.onData((data) => {
      sendTerminalInput(session.id, data);
    });

    const unsubStream = subscribeSessionData(session.id, (chunk) => {
      term.write(chunk);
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
      resizeObs.disconnect();
      unsubStream();
      dataSub.dispose();
      term.dispose();
    };
  }, [session.id]);

  // Live theme hot-swap without resetting terminal buffer
  useEffect(() => {
    if (!termRef.current) return;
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
  }, [theme]);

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
      {/* Minimal Pane Toolbar (top margin leaves room for floating Dynamic Capsule) */}
      <div
        style={{
          height: 44,
          padding: "8px 14px 4px",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          borderBottom: "1px solid rgba(255, 255, 255, 0.08)",
          background: "rgba(11, 12, 14, 0.72)",
          fontSize: 12,
          color: "#9CA3AF",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          {session.environment === "prod" && (
            <span style={{ color: "#FCA5A5", fontWeight: 700, fontSize: 11 }}>PROD</span>
          )}
          <span style={{ color: "#F4F4F5", fontWeight: 600 }}>{session.title}</span>
          <span style={{ fontFamily: "var(--tvx-mono)", fontSize: 11.5 }}>{session.routeLabel}</span>
          {broadcastEnabled && (
            <span style={{ color: "#38BDF8", fontWeight: 600 }}>Мультиввод активен</span>
          )}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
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
          <Button size="sm" onClick={() => setShareOpen(true)}>
            Share
          </Button>
          <Button size="sm" onClick={() => void splitPane(paneId, "vertical")}>
            Сплит
          </Button>
          <Button size="sm" onClick={toggleBroadcast}>
            {broadcastEnabled ? "Стоп ввод" : "Мультиввод"}
          </Button>
          <Button size="sm" aria-label="Закрыть панель" onClick={() => void closePane(paneId)}>
            ×
          </Button>
        </div>
      </div>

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

      {/* Real xterm.js Canvas */}
      <div
        ref={containerRef}
        className="tvx-xterm-host"
        style={{ flex: 1, minHeight: 0, width: "100%", overflow: "hidden" }}
      />

      {/* Hidden-by-default Ctrl+I VoxAI Popover */}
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
        <div style={{ position: "absolute", top: 54, right: 14, width: 300, zIndex: 25 }}>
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
                  void closePane(paneId).then(() => openHostSession(host, { trustCurrentKey: true }));
                }}
              >
                Доверять и подключиться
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
          {shareLink && (
            <Input aria-label="Ссылка на комнату" value={shareLink} readOnly />
          )}
        </div>
      </Modal>
    </section>
  );
}

function SplitTreeRenderer({ node }: { node: SplitNode }) {
  const sessions = useTerminvoxStore((s) => s.sessions);

  if (node.kind === "leaf") {
    const session = sessions[node.sessionId];
    if (!session) return null;
    return <TerminalPane paneId={node.paneId} session={session} />;
  }

  return (
    <div
      style={{
        flex: 1,
        display: "flex",
        flexDirection: node.direction === "vertical" ? "row" : "column",
        gap: 1,
        background: "#1E2028",
        minWidth: 0,
        minHeight: 0,
        height: "100%",
      }}
    >
      <div style={{ flex: node.ratio, display: "flex", minWidth: 0, minHeight: 0 }}>
        <SplitTreeRenderer node={node.first} />
      </div>
      <div style={{ flex: 1 - node.ratio, display: "flex", minWidth: 0, minHeight: 0 }}>
        <SplitTreeRenderer node={node.second} />
      </div>
    </div>
  );
}

export function TerminalWorkspace() {
  const splitRoot = useTerminvoxStore((s) => s.splitRoot);
  const openLocalShell = useTerminvoxStore((s) => s.openLocalShell);
  const setPaletteOpen = useTerminvoxStore((s) => s.setPaletteOpen);

  if (!splitRoot) {
    return (
      <div
        style={{
          height: "100%",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: 14,
          paddingTop: 48,
        }}
      >
        <h2 style={{ fontSize: 18, fontWeight: 600 }}>Нет активных терминальных сессий</h2>
        <p style={{ fontSize: 13.5, color: "#9CA3AF" }}>
          Откройте локальную консоль или выберите SSH-сервер через палитру Ctrl+K.
        </p>
        <div style={{ display: "flex", gap: 10 }}>
          <Button variant="filled" onClick={() => setPaletteOpen(true)}>
            Открыть хосты (⌘K)
          </Button>
          <Button onClick={() => void openLocalShell("auto")}>Локальный терминал</Button>
        </div>
      </div>
    );
  }

  return (
    <div style={{ width: "100%", height: "100%", paddingTop: 52, display: "flex" }}>
      <SplitTreeRenderer node={splitRoot} />
    </div>
  );
}
