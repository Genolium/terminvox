import type { PortForwardRule, SyncEnvelope } from "@terminvox/core";
import type {
  ActiveTunnelInfo,
  GeneratedKeyPairResult,
  LocalShellRequest,
  MultiExecItemResult,
  SftpEntry,
  SshConnectRequest,
  SshSessionInfo,
  StoredVaultPayload,
  TerminalServerEvent,
  TerminvoxBackend,
  VoxPulseMetrics,
} from "./types.js";

export class WsBridgeTransport implements TerminvoxBackend {
  private baseUrl: string;
  private ws: WebSocket | null = null;
  private listeners = new Set<(ev: TerminalServerEvent) => void>();
  private pendingMessages: string[] = [];

  constructor(baseUrl = "http://127.0.0.1:47821") {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
  }

  getBaseUrl(): string {
    return this.baseUrl;
  }

  setBaseUrl(url: string): void {
    this.baseUrl = url.replace(/\/+$/, "");
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }

  private ensureWs(): WebSocket | null {
    if (typeof WebSocket === "undefined") return null;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return this.ws;
    }

    const wsUrl = this.baseUrl.replace(/^http/i, "ws") + "/ws";
    const sock = new WebSocket(wsUrl);
    this.ws = sock;

    sock.addEventListener("open", () => {
      while (this.pendingMessages.length > 0 && sock.readyState === WebSocket.OPEN) {
        const msg = this.pendingMessages.shift();
        if (msg) sock.send(msg);
      }
    });

    sock.addEventListener("message", (evt) => {
      try {
        const parsed = JSON.parse(String(evt.data)) as TerminalServerEvent;
        for (const cb of this.listeners) cb(parsed);
      } catch {
        // Ignore malformed frame
      }
    });

    sock.addEventListener("close", () => {
      if (this.ws === sock) this.ws = null;
    });

    return sock;
  }

  private sendWs(payload: unknown): void {
    const raw = JSON.stringify(payload);
    const sock = this.ensureWs();
    if (!sock) return;
    if (sock.readyState === WebSocket.OPEN) {
      sock.send(raw);
    } else {
      this.pendingMessages.push(raw);
    }
  }

  private async request<T>(path: string, method = "GET", body?: unknown): Promise<T> {
    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    const data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    if (!res.ok) {
      const err = new Error(String(data.error || `HTTP ${res.status}`)) as Error & {
        code?: string;
        fingerprintSha256?: string;
      };
      if (typeof data.code === "string") err.code = data.code;
      if (typeof data.fingerprintSha256 === "string") err.fingerprintSha256 = data.fingerprintSha256;
      throw err;
    }
    return data as T;
  }

  onEvent(listener: (ev: TerminalServerEvent) => void): () => void {
    this.listeners.add(listener);
    this.ensureWs();
    return () => {
      this.listeners.delete(listener);
    };
  }

  health() {
    return this.request<{ ok: boolean; version: string; platform: string; cwd: string }>("/api/health");
  }

  openSsh(req: SshConnectRequest): Promise<SshSessionInfo> {
    this.ensureWs();
    return this.request<SshSessionInfo>("/api/sessions/ssh", "POST", req);
  }

  openLocalShell(req: LocalShellRequest): Promise<SshSessionInfo> {
    this.ensureWs();
    return this.request<SshSessionInfo>("/api/sessions/local", "POST", req);
  }

  writeTerminal(sessionId: string, data: string): void {
    this.sendWs({ type: "stdin", sessionId, data });
  }

  resizeTerminal(sessionId: string, cols: number, rows: number): void {
    this.sendWs({ type: "resize", sessionId, cols, rows });
  }

  async closeSession(sessionId: string): Promise<void> {
    await this.request(`/api/sessions/${encodeURIComponent(sessionId)}`, "DELETE");
  }

  sftpList(sessionId: string, remotePath: string): Promise<{ path: string; entries: SftpEntry[] }> {
    return this.request("/api/sftp/list", "POST", { sessionId, path: remotePath });
  }

  sftpReadFile(sessionId: string, remotePath: string): Promise<{ path: string; content: string }> {
    return this.request("/api/sftp/read", "POST", { sessionId, path: remotePath });
  }

  async sftpWriteFile(sessionId: string, remotePath: string, content: string, useSudo = false): Promise<void> {
    await this.request("/api/sftp/write", "POST", { sessionId, path: remotePath, content, useSudo });
  }

  async sftpMkdir(sessionId: string, remotePath: string): Promise<void> {
    await this.request("/api/sftp/mkdir", "POST", { sessionId, path: remotePath });
  }

  async sftpDelete(sessionId: string, remotePath: string, isDir: boolean): Promise<void> {
    await this.request("/api/sftp/delete", "POST", { sessionId, path: remotePath, isDir });
  }

  async sftpRename(sessionId: string, oldPath: string, newPath: string): Promise<void> {
    await this.request("/api/sftp/rename", "POST", { sessionId, oldPath, newPath });
  }

  async sftpChmod(sessionId: string, remotePath: string, octalMode: string): Promise<void> {
    await this.request("/api/sftp/chmod", "POST", { sessionId, path: remotePath, octalMode });
  }

  sftpUploadLocal(sessionId: string, localPath: string, remotePath: string): Promise<{ bytes: number }> {
    return this.request("/api/sftp/upload-local", "POST", { sessionId, localPath, remotePath });
  }

  sftpDownloadLocal(sessionId: string, remotePath: string, localPath: string): Promise<{ bytes: number }> {
    return this.request("/api/sftp/download-local", "POST", { sessionId, remotePath, localPath });
  }

  sftpTransferRemoteToRemote(
    srcSessionId: string,
    srcPath: string,
    dstSessionId: string,
    dstPath: string
  ): Promise<{ bytes: number }> {
    return this.request("/api/sftp/remote-to-remote", "POST", {
      srcSessionId,
      srcPath,
      dstSessionId,
      dstPath,
    });
  }

  localFsList(localPath?: string): Promise<{ path: string; entries: SftpEntry[] }> {
    return this.request("/api/local-fs/list", "POST", { path: localPath });
  }

  startTunnel(rule: PortForwardRule, host: SshConnectRequest["host"]): Promise<ActiveTunnelInfo> {
    return this.request("/api/tunnels/start", "POST", { rule, host });
  }

  async stopTunnel(ruleId: string): Promise<void> {
    await this.request(`/api/tunnels/${encodeURIComponent(ruleId)}`, "DELETE");
  }

  listTunnels(): Promise<ActiveTunnelInfo[]> {
    return this.request("/api/tunnels");
  }

  generateSshKey(algorithm: "ed25519" | "rsa" | "ecdsa", comment = "terminvox"): Promise<GeneratedKeyPairResult> {
    return this.request("/api/keys/generate", "POST", { algorithm, comment });
  }

  async exportPublicKeyToHost(host: SshConnectRequest["host"], publicKey: string): Promise<void> {
    await this.request("/api/keys/copy-id", "POST", { host, publicKey });
  }

  importLocalSshConfig(): Promise<{ raw: string; path: string }> {
    return this.request("/api/import/ssh-config");
  }

  runMultiExec(
    targets: Array<{ hostId: string; label: string; host: SshConnectRequest["host"] }>,
    command: string
  ): Promise<MultiExecItemResult[]> {
    return this.request("/api/multiexec", "POST", { targets, command });
  }

  fetchVoxPulse(sessionId: string): Promise<VoxPulseMetrics> {
    return this.request(`/api/pulse/${encodeURIComponent(sessionId)}`);
  }

  async loadEncryptedVault(): Promise<StoredVaultPayload | null> {
    const res = await this.request<{ vault: StoredVaultPayload | null }>("/api/vault");
    return res.vault;
  }

  async saveEncryptedVault(payload: StoredVaultPayload): Promise<void> {
    await this.request("/api/vault", "PUT", payload);
  }

  syncPush(vaultId: string, envelope: SyncEnvelope): Promise<{ revision: number }> {
    return this.request(`/api/sync/${encodeURIComponent(vaultId)}/push`, "POST", envelope);
  }

  syncPull(vaultId: string, sinceRevision: number): Promise<{ envelopes: SyncEnvelope[]; latestRevision: number }> {
    return this.request(`/api/sync/${encodeURIComponent(vaultId)}/pull?since=${sinceRevision}`);
  }

  createMultiplayerRoom(sessionId: string, mode: "read-only" | "read-write"): Promise<{ roomId: string }> {
    return this.request("/api/multiplayer/rooms", "POST", { sessionId, mode });
  }

  joinMultiplayerRoom(roomId: string): void {
    this.sendWs({ type: "multiplayer-join", roomId });
  }

  sendMultiplayerInput(roomId: string, data: string): void {
    this.sendWs({ type: "multiplayer-stdin", roomId, data });
  }

  askVoxAi(params: {
    provider: "gemini" | "openai" | "ollama";
    apiKey?: string;
    endpoint?: string;
    model?: string;
    prompt: string;
    osHint?: string;
    terminalTail?: string;
  }) {
    return this.request<{ command: string; explanation: string; risk: "safe" | "modifies" | "destructive" }>(
      "/api/ai/command",
      "POST",
      params
    );
  }
}
