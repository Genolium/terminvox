import { parseSafeJson, type PortForwardRule, type SyncEnvelope } from "@terminvox/core";
import type {
  ActiveTunnelInfo,
  AuditLogEntry,
  AuthSessionResponse,
  AuthUser,
  DeviceSessionInfo,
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

const AUTH_TOKEN_KEY = "terminvox_auth_token";
const MAX_PENDING_WS_MESSAGES = 256;
const HTTP_TIMEOUT_MS = 25_000;

function isTauriRuntime(): boolean {
  if (typeof window === "undefined") return false;
  if ("__TAURI_INTERNALS__" in window) return true;
  const proto = window.location?.protocol ?? "";
  const host = (window.location?.hostname ?? "").toLowerCase();
  return proto === "tauri:" || host === "tauri.localhost";
}

export function normalizeGatewayUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("Укажите URL шлюза");
  }
  const withScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed) ? trimmed : `http://${trimmed}`;
  const parsed = new URL(withScheme);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("URL шлюза должен использовать протокол http:// или https://");
  }
  return parsed.toString().replace(/\/+$/, "");
}

function isMixedContentUrl(url: string): boolean {
  if (isTauriRuntime()) return false;
  if (typeof window === "undefined" || window.location?.protocol !== "https:") return false;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "ws:") return false;
    const host = parsed.hostname.toLowerCase();
    return host !== "127.0.0.1" && host !== "localhost" && host !== "::1" && host !== "[::1]";
  } catch {
    return false;
  }
}

export class WsBridgeTransport implements TerminvoxBackend {
  private baseUrl: string;
  private authToken: string | null;
  private ws: WebSocket | null = null;
  private listeners = new Set<(ev: TerminalServerEvent) => void>();
  private pendingMessages: string[] = [];

  constructor(baseUrl = "http://127.0.0.1:47821", initialToken?: string | null) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    if (initialToken !== undefined) {
      this.authToken = initialToken;
    } else if (typeof localStorage !== "undefined") {
      try {
        this.authToken = localStorage.getItem(AUTH_TOKEN_KEY);
      } catch {
        this.authToken = null;
      }
    } else {
      this.authToken = null;
    }
  }

  getBaseUrl(): string {
    return this.baseUrl;
  }

  setBaseUrl(url: string): void {
    this.baseUrl = normalizeGatewayUrl(url);
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }

  getAuthToken(): string | null {
    return this.authToken;
  }

  setAuthToken(token: string | null): void {
    this.authToken = token;
    if (typeof localStorage !== "undefined") {
      try {
        if (token) localStorage.setItem(AUTH_TOKEN_KEY, token);
        else localStorage.removeItem(AUTH_TOKEN_KEY);
      } catch {
        // Storage may be unavailable in hardened privacy contexts
      }
    }
    if (!token) {
      this.pendingMessages = [];
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(JSON.stringify({ type: "auth", token }));
      } catch {
        if (this.ws) {
          this.ws.close();
          this.ws = null;
        }
      }
    } else if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }

  private ensureWs(): WebSocket | null {
    if (typeof WebSocket === "undefined") return null;
    if (isMixedContentUrl(this.baseUrl)) return null;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return this.ws;
    }

    // Never place Bearer tokens inside query strings (prevents leakage into proxy/server logs)
    const wsUrl = this.baseUrl.replace(/^http/i, "ws") + "/ws";
    let sock: WebSocket;
    try {
      sock = new WebSocket(wsUrl);
    } catch {
      return null;
    }
    this.ws = sock;

    sock.addEventListener("open", () => {
      try {
        if (this.authToken) {
          sock.send(JSON.stringify({ type: "auth", token: this.authToken }));
        }
        while (this.pendingMessages.length > 0 && sock.readyState === WebSocket.OPEN) {
          const msg = this.pendingMessages.shift();
          if (msg) sock.send(msg);
        }
      } catch {
        if (this.ws === sock) this.ws = null;
      }
    });

    sock.addEventListener("message", (evt) => {
      try {
        const parsed = parseSafeJson<TerminalServerEvent>(String(evt.data));
        for (const cb of this.listeners) cb(parsed);
      } catch {
        // Ignore malformed frame
      }
    });

    sock.addEventListener("error", () => {
      if (this.ws === sock) this.ws = null;
    });

    sock.addEventListener("close", () => {
      if (this.ws === sock) this.ws = null;
    });

    return sock;
  }

  private async ensureConnected(timeoutMs = 1500): Promise<void> {
    const sock = this.ensureWs();
    if (!sock || sock.readyState === WebSocket.OPEN) return;
    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        sock.removeEventListener("open", finish);
        sock.removeEventListener("error", finish);
        sock.removeEventListener("close", finish);
        resolve();
      };
      const timer = setTimeout(finish, timeoutMs);
      sock.addEventListener("open", finish, { once: true });
      sock.addEventListener("error", finish, { once: true });
      sock.addEventListener("close", finish, { once: true });
    });
  }

  private sendWs(payload: unknown): void {
    const raw = JSON.stringify(payload);
    const sock = this.ensureWs();
    if (!sock) return;
    if (sock.readyState === WebSocket.OPEN) {
      try {
        sock.send(raw);
        return;
      } catch {
        if (this.ws === sock) this.ws = null;
      }
    }
    if (this.pendingMessages.length >= MAX_PENDING_WS_MESSAGES) {
      this.pendingMessages.shift();
    }
    this.pendingMessages.push(raw);
  }

  private async request<T>(path: string, method = "GET", body?: unknown): Promise<T> {
    if (isMixedContentUrl(this.baseUrl)) {
      const err = new Error(
        "Блокировка Mixed Content: со страницы HTTPS браузер запрещает запросы к HTTP-шлюзу. Откройте напрямую URL вашего сервера или настройте HTTPS."
      ) as Error & { code?: string };
      err.code = "MIXED_CONTENT";
      throw err;
    }
    const headers: Record<string, string> = {};
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (this.authToken) headers["Authorization"] = `Bearer ${this.authToken}`;

    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: Object.keys(headers).length > 0 ? headers : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: typeof AbortSignal !== "undefined" && "timeout" in AbortSignal ? AbortSignal.timeout(HTTP_TIMEOUT_MS) : undefined,
    });
    const text = await res.text();
    let data: Record<string, unknown> = {};
    let jsonValid = true;
    if (text) {
      try {
        const parsed = parseSafeJson<unknown>(text);
        if (parsed && typeof parsed === "object") {
          data = parsed as Record<string, unknown>;
        } else {
          jsonValid = false;
        }
      } catch {
        jsonValid = false;
      }
    }
    if (!res.ok) {
      const fallbackMsg = `HTTP ${res.status}${res.statusText ? `: ${res.statusText}` : ""}`;
      const err = new Error(
        jsonValid && typeof data.error === "string" && data.error ? data.error : fallbackMsg
      ) as Error & {
        code?: string;
        status?: number;
        fingerprintSha256?: string;
      };
      err.status = res.status;
      if (jsonValid && typeof data.code === "string") err.code = data.code;
      if (jsonValid && typeof data.fingerprintSha256 === "string") err.fingerprintSha256 = data.fingerprintSha256;
      throw err;
    }
    if (!jsonValid) {
      const err = new Error("Invalid JSON response from gateway") as Error & { status?: number };
      err.status = res.status;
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

  async health() {
    const res = await this.request<{ ok: boolean; version: string; platform: string; cwd: string }>("/api/health");
    if (res.ok && this.listeners.size > 0) {
      this.ensureWs();
    }
    return res;
  }

  async authRegister(params: {
    email: string;
    password: string;
    displayName?: string;
    deviceName?: string;
  }): Promise<AuthSessionResponse> {
    const res = await this.request<AuthSessionResponse>("/api/auth/register", "POST", params);
    this.setAuthToken(res.token);
    return res;
  }

  async authLogin(params: { email: string; password: string; deviceName?: string }): Promise<AuthSessionResponse> {
    const res = await this.request<AuthSessionResponse>("/api/auth/login", "POST", params);
    this.setAuthToken(res.token);
    return res;
  }

  authMe(): Promise<{ user: AuthUser; devices: DeviceSessionInfo[] }> {
    return this.request<{ user: AuthUser; devices: DeviceSessionInfo[] }>("/api/auth/me");
  }

  async authLogout(): Promise<void> {
    try {
      await this.request("/api/auth/logout", "POST");
    } finally {
      this.setAuthToken(null);
    }
  }

  listAuditLogs(): Promise<{ logs: AuditLogEntry[] }> {
    return this.request<{ logs: AuditLogEntry[] }>("/api/audit");
  }

  async appendAuditLog(action: string, target: string): Promise<void> {
    await this.request("/api/audit", "POST", { action, target });
  }

  async openSsh(req: SshConnectRequest): Promise<SshSessionInfo> {
    await this.ensureConnected();
    return this.request<SshSessionInfo>("/api/sessions/ssh", "POST", req);
  }

  async openLocalShell(req: LocalShellRequest): Promise<SshSessionInfo> {
    await this.ensureConnected();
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

  sftpReadFile(
    sessionId: string,
    remotePath: string,
    encoding: "utf8" | "base64" = "utf8"
  ): Promise<{ path: string; content: string; encoding?: "utf8" | "base64" }> {
    return this.request("/api/sftp/read", "POST", { sessionId, path: remotePath, encoding });
  }

  async sftpWriteFile(
    sessionId: string,
    remotePath: string,
    content: string,
    useSudo = false,
    encoding: "utf8" | "base64" = "utf8"
  ): Promise<void> {
    await this.request("/api/sftp/write", "POST", { sessionId, path: remotePath, content, useSudo, encoding });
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

  async deleteEncryptedVault(): Promise<void> {
    await this.request("/api/vault", "DELETE");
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
