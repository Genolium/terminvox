import { useEffect, useMemo, useRef, useState } from "react";
import { Button, Glass, SearchField } from "glisse";
import {
  buildImportedEntities,
  exportHostsToOpenSshConfig,
  extractSnippetParams,
  parseOpenSshConfig,
  parseQuickConnect,
  renderSnippet,
  resolveEffectiveHostConfig,
  TERMINVOX_THEMES,
} from "@terminvox/core";
import { isTauriEnvironment } from "@terminvox/transport";
import { useIsMobile } from "../hooks/useIsMobile";
import { backend, formatLocalDateStamp, getActiveTabSessionId, useTerminvoxStore } from "../store/useTerminvoxStore";
import { downloadTextFile } from "../utils/downloadBlob";
import { exportHostsToCsv } from "../utils/textHelpers";
import { fuzzyMatch } from "./palette/paletteFuzzy";
import { PaletteResultsList } from "./palette/PaletteResultsList";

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
  const lockVault = useTerminvoxStore((s) => s.lockVault);
  const syncNow = useTerminvoxStore((s) => s.syncNow);
  const masterKey = useTerminvoxStore((s) => s.masterKey);
  const authUser = useTerminvoxStore((s) => s.authUser);
  const gatewayHostLocalDisabled = useTerminvoxStore((s) => s.gatewayHostLocalDisabled);
  const localShellAvailable = isTauriEnvironment() || !gatewayHostLocalDisabled;
  const persistSnapshot = useTerminvoxStore((s) => s.persistSnapshot);
  const setSection = useTerminvoxStore((s) => s.setSection);
  const setKeychainSubTab = useTerminvoxStore((s) => s.setKeychainSubTab);
  const setHostsViewMode = useTerminvoxStore((s) => s.setHostsViewMode);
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
  const activeHosts = useMemo(() => snapshot.hosts.filter((h) => !h.deleted), [snapshot.hosts]);

  const trimmedQuery = query.trim();
  const mode: "all" | "commands" | "tags" | "tunnels" = trimmedQuery.startsWith(">")
    ? "commands"
    : trimmedQuery.startsWith("#")
      ? "tags"
      : trimmedQuery.startsWith("@")
        ? "tunnels"
        : "all";
  const effectiveQuery = mode === "all" ? trimmedQuery : trimmedQuery.slice(1).trim();

  const quickParsed = useMemo(
    () => (mode === "all" ? parseQuickConnect(trimmedQuery) : null),
    [mode, trimmedQuery]
  );

  const filteredTabs = useMemo(() => {
    if (mode !== "all") return [];
    const q = effectiveQuery;
    if (!q) return tabs.slice(0, 3);
    return tabs
      .map((tab) => ({ tab, match: fuzzyMatch(tab.title, q) }))
      .filter((x): x is { tab: (typeof tabs)[number]; match: NonNullable<ReturnType<typeof fuzzyMatch>> } =>
        Boolean(x.match)
      )
      .sort((a, b) => b.match.score - a.match.score)
      .slice(0, 4)
      .map((x) => x.tab);
  }, [tabs, effectiveQuery, mode]);

  const filteredHosts = useMemo(() => {
    if (mode === "commands") return [];
    const q = effectiveQuery;
    const active = snapshot.hosts.filter((h) => !h.deleted);
    if (mode === "tags") {
      return active
        .filter((h) => (q ? h.tags.some((t) => Boolean(fuzzyMatch(t, q))) : h.tags.length > 0))
        .slice(0, 8)
        .map((host) => ({ host, labelIndices: undefined as number[] | undefined }));
    }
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
  }, [snapshot.hosts, effectiveQuery, mode]);

  const filteredTunnels = useMemo(() => {
    if (mode !== "all" && mode !== "tunnels") return [];
    const active = snapshot.tunnels.filter((t) => !t.deleted);
    const q = effectiveQuery;
    if (!q) return active.slice(0, mode === "tunnels" ? 8 : 3);
    return active
      .map((t) => ({
        t,
        match: fuzzyMatch(t.label, q) ?? fuzzyMatch(`${t.localPort}:${t.targetHost}:${t.targetPort}`, q),
      }))
      .filter((x): x is { t: (typeof active)[number]; match: NonNullable<ReturnType<typeof fuzzyMatch>> } =>
        Boolean(x.match)
      )
      .sort((a, b) => b.match.score - a.match.score)
      .slice(0, 5)
      .map((x) => x.t);
  }, [snapshot.tunnels, effectiveQuery, mode]);

  const filteredSnippets = useMemo(() => {
    if (mode !== "all") return [];
    const q = effectiveQuery;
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
  }, [snapshot.snippets, effectiveQuery, mode]);

  const filteredThemes = useMemo(() => {
    if (mode !== "all") return [];
    const q = effectiveQuery;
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
  }, [snapshot.customThemes, effectiveQuery, mode]);

  const filteredHistory = useMemo(() => {
    if (mode !== "all") return [];
    const q = effectiveQuery;
    if (!q) return commandHistory.slice(0, 2);
    return commandHistory
      .map((cmd) => ({ cmd, match: fuzzyMatch(cmd, q) }))
      .filter((x): x is { cmd: string; match: NonNullable<ReturnType<typeof fuzzyMatch>> } => Boolean(x.match))
      .sort((a, b) => b.match.score - a.match.score)
      .slice(0, 3)
      .map((x) => x.cmd);
  }, [commandHistory, effectiveQuery, mode]);

  const globalActions = useMemo(() => {
    const all = [
      ...(localShellAvailable
        ? [
            {
              id: "action:local-shell",
              label: "Новый локальный шелл",
              hint: "Терминал",
              run: async () => {
                setPaletteOpen(false);
                await openLocalShell("auto");
              },
            },
          ]
        : []),
      {
        id: "action:sftp",
        label: "Открыть SFTP-менеджер",
        hint: "SFTP",
        run: () => {
          setPaletteOpen(false);
          setSection("sftp");
        },
      },
      {
        id: "action:snippets",
        label: "Сниппеты и MultiExec",
        hint: "Сниппеты",
        run: () => {
          setPaletteOpen(false);
          setSection("snippets");
        },
      },
      {
        id: "action:tunnels",
        label: "Туннели и проброс портов",
        hint: "Туннели",
        run: () => {
          setPaletteOpen(false);
          setSection("tunnels");
        },
      },
      {
        id: "action:keys",
        label: "SSH-ключи и хранилище",
        hint: "Ключи",
        run: () => {
          setPaletteOpen(false);
          setKeychainSubTab("keys");
          setSection("keychain");
        },
      },
      {
        id: "action:team-vaults",
        label: "Командные сейфы E2EE",
        hint: "Команда",
        run: () => {
          setKeychainSubTab("team");
          setSection("keychain");
          setPaletteOpen(false);
        },
      },
      ...(activeHosts.length > 0
        ? [
            {
              id: "action:export-csv",
              label: "Экспорт хостов в CSV",
              hint: "Хосты",
              run: () => {
                const csv = exportHostsToCsv(activeHosts, groupsMap, idsMap, keysMap, snapshot.defaultThemeId);
                downloadTextFile(`terminvox-hosts-${formatLocalDateStamp()}.csv`, csv, "text/csv;charset=utf-8");
                setPaletteOpen(false);
              },
            },
            {
              id: "action:export-ssh-config",
              label: "Экспорт хостов в OpenSSH config",
              hint: "Хосты",
              run: () => {
                const configText = exportHostsToOpenSshConfig(activeHosts, groupsMap, idsMap);
                if (configText.trim()) {
                  downloadTextFile("terminvox-ssh-config", configText);
                }
                setPaletteOpen(false);
              },
            },
          ]
        : []),
      {
        id: "action:voxpulse-fleet",
        label: "VoxPulse Fleet — мониторинг серверов",
        hint: "Пульс",
        run: () => {
          setHostsViewMode("fleet");
          setSection("hosts");
          setPaletteOpen(false);
        },
      },
      {
        id: "action:check-updates",
        label: "Проверить обновления Terminvox",
        hint: "Релизы",
        run: () => {
          openSettings("account");
          setPaletteOpen(false);
        },
      },
      {
        id: "action:gateway-metrics",
        label: "Статус и метрики шлюза",
        hint: "Настройки",
        run: () => {
          setPaletteOpen(false);
          openSettings("account");
        },
      },
      {
        id: "action:syntax-toggle",
        label: "Переключить подсветку синтаксиса терминала",
        hint: terminalSyntaxHighlight ? "Вкл" : "Выкл",
        run: () => {
          setTerminalSyntaxHighlight(!terminalSyntaxHighlight);
          setPaletteOpen(false);
        },
      },
      ...(masterKey
        ? [
            {
              id: "action:lock",
              label: "Заблокировать сейф",
              hint: "Безопасность",
              run: () => {
                setPaletteOpen(false);
                lockVault();
              },
            },
          ]
        : []),
      ...(authUser
        ? [
            {
              id: "action:sync",
              label: "Синхронизировать сейф сейчас",
              hint: "VoxSync",
              run: async () => {
                setPaletteOpen(false);
                await syncNow();
              },
            },
          ]
        : []),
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
    if (mode === "tags" || mode === "tunnels") return [];
    const q = effectiveQuery;
    if (!q) return mode === "commands" ? all : [];
    return all.filter((a) => Boolean(fuzzyMatch(a.label, q) || fuzzyMatch(a.hint, q)));
  }, [
    activeHosts,
    authUser,
    effectiveQuery,
    groupsMap,
    idsMap,
    keysMap,
    localShellAvailable,
    lockVault,
    masterKey,
    mode,
    openLocalShell,
    openSettings,
    probeHosts,
    setHostsViewMode,
    setKeychainSubTab,
    setPaletteOpen,
    setSection,
    setShortcutsOpen,
    setTerminalSyntaxHighlight,
    snapshot.defaultThemeId,
    syncNow,
    terminalSyntaxHighlight,
    toggleBroadcast,
  ]);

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
  for (const rule of filteredTunnels) {
    selectableActions.push({
      id: `tunnel:${rule.id}`,
      domId: `tvx-pal-tunnel:${rule.id}`,
      run: () => toggleTunnel(rule),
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

  useEffect(() => {
    if (!activeDomId) return;
    document.getElementById(activeDomId)?.scrollIntoView({ block: "nearest" });
  }, [activeDomId]);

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
                aria-activedescendant={selectableActions.length > 0 ? activeDomId : undefined}
                value={query}
                onValueChange={(v) => {
                  setQuery(v);
                  setSelectedIdx(0);
                }}
                placeholder="Хост, >команда, #тег, @туннель или ssh user@host -p 2222..."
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

          <PaletteResultsList
            quickParsed={quickParsed}
            trimmedQuery={trimmedQuery}
            activeActionId={activeActionId}
            selectableCount={selectableActions.length}
            activeTabId={activeTabId}
            filteredTabs={filteredTabs}
            filteredHosts={filteredHosts}
            filteredTunnels={filteredTunnels}
            activeTunnels={activeTunnels}
            filteredSnippets={filteredSnippets}
            filteredHistory={filteredHistory}
            filteredThemes={filteredThemes}
            globalActions={globalActions}
            getHostUsername={(host) =>
              resolveEffectiveHostConfig(host, groupsMap, idsMap, keysMap, snapshot.defaultThemeId).username
            }
            onQuickConnect={() => void runActionSafe(() => openQuickConnect(query))}
            onSelectTab={(tabId) => {
              setActiveTab(tabId);
              setSection("shell");
              setPaletteOpen(false);
            }}
            onOpenHost={(host) => void runActionSafe(() => openHostSession(host))}
            onEditHost={(hostId) => {
              setPaletteOpen(false);
              openHostModal(hostId);
            }}
            onToggleTunnel={(rule) => void runActionSafe(() => toggleTunnel(rule))}
            onRunSnippet={(snip) => {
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
            onSelectHistory={(cmd) => {
              if (activeLeafSessionId) {
                sendTerminalInput(activeLeafSessionId, "\x15" + cmd);
                setSection("shell");
              }
              setPaletteOpen(false);
            }}
            onApplyTheme={(themeId) =>
              void runActionSafe(async () => {
                await setDefaultTheme(themeId);
                setPaletteOpen(false);
              })
            }
            onRunAction={(act) => void runActionSafe(act.run)}
          />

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
              {localShellAvailable && (
                <Button
                  size="sm"
                  onClick={() => {
                    setPaletteOpen(false);
                    void runActionSafe(() => openLocalShell("auto"));
                  }}
                >
                  Локальный шелл
                </Button>
              )}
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
              {localShellAvailable && (
                <Button size="sm" onClick={() => void handleImportLocalConfig()}>
                  Импорт ~/.ssh/config
                </Button>
              )}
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
