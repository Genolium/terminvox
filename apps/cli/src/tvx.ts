#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import readline from "node:readline/promises";
import { parseOpenSshConfig, parseQuickConnect, TERMINVOX_THEMES } from "@terminvox/core";
import { WsBridgeTransport, normalizeGatewayUrl } from "@terminvox/transport";

const CLI_VERSION = "2.8.1";

const rawArgs = process.argv.slice(2);
const jsonMode = rawArgs.includes("--json");
const args = rawArgs.filter((a) => a !== "--json");
const cmd = args[0] || "--help";
function getGatewayUrl(): string {
  return normalizeGatewayUrl(process.env.TERMINVOX_GATEWAY_URL || "http://127.0.0.1:47821");
}
const tokenDir = path.join(os.homedir(), ".terminvox");
const tokenFile = path.join(tokenDir, "cli-token");

function stripAnsiControls(raw: string): string {
  return String(raw).replace(/\x1b\[[0-9;?]*[ -/]*[@-~]|[\x00-\x1f\x7f]/g, "");
}

function formatSafeTimestamp(tsVal: unknown): string {
  if (typeof tsVal !== "number" || !Number.isFinite(tsVal)) return "unknown-time";
  const d = new Date(tsVal);
  return Number.isFinite(d.getTime()) ? d.toISOString() : "unknown-time";
}

function printOutput(data: unknown, humanText?: string): void {
  if (jsonMode || humanText === undefined) {
    console.log(JSON.stringify(data, null, 2));
  } else {
    console.log(humanText);
  }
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
  if (typeof process.stdin.setRawMode === "function") {
    return await new Promise<string>((resolve) => {
      process.stderr.write("Password: ");
      const wasRaw = process.stdin.isRaw;
      process.stdin.setRawMode(true);
      process.stdin.resume();
      let pw = "";
      const onData = (buf: Buffer) => {
        const s = buf.toString("utf8");
        for (const ch of s) {
          if (ch === "\r" || ch === "\n") {
            process.stdin.off("data", onData);
            process.stdin.setRawMode(Boolean(wasRaw));
            process.stdin.pause();
            process.stderr.write("\n");
            resolve(pw.trim());
            return;
          }
          if (ch === "\u0003") {
            process.stdin.off("data", onData);
            process.stdin.setRawMode(Boolean(wasRaw));
            process.stdin.pause();
            process.stderr.write("\n");
            process.exit(130);
          }
          if (ch === "\u007f" || ch === "\b") {
            pw = pw.slice(0, -1);
          } else {
            pw += ch;
          }
        }
      };
      process.stdin.on("data", onData);
    });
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

function parseProbeTargets(rawTargets: string[]) {
  if (rawTargets.length === 0) {
    throw new Error("Usage: tvx probe <host[:port]> [host2[:port] ...] [--json]");
  }
  return rawTargets.map((item, idx) => {
    const clean = item.trim();
    let address = clean;
    let port = 22;

    if (clean.startsWith("[")) {
      const closeIdx = clean.indexOf("]");
      if (closeIdx > 0) {
        address = clean.slice(1, closeIdx);
        const tail = clean.slice(closeIdx + 1);
        if (tail.startsWith(":")) {
          const p = Number.parseInt(tail.slice(1), 10);
          if (Number.isInteger(p) && p >= 1 && p <= 65535) port = p;
        }
        return { id: `cli_${idx}`, address, port };
      }
    }

    const firstColon = clean.indexOf(":");
    const lastColon = clean.lastIndexOf(":");
    // Only split host:port when there is a single ':' (so bare IPv6 like 2001:db8::1 stays intact)
    if (firstColon > 0 && firstColon === lastColon) {
      const p = Number.parseInt(clean.slice(lastColon + 1), 10);
      if (Number.isInteger(p) && p >= 1 && p <= 65535) {
        address = clean.slice(0, lastColon);
        port = p;
      }
    }
    return { id: `cli_${idx}`, address, port };
  });
}

function printHelp() {
  console.log(`Terminvox Companion CLI (tvx) v${CLI_VERSION}

Usage:
  tvx health [--json]                          Check local/remote Terminvox gateway status
  tvx doctor [--json]                          Run diagnostics on gateway, token, and ~/.ssh/config
  tvx probe <host[:port]> [...] [--json]       Test TCP reachability & SSH banners via gateway
  tvx register <email> [password|-]            Register a VoxSync account (supports TVX_PASSWORD or stdin)
  tvx login <email> [password|-]               Sign in to VoxSync (supports TVX_PASSWORD or stdin)
  tvx whoami                                   Show current authenticated user & active devices
  tvx logout                                   Revoke saved CLI session token
  tvx logout-all                               Revoke all other active device sessions
  tvx revoke <sessionId>                       Revoke a specific device session ID
  tvx audit [--limit N] [--action PREFIX]      List recent connection & auth audit events
  tvx tunnels [--json]                         List active SSH port-forwarding tunnels
  tvx tunnel stop <ruleId>                     Stop an active SSH tunnel by rule ID
  tvx themes [query] [--json]                  List built-in terminal color themes
  tvx ai <prompt...> [--json]                  Ask VoxAI (uses TVX_AI_PROVIDER/TVX_AI_KEY/TVX_AI_MODEL)
  tvx keygen [ed25519|rsa|ecdsa] [--out PATH]  Generate a new OpenSSH keypair via gateway
  tvx import-ssh-config [--json]               Parse ~/.ssh/config and list discovered hosts
  tvx parse <quick-connect-cmd>                Parse an ssh quick-connect command string
  tvx --version                                Show CLI version
  tvx --help                                   Show this help message
`);
}

async function main() {
  switch (cmd) {
    case "--help":
    case "-h":
    case "help":
      printHelp();
      return;

    case "--version":
    case "-v":
    case "version":
      printOutput({ name: "tvx", version: CLI_VERSION }, `tvx v${CLI_VERSION}`);
      return;

    case "themes": {
      const q = args.slice(1).join(" ").trim().toLowerCase();
      const matched = TERMINVOX_THEMES.filter(
        (t) => !q || t.id.toLowerCase().includes(q) || t.name.toLowerCase().includes(q) || t.category.includes(q)
      );
      const lines = matched.map((t) => `${t.id.padEnd(24)} ${t.name.padEnd(26)} [${t.isDark ? "dark" : "light"} · ${t.category}]`);
      printOutput(
        matched.map((t) => ({ id: t.id, name: t.name, category: t.category, isDark: t.isDark })),
        lines.join("\n")
      );
      return;
    }

    case "import-ssh-config": {
      const cfgPath = path.join(os.homedir(), ".ssh", "config");
      const raw = await fs.readFile(cfgPath, "utf8");
      const drafts = parseOpenSshConfig(raw);
      const lines = [
        `Parsed ${drafts.length} hosts from ${cfgPath}:`,
        ...drafts.map((d) => `  - ${d.label}: ${d.username || "root"}@${d.address}:${d.port}`),
      ];
      printOutput(drafts, lines.join("\n"));
      return;
    }

    case "parse": {
      const parsed = parseQuickConnect(args.slice(1).join(" "));
      console.log(JSON.stringify(parsed, null, 2));
      return;
    }
  }

  const gatewayUrl = getGatewayUrl();
  const token = await loadSavedToken();
  const transport = new WsBridgeTransport(gatewayUrl, token);

  switch (cmd) {

    case "health": {
      const h = await transport.health();
      printOutput(h);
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
      printOutput(res.user, `Registered and logged in as ${res.user.email} (${res.user.id})`);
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
      printOutput(res.user, `Logged in as ${res.user.email}`);
      return;
    }

    case "whoami": {
      const me = await transport.authMe();
      printOutput(me);
      return;
    }

    case "logout": {
      try {
        await transport.authLogout();
      } finally {
        await saveToken(null);
      }
      printOutput({ ok: true }, "Logged out.");
      return;
    }

    case "logout-all": {
      const res = await transport.authLogoutAll();
      printOutput(res, `Revoked ${res.revoked} other active device session(s).`);
      return;
    }

    case "revoke": {
      const sessionId = args[1];
      if (!sessionId) throw new Error("Usage: tvx revoke <sessionId>");
      await transport.authRevokeSession(sessionId);
      printOutput({ revoked: sessionId }, `Revoked session ${sessionId}.`);
      return;
    }

    case "doctor": {
      const report: Record<string, unknown> = { gatewayUrl, ok: false, cliVersion: CLI_VERSION };
      const lines: string[] = [`Gateway URL: ${gatewayUrl}`];
      try {
        const h = await transport.health();
        report.ok = true;
        report.gateway = h;
        lines.push(`[OK] Gateway healthy (v${h.version}, platform=${h.platform})`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        report.gatewayError = msg;
        lines.push(`[FAIL] Gateway unreachable: ${msg}`);
        process.exitCode = 1;
      }
      if (token) {
        try {
          const me = await transport.authMe();
          report.user = me.user.email;
          report.devices = me.devices.length;
          lines.push(`[OK] Token valid for ${me.user.email} (${me.devices.length} active device(s))`);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          report.tokenError = msg;
          lines.push(`[WARN] Saved CLI token invalid/expired: ${msg}`);
        }
      } else {
        lines.push(`[INFO] No saved CLI token at ${tokenFile}`);
      }
      const sshCfg = path.join(os.homedir(), ".ssh", "config");
      try {
        const raw = await fs.readFile(sshCfg, "utf8");
        const count = parseOpenSshConfig(raw).length;
        report.sshConfigHosts = count;
        lines.push(`[OK] Readable ${sshCfg} (${count} host block(s))`);
      } catch {
        lines.push(`[INFO] No readable ${sshCfg}`);
      }
      printOutput(report, lines.join("\n"));
      return;
    }

    case "probe": {
      const targets = parseProbeTargets(args.slice(1));
      const results = await transport.probeHosts(targets);
      const lines = results.map((r, i) => {
        const target = targets[i];
        const status = r.reachable ? `OK (${r.rttMs ?? 0} ms)` : `UNREACHABLE (${stripAnsiControls(r.error || "failed")})`;
        const banner = r.banner ? ` [${stripAnsiControls(r.banner)}]` : "";
        return `${target.address}:${target.port} -> ${status}${banner}`;
      });
      printOutput(results, lines.join("\n"));
      return;
    }

    case "audit": {
      let limit = 20;
      let actionPrefix = "";
      const auditArgs = args.slice(1);
      for (let i = 0; i < auditArgs.length; i += 1) {
        if (auditArgs[i] === "--limit" && auditArgs[i + 1]) {
          const parsed = Number.parseInt(auditArgs[i + 1], 10);
          if (Number.isFinite(parsed)) limit = Math.min(200, Math.max(1, parsed));
          i += 1;
        } else if (auditArgs[i] === "--action" && auditArgs[i + 1]) {
          actionPrefix = auditArgs[i + 1].trim().toLowerCase();
          i += 1;
        }
      }
      const { logs } = await transport.listAuditLogs();
      const filtered = actionPrefix
        ? logs.filter((l) => l.action.toLowerCase().startsWith(actionPrefix))
        : logs;
      const sliced = filtered.slice(0, limit);
      if (sliced.length === 0) {
        printOutput([], "No audit events recorded.");
        return;
      }
      const lines = sliced.map((l) => {
        const ts = formatSafeTimestamp(l.timestamp);
        return `${ts} [${stripAnsiControls(l.actorEmail)}] ${stripAnsiControls(l.action)} -> ${stripAnsiControls(l.target)}`;
      });
      printOutput(sliced, lines.join("\n"));
      return;
    }

    case "tunnels": {
      const list = await transport.listTunnels();
      if (list.length === 0) {
        printOutput([], "No active tunnels.");
        return;
      }
      const lines = list.map(
        (t) => `${t.ruleId}: ${t.direction.toUpperCase()} ${t.bindAddress}:${t.localPort} -> ${t.targetHost}:${t.targetPort} [${t.status}]`
      );
      printOutput(list, lines.join("\n"));
      return;
    }

    case "tunnel": {
      const sub = args[1];
      const ruleId = args[2];
      if (sub !== "stop" || !ruleId) {
        throw new Error("Usage: tvx tunnel stop <ruleId>");
      }
      await transport.stopTunnel(ruleId);
      printOutput({ stopped: ruleId }, `Stopped tunnel ${ruleId}`);
      return;
    }

    case "ai": {
      const prompt = args.slice(1).join(" ").trim();
      if (!prompt) throw new Error("Usage: tvx ai <prompt...>");
      const rawProv = (process.env.TVX_AI_PROVIDER || "ollama").toLowerCase();
      const provider = rawProv === "gemini" || rawProv === "openai" ? rawProv : "ollama";
      const res = await transport.askVoxAi({
        provider,
        apiKey: process.env.TVX_AI_KEY || undefined,
        endpoint: process.env.TVX_AI_ENDPOINT || undefined,
        model: process.env.TVX_AI_MODEL || undefined,
        prompt,
      });
      printOutput(
        res,
        `[${res.risk.toUpperCase()}] ${stripAnsiControls(res.command)}\n${stripAnsiControls(res.explanation)}`
      );
      return;
    }

    case "keygen": {
      const outIdx = args.indexOf("--out");
      const outPath = outIdx !== -1 ? args[outIdx + 1] : undefined;
      if (outIdx !== -1 && (!outPath || outPath.startsWith("-"))) {
        throw new Error("Usage: tvx keygen [ed25519|rsa|ecdsa] [comment] [--out <path>] [--json]");
      }
      const positional = args.slice(1).filter((a, i) => a !== "--out" && (outIdx === -1 || i + 1 !== outIdx + 1));
      const rawAlgo = positional[0] || "ed25519";
      if (rawAlgo !== "ed25519" && rawAlgo !== "rsa" && rawAlgo !== "ecdsa") {
        throw new Error(`Unsupported algorithm "${rawAlgo}". Use ed25519, rsa, or ecdsa.`);
      }
      const kp = await transport.generateSshKey(rawAlgo, positional[1] || "tvx-cli");
      let savedPrivatePath: string | undefined;
      if (outPath) {
        const resolvedPriv = path.resolve(outPath);
        await fs.mkdir(path.dirname(resolvedPriv), { recursive: true, mode: 0o700 });
        await fs.writeFile(resolvedPriv, kp.privateKeyPem, { encoding: "utf8", mode: 0o600 });
        if (process.platform !== "win32") await fs.chmod(resolvedPriv, 0o600).catch(() => {});
        await fs.writeFile(`${resolvedPriv}.pub`, `${kp.publicKey}\n`, { encoding: "utf8", mode: 0o644 });
        savedPrivatePath = resolvedPriv;
      }
      if (jsonMode) {
        printOutput({ ...kp, savedPrivatePath, savedPublicPath: savedPrivatePath ? `${savedPrivatePath}.pub` : undefined });
        return;
      }
      console.log(`Algorithm:   ${kp.algorithm}`);
      console.log(`Fingerprint: ${kp.fingerprintSha256}`);
      console.log(`Public Key:\n${kp.publicKey}`);
      if (savedPrivatePath) {
        console.log(`Saved private key (0600) to ${savedPrivatePath} and public key to ${savedPrivatePath}.pub`);
      } else {
        console.log(`\nPrivate Key (save securely, pass --out <path> to write file):\n${kp.privateKeyPem}`);
      }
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
