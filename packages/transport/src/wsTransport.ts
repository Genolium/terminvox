import { parseSafeJson, type PortForwardRule, type SyncEnvelope, type VaultRole, type WrappedTeamVaultKey } from "@terminvox/core";
import type {
  ActiveTunnelInfo,
  AuditLogEntry,
  AuthSessionResponse,
  AuthUser,
  DeviceSessionInfo,
  GeneratedKeyPairResult,
  HostProbeResult,
  HostProbeTarget,
  LocalShellRequest,
  MultiExecItemResult,
  SftpEntry,
  SftpFolderTransferResult,
  SftpTransferOptions,
  SshConnectRequest,
  SshSessionInfo,
  StoredVaultPayload,
  TeamPublicKeys,
  TeamVaultSummary,
  TerminalServerEvent,
  TerminvoxBackend,
  UpdateCheckResult,
  VoxPulseFleetItem,
  VoxPulseFleetTarget,
  VoxPulseMetrics,
} from "./types.js";

const AUTH_TOKEN_KEY = "terminvox_auth_token";
const MAX_PENDING_WS_MESSAGES = 64;
const PENDING_MSG_TTL_MS = 5_000;
const HTTP_DEFAULT_TIMEOUT_MS = 25_000;
const HTTP_HEALTH_TIMEOUT_MS = 5_000;
const HTTP_LONG_TIMEOUT_MS = 120_000;
const HTTP_FOLDER_TRANSFER_TIMEOUT_MS = 600_000;
const MAX_HTTP_RESPONSE_BYTES = 32 * 1024 * 1024;

function createCancelledError(message = "Передача отменена пользователем"): Error & { code: string } {
  const err = new Error(message) as Error & { code: string };
  err.name = "AbortError";
  err.code = "TRANSFER_CANCELLED";
  return err;
}
const WS_RECONNECT_BASE_MS = 500;
const WS_RECONNECT_MAX_MS = 15_000;
const WS_HEARTBEAT_INTERVAL_MS = 25_000;
const WS_LIVENESS_TIMEOUT_MS = 55_000;

export function isTauriRuntime(): boolean {
  if (typeof window === "undefined") return false;
  if ("__TAURI_INTERNALS__" in window) return true;
  const proto = window.location?.protocol ?? "";
  const host = (window.location?.hostname ?? "").toLowerCase();
  return proto === "tauri:" || host === "tauri.localhost";
}

export function normalizeGatewayUrl(raw: string): string {
  if (/[\x00-\x1f\x7f]/.test(raw)) {
    throw new Error("URL шлюза не должен содержать управляющие символы");
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("Укажите URL шлюза");
  }

  // Reject explicit non-http(s) schemes (e.g. javascript:80, data:123, file://, ftp://)
  const FORBIDDEN_SCHEMES = new Set(["javascript", "data", "vbscript", "file", "blob", "about"]);
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(trimmed);
  let withScheme: string;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) {
    withScheme = trimmed;
  } else if (
    schemeMatch &&
    (FORBIDDEN_SCHEMES.has(schemeMatch[1].toLowerCase()) ||
      !/^(\d{1,5})(?:\/|$)/.test(trimmed.slice(schemeMatch[0].length)))
  ) {
    // Allow host:port (where part after colon starts with digits) and bracketed IPv6 ([::1]:47821), reject unknown/forbidden schemes
    throw new Error("URL шлюза должен использовать протокол http:// или https://");
  } else {
    withScheme = `http://${trimmed}`;
  }

  const parsed = new URL(withScheme);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("URL шлюза должен использовать протокол http:// или https://");
  }
  if (parsed.username || parsed.password) {
    throw new Error("URL шлюза не должен содержать встроенные учётные данные");
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, "");
  return `${parsed.origin}${cleanPath === "/" ? "" : cleanPath}`;
}

function isLoopbackHost(host: string): boolean {
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "::1" ||
    host === "[::1]" ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)
  );
}

export function isMixedContentUrl(url: string): boolean {
  if (isTauriRuntime()) return false;
  if (typeof window === "undefined" || window.location?.protocol !== "https:") return false;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "ws:") return false;
    return !isLoopbackHost(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

interface QueuedWsMessage {
  raw: string;
  queuedAt: number;
  isStdin?: boolean;
}

export class WsBridgeTransport implements TerminvoxBackend {
  private baseUrl: string;
  private authToken: string | null;
  private ws: WebSocket | null = null;
  private wsAuthenticated = false;
  private listeners = new Set<(ev: TerminalServerEvent) => void>();
  private authWaiters = new Set<(ok: boolean) => void>();
  private pendingMessages: QueuedWsMessage[] = [];
  private activeControllers = new Set<AbortController>();
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private lastWsActivityAt = 0;
  private reconnectAttempt = 0;
  private authRevoked = false;
  private gatewayRequiresAuth = false;
  private disposed = false;
  private readonly onBrowserOnline = () => {
    if (this.disposed || this.authRevoked || this.listeners.size === 0) return;
    if (!this.ws || this.ws.readyState === WebSocket.CLOSED) {
      this.reconnectAttempt = 0;
      this.ensureWs(true);
    }
  };
  private readonly onVisibilityChange = () => {
    if (typeof document !== "undefined" && document.visibilityState === "visible") {
      this.onBrowserOnline();
    }
  };

  constructor(baseUrl = "http://127.0.0.1:47821", initialToken?: string | null) {
    try {
      this.baseUrl = normalizeGatewayUrl(baseUrl);
    } catch {
      this.baseUrl = "http://127.0.0.1:47821";
    }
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
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("online", this.onBrowserOnline);
    }
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("visibilitychange", this.onVisibilityChange);
    }
  }

  getBaseUrl(): string {
    return this.baseUrl;
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private abortAllRequests(): void {
    for (const ctrl of this.activeControllers) {
      try {
        ctrl.abort();
      } catch {
        // Ignore
      }
    }
    this.activeControllers.clear();
  }

  private resolveAuthWaiters(ok: boolean): void {
    for (const fn of this.authWaiters) {
      try {
        fn(ok);
      } catch {
        // Ignore
      }
    }
    this.authWaiters.clear();
  }

  private clearHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private startHeartbeat(sock: WebSocket): void {
    this.clearHeartbeat();
    this.lastWsActivityAt = Date.now();
    this.heartbeatTimer = setInterval(() => {
      if (this.disposed || this.ws !== sock || sock.readyState !== WebSocket.OPEN) {
        this.clearHeartbeat();
        return;
      }
      if (Date.now() - this.lastWsActivityAt > WS_LIVENESS_TIMEOUT_MS) {
        this.teardownWs();
        this.scheduleReconnect();
        return;
      }
      try {
        sock.send(JSON.stringify({ type: "ping" }));
      } catch {
        if (this.ws === sock) {
          this.teardownWs();
          this.scheduleReconnect();
        }
      }
    }, WS_HEARTBEAT_INTERVAL_MS);
    (this.heartbeatTimer as { unref?: () => void }).unref?.();
  }

  private dropQueuedStdin(): void {
    if (this.pendingMessages.length === 0) return;
    this.pendingMessages = this.pendingMessages.filter((item) => !item.isStdin);
  }

  private teardownWs(): void {
    this.clearHeartbeat();
    this.dropQueuedStdin();
    const old = this.ws;
    this.ws = null;
    this.wsAuthenticated = false;
    this.resolveAuthWaiters(false);
    if (old) {
      try {
        old.close();
      } catch {
        // Ignore close error
      }
    }
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.authRevoked || this.listeners.size === 0 || this.reconnectTimer !== null) return;
    if (isMixedContentUrl(this.baseUrl)) return;
    const base = Math.min(WS_RECONNECT_MAX_MS, WS_RECONNECT_BASE_MS * Math.pow(2, this.reconnectAttempt));
    const jitter = Math.floor(base * Math.random() * 0.25);
    this.reconnectAttempt = Math.min(this.reconnectAttempt + 1, 6);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.disposed && this.listeners.size > 0) {
        this.ensureWs();
      }
    }, base + jitter);
    (this.reconnectTimer as { unref?: () => void }).unref?.();
  }

  setBaseUrl(url: string): void {
    const prevUrl = this.baseUrl;
    const nextUrl = normalizeGatewayUrl(url);
    const prevOrigin = new URL(prevUrl).origin;
    const nextOrigin = new URL(nextUrl).origin;
    this.baseUrl = nextUrl;

    if (prevOrigin !== nextOrigin) {
      // Never leak previous gateway Bearer token, queued stdin, or sockets to another origin
      this.pendingMessages = [];
      this.clearReconnectTimer();
      this.reconnectAttempt = 0;
      this.authRevoked = false;
      this.gatewayRequiresAuth = false;
      this.abortAllRequests();
      this.teardownWs();
      this.authToken = null;
      if (typeof localStorage !== "undefined") {
        try {
          localStorage.removeItem(AUTH_TOKEN_KEY);
        } catch {
          // Ignore
        }
      }
    } else if (prevUrl !== nextUrl) {
      // Same-origin reverse-proxy subpath change: keep Bearer token, reset active requests & socket
      this.pendingMessages = [];
      this.clearReconnectTimer();
      this.reconnectAttempt = 0;
      this.abortAllRequests();
      this.teardownWs();
      if (!this.disposed && this.listeners.size > 0) {
        this.ensureWs(true);
      }
    }
  }

  getAuthToken(): string | null {
    return this.authToken;
  }

  setAuthToken(token: string | null): void {
    this.authToken = token;
    this.authRevoked = false;
    if (typeof localStorage !== "undefined") {
      try {
        if (token) localStorage.setItem(AUTH_TOKEN_KEY, token);
        else localStorage.removeItem(AUTH_TOKEN_KEY);
      } catch {
        // Storage may be unavailable in hardened privacy contexts
      }
    }
    if (!token) {
      // On logout/de-auth: flush queue, close active WS cleanly so server clears room subscriptions
      this.pendingMessages = [];
      this.clearReconnectTimer();
      this.teardownWs();
      return;
    }

    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.wsAuthenticated = false;
      try {
        this.ws.send(JSON.stringify({ type: "auth", token }));
        return;
      } catch {
        this.teardownWs();
      }
    } else if (this.ws) {
      this.teardownWs();
    }
    if (!this.disposed && this.listeners.size > 0) {
      this.reconnectAttempt = 0;
      this.ensureWs(true);
    }
  }

  private ensureWs(allowWhileDisconnectedBackoff = false): WebSocket | null {
    if (this.disposed || this.authRevoked) return null;
    if (this.gatewayRequiresAuth && !this.authToken) return null;
    if (typeof WebSocket === "undefined") return null;
    if (isMixedContentUrl(this.baseUrl)) return null;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return this.ws;
    }
    if (!allowWhileDisconnectedBackoff && this.reconnectTimer !== null) {
      return null;
    }

    this.clearReconnectTimer();
    const wsUrl = this.baseUrl.replace(/^http/i, "ws") + "/ws";
    let sock: WebSocket;
    try {
      sock = new WebSocket(wsUrl);
    } catch {
      this.scheduleReconnect();
      return null;
    }
    this.ws = sock;
    this.wsAuthenticated = false;

    sock.addEventListener("open", () => {
      if (this.ws !== sock) {
        try {
          sock.close();
        } catch {
          // Ignore
        }
        return;
      }
      this.reconnectAttempt = 0;
      this.lastWsActivityAt = Date.now();
      try {
        if (this.authToken) {
          sock.send(JSON.stringify({ type: "auth", token: this.authToken }));
        } else {
          this.wsAuthenticated = true;
          this.startHeartbeat(sock);
          this.resolveAuthWaiters(true);
          this.flushPendingMessages(sock);
          this.emitLocalEvent({ type: "ws-status", status: "connected" });
        }
      } catch {
        if (this.ws === sock) this.teardownWs();
      }
    });

    sock.addEventListener("message", (evt) => {
      if (this.ws !== sock) return;
      this.lastWsActivityAt = Date.now();
      try {
        const parsed = parseSafeJson<unknown>(String(evt.data));
        if (!parsed || typeof parsed !== "object" || typeof (parsed as { type?: unknown }).type !== "string") {
          return;
        }
        const ev = parsed as TerminalServerEvent;
        if (ev.type === "pong") {
          return;
        }
        if (ev.type === "auth-ok") {
          this.wsAuthenticated = true;
          this.startHeartbeat(sock);
          this.resolveAuthWaiters(true);
          this.flushPendingMessages(sock);
          this.emitLocalEvent({ type: "ws-status", status: "connected" });
          return;
        }
        if (ev.type === "auth-error") {
          this.wsAuthenticated = false;
          this.authRevoked = true;
          this.clearHeartbeat();
          this.resolveAuthWaiters(false);
          this.emitLocalEvent(ev);
          return;
        }
        this.emitLocalEvent(ev);
      } catch {
        // Ignore malformed frame
      }
    });

    sock.addEventListener("error", () => {
      if (this.ws !== sock) return;
      // Preserve this.ws until "close" fires so close handler can run scheduleReconnect()
      this.wsAuthenticated = false;
      this.resolveAuthWaiters(false);
      if (sock.readyState === WebSocket.CLOSED) {
        this.ws = null;
        this.emitLocalEvent({ type: "ws-status", status: "disconnected" });
        if (this.listeners.size > 0 && !this.disposed && !this.authRevoked) {
          this.scheduleReconnect();
        }
      }
    });

    sock.addEventListener("close", (evt) => {
      if (this.ws !== sock) return;
      this.clearHeartbeat();
      this.dropQueuedStdin();
      this.ws = null;
      this.wsAuthenticated = false;
      if (evt.code === 4001 || evt.code === 4008) {
        this.authRevoked = true;
      }
      this.resolveAuthWaiters(false);
      this.emitLocalEvent({ type: "ws-status", status: "disconnected" });
      if (this.listeners.size > 0 && !this.disposed && !this.authRevoked) {
        this.scheduleReconnect();
      }
    });

    return sock;
  }

  private emitLocalEvent(ev: TerminalServerEvent): void {
    for (const cb of this.listeners) {
      try {
        cb(ev);
      } catch {
        // Isolate failing UI listener from sibling subscribers
      }
    }
  }

  private flushPendingMessages(sock: WebSocket): void {
    const now = Date.now();
    while (this.pendingMessages.length > 0 && sock.readyState === WebSocket.OPEN && this.wsAuthenticated) {
      const item = this.pendingMessages.shift();
      if (item && now - item.queuedAt <= PENDING_MSG_TTL_MS) {
        try {
          sock.send(item.raw);
        } catch {
          if (this.ws === sock) this.teardownWs();
          break;
        }
      }
    }
  }

  private async ensureConnected(timeoutMs = 2000): Promise<void> {
    const sock = this.ensureWs(true);
    if (!sock) return;
    if (sock.readyState === WebSocket.OPEN && (!this.authToken || this.wsAuthenticated)) return;

    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        this.authWaiters.delete(onAuth);
        sock.removeEventListener("open", onOpen);
        sock.removeEventListener("error", finish);
        sock.removeEventListener("close", finish);
        resolve();
      };
      const onAuth = () => finish();
      const onOpen = () => {
        if (!this.authToken || this.wsAuthenticated) {
          finish();
        }
      };
      const timer = setTimeout(finish, timeoutMs);
      (timer as { unref?: () => void }).unref?.();
      this.authWaiters.add(onAuth);
      sock.addEventListener("open", onOpen, { once: true });
      sock.addEventListener("error", finish, { once: true });
      sock.addEventListener("close", finish, { once: true });
    });
  }

  private sendWs(
    payload: { type?: string } & Record<string, unknown>,
    queueIfConnecting = false,
    isStdin = false
  ): void {
    const raw = JSON.stringify(payload);
    const sock = this.ensureWs(false);
    if (!sock) return;
    if (sock.readyState === WebSocket.OPEN && (this.wsAuthenticated || !this.authToken)) {
      try {
        sock.send(raw);
        return;
      } catch {
        if (this.ws === sock) this.teardownWs();
      }
    }
    if (!queueIfConnecting) return;
    if (this.pendingMessages.length >= MAX_PENDING_WS_MESSAGES) {
      this.pendingMessages.shift();
    }
    this.pendingMessages.push({ raw, queuedAt: Date.now(), isStdin });
  }

  private async request<T>(
    path: string,
    method = "GET",
    body?: unknown,
    timeoutMs = HTTP_DEFAULT_TIMEOUT_MS,
    externalSignal?: AbortSignal
  ): Promise<T> {
    if (this.disposed) {
      throw new Error("Transport disposed");
    }
    if (externalSignal?.aborted) {
      throw createCancelledError();
    }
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

    const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    if (ctrl) this.activeControllers.add(ctrl);
    let abortedByCaller = false;
    const onExternalAbort = () => {
      abortedByCaller = true;
      try {
        ctrl?.abort(externalSignal?.reason);
      } catch {
        // Ignore
      }
    };
    if (externalSignal) {
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
    let timedOut = false;
    const timer =
      ctrl && timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            try {
              ctrl.abort();
            } catch {
              // Ignore
            }
          }, timeoutMs)
        : null;
    (timer as { unref?: () => void } | null)?.unref?.();

    let res: Response;
    let text: string;
    try {
      res = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers: Object.keys(headers).length > 0 ? headers : undefined,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: ctrl?.signal,
      });
      const contentLenRaw = res.headers?.get?.("content-length");
      if (contentLenRaw) {
        const contentLen = Number.parseInt(contentLenRaw, 10);
        if (Number.isFinite(contentLen) && contentLen > MAX_HTTP_RESPONSE_BYTES) {
          throw new Error("Gateway response exceeds maximum allowed size (32 MiB)");
        }
      }
      text = await res.text();
      if (text.length > MAX_HTTP_RESPONSE_BYTES) {
        throw new Error("Gateway response exceeds maximum allowed size (32 MiB)");
      }
    } catch (err) {
      if (timedOut) {
        const timeoutErr = new Error(`Gateway request timed out after ${timeoutMs}ms`) as Error & { code?: string };
        timeoutErr.code = "ETIMEDOUT";
        throw timeoutErr;
      }
      if (abortedByCaller || externalSignal?.aborted) {
        throw createCancelledError();
      }
      throw err;
    } finally {
      if (timer !== null) clearTimeout(timer);
      if (externalSignal) externalSignal.removeEventListener("abort", onExternalAbort);
      if (ctrl) this.activeControllers.delete(ctrl);
    }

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

  dispose(): void {
    this.disposed = true;
    this.clearReconnectTimer();
    this.clearHeartbeat();
    this.abortAllRequests();
    this.pendingMessages = [];
    this.listeners.clear();
    this.teardownWs();
    if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
      window.removeEventListener("online", this.onBrowserOnline);
    }
    if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
      document.removeEventListener("visibilitychange", this.onVisibilityChange);
    }
  }

  onEvent(listener: (ev: TerminalServerEvent) => void): () => void {
    if (this.disposed) return () => {};
    this.listeners.add(listener);
    this.ensureWs(true);
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) {
        this.clearReconnectTimer();
        this.teardownWs();
      }
    };
  }

  async health() {
    const res = await this.request<{
      ok: boolean;
      version: string;
      platform: string;
      cwd: string;
      hostLocalDisabled?: boolean;
      authRequired?: boolean;
    }>("/api/health", "GET", undefined, HTTP_HEALTH_TIMEOUT_MS);
    this.gatewayRequiresAuth = Boolean(res.authRequired);
    if (res.ok && this.listeners.size > 0 && (!this.gatewayRequiresAuth || Boolean(this.authToken))) {
      this.ensureWs(true);
    }
    return res;
  }

  async metrics() {
    return this.request<import("./types.js").GatewayMetrics>("/api/metrics", "GET", undefined, HTTP_HEALTH_TIMEOUT_MS);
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

  async authLogoutAll(): Promise<{ revoked: number }> {
    const res = await this.request<{ ok: boolean; revoked: number }>("/api/auth/logout-all", "POST");
    return { revoked: res.revoked ?? 0 };
  }

  async authRevokeSession(sessionId: string): Promise<void> {
    await this.request(`/api/auth/sessions/${encodeURIComponent(sessionId)}`, "DELETE");
  }

  listAuditLogs(): Promise<{ logs: AuditLogEntry[] }> {
    return this.request<{ logs: AuditLogEntry[] }>("/api/audit");
  }

  async appendAuditLog(action: string, target: string): Promise<void> {
    await this.request("/api/audit", "POST", { action, target });
  }

  async openSsh(req: SshConnectRequest): Promise<SshSessionInfo> {
    await this.ensureConnected();
    return this.request<SshSessionInfo>("/api/sessions/ssh", "POST", req, HTTP_LONG_TIMEOUT_MS);
  }

  async openLocalShell(req: LocalShellRequest): Promise<SshSessionInfo> {
    await this.ensureConnected();
    return this.request<SshSessionInfo>("/api/sessions/local", "POST", req);
  }

  writeTerminal(sessionId: string, data: string): void {
    // Queue while actively connecting OR awaiting WS auth-ok; never replay across dropped sockets
    const awaitingHandshake =
      this.ws?.readyState === WebSocket.CONNECTING ||
      (this.ws?.readyState === WebSocket.OPEN && Boolean(this.authToken) && !this.wsAuthenticated);
    this.sendWs({ type: "stdin", sessionId, data }, awaitingHandshake, true);
  }

  resizeTerminal(sessionId: string, cols: number, rows: number): void {
    this.sendWs({ type: "resize", sessionId, cols, rows }, true);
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
    return this.request("/api/sftp/read", "POST", { sessionId, path: remotePath, encoding }, HTTP_LONG_TIMEOUT_MS);
  }

  async sftpWriteFile(
    sessionId: string,
    remotePath: string,
    content: string,
    useSudo = false,
    encoding: "utf8" | "base64" = "utf8"
  ): Promise<void> {
    await this.request("/api/sftp/write", "POST", { sessionId, path: remotePath, content, useSudo, encoding }, HTTP_LONG_TIMEOUT_MS);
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

  sftpUploadLocal(
    sessionId: string,
    localPath: string,
    remotePath: string,
    opts?: SftpTransferOptions
  ): Promise<{ bytes: number }> {
    return this.request(
      "/api/sftp/upload-local",
      "POST",
      { sessionId, localPath, remotePath, transferId: opts?.transferId },
      HTTP_LONG_TIMEOUT_MS,
      opts?.signal
    );
  }

  sftpDownloadLocal(
    sessionId: string,
    remotePath: string,
    localPath: string,
    opts?: SftpTransferOptions
  ): Promise<{ bytes: number }> {
    return this.request(
      "/api/sftp/download-local",
      "POST",
      { sessionId, remotePath, localPath, transferId: opts?.transferId },
      HTTP_LONG_TIMEOUT_MS,
      opts?.signal
    );
  }

  sftpUploadDirLocal(
    sessionId: string,
    localDir: string,
    remoteDir: string,
    opts?: SftpTransferOptions
  ): Promise<SftpFolderTransferResult> {
    return this.request(
      "/api/sftp/upload-dir-local",
      "POST",
      { sessionId, localDir, remoteDir, transferId: opts?.transferId },
      HTTP_FOLDER_TRANSFER_TIMEOUT_MS,
      opts?.signal
    );
  }

  sftpDownloadDirLocal(
    sessionId: string,
    remoteDir: string,
    localDir: string,
    opts?: SftpTransferOptions
  ): Promise<SftpFolderTransferResult> {
    return this.request(
      "/api/sftp/download-dir-local",
      "POST",
      { sessionId, remoteDir, localDir, transferId: opts?.transferId },
      HTTP_FOLDER_TRANSFER_TIMEOUT_MS,
      opts?.signal
    );
  }

  async sftpDownloadBlob(sessionId: string, remotePath: string, opts?: SftpTransferOptions): Promise<Blob> {
    if (this.disposed) throw new Error("Transport disposed");
    if (opts?.signal?.aborted) throw createCancelledError();
    if (isMixedContentUrl(this.baseUrl)) {
      const err = new Error(
        "Блокировка Mixed Content: со страницы HTTPS браузер запрещает запросы к HTTP-шлюзу."
      ) as Error & { code?: string };
      err.code = "MIXED_CONTENT";
      throw err;
    }
    const headers: Record<string, string> = {};
    if (this.authToken) headers["Authorization"] = `Bearer ${this.authToken}`;
    const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    if (ctrl) this.activeControllers.add(ctrl);
    let abortedByCaller = false;
    const onExternalAbort = () => {
      abortedByCaller = true;
      try {
        ctrl?.abort(opts?.signal?.reason);
      } catch {
        // Ignore
      }
    };
    if (opts?.signal) {
      opts.signal.addEventListener("abort", onExternalAbort, { once: true });
    }
    let timedOut = false;
    const timeoutMs = 300_000;
    const timer = ctrl
      ? setTimeout(() => {
          timedOut = true;
          try {
            ctrl.abort();
          } catch {
            // Ignore
          }
        }, timeoutMs)
      : null;
    (timer as { unref?: () => void } | null)?.unref?.();
    const txPart = opts?.transferId ? `&transferId=${encodeURIComponent(opts.transferId)}` : "";
    const qs = `sessionId=${encodeURIComponent(sessionId)}&path=${encodeURIComponent(remotePath)}${txPart}`;
    try {
      const res = await fetch(`${this.baseUrl}/api/sftp/download-stream?${qs}`, {
        method: "GET",
        headers: Object.keys(headers).length > 0 ? headers : undefined,
        signal: ctrl?.signal,
      });
      if (!res.ok) {
        let msg = `HTTP ${res.status}${res.statusText ? `: ${res.statusText}` : ""}`;
        try {
          const parsed = parseSafeJson<{ error?: string }>(await res.text());
          if (parsed && typeof parsed.error === "string" && parsed.error) msg = parsed.error;
        } catch {
          // Ignore non-JSON error
        }
        const err = new Error(msg) as Error & { status?: number };
        err.status = res.status;
        throw err;
      }
      return await res.blob();
    } catch (err) {
      if (timedOut) {
        const timeoutErr = new Error(`Gateway download timed out after ${timeoutMs}ms`) as Error & { code?: string };
        timeoutErr.code = "ETIMEDOUT";
        throw timeoutErr;
      }
      if (abortedByCaller || opts?.signal?.aborted) {
        throw createCancelledError();
      }
      throw err;
    } finally {
      if (timer !== null) clearTimeout(timer);
      if (opts?.signal) opts.signal.removeEventListener("abort", onExternalAbort);
      if (ctrl) this.activeControllers.delete(ctrl);
    }
  }

  async sftpUploadBlob(
    sessionId: string,
    remotePath: string,
    data: Blob | ArrayBuffer | Uint8Array,
    opts?: SftpTransferOptions
  ): Promise<{ bytes: number }> {
    if (this.disposed) throw new Error("Transport disposed");
    if (opts?.signal?.aborted) throw createCancelledError();
    if (isMixedContentUrl(this.baseUrl)) {
      const err = new Error(
        "Блокировка Mixed Content: со страницы HTTPS браузер запрещает запросы к HTTP-шлюзу."
      ) as Error & { code?: string };
      err.code = "MIXED_CONTENT";
      throw err;
    }
    const headers: Record<string, string> = { "Content-Type": "application/octet-stream" };
    if (this.authToken) headers["Authorization"] = `Bearer ${this.authToken}`;
    const body =
      data instanceof Uint8Array
        ? new Blob([
            data.byteOffset === 0 &&
            data.byteLength === data.buffer.byteLength &&
            data.buffer instanceof ArrayBuffer
              ? data.buffer
              : (data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer),
          ])
        : data;
    const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    if (ctrl) this.activeControllers.add(ctrl);
    let abortedByCaller = false;
    const onExternalAbort = () => {
      abortedByCaller = true;
      try {
        ctrl?.abort(opts?.signal?.reason);
      } catch {
        // Ignore
      }
    };
    if (opts?.signal) {
      opts.signal.addEventListener("abort", onExternalAbort, { once: true });
    }
    let timedOut = false;
    const timeoutMs = 300_000;
    const timer = ctrl
      ? setTimeout(() => {
          timedOut = true;
          try {
            ctrl.abort();
          } catch {
            // Ignore
          }
        }, timeoutMs)
      : null;
    (timer as { unref?: () => void } | null)?.unref?.();
    const txPart = opts?.transferId ? `&transferId=${encodeURIComponent(opts.transferId)}` : "";
    const qs = `sessionId=${encodeURIComponent(sessionId)}&path=${encodeURIComponent(remotePath)}${txPart}`;
    try {
      const res = await fetch(`${this.baseUrl}/api/sftp/upload-stream?${qs}`, {
        method: "POST",
        headers,
        body,
        signal: ctrl?.signal,
      });
      const text = await res.text();
      if (!res.ok) {
        let msg = `HTTP ${res.status}${res.statusText ? `: ${res.statusText}` : ""}`;
        try {
          const parsed = parseSafeJson<{ error?: string }>(text);
          if (parsed && typeof parsed.error === "string" && parsed.error) msg = parsed.error;
        } catch {
          // Ignore non-JSON error
        }
        const err = new Error(msg) as Error & { status?: number };
        err.status = res.status;
        throw err;
      }
      const parsed = text ? parseSafeJson<{ bytes?: number }>(text) : {};
      return { bytes: typeof parsed.bytes === "number" ? parsed.bytes : 0 };
    } catch (err) {
      if (timedOut) {
        const timeoutErr = new Error(`Gateway upload timed out after ${timeoutMs}ms`) as Error & { code?: string };
        timeoutErr.code = "ETIMEDOUT";
        throw timeoutErr;
      }
      if (abortedByCaller || opts?.signal?.aborted) {
        throw createCancelledError();
      }
      throw err;
    } finally {
      if (timer !== null) clearTimeout(timer);
      if (opts?.signal) opts.signal.removeEventListener("abort", onExternalAbort);
      if (ctrl) this.activeControllers.delete(ctrl);
    }
  }

  sftpTransferRemoteToRemote(
    srcSessionId: string,
    srcPath: string,
    dstSessionId: string,
    dstPath: string,
    opts?: SftpTransferOptions
  ): Promise<{ bytes: number }> {
    return this.request(
      "/api/sftp/remote-to-remote",
      "POST",
      { srcSessionId, srcPath, dstSessionId, dstPath, transferId: opts?.transferId },
      HTTP_LONG_TIMEOUT_MS,
      opts?.signal
    );
  }

  sftpTransferDirRemoteToRemote(
    srcSessionId: string,
    srcDir: string,
    dstSessionId: string,
    dstDir: string,
    opts?: SftpTransferOptions
  ): Promise<SftpFolderTransferResult> {
    return this.request(
      "/api/sftp/remote-to-remote-dir",
      "POST",
      { srcSessionId, srcDir, dstSessionId, dstDir, transferId: opts?.transferId },
      HTTP_FOLDER_TRANSFER_TIMEOUT_MS,
      opts?.signal
    );
  }

  sftpCancelTransfer(transferId: string): Promise<{ ok: boolean; cancelled: boolean }> {
    return this.request("/api/sftp/transfers/cancel", "POST", { transferId });
  }

  localFsList(localPath?: string): Promise<{ path: string; entries: SftpEntry[] }> {
    return this.request("/api/local-fs/list", "POST", { path: localPath });
  }

  startTunnel(rule: PortForwardRule, host: SshConnectRequest["host"]): Promise<ActiveTunnelInfo> {
    return this.request("/api/tunnels/start", "POST", { rule, host }, HTTP_LONG_TIMEOUT_MS);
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
    return this.request("/api/multiexec", "POST", { targets, command }, HTTP_LONG_TIMEOUT_MS);
  }

  fetchVoxPulse(sessionId: string): Promise<VoxPulseMetrics> {
    return this.request(`/api/pulse/${encodeURIComponent(sessionId)}`);
  }

  fetchVoxPulseFleet(
    targets: VoxPulseFleetTarget[],
    signal?: AbortSignal
  ): Promise<{ items: VoxPulseFleetItem[]; collectedAt: number }> {
    return this.request("/api/pulse/fleet", "POST", { targets }, 30_000, signal);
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
    const safeSince = Number.isInteger(sinceRevision) && sinceRevision >= 0 ? sinceRevision : 0;
    return this.request(`/api/sync/${encodeURIComponent(vaultId)}/pull?since=${safeSince}`);
  }

  teamRegisterPublicKeys(keys: { x25519PublicB64: string; ed25519PublicB64: string }): Promise<{ ok: boolean }> {
    return this.request("/api/team/keys", "PUT", keys);
  }

  teamLookupUserByEmail(email: string): Promise<TeamPublicKeys> {
    return this.request(`/api/team/users/lookup?email=${encodeURIComponent(email.trim().toLowerCase())}`);
  }

  teamListVaults(): Promise<{ vaults: TeamVaultSummary[] }> {
    return this.request("/api/team/vaults");
  }

  teamCreateVault(params: {
    vaultId?: string;
    name: string;
    ownerWrappedKey: WrappedTeamVaultKey;
    initialEnvelope: SyncEnvelope;
  }): Promise<{ vault: TeamVaultSummary }> {
    return this.request("/api/team/vaults", "POST", params);
  }

  teamInviteMember(
    vaultId: string,
    params: { email: string; role: VaultRole; wrappedKey: WrappedTeamVaultKey }
  ): Promise<{ vault: TeamVaultSummary }> {
    return this.request(`/api/team/vaults/${encodeURIComponent(vaultId)}/members`, "POST", params);
  }

  teamRemoveMember(
    vaultId: string,
    userId: string,
    rotation?: {
      keyVersion: number;
      wrappedKeysByUserId: Record<string, WrappedTeamVaultKey>;
      envelope: SyncEnvelope;
    }
  ): Promise<{ vault: TeamVaultSummary }> {
    return this.request(
      `/api/team/vaults/${encodeURIComponent(vaultId)}/members/${encodeURIComponent(userId)}`,
      "DELETE",
      rotation
    );
  }

  teamPushEnvelope(vaultId: string, envelope: SyncEnvelope, keyVersion: number): Promise<{ revision: number }> {
    return this.request(`/api/team/vaults/${encodeURIComponent(vaultId)}/push`, "POST", { envelope, keyVersion });
  }

  teamDeleteVault(vaultId: string): Promise<{ deleted: boolean }> {
    return this.request(`/api/team/vaults/${encodeURIComponent(vaultId)}`, "DELETE");
  }

  checkUpdates(): Promise<UpdateCheckResult> {
    return this.request("/api/updates/latest", "GET", undefined, 8_000);
  }

  createMultiplayerRoom(sessionId: string, mode: "read-only" | "read-write"): Promise<{ roomId: string }> {
    return this.request("/api/multiplayer/rooms", "POST", { sessionId, mode });
  }

  joinMultiplayerRoom(roomId: string): void {
    this.sendWs({ type: "multiplayer-join", roomId }, true);
  }

  leaveMultiplayerRoom(roomId: string): void {
    this.sendWs({ type: "multiplayer-leave", roomId }, false);
  }

  sendMultiplayerInput(roomId: string, data: string): void {
    this.sendWs({ type: "multiplayer-stdin", roomId, data }, false);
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
      params,
      HTTP_LONG_TIMEOUT_MS
    );
  }

  async probeHosts(targets: HostProbeTarget[], timeoutMs = 3000): Promise<HostProbeResult[]> {
    const res = await this.request<{ results: HostProbeResult[] }>(
      "/api/hosts/probe",
      "POST",
      { targets, timeoutMs },
      HTTP_LONG_TIMEOUT_MS
    );
    return res.results;
  }
}
