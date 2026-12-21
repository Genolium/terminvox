import crypto from "node:crypto";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import readline from "node:readline/promises";
import { StringDecoder } from "node:string_decoder";
import { fileURLToPath } from "node:url";
import type { PortForwardRule } from "@terminvox/core";
import { normalizeGatewayUrl, type SshConnectRequest, type WsBridgeTransport } from "@terminvox/transport";

export interface OfflineCliCtx {
  jsonMode: boolean;
  printOutput: (data: unknown, humanText?: string) => void;
}

export interface CliCtx extends OfflineCliCtx {
  gatewayUrl: string;
  token: string | null;
  transport: WsBridgeTransport;
}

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
  return "2.10.1";
}

export const CLI_VERSION = readCliVersion();
export const MAX_PASSWORD_STDIN_BYTES = 4096;
export const MAX_SFTP_STREAM_BYTES = 512 * 1024 * 1024;

export const tokenDir = path.join(os.homedir(), ".terminvox");
export const tokenFile = path.join(tokenDir, "cli-token");

export function getGatewayUrl(): string {
  return normalizeGatewayUrl(process.env.TERMINVOX_GATEWAY_URL || "http://127.0.0.1:47821");
}

export function stripAnsiControls(raw: string): string {
  return String(raw).replace(
    // OSC (BEL/ST), DCS/APC/PM/SOS (ST), CSI (7-bit & 8-bit C1), 2-byte ESC, C0 & C1 controls
    /\x1b\][\s\S]*?(?:\x07|\x1b\\)|\x1b[PX^_][\s\S]*?\x1b\\|\x1b\[[0-?]*[ -/]*[@-~]|\x9b[0-?]*[ -/]*[@-~]|\x1b[@-Z\\-_]|[\x00-\x1f\x7f-\x9f]/g,
    ""
  );
}

export function stripAnsiKeepNewlines(raw: string): string {
  return String(raw).replace(
    // Preserve \t (0x09) and \n (0x0a) for multiline stdout/file output while removing CR, BEL, ESC/CSI/OSC/DCS/C1
    /\x1b\][\s\S]*?(?:\x07|\x1b\\)|\x1b[PX^_][\s\S]*?\x1b\\|\x1b\[[0-?]*[ -/]*[@-~]|\x9b[0-?]*[ -/]*[@-~]|\x1b[@-Z\\-_]|[\x00-\x08\x0b-\x1f\x7f-\x9f]/g,
    ""
  );
}

export function formatSafeTimestamp(tsVal: unknown): string {
  if (typeof tsVal !== "number" || !Number.isFinite(tsVal)) return "unknown-time";
  const d = new Date(tsVal);
  return Number.isFinite(d.getTime()) ? d.toISOString() : "unknown-time";
}

export function csvEscapeCell(raw: string): string {
  const safe = String(raw).replace(/\r\n/g, "\n");
  const neutralized = /^[\s]*[=+\-@\t\r]/.test(safe) ? `'${safe}` : safe;
  if (/[",\n\r]/.test(neutralized)) {
    return `"${neutralized.replace(/"/g, '""')}"`;
  }
  return neutralized;
}

export async function resolvePasswordArg(rawArg: string | undefined, opts?: { optional?: boolean }): Promise<string> {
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

export async function loadSavedToken(): Promise<string | null> {
  try {
    return (await fs.readFile(tokenFile, "utf8")).trim() || null;
  } catch {
    return null;
  }
}

export async function saveToken(token: string | null): Promise<void> {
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

export function warnIfInsecureRemoteHttp(urlStr: string): void {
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

export function parseStrictPortOrThrow(rawPort: string, target: string): number {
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

export function parseSingleHostTarget(rawItem: string, idx: number): { id: string; address: string; port: number } {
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

export function parseProbeTargets(rawTargets: string[]) {
  if (rawTargets.length === 0) {
    throw new Error("Usage: tvx probe <host[:port]> [...] [--from-ssh-config [path]] [--strict] [--json]");
  }
  return rawTargets.map((item, idx) => parseSingleHostTarget(item, idx));
}

export function expandTilde(filePath: string): string {
  if (filePath === "~") return os.homedir();
  if (filePath.startsWith("~/") || filePath.startsWith("~\\")) {
    return path.join(os.homedir(), filePath.slice(2));
  }
  return filePath;
}

export function parseUserHostEndpoint(rawTarget: string, fallbackUser?: string): { username: string; address: string; port: number } {
  const trimmed = rawTarget.trim();
  const atIdx = trimmed.lastIndexOf("@");
  const userPart = atIdx !== -1 ? trimmed.slice(0, atIdx).trim() : "";
  const hostPart = atIdx !== -1 ? trimmed.slice(atIdx + 1).trim() : trimmed;
  const parsed = parseSingleHostTarget(hostPart, 0);
  const username = userPart || fallbackUser || os.userInfo().username || "root";
  return { username, address: parsed.address, port: parsed.port };
}

export async function buildSshHostConfig(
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

export async function readDefaultPublicKey(explicitPath?: string): Promise<{ pubKeyPath: string; publicKey: string }> {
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

export async function writeFileAtomic(targetPath: string, data: string, mode: number): Promise<void> {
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

export async function writeFileAtomicBytes(targetPath: string, data: Uint8Array, mode: number): Promise<void> {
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

export function parseTunnelSpec(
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

export function parseConnectionFlags(inputArgs: string[]): {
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
