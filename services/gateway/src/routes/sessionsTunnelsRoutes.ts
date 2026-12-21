import { WebSocket } from "ws";
import type { HostProbeTarget, LocalShellRequest, SshConnectRequest, VoxPulseFleetTarget } from "@terminvox/transport";
import {
  readJsonBody,
  safeDecodeParam,
  sendJson,
  stripAuditControls,
  type GatewayContext,
  type RequestContext,
} from "../gatewayContext.js";
import { assertAllowedSshTarget, probeSingleHost } from "../hostProbe.js";
import { HttpError } from "../httpUtils.js";
import type { TunnelManager } from "../tunnelManager.js";
import { APP_VERSION } from "../version.js";

export async function handleSessionsTunnelsRoutes(rc: RequestContext, ctx: GatewayContext): Promise<boolean> {
  const { req, res, pathname, origin, clientIp, authCtx, scopeKey } = rc;

  if (req.method === "GET" && pathname === "/api/metrics") {
    const activeTunnels = ctx.tunnelManager
      .list()
      .filter((t) => (ctx.tunnelOwners.get(t.ruleId) ?? "local") === scopeKey).length;
    sendJson(
      res,
      200,
      {
        ok: true,
        version: APP_VERSION,
        uptimeSec: Math.max(0, Math.floor((Date.now() - ctx.serverStartedAt) / 1000)),
        scopeSessions: ctx.countOwnedSessions(scopeKey),
        activeTunnels,
        wsClients: ctx.clientsByScope.get(scopeKey)?.size ?? 0,
        memoryRssMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
        nodeVersion: process.version,
      },
      origin
    );
    return true;
  }

  if (req.method === "GET" && pathname === "/api/audit") {
    sendJson(res, 200, { logs: ctx.syncStore.listAudits(scopeKey) }, origin);
    return true;
  }

  if (req.method === "POST" && pathname === "/api/audit") {
    ctx.checkRouteRateLimit(`audit:${scopeKey}:${clientIp}`, 60);
    const b = await readJsonBody<{ action: string; target: string }>(req);
    const safeAction = stripAuditControls(b.action).slice(0, 64);
    const safeTarget = stripAuditControls(b.target).slice(0, 256);
    if (!safeAction) {
      throw new HttpError(400, "Укажите корректное событие аудита");
    }
    await ctx.syncStore.appendAudit(scopeKey, {
      actorEmail: authCtx?.user.email ?? "local-device",
      action: safeAction,
      target: safeTarget,
    });
    sendJson(res, 200, { ok: true }, origin);
    return true;
  }

  if (req.method === "POST" && pathname === "/api/sessions/ssh") {
    ctx.checkRouteRateLimit(`ssh:${scopeKey}:${clientIp}`, 60);
    const body = await readJsonBody<SshConnectRequest>(req);
    if (!body || typeof body.sessionId !== "string" || !body.sessionId.trim() || !body.host?.address) {
      throw new HttpError(400, "Укажите sessionId и адрес хоста");
    }
    ctx.assertSessionAccess(body.sessionId, scopeKey);
    const safeHost = await assertAllowedSshTarget(body.host, ctx.disableHostLocal);
    if (!ctx.sessionOwners.has(body.sessionId) && ctx.countOwnedSessions(scopeKey) >= ctx.MAX_SESSIONS_PER_SCOPE) {
      throw new HttpError(429, `Превышен лимит одновременных терминальных сессий (${ctx.MAX_SESSIONS_PER_SCOPE})`);
    }
    const ownerToken = Symbol(body.sessionId);
    ctx.sessionOwners.set(body.sessionId, { scope: scopeKey, token: ownerToken });
    try {
      const info = await ctx.sshManager.openSession({ ...body, host: safeHost });
      sendJson(res, 200, info, origin);
    } catch (err) {
      if (!ctx.sshManager.getSession(body.sessionId) && ctx.sessionOwners.get(body.sessionId)?.token === ownerToken) {
        ctx.sessionOwners.delete(body.sessionId);
      }
      throw err;
    }
    return true;
  }

  if (req.method === "POST" && pathname === "/api/sessions/local") {
    if (ctx.disableHostLocal) {
      throw new HttpError(403, "Локальный шелл сервера отключён в облачном Bastion-режиме");
    }
    const body = await readJsonBody<LocalShellRequest>(req);
    if (!body || typeof body.sessionId !== "string" || !body.sessionId.trim()) {
      throw new HttpError(400, "Укажите sessionId");
    }
    ctx.assertSessionAccess(body.sessionId, scopeKey);
    if (!ctx.sessionOwners.has(body.sessionId) && ctx.countOwnedSessions(scopeKey) >= ctx.MAX_SESSIONS_PER_SCOPE) {
      throw new HttpError(429, `Превышен лимит одновременных терминальных сессий (${ctx.MAX_SESSIONS_PER_SCOPE})`);
    }
    const ownerToken = Symbol(body.sessionId);
    ctx.sessionOwners.set(body.sessionId, { scope: scopeKey, token: ownerToken });
    try {
      const info = ctx.localManager.openSession(body);
      sendJson(res, 200, info, origin);
    } catch (err) {
      if (ctx.sessionOwners.get(body.sessionId)?.token === ownerToken) {
        ctx.sessionOwners.delete(body.sessionId);
      }
      throw err;
    }
    return true;
  }

  if (req.method === "DELETE" && pathname.startsWith("/api/sessions/")) {
    const id = safeDecodeParam(pathname.slice("/api/sessions/".length));
    ctx.assertSessionAccess(id, scopeKey);
    const closingEntry = ctx.sessionOwners.get(id);
    const hadSsh = ctx.sshManager.close(id);
    ctx.localManager.close(id);
    ctx.sftpManager.invalidateSession(id);
    const removedRoomIds = ctx.syncStore.removeRoomsForSession(id);
    for (const rId of removedRoomIds) {
      const subs = ctx.roomSubscribers.get(rId);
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
        ctx.roomSubscribers.delete(rId);
      }
    }
    if (hadSsh && closingEntry) {
      // Only remove ownership if a new session with the same ID hasn't been created since
      setTimeout(() => {
        if (ctx.sessionOwners.get(id)?.token === closingEntry.token) {
          ctx.sessionOwners.delete(id);
        }
      }, 1500).unref();
    } else if (closingEntry) {
      ctx.sessionOwners.delete(id);
    }
    sendJson(res, 200, { closed: true }, origin);
    return true;
  }

  if (req.method === "GET" && pathname === "/api/tunnels") {
    const visible = ctx.tunnelManager.list().filter((t) => (ctx.tunnelOwners.get(t.ruleId) ?? "local") === scopeKey);
    sendJson(res, 200, visible, origin);
    return true;
  }

  if (req.method === "POST" && pathname === "/api/tunnels/start") {
    const b = await readJsonBody<{ rule: Parameters<TunnelManager["start"]>[0]; host: SshConnectRequest["host"] }>(req);
    if (!b?.rule?.id || !b?.host?.address) {
      throw new HttpError(400, "Укажите rule.id и host.address для запуска туннеля");
    }
    ctx.assertTunnelAccess(b.rule.id, scopeKey);
    const safeHost = await assertAllowedSshTarget(b.host, ctx.disableHostLocal);
    if (!ctx.tunnelOwners.has(b.rule.id)) {
      let ownedTunnels = 0;
      for (const tOwner of ctx.tunnelOwners.values()) {
        if (tOwner === scopeKey) ownedTunnels += 1;
      }
      if (ownedTunnels >= ctx.MAX_TUNNELS_PER_SCOPE) {
        throw new HttpError(429, `Превышен лимит активных туннелей на пользователя (${ctx.MAX_TUNNELS_PER_SCOPE})`);
      }
    }
    ctx.tunnelOwners.set(b.rule.id, scopeKey);
    try {
      const started = await ctx.tunnelManager.start(b.rule, safeHost);
      void ctx.syncStore
        .appendAudit(scopeKey, {
          actorEmail: authCtx?.user.email ?? "local-device",
          action: "tunnel.start",
          target: stripAuditControls(`${b.rule.direction} ${b.rule.localPort} -> ${b.host.address}`).slice(0, 256),
        })
        .catch(() => {});
      sendJson(res, 200, started, origin);
    } catch (err) {
      if (!ctx.tunnelManager.list().some((t) => t.ruleId === b.rule.id)) {
        ctx.tunnelOwners.delete(b.rule.id);
      }
      throw err;
    }
    return true;
  }

  if (req.method === "DELETE" && pathname.startsWith("/api/tunnels/")) {
    const id = safeDecodeParam(pathname.slice("/api/tunnels/".length));
    ctx.assertTunnelAccess(id, scopeKey);
    await ctx.tunnelManager.stop(id);
    ctx.tunnelOwners.delete(id);
    sendJson(res, 200, { stopped: true }, origin);
    return true;
  }

  if (req.method === "POST" && pathname === "/api/multiexec") {
    ctx.checkRouteRateLimit(`multiexec:${scopeKey}:${clientIp}`, 20);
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
      const safeHost = await assertAllowedSshTarget(tgt.host, ctx.disableHostLocal);
      safeTargets.push({ ...tgt, host: safeHost });
    }
    const results = await ctx.sshManager.runMultiExec(safeTargets, b.command);
    void ctx.syncStore
      .appendAudit(scopeKey, {
        actorEmail: authCtx?.user.email ?? "local-device",
        action: "multiexec.run",
        target: stripAuditControls(`${b.targets.length} hosts: ${b.command}`).slice(0, 256),
      })
      .catch(() => {});
    sendJson(res, 200, results, origin);
    return true;
  }

  if (req.method === "POST" && pathname === "/api/pulse/fleet") {
    ctx.checkRouteRateLimit(`pulse-fleet:${scopeKey}:${clientIp}`, 30);
    const b = await readJsonBody<{ targets?: VoxPulseFleetTarget[] }>(req);
    if (!Array.isArray(b?.targets)) {
      throw new HttpError(400, "Укажите массив targets для VoxPulse Fleet");
    }
    if (b.targets.length > 25) {
      throw new HttpError(400, "Максимум 25 хостов за один опрос VoxPulse Fleet");
    }
    const safeTargets: VoxPulseFleetTarget[] = [];
    for (const tgt of b.targets) {
      if (!tgt || typeof tgt.hostId !== "string" || typeof tgt.label !== "string") {
        throw new HttpError(400, "Некорректная цель в списке VoxPulse Fleet");
      }
      const hasSession = typeof tgt.sessionId === "string" && tgt.sessionId.trim().length > 0;
      if (hasSession) {
        ctx.assertSessionAccess(tgt.sessionId!.trim(), scopeKey, false);
      }
      let safeHost: SshConnectRequest["host"] | undefined;
      if (tgt.host?.address) {
        safeHost = await assertAllowedSshTarget(tgt.host, ctx.disableHostLocal);
      }
      if (!hasSession && !safeHost) {
        throw new HttpError(400, "Укажите sessionId или host.address для телеметрии");
      }
      safeTargets.push({
        hostId: tgt.hostId,
        label: tgt.label,
        ...(hasSession ? { sessionId: tgt.sessionId!.trim() } : {}),
        ...(safeHost ? { host: safeHost } : {}),
      });
    }
    const items = await ctx.sshManager.fetchVoxPulseFleet(safeTargets);
    sendJson(res, 200, { items, collectedAt: Date.now() }, origin);
    return true;
  }

  if (req.method === "GET" && pathname.startsWith("/api/pulse/")) {
    const sessionId = safeDecodeParam(pathname.slice("/api/pulse/".length));
    ctx.assertSessionAccess(sessionId, scopeKey, true);
    sendJson(res, 200, await ctx.sshManager.fetchVoxPulse(sessionId), origin);
    return true;
  }

  if (req.method === "POST" && pathname === "/api/hosts/probe") {
    ctx.checkRouteRateLimit(`probe:${scopeKey}:${clientIp}`, 30);
    const b = await readJsonBody<{ targets: HostProbeTarget[]; timeoutMs?: number }>(req);
    if (!b || !Array.isArray(b.targets) || b.targets.length === 0) {
      throw new HttpError(400, "Укажите список целей для проверки");
    }
    const safeTimeout = Math.max(500, Math.min(5000, Math.round(Number(b.timeoutMs) || 3000)));
    const slice = b.targets.slice(0, 25);
    const results = await Promise.all(
      slice.map((t) => probeSingleHost(t, safeTimeout, ctx.disableHostLocal))
    );
    sendJson(res, 200, { results }, origin);
    return true;
  }

  return false;
}
