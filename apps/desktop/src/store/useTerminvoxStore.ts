import { create } from "zustand";
import {
  compactVaultSnapshot,
  decryptPayload,
  deriveMasterKeyAsync,
  encryptPayload,
  extractSnippetParams,
  fromBase64,
  generateSalt,
  mergeVaultSnapshots,
  parseQuickConnect,
  parseSafeJson,
  randomUuid,
  renderSnippet,
  resolveEffectiveHostConfig,
  tickHlc,
  toBase64,
  VaultSnapshotSchema,
  zeroizeBytes,
  type HostConfig,
  type HostGroup,
  type IdentityRecord,
  type KnownHostRecord,
  type PortForwardRule,
  type SnippetRecord,
  type SshKeyRecord,
  type TerminalTheme,
  type VaultSnapshot,
  type WorkspacePreset,
} from "@terminvox/core";
import {
  createTransportBackend,
  isMixedContentUrl,
  normalizeGatewayUrl,
  type ActiveTunnelInfo,
  type AuditLogEntry,
  type AuthUser,
  type DeviceSessionInfo,
  type HostProbeResult,
  type SshConnectRequest,
  type SshJumpHostConfig,
  type StoredVaultPayload,
  type TerminalServerEvent,
} from "@terminvox/transport";

export type AppSection = "hosts" | "shell" | "sftp" | "tunnels" | "keychain" | "snippets";
export type AppLifecycle = "booting" | "onboarding" | "locked" | "ready";
export type AccountMode = "unconfigured" | "local" | "cloud";
export type SettingsTab = "account" | "security" | "themes" | "ai";

export type SplitNode =
  | { kind: "leaf"; paneId: string; sessionId: string }
  | { kind: "split"; id: string; direction: "vertical" | "horizontal"; ratio: number; first: SplitNode; second: SplitNode };

export interface WorkspaceTab {
  id: string;
  title: string;
  root: SplitNode;
  activePaneId: string;
}

export interface LiveSession {
  id: string;
  title: string;
  hostId?: string;
  hostConfig?: HostConfig;
  kind: "ssh" | "local";
  shellProfile?: "auto" | "pwsh" | "cmd" | "wsl" | "bash" | "zsh";
  environment: "prod" | "staging" | "dev" | "local";
  themeId: string;
  status: "connecting" | "connected" | "awaiting-credentials" | "closed" | "error";
  rttMs?: number;
  cwd?: string;
  osHint?: string;
  routeLabel: string;
  fingerprintSha256?: string;
  errorMessage?: string;
  pendingMitmCheck?: {
    host: HostConfig;
    fingerprintSha256: string;
    isMismatch: boolean;
  };
  pendingAuthHost?: HostConfig;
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

const ONBOARDING_DONE_KEY = "terminvox_onboarding_done";
const ACCOUNT_MODE_KEY = "terminvox_account_mode";
export const PLAIN_VAULT_KEY = "terminvox_plain_local_vault";
export const ENCRYPTED_LOCAL_VAULT_KEY = "terminvox_encrypted_local_vault";
const FONT_SIZE_KEY = "terminvox_font_size";
const CURSOR_BLINK_KEY = "terminvox_cursor_blink";
const SYNTAX_HIGHLIGHT_KEY = "terminvox_syntax_highlight";
const COPY_ON_SELECT_KEY = "terminvox_copy_on_select";
const RIGHT_CLICK_PASTE_KEY = "terminvox_right_click_paste";
const AUTOLOCK_KEY = "terminvox_autolock_minutes";
const GATEWAY_URL_KEY = "terminvox_gateway_url";
const VOXAI_STORAGE_KEY = "terminvox_voxai_config";
const CMD_HISTORY_KEY = "terminvox_cmd_history";
const MAX_CMD_HISTORY = 300;

function safeStorageGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeStorageSet(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Ignore storage quota or restricted privacy contexts
  }
}

function safeStorageRemove(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // Ignore
  }
}

function loadLocalFallbackEncryptedVault(): StoredVaultPayload | null {
  const raw = safeStorageGet(ENCRYPTED_LOCAL_VAULT_KEY);
  if (!raw) return null;
  try {
    const parsed = parseSafeJson<Partial<StoredVaultPayload>>(raw);
    if (
      parsed &&
      typeof parsed.saltB64 === "string" &&
      parsed.saltB64.length > 0 &&
      parsed.blob &&
      typeof parsed.blob === "object" &&
      typeof parsed.blob.ciphertextB64 === "string" &&
      typeof parsed.blob.nonceB64 === "string" &&
      typeof parsed.updatedAt === "number"
    ) {
      return parsed as StoredVaultPayload;
    }
  } catch {
    // Ignore malformed local encrypted fallback
  }
  return null;
}

function saveLocalFallbackEncryptedVault(payload: StoredVaultPayload): void {
  safeStorageSet(ENCRYPTED_LOCAL_VAULT_KEY, JSON.stringify(payload));
}

function deleteLocalFallbackEncryptedVault(): void {
  safeStorageRemove(ENCRYPTED_LOCAL_VAULT_KEY);
}

function parseAutoLockMinutes(): number {
  const raw = safeStorageGet(AUTOLOCK_KEY);
  if (raw === null) return 15;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed >= 0 && parsed <= 1440 ? parsed : 15;
}

function loadSavedCommandHistory(): string[] {
  try {
    const raw = safeStorageGet(CMD_HISTORY_KEY);
    if (!raw) return [];
    const parsed = parseSafeJson<unknown>(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((x): x is string => typeof x === "string" && x.trim().length > 1).slice(0, MAX_CMD_HISTORY);
    }
  } catch {
    // Fallback cleanly
  }
  return [];
}

export function formatLocalDateStamp(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function createEmptySnapshot(): VaultSnapshot {
  const now = Date.now();
  const hlc = `${now}:0:desktop`;
  return {
    version: 1,
    vaults: [{ id: "vault_personal", name: "Личный сейф", kind: "personal", role: "owner", updatedAt: now, hlc }],
    groups: [],
    hosts: [],
    identities: [],
    keys: [],
    knownHosts: [],
    tunnels: [],
    snippets: [],
    workspaces: [],
    customThemes: [],
    defaultThemeId: "terminvox-aether",
    commandHistory: [],
  };
}

export const backend = createTransportBackend();

const MAX_JUMP_HOPS = 3;

export function buildSshHostConnectPayload(
  snapshot: VaultSnapshot,
  host: HostConfig,
  trustOnFirstUse: boolean,
  overrides?: { password?: string; passphrase?: string }
): SshConnectRequest["host"] {
  const groupsMap = new Map(snapshot.groups.map((g) => [g.id, g]));
  const idsMap = new Map(snapshot.identities.map((i) => [i.id, i]));
  const keysMap = new Map(snapshot.keys.map((k) => [k.id, k]));
  const hostsMap = new Map(snapshot.hosts.map((h) => [h.id, h]));
  const eff = resolveEffectiveHostConfig(host, groupsMap, idsMap, keysMap, snapshot.defaultThemeId);

  const known = snapshot.knownHosts.find(
    (k) => !k.deleted && k.host === host.address && k.port === host.port
  );

  const visited = new Set<string>([host.id]);
  const buildJumpHop = (jumpId: string | undefined, depth: number): SshJumpHostConfig | undefined => {
    if (!jumpId || depth >= MAX_JUMP_HOPS || visited.has(jumpId)) return undefined;
    const jHost = hostsMap.get(jumpId);
    if (!jHost || jHost.deleted) return undefined;
    visited.add(jumpId);
    const jEff = resolveEffectiveHostConfig(jHost, groupsMap, idsMap, keysMap, snapshot.defaultThemeId);
    const jKnown = snapshot.knownHosts.find(
      (k) => !k.deleted && k.host === jHost.address && k.port === jHost.port
    );
    return {
      address: jHost.address,
      port: jHost.port,
      username: jEff.username,
      password: jEff.password,
      privateKeyPem: jEff.privateKeyPem,
      passphrase: jEff.passphrase,
      expectedFingerprintSha256: jKnown?.fingerprintSha256,
      trustOnFirstUse: jKnown ? false : true,
      jumpHost: buildJumpHop(jEff.jumpHostId, depth + 1),
    };
  };

  return {
    address: host.address,
    port: host.port,
    username: eff.username,
    password: overrides?.password ?? eff.password,
    privateKeyPem: eff.privateKeyPem,
    certificate: eff.certificate,
    passphrase: overrides?.passphrase ?? eff.passphrase,
    proxy: eff.proxy,
    envVars: eff.envVars,
    legacyKex: host.legacyKex,
    agentForwarding: host.agentForwarding,
    keepAliveSec: host.keepAliveSec,
    expectedFingerprintSha256: trustOnFirstUse ? undefined : known?.fingerprintSha256,
    trustOnFirstUse,
    jumpHost: buildJumpHop(eff.jumpHostId, 0),
  };
}

const MAX_SESSION_BUFFER_CHARS = 256_000;
const dataListeners = new Map<string, Set<(chunk: string) => void>>();
const sessionBuffers = new Map<string, { chunks: string[]; headIdx: number; totalLen: number }>();

export function getSessionBuffer(sessionId: string): string {
  const entry = sessionBuffers.get(sessionId);
  if (!entry || entry.headIdx >= entry.chunks.length) return "";
  if (entry.headIdx === 0 && entry.chunks.length === 1) return entry.chunks[0];
  const joined = entry.headIdx === 0 ? entry.chunks.join("") : entry.chunks.slice(entry.headIdx).join("");
  entry.chunks = [joined];
  entry.headIdx = 0;
  entry.totalLen = joined.length;
  return joined;
}

export function clearSessionScrollback(sessionId: string): void {
  sessionBuffers.delete(sessionId);
}

function appendSessionBuffer(sessionId: string, chunk: string): void {
  if (!chunk) return;
  const normalizedChunk =
    chunk.length > MAX_SESSION_BUFFER_CHARS ? chunk.slice(chunk.length - MAX_SESSION_BUFFER_CHARS) : chunk;
  let entry = sessionBuffers.get(sessionId);
  if (!entry) {
    entry = { chunks: [normalizedChunk], headIdx: 0, totalLen: normalizedChunk.length };
    sessionBuffers.set(sessionId, entry);
    return;
  }
  entry.chunks.push(normalizedChunk);
  entry.totalLen += normalizedChunk.length;
  while (entry.totalLen > MAX_SESSION_BUFFER_CHARS && entry.chunks.length - entry.headIdx > 1) {
    const head = entry.chunks[entry.headIdx];
    if (entry.totalLen - head.length >= MAX_SESSION_BUFFER_CHARS) {
      entry.chunks[entry.headIdx] = "";
      entry.headIdx += 1;
      entry.totalLen -= head.length;
    } else {
      const trim = entry.totalLen - MAX_SESSION_BUFFER_CHARS;
      entry.chunks[entry.headIdx] = head.slice(trim);
      entry.totalLen = MAX_SESSION_BUFFER_CHARS;
      break;
    }
  }
  if (entry.headIdx >= 64) {
    entry.chunks = entry.chunks.slice(entry.headIdx);
    entry.headIdx = 0;
  }
}

function clearSessionBuffer(sessionId: string): void {
  sessionBuffers.delete(sessionId);
}

const MIXED_CONTENT_STATUS =
  "Блокировка Mixed Content: со страницы HTTPS браузер запрещает HTTP-шлюз. Откройте напрямую сам сервер или настройте HTTPS.";

export function isMixedContentBlocked(url: string, err?: unknown): boolean {
  if ((err as { code?: string } | null)?.code === "MIXED_CONTENT") return true;
  try {
    return isMixedContentUrl(normalizeGatewayUrl(url));
  } catch {
    return false;
  }
}

function emitBufferedChunkToListeners(sessionId: string, chunk: string): void {
  appendSessionBuffer(sessionId, chunk);
  const subs = dataListeners.get(sessionId);
  if (subs) {
    for (const cb of subs) cb(chunk);
  }
}

export function extractCwdFromTerminalData(chunk: string): string | null {
  if (!chunk || !chunk.includes("\x1b]")) return null;
  let latest: string | null = null;
  const osc7 = /\x1b\]7;file:\/\/[^/\x07\x1b]*\/([^\x07\x1b]*)(?:\x07|\x1b\\)/g;
  for (const m of chunk.matchAll(osc7)) {
    const raw = m[1] ?? "";
    if (!raw) {
      latest = "/";
      continue;
    }
    try {
      const decoded = decodeURIComponent(raw);
      if (/^[A-Za-z]:/.test(decoded)) {
        latest = decoded.replace(/\//g, "\\");
      } else {
        latest = decoded.startsWith("/") ? decoded : `/${decoded}`;
      }
    } catch {
      latest = raw.startsWith("/") ? raw : `/${raw}`;
    }
  }
  if (latest) return latest.replace(/[\x00-\x1f\x7f]/g, "") || null;

  const oscTitle = /\x1b\][02];[^:\x07\x1b]+:\s*(~[^\x07\x1b]*|\/[^\x07\x1b]*|[A-Za-z]:\\[^\x07\x1b]*)(?:\x07|\x1b\\)/g;
  for (const m of chunk.matchAll(oscTitle)) {
    const cleaned = m[1]?.replace(/[\x00-\x1f\x7f]/g, "").trim();
    if (cleaned) latest = cleaned;
  }
  return latest;
}

export function subscribeSessionData(sessionId: string, cb: (chunk: string) => void): () => void {
  const set = dataListeners.get(sessionId) ?? new Set();
  set.add(cb);
  dataListeners.set(sessionId, set);
  return () => {
    set.delete(cb);
    if (set.size === 0 && dataListeners.get(sessionId) === set) {
      dataListeners.delete(sessionId);
    }
  };
}

function appendTreeNode(
  root: SplitNode,
  targetPaneId: string,
  dir: "vertical" | "horizontal",
  newLeaf: SplitNode
): SplitNode {
  if (root.kind === "leaf") {
    if (root.paneId === targetPaneId) {
      return {
        kind: "split",
        id: `split_${randomUuid().slice(0, 8)}`,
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

function replaceLeafSession(root: SplitNode, paneId: string, sessionId: string): SplitNode {
  if (root.kind === "leaf") {
    return root.paneId === paneId ? { ...root, sessionId } : root;
  }
  return {
    ...root,
    first: replaceLeafSession(root.first, paneId, sessionId),
    second: replaceLeafSession(root.second, paneId, sessionId),
  };
}

function updateSplitNodeRatio(root: SplitNode, splitId: string, ratio: number): SplitNode {
  if (root.kind === "leaf") return root;
  const clamped = Math.max(0.2, Math.min(0.8, ratio));
  if (root.id === splitId) {
    return { ...root, ratio: clamped };
  }
  return {
    ...root,
    first: updateSplitNodeRatio(root.first, splitId, clamped),
    second: updateSplitNodeRatio(root.second, splitId, clamped),
  };
}

export function collectLeafPanes(node: SplitNode | null): Array<{ paneId: string; sessionId: string }> {
  if (!node) return [];
  if (node.kind === "leaf") return [{ paneId: node.paneId, sessionId: node.sessionId }];
  return [...collectLeafPanes(node.first), ...collectLeafPanes(node.second)];
}

export function getActiveTabSessionId(tabs: WorkspaceTab[], activeTabId: string | null): string | null {
  const tab = tabs.find((t) => t.id === activeTabId) ?? tabs[0];
  if (!tab) return null;
  const leaves = collectLeafPanes(tab.root);
  return leaves.find((l) => l.paneId === tab.activePaneId)?.sessionId ?? leaves[0]?.sessionId ?? null;
}

export const DEFAULT_VOXAI_MODELS: Record<VoxAiConfig["provider"], string> = {
  ollama: "qwen2.5-coder:7b",
  gemini: "gemini-2.5-flash",
  openai: "gpt-4o-mini",
};

const DEFAULT_MODEL_VALUES = new Set(Object.values(DEFAULT_VOXAI_MODELS));

function loadSavedAiConfig(): VoxAiConfig {
  try {
    const raw = safeStorageGet(VOXAI_STORAGE_KEY);
    if (raw) {
      const parsed = parseSafeJson<Partial<VoxAiConfig>>(raw);
      const provider: VoxAiConfig["provider"] =
        parsed.provider === "gemini" || parsed.provider === "openai" || parsed.provider === "ollama"
          ? parsed.provider
          : "ollama";
      const rawModel = (parsed.model || "").trim();
      const model =
        !rawModel || (DEFAULT_MODEL_VALUES.has(rawModel) && rawModel !== DEFAULT_VOXAI_MODELS[provider])
          ? DEFAULT_VOXAI_MODELS[provider]
          : rawModel;
      return {
        provider,
        apiKey: parsed.apiKey || "",
        endpoint: parsed.endpoint || "http://127.0.0.1:11434",
        model,
      };
    }
  } catch {
    // Fallback to defaults
  }
  return {
    provider: "ollama",
    apiKey: "",
    endpoint: "http://127.0.0.1:11434",
    model: DEFAULT_VOXAI_MODELS.ollama,
  };
}

function loadSavedSyncRevision(userId: string | undefined): number {
  if (!userId) return 0;
  try {
    const raw = safeStorageGet(`terminvox_sync_rev_${userId}`);
    const parsed = raw ? Number.parseInt(raw, 10) : 0;
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  } catch {
    return 0;
  }
}

function saveSyncRevision(userId: string | undefined, rev: number): void {
  if (!userId) return;
  safeStorageSet(`terminvox_sync_rev_${userId}`, String(rev));
}

let bootstrapInFlight: Promise<void> | null = null;

export interface TerminvoxState {
  lifecycle: AppLifecycle;
  accountMode: AccountMode;
  authUser: AuthUser | null;
  authDevices: DeviceSessionInfo[];
  auditLogs: AuditLogEntry[];
  gatewayOnline: boolean;
  gatewayError: string | null;
  gatewayPlatform: string;
  gatewayAuthRequired: boolean;
  gatewayHostLocalDisabled: boolean;

  section: AppSection;
  paletteOpen: boolean;
  shortcutsOpen: boolean;
  hostModalOpen: boolean;
  hostModalInitialTab: "host" | "import";
  editingHostId: string | null;
  settingsOpen: boolean;
  settingsTab: SettingsTab;
  sftpInitialHostId: string | null;
  sftpTarget: { source: string; path: string; nonce: number } | null;

  hasEncryptedVaultOnDisk: boolean;
  masterKey: Uint8Array | null;
  vaultSaltB64: string | null;
  snapshot: VaultSnapshot;
  commandHistory: string[];

  tabs: WorkspaceTab[];
  activeTabId: string | null;
  unreadTabIds: string[];
  sessions: Record<string, LiveSession>;
  broadcastEnabled: boolean;
  broadcastSessionIds: string[];

  activeTunnels: ActiveTunnelInfo[];
  transfers: TransferProgressItem[];
  syncServerUrl: string;
  syncStatus: string;
  syncRevision: number;
  voxAiConfig: VoxAiConfig;

  terminalFontSize: number;
  cursorBlink: boolean;
  terminalSyntaxHighlight: boolean;
  copyOnSelect: boolean;
  rightClickPaste: boolean;
  autoLockMinutes: number;
  touchBarForced: boolean;
  activeMultiplayerRoomId: string | null;
  hostProbes: Record<string, HostProbeResult>;
  probingHosts: boolean;

  bootstrap: () => Promise<void>;
  refreshGatewayHealth: () => Promise<void>;
  setSection: (sec: AppSection) => void;
  setPaletteOpen: (open: boolean) => void;
  setShortcutsOpen: (open: boolean) => void;
  openHostModal: (hostId?: string | null, initialTab?: "host" | "import") => void;
  closeHostModal: () => void;
  openSettings: (tab?: SettingsTab) => void;
  closeSettings: () => void;
  openHostInSftp: (hostId: string) => Promise<void>;
  clearSftpInitialHostId: () => void;
  openLocationInSftp: (sessionId: string) => void;
  openSftpDirInTerminal: (sessionId: string, remotePath: string) => void;

  registerAccount: (email: string, password: string, displayName?: string) => Promise<void>;
  loginAccount: (email: string, password: string) => Promise<void>;
  chooseLocalMode: () => void;
  completeOnboarding: (opts: {
    masterPassword?: string;
    importedHosts?: HostConfig[];
    importedTunnels?: PortForwardRule[];
  }) => Promise<void>;
  logoutAccount: () => Promise<void>;
  revokeAuthSession: (sessionId: string) => Promise<void>;
  logoutOtherDevices: () => Promise<number>;
  refreshAuditLogs: () => Promise<void>;

  unlockVault: (password: string) => Promise<void>;
  initializeVaultWithPassword: (password: string) => Promise<void>;
  lockVault: () => void;
  resetLocalVault: () => Promise<void>;
  persistSnapshot: (next: VaultSnapshot, opts?: { skipAutoSync?: boolean }) => Promise<void>;

  upsertHost: (host: Partial<HostConfig> & { label: string; address: string }) => Promise<HostConfig>;
  toggleHostPinned: (hostId: string) => Promise<void>;
  probeHosts: (hostIds?: string[]) => Promise<void>;
  deleteHost: (hostId: string) => Promise<void>;
  batchMoveHostsToGroup: (hostIds: string[], groupId: string | null) => Promise<void>;
  batchDeleteHosts: (hostIds: string[]) => Promise<void>;
  upsertGroup: (grp: Partial<HostGroup> & { name: string }) => Promise<HostGroup>;
  deleteGroup: (groupId: string) => Promise<void>;
  addKeyRecord: (key: SshKeyRecord) => Promise<void>;
  deleteKeyRecord: (keyId: string) => Promise<void>;
  addIdentityRecord: (ident: IdentityRecord) => Promise<void>;
  deleteIdentityRecord: (identityId: string) => Promise<void>;
  addTunnelRule: (rule: Omit<PortForwardRule, "id" | "updatedAt" | "hlc">) => Promise<PortForwardRule>;
  updateTunnelRule: (
    ruleId: string,
    patch: Partial<Omit<PortForwardRule, "id" | "updatedAt" | "hlc">>
  ) => Promise<void>;
  deleteTunnelRule: (ruleId: string) => Promise<void>;
  addSnippet: (snip: Omit<SnippetRecord, "id" | "updatedAt" | "hlc">) => Promise<void>;
  upsertSnippet: (snip: Partial<SnippetRecord> & { name: string; script: string }) => Promise<void>;
  deleteSnippet: (snippetId: string) => Promise<void>;
  saveWorkspacePreset: (name: string) => Promise<boolean>;
  deleteWorkspacePreset: (presetId: string) => Promise<void>;
  addCustomTheme: (theme: TerminalTheme) => Promise<void>;
  setDefaultTheme: (themeId: string) => Promise<void>;
  recordCommand: (rawCmd: string) => void;
  clearCommandHistory: () => void;

  openLocalShell: (
    shell?: "auto" | "pwsh" | "cmd" | "wsl" | "bash" | "zsh",
    opts?: { inSplit?: "vertical" | "horizontal"; targetPaneId?: string }
  ) => Promise<string>;
  openHostSession: (
    host: HostConfig,
    opts?: {
      trustCurrentKey?: boolean;
      inSplit?: "vertical" | "horizontal";
      targetPaneId?: string;
      switchToShell?: boolean;
      oneTimePassword?: string;
      oneTimePassphrase?: string;
      saveCredentials?: boolean;
    }
  ) => Promise<string>;
  openQuickConnect: (input: string) => Promise<void>;
  reconnectSession: (paneId: string) => Promise<void>;
  submitPendingCredentials: (
    paneId: string,
    creds: { password?: string; keyId?: string; saveToHost: boolean }
  ) => Promise<void>;
  launchWorkspacePreset: (preset: WorkspacePreset) => Promise<void>;

  setActiveTab: (tabId: string) => void;
  renameTab: (tabId: string, title: string) => void;
  duplicateSession: (sessionId: string) => Promise<void>;
  closeTab: (tabId: string) => Promise<void>;
  splitPane: (paneId: string, dir: "vertical" | "horizontal") => Promise<void>;
  closePane: (paneId: string) => Promise<void>;
  setActivePane: (paneId: string) => void;
  updateSplitRatio: (tabId: string, splitId: string, ratio: number) => void;
  toggleBroadcast: () => void;
  setBroadcastSessionIncluded: (sessionId: string, included: boolean) => void;
  stopBroadcast: () => void;
  sendTerminalInput: (sessionId: string, data: string) => void;
  setSessionTheme: (sessionId: string, themeId: string) => void;

  startTunnel: (rule: PortForwardRule) => Promise<void>;
  stopTunnel: (ruleId: string) => Promise<void>;
  restartTunnel: (rule: PortForwardRule) => Promise<void>;
  toggleTunnel: (rule: PortForwardRule) => Promise<void>;
  refreshTunnels: () => Promise<void>;
  startAutoStartTunnels: () => Promise<{ started: number; failed: number }>;

  setSyncServerUrl: (url: string) => void;
  syncNow: (opts?: { silent?: boolean }) => Promise<void>;
  setVoxAiConfig: (cfg: Partial<VoxAiConfig>) => void;
  setTerminalFontSize: (size: number) => void;
  setCursorBlink: (blink: boolean) => void;
  setTerminalSyntaxHighlight: (enabled: boolean) => void;
  setCopyOnSelect: (enabled: boolean) => void;
  setRightClickPaste: (enabled: boolean) => void;
  setAutoLockMinutes: (mins: number) => void;
  setTouchBarForced: (forced: boolean) => void;
  leaveMultiplayerRoom: () => void;
}

export const useTerminvoxStore = create<TerminvoxState>((set, get) => {
  let eventUnsubscribed = false;
  let syncInFlight: Promise<void> | null = null;
  let persistQueue: Promise<void> = Promise.resolve();
  let autoSyncTimer: ReturnType<typeof setTimeout> | null = null;
  let commandPersistTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingCommandHistoryMeta: Record<string, string> = {};
  let healthCheckTimer: ReturnType<typeof setTimeout> | null = null;
  let localChangeSeq = 0;
  let lastSyncedChangeSeq = 0;
  let autoStartDoneKey: string | null = null;
  let autoStartInFlight: Promise<{ started: number; failed: number }> | null = null;

  const canUseGatewayProtectedApi = (): boolean => {
    const st = get();
    return st.gatewayOnline && (!st.gatewayAuthRequired || Boolean(st.authUser || backend.getAuthToken()));
  };

  const clearAutoSyncTimer = () => {
    if (autoSyncTimer) {
      clearTimeout(autoSyncTimer);
      autoSyncTimer = null;
    }
  };

  const clearCommandPersistTimer = () => {
    if (commandPersistTimer) {
      clearTimeout(commandPersistTimer);
      commandPersistTimer = null;
    }
  };

  const scheduleAutoSync = (delayMs = 1500) => {
    clearAutoSyncTimer();
    autoSyncTimer = setTimeout(() => {
      autoSyncTimer = null;
      const st = get();
      if (st.authUser && st.masterKey && st.gatewayOnline) {
        void st.syncNow({ silent: true });
      }
    }, delayMs);
  };

  const ensureEventSubscription = () => {
    if (eventUnsubscribed) return;
    eventUnsubscribed = true;
    backend.onEvent((ev: TerminalServerEvent) => {
      if (ev.type === "data") {
        const st = get();
        if (st.lifecycle === "ready") {
          appendSessionBuffer(ev.sessionId, ev.data);
        }
        const nextCwd = extractCwdFromTerminalData(ev.data);
        const cur = st.sessions[ev.sessionId];
        const cwdChanged = Boolean(nextCwd && cur && cur.cwd !== nextCwd);
        let ownerTab: WorkspaceTab | undefined;
        let shouldMarkUnread = false;
        if (st.lifecycle === "ready" && (st.section !== "shell" || st.tabs.length > 1)) {
          ownerTab = st.tabs.find((t) => collectLeafPanes(t.root).some((p) => p.sessionId === ev.sessionId));
          shouldMarkUnread = Boolean(
            ownerTab &&
              (st.section !== "shell" || ownerTab.id !== st.activeTabId) &&
              !st.unreadTabIds.includes(ownerTab.id)
          );
        }
        if (cwdChanged || shouldMarkUnread) {
          set((s) => {
            const liveCur = s.sessions[ev.sessionId];
            const updateCwd = Boolean(nextCwd && liveCur && liveCur.cwd !== nextCwd);
            const liveAddUnread = Boolean(
              shouldMarkUnread &&
                ownerTab &&
                (s.section !== "shell" || ownerTab.id !== s.activeTabId) &&
                !s.unreadTabIds.includes(ownerTab.id)
            );
            if (!updateCwd && !liveAddUnread) return s;
            return {
              sessions:
                updateCwd && liveCur
                  ? { ...s.sessions, [ev.sessionId]: { ...liveCur, cwd: nextCwd as string } }
                  : s.sessions,
              unreadTabIds: liveAddUnread && ownerTab ? [...s.unreadTabIds, ownerTab.id] : s.unreadTabIds,
            };
          });
        }
        const subs = dataListeners.get(ev.sessionId);
        if (subs) {
          for (const cb of subs) {
            try {
              cb(ev.data);
            } catch {
              // Isolate listener failure
            }
          }
        }
      } else if (ev.type === "exit") {
        set((s) => {
          const cur = s.sessions[ev.sessionId];
          if (!cur) return s;
          const ownerTab = s.tabs.find((t) => collectLeafPanes(t.root).some((p) => p.sessionId === ev.sessionId));
          const shouldMarkUnread =
            s.lifecycle === "ready" &&
            ownerTab &&
            (s.section !== "shell" || ownerTab.id !== s.activeTabId) &&
            !s.unreadTabIds.includes(ownerTab.id);
          return {
            sessions: {
              ...s.sessions,
              [ev.sessionId]: { ...cur, status: "closed" },
            },
            unreadTabIds: shouldMarkUnread && ownerTab ? [...s.unreadTabIds, ownerTab.id] : s.unreadTabIds,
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
      } else if (ev.type === "sync-update") {
        const st = get();
        if (st.lifecycle === "ready" && st.authUser && st.masterKey && ev.revision > st.syncRevision) {
          scheduleAutoSync(250);
        }
      } else if (ev.type === "ws-status" && ev.status === "connected") {
        set({ gatewayOnline: true, gatewayError: null });
        const st = get();
        if (st.lifecycle === "ready") {
          void st.refreshTunnels();
          if (st.authUser && st.masterKey) {
            scheduleAutoSync(400);
          }
        }
      } else if (ev.type === "ws-status" && ev.status === "disconnected") {
        set({ gatewayOnline: false });
      } else if (ev.type === "auth-error") {
        backend.setAuthToken(null);
        set({
          authUser: null,
          authDevices: [],
          syncStatus: "Сессия отозвана или истекла — войдите снова в Настройках",
        });
      }
    });
  };

  const buildSshHostPayload = (
    host: HostConfig,
    trustOnFirstUse: boolean,
    overrides?: { password?: string; passphrase?: string }
  ): SshConnectRequest["host"] =>
    buildSshHostConnectPayload(get().snapshot, host, trustOnFirstUse, overrides);

  const placeSessionInWorkspace = (
    session: LiveSession,
    tabTitle: string,
    opts?: { inSplit?: "vertical" | "horizontal"; targetPaneId?: string; switchToShell?: boolean }
  ): { tabId: string; paneId: string } => {
    const paneId = opts?.targetPaneId || `pane_${randomUuid().slice(0, 8)}`;
    const switchToShell = opts?.switchToShell !== false;

    let resultingTabId = "";
    let replacedSessionId: string | undefined;
    set((s) => {
      const activeTab = s.tabs.find((t) => t.id === s.activeTabId) ?? s.tabs[0];

      // Replace existing leaf pane (used by reconnect / submitting credentials)
      if (opts?.targetPaneId) {
        const targetTab = s.tabs.find((t) => collectLeafPanes(t.root).some((p) => p.paneId === opts.targetPaneId));
        if (targetTab) {
          const prevLeaf = collectLeafPanes(targetTab.root).find((p) => p.paneId === opts.targetPaneId);
          replacedSessionId = prevLeaf?.sessionId;
          const updatedRoot = replaceLeafSession(targetTab.root, opts.targetPaneId, session.id);
          resultingTabId = targetTab.id;
          const nextSessions = { ...s.sessions, [session.id]: session };
          if (replacedSessionId && replacedSessionId !== session.id) {
            delete nextSessions[replacedSessionId];
          }
          const nextBroadcastIds =
            replacedSessionId && replacedSessionId !== session.id
              ? s.broadcastSessionIds.map((id) => (id === replacedSessionId ? session.id : id))
              : s.broadcastSessionIds;
          return {
            section: switchToShell ? "shell" : s.section,
            paletteOpen: false,
            tabs: s.tabs.map((t) => (t.id === targetTab.id ? { ...t, root: updatedRoot, activePaneId: paneId } : t)),
            sessions: nextSessions,
            broadcastSessionIds: nextBroadcastIds,
          };
        }
      }

      // Split explicitly requested inside current active tab
      if (opts?.inSplit && activeTab) {
        const nextRoot = appendTreeNode(activeTab.root, activeTab.activePaneId, opts.inSplit, {
          kind: "leaf",
          paneId,
          sessionId: session.id,
        });
        resultingTabId = activeTab.id;
        const tabSessionIds = new Set(collectLeafPanes(activeTab.root).map((p) => p.sessionId));
        const shouldBroadcast =
          s.broadcastEnabled &&
          s.broadcastSessionIds.some((id) => tabSessionIds.has(id)) &&
          !s.broadcastSessionIds.includes(session.id);
        return {
          section: switchToShell ? "shell" : s.section,
          paletteOpen: false,
          tabs: s.tabs.map((t) =>
            t.id === activeTab.id ? { ...t, title: `${t.title} + ${tabTitle}`, root: nextRoot, activePaneId: paneId } : t
          ),
          sessions: { ...s.sessions, [session.id]: session },
          broadcastSessionIds: shouldBroadcast ? [...s.broadcastSessionIds, session.id] : s.broadcastSessionIds,
        };
      }

      // Default: always open a clean single-pane tab
      const newTabId = `tab_${randomUuid().slice(0, 8)}`;
      resultingTabId = newTabId;
      const newTab: WorkspaceTab = {
        id: newTabId,
        title: tabTitle,
        root: { kind: "leaf", paneId, sessionId: session.id },
        activePaneId: paneId,
      };

      return {
        section: switchToShell ? "shell" : s.section,
        paletteOpen: false,
        activeTabId: newTabId,
        tabs: [...s.tabs, newTab],
        sessions: { ...s.sessions, [session.id]: session },
      };
    });
    if (replacedSessionId && replacedSessionId !== session.id) {
      clearSessionBuffer(replacedSessionId);
    }

    return { tabId: resultingTabId, paneId };
  };

  return {
    lifecycle: "booting",
    accountMode: (safeStorageGet(ACCOUNT_MODE_KEY) as AccountMode) || "unconfigured",
    authUser: null,
    authDevices: [],
    auditLogs: [],
    gatewayOnline: false,
    gatewayError: null,
    gatewayPlatform: "windows",
    gatewayAuthRequired: false,
    gatewayHostLocalDisabled: false,

    section: "hosts",
    paletteOpen: false,
    shortcutsOpen: false,
    hostModalOpen: false,
    hostModalInitialTab: "host",
    editingHostId: null,
    settingsOpen: false,
    settingsTab: "account",
    sftpInitialHostId: null,
    sftpTarget: null,

    hasEncryptedVaultOnDisk: false,
    masterKey: null,
    vaultSaltB64: null,
    snapshot: createEmptySnapshot(),
    commandHistory: loadSavedCommandHistory(),

    tabs: [],
    activeTabId: null,
    unreadTabIds: [],
    sessions: {},
    broadcastEnabled: false,
    broadcastSessionIds: [],

    activeTunnels: [],
    transfers: [],
    syncServerUrl: backend.getBaseUrl(),
    syncStatus: "Локальное хранилище",
    syncRevision: 0,
    voxAiConfig: loadSavedAiConfig(),

    terminalFontSize: Number.parseFloat(safeStorageGet(FONT_SIZE_KEY) || "13.5") || 13.5,
    cursorBlink: safeStorageGet(CURSOR_BLINK_KEY) !== "0",
    terminalSyntaxHighlight: safeStorageGet(SYNTAX_HIGHLIGHT_KEY) !== "0",
    copyOnSelect: safeStorageGet(COPY_ON_SELECT_KEY) === "1",
    rightClickPaste: safeStorageGet(RIGHT_CLICK_PASTE_KEY) !== "0",
    autoLockMinutes: parseAutoLockMinutes(),
    touchBarForced: false,
    activeMultiplayerRoomId: null,
    hostProbes: {},
    probingHosts: false,

    bootstrap: () => {
      if (bootstrapInFlight) return bootstrapInFlight;
      bootstrapInFlight = (async () => {
        const urlParams = new URLSearchParams(window.location.search);
        const roomParam = urlParams.get("room");
        if (roomParam) {
          set({ activeMultiplayerRoomId: roomParam, lifecycle: "ready" });
        }

        try {
          const health = await backend.health();
          set({
            gatewayOnline: health.ok,
            gatewayError: null,
            gatewayPlatform: health.platform,
            gatewayAuthRequired: Boolean(health.authRequired),
            gatewayHostLocalDisabled: Boolean(health.hostLocalDisabled),
          });
          try {
            ensureEventSubscription();
          } catch {
            // Transport event stream must never abort vault initialization (e.g. Mixed Content SecurityError)
          }

          let loggedUser: AuthUser | null = null;
          let devices: DeviceSessionInfo[] = [];
          if (backend.getAuthToken()) {
            try {
              const me = await backend.authMe();
              loggedUser = me.user;
              devices = me.devices;
              safeStorageSet(ACCOUNT_MODE_KEY, "cloud");
              set({
                authUser: loggedUser,
                authDevices: devices,
                accountMode: "cloud",
                syncRevision: loadSavedSyncRevision(loggedUser.id),
                syncStatus: `Подключён ${loggedUser.email}`,
              });
            } catch {
              backend.setAuthToken(null);
            }
          }

          const canCallProtected = !health.authRequired || Boolean(loggedUser);
          let stored: StoredVaultPayload | null = null;
          if (canCallProtected) {
            stored = await backend.loadEncryptedVault();
            if (!stored && !loggedUser) {
              stored = loadLocalFallbackEncryptedVault();
            }
          } else {
            stored = loadLocalFallbackEncryptedVault();
          }
          if (stored) {
            set({
              hasEncryptedVaultOnDisk: true,
              vaultSaltB64: stored.saltB64,
              lifecycle: roomParam ? "ready" : "locked",
              section: "hosts",
            });
          } else {
            const done = safeStorageGet(ONBOARDING_DONE_KEY) === "1";
            if (done) {
              let nextSnap = createEmptySnapshot();
              const plainRaw = safeStorageGet(PLAIN_VAULT_KEY);
              if (plainRaw) {
                try {
                  nextSnap = parseSafeJson(plainRaw, VaultSnapshotSchema);
                } catch {
                  // Corrupted or invalid local cache falls back to empty vault
                }
              }
              set({
                snapshot: nextSnap,
                commandHistory:
                  nextSnap.commandHistory && nextSnap.commandHistory.length > 0
                    ? nextSnap.commandHistory
                    : loadSavedCommandHistory(),
                accountMode: loggedUser ? "cloud" : "local",
                lifecycle: "ready",
                section: "hosts",
              });
            } else {
              set({
                lifecycle: roomParam ? "ready" : "onboarding",
                section: "hosts",
              });
            }
          }

          if (canCallProtected) {
            await get().refreshTunnels();
            await get().refreshAuditLogs();
          }
        } catch (err) {
          try {
            ensureEventSubscription();
          } catch {
            // Transport event stream must never abort offline fallback
          }
          const localEnc = loadLocalFallbackEncryptedVault();
          const done = safeStorageGet(ONBOARDING_DONE_KEY) === "1";
          const isMixedContent = isMixedContentBlocked(backend.getBaseUrl(), err);
          const msg = err instanceof Error ? err.message : "Шлюз недоступен";
          if (localEnc && !roomParam) {
            set({
              gatewayOnline: false,
              gatewayError: isMixedContent ? MIXED_CONTENT_STATUS : msg,
              hasEncryptedVaultOnDisk: true,
              vaultSaltB64: localEnc.saltB64,
              lifecycle: "locked",
              section: "hosts",
              ...(isMixedContent ? { syncStatus: MIXED_CONTENT_STATUS } : {}),
            });
            return;
          }
          let nextSnap = createEmptySnapshot();
          const plainRaw = safeStorageGet(PLAIN_VAULT_KEY);
          if (plainRaw) {
            try {
              nextSnap = parseSafeJson(plainRaw, VaultSnapshotSchema);
            } catch {
              // Ignore
            }
          }
          set({
            gatewayOnline: false,
            gatewayError: isMixedContent ? MIXED_CONTENT_STATUS : msg,
            snapshot: nextSnap,
            lifecycle: roomParam ? "ready" : done ? "ready" : "onboarding",
            section: "hosts",
            ...(isMixedContent ? { syncStatus: MIXED_CONTENT_STATUS } : {}),
          });
        }
      })();
      return bootstrapInFlight;
    },

    refreshGatewayHealth: async () => {
      try {
        const trimmed = get().syncServerUrl.trim();
        if (trimmed) {
          try {
            const normalized = normalizeGatewayUrl(trimmed);
            if (normalized !== backend.getBaseUrl()) {
              backend.setBaseUrl(normalized);
              safeStorageSet(GATEWAY_URL_KEY, normalized);
            }
          } catch {
            // Keep current backend URL if input is still incomplete
          }
        }
        const health = await backend.health();
        set({
          gatewayOnline: health.ok,
          gatewayError: null,
          gatewayPlatform: health.platform,
          gatewayAuthRequired: Boolean(health.authRequired),
          gatewayHostLocalDisabled: Boolean(health.hostLocalDisabled),
        });
      } catch (err) {
        const mixed = isMixedContentBlocked(backend.getBaseUrl(), err);
        const msg = err instanceof Error ? err.message : "Шлюз недоступен";
        set({
          gatewayOnline: false,
          gatewayError: mixed ? MIXED_CONTENT_STATUS : msg,
          ...(mixed ? { syncStatus: MIXED_CONTENT_STATUS } : {}),
        });
      }
    },

    setSection: (section) =>
      set((s) => ({
        section,
        unreadTabIds:
          section === "shell" && s.activeTabId
            ? s.unreadTabIds.filter((id) => id !== s.activeTabId)
            : s.unreadTabIds,
      })),
    setPaletteOpen: (paletteOpen) => set({ paletteOpen }),
    setShortcutsOpen: (shortcutsOpen) => set({ shortcutsOpen }),
    openHostModal: (hostId = null, initialTab = "host") =>
      set({ hostModalOpen: true, editingHostId: hostId, hostModalInitialTab: initialTab }),
    closeHostModal: () => set({ hostModalOpen: false, editingHostId: null, hostModalInitialTab: "host" }),
    openSettings: (tab = "account") => set({ settingsOpen: true, settingsTab: tab }),
    closeSettings: () => set({ settingsOpen: false }),

    openHostInSftp: async (hostId) => {
      set({ sftpInitialHostId: hostId, section: "sftp" });
    },
    clearSftpInitialHostId: () => set({ sftpInitialHostId: null }),

    openLocationInSftp: (sessionId) => {
      const sess = get().sessions[sessionId];
      if (!sess) return;
      const source = sess.kind === "local" ? "local" : sess.id;
      let targetPath: string;
      if (sess.kind === "local") {
        targetPath = sess.cwd && sess.cwd !== "~" ? sess.cwd : "";
      } else if (!sess.cwd || sess.cwd === "~") {
        targetPath = ".";
      } else if (sess.cwd.startsWith("~/")) {
        targetPath = `./${sess.cwd.slice(2)}`;
      } else {
        targetPath = sess.cwd;
      }
      set({
        sftpTarget: { source, path: targetPath, nonce: Date.now() },
        section: "sftp",
      });
    },

    openSftpDirInTerminal: (sessionId, remotePath) => {
      const st = get();
      const sess = st.sessions[sessionId];
      if (!sess) return;
      const ownerTab = st.tabs.find((t) => collectLeafPanes(t.root).some((p) => p.sessionId === sessionId));
      const ownerLeaf = ownerTab ? collectLeafPanes(ownerTab.root).find((p) => p.sessionId === sessionId) : undefined;
      set((s) => ({
        section: "shell",
        ...(ownerTab && ownerLeaf
          ? {
              activeTabId: ownerTab.id,
              tabs: s.tabs.map((t) => (t.id === ownerTab.id ? { ...t, activePaneId: ownerLeaf.paneId } : t)),
              unreadTabIds: s.unreadTabIds.filter((id) => id !== ownerTab.id),
            }
          : {}),
      }));
      if (sess.status === "connected" && remotePath) {
        const cleanPath = remotePath.replace(/[\x00-\x1f\x7f]/g, "");
        if (cleanPath && cleanPath !== ".") {
          backend.writeTerminal(sessionId, `cd '${cleanPath.replace(/'/g, "'\\''")}'\r`);
        }
      }
    },

    registerAccount: async (email, password, displayName) => {
      const targetUrl = get().syncServerUrl.trim();
      if (targetUrl) {
        const normalized = normalizeGatewayUrl(targetUrl);
        backend.setBaseUrl(normalized);
        safeStorageSet(GATEWAY_URL_KEY, normalized);
      }
      const res = await backend.authRegister({
        email,
        password,
        displayName,
        deviceName: `${get().gatewayPlatform} client`,
      });
      safeStorageSet(ACCOUNT_MODE_KEY, "cloud");
      set({
        authUser: res.user,
        accountMode: "cloud",
        gatewayOnline: true,
        gatewayError: null,
        syncRevision: loadSavedSyncRevision(res.user.id),
        syncStatus: `Аккаунт ${res.user.email} подключён`,
      });
      const stored = await backend.loadEncryptedVault();
      if (stored && get().masterKey) {
        try {
          const remoteSnap = decryptPayload<VaultSnapshot>(get().masterKey!, stored.blob, "terminvox-vault:v1");
          const merged = mergeVaultSnapshots(get().snapshot, remoteSnap);
          await get().persistSnapshot(merged, { skipAutoSync: true });
        } catch {
          // Different vault epoch on server; keep current or unlock separately
        }
      } else if (get().masterKey) {
        await get().persistSnapshot(get().snapshot, { skipAutoSync: true });
        deleteLocalFallbackEncryptedVault();
      }
      if (get().masterKey) {
        void get().syncNow({ silent: true });
      }
      await get().refreshTunnels();
      await get().refreshAuditLogs();
    },

    loginAccount: async (email, password) => {
      const targetUrl = get().syncServerUrl.trim();
      if (targetUrl) {
        const normalized = normalizeGatewayUrl(targetUrl);
        backend.setBaseUrl(normalized);
        safeStorageSet(GATEWAY_URL_KEY, normalized);
      }
      const res = await backend.authLogin({
        email,
        password,
        deviceName: `${get().gatewayPlatform} client`,
      });
      safeStorageSet(ACCOUNT_MODE_KEY, "cloud");
      set({
        authUser: res.user,
        accountMode: "cloud",
        gatewayOnline: true,
        gatewayError: null,
        syncRevision: loadSavedSyncRevision(res.user.id),
        syncStatus: `Вход выполнен: ${res.user.email}`,
      });
      const me = await backend.authMe().catch(() => null);
      if (me) set({ authDevices: me.devices });

      const stored = await backend.loadEncryptedVault();
      if (stored) {
        if (get().masterKey) {
          try {
            const remoteSnap = decryptPayload<VaultSnapshot>(get().masterKey!, stored.blob, "terminvox-vault:v1");
            const merged = mergeVaultSnapshots(get().snapshot, remoteSnap);
            await get().persistSnapshot(merged, { skipAutoSync: true });
            set({ hasEncryptedVaultOnDisk: true, vaultSaltB64: stored.saltB64 });
            void get().syncNow({ silent: true });
            return;
          } catch {
            // Account vault uses another master password -> lock cleanly for unlock
          }
        }
        zeroizeBytes(get().masterKey);
        clearCommandPersistTimer();
        clearAutoSyncTimer();
        set({
          hasEncryptedVaultOnDisk: true,
          vaultSaltB64: stored.saltB64,
          masterKey: null,
          snapshot: createEmptySnapshot(),
          commandHistory: [],
          lifecycle: "locked",
        });
      } else if (get().masterKey) {
        await get().persistSnapshot(get().snapshot, { skipAutoSync: true });
        deleteLocalFallbackEncryptedVault();
        void get().syncNow({ silent: true });
      }
      await get().refreshTunnels();
      await get().refreshAuditLogs();
    },

    chooseLocalMode: () => {
      if (backend.getAuthToken()) {
        void backend.authLogout().catch(() => {});
        backend.setAuthToken(null);
      }
      safeStorageSet(ACCOUNT_MODE_KEY, "local");
      set({
        accountMode: "local",
        authUser: null,
        authDevices: [],
        syncStatus: "Локальное хранилище (без облака)",
      });
    },

    completeOnboarding: async ({ masterPassword, importedHosts, importedTunnels }) => {
      let nextSnap = get().snapshot;
      if ((importedHosts && importedHosts.length > 0) || (importedTunnels && importedTunnels.length > 0)) {
        nextSnap = {
          ...nextSnap,
          hosts: [...(importedHosts ?? []), ...nextSnap.hosts],
          tunnels: [...(importedTunnels ?? []), ...nextSnap.tunnels],
        };
      }

      if (masterPassword && masterPassword.trim().length > 0) {
        const salt = generateSalt(16);
        const saltB64 = toBase64(salt);
        const key = await deriveMasterKeyAsync(masterPassword, salt, 16384);
        const blob = encryptPayload(key, nextSnap, "terminvox-vault:v1");
        const payload: StoredVaultPayload = { saltB64, blob, updatedAt: Date.now() };
        try {
          if (canUseGatewayProtectedApi()) {
            await backend.saveEncryptedVault(payload);
            deleteLocalFallbackEncryptedVault();
          } else {
            saveLocalFallbackEncryptedVault(payload);
          }
        } catch (err) {
          zeroizeBytes(key);
          throw err;
        }
        safeStorageRemove(PLAIN_VAULT_KEY);
        safeStorageSet(ONBOARDING_DONE_KEY, "1");
        set({
          masterKey: key,
          vaultSaltB64: saltB64,
          hasEncryptedVaultOnDisk: true,
          snapshot: nextSnap,
          lifecycle: "ready",
          section: "hosts",
        });
        if (get().authUser) {
          void get().syncNow({ silent: true });
        }
      } else {
        safeStorageSet(PLAIN_VAULT_KEY, JSON.stringify(nextSnap));
        safeStorageSet(ONBOARDING_DONE_KEY, "1");
        set({
          snapshot: nextSnap,
          lifecycle: "ready",
          section: "hosts",
        });
      }
    },

    logoutAccount: async () => {
      clearAutoSyncTimer();
      autoStartDoneKey = null;
      try {
        await backend.authLogout();
      } catch {
        backend.setAuthToken(null);
      }
      safeStorageSet(ACCOUNT_MODE_KEY, "local");
      set({
        authUser: null,
        authDevices: [],
        activeTunnels: [],
        auditLogs: [],
        accountMode: "local",
        syncStatus: "Выход выполнен (Локальный режим)",
      });
    },

    revokeAuthSession: async (sessionId) => {
      await backend.authRevokeSession(sessionId);
      const me = await backend.authMe().catch(() => null);
      if (me) {
        set({ authUser: me.user, authDevices: me.devices });
      }
      await get().refreshAuditLogs();
    },

    logoutOtherDevices: async () => {
      const res = await backend.authLogoutAll();
      const me = await backend.authMe().catch(() => null);
      if (me) {
        set({ authUser: me.user, authDevices: me.devices });
      }
      await get().refreshAuditLogs();
      return res.revoked;
    },

    refreshAuditLogs: async () => {
      if (get().gatewayAuthRequired && !get().authUser && !backend.getAuthToken()) return;
      try {
        const res = await backend.listAuditLogs();
        set({ auditLogs: res.logs });
      } catch {
        // Offline or unreachable
      }
    },

    unlockVault: async (password) => {
      let stored: StoredVaultPayload | null = null;
      if (canUseGatewayProtectedApi()) {
        stored = await backend.loadEncryptedVault().catch(() => null);
        if (!stored) stored = loadLocalFallbackEncryptedVault();
      } else {
        stored = loadLocalFallbackEncryptedVault();
      }
      if (!stored) throw new Error("Зашифрованный сейф не найден");
      const key = await deriveMasterKeyAsync(password, fromBase64(stored.saltB64), 16384);
      let snap: VaultSnapshot;
      try {
        snap = VaultSnapshotSchema.parse(decryptPayload<VaultSnapshot>(key, stored.blob, "terminvox-vault:v1"));
      } catch (err) {
        zeroizeBytes(key);
        throw err;
      }
      safeStorageSet(ONBOARDING_DONE_KEY, "1");
      set({
        masterKey: key,
        vaultSaltB64: stored.saltB64,
        snapshot: snap,
        commandHistory: snap.commandHistory ?? [],
        hasEncryptedVaultOnDisk: true,
        lifecycle: "ready",
      });
      if (get().authUser) {
        void get().syncNow({ silent: true });
      }
    },

    initializeVaultWithPassword: async (password) => {
      const prevKey = get().masterKey;
      const salt = generateSalt(16);
      const saltB64 = toBase64(salt);
      const key = await deriveMasterKeyAsync(password, salt, 16384);
      const snap = get().snapshot;
      const blob = encryptPayload(key, snap, "terminvox-vault:v1");
      const payload: StoredVaultPayload = { saltB64, blob, updatedAt: Date.now() };
      try {
        if (canUseGatewayProtectedApi()) {
          await backend.saveEncryptedVault(payload);
          deleteLocalFallbackEncryptedVault();
        } else {
          saveLocalFallbackEncryptedVault(payload);
        }
      } catch (err) {
        zeroizeBytes(key);
        throw err;
      }
      zeroizeBytes(prevKey);
      safeStorageRemove(PLAIN_VAULT_KEY);
      safeStorageSet(ONBOARDING_DONE_KEY, "1");
      set({
        masterKey: key,
        vaultSaltB64: saltB64,
        hasEncryptedVaultOnDisk: true,
        lifecycle: "ready",
      });
      if (get().authUser) {
        void get().syncNow({ silent: true });
      }
    },

    lockVault: () => {
      clearAutoSyncTimer();
      clearCommandPersistTimer();
      pendingCommandHistoryMeta = {};
      autoStartDoneKey = null;
      const key = get().masterKey;
      if (!key) return;
      zeroizeBytes(key);
      for (const sid of Object.keys(get().sessions)) {
        clearSessionBuffer(sid);
      }
      set((s) => {
        const sanitizedSessions: Record<string, LiveSession> = {};
        for (const [sid, sess] of Object.entries(s.sessions)) {
          sanitizedSessions[sid] = {
            ...sess,
            hostConfig: sess.hostConfig ? { ...sess.hostConfig, password: undefined } : undefined,
            pendingAuthHost: undefined,
            pendingMitmCheck: undefined,
          };
        }
        return {
          masterKey: null,
          snapshot: createEmptySnapshot(),
          commandHistory: [],
          voxAiConfig: { ...s.voxAiConfig, apiKey: "" },
          sessions: sanitizedSessions,
          lifecycle: "locked",
          paletteOpen: false,
          settingsOpen: false,
          hostModalOpen: false,
          shortcutsOpen: false,
        };
      });
    },

    resetLocalVault: async () => {
      clearAutoSyncTimer();
      clearCommandPersistTimer();
      pendingCommandHistoryMeta = {};
      autoStartDoneKey = null;
      if (healthCheckTimer) {
        clearTimeout(healthCheckTimer);
        healthCheckTimer = null;
      }
      bootstrapInFlight = null;
      zeroizeBytes(get().masterKey);
      const activeIds = Object.keys(get().sessions);
      const activeTunnelIds = get().activeTunnels.map((t) => t.ruleId);
      for (const sid of activeIds) {
        clearSessionBuffer(sid);
        await backend.closeSession(sid).catch(() => {});
      }
      for (const tid of activeTunnelIds) {
        await backend.stopTunnel(tid).catch(() => {});
      }
      deleteLocalFallbackEncryptedVault();
      if (canUseGatewayProtectedApi()) {
        try {
          await backend.deleteEncryptedVault();
        } catch {
          // Ignore if gateway offline
        }
      }
      try {
        await backend.authLogout();
      } catch {
        backend.setAuthToken(null);
      }
      safeStorageRemove(ONBOARDING_DONE_KEY);
      safeStorageRemove(PLAIN_VAULT_KEY);
      safeStorageRemove(CMD_HISTORY_KEY);
      safeStorageRemove(VOXAI_STORAGE_KEY);
      safeStorageSet(ACCOUNT_MODE_KEY, "unconfigured");
      set({
        lifecycle: "onboarding",
        accountMode: "unconfigured",
        authUser: null,
        authDevices: [],
        hasEncryptedVaultOnDisk: false,
        masterKey: null,
        vaultSaltB64: null,
        snapshot: createEmptySnapshot(),
        commandHistory: [],
        voxAiConfig: {
          provider: "ollama",
          apiKey: "",
          endpoint: "http://127.0.0.1:11434",
          model: DEFAULT_VOXAI_MODELS.ollama,
        },
        tabs: [],
        activeTabId: null,
        sessions: {},
        activeTunnels: [],
        broadcastEnabled: false,
        broadcastSessionIds: [],
        section: "hosts",
        settingsOpen: false,
        hostModalOpen: false,
        shortcutsOpen: false,
      });
    },

    persistSnapshot: async (next, opts) => {
      if (get().lifecycle !== "ready") return;
      set({ snapshot: next });
      const runSave = persistQueue
        .catch(() => {})
        .then(async () => {
          const { masterKey, vaultSaltB64, authUser, gatewayOnline, hasEncryptedVaultOnDisk, lifecycle } = get();
          if (lifecycle !== "ready") return;
          if (masterKey && vaultSaltB64) {
            const blob = encryptPayload(masterKey, next, "terminvox-vault:v1");
            const payload: StoredVaultPayload = { saltB64: vaultSaltB64, blob, updatedAt: Date.now() };
            if (canUseGatewayProtectedApi()) {
              await backend.saveEncryptedVault(payload);
              deleteLocalFallbackEncryptedVault();
            } else {
              saveLocalFallbackEncryptedVault(payload);
            }
          } else if (!hasEncryptedVaultOnDisk) {
            safeStorageSet(PLAIN_VAULT_KEY, JSON.stringify(next));
          }
          if (!opts?.skipAutoSync) {
            localChangeSeq += 1;
            if (authUser && masterKey && gatewayOnline) {
              scheduleAutoSync(1500);
            }
          }
        });
      persistQueue = runSave;
      await runSave;
    },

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
        const results = await backend.probeHosts(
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
        await backend.stopTunnel(ruleId).catch(() => {});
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
      pendingCommandHistoryMeta[cmd] = tickHlc(
        pendingCommandHistoryMeta[cmd] ?? prevMeta[cmd] ?? `${now}:0:desktop`,
        now,
        "desktop"
      );
      set({ commandHistory: next });
      clearCommandPersistTimer();
      commandPersistTimer = setTimeout(() => {
        commandPersistTimer = null;
        const cur = get();
        if (cur.lifecycle === "ready") {
          const baseMeta = cur.snapshot.commandHistoryMeta ?? {};
          const nextMeta: Record<string, string> = {};
          for (const c of cur.commandHistory) {
            const hlc = pendingCommandHistoryMeta[c] ?? baseMeta[c];
            if (hlc) nextMeta[c] = hlc;
          }
          pendingCommandHistoryMeta = {};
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
      clearCommandPersistTimer();
      pendingCommandHistoryMeta = {};
      safeStorageRemove(CMD_HISTORY_KEY);
      const nextSnap = { ...get().snapshot, commandHistory: [], commandHistoryMeta: {} };
      set({ commandHistory: [], snapshot: nextSnap });
      void get().persistSnapshot(nextSnap).catch(() => {});
    },

    openLocalShell: async (shell = "auto", opts) => {
      const sessionId = `sess_${randomUuid().slice(0, 8)}`;
      const defaultThemeId = get().snapshot.defaultThemeId;
      const title = shell === "auto" ? "Local Shell" : `Local (${shell})`;

      const newSession: LiveSession = {
        id: sessionId,
        title,
        kind: "local",
        shellProfile: shell,
        environment: "local",
        themeId: defaultThemeId,
        status: "connecting",
        rttMs: 0,
        cwd: "",
        routeLabel: "Локальный хост (PTY / Shell)",
      };

      placeSessionInWorkspace(newSession, title, {
        inSplit: opts?.inSplit,
        targetPaneId: opts?.targetPaneId,
      });

      try {
        const info = await backend.openLocalShell({ sessionId, shell });
        if (!get().sessions[sessionId]) {
          void backend.closeSession(sessionId).catch(() => {});
          clearSessionBuffer(sessionId);
          return sessionId;
        }
        if ((sessionBuffers.get(sessionId)?.totalLen ?? 0) === 0 && info.initialBuffer) {
          emitBufferedChunkToListeners(sessionId, info.initialBuffer);
        }
        set((s) => {
          const cur = s.sessions[sessionId];
          if (!cur) return s;
          return {
            sessions: {
              ...s.sessions,
              [sessionId]: {
                ...cur,
                status: "connected",
                cwd: info.cwd || cur.cwd,
                osHint: info.osHint,
              },
            },
          };
        });
      } catch (err) {
        set((s) => {
          const cur = s.sessions[sessionId];
          if (!cur) return s;
          return {
            sessions: {
              ...s.sessions,
              [sessionId]: {
                ...cur,
                status: "error",
                errorMessage: err instanceof Error ? err.message : String(err),
              },
            },
          };
        });
      }
      return sessionId;
    },

    openHostSession: async (host, opts) => {
      const snap = get().snapshot;
      const groupsMap = new Map(snap.groups.map((g) => [g.id, g]));
      const idsMap = new Map(snap.identities.map((i) => [i.id, i]));
      const keysMap = new Map(snap.keys.map((k) => [k.id, k]));
      const eff = resolveEffectiveHostConfig(host, groupsMap, idsMap, keysMap, snap.defaultThemeId);

      const sessionId = `sess_${randomUuid().slice(0, 8)}`;
      const hostsById = new Map(snap.hosts.map((h) => [h.id, h]));
      const jumpLabels: string[] = [];
      const visitedRoute = new Set<string>([host.id]);
      let curJumpId = eff.jumpHostId;
      while (curJumpId && jumpLabels.length < MAX_JUMP_HOPS && !visitedRoute.has(curJumpId)) {
        const jHost = hostsById.get(curJumpId);
        if (!jHost || jHost.deleted) break;
        visitedRoute.add(curJumpId);
        jumpLabels.push(jHost.label);
        const jEff = resolveEffectiveHostConfig(jHost, groupsMap, idsMap, keysMap, snap.defaultThemeId);
        curJumpId = jEff.jumpHostId;
      }

      const effectivePassword = opts?.oneTimePassword ?? eff.password;
      const effectivePassphrase = opts?.oneTimePassphrase ?? eff.passphrase;
      const hasAnyAuth = Boolean(effectivePassword || eff.privateKeyPem);

      const sessionTitle = `${eff.username}@${host.label}`;
      // Never retain plaintext password inside in-memory LiveSession records (keeps lockVault clean)
      const sanitizedHostMeta: HostConfig = { ...host, password: undefined };
      const newSession: LiveSession = {
        id: sessionId,
        title: sessionTitle,
        hostId: host.id,
        hostConfig: sanitizedHostMeta,
        kind: "ssh",
        environment: host.environment,
        themeId: eff.themeId,
        status: hasAnyAuth ? "connecting" : "awaiting-credentials",
        cwd: "~",
        routeLabel:
          jumpLabels.length > 0
            ? `Локальный ПК -> ${jumpLabels.reverse().join(" -> ")} -> ${host.address}:${host.port}`
            : `${host.address}:${host.port}`,
        pendingAuthHost: hasAnyAuth ? undefined : sanitizedHostMeta,
      };

      placeSessionInWorkspace(newSession, host.label, {
        inSplit: opts?.inSplit,
        targetPaneId: opts?.targetPaneId,
        switchToShell: opts?.switchToShell,
      });

      if (!hasAnyAuth) {
        return sessionId;
      }

      try {
        const known = snap.knownHosts.find((k) => !k.deleted && k.host === host.address && k.port === host.port);
        const trustOnFirstUse = opts?.trustCurrentKey ?? !known;
        const sshHost = buildSshHostPayload(host, trustOnFirstUse, {
          password: effectivePassword,
          passphrase: effectivePassphrase,
        });
        const info = await backend.openSsh({ sessionId, host: sshHost, cols: 120, rows: 34 });
        if (!get().sessions[sessionId] || get().lifecycle !== "ready") {
          void backend.closeSession(sessionId).catch(() => {});
          clearSessionBuffer(sessionId);
          return sessionId;
        }
        if (getSessionBuffer(sessionId).length === 0 && info.initialBuffer) {
          emitBufferedChunkToListeners(sessionId, info.initialBuffer);
        }

        if (info.fingerprintSha256 && (!known || opts?.trustCurrentKey)) {
          const now = Date.now();
          const nextKnown: KnownHostRecord = {
            id: known?.id ?? `kh_${randomUuid().slice(0, 8)}`,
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
          const freshSnap = get().snapshot;
          const filtered = freshSnap.knownHosts.filter((k) => k.id !== nextKnown.id);
          await get().persistSnapshot({ ...freshSnap, knownHosts: [nextKnown, ...filtered] });
        }

        // Update lastConnectedAt on saved hosts
        const currentSnap = get().snapshot;
        if (currentSnap.hosts.some((h) => h.id === host.id)) {
          const connectedNow = Date.now();
          const updatedHosts = currentSnap.hosts.map((h) =>
            h.id === host.id
              ? {
                  ...h,
                  lastConnectedAt: connectedNow,
                  updatedAt: connectedNow,
                  hlc: tickHlc(h.hlc, connectedNow, "desktop"),
                }
              : h
          );
          void get().persistSnapshot({ ...currentSnap, hosts: updatedHosts }).catch(() => {});
        }

        void backend.appendAuditLog("ssh.connect", `${eff.username}@${host.address}:${host.port}`).catch(() => {});

        set((s) => {
          const cur = s.sessions[sessionId];
          if (!cur) return s;
          return {
            sessions: {
              ...s.sessions,
              [sessionId]: {
                ...cur,
                status: "connected",
                rttMs: info.rttMs,
                cwd: info.cwd ?? cur.cwd,
                osHint: info.osHint,
                fingerprintSha256: info.fingerprintSha256,
              },
            },
          };
        });

        // Auto-execute startup snippet once connected when all params have defaults or none
        if (eff.startupSnippetId) {
          const startupSnip = get().snapshot.snippets.find(
            (sn) => !sn.deleted && sn.id === eff.startupSnippetId
          );
          if (startupSnip) {
            const reqParams = extractSnippetParams(startupSnip.script);
            const allResolved = reqParams.every((p) => Boolean(p.defaultValue));
            if (allResolved) {
              const rendered = renderSnippet(startupSnip.script, {}, { ...host, username: eff.username }).trimEnd();
              if (rendered) {
                setTimeout(() => {
                  const cur = get().sessions[sessionId];
                  if (cur && cur.status === "connected") {
                    backend.writeTerminal(sessionId, `${rendered}\r`);
                  }
                }, 120);
              }
            }
          }
        }
      } catch (err) {
        const e = err as Error & { code?: string; fingerprintSha256?: string };
        const isMitm = e.code === "HOST_KEY_MISMATCH" || e.code === "HOST_KEY_UNKNOWN";
        set((s) => {
          const cur = s.sessions[sessionId];
          if (!cur) return s;
          return {
            sessions: {
              ...s.sessions,
              [sessionId]: {
                ...cur,
                status: "error",
                errorMessage: e.message,
                pendingMitmCheck:
                  isMitm && e.fingerprintSha256
                    ? {
                        host: sanitizedHostMeta,
                        fingerprintSha256: e.fingerprintSha256,
                        isMismatch: e.code === "HOST_KEY_MISMATCH",
                      }
                    : undefined,
              },
            },
          };
        });
      }
      return sessionId;
    },

    openQuickConnect: async (input) => {
      const parsed = parseQuickConnect(input);
      if (!parsed) return;
      set({ paletteOpen: false });
      if (parsed.protocol === "local") {
        const rawProfile = parsed.address.trim().toLowerCase();
        const shellProfile: "auto" | "pwsh" | "cmd" | "wsl" | "bash" | "zsh" =
          rawProfile === "powershell" || rawProfile === "pwsh"
            ? "pwsh"
            : rawProfile === "cmd" || rawProfile === "wsl" || rawProfile === "bash" || rawProfile === "zsh"
              ? rawProfile
              : "auto";
        await get().openLocalShell(shellProfile);
        return;
      }
      const draft: HostConfig = {
        id: `quick_${Date.now()}`,
        vaultId: get().snapshot.vaults[0]?.id ?? "vault_personal",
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

    reconnectSession: async (paneId) => {
      const { tabs, sessions, snapshot } = get();
      const tab = tabs.find((t) => collectLeafPanes(t.root).some((l) => l.paneId === paneId));
      const leaf = tab ? collectLeafPanes(tab.root).find((l) => l.paneId === paneId) : undefined;
      const oldSession = leaf ? sessions[leaf.sessionId] : undefined;
      if (!oldSession) return;

      await backend.closeSession(oldSession.id).catch(() => {});
      clearSessionBuffer(oldSession.id);
      if (oldSession.kind === "local") {
        await get().openLocalShell(oldSession.shellProfile ?? "auto", { targetPaneId: paneId });
      } else {
        const liveHost =
          (oldSession.hostId ? snapshot.hosts.find((h) => h.id === oldSession.hostId && !h.deleted) : undefined) ??
          oldSession.hostConfig;
        if (liveHost) {
          await get().openHostSession(liveHost, { targetPaneId: paneId });
        }
      }
    },

    submitPendingCredentials: async (paneId, creds) => {
      const { tabs, sessions, snapshot } = get();
      const tab = tabs.find((t) => collectLeafPanes(t.root).some((l) => l.paneId === paneId));
      const leaf = tab ? collectLeafPanes(tab.root).find((l) => l.paneId === paneId) : undefined;
      const oldSession = leaf ? sessions[leaf.sessionId] : undefined;
      const baseHost =
        (oldSession?.hostId ? snapshot.hosts.find((h) => h.id === oldSession.hostId && !h.deleted) : undefined) ??
        oldSession?.pendingAuthHost ??
        oldSession?.hostConfig;
      if (!baseHost) return;

      const effectiveKeyId = creds.keyId || baseHost.keyId;
      const selectedKey = effectiveKeyId
        ? snapshot.keys.find((k) => !k.deleted && k.id === effectiveKeyId)
        : undefined;

      if (selectedKey) {
        let targetHost: HostConfig = { ...baseHost, keyId: selectedKey.id };
        if (creds.saveToHost && snapshot.hosts.some((h) => h.id === baseHost.id)) {
          targetHost = await get().upsertHost(targetHost);
        }
        await get().openHostSession(targetHost, {
          targetPaneId: paneId,
          oneTimePassphrase: creds.password || undefined,
        });
        return;
      }

      let targetHost: HostConfig = {
        ...baseHost,
        password: creds.password ?? baseHost.password,
      };
      if (creds.saveToHost && snapshot.hosts.some((h) => h.id === baseHost.id)) {
        targetHost = await get().upsertHost(targetHost);
      }
      await get().openHostSession(targetHost, {
        targetPaneId: paneId,
        oneTimePassword: creds.password,
      });
    },

    launchWorkspacePreset: async (preset) => {
      const hostsMap = new Map(get().snapshot.hosts.map((h) => [h.id, h]));
      const targets = preset.hostIds.map((id) => hostsMap.get(id)).filter((h): h is HostConfig => Boolean(h && !h.deleted));
      if (targets.length === 0) return;

      await get().openHostSession(targets[0]);
      for (let i = 1; i < targets.length; i++) {
        await get().openHostSession(targets[i], {
          inSplit: preset.layout === "split-h" ? "horizontal" : "vertical",
        });
      }
    },

    setActiveTab: (activeTabId) =>
      set((s) => ({
        activeTabId,
        section: "shell",
        unreadTabIds: s.unreadTabIds.filter((id) => id !== activeTabId),
      })),

    renameTab: (tabId, title) => {
      const clean = title.trim().slice(0, 64);
      if (!clean) return;
      set((s) => ({
        tabs: s.tabs.map((t) => (t.id === tabId ? { ...t, title: clean } : t)),
      }));
    },

    duplicateSession: async (sessionId) => {
      const { sessions, snapshot } = get();
      const sess = sessions[sessionId];
      if (!sess) return;
      if (sess.kind === "local") {
        await get().openLocalShell(sess.shellProfile ?? "auto");
        return;
      }
      const liveHost =
        (sess.hostId ? snapshot.hosts.find((h) => h.id === sess.hostId && !h.deleted) : undefined) ??
        sess.hostConfig;
      if (liveHost) {
        await get().openHostSession(liveHost);
      }
    },

    closeTab: async (tabId) => {
      const tab = get().tabs.find((t) => t.id === tabId);
      if (!tab) return;
      const leaves = collectLeafPanes(tab.root);
      const closedIds = new Set(leaves.map((l) => l.sessionId));
      for (const leaf of leaves) {
        clearSessionBuffer(leaf.sessionId);
      }
      // Optimistically remove tab and sessions so slow/offline gateways never block UI
      set((s) => {
        const nextTabs = s.tabs.filter((t) => t.id !== tabId);
        const nextSessions = { ...s.sessions };
        for (const leaf of leaves) {
          delete nextSessions[leaf.sessionId];
        }
        const nextActiveId =
          s.activeTabId === tabId ? (nextTabs[nextTabs.length - 1]?.id ?? null) : s.activeTabId;
        const nextBroadcastIds = s.broadcastSessionIds.filter((id) => !closedIds.has(id));
        return {
          tabs: nextTabs,
          activeTabId: nextActiveId,
          unreadTabIds: s.unreadTabIds.filter((id) => id !== tabId),
          sessions: nextSessions,
          broadcastSessionIds: nextBroadcastIds,
          broadcastEnabled: nextBroadcastIds.length > 0 ? s.broadcastEnabled : false,
        };
      });
      await Promise.allSettled(leaves.map((leaf) => backend.closeSession(leaf.sessionId).catch(() => {})));
    },

    splitPane: async (paneId, dir) => {
      const st = get();
      const targetTab = st.tabs.find((t) => collectLeafPanes(t.root).some((p) => p.paneId === paneId));
      const targetLeaf = targetTab
        ? collectLeafPanes(targetTab.root).find((p) => p.paneId === paneId)
        : undefined;
      const oldSession = targetLeaf ? st.sessions[targetLeaf.sessionId] : undefined;
      if (targetTab) {
        set((s) => ({
          tabs: s.tabs.map((t) => (t.id === targetTab.id ? { ...t, activePaneId: paneId } : t)),
        }));
      }
      if (oldSession?.kind === "ssh") {
        const liveHost =
          (oldSession.hostId
            ? st.snapshot.hosts.find((h) => h.id === oldSession.hostId && !h.deleted)
            : undefined) ?? oldSession.hostConfig;
        if (liveHost) {
          await get().openHostSession(liveHost, { inSplit: dir });
          return;
        }
      }
      await get().openLocalShell(oldSession?.shellProfile ?? "auto", { inSplit: dir });
    },

    closePane: async (paneId) => {
      const initialTab = get().tabs.find((t) => collectLeafPanes(t.root).some((p) => p.paneId === paneId));
      if (!initialTab) return;

      const target = collectLeafPanes(initialTab.root).find((p) => p.paneId === paneId);
      if (target) {
        clearSessionBuffer(target.sessionId);
      }

      // Optimistically update pane tree before waiting on gateway close
      set((s) => {
        const curTab = s.tabs.find((t) => collectLeafPanes(t.root).some((p) => p.paneId === paneId));
        if (!curTab) return s;
        const nextRoot = removeTreePane(curTab.root, paneId);
        const nextSessions = { ...s.sessions };
        if (target) delete nextSessions[target.sessionId];
        const nextBroadcastIds = target
          ? s.broadcastSessionIds.filter((id) => id !== target.sessionId)
          : s.broadcastSessionIds;

        if (!nextRoot) {
          const nextTabs = s.tabs.filter((t) => t.id !== curTab.id);
          return {
            tabs: nextTabs,
            activeTabId:
              s.activeTabId === curTab.id ? (nextTabs[nextTabs.length - 1]?.id ?? null) : s.activeTabId,
            unreadTabIds: s.unreadTabIds.filter((id) => id !== curTab.id),
            sessions: nextSessions,
            broadcastSessionIds: nextBroadcastIds,
            broadcastEnabled: nextBroadcastIds.length > 0 ? s.broadcastEnabled : false,
          };
        }

        const remaining = collectLeafPanes(nextRoot);
        return {
          tabs: s.tabs.map((t) =>
            t.id === curTab.id
              ? {
                  ...t,
                  root: nextRoot,
                  activePaneId: remaining.some((p) => p.paneId === t.activePaneId)
                    ? t.activePaneId
                    : remaining[0].paneId,
                }
              : t
          ),
          sessions: nextSessions,
          broadcastSessionIds: nextBroadcastIds,
          broadcastEnabled: nextBroadcastIds.length > 0 ? s.broadcastEnabled : false,
        };
      });
      if (target) {
        await backend.closeSession(target.sessionId).catch(() => {});
      }
    },

    setActivePane: (paneId) =>
      set((s) => {
        let changed = false;
        const nextTabs = s.tabs.map((t) => {
          if (t.activePaneId === paneId) return t;
          if (!collectLeafPanes(t.root).some((p) => p.paneId === paneId)) return t;
          changed = true;
          return { ...t, activePaneId: paneId };
        });
        return changed ? { tabs: nextTabs } : s;
      }),

    updateSplitRatio: (tabId, splitId, ratio) =>
      set((s) => ({
        tabs: s.tabs.map((t) => (t.id === tabId ? { ...t, root: updateSplitNodeRatio(t.root, splitId, ratio) } : t)),
      })),

    toggleBroadcast: () =>
      set((s) => {
        const activeTab = s.tabs.find((t) => t.id === s.activeTabId);
        const targetIds = activeTab ? collectLeafPanes(activeTab.root).map((p) => p.sessionId) : [];
        return {
          broadcastEnabled: !s.broadcastEnabled,
          broadcastSessionIds: !s.broadcastEnabled ? targetIds : [],
        };
      }),

    setBroadcastSessionIncluded: (sessionId, included) =>
      set((s) => {
        const nextIds = included
          ? s.broadcastSessionIds.includes(sessionId)
            ? s.broadcastSessionIds
            : [...s.broadcastSessionIds, sessionId]
          : s.broadcastSessionIds.filter((id) => id !== sessionId);
        return {
          broadcastSessionIds: nextIds,
          broadcastEnabled: nextIds.length > 0 ? s.broadcastEnabled : false,
        };
      }),

    stopBroadcast: () => set({ broadcastEnabled: false, broadcastSessionIds: [] }),

    sendTerminalInput: (sessionId, data) => {
      const { broadcastEnabled, broadcastSessionIds } = get();
      if (broadcastEnabled && broadcastSessionIds.length > 0 && broadcastSessionIds.includes(sessionId)) {
        for (const id of broadcastSessionIds) {
          backend.writeTerminal(id, data);
        }
      } else {
        backend.writeTerminal(sessionId, data);
      }
    },

    setSessionTheme: (sessionId, themeId) => {
      set((s) => {
        const cur = s.sessions[sessionId];
        if (!cur) return s;
        return {
          sessions: { ...s.sessions, [sessionId]: { ...cur, themeId } },
        };
      });
    },

    startTunnel: async (rule) => {
      const snap = get().snapshot;
      const host = snap.hosts.find((h) => h.id === rule.hostId && !h.deleted);
      if (!host) throw new Error("Целевой хост для туннеля не найден");
      const known = snap.knownHosts.find((k) => !k.deleted && k.host === host.address && k.port === host.port);
      await backend.startTunnel(rule, buildSshHostPayload(host, !known));
      await get().refreshTunnels();
    },

    stopTunnel: async (ruleId) => {
      await backend.stopTunnel(ruleId);
      await get().refreshTunnels();
    },

    restartTunnel: async (rule) => {
      await backend.stopTunnel(rule.id).catch(() => {});
      await get().startTunnel(rule);
    },

    toggleTunnel: async (rule) => {
      const active = get().activeTunnels.find((t) => t.ruleId === rule.id);
      if (active) {
        await get().stopTunnel(rule.id);
      } else {
        await get().startTunnel(rule);
      }
    },

    refreshTunnels: async () => {
      if (get().gatewayAuthRequired && !get().authUser && !backend.getAuthToken()) return;
      try {
        const list = await backend.listTunnels();
        set({ activeTunnels: list });
      } catch {
        // Ignore if gateway offline
      }
    },

    startAutoStartTunnels: () => {
      if (autoStartInFlight) return autoStartInFlight;
      const run = (async () => {
        const st = get();
        if (st.lifecycle !== "ready" || !canUseGatewayProtectedApi()) {
          return { started: 0, failed: 0 };
        }
        const runKey = `${st.authUser?.id ?? "local"}:${st.snapshot.vaults[0]?.id ?? "vault"}`;
        if (autoStartDoneKey === runKey) {
          return { started: 0, failed: 0 };
        }
        autoStartDoneKey = runKey;
        await get().refreshTunnels();
        const latest = get();
        const activeIds = new Set(latest.activeTunnels.map((t) => t.ruleId));
        const liveHostIds = new Set(latest.snapshot.hosts.filter((h) => !h.deleted).map((h) => h.id));
        const eligible = latest.snapshot.tunnels.filter(
          (r) => !r.deleted && r.autoStart && !activeIds.has(r.id) && liveHostIds.has(r.hostId)
        );
        if (eligible.length === 0) {
          return { started: 0, failed: 0 };
        }
        const results = await Promise.allSettled(eligible.map((r) => get().startTunnel(r)));
        let started = 0;
        let failed = 0;
        for (const r of results) {
          if (r.status === "fulfilled") started += 1;
          else failed += 1;
        }
        return { started, failed };
      })();
      autoStartInFlight = run;
      void run.finally(() => {
        if (autoStartInFlight === run) autoStartInFlight = null;
      });
      return run;
    },

    setSyncServerUrl: (url) => {
      set({ syncServerUrl: url });
      const trimmed = url.trim();
      if (!trimmed) return;
      try {
        const prevOrigin = new URL(backend.getBaseUrl()).origin;
        const normalized = normalizeGatewayUrl(trimmed);
        const nextOrigin = new URL(normalized).origin;
        backend.setBaseUrl(normalized);
        safeStorageSet(GATEWAY_URL_KEY, normalized);
        if (prevOrigin !== nextOrigin) {
          set({ gatewayAuthRequired: false, gatewayHostLocalDisabled: false });
        }
        if (healthCheckTimer) clearTimeout(healthCheckTimer);
        healthCheckTimer = setTimeout(() => {
          healthCheckTimer = null;
          void get().refreshGatewayHealth();
        }, 400);
      } catch {
        // User is still typing an incomplete URL
      }
    },

    syncNow: async (opts) => {
      if (syncInFlight) return syncInFlight;
      const st = get();
      const targetUrl = st.syncServerUrl.trim();
      if (isMixedContentBlocked(targetUrl)) {
        if (!opts?.silent) {
          set({
            gatewayOnline: false,
            syncStatus: MIXED_CONTENT_STATUS,
          });
        }
        return;
      }

      if (!st.authUser) {
        if (!opts?.silent) {
          set({ syncStatus: "Войдите в аккаунт VoxSync для облачной синхронизации." });
        }
        return;
      }

      if (!st.gatewayOnline) {
        if (opts?.silent) return;
        await get().refreshGatewayHealth();
        if (!get().gatewayOnline) {
          set({
            syncStatus: `Сервер ${targetUrl || backend.getBaseUrl()} недоступен. Проверьте URL, порт и HTTPS/CORS.`,
          });
          return;
        }
      }

      if (!get().masterKey) {
        if (!opts?.silent) {
          set({ syncStatus: "Задайте мастер-пароль (Безопасность) для автосинхронизации E2EE" });
        }
        return;
      }

      const run = (async () => {
        try {
          const current = get();
          const currentKey = current.masterKey;
          if (!currentKey || !current.authUser || current.lifecycle !== "ready") return;
          const startChangeSeq = localChangeSeq;
          const vaultId = current.snapshot.vaults[0]?.id || "vault_personal";
          const sinceRev = current.syncRevision;

          const pulled = await backend.syncPull(vaultId, sinceRev);
          if (get().lifecycle !== "ready" || get().masterKey !== currentKey) return;

          let merged = get().snapshot;
          if (Object.keys(pendingCommandHistoryMeta).length > 0) {
            const curHistory = get().commandHistory;
            const baseMeta = merged.commandHistoryMeta ?? {};
            const nextMeta: Record<string, string> = {};
            for (const c of curHistory) {
              const hlc = pendingCommandHistoryMeta[c] ?? baseMeta[c];
              if (hlc) nextMeta[c] = hlc;
            }
            merged = { ...merged, commandHistory: curHistory, commandHistoryMeta: nextMeta };
          }
          let pulledAny = false;
          let latestRemoteSnap: VaultSnapshot | null = null;
          const nowMs = Date.now();
          for (const env of pulled.envelopes) {
            try {
              let decrypted: VaultSnapshot;
              try {
                decrypted = decryptPayload<VaultSnapshot>(
                  currentKey,
                  env.blob,
                  `${vaultId}:${env.recordId}:v2`
                );
              } catch {
                decrypted = decryptPayload<VaultSnapshot>(
                  currentKey,
                  env.blob,
                  `${vaultId}:${env.recordId}:${env.revision}`
                );
              }
              const parsedSnap = VaultSnapshotSchema.parse(decrypted);
              merged = mergeVaultSnapshots(merged, parsedSnap, nowMs);
              latestRemoteSnap = parsedSnap;
              pulledAny = true;
            } catch {
              // Skip envelopes from other key epochs or invalid schemas
            }
          }

          merged = compactVaultSnapshot(merged, nowMs);

          let nextRev = Math.max(sinceRev, pulled.latestRevision);
          const mergedChangedFromRemote =
            latestRemoteSnap !== null &&
            JSON.stringify(merged) !== JSON.stringify(compactVaultSnapshot(latestRemoteSnap, nowMs));
          const hasUnsyncedLocalChanges = startChangeSeq > lastSyncedChangeSeq;
          const shouldPush =
            hasUnsyncedLocalChanges ||
            (sinceRev === 0 && pulled.latestRevision === 0) ||
            mergedChangedFromRemote;

          if (shouldPush) {
            if (get().lifecycle !== "ready" || get().masterKey !== currentKey) return;
            const pushRev = nextRev + 1;
            const recordId = `snap_${randomUuid().slice(0, 12)}`;
            const blob = encryptPayload(currentKey, merged, `${vaultId}:${recordId}:v2`);
            const push = await backend.syncPush(vaultId, {
              vaultId,
              recordId,
              revision: pushRev,
              hlc: `${Date.now()}:0:desktop`,
              blob,
            });
            if (get().lifecycle !== "ready" || get().masterKey !== currentKey) return;
            nextRev = Math.max(nextRev, push.revision);
          }

          if (get().lifecycle !== "ready" || get().masterKey !== currentKey) return;
          lastSyncedChangeSeq = Math.max(lastSyncedChangeSeq, startChangeSeq);
          if (pulledAny) {
            const latestSnap = get().snapshot;
            const finalMerged = compactVaultSnapshot(mergeVaultSnapshots(latestSnap, merged, nowMs), nowMs);
            await get().persistSnapshot(finalMerged, { skipAutoSync: true });
            if (get().lifecycle !== "ready" || get().masterKey !== currentKey) return;
            const mergedHistory = finalMerged.commandHistory ?? [];
            set({ commandHistory: mergedHistory });
            if (!get().masterKey && !get().hasEncryptedVaultOnDisk) {
              safeStorageSet(CMD_HISTORY_KEY, JSON.stringify(mergedHistory));
            }
          }

          saveSyncRevision(current.authUser.id, nextRev);
          const timeStr = new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit" }).format(new Date());
          set({
            syncRevision: nextRev,
            syncStatus: `Автосинхронизация · rev ${nextRev} (${timeStr})`,
          });
          if (localChangeSeq > startChangeSeq) {
            scheduleAutoSync(800);
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const isAuthErr = /401|unauth|авториз|токен/i.test(msg);
          if (isAuthErr) {
            set({
              syncStatus: "Токен не найден на сервере — нажмите «Выйти» и войдите заново.",
            });
          } else {
            set({
              gatewayOnline: false,
              syncStatus: opts?.silent
                ? "Ожидание сервера синхронизации..."
                : `Не удалось подключиться к ${get().syncServerUrl}: ${msg}`,
            });
          }
        }
      })();

      syncInFlight = run;
      try {
        await run;
      } finally {
        syncInFlight = null;
      }
    },

    setVoxAiConfig: (cfg) =>
      set((s) => {
        const nextProvider = cfg.provider ?? s.voxAiConfig.provider;
        let nextModel = cfg.model !== undefined ? cfg.model : s.voxAiConfig.model;
        if (cfg.provider && cfg.provider !== s.voxAiConfig.provider && cfg.model === undefined) {
          const curTrimmed = s.voxAiConfig.model.trim();
          if (!curTrimmed || DEFAULT_MODEL_VALUES.has(curTrimmed)) {
            nextModel = DEFAULT_VOXAI_MODELS[nextProvider];
          }
        }
        const next: VoxAiConfig = {
          ...s.voxAiConfig,
          ...cfg,
          provider: nextProvider,
          model: nextModel,
        };
        const encryptActive = Boolean(s.masterKey || s.hasEncryptedVaultOnDisk);
        safeStorageSet(VOXAI_STORAGE_KEY, JSON.stringify(encryptActive ? { ...next, apiKey: "" } : next));
        return { voxAiConfig: next };
      }),

    setTerminalFontSize: (terminalFontSize) => {
      const clamped = Math.max(11, Math.min(22, terminalFontSize));
      safeStorageSet(FONT_SIZE_KEY, String(clamped));
      set({ terminalFontSize: clamped });
    },

    setCursorBlink: (cursorBlink) => {
      safeStorageSet(CURSOR_BLINK_KEY, cursorBlink ? "1" : "0");
      set({ cursorBlink });
    },

    setTerminalSyntaxHighlight: (terminalSyntaxHighlight) => {
      safeStorageSet(SYNTAX_HIGHLIGHT_KEY, terminalSyntaxHighlight ? "1" : "0");
      set({ terminalSyntaxHighlight });
    },

    setCopyOnSelect: (copyOnSelect) => {
      safeStorageSet(COPY_ON_SELECT_KEY, copyOnSelect ? "1" : "0");
      set({ copyOnSelect });
    },

    setRightClickPaste: (rightClickPaste) => {
      safeStorageSet(RIGHT_CLICK_PASTE_KEY, rightClickPaste ? "1" : "0");
      set({ rightClickPaste });
    },

    setAutoLockMinutes: (autoLockMinutes) => {
      safeStorageSet(AUTOLOCK_KEY, String(autoLockMinutes));
      set({ autoLockMinutes });
    },

    setTouchBarForced: (touchBarForced) => set({ touchBarForced }),

    leaveMultiplayerRoom: () => {
      const url = new URL(window.location.href);
      url.searchParams.delete("room");
      window.history.replaceState({}, "", url.toString());
      const st = get();
      if (st.hasEncryptedVaultOnDisk && !st.masterKey) {
        set({ activeMultiplayerRoomId: null, lifecycle: "locked" });
      } else if (safeStorageGet(ONBOARDING_DONE_KEY) !== "1") {
        set({ activeMultiplayerRoomId: null, lifecycle: "onboarding" });
      } else {
        set({ activeMultiplayerRoomId: null });
      }
    },
  };
});
