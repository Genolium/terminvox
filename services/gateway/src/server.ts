import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { WebSocket, WebSocketServer } from "ws";
import type { TerminalServerEvent } from "@terminvox/transport";
import { AuthError, AuthManager } from "./authManager.js";
import {
  isAllowedOrigin,
  MAX_ROUTE_RATE_BUCKETS,
  MAX_SESSIONS_PER_SCOPE,
  MAX_TUNNELS_PER_SCOPE,
  MAX_WS_BUFFERED_BYTES,
  MAX_WS_CLIENTS,
  resolveClientIp,
  resolveRequestId,
  securityHeaders,
  sendJson,
  sha256Hex,
  WS_HEARTBEAT_MS,
  type GatewayContext,
  type RequestContext,
} from "./gatewayContext.js";
import { HttpError } from "./httpUtils.js";
import { LocalShellManager } from "./localShellManager.js";
import { isLoopbackOrMetadata } from "./netSecurity.js";
import { handleAuthRoutes } from "./routes/authRoutes.js";
import { handleSessionsTunnelsRoutes } from "./routes/sessionsTunnelsRoutes.js";
import { handleSftpRoutes } from "./routes/sftpRoutes.js";
import { handleTeamRoutes } from "./routes/teamRoutes.js";
import { handleVaultMiscRoutes } from "./routes/vaultMiscRoutes.js";
import { SftpManager, TransferCancelledError } from "./sftpManager.js";
import { SshHostKeyError, SshManager } from "./sshManager.js";
import { resolveDefaultStaticDir, serveStaticRequest } from "./staticServer.js";
import { SyncStore } from "./syncStore.js";
import { TeamStore } from "./teamStore.js";
import { TunnelManager } from "./tunnelManager.js";
import { attachWsHandlers } from "./wsDispatcher.js";

export async function createGatewayServer(dataDir?: string) {
  const syncStore = new SyncStore(dataDir);
  const teamStore = new TeamStore(dataDir);
  const authManager = new AuthManager(dataDir);
  await Promise.all([syncStore.init(), teamStore.init(), authManager.init()]);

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

  const ctx: GatewayContext = {
    syncStore,
    teamStore,
    authManager,
    sshManager,
    localManager,
    sftpManager,
    tunnelManager,
    disableHostLocal,
    requireAuth,
    serverStartedAt,
    clients,
    clientsByScope,
    wsTokenHashes,
    wsAlive,
    wsAuthFailures,
    roomSubscribers,
    sessionOwners,
    tunnelOwners,
    setClientScope,
    deleteClientScope,
    countOwnedSessions,
    disconnectWebSocketsByHashes,
    checkRouteRateLimit,
    broadcastEvent,
    teardownScopeResources,
    assertSessionAccess,
    assertTunnelAccess,
    MAX_SESSIONS_PER_SCOPE,
    MAX_TUNNELS_PER_SCOPE,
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
        await serveStaticRequest(req, res, {
          staticDir,
          pathname,
          baseHeaders: securityHeaders(req, origin, reqHost, false),
          onJsonError: (status, message) => sendJson(res, status, { error: message }, origin),
        });
        return;
      }

      const rc: RequestContext = { req, res, url, pathname, origin, reqHost, clientIp, authCtx, scopeKey };

      if (await handleAuthRoutes(rc, ctx)) return;

      // Enforce authentication on all remaining API routes when TERMINVOX_REQUIRE_AUTH=1
      if (requireAuth && !authCtx) {
        sendJson(res, 401, { error: "Необходима авторизация VoxSync" }, origin);
        return;
      }

      if (await handleSessionsTunnelsRoutes(rc, ctx)) return;
      if (await handleSftpRoutes(rc, ctx)) return;
      if (await handleTeamRoutes(rc, ctx)) return;
      if (await handleVaultMiscRoutes(rc, ctx)) return;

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
      if (err instanceof TransferCancelledError) {
        sendJson(res, 499, { error: err.message, code: err.code }, origin);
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

  attachWsHandlers(wss, ctx);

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
