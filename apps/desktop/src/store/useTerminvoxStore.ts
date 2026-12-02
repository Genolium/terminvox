import { create } from "zustand";
import {
  decryptPayload,
  deriveMasterKey,
  encryptPayload,
  fromBase64,
  generateSalt,
  mergeVaultSnapshots,
  parseQuickConnect,
  resolveEffectiveHostConfig,
  tickHlc,
  toBase64,
  type HostConfig,
  type HostGroup,
  type IdentityRecord,
  type KnownHostRecord,
  type PortForwardRule,
  type SnippetRecord,
  type SshKeyRecord,
  type TerminalTheme,
  type VaultSnapshot,
} from "@terminvox/core";
import {
  createTransportBackend,
  type ActiveTunnelInfo,
  type SshConnectRequest,
  type StoredVaultPayload,
  type TerminalServerEvent,
} from "@terminvox/transport";

export type AppSection = "shell" | "sftp" | "tunnels" | "keychain" | "snippets" | "themes";

export type SplitNode =
  | { kind: "leaf"; paneId: string; sessionId: string }
  | { kind: "split"; id: string; direction: "vertical" | "horizontal"; ratio: number; first: SplitNode; second: SplitNode };

export interface LiveSession {
  id: string;
  title: string;
  hostId?: string;
  kind: "ssh" | "local";
  environment: "prod" | "staging" | "dev" | "local";
  themeId: string;
  status: "connecting" | "connected" | "closed" | "error";
  rttMs?: number;
  routeLabel: string;
  fingerprintSha256?: string;
  errorMessage?: string;
  pendingMitmCheck?: {
    host: HostConfig;
    fingerprintSha256: string;
    isMismatch: boolean;
  };
}

export interface TransferProgressItem {
  transferId: string;
  fileName: string;
  bytesSent: number;
  totalBytes: number;
  status: "running" | "done" | "error";
}

export interface VoxAiConfig {
  provider: "gemini" | "openai" | "ollama";
  apiKey: string;
  endpoint: string;
  model: string;
}

function createInitialSnapshot(): VaultSnapshot {
  const now = Date.now();
  const hlc = `${now}:0:desktop`;
  return {
    version: 1,
    vaults: [
      { id: "vault_personal", name: "Personal Vault", kind: "personal", role: "owner", updatedAt: now, hlc },
      { id: "vault_team", name: "Platform SRE Team", kind: "team", role: "admin", updatedAt: now, hlc },
    ],
    groups: [
      {
        id: "grp_prod",
        vaultId: "vault_personal",
        parentId: null,
        name: "Production · EU",
        username: "deploy",
        themeId: "tokyo-night",
        envVars: { ENV: "production" },
        updatedAt: now,
        hlc,
      },
      {
        id: "grp_stage",
        vaultId: "vault_personal",
        parentId: null,
        name: "Staging & Edge",
        username: "ops",
        themeId: "nord-dark",
        updatedAt: now,
        hlc,
      },
    ],
    hosts: [
      {
        id: "host_k8s_prod",
        vaultId: "vault_personal",
        groupId: "grp_prod",
        label: "k8s-ctrl-01",
        address: "10.24.0.10",
        port: 22,
        protocol: "ssh",
        environment: "prod",
        osHint: "Ubuntu 24.04",
        tags: ["k8s", "eu-central"],
        notes: "Primary control-plane node",
        legacyKex: false,
        agentForwarding: true,
        keepAliveSec: 15,
        updatedAt: now,
        hlc,
      },
      {
        id: "host_pg_prod",
        vaultId: "vault_personal",
        groupId: "grp_prod",
        label: "pg-primary-eu",
        address: "10.24.2.5",
        port: 22,
        protocol: "ssh",
        environment: "prod",
        osHint: "Debian 12",
        tags: ["postgres", "db"],
        notes: "PostgreSQL 16 primary",
        username: "postgres",
        themeId: "dracula",
        legacyKex: false,
        agentForwarding: false,
        keepAliveSec: 15,
        updatedAt: now,
        hlc,
      },
      {
        id: "host_edge_stage",
        vaultId: "vault_personal",
        groupId: "grp_stage",
        label: "edge-nginx-02",
        address: "172.16.8.22",
        port: 22,
        protocol: "ssh",
        environment: "staging",
        osHint: "Alpine 3.20",
        tags: ["nginx", "edge"],
        notes: "",
        legacyKex: false,
        agentForwarding: false,
        keepAliveSec: 15,
        updatedAt: now,
        hlc,
      },
    ],
    identities: [],
    keys: [],
    knownHosts: [],
    tunnels: [
      {
        id: "tun_pg_15432",
        vaultId: "vault_personal",
        label: "Postgres Primary (-L :15432)",
        hostId: "host_pg_prod",
        direction: "local",
        bindAddress: "127.0.0.1",
        localPort: 15432,
        targetHost: "127.0.0.1",
        targetPort: 5432,
        autoStart: false,
        updatedAt: now,
        hlc,
      },
      {
        id: "tun_socks_1080",
        vaultId: "vault_personal",
        label: "SOCKS5 Proxy (-D :1080)",
        hostId: "host_k8s_prod",
        direction: "dynamic",
        bindAddress: "127.0.0.1",
        localPort: 1080,
        targetHost: "127.0.0.1",
        targetPort: 0,
        autoStart: false,
        updatedAt: now,
        hlc,
      },
    ],
    snippets: [
      {
        id: "snip_k8s_pods",
        vaultId: "vault_personal",
        packageName: "Kubernetes",
        name: "Pods & Events",
        script: "kubectl get pods -n {{namespace=production}} -o wide",
        tags: ["k8s"],
        updatedAt: now,
        hlc,
      },
      {
        id: "snip_journal",
        vaultId: "vault_personal",
        packageName: "Systemd",
        name: "Tail Service Logs",
        script: "journalctl -u {{service=nginx}} -n {{lines=100}} --no-pager",
        tags: ["logs"],
        updatedAt: now,
        hlc,
      },
      {
        id: "snip_ports",
        vaultId: "vault_personal",
        packageName: "Network",
        name: "Listening TCP Ports",
        script: "ss -lptn | head -n 30",
        tags: ["net"],
        updatedAt: now,
        hlc,
      },
    ],
    workspaces: [
      {
        id: "ws_incident",
        name: "Incident Split (K8s + Postgres)",
        hostIds: ["host_k8s_prod", "host_pg_prod"],
        layout: "split-v",
        updatedAt: now,
        hlc,
      },
    ],
    customThemes: [],
    defaultThemeId: "terminvox-aether",
  };
}

export const backend = createTransportBackend();

const dataListeners = new Map<string, Set<(chunk: string) => void>>();

export function subscribeSessionData(sessionId: string, cb: (chunk: string) => void): () => void {
  const set = dataListeners.get(sessionId) ?? new Set();
  set.add(cb);
  dataListeners.set(sessionId, set);
  return () => {
    set.delete(cb);
  };
}

function appendTreeNode(root: SplitNode | null, targetPaneId: string, dir: "vertical" | "horizontal", newLeaf: SplitNode): SplitNode {
  if (!root) return newLeaf;
  if (root.kind === "leaf") {
    if (root.paneId === targetPaneId) {
      return {
        kind: "split",
        id: `split_${crypto.randomUUID().slice(0, 8)}`,
        direction: dir,
        ratio: 0.5,
        first: root,
        second: newLeaf,
      };
    }
    return root;
  }
  return {
    ...root,
    first: appendTreeNode(root.first, targetPaneId, dir, newLeaf),
    second: appendTreeNode(root.second, targetPaneId, dir, newLeaf),
  };
}

function removeTreePane(root: SplitNode | null, paneId: string): SplitNode | null {
  if (!root) return null;
  if (root.kind === "leaf") {
    return root.paneId === paneId ? null : root;
  }
  const first = removeTreePane(root.first, paneId);
  const second = removeTreePane(root.second, paneId);
  if (!first) return second;
  if (!second) return first;
  return { ...root, first, second };
}

function replaceLeafSession(root: SplitNode | null, paneId: string, sessionId: string): SplitNode | null {
  if (!root) return { kind: "leaf", paneId, sessionId };
  if (root.kind === "leaf") {
    return root.paneId === paneId ? { ...root, sessionId } : root;
  }
  return {
    ...root,
    first: replaceLeafSession(root.first, paneId, sessionId)!,
    second: replaceLeafSession(root.second, paneId, sessionId)!,
  };
}

export function collectLeafPanes(node: SplitNode | null): Array<{ paneId: string; sessionId: string }> {
  if (!node) return [];
  if (node.kind === "leaf") return [{ paneId: node.paneId, sessionId: node.sessionId }];
  return [...collectLeafPanes(node.first), ...collectLeafPanes(node.second)];
}

export interface TerminvoxState {
  gatewayOnline: boolean;
  gatewayPlatform: string;
  section: AppSection;
  paletteOpen: boolean;
  hostModalOpen: boolean;
  editingHostId: string | null;

  hasEncryptedVaultOnDisk: boolean;
  isVaultLocked: boolean;
  masterKey: Uint8Array | null;
  vaultSaltB64: string | null;
  snapshot: VaultSnapshot;

  splitRoot: SplitNode | null;
  activePaneId: string | null;
  sessions: Record<string, LiveSession>;
  broadcastEnabled: boolean;
  broadcastSessionIds: string[];

  activeTunnels: ActiveTunnelInfo[];
  transfers: TransferProgressItem[];
  syncServerUrl: string;
  syncStatus: string;
  syncRevision: number;
  voxAiConfig: VoxAiConfig;

  bootstrap: () => Promise<void>;
  setSection: (sec: AppSection) => void;
  setPaletteOpen: (open: boolean) => void;
  openHostModal: (hostId?: string | null) => void;
  closeHostModal: () => void;

  unlockVault: (password: string) => Promise<void>;
  initializeVaultWithPassword: (password: string) => Promise<void>;
  bypassLockForDemo: () => void;
  lockVault: () => void;
  persistSnapshot: (next: VaultSnapshot) => Promise<void>;

  upsertHost: (host: Partial<HostConfig> & { label: string; address: string }) => Promise<HostConfig>;
  deleteHost: (hostId: string) => Promise<void>;
  upsertGroup: (grp: Partial<HostGroup> & { name: string }) => Promise<HostGroup>;
  addKeyRecord: (key: SshKeyRecord) => Promise<void>;
  addIdentityRecord: (ident: IdentityRecord) => Promise<void>;
  addTunnelRule: (rule: Omit<PortForwardRule, "id" | "updatedAt" | "hlc">) => Promise<PortForwardRule>;
  addSnippet: (snip: Omit<SnippetRecord, "id" | "updatedAt" | "hlc">) => Promise<void>;
  addCustomTheme: (theme: TerminalTheme) => Promise<void>;
  setDefaultTheme: (themeId: string) => Promise<void>;

  openLocalShell: (shell?: "auto" | "pwsh" | "cmd" | "wsl" | "bash" | "zsh", targetPaneId?: string) => Promise<string>;
  openHostSession: (host: HostConfig, opts?: { trustCurrentKey?: boolean; splitDirection?: "vertical" | "horizontal" }) => Promise<string>;
  openQuickConnect: (input: string) => Promise<void>;
  splitPane: (paneId: string, dir: "vertical" | "horizontal") => Promise<void>;
  closePane: (paneId: string) => Promise<void>;
  setActivePane: (paneId: string) => void;
  toggleBroadcast: () => void;
  sendTerminalInput: (sessionId: string, data: string) => void;
  setSessionTheme: (sessionId: string, themeId: string) => void;

  toggleTunnel: (rule: PortForwardRule) => Promise<void>;
  refreshTunnels: () => Promise<void>;

  setSyncServerUrl: (url: string) => void;
  syncNow: () => Promise<void>;
  setVoxAiConfig: (cfg: Partial<VoxAiConfig>) => void;
}

export const useTerminvoxStore = create<TerminvoxState>((set, get) => {
  let eventUnsubscribed = false;

  const ensureEventSubscription = () => {
    if (eventUnsubscribed) return;
    eventUnsubscribed = true;
    backend.onEvent((ev: TerminalServerEvent) => {
      if (ev.type === "data") {
        const subs = dataListeners.get(ev.sessionId);
        if (subs) {
          for (const cb of subs) cb(ev.data);
        }
      } else if (ev.type === "exit") {
        set((s) => {
          const cur = s.sessions[ev.sessionId];
          if (!cur) return s;
          return {
            sessions: {
              ...s.sessions,
              [ev.sessionId]: { ...cur, status: "closed" },
            },
          };
        });
      } else if (ev.type === "error") {
        set((s) => {
          const cur = s.sessions[ev.sessionId];
          if (!cur) return s;
          return {
            sessions: {
              ...s.sessions,
              [ev.sessionId]: { ...cur, status: "error", errorMessage: ev.message },
            },
          };
        });
      } else if (ev.type === "transfer") {
        set((s) => {
          const idx = s.transfers.findIndex((t) => t.transferId === ev.transferId);
          const next = [...s.transfers];
          const item: TransferProgressItem = {
            transferId: ev.transferId,
            fileName: ev.fileName,
            bytesSent: ev.bytesSent,
            totalBytes: ev.totalBytes,
            status: ev.status,
          };
          if (idx >= 0) next[idx] = item;
          else next.unshift(item);
          return { transfers: next.slice(0, 6) };
        });
      }
    });
  };

  const buildSshHostPayload = (host: HostConfig, trustOnFirstUse: boolean): SshConnectRequest["host"] => {
    const snap = get().snapshot;
    const groupsMap = new Map(snap.groups.map((g) => [g.id, g]));
    const idsMap = new Map(snap.identities.map((i) => [i.id, i]));
    const keysMap = new Map(snap.keys.map((k) => [k.id, k]));
    const eff = resolveEffectiveHostConfig(host, groupsMap, idsMap, keysMap, snap.defaultThemeId);

    const known = snap.knownHosts.find(
      (k) => !k.deleted && k.host === host.address && k.port === host.port
    );

    let jumpHostPayload: SshConnectRequest["host"]["jumpHost"] | undefined;
    if (eff.jumpHostId) {
      const jHost = snap.hosts.find((h) => h.id === eff.jumpHostId);
      if (jHost) {
        const jEff = resolveEffectiveHostConfig(jHost, groupsMap, idsMap, keysMap, snap.defaultThemeId);
        jumpHostPayload = {
          address: jHost.address,
          port: jHost.port,
          username: jEff.username,
          password: jEff.password,
          privateKeyPem: jEff.privateKeyPem,
          passphrase: jEff.passphrase,
        };
      }
    }

    return {
      address: host.address,
      port: host.port,
      username: eff.username,
      password: eff.password,
      privateKeyPem: eff.privateKeyPem,
      passphrase: eff.passphrase,
      legacyKex: host.legacyKex,
      agentForwarding: host.agentForwarding,
      keepAliveSec: host.keepAliveSec,
      expectedFingerprintSha256: trustOnFirstUse ? undefined : known?.fingerprintSha256,
      trustOnFirstUse,
      jumpHost: jumpHostPayload,
    };
  };

  return {
    gatewayOnline: false,
    gatewayPlatform: "windows",
    section: "shell",
    paletteOpen: false,
    hostModalOpen: false,
    editingHostId: null,

    hasEncryptedVaultOnDisk: false,
    isVaultLocked: false,
    masterKey: null,
    vaultSaltB64: null,
    snapshot: createInitialSnapshot(),

    splitRoot: null,
    activePaneId: null,
    sessions: {},
    broadcastEnabled: false,
    broadcastSessionIds: [],

    activeTunnels: [],
    transfers: [],
    syncServerUrl: localStorage.getItem("terminvox_gateway_url") || "http://127.0.0.1:47821",
    syncStatus: "Локальный режим",
    syncRevision: 0,
    voxAiConfig: {
      provider: "ollama",
      apiKey: "",
      endpoint: "http://127.0.0.1:11434",
      model: "qwen2.5-coder:7b",
    },

    bootstrap: async () => {
      ensureEventSubscription();
      try {
        const health = await backend.health();
        set({ gatewayOnline: health.ok, gatewayPlatform: health.platform });
        const stored = await backend.loadEncryptedVault();
        if (stored) {
          set({
            hasEncryptedVaultOnDisk: true,
            isVaultLocked: true,
            vaultSaltB64: stored.saltB64,
          });
        } else {
          // Zero-friction first start: open local terminal immediately
          await get().openLocalShell("auto");
        }
        await get().refreshTunnels();
      } catch {
        set({ gatewayOnline: false });
      }
    },

    setSection: (section) => set({ section }),
    setPaletteOpen: (paletteOpen) => set({ paletteOpen }),
    openHostModal: (hostId = null) => set({ hostModalOpen: true, editingHostId: hostId }),
    closeHostModal: () => set({ hostModalOpen: false, editingHostId: null }),

    unlockVault: async (password) => {
      const stored = await backend.loadEncryptedVault();
      if (!stored) return;
      const key = deriveMasterKey(password, fromBase64(stored.saltB64), 16384);
      const snap = decryptPayload<VaultSnapshot>(key, stored.blob, "terminvox-vault:v1");
      set({
        masterKey: key,
        vaultSaltB64: stored.saltB64,
        snapshot: snap,
        isVaultLocked: false,
        hasEncryptedVaultOnDisk: true,
      });
      if (!get().splitRoot) {
        await get().openLocalShell("auto");
      }
    },

    initializeVaultWithPassword: async (password) => {
      const salt = generateSalt(16);
      const saltB64 = toBase64(salt);
      const key = deriveMasterKey(password, salt, 16384);
      const snap = get().snapshot;
      const blob = encryptPayload(key, snap, "terminvox-vault:v1");
      const payload: StoredVaultPayload = { saltB64, blob, updatedAt: Date.now() };
      await backend.saveEncryptedVault(payload);
      set({
        masterKey: key,
        vaultSaltB64: saltB64,
        isVaultLocked: false,
        hasEncryptedVaultOnDisk: true,
      });
    },

    bypassLockForDemo: () => {
      set({ isVaultLocked: false });
      if (!get().splitRoot && get().gatewayOnline) {
        void get().openLocalShell("auto");
      }
    },

    lockVault: () => {
      set({ masterKey: null, isVaultLocked: true });
    },

    persistSnapshot: async (next) => {
      set({ snapshot: next });
      const { masterKey, vaultSaltB64 } = get();
      if (masterKey && vaultSaltB64) {
        const blob = encryptPayload(masterKey, next, "terminvox-vault:v1");
        await backend.saveEncryptedVault({ saltB64: vaultSaltB64, blob, updatedAt: Date.now() });
      }
    },

    upsertHost: async (partial) => {
      const now = Date.now();
      const snap = get().snapshot;
      const existing = partial.id ? snap.hosts.find((h) => h.id === partial.id) : undefined;
      const host: HostConfig = {
        id: existing?.id ?? `host_${crypto.randomUUID().slice(0, 8)}`,
        vaultId: partial.vaultId ?? existing?.vaultId ?? snap.vaults[0].id,
        groupId: partial.groupId !== undefined ? partial.groupId : existing?.groupId ?? null,
        label: partial.label,
        address: partial.address,
        port: partial.port ?? existing?.port ?? 22,
        protocol: partial.protocol ?? existing?.protocol ?? "ssh",
        environment: partial.environment ?? existing?.environment ?? "dev",
        osHint: partial.osHint ?? existing?.osHint,
        tags: partial.tags ?? existing?.tags ?? [],
        notes: partial.notes ?? existing?.notes ?? "",
        username: partial.username ?? existing?.username,
        password: partial.password ?? existing?.password,
        identityId: partial.identityId ?? existing?.identityId,
        keyId: partial.keyId ?? existing?.keyId,
        jumpHostId: partial.jumpHostId ?? existing?.jumpHostId,
        themeId: partial.themeId ?? existing?.themeId,
        legacyKex: partial.legacyKex ?? existing?.legacyKex ?? false,
        agentForwarding: partial.agentForwarding ?? existing?.agentForwarding ?? false,
        keepAliveSec: partial.keepAliveSec ?? existing?.keepAliveSec ?? 15,
        updatedAt: now,
        hlc: tickHlc(existing?.hlc ?? `${now}:0:desktop`, now, "desktop"),
      };
      const hosts = existing ? snap.hosts.map((h) => (h.id === host.id ? host : h)) : [host, ...snap.hosts];
      await get().persistSnapshot({ ...snap, hosts });
      return host;
    },

    deleteHost: async (hostId) => {
      const now = Date.now();
      const snap = get().snapshot;
      const hosts = snap.hosts.map((h) =>
        h.id === hostId ? { ...h, deleted: true, updatedAt: now, hlc: tickHlc(h.hlc, now, "desktop") } : h
      );
      await get().persistSnapshot({ ...snap, hosts });
    },

    upsertGroup: async (partial) => {
      const now = Date.now();
      const snap = get().snapshot;
      const existing = partial.id ? snap.groups.find((g) => g.id === partial.id) : undefined;
      const grp: HostGroup = {
        id: existing?.id ?? `grp_${crypto.randomUUID().slice(0, 8)}`,
        vaultId: partial.vaultId ?? snap.vaults[0].id,
        parentId: partial.parentId !== undefined ? partial.parentId : existing?.parentId ?? null,
        name: partial.name,
        username: partial.username ?? existing?.username,
        keyId: partial.keyId ?? existing?.keyId,
        jumpHostId: partial.jumpHostId ?? existing?.jumpHostId,
        themeId: partial.themeId ?? existing?.themeId,
        updatedAt: now,
        hlc: tickHlc(existing?.hlc ?? `${now}:0:desktop`, now, "desktop"),
      };
      const groups = existing ? snap.groups.map((g) => (g.id === grp.id ? grp : g)) : [...snap.groups, grp];
      await get().persistSnapshot({ ...snap, groups });
      return grp;
    },

    addKeyRecord: async (key) => {
      const snap = get().snapshot;
      await get().persistSnapshot({ ...snap, keys: [key, ...snap.keys] });
    },

    addIdentityRecord: async (ident) => {
      const snap = get().snapshot;
      await get().persistSnapshot({ ...snap, identities: [ident, ...snap.identities] });
    },

    addTunnelRule: async (partial) => {
      const now = Date.now();
      const snap = get().snapshot;
      const rule: PortForwardRule = {
        ...partial,
        id: `tun_${crypto.randomUUID().slice(0, 8)}`,
        updatedAt: now,
        hlc: `${now}:0:desktop`,
      };
      await get().persistSnapshot({ ...snap, tunnels: [rule, ...snap.tunnels] });
      return rule;
    },

    addSnippet: async (partial) => {
      const now = Date.now();
      const snap = get().snapshot;
      const snip: SnippetRecord = {
        ...partial,
        id: `snip_${crypto.randomUUID().slice(0, 8)}`,
        updatedAt: now,
        hlc: `${now}:0:desktop`,
      };
      await get().persistSnapshot({ ...snap, snippets: [snip, ...snap.snippets] });
    },

    addCustomTheme: async (theme) => {
      const snap = get().snapshot;
      await get().persistSnapshot({
        ...snap,
        customThemes: [theme, ...snap.customThemes.filter((t) => t.id !== theme.id)],
      });
    },

    setDefaultTheme: async (themeId) => {
      const snap = get().snapshot;
      await get().persistSnapshot({ ...snap, defaultThemeId: themeId });
    },

    openLocalShell: async (shell = "auto", targetPaneId) => {
      const sessionId = `sess_${crypto.randomUUID().slice(0, 8)}`;
      const paneId = targetPaneId || `pane_${crypto.randomUUID().slice(0, 8)}`;
      const defaultThemeId = get().snapshot.defaultThemeId;

      set((s) => ({
        section: "shell",
        activePaneId: paneId,
        splitRoot: targetPaneId
          ? replaceLeafSession(s.splitRoot, targetPaneId, sessionId)
          : s.splitRoot
            ? appendTreeNode(s.splitRoot, s.activePaneId || collectLeafPanes(s.splitRoot)[0]?.paneId || paneId, "vertical", {
                kind: "leaf",
                paneId,
                sessionId,
              })
            : { kind: "leaf", paneId, sessionId },
        sessions: {
          ...s.sessions,
          [sessionId]: {
            id: sessionId,
            title: shell === "auto" ? "Local Shell" : `Local (${shell})`,
            kind: "local",
            environment: "local",
            themeId: defaultThemeId,
            status: "connecting",
            rttMs: 0,
            routeLabel: "Локальный хост (ConPTY / PTY)",
          },
        },
      }));

      try {
        await backend.openLocalShell({ sessionId, shell });
        set((s) => ({
          sessions: {
            ...s.sessions,
            [sessionId]: { ...s.sessions[sessionId], status: "connected" },
          },
        }));
      } catch (err) {
        set((s) => ({
          sessions: {
            ...s.sessions,
            [sessionId]: {
              ...s.sessions[sessionId],
              status: "error",
              errorMessage: err instanceof Error ? err.message : String(err),
            },
          },
        }));
      }
      return sessionId;
    },

    openHostSession: async (host, opts) => {
      const snap = get().snapshot;
      const groupsMap = new Map(snap.groups.map((g) => [g.id, g]));
      const idsMap = new Map(snap.identities.map((i) => [i.id, i]));
      const keysMap = new Map(snap.keys.map((k) => [k.id, k]));
      const eff = resolveEffectiveHostConfig(host, groupsMap, idsMap, keysMap, snap.defaultThemeId);

      const sessionId = `sess_${crypto.randomUUID().slice(0, 8)}`;
      const paneId = `pane_${crypto.randomUUID().slice(0, 8)}`;
      const jumpLabel = eff.jumpHostId ? snap.hosts.find((h) => h.id === eff.jumpHostId)?.label : undefined;

      set((s) => ({
        section: "shell",
        paletteOpen: false,
        activePaneId: paneId,
        splitRoot: s.splitRoot
          ? appendTreeNode(
              s.splitRoot,
              s.activePaneId || collectLeafPanes(s.splitRoot)[0]?.paneId || paneId,
              opts?.splitDirection ?? "vertical",
              { kind: "leaf", paneId, sessionId }
            )
          : { kind: "leaf", paneId, sessionId },
        sessions: {
          ...s.sessions,
          [sessionId]: {
            id: sessionId,
            title: `${eff.username}@${host.label}`,
            hostId: host.id,
            kind: "ssh",
            environment: host.environment,
            themeId: eff.themeId,
            status: "connecting",
            routeLabel: jumpLabel
              ? `Локальный ПК -> ${jumpLabel} -> ${host.address}:${host.port}`
              : `${host.address}:${host.port}`,
          },
        },
      }));

      try {
        const known = snap.knownHosts.find((k) => !k.deleted && k.host === host.address && k.port === host.port);
        const trustOnFirstUse = opts?.trustCurrentKey ?? !known;
        const sshHost = buildSshHostPayload(host, trustOnFirstUse);
        const info = await backend.openSsh({ sessionId, host: sshHost, cols: 120, rows: 34 });

        // Persist TOFU or updated host key to Known Hosts
        if (info.fingerprintSha256 && (!known || opts?.trustCurrentKey)) {
          const now = Date.now();
          const nextKnown: KnownHostRecord = {
            id: known?.id ?? `kh_${crypto.randomUUID().slice(0, 8)}`,
            host: host.address,
            port: host.port,
            keyType: info.keyType || "ssh-ed25519",
            fingerprintSha256: info.fingerprintSha256,
            publicKeyBase64: "",
            firstSeenAt: known?.firstSeenAt ?? now,
            lastSeenAt: now,
            updatedAt: now,
            hlc: `${now}:0:desktop`,
          };
          const filtered = snap.knownHosts.filter((k) => k.id !== nextKnown.id);
          await get().persistSnapshot({ ...get().snapshot, knownHosts: [nextKnown, ...filtered] });
        }

        set((s) => ({
          sessions: {
            ...s.sessions,
            [sessionId]: {
              ...s.sessions[sessionId],
              status: "connected",
              rttMs: info.rttMs,
              fingerprintSha256: info.fingerprintSha256,
            },
          },
        }));
      } catch (err) {
        const e = err as Error & { code?: string; fingerprintSha256?: string };
        const isMitm = e.code === "HOST_KEY_MISMATCH" || e.code === "HOST_KEY_UNKNOWN";
        set((s) => ({
          sessions: {
            ...s.sessions,
            [sessionId]: {
              ...s.sessions[sessionId],
              status: "error",
              errorMessage: e.message,
              pendingMitmCheck:
                isMitm && e.fingerprintSha256
                  ? {
                      host,
                      fingerprintSha256: e.fingerprintSha256,
                      isMismatch: e.code === "HOST_KEY_MISMATCH",
                    }
                  : undefined,
            },
          },
        }));
      }
      return sessionId;
    },

    openQuickConnect: async (input) => {
      const parsed = parseQuickConnect(input);
      if (!parsed) return;
      set({ paletteOpen: false });
      if (parsed.protocol === "local") {
        await get().openLocalShell("auto");
        return;
      }
      const draft: HostConfig = {
        id: `quick_${Date.now()}`,
        vaultId: get().snapshot.vaults[0].id,
        groupId: null,
        label: parsed.address,
        address: parsed.address,
        port: parsed.port,
        protocol: "ssh",
        environment: "dev",
        tags: ["quick-connect"],
        notes: "",
        username: parsed.username || "root",
        legacyKex: false,
        agentForwarding: false,
        keepAliveSec: 15,
        updatedAt: Date.now(),
        hlc: `${Date.now()}:0:desktop`,
      };
      await get().openHostSession(draft);
    },

    splitPane: async (_paneId, dir) => {
      await get().openLocalShell("auto");
      // openLocalShell appends relative to activePaneId with default vertical;
      // adjust split direction if horizontal was requested
      if (dir === "horizontal") {
        set((s) => {
          if (s.splitRoot?.kind === "split") {
            return { splitRoot: { ...s.splitRoot, direction: "horizontal" } };
          }
          return s;
        });
      }
    },

    closePane: async (paneId) => {
      const panes = collectLeafPanes(get().splitRoot);
      const target = panes.find((p) => p.paneId === paneId);
      if (target) {
        try {
          await backend.closeSession(target.sessionId);
        } catch {
          // Session may already be closed
        }
      }
      set((s) => {
        const nextRoot = removeTreePane(s.splitRoot, paneId);
        const remaining = collectLeafPanes(nextRoot);
        const nextSessions = { ...s.sessions };
        if (target) delete nextSessions[target.sessionId];
        return {
          splitRoot: nextRoot,
          activePaneId: remaining[0]?.paneId ?? null,
          sessions: nextSessions,
        };
      });
    },

    setActivePane: (paneId) => set({ activePaneId: paneId }),

    toggleBroadcast: () =>
      set((s) => ({
        broadcastEnabled: !s.broadcastEnabled,
        broadcastSessionIds: !s.broadcastEnabled ? collectLeafPanes(s.splitRoot).map((p) => p.sessionId) : [],
      })),

    sendTerminalInput: (sessionId, data) => {
      const { broadcastEnabled, broadcastSessionIds } = get();
      if (broadcastEnabled && broadcastSessionIds.length > 0) {
        for (const id of broadcastSessionIds) {
          backend.writeTerminal(id, data);
        }
      } else {
        backend.writeTerminal(sessionId, data);
      }
    },

    setSessionTheme: (sessionId, themeId) =>
      set((s) => {
        const cur = s.sessions[sessionId];
        if (!cur) return s;
        return {
          sessions: { ...s.sessions, [sessionId]: { ...cur, themeId } },
        };
      }),

    toggleTunnel: async (rule) => {
      const active = get().activeTunnels.find((t) => t.ruleId === rule.id);
      if (active) {
        await backend.stopTunnel(rule.id);
      } else {
        const host = get().snapshot.hosts.find((h) => h.id === rule.hostId);
        if (!host) throw new Error("Целевой хост для туннеля не найден");
        await backend.startTunnel(rule, buildSshHostPayload(host, true));
      }
      await get().refreshTunnels();
    },

    refreshTunnels: async () => {
      try {
        const list = await backend.listTunnels();
        set({ activeTunnels: list });
      } catch {
        // Ignore if gateway offline
      }
    },

    setSyncServerUrl: (url) => {
      localStorage.setItem("terminvox_gateway_url", url);
      backend.setBaseUrl(url);
      set({ syncServerUrl: url });
    },

    syncNow: async () => {
      const { masterKey, snapshot, syncRevision } = get();
      const vaultId = snapshot.vaults[0]?.id || "vault_personal";
      if (!masterKey) {
        set({ syncStatus: "Задайте мастер-пароль для E2EE синхронизации" });
        return;
      }
      const rev = syncRevision + 1;
      const blob = encryptPayload(masterKey, snapshot, `${vaultId}:snapshot:${rev}`);
      const push = await backend.syncPush(vaultId, {
        vaultId,
        recordId: "snapshot",
        revision: rev,
        hlc: `${Date.now()}:0:desktop`,
        blob,
      });
      const pulled = await backend.syncPull(vaultId, syncRevision);
      let merged = snapshot;
      for (const env of pulled.envelopes) {
        try {
          const remoteSnap = decryptPayload<VaultSnapshot>(
            masterKey,
            env.blob,
            `${vaultId}:${env.recordId}:${env.revision}`
          );
          merged = mergeVaultSnapshots(merged, remoteSnap);
        } catch {
          // Skip envelopes from other key epochs
        }
      }
      await get().persistSnapshot(merged);
      set({
        syncRevision: Math.max(push.revision, pulled.latestRevision),
        syncStatus: `Синхронизировано (rev ${Math.max(push.revision, pulled.latestRevision)})`,
      });
    },

    setVoxAiConfig: (cfg) =>
      set((s) => ({
        voxAiConfig: { ...s.voxAiConfig, ...cfg },
      })),
  };
});
