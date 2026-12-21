import type { SyncEnvelope, VaultRole, WrappedTeamVaultKey } from "@terminvox/core";
import {
  readJsonBody,
  safeDecodeParam,
  sendJson,
  stripAuditControls,
  type GatewayContext,
  type RequestContext,
} from "../gatewayContext.js";
import { HttpError } from "../httpUtils.js";

export async function handleTeamRoutes(rc: RequestContext, ctx: GatewayContext): Promise<boolean> {
  const { req, res, url, pathname, origin, clientIp, authCtx, scopeKey } = rc;
  if (!pathname.startsWith("/api/team/")) {
    return false;
  }
  if (!authCtx) {
    throw new HttpError(401, "Командные сейфы требуют входа в аккаунт VoxSync");
  }

  if (req.method === "PUT" && pathname === "/api/team/keys") {
    ctx.checkRouteRateLimit(`team-keys:${scopeKey}:${clientIp}`, 30);
    const b = await readJsonBody<{ x25519PublicB64: string; ed25519PublicB64: string }>(req);
    await ctx.teamStore.registerPublicKeys(authCtx.user, b);
    sendJson(res, 200, { ok: true }, origin);
    return true;
  }

  if (req.method === "GET" && pathname === "/api/team/users/lookup") {
    ctx.checkRouteRateLimit(`team-lookup:${scopeKey}:${clientIp}`, 30);
    const email = url.searchParams.get("email") || "";
    const found = ctx.teamStore.lookupUserByEmail(email);
    if (!found) {
      throw new HttpError(404, "Пользователь с таким email не найден среди участников командных сейфов");
    }
    sendJson(res, 200, found, origin);
    return true;
  }

  if (req.method === "GET" && pathname === "/api/team/vaults") {
    sendJson(res, 200, { vaults: ctx.teamStore.listVaultsForUser(authCtx.user.id) }, origin);
    return true;
  }

  if (req.method === "POST" && pathname === "/api/team/vaults") {
    ctx.checkRouteRateLimit(`team-create:${scopeKey}:${clientIp}`, 20);
    const b = await readJsonBody<{
      vaultId?: string;
      name: string;
      ownerWrappedKey: WrappedTeamVaultKey;
      initialEnvelope: SyncEnvelope;
    }>(req, 10 * 1024 * 1024);
    const vault = await ctx.teamStore.createVault(authCtx.user, b);
    void ctx.syncStore
      .appendAudit(scopeKey, {
        actorEmail: authCtx.user.email,
        action: "team.create",
        target: stripAuditControls(`${vault.id}:${vault.name}`).slice(0, 256),
      })
      .catch(() => {});
    sendJson(res, 200, { vault }, origin);
    return true;
  }

  const membersMatch = /^\/api\/team\/vaults\/([^/]+)\/members$/.exec(pathname);
  if (req.method === "POST" && membersMatch) {
    ctx.checkRouteRateLimit(`team-invite:${scopeKey}:${clientIp}`, 30);
    const vaultId = safeDecodeParam(membersMatch[1]);
    const b = await readJsonBody<{ email: string; role: VaultRole; wrappedKey: WrappedTeamVaultKey }>(req);
    const { vault, targetUserId } = await ctx.teamStore.inviteMember(vaultId, authCtx.user.id, b);
    ctx.broadcastEvent({ type: "sync-update", vaultId, revision: vault.revision }, targetUserId);
    void ctx.syncStore
      .appendAudit(scopeKey, {
        actorEmail: authCtx.user.email,
        action: "team.invite",
        target: stripAuditControls(`${vaultId}:${b.email}:${b.role}`).slice(0, 256),
      })
      .catch(() => {});
    sendJson(res, 200, { vault }, origin);
    return true;
  }

  const removeMemberMatch = /^\/api\/team\/vaults\/([^/]+)\/members\/([^/]+)$/.exec(pathname);
  if (req.method === "DELETE" && removeMemberMatch) {
    const vaultId = safeDecodeParam(removeMemberMatch[1]);
    const targetUserId = safeDecodeParam(removeMemberMatch[2]);
    const b = await readJsonBody<{
      keyVersion?: number;
      wrappedKeysByUserId?: Record<string, WrappedTeamVaultKey>;
      envelope?: SyncEnvelope;
    }>(req, 10 * 1024 * 1024);
    const rotation =
      b && typeof b.keyVersion === "number" && b.wrappedKeysByUserId && b.envelope
        ? { keyVersion: b.keyVersion, wrappedKeysByUserId: b.wrappedKeysByUserId, envelope: b.envelope }
        : undefined;
    const { vault, remainingMemberIds, rotated, revision } = await ctx.teamStore.removeMember(
      vaultId,
      authCtx.user.id,
      targetUserId,
      rotation
    );
    if (rotated) {
      for (const uid of remainingMemberIds) {
        ctx.broadcastEvent({ type: "sync-update", vaultId, revision }, uid);
      }
    }
    void ctx.syncStore
      .appendAudit(scopeKey, {
        actorEmail: authCtx.user.email,
        action: "team.remove_member",
        target: stripAuditControls(`${vaultId}:${targetUserId}${rotated ? ":rotated" : ""}`).slice(0, 256),
      })
      .catch(() => {});
    sendJson(res, 200, { vault }, origin);
    return true;
  }

  const pushMatch = /^\/api\/team\/vaults\/([^/]+)\/push$/.exec(pathname);
  if (req.method === "POST" && pushMatch) {
    const vaultId = safeDecodeParam(pushMatch[1]);
    const b = await readJsonBody<{ envelope: SyncEnvelope; keyVersion: number }>(req, 10 * 1024 * 1024);
    if (!b || typeof b.keyVersion !== "number" || !b.envelope) {
      throw new HttpError(400, "Укажите envelope и keyVersion");
    }
    const { revision, memberIds } = await ctx.teamStore.pushEnvelope(vaultId, authCtx.user.id, b.envelope, b.keyVersion);
    for (const uid of memberIds) {
      ctx.broadcastEvent({ type: "sync-update", vaultId, revision }, uid);
    }
    sendJson(res, 200, { revision }, origin);
    return true;
  }

  const vaultMatch = /^\/api\/team\/vaults\/([^/]+)$/.exec(pathname);
  if (req.method === "DELETE" && vaultMatch) {
    const vaultId = safeDecodeParam(vaultMatch[1]);
    const formerMembers = await ctx.teamStore.deleteVault(vaultId, authCtx.user.id);
    for (const uid of formerMembers) {
      ctx.broadcastEvent({ type: "sync-update", vaultId, revision: 0 }, uid);
    }
    void ctx.syncStore
      .appendAudit(scopeKey, {
        actorEmail: authCtx.user.email,
        action: "team.delete",
        target: stripAuditControls(vaultId).slice(0, 256),
      })
      .catch(() => {});
    sendJson(res, 200, { deleted: true }, origin);
    return true;
  }

  return false;
}
