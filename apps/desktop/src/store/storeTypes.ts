import type { StoreApi } from "zustand";
import type {
  HostConfig,
  HostGroup,
  IdentityRecord,
  PortForwardRule,
  SnippetRecord,
  SshKeyRecord,
  TerminalTheme,
  VaultSnapshot,
  WorkspacePreset,
} from "@terminvox/core";
import {
  isMixedContentUrl,
  normalizeGatewayUrl,
  type ActiveTunnelInfo,
  type AuditLogEntry,
  type AuthUser,
  type DeviceSessionInfo,
  type HostProbeResult,
  type SshConnectRequest,
  type TerminvoxBackend,
} from "@terminvox/transport";
import type { WorkspaceTab } from "./splitTree";
import type { VoxAiConfig } from "./vaultStorage";

export type AppSection = "hosts" | "shell" | "sftp" | "tunnels" | "keychain" | "snippets";
export type AppLifecycle = "booting" | "onboarding" | "locked" | "ready";
export type AccountMode = "unconfigured" | "local" | "cloud";
export type SettingsTab = "account" | "security" | "themes" | "ai";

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
  filesDone?: number;
  totalFiles?: number;
  status: "running" | "done" | "error" | "cancelled";
}

export function upsertTransferList(
  prev: TransferProgressItem[],
  item: TransferProgressItem,
  maxItems = 8
): TransferProgressItem[] {
  const idx = prev.findIndex((t) => t.transferId === item.transferId);
  const next = [...prev];
  if (idx >= 0) next[idx] = item;
  else next.unshift(item);
  return next.slice(0, maxItems);
}

export const MIXED_CONTENT_STATUS =
  "Блокировка Mixed Content: со страницы HTTPS браузер запрещает HTTP-шлюз. Откройте напрямую сам сервер или настройте HTTPS.";

export function isMixedContentBlocked(url: string, err?: unknown): boolean {
  if ((err as { code?: string } | null)?.code === "MIXED_CONTENT") return true;
  try {
    return isMixedContentUrl(normalizeGatewayUrl(url));
  } catch {
    return false;
  }
}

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
  keychainSubTab: "keys" | "team";
  hostsViewMode: "list" | "grid" | "fleet";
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
  setKeychainSubTab: (tab: "keys" | "team") => void;
  setHostsViewMode: (mode: "list" | "grid" | "fleet") => void;
  upsertTransferItem: (item: TransferProgressItem) => void;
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

export type StoreSet = StoreApi<TerminvoxState>["setState"];
export type StoreGet = StoreApi<TerminvoxState>["getState"];

export interface StoreRuntime {
  backend: TerminvoxBackend;
  bootstrapInFlight: Promise<void> | null;
  eventSubscribed: boolean;
  syncInFlight: Promise<void> | null;
  persistQueue: Promise<void>;
  autoSyncTimer: ReturnType<typeof setTimeout> | null;
  commandPersistTimer: ReturnType<typeof setTimeout> | null;
  pendingCommandHistoryMeta: Record<string, string>;
  healthCheckTimer: ReturnType<typeof setTimeout> | null;
  localChangeSeq: number;
  lastSyncedChangeSeq: number;
  autoStartDoneKey: string | null;
  autoStartInFlight: Promise<{ started: number; failed: number }> | null;
  unlockInFlight: Promise<void> | null;
  canUseGatewayProtectedApi: () => boolean;
  clearAutoSyncTimer: () => void;
  clearCommandPersistTimer: () => void;
  scheduleAutoSync: (delayMs?: number) => void;
  ensureEventSubscription: () => void;
  buildSshHostPayload: (
    host: HostConfig,
    trustOnFirstUse: boolean,
    overrides?: { password?: string; passphrase?: string }
  ) => SshConnectRequest["host"];
  cleanupDeletedHostsResources: (targetIds: Set<string>, snap: VaultSnapshot) => Promise<void>;
}
