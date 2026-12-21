import assert from "node:assert/strict";

const rawTarget = (process.argv[2] || process.env.TERMINVOX_SMOKE_URL || "https://terminvox.learnkit.ru").trim();
const baseUrl = rawTarget.replace(/\/+$/, "");
const parsedBase = new URL(baseUrl);
if (parsedBase.protocol !== "http:" && parsedBase.protocol !== "https:") {
  throw new Error(`Unsupported smoke target protocol: ${parsedBase.protocol}`);
}

const isHttps = parsedBase.protocol === "https:";
const wsUrl = `${isHttps ? "wss" : "ws"}://${parsedBase.host}${parsedBase.pathname.replace(/\/+$/, "")}/ws`;
const requestId = `tvx-smoke-${Date.now()}`;

async function checkIndex() {
  const res = await fetch(`${baseUrl}/`, {
    signal: AbortSignal.timeout(10_000),
  });
  assert.equal(res.status, 200, `GET / expected 200, got ${res.status}`);
  const contentType = res.headers.get("content-type") || "";
  assert.match(contentType, /text\/html/i, `GET / expected HTML content-type, got "${contentType}"`);
  const csp = res.headers.get("content-security-policy");
  assert.ok(csp && csp.trim().length > 0, "GET / missing Content-Security-Policy header");
  if (isHttps) {
    const hsts = res.headers.get("strict-transport-security");
    assert.ok(hsts && hsts.trim().length > 0, "GET / missing Strict-Transport-Security header on HTTPS");
  }
  const body = await res.text();
  assert.match(body, /<html/i, "GET / body does not contain HTML document");
}

async function checkHealth() {
  const res = await fetch(`${baseUrl}/api/health`, {
    headers: { "X-Request-Id": requestId },
    signal: AbortSignal.timeout(10_000),
  });
  assert.equal(res.status, 200, `GET /api/health expected 200, got ${res.status}`);
  const echoed = res.headers.get("x-request-id");
  assert.equal(echoed, requestId, `GET /api/health expected echoed X-Request-Id "${requestId}", got "${echoed}"`);
  const json = await res.json();
  assert.equal(json.ok, true, "health.ok must be true");
  assert.equal(typeof json.version, "string", "health.version must be a string");
  assert.equal(typeof json.platform, "string", "health.platform must be a string");
  assert.equal(typeof json.authRequired, "boolean", "health.authRequired must be a boolean");
  assert.equal(typeof json.hostLocalDisabled, "boolean", "health.hostLocalDisabled must be a boolean");
  return json;
}

async function checkMetrics(authRequired) {
  const res = await fetch(`${baseUrl}/api/metrics`, {
    signal: AbortSignal.timeout(10_000),
  });
  if (authRequired) {
    assert.equal(res.status, 401, `GET /api/metrics expected 401 when authRequired=true, got ${res.status}`);
    return;
  }
  assert.equal(res.status, 200, `GET /api/metrics expected 200 when authRequired=false, got ${res.status}`);
  const json = await res.json();
  assert.equal(typeof json.uptimeSec, "number", "metrics.uptimeSec must be numeric");
}

async function checkWsUnauth() {
  return await new Promise((resolve, reject) => {
    let settled = false;
    let sawAuthError = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        ws.close();
      } catch {
        // Ignore
      }
      reject(new Error(`WebSocket ${wsUrl} did not reject invalid auth token within 5000ms`));
    }, 5_000);

    const ws = new WebSocket(wsUrl);

    ws.addEventListener("open", () => {
      ws.send(JSON.stringify({ type: "auth", token: "tvx-smoke-invalid" }));
    });

    ws.addEventListener("message", (event) => {
      try {
        const msg = JSON.parse(String(event.data));
        if (msg && msg.type === "auth-error") sawAuthError = true;
      } catch {
        // Ignore non-JSON frames
      }
    });

    ws.addEventListener("close", (event) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (event.code === 4001 || event.code === 4008) {
        resolve({ wsCloseCode: event.code, sawAuthError });
      } else {
        reject(new Error(`WebSocket expected close code 4001 or 4008 on invalid token, got ${event.code} (${event.reason})`));
      }
    });

    ws.addEventListener("error", () => {
      // Node WebSocket fires close right after error; wait briefly for close code, or accept handshake rejection.
      if (settled) return;
      setTimeout(() => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ wsCloseCode: 401, sawAuthError: false });
      }, 250);
    });
  });
}

async function main() {
  await checkIndex();
  const health = await checkHealth();
  await checkMetrics(health.authRequired);
  let wsResult = { wsCloseCode: null, sawAuthError: false };
  if (health.authRequired) {
    wsResult = await checkWsUnauth();
  }
  console.log(
    JSON.stringify({
      ok: true,
      url: baseUrl,
      version: health.version,
      platform: health.platform,
      authRequired: health.authRequired,
      hostLocalDisabled: health.hostLocalDisabled,
      wsCloseCode: wsResult.wsCloseCode,
      sawAuthError: wsResult.sawAuthError,
      requestIdEchoed: true,
    })
  );
}

main().catch((err) => {
  console.error(JSON.stringify({ ok: false, url: baseUrl, error: err instanceof Error ? err.message : String(err) }));
  process.exit(1);
});
