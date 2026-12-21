import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { WebSocket } from "ws";
import { EncryptedBlobSchema, SyncEnvelopeSchema, type SyncEnvelope } from "@terminvox/core";
import type { SshConnectRequest, StoredVaultPayload } from "@terminvox/transport";
import {
  MAX_SSH_CONFIG_BYTES,
  readJsonBody,
  safeDecodeParam,
  sendJson,
  stripAuditControls,
  type GatewayContext,
  type RequestContext,
} from "../gatewayContext.js";
import { assertAllowedSshTarget } from "../hostProbe.js";
import { HttpError } from "../httpUtils.js";
import { generateOpenSshKeypairAsync } from "../keygen.js";
import { isValidOpenSshPublicKey } from "../sshManager.js";
import { resolveVoxAi } from "../voxAi.js";

export async function handleVaultMiscRoutes(rc: RequestContext, ctx: GatewayContext): Promise<boolean> {
  const { req, res, url, pathname, origin, clientIp, authCtx, scopeKey } = rc;

  if (req.method === "POST" && pathname === "/api/keys/generate") {
    ctx.checkRouteRateLimit(`keygen:${scopeKey}:${clientIp}`, 20);
    const b = await readJsonBody<{ algorithm: string; comment?: string }>(req);
    if (b?.algorithm !== "ed25519" && b?.algorithm !== "rsa" && b?.algorithm !== "ecdsa") {
      throw new HttpError(400, "Недопустимый алгоритм ключа (поддерживаются ed25519, rsa, ecdsa)");
    }
    const safeComment =
      typeof b.comment === "string"
        ? b.comment.replace(/[^a-zA-Z0-9._@+\- ]/g, "").trim().slice(0, 64) || undefined
        : undefined;
    sendJson(res, 200, await generateOpenSshKeypairAsync(b.algorithm, safeComment), origin);
    return true;
  }

  if (req.method === "POST" && pathname === "/api/keys/copy-id") {
    ctx.checkRouteRateLimit(`copy-id:${scopeKey}:${clientIp}`, 20);
    const b = await readJsonBody<{ host: SshConnectRequest["host"]; publicKey: string }>(req);
    if (!b?.host?.address || typeof b?.publicKey !== "string") {
      throw new HttpError(400, "Укажите host и publicKey");
    }
    if (!isValidOpenSshPublicKey(b.publicKey)) {
      throw new HttpError(400, "Некорректный формат публичного OpenSSH-ключа");
    }
    const safeHost = await assertAllowedSshTarget(b.host, ctx.disableHostLocal);
    await ctx.sshManager.copyPublicKey(safeHost, b.publicKey);
    void ctx.syncStore
      .appendAudit(scopeKey, {
        actorEmail: authCtx?.user.email ?? "local-device",
        action: "key.copy_id",
        target: stripAuditControls(`${b.host.username}@${b.host.address}:${b.host.port}`).slice(0, 256),
      })
      .catch(() => {});
    sendJson(res, 200, { ok: true }, origin);
    return true;
  }

  if (req.method === "GET" && pathname === "/api/import/ssh-config") {
    if (ctx.disableHostLocal) {
      sendJson(res, 200, { raw: "", path: "~/.ssh/config" }, origin);
      return true;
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
    return true;
  }

  if (req.method === "GET" && pathname === "/api/vault") {
    sendJson(res, 200, { vault: await ctx.syncStore.loadVault(scopeKey) }, origin);
    return true;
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
    await ctx.syncStore.saveVault({ ...body, blob: validBlob.data }, scopeKey);
    sendJson(res, 200, { ok: true }, origin);
    return true;
  }
  if (req.method === "DELETE" && pathname === "/api/vault") {
    await ctx.syncStore.deleteVault(scopeKey);
    sendJson(res, 200, { deleted: true }, origin);
    return true;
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
      revision = await ctx.syncStore.pushEnvelope(vaultId, validated.data, scopeKey);
    } catch (err) {
      if (err instanceof Error && err.message.includes("quota exceeded")) {
        throw new HttpError(429, err.message);
      }
      throw err;
    }
    ctx.broadcastEvent({ type: "sync-update", vaultId, revision }, scopeKey);
    sendJson(res, 200, { revision }, origin);
    return true;
  }

  if (req.method === "GET" && /^\/api\/sync\/([^/]+)\/pull$/.test(pathname)) {
    const vaultId = safeDecodeParam(pathname.split("/")[3]);
    const since = Number.parseInt(url.searchParams.get("since") ?? "0", 10) || 0;
    sendJson(res, 200, ctx.syncStore.pullEnvelopes(vaultId, Math.max(0, since), scopeKey), origin);
    return true;
  }

  if (req.method === "POST" && pathname === "/api/multiplayer/rooms") {
    ctx.checkRouteRateLimit(`mp-room:${scopeKey}:${clientIp}`, 30);
    const b = await readJsonBody<{ sessionId: string; mode: "read-only" | "read-write" }>(req);
    if (!b?.sessionId || (b.mode !== "read-only" && b.mode !== "read-write")) {
      throw new HttpError(400, "Укажите sessionId и корректный mode (read-only | read-write)");
    }
    ctx.assertSessionAccess(b.sessionId, scopeKey, true);
    const { room, evictedRoomIds } = ctx.syncStore.createRoom(b.sessionId, b.mode, scopeKey);
    for (const evId of evictedRoomIds) {
      const subs = ctx.roomSubscribers.get(evId);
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
        ctx.roomSubscribers.delete(evId);
      }
    }
    sendJson(res, 200, { roomId: room.roomId }, origin);
    return true;
  }

  if (req.method === "POST" && pathname === "/api/ai/command") {
    ctx.checkRouteRateLimit(`ai:${scopeKey}:${clientIp}`, 30);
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
    const result = await resolveVoxAi(b, ctx.disableHostLocal);
    sendJson(res, 200, result, origin);
    return true;
  }

  return false;
}
