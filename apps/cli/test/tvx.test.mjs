import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import os from "node:os";
import fs from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TVX_ENTRY = path.resolve(__dirname, "../dist/tvx.js");

function runTvx(args, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [TVX_ENTRY, ...args], {
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d.toString("utf8")));
    child.stderr.on("data", (d) => (stderr += d.toString("utf8")));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

test("tvx --help displays usage and exit code 0", async () => {
  const res = await runTvx(["--help"]);
  assert.equal(res.code, 0);
  assert.match(res.stdout, /Terminvox Companion CLI/);
  assert.match(res.stdout, /logout-all/);
  assert.match(res.stdout, /doctor/);
});

test("tvx parse extracts SSH quick-connect arguments accurately", async () => {
  const res = await runTvx(["parse", "ssh deploy@10.24.0.10 -p 2222"]);
  assert.equal(res.code, 0);
  const parsed = JSON.parse(res.stdout);
  assert.equal(parsed.protocol, "ssh");
  assert.equal(parsed.username, "deploy");
  assert.equal(parsed.address, "10.24.0.10");
  assert.equal(parsed.port, 2222);
});

test("tvx unknown command exits with non-zero code", async () => {
  const res = await runTvx(["definitely-invalid-cmd"]);
  assert.equal(res.code, 1);
  assert.match(res.stderr, /Unknown command/);
});

test("tvx health, doctor, and audit strip ANSI control codes against gateway", async () => {
  const tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), "tvx-cli-test-"));
  const server = http.createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/api/health") {
      res.end(JSON.stringify({ ok: true, version: "2.4.0", platform: "linux", cwd: "/" }));
      return;
    }
    if (req.url === "/api/audit") {
      res.end(
        JSON.stringify({
          logs: [
            {
              id: "a1",
              timestamp: 1700000000000,
              actorEmail: "ops@example.com\x1b[31m",
              action: "ssh.open\x1b[2J",
              target: "prod-1\x07",
            },
          ],
        })
      );
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ error: "Not found" }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const env = {
    HOME: tmpHome,
    USERPROFILE: tmpHome,
    TERMINVOX_GATEWAY_URL: `http://127.0.0.1:${port}`,
  };

  try {
    const h = await runTvx(["health"], env);
    assert.equal(h.code, 0);
    assert.match(h.stdout, /"ok": true/);

    const d = await runTvx(["doctor"], env);
    assert.equal(d.code, 0);
    assert.match(d.stdout, /\[OK\] Gateway healthy/);

    const a = await runTvx(["audit"], env);
    assert.equal(a.code, 0);
    assert.ok(!a.stdout.includes("\x1b"), "ANSI escape codes must be stripped from audit output");
    assert.ok(!a.stdout.includes("\x07"), "BEL control character must be stripped from audit output");
    assert.match(a.stdout, /ops@example\.com/);
    assert.match(a.stdout, /ssh\.open -> prod-1/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(tmpHome, { recursive: true, force: true });
  }
});
