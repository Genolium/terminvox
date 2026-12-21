import crypto from "node:crypto";
import type http from "node:http";
import type { WebSocket } from "ws";
import { parseSafeJson } from "@terminvox/core";
import type { SshConnectRequest, TerminalServerEvent } from "@terminvox/transport";
import type { AuthManager } from "./authManager.js";
import { HttpError } from "./httpUtils.js";
import type { LocalShellManager } from "./localShellManager.js";
import type { SftpManager } from "./sftpManager.js";
import type { SshManager } from "./sshManager.js";
import type { SyncStore } from "./syncStore.js";
import type { TeamStore } from "./teamStore.js";
import type { TunnelManager } from "./tunnelManager.js";

export const MAX_WS_BUFFERED_BYTES = 8 * 1024 * 1024;
export const MAX_WS_CLIENTS = 256;
export const WS_HEARTBEAT_MS = 30_000;
export const WS_AUTH_DEADLINE_MS = 10_000;
export const MAX_ROUTE_RATE_BUCKETS = 10_000;
export const MAX_SSH_CONFIG_BYTES = 2 * 1024 * 1024;
export const MAX_SESSIONS_PER_SCOPE = 32;
export const MAX_TUNNELS_PER_SCOPE = 32;

export function sha256Hex(raw: string): string {
  return crypto.createHash("sha256").update(raw, "utf8").digest("hex");
}

export function isAllowedOrigin(origin: string | undefined, requestHost?: string): boolean {
  if (!origin) return true; // Non-browser clients (Node tests, tvx CLI, curl)
  if (
    origin === "tauri://localhost" ||
    origin === "https://tauri.localhost" ||
    origin === "http://tauri.localhost" ||
    origin === "https://genolium.github.io"
  ) {
    return true;
  }
  try {
    const parsed = new URL(origin);
    if (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "::1" || parsed.hostname === "[::1]")
    ) {
      return true;
    }
    if (
      requestHost &&
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      parsed.host.toLowerCase() === requestHost.toLowerCase()
    ) {
      return true;
    }
  } catch {
    return false;
  }

  const extra = (process.env.TERMINVOX_ALLOWED_ORIGINS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return extra.includes(origin);
}

export async function readJsonBody<T>(req: http.IncomingMessage, maxBytes = 2 * 1024 * 1024): Promise<T> {
  const declaredLen = Number.parseInt(String(req.headers["content-length"] ?? "0"), 10);
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    req.resume();
    throw new HttpError(413, `Request body exceeds ${maxBytes} bytes`);
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      req.resume();
      throw new HttpError(413, `Request body exceeds ${maxBytes} bytes`);
    }
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  if (!text) return {} as T;
  try {
    return parseSafeJson<T>(text);
  } catch {
    throw new HttpError(400, "Malformed JSON payload");
  }
}

export function safeDecodeParam(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new HttpError(400, "Malformed URL parameter");
  }
}

export function stripAuditControls(raw: unknown): string {
  return String(raw ?? "").replace(/[\x00-\x1f\x7f\x80-\x9f]/g, " ").trim();
}

export function resolveClientIp(req: http.IncomingMessage): string {
  const peer = req.socket.remoteAddress || "local";
  const trustProxy = process.env.TERMINVOX_TRUST_PROXY === "1";
  if (trustProxy) {
    if (process.env.TERMINVOX_PROXY_IP_HEADER === "x-real-ip") {
      const realIp = req.headers["x-real-ip"];
      if (typeof realIp === "string" && realIp.trim()) return realIp.trim();
    }
    const xff = req.headers["x-forwarded-for"];
    if (typeof xff === "string" && xff.trim()) {
      // Rightmost non-empty entry is appended by the trusted proxy; leftmost is client-spoofable
      const parts = xff.split(",").map((p) => p.trim()).filter(Boolean);
      if (parts.length > 0) return parts[parts.length - 1];
    }
  }
  return peer;
}

const REQUEST_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;

export function resolveRequestId(req: http.IncomingMessage): string {
  const raw = req.headers["x-request-id"];
  if (typeof raw === "string" && REQUEST_ID_RE.test(raw.trim())) {
    return raw.trim();
  }
  return crypto.randomUUID();
}

export function securityHeaders(
  req: http.IncomingMessage,
  origin?: string,
  requestHost?: string,
  isApiResponse = false
): Record<string, string> {
  const trustProxy = process.env.TERMINVOX_TRUST_PROXY === "1";
  const h: Record<string, string> = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Request-Id",
    "Access-Control-Expose-Headers": "X-Request-Id, Content-Disposition",
    Vary: "Origin",
  };
  if (isApiResponse) {
    h["Content-Security-Policy"] = "default-src 'none'; frame-ancestors 'none'";
    h["Cross-Origin-Resource-Policy"] = "same-site";
  }
  if (trustProxy && req.headers["x-forwarded-proto"] === "https") {
    h["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains";
  }
  if (origin && isAllowedOrigin(origin, requestHost)) {
    h["Access-Control-Allow-Origin"] = origin;
  }
  return h;
}

export function sendJson(res: http.ServerResponse, status: number, payload: unknown, origin?: string): void {
  const reqHost = typeof res.req?.headers?.host === "string" ? res.req.headers.host : undefined;
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...securityHeaders(res.req, origin, reqHost, true),
  });
  if (res.req?.method === "HEAD") {
    res.end();
    return;
  }
  res.end(JSON.stringify(payload));
}

export interface RequestContext {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  url: URL;
  pathname: string;
  origin: string | undefined;
  reqHost: string | undefined;
  clientIp: string;
  authCtx: ReturnType<AuthManager["authenticate"]>;
  scopeKey: string;
}

export interface GatewayContext {
  syncStore: SyncStore;
  teamStore: TeamStore;
  authManager: AuthManager;
  sshManager: SshManager;
  localManager: LocalShellManager;
  sftpManager: SftpManager;
  tunnelManager: TunnelManager;
  disableHostLocal: boolean;
  requireAuth: boolean;
  serverStartedAt: number;
  clients: Map<WebSocket, string>;
  clientsByScope: Map<string, Set<WebSocket>>;
  wsTokenHashes: Map<WebSocket, string>;
  wsAlive: Map<WebSocket, boolean>;
  wsAuthFailures: WeakMap<WebSocket, number>;
  roomSubscribers: Map<string, Set<WebSocket>>;
  sessionOwners: Map<string, { scope: string; token: symbol }>;
  tunnelOwners: Map<string, string>;
  setClientScope: (ws: WebSocket, nextScope: string) => void;
  deleteClientScope: (ws: WebSocket) => void;
  countOwnedSessions: (owner: string) => number;
  disconnectWebSocketsByHashes: (revokedHashes: Set<string>, reason: string) => void;
  checkRouteRateLimit: (bucketKey: string, maxPerMinute?: number) => void;
  broadcastEvent: (ev: TerminalServerEvent, explicitScope?: string) => void;
  teardownScopeResources: (targetScope: string) => Promise<void>;
  assertSessionAccess: (sessionId: string, scopeKey: string, requireExisting?: boolean) => void;
  assertTunnelAccess: (ruleId: string, scopeKey: string) => void;
  MAX_SESSIONS_PER_SCOPE: number;
  MAX_TUNNELS_PER_SCOPE: number;
  _sshHostType?: SshConnectRequest["host"];
}
