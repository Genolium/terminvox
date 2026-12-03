import test from "node:test";
import assert from "node:assert/strict";
import { WsBridgeTransport, normalizeGatewayUrl } from "../dist/index.js";

function withGlobals(overrides, fn) {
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
    return fn();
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

test("normalizeGatewayUrl normalizes bare host:port and rejects non-HTTP schemes", () => {
  assert.equal(normalizeGatewayUrl("5.42.220.14:47821/"), "http://5.42.220.14:47821");
  assert.equal(normalizeGatewayUrl("  https://vox.example.com/  "), "https://vox.example.com");
  assert.throws(() => normalizeGatewayUrl("javascript:alert(1)"));
  assert.throws(() => normalizeGatewayUrl("ftp://5.42.220.14"));
  assert.throws(() => normalizeGatewayUrl("   "));
});
