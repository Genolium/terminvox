#!/usr/bin/env node
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseOpenSshConfig, parseQuickConnect } from "@terminvox/core";
import { WsBridgeTransport } from "@terminvox/transport";

const args = process.argv.slice(2);
const cmd = args[0] || "--help";
const gatewayUrl = process.env.TERMINVOX_GATEWAY_URL || "http://127.0.0.1:47821";
const transport = new WsBridgeTransport(gatewayUrl);

function printHelp() {
  console.log(`Terminvox Companion CLI (tvx) v1.0.0

Usage:
  tvx health                        Check local/remote Terminvox gateway status
  tvx tunnels                       List active SSH port-forwarding tunnels
  tvx keygen [ed25519|rsa|ecdsa]    Generate a new OpenSSH keypair via gateway
  tvx import-ssh-config             Parse ~/.ssh/config and list discovered hosts
  tvx parse <quick-connect-cmd>     Parse an ssh quick-connect command string
  tvx --help                        Show this help message
`);
}

async function main() {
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
      const algo = (args[1] as "ed25519" | "rsa" | "ecdsa") || "ed25519";
      const kp = await transport.generateSshKey(algo, args[2] || "tvx-cli");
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
