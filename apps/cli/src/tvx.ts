#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import readline from "node:readline/promises";
import { parseOpenSshConfig, parseQuickConnect } from "@terminvox/core";
import { WsBridgeTransport, normalizeGatewayUrl } from "@terminvox/transport";

const args = process.argv.slice(2);
const cmd = args[0] || "--help";
const gatewayUrl = normalizeGatewayUrl(process.env.TERMINVOX_GATEWAY_URL || "http://127.0.0.1:47821");
const tokenDir = path.join(os.homedir(), ".terminvox");
const tokenFile = path.join(tokenDir, "cli-token");

function stripAnsiControls(raw: string): string {
  return String(raw).replace(/\x1b\[[0-9;?]*[ -/]*[@-~]|[\x00-\x1f\x7f]/g, "");
}

async function resolvePasswordArg(rawArg: string | undefined): Promise<string> {
  if (rawArg && rawArg !== "-") return rawArg;
  if (process.env.TVX_PASSWORD) return process.env.TVX_PASSWORD;
  if (rawArg === "-" || !process.stdin.isTTY) {
    const chunks: string[] = [];
    for await (const chunk of process.stdin) {
      chunks.push(String(chunk));
    }
    return chunks.join("").replace(/\r?\n$/, "");
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
  try {
    return (await rl.question("Password: ")).trim();
  } finally {
    rl.close();
  }
}

async function loadSavedToken(): Promise<string | null> {
  try {
    return (await fs.readFile(tokenFile, "utf8")).trim() || null;
  } catch {
    return null;
  }
}

async function saveToken(token: string | null): Promise<void> {
  await fs.mkdir(tokenDir, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") {
    await fs.chmod(tokenDir, 0o700).catch(() => {});
  }
  if (token) {
    const tmp = `${tokenFile}.${crypto.randomBytes(6).toString("hex")}.tmp`;
    await fs.writeFile(tmp, token, { encoding: "utf8", mode: 0o600 });
    await fs.rename(tmp, tokenFile);
    if (process.platform !== "win32") {
      await fs.chmod(tokenFile, 0o600).catch(() => {});
    }
  } else {
    await fs.rm(tokenFile, { force: true });
  }
}

function warnIfInsecureRemoteHttp(urlStr: string): void {
  try {
    const u = new URL(urlStr);
    const h = u.hostname.toLowerCase();
    if (u.protocol === "http:" && h !== "127.0.0.1" && h !== "localhost" && h !== "::1" && h !== "[::1]") {
      console.error(`[tvx] WARNING: sending credentials over unencrypted HTTP to ${u.host}`);
    }
  } catch {
    // Ignore
  }
}

function printHelp() {
  console.log(`Terminvox Companion CLI (tvx) v2.5.0

Usage:
  tvx health                                  Check local/remote Terminvox gateway status
  tvx doctor                                  Run diagnostics on gateway, token, and ~/.ssh/config
  tvx register <email> [password|-]           Register a VoxSync account (supports TVX_PASSWORD or stdin)
  tvx login <email> [password|-]              Sign in to VoxSync (supports TVX_PASSWORD or stdin)
  tvx whoami                                  Show current authenticated user & active devices
  tvx logout                                  Revoke saved CLI session token
  tvx logout-all                              Revoke all other active device sessions
  tvx audit                                   List recent connection & auth audit events
  tvx tunnels                                 List active SSH port-forwarding tunnels
  tvx keygen [ed25519|rsa|ecdsa] [--out PATH] Generate a new OpenSSH keypair via gateway
  tvx import-ssh-config                       Parse ~/.ssh/config and list discovered hosts
  tvx parse <quick-connect-cmd>               Parse an ssh quick-connect command string
  tvx --help                                  Show this help message
`);
}

async function main() {
  const token = await loadSavedToken();
  const transport = new WsBridgeTransport(gatewayUrl, token);

  switch (cmd) {
    case "--help":
    case "-h":
    case "help":
      printHelp();
      return;

    case "health": {
      const h = await transport.health();
      console.log(JSON.stringify(h, null, 2));
      return;
    }

    case "register": {
      const email = args[1];
      if (!email) throw new Error("Usage: tvx register <email> [password|-]");
      const password = await resolvePasswordArg(args[2]);
      if (!password) throw new Error("Password is required");
      warnIfInsecureRemoteHttp(gatewayUrl);
      const res = await transport.authRegister({ email, password, deviceName: "tvx-cli" });
      await saveToken(res.token);
      console.log(`Registered and logged in as ${res.user.email} (${res.user.id})`);
      return;
    }

    case "login": {
      const email = args[1];
      if (!email) throw new Error("Usage: tvx login <email> [password|-]");
      const password = await resolvePasswordArg(args[2]);
      if (!password) throw new Error("Password is required");
      warnIfInsecureRemoteHttp(gatewayUrl);
      const res = await transport.authLogin({ email, password, deviceName: "tvx-cli" });
      await saveToken(res.token);
      console.log(`Logged in as ${res.user.email}`);
      return;
    }

    case "whoami": {
      const me = await transport.authMe();
      console.log(JSON.stringify(me, null, 2));
      return;
    }

    case "logout": {
      try {
        await transport.authLogout();
      } finally {
        await saveToken(null);
      }
      console.log("Logged out.");
      return;
    }

    case "logout-all": {
      const res = await transport.authLogoutAll();
      console.log(`Revoked ${res.revoked} other active device session(s).`);
      return;
    }

    case "doctor": {
      console.log(`Gateway URL: ${gatewayUrl}`);
      try {
        const h = await transport.health();
        console.log(`[OK] Gateway healthy (v${h.version}, platform=${h.platform})`);
      } catch (err) {
        console.log(`[FAIL] Gateway unreachable: ${err instanceof Error ? err.message : String(err)}`);
        process.exitCode = 1;
      }
      if (token) {
        try {
          const me = await transport.authMe();
          console.log(`[OK] Token valid for ${me.user.email} (${me.devices.length} active device(s))`);
        } catch (err) {
          console.log(`[WARN] Saved CLI token invalid/expired: ${err instanceof Error ? err.message : String(err)}`);
        }
      } else {
        console.log(`[INFO] No saved CLI token at ${tokenFile}`);
      }
      const sshCfg = path.join(os.homedir(), ".ssh", "config");
      try {
        const raw = await fs.readFile(sshCfg, "utf8");
        console.log(`[OK] Readable ${sshCfg} (${parseOpenSshConfig(raw).length} host block(s))`);
      } catch {
        console.log(`[INFO] No readable ${sshCfg}`);
      }
      return;
    }

    case "audit": {
      const { logs } = await transport.listAuditLogs();
      if (logs.length === 0) {
        console.log("No audit events recorded.");
        return;
      }
      for (const l of logs.slice(0, 20)) {
        const ts = Number.isFinite(l.timestamp) ? new Date(l.timestamp).toISOString() : "unknown-time";
        console.log(`${ts} [${stripAnsiControls(l.actorEmail)}] ${stripAnsiControls(l.action)} -> ${stripAnsiControls(l.target)}`);
      }
      return;
    }

    case "tunnels": {
      const list = await transport.listTunnels();
      if (list.length === 0) {
        console.log("No active tunnels.");
        return;
      }
      for (const t of list) {
        console.log(`${t.direction.toUpperCase()} ${t.bindAddress}:${t.localPort} -> ${t.targetHost}:${t.targetPort} [${t.status}]`);
      }
      return;
    }

    case "keygen": {
      const outIdx = args.indexOf("--out");
      const outPath = outIdx !== -1 ? args[outIdx + 1] : undefined;
      const positional = args.slice(1).filter((a, i) => a !== "--out" && (outIdx === -1 || i + 1 !== outIdx + 1));
      const rawAlgo = positional[0] || "ed25519";
      if (rawAlgo !== "ed25519" && rawAlgo !== "rsa" && rawAlgo !== "ecdsa") {
        throw new Error(`Unsupported algorithm "${rawAlgo}". Use ed25519, rsa, or ecdsa.`);
      }
      const kp = await transport.generateSshKey(rawAlgo, positional[1] || "tvx-cli");
      console.log(`Algorithm:   ${kp.algorithm}`);
      console.log(`Fingerprint: ${kp.fingerprintSha256}`);
      console.log(`Public Key:\n${kp.publicKey}`);
      if (outPath) {
        const resolvedPriv = path.resolve(outPath);
        await fs.mkdir(path.dirname(resolvedPriv), { recursive: true, mode: 0o700 });
        await fs.writeFile(resolvedPriv, kp.privateKeyPem, { encoding: "utf8", mode: 0o600 });
        if (process.platform !== "win32") await fs.chmod(resolvedPriv, 0o600).catch(() => {});
        await fs.writeFile(`${resolvedPriv}.pub`, `${kp.publicKey}\n`, { encoding: "utf8", mode: 0o644 });
        console.log(`Saved private key (0600) to ${resolvedPriv} and public key to ${resolvedPriv}.pub`);
      } else {
        console.log(`\nPrivate Key (save securely, pass --out <path> to write file):\n${kp.privateKeyPem}`);
      }
      return;
    }

    case "import-ssh-config": {
      const cfgPath = path.join(os.homedir(), ".ssh", "config");
      const raw = await fs.readFile(cfgPath, "utf8");
      const drafts = parseOpenSshConfig(raw);
      console.log(`Parsed ${drafts.length} hosts from ${cfgPath}:`);
      for (const d of drafts) {
        console.log(`  - ${d.label}: ${d.username || "root"}@${d.address}:${d.port}`);
      }
      return;
    }

    case "parse": {
      const parsed = parseQuickConnect(args.slice(1).join(" "));
      console.log(JSON.stringify(parsed, null, 2));
      return;
    }

    default:
      console.error(`Unknown command: ${cmd}`);
      printHelp();
      process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(`[tvx] ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
});
