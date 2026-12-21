import { WebSocket, type WebSocketServer } from "ws";
import { parseSafeJson } from "@terminvox/core";
import { WS_AUTH_DEADLINE_MS, sha256Hex, type GatewayContext } from "./gatewayContext.js";

export function attachWsHandlers(wss: WebSocketServer, ctx: GatewayContext): void {
  wss.on("connection", (ws) => {
    ctx.setClientScope(ws, ctx.requireAuth ? "__unauthenticated__" : "local");
    ctx.wsAlive.set(ws, true);
    let authDeadline: ReturnType<typeof setTimeout> | undefined;
    const clearAuthDeadline = () => {
      if (authDeadline) {
        clearTimeout(authDeadline);
        authDeadline = undefined;
      }
    };
    if (ctx.requireAuth) {
      authDeadline = setTimeout(() => {
        if ((ctx.clients.get(ws) ?? "__unauthenticated__") === "__unauthenticated__" && ws.readyState === WebSocket.OPEN) {
          ws.close(4008, "Authentication timeout");
        }
      }, WS_AUTH_DEADLINE_MS);
      authDeadline.unref?.();
    }

    ws.on("pong", () => {
      ctx.wsAlive.set(ws, true);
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
            ctx.wsTokenHashes.delete(ws);
            for (const [rid, subs] of ctx.roomSubscribers.entries()) {
              subs.delete(ws);
              if (subs.size === 0) ctx.roomSubscribers.delete(rid);
            }
            if (ctx.requireAuth) {
              ctx.setClientScope(ws, "__unauthenticated__");
              if (ws.readyState === WebSocket.OPEN) {
                ws.send(JSON.stringify({ type: "auth-error", message: "Authorization required" }));
              }
            } else {
              ctx.setClientScope(ws, "local");
              if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "auth-ok" }));
            }
            return;
          }
          const verified = ctx.authManager.authenticate(msg.token);
          if (!verified) {
            ctx.wsTokenHashes.delete(ws);
            ctx.setClientScope(ws, ctx.requireAuth ? "__unauthenticated__" : "local");
            for (const [rid, subs] of ctx.roomSubscribers.entries()) {
              subs.delete(ws);
              if (subs.size === 0) ctx.roomSubscribers.delete(rid);
            }
            const fails = (ctx.wsAuthFailures.get(ws) ?? 0) + 1;
            ctx.wsAuthFailures.set(ws, fails);
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: "auth-error", message: "Invalid or expired session token" }));
              ws.close(fails >= 5 ? 4008 : 4001, fails >= 5 ? "Too many auth failures" : "Invalid session token");
            }
            return;
          }
          clearAuthDeadline();
          ctx.wsAuthFailures.set(ws, 0);
          ctx.setClientScope(ws, verified.user.id);
          ctx.wsTokenHashes.set(ws, sha256Hex(verified.token));
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: "auth-ok" }));
          }
        } else if (msg.type === "stdin") {
          if (typeof msg.sessionId !== "string" || typeof msg.data !== "string") return;
          const wsScope = ctx.clients.get(ws) ?? "__unauthenticated__";
          if (ctx.requireAuth && wsScope === "__unauthenticated__") return;
          const entry = ctx.sessionOwners.get(msg.sessionId);
          if (!entry || entry.scope !== wsScope) return;
          if (!ctx.sshManager.write(msg.sessionId, msg.data)) {
            ctx.localManager.write(msg.sessionId, msg.data);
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
          const wsScope = ctx.clients.get(ws) ?? "__unauthenticated__";
          if (ctx.requireAuth && wsScope === "__unauthenticated__") return;
          const entry = ctx.sessionOwners.get(msg.sessionId);
          if (!entry || entry.scope !== wsScope) return;
          ctx.sshManager.resize(msg.sessionId, msg.cols, msg.rows);
        } else if (msg.type === "multiplayer-join") {
          if (typeof msg.roomId !== "string" || !msg.roomId) return;
          const wsScope = ctx.clients.get(ws) ?? "__unauthenticated__";
          if (ctx.requireAuth && wsScope === "__unauthenticated__") return;
          const room = ctx.syncStore.getRoom(msg.roomId);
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
          const set = ctx.roomSubscribers.get(msg.roomId) ?? new Set<WebSocket>();
          set.add(ws);
          ctx.roomSubscribers.set(msg.roomId, set);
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
          const subs = ctx.roomSubscribers.get(msg.roomId);
          if (subs) {
            subs.delete(ws);
            if (subs.size === 0) ctx.roomSubscribers.delete(msg.roomId);
          }
        } else if (msg.type === "multiplayer-stdin") {
          if (typeof msg.roomId !== "string" || typeof msg.data !== "string") return;
          const wsScope = ctx.clients.get(ws) ?? "__unauthenticated__";
          if (ctx.requireAuth && wsScope === "__unauthenticated__") return;
          const subs = ctx.roomSubscribers.get(msg.roomId);
          if (!subs || !subs.has(ws)) return;
          const room = ctx.syncStore.getRoom(msg.roomId);
          if (room && room.mode === "read-write") {
            if (!ctx.sshManager.write(room.sessionId, msg.data)) {
              ctx.localManager.write(room.sessionId, msg.data);
            }
          }
        } else if (msg.type === "ping") {
          ctx.wsAlive.set(ws, true);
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
      ctx.deleteClientScope(ws);
      ctx.wsTokenHashes.delete(ws);
      ctx.wsAlive.delete(ws);
      for (const [rid, subs] of ctx.roomSubscribers.entries()) {
        subs.delete(ws);
        if (subs.size === 0) ctx.roomSubscribers.delete(rid);
      }
    });
  });
}
