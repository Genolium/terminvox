import os from "node:os";
import {
  readJsonBody,
  safeDecodeParam,
  sendJson,
  sha256Hex,
  stripAuditControls,
  type GatewayContext,
  type RequestContext,
} from "../gatewayContext.js";
import { checkLatestGithubRelease } from "../updateChecker.js";
import { APP_VERSION } from "../version.js";

export async function handleAuthRoutes(rc: RequestContext, ctx: GatewayContext): Promise<boolean> {
  const { req, res, url, pathname, origin, clientIp, authCtx } = rc;

  if (req.method === "GET" && pathname === "/api/updates/latest") {
    ctx.checkRouteRateLimit(`updates:${clientIp}`, 20);
    const forceRefresh = url.searchParams.get("force") === "1";
    const result = await checkLatestGithubRelease({ forceRefresh });
    sendJson(res, 200, result, origin);
    return true;
  }

  if ((req.method === "GET" || req.method === "HEAD") && pathname === "/api/health") {
    sendJson(
      res,
      200,
      {
        ok: true,
        version: APP_VERSION,
        platform: process.platform,
        cwd: ctx.disableHostLocal ? "/" : os.homedir(),
        hostLocalDisabled: ctx.disableHostLocal,
        authRequired: ctx.requireAuth,
      },
      origin
    );
    return true;
  }

  if (req.method === "POST" && pathname === "/api/auth/register") {
    const b = await readJsonBody<{ email: string; password: string; displayName?: string; deviceName?: string }>(req);
    const { evictedTokenHashes, ...session } = await ctx.authManager.register(b, clientIp);
    if (evictedTokenHashes.length > 0) {
      ctx.disconnectWebSocketsByHashes(new Set(evictedTokenHashes), "Session limit evicted");
    }
    await ctx.syncStore.appendAudit(session.user.id, {
      actorEmail: session.user.email,
      action: "auth.register",
      target: typeof b.deviceName === "string" ? b.deviceName : "desktop",
    });
    sendJson(res, 200, session, origin);
    return true;
  }

  if (req.method === "POST" && pathname === "/api/auth/login") {
    const b = await readJsonBody<{ email: string; password: string; deviceName?: string }>(req);
    const { evictedTokenHashes, ...session } = await ctx.authManager.login(b, clientIp);
    if (evictedTokenHashes.length > 0) {
      ctx.disconnectWebSocketsByHashes(new Set(evictedTokenHashes), "Session limit evicted");
    }
    await ctx.syncStore.appendAudit(session.user.id, {
      actorEmail: session.user.email,
      action: "auth.login",
      target: typeof b.deviceName === "string" ? b.deviceName : "desktop",
    });
    sendJson(res, 200, session, origin);
    return true;
  }

  if (req.method === "GET" && pathname === "/api/auth/me") {
    if (!authCtx) {
      sendJson(res, 401, { error: "Необходима авторизация" }, origin);
      return true;
    }
    sendJson(
      res,
      200,
      {
        user: authCtx.user,
        devices: ctx.authManager.listUserDevices(authCtx.user.id, authCtx.token),
      },
      origin
    );
    return true;
  }

  if (req.method === "POST" && pathname === "/api/auth/logout") {
    if (authCtx) {
      const revokedHash = sha256Hex(authCtx.token);
      await ctx.syncStore.appendAudit(authCtx.user.id, {
        actorEmail: authCtx.user.email,
        action: "auth.logout",
        target: "session",
      });
      await ctx.authManager.logout(authCtx.token);
      ctx.disconnectWebSocketsByHashes(new Set([revokedHash]), "Logged out");
      if (!ctx.authManager.hasActiveSessionsForUser(authCtx.user.id)) {
        await ctx.teardownScopeResources(authCtx.user.id);
      }
    }
    sendJson(res, 200, { ok: true }, origin);
    return true;
  }

  if (req.method === "POST" && pathname === "/api/auth/logout-all") {
    if (!authCtx) {
      sendJson(res, 401, { error: "Необходима авторизация" }, origin);
      return true;
    }
    const revokedHashes = await ctx.authManager.logoutAll(authCtx.user.id, authCtx.token);
    await ctx.syncStore.appendAudit(authCtx.user.id, {
      actorEmail: authCtx.user.email,
      action: "auth.logout_all",
      target: `${revokedHashes.length} sessions`,
    });
    ctx.disconnectWebSocketsByHashes(new Set(revokedHashes), "Session revoked");
    sendJson(res, 200, { ok: true, revoked: revokedHashes.length }, origin);
    return true;
  }

  if (req.method === "DELETE" && pathname.startsWith("/api/auth/sessions/")) {
    if (!authCtx) {
      sendJson(res, 401, { error: "Необходима авторизация" }, origin);
      return true;
    }
    const targetSessionId = safeDecodeParam(pathname.slice("/api/auth/sessions/".length));
    const revokedHash = await ctx.authManager.revokeSessionById(authCtx.user.id, targetSessionId);
    if (!revokedHash) {
      sendJson(res, 404, { error: "Сессия устройства не найдена" }, origin);
      return true;
    }
    await ctx.syncStore.appendAudit(authCtx.user.id, {
      actorEmail: authCtx.user.email,
      action: "auth.revoke_device",
      target: stripAuditControls(targetSessionId).slice(0, 64),
    });
    ctx.disconnectWebSocketsByHashes(new Set([revokedHash]), "Session revoked");
    sendJson(res, 200, { revoked: true }, origin);
    return true;
  }

  return false;
}
