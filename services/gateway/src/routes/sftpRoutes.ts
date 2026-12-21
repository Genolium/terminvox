import type http from "node:http";
import { pipeline } from "node:stream/promises";
import {
  readJsonBody,
  securityHeaders,
  sendJson,
  stripAuditControls,
  type GatewayContext,
  type RequestContext,
} from "../gatewayContext.js";
import { HttpError } from "../httpUtils.js";
import { TransferCancelledError } from "../sftpManager.js";

function createResponseAbortController(res: http.ServerResponse): { signal: AbortSignal; cleanup: () => void } {
  const ac = new AbortController();
  const onClose = () => {
    if (!res.writableEnded) ac.abort(new TransferCancelledError());
  };
  res.once("close", onClose);
  return { signal: ac.signal, cleanup: () => res.off("close", onClose) };
}

export async function handleSftpRoutes(rc: RequestContext, ctx: GatewayContext): Promise<boolean> {
  const { req, res, url, pathname, origin, reqHost, authCtx, scopeKey } = rc;

  if (req.method === "POST" && pathname === "/api/sftp/list") {
    const b = await readJsonBody<{ sessionId: string; path: string }>(req);
    ctx.assertSessionAccess(b.sessionId, scopeKey, true);
    sendJson(res, 200, await ctx.sftpManager.listRemote(b.sessionId, b.path), origin);
    return true;
  }
  if (req.method === "POST" && pathname === "/api/sftp/read") {
    const b = await readJsonBody<{ sessionId: string; path: string; encoding?: "utf8" | "base64" }>(req);
    ctx.assertSessionAccess(b.sessionId, scopeKey, true);
    sendJson(res, 200, await ctx.sftpManager.readRemoteFile(b.sessionId, b.path, b.encoding ?? "utf8"), origin);
    return true;
  }
  if (req.method === "POST" && pathname === "/api/sftp/write") {
    const b = await readJsonBody<{
      sessionId: string;
      path: string;
      content: string;
      useSudo?: boolean;
      encoding?: "utf8" | "base64";
    }>(req, 24 * 1024 * 1024);
    ctx.assertSessionAccess(b.sessionId, scopeKey, true);
    await ctx.sftpManager.writeRemoteFile(b.sessionId, b.path, b.content, Boolean(b.useSudo), b.encoding ?? "utf8");
    sendJson(res, 200, { ok: true }, origin);
    return true;
  }
  if (req.method === "POST" && pathname === "/api/sftp/mkdir") {
    const b = await readJsonBody<{ sessionId: string; path: string }>(req);
    ctx.assertSessionAccess(b.sessionId, scopeKey, true);
    await ctx.sftpManager.mkdir(b.sessionId, b.path);
    sendJson(res, 200, { ok: true }, origin);
    return true;
  }
  if (req.method === "POST" && pathname === "/api/sftp/delete") {
    const b = await readJsonBody<{ sessionId: string; path: string; isDir: boolean }>(req);
    ctx.assertSessionAccess(b.sessionId, scopeKey, true);
    await ctx.sftpManager.delete(b.sessionId, b.path, b.isDir);
    void ctx.syncStore
      .appendAudit(scopeKey, {
        actorEmail: authCtx?.user.email ?? "local-device",
        action: "sftp.delete",
        target: stripAuditControls(`${b.isDir ? "dir:" : "file:"}${b.path}`).slice(0, 256),
      })
      .catch(() => {});
    sendJson(res, 200, { ok: true }, origin);
    return true;
  }
  if (req.method === "POST" && pathname === "/api/sftp/rename") {
    const b = await readJsonBody<{ sessionId: string; oldPath: string; newPath: string }>(req);
    ctx.assertSessionAccess(b.sessionId, scopeKey, true);
    await ctx.sftpManager.rename(b.sessionId, b.oldPath, b.newPath);
    sendJson(res, 200, { ok: true }, origin);
    return true;
  }
  if (req.method === "POST" && pathname === "/api/sftp/chmod") {
    const b = await readJsonBody<{ sessionId: string; path: string; octalMode: string }>(req);
    ctx.assertSessionAccess(b.sessionId, scopeKey, true);
    await ctx.sftpManager.chmod(b.sessionId, b.path, b.octalMode);
    sendJson(res, 200, { ok: true }, origin);
    return true;
  }
  if (req.method === "POST" && pathname === "/api/sftp/upload-local") {
    if (ctx.disableHostLocal) throw new HttpError(403, "Доступ к ФС хоста отключён");
    const b = await readJsonBody<{ sessionId: string; localPath: string; remotePath: string; transferId?: string }>(req);
    ctx.assertSessionAccess(b.sessionId, scopeKey, true);
    const { signal, cleanup } = createResponseAbortController(res);
    try {
      sendJson(
        res,
        200,
        await ctx.sftpManager.uploadLocal(b.sessionId, b.localPath, b.remotePath, { transferId: b.transferId, signal }),
        origin
      );
    } finally {
      cleanup();
    }
    return true;
  }
  if (req.method === "POST" && pathname === "/api/sftp/download-local") {
    if (ctx.disableHostLocal) throw new HttpError(403, "Доступ к ФС хоста отключён");
    const b = await readJsonBody<{ sessionId: string; remotePath: string; localPath: string; transferId?: string }>(req);
    ctx.assertSessionAccess(b.sessionId, scopeKey, true);
    const { signal, cleanup } = createResponseAbortController(res);
    try {
      sendJson(
        res,
        200,
        await ctx.sftpManager.downloadLocal(b.sessionId, b.remotePath, b.localPath, { transferId: b.transferId, signal }),
        origin
      );
    } finally {
      cleanup();
    }
    return true;
  }
  if (req.method === "POST" && pathname === "/api/sftp/upload-dir-local") {
    if (ctx.disableHostLocal) throw new HttpError(403, "Доступ к ФС хоста отключён");
    const b = await readJsonBody<{ sessionId: string; localDir: string; remoteDir: string; transferId?: string }>(req);
    ctx.assertSessionAccess(b.sessionId, scopeKey, true);
    const { signal, cleanup } = createResponseAbortController(res);
    try {
      sendJson(
        res,
        200,
        await ctx.sftpManager.uploadDirLocal(b.sessionId, b.localDir, b.remoteDir, { transferId: b.transferId, signal }),
        origin
      );
    } finally {
      cleanup();
    }
    return true;
  }
  if (req.method === "POST" && pathname === "/api/sftp/download-dir-local") {
    if (ctx.disableHostLocal) throw new HttpError(403, "Доступ к ФС хоста отключён");
    const b = await readJsonBody<{ sessionId: string; remoteDir: string; localDir: string; transferId?: string }>(req);
    ctx.assertSessionAccess(b.sessionId, scopeKey, true);
    const { signal, cleanup } = createResponseAbortController(res);
    try {
      sendJson(
        res,
        200,
        await ctx.sftpManager.downloadDirLocal(b.sessionId, b.remoteDir, b.localDir, { transferId: b.transferId, signal }),
        origin
      );
    } finally {
      cleanup();
    }
    return true;
  }
  if (req.method === "POST" && pathname === "/api/sftp/remote-to-remote") {
    const b = await readJsonBody<{
      srcSessionId: string;
      srcPath: string;
      dstSessionId: string;
      dstPath: string;
      transferId?: string;
    }>(req);
    ctx.assertSessionAccess(b.srcSessionId, scopeKey, true);
    ctx.assertSessionAccess(b.dstSessionId, scopeKey, true);
    const { signal, cleanup } = createResponseAbortController(res);
    try {
      sendJson(
        res,
        200,
        await ctx.sftpManager.transferRemoteToRemote(b.srcSessionId, b.srcPath, b.dstSessionId, b.dstPath, {
          transferId: b.transferId,
          signal,
        }),
        origin
      );
    } finally {
      cleanup();
    }
    return true;
  }
  if (req.method === "POST" && pathname === "/api/sftp/remote-to-remote-dir") {
    const b = await readJsonBody<{
      srcSessionId: string;
      srcDir: string;
      dstSessionId: string;
      dstDir: string;
      transferId?: string;
    }>(req);
    ctx.assertSessionAccess(b.srcSessionId, scopeKey, true);
    ctx.assertSessionAccess(b.dstSessionId, scopeKey, true);
    const { signal, cleanup } = createResponseAbortController(res);
    try {
      sendJson(
        res,
        200,
        await ctx.sftpManager.transferDirRemoteToRemote(b.srcSessionId, b.srcDir, b.dstSessionId, b.dstDir, {
          transferId: b.transferId,
          signal,
        }),
        origin
      );
    } finally {
      cleanup();
    }
    return true;
  }
  if (req.method === "POST" && pathname === "/api/sftp/transfers/cancel") {
    const b = await readJsonBody<{ transferId?: string }>(req);
    if (typeof b?.transferId !== "string" || !b.transferId.trim() || b.transferId.length > 128) {
      throw new HttpError(400, "Укажите корректный transferId");
    }
    const cancelled = ctx.sftpManager.cancelTransfer(b.transferId.trim(), (sid) =>
      ctx.assertSessionAccess(sid, scopeKey, true)
    );
    sendJson(res, 200, { ok: true, cancelled }, origin);
    return true;
  }
  if (req.method === "GET" && pathname === "/api/sftp/download-stream") {
    const sessionId = url.searchParams.get("sessionId") || "";
    const remotePath = url.searchParams.get("path") || "";
    ctx.assertSessionAccess(sessionId, scopeKey, true);
    const { fileName, size, stream } = await ctx.sftpManager.openRemoteReadStream(sessionId, remotePath);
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
    return true;
  }
  if (req.method === "POST" && pathname === "/api/sftp/upload-stream") {
    const sessionId = url.searchParams.get("sessionId") || "";
    const remotePath = url.searchParams.get("path") || "";
    const transferId = url.searchParams.get("transferId") || undefined;
    ctx.assertSessionAccess(sessionId, scopeKey, true);
    const maxStreamBytes = 512 * 1024 * 1024;
    const rawLen = Number.parseInt(String(req.headers["content-length"] ?? ""), 10);
    if (Number.isFinite(rawLen) && rawLen > maxStreamBytes) {
      req.resume();
      throw new HttpError(413, `Upload exceeds ${maxStreamBytes} bytes`);
    }
    const expectedSize = Number.isFinite(rawLen) && rawLen >= 0 ? rawLen : undefined;
    const { signal, cleanup } = createResponseAbortController(res);
    try {
      const result = await ctx.sftpManager.writeRemoteStream(sessionId, remotePath, req, expectedSize, {
        transferId,
        signal,
      });
      sendJson(res, 200, { ok: true, bytes: result.bytes }, origin);
    } finally {
      cleanup();
    }
    return true;
  }
  if (req.method === "POST" && pathname === "/api/local-fs/list") {
    if (ctx.disableHostLocal) throw new HttpError(403, "Просмотр ФС шлюза отключён в облачном режиме");
    const b = await readJsonBody<{ path?: string }>(req);
    sendJson(res, 200, await ctx.sftpManager.listLocal(b.path), origin);
    return true;
  }

  return false;
}
