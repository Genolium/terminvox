import {
  randomUuid,
  tickHlc,
  type HostConfig,
  type HostGroup,
  type PortForwardRule,
  type SnippetRecord,
  type TerminalTheme,
  type WorkspacePreset,
} from "@terminvox/core";
import { collectLeafPanes } from "../splitTree";
import type { LiveSession, StoreGet, StoreRuntime, StoreSet, TerminvoxState } from "../storeTypes";
import { CMD_HISTORY_KEY, MAX_CMD_HISTORY, safeStorageRemove, safeStorageSet } from "../vaultStorage";

type VaultCrudActions = Pick<
  TerminvoxState,
  | "upsertHost"
  | "toggleHostPinned"
  | "probeHosts"
  | "deleteHost"
  | "batchMoveHostsToGroup"
  | "batchDeleteHosts"
  | "upsertGroup"
  | "deleteGroup"
  | "addKeyRecord"
  | "deleteKeyRecord"
  | "addIdentityRecord"
  | "deleteIdentityRecord"
  | "addTunnelRule"
  | "updateTunnelRule"
  | "deleteTunnelRule"
  | "addSnippet"
  | "upsertSnippet"
  | "deleteSnippet"
  | "saveWorkspacePreset"
  | "deleteWorkspacePreset"
  | "addCustomTheme"
  | "setDefaultTheme"
  | "recordCommand"
  | "clearCommandHistory"
>;

export function createVaultCrudSlice(set: StoreSet, get: StoreGet, rt: StoreRuntime): VaultCrudActions {
  return {
    upsertHost: async (partial) => {
      const now = Date.now();
      const snap = get().snapshot;
      const existing = partial.id ? snap.hosts.find((h) => h.id === partial.id) : undefined;
      const has = (k: string) => Object.prototype.hasOwnProperty.call(partial, k);
      const optStr = (k: keyof typeof partial, prev: string | undefined): string | undefined => {
        if (!has(k)) return prev;
        const v = partial[k];
        if (typeof v === "string" && v.length > 0) return v;
        return undefined;
      };
      const host: HostConfig = {
        id: existing?.id ?? `host_${randomUuid().slice(0, 8)}`,
        vaultId: partial.vaultId ?? existing?.vaultId ?? snap.vaults[0]?.id ?? "vault_personal",
        groupId: has("groupId") ? (partial.groupId ?? null) : existing?.groupId ?? null,
        label: partial.label,
        address: partial.address,
        port: partial.port ?? existing?.port ?? 22,
        protocol: partial.protocol ?? existing?.protocol ?? "ssh",
        environment: partial.environment ?? existing?.environment ?? "dev",
        osHint: optStr("osHint", existing?.osHint),
        tags: partial.tags ?? existing?.tags ?? [],
        notes: partial.notes ?? existing?.notes ?? "",
        username: optStr("username", existing?.username),
        password: optStr("password", existing?.password),
        identityId: optStr("identityId", existing?.identityId),
        keyId: optStr("keyId", existing?.keyId),
        jumpHostId: optStr("jumpHostId", existing?.jumpHostId),
        proxy: has("proxy") ? partial.proxy : existing?.proxy,
        themeId: optStr("themeId", existing?.themeId),
        envVars: has("envVars") ? partial.envVars : existing?.envVars,
        startupSnippetId: optStr("startupSnippetId", existing?.startupSnippetId),
        pinned: partial.pinned ?? existing?.pinned,
        legacyKex: partial.legacyKex ?? existing?.legacyKex ?? false,
        agentForwarding: partial.agentForwarding ?? existing?.agentForwarding ?? false,
        keepAliveSec: partial.keepAliveSec ?? existing?.keepAliveSec ?? 15,
        serial: has("serial") ? partial.serial : existing?.serial,
        lastConnectedAt: partial.lastConnectedAt ?? existing?.lastConnectedAt,
        updatedAt: now,
        hlc: tickHlc(existing?.hlc ?? `${now}:0:desktop`, now, "desktop"),
      };
      const hosts = existing ? snap.hosts.map((h) => (h.id === host.id ? host : h)) : [host, ...snap.hosts];
      await get().persistSnapshot({ ...snap, hosts });
      return host;
    },

    toggleHostPinned: async (hostId) => {
      const now = Date.now();
      const snap = get().snapshot;
      const hosts = snap.hosts.map((h) =>
        h.id === hostId
          ? { ...h, pinned: !h.pinned, updatedAt: now, hlc: tickHlc(h.hlc, now, "desktop") }
          : h
      );
      await get().persistSnapshot({ ...snap, hosts });
    },

    probeHosts: async (hostIds) => {
      const snap = get().snapshot;
      const activeHosts = snap.hosts.filter((h) => !h.deleted && h.protocol !== "serial");
      const targets = hostIds?.length
        ? activeHosts.filter((h) => hostIds.includes(h.id))
        : activeHosts;
      if (targets.length === 0) return;
      set({ probingHosts: true });
      try {
        const results = await rt.backend.probeHosts(
          targets.map((h) => ({ id: h.id, address: h.address, port: h.port }))
        );
        set((s) => {
          const next = { ...s.hostProbes };
          for (const r of results) {
            next[r.id] = r;
          }
          return { hostProbes: next };
        });
      } catch {
        // Ignore probe failures (e.g. gateway offline)
      } finally {
        set({ probingHosts: false });
      }
    },

    deleteHost: async (hostId) => {
      const now = Date.now();
      const snap = get().snapshot;
      const hosts = snap.hosts.map((h) =>
        h.id === hostId ? { ...h, deleted: true, updatedAt: now, hlc: tickHlc(h.hlc, now, "desktop") } : h
      );
      await get().persistSnapshot({ ...snap, hosts });
      await rt.cleanupDeletedHostsResources(new Set([hostId]), snap);
    },

    batchMoveHostsToGroup: async (hostIds, groupId) => {
      if (hostIds.length === 0) return;
      const targetSet = new Set(hostIds);
      const now = Date.now();
      const snap = get().snapshot;
      let changed = false;
      const hosts = snap.hosts.map((h) => {
        if (!targetSet.has(h.id) || h.deleted) return h;
        changed = true;
        return { ...h, groupId, updatedAt: now, hlc: tickHlc(h.hlc, now, "desktop") };
      });
      if (changed) {
        await get().persistSnapshot({ ...snap, hosts });
      }
    },

    batchDeleteHosts: async (hostIds) => {
      if (hostIds.length === 0) return;
      const targetSet = new Set(hostIds);
      const now = Date.now();
      const snap = get().snapshot;
      let changed = false;
      const hosts = snap.hosts.map((h) => {
        if (!targetSet.has(h.id) || h.deleted) return h;
        changed = true;
        return { ...h, deleted: true, updatedAt: now, hlc: tickHlc(h.hlc, now, "desktop") };
      });
      if (changed) {
        await get().persistSnapshot({ ...snap, hosts });
        await rt.cleanupDeletedHostsResources(targetSet, snap);
      }
    },

    upsertGroup: async (partial) => {
      const now = Date.now();
      const snap = get().snapshot;
      const existing = partial.id ? snap.groups.find((g) => g.id === partial.id) : undefined;
      const has = (k: string) => Object.prototype.hasOwnProperty.call(partial, k);
      const optStr = (k: keyof typeof partial, prev: string | undefined): string | undefined => {
        if (!has(k)) return prev;
        const v = partial[k];
        if (typeof v === "string" && v.length > 0) return v;
        return undefined;
      };
      const grp: HostGroup = {
        id: existing?.id ?? `grp_${randomUuid().slice(0, 8)}`,
        vaultId: partial.vaultId ?? existing?.vaultId ?? snap.vaults[0]?.id ?? "vault_personal",
        parentId: has("parentId") ? (partial.parentId ?? null) : existing?.parentId ?? null,
        name: partial.name,
        username: optStr("username", existing?.username),
        identityId: optStr("identityId", existing?.identityId),
        keyId: optStr("keyId", existing?.keyId),
        jumpHostId: optStr("jumpHostId", existing?.jumpHostId),
        proxy: has("proxy") ? partial.proxy : existing?.proxy,
        themeId: optStr("themeId", existing?.themeId),
        envVars: has("envVars") ? partial.envVars : existing?.envVars,
        startupSnippetId: optStr("startupSnippetId", existing?.startupSnippetId),
        updatedAt: now,
        hlc: tickHlc(existing?.hlc ?? `${now}:0:desktop`, now, "desktop"),
      };
      const groups = existing ? snap.groups.map((g) => (g.id === grp.id ? grp : g)) : [...snap.groups, grp];
      await get().persistSnapshot({ ...snap, groups });
      return grp;
    },

    deleteGroup: async (groupId) => {
      const now = Date.now();
      const snap = get().snapshot;
      const deletedGrp = snap.groups.find((g) => g.id === groupId);
      const fallbackParent = deletedGrp?.parentId ?? null;
      const groups = snap.groups.map((g) => {
        if (g.id === groupId) {
          return { ...g, deleted: true, updatedAt: now, hlc: tickHlc(g.hlc, now, "desktop") };
        }
        if (g.parentId === groupId && !g.deleted) {
          return { ...g, parentId: fallbackParent, updatedAt: now, hlc: tickHlc(g.hlc, now, "desktop") };
        }
        return g;
      });
      const hosts = snap.hosts.map((h) =>
        h.groupId === groupId
          ? { ...h, groupId: fallbackParent, updatedAt: now, hlc: tickHlc(h.hlc, now, "desktop") }
          : h
      );
      await get().persistSnapshot({ ...snap, groups, hosts });
    },

    addKeyRecord: async (key) => {
      const snap = get().snapshot;
      await get().persistSnapshot({ ...snap, keys: [key, ...snap.keys] });
    },

    deleteKeyRecord: async (keyId) => {
      const now = Date.now();
      const snap = get().snapshot;
      const keys = snap.keys.map((k) =>
        k.id === keyId ? { ...k, deleted: true, updatedAt: now, hlc: tickHlc(k.hlc, now, "desktop") } : k
      );
      await get().persistSnapshot({ ...snap, keys });
    },

    addIdentityRecord: async (ident) => {
      const snap = get().snapshot;
      await get().persistSnapshot({ ...snap, identities: [ident, ...snap.identities] });
    },

    deleteIdentityRecord: async (identityId) => {
      const now = Date.now();
      const snap = get().snapshot;
      const identities = snap.identities.map((i) =>
        i.id === identityId ? { ...i, deleted: true, updatedAt: now, hlc: tickHlc(i.hlc, now, "desktop") } : i
      );
      await get().persistSnapshot({ ...snap, identities });
    },

    addTunnelRule: async (partial) => {
      const now = Date.now();
      const snap = get().snapshot;
      const rule: PortForwardRule = {
        ...partial,
        id: `tun_${randomUuid().slice(0, 8)}`,
        updatedAt: now,
        hlc: `${now}:0:desktop`,
      };
      await get().persistSnapshot({ ...snap, tunnels: [rule, ...snap.tunnels] });
      return rule;
    },

    updateTunnelRule: async (ruleId, patch) => {
      const now = Date.now();
      const snap = get().snapshot;
      let changed = false;
      const tunnels = snap.tunnels.map((t) => {
        if (t.id !== ruleId) return t;
        changed = true;
        return { ...t, ...patch, id: t.id, updatedAt: now, hlc: tickHlc(t.hlc, now, "desktop") };
      });
      if (changed) {
        await get().persistSnapshot({ ...snap, tunnels });
      }
    },

    deleteTunnelRule: async (ruleId) => {
      const now = Date.now();
      const snap = get().snapshot;
      const active = get().activeTunnels.find((t) => t.ruleId === ruleId);
      if (active) {
        await rt.backend.stopTunnel(ruleId).catch(() => {});
      }
      const tunnels = snap.tunnels.map((t) =>
        t.id === ruleId ? { ...t, deleted: true, updatedAt: now, hlc: tickHlc(t.hlc, now, "desktop") } : t
      );
      await get().persistSnapshot({ ...snap, tunnels });
      await get().refreshTunnels();
    },

    addSnippet: async (partial) => {
      const now = Date.now();
      const snap = get().snapshot;
      const snip: SnippetRecord = {
        ...partial,
        id: `snip_${randomUuid().slice(0, 8)}`,
        updatedAt: now,
        hlc: `${now}:0:desktop`,
      };
      await get().persistSnapshot({ ...snap, snippets: [snip, ...snap.snippets] });
    },

    upsertSnippet: async (partial) => {
      const now = Date.now();
      const snap = get().snapshot;
      const existing = partial.id ? snap.snippets.find((s) => s.id === partial.id) : undefined;
      const snip: SnippetRecord = {
        id: existing?.id ?? `snip_${randomUuid().slice(0, 8)}`,
        vaultId: partial.vaultId ?? existing?.vaultId ?? snap.vaults[0]?.id ?? "vault_personal",
        name: partial.name,
        script: partial.script,
        packageName: partial.packageName ?? existing?.packageName ?? "General",
        tags: partial.tags ?? existing?.tags ?? [],
        updatedAt: now,
        hlc: tickHlc(existing?.hlc ?? `${now}:0:desktop`, now, "desktop"),
      };
      const snippets = existing ? snap.snippets.map((s) => (s.id === snip.id ? snip : s)) : [snip, ...snap.snippets];
      await get().persistSnapshot({ ...snap, snippets });
    },

    deleteSnippet: async (snippetId) => {
      const now = Date.now();
      const snap = get().snapshot;
      const snippets = snap.snippets.map((s) =>
        s.id === snippetId ? { ...s, deleted: true, updatedAt: now, hlc: tickHlc(s.hlc, now, "desktop") } : s
      );
      await get().persistSnapshot({ ...snap, snippets });
    },

    saveWorkspacePreset: async (name) => {
      const { tabs, activeTabId, sessions, snapshot } = get();
      const tab = tabs.find((t) => t.id === activeTabId);
      if (!tab) return false;
      const leaves = collectLeafPanes(tab.root);
      const hostIds = leaves
        .map((l) => sessions[l.sessionId]?.hostId)
        .filter((id): id is string => Boolean(id));
      if (hostIds.length === 0) return false;

      const layout: WorkspacePreset["layout"] =
        leaves.length <= 1
          ? "single"
          : tab.root.kind === "split" && tab.root.direction === "horizontal"
            ? "split-h"
            : "split-v";

      const now = Date.now();
      const preset: WorkspacePreset = {
        id: `ws_${randomUuid().slice(0, 8)}`,
        name: name.trim() || tab.title,
        hostIds,
        layout,
        updatedAt: now,
        hlc: `${now}:0:desktop`,
      };
      await get().persistSnapshot({ ...snapshot, workspaces: [preset, ...snapshot.workspaces] });
      return true;
    },

    deleteWorkspacePreset: async (presetId) => {
      const now = Date.now();
      const snap = get().snapshot;
      const workspaces = snap.workspaces.map((w) =>
        w.id === presetId ? { ...w, deleted: true, updatedAt: now, hlc: tickHlc(w.hlc, now, "desktop") } : w
      );
      await get().persistSnapshot({ ...snap, workspaces });
    },

    addCustomTheme: async (theme) => {
      const now = Date.now();
      const snap = get().snapshot;
      const existing = snap.customThemes.find((t) => t.id === theme.id);
      const stamped: TerminalTheme = {
        ...theme,
        updatedAt: now,
        hlc: tickHlc(existing?.hlc ?? `${now}:0:desktop`, now, "desktop"),
        deleted: false,
      };
      await get().persistSnapshot({
        ...snap,
        customThemes: [stamped, ...snap.customThemes.filter((t) => t.id !== theme.id)],
      });
    },

    setDefaultTheme: async (themeId) => {
      const now = Date.now();
      const snap = get().snapshot;
      const defaultThemeHlc = tickHlc(snap.defaultThemeHlc ?? `${now}:0:desktop`, now, "desktop");
      set((s) => {
        const nextSessions: Record<string, LiveSession> = {};
        for (const [sid, sess] of Object.entries(s.sessions)) {
          nextSessions[sid] = { ...sess, themeId };
        }
        return {
          snapshot: { ...snap, defaultThemeId: themeId, defaultThemeHlc },
          sessions: nextSessions,
        };
      });
      await get().persistSnapshot({ ...snap, defaultThemeId: themeId, defaultThemeHlc });
    },

    recordCommand: (rawCmd) => {
      if (rawCmd.startsWith(" ") || rawCmd.startsWith("\t")) return;
      const cmd = rawCmd.trim();
      if (cmd.length < 2 || cmd.includes("\n") || cmd.includes("\r")) return;
      // Avoid capturing secret assignments or CLI password/token flags in command history
      if (
        /(?:^|\s)(?:export\s+)?[A-Z0-9_]*(?:PASSWORD|PASSWD|SECRET|TOKEN|API_?KEY|PRIVATE_?KEY)\s*=|(?:^|\s)--?(?:password|passwd|pass|token|secret|api-?key)(?:=|\s)/i.test(
          cmd
        )
      ) {
        return;
      }
      const prev = get().commandHistory;
      const next = [cmd, ...prev.filter((c) => c !== cmd)].slice(0, MAX_CMD_HISTORY);
      if (!get().masterKey && !get().hasEncryptedVaultOnDisk) {
        safeStorageSet(CMD_HISTORY_KEY, JSON.stringify(next));
      }
      const now = Date.now();
      const prevMeta = get().snapshot.commandHistoryMeta ?? {};
      rt.pendingCommandHistoryMeta[cmd] = tickHlc(
        rt.pendingCommandHistoryMeta[cmd] ?? prevMeta[cmd] ?? `${now}:0:desktop`,
        now,
        "desktop"
      );
      set({ commandHistory: next });
      rt.clearCommandPersistTimer();
      rt.commandPersistTimer = setTimeout(() => {
        rt.commandPersistTimer = null;
        const cur = get();
        if (cur.lifecycle === "ready") {
          const baseMeta = cur.snapshot.commandHistoryMeta ?? {};
          const nextMeta: Record<string, string> = {};
          for (const c of cur.commandHistory) {
            const hlc = rt.pendingCommandHistoryMeta[c] ?? baseMeta[c];
            if (hlc) nextMeta[c] = hlc;
          }
          rt.pendingCommandHistoryMeta = {};
          const nextSnap = {
            ...cur.snapshot,
            commandHistory: cur.commandHistory,
            commandHistoryMeta: nextMeta,
          };
          void cur.persistSnapshot(nextSnap).catch(() => {});
        }
      }, 5000);
    },

    clearCommandHistory: () => {
      rt.clearCommandPersistTimer();
      rt.pendingCommandHistoryMeta = {};
      safeStorageRemove(CMD_HISTORY_KEY);
      const nextSnap = { ...get().snapshot, commandHistory: [], commandHistoryMeta: {} };
      set({ commandHistory: [], snapshot: nextSnap });
      void get().persistSnapshot(nextSnap).catch(() => {});
    },
  };
}
