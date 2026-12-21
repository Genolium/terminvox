#!/usr/bin/env node
import crypto from "node:crypto";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import readline from "node:readline/promises";
import { StringDecoder } from "node:string_decoder";
import { fileURLToPath } from "node:url";
import { parseOpenSshConfig, parseQuickConnect, TERMINVOX_THEMES, type PortForwardRule } from "@terminvox/core";
import { WsBridgeTransport, normalizeGatewayUrl, type SshConnectRequest } from "@terminvox/transport";

function readCliVersion(): string {
  const baseDir = path.dirname(fileURLToPath(import.meta.url));
  for (const rel of ["../../../package.json", "../../package.json"]) {
    try {
      const parsed = JSON.parse(fsSync.readFileSync(path.resolve(baseDir, rel), "utf8")) as { version?: unknown };
      if (typeof parsed.version === "string" && parsed.version.trim().length > 0) {
        return parsed.version.trim();
      }
    } catch {
      // Try next candidate
    }
  }
  return "2.10.0";
}

const CLI_VERSION = readCliVersion();
const MAX_PASSWORD_STDIN_BYTES = 4096;
const MAX_SFTP_STREAM_BYTES = 512 * 1024 * 1024;

const rawArgs = process.argv.slice(2);
const dashDashIdx = rawArgs.indexOf("--");
const beforeDash = dashDashIdx === -1 ? rawArgs : rawArgs.slice(0, dashDashIdx);
const afterDash = dashDashIdx === -1 ? [] : rawArgs.slice(dashDashIdx + 1);
const jsonMode = beforeDash.includes("--json");
const args = beforeDash.filter((a) => a !== "--json");
const cmd = args[0] || "--help";

function getGatewayUrl(): string {
  return normalizeGatewayUrl(process.env.TERMINVOX_GATEWAY_URL || "http://127.0.0.1:47821");
}

const tokenDir = path.join(os.homedir(), ".terminvox");
const tokenFile = path.join(tokenDir, "cli-token");

function stripAnsiControls(raw: string): string {
  return String(raw).replace(
    // OSC (BEL/ST), DCS/APC/PM/SOS (ST), CSI (7-bit & 8-bit C1), 2-byte ESC, C0 & C1 controls
    /\x1b\][\s\S]*?(?:\x07|\x1b\\)|\x1b[PX^_][\s\S]*?\x1b\\|\x1b\[[0-?]*[ -/]*[@-~]|\x9b[0-?]*[ -/]*[@-~]|\x1b[@-Z\\-_]|[\x00-\x1f\x7f-\x9f]/g,
    ""
  );
}

function stripAnsiKeepNewlines(raw: string): string {
  return String(raw).replace(
    // Preserve \t (0x09) and \n (0x0a) for multiline stdout/file output while removing CR, BEL, ESC/CSI/OSC/DCS/C1
    /\x1b\][\s\S]*?(?:\x07|\x1b\\)|\x1b[PX^_][\s\S]*?\x1b\\|\x1b\[[0-?]*[ -/]*[@-~]|\x9b[0-?]*[ -/]*[@-~]|\x1b[@-Z\\-_]|[\x00-\x08\x0b-\x1f\x7f-\x9f]/g,
    ""
  );
}

function formatSafeTimestamp(tsVal: unknown): string {
  if (typeof tsVal !== "number" || !Number.isFinite(tsVal)) return "unknown-time";
  const d = new Date(tsVal);
  return Number.isFinite(d.getTime()) ? d.toISOString() : "unknown-time";
}

function csvEscapeCell(raw: string): string {
  const safe = String(raw).replace(/\r\n/g, "\n");
  const neutralized = /^[\s]*[=+\-@\t\r]/.test(safe) ? `'${safe}` : safe;
  if (/[",\n\r]/.test(neutralized)) {
    return `"${neutralized.replace(/"/g, '""')}"`;
  }
  return neutralized;
}

function printOutput(data: unknown, humanText?: string): void {
  if (jsonMode || humanText === undefined) {
    console.log(JSON.stringify(data, null, 2));
  } else {
    console.log(humanText);
  }
}

async function resolvePasswordArg(rawArg: string | undefined, opts?: { optional?: boolean }): Promise<string> {
  if (rawArg && rawArg !== "-") return rawArg;
  if (process.env.TVX_PASSWORD) return process.env.TVX_PASSWORD;
  if (opts?.optional && rawArg !== "-") return "";
  if (rawArg === "-" || !process.stdin.isTTY) {
    const decoder = new StringDecoder("utf8");
    let text = "";
    let totalBytes = 0;
    for await (const chunk of process.stdin) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.length;
      if (totalBytes > MAX_PASSWORD_STDIN_BYTES) {
        throw new Error(`Password stdin input exceeds ${MAX_PASSWORD_STDIN_BYTES} bytes`);
      }
      text += decoder.write(buf);
    }
    text += decoder.end();
    return text.replace(/\r?\n$/, "");
  }
  if (typeof process.stdin.setRawMode === "function") {
    return await new Promise<string>((resolve) => {
      process.stderr.write("Password: ");
      const wasRaw = process.stdin.isRaw;
      process.stdin.setRawMode(true);
      process.stdin.resume();
      const decoder = new StringDecoder("utf8");
      let pw = "";
      let escState: "none" | "esc" | "csi" = "none";

      const finish = (val: string) => {
        process.stdin.off("data", onData);
        process.stdin.setRawMode(Boolean(wasRaw));
        process.stdin.pause();
        process.stderr.write("\n");
        resolve(val);
      };

      const onData = (buf: Buffer) => {
        const s = decoder.write(buf);
        for (const ch of s) {
          if (escState === "esc") {
            escState = ch === "[" || ch === "O" ? "csi" : "none";
            continue;
          }
          if (escState === "csi") {
            const code = ch.charCodeAt(0);
            if (code >= 0x40 && code <= 0x7e) escState = "none";
            continue;
          }
          if (ch === "\x1b") {
            escState = "esc";
            continue;
          }
          if (ch === "\r" || ch === "\n" || ch === "\u0004") {
            finish(pw + decoder.end());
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
            const chars = Array.from(pw);
            chars.pop();
            pw = chars.join("");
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
    return await rl.question("Password: ");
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
    await fs.writeFile(tmp, token, { encoding: "utf8", mode: 0o600, flag: "wx" });
    try {
      await fs.rename(tmp, tokenFile);
    } catch (err) {
      await fs.rm(tmp, { force: true }).catch(() => {});
      throw err;
    }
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
      console.error(`[tvx] WARNING: sending credentials over unencrypted HTTP to ${stripAnsiControls(u.host)}`);
    }
  } catch {
    // Ignore
  }
}

function parseStrictPortOrThrow(rawPort: string, target: string): number {
  const clean = rawPort.trim();
  if (!/^\d{1,5}$/.test(clean)) {
    throw new Error(`Invalid port "${stripAnsiControls(rawPort)}" in target "${stripAnsiControls(target)}"`);
  }
  const p = Number(clean);
  if (!Number.isInteger(p) || p < 1 || p > 65535) {
    throw new Error(`Port out of range (1-65535) in target "${stripAnsiControls(target)}"`);
  }
  return p;
}

function parseSingleHostTarget(rawItem: string, idx: number): { id: string; address: string; port: number } {
  const clean = rawItem.trim();
  if (!clean) {
    throw new Error("Host target must not be empty");
  }
  if (clean.startsWith("[")) {
    const closeIdx = clean.indexOf("]");
    if (closeIdx <= 1) {
      throw new Error(`Invalid bracketed IPv6 target "${stripAnsiControls(clean)}"`);
    }
    const address = clean.slice(1, closeIdx);
    const tail = clean.slice(closeIdx + 1);
    if (!tail) return { id: `cli_${idx}`, address, port: 22 };
    if (!tail.startsWith(":")) {
      throw new Error(`Invalid target "${stripAnsiControls(clean)}"`);
    }
    return { id: `cli_${idx}`, address, port: parseStrictPortOrThrow(tail.slice(1), clean) };
  }

  const firstColon = clean.indexOf(":");
  const lastColon = clean.lastIndexOf(":");
  if (firstColon > 0 && firstColon === lastColon) {
    const address = clean.slice(0, lastColon);
    const port = parseStrictPortOrThrow(clean.slice(lastColon + 1), clean);
    return { id: `cli_${idx}`, address, port };
  }
  return { id: `cli_${idx}`, address: clean, port: 22 };
}

function parseProbeTargets(rawTargets: string[]) {
  if (rawTargets.length === 0) {
    throw new Error("Usage: tvx probe <host[:port]> [...] [--from-ssh-config [path]] [--strict] [--json]");
  }
  return rawTargets.map((item, idx) => parseSingleHostTarget(item, idx));
}

function expandTilde(filePath: string): string {
  if (filePath === "~") return os.homedir();
  if (filePath.startsWith("~/") || filePath.startsWith("~\\")) {
    return path.join(os.homedir(), filePath.slice(2));
  }
  return filePath;
}

function parseUserHostEndpoint(rawTarget: string, fallbackUser?: string): { username: string; address: string; port: number } {
  const trimmed = rawTarget.trim();
  const atIdx = trimmed.lastIndexOf("@");
  const userPart = atIdx !== -1 ? trimmed.slice(0, atIdx).trim() : "";
  const hostPart = atIdx !== -1 ? trimmed.slice(atIdx + 1).trim() : trimmed;
  const parsed = parseSingleHostTarget(hostPart, 0);
  const username = userPart || fallbackUser || os.userInfo().username || "root";
  return { username, address: parsed.address, port: parsed.port };
}

async function buildSshHostConfig(
  endpoint: { username: string; address: string; port: number },
  opts: { identityPath?: string; passwordArg?: string; askPasswordIfMissing?: boolean }
): Promise<SshConnectRequest["host"]> {
  const host: SshConnectRequest["host"] = {
    address: endpoint.address,
    port: endpoint.port,
    username: endpoint.username,
    trustOnFirstUse: true,
  };
  if (opts.identityPath) {
    host.privateKeyPem = await fs.readFile(path.resolve(expandTilde(opts.identityPath)), "utf8");
  }
  if (opts.passwordArg !== undefined) {
    const pw = await resolvePasswordArg(opts.passwordArg, { optional: opts.passwordArg === "" });
    if (pw) host.password = pw;
  } else if (opts.askPasswordIfMissing && !host.privateKeyPem) {
    const pw = await resolvePasswordArg(undefined, { optional: !process.stdin.isTTY && !process.env.TVX_PASSWORD });
    if (pw) host.password = pw;
  }
  return host;
}

async function readDefaultPublicKey(explicitPath?: string): Promise<{ pubKeyPath: string; publicKey: string }> {
  if (explicitPath) {
    const resolved = path.resolve(expandTilde(explicitPath));
    return { pubKeyPath: resolved, publicKey: (await fs.readFile(resolved, "utf8")).trim() };
  }
  const candidates = [
    path.join(os.homedir(), ".ssh", "id_ed25519.pub"),
    path.join(os.homedir(), ".ssh", "id_ecdsa.pub"),
    path.join(os.homedir(), ".ssh", "id_rsa.pub"),
  ];
  for (const cand of candidates) {
    try {
      const content = (await fs.readFile(cand, "utf8")).trim();
      if (content) return { pubKeyPath: cand, publicKey: content };
    } catch {
      // Try next
    }
  }
  throw new Error("No default public key found in ~/.ssh/id_{ed25519,ecdsa,rsa}.pub; pass [pubKeyPath]");
}

async function writeFileAtomic(targetPath: string, data: string, mode: number): Promise<void> {
  const tmp = `${targetPath}.${crypto.randomBytes(6).toString("hex")}.tmp`;
  await fs.writeFile(tmp, data, { encoding: "utf8", mode, flag: "wx" });
  try {
    await fs.rename(tmp, targetPath);
  } catch (err) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
  if (process.platform !== "win32") {
    await fs.chmod(targetPath, mode).catch(() => {});
  }
}

async function writeFileAtomicBytes(targetPath: string, data: Uint8Array, mode: number): Promise<void> {
  const tmp = `${targetPath}.${crypto.randomBytes(6).toString("hex")}.tmp`;
  await fs.writeFile(tmp, data, { mode, flag: "wx" });
  try {
    await fs.rename(tmp, targetPath);
  } catch (err) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
  if (process.platform !== "win32") {
    await fs.chmod(targetPath, mode).catch(() => {});
  }
}

function splitSpecTokens(specRaw: string): string[] {
  const tokens: string[] = [];
  let cur = "";
  let inBracket = false;
  for (const ch of specRaw.trim()) {
    if (ch === "[") {
      if (inBracket) throw new Error(`Invalid bracketed address in tunnel spec "${stripAnsiControls(specRaw)}"`);
      inBracket = true;
      continue;
    }
    if (ch === "]") {
      if (!inBracket) throw new Error(`Invalid bracketed address in tunnel spec "${stripAnsiControls(specRaw)}"`);
      inBracket = false;
      continue;
    }
    if (ch === ":" && !inBracket) {
      tokens.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (inBracket) throw new Error(`Unclosed IPv6 bracket in tunnel spec "${stripAnsiControls(specRaw)}"`);
  tokens.push(cur);
  return tokens;
}

function parseTunnelSpec(
  dirRaw: string,
  specRaw: string
): {
  direction: PortForwardRule["direction"];
  bindAddress: string;
  localPort: number;
  targetHost: string;
  targetPort: number;
} {
  const normDir = dirRaw.trim().toLowerCase();
  let direction: PortForwardRule["direction"];
  if (normDir === "l" || normDir === "local" || normDir === "-l") {
    direction = "local";
  } else if (normDir === "r" || normDir === "remote" || normDir === "-r") {
    direction = "remote";
  } else if (normDir === "d" || normDir === "dynamic" || normDir === "socks" || normDir === "socks5" || normDir === "-d") {
    direction = "dynamic";
  } else {
    throw new Error(`Invalid tunnel direction "${stripAnsiControls(dirRaw)}". Use L, R, or D.`);
  }

  const parts = splitSpecTokens(specRaw);
  if (direction === "dynamic") {
    if (parts.length === 1) {
      return {
        direction,
        bindAddress: "127.0.0.1",
        localPort: parseStrictPortOrThrow(parts[0], specRaw),
        targetHost: "127.0.0.1",
        targetPort: 0,
      };
    }
    if (parts.length === 2 && parts[0]) {
      return {
        direction,
        bindAddress: parts[0],
        localPort: parseStrictPortOrThrow(parts[1], specRaw),
        targetHost: "127.0.0.1",
        targetPort: 0,
      };
    }
    throw new Error(`Invalid SOCKS5 spec "${stripAnsiControls(specRaw)}". Use [bind:]port (e.g. 1080 or [::1]:1080).`);
  }

  if (parts.length === 3) {
    const localPort = parseStrictPortOrThrow(parts[0], specRaw);
    const targetHost = parts[1].trim();
    const targetPort = parseStrictPortOrThrow(parts[2], specRaw);
    if (!targetHost) throw new Error(`Missing target host in tunnel spec "${stripAnsiControls(specRaw)}"`);
    return {
      direction,
      bindAddress: "127.0.0.1",
      localPort,
      targetHost,
      targetPort,
    };
  }
  if (parts.length === 4 && parts[0]) {
    const bindAddress = parts[0].trim();
    const localPort = parseStrictPortOrThrow(parts[1], specRaw);
    const targetHost = parts[2].trim();
    const targetPort = parseStrictPortOrThrow(parts[3], specRaw);
    if (!targetHost) throw new Error(`Missing target host in tunnel spec "${stripAnsiControls(specRaw)}"`);
    return {
      direction,
      bindAddress,
      localPort,
      targetHost,
      targetPort,
    };
  }
  throw new Error(
    `Invalid tunnel spec "${stripAnsiControls(specRaw)}". Use [bind:]localPort:targetHost:targetPort.`
  );
}

function parseConnectionFlags(inputArgs: string[]): {
  positional: string[];
  identityPath?: string;
  passwordArg?: string;
  userOverride?: string;
} {
  const positional: string[] = [];
  let identityPath: string | undefined;
  let passwordArg: string | undefined;
  let userOverride: string | undefined;

  for (let i = 0; i < inputArgs.length; i += 1) {
    const tok = inputArgs[i];
    if ((tok === "--identity" || tok === "-i") && inputArgs[i + 1]) {
      identityPath = inputArgs[++i];
    } else if ((tok === "--password" || tok === "-p") && inputArgs[i + 1] !== undefined) {
      passwordArg = inputArgs[++i];
    } else if ((tok === "--user" || tok === "-l") && inputArgs[i + 1]) {
      userOverride = inputArgs[++i];
    } else {
      positional.push(tok);
    }
  }
  return { positional, identityPath, passwordArg, userOverride };
}

function printHelp() {
  console.log(`Terminvox Companion CLI (tvx) v${CLI_VERSION}

Usage:
  tvx health [--json]                                  Check local/remote Terminvox gateway status
  tvx metrics [--json]                                 Show gateway runtime metrics (sessions, tunnels, RSS)
  tvx doctor [--json]                                  Run diagnostics on gateway, metrics, token, and ~/.ssh/config
  tvx probe <host[:port]> [...] [--timeout ms] [--strict] [--json]
                                                       Test TCP reachability & SSH banners via gateway (500..5000 ms)
  tvx probe --from-ssh-config [path] [--timeout ms] [--strict]
                                                       Probe all hosts discovered in OpenSSH config
  tvx exec <u@h[:p],...> [-i key] [--password pw|-] -- <cmd>
                                                       Run a command across one or more SSH hosts
  tvx ssh-copy-id <u@h[:p]> [pubKeyPath] [-i key] [--password pw|-]
                                                       Install an SSH public key onto a remote host
  tvx sftp <ls|cat|get|put|mkdir|rm|chmod> <u@h[:p]> <path> [arg] [-i key] [--password pw|-]
                                                       Run quick/streaming SFTP operations via gateway
  tvx register <email> [password|-]                    Register a VoxSync account (supports TVX_PASSWORD or stdin)
  tvx login <email> [password|-]                       Sign in to VoxSync (supports TVX_PASSWORD or stdin)
  tvx whoami                                           Show current authenticated user & active devices
  tvx logout                                           Revoke saved CLI session token
  tvx logout-all                                       Revoke all other active device sessions
  tvx revoke <sessionId>                               Revoke a specific device session ID
  tvx audit [--limit N] [--action PREFIX]              List recent connection & auth audit events
  tvx tunnels [--json]                                 List active SSH port-forwarding tunnels
  tvx tunnel start <L|R|D> <u@h[:p]> <spec> [--label name] [-i key] [--password pw|-]
                                                       Start an SSH tunnel (-L/-R/-D SOCKS5) via gateway
  tvx tunnel stop <ruleId>                             Stop an active SSH tunnel by rule ID
  tvx themes [query] [--json]                          List built-in terminal color themes
  tvx ai [--] <prompt...>                              Ask VoxAI (uses TVX_AI_PROVIDER/TVX_AI_KEY/TVX_AI_MODEL)
  tvx keygen [ed25519|rsa|ecdsa] [--out PATH] [--force] [--show-private]
                                                       Generate a new OpenSSH keypair via gateway
  tvx import-ssh-config [path] [--csv] [--json]        Parse ~/.ssh/config (or custom path) and list/export hosts
  tvx parse <quick-connect-cmd>                        Parse an ssh quick-connect command string
  tvx --version                                        Show CLI version
  tvx --help                                           Show this help message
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
      const q = [...args.slice(1), ...afterDash].join(" ").trim().toLowerCase();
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
      const importArgs = args.slice(1);
      const csvMode = importArgs.includes("--csv");
      const customPath = importArgs.find((a) => !a.startsWith("-"));
      const cfgPath = customPath ? path.resolve(expandTilde(customPath)) : path.join(os.homedir(), ".ssh", "config");
      const raw = await fs.readFile(cfgPath, "utf8");
      const drafts = parseOpenSshConfig(raw);
      if (csvMode && !jsonMode) {
        const header = "label,username,address,port,proxyJump,identityFile,agentForwarding,keepAliveSec";
        const rows = drafts.map((d) =>
          [
            d.label,
            d.username || "root",
            d.address,
            String(d.port),
            d.proxyJump || "",
            d.identityFile || "",
            d.agentForwarding ? "true" : "false",
            d.keepAliveSec !== undefined ? String(d.keepAliveSec) : "",
          ]
            .map(csvEscapeCell)
            .join(",")
        );
        console.log([header, ...rows].join("\n"));
        return;
      }
      const lines = [
        `Parsed ${drafts.length} hosts from ${stripAnsiControls(cfgPath)}:`,
        ...drafts.map((d) => `  - ${stripAnsiControls(d.label)}: ${stripAnsiControls(d.username || "root")}@${stripAnsiControls(d.address)}:${d.port}`),
      ];
      printOutput(drafts, lines.join("\n"));
      return;
    }

    case "parse": {
      const rawInput = [...args.slice(1), ...afterDash].join(" ");
      const parsed = parseQuickConnect(rawInput);
      console.log(JSON.stringify(parsed, null, 2));
      return;
    }
  }

  const gatewayUrl = getGatewayUrl();
  const token = await loadSavedToken();
  const transport = new WsBridgeTransport(gatewayUrl, token);

  try {
    switch (cmd) {
      case "health": {
        const h = await transport.health();
        printOutput(h);
        return;
      }

      case "metrics": {
        const m = await transport.metrics();
        const human = [
          `Gateway:  v${stripAnsiControls(m.version)} (Node ${stripAnsiControls(m.nodeVersion)})`,
          `Uptime:   ${m.uptimeSec}s`,
          `Sessions: ${m.scopeSessions} · Tunnels: ${m.activeTunnels} · WS Clients: ${m.wsClients}`,
          `Memory:   ${m.memoryRssMb} MB RSS`,
        ].join("\n");
        printOutput(m, human);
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
        printOutput(
          res.user,
          `Registered and logged in as ${stripAnsiControls(res.user.email)} (${stripAnsiControls(res.user.id)})`
        );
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
        printOutput(res.user, `Logged in as ${stripAnsiControls(res.user.email)}`);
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
        printOutput({ revoked: sessionId }, `Revoked session ${stripAnsiControls(sessionId)}.`);
        return;
      }

      case "doctor": {
        const report: Record<string, unknown> = { gatewayUrl, ok: false, cliVersion: CLI_VERSION };
        const lines: string[] = [`Gateway URL: ${stripAnsiControls(gatewayUrl)}`];
        let gatewayAuthRequired = false;
        try {
          const h = await transport.health();
          report.ok = true;
          report.gateway = h;
          gatewayAuthRequired = Boolean(h.authRequired);
          const caps: string[] = [];
          if (h.authRequired) caps.push("authRequired=true");
          if (h.hostLocalDisabled) caps.push("hostLocalDisabled=true");
          const capsStr = caps.length > 0 ? `, ${caps.join(", ")}` : "";
          lines.push(
            `[OK] Gateway healthy (v${stripAnsiControls(h.version)}, platform=${stripAnsiControls(h.platform)}${capsStr})`
          );
        } catch (err) {
          const msg = stripAnsiControls(err instanceof Error ? err.message : String(err));
          report.gatewayError = msg;
          lines.push(`[FAIL] Gateway unreachable: ${msg}`);
          process.exitCode = 1;
        }
        let tokenValid = false;
        if (token) {
          try {
            const me = await transport.authMe();
            tokenValid = true;
            report.user = me.user.email;
            report.devices = me.devices.length;
            lines.push(
              `[OK] Token valid for ${stripAnsiControls(me.user.email)} (${me.devices.length} active device(s))`
            );
          } catch (err) {
            const msg = stripAnsiControls(err instanceof Error ? err.message : String(err));
            report.tokenError = msg;
            lines.push(`[WARN] Saved CLI token invalid/expired: ${msg}`);
          }
        } else if (gatewayAuthRequired) {
          report.authWarning = "Gateway requires VoxSync authentication";
          lines.push(`[WARN] Gateway requires VoxSync authentication (run: tvx login <email>)`);
        } else {
          lines.push(`[INFO] No saved CLI token at ${stripAnsiControls(tokenFile)}`);
        }
        if (report.ok === true && (!gatewayAuthRequired || tokenValid)) {
          try {
            const m = await transport.metrics();
            report.metrics = m;
            lines.push(
              `[OK] Metrics: ${m.scopeSessions} session(s), ${m.activeTunnels} tunnel(s), ${m.wsClients} WS client(s), ${m.memoryRssMb} MB RSS, uptime ${m.uptimeSec}s`
            );
          } catch {
            // Ignore if gateway build does not expose /api/metrics
          }
        }
        const sshCfg = path.join(os.homedir(), ".ssh", "config");
        try {
          const raw = await fs.readFile(sshCfg, "utf8");
          const count = parseOpenSshConfig(raw).length;
          report.sshConfigHosts = count;
          lines.push(`[OK] Readable ${stripAnsiControls(sshCfg)} (${count} host block(s))`);
        } catch {
          lines.push(`[INFO] No readable ${stripAnsiControls(sshCfg)}`);
        }
        printOutput(report, lines.join("\n"));
        return;
      }

      case "probe": {
        const rawProbeArgs = args.slice(1);
        let timeoutMs = 3000;
        const probeArgs: string[] = [];
        for (let i = 0; i < rawProbeArgs.length; i += 1) {
          const tok = rawProbeArgs[i];
          if (tok === "--timeout") {
            const rawVal = rawProbeArgs[i + 1];
            if (!rawVal || !/^\d+$/.test(rawVal.trim())) {
              throw new Error("Usage: --timeout <ms> must be an integer between 500 and 5000");
            }
            const parsedMs = Number(rawVal.trim());
            if (!Number.isInteger(parsedMs) || parsedMs < 500 || parsedMs > 5000) {
              throw new Error(`Invalid --timeout "${stripAnsiControls(rawVal)}": expected 500..5000 ms`);
            }
            timeoutMs = parsedMs;
            i += 1;
            continue;
          }
          probeArgs.push(tok);
        }
        const strict = probeArgs.includes("--strict");
        const cfgFlagIdx = probeArgs.indexOf("--from-ssh-config");
        let targets: Array<{ id: string; address: string; port: number }>;

        if (cfgFlagIdx !== -1) {
          const maybePath = probeArgs[cfgFlagIdx + 1];
          const cfgPath =
            maybePath && !maybePath.startsWith("-")
              ? path.resolve(expandTilde(maybePath))
              : path.join(os.homedir(), ".ssh", "config");
          const raw = await fs.readFile(cfgPath, "utf8");
          const drafts = parseOpenSshConfig(raw);
          if (drafts.length === 0) {
            printOutput([], `No SSH hosts found in ${stripAnsiControls(cfgPath)}`);
            return;
          }
          targets = drafts.map((d, idx) => ({ id: `cli_${idx}`, address: d.address, port: d.port || 22 }));
        } else {
          const filteredTargets = probeArgs.filter((a) => a !== "--strict");
          targets = parseProbeTargets(filteredTargets);
        }

        const results = await transport.probeHosts(targets, timeoutMs);
        const targetById = new Map(targets.map((t) => [t.id, t]));
        const resultById = new Map(results.map((r) => [r.id, r]));
        const orderedResults = targets.map((t) => resultById.get(t.id) ?? { id: t.id, reachable: false, error: "No result" });

        if (strict && orderedResults.some((r) => !r.reachable)) {
          process.exitCode = 1;
        }
        const lines = orderedResults.map((r) => {
          const target = targetById.get(r.id);
          const label = target ? `${stripAnsiControls(target.address)}:${target.port}` : stripAnsiControls(r.id);
          const status = r.reachable
            ? `OK (${r.rttMs ?? 0} ms)`
            : `UNREACHABLE (${stripAnsiControls(r.error || "failed")})`;
          const banner = r.banner ? ` [${stripAnsiControls(r.banner)}]` : "";
          return `${label} -> ${status}${banner}`;
        });
        printOutput(orderedResults, lines.join("\n"));
        return;
      }

      case "exec": {
        const parsed = parseConnectionFlags(args.slice(1));
        const targetListRaw = parsed.positional[0];
        const commandParts = afterDash.length > 0 ? afterDash : parsed.positional.slice(1);
        const command = commandParts.join(" ").trim();
        if (!targetListRaw || !command) {
          throw new Error("Usage: tvx exec <user@host[:port],...> [-i key] [--user u] [--password pw|-] -- <command>");
        }
        const rawHosts = targetListRaw.split(",").map((s) => s.trim()).filter(Boolean);
        if (rawHosts.length === 0) throw new Error("At least one target host is required");
        const endpoints = rawHosts.map((t) => parseUserHostEndpoint(t, parsed.userOverride));
        const baseHost = await buildSshHostConfig(endpoints[0], {
          identityPath: parsed.identityPath,
          passwordArg: parsed.passwordArg,
          askPasswordIfMissing: true,
        });
        const targets = endpoints.map((ep, idx) => ({
          hostId: `cli_exec_${idx}`,
          label: `${ep.username}@${ep.address}:${ep.port}`,
          host: {
            ...baseHost,
            address: ep.address,
            port: ep.port,
            username: ep.username,
          },
        }));
        const results = await transport.runMultiExec(targets, command);
        if (results.some((r) => Boolean(r.error) || r.exitCode !== 0)) {
          process.exitCode = 1;
        }
        const lines = results.map((r) => {
          const header = `=== ${stripAnsiControls(r.label)} (exit ${r.exitCode}, ${r.durationMs}ms) ===`;
          const bodyParts: string[] = [header];
          if (r.error) bodyParts.push(`ERROR: ${stripAnsiControls(r.error)}`);
          if (r.stdout) bodyParts.push(stripAnsiKeepNewlines(r.stdout.replace(/\r?\n$/, "")));
          if (r.stderr) bodyParts.push(`STDERR: ${stripAnsiKeepNewlines(r.stderr.replace(/\r?\n$/, ""))}`);
          return bodyParts.join("\n");
        });
        printOutput(results, lines.join("\n\n"));
        return;
      }

      case "ssh-copy-id": {
        const parsed = parseConnectionFlags(args.slice(1));
        const targetRaw = parsed.positional[0];
        if (!targetRaw) {
          throw new Error("Usage: tvx ssh-copy-id <user@host[:port]> [pubKeyPath] [-i key] [--password pw|-]");
        }
        const endpoint = parseUserHostEndpoint(targetRaw, parsed.userOverride);
        const { pubKeyPath, publicKey } = await readDefaultPublicKey(parsed.positional[1]);
        const host = await buildSshHostConfig(endpoint, {
          identityPath: parsed.identityPath,
          passwordArg: parsed.passwordArg,
          askPasswordIfMissing: true,
        });
        await transport.exportPublicKeyToHost(host, publicKey);
        printOutput(
          { ok: true, target: `${endpoint.username}@${endpoint.address}:${endpoint.port}`, pubKeyPath },
          `Installed public key from ${stripAnsiControls(pubKeyPath)} on ${stripAnsiControls(endpoint.username)}@${stripAnsiControls(endpoint.address)}:${endpoint.port}`
        );
        return;
      }

      case "sftp": {
        const parsed = parseConnectionFlags(args.slice(1));
        const [sub, targetRaw, arg3, arg4] = parsed.positional;
        if (!sub || !targetRaw || !arg3) {
          throw new Error(
            "Usage: tvx sftp <ls|cat|get|put|mkdir|rm|chmod> <user@host[:port]> <path> [localOrRemotePath|mode] [-i key] [--password pw|-]"
          );
        }
        if (!["ls", "cat", "get", "put", "mkdir", "rm", "chmod"].includes(sub)) {
          throw new Error(
            `Unsupported sftp operation "${stripAnsiControls(sub)}". Use ls, cat, get, put, mkdir, rm, or chmod.`
          );
        }
        if (sub === "chmod" && !arg4) {
          throw new Error("Usage: tvx sftp chmod <user@host[:p]> <remotePath> <octalMode>");
        }
        if (sub === "put" && !arg4) {
          throw new Error("Usage: tvx sftp put <user@host[:p]> <localPath> <remotePath>");
        }
        const endpoint = parseUserHostEndpoint(targetRaw, parsed.userOverride);
        const host = await buildSshHostConfig(endpoint, {
          identityPath: parsed.identityPath,
          passwordArg: parsed.passwordArg,
          askPasswordIfMissing: true,
        });
        const sessionId = `tvx_sftp_${crypto.randomBytes(6).toString("hex")}`;
        await transport.openSsh({ sessionId, host });
        try {
          if (sub === "ls") {
            const res = await transport.sftpList(sessionId, arg3);
            const lines = res.entries.map((e) => {
              const kind = e.isDirectory ? "d" : e.isSymlink ? "l" : "-";
              return `${kind} ${stripAnsiControls(e.modeOctal)} ${String(e.size).padStart(10)} ${stripAnsiControls(e.name)}`;
            });
            printOutput(res, lines.join("\n"));
          } else if (sub === "cat") {
            const res = await transport.sftpReadFile(sessionId, arg3, "utf8");
            if (jsonMode) printOutput(res);
            else process.stdout.write(stripAnsiKeepNewlines(res.content));
          } else if (sub === "get") {
            const remotePath = arg3;
            let destPath: string;
            if (arg4) {
              destPath = path.resolve(expandTilde(arg4));
            } else {
              const base = path.posix.basename(remotePath.replace(/\\/g, "/"));
              if (!base || base === "." || base === ".." || base.includes("/") || base.includes("\\")) {
                throw new Error(`Cannot derive local filename from remote path "${stripAnsiControls(remotePath)}"; pass [localPath]`);
              }
              destPath = path.resolve(process.cwd(), base);
            }
            const blob = await transport.sftpDownloadBlob(sessionId, remotePath);
            const bytes = Buffer.from(await blob.arrayBuffer());
            await fs.mkdir(path.dirname(destPath), { recursive: true });
            await writeFileAtomicBytes(destPath, bytes, 0o600);
            printOutput(
              { ok: true, remotePath, localPath: destPath, bytes: bytes.length },
              `Downloaded ${stripAnsiControls(remotePath)} -> ${stripAnsiControls(destPath)} (${bytes.length} bytes)`
            );
          } else if (sub === "put") {
            const localPath = path.resolve(expandTilde(arg3));
            const remotePath = arg4;
            const st = await fs.stat(localPath);
            if (!st.isFile()) {
              throw new Error(`Local path is not a file: "${stripAnsiControls(localPath)}"`);
            }
            if (st.size > MAX_SFTP_STREAM_BYTES) {
              throw new Error(`Local file exceeds streaming SFTP limit (512 MiB): ${st.size} bytes`);
            }
            const data = await fs.readFile(localPath);
            const res = await transport.sftpUploadBlob(sessionId, remotePath, data);
            printOutput(
              { ok: true, localPath, remotePath, bytes: res.bytes },
              `Uploaded ${stripAnsiControls(localPath)} -> ${stripAnsiControls(remotePath)} (${res.bytes} bytes)`
            );
          } else if (sub === "mkdir") {
            await transport.sftpMkdir(sessionId, arg3);
            printOutput({ ok: true, path: arg3 }, `Created ${stripAnsiControls(arg3)}`);
          } else if (sub === "rm") {
            await transport.sftpDelete(sessionId, arg3, false);
            printOutput({ ok: true, path: arg3 }, `Deleted ${stripAnsiControls(arg3)}`);
          } else if (sub === "chmod") {
            await transport.sftpChmod(sessionId, arg3, arg4);
            printOutput({ ok: true, path: arg3, mode: arg4 }, `Changed mode of ${stripAnsiControls(arg3)} to ${stripAnsiControls(arg4)}`);
          }
        } finally {
          await transport.closeSession(sessionId).catch(() => {});
        }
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
          (t) =>
            `${stripAnsiControls(t.ruleId)}: ${stripAnsiControls(t.direction.toUpperCase())} ${stripAnsiControls(t.bindAddress)}:${t.localPort} -> ${stripAnsiControls(t.targetHost)}:${t.targetPort} [${stripAnsiControls(t.status)}]`
        );
        printOutput(list, lines.join("\n"));
        return;
      }

      case "tunnel": {
        const sub = args[1];
        if (sub === "stop") {
          const ruleId = args[2];
          if (!ruleId) {
            throw new Error("Usage: tvx tunnel stop <ruleId>");
          }
          await transport.stopTunnel(ruleId);
          printOutput({ stopped: ruleId }, `Stopped tunnel ${stripAnsiControls(ruleId)}`);
          return;
        }
        if (sub === "start") {
          const rawTail = args.slice(2);
          let customLabel: string | undefined;
          const filteredTail: string[] = [];
          for (let i = 0; i < rawTail.length; i += 1) {
            if (rawTail[i] === "--label" && rawTail[i + 1]) {
              customLabel = rawTail[++i];
            } else {
              filteredTail.push(rawTail[i]);
            }
          }
          const parsed = parseConnectionFlags(filteredTail);
          const [dirRaw, targetRaw, specRaw] = parsed.positional;
          if (!dirRaw || !targetRaw || !specRaw) {
            throw new Error(
              "Usage: tvx tunnel start <L|R|D> <user@host[:port]> <spec> [--label name] [-i key] [--password pw|-]"
            );
          }
          const spec = parseTunnelSpec(dirRaw, specRaw);
          const endpoint = parseUserHostEndpoint(targetRaw, parsed.userOverride);
          const host = await buildSshHostConfig(endpoint, {
            identityPath: parsed.identityPath,
            passwordArg: parsed.passwordArg,
            askPasswordIfMissing: true,
          });
          const now = Date.now();
          const rule: PortForwardRule = {
            id: `tvx_tun_${crypto.randomBytes(6).toString("hex")}`,
            vaultId: "cli",
            label: customLabel || `${spec.direction.toUpperCase()} ${spec.localPort}`,
            hostId: "cli",
            direction: spec.direction,
            bindAddress: spec.bindAddress,
            localPort: spec.localPort,
            targetHost: spec.targetHost,
            targetPort: spec.targetPort,
            autoStart: false,
            updatedAt: now,
            hlc: `${now}:0:cli`,
          };
          const started = await transport.startTunnel(rule, host);
          printOutput(
            started,
            `Started tunnel ${stripAnsiControls(started.ruleId)}: ${stripAnsiControls(started.direction.toUpperCase())} ${stripAnsiControls(started.bindAddress)}:${started.localPort} -> ${stripAnsiControls(started.targetHost)}:${started.targetPort}`
          );
          return;
        }
        throw new Error("Usage: tvx tunnel <start|stop> ...");
      }

      case "ai": {
        const promptParts = [...args.slice(1), ...afterDash];
        const prompt = promptParts.join(" ").trim();
        if (!prompt) throw new Error("Usage: tvx ai [--] <prompt...>");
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
          `[${stripAnsiControls(res.risk.toUpperCase())}] ${stripAnsiControls(res.command)}\n${stripAnsiKeepNewlines(res.explanation)}`
        );
        return;
      }

      case "keygen": {
        const kgArgs = args.slice(1);
        const force = kgArgs.includes("--force");
        const showPrivate = kgArgs.includes("--show-private");
        let outPath: string | undefined;
        const positional: string[] = [];

        for (let i = 0; i < kgArgs.length; i += 1) {
          const tok = kgArgs[i];
          if (tok === "--force" || tok === "--show-private") continue;
          if (tok === "--out") {
            const next = kgArgs[i + 1];
            if (!next || next.startsWith("-")) {
              throw new Error("Usage: tvx keygen [ed25519|rsa|ecdsa] [comment] [--out <path>] [--force] [--show-private] [--json]");
            }
            outPath = next;
            i += 1;
            continue;
          }
          positional.push(tok);
        }

        const rawAlgo = positional[0] || "ed25519";
        if (rawAlgo !== "ed25519" && rawAlgo !== "rsa" && rawAlgo !== "ecdsa") {
          throw new Error(`Unsupported algorithm "${stripAnsiControls(rawAlgo)}". Use ed25519, rsa, or ecdsa.`);
        }

        let resolvedPriv: string | undefined;
        let resolvedPub: string | undefined;
        if (outPath) {
          resolvedPriv = path.resolve(expandTilde(outPath));
          resolvedPub = `${resolvedPriv}.pub`;
          if (!force) {
            for (const candidate of [resolvedPriv, resolvedPub]) {
              try {
                await fs.access(candidate);
                throw new Error(`Refusing to overwrite existing file "${stripAnsiControls(candidate)}" (pass --force to replace)`);
              } catch (err) {
                if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
              }
            }
          }
        }

        const kp = await transport.generateSshKey(rawAlgo, positional[1] || "tvx-cli");
        if (resolvedPriv && resolvedPub) {
          await fs.mkdir(path.dirname(resolvedPriv), { recursive: true, mode: 0o700 });
          if (force) {
            await writeFileAtomic(resolvedPriv, kp.privateKeyPem, 0o600);
            await writeFileAtomic(resolvedPub, `${kp.publicKey}\n`, 0o644);
          } else {
            await fs.writeFile(resolvedPriv, kp.privateKeyPem, { encoding: "utf8", mode: 0o600, flag: "wx" });
            try {
              await fs.writeFile(resolvedPub, `${kp.publicKey}\n`, { encoding: "utf8", mode: 0o644, flag: "wx" });
            } catch (err) {
              await fs.rm(resolvedPriv, { force: true }).catch(() => {});
              throw err;
            }
            if (process.platform !== "win32") await fs.chmod(resolvedPriv, 0o600).catch(() => {});
          }
          if (process.platform === "win32") {
            console.error(`[tvx] WARNING: On Windows verify NTFS ACLs restrict access to "${stripAnsiControls(resolvedPriv)}" (e.g. icacls).`);
          }
        }

        if (jsonMode) {
          const payload: Record<string, unknown> = {
            algorithm: kp.algorithm,
            publicKey: kp.publicKey,
            fingerprintSha256: kp.fingerprintSha256,
            savedPrivatePath: resolvedPriv,
            savedPublicPath: resolvedPub,
          };
          if (!resolvedPriv || showPrivate) {
            payload.privateKeyPem = kp.privateKeyPem;
          }
          printOutput(payload);
          return;
        }
        console.log(`Algorithm:   ${stripAnsiControls(kp.algorithm)}`);
        console.log(`Fingerprint: ${stripAnsiControls(kp.fingerprintSha256)}`);
        console.log(`Public Key:\n${stripAnsiControls(kp.publicKey)}`);
        if (resolvedPriv) {
          console.log(`Saved private key (0600) to ${stripAnsiControls(resolvedPriv)} and public key to ${stripAnsiControls(resolvedPub ?? `${resolvedPriv}.pub`)}`);
        } else {
          console.log(`\nPrivate Key (save securely, pass --out <path> to write file):\n${kp.privateKeyPem}`);
        }
        return;
      }

      default:
        console.error(`Unknown command: ${stripAnsiControls(cmd)}`);
        printHelp();
        process.exitCode = 1;
    }
  } finally {
    transport.dispose();
  }
}

main().catch((err) => {
  console.error(`[tvx] ${stripAnsiControls(err instanceof Error ? err.message : String(err))}`);
  process.exitCode = 1;
});
