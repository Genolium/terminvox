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
  const isMobile = useIsMobile();
  const paletteOpen = useTerminvoxStore((s) => s.paletteOpen);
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
  const commandHistory = useTerminvoxStore((s) => s.commandHistory);

  const [query, setQuery] = useState("");
  const [importMessage, setImportMessage] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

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

  useEffect(() => {
    if (paletteOpen) {
      setQuery("");
      setImportMessage(null);
      setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [paletteOpen]);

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
    return TERMINVOX_THEMES.filter((t) => t.name.toLowerCase().includes(q) || t.id.toLowerCase().includes(q)).slice(0, 3);
  }, [query]);

  const filteredHistory = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return commandHistory.filter((cmd) => cmd.toLowerCase().includes(q)).slice(0, 3);
  }, [commandHistory, query]);

  if (!paletteOpen) return null;

  const activeLeafSessionId = getActiveTabSessionId(tabs, activeTabId);

  const handleImportLocalConfig = async () => {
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
                onValueChange={setQuery}
                placeholder="Имя хоста, тег, тема или ssh user@host -p 2222..."
                trailing={<kbd style={{ fontFamily: "var(--tvx-mono)", fontSize: 11 }}>Esc</kbd>}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && quickParsed) {
                    void openQuickConnect(query);
                  } else if (e.key === "Enter" && filteredHosts[0]) {
                    void openHostSession(filteredHosts[0]);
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

          {/* Quick Connect Action */}
          {quickParsed && (
            <button
              type="button"
              onClick={() => void openQuickConnect(query)}
              style={{
                textAlign: "left",
                width: "100%",
                padding: "10px 12px",
                borderRadius: 12,
                border: "1px solid var(--tvx-accent-border)",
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
                <div style={{ fontSize: 11.5, color: "#CBD5E1" }}>Нажмите Enter для запуска сессии</div>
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

              return (
                <div
                  key={host.id}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    padding: "4px 6px",
                    borderRadius: 12,
                    background: "var(--tvx-subtle)",
                  }}
                >
                  <button
                    type="button"
                    onClick={() => void openHostSession(host)}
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
                    <span style={{ width: 58, fontSize: 11.5, color: host.environment === "prod" ? "#FCA5A5" : "#A1A1AA" }}>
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
            {filteredSnippets.map((snip) => (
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
                  border: "none",
                  background: "transparent",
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
            ))}

            {/* Matching Command History */}
            {filteredHistory.map((cmd) => (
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
                  border: "none",
                  background: "transparent",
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
            ))}

            {/* Matching Themes */}
            {filteredThemes.map((th) => (
              <button
                key={th.id}
                type="button"
                onClick={() => {
                  void setDefaultTheme(th.id);
                  setPaletteOpen(false);
                }}
                style={{
                  textAlign: "left",
                  width: "100%",
                  padding: "8px 12px",
                  borderRadius: 12,
                  border: "none",
                  background: "transparent",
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
            ))}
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
                        onCheckedChange={() => void toggleTunnel(rule)}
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
            }}
          >
            <div style={{ display: "flex", gap: 8 }}>
              <Button
                size="sm"
                onClick={() => {
                  setPaletteOpen(false);
                  void openLocalShell("auto");
                }}
              >
                Локальный шелл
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
