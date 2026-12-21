import test from "node:test";
import assert from "node:assert/strict";
import { WsBridgeTransport, normalizeGatewayUrl } from "../dist/index.js";

async function withGlobals(overrides, fn) {
  const prevWindow = globalThis.window;
  const prevWebSocket = globalThis.WebSocket;
  const prevFetch = globalThis.fetch;
  try {
    if ("window" in overrides) {
      if (overrides.window === undefined) delete globalThis.window;
      else globalThis.window = overrides.window;
    }
    if ("WebSocket" in overrides) {
      if (overrides.WebSocket === undefined) delete globalThis.WebSocket;
      else globalThis.WebSocket = overrides.WebSocket;
    }
    if ("fetch" in overrides) {
      if (overrides.fetch === undefined) delete globalThis.fetch;
      else globalThis.fetch = overrides.fetch;
    }
    return await fn();
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
    if (prevWebSocket === undefined) delete globalThis.WebSocket;
    else globalThis.WebSocket = prevWebSocket;
    if (prevFetch === undefined) delete globalThis.fetch;
    else globalThis.fetch = prevFetch;
  }
}

test("WsBridgeTransport blocks insecure non-localhost HTTP/WS on HTTPS pages cleanly without constructing WebSocket", async () => {
  let wsConstructed = 0;
  let fetchCalled = 0;

  class SpyWebSocket {
    static OPEN = 1;
    static CONNECTING = 0;
    constructor() {
      wsConstructed += 1;
      throw new DOMException("Insecure WS blocked", "SecurityError");
    }
  }

  await withGlobals(
    {
      window: { location: { protocol: "https:" } },
      WebSocket: SpyWebSocket,
      fetch: async () => {
        fetchCalled += 1;
        return new Response("{}", { status: 200 });
      },
    },
    async () => {
      const transport = new WsBridgeTransport("http://5.42.220.14:47821", null);
      const off = transport.onEvent(() => {});
      assert.equal(typeof off, "function");
      assert.equal(wsConstructed, 0, "WebSocket must not be constructed for non-localhost http:// under https://");

      await assert.rejects(
        () => transport.health(),
        (err) => err && err.code === "MIXED_CONTENT"
      );
      assert.equal(fetchCalled, 0, "fetch must not be called when Mixed Content is blocked");
      off();
    }
  );
});

test("WsBridgeTransport swallows SecurityError if WebSocket constructor throws synchronously", () => {
  let wsConstructed = 0;

  class ThrowingWebSocket {
    static OPEN = 1;
    static CONNECTING = 0;
    constructor() {
      wsConstructed += 1;
      throw new DOMException("Blocked by policy", "SecurityError");
    }
  }

  withGlobals(
    {
      window: { location: { protocol: "http:" } },
      WebSocket: ThrowingWebSocket,
    },
    () => {
      const transport = new WsBridgeTransport("http://192.168.1.50:47821", null);
      const off = transport.onEvent(() => {});
      assert.equal(wsConstructed, 1);
      off();
    }
  );
});

test("WsBridgeTransport allows loopback http://127.0.0.1 on HTTPS pages", async () => {
  let wsUrlSeen = null;
  let fetchUrlSeen = null;

  class LoopbackWebSocket {
    static OPEN = 1;
    static CONNECTING = 0;
    readyState = 1;
    constructor(url) {
      wsUrlSeen = url;
    }
    addEventListener() {}
    send() {}
    close() {}
  }

  await withGlobals(
    {
      window: { location: { protocol: "https:" } },
      WebSocket: LoopbackWebSocket,
      fetch: async (url) => {
        fetchUrlSeen = String(url);
        return new Response(
          JSON.stringify({ ok: true, version: "2.2.2", platform: "linux", cwd: "/" }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      },
    },
    async () => {
      const transport = new WsBridgeTransport("http://127.0.0.1:47821", null);
      const off = transport.onEvent(() => {});
      assert.equal(wsUrlSeen, "ws://127.0.0.1:47821/ws");
      const h = await transport.health();
      assert.equal(h.ok, true);
      assert.equal(fetchUrlSeen, "http://127.0.0.1:47821/api/health");
      off();
    }
  );
});

test("WsBridgeTransport handles non-JSON HTML 502 proxy errors cleanly instead of SyntaxError", async () => {
  await withGlobals(
    {
      window: { location: { protocol: "http:" } },
      fetch: async () =>
        new Response("<html><body><h1>502 Bad Gateway</h1></body></html>", {
          status: 502,
          statusText: "Bad Gateway",
          headers: { "Content-Type": "text/html" },
        }),
    },
    async () => {
      const transport = new WsBridgeTransport("http://127.0.0.1:47821", null);
      await assert.rejects(
        () => transport.health(),
        (err) => err && !(err instanceof SyntaxError) && err.status === 502 && /HTTP 502/.test(err.message)
      );
    }
  );
});

test("WsBridgeTransport allows http://<VPS> from Tauri WebView (https://tauri.localhost / __TAURI_INTERNALS__)", async () => {
  let fetchCalled = 0;

  await withGlobals(
    {
      window: {
        __TAURI_INTERNALS__: {},
        location: { protocol: "https:", hostname: "tauri.localhost" },
      },
      fetch: async (url) => {
        fetchCalled += 1;
        assert.equal(url, "http://5.42.220.14:47821/api/health");
        return new Response(JSON.stringify({ ok: true, version: "2.3.1", platform: "linux", cwd: "/" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      },
    },
    async () => {
      const transport = new WsBridgeTransport("http://5.42.220.14:47821", null);
      const h = await transport.health();
      assert.equal(h.ok, true);
      assert.equal(fetchCalled, 1);
    }
  );
});

test("normalizeGatewayUrl normalizes bare host:port and rejects non-HTTP schemes, credentials, and control chars", () => {
  assert.equal(normalizeGatewayUrl("5.42.220.14:47821/"), "http://5.42.220.14:47821");
  assert.equal(normalizeGatewayUrl("  https://vox.example.com/path?foo=1#hash  "), "https://vox.example.com/path");
  assert.throws(() => normalizeGatewayUrl("javascript:alert(1)"));
  assert.throws(() => normalizeGatewayUrl("javascript:80"));
  assert.throws(() => normalizeGatewayUrl("https://user:pass@vox.example.com"));
  assert.throws(() => normalizeGatewayUrl("ftp://5.42.220.14"));
  assert.throws(() => normalizeGatewayUrl("   "));
});

test("WsBridgeTransport clears authToken when switching baseUrl origin and handles WS auth-ok handshake", async () => {
  const sentMessages = [];
  const sockets = [];

  class MockWebSocket {
    static OPEN = 1;
    static CONNECTING = 0;
    readyState = 0;
    listeners = new Map();
    closed = false;

    constructor(url) {
      this.url = url;
      sockets.push(this);
    }

    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }

    removeEventListener(type, fn) {
      const list = this.listeners.get(type);
      if (!list) return;
      this.listeners.set(type, list.filter((item) => item !== fn));
    }

    emit(type, payload) {
      for (const fn of [...(this.listeners.get(type) ?? [])]) {
        fn(payload);
      }
    }

    send(raw) {
      sentMessages.push(JSON.parse(raw));
    }

    close() {
      this.closed = true;
      this.readyState = 3;
      this.emit("close", { code: 1000, reason: "normal" });
    }
  }

  await withGlobals(
    {
      window: { location: { protocol: "http:" } },
      WebSocket: MockWebSocket,
    },
    async () => {
      const transport = new WsBridgeTransport("http://127.0.0.1:47821", "secret-token-a");
      const events = [];
      const off = transport.onEvent((ev) => events.push(ev));

      assert.equal(sockets.length, 1);
      // Queued while CONNECTING
      transport.writeTerminal("s1", "ls\r");
      assert.equal(sentMessages.length, 0);

      sockets[0].readyState = 1;
      sockets[0].emit("open", {});
      // Must wait for auth-ok before flushing queued stdin
      assert.equal(sentMessages.length, 1);
      assert.deepEqual(sentMessages[0], { type: "auth", token: "secret-token-a" });

      sockets[0].emit("message", { data: JSON.stringify({ type: "auth-ok" }) });
      assert.deepEqual(sentMessages[1], { type: "stdin", sessionId: "s1", data: "ls\r" });

      // Switching baseUrl to another origin must wipe authToken & close the old socket
      transport.setBaseUrl("http://127.0.0.2:47821");
      assert.equal(transport.getAuthToken(), null);
      assert.equal(sockets[0].closed, true);

      off();
      transport.dispose();
    }
  );
});

test("WsBridgeTransport still schedules reconnect when error fires before close", async () => {
  const sockets = [];
  class ReconnectMockWebSocket {
    static OPEN = 1;
    static CONNECTING = 0;
    static CLOSED = 3;
    readyState = 0;
    listeners = new Map();
    constructor(url) {
      this.url = url;
      sockets.push(this);
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    emit(type, payload) {
      for (const fn of [...(this.listeners.get(type) ?? [])]) fn(payload);
    }
    send() {}
    close() {
      this.readyState = 3;
    }
  }

  await withGlobals(
    {
      window: { location: { protocol: "http:" } },
      WebSocket: ReconnectMockWebSocket,
    },
    async () => {
      const transport = new WsBridgeTransport("http://127.0.0.1:47821", null);
      const off = transport.onEvent(() => {});
      try {
        assert.equal(sockets.length, 1);

        // Browser WebSockets emit "error" followed by "close" (with readyState still CLOSING/OPEN on error)
        sockets[0].emit("error", new Error("ECONNREFUSED"));
        sockets[0].readyState = 3;
        sockets[0].emit("close", { code: 1006 });

        // Wait for exponential backoff reconnect timer (~500-625ms) to construct a second WebSocket
        await new Promise((r) => setTimeout(r, 900));
        assert.equal(sockets.length, 2);
      } finally {
        off();
        transport.dispose();
      }
    }
  );
});

test("WsBridgeTransport emits auth-error, stops reconnect storm on 4001/auth-error, and resumes after setAuthToken", async () => {
  const sockets = [];
  class RevokeMockWebSocket {
    static OPEN = 1;
    static CONNECTING = 0;
    static CLOSED = 3;
    readyState = 0;
    listeners = new Map();
    constructor(url) {
      this.url = url;
      sockets.push(this);
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    emit(type, payload) {
      for (const fn of [...(this.listeners.get(type) ?? [])]) fn(payload);
    }
    send() {}
    close() {
      this.readyState = 3;
    }
  }

  await withGlobals(
    {
      window: { location: { protocol: "http:" } },
      WebSocket: RevokeMockWebSocket,
    },
    async () => {
      const transport = new WsBridgeTransport("http://127.0.0.1:47821", "revoked-token");
      const events = [];
      const off = transport.onEvent((ev) => events.push(ev));
      try {
        assert.equal(sockets.length, 1);
        sockets[0].readyState = 1;
        sockets[0].emit("open", {});
        sockets[0].emit("message", { data: JSON.stringify({ type: "auth-error", message: "Token revoked" }) });
        sockets[0].readyState = 3;
        sockets[0].emit("close", { code: 4001 });

        assert.equal(events.some((e) => e.type === "auth-error" && e.message === "Token revoked"), true);
        await new Promise((r) => setTimeout(r, 800));
        assert.equal(sockets.length, 1, "Must not reconnect in a loop after token revocation");

        // Supplying a fresh token re-enables socket establishment
        transport.setAuthToken("fresh-token");
        transport.writeTerminal("s1", "pwd\r");
        assert.equal(sockets.length, 2);
      } finally {
        off();
        transport.dispose();
      }
    }
  );
});

test("Sprint 3: normalizeGatewayUrl rejects control chars; setAuthToken reconnects immediately; OPEN+unauth queues stdin; subpath reconnect; pong swallowed; ETIMEDOUT", async () => {
  assert.throws(() => normalizeGatewayUrl("http://127.0.0.1:47821/\nfoo"));
  assert.throws(() => normalizeGatewayUrl("http://127.0.0.1:47821\r"));
  assert.throws(() => normalizeGatewayUrl("http://127.0.0.1:47821/\t"));

  const sockets = [];
  let failSend = false;
  class Sprint3WebSocket {
    static OPEN = 1;
    static CONNECTING = 0;
    static CLOSED = 3;
    readyState = 0;
    listeners = new Map();
    sent = [];
    closed = false;
    constructor(url) {
      this.url = url;
      sockets.push(this);
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    removeEventListener(type, fn) {
      const list = this.listeners.get(type);
      if (!list) return;
      this.listeners.set(type, list.filter((item) => item !== fn));
    }
    emit(type, payload) {
      for (const fn of [...(this.listeners.get(type) ?? [])]) fn(payload);
    }
    send(raw) {
      if (failSend) throw new Error("Socket broken");
      this.sent.push(JSON.parse(raw));
    }
    close() {
      this.closed = true;
      this.readyState = 3;
      this.emit("close", { code: 1000 });
    }
  }

  await withGlobals(
    {
      window: { location: { protocol: "http:" } },
      WebSocket: Sprint3WebSocket,
      fetch: async (_url, init) =>
        await new Promise((_resolve, reject) => {
          const keepAlive = setTimeout(() => {}, 5000);
          init?.signal?.addEventListener("abort", () => {
            clearTimeout(keepAlive);
            reject(new DOMException("Aborted", "AbortError"));
          });
        }),
    },
    async () => {
      const transport = new WsBridgeTransport("http://127.0.0.1:47821/gw1", "tok-1");
      const events = [];
      const off = transport.onEvent((ev) => events.push(ev));

      // 1. OPEN + authToken + !wsAuthenticated queues stdin and flushes on auth-ok
      assert.equal(sockets.length, 1);
      assert.equal(sockets[0].url, "ws://127.0.0.1:47821/gw1/ws");
      sockets[0].readyState = 1;
      sockets[0].emit("open", {});
      transport.writeTerminal("s1", "whoami\r");
      assert.equal(sockets[0].sent.filter((m) => m.type === "stdin").length, 0);
      sockets[0].emit("message", { data: JSON.stringify({ type: "auth-ok" }) });
      assert.deepEqual(sockets[0].sent[1], { type: "stdin", sessionId: "s1", data: "whoami\r" });

      // 2. pong frames are swallowed silently; malformed frame without type is ignored
      sockets[0].emit("message", { data: JSON.stringify({ type: "pong" }) });
      sockets[0].emit("message", { data: JSON.stringify({ foo: "bar" }) });
      assert.equal(events.some((e) => e.type === "pong"), false);
      assert.equal(events.some((e) => e.foo === "bar"), false);

      // 3. Same-origin subpath change reconnects WS while keeping auth token
      transport.setBaseUrl("http://127.0.0.1:47821/gw2");
      assert.equal(transport.getAuthToken(), "tok-1");
      assert.equal(sockets[0].closed, true);
      assert.equal(sockets.length, 2);
      assert.equal(sockets[1].url, "ws://127.0.0.1:47821/gw2/ws");

      // 4. setAuthToken("fresh") reconnects immediately after close without writeTerminal
      sockets[1].close();
      transport.setAuthToken("fresh-tok");
      assert.equal(sockets.length, 3);

      // 5. flushPendingMessages handles send errors safely and tears down WS
      sockets[2].readyState = 1;
      sockets[2].emit("open", {});
      transport.writeTerminal("s1", "ls\r");
      failSend = true;
      sockets[2].emit("message", { data: JSON.stringify({ type: "auth-ok" }) });
      assert.equal(sockets[2].closed, true);
      failSend = false;

      // 6. HTTP timeout maps to ETIMEDOUT
      await assert.rejects(
        () => transport.request("/api/health", "GET", undefined, 30),
        (err) => err && err.code === "ETIMEDOUT"
      );

      // 7. onEvent after dispose is a no-op
      off();
      transport.dispose();
      const prevSocketCount = sockets.length;
      const noopOff = transport.onEvent(() => {});
      assert.equal(typeof noopOff, "function");
      assert.equal(sockets.length, prevSocketCount);
    }
  );
});

test("WsBridgeTransport skips WebSocket until authenticated when health reports authRequired=true", async () => {
  const sockets = [];

  class AuthGatedWebSocket {
    static OPEN = 1;
    static CONNECTING = 0;
    readyState = 0;
    listeners = new Map();
    sent = [];

    constructor(url) {
      this.url = url;
      sockets.push(this);
    }

    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }

    removeEventListener(type, fn) {
      const list = this.listeners.get(type);
      if (!list) return;
      this.listeners.set(type, list.filter((item) => item !== fn));
    }

    emit(type, payload) {
      for (const fn of [...(this.listeners.get(type) ?? [])]) {
        fn(payload);
      }
    }

    send(raw) {
      this.sent.push(JSON.parse(raw));
    }

    close() {
      this.readyState = 3;
      this.emit("close", { code: 1000 });
    }
  }

  await withGlobals(
    {
      window: { location: { protocol: "https:" } },
      WebSocket: AuthGatedWebSocket,
      fetch: async () =>
        new Response(
          JSON.stringify({
            ok: true,
            version: "2.9.0",
            platform: "linux",
            cwd: "/",
            authRequired: true,
            hostLocalDisabled: true,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        ),
    },
    async () => {
      const transport = new WsBridgeTransport("https://terminvox.example.com", null);
      const h = await transport.health();
      assert.equal(h.ok, true);
      assert.equal(h.authRequired, true);
      assert.equal(h.hostLocalDisabled, true);
      assert.equal(sockets.length, 0);

      const off = transport.onEvent(() => {});
      assert.equal(sockets.length, 0, "onEvent must not open unauthenticated WS when authRequired=true");

      transport.setAuthToken("valid-tok");
      assert.equal(sockets.length, 1, "setAuthToken must immediately open WS after auth");
      sockets[0].readyState = 1;
      sockets[0].emit("open", {});
      assert.deepEqual(sockets[0].sent[0], { type: "auth", token: "valid-tok" });

      off();
      transport.dispose();
    }
  );
});

test("Sprint 19: cross-origin setBaseUrl defers WS handshake until health() resolves origin auth policy", async () => {
  const sockets = [];
  let healthAuthRequired = true;

  class DeferredWs {
    static OPEN = 1;
    static CONNECTING = 0;
    readyState = 0;
    listeners = new Map();
    closed = false;
    constructor(url) {
      this.url = url;
      sockets.push(this);
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    removeEventListener(type, fn) {
      const list = this.listeners.get(type);
      if (!list) return;
      this.listeners.set(type, list.filter((item) => item !== fn));
    }
    emit(type, payload) {
      for (const fn of [...(this.listeners.get(type) ?? [])]) fn(payload);
    }
    send() {}
    close() {
      this.closed = true;
      this.readyState = 3;
      this.emit("close", { code: 1000 });
    }
  }

  await withGlobals(
    {
      window: { location: { protocol: "https:" } },
      WebSocket: DeferredWs,
      fetch: async () =>
        new Response(
          JSON.stringify({ ok: true, version: "2.10.0", platform: "linux", cwd: "/", authRequired: healthAuthRequired }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        ),
    },
    async () => {
      const transport = new WsBridgeTransport("https://gw-a.example.com", "tok-a");
      const off = transport.onEvent(() => {});
      assert.equal(sockets.length, 1);

      transport.setBaseUrl("https://bastion.example.com");
      assert.equal(sockets[0].closed, true);
      assert.equal(transport.getAuthToken(), null);
      assert.equal(sockets.length, 1, "Must not open unauthenticated WS before health() on new origin");

      healthAuthRequired = true;
      await transport.health();
      assert.equal(sockets.length, 1, "Must stay disconnected when new origin requires auth");

      transport.setBaseUrl("https://open-local.example.com");
      healthAuthRequired = false;
      await transport.health();
      assert.equal(sockets.length, 2, "Must open WS once health() confirms authRequired=false");
      assert.equal(sockets[1].url, "wss://open-local.example.com/ws");

      off();
      transport.dispose();
    }
  );
});

test("Wave B: external AbortSignal cancels with TRANSFER_CANCELLED and cancel/fleet routes send expected payloads", async () => {
  const seen = [];

  await withGlobals(
    {
      window: undefined,
      fetch: async (url, init) => {
        seen.push({ url: String(url), method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
        if (String(url).includes("/api/sftp/upload-dir-local")) {
          return await new Promise((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => {
              const err = new Error("Aborted");
              err.name = "AbortError";
              reject(err);
            });
          });
        }
        if (String(url).includes("/api/sftp/transfers/cancel")) {
          return new Response(JSON.stringify({ ok: true, cancelled: true }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (String(url).includes("/api/pulse/fleet")) {
          return new Response(JSON.stringify({ items: [], collectedAt: 12345 }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
      },
    },
    async () => {
      const transport = new WsBridgeTransport("http://127.0.0.1:47821", null);
      const ac = new AbortController();
      const uploadPromise = transport.sftpUploadDirLocal("sess_1", "/local/dir", "/remote/dir", {
        transferId: "tx_ui_abort1",
        signal: ac.signal,
      });
      setTimeout(() => ac.abort(), 15);
      await assert.rejects(uploadPromise, (err) => err && err.code === "TRANSFER_CANCELLED");

      const cancelRes = await transport.sftpCancelTransfer("tx_ui_abort1");
      assert.deepEqual(cancelRes, { ok: true, cancelled: true });

      const fleetRes = await transport.fetchVoxPulseFleet([{ hostId: "h1", label: "web-1", sessionId: "sess_1" }]);
      assert.equal(fleetRes.collectedAt, 12345);

      assert.equal(seen[0].body.transferId, "tx_ui_abort1");
      assert.equal(seen[1].url, "http://127.0.0.1:47821/api/sftp/transfers/cancel");
      assert.deepEqual(seen[1].body, { transferId: "tx_ui_abort1" });
      assert.equal(seen[2].url, "http://127.0.0.1:47821/api/pulse/fleet");
      assert.equal(seen[2].body.targets[0].hostId, "h1");

      transport.dispose();
    }
  );
});
