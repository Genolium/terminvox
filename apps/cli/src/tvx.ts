#!/usr/bin/env node
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseOpenSshConfig, parseQuickConnect } from "@terminvox/core";
import { WsBridgeTransport, normalizeGatewayUrl } from "@terminvox/transport";

const args = process.argv.slice(2);
const cmd = args[0] || "--help";
const gatewayUrl = normalizeGatewayUrl(process.env.TERMINVOX_GATEWAY_URL || "http://127.0.0.1:47821");
const tokenFile = path.join(os.homedir(), ".terminvox", "cli-token");

async function loadSavedToken(): Promise<string | null> {
  try {
    return (await fs.readFile(tokenFile, "utf8")).trim() || null;
  } catch {
    return null;
  }
}

async function saveToken(token: string | null): Promise<void> {
  await fs.mkdir(path.dirname(tokenFile), { recursive: true });
  if (token) {
    await fs.writeFile(tokenFile, token, { encoding: "utf8", mode: 0o600 });
    if (process.platform !== "win32") {
      await fs.chmod(tokenFile, 0o600).catch(() => {});
    }
  } else {
    await fs.rm(tokenFile, { force: true });
  }
}

function printHelp() {
  console.log(`Terminvox Companion CLI (tvx) v2.3.3

Usage:
  tvx health                        Check local/remote Terminvox gateway status
  tvx register <email> <password>   Register a VoxSync account & save session token
  tvx login <email> <password>      Sign in to VoxSync & save session token
  tvx whoami                        Show current authenticated user & active devices
  tvx logout                        Revoke saved CLI session token
  tvx audit                         List recent connection & auth audit events
  tvx tunnels                       List active SSH port-forwarding tunnels
  tvx keygen [ed25519|rsa|ecdsa]    Generate a new OpenSSH keypair via gateway
  tvx import-ssh-config             Parse ~/.ssh/config and list discovered hosts
  tvx parse <quick-connect-cmd>     Parse an ssh quick-connect command string
  tvx --help                        Show this help message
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
      const password = args[2];
      if (!email || !password) throw new Error("Usage: tvx register <email> <password>");
      const res = await transport.authRegister({ email, password, deviceName: "tvx-cli" });
      await saveToken(res.token);
      console.log(`Registered and logged in as ${res.user.email} (${res.user.id})`);
      return;
    }

    case "login": {
      const email = args[1];
      const password = args[2];
      if (!email || !password) throw new Error("Usage: tvx login <email> <password>");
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

    case "audit": {
      const { logs } = await transport.listAuditLogs();
      if (logs.length === 0) {
        console.log("No audit events recorded.");
        return;
      }
      for (const l of logs.slice(0, 20)) {
        const ts = Number.isFinite(l.timestamp) ? new Date(l.timestamp).toISOString() : "unknown-time";
        console.log(`${ts} [${l.actorEmail}] ${l.action} -> ${l.target}`);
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
      const rawAlgo = args[1] || "ed25519";
      if (rawAlgo !== "ed25519" && rawAlgo !== "rsa" && rawAlgo !== "ecdsa") {
        throw new Error(`Unsupported algorithm "${rawAlgo}". Use ed25519, rsa, or ecdsa.`);
      }
      const kp = await transport.generateSshKey(rawAlgo, args[2] || "tvx-cli");
      console.log(`Algorithm:   ${kp.algorithm}`);
      console.log(`Fingerprint: ${kp.fingerprintSha256}`);
      console.log(`Public Key:\n${kp.publicKey}`);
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
