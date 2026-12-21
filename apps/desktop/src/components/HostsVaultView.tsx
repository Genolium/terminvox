import { useEffect, useMemo, useRef, useState } from "react";
import { Button, Checkbox, Dialog, Input, Modal, SearchField, Select } from "glisse";
import { LayoutGrid, List, Star, Wifi } from "lucide-react";
import { exportHostsToOpenSshConfig, resolveEffectiveHostConfig, TERMINVOX_THEMES, type EnvironmentKind, type HostGroup } from "@terminvox/core";
import { isTauriEnvironment } from "@terminvox/transport";
import { useIsMobile } from "../hooks/useIsMobile";
import { formatLocalDateStamp, useTerminvoxStore } from "../store/useTerminvoxStore";
import { copyTextSafe } from "../utils/clipboard";
import { downloadTextFile } from "../utils/downloadBlob";
import { buildSshCliCommand } from "../utils/sshCommand";
import { exportHostsToCsv } from "../utils/textHelpers";

export function HostsVaultView() {
  const isMobile = useIsMobile();
  const snapHosts = useTerminvoxStore((s) => s.snapshot.hosts);
  const snapGroups = useTerminvoxStore((s) => s.snapshot.groups);
  const snapIdentities = useTerminvoxStore((s) => s.snapshot.identities);
  const snapKeys = useTerminvoxStore((s) => s.snapshot.keys);
  const snapWorkspaces = useTerminvoxStore((s) => s.snapshot.workspaces);
  const customThemes = useTerminvoxStore((s) => s.snapshot.customThemes);
  const defaultThemeId = useTerminvoxStore((s) => s.snapshot.defaultThemeId);
  const hasTabs = useTerminvoxStore((s) => s.tabs.length > 0);
  const openHostModal = useTerminvoxStore((s) => s.openHostModal);
  const upsertHost = useTerminvoxStore((s) => s.upsertHost);
  const batchMoveHostsToGroup = useTerminvoxStore((s) => s.batchMoveHostsToGroup);
  const batchDeleteHosts = useTerminvoxStore((s) => s.batchDeleteHosts);
  const toggleHostPinned = useTerminvoxStore((s) => s.toggleHostPinned);
  const probeHosts = useTerminvoxStore((s) => s.probeHosts);
  const hostProbes = useTerminvoxStore((s) => s.hostProbes);
  const probingHosts = useTerminvoxStore((s) => s.probingHosts);
  const openHostSession = useTerminvoxStore((s) => s.openHostSession);
  const openHostInSftp = useTerminvoxStore((s) => s.openHostInSftp);
  const openLocalShell = useTerminvoxStore((s) => s.openLocalShell);
  const gatewayHostLocalDisabled = useTerminvoxStore((s) => s.gatewayHostLocalDisabled);
  const localShellAvailable = isTauriEnvironment() || !gatewayHostLocalDisabled;
  const upsertGroup = useTerminvoxStore((s) => s.upsertGroup);
  const deleteGroup = useTerminvoxStore((s) => s.deleteGroup);
  const launchWorkspacePreset = useTerminvoxStore((s) => s.launchWorkspacePreset);
  const deleteWorkspacePreset = useTerminvoxStore((s) => s.deleteWorkspacePreset);

  const [query, setQuery] = useState("");
  const [envFilter, setEnvFilter] = useState<"all" | EnvironmentKind>("all");
  const [tagFilter, setTagFilter] = useState<string>("all");
  const [selectedGroupId, setSelectedGroupId] = useState<string>("all");
  const [pinnedOnly, setPinnedOnly] = useState(false);
  const [sortBy, setSortBy] = useState<"default" | "name" | "recent" | "rtt" | "env">("default");
  const [viewMode, setViewMode] = useState<"list" | "grid">("list");
  const [copiedHostId, setCopiedHostId] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const searchWrapRef = useRef<HTMLDivElement | null>(null);
  const [vaultError, setVaultError] = useState<string | null>(null);
  const [confirmDeleteGroup, setConfirmDeleteGroup] = useState(false);
  const [selectedHostIds, setSelectedHostIds] = useState<Set<string>>(() => new Set());
  const [batchGroupId, setBatchGroupId] = useState("");
  const [batchConfirmDelete, setBatchConfirmDelete] = useState(false);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey) return;
      if (document.querySelector('[role="dialog"]')) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target?.isContentEditable) return;
      const input = searchWrapRef.current?.querySelector("input");
      if (!input) return;
      e.preventDefault();
      e.stopPropagation();
      window.requestAnimationFrame(() => {
        input.focus();
        input.select();
      });
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);

  const handleExportSshConfig = () => {
    const configText = exportHostsToOpenSshConfig(activeHosts, groupsMap, idsMap);
    if (!configText.trim()) return;
    downloadTextFile("terminvox-ssh-config", configText);
  };

  const handleExportCsv = () => {
    if (activeHosts.length === 0) return;
    const csv = exportHostsToCsv(activeHosts, groupsMap, idsMap, keysMap, defaultThemeId);
    downloadTextFile(`terminvox-hosts-${formatLocalDateStamp()}.csv`, csv, "text/csv;charset=utf-8");
  };

  const handleDuplicateHost = async (host: typeof activeHosts[number]) => {
    setVaultError(null);
    try {
      await upsertHost({
        vaultId: host.vaultId,
        groupId: host.groupId,
        label: `${host.label} (копия)`,
        address: host.address,
        port: host.port,
        protocol: host.protocol,
        environment: host.environment,
        tags: [...host.tags],
        notes: host.notes,
        username: host.username,
        identityId: host.identityId,
        keyId: host.keyId,
        jumpHostId: host.jumpHostId,
        themeId: host.themeId,
        startupSnippetId: host.startupSnippetId,
        osHint: host.osHint,
        legacyKex: host.legacyKex,
        agentForwarding: host.agentForwarding,
        keepAliveSec: host.keepAliveSec,
      });
    } catch (err) {
      setVaultError(err instanceof Error ? err.message : String(err));
    }
  };

  const copySshCommand = async (host: typeof activeHosts[number], eff: { username: string; jumpHostId?: string }) => {
    const cmd = buildSshCliCommand(
      host,
      eff,
      activeHostsById,
      groupsMap,
      idsMap,
      keysMap,
      defaultThemeId
    );
    const copied = await copyTextSafe(cmd);
    if (copied) {
      setCopiedHostId(host.id);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopiedHostId((cur) => (cur === host.id ? null : cur));
      }, 1600);
    }
  };

  // Group editor modal state
  const [groupModalOpen, setGroupModalOpen] = useState(false);
  const [editingGroup, setEditingGroup] = useState<HostGroup | null>(null);
  const [grpName, setGrpName] = useState("");
  const [grpParentId, setGrpParentId] = useState("");
  const [grpUser, setGrpUser] = useState("");
  const [grpKeyId, setGrpKeyId] = useState("");
  const [grpJumpId, setGrpJumpId] = useState("");
  const [grpThemeId, setGrpThemeId] = useState("");

  const activeGroups = useMemo(() => snapGroups.filter((g) => !g.deleted), [snapGroups]);
  const activeHosts = useMemo(() => snapHosts.filter((h) => !h.deleted), [snapHosts]);
  const activeWorkspaces = useMemo(() => snapWorkspaces.filter((w) => !w.deleted), [snapWorkspaces]);

  const groupsMap = useMemo(() => new Map(activeGroups.map((g) => [g.id, g])), [activeGroups]);
  const idsMap = useMemo(() => new Map(snapIdentities.filter((i) => !i.deleted).map((i) => [i.id, i])), [snapIdentities]);
  const keysMap = useMemo(() => new Map(snapKeys.filter((k) => !k.deleted).map((k) => [k.id, k])), [snapKeys]);

  const effectiveByHostId = useMemo(
    () =>
      new Map(
        activeHosts.map((h) => [h.id, resolveEffectiveHostConfig(h, groupsMap, idsMap, keysMap, defaultThemeId)])
      ),
    [activeHosts, groupsMap, idsMap, keysMap, defaultThemeId]
  );

  const allTags = useMemo(() => {
    const set = new Set<string>();
    for (const h of activeHosts) {
      for (const t of h.tags) {
        if (t.trim()) set.add(t.trim());
      }
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [activeHosts]);

  const groupTree = useMemo(() => {
    const childrenMap = new Map<string | null, HostGroup[]>();
    for (const g of activeGroups) {
      const parentKey = g.parentId && groupsMap.has(g.parentId) && g.parentId !== g.id ? g.parentId : null;
      const list = childrenMap.get(parentKey) ?? [];
      list.push(g);
      childrenMap.set(parentKey, list);
    }
    for (const list of childrenMap.values()) {
      list.sort((a, b) => a.name.localeCompare(b.name));
    }

    const result: Array<{ group: HostGroup; depth: number; descendantIds: Set<string> }> = [];
    const visited = new Set<string>();
    const visit = (grp: HostGroup, depth: number): Set<string> => {
      visited.add(grp.id);
      const ids = new Set<string>([grp.id]);
      const idx = result.length;
      result.push({ group: grp, depth, descendantIds: ids });
      const children = childrenMap.get(grp.id) ?? [];
      for (const child of children) {
        if (visited.has(child.id)) continue;
        const childIds = visit(child, Math.min(depth + 1, 6));
        for (const cid of childIds) ids.add(cid);
      }
      result[idx].descendantIds = ids;
      return ids;
    };

    for (const root of childrenMap.get(null) ?? []) {
      if (!visited.has(root.id)) visit(root, 0);
    }
    for (const g of activeGroups) {
      if (!visited.has(g.id)) visit(g, 0);
    }
    return result;
  }, [activeGroups, groupsMap]);

  const groupNodeById = useMemo(
    () => new Map(groupTree.map((n) => [n.group.id, n])),
    [groupTree]
  );

  const selectedGroupScope = useMemo(
    () =>
      selectedGroupId !== "all" && selectedGroupId !== "ungrouped"
        ? groupNodeById.get(selectedGroupId)?.descendantIds ?? new Set([selectedGroupId])
        : null,
    [selectedGroupId, groupNodeById]
  );

  const parentGroupCandidates = useMemo(() => {
    if (!editingGroup) return groupTree;
    const excluded = groupNodeById.get(editingGroup.id)?.descendantIds ?? new Set([editingGroup.id]);
    return groupTree.filter((n) => !excluded.has(n.group.id));
  }, [editingGroup, groupTree, groupNodeById]);

  const probeSummary = useMemo(() => {
    const entries = activeHosts.map((h) => hostProbes[h.id]).filter(Boolean);
    if (entries.length === 0) return null;
    let reachable = 0;
    let unreachable = 0;
    let rttSum = 0;
    let rttCount = 0;
    for (const p of entries) {
      if (p.reachable) {
        reachable += 1;
        if (typeof p.rttMs === "number" && Number.isFinite(p.rttMs)) {
          rttSum += p.rttMs;
          rttCount += 1;
        }
      } else {
        unreachable += 1;
      }
    }
    return {
      reachable,
      unreachable,
      avgRttMs: rttCount > 0 ? Math.round(rttSum / rttCount) : null,
    };
  }, [activeHosts, hostProbes]);

  const filteredHosts = useMemo(() => {
    const q = query.trim().toLowerCase();
    return activeHosts
      .filter((h) => {
        if (pinnedOnly && !h.pinned) return false;
        if (envFilter !== "all" && h.environment !== envFilter) return false;
        if (tagFilter !== "all" && !h.tags.includes(tagFilter)) return false;
        if (selectedGroupId === "ungrouped" && h.groupId) return false;
        if (selectedGroupScope && (!h.groupId || !selectedGroupScope.has(h.groupId))) return false;
        if (!q) return true;
        return (
          h.label.toLowerCase().includes(q) ||
          h.address.toLowerCase().includes(q) ||
          h.tags.some((t) => t.toLowerCase().includes(q)) ||
          (h.notes && h.notes.toLowerCase().includes(q)) ||
          (h.osHint && h.osHint.toLowerCase().includes(q))
        );
      })
      .sort((a, b) => {
        if (sortBy === "name") return a.label.localeCompare(b.label);
        if (sortBy === "recent") return (b.lastConnectedAt ?? 0) - (a.lastConnectedAt ?? 0);
        if (sortBy === "rtt") {
          const ar = hostProbes[a.id]?.reachable ? (hostProbes[a.id].rttMs ?? Number.MAX_SAFE_INTEGER) : Number.MAX_SAFE_INTEGER;
          const br = hostProbes[b.id]?.reachable ? (hostProbes[b.id].rttMs ?? Number.MAX_SAFE_INTEGER) : Number.MAX_SAFE_INTEGER;
          return ar - br || a.label.localeCompare(b.label);
        }
        if (sortBy === "env") {
          const rank: Record<EnvironmentKind, number> = { prod: 0, staging: 1, dev: 2, local: 3 };
          return (rank[a.environment] ?? 4) - (rank[b.environment] ?? 4) || a.label.localeCompare(b.label);
        }
        return Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || (b.lastConnectedAt ?? 0) - (a.lastConnectedAt ?? 0);
      });
  }, [activeHosts, pinnedOnly, envFilter, tagFilter, selectedGroupId, selectedGroupScope, query, sortBy, hostProbes]);

  const groupHostCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const h of activeHosts) {
      if (h.groupId) map.set(h.groupId, (map.get(h.groupId) ?? 0) + 1);
    }
    return map;
  }, [activeHosts]);

  const getRecursiveGroupCount = (descendantIds: Set<string>): number => {
    let total = 0;
    for (const gid of descendantIds) {
      total += groupHostCounts.get(gid) ?? 0;
    }
    return total;
  };

  const recentHosts = useMemo(
    () =>
      activeHosts
        .filter((h) => typeof h.lastConnectedAt === "number" && h.lastConnectedAt > 0)
        .sort((a, b) => (b.lastConnectedAt ?? 0) - (a.lastConnectedAt ?? 0))
        .slice(0, 4),
    [activeHosts]
  );

  const ungroupedCount = useMemo(() => activeHosts.filter((h) => !h.groupId).length, [activeHosts]);

  const openGroupEditor = (grp: HostGroup | null) => {
    setEditingGroup(grp);
    setConfirmDeleteGroup(false);
    setVaultError(null);
    setGrpName(grp?.name ?? "");
    setGrpParentId(grp?.parentId ?? "");
    setGrpUser(grp?.username ?? "");
    setGrpKeyId(grp?.keyId ?? "");
    setGrpJumpId(grp?.jumpHostId ?? "");
    setGrpThemeId(grp?.themeId ?? "");
    setGroupModalOpen(true);
  };

  const handleSaveGroup = async () => {
    if (!grpName.trim()) {
      setVaultError("Укажите название группы хостов.");
      return;
    }
    setVaultError(null);
    try {
      await upsertGroup({
        id: editingGroup?.id,
        parentId: grpParentId || null,
        name: grpName.trim(),
        username: grpUser.trim() || undefined,
        keyId: grpKeyId || undefined,
        jumpHostId: grpJumpId || undefined,
        themeId: grpThemeId || undefined,
      });
      setGroupModalOpen(false);
    } catch (err) {
      setVaultError(err instanceof Error ? err.message : String(err));
    }
  };

  const activeHostsById = useMemo(() => new Map(activeHosts.map((h) => [h.id, h])), [activeHosts]);

  const getJumpChainLabels = (host: typeof activeHosts[number]): string[] => {
    const labels: string[] = [];
    const visited = new Set<string>([host.id]);
    let curJumpId =
      effectiveByHostId.get(host.id)?.jumpHostId ??
      resolveEffectiveHostConfig(host, groupsMap, idsMap, keysMap, defaultThemeId).jumpHostId;
    while (curJumpId && labels.length < 3 && !visited.has(curJumpId)) {
      const jHost = activeHostsById.get(curJumpId);
      if (!jHost || jHost.deleted) break;
      visited.add(curJumpId);
      labels.push(jHost.label);
      const jEff =
        effectiveByHostId.get(jHost.id) ??
        resolveEffectiveHostConfig(jHost, groupsMap, idsMap, keysMap, defaultThemeId);
      curJumpId = jEff.jumpHostId;
    }
    return labels.reverse();
  };

  const selectedHosts = useMemo(
    () => activeHosts.filter((h) => selectedHostIds.has(h.id)),
    [activeHosts, selectedHostIds]
  );

  const toggleHostSelected = (hostId: string) => {
    setSelectedHostIds((prev) => {
      const next = new Set(prev);
      if (next.has(hostId)) next.delete(hostId);
      else next.add(hostId);
      return next;
    });
  };

  const showSidebar = activeGroups.length > 0 || activeWorkspaces.length > 0;

  return (
    <div
      className="tvx-page"
      style={{
        display: "flex",
        flexDirection: "column",
        gap: isMobile ? 12 : 16,
        overflow: "hidden",
      }}
    >
      {/* Top Bar */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <div>
          <h1 style={{ fontSize: 18, fontWeight: 600 }}>Хосты и инфраструктура</h1>
          <p style={{ fontSize: 12.5, color: "var(--tvx-muted)" }}>
            {activeHosts.length > 0
              ? `Серверов: ${activeHosts.length} · Групп: ${activeGroups.length}. Клик открывает новую вкладку терминала.`
              : localShellAvailable
                ? "Сейф чист. Добавьте первый SSH-сервер или запустите локальный терминал."
                : "Сейф чист. Добавьте первый SSH-сервер или импортируйте ~/.ssh/config."}
          </p>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", width: isMobile ? "100%" : "auto" }}>
          <div ref={searchWrapRef} style={{ width: isMobile ? "100%" : 250 }}>
            <SearchField
              aria-label="Поиск хостов"
              size="sm"
              value={query}
              onValueChange={setQuery}
              placeholder="Имя, IP, тег... (/)"
            />
          </div>
          <Button size="sm" onClick={() => openGroupEditor(null)}>
            + Группа
          </Button>
          {activeHosts.length > 0 && (
            <>
              <Button
                size="sm"
                loading={probingHosts}
                icon={<Wifi size={12} strokeWidth={1.7} />}
                onClick={() => void probeHosts()}
                title="Проверить TCP/SSH доступность всех серверов"
              >
                Проверить
              </Button>
              <Button size="sm" onClick={handleExportSshConfig} title="Экспортировать SSH-хосты в формат ~/.ssh/config">
                Экспорт ssh config
              </Button>
              <Button size="sm" onClick={handleExportCsv} title="Экспортировать инвентарь хостов в CSV (без паролей и ключей)">
                Экспорт CSV
              </Button>
            </>
          )}
          {localShellAvailable && (
            <Button size="sm" onClick={() => void openLocalShell("auto")}>
              Локальный шелл
            </Button>
          )}
          <Button size="sm" variant="filled" onClick={() => openHostModal(null)}>
            + Новый хост
          </Button>
        </div>
      </div>

      {/* Environment Filter Row */}
      {activeHosts.length > 0 && (
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
            <Button
              size="sm"
              variant={pinnedOnly ? "filled" : "glass"}
              icon={<Star size={12} strokeWidth={1.8} fill={pinnedOnly ? "currentColor" : "none"} />}
              onClick={() => setPinnedOnly((v) => !v)}
            >
              Избранные
            </Button>
            {(
              [
                { id: "all", label: "Все контуры" },
                { id: "prod", label: "PROD" },
                { id: "staging", label: "Staging" },
                { id: "dev", label: "Development" },
              ] as const
            ).map((item) => (
              <Button
                key={item.id}
                size="sm"
                variant={envFilter === item.id ? "filled" : "glass"}
                onClick={() => setEnvFilter(item.id)}
              >
                {item.label}
              </Button>
            ))}
            {allTags.length > 0 && (
              <div style={{ display: "flex", gap: 4, alignItems: "center", flexWrap: "wrap", marginLeft: 6 }}>
                <span style={{ fontSize: 11.5, color: "var(--tvx-muted)" }}>Теги:</span>
                {tagFilter !== "all" && (
                  <Button size="sm" variant="glass" onClick={() => setTagFilter("all")}>
                    Все теги
                  </Button>
                )}
                {allTags.slice(0, 10).map((tag) => (
                  <Button
                    key={tag}
                    size="sm"
                    variant={tagFilter === tag ? "filled" : "glass"}
                    onClick={() => setTagFilter((cur) => (cur === tag ? "all" : tag))}
                  >
                    #{tag}
                  </Button>
                ))}
              </div>
            )}
          </div>
          <div style={{ display: "inline-flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
            <Select
              aria-label="Сортировка хостов"
              size="sm"
              value={sortBy}
              onValueChange={(v) => setSortBy(v as typeof sortBy)}
              items={[
                { value: "default", label: "Сорт: Закреплённые" },
                { value: "name", label: "По имени" },
                { value: "recent", label: "По недавним" },
                { value: "rtt", label: "По RTT" },
                { value: "env", label: "По контуру" },
              ]}
            />
            {!isMobile && (
              <div style={{ display: "inline-flex", gap: 4 }}>
                <Button
                  size="sm"
                  aria-label="Вид списка"
                  variant={viewMode === "list" ? "filled" : "glass"}
                  icon={<List size={13} strokeWidth={1.7} />}
                  onClick={() => setViewMode("list")}
                />
                <Button
                  size="sm"
                  aria-label="Вид карточек"
                  variant={viewMode === "grid" ? "filled" : "glass"}
                  icon={<LayoutGrid size={13} strokeWidth={1.7} />}
                  onClick={() => setViewMode("grid")}
                />
              </div>
            )}
          </div>
        </div>
      )}

      {/* Recent Hosts Quick-Connect Strip */}
      {recentHosts.length > 0 && !query.trim() && (
        <div className="tvx-no-scrollbar" style={{ display: "flex", alignItems: "center", gap: 8, overflowX: "auto", flexShrink: 0 }}>
          <span style={{ fontSize: 11.5, color: "var(--tvx-muted)", fontWeight: 600, whiteSpace: "nowrap" }}>
            Недавние:
          </span>
          {recentHosts.map((h) => {
            const probe = hostProbes[h.id];
            return (
              <Button
                key={h.id}
                size="sm"
                variant="glass"
                onClick={() => void openHostSession(h)}
                title={`Подключиться к ${h.label} (${h.address})`}
              >
                <span>{h.label}</span>
                {probe && (
                  <span
                    style={{
                      marginLeft: 6,
                      fontFamily: "var(--tvx-mono)",
                      fontSize: 10.5,
                      color: probe.reachable ? "var(--tvx-emerald)" : "var(--tvx-danger)",
                    }}
                  >
                    {probe.reachable ? `${probe.rttMs ?? 0}мс` : "off"}
                  </span>
                )}
              </Button>
            );
          })}
        </div>
      )}

      {/* Probe Health Summary Bar */}
      {probeSummary && (
        <div
          role="status"
          style={{
            display: "flex",
            alignItems: "center",
            gap: 12,
            flexWrap: "wrap",
            fontSize: 12,
            color: "var(--tvx-text-secondary)",
            padding: "6px 12px",
            borderRadius: 10,
            border: "1px solid var(--tvx-border-soft)",
            background: "var(--tvx-surface)",
            flexShrink: 0,
          }}
        >
          <span style={{ color: "var(--tvx-emerald)", fontWeight: 600 }}>Доступно: {probeSummary.reachable}</span>
          <span style={{ color: probeSummary.unreachable > 0 ? "var(--tvx-danger)" : "var(--tvx-muted)", fontWeight: 600 }}>
            Недоступно: {probeSummary.unreachable}
          </span>
          {probeSummary.avgRttMs !== null && (
            <span style={{ fontFamily: "var(--tvx-mono)", color: "var(--tvx-muted)" }}>
              Средний RTT: {probeSummary.avgRttMs} мс
            </span>
          )}
        </div>
      )}

      {vaultError && !groupModalOpen && (
        <div role="alert" style={{ fontSize: 12.5, color: "var(--tvx-danger)", flexShrink: 0 }}>
          {vaultError}
        </div>
      )}

      {/* Multi-Select Batch Action Bar */}
      {selectedHosts.length > 0 && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            flexWrap: "wrap",
            padding: "8px 12px",
            borderRadius: 12,
            border: "1px solid var(--tvx-accent-border)",
            background: "var(--tvx-accent-soft)",
            flexShrink: 0,
          }}
        >
          <span style={{ fontSize: 12.5, fontWeight: 600 }}>Выбрано хостов: {selectedHosts.length}</span>
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <Button
              size="sm"
              variant="filled"
              onClick={async () => {
                const targets = selectedHosts.filter((h) => h.protocol === "ssh").slice(0, 4);
                if (targets.length === 0) return;
                await openHostSession(targets[0]);
                for (let i = 1; i < targets.length; i++) {
                  await openHostSession(targets[i], { inSplit: "vertical" });
                }
              }}
            >
              Открыть в сплитах
            </Button>
            <Button size="sm" onClick={() => void probeHosts(selectedHosts.map((h) => h.id))}>
              Проверить TCP
            </Button>
            {activeGroups.length > 0 && (
              <>
                <Select
                  aria-label="Назначить группу выбранным хостам"
                  size="sm"
                  value={batchGroupId}
                  onValueChange={setBatchGroupId}
                  items={[
                    { value: "", label: "Без группы" },
                    ...activeGroups.map((g) => ({ value: g.id, label: g.name })),
                  ]}
                />
                <Button
                  size="sm"
                  onClick={async () => {
                    setVaultError(null);
                    try {
                      await batchMoveHostsToGroup(
                        selectedHosts.map((h) => h.id),
                        batchGroupId || null
                      );
                      setSelectedHostIds(new Set());
                    } catch (err) {
                      setVaultError(err instanceof Error ? err.message : String(err));
                    }
                  }}
                >
                  В группу
                </Button>
              </>
            )}
            <Button size="sm" destructive onClick={() => setBatchConfirmDelete(true)}>
              Удалить
            </Button>
            <Button size="sm" onClick={() => setSelectedHostIds(new Set())}>
              Снять выбор
            </Button>
          </div>
        </div>
      )}

      {/* Main Content */}
      {activeHosts.length === 0 ? (
        <div
          style={{
            flex: 1,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: 16,
            borderRadius: 16,
            border: "1px dashed var(--tvx-border)",
            background: "var(--tvx-surface-glass)",
            padding: 32,
          }}
        >
          <div style={{ textAlign: "center", maxWidth: 480 }}>
            <h2 style={{ fontSize: 17, fontWeight: 600, marginBottom: 6 }}>Пока нет добавленных серверов</h2>
            <p style={{ fontSize: 13, color: "var(--tvx-muted)", lineHeight: 1.5 }}>
              Храните SSH-серверы, бастионы, наследование групп и SFTP-подключения в зашифрованном сейфе VoxVault.
            </p>
          </div>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap", justifyContent: "center" }}>
            <Button variant="filled" onClick={() => openHostModal(null)}>
              + Добавить SSH-сервер
            </Button>
            <Button onClick={() => openHostModal(null, "import")}>Импорт ~/.ssh/config / PuTTY</Button>
            {localShellAvailable && (
              <Button onClick={() => void openLocalShell("auto")}>Открыть локальный терминал</Button>
            )}
          </div>
        </div>
      ) : isMobile ? (
        <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 10, minHeight: 0, overflowY: "auto" }}>
          {showSidebar && (
            <div className="tvx-no-scrollbar" style={{ display: "flex", gap: 6, overflowX: "auto", flexShrink: 0, paddingBottom: 2 }}>
              <Button size="sm" variant={selectedGroupId === "all" ? "filled" : "glass"} onClick={() => setSelectedGroupId("all")}>
                Все ({activeHosts.length})
              </Button>
              {groupTree.map(({ group: g, depth, descendantIds }) => (
                <Button
                  key={g.id}
                  size="sm"
                  variant={selectedGroupId === g.id ? "filled" : "glass"}
                  onClick={() => setSelectedGroupId(g.id)}
                >
                  {depth > 0 ? `${"·".repeat(depth)} ` : ""}
                  {g.name} ({getRecursiveGroupCount(descendantIds)})
                </Button>
              ))}
              {selectedGroupId !== "all" && selectedGroupId !== "ungrouped" && groupsMap.get(selectedGroupId) && (
                <Button size="sm" onClick={() => openGroupEditor(groupsMap.get(selectedGroupId)!)}>
                  Изм. группу
                </Button>
              )}
              {activeWorkspaces.map((ws) => (
                <Button key={ws.id} size="sm" onClick={() => void launchWorkspacePreset(ws)}>
                  ⊞ {ws.name}
                </Button>
              ))}
            </div>
          )}

          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {filteredHosts.map((host) => {
              const eff =
                effectiveByHostId.get(host.id) ??
                resolveEffectiveHostConfig(host, groupsMap, idsMap, keysMap, defaultThemeId);
              const envColor =
                host.environment === "prod"
                  ? "var(--tvx-danger)"
                  : host.environment === "staging"
                    ? "var(--tvx-warning)"
                    : "var(--tvx-muted)";

              return (
                <div
                  key={host.id}
                  style={{
                    borderRadius: 14,
                    border: "1px solid var(--tvx-border)",
                    background: "var(--tvx-surface)",
                    padding: 14,
                    display: "flex",
                    flexDirection: "column",
                    gap: 10,
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}>
                    <div style={{ minWidth: 0, display: "flex", alignItems: "flex-start", gap: 8 }}>
                      <button
                        type="button"
                        aria-label={host.pinned ? `Открепить ${host.label}` : `Закрепить ${host.label}`}
                        onClick={() => void toggleHostPinned(host.id)}
                        style={{
                          border: "none",
                          background: "transparent",
                          padding: 2,
                          cursor: "pointer",
                          color: host.pinned ? "var(--tvx-warning)" : "var(--tvx-muted)",
                          flexShrink: 0,
                        }}
                      >
                        <Star size={14} strokeWidth={1.8} fill={host.pinned ? "currentColor" : "none"} />
                      </button>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 15, fontWeight: 600, overflowWrap: "anywhere" }}>{host.label}</div>
                        <div style={{ fontSize: 11.5, color: "var(--tvx-muted)" }}>
                          {host.protocol.toUpperCase()}
                          {host.groupId && groupsMap.get(host.groupId) ? ` · ${groupsMap.get(host.groupId)?.name}` : ""}
                        </div>
                      </div>
                    </div>
                    <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 3, flexShrink: 0 }}>
                      <span style={{ fontSize: 11, fontWeight: 700, color: envColor }}>
                        {host.environment.toUpperCase()}
                      </span>
                      {hostProbes[host.id] && (
                        <span
                          style={{
                            fontFamily: "var(--tvx-mono)",
                            fontSize: 10.5,
                            color: hostProbes[host.id].reachable ? "var(--tvx-emerald)" : "var(--tvx-danger)",
                          }}
                        >
                          {hostProbes[host.id].reachable ? `● ${hostProbes[host.id].rttMs ?? 0} мс` : "● Недоступен"}
                        </span>
                      )}
                    </div>
                  </div>

                  <div style={{ fontFamily: "var(--tvx-mono)", fontSize: 12.5, color: "var(--tvx-text-secondary)", overflowWrap: "anywhere" }}>
                    {eff.username}@{host.address}:{host.port}
                  </div>

                  {host.tags.length > 0 && (
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      {host.tags.map((t) => (
                        <span
                          key={t}
                          style={{
                            fontSize: 11,
                            color: "var(--tvx-text-secondary)",
                            background: "var(--tvx-subtle)",
                            padding: "2px 6px",
                            borderRadius: 6,
                          }}
                        >
                          {t}
                        </span>
                      ))}
                    </div>
                  )}

                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    <Button size="sm" variant="filled" onClick={() => void openHostSession(host)}>
                      Подключиться
                    </Button>
                    {hasTabs && (
                      <Button size="sm" onClick={() => void openHostSession(host, { inSplit: "vertical" })}>
                        Сплит
                      </Button>
                    )}
                    <Button size="sm" onClick={() => void openHostInSftp(host.id)}>
                      SFTP
                    </Button>
                    <Button size="sm" onClick={() => void copySshCommand(host, eff)}>
                      {copiedHostId === host.id ? "Скопировано" : "ssh"}
                    </Button>
                    <Button size="sm" onClick={() => void handleDuplicateHost(host)} title="Дублировать хост">
                      Копия
                    </Button>
                    <Button size="sm" onClick={() => openHostModal(host.id)}>
                      Изм.
                    </Button>
                  </div>
                </div>
              );
            })}
            {filteredHosts.length === 0 && (
              <div
                style={{
                  padding: 24,
                  borderRadius: 14,
                  border: "1px solid var(--tvx-border)",
                  background: "var(--tvx-surface)",
                  textAlign: "center",
                  color: "var(--tvx-muted)",
                  fontSize: 13,
                }}
              >
                По фильтру ничего не найдено.
              </div>
            )}
          </div>
        </div>
      ) : (
        <div style={{ flex: 1, display: "flex", gap: 16, minHeight: 0 }}>
          {showSidebar && (
            <aside
              style={{
                width: 240,
                display: "flex",
                flexDirection: "column",
                gap: 12,
                overflowY: "auto",
                paddingRight: 4,
              }}
            >
              <div
                style={{
                  borderRadius: 14,
                  border: "1px solid var(--tvx-border)",
                  background: "var(--tvx-surface)",
                  padding: 10,
                  display: "flex",
                  flexDirection: "column",
                  gap: 4,
                }}
              >
                <div style={{ fontSize: 11.5, fontWeight: 600, color: "var(--tvx-muted)", padding: "4px 8px" }}>
                  ГРУППЫ И НАСЛЕДОВАНИЕ
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedGroupId("all")}
                  style={{
                    textAlign: "left",
                    padding: "7px 10px",
                    borderRadius: 8,
                    border: "none",
                    background: selectedGroupId === "all" ? "var(--tvx-accent-soft)" : "transparent",
                    color: "var(--tvx-text)",
                    fontSize: 13,
                    cursor: "pointer",
                  }}
                >
                  Все хосты ({activeHosts.length})
                </button>
                {ungroupedCount > 0 && (
                  <button
                    type="button"
                    onClick={() => setSelectedGroupId("ungrouped")}
                    style={{
                      textAlign: "left",
                      padding: "7px 10px",
                      borderRadius: 8,
                      border: "none",
                      background: selectedGroupId === "ungrouped" ? "var(--tvx-accent-soft)" : "transparent",
                      color: "var(--tvx-text)",
                      fontSize: 13,
                      cursor: "pointer",
                    }}
                  >
                    Без группы ({ungroupedCount})
                  </button>
                )}
                {groupTree.map(({ group: g, depth, descendantIds }) => (
                  <div
                    key={g.id}
                    style={{ display: "flex", alignItems: "center", gap: 4, paddingLeft: depth * 14 }}
                  >
                    <button
                      type="button"
                      onClick={() => setSelectedGroupId(g.id)}
                      style={{
                        flex: 1,
                        minWidth: 0,
                        textAlign: "left",
                        padding: "7px 10px",
                        borderRadius: 8,
                        border: "none",
                        background: selectedGroupId === g.id ? "var(--tvx-accent-soft)" : "transparent",
                        color: "var(--tvx-text)",
                        fontSize: 13,
                        cursor: "pointer",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {depth > 0 ? "└ " : ""}
                      {g.name} ({getRecursiveGroupCount(descendantIds)})
                    </button>
                    <Button size="sm" onClick={() => openGroupEditor(g)}>
                      Изм.
                    </Button>
                  </div>
                ))}
              </div>

              {activeWorkspaces.length > 0 && (
                <div
                  style={{
                    borderRadius: 14,
                    border: "1px solid var(--tvx-border)",
                    background: "var(--tvx-surface)",
                    padding: 10,
                    display: "flex",
                    flexDirection: "column",
                    gap: 6,
                  }}
                >
                  <div style={{ fontSize: 11.5, fontWeight: 600, color: "var(--tvx-muted)", padding: "4px 8px" }}>
                    WORKSPACES (СПЛИТЫ)
                  </div>
                  {activeWorkspaces.map((ws) => (
                    <div key={ws.id} style={{ display: "flex", alignItems: "center", gap: 4 }}>
                      <Button
                        size="sm"
                        style={{ flex: 1, justifyContent: "flex-start" }}
                        onClick={() => void launchWorkspacePreset(ws)}
                      >
                        {ws.name}
                      </Button>
                      <Button size="sm" destructive onClick={() => void deleteWorkspacePreset(ws.id)}>
                        ×
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </aside>
          )}

          {/* Inventory Table or Grid Cards */}
          {viewMode === "grid" ? (
            <div
              style={{
                flex: 1,
                overflowY: "auto",
                display: "grid",
                gridTemplateColumns: "repeat(auto-fill, minmax(290px, 1fr))",
                gap: 12,
                alignContent: "start",
              }}
            >
              {filteredHosts.map((host) => {
                const eff =
                  effectiveByHostId.get(host.id) ??
                  resolveEffectiveHostConfig(host, groupsMap, idsMap, keysMap, defaultThemeId);
                const jumpChain = getJumpChainLabels(host);
                const probe = hostProbes[host.id];
                const isSelected = selectedHostIds.has(host.id);
                return (
                  <div
                    key={host.id}
                    className="tvx-row-hover"
                    onDoubleClick={() => void openHostSession(host)}
                    style={{
                      borderRadius: 14,
                      border: isSelected ? "1px solid var(--tvx-accent-border)" : "1px solid var(--tvx-border)",
                      background: "var(--tvx-surface)",
                      padding: 14,
                      display: "flex",
                      flexDirection: "column",
                      gap: 10,
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                        <Checkbox
                          aria-label={`Выбрать ${host.label}`}
                          checked={isSelected}
                          onCheckedChange={() => toggleHostSelected(host.id)}
                        />
                        <button
                          type="button"
                          aria-label={host.pinned ? `Открепить ${host.label}` : `Закрепить ${host.label}`}
                          onClick={() => void toggleHostPinned(host.id)}
                          style={{
                            border: "none",
                            background: "transparent",
                            padding: 2,
                            cursor: "pointer",
                            color: host.pinned ? "var(--tvx-warning)" : "var(--tvx-muted)",
                          }}
                        >
                          <Star size={14} strokeWidth={1.8} fill={host.pinned ? "currentColor" : "none"} />
                        </button>
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontWeight: 600, fontSize: 14.5, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {host.label}
                          </div>
                          <div style={{ fontFamily: "var(--tvx-mono)", fontSize: 12, color: "var(--tvx-muted)" }}>
                            {eff.username}@{host.address}:{host.port}
                          </div>
                          {jumpChain.length > 0 && (
                            <div style={{ fontSize: 11, color: "var(--tvx-accent)", marginTop: 2 }}>
                              {jumpChain.join(" ⟶ ")} ⟶ {host.label}
                            </div>
                          )}
                          {host.notes.trim() && (
                            <div
                              title={host.notes}
                              style={{
                                fontSize: 11,
                                color: "var(--tvx-muted)",
                                marginTop: 2,
                                maxWidth: 260,
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: "nowrap",
                              }}
                            >
                              {host.notes}
                            </div>
                          )}
                        </div>
                      </div>
                      <span
                        style={{
                          fontSize: 11,
                          fontWeight: 700,
                          color: host.environment === "prod" ? "var(--tvx-danger)" : host.environment === "staging" ? "var(--tvx-warning)" : "var(--tvx-muted)",
                        }}
                      >
                        {host.environment.toUpperCase()}
                      </span>
                    </div>
                    {probe && (
                      <div
                        style={{
                          fontFamily: "var(--tvx-mono)",
                          fontSize: 11,
                          color: probe.reachable ? "var(--tvx-emerald)" : "var(--tvx-danger)",
                        }}
                      >
                        {probe.reachable ? `● Доступен · ${probe.rttMs ?? 0} мс` : `● Недоступен${probe.error ? ` (${probe.error})` : ""}`}
                      </div>
                    )}
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: "auto" }}>
                      <Button size="sm" variant="filled" onClick={() => void openHostSession(host)}>
                        Подключиться
                      </Button>
                      <Button size="sm" onClick={() => void openHostInSftp(host.id)}>
                        SFTP
                      </Button>
                      <Button size="sm" onClick={() => openHostModal(host.id)}>
                        Изм.
                      </Button>
                    </div>
                  </div>
                );
              })}
              {filteredHosts.length === 0 && (
                <div style={{ gridColumn: "1 / -1", padding: 28, textAlign: "center", color: "var(--tvx-muted)" }}>
                  По фильтру ничего не найдено.
                </div>
              )}
            </div>
          ) : (
          <div
            className="tvx-table-wrap"
            style={{
              flex: 1,
              borderRadius: 14,
              border: "1px solid var(--tvx-border)",
              background: "var(--tvx-surface)",
              overflowY: "auto",
            }}
          >
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
              <thead>
                <tr style={{ color: "var(--tvx-muted)", textAlign: "left", borderBottom: "1px solid var(--tvx-border)" }}>
                  <th style={{ padding: "12px 10px 12px 14px", width: 32 }}>
                    <Checkbox
                      aria-label="Выбрать все видимые хосты"
                      checked={filteredHosts.length > 0 && filteredHosts.every((h) => selectedHostIds.has(h.id))}
                      onCheckedChange={(checked) => {
                        if (checked) {
                          setSelectedHostIds(new Set(filteredHosts.map((h) => h.id)));
                        } else {
                          setSelectedHostIds(new Set());
                        }
                      }}
                    />
                  </th>
                  <th style={{ padding: "12px 16px", fontWeight: 500 }}>Хост</th>
                  <th style={{ padding: "12px 16px", fontWeight: 500 }}>Адрес и маршрут</th>
                  <th style={{ padding: "12px 16px", fontWeight: 500 }}>Контур / Статус</th>
                  <th style={{ padding: "12px 16px", fontWeight: 500, textAlign: "right" }}>Действия</th>
                </tr>
              </thead>
              <tbody>
                {filteredHosts.map((host) => {
                  const eff =
                effectiveByHostId.get(host.id) ??
                resolveEffectiveHostConfig(host, groupsMap, idsMap, keysMap, defaultThemeId);
                  const jumpChain = getJumpChainLabels(host);
                  const inheritedUser =
                    eff.inheritedFrom.username && eff.inheritedFrom.username !== "host"
                      ? eff.inheritedFrom.username
                      : undefined;
                  const probe = hostProbes[host.id];
                  const isSelected = selectedHostIds.has(host.id);

                  return (
                    <tr
                      key={host.id}
                      className="tvx-row-hover"
                      onDoubleClick={() => void openHostSession(host)}
                      style={{ borderBottom: "1px solid var(--tvx-border-soft)" }}
                    >
                      <td style={{ padding: "12px 10px 12px 14px" }}>
                        <Checkbox
                          aria-label={`Выбрать ${host.label}`}
                          checked={isSelected}
                          onCheckedChange={() => toggleHostSelected(host.id)}
                        />
                      </td>
                      <td style={{ padding: "12px 16px" }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                          <button
                            type="button"
                            aria-label={host.pinned ? `Открепить ${host.label}` : `Закрепить ${host.label}`}
                            onClick={() => void toggleHostPinned(host.id)}
                            style={{
                              border: "none",
                              background: "transparent",
                              padding: 2,
                              cursor: "pointer",
                              color: host.pinned ? "var(--tvx-warning)" : "var(--tvx-muted)",
                              flexShrink: 0,
                            }}
                          >
                            <Star size={14} strokeWidth={1.8} fill={host.pinned ? "currentColor" : "none"} />
                          </button>
                          <div>
                            <div style={{ fontWeight: 600 }}>{host.label}</div>
                            <div style={{ fontSize: 11.5, color: "var(--tvx-muted)" }}>
                              {host.protocol.toUpperCase()}
                              {host.groupId && groupsMap.get(host.groupId) ? ` · ${groupsMap.get(host.groupId)?.name}` : ""}
                            </div>
                            {host.notes.trim() && (
                              <div
                                title={host.notes}
                                style={{
                                  fontSize: 11,
                                  color: "var(--tvx-muted)",
                                  maxWidth: 260,
                                  overflow: "hidden",
                                  textOverflow: "ellipsis",
                                  whiteSpace: "nowrap",
                                  marginTop: 2,
                                }}
                              >
                                {host.notes}
                              </div>
                            )}
                          </div>
                        </div>
                      </td>
                      <td style={{ padding: "12px 16px", fontFamily: "var(--tvx-mono)", fontSize: 12.5 }}>
                        <div>
                          {eff.username}@{host.address}:{host.port}
                        </div>
                        {jumpChain.length > 0 && (
                          <div style={{ fontFamily: "var(--tvx-sans)", fontSize: 11, color: "var(--tvx-accent)", marginTop: 2 }}>
                            {jumpChain.join(" ⟶ ")} ⟶ {host.label}
                          </div>
                        )}
                        {inheritedUser && (
                          <div style={{ fontSize: 11, color: "var(--tvx-muted)" }}>наследует: {inheritedUser}</div>
                        )}
                      </td>
                      <td style={{ padding: "12px 16px" }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                          <span
                            style={{
                              fontSize: 11,
                              fontWeight: 600,
                              color:
                                host.environment === "prod"
                                  ? "var(--tvx-danger)"
                                  : host.environment === "staging"
                                    ? "var(--tvx-warning)"
                                    : "var(--tvx-muted)",
                            }}
                          >
                            {host.environment.toUpperCase()}
                          </span>
                          {probe && (
                            <span
                              style={{
                                fontFamily: "var(--tvx-mono)",
                                fontSize: 10.5,
                                padding: "1px 6px",
                                borderRadius: 999,
                                background: "var(--tvx-subtle)",
                                color: probe.reachable ? "var(--tvx-emerald)" : "var(--tvx-danger)",
                              }}
                              title={probe.banner || probe.error}
                            >
                              {probe.reachable ? `${probe.rttMs ?? 0} мс` : "Недоступен"}
                            </span>
                          )}
                          {host.tags.map((t) => (
                            <span
                              key={t}
                              style={{
                                fontSize: 11,
                                color: "var(--tvx-text-secondary)",
                                background: "var(--tvx-subtle)",
                                padding: "2px 6px",
                                borderRadius: 6,
                              }}
                            >
                              {t}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td style={{ padding: "12px 16px", textAlign: "right" }}>
                        <div style={{ display: "inline-flex", gap: 6 }}>
                          <Button size="sm" variant="filled" onClick={() => void openHostSession(host)}>
                            Подключиться
                          </Button>
                          {hasTabs && (
                            <Button
                              size="sm"
                              onClick={() => void openHostSession(host, { inSplit: "vertical" })}
                            >
                              В сплите
                            </Button>
                          )}
                          <Button size="sm" onClick={() => void openHostInSftp(host.id)}>
                            SFTP
                          </Button>
                          <Button size="sm" onClick={() => void copySshCommand(host, eff)}>
                            {copiedHostId === host.id ? "Скопировано" : "ssh"}
                          </Button>
                          <Button size="sm" onClick={() => void handleDuplicateHost(host)} title="Дублировать хост">
                            Копия
                          </Button>
                          <Button size="sm" onClick={() => openHostModal(host.id)}>
                            Изм.
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {filteredHosts.length === 0 && (
                  <tr>
                    <td colSpan={5} style={{ padding: 28, textAlign: "center", color: "var(--tvx-muted)" }}>
                      По фильтру ничего не найдено.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          )}
        </div>
      )}

      {/* Group Editor Modal */}
      <Modal
        open={groupModalOpen}
        onOpenChange={setGroupModalOpen}
        title={editingGroup ? `Группа: ${editingGroup.name}` : "Новая группа хостов"}
        size="sm"
        footer={
          <div style={{ display: "flex", justifyContent: "space-between", width: "100%", gap: 8, flexWrap: "wrap" }}>
            {editingGroup ? (
              confirmDeleteGroup ? (
                <div style={{ display: "flex", gap: 6 }}>
                  <Button
                    destructive
                    variant="filled"
                    onClick={async () => {
                      setVaultError(null);
                      try {
                        await deleteGroup(editingGroup.id);
                        if (selectedGroupId === editingGroup.id) {
                          setSelectedGroupId("all");
                        }
                        setConfirmDeleteGroup(false);
                        setGroupModalOpen(false);
                      } catch (err) {
                        setVaultError(err instanceof Error ? err.message : String(err));
                      }
                    }}
                  >
                    Подтвердить
                  </Button>
                  <Button onClick={() => setConfirmDeleteGroup(false)}>Отмена</Button>
                </div>
              ) : (
                <Button destructive onClick={() => setConfirmDeleteGroup(true)}>
                  Удалить
                </Button>
              )
            ) : (
              <span />
            )}
            <div style={{ display: "flex", gap: 8 }}>
              <Button onClick={() => setGroupModalOpen(false)}>Отмена</Button>
              <Button variant="filled" onClick={() => void handleSaveGroup()}>
                Сохранить
              </Button>
            </div>
          </div>
        }
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <label htmlFor="grp-name" style={{ fontSize: 12, color: "var(--tvx-muted)" }}>
              Название группы
            </label>
            <Input id="grp-name" value={grpName} onValueChange={setGrpName} placeholder="Production · EU" />
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <label htmlFor="grp-parent" style={{ fontSize: 12, color: "var(--tvx-muted)" }}>
              Родительская группа (вложенное наследование)
            </label>
            <Select
              id="grp-parent"
              aria-label="Родительская группа"
              value={grpParentId}
              onValueChange={setGrpParentId}
              items={[
                { value: "", label: "Корневой уровень" },
                ...parentGroupCandidates.map(({ group: pg, depth }) => ({
                  value: pg.id,
                  label: `${depth > 0 ? `${"— ".repeat(depth)}` : ""}${pg.name}`,
                })),
              ]}
            />
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <label htmlFor="grp-user" style={{ fontSize: 12, color: "var(--tvx-muted)" }}>
              Имя пользователя по умолчанию (наследуется хостами)
            </label>
            <Input id="grp-user" value={grpUser} onValueChange={setGrpUser} placeholder="ubuntu" />
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <label htmlFor="grp-key" style={{ fontSize: 12, color: "var(--tvx-muted)" }}>
              SSH-ключ группы
            </label>
            <Select
              id="grp-key"
              aria-label="Ключ группы"
              value={grpKeyId}
              onValueChange={setGrpKeyId}
              items={[
                { value: "", label: "Не задан" },
                ...snapKeys.filter((k) => !k.deleted).map((k) => ({ value: k.id, label: k.label })),
              ]}
            />
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <label htmlFor="grp-jump" style={{ fontSize: 12, color: "var(--tvx-muted)" }}>
              Jump Host (Бастион) для всей группы
            </label>
            <Select
              id="grp-jump"
              aria-label="Jump Host группы"
              value={grpJumpId}
              onValueChange={setGrpJumpId}
              items={[
                { value: "", label: "Прямое подключение" },
                ...activeHosts.map((h) => ({ value: h.id, label: h.label })),
              ]}
            />
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <label htmlFor="grp-theme" style={{ fontSize: 12, color: "var(--tvx-muted)" }}>
              Цветовая тема группы
            </label>
            <Select
              id="grp-theme"
              aria-label="Тема группы"
              value={grpThemeId}
              onValueChange={setGrpThemeId}
              items={[
                { value: "", label: "Глобальная тема" },
                ...customThemes.map((t) => ({ value: t.id, label: `${t.name} (iTerm)` })),
                ...TERMINVOX_THEMES.map((t) => ({ value: t.id, label: t.name })),
              ]}
            />
          </div>
          {vaultError && (
            <div role="alert" style={{ fontSize: 12.5, color: "var(--tvx-danger)" }}>
              {vaultError}
            </div>
          )}
        </div>
      </Modal>

      <Dialog
        open={batchConfirmDelete}
        onOpenChange={setBatchConfirmDelete}
        title={`Удалить выбранные хосты (${selectedHosts.length})?`}
        description="Выбранные серверы будут перемещены в корзину синхронизации."
        actions={
          <>
            <Button onClick={() => setBatchConfirmDelete(false)}>Отмена</Button>
            <Button
              variant="filled"
              destructive
              onClick={async () => {
                setVaultError(null);
                try {
                  await batchDeleteHosts(selectedHosts.map((h) => h.id));
                  setSelectedHostIds(new Set());
                  setBatchConfirmDelete(false);
                } catch (err) {
                  setVaultError(err instanceof Error ? err.message : String(err));
                }
              }}
            >
              Удалить
            </Button>
          </>
        }
      />
    </div>
  );
}
