import { useEffect, useMemo, useRef, useState } from "react";
import { Button, Glass, SearchField, Switch } from "glisse";
import {
  extractSnippetParams,
  parseOpenSshConfig,
  parseQuickConnect,
  renderSnippet,
  resolveEffectiveHostConfig,
  TERMINVOX_THEMES,
  buildImportedEntities,
} from "@terminvox/core";
import { useIsMobile } from "../hooks/useIsMobile";
import { backend, getActiveTabSessionId, useTerminvoxStore } from "../store/useTerminvoxStore";

export function CommandPalette() {
  const paletteOpen = useTerminvoxStore((s) => s.paletteOpen);
  const setPaletteOpen = useTerminvoxStore((s) => s.setPaletteOpen);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen(!useTerminvoxStore.getState().paletteOpen);
      } else if (e.key === "Escape" && useTerminvoxStore.getState().paletteOpen) {
        setPaletteOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setPaletteOpen]);

  if (!paletteOpen) return null;
  return <CommandPaletteDialog />;
}

function CommandPaletteDialog() {
  const isMobile = useIsMobile();
  const setPaletteOpen = useTerminvoxStore((s) => s.setPaletteOpen);
  const snapshot = useTerminvoxStore((s) => s.snapshot);
  const activeTunnels = useTerminvoxStore((s) => s.activeTunnels);
  const openHostSession = useTerminvoxStore((s) => s.openHostSession);
  const openLocalShell = useTerminvoxStore((s) => s.openLocalShell);
  const openQuickConnect = useTerminvoxStore((s) => s.openQuickConnect);
  const openHostModal = useTerminvoxStore((s) => s.openHostModal);
  const toggleTunnel = useTerminvoxStore((s) => s.toggleTunnel);
  const persistSnapshot = useTerminvoxStore((s) => s.persistSnapshot);
  const setSection = useTerminvoxStore((s) => s.setSection);
  const tabs = useTerminvoxStore((s) => s.tabs);
  const activeTabId = useTerminvoxStore((s) => s.activeTabId);
  const sendTerminalInput = useTerminvoxStore((s) => s.sendTerminalInput);
  const setDefaultTheme = useTerminvoxStore((s) => s.setDefaultTheme);
  const terminalSyntaxHighlight = useTerminvoxStore((s) => s.terminalSyntaxHighlight);
  const setTerminalSyntaxHighlight = useTerminvoxStore((s) => s.setTerminalSyntaxHighlight);
  const commandHistory = useTerminvoxStore((s) => s.commandHistory);

  const [query, setQuery] = useState("");
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [importMessage, setImportMessage] = useState<string | null>(null);
  const [paletteError, setPaletteError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const t = setTimeout(() => inputRef.current?.focus(), 20);
    return () => clearTimeout(t);
  }, []);

  const groupsMap = useMemo(() => new Map(snapshot.groups.map((g) => [g.id, g])), [snapshot.groups]);
  const idsMap = useMemo(() => new Map(snapshot.identities.map((i) => [i.id, i])), [snapshot.identities]);
  const keysMap = useMemo(() => new Map(snapshot.keys.map((k) => [k.id, k])), [snapshot.keys]);

  const quickParsed = useMemo(() => parseQuickConnect(query), [query]);

  const filteredHosts = useMemo(() => {
    const q = query.trim().toLowerCase();
    return snapshot.hosts
      .filter((h) => !h.deleted)
      .filter((h) => {
        if (!q) return true;
        return (
          h.label.toLowerCase().includes(q) ||
          h.address.toLowerCase().includes(q) ||
          h.tags.some((t) => t.toLowerCase().includes(q))
        );
      })
      .slice(0, 6);
  }, [snapshot.hosts, query]);

  const filteredSnippets = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return snapshot.snippets.filter((s) => !s.deleted).slice(0, 2);
    return snapshot.snippets
      .filter((s) => !s.deleted)
      .filter((s) => s.name.toLowerCase().includes(q) || s.script.toLowerCase().includes(q))
      .slice(0, 3);
  }, [snapshot.snippets, query]);

  const filteredThemes = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const all = [...snapshot.customThemes, ...TERMINVOX_THEMES];
    return all.filter((t) => t.name.toLowerCase().includes(q) || t.id.toLowerCase().includes(q)).slice(0, 4);
  }, [snapshot.customThemes, query]);

  const filteredHistory = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return commandHistory.filter((cmd) => cmd.toLowerCase().includes(q)).slice(0, 3);
  }, [commandHistory, query]);

  const activeLeafSessionId = getActiveTabSessionId(tabs, activeTabId);

  const runActionSafe = async (fn: () => Promise<unknown> | unknown) => {
    setPaletteError(null);
    try {
      await fn();
    } catch (err) {
      setPaletteError(err instanceof Error ? err.message : String(err));
    }
  };

  type ActionEntry = { id: string; run: () => Promise<unknown> | unknown };
  const selectableActions: ActionEntry[] = [];
  if (quickParsed) {
    selectableActions.push({
      id: "quick",
      run: () => openQuickConnect(query),
    });
  }
  for (const host of filteredHosts) {
    selectableActions.push({
      id: `host:${host.id}`,
      run: () => openHostSession(host),
    });
  }
  for (const snip of filteredSnippets) {
    selectableActions.push({
      id: `snip:${snip.id}`,
      run: () => {
        const params = extractSnippetParams(snip.script);
        if (params.length === 0 && activeLeafSessionId) {
          sendTerminalInput(activeLeafSessionId, renderSnippet(snip.script, {}) + "\r");
          setPaletteOpen(false);
        } else {
          setPaletteOpen(false);
          setSection("snippets");
        }
      },
    });
  }
  for (const cmd of filteredHistory) {
    selectableActions.push({
      id: `hist:${cmd}`,
      run: () => {
        if (activeLeafSessionId) {
          sendTerminalInput(activeLeafSessionId, "\x15" + cmd);
          setSection("shell");
        }
        setPaletteOpen(false);
      },
    });
  }
  for (const th of filteredThemes) {
    selectableActions.push({
      id: `theme:${th.id}`,
      run: async () => {
        await setDefaultTheme(th.id);
        setPaletteOpen(false);
      },
    });
  }

  const clampedIdx = selectableActions.length > 0 ? Math.min(selectedIdx, selectableActions.length - 1) : 0;
  const activeActionId = selectableActions[clampedIdx]?.id;

  const handleImportLocalConfig = async () => {
    setPaletteError(null);
    try {
      const res = await backend.importLocalSshConfig();
      if (!res.raw.trim()) {
        setImportMessage(`Файл ${res.path} пуст или не найден`);
        return;
      }
      const drafts = parseOpenSshConfig(res.raw);
      const { hosts, tunnels } = buildImportedEntities(drafts, snapshot.vaults[0].id);
      await persistSnapshot({
        ...snapshot,
        hosts: [...hosts, ...snapshot.hosts],
        tunnels: [...tunnels, ...snapshot.tunnels],
      });
      setImportMessage(`Импортировано хостов: ${hosts.length}, туннелей: ${tunnels.length}`);
    } catch (err) {
      setImportMessage(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 60,
        background: "var(--tvx-overlay)",
        display: "flex",
        alignItems: "flex-start",
        justifyContent: "center",
        paddingTop: isMobile ? "calc(14px + var(--tvx-safe-top))" : 112,
        paddingBottom: isMobile ? "calc(14px + var(--tvx-safe-bottom))" : 24,
      }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setPaletteOpen(false);
      }}
    >
      <div style={{ width: 680, maxWidth: "calc(100vw - 24px)" }}>
        <Glass
          variant="regular"
          style={{
            borderRadius: 22,
            padding: isMobile ? 12 : 16,
            display: "flex",
            flexDirection: "column",
            gap: 12,
            maxHeight: "calc(100dvh - 28px - var(--tvx-safe-top) - var(--tvx-safe-bottom))",
            overflowY: "auto",
          }}
        >
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: isMobile ? "wrap" : "nowrap" }}>
            <div style={{ flex: "1 1 200px", minWidth: 0 }}>
              <SearchField
                ref={inputRef}
                aria-label="Поиск хостов, сниппетов или быстрый вход ssh"
                value={query}
                onValueChange={(v) => {
                  setQuery(v);
                  setSelectedIdx(0);
                }}
                placeholder="Имя хоста, тег, тема или ssh user@host -p 2222..."
                trailing={<kbd style={{ fontFamily: "var(--tvx-mono)", fontSize: 11 }}>Esc</kbd>}
                onKeyDown={(e) => {
                  if (selectableActions.length === 0) return;
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setSelectedIdx((i) => (i + 1) % selectableActions.length);
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setSelectedIdx((i) => (i - 1 + selectableActions.length) % selectableActions.length);
                  } else if (e.key === "Enter") {
                    e.preventDefault();
                    const chosen = selectableActions[clampedIdx];
                    if (chosen) void runActionSafe(chosen.run);
                  }
                }}
              />
            </div>
            <Button
              size="sm"
              variant="filled"
              onClick={() => {
                setPaletteOpen(false);
                openHostModal(null);
              }}
            >
              + Новый хост
            </Button>
          </div>

          {paletteError && <div style={{ fontSize: 12, color: "var(--tvx-danger)" }}>{paletteError}</div>}

          {/* Quick Connect Action */}
          {quickParsed && (
            <button
              type="button"
              onClick={() => void runActionSafe(() => openQuickConnect(query))}
              style={{
                textAlign: "left",
                width: "100%",
                padding: "10px 12px",
                borderRadius: 12,
                border: activeActionId === "quick" ? "1.5px solid var(--tvx-accent)" : "1px solid var(--tvx-accent-border)",
                background: "var(--tvx-accent-soft)",
                color: "var(--tvx-text)",
                cursor: "pointer",
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
              }}
            >
              <div>
                <div style={{ fontSize: 13.5, fontWeight: 600 }}>
                  {quickParsed.protocol === "local"
                    ? `Открыть локальный шелл (${quickParsed.address})`
                    : `Быстрое SSH-подключение: ${quickParsed.username || "root"}@${quickParsed.address}:${quickParsed.port}`}
                </div>
                <div style={{ fontSize: 11.5, color: "var(--tvx-text-secondary)" }}>Нажмите Enter для запуска сессии</div>
              </div>
              <span style={{ fontFamily: "var(--tvx-mono)", fontSize: 12 }}>Enter</span>
            </button>
          )}

          {/* Hosts List */}
          <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
            {filteredHosts.map((host) => {
              const eff = resolveEffectiveHostConfig(host, groupsMap, idsMap, keysMap, snapshot.defaultThemeId);
              const inheritedNote =
                eff.inheritedFrom.username && eff.inheritedFrom.username !== "host"
                  ? `Наследует: ${eff.inheritedFrom.username}`
                  : undefined;
              const isSelected = activeActionId === `host:${host.id}`;

              return (
                <div
                  key={host.id}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    padding: "4px 6px",
                    borderRadius: 12,
                    background: isSelected ? "var(--tvx-accent-soft)" : "var(--tvx-subtle)",
                    border: isSelected ? "1px solid var(--tvx-accent-border)" : "1px solid transparent",
                  }}
                >
                  <button
                    type="button"
                    onClick={() => void runActionSafe(() => openHostSession(host))}
                    style={{
                      flex: 1,
                      textAlign: "left",
                      padding: "6px 8px",
                      border: "none",
                      background: "transparent",
                      color: "var(--tvx-text)",
                      cursor: "pointer",
                      display: "flex",
                      alignItems: "center",
                      gap: 12,
                    }}
                  >
                    <span
                      style={{
                        width: 58,
                        fontSize: 11.5,
                        color: host.environment === "prod" ? "var(--tvx-danger)" : "var(--tvx-muted)",
                        fontWeight: host.environment === "prod" ? 700 : 500,
                      }}
                    >
                      {host.environment === "prod" ? "PROD" : host.protocol.toUpperCase()}
                    </span>
                    <div>
                      <div style={{ fontSize: 13.5, fontWeight: 600 }}>{host.label}</div>
                      <div style={{ fontFamily: "var(--tvx-mono)", fontSize: 11.5, color: "var(--tvx-muted)" }}>
                        {eff.username}@{host.address}:{host.port}
                        {inheritedNote ? ` · ${inheritedNote}` : ""}
                      </div>
                    </div>
                  </button>
                  <Button
                    size="sm"
                    onClick={() => {
                      setPaletteOpen(false);
                      openHostModal(host.id);
                    }}
                  >
                    Изм.
                  </Button>
                </div>
              );
            })}

            {/* Snippets quick insert */}
            {filteredSnippets.map((snip) => {
              const isSelected = activeActionId === `snip:${snip.id}`;
              return (
                <button
                  key={snip.id}
                  type="button"
                  onClick={() => {
                    const params = extractSnippetParams(snip.script);
                    if (params.length === 0 && activeLeafSessionId) {
                      sendTerminalInput(activeLeafSessionId, renderSnippet(snip.script, {}) + "\r");
                      setPaletteOpen(false);
                    } else {
                      setPaletteOpen(false);
                      setSection("snippets");
                    }
                  }}
                  style={{
                    textAlign: "left",
                    width: "100%",
                    padding: "8px 12px",
                    borderRadius: 12,
                    border: isSelected ? "1px solid var(--tvx-accent-border)" : "1px solid transparent",
                    background: isSelected ? "var(--tvx-accent-soft)" : "transparent",
                    color: "var(--tvx-text)",
                    cursor: "pointer",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                    <span style={{ width: 58, fontSize: 11.5, color: "var(--tvx-muted)" }}>Сниппет</span>
                    <div>
                      <div style={{ fontSize: 13, fontWeight: 500 }}>{snip.name}</div>
                      <div style={{ fontFamily: "var(--tvx-mono)", fontSize: 11.5, color: "var(--tvx-muted)" }}>
                        {snip.script}
                      </div>
                    </div>
                  </div>
                  <span style={{ fontFamily: "var(--tvx-mono)", fontSize: 11.5, color: "var(--tvx-text-secondary)" }}>Вставить</span>
                </button>
              );
            })}

            {/* Matching Command History */}
            {filteredHistory.map((cmd) => {
              const isSelected = activeActionId === `hist:${cmd}`;
              return (
                <button
                  key={cmd}
                  type="button"
                  onClick={() => {
                    if (activeLeafSessionId) {
                      sendTerminalInput(activeLeafSessionId, "\x15" + cmd);
                      setSection("shell");
                    }
                    setPaletteOpen(false);
                  }}
                  style={{
                    textAlign: "left",
                    width: "100%",
                    padding: "8px 12px",
                    borderRadius: 12,
                    border: isSelected ? "1px solid var(--tvx-accent-border)" : "1px solid transparent",
                    background: isSelected ? "var(--tvx-accent-soft)" : "transparent",
                    color: "var(--tvx-text)",
                    cursor: "pointer",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 12, minWidth: 0 }}>
                    <span style={{ width: 58, fontSize: 11.5, color: "var(--tvx-muted)", flexShrink: 0 }}>История</span>
                    <span
                      style={{
                        fontFamily: "var(--tvx-mono)",
                        fontSize: 12.5,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {cmd}
                    </span>
                  </div>
                  <span style={{ fontFamily: "var(--tvx-mono)", fontSize: 11.5, color: "var(--tvx-text-secondary)" }}>
                    В шелл
                  </span>
                </button>
              );
            })}

            {/* Matching Themes */}
            {filteredThemes.map((th) => {
              const isSelected = activeActionId === `theme:${th.id}`;
              return (
                <button
                  key={th.id}
                  type="button"
                  onClick={() =>
                    void runActionSafe(async () => {
                      await setDefaultTheme(th.id);
                      setPaletteOpen(false);
                    })
                  }
                  style={{
                    textAlign: "left",
                    width: "100%",
                    padding: "8px 12px",
                    borderRadius: 12,
                    border: isSelected ? "1px solid var(--tvx-accent-border)" : "1px solid transparent",
                    background: isSelected ? "var(--tvx-accent-soft)" : "transparent",
                    color: "var(--tvx-text)",
                    cursor: "pointer",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                    <span style={{ width: 58, fontSize: 11.5, color: "var(--tvx-muted)" }}>Тема</span>
                    <span style={{ fontSize: 13, fontWeight: 500 }}>{th.name}</span>
                  </div>
                  <span style={{ fontFamily: "var(--tvx-mono)", fontSize: 11.5, color: "var(--tvx-text-secondary)" }}>Применить</span>
                </button>
              );
            })}
          </div>

          {/* Inline Tunnel Switches */}
          {snapshot.tunnels.filter((t) => !t.deleted).length > 0 && (
            <div
              style={{
                paddingTop: 10,
                borderTop: "1px solid var(--tvx-border)",
                display: "flex",
                flexDirection: "column",
                gap: 8,
              }}
            >
              {snapshot.tunnels
                .filter((t) => !t.deleted)
                .slice(0, 3)
                .map((rule) => {
                  const live = activeTunnels.find((a) => a.ruleId === rule.id);
                  return (
                    <div
                      key={rule.id}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        fontSize: 12.5,
                      }}
                    >
                      <div>
                        <span style={{ fontWeight: 500 }}>{rule.label}</span>
                        <span style={{ fontFamily: "var(--tvx-mono)", fontSize: 11.5, color: "var(--tvx-muted)", marginLeft: 10 }}>
                          {rule.bindAddress}:{rule.localPort}
                          {rule.direction !== "dynamic" ? ` -> ${rule.targetHost}:${rule.targetPort}` : " SOCKS5"}
                        </span>
                      </div>
                      <Switch
                        aria-label={`Переключить туннель ${rule.label}`}
                        checked={Boolean(live)}
                        onCheckedChange={() => void runActionSafe(() => toggleTunnel(rule))}
                      />
                    </div>
                  );
                })}
            </div>
          )}

          {/* Footer Quick Actions */}
          <div
            style={{
              paddingTop: 10,
              borderTop: "1px solid var(--tvx-border)",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              flexWrap: "wrap",
            }}
          >
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <Button
                size="sm"
                onClick={() => {
                  setPaletteOpen(false);
                  void runActionSafe(() => openLocalShell("auto"));
                }}
              >
                Локальный шелл
              </Button>
              <Button
                size="sm"
                onClick={() => {
                  setPaletteOpen(false);
                  setSection("sftp");
                }}
              >
                Открыть SFTP
              </Button>
              <Button
                size="sm"
                variant={terminalSyntaxHighlight ? "filled" : "glass"}
                onClick={() => setTerminalSyntaxHighlight(!terminalSyntaxHighlight)}
              >
                Синтаксис: {terminalSyntaxHighlight ? "Вкл" : "Выкл"}
              </Button>
              <Button size="sm" onClick={() => void handleImportLocalConfig()}>
                Импорт ~/.ssh/config
              </Button>
            </div>
            {importMessage && <span style={{ fontSize: 12, color: "var(--tvx-emerald)" }}>{importMessage}</span>}
          </div>
        </Glass>
      </div>
    </div>
  );
}
