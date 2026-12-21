import crypto from "node:crypto";
import dns from "node:dns/promises";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import zlib from "node:zlib";
import { WebSocket, WebSocketServer } from "ws";
import { EncryptedBlobSchema, parseSafeJson, SyncEnvelopeSchema, type SyncEnvelope } from "@terminvox/core";
import type {
  HostProbeResult,
  HostProbeTarget,
  LocalShellRequest,
  SshConnectRequest,
  StoredVaultPayload,
  TerminalServerEvent,
} from "@terminvox/transport";
import { AuthError, AuthManager } from "./authManager.js";
import { generateOpenSshKeypairAsync } from "./keygen.js";
import { LocalShellManager } from "./localShellManager.js";
import { SftpManager } from "./sftpManager.js";
import { isValidOpenSshPublicKey, SshHostKeyError, SshManager } from "./sshManager.js";
import { SyncStore } from "./syncStore.js";
import { classifyIpOrHost, isLoopbackOrMetadata, stripHostZone } from "./netSecurity.js";
import { TunnelManager } from "./tunnelManager.js";

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

const MAX_WS_BUFFERED_BYTES = 8 * 1024 * 1024;
const MAX_WS_CLIENTS = 256;
const WS_HEARTBEAT_MS = 30_000;
const WS_AUTH_DEADLINE_MS = 10_000;
const MAX_ROUTE_RATE_BUCKETS = 10_000;
const MAX_SSH_CONFIG_BYTES = 2 * 1024 * 1024;
const MAX_AI_RESPONSE_BYTES = 2 * 1024 * 1024;

async function readBoundedText(res: Response, maxBytes: number): Promise<string> {
  const body = res.body;
  if (!body) return "";
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new HttpError(502, "Ответ VoxAI превышает допустимый размер");
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength))).toString("utf8");
}

function sha256Hex(raw: string): string {
  return crypto.createHash("sha256").update(raw, "utf8").digest("hex");
}

function isAllowedOrigin(origin: string | undefined, requestHost?: string): boolean {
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

async function readJsonBody<T>(req: http.IncomingMessage, maxBytes = 2 * 1024 * 1024): Promise<T> {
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

function safeDecodeParam(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new HttpError(400, "Malformed URL parameter");
  }
}

function stripAuditControls(raw: unknown): string {
  return String(raw ?? "").replace(/[\x00-\x1f\x7f\x80-\x9f]/g, " ").trim();
}

function resolveClientIp(req: http.IncomingMessage): string {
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

function resolveRequestId(req: http.IncomingMessage): string {
  const raw = req.headers["x-request-id"];
  if (typeof raw === "string" && REQUEST_ID_RE.test(raw.trim())) {
    return raw.trim();
  }
  return crypto.randomUUID();
}

function securityHeaders(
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

function sendJson(res: http.ServerResponse, status: number, payload: unknown, origin?: string): void {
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

function resolveDefaultStaticDir(): string | null {
  const explicit = process.env.TERMINVOX_STATIC_DIR;
  if (explicit && fsSync.existsSync(explicit)) return path.resolve(explicit);
  const candidate = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../apps/desktop/dist");
  return fsSync.existsSync(candidate) ? candidate : null;
}

function classifyIpOrHostname(hostname: string, blockPrivate: boolean): "metadata" | "private" | null {
  const cls = classifyIpOrHost(hostname);
  if (cls === "metadata") return "metadata";
  if (!blockPrivate) return null;
  if (cls === "loopback" || cls === "private") return "private";
  return null;
}

async function assertValidEndpointUrl(rawUrl: string, disableHostLocal = false): Promise<string> {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    throw new HttpError(400, "Invalid AI endpoint URL");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    throw new HttpError(400, "Invalid AI endpoint protocol");
  }
  if (u.username || u.password) {
    throw new HttpError(400, "Endpoint URL must not contain embedded credentials");
  }

  const blockPrivate = disableHostLocal && process.env.TERMINVOX_ALLOW_PRIVATE_AI !== "1";
  const hostReason = classifyIpOrHostname(u.hostname, blockPrivate);
  if (hostReason === "metadata") {
    throw new HttpError(403, "Access to cloud metadata or link-local endpoint is forbidden");
  }
  if (hostReason === "private") {
    throw new HttpError(403, "Access to private/loopback AI endpoint is disabled on bastion host");
  }

  const cleanHost = stripHostZone(u.hostname);
  if (!net.isIP(cleanHost)) {
    try {
      const resolved = await dns.lookup(cleanHost, { all: true });
      if (resolved.length === 0 && blockPrivate) {
        throw new HttpError(403, "Unable to verify resolved AI endpoint IP in hardened mode");
      }
      for (const entry of resolved) {
        const ipReason = classifyIpOrHostname(entry.address, blockPrivate);
        if (ipReason === "metadata") {
          throw new HttpError(403, "Resolved AI endpoint points to forbidden cloud metadata/link-local address");
        }
        if (ipReason === "private") {
          throw new HttpError(403, "Resolved AI endpoint points to forbidden private/loopback address");
        }
      }
    } catch (err) {
      if (err instanceof HttpError) throw err;
      if (blockPrivate) {
        throw new HttpError(403, "Unable to verify resolved AI endpoint IP in hardened mode");
      }
    }
  }

  return `${u.origin}${u.pathname.replace(/\/+$/, "")}`;
}

export async function createGatewayServer(dataDir?: string) {
  const syncStore = new SyncStore(dataDir);
  const authManager = new AuthManager(dataDir);
  await Promise.all([syncStore.init(), authManager.init()]);

  const staticDir = resolveDefaultStaticDir();
  const disableHostLocal = process.env.TERMINVOX_DISABLE_HOST_LOCAL === "1";
  const requireAuth = process.env.TERMINVOX_REQUIRE_AUTH === "1";
  const serverStartedAt = Date.now();

  const clients = new Map<WebSocket, string>();
  const clientsByScope = new Map<string, Set<WebSocket>>();
  const wsTokenHashes = new Map<WebSocket, string>();
  const wsAlive = new Map<WebSocket, boolean>();
  const wsAuthFailures = new WeakMap<WebSocket, number>();
  const roomSubscribers = new Map<string, Set<WebSocket>>();
  const sessionOwners = new Map<string, { scope: string; token: symbol }>();
  const tunnelOwners = new Map<string, string>();
  const routeRateBuckets = new Map<string, { count: number; resetAt: number }>();
  const MAX_SESSIONS_PER_SCOPE = 32;
  const MAX_TUNNELS_PER_SCOPE = 32;

  const setClientScope = (ws: WebSocket, nextScope: string): void => {
    const prevScope = clients.get(ws);
    if (prevScope === nextScope) return;
    if (prevScope !== undefined) {
      const prevSet = clientsByScope.get(prevScope);
      if (prevSet) {
        prevSet.delete(ws);
        if (prevSet.size === 0) clientsByScope.delete(prevScope);
      }
    }
    clients.set(ws, nextScope);
    let nextSet = clientsByScope.get(nextScope);
    if (!nextSet) {
      nextSet = new Set<WebSocket>();
      clientsByScope.set(nextScope, nextSet);
    }
    nextSet.add(ws);
  };

  const deleteClientScope = (ws: WebSocket): void => {
    const prevScope = clients.get(ws);
    if (prevScope !== undefined) {
      const prevSet = clientsByScope.get(prevScope);
      if (prevSet) {
        prevSet.delete(ws);
        if (prevSet.size === 0) clientsByScope.delete(prevScope);
      }
    }
    clients.delete(ws);
  };

  const countOwnedSessions = (owner: string): number => {
    let count = 0;
    for (const entry of sessionOwners.values()) {
      if (entry.scope === owner) count += 1;
    }
    return count;
  };

  const disconnectWebSocketsByHashes = (revokedHashes: Set<string>, reason: string): void => {
    if (revokedHashes.size === 0) return;
    for (const [ws, tHash] of wsTokenHashes.entries()) {
      if (!revokedHashes.has(tHash)) continue;
      wsTokenHashes.delete(ws);
      setClientScope(ws, requireAuth ? "__unauthenticated__" : "local");
      for (const [rid, subs] of roomSubscribers.entries()) {
        subs.delete(ws);
        if (subs.size === 0) roomSubscribers.delete(rid);
      }
      try {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "auth-error", message: reason }));
          ws.close(4001, reason);
        }
      } catch {
        // Ignore
      }
    }
  };

  const checkRouteRateLimit = (bucketKey: string, maxPerMinute = 30) => {
    const now = Date.now();
    if (routeRateBuckets.size > 2000) {
      for (const [k, v] of routeRateBuckets.entries()) {
        if (now >= v.resetAt) routeRateBuckets.delete(k);
      }
    }
    if (routeRateBuckets.size >= MAX_ROUTE_RATE_BUCKETS) {
      const oldestKey = routeRateBuckets.keys().next().value;
      if (oldestKey !== undefined) routeRateBuckets.delete(oldestKey);
    }
    const cur = routeRateBuckets.get(bucketKey);
    if (!cur || now >= cur.resetAt) {
      routeRateBuckets.set(bucketKey, { count: 1, resetAt: now + 60_000 });
      return;
    }
    cur.count += 1;
    if (cur.count > maxPerMinute) {
      throw new HttpError(429, "Слишком много запросов. Повторите через минуту.");
    }
  };

  const broadcastEvent = (ev: TerminalServerEvent, explicitScope?: string) => {
    const ownerScope =
      explicitScope ?? ("sessionId" in ev && ev.sessionId ? sessionOwners.get(ev.sessionId)?.scope : undefined);
    let raw: string | null = null;

    if (ownerScope) {
      const scopeClients = clientsByScope.get(ownerScope);
      if (scopeClients) {
        for (const ws of scopeClients) {
          if (ws.readyState !== WebSocket.OPEN) continue;
          if (ws.bufferedAmount > MAX_WS_BUFFERED_BYTES) continue;
          if (raw === null) raw = JSON.stringify(ev);
          try {
            ws.send(raw);
          } catch {
            // Socket may close mid-send
          }
        }
      }
    }

    if (ev.type === "exit") {
      sessionOwners.delete(ev.sessionId);
      sftpManager.invalidateSession(ev.sessionId);
      for (const closedRoomId of syncStore.removeRoomsForSession(ev.sessionId)) {
        const subs = roomSubscribers.get(closedRoomId);
        if (subs) {
          for (const sub of subs) {
            if (sub.readyState === WebSocket.OPEN) {
              try {
                sub.send(
                  JSON.stringify({
                    type: "multiplayer-error",
                    roomId: closedRoomId,
                    message: "Сессия завершена",
                  })
                );
              } catch {
                // Ignore
              }
            }
          }
          roomSubscribers.delete(closedRoomId);
        }
      }
    }
    if (ev.type === "data") {
      const matchingRooms = syncStore.recordRoomOutput(ev.sessionId, ev.data);
      for (const room of matchingRooms) {
        const subs = roomSubscribers.get(room.roomId);
        if (!subs) continue;
        const mpRaw = JSON.stringify({ type: "multiplayer-data", roomId: room.roomId, data: ev.data });
        for (const ws of subs) {
          if (ws.readyState === WebSocket.OPEN && ws.bufferedAmount <= MAX_WS_BUFFERED_BYTES) {
            try {
              ws.send(mpRaw);
            } catch {
              // Ignore
            }
          }
        }
      }
    }
  };

  const sshManager = new SshManager(broadcastEvent);
  const localManager = new LocalShellManager(broadcastEvent);
  const sftpManager = new SftpManager(sshManager, broadcastEvent);
  const tunnelManager = new TunnelManager({ bastionMode: disableHostLocal });

  const teardownScopeResources = async (targetScope: string) => {
    const ownedSids: string[] = [];
    for (const [sid, entry] of sessionOwners.entries()) {
      if (entry.scope === targetScope) ownedSids.push(sid);
    }
    for (const sid of ownedSids) {
      sshManager.close(sid);
      localManager.close(sid);
      sftpManager.invalidateSession(sid);
      sessionOwners.delete(sid);
      for (const closedRoomId of syncStore.removeRoomsForSession(sid)) {
        const subs = roomSubscribers.get(closedRoomId);
        if (subs) {
          for (const sub of subs) {
            if (sub.readyState === WebSocket.OPEN) {
              try {
                sub.send(JSON.stringify({ type: "multiplayer-error", roomId: closedRoomId, message: "Владелец вышел из аккаунта" }));
              } catch {
                // Ignore
              }
            }
          }
          roomSubscribers.delete(closedRoomId);
        }
      }
    }
    const ownedTunnels: string[] = [];
    for (const [tid, owner] of tunnelOwners.entries()) {
      if (owner === targetScope) ownedTunnels.push(tid);
    }
    for (const tid of ownedTunnels) {
      await tunnelManager.stop(tid).catch(() => {});
      tunnelOwners.delete(tid);
    }
  };

  const assertSessionAccess = (sessionId: string, scopeKey: string, requireExisting = false) => {
    const owner = sessionOwners.get(sessionId);
    if (requireExisting && !owner) {
      throw new HttpError(404, "Активная сессия не найдена");
    }
    if (owner && owner.scope !== scopeKey) {
      throw new HttpError(403, "Доступ к чужой сессии запрещён");
    }
  };

  const assertTunnelAccess = (ruleId: string, scopeKey: string) => {
    const owner = tunnelOwners.get(ruleId);
    if (owner && owner !== scopeKey) {
      throw new HttpError(403, "Доступ к чужому туннелю запрещён");
    }
  };

  const server = http.createServer(async (req, res) => {
    const reqStartedAt = performance.now();
    const reqId = resolveRequestId(req);
    res.setHeader("X-Request-Id", reqId);
    let logScope = "local";
    let logPath = "/";
    if (process.env.TERMINVOX_LOG_JSON === "1") {
      res.once("finish", () => {
        try {
          process.stdout.write(
            JSON.stringify({
              ts: new Date().toISOString(),
              reqId,
              method: req.method,
              path: logPath,
              status: res.statusCode,
              durationMs: Math.max(0, Math.round(performance.now() - reqStartedAt)),
              scope: logScope === "local" ? "local" : sha256Hex(logScope).slice(0, 12),
            }) + "\n"
          );
        } catch {
          // Ignore stdout pipe errors
        }
      });
    }
    const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
    const reqHost = typeof req.headers.host === "string" ? req.headers.host : undefined;
    if (!isAllowedOrigin(origin, reqHost)) {
      sendJson(res, 403, { error: "Origin not allowed by CORS policy" });
      return;
    }

    if (req.method === "OPTIONS") {
      res.writeHead(204, securityHeaders(req, origin, reqHost, true));
      res.end();
      return;
    }

    try {
      let url: URL;
      try {
        url = new URL(req.url || "/", "http://127.0.0.1");
      } catch {
        throw new HttpError(400, "Malformed request URL");
      }
      const pathname = url.pathname;
      logPath = pathname;
      const clientIp = resolveClientIp(req);
      const authCtx = authManager.authenticate(req.headers.authorization);
      const scopeKey = authCtx ? authCtx.user.id : "local";
      logScope = scopeKey;

      // Static Web / PWA asset hosting on non-API routes
      if ((req.method === "GET" || req.method === "HEAD") && !pathname.startsWith("/api/") && pathname !== "/ws") {
        if (!staticDir) {
          sendJson(res, 404, { error: "Not found" }, origin);
          return;
        }
        let decodedPathname: string;
        try {
          decodedPathname = decodeURIComponent(pathname);
        } catch {
          sendJson(res, 400, { error: "Malformed URL path" }, origin);
          return;
        }
        const relPath = decodedPathname === "/" ? "index.html" : decodedPathname.replace(/^\/+/, "");
        const resolved = path.resolve(staticDir, relPath);
        const safeBase = staticDir.endsWith(path.sep) ? staticDir : staticDir + path.sep;
        if (resolved !== staticDir && !resolved.startsWith(safeBase)) {
          sendJson(res, 403, { error: "Forbidden path" }, origin);
          return;
        }
        let targetFile = resolved;
        let isHtml = targetFile.endsWith(".html");
        let targetStat: Awaited<ReturnType<typeof fs.stat>> | null = null;
        try {
          const st = await fs.stat(targetFile);
          if (st.isFile()) {
            const [realBase, realTarget] = await Promise.all([fs.realpath(staticDir), fs.realpath(targetFile)]);
            const safeRealBase = realBase.endsWith(path.sep) ? realBase : realBase + path.sep;
            if (realTarget !== realBase && !realTarget.startsWith(safeRealBase)) {
              sendJson(res, 403, { error: "Forbidden path" }, origin);
              return;
            }
            targetFile = realTarget;
            targetStat = st;
          }
        } catch {
          // Fallback to SPA index.html
        }
        if (!targetStat) {
          targetFile = path.join(staticDir, "index.html");
          isHtml = true;
        }
        try {
          const st = targetStat ?? (await fs.stat(targetFile));
          const ext = path.extname(targetFile).toLowerCase();
          const etag = `W/"${st.size}-${Math.trunc(st.mtimeMs)}"`;
          const headers: Record<string, string> = {
            "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
            "Content-Length": String(st.size),
            ETag: etag,
            "Cache-Control": targetFile.includes(`${path.sep}assets${path.sep}`)
              ? "public, max-age=31536000, immutable"
              : "no-cache",
            ...securityHeaders(req, origin, reqHost, false),
          };
          if (isHtml) {
            headers["Content-Security-Policy"] =
              "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self' http: https: ws: wss:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'";
          } else if (ext === ".svg") {
            headers["Content-Security-Policy"] = "default-src 'none'; style-src 'unsafe-inline'";
          }
          if (req.headers["if-none-match"] === etag) {
            res.writeHead(304, headers);
            res.end();
            return;
          }
          if (req.method === "HEAD") {
            res.writeHead(200, headers);
            res.end();
            return;
          }
          const data = await fs.readFile(targetFile);
          const acceptEncoding = typeof req.headers["accept-encoding"] === "string" ? req.headers["accept-encoding"] : "";
          const compressible =
            st.size > 1024 && (ext === ".html" || ext === ".js" || ext === ".css" || ext === ".svg" || ext === ".json" || ext === ".webmanifest");
          if (compressible && /\bgzip\b/i.test(acceptEncoding)) {
            const gz = await gzipAsync(data);
            headers["Content-Encoding"] = "gzip";
            headers["Vary"] = headers["Vary"] ? `${headers["Vary"]}, Accept-Encoding` : "Accept-Encoding";
            headers["Content-Length"] = String(gz.length);
            res.writeHead(200, headers);
            res.end(gz);
            return;
          }
          res.writeHead(200, headers);
          res.end(data);
          return;
        } catch {
          sendJson(res, 404, { error: "Static file not found" }, origin);
          return;
        }
      }

      if ((req.method === "GET" || req.method === "HEAD") && pathname === "/api/health") {
        sendJson(
          res,
          200,
          {
            ok: true,
            version: "2.9.0",
            platform: process.platform,
            cwd: disableHostLocal ? "/" : os.homedir(),
            hostLocalDisabled: disableHostLocal,
            authRequired: requireAuth,
          },
          origin
        );
        return;
      }

      if (req.method === "POST" && pathname === "/api/auth/register") {
        const b = await readJsonBody<{ email: string; password: string; displayName?: string; deviceName?: string }>(req);
        const { evictedTokenHashes, ...session } = await authManager.register(b, clientIp);
        if (evictedTokenHashes.length > 0) {
          disconnectWebSocketsByHashes(new Set(evictedTokenHashes), "Session limit evicted");
        }
        await syncStore.appendAudit(session.user.id, {
          actorEmail: session.user.email,
          action: "auth.register",
          target: typeof b.deviceName === "string" ? b.deviceName : "desktop",
        });
        sendJson(res, 200, session, origin);
        return;
      }

      if (req.method === "POST" && pathname === "/api/auth/login") {
        const b = await readJsonBody<{ email: string; password: string; deviceName?: string }>(req);
        const { evictedTokenHashes, ...session } = await authManager.login(b, clientIp);
        if (evictedTokenHashes.length > 0) {
          disconnectWebSocketsByHashes(new Set(evictedTokenHashes), "Session limit evicted");
        }
        await syncStore.appendAudit(session.user.id, {
          actorEmail: session.user.email,
          action: "auth.login",
          target: typeof b.deviceName === "string" ? b.deviceName : "desktop",
        });
        sendJson(res, 200, session, origin);
        return;
      }

      if (req.method === "GET" && pathname === "/api/auth/me") {
        if (!authCtx) {
          sendJson(res, 401, { error: "Необходима авторизация" }, origin);
          return;
        }
        sendJson(
          res,
          200,
          {
            user: authCtx.user,
            devices: authManager.listUserDevices(authCtx.user.id, authCtx.token),
          },
          origin
        );
        return;
      }

      if (req.method === "POST" && pathname === "/api/auth/logout") {
        if (authCtx) {
          const revokedHash = sha256Hex(authCtx.token);
          await syncStore.appendAudit(authCtx.user.id, {
            actorEmail: authCtx.user.email,
            action: "auth.logout",
            target: "session",
          });
          await authManager.logout(authCtx.token);
          disconnectWebSocketsByHashes(new Set([revokedHash]), "Logged out");
          if (!authManager.hasActiveSessionsForUser(authCtx.user.id)) {
            await teardownScopeResources(authCtx.user.id);
          }
        }
        sendJson(res, 200, { ok: true }, origin);
        return;
      }

      if (req.method === "POST" && pathname === "/api/auth/logout-all") {
        if (!authCtx) {
          sendJson(res, 401, { error: "Необходима авторизация" }, origin);
          return;
        }
        const revokedHashes = await authManager.logoutAll(authCtx.user.id, authCtx.token);
        await syncStore.appendAudit(authCtx.user.id, {
          actorEmail: authCtx.user.email,
          action: "auth.logout_all",
          target: `${revokedHashes.length} sessions`,
        });
        disconnectWebSocketsByHashes(new Set(revokedHashes), "Session revoked");
        sendJson(res, 200, { ok: true, revoked: revokedHashes.length }, origin);
        return;
      }

      if (req.method === "DELETE" && pathname.startsWith("/api/auth/sessions/")) {
        if (!authCtx) {
          sendJson(res, 401, { error: "Необходима авторизация" }, origin);
          return;
        }
        const targetSessionId = safeDecodeParam(pathname.slice("/api/auth/sessions/".length));
        const revokedHash = await authManager.revokeSessionById(authCtx.user.id, targetSessionId);
        if (!revokedHash) {
          sendJson(res, 404, { error: "Сессия устройства не найдена" }, origin);
          return;
        }
        await syncStore.appendAudit(authCtx.user.id, {
          actorEmail: authCtx.user.email,
          action: "auth.revoke_device",
          target: stripAuditControls(targetSessionId).slice(0, 64),
        });
        disconnectWebSocketsByHashes(new Set([revokedHash]), "Session revoked");
        sendJson(res, 200, { revoked: true }, origin);
        return;
      }

      // Enforce authentication on all remaining API routes when TERMINVOX_REQUIRE_AUTH=1
      if (requireAuth && !authCtx) {
        sendJson(res, 401, { error: "Необходима авторизация VoxSync" }, origin);
        return;
      }

      if (req.method === "GET" && pathname === "/api/metrics") {
        const activeTunnels = tunnelManager
          .list()
          .filter((t) => (tunnelOwners.get(t.ruleId) ?? "local") === scopeKey).length;
        sendJson(
          res,
          200,
          {
            ok: true,
            version: "2.9.0",
            uptimeSec: Math.max(0, Math.floor((Date.now() - serverStartedAt) / 1000)),
            scopeSessions: countOwnedSessions(scopeKey),
            activeTunnels,
            wsClients: clientsByScope.get(scopeKey)?.size ?? 0,
            memoryRssMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
            nodeVersion: process.version,
          },
          origin
        );
        return;
      }

      if (req.method === "GET" && pathname === "/api/audit") {
        sendJson(res, 200, { logs: syncStore.listAudits(scopeKey) }, origin);
        return;
      }

      if (req.method === "POST" && pathname === "/api/audit") {
        checkRouteRateLimit(`audit:${scopeKey}:${clientIp}`, 60);
        const b = await readJsonBody<{ action: string; target: string }>(req);
        const safeAction = stripAuditControls(b.action).slice(0, 64);
        const safeTarget = stripAuditControls(b.target).slice(0, 256);
        if (!safeAction) {
          throw new HttpError(400, "Укажите корректное событие аудита");
        }
        await syncStore.appendAudit(scopeKey, {
          actorEmail: authCtx?.user.email ?? "local-device",
          action: safeAction,
          target: safeTarget,
        });
        sendJson(res, 200, { ok: true }, origin);
        return;
      }

      if (req.method === "POST" && pathname === "/api/sessions/ssh") {
        checkRouteRateLimit(`ssh:${scopeKey}:${clientIp}`, 60);
        const body = await readJsonBody<SshConnectRequest>(req);
        if (!body || typeof body.sessionId !== "string" || !body.sessionId.trim() || !body.host?.address) {
          throw new HttpError(400, "Укажите sessionId и адрес хоста");
        }
        assertSessionAccess(body.sessionId, scopeKey);
        const safeHost = await assertAllowedSshTarget(body.host, disableHostLocal);
        if (!sessionOwners.has(body.sessionId) && countOwnedSessions(scopeKey) >= MAX_SESSIONS_PER_SCOPE) {
          throw new HttpError(429, `Превышен лимит одновременных терминальных сессий (${MAX_SESSIONS_PER_SCOPE})`);
        }
        const ownerToken = Symbol(body.sessionId);
        sessionOwners.set(body.sessionId, { scope: scopeKey, token: ownerToken });
        try {
          const info = await sshManager.openSession({ ...body, host: safeHost });
          sendJson(res, 200, info, origin);
        } catch (err) {
          if (!sshManager.getSession(body.sessionId) && sessionOwners.get(body.sessionId)?.token === ownerToken) {
            sessionOwners.delete(body.sessionId);
          }
          throw err;
        }
        return;
      }

      if (req.method === "POST" && pathname === "/api/sessions/local") {
        if (disableHostLocal) {
          throw new HttpError(403, "Локальный шелл сервера отключён в облачном Bastion-режиме");
        }
        const body = await readJsonBody<LocalShellRequest>(req);
        if (!body || typeof body.sessionId !== "string" || !body.sessionId.trim()) {
          throw new HttpError(400, "Укажите sessionId");
        }
        assertSessionAccess(body.sessionId, scopeKey);
        if (!sessionOwners.has(body.sessionId) && countOwnedSessions(scopeKey) >= MAX_SESSIONS_PER_SCOPE) {
          throw new HttpError(429, `Превышен лимит одновременных терминальных сессий (${MAX_SESSIONS_PER_SCOPE})`);
        }
        const ownerToken = Symbol(body.sessionId);
        sessionOwners.set(body.sessionId, { scope: scopeKey, token: ownerToken });
        try {
          const info = localManager.openSession(body);
          sendJson(res, 200, info, origin);
        } catch (err) {
          if (sessionOwners.get(body.sessionId)?.token === ownerToken) {
            sessionOwners.delete(body.sessionId);
          }
          throw err;
        }
        return;
      }

      if (req.method === "DELETE" && pathname.startsWith("/api/sessions/")) {
        const id = safeDecodeParam(pathname.slice("/api/sessions/".length));
        assertSessionAccess(id, scopeKey);
        const closingEntry = sessionOwners.get(id);
        const hadSsh = sshManager.close(id);
        localManager.close(id);
        sftpManager.invalidateSession(id);
        const removedRoomIds = syncStore.removeRoomsForSession(id);
        for (const rId of removedRoomIds) {
          const subs = roomSubscribers.get(rId);
          if (subs) {
            for (const sub of subs) {
              if (sub.readyState === WebSocket.OPEN) {
                sub.send(
                  JSON.stringify({
                    type: "multiplayer-error",
                    roomId: rId,
                    message: "Трансляция завершена владельцем",
                  })
                );
              }
            }
            roomSubscribers.delete(rId);
          }
        }
        if (hadSsh && closingEntry) {
          // Only remove ownership if a new session with the same ID hasn't been created since
          setTimeout(() => {
            if (sessionOwners.get(id)?.token === closingEntry.token) {
              sessionOwners.delete(id);
            }
          }, 1500).unref();
        } else if (closingEntry) {
          sessionOwners.delete(id);
        }
        sendJson(res, 200, { closed: true }, origin);
        return;
      }

      if (req.method === "POST" && pathname === "/api/sftp/list") {
        const b = await readJsonBody<{ sessionId: string; path: string }>(req);
        assertSessionAccess(b.sessionId, scopeKey, true);
        sendJson(res, 200, await sftpManager.listRemote(b.sessionId, b.path), origin);
        return;
      }
      if (req.method === "POST" && pathname === "/api/sftp/read") {
        const b = await readJsonBody<{ sessionId: string; path: string; encoding?: "utf8" | "base64" }>(req);
        assertSessionAccess(b.sessionId, scopeKey, true);
        sendJson(res, 200, await sftpManager.readRemoteFile(b.sessionId, b.path, b.encoding ?? "utf8"), origin);
        return;
      }
      if (req.method === "POST" && pathname === "/api/sftp/write") {
        const b = await readJsonBody<{
          sessionId: string;
          path: string;
          content: string;
          useSudo?: boolean;
          encoding?: "utf8" | "base64";
        }>(req, 24 * 1024 * 1024);
        assertSessionAccess(b.sessionId, scopeKey, true);
        await sftpManager.writeRemoteFile(b.sessionId, b.path, b.content, Boolean(b.useSudo), b.encoding ?? "utf8");
        sendJson(res, 200, { ok: true }, origin);
        return;
      }
      if (req.method === "POST" && pathname === "/api/sftp/mkdir") {
        const b = await readJsonBody<{ sessionId: string; path: string }>(req);
        assertSessionAccess(b.sessionId, scopeKey, true);
        await sftpManager.mkdir(b.sessionId, b.path);
        sendJson(res, 200, { ok: true }, origin);
        return;
      }
      if (req.method === "POST" && pathname === "/api/sftp/delete") {
        const b = await readJsonBody<{ sessionId: string; path: string; isDir: boolean }>(req);
        assertSessionAccess(b.sessionId, scopeKey, true);
        await sftpManager.delete(b.sessionId, b.path, b.isDir);
        void syncStore
          .appendAudit(scopeKey, {
            actorEmail: authCtx?.user.email ?? "local-device",
            action: "sftp.delete",
            target: stripAuditControls(`${b.isDir ? "dir:" : "file:"}${b.path}`).slice(0, 256),
          })
          .catch(() => {});
        sendJson(res, 200, { ok: true }, origin);
        return;
      }
      if (req.method === "POST" && pathname === "/api/sftp/rename") {
        const b = await readJsonBody<{ sessionId: string; oldPath: string; newPath: string }>(req);
        assertSessionAccess(b.sessionId, scopeKey, true);
        await sftpManager.rename(b.sessionId, b.oldPath, b.newPath);
        sendJson(res, 200, { ok: true }, origin);
        return;
      }
      if (req.method === "POST" && pathname === "/api/sftp/chmod") {
        const b = await readJsonBody<{ sessionId: string; path: string; octalMode: string }>(req);
        assertSessionAccess(b.sessionId, scopeKey, true);
        await sftpManager.chmod(b.sessionId, b.path, b.octalMode);
        sendJson(res, 200, { ok: true }, origin);
        return;
      }
      if (req.method === "POST" && pathname === "/api/sftp/upload-local") {
        if (disableHostLocal) throw new HttpError(403, "Доступ к ФС хоста отключён");
        const b = await readJsonBody<{ sessionId: string; localPath: string; remotePath: string }>(req);
        assertSessionAccess(b.sessionId, scopeKey, true);
        sendJson(res, 200, await sftpManager.uploadLocal(b.sessionId, b.localPath, b.remotePath), origin);
        return;
      }
      if (req.method === "POST" && pathname === "/api/sftp/download-local") {
        if (disableHostLocal) throw new HttpError(403, "Доступ к ФС хоста отключён");
        const b = await readJsonBody<{ sessionId: string; remotePath: string; localPath: string }>(req);
        assertSessionAccess(b.sessionId, scopeKey, true);
        sendJson(res, 200, await sftpManager.downloadLocal(b.sessionId, b.remotePath, b.localPath), origin);
        return;
      }
      if (req.method === "POST" && pathname === "/api/sftp/remote-to-remote") {
        const b = await readJsonBody<{ srcSessionId: string; srcPath: string; dstSessionId: string; dstPath: string }>(req);
        assertSessionAccess(b.srcSessionId, scopeKey, true);
        assertSessionAccess(b.dstSessionId, scopeKey, true);
        sendJson(res, 200, await sftpManager.transferRemoteToRemote(b.srcSessionId, b.srcPath, b.dstSessionId, b.dstPath), origin);
        return;
      }
      if (req.method === "GET" && pathname === "/api/sftp/download-stream") {
        const sessionId = url.searchParams.get("sessionId") || "";
        const remotePath = url.searchParams.get("path") || "";
        assertSessionAccess(sessionId, scopeKey, true);
        const { fileName, size, stream } = await sftpManager.openRemoteReadStream(sessionId, remotePath);
        const safeFileName = fileName.replace(/[\r\n"\\]/g, "_");
        const onClientClose = () => {
          if (!res.writableEnded) {
            stream.destroy();
          }
        };
        req.once("close", onClientClose);
        res.writeHead(200, {
          "Content-Type": "application/octet-stream",
          "Content-Length": String(size),
          "Content-Disposition": `attachment; filename="${safeFileName}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
          "Cache-Control": "no-store",
          ...securityHeaders(req, origin, reqHost, true),
        });
        try {
          await pipeline(stream, res);
        } catch {
          if (!res.writableEnded) res.destroy();
        } finally {
          req.off("close", onClientClose);
        }
        return;
      }
      if (req.method === "POST" && pathname === "/api/sftp/upload-stream") {
        const sessionId = url.searchParams.get("sessionId") || "";
        const remotePath = url.searchParams.get("path") || "";
        assertSessionAccess(sessionId, scopeKey, true);
        const maxStreamBytes = 512 * 1024 * 1024;
        const rawLen = Number.parseInt(String(req.headers["content-length"] ?? ""), 10);
        if (Number.isFinite(rawLen) && rawLen > maxStreamBytes) {
          req.resume();
          throw new HttpError(413, `Upload exceeds ${maxStreamBytes} bytes`);
        }
        const expectedSize = Number.isFinite(rawLen) && rawLen >= 0 ? rawLen : undefined;
        const result = await sftpManager.writeRemoteStream(sessionId, remotePath, req, expectedSize);
        sendJson(res, 200, { ok: true, bytes: result.bytes }, origin);
        return;
      }
      if (req.method === "POST" && pathname === "/api/local-fs/list") {
        if (disableHostLocal) throw new HttpError(403, "Просмотр ФС шлюза отключён в облачном режиме");
        const b = await readJsonBody<{ path?: string }>(req);
        sendJson(res, 200, await sftpManager.listLocal(b.path), origin);
        return;
      }

      if (req.method === "GET" && pathname === "/api/tunnels") {
        const visible = tunnelManager.list().filter((t) => (tunnelOwners.get(t.ruleId) ?? "local") === scopeKey);
        sendJson(res, 200, visible, origin);
        return;
      }
      if (req.method === "POST" && pathname === "/api/tunnels/start") {
        const b = await readJsonBody<{ rule: Parameters<TunnelManager["start"]>[0]; host: SshConnectRequest["host"] }>(req);
        if (!b?.rule?.id || !b?.host?.address) {
          throw new HttpError(400, "Укажите rule.id и host.address для запуска туннеля");
        }
        assertTunnelAccess(b.rule.id, scopeKey);
        const safeHost = await assertAllowedSshTarget(b.host, disableHostLocal);
        if (!tunnelOwners.has(b.rule.id)) {
          let ownedTunnels = 0;
          for (const tOwner of tunnelOwners.values()) {
            if (tOwner === scopeKey) ownedTunnels += 1;
          }
          if (ownedTunnels >= MAX_TUNNELS_PER_SCOPE) {
            throw new HttpError(429, `Превышен лимит активных туннелей на пользователя (${MAX_TUNNELS_PER_SCOPE})`);
          }
        }
        tunnelOwners.set(b.rule.id, scopeKey);
        try {
          const started = await tunnelManager.start(b.rule, safeHost);
          void syncStore
            .appendAudit(scopeKey, {
              actorEmail: authCtx?.user.email ?? "local-device",
              action: "tunnel.start",
              target: stripAuditControls(`${b.rule.direction} ${b.rule.localPort} -> ${b.host.address}`).slice(0, 256),
            })
            .catch(() => {});
          sendJson(res, 200, started, origin);
        } catch (err) {
          if (!tunnelManager.list().some((t) => t.ruleId === b.rule.id)) {
            tunnelOwners.delete(b.rule.id);
          }
          throw err;
        }
        return;
      }
      if (req.method === "DELETE" && pathname.startsWith("/api/tunnels/")) {
        const id = safeDecodeParam(pathname.slice("/api/tunnels/".length));
        assertTunnelAccess(id, scopeKey);
        await tunnelManager.stop(id);
        tunnelOwners.delete(id);
        sendJson(res, 200, { stopped: true }, origin);
        return;
      }

      if (req.method === "POST" && pathname === "/api/keys/generate") {
        checkRouteRateLimit(`keygen:${scopeKey}:${clientIp}`, 20);
        const b = await readJsonBody<{ algorithm: string; comment?: string }>(req);
        if (b?.algorithm !== "ed25519" && b?.algorithm !== "rsa" && b?.algorithm !== "ecdsa") {
          throw new HttpError(400, "Недопустимый алгоритм ключа (поддерживаются ed25519, rsa, ecdsa)");
        }
        const safeComment =
          typeof b.comment === "string"
            ? b.comment.replace(/[^a-zA-Z0-9._@+\- ]/g, "").trim().slice(0, 64) || undefined
            : undefined;
        sendJson(res, 200, await generateOpenSshKeypairAsync(b.algorithm, safeComment), origin);
        return;
      }
      if (req.method === "POST" && pathname === "/api/keys/copy-id") {
        checkRouteRateLimit(`copy-id:${scopeKey}:${clientIp}`, 20);
        const b = await readJsonBody<{ host: SshConnectRequest["host"]; publicKey: string }>(req);
        if (!b?.host?.address || typeof b?.publicKey !== "string") {
          throw new HttpError(400, "Укажите host и publicKey");
        }
        if (!isValidOpenSshPublicKey(b.publicKey)) {
          throw new HttpError(400, "Некорректный формат публичного OpenSSH-ключа");
        }
        const safeHost = await assertAllowedSshTarget(b.host, disableHostLocal);
        await sshManager.copyPublicKey(safeHost, b.publicKey);
        void syncStore
          .appendAudit(scopeKey, {
            actorEmail: authCtx?.user.email ?? "local-device",
            action: "key.copy_id",
            target: stripAuditControls(`${b.host.username}@${b.host.address}:${b.host.port}`).slice(0, 256),
          })
          .catch(() => {});
        sendJson(res, 200, { ok: true }, origin);
        return;
      }
      if (req.method === "GET" && pathname === "/api/import/ssh-config") {
        if (disableHostLocal) {
          sendJson(res, 200, { raw: "", path: "~/.ssh/config" }, origin);
          return;
        }
        const cfgPath = path.join(os.homedir(), ".ssh", "config");
        let raw = "";
        try {
          const st = await fs.stat(cfgPath);
          if (!st.isFile() || st.size > MAX_SSH_CONFIG_BYTES) {
            throw new HttpError(400, "Файл ~/.ssh/config не является обычным файлом или превышает 2 МБ");
          }
          raw = await fs.readFile(cfgPath, "utf8");
        } catch (err) {
          if (err instanceof HttpError) throw err;
          raw = "";
        }
        sendJson(res, 200, { raw, path: cfgPath }, origin);
        return;
      }

      if (req.method === "POST" && pathname === "/api/multiexec") {
        checkRouteRateLimit(`multiexec:${scopeKey}:${clientIp}`, 20);
        const b = await readJsonBody<{
          targets: Array<{ hostId: string; label: string; host: SshConnectRequest["host"] }>;
          command: string;
        }>(req);
        if (!Array.isArray(b?.targets) || typeof b?.command !== "string") {
          throw new HttpError(400, "Укажите targets и command");
        }
        if (b.targets.length > 50) {
          throw new HttpError(400, "Максимум 50 хостов за один запуск MultiExec");
        }
        const safeTargets: typeof b.targets = [];
        for (const tgt of b.targets) {
          if (!tgt || !tgt.host?.address) {
            throw new HttpError(400, "Некорректная цель в списке MultiExec");
          }
          const safeHost = await assertAllowedSshTarget(tgt.host, disableHostLocal);
          safeTargets.push({ ...tgt, host: safeHost });
        }
        const results = await sshManager.runMultiExec(safeTargets, b.command);
        void syncStore
          .appendAudit(scopeKey, {
            actorEmail: authCtx?.user.email ?? "local-device",
            action: "multiexec.run",
            target: stripAuditControls(`${b.targets.length} hosts: ${b.command}`).slice(0, 256),
          })
          .catch(() => {});
        sendJson(res, 200, results, origin);
        return;
      }

      if (req.method === "GET" && pathname.startsWith("/api/pulse/")) {
        const sessionId = safeDecodeParam(pathname.slice("/api/pulse/".length));
        assertSessionAccess(sessionId, scopeKey, true);
        sendJson(res, 200, await sshManager.fetchVoxPulse(sessionId), origin);
        return;
      }

      if (req.method === "GET" && pathname === "/api/vault") {
        sendJson(res, 200, { vault: await syncStore.loadVault(scopeKey) }, origin);
        return;
      }
      if (req.method === "PUT" && pathname === "/api/vault") {
        const body = await readJsonBody<StoredVaultPayload>(req, 10 * 1024 * 1024);
        const validBlob = body?.blob ? EncryptedBlobSchema.safeParse(body.blob) : null;
        if (
          !body ||
          typeof body.saltB64 !== "string" ||
          body.saltB64.length < 4 ||
          body.saltB64.length > 256 ||
          !validBlob?.success
        ) {
          throw new HttpError(400, "Некорректный формат зашифрованного сейфа");
        }
        await syncStore.saveVault({ ...body, blob: validBlob.data }, scopeKey);
        sendJson(res, 200, { ok: true }, origin);
        return;
      }
      if (req.method === "DELETE" && pathname === "/api/vault") {
        await syncStore.deleteVault(scopeKey);
        sendJson(res, 200, { deleted: true }, origin);
        return;
      }

      if (req.method === "POST" && /^\/api\/sync\/([^/]+)\/push$/.test(pathname)) {
        const vaultId = safeDecodeParam(pathname.split("/")[3]);
        const rawEnv = await readJsonBody<SyncEnvelope>(req, 10 * 1024 * 1024);
        const validated = SyncEnvelopeSchema.safeParse(rawEnv);
        if (!validated.success) {
          throw new HttpError(400, "Некорректный конверт синхронизации");
        }
        let revision: number;
        try {
          revision = await syncStore.pushEnvelope(vaultId, validated.data, scopeKey);
        } catch (err) {
          if (err instanceof Error && err.message.includes("quota exceeded")) {
            throw new HttpError(429, err.message);
          }
          throw err;
        }
        broadcastEvent({ type: "sync-update", vaultId, revision }, scopeKey);
        sendJson(res, 200, { revision }, origin);
        return;
      }
      if (req.method === "GET" && /^\/api\/sync\/([^/]+)\/pull$/.test(pathname)) {
        const vaultId = safeDecodeParam(pathname.split("/")[3]);
        const since = Number.parseInt(url.searchParams.get("since") ?? "0", 10) || 0;
        sendJson(res, 200, syncStore.pullEnvelopes(vaultId, Math.max(0, since), scopeKey), origin);
        return;
      }

      if (req.method === "POST" && pathname === "/api/multiplayer/rooms") {
        checkRouteRateLimit(`mp-room:${scopeKey}:${clientIp}`, 30);
        const b = await readJsonBody<{ sessionId: string; mode: "read-only" | "read-write" }>(req);
        if (!b?.sessionId || (b.mode !== "read-only" && b.mode !== "read-write")) {
          throw new HttpError(400, "Укажите sessionId и корректный mode (read-only | read-write)");
        }
        assertSessionAccess(b.sessionId, scopeKey, true);
        const { room, evictedRoomIds } = syncStore.createRoom(b.sessionId, b.mode, scopeKey);
        for (const evId of evictedRoomIds) {
          const subs = roomSubscribers.get(evId);
          if (subs) {
            for (const sub of subs) {
              if (sub.readyState === WebSocket.OPEN) {
                sub.send(
                  JSON.stringify({
                    type: "multiplayer-error",
                    roomId: evId,
                    message: "Комната закрыта из-за истечения срока или лимита комнат",
                  })
                );
              }
            }
            roomSubscribers.delete(evId);
          }
        }
        sendJson(res, 200, { roomId: room.roomId }, origin);
        return;
      }

      if (req.method === "POST" && pathname === "/api/ai/command") {
        checkRouteRateLimit(`ai:${scopeKey}:${clientIp}`, 30);
        const b = await readJsonBody<{
          provider: "gemini" | "openai" | "ollama";
          apiKey?: string;
          endpoint?: string;
          model?: string;
          prompt: string;
          osHint?: string;
          terminalTail?: string;
        }>(req);
        if (!b || typeof b.prompt !== "string" || !b.prompt.trim()) {
          throw new HttpError(400, "Укажите текстовый запрос prompt");
        }
        const result = await resolveVoxAi(b, disableHostLocal);
        sendJson(res, 200, result, origin);
        return;
      }

      if (req.method === "POST" && pathname === "/api/hosts/probe") {
        checkRouteRateLimit(`probe:${scopeKey}:${clientIp}`, 30);
        const b = await readJsonBody<{ targets: HostProbeTarget[]; timeoutMs?: number }>(req);
        if (!b || !Array.isArray(b.targets) || b.targets.length === 0) {
          throw new HttpError(400, "Укажите список целей для проверки");
        }
        const safeTimeout = Math.max(500, Math.min(5000, Math.round(Number(b.timeoutMs) || 3000)));
        const slice = b.targets.slice(0, 25);
        const results = await Promise.all(
          slice.map((t) => probeSingleHost(t, safeTimeout, disableHostLocal))
        );
        sendJson(res, 200, { results }, origin);
        return;
      }

      sendJson(res, 404, { error: "Not found" }, origin);
    } catch (err) {
      if (res.headersSent || res.writableEnded) return;
      if (err instanceof HttpError) {
        sendJson(res, err.status, { error: err.message }, origin);
        return;
      }
      if (err instanceof AuthError) {
        sendJson(res, err.status, { error: err.message }, origin);
        return;
      }
      if (err instanceof SshHostKeyError) {
        sendJson(
          res,
          409,
          {
            error: err.message,
            code: err.code,
            fingerprintSha256: err.fingerprintSha256,
          },
          origin
        );
        return;
      }
      sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) }, origin);
    }
  });

  const wss = new WebSocketServer({
    server,
    path: "/ws",
    maxPayload: 2 * 1024 * 1024,
    verifyClient: (info, done) => {
      if (wss.clients.size >= MAX_WS_CLIENTS) {
        done(false, 503, "Too Many Connections");
        return;
      }
      const wsHost = typeof info.req.headers.host === "string" ? info.req.headers.host : undefined;
      if (!isAllowedOrigin(info.origin, wsHost)) {
        done(false, 403, "Forbidden Origin");
        return;
      }
      done(true);
    },
  });

  const heartbeatInterval = setInterval(() => {
    for (const ws of wss.clients) {
      if (wsAlive.get(ws) === false) {
        ws.terminate();
        continue;
      }
      wsAlive.set(ws, false);
      try {
        ws.ping();
      } catch {
        // Ignore
      }
    }
  }, WS_HEARTBEAT_MS);
  heartbeatInterval.unref?.();

  wss.on("connection", (ws) => {
    setClientScope(ws, requireAuth ? "__unauthenticated__" : "local");
    wsAlive.set(ws, true);
    let authDeadline: ReturnType<typeof setTimeout> | undefined;
    const clearAuthDeadline = () => {
      if (authDeadline) {
        clearTimeout(authDeadline);
        authDeadline = undefined;
      }
    };
    if (requireAuth) {
      authDeadline = setTimeout(() => {
        if ((clients.get(ws) ?? "__unauthenticated__") === "__unauthenticated__" && ws.readyState === WebSocket.OPEN) {
          ws.close(4008, "Authentication timeout");
        }
      }, WS_AUTH_DEADLINE_MS);
      authDeadline.unref?.();
    }

    ws.on("pong", () => {
      wsAlive.set(ws, true);
    });

    ws.on("error", () => {
      // Absorb frame/socket errors so malformed client frames never crash gateway
    });

    ws.on("message", (raw) => {
      try {
        const msg = parseSafeJson<
          | { type: "auth"; token: string | null }
          | { type: "stdin"; sessionId: string; data: string }
          | { type: "resize"; sessionId: string; cols: number; rows: number }
          | { type: "multiplayer-join"; roomId: string }
          | { type: "multiplayer-leave"; roomId: string }
          | { type: "multiplayer-stdin"; roomId: string; data: string }
          | { type: "ping" }
        >(String(raw));

        if (!msg || typeof msg !== "object" || typeof msg.type !== "string") return;
        if (msg.type === "auth") {
          if (msg.token !== null && msg.token !== undefined && typeof msg.token !== "string") {
            return;
          }
          if (!msg.token) {
            wsTokenHashes.delete(ws);
            for (const [rid, subs] of roomSubscribers.entries()) {
              subs.delete(ws);
              if (subs.size === 0) roomSubscribers.delete(rid);
            }
            if (requireAuth) {
              setClientScope(ws, "__unauthenticated__");
              if (ws.readyState === WebSocket.OPEN) {
                ws.send(JSON.stringify({ type: "auth-error", message: "Authorization required" }));
              }
            } else {
              setClientScope(ws, "local");
              if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "auth-ok" }));
            }
            return;
          }
          const verified = authManager.authenticate(msg.token);
          if (!verified) {
            wsTokenHashes.delete(ws);
            setClientScope(ws, requireAuth ? "__unauthenticated__" : "local");
            for (const [rid, subs] of roomSubscribers.entries()) {
              subs.delete(ws);
              if (subs.size === 0) roomSubscribers.delete(rid);
            }
            const fails = (wsAuthFailures.get(ws) ?? 0) + 1;
            wsAuthFailures.set(ws, fails);
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: "auth-error", message: "Invalid or expired session token" }));
              ws.close(fails >= 5 ? 4008 : 4001, fails >= 5 ? "Too many auth failures" : "Invalid session token");
            }
            return;
          }
          clearAuthDeadline();
          wsAuthFailures.set(ws, 0);
          setClientScope(ws, verified.user.id);
          wsTokenHashes.set(ws, sha256Hex(verified.token));
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: "auth-ok" }));
          }
        } else if (msg.type === "stdin") {
          if (typeof msg.sessionId !== "string" || typeof msg.data !== "string") return;
          const wsScope = clients.get(ws) ?? "__unauthenticated__";
          if (requireAuth && wsScope === "__unauthenticated__") return;
          const entry = sessionOwners.get(msg.sessionId);
          if (!entry || entry.scope !== wsScope) return;
          if (!sshManager.write(msg.sessionId, msg.data)) {
            localManager.write(msg.sessionId, msg.data);
          }
        } else if (msg.type === "resize") {
          if (
            typeof msg.sessionId !== "string" ||
            typeof msg.cols !== "number" ||
            typeof msg.rows !== "number" ||
            !Number.isFinite(msg.cols) ||
            !Number.isFinite(msg.rows)
          ) {
            return;
          }
          const wsScope = clients.get(ws) ?? "__unauthenticated__";
          if (requireAuth && wsScope === "__unauthenticated__") return;
          const entry = sessionOwners.get(msg.sessionId);
          if (!entry || entry.scope !== wsScope) return;
          sshManager.resize(msg.sessionId, msg.cols, msg.rows);
        } else if (msg.type === "multiplayer-join") {
          if (typeof msg.roomId !== "string" || !msg.roomId) return;
          const wsScope = clients.get(ws) ?? "__unauthenticated__";
          if (requireAuth && wsScope === "__unauthenticated__") return;
          const room = syncStore.getRoom(msg.roomId);
          if (!room) {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(
                JSON.stringify({
                  type: "multiplayer-error",
                  roomId: msg.roomId,
                  message: "Комната не найдена или срок её действия истёк",
                })
              );
            }
            return;
          }
          const set = roomSubscribers.get(msg.roomId) ?? new Set<WebSocket>();
          set.add(ws);
          roomSubscribers.set(msg.roomId, set);
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: "multiplayer-meta", roomId: room.roomId, mode: room.mode }));
            if (room.tailChunks.length > 0) {
              ws.send(
                JSON.stringify({
                  type: "multiplayer-data",
                  roomId: room.roomId,
                  data: room.tailChunks.join(""),
                })
              );
            }
          }
        } else if (msg.type === "multiplayer-leave") {
          if (typeof msg.roomId !== "string" || !msg.roomId) return;
          const subs = roomSubscribers.get(msg.roomId);
          if (subs) {
            subs.delete(ws);
            if (subs.size === 0) roomSubscribers.delete(msg.roomId);
          }
        } else if (msg.type === "multiplayer-stdin") {
          if (typeof msg.roomId !== "string" || typeof msg.data !== "string") return;
          const wsScope = clients.get(ws) ?? "__unauthenticated__";
          if (requireAuth && wsScope === "__unauthenticated__") return;
          const subs = roomSubscribers.get(msg.roomId);
          if (!subs || !subs.has(ws)) return;
          const room = syncStore.getRoom(msg.roomId);
          if (room && room.mode === "read-write") {
            if (!sshManager.write(room.sessionId, msg.data)) {
              localManager.write(room.sessionId, msg.data);
            }
          }
        } else if (msg.type === "ping") {
          wsAlive.set(ws, true);
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: "pong" }));
          }
        }
      } catch {
        // Ignore bad WS payload
      }
    });

    ws.on("close", () => {
      clearAuthDeadline();
      deleteClientScope(ws);
      wsTokenHashes.delete(ws);
      wsAlive.delete(ws);
      for (const [rid, subs] of roomSubscribers.entries()) {
        subs.delete(ws);
        if (subs.size === 0) roomSubscribers.delete(rid);
      }
    });
  });

  return {
    server,
    wss,
    tunnelManager,
    closeAll: async () => {
      clearInterval(heartbeatInterval);
      sshManager.closeAll();
      localManager.closeAll();
      await tunnelManager.stopAll();
      for (const ws of wss.clients) {
        ws.terminate();
      }
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

const gzipAsync = promisify(zlib.gzip);

function normalizeVoxAiEndpoint(rawBase: string, suffixes: string[]): string {
  let clean = rawBase.replace(/\/+$/, "");
  for (const sfx of suffixes) {
    if (clean.toLowerCase().endsWith(sfx)) {
      clean = clean.slice(0, -sfx.length).replace(/\/+$/, "");
      break;
    }
  }
  return clean;
}

type PinnableSshHost = SshConnectRequest["host"] & { connectAddress?: string };

function stripClientConnectAddress(node: SshConnectRequest["host"]): PinnableSshHost {
  const copy = { ...(node as Record<string, unknown>) } as Record<string, unknown>;
  delete copy.connectAddress;
  if (copy.jumpHost && typeof copy.jumpHost === "object") {
    copy.jumpHost = stripClientConnectAddress(copy.jumpHost as SshConnectRequest["host"]);
  }
  return copy as PinnableSshHost;
}

async function assertAllowedSshTarget(
  rawHost: SshConnectRequest["host"],
  disableHostLocal: boolean
): Promise<PinnableSshHost> {
  const sanitized = stripClientConnectAddress(rawHost);
  if (!disableHostLocal) return sanitized;

  // Walk to outermost hop without mutating input object so we can pin its validated IP
  const chain: PinnableSshHost[] = [sanitized];
  let cur: PinnableSshHost = sanitized;
  let depth = 0;
  while (cur.jumpHost && depth < 4) {
    const next = cur.jumpHost as PinnableSshHost;
    chain.push(next);
    cur = next;
    depth += 1;
  }

  const checkAndResolve = async (rawAddr: string): Promise<string | undefined> => {
    const clean = stripHostZone(rawAddr);
    if (!clean) return undefined;
    if (isLoopbackOrMetadata(clean)) {
      throw new HttpError(403, "Подключение к loopback и metadata-адресам шлюза отключено в облачном Bastion-режиме");
    }
    if (net.isIP(clean)) {
      return clean;
    }
    let resolved;
    try {
      resolved = await dns.lookup(clean, { all: true });
    } catch {
      throw new HttpError(403, "Не удалось безопасно разрешить DNS-имя целевого SSH-хоста в Bastion-режиме");
    }
    if (!resolved || resolved.length === 0) {
      throw new HttpError(403, "Целевой SSH-адрес не вернул IP-записи в Bastion-режиме");
    }
    for (const entry of resolved) {
      if (isLoopbackOrMetadata(entry.address)) {
        throw new HttpError(403, "Целевой SSH-адрес разрешается в запрещённый loopback или metadata IP");
      }
    }
    return resolved[0].address;
  };

  const pinnedOuter = await checkAndResolve(cur.address);
  if (pinnedOuter) {
    cur.connectAddress = pinnedOuter;
  }
  if (sanitized.proxy?.host && !sanitized.jumpHost) {
    await checkAndResolve(sanitized.proxy.host);
  }
  return sanitized;
}

function parseSafeAiJson(raw: string): { command: string; explanation: string; risk: "safe" | "modifies" | "destructive" } | null {
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    if (typeof obj.command === "string" && typeof obj.explanation === "string") {
      const risk = obj.risk === "modifies" || obj.risk === "destructive" ? obj.risk : "safe";
      return { command: obj.command, explanation: obj.explanation, risk };
    }
  } catch {
    // Fall through
  }
  return null;
}

async function resolveVoxAi(
  params: {
    provider: "gemini" | "openai" | "ollama";
    apiKey?: string;
    endpoint?: string;
    model?: string;
    prompt: string;
    osHint?: string;
    terminalTail?: string;
  },
  disableHostLocal = false
): Promise<{ command: string; explanation: string; risk: "safe" | "modifies" | "destructive" }> {
  if (params.prompt.length > 16_000) {
    throw new HttpError(400, "Запрос VoxAI превышает допустимый лимит (16 000 символов)");
  }
  const sys = `You are VoxAI inside Terminvox SSH. Convert the user's request into a single exact shell command for ${params.osHint || "Linux"}. Reply strictly as JSON: {"command":"...","explanation":"...","risk":"safe|modifies|destructive"}.`;
  const cleanTail = typeof params.terminalTail === "string" ? params.terminalTail.trim().slice(-4000) : "";
  const userPrompt = cleanTail
    ? `Request: ${params.prompt}\n\nRecent terminal output:\n\`\`\`\n${cleanTail}\n\`\`\``
    : `Request: ${params.prompt}`;
  const timeoutSignal = AbortSignal.timeout(15_000);

  const mapFetchError = (err: unknown, label: string): HttpError => {
    if (err instanceof HttpError) return err;
    if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) {
      return new HttpError(504, `VoxAI (${label}) превысил таймаут ответа`);
    }
    return new HttpError(502, `VoxAI (${label}) недоступен: ${err instanceof Error ? err.message : String(err)}`);
  };

  if (params.provider === "ollama") {
    const base = normalizeVoxAiEndpoint(
      await assertValidEndpointUrl(params.endpoint || "http://127.0.0.1:11434", disableHostLocal),
      ["/api/generate", "/api/chat"]
    );
    try {
      const res = await fetch(`${base}/api/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        redirect: "error",
        signal: timeoutSignal,
        body: JSON.stringify({
          model: params.model || "qwen2.5-coder:7b",
          prompt: `${sys}\n${userPrompt}`,
          stream: false,
          format: "json",
        }),
      });
      if (!res.ok) {
        if (params.endpoint) {
          throw new HttpError(502, `VoxAI (Ollama) вернул HTTP ${res.status}`);
        }
      } else {
        const rawText = await readBoundedText(res, MAX_AI_RESPONSE_BYTES);
        const json = parseSafeJson<{ response?: string }>(rawText, undefined, MAX_AI_RESPONSE_BYTES);
        const parsed = json.response ? parseSafeAiJson(json.response) : null;
        if (parsed) return parsed;
        if (params.endpoint) {
          throw new HttpError(502, "VoxAI (Ollama) вернул некорректный JSON");
        }
      }
    } catch (err) {
      if (err instanceof HttpError || params.endpoint) throw mapFetchError(err, "Ollama");
    }
  }

  if (params.provider === "gemini" && params.apiKey) {
    const model = encodeURIComponent(params.model || "gemini-2.5-flash");
    let res: Response;
    try {
      res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": params.apiKey,
        },
        redirect: "error",
        signal: timeoutSignal,
        body: JSON.stringify({
          contents: [{ parts: [{ text: `${sys}\n${userPrompt}` }] }],
          generationConfig: { responseMimeType: "application/json" },
        }),
      });
    } catch (err) {
      throw mapFetchError(err, "Gemini");
    }
    if (!res.ok) {
      throw new HttpError(502, `VoxAI (Gemini) вернул HTTP ${res.status}`);
    }
    const rawText = await readBoundedText(res, MAX_AI_RESPONSE_BYTES);
    const data = parseSafeJson<{
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    }>(rawText, undefined, MAX_AI_RESPONSE_BYTES);
    const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
    const parsed = text ? parseSafeAiJson(text) : null;
    if (parsed) return parsed;
    throw new HttpError(502, "VoxAI (Gemini) вернул некорректный JSON");
  }

  if (params.provider === "openai" && params.apiKey) {
    const base = normalizeVoxAiEndpoint(
      await assertValidEndpointUrl(params.endpoint || "https://api.openai.com/v1", disableHostLocal),
      ["/chat/completions"]
    );
    let res: Response;
    try {
      res = await fetch(`${base}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${params.apiKey}`,
        },
        redirect: "error",
        signal: timeoutSignal,
        body: JSON.stringify({
          model: params.model || "gpt-4o-mini",
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: sys },
            { role: "user", content: userPrompt },
          ],
        }),
      });
    } catch (err) {
      throw mapFetchError(err, "OpenAI");
    }
    if (!res.ok) {
      throw new HttpError(502, `VoxAI (OpenAI) вернул HTTP ${res.status}`);
    }
    const rawText = await readBoundedText(res, MAX_AI_RESPONSE_BYTES);
    const data = parseSafeJson<{ choices?: Array<{ message?: { content?: string } }> }>(
      rawText,
      undefined,
      MAX_AI_RESPONSE_BYTES
    );
    const text = data.choices?.[0]?.message?.content;
    const parsed = text ? parseSafeAiJson(text) : null;
    if (parsed) return parsed;
    throw new HttpError(502, "VoxAI (OpenAI) вернул некорректный JSON");
  }

  const q = params.prompt.toLowerCase();
  if (q.includes("порт") || q.includes("port") || q.includes("8080")) {
    return {
      command: "ss -lptn | grep -E 'LISTEN|State'",
      explanation: "Показывает все открытые слушающие TCP-порты и PID процессов (безопасное чтение).",
      risk: "safe",
    };
  }
  if (q.includes("диск") || q.includes("disk") || q.includes("место") || q.includes("файл")) {
    return {
      command: "df -hT && du -sh /* 2>/dev/null | sort -hr | head -n 10",
      explanation: "Выводит занятость разделов и топ-10 самых тяжёлых директорий.",
      risk: "safe",
    };
  }
  if (q.includes("docker") || q.includes("контейнер")) {
    return {
      command: "docker ps --format 'table {{.Names}}\\t{{.Status}}\\t{{.Ports}}'",
      explanation: "Список запущенных Docker-контейнеров, их статус и проброшенные порты.",
      risk: "safe",
    };
  }
  return {
    command: "journalctl -n 50 --no-pager",
    explanation: "Укажите API-ключ Gemini/OpenAI или локальный Ollama в настройках VoxAI для генерации произвольных команд.",
    risk: "safe",
  };
}

async function probeSingleHost(
  target: HostProbeTarget,
  timeoutMs: number,
  disableHostLocal: boolean
): Promise<HostProbeResult> {
  const id = typeof target?.id === "string" ? target.id : "";
  const address = typeof target?.address === "string" ? target.address.trim() : "";
  const port = Number(target?.port);
  if (!id || !address || !Number.isInteger(port) || port < 1 || port > 65535) {
    return { id, reachable: false, error: "Invalid host/port" };
  }

  const hostClass = classifyIpOrHost(address);
  if (hostClass === "metadata") {
    return { id, reachable: false, error: "Forbidden metadata/link-local target" };
  }
  if (disableHostLocal && hostClass === "loopback") {
    return { id, reachable: false, error: "Loopback probe disabled on bastion" };
  }

  let connectHost = stripHostZone(address);
  if (!net.isIP(connectHost)) {
    try {
      const addrs = await dns.lookup(connectHost, { all: true });
      for (const a of addrs) {
        const cls = classifyIpOrHost(a.address);
        if (cls === "metadata") {
          return { id, reachable: false, error: "Resolved to forbidden metadata IP" };
        }
        if (disableHostLocal && cls === "loopback") {
          return { id, reachable: false, error: "Resolved to loopback in bastion mode" };
        }
      }
      if (addrs[0]?.address) connectHost = addrs[0].address;
    } catch (err) {
      return { id, reachable: false, error: err instanceof Error ? err.message : "DNS resolution failed" };
    }
  }

  return await new Promise<HostProbeResult>((resolve) => {
    const started = performance.now();
    let settled = false;
    let banner = "";
    const socket = net.createConnection({ host: connectHost, port });
    socket.setTimeout(timeoutMs);

    const finish = (res: HostProbeResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(bannerWaitTimer);
      try {
        socket.destroy();
      } catch {
        // Ignore
      }
      resolve(res);
    };

    let bannerWaitTimer: ReturnType<typeof setTimeout> | undefined;
    let connectRttMs = 0;

    socket.once("connect", () => {
      connectRttMs = Math.max(1, Math.round(performance.now() - started));
      // Briefly wait up to 250ms for optional SSH-2.0 banner without failing TCP reachability
      bannerWaitTimer = setTimeout(() => {
        finish({ id, reachable: true, rttMs: connectRttMs });
      }, 250);
    });

    socket.on("data", (chunk: Buffer) => {
      banner += chunk.toString("utf8");
      const lineBreak = banner.indexOf("\n");
      if (lineBreak !== -1 || banner.length >= 160) {
        const cleanBanner = banner
          .slice(0, lineBreak === -1 ? 160 : lineBreak)
          .replace(/[\x00-\x1f\x7f]/g, "")
          .trim();
        finish({
          id,
          reachable: true,
          rttMs: connectRttMs || Math.max(1, Math.round(performance.now() - started)),
          banner: cleanBanner || undefined,
        });
      }
    });

    socket.once("timeout", () => {
      if (connectRttMs > 0) {
        finish({ id, reachable: true, rttMs: connectRttMs });
      } else {
        finish({ id, reachable: false, error: "Connection timed out" });
      }
    });

    socket.once("error", (err) => {
      if (connectRttMs > 0) {
        finish({ id, reachable: true, rttMs: connectRttMs });
      } else {
        finish({ id, reachable: false, error: err.message });
      }
    });
  });
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const port = Number.parseInt(process.env.PORT ?? "47821", 10) || 47821;
  const host = process.env.HOST ?? "127.0.0.1";
  const gw = await createGatewayServer(process.env.TERMINVOX_DATA_DIR);
  gw.server.on("error", (err) => {
    console.error("[terminvox-gateway] server error:", err);
    process.exit(1);
  });
  gw.server.listen(port, host, () => {
    console.log(`[terminvox-gateway] listening on http://${host}:${port}`);
    if (!isLoopbackOrMetadata(host) && process.env.TERMINVOX_REQUIRE_AUTH !== "1") {
      console.warn(
        "[terminvox-gateway] WARNING: Listening on non-loopback address without TERMINVOX_REQUIRE_AUTH=1! Set TERMINVOX_REQUIRE_AUTH=1 for exposed deployments."
      );
    }
  });
  let shuttingDown = false;
  const shutdown = (sig: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[terminvox-gateway] received ${sig}, shutting down cleanly...`);
    const forceTimer = setTimeout(() => process.exit(1), 5000);
    forceTimer.unref?.();
    void gw.closeAll().finally(() => {
      clearTimeout(forceTimer);
      process.exit(0);
    });
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}
