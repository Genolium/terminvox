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

test("tvx --help and --version display metadata and exit code 0", async () => {
  const help = await runTvx(["--help"]);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /Terminvox Companion CLI/);
  assert.match(help.stdout, /probe/);
  assert.match(help.stdout, /themes/);

  const ver = await runTvx(["--version"]);
  assert.equal(ver.code, 0);
  assert.match(ver.stdout, /tvx v2\./);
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

test("tvx themes filters built-in themes and supports --json", async () => {
  const res = await runTvx(["themes", "dracula", "--json"]);
  assert.equal(res.code, 0);
  const list = JSON.parse(res.stdout);
  assert.ok(Array.isArray(list) && list.length >= 1);
  assert.ok(list.some((t) => /dracula/i.test(t.name)));
});

test("tvx unknown command exits with non-zero code", async () => {
  const res = await runTvx(["definitely-invalid-cmd"]);
  assert.equal(res.code, 1);
  assert.match(res.stderr, /Unknown command/);
});

test("tvx health, doctor, probe, tunnel stop, ai, and audit strip ANSI/guard dates against gateway", async () => {
  const tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), "tvx-cli-test-"));
  const stoppedTunnels = [];
  const server = http.createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/api/health") {
      res.end(JSON.stringify({ ok: true, version: "2.8.0", platform: "linux", cwd: "/" }));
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
            {
              id: "a2",
              timestamp: 9e18,
              actorEmail: "ops@example.com",
              action: "audit.bad_ts",
              target: "overflow",
            },
          ],
        })
      );
      return;
    }
    if (req.url === "/api/hosts/probe" && req.method === "POST") {
      let body = "";
      req.on("data", (d) => (body += d.toString("utf8")));
      req.on("end", () => {
        const parsed = JSON.parse(body || "{}");
        res.end(
          JSON.stringify({
            targets: parsed.targets ?? [],
            results: (parsed.targets ?? []).map((_t, idx) => ({
              id: `cli_${idx}`,
              reachable: true,
              rttMs: 12,
              banner: "SSH-2.0-OpenSSH_9.6\x1b[31m",
            })),
          })
        );
      });
      return;
    }
    if (req.url?.startsWith("/api/tunnels/") && req.method === "DELETE") {
      const ruleId = decodeURIComponent(req.url.slice("/api/tunnels/".length));
      stoppedTunnels.push(ruleId);
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.url === "/api/ai/command" && req.method === "POST") {
      res.end(
        JSON.stringify({
          command: "ss -tulpn",
          explanation: "List listening sockets",
          risk: "safe",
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

    const p = await runTvx(["probe", "10.0.0.5:2222", "--json"], env);
    assert.equal(p.code, 0);
    const probeJson = JSON.parse(p.stdout);
    assert.equal(probeJson[0].reachable, true);
    assert.equal(probeJson[0].rttMs, 12);

    const stopRes = await runTvx(["tunnel", "stop", "tun_demo"], env);
    assert.equal(stopRes.code, 0);
    assert.deepEqual(stoppedTunnels, ["tun_demo"]);

    const aiRes = await runTvx(["ai", "check open ports"], env);
    assert.equal(aiRes.code, 0);
    assert.match(aiRes.stdout, /\[SAFE\] ss -tulpn/);

    const a = await runTvx(["audit"], env);
    assert.equal(a.code, 0);
    assert.ok(!a.stdout.includes("\x1b"), "ANSI escape codes must be stripped from audit output");
    assert.ok(!a.stdout.includes("\x07"), "BEL control character must be stripped from audit output");
    assert.match(a.stdout, /ops@example\.com/);
    assert.match(a.stdout, /ssh\.open -> prod-1/);
    assert.match(a.stdout, /unknown-time .* audit\.bad_ts/);

    const p6 = await runTvx(["probe", "[2001:db8::1]:2222", "2001:db8::1", "--json"], env);
    assert.equal(p6.code, 0);
    const p6Json = JSON.parse(p6.stdout);
    assert.equal(p6Json.length, 2);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(tmpHome, { recursive: true, force: true });
  }
});

test("tvx probe parser handles IPv6 bracketed and bare targets accurately and keygen validates --out", async () => {
  const receivedBodies = [];
  const server = http.createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/api/hosts/probe" && req.method === "POST") {
      let body = "";
      req.on("data", (d) => (body += d.toString("utf8")));
      req.on("end", () => {
        const parsed = JSON.parse(body || "{}");
        receivedBodies.push(parsed.targets);
        res.end(
          JSON.stringify({
            results: (parsed.targets || []).map((t) => ({ id: t.id, reachable: true, rttMs: 4 })),
          })
        );
      });
      return;
    }
    if (req.url === "/api/keys/generate" && req.method === "POST") {
      res.end(
        JSON.stringify({
          algorithm: "ed25519",
          publicKey: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIMockKeyForCliTest ci",
          privateKeyPem: "-----BEGIN OPENSSH PRIVATE KEY-----\nMOCK\n-----END OPENSSH PRIVATE KEY-----\n",
          fingerprintSha256: "SHA256:mockfp",
        })
      );
      return;
    }
    res.statusCode = 404;
    res.end("{}");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "tvx-cli-ipv6-"));
  const env = { HOME: tmpDir, USERPROFILE: tmpDir, TERMINVOX_GATEWAY_URL: `http://127.0.0.1:${port}` };

  try {
    const p = await runTvx(["probe", "[2001:db8::1]:2222", "2001:db8::1", "--json"], env);
    assert.equal(p.code, 0);
    assert.deepEqual(receivedBodies[0], [
      { id: "cli_0", address: "2001:db8::1", port: 2222 },
      { id: "cli_1", address: "2001:db8::1", port: 22 },
    ]);

    const keyOut = path.join(tmpDir, "id_test_ed25519");
    const kg = await runTvx(["keygen", "ed25519", "--out", keyOut, "--json"], env);
    assert.equal(kg.code, 0);
    const kgJson = JSON.parse(kg.stdout);
    assert.ok(kgJson.publicKey.startsWith("ssh-ed25519 "));
    const written = await fs.readFile(keyOut, "utf8");
    assert.match(written, /BEGIN OPENSSH PRIVATE KEY/);
    if (process.platform !== "win32") {
      const st = await fs.stat(keyOut);
      assert.equal(st.mode & 0o777, 0o600);
    }

    const badKg = await runTvx(["keygen", "--out"], env);
    assert.notEqual(badKg.code, 0);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("tvx --help works with invalid TERMINVOX_GATEWAY_URL, tvx revoke works, and tvx audit supports --limit & --action", async () => {
  const helpBadEnv = await runTvx(["--help"], { TERMINVOX_GATEWAY_URL: "javascript:bad" });
  assert.equal(helpBadEnv.code, 0);
  assert.match(helpBadEnv.stdout, /revoke/);

  const verBadEnv = await runTvx(["--version"], { TERMINVOX_GATEWAY_URL: "javascript:bad" });
  assert.equal(verBadEnv.code, 0);

  const revokedIds = [];
  const server = http.createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url?.startsWith("/api/auth/sessions/") && req.method === "DELETE") {
      revokedIds.push(decodeURIComponent(req.url.slice("/api/auth/sessions/".length)));
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.url === "/api/audit") {
      res.end(
        JSON.stringify({
          logs: [
            { id: "1", timestamp: 1700000003000, actorEmail: "a@b.io", action: "ssh.open", target: "srv1" },
            { id: "2", timestamp: 1700000002000, actorEmail: "a@b.io", action: "ssh.close", target: "srv2" },
            { id: "3", timestamp: 1700000001000, actorEmail: "a@b.io", action: "sftp.delete", target: "/x" },
          ],
        })
      );
      return;
    }
    res.statusCode = 404;
    res.end("{}");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "tvx-cli-c13-"));
  const env = { HOME: tmpDir, USERPROFILE: tmpDir, TERMINVOX_GATEWAY_URL: `http://127.0.0.1:${port}` };

  try {
    const rev = await runTvx(["revoke", "sess_999", "--json"], env);
    assert.equal(rev.code, 0);
    assert.deepEqual(revokedIds, ["sess_999"]);
    assert.equal(JSON.parse(rev.stdout).revoked, "sess_999");

    const aud = await runTvx(["audit", "--limit", "1", "--action", "ssh.", "--json"], env);
    assert.equal(aud.code, 0);
    const logs = JSON.parse(aud.stdout);
    assert.equal(logs.length, 1);
    assert.equal(logs[0].action, "ssh.open");
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
