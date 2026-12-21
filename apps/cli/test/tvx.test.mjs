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
      res.end(JSON.stringify({ ok: true, version: "2.9.0", platform: "linux", cwd: "/" }));
      return;
    }
    if (req.url === "/api/metrics") {
      res.end(
        JSON.stringify({
          ok: true,
          version: "2.9.0",
          uptimeSec: 123,
          scopeSessions: 2,
          activeTunnels: 1,
          wsClients: 3,
          memoryRssMb: 48,
          nodeVersion: "v24.0.0",
        })
      );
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

    const mJson = await runTvx(["metrics", "--json"], env);
    assert.equal(mJson.code, 0);
    const metricsParsed = JSON.parse(mJson.stdout);
    assert.equal(metricsParsed.ok, true);
    assert.equal(metricsParsed.uptimeSec, 123);
    assert.equal(metricsParsed.memoryRssMb, 48);

    const mHuman = await runTvx(["metrics"], env);
    assert.equal(mHuman.code, 0);
    assert.match(mHuman.stdout, /Gateway:\s+v2\.9\.0/);
    assert.match(mHuman.stdout, /Sessions: 2 · Tunnels: 1 · WS Clients: 3/);
    assert.match(mHuman.stdout, /Memory:\s+48 MB RSS/);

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

test("Sprint 3: keygen overwrite/hide-private, probe strict/invalid/--from-ssh-config, ai -- --json, C1/OSC strip, exec/ssh-copy-id/sftp", async () => {
  const aiPrompts = [];
  const multiExecBodies = [];
  const copyIdBodies = [];
  const sftpCalls = [];
  let closedSessions = 0;

  const server = http.createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    let body = "";
    req.on("data", (d) => (body += d.toString("utf8")));
    req.on("end", () => {
      const parsed = body ? JSON.parse(body) : {};
      if (req.url === "/api/health") {
        res.end(JSON.stringify({ ok: true, version: "2.9.0\x9b31m", platform: "linux\x1b]0;evil\x07", cwd: "/" }));
        return;
      }
      if (req.url === "/api/tunnels") {
        res.end(
          JSON.stringify([
            {
              ruleId: "tun_1\x9b2J",
              label: "db",
              direction: "local",
              bindAddress: "127.0.0.1",
              localPort: 5432,
              targetHost: "10.0.0.5",
              targetPort: 5432,
              status: "active\x1b]0;x\x07",
              activeConnections: 0,
              bytesRx: 0,
              bytesTx: 0,
            },
          ])
        );
        return;
      }
      if (req.url === "/api/keys/generate" && req.method === "POST") {
        res.end(
          JSON.stringify({
            algorithm: "ed25519",
            publicKey: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIMockKeyForSprint3 test",
            privateKeyPem: "-----BEGIN OPENSSH PRIVATE KEY-----\nSECRET\n-----END OPENSSH PRIVATE KEY-----\n",
            fingerprintSha256: "SHA256:fp3",
          })
        );
        return;
      }
      if (req.url === "/api/hosts/probe" && req.method === "POST") {
        res.end(
          JSON.stringify({
            results: (parsed.targets || []).map((t) => ({
              id: t.id,
              reachable: !String(t.address).includes("down"),
              rttMs: 5,
              error: String(t.address).includes("down") ? "refused" : undefined,
            })),
          })
        );
        return;
      }
      if (req.url === "/api/ai/command" && req.method === "POST") {
        aiPrompts.push(parsed.prompt);
        res.end(JSON.stringify({ command: "curl --json", explanation: "demo", risk: "safe" }));
        return;
      }
      if (req.url === "/api/multiexec" && req.method === "POST") {
        multiExecBodies.push(parsed);
        res.end(
          JSON.stringify([
            { hostId: "cli_exec_0", label: parsed.targets[0].label, exitCode: 0, stdout: "ok\n", stderr: "", durationMs: 11 },
          ])
        );
        return;
      }
      if (req.url === "/api/keys/copy-id" && req.method === "POST") {
        copyIdBodies.push(parsed);
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (req.url === "/api/sessions/ssh" && req.method === "POST") {
        res.end(JSON.stringify({ sessionId: parsed.sessionId, kind: "ssh" }));
        return;
      }
      if (req.url === "/api/sftp/list" && req.method === "POST") {
        sftpCalls.push({ op: "list", path: parsed.path });
        res.end(
          JSON.stringify({
            path: parsed.path,
            entries: [
              { name: "app.conf", path: `${parsed.path}/app.conf`, isDirectory: false, isSymlink: false, size: 42, mode: 0o644, modeOctal: "0644", uid: 0, gid: 0, mtimeMs: 0 },
            ],
          })
        );
        return;
      }
      if (req.url === "/api/sftp/read" && req.method === "POST") {
        sftpCalls.push({ op: "read", path: parsed.path });
        res.end(JSON.stringify({ path: parsed.path, content: "hello\x9b31m world\n", encoding: "utf8" }));
        return;
      }
      if (req.url?.startsWith("/api/sessions/") && req.method === "DELETE") {
        closedSessions += 1;
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      res.statusCode = 404;
      res.end("{}");
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "tvx-cli-s3-"));
  const env = { HOME: tmpDir, USERPROFILE: tmpDir, TERMINVOX_GATEWAY_URL: `http://127.0.0.1:${port}` };

  try {
    // 1. C1 & OSC stripping on doctor and tunnels
    const doc = await runTvx(["doctor"], env);
    assert.equal(doc.code, 0);
    assert.ok(!doc.stdout.includes("\x9b") && !doc.stdout.includes("\x1b]"));
    const tuns = await runTvx(["tunnels"], env);
    assert.equal(tuns.code, 0);
    assert.ok(!tuns.stdout.includes("\x9b") && !tuns.stdout.includes("\x1b]"));

    // 2. keygen --out refuses overwrite, omits privateKeyPem by default, supports --force & --show-private
    const keyPath = path.join(tmpDir, "s3_ed25519");
    const kg1 = await runTvx(["keygen", "ed25519", "--out", keyPath, "--json"], env);
    assert.equal(kg1.code, 0);
    const kg1Json = JSON.parse(kg1.stdout);
    assert.equal(kg1Json.privateKeyPem, undefined);

    const kgRefuse = await runTvx(["keygen", "ed25519", "--out", keyPath], env);
    assert.notEqual(kgRefuse.code, 0);
    assert.match(kgRefuse.stderr, /Refusing to overwrite/i);

    const kgForce = await runTvx(["keygen", "ed25519", "--out", keyPath, "--force", "--show-private", "--json"], env);
    assert.equal(kgForce.code, 0);
    assert.match(JSON.parse(kgForce.stdout).privateKeyPem, /BEGIN OPENSSH PRIVATE KEY/);

    // 3. probe rejects invalid port, supports --strict and --from-ssh-config
    const badProbe = await runTvx(["probe", "10.0.0.1:99999"], env);
    assert.notEqual(badProbe.code, 0);
    const strictProbe = await runTvx(["probe", "down.local:22", "--strict"], env);
    assert.equal(strictProbe.code, 1);

    const sshCfgPath = path.join(tmpDir, "ssh_cfg");
    await fs.writeFile(sshCfgPath, "Host web-a\n  HostName 10.0.0.10\n  Port 2222\n", "utf8");
    const cfgProbe = await runTvx(["probe", "--from-ssh-config", sshCfgPath, "--json"], env);
    assert.equal(cfgProbe.code, 0);
    assert.equal(JSON.parse(cfgProbe.stdout).length, 1);

    // 4. ai preserves --json after --
    const aiRes = await runTvx(["ai", "--", "explain", "curl", "--json"], env);
    assert.equal(aiRes.code, 0);
    assert.equal(aiPrompts[0], "explain curl --json");

    // 5. exec, ssh-copy-id, sftp ls/cat
    const execRes = await runTvx(["exec", "ops@10.0.0.10:2222", "--password", "pw", "--", "uname", "-a"], env);
    assert.equal(execRes.code, 0);
    assert.equal(multiExecBodies[0].command, "uname -a");
    assert.equal(multiExecBodies[0].targets[0].host.port, 2222);

    const pubPath = `${keyPath}.pub`;
    const copyRes = await runTvx(["ssh-copy-id", "ops@10.0.0.10", pubPath, "--password", "pw"], env);
    assert.equal(copyRes.code, 0);
    assert.match(copyIdBodies[0].publicKey, /^ssh-ed25519 /);

    const lsRes = await runTvx(["sftp", "ls", "ops@10.0.0.10", "/etc", "--password", "pw"], env);
    assert.equal(lsRes.code, 0);
    assert.match(lsRes.stdout, /app\.conf/);

    const catRes = await runTvx(["sftp", "cat", "ops@10.0.0.10", "/etc/app.conf", "--password", "pw"], env);
    assert.equal(catRes.code, 0);
    assert.equal(catRes.stdout, "hello world\n");
    assert.equal(closedSessions, 2);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("tvx doctor warns on authRequired, sftp put/get round-trips binary, and tunnel start parses L/D specs", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "tvx-cli-s7-"));
  const uploaded = new Map();
  const startedRules = [];
  let closedSessions = 0;

  const server = http.createServer((req, res) => {
    const u = new URL(req.url || "/", "http://127.0.0.1");
    if (u.pathname === "/api/health" && req.method === "GET") {
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          ok: true,
          version: "2.9.0",
          platform: "linux",
          cwd: "/",
          authRequired: true,
          hostLocalDisabled: true,
        })
      );
      return;
    }
    if (u.pathname === "/api/sessions/ssh" && req.method === "POST") {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ sessionId: "cli_s7", kind: "ssh" }));
      return;
    }
    if (u.pathname.startsWith("/api/sessions/") && req.method === "DELETE") {
      closedSessions += 1;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ closed: true }));
      return;
    }
    if (u.pathname === "/api/sftp/upload-stream" && req.method === "POST") {
      const remotePath = u.searchParams.get("path") || "";
      const chunks = [];
      req.on("data", (d) => chunks.push(d));
      req.on("end", () => {
        const buf = Buffer.concat(chunks);
        uploaded.set(remotePath, buf);
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ ok: true, bytes: buf.length }));
      });
      return;
    }
    if (u.pathname === "/api/sftp/download-stream" && req.method === "GET") {
      const remotePath = u.searchParams.get("path") || "";
      const buf = uploaded.get(remotePath);
      if (!buf) {
        res.statusCode = 404;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ error: "Not found" }));
        return;
      }
      res.setHeader("Content-Type", "application/octet-stream");
      res.setHeader("Content-Length", String(buf.length));
      res.end(buf);
      return;
    }
    if (u.pathname === "/api/tunnels/start" && req.method === "POST") {
      let body = "";
      req.on("data", (d) => (body += d.toString("utf8")));
      req.on("end", () => {
        const parsed = JSON.parse(body || "{}");
        startedRules.push(parsed.rule);
        res.setHeader("Content-Type", "application/json");
        res.end(
          JSON.stringify({
            ruleId: parsed.rule.id,
            label: parsed.rule.label,
            direction: parsed.rule.direction,
            bindAddress: parsed.rule.bindAddress,
            localPort: parsed.rule.localPort,
            targetHost: parsed.rule.targetHost,
            targetPort: parsed.rule.targetPort,
            status: "active",
            activeConnections: 0,
            bytesRx: 0,
            bytesTx: 0,
          })
        );
      });
      return;
    }
    res.statusCode = 404;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ error: "Not found" }));
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const env = { HOME: tmpDir, USERPROFILE: tmpDir, TERMINVOX_GATEWAY_URL: `http://127.0.0.1:${port}` };

  try {
    // 1. doctor warns when authRequired=true and no token saved
    const docJsonRes = await runTvx(["doctor", "--json"], env);
    assert.equal(docJsonRes.code, 0);
    const doc = JSON.parse(docJsonRes.stdout);
    assert.equal(doc.gateway.authRequired, true);
    assert.equal(doc.gateway.hostLocalDisabled, true);
    assert.match(doc.authWarning || "", /requires VoxSync authentication/i);

    const docHuman = await runTvx(["doctor"], env);
    assert.equal(docHuman.code, 0);
    assert.match(docHuman.stdout, /authRequired=true/);
    assert.match(docHuman.stdout, /tvx login/);

    // 2. sftp put/get binary round-trip
    const srcBin = path.join(tmpDir, "src.bin");
    const dstBin = path.join(tmpDir, "dst.bin");
    const sampleBytes = Buffer.from([0x00, 0x01, 0xfe, 0xff, 0x42, 0x7f, 0x80, 0x10]);
    await fs.writeFile(srcBin, sampleBytes);

    const putRes = await runTvx(
      ["sftp", "put", "ops@10.0.0.10", srcBin, "/tmp/sample.bin", "--password", "pw", "--json"],
      env
    );
    assert.equal(putRes.code, 0);
    assert.equal(JSON.parse(putRes.stdout).bytes, sampleBytes.length);

    const getRes = await runTvx(
      ["sftp", "get", "ops@10.0.0.10", "/tmp/sample.bin", dstBin, "--password", "pw", "--json"],
      env
    );
    assert.equal(getRes.code, 0);
    assert.equal(JSON.parse(getRes.stdout).bytes, sampleBytes.length);
    const downloaded = await fs.readFile(dstBin);
    assert.deepEqual(downloaded, sampleBytes);
    assert.equal(closedSessions, 2);

    // 3. tunnel start L & D specs + invalid port rejection
    const tunL = await runTvx(
      ["tunnel", "start", "L", "ops@10.0.0.10", "15432:127.0.0.1:5432", "--label", "PG", "--password", "pw", "--json"],
      env
    );
    assert.equal(tunL.code, 0);
    assert.equal(startedRules[0].direction, "local");
    assert.equal(startedRules[0].bindAddress, "127.0.0.1");
    assert.equal(startedRules[0].localPort, 15432);
    assert.equal(startedRules[0].targetHost, "127.0.0.1");
    assert.equal(startedRules[0].targetPort, 5432);
    assert.equal(startedRules[0].label, "PG");

    const tunD = await runTvx(
      ["tunnel", "start", "D", "ops@10.0.0.10", "[::1]:1080", "--password", "pw", "--json"],
      env
    );
    assert.equal(tunD.code, 0);
    assert.equal(startedRules[1].direction, "dynamic");
    assert.equal(startedRules[1].bindAddress, "::1");
    assert.equal(startedRules[1].localPort, 1080);
    assert.equal(startedRules[1].targetPort, 0);

    const badTun = await runTvx(
      ["tunnel", "start", "L", "ops@10.0.0.10", "99999:127.0.0.1:80", "--password", "pw"],
      env
    );
    assert.notEqual(badTun.code, 0);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("tvx Sprint 14: doctor reports metrics, probe honors --timeout, import-ssh-config --csv neutralizes formulas", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "tvx-cli-s14-"));
  let lastProbeTimeout = null;
  const server = http.createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/api/health") {
      res.end(JSON.stringify({ ok: true, version: "2.9.0", platform: "linux", cwd: "/" }));
      return;
    }
    if (req.url === "/api/metrics") {
      res.end(
        JSON.stringify({
          ok: true,
          version: "2.9.0",
          uptimeSec: 321,
          scopeSessions: 4,
          activeTunnels: 2,
          wsClients: 5,
          memoryRssMb: 64,
          nodeVersion: "v24.0.0",
        })
      );
      return;
    }
    if (req.url === "/api/hosts/probe" && req.method === "POST") {
      let body = "";
      req.on("data", (d) => (body += d.toString("utf8")));
      req.on("end", () => {
        const parsed = JSON.parse(body || "{}");
        lastProbeTimeout = parsed.timeoutMs;
        res.end(
          JSON.stringify({
            results: (parsed.targets || []).map((t) => ({ id: t.id, reachable: true, rttMs: 9 })),
          })
        );
      });
      return;
    }
    res.statusCode = 404;
    res.end("{}");
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const env = { HOME: tmpDir, USERPROFILE: tmpDir, TERMINVOX_GATEWAY_URL: `http://127.0.0.1:${port}` };

  try {
    const docHuman = await runTvx(["doctor"], env);
    assert.equal(docHuman.code, 0);
    assert.match(docHuman.stdout, /\[OK\] Metrics: 4 session\(s\), 2 tunnel\(s\), 5 WS client\(s\), 64 MB RSS, uptime 321s/);

    const docJson = await runTvx(["doctor", "--json"], env);
    assert.equal(docJson.code, 0);
    assert.equal(JSON.parse(docJson.stdout).metrics.memoryRssMb, 64);

    const probeOk = await runTvx(["probe", "10.0.0.5:22", "--timeout", "1500", "--json"], env);
    assert.equal(probeOk.code, 0);
    assert.equal(lastProbeTimeout, 1500);

    const probeBad = await runTvx(["probe", "10.0.0.5:22", "--timeout", "50"], env);
    assert.notEqual(probeBad.code, 0);

    const sshCfg = path.join(tmpDir, "ssh_config");
    await fs.writeFile(
      sshCfg,
      [
        "Host @cmd",
        "  HostName 10.0.0.99",
        "  User ops",
        "  Port 2222",
        "  ProxyJump bastion",
        "  IdentityFile ~/key,one",
        "  ForwardAgent yes",
        "  ServerAliveInterval 30",
      ].join("\n"),
      "utf8"
    );
    const csvRes = await runTvx(["import-ssh-config", sshCfg, "--csv"], env);
    assert.equal(csvRes.code, 0);
    const csvLines = csvRes.stdout.trim().split("\n");
    assert.equal(csvLines[0], "label,username,address,port,proxyJump,identityFile,agentForwarding,keepAliveSec");
    assert.match(csvLines[1], /^'@cmd,ops,10\.0\.0\.99,2222,bastion,"~\/key,one",true,30$/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
