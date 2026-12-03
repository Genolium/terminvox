import crypto from "node:crypto";
import dns from "node:dns/promises";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { WebSocket, WebSocketServer } from "ws";
import { parseSafeJson, type SyncEnvelope } from "@terminvox/core";
import type {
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
import { isRestrictedBastionIp, TunnelManager } from "./tunnelManager.js";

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
const WS_HEARTBEAT_MS = 30_000;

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
      (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "::1")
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
  const fromLocalProxy = peer === "127.0.0.1" || peer === "::1" || peer === "::ffff:127.0.0.1";
  const trustProxy = fromLocalProxy || process.env.TERMINVOX_TRUST_PROXY === "1";
  if (trustProxy) {
    const realIp = req.headers["x-real-ip"];
    if (typeof realIp === "string" && realIp.trim()) return realIp.trim();
    const xff = req.headers["x-forwarded-for"];
    if (typeof xff === "string" && xff.trim()) {
      return xff.split(",")[0].trim() || peer;
    }
  }
  return peer;
}

function securityHeaders(req: http.IncomingMessage, origin?: string, requestHost?: string): Record<string, string> {
  const h: Record<string, string> = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    Vary: "Origin",
  };
  if (req.headers["x-forwarded-proto"] === "https") {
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
    ...securityHeaders(res.req, origin, reqHost),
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
  let host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host.startsWith("::ffff:")) {
    const rest = host.slice(7);
    const hexPair = rest.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
    if (hexPair) {
      const hi = Number.parseInt(hexPair[1], 16);
      const lo = Number.parseInt(hexPair[2], 16);
      host = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
    } else {
      host = rest;
    }
  }
  if (
    host === "metadata.google.internal" ||
    host === "metadata.goog" ||
    host === "100.100.100.200" ||
    host === "fd00:ec2::254" ||
    host === "0.0.0.0" ||
    host === "::" ||
    host.startsWith("169.254.") ||
    /^fe[89ab][0-9a-f]:/i.test(host) ||
    host.startsWith("fe80:")
  ) {
    return "metadata";
  }
  if (!blockPrivate) return null;
  if (host === "localhost" || host.endsWith(".localhost")) {
    return "private";
  }
  if (net.isIP(host) && isRestrictedBastionIp(host)) {
    return "private";
  }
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

  const cleanHost = u.hostname.replace(/^\[|\]$/g, "");
  if (!net.isIP(cleanHost)) {
    try {
      const resolved = await dns.lookup(cleanHost, { all: true });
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
      // Ignore DNS failures when offline and let fetch fail cleanly if reached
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

  const clients = new Map<WebSocket, string>();
  const wsTokenHashes = new Map<WebSocket, string>();
  const wsAlive = new Map<WebSocket, boolean>();
  const roomSubscribers = new Map<string, Set<WebSocket>>();
  const sessionOwners = new Map<string, string>();
  const tunnelOwners = new Map<string, string>();
  const routeRateBuckets = new Map<string, { count: number; resetAt: number }>();

  const checkRouteRateLimit = (bucketKey: string, maxPerMinute = 30) => {
    const now = Date.now();
    if (routeRateBuckets.size > 2000) {
      for (const [k, v] of routeRateBuckets.entries()) {
        if (now >= v.resetAt) routeRateBuckets.delete(k);
      }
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
    const raw = JSON.stringify(ev);
    const ownerScope =
      explicitScope ?? ("sessionId" in ev && ev.sessionId ? sessionOwners.get(ev.sessionId) : undefined);

    if (ownerScope) {
      for (const [ws, wsScope] of clients.entries()) {
        if (ws.readyState !== WebSocket.OPEN) continue;
        if (wsScope !== ownerScope) continue;
        if (ws.bufferedAmount > MAX_WS_BUFFERED_BYTES) continue;
        try {
          ws.send(raw);
        } catch {
          // Socket may close mid-send
        }
      }
    }

    if (ev.type === "exit") {
      sessionOwners.delete(ev.sessionId);
      sftpManager.invalidateSession(ev.sessionId);
      for (const closedRoomId of syncStore.removeRoomsForSession(ev.sessionId)) {
        roomSubscribers.delete(closedRoomId);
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

  const assertSessionAccess = (sessionId: string, scopeKey: string) => {
    const owner = sessionOwners.get(sessionId);
    if (owner && owner !== scopeKey) {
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
    const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
    const reqHost = typeof req.headers.host === "string" ? req.headers.host : undefined;
    if (!isAllowedOrigin(origin, reqHost)) {
      sendJson(res, 403, { error: "Origin not allowed by CORS policy" });
      return;
    }

    if (req.method === "OPTIONS") {
      sendJson(res, 204, {}, origin);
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
      const clientIp = resolveClientIp(req);
      const authCtx = authManager.authenticate(req.headers.authorization);
      const scopeKey = authCtx ? authCtx.user.id : "local";

      // Static Web / PWA asset hosting on non-API routes
      if ((req.method === "GET" || req.method === "HEAD") && !pathname.startsWith("/api/") && pathname !== "/ws") {
        if (!staticDir) {
          sendJson(res, 404, { error: "Not found" }, origin);
          return;
        }
        const relPath = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
        const resolved = path.resolve(staticDir, relPath);
        const safeBase = staticDir.endsWith(path.sep) ? staticDir : staticDir + path.sep;
        if (resolved !== staticDir && !resolved.startsWith(safeBase)) {
          sendJson(res, 403, { error: "Forbidden path" }, origin);
          return;
        }
        let targetFile = resolved;
        let isHtml = targetFile.endsWith(".html");
        try {
          const st = await fs.stat(targetFile);
          if (!st.isFile()) throw new Error("Not file");
        } catch {
          targetFile = path.join(staticDir, "index.html");
          isHtml = true;
        }
        try {
          const data = await fs.readFile(targetFile);
          const ext = path.extname(targetFile);
          const headers: Record<string, string> = {
            "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
            "Cache-Control": targetFile.includes(`${path.sep}assets${path.sep}`)
              ? "public, max-age=31536000, immutable"
              : "no-cache",
            ...securityHeaders(req, origin, reqHost),
          };
          if (isHtml) {
            headers["Content-Security-Policy"] =
              "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self' http: https: ws: wss:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'";
          }
          res.writeHead(200, headers);
          res.end(req.method === "HEAD" ? undefined : data);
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
            version: "2.5.0",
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
        const session = await authManager.register(b, clientIp);
        await syncStore.appendAudit(session.user.id, {
          actorEmail: session.user.email,
          action: "auth.register",
          target: b.deviceName || "desktop",
        });
        sendJson(res, 200, session, origin);
        return;
      }

      if (req.method === "POST" && pathname === "/api/auth/login") {
        const b = await readJsonBody<{ email: string; password: string; deviceName?: string }>(req);
        const session = await authManager.login(b, clientIp);
        await syncStore.appendAudit(session.user.id, {
          actorEmail: session.user.email,
          action: "auth.login",
          target: b.deviceName || "desktop",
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

      const MAX_SESSIONS_PER_SCOPE = 32;
      const MAX_TUNNELS_PER_SCOPE = 32;

      const countOwnedSessions = (owner: string): number => {
        let count = 0;
        for (const sOwner of sessionOwners.values()) {
          if (sOwner === owner) count += 1;
        }
        return count;
      };

      const disconnectWebSocketsByHashes = (revokedHashes: Set<string>, reason: string): void => {
        if (revokedHashes.size === 0) return;
        for (const [ws, tHash] of wsTokenHashes.entries()) {
          if (!revokedHashes.has(tHash)) continue;
          wsTokenHashes.delete(ws);
          clients.delete(ws);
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

      if (req.method === "GET" && pathname === "/api/audit") {
        sendJson(res, 200, { logs: syncStore.listAudits(scopeKey) }, origin);
        return;
      }

      if (req.method === "POST" && pathname === "/api/audit") {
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
        const body = await readJsonBody<SshConnectRequest>(req);
        if (!body || typeof body.sessionId !== "string" || !body.sessionId.trim() || !body.host?.address) {
          throw new HttpError(400, "Укажите sessionId и адрес хоста");
        }
        assertSessionAccess(body.sessionId, scopeKey);
        if (!sessionOwners.has(body.sessionId) && countOwnedSessions(scopeKey) >= MAX_SESSIONS_PER_SCOPE) {
          throw new HttpError(429, `Превышен лимит одновременных терминальных сессий (${MAX_SESSIONS_PER_SCOPE})`);
        }
        sessionOwners.set(body.sessionId, scopeKey);
        try {
          const info = await sshManager.openSession(body);
          sendJson(res, 200, info, origin);
        } catch (err) {
          if (!sshManager.getSession(body.sessionId)) {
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
        sessionOwners.set(body.sessionId, scopeKey);
        try {
          const info = localManager.openSession(body);
          sendJson(res, 200, info, origin);
        } catch (err) {
          sessionOwners.delete(body.sessionId);
          throw err;
        }
        return;
      }

      if (req.method === "DELETE" && pathname.startsWith("/api/sessions/")) {
        const id = safeDecodeParam(pathname.slice("/api/sessions/".length));
        assertSessionAccess(id, scopeKey);
        const hadSsh = sshManager.close(id);
        localManager.close(id);
        sftpManager.invalidateSession(id);
        if (hadSsh) {
          // Allow asynchronous finalize() trailing flush/exit event to target the owner before deleting ownership
          setTimeout(() => sessionOwners.delete(id), 1500).unref();
        } else {
          sessionOwners.delete(id);
        }
        sendJson(res, 200, { closed: true }, origin);
        return;
      }

      if (req.method === "POST" && pathname === "/api/sftp/list") {
        const b = await readJsonBody<{ sessionId: string; path: string }>(req);
        assertSessionAccess(b.sessionId, scopeKey);
        sendJson(res, 200, await sftpManager.listRemote(b.sessionId, b.path), origin);
        return;
      }
      if (req.method === "POST" && pathname === "/api/sftp/read") {
        const b = await readJsonBody<{ sessionId: string; path: string; encoding?: "utf8" | "base64" }>(req);
        assertSessionAccess(b.sessionId, scopeKey);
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
        }>(req, 10 * 1024 * 1024);
        assertSessionAccess(b.sessionId, scopeKey);
        await sftpManager.writeRemoteFile(b.sessionId, b.path, b.content, Boolean(b.useSudo), b.encoding ?? "utf8");
        sendJson(res, 200, { ok: true }, origin);
        return;
      }
      if (req.method === "POST" && pathname === "/api/sftp/mkdir") {
        const b = await readJsonBody<{ sessionId: string; path: string }>(req);
        assertSessionAccess(b.sessionId, scopeKey);
        await sftpManager.mkdir(b.sessionId, b.path);
        sendJson(res, 200, { ok: true }, origin);
        return;
      }
      if (req.method === "POST" && pathname === "/api/sftp/delete") {
        const b = await readJsonBody<{ sessionId: string; path: string; isDir: boolean }>(req);
        assertSessionAccess(b.sessionId, scopeKey);
        await sftpManager.delete(b.sessionId, b.path, b.isDir);
        sendJson(res, 200, { ok: true }, origin);
        return;
      }
      if (req.method === "POST" && pathname === "/api/sftp/rename") {
        const b = await readJsonBody<{ sessionId: string; oldPath: string; newPath: string }>(req);
        assertSessionAccess(b.sessionId, scopeKey);
        await sftpManager.rename(b.sessionId, b.oldPath, b.newPath);
        sendJson(res, 200, { ok: true }, origin);
        return;
      }
      if (req.method === "POST" && pathname === "/api/sftp/chmod") {
        const b = await readJsonBody<{ sessionId: string; path: string; octalMode: string }>(req);
        assertSessionAccess(b.sessionId, scopeKey);
        await sftpManager.chmod(b.sessionId, b.path, b.octalMode);
        sendJson(res, 200, { ok: true }, origin);
        return;
      }
      if (req.method === "POST" && pathname === "/api/sftp/upload-local") {
        if (disableHostLocal) throw new HttpError(403, "Доступ к ФС хоста отключён");
        const b = await readJsonBody<{ sessionId: string; localPath: string; remotePath: string }>(req);
        assertSessionAccess(b.sessionId, scopeKey);
        sendJson(res, 200, await sftpManager.uploadLocal(b.sessionId, b.localPath, b.remotePath), origin);
        return;
      }
      if (req.method === "POST" && pathname === "/api/sftp/download-local") {
        if (disableHostLocal) throw new HttpError(403, "Доступ к ФС хоста отключён");
        const b = await readJsonBody<{ sessionId: string; remotePath: string; localPath: string }>(req);
        assertSessionAccess(b.sessionId, scopeKey);
        sendJson(res, 200, await sftpManager.downloadLocal(b.sessionId, b.remotePath, b.localPath), origin);
        return;
      }
      if (req.method === "POST" && pathname === "/api/sftp/remote-to-remote") {
        const b = await readJsonBody<{ srcSessionId: string; srcPath: string; dstSessionId: string; dstPath: string }>(req);
        assertSessionAccess(b.srcSessionId, scopeKey);
        assertSessionAccess(b.dstSessionId, scopeKey);
        sendJson(res, 200, await sftpManager.transferRemoteToRemote(b.srcSessionId, b.srcPath, b.dstSessionId, b.dstPath), origin);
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
        if (!tunnelOwners.has(b.rule.id)) {
          let ownedTunnels = 0;
          for (const tOwner of tunnelOwners.values()) {
            if (tOwner === scopeKey) ownedTunnels += 1;
          }
          if (ownedTunnels >= MAX_TUNNELS_PER_SCOPE) {
            throw new HttpError(429, `Превышен лимит активных туннелей на пользователя (${MAX_TUNNELS_PER_SCOPE})`);
          }
        }
        const hadPrev = tunnelOwners.has(b.rule.id);
        tunnelOwners.set(b.rule.id, scopeKey);
        try {
          sendJson(res, 200, await tunnelManager.start(b.rule, b.host), origin);
        } catch (err) {
          if (!hadPrev) tunnelOwners.delete(b.rule.id);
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
        const b = await readJsonBody<{ host: SshConnectRequest["host"]; publicKey: string }>(req);
        if (!b?.host?.address || typeof b?.publicKey !== "string") {
          throw new HttpError(400, "Укажите host и publicKey");
        }
        if (!isValidOpenSshPublicKey(b.publicKey)) {
          throw new HttpError(400, "Некорректный формат публичного OpenSSH-ключа");
        }
        await sshManager.copyPublicKey(b.host, b.publicKey);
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
          raw = await fs.readFile(cfgPath, "utf8");
        } catch {
          raw = "";
        }
        sendJson(res, 200, { raw, path: cfgPath }, origin);
        return;
      }

      if (req.method === "POST" && pathname === "/api/multiexec") {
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
        sendJson(res, 200, await sshManager.runMultiExec(b.targets, b.command), origin);
        return;
      }

      if (req.method === "GET" && pathname.startsWith("/api/pulse/")) {
        const sessionId = safeDecodeParam(pathname.slice("/api/pulse/".length));
        assertSessionAccess(sessionId, scopeKey);
        sendJson(res, 200, await sshManager.fetchVoxPulse(sessionId), origin);
        return;
      }

      if (req.method === "GET" && pathname === "/api/vault") {
        sendJson(res, 200, { vault: await syncStore.loadVault(scopeKey) }, origin);
        return;
      }
      if (req.method === "PUT" && pathname === "/api/vault") {
        const body = await readJsonBody<StoredVaultPayload>(req, 10 * 1024 * 1024);
        if (!body || typeof body.saltB64 !== "string" || !body.blob || typeof body.blob !== "object") {
          throw new HttpError(400, "Некорректный формат зашифрованного сейфа");
        }
        await syncStore.saveVault(body, scopeKey);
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
        const env = await readJsonBody<SyncEnvelope>(req, 10 * 1024 * 1024);
        if (!env || typeof env.recordId !== "string" || !env.blob || typeof env.blob !== "object") {
          throw new HttpError(400, "Некорректный конверт синхронизации");
        }
        const revision = await syncStore.pushEnvelope(vaultId, env, scopeKey);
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
        const b = await readJsonBody<{ sessionId: string; mode: "read-only" | "read-write" }>(req);
        if (!b?.sessionId || (b.mode !== "read-only" && b.mode !== "read-write")) {
          throw new HttpError(400, "Укажите sessionId и корректный mode (read-only | read-write)");
        }
        assertSessionAccess(b.sessionId, scopeKey);
        const room = syncStore.createRoom(b.sessionId, b.mode);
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

      sendJson(res, 404, { error: "Not found" }, origin);
    } catch (err) {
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
    clients.set(ws, requireAuth ? "__unauthenticated__" : "local");
    wsAlive.set(ws, true);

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
          | { type: "multiplayer-stdin"; roomId: string; data: string }
        >(String(raw));

        if (msg.type === "auth") {
          if (!msg.token) {
            wsTokenHashes.delete(ws);
            for (const [rid, subs] of roomSubscribers.entries()) {
              subs.delete(ws);
              if (subs.size === 0) roomSubscribers.delete(rid);
            }
            if (requireAuth) {
              clients.set(ws, "__unauthenticated__");
              if (ws.readyState === WebSocket.OPEN) {
                ws.send(JSON.stringify({ type: "auth-error", message: "Authorization required" }));
              }
            } else {
              clients.set(ws, "local");
              if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "auth-ok" }));
            }
            return;
          }
          const verified = authManager.authenticate(msg.token);
          if (!verified) {
            wsTokenHashes.delete(ws);
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: "auth-error", message: "Invalid or expired session token" }));
            }
            return;
          }
          clients.set(ws, verified.user.id);
          wsTokenHashes.set(ws, sha256Hex(verified.token));
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: "auth-ok" }));
          }
        } else if (msg.type === "stdin") {
          const wsScope = clients.get(ws) ?? "__unauthenticated__";
          if (requireAuth && wsScope === "__unauthenticated__") return;
          const owner = sessionOwners.get(msg.sessionId);
          if (owner && owner !== wsScope) return;
          if (!sshManager.write(msg.sessionId, msg.data)) {
            localManager.write(msg.sessionId, msg.data);
          }
        } else if (msg.type === "resize") {
          const wsScope = clients.get(ws) ?? "__unauthenticated__";
          if (requireAuth && wsScope === "__unauthenticated__") return;
          const owner = sessionOwners.get(msg.sessionId);
          if (owner && owner !== wsScope) return;
          sshManager.resize(msg.sessionId, msg.cols, msg.rows);
        } else if (msg.type === "multiplayer-join") {
          const room = syncStore.getRoom(msg.roomId);
          if (!room) return;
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
        } else if (msg.type === "multiplayer-stdin") {
          const subs = roomSubscribers.get(msg.roomId);
          if (!subs || !subs.has(ws)) return;
          const room = syncStore.getRoom(msg.roomId);
          if (room && room.mode === "read-write") {
            sshManager.write(room.sessionId, msg.data);
          }
        }
      } catch {
        // Ignore bad WS payload
      }
    });

    ws.on("close", () => {
      clients.delete(ws);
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

function parseSafeAiJson(raw: string): { command: string; explanation: string; risk: "safe" | "modifies" | "destructive" } | null {
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    if (typeof obj.command === "string" && typeof obj.explanation === "string") {
      const risk = obj.risk === "modifies" || obj.risk === "destructive" ? obj.risk : "safe";
      return { command: obj.command, explanation: obj.explanation, risk };
    }
  } catch {
    // Fall through to deterministic offline fallback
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
  const sys = `You are VoxAI inside Terminvox SSH. Convert the user's request into a single exact shell command for ${params.osHint || "Linux"}. Reply strictly as JSON: {"command":"...","explanation":"...","risk":"safe|modifies|destructive"}.`;
  const timeoutSignal = AbortSignal.timeout(15_000);

  if (params.provider === "ollama") {
    const base = await assertValidEndpointUrl(params.endpoint || "http://127.0.0.1:11434", disableHostLocal);
    const res = await fetch(`${base}/api/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      redirect: "error",
      signal: timeoutSignal,
      body: JSON.stringify({
        model: params.model || "qwen2.5-coder:7b",
        prompt: `${sys}\nRequest: ${params.prompt}`,
        stream: false,
        format: "json",
      }),
    });
    if (res.ok) {
      const json = (await res.json()) as { response?: string };
      const parsed = json.response ? parseSafeAiJson(json.response) : null;
      if (parsed) return parsed;
    }
  }

  if (params.provider === "gemini" && params.apiKey) {
    const model = encodeURIComponent(params.model || "gemini-2.5-flash");
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": params.apiKey,
      },
      redirect: "error",
      signal: timeoutSignal,
      body: JSON.stringify({
        contents: [{ parts: [{ text: `${sys}\nRequest: ${params.prompt}` }] }],
        generationConfig: { responseMimeType: "application/json" },
      }),
    });
    if (res.ok) {
      const data = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
      const parsed = text ? parseSafeAiJson(text) : null;
      if (parsed) return parsed;
    }
  }

  if (params.provider === "openai" && params.apiKey) {
    const base = await assertValidEndpointUrl(params.endpoint || "https://api.openai.com/v1", disableHostLocal);
    const res = await fetch(`${base}/chat/completions`, {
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
          { role: "user", content: params.prompt },
        ],
      }),
    });
    if (res.ok) {
      const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
      const text = data.choices?.[0]?.message?.content;
      const parsed = text ? parseSafeAiJson(text) : null;
      if (parsed) return parsed;
    }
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
  });
  let shuttingDown = false;
  const shutdown = (sig: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[terminvox-gateway] received ${sig}, shutting down cleanly...`);
    void gw.closeAll().finally(() => process.exit(0));
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}
