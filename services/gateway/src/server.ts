import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { WebSocket, WebSocketServer } from "ws";
import type { SyncEnvelope } from "@terminvox/core";
import type {
  LocalShellRequest,
  SshConnectRequest,
  StoredVaultPayload,
  TerminalServerEvent,
} from "@terminvox/transport";
import { AuthError, AuthManager } from "./authManager.js";
import { generateOpenSshKeypair } from "./keygen.js";
import { LocalShellManager } from "./localShellManager.js";
import { SftpManager } from "./sftpManager.js";
import { SshHostKeyError, SshManager } from "./sshManager.js";
import { SyncStore } from "./syncStore.js";
import { TunnelManager } from "./tunnelManager.js";

async function readJsonBody<T>(req: http.IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const text = Buffer.concat(chunks).toString("utf8");
  return (text ? JSON.parse(text) : {}) as T;
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
  });
  res.end(JSON.stringify(payload));
}

export async function createGatewayServer(dataDir?: string) {
  const syncStore = new SyncStore(dataDir);
  const authManager = new AuthManager(dataDir);
  await Promise.all([syncStore.init(), authManager.init()]);

  const clients = new Set<WebSocket>();
  const roomSubscribers = new Map<string, Set<WebSocket>>();

  const broadcastEvent = (ev: TerminalServerEvent) => {
    const raw = JSON.stringify(ev);
    for (const ws of clients) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(raw);
      }
    }
    if (ev.type === "data") {
      const matchingRooms = syncStore.recordRoomOutput(ev.sessionId, ev.data);
      for (const room of matchingRooms) {
        const subs = roomSubscribers.get(room.roomId);
        if (!subs) continue;
        const mpRaw = JSON.stringify({ type: "multiplayer-data", roomId: room.roomId, data: ev.data });
        for (const ws of subs) {
          if (ws.readyState === WebSocket.OPEN) ws.send(mpRaw);
        }
      }
    }
  };

  const sshManager = new SshManager(broadcastEvent);
  const localManager = new LocalShellManager(broadcastEvent);
  const sftpManager = new SftpManager(sshManager, broadcastEvent);
  const tunnelManager = new TunnelManager();

  const server = http.createServer(async (req, res) => {
    if (req.method === "OPTIONS") {
      sendJson(res, 204, {});
      return;
    }

    const url = new URL(req.url || "/", "http://127.0.0.1");
    const pathname = url.pathname;
    const authCtx = authManager.authenticate(req.headers.authorization);
    const scopeKey = authCtx ? authCtx.user.id : "local";

    try {
      if (req.method === "GET" && pathname === "/api/health") {
        sendJson(res, 200, {
          ok: true,
          version: "2.0.0",
          platform: process.platform,
          cwd: os.homedir(),
        });
        return;
      }

      if (req.method === "POST" && pathname === "/api/auth/register") {
        const b = await readJsonBody<{ email: string; password: string; displayName?: string; deviceName?: string }>(req);
        const session = await authManager.register(b);
        await syncStore.appendAudit(session.user.id, {
          actorEmail: session.user.email,
          action: "auth.register",
          target: b.deviceName || "desktop",
        });
        sendJson(res, 200, session);
        return;
      }

      if (req.method === "POST" && pathname === "/api/auth/login") {
        const b = await readJsonBody<{ email: string; password: string; deviceName?: string }>(req);
        const session = await authManager.login(b);
        await syncStore.appendAudit(session.user.id, {
          actorEmail: session.user.email,
          action: "auth.login",
          target: b.deviceName || "desktop",
        });
        sendJson(res, 200, session);
        return;
      }

      if (req.method === "GET" && pathname === "/api/auth/me") {
        if (!authCtx) {
          sendJson(res, 401, { error: "Необходима авторизация" });
          return;
        }
        sendJson(res, 200, {
          user: authCtx.user,
          devices: authManager.listUserDevices(authCtx.user.id, authCtx.token),
        });
        return;
      }

      if (req.method === "POST" && pathname === "/api/auth/logout") {
        if (authCtx) {
          await syncStore.appendAudit(authCtx.user.id, {
            actorEmail: authCtx.user.email,
            action: "auth.logout",
            target: "session",
          });
          await authManager.logout(authCtx.token);
        }
        sendJson(res, 200, { ok: true });
        return;
      }

      if (req.method === "GET" && pathname === "/api/audit") {
        sendJson(res, 200, { logs: syncStore.listAudits(scopeKey) });
        return;
      }

      if (req.method === "POST" && pathname === "/api/audit") {
        const b = await readJsonBody<{ action: string; target: string }>(req);
        await syncStore.appendAudit(scopeKey, {
          actorEmail: authCtx?.user.email ?? "local-device",
          action: b.action,
          target: b.target,
        });
        sendJson(res, 200, { ok: true });
        return;
      }

      if (req.method === "POST" && pathname === "/api/sessions/ssh") {
        const body = await readJsonBody<SshConnectRequest>(req);
        const info = await sshManager.openSession(body);
        sendJson(res, 200, info);
        return;
      }

      if (req.method === "POST" && pathname === "/api/sessions/local") {
        const body = await readJsonBody<LocalShellRequest>(req);
        const info = localManager.openSession(body);
        sendJson(res, 200, info);
        return;
      }

      if (req.method === "DELETE" && pathname.startsWith("/api/sessions/")) {
        const id = decodeURIComponent(pathname.slice("/api/sessions/".length));
        sshManager.close(id);
        localManager.close(id);
        sendJson(res, 200, { closed: true });
        return;
      }

      if (req.method === "POST" && pathname === "/api/sftp/list") {
        const b = await readJsonBody<{ sessionId: string; path: string }>(req);
        sendJson(res, 200, await sftpManager.listRemote(b.sessionId, b.path));
        return;
      }
      if (req.method === "POST" && pathname === "/api/sftp/read") {
        const b = await readJsonBody<{ sessionId: string; path: string }>(req);
        sendJson(res, 200, await sftpManager.readRemoteFile(b.sessionId, b.path));
        return;
      }
      if (req.method === "POST" && pathname === "/api/sftp/write") {
        const b = await readJsonBody<{ sessionId: string; path: string; content: string; useSudo?: boolean }>(req);
        await sftpManager.writeRemoteFile(b.sessionId, b.path, b.content, Boolean(b.useSudo));
        sendJson(res, 200, { ok: true });
        return;
      }
      if (req.method === "POST" && pathname === "/api/sftp/mkdir") {
        const b = await readJsonBody<{ sessionId: string; path: string }>(req);
        await sftpManager.mkdir(b.sessionId, b.path);
        sendJson(res, 200, { ok: true });
        return;
      }
      if (req.method === "POST" && pathname === "/api/sftp/delete") {
        const b = await readJsonBody<{ sessionId: string; path: string; isDir: boolean }>(req);
        await sftpManager.delete(b.sessionId, b.path, b.isDir);
        sendJson(res, 200, { ok: true });
        return;
      }
      if (req.method === "POST" && pathname === "/api/sftp/rename") {
        const b = await readJsonBody<{ sessionId: string; oldPath: string; newPath: string }>(req);
        await sftpManager.rename(b.sessionId, b.oldPath, b.newPath);
        sendJson(res, 200, { ok: true });
        return;
      }
      if (req.method === "POST" && pathname === "/api/sftp/chmod") {
        const b = await readJsonBody<{ sessionId: string; path: string; octalMode: string }>(req);
        await sftpManager.chmod(b.sessionId, b.path, b.octalMode);
        sendJson(res, 200, { ok: true });
        return;
      }
      if (req.method === "POST" && pathname === "/api/sftp/upload-local") {
        const b = await readJsonBody<{ sessionId: string; localPath: string; remotePath: string }>(req);
        sendJson(res, 200, await sftpManager.uploadLocal(b.sessionId, b.localPath, b.remotePath));
        return;
      }
      if (req.method === "POST" && pathname === "/api/sftp/download-local") {
        const b = await readJsonBody<{ sessionId: string; remotePath: string; localPath: string }>(req);
        sendJson(res, 200, await sftpManager.downloadLocal(b.sessionId, b.remotePath, b.localPath));
        return;
      }
      if (req.method === "POST" && pathname === "/api/sftp/remote-to-remote") {
        const b = await readJsonBody<{ srcSessionId: string; srcPath: string; dstSessionId: string; dstPath: string }>(req);
        sendJson(res, 200, await sftpManager.transferRemoteToRemote(b.srcSessionId, b.srcPath, b.dstSessionId, b.dstPath));
        return;
      }
      if (req.method === "POST" && pathname === "/api/local-fs/list") {
        const b = await readJsonBody<{ path?: string }>(req);
        sendJson(res, 200, await sftpManager.listLocal(b.path));
        return;
      }

      if (req.method === "GET" && pathname === "/api/tunnels") {
        sendJson(res, 200, tunnelManager.list());
        return;
      }
      if (req.method === "POST" && pathname === "/api/tunnels/start") {
        const b = await readJsonBody<{ rule: Parameters<TunnelManager["start"]>[0]; host: SshConnectRequest["host"] }>(req);
        sendJson(res, 200, await tunnelManager.start(b.rule, b.host));
        return;
      }
      if (req.method === "DELETE" && pathname.startsWith("/api/tunnels/")) {
        const id = decodeURIComponent(pathname.slice("/api/tunnels/".length));
        await tunnelManager.stop(id);
        sendJson(res, 200, { stopped: true });
        return;
      }

      if (req.method === "POST" && pathname === "/api/keys/generate") {
        const b = await readJsonBody<{ algorithm: "ed25519" | "rsa" | "ecdsa"; comment?: string }>(req);
        sendJson(res, 200, generateOpenSshKeypair(b.algorithm, b.comment));
        return;
      }
      if (req.method === "POST" && pathname === "/api/keys/copy-id") {
        const b = await readJsonBody<{ host: SshConnectRequest["host"]; publicKey: string }>(req);
        await sshManager.copyPublicKey(b.host, b.publicKey);
        sendJson(res, 200, { ok: true });
        return;
      }
      if (req.method === "GET" && pathname === "/api/import/ssh-config") {
        const cfgPath = path.join(os.homedir(), ".ssh", "config");
        let raw = "";
        try {
          raw = await fs.readFile(cfgPath, "utf8");
        } catch {
          raw = "";
        }
        sendJson(res, 200, { raw, path: cfgPath });
        return;
      }

      if (req.method === "POST" && pathname === "/api/multiexec") {
        const b = await readJsonBody<{
          targets: Array<{ hostId: string; label: string; host: SshConnectRequest["host"] }>;
          command: string;
        }>(req);
        sendJson(res, 200, await sshManager.runMultiExec(b.targets, b.command));
        return;
      }

      if (req.method === "GET" && pathname.startsWith("/api/pulse/")) {
        const sessionId = decodeURIComponent(pathname.slice("/api/pulse/".length));
        sendJson(res, 200, await sshManager.fetchVoxPulse(sessionId));
        return;
      }

      if (req.method === "GET" && pathname === "/api/vault") {
        sendJson(res, 200, { vault: await syncStore.loadVault(scopeKey) });
        return;
      }
      if (req.method === "PUT" && pathname === "/api/vault") {
        const body = await readJsonBody<StoredVaultPayload>(req);
        await syncStore.saveVault(body, scopeKey);
        sendJson(res, 200, { ok: true });
        return;
      }
      if (req.method === "DELETE" && pathname === "/api/vault") {
        await syncStore.deleteVault(scopeKey);
        sendJson(res, 200, { deleted: true });
        return;
      }

      if (req.method === "POST" && /^\/api\/sync\/([^/]+)\/push$/.test(pathname)) {
        const vaultId = decodeURIComponent(pathname.split("/")[3]);
        const env = await readJsonBody<SyncEnvelope>(req);
        const revision = await syncStore.pushEnvelope(vaultId, env, scopeKey);
        broadcastEvent({ type: "sync-update", vaultId, revision });
        sendJson(res, 200, { revision });
        return;
      }
      if (req.method === "GET" && /^\/api\/sync\/([^/]+)\/pull$/.test(pathname)) {
        const vaultId = decodeURIComponent(pathname.split("/")[3]);
        const since = Number.parseInt(url.searchParams.get("since") ?? "0", 10) || 0;
        sendJson(res, 200, syncStore.pullEnvelopes(vaultId, since, scopeKey));
        return;
      }

      if (req.method === "POST" && pathname === "/api/multiplayer/rooms") {
        const b = await readJsonBody<{ sessionId: string; mode: "read-only" | "read-write" }>(req);
        const room = syncStore.createRoom(b.sessionId, b.mode);
        sendJson(res, 200, { roomId: room.roomId });
        return;
      }

      if (req.method === "POST" && pathname === "/api/ai/command") {
        const b = await readJsonBody<{
          provider: "gemini" | "openai" | "ollama";
          apiKey?: string;
          endpoint?: string;
          model?: string;
          prompt: string;
          osHint?: string;
          terminalTail?: string;
        }>(req);
        const result = await resolveVoxAi(b);
        sendJson(res, 200, result);
        return;
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      if (err instanceof AuthError) {
        sendJson(res, err.status, { error: err.message });
        return;
      }
      if (err instanceof SshHostKeyError) {
        sendJson(res, 409, {
          error: err.message,
          code: err.code,
          fingerprintSha256: err.fingerprintSha256,
        });
        return;
      }
      sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
    }
  });

  const wss = new WebSocketServer({ server, path: "/ws" });
  wss.on("connection", (ws) => {
    clients.add(ws);

    ws.on("message", (raw) => {
      try {
        const msg = JSON.parse(String(raw)) as
          | { type: "stdin"; sessionId: string; data: string }
          | { type: "resize"; sessionId: string; cols: number; rows: number }
          | { type: "multiplayer-join"; roomId: string }
          | { type: "multiplayer-stdin"; roomId: string; data: string };

        if (msg.type === "stdin") {
          if (!sshManager.write(msg.sessionId, msg.data)) {
            localManager.write(msg.sessionId, msg.data);
          }
        } else if (msg.type === "resize") {
          sshManager.resize(msg.sessionId, msg.cols, msg.rows);
        } else if (msg.type === "multiplayer-join") {
          const set = roomSubscribers.get(msg.roomId) ?? new Set<WebSocket>();
          set.add(ws);
          roomSubscribers.set(msg.roomId, set);
          const room = syncStore.getRoom(msg.roomId);
          if (room && ws.readyState === WebSocket.OPEN) {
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
      for (const subs of roomSubscribers.values()) {
        subs.delete(ws);
      }
    });
  });

  return {
    server,
    wss,
    tunnelManager,
    closeAll: async () => {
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

async function resolveVoxAi(params: {
  provider: "gemini" | "openai" | "ollama";
  apiKey?: string;
  endpoint?: string;
  model?: string;
  prompt: string;
  osHint?: string;
  terminalTail?: string;
}): Promise<{ command: string; explanation: string; risk: "safe" | "modifies" | "destructive" }> {
  const sys = `You are VoxAI inside Terminvox SSH. Convert the user's request into a single exact shell command for ${params.osHint || "Linux"}. Reply strictly as JSON: {"command":"...","explanation":"...","risk":"safe|modifies|destructive"}.`;

  if (params.provider === "ollama") {
    const base = (params.endpoint || "http://127.0.0.1:11434").replace(/\/+$/, "");
    const res = await fetch(`${base}/api/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: params.model || "qwen2.5-coder:7b",
        prompt: `${sys}\nRequest: ${params.prompt}`,
        stream: false,
        format: "json",
      }),
    });
    if (res.ok) {
      const json = (await res.json()) as { response?: string };
      if (json.response) {
        return JSON.parse(json.response);
      }
    }
  }

  if (params.provider === "gemini" && params.apiKey) {
    const model = params.model || "gemini-2.5-flash";
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(params.apiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ parts: [{ text: `${sys}\nRequest: ${params.prompt}` }] }],
          generationConfig: { responseMimeType: "application/json" },
        }),
      }
    );
    if (res.ok) {
      const data = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
      if (text) return JSON.parse(text);
    }
  }

  if (params.provider === "openai" && params.apiKey) {
    const base = (params.endpoint || "https://api.openai.com/v1").replace(/\/+$/, "");
    const res = await fetch(`${base}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${params.apiKey}`,
      },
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
      if (text) return JSON.parse(text);
    }
  }

  // Deterministic offline fallback when no API key is configured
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
  const gw = await createGatewayServer();
  gw.server.listen(port, host, () => {
    console.log(`[terminvox-gateway] listening on http://${host}:${port}`);
  });
}
