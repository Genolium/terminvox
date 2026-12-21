import type {
  EncryptedBlob,
  HostConfig,
  PortForwardRule,
  ProxyConfig,
  SshKeyAlgorithm,
  SyncEnvelope,
  VaultRole,
  WrappedTeamVaultKey,
} from "@terminvox/core";

export interface SshJumpHostConfig {
  address: string;
  port: number;
  username: string;
  password?: string;
  privateKeyPem?: string;
  passphrase?: string;
  certificate?: string;
  legacyKex?: boolean;
  proxy?: ProxyConfig;
  expectedFingerprintSha256?: string;
  trustOnFirstUse?: boolean;
  jumpHost?: SshJumpHostConfig;
}

export interface SshConnectRequest {
  sessionId: string;
  host: {
    address: string;
    port: number;
    username: string;
    password?: string;
    privateKeyPem?: string;
    passphrase?: string;
    certificate?: string;
    legacyKex?: boolean;
    agentForwarding?: boolean;
    keepAliveSec?: number;
    expectedFingerprintSha256?: string;
    trustOnFirstUse?: boolean;
    proxy?: ProxyConfig;
    envVars?: Record<string, string>;
    jumpHost?: SshJumpHostConfig;
  };
  cols?: number;
  rows?: number;
}

export interface LocalShellRequest {
  sessionId: string;
  shell?: "auto" | "pwsh" | "powershell" | "cmd" | "wsl" | "bash" | "zsh";
  cwd?: string;
}

export interface SshSessionInfo {
  sessionId: string;
  kind: "ssh" | "local";
  fingerprintSha256?: string;
  keyType?: string;
  rttMs?: number;
  osHint?: string;
  cwd?: string;
  initialBuffer?: string;
}

export interface SftpEntry {
  name: string;
  path: string;
  isDirectory: boolean;
  isSymlink: boolean;
  symlinkTarget?: string;
  size: number;
  mode: number;
  modeOctal: string;
  uid: number;
  gid: number;
  mtimeMs: number;
}

export interface ActiveTunnelInfo {
  ruleId: string;
  label: string;
  direction: PortForwardRule["direction"];
  bindAddress: string;
  localPort: number;
  targetHost: string;
  targetPort: number;
  status: "active" | "error";
  activeConnections: number;
  bytesRx: number;
  bytesTx: number;
  error?: string;
}

export interface GeneratedKeyPairResult {
  algorithm: SshKeyAlgorithm;
  publicKey: string;
  privateKeyPem: string;
  fingerprintSha256: string;
}

export interface MultiExecItemResult {
  hostId: string;
  label: string;
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
  error?: string;
}

export interface VoxPulseMetrics {
  cpuPercent: number;
  memUsedMb: number;
  memTotalMb: number;
  diskUsedPercent: number;
  diskMount: string;
  uptimeText: string;
  loadAvg?: string;
  containers: Array<{ name: string; status: string; image: string }>;
  collectedAt: number;
}

export interface VoxPulseFleetTarget {
  hostId: string;
  label: string;
  sessionId?: string;
  host?: SshConnectRequest["host"];
}

export interface VoxPulseFleetItem {
  hostId: string;
  label: string;
  sessionId?: string;
  source: "session" | "ephemeral";
  ok: boolean;
  rttMs: number;
  metrics?: VoxPulseMetrics;
  error?: string;
}

export interface SftpFolderTransferResult {
  files: number;
  dirs: number;
  bytes: number;
  skippedSymlinks: number;
}

export interface SftpTransferOptions {
  transferId?: string;
  signal?: AbortSignal;
}

export interface AuthUser {
  id: string;
  email: string;
  displayName: string;
  createdAt: number;
}

export interface DeviceSessionInfo {
  id?: string;
  tokenPrefix: string;
  deviceName: string;
  createdAt: number;
  lastSeenAt: number;
  current: boolean;
}

export interface AuthSessionResponse {
  token: string;
  user: AuthUser;
}

export interface AuditLogEntry {
  id: string;
  timestamp: number;
  actorEmail: string;
  action: string;
  target: string;
}

export interface HostProbeTarget {
  id: string;
  address: string;
  port: number;
}

export interface HostProbeResult {
  id: string;
  reachable: boolean;
  rttMs?: number;
  banner?: string;
  error?: string;
}

export type TerminalServerEvent =
  | { type: "data"; sessionId: string; data: string }
  | { type: "exit"; sessionId: string; code: number | null }
  | { type: "error"; sessionId: string; message: string; code?: string; fingerprintSha256?: string }
  | {
      type: "transfer";
      sessionId?: string;
      transferId: string;
      fileName: string;
      bytesSent: number;
      totalBytes: number;
      filesDone?: number;
      totalFiles?: number;
      status: "running" | "done" | "error" | "cancelled";
    }
  | { type: "sync-update"; vaultId: string; revision: number }
  | { type: "multiplayer-meta"; roomId: string; mode: "read-only" | "read-write" }
  | { type: "multiplayer-data"; roomId: string; data: string }
  | { type: "multiplayer-error"; roomId: string; message: string }
  | { type: "ws-status"; status: "connected" | "disconnected" }
  | { type: "auth-ok" }
  | { type: "auth-error"; message: string }
  | { type: "pong" };

export interface StoredVaultPayload {
  saltB64: string;
  blob: EncryptedBlob;
  updatedAt: number;
}

export interface GatewayMetrics {
  ok: boolean;
  version: string;
  uptimeSec: number;
  scopeSessions: number;
  activeTunnels: number;
  wsClients: number;
  memoryRssMb: number;
  nodeVersion: string;
}

export interface TeamPublicKeys {
  userId: string;
  email: string;
  displayName: string;
  x25519PublicB64: string;
  ed25519PublicB64: string;
  updatedAt: number;
}

export interface TeamVaultMemberInfo {
  userId: string;
  email: string;
  displayName: string;
  role: VaultRole;
  x25519PublicB64: string;
  ed25519PublicB64: string;
  addedAt: number;
  addedByUserId: string;
}

export interface TeamVaultSummary {
  id: string;
  name: string;
  createdByUserId: string;
  createdAt: number;
  updatedAt: number;
  keyVersion: number;
  revision: number;
  myRole: VaultRole;
  myWrappedKey: WrappedTeamVaultKey;
  members: TeamVaultMemberInfo[];
  latestEnvelope: SyncEnvelope | null;
}

export interface ReleaseAssetInfo {
  name: string;
  downloadUrl: string;
  size: number;
}

export interface UpdateCheckResult {
  currentVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
  releaseUrl: string;
  releaseName: string;
  publishedAt: string;
  notesSnippet: string;
  assets: ReleaseAssetInfo[];
  checkedAt: number;
  source: "gateway" | "github-direct";
  signedAutoUpdateSupported: false;
}

export interface TerminvoxBackend {
  getBaseUrl(): string;
  setBaseUrl(url: string): void;
  getAuthToken(): string | null;
  setAuthToken(token: string | null): void;
  health(): Promise<{ ok: boolean; version: string; platform: string; cwd: string; hostLocalDisabled?: boolean; authRequired?: boolean }>;
  metrics?(): Promise<GatewayMetrics>;

  authRegister(params: {
    email: string;
    password: string;
    displayName?: string;
    deviceName?: string;
  }): Promise<AuthSessionResponse>;
  authLogin(params: { email: string; password: string; deviceName?: string }): Promise<AuthSessionResponse>;
  authMe(): Promise<{ user: AuthUser; devices: DeviceSessionInfo[] }>;
  authLogout(): Promise<void>;
  authLogoutAll(): Promise<{ revoked: number }>;
  authRevokeSession(sessionId: string): Promise<void>;
  listAuditLogs(): Promise<{ logs: AuditLogEntry[] }>;
  appendAuditLog(action: string, target: string): Promise<void>;

  openSsh(req: SshConnectRequest): Promise<SshSessionInfo>;
  openLocalShell(req: LocalShellRequest): Promise<SshSessionInfo>;
  writeTerminal(sessionId: string, data: string): void;
  resizeTerminal(sessionId: string, cols: number, rows: number): void;
  closeSession(sessionId: string): Promise<void>;
  onEvent(listener: (ev: TerminalServerEvent) => void): () => void;

  sftpList(sessionId: string, remotePath: string): Promise<{ path: string; entries: SftpEntry[] }>;
  sftpReadFile(
    sessionId: string,
    remotePath: string,
    encoding?: "utf8" | "base64"
  ): Promise<{ path: string; content: string; encoding?: "utf8" | "base64" }>;
  sftpWriteFile(
    sessionId: string,
    remotePath: string,
    content: string,
    useSudo?: boolean,
    encoding?: "utf8" | "base64"
  ): Promise<void>;
  sftpMkdir(sessionId: string, remotePath: string): Promise<void>;
  sftpDelete(sessionId: string, remotePath: string, isDir: boolean): Promise<void>;
  sftpRename(sessionId: string, oldPath: string, newPath: string): Promise<void>;
  sftpChmod(sessionId: string, remotePath: string, octalMode: string): Promise<void>;
  sftpUploadLocal(
    sessionId: string,
    localPath: string,
    remotePath: string,
    opts?: SftpTransferOptions
  ): Promise<{ bytes: number }>;
  sftpDownloadLocal(
    sessionId: string,
    remotePath: string,
    localPath: string,
    opts?: SftpTransferOptions
  ): Promise<{ bytes: number }>;
  sftpUploadDirLocal(
    sessionId: string,
    localDir: string,
    remoteDir: string,
    opts?: SftpTransferOptions
  ): Promise<SftpFolderTransferResult>;
  sftpDownloadDirLocal(
    sessionId: string,
    remoteDir: string,
    localDir: string,
    opts?: SftpTransferOptions
  ): Promise<SftpFolderTransferResult>;
  sftpDownloadBlob(sessionId: string, remotePath: string, opts?: SftpTransferOptions): Promise<Blob>;
  sftpUploadBlob(
    sessionId: string,
    remotePath: string,
    data: Blob | ArrayBuffer | Uint8Array,
    opts?: SftpTransferOptions
  ): Promise<{ bytes: number }>;
  sftpTransferRemoteToRemote(
    srcSessionId: string,
    srcPath: string,
    dstSessionId: string,
    dstPath: string,
    opts?: SftpTransferOptions
  ): Promise<{ bytes: number }>;
  sftpTransferDirRemoteToRemote(
    srcSessionId: string,
    srcDir: string,
    dstSessionId: string,
    dstDir: string,
    opts?: SftpTransferOptions
  ): Promise<SftpFolderTransferResult>;
  sftpCancelTransfer(transferId: string): Promise<{ ok: boolean; cancelled: boolean }>;
  localFsList(localPath?: string): Promise<{ path: string; entries: SftpEntry[] }>;

  startTunnel(rule: PortForwardRule, host: SshConnectRequest["host"]): Promise<ActiveTunnelInfo>;
  stopTunnel(ruleId: string): Promise<void>;
  listTunnels(): Promise<ActiveTunnelInfo[]>;

  generateSshKey(algorithm: "ed25519" | "rsa" | "ecdsa", comment?: string): Promise<GeneratedKeyPairResult>;
  exportPublicKeyToHost(host: SshConnectRequest["host"], publicKey: string): Promise<void>;
  importLocalSshConfig(): Promise<{ raw: string; path: string }>;

  runMultiExec(
    targets: Array<{ hostId: string; label: string; host: SshConnectRequest["host"] }>,
    command: string
  ): Promise<MultiExecItemResult[]>;
  fetchVoxPulse(sessionId: string): Promise<VoxPulseMetrics>;
  fetchVoxPulseFleet(
    targets: VoxPulseFleetTarget[],
    signal?: AbortSignal
  ): Promise<{ items: VoxPulseFleetItem[]; collectedAt: number }>;

  loadEncryptedVault(): Promise<StoredVaultPayload | null>;
  saveEncryptedVault(payload: StoredVaultPayload): Promise<void>;
  deleteEncryptedVault(): Promise<void>;

  syncPush(vaultId: string, envelope: SyncEnvelope): Promise<{ revision: number }>;
  syncPull(vaultId: string, sinceRevision: number): Promise<{ envelopes: SyncEnvelope[]; latestRevision: number }>;
  teamRegisterPublicKeys(keys: { x25519PublicB64: string; ed25519PublicB64: string }): Promise<{ ok: boolean }>;
  teamLookupUserByEmail(email: string): Promise<TeamPublicKeys>;
  teamListVaults(): Promise<{ vaults: TeamVaultSummary[] }>;
  teamCreateVault(params: {
    vaultId?: string;
    name: string;
    ownerWrappedKey: WrappedTeamVaultKey;
    initialEnvelope: SyncEnvelope;
  }): Promise<{ vault: TeamVaultSummary }>;
  teamInviteMember(
    vaultId: string,
    params: { email: string; role: VaultRole; wrappedKey: WrappedTeamVaultKey }
  ): Promise<{ vault: TeamVaultSummary }>;
  teamRemoveMember(
    vaultId: string,
    userId: string,
    rotation?: {
      keyVersion: number;
      wrappedKeysByUserId: Record<string, WrappedTeamVaultKey>;
      envelope: SyncEnvelope;
    }
  ): Promise<{ vault: TeamVaultSummary }>;
  teamPushEnvelope(vaultId: string, envelope: SyncEnvelope, keyVersion: number): Promise<{ revision: number }>;
  teamDeleteVault(vaultId: string): Promise<{ deleted: boolean }>;
  checkUpdates(): Promise<UpdateCheckResult>;
  createMultiplayerRoom(sessionId: string, mode: "read-only" | "read-write"): Promise<{ roomId: string }>;
  joinMultiplayerRoom(roomId: string): void;
  leaveMultiplayerRoom(roomId: string): void;
  sendMultiplayerInput(roomId: string, data: string): void;

  askVoxAi(params: {
    provider: "gemini" | "openai" | "ollama";
    apiKey?: string;
    endpoint?: string;
    model?: string;
    prompt: string;
    osHint?: string;
    terminalTail?: string;
  }): Promise<{ command: string; explanation: string; risk: "safe" | "modifies" | "destructive" }>;
  probeHosts(targets: HostProbeTarget[], timeoutMs?: number): Promise<HostProbeResult[]>;
  dispose?(): void;
}

export type HostConnectionFields = Pick<HostConfig, "address" | "port" | "username" | "password">;
