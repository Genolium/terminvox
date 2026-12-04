import { useEffect, useMemo, useRef, useState } from "react";
import { Button, Glass, SearchField, Switch } from "glisse";
import {
  buildImportedEntities,
  extractSnippetParams,
  parseOpenSshConfig,
  parseQuickConnect,
  renderSnippet,
  resolveEffectiveHostConfig,
  TERMINVOX_THEMES,
} from "@terminvox/core";
import { useIsMobile } from "../hooks/useIsMobile";
import { backend, getActiveTabSessionId, useTerminvoxStore } from "../store/useTerminvoxStore";

function fuzzyMatch(text: string, query: string): { score: number; indices: number[] } | null {
  const q = query.trim().toLowerCase();
  if (!q) return { score: 0, indices: [] };
  const hay = text.toLowerCase();

  const exactPos = hay.indexOf(q);
  if (exactPos !== -1) {
    const indices = Array.from({ length: q.length }, (_, i) => exactPos + i);
    return { score: (exactPos === 0 ? 120 : 80) - exactPos, indices };
  }

  let qi = 0;
  let score = 0;
  let streak = 0;
  const indices: number[] = [];
  for (let i = 0; i < hay.length && qi < q.length; i++) {
    if (hay[i] === q[qi]) {
      indices.push(i);
      streak += 1;
      score += 5 + streak * 3 + (i === 0 ? 10 : 0);
      qi += 1;
    } else {
      streak = 0;
    }
  }
  return qi === q.length ? { score, indices } : null;
}

function HighlightedText({ text, indices }: { text: string; indices?: number[] }) {
  if (!indices || indices.length === 0) return <>{text}</>;
  const set = new Set(indices);
  return (
    <>
      {Array.from(text).map((ch, idx) =>
        set.has(idx) ? (
          <mark
            key={idx}
            style={{
              background: "var(--tvx-accent-soft)",
              color: "var(--tvx-accent)",
              borderRadius: 2,
              padding: "0 1px",
            }}
          >
            {ch}
          </mark>
        ) : (
          <span key={idx}>{ch}</span>
        )
      )}
    </>
  );
}

export function CommandPalette() {
  const paletteOpen = useTerminvoxStore((s) => s.paletteOpen);
  if (!paletteOpen) return null;
  return <CommandPaletteDialog />;
}

function CommandPaletteDialog() {
  const isMobile = useIsMobile();
  const setPaletteOpen = useTerminvoxStore((s) => s.setPaletteOpen);
  const setShortcutsOpen = useTerminvoxStore((s) => s.setShortcutsOpen);
  const snapshot = useTerminvoxStore((s) => s.snapshot);
  const activeTunnels = useTerminvoxStore((s) => s.activeTunnels);
  const openHostSession = useTerminvoxStore((s) => s.openHostSession);
  const openLocalShell = useTerminvoxStore((s) => s.openLocalShell);
  const openQuickConnect = useTerminvoxStore((s) => s.openQuickConnect);
  const openHostModal = useTerminvoxStore((s) => s.openHostModal);
  const openSettings = useTerminvoxStore((s) => s.openSettings);
  const probeHosts = useTerminvoxStore((s) => s.probeHosts);
  const toggleTunnel = useTerminvoxStore((s) => s.toggleTunnel);
  const toggleBroadcast = useTerminvoxStore((s) => s.toggleBroadcast);
  const persistSnapshot = useTerminvoxStore((s) => s.persistSnapshot);
  const setSection = useTerminvoxStore((s) => s.setSection);
  const setActiveTab = useTerminvoxStore((s) => s.setActiveTab);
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
  const dialogRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const prevFocus = document.activeElement as HTMLElement | null;
    const t = setTimeout(() => inputRef.current?.focus(), 20);
    return () => {
      clearTimeout(t);
      prevFocus?.focus?.();
    };
  }, []);

  const sessions = useTerminvoxStore((s) => s.sessions);

  const groupsMap = useMemo(() => new Map(snapshot.groups.map((g) => [g.id, g])), [snapshot.groups]);
  const idsMap = useMemo(() => new Map(snapshot.identities.map((i) => [i.id, i])), [snapshot.identities]);
  const keysMap = useMemo(() => new Map(snapshot.keys.map((k) => [k.id, k])), [snapshot.keys]);

  const quickParsed = useMemo(() => parseQuickConnect(query), [query]);

  const filteredTabs = useMemo(() => {
    const q = query.trim();
    if (!q) return tabs.slice(0, 3);
    return tabs
      .map((tab) => ({ tab, match: fuzzyMatch(tab.title, q) }))
      .filter((x): x is { tab: (typeof tabs)[number]; match: NonNullable<ReturnType<typeof fuzzyMatch>> } =>
        Boolean(x.match)
      )
      .sort((a, b) => b.match.score - a.match.score)
      .slice(0, 4)
      .map((x) => x.tab);
  }, [tabs, query]);

  const filteredHosts = useMemo(() => {
    const q = query.trim();
    const active = snapshot.hosts.filter((h) => !h.deleted);
    if (!q) {
      return [...active]
        .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || (b.lastConnectedAt ?? 0) - (a.lastConnectedAt ?? 0))
        .slice(0, 6)
        .map((host) => ({ host, labelIndices: undefined as number[] | undefined }));
    }
    return active
      .map((host) => {
        const mLabel = fuzzyMatch(host.label, q);
        const mAddr = fuzzyMatch(host.address, q);
        const mTag = host.tags.map((t) => fuzzyMatch(t, q)).find(Boolean) ?? null;
        const bestScore = Math.max(mLabel?.score ?? -1, mAddr?.score ?? -1, mTag?.score ?? -1);
        return bestScore >= 0 ? { host, score: bestScore, labelIndices: mLabel?.indices } : null;
      })
      .filter((x): x is { host: (typeof active)[number]; score: number; labelIndices: number[] | undefined } =>
        Boolean(x)
      )
      .sort((a, b) => b.score - a.score)
      .slice(0, 6);
  }, [snapshot.hosts, query]);

  const filteredSnippets = useMemo(() => {
    const q = query.trim();
    const active = snapshot.snippets.filter((s) => !s.deleted);
    if (!q) return active.slice(0, 2).map((snip) => ({ snip, nameIndices: undefined as number[] | undefined }));
    return active
      .map((snip) => {
        const mName = fuzzyMatch(snip.name, q);
        const mScript = fuzzyMatch(snip.script, q);
        const bestScore = Math.max(mName?.score ?? -1, mScript?.score ?? -1);
        return bestScore >= 0 ? { snip, score: bestScore, nameIndices: mName?.indices } : null;
      })
      .filter((x): x is { snip: (typeof active)[number]; score: number; nameIndices: number[] | undefined } =>
        Boolean(x)
      )
      .sort((a, b) => b.score - a.score)
      .slice(0, 3);
  }, [snapshot.snippets, query]);

  const filteredThemes = useMemo(() => {
    const q = query.trim();
    if (!q) return [];
    const all = [...snapshot.customThemes, ...TERMINVOX_THEMES];
    return all
      .map((t) => ({ theme: t, match: fuzzyMatch(t.name, q) ?? fuzzyMatch(t.id, q) }))
      .filter((x): x is { theme: (typeof all)[number]; match: NonNullable<ReturnType<typeof fuzzyMatch>> } =>
        Boolean(x.match)
      )
      .sort((a, b) => b.match.score - a.match.score)
      .slice(0, 4)
      .map((x) => x.theme);
  }, [snapshot.customThemes, query]);

  const filteredHistory = useMemo(() => {
    const q = query.trim();
    if (!q) return commandHistory.slice(0, 2);
    return commandHistory
      .map((cmd) => ({ cmd, match: fuzzyMatch(cmd, q) }))
      .filter((x): x is { cmd: string; match: NonNullable<ReturnType<typeof fuzzyMatch>> } => Boolean(x.match))
      .sort((a, b) => b.match.score - a.match.score)
      .slice(0, 3)
      .map((x) => x.cmd);
  }, [commandHistory, query]);

  const globalActions = useMemo(() => {
    const all = [
      {
        id: "action:shortcuts",
        label: "Горячие клавиши Terminvox",
        hint: "? / Ctrl+/",
        run: () => {
          setPaletteOpen(false);
          setShortcutsOpen(true);
        },
      },
      {
        id: "action:probe",
        label: "Проверить доступность всех хостов (TCP Probe)",
        hint: "Хосты",
        run: async () => {
          setPaletteOpen(false);
          setSection("hosts");
          await probeHosts();
        },
      },
      {
        id: "action:broadcast",
        label: "Переключить мультиввод в сплиты",
        hint: "Терминал",
        run: () => {
          toggleBroadcast();
          setPaletteOpen(false);
        },
      },
      {
        id: "action:settings",
        label: "Открыть настройки и темы оформления",
        hint: "Настройки",
        run: () => {
          setPaletteOpen(false);
          openSettings("themes");
        },
      },
    ];
    const q = query.trim();
    if (!q) return [];
    return all.filter((a) => Boolean(fuzzyMatch(a.label, q) || fuzzyMatch(a.hint, q)));
  }, [openSettings, probeHosts, query, setPaletteOpen, setSection, setShortcutsOpen, toggleBroadcast]);

  const activeLeafSessionId = getActiveTabSessionId(tabs, activeTabId);
  const activeSession = activeLeafSessionId ? sessions[activeLeafSessionId] : undefined;
  const activeResolvedHost = useMemo(() => {
    const base = activeSession?.hostConfig;
    if (!base) return undefined;
    const eff = resolveEffectiveHostConfig(base, groupsMap, idsMap, keysMap, snapshot.defaultThemeId);
    return { ...base, username: eff.username || base.username };
  }, [activeSession, groupsMap, idsMap, keysMap, snapshot.defaultThemeId]);

  const runActionSafe = async (fn: () => Promise<unknown> | unknown) => {
    setPaletteError(null);
    try {
      await fn();
    } catch (err) {
      setPaletteError(err instanceof Error ? err.message : String(err));
    }
  };

  type ActionEntry = { id: string; domId: string; run: () => Promise<unknown> | unknown };
  const selectableActions: ActionEntry[] = [];
  if (quickParsed) {
    selectableActions.push({ id: "quick", domId: "tvx-pal-quick", run: () => openQuickConnect(query) });
  }
  for (const tab of filteredTabs) {
    selectableActions.push({
      id: `tab:${tab.id}`,
      domId: `tvx-pal-tab:${tab.id}`,
      run: () => {
        setActiveTab(tab.id);
        setSection("shell");
        setPaletteOpen(false);
      },
    });
  }
  for (const { host } of filteredHosts) {
    selectableActions.push({
      id: `host:${host.id}`,
      domId: `tvx-pal-host:${host.id}`,
      run: () => openHostSession(host),
    });
  }
  for (const { snip } of filteredSnippets) {
    selectableActions.push({
      id: `snip:${snip.id}`,
      domId: `tvx-pal-snip:${snip.id}`,
      run: () => {
        const params = extractSnippetParams(snip.script);
        if (params.length === 0 && activeLeafSessionId) {
          sendTerminalInput(
            activeLeafSessionId,
            renderSnippet(snip.script, {}, activeResolvedHost) + "\r"
          );
          setPaletteOpen(false);
        } else {
          setPaletteOpen(false);
          setSection("snippets");
        }
      },
    });
  }
  for (let histIdx = 0; histIdx < filteredHistory.length; histIdx += 1) {
    const cmd = filteredHistory[histIdx];
    selectableActions.push({
      id: `hist:${histIdx}`,
      domId: `tvx-pal-hist-${histIdx}`,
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
      domId: `tvx-pal-theme:${th.id}`,
      run: async () => {
        await setDefaultTheme(th.id);
        setPaletteOpen(false);
      },
    });
  }
  for (const act of globalActions) {
    selectableActions.push({ id: act.id, domId: `tvx-pal-${act.id}`, run: act.run });
  }

  const clampedIdx = selectableActions.length > 0 ? Math.min(selectedIdx, selectableActions.length - 1) : 0;
  const activeActionId = selectableActions[clampedIdx]?.id;
  const activeDomId = selectableActions[clampedIdx]?.domId;

  const handleImportLocalConfig = async () => {
    setPaletteError(null);
    try {
      const res = await backend.importLocalSshConfig();
      if (!res.raw.trim()) {
        setImportMessage(`Файл ${res.path} пуст или не найден`);
        return;
      }
      const drafts = parseOpenSshConfig(res.raw);
      const { hosts, tunnels } = buildImportedEntities(drafts, snapshot.vaults[0]?.id ?? "vault_personal");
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
      role="dialog"
      aria-modal="true"
      aria-label="Командная палитра"
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 60,
        background: "var(--tvx-overlay)",
        display: "flex",
        alignItems: "flex-start",
        justifyContent: "center",
        paddingTop: isMobile ? "calc(14px + var(--tvx-safe-top))" : 104,
        paddingBottom: isMobile ? "calc(14px + var(--tvx-safe-bottom))" : 24,
      }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setPaletteOpen(false);
      }}
      onKeyDown={(e) => {
        if (e.key === "Tab" && dialogRef.current) {
          const focusable = Array.from(
            dialogRef.current.querySelectorAll<HTMLElement>(
              'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])'
            )
          );
          if (focusable.length > 0) {
            const first = focusable[0];
            const last = focusable[focusable.length - 1];
            if (e.shiftKey && document.activeElement === first) {
              e.preventDefault();
              last.focus();
            } else if (!e.shiftKey && document.activeElement === last) {
              e.preventDefault();
              first.focus();
            }
          }
        }
      }}
    >
      <div ref={dialogRef} style={{ width: 690, maxWidth: "calc(100vw - 24px)" }}>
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
                role="combobox"
                aria-expanded="true"
                aria-haspopup="listbox"
                aria-label="Поиск хостов, вкладок, сниппетов или быстрый вход ssh"
                aria-controls="tvx-palette-listbox"
                aria-activedescendant={activeDomId}
                value={query}
                onValueChange={(v) => {
                  setQuery(v);
                  setSelectedIdx(0);
                }}
                placeholder="Хост, вкладка, сниппет, тема или ssh user@host -p 2222..."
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

          {paletteError && (
            <div role="alert" style={{ fontSize: 12, color: "var(--tvx-danger)" }}>
              {paletteError}
            </div>
          )}

          <div
            id="tvx-palette-listbox"
            role="listbox"
            aria-label="Результаты командной палитры"
            style={{ display: "flex", flexDirection: "column", gap: 3 }}
          >
            {quickParsed && (
              <button
                id="tvx-pal-quick"
                role="option"
                aria-selected={activeActionId === "quick"}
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
                  marginBottom: 4,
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
            {filteredTabs.map((tab) => {
              const id = `tab:${tab.id}`;
              const isSelected = activeActionId === id;
              return (
                <button
                  key={id}
                  id={`tvx-pal-${id}`}
                  role="option"
                  aria-selected={isSelected}
                  type="button"
                  onClick={() => {
                    setActiveTab(tab.id);
                    setSection("shell");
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
                  <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                    <span style={{ width: 64, fontSize: 11.5, color: "var(--tvx-emerald)", fontWeight: 600 }}>Вкладка</span>
                    <span style={{ fontSize: 13, fontWeight: 500 }}>{tab.title}</span>
                  </div>
                  <span style={{ fontFamily: "var(--tvx-mono)", fontSize: 11.5, color: "var(--tvx-muted)" }}>
                    {tab.id === activeTabId ? "Активна" : "Перейти"}
                  </span>
                </button>
              );
            })}

            {filteredHosts.map(({ host, labelIndices }) => {
              const eff = resolveEffectiveHostConfig(host, groupsMap, idsMap, keysMap, snapshot.defaultThemeId);
              const id = `host:${host.id}`;
              const isSelected = activeActionId === id;
              return (
                <div
                  key={id}
                  role="presentation"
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
                    id={`tvx-pal-${id}`}
                    role="option"
                    aria-selected={isSelected}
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
                        width: 64,
                        fontSize: 11.5,
                        color: host.environment === "prod" ? "var(--tvx-danger)" : "var(--tvx-muted)",
                        fontWeight: host.environment === "prod" ? 700 : 500,
                      }}
                    >
                      {host.pinned ? "★ " : ""}
                      {host.environment === "prod" ? "PROD" : host.protocol.toUpperCase()}
                    </span>
                    <div>
                      <div style={{ fontSize: 13.5, fontWeight: 600 }}>
                        <HighlightedText text={host.label} indices={labelIndices} />
                      </div>
                      <div style={{ fontFamily: "var(--tvx-mono)", fontSize: 11.5, color: "var(--tvx-muted)" }}>
                        {eff.username}@{host.address}:{host.port}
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

            {filteredSnippets.map(({ snip, nameIndices }) => {
              const id = `snip:${snip.id}`;
              const isSelected = activeActionId === id;
              return (
                <button
                  key={id}
                  id={`tvx-pal-${id}`}
                  role="option"
                  aria-selected={isSelected}
                  type="button"
                  onClick={() => {
                    const params = extractSnippetParams(snip.script);
                    if (params.length === 0 && activeLeafSessionId) {
                      sendTerminalInput(
                        activeLeafSessionId,
                        renderSnippet(snip.script, {}, activeResolvedHost) + "\r"
                      );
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
                    <span style={{ width: 64, fontSize: 11.5, color: "var(--tvx-muted)" }}>Сниппет</span>
                    <div>
                      <div style={{ fontSize: 13, fontWeight: 500 }}>
                        <HighlightedText text={snip.name} indices={nameIndices} />
                      </div>
                      <div style={{ fontFamily: "var(--tvx-mono)", fontSize: 11.5, color: "var(--tvx-muted)" }}>
                        {snip.script}
                      </div>
                    </div>
                  </div>
                  <span style={{ fontFamily: "var(--tvx-mono)", fontSize: 11.5, color: "var(--tvx-text-secondary)" }}>
                    Вставить
                  </span>
                </button>
              );
            })}

            {filteredHistory.map((cmd, histIdx) => {
              const id = `hist:${histIdx}`;
              const isSelected = activeActionId === id;
              return (
                <button
                  key={id}
                  id={`tvx-pal-hist-${histIdx}`}
                  role="option"
                  aria-selected={isSelected}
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
                    <span style={{ width: 64, fontSize: 11.5, color: "var(--tvx-muted)", flexShrink: 0 }}>История</span>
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

            {filteredThemes.map((th) => {
              const id = `theme:${th.id}`;
              const isSelected = activeActionId === id;
              const swatches = [th.background, th.foreground, th.cursor, th.green, th.blue, th.magenta];
              return (
                <button
                  key={id}
                  id={`tvx-pal-${id}`}
                  role="option"
                  aria-selected={isSelected}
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
                    gap: 10,
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                    <span style={{ width: 64, fontSize: 11.5, color: "var(--tvx-muted)" }}>Тема</span>
                    <span style={{ fontSize: 13, fontWeight: 500 }}>{th.name}</span>
                    <span style={{ display: "inline-flex", gap: 3 }}>
                      {swatches.map((hex, i) => (
                        <span
                          key={i}
                          style={{
                            width: 10,
                            height: 10,
                            borderRadius: 3,
                            background: hex,
                            border: "1px solid var(--tvx-border)",
                          }}
                        />
                      ))}
                    </span>
                  </div>
                  <span style={{ fontFamily: "var(--tvx-mono)", fontSize: 11.5, color: "var(--tvx-text-secondary)" }}>
                    Применить
                  </span>
                </button>
              );
            })}

            {globalActions.map((act) => {
              const isSelected = activeActionId === act.id;
              return (
                <button
                  key={act.id}
                  id={`tvx-pal-${act.id}`}
                  role="option"
                  aria-selected={isSelected}
                  type="button"
                  onClick={() => void runActionSafe(act.run)}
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
                    <span style={{ width: 64, fontSize: 11.5, color: "var(--tvx-accent)" }}>Команда</span>
                    <span style={{ fontSize: 13, fontWeight: 500 }}>{act.label}</span>
                  </div>
                  <span style={{ fontFamily: "var(--tvx-mono)", fontSize: 11.5, color: "var(--tvx-muted)" }}>{act.hint}</span>
                </button>
              );
            })}
          </div>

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
              <Button
                size="sm"
                onClick={() => {
                  setPaletteOpen(false);
                  setShortcutsOpen(true);
                }}
              >
                Клавиши (?)
              </Button>
            </div>
            {importMessage && (
              <span role="status" style={{ fontSize: 12, color: "var(--tvx-emerald)" }}>
                {importMessage}
              </span>
            )}
          </div>
        </Glass>
      </div>
    </div>
  );
}
