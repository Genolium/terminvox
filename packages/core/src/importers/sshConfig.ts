import { randomUuid } from "../crypto/e2ee.js";
import type { HostConfig, HostGroup, IdentityRecord, PortForwardRule } from "../models/vault.js";
import { resolveEffectiveHostConfig } from "../vault/inheritance.js";

export interface ImportedForwardRule {
  bindAddress: string;
  localPort: number;
  targetHost: string;
  targetPort: number;
}

export interface ImportedDynamicForward {
  bindAddress: string;
  localPort: number;
}

export interface ImportedHostDraft {
  label: string;
  address: string;
  port: number;
  username?: string;
  identityFile?: string;
  proxyJump?: string;
  agentForwarding?: boolean;
  keepAliveSec?: number;
  envVars?: Record<string, string>;
  localForwards: ImportedForwardRule[];
  remoteForwards?: ImportedForwardRule[];
  dynamicForwards?: ImportedDynamicForward[];
}

const SSH_ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const SSH_ENV_CTRL_RE = /[\x00-\x1f\x7f-\x9f\u2028\u2029]/;
const MAX_IMPORTED_ENV_VARS = 128;

export interface QuickConnectTarget {
  protocol: "ssh" | "local";
  username?: string;
  address: string;
  port: number;
  identityFile?: string;
}

function safeDecodeUriComponent(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function stripUnquotedComment(line: string): string {
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote === '"') {
      if (ch === "\\" && (line[i + 1] === '"' || line[i + 1] === "\\")) {
        i += 1;
        continue;
      }
      if (ch === '"') quote = null;
      continue;
    }
    if (quote === "'") {
      if (ch === "'") quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "#") {
      return line.slice(0, i).trim();
    }
  }
  return line.trim();
}

function stripSurroundingQuotes(val: string): string {
  const t = val.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1);
  }
  return t;
}

function stripIpv6Brackets(host: string): string {
  return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
}

function parseStrictPort(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (!/^\d{1,5}$/.test(trimmed)) return undefined;
  const p = Number(trimmed);
  return p >= 1 && p <= 65535 ? p : undefined;
}

function isValidIpv4(host: string): boolean {
  const parts = host.split(".");
  if (parts.length !== 4) return false;
  return parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255);
}

function isValidBareIpv6(host: string): boolean {
  const noZone = host.split("%")[0];
  if (!noZone || !noZone.includes(":")) return false;
  const colonCount = (noZone.match(/:/g) ?? []).length;
  if (colonCount < 2) return false;
  if (!/^[0-9a-fA-F:.]+$/.test(noZone)) return false;
  const doubleColons = noZone.split("::").length - 1;
  if (doubleColons > 1) return false;
  if (noZone.includes(".")) {
    const lastColon = noZone.lastIndexOf(":");
    const tail = noZone.slice(lastColon + 1);
    if (!isValidIpv4(tail)) return false;
    const head = noZone.slice(0, lastColon);
    const groups = head ? head.split(":").filter((g) => g.length > 0) : [];
    if (doubleColons === 1 ? groups.length > 5 : groups.length !== 6) return false;
    return groups.every((g) => /^[0-9a-fA-F]{1,4}$/.test(g));
  }
  const groups = noZone.split(":").filter((g) => g.length > 0);
  if (doubleColons === 1 ? groups.length > 7 : groups.length !== 8) return false;
  return groups.every((g) => /^[0-9a-fA-F]{1,4}$/.test(g));
}

function splitHostAndPort(token: string): { host: string; port?: number; invalidPort?: boolean } {
  if (token.startsWith("[")) {
    const closeIdx = token.indexOf("]");
    if (closeIdx === -1) return { host: token, invalidPort: true };
    const host = token.slice(1, closeIdx);
    const tail = token.slice(closeIdx + 1);
    if (!tail) return { host };
    if (!tail.startsWith(":")) return { host, invalidPort: true };
    const p = parseStrictPort(tail.slice(1));
    if (p === undefined) return { host, invalidPort: true };
    return { host, port: p };
  }
  const colonIdx = token.lastIndexOf(":");
  if (colonIdx === 0) {
    // ":8080" shorthand for bind-all
    const p = parseStrictPort(token.slice(1));
    if (p === undefined) return { host: "", invalidPort: true };
    return { host: "0.0.0.0", port: p };
  }
  if (colonIdx > 0 && token.indexOf(":") === colonIdx) {
    const rawPort = token.slice(colonIdx + 1);
    if (!rawPort) return { host: token.slice(0, colonIdx), invalidPort: true };
    const p = parseStrictPort(rawPort);
    if (p === undefined) return { host: token.slice(0, colonIdx), invalidPort: true };
    return { host: token.slice(0, colonIdx), port: p };
  }
  return { host: token };
}

function parseForwardBind(token: string): { bindAddress: string; localPort: number } | null {
  if (/^\d{1,5}$/.test(token)) {
    const p = parseStrictPort(token);
    return p ? { bindAddress: "127.0.0.1", localPort: p } : null;
  }
  const parsed = splitHostAndPort(token);
  if (parsed.invalidPort || !parsed.port) return null;
  const rawBind = stripIpv6Brackets(parsed.host || "127.0.0.1");
  const bindAddress = rawBind === "*" || rawBind === "" ? "0.0.0.0" : rawBind;
  return { bindAddress, localPort: parsed.port };
}

function splitShellTokens(input: string): string[] {
  const tokens: string[] = [];
  let cur = "";
  let quote: '"' | "'" | null = null;
  let inToken = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quote === '"') {
      if (ch === "\\" && (input[i + 1] === '"' || input[i + 1] === "\\")) {
        cur += input[++i];
      } else if (ch === '"') {
        quote = null;
      } else {
        cur += ch;
      }
      inToken = true;
    } else if (quote === "'") {
      if (ch === "'") {
        quote = null;
      } else {
        cur += ch;
      }
      inToken = true;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      inToken = true;
    } else if (/\s/.test(ch)) {
      if (inToken) {
        tokens.push(cur);
        cur = "";
        inToken = false;
      }
    } else {
      cur += ch;
      inToken = true;
    }
  }
  if (inToken) tokens.push(cur);
  return tokens;
}

function matchSingleGlob(value: string, pattern: string): boolean {
  if (pattern === "*") return true;
  if (!pattern.includes("*") && !pattern.includes("?")) {
    return value === pattern;
  }
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  return new RegExp(`^${escaped}$`).test(value);
}

/**
 * Evaluates OpenSSH `Host` patterns with `*`, `?`, and `!negation`.
 */
function matchOpenSshHostPattern(alias: string, patterns: string[]): boolean {
  let matched = false;
  for (const pat of patterns) {
    if (!pat) continue;
    if (pat.startsWith("!")) {
      const neg = pat.slice(1);
      if (neg && matchSingleGlob(alias, neg)) return false;
    } else if (matchSingleGlob(alias, pat)) {
      matched = true;
    }
  }
  return matched;
}

function parseYesNo(raw: string): boolean | undefined {
  const lower = raw.trim().toLowerCase();
  if (lower === "yes" || lower === "true") return true;
  if (lower === "no" || lower === "false") return false;
  return undefined;
}

function expandOpenSshHostName(raw: string, alias: string): string {
  return raw.replace(/%%|%h/g, (tok) => (tok === "%%" ? "%" : alias));
}

/**
 * Parses standard OpenSSH ~/.ssh/config files into structured host drafts
 * (implicit top-level defaults, glob/negation matching, first-match-wins,
 * Match isolation, %h expansion, Local/Remote/DynamicForward, ForwardAgent, ServerAliveInterval).
 */
export function parseOpenSshConfig(configText: string): ImportedHostDraft[] {
  const lines = configText.split(/\r?\n/);

  interface StanzaState {
    aliases: string[];
    isMatch: boolean;
    seenKeys: Set<string>;
    address?: string;
    username?: string;
    port?: number;
    identityFile?: string;
    proxyJump?: string;
    proxyJumpExplicitNone?: boolean;
    agentForwarding?: boolean;
    keepAliveSec?: number;
    envVars: Record<string, string>;
    localForwards: ImportedForwardRule[];
    remoteForwards: ImportedForwardRule[];
    dynamicForwards: ImportedDynamicForward[];
  }

  const createStanza = (aliases: string[], isMatch = false): StanzaState => ({
    aliases,
    isMatch,
    seenKeys: new Set(),
    envVars: {},
    localForwards: [],
    remoteForwards: [],
    dynamicForwards: [],
  });

  const stanzas: StanzaState[] = [];
  let current: StanzaState | null = null;

  for (const rawLine of lines) {
    const trimmed = stripUnquotedComment(rawLine);
    if (!trimmed) continue;

    const kvMatch = /^([A-Za-z][A-Za-z0-9]*)(?:\s*=\s*|\s+)(.+)$/.exec(trimmed);
    if (!kvMatch) continue;
    const key = kvMatch[1].toLowerCase();
    const rawVal = kvMatch[2].trim();

    if (key === "host") {
      current = createStanza(splitShellTokens(rawVal), false);
      stanzas.push(current);
      continue;
    }

    if (key === "match") {
      current = createStanza([], true);
      stanzas.push(current);
      continue;
    }

    // Directives before the first Host/Match act as implicit global `Host *` defaults
    if (!current) {
      current = createStanza(["*"], false);
      stanzas.push(current);
    }

    if (current.isMatch) continue;

    if (key === "localforward" || key === "remoteforward") {
      const parts = splitShellTokens(rawVal);
      if (parts.length >= 2) {
        const bind = parseForwardBind(parts[0]);
        const rightParsed = splitHostAndPort(parts[1]);
        const targetHost = stripIpv6Brackets(rightParsed.host || "127.0.0.1");
        const targetPort = !rightParsed.invalidPort && rightParsed.port ? rightParsed.port : 0;
        if (bind && targetPort >= 1 && targetPort <= 65535) {
          const rule: ImportedForwardRule = {
            bindAddress: bind.bindAddress,
            localPort: bind.localPort,
            targetHost,
            targetPort,
          };
          if (key === "localforward") current.localForwards.push(rule);
          else current.remoteForwards.push(rule);
        }
      }
      continue;
    }

    if (key === "dynamicforward") {
      const parts = splitShellTokens(rawVal);
      if (parts.length >= 1) {
        const bind = parseForwardBind(parts[0]);
        if (bind) current.dynamicForwards.push(bind);
      }
      continue;
    }

    if (key === "setenv") {
      const parts = splitShellTokens(rawVal);
      for (const tok of parts) {
        const eqIdx = tok.indexOf("=");
        if (eqIdx <= 0) continue;
        const envKey = tok.slice(0, eqIdx);
        const envVal = tok.slice(eqIdx + 1);
        if (!SSH_ENV_KEY_RE.test(envKey) || envVal.length > 4096 || SSH_ENV_CTRL_RE.test(envVal)) continue;
        if (!(envKey in current.envVars) && Object.keys(current.envVars).length < MAX_IMPORTED_ENV_VARS) {
          current.envVars[envKey] = envVal;
        }
      }
      continue;
    }

    // OpenSSH uses first-match-wins per option within a stanza
    if (current.seenKeys.has(key)) continue;

    switch (key) {
      case "hostname":
        current.address = stripIpv6Brackets(stripSurroundingQuotes(rawVal));
        current.seenKeys.add(key);
        break;
      case "user":
        current.username = stripSurroundingQuotes(rawVal);
        current.seenKeys.add(key);
        break;
      case "port": {
        const parsed = parseStrictPort(stripSurroundingQuotes(rawVal));
        if (parsed !== undefined) {
          current.port = parsed;
          current.seenKeys.add(key);
        }
        break;
      }
      case "identityfile":
        current.identityFile = stripSurroundingQuotes(rawVal);
        current.seenKeys.add(key);
        break;
      case "proxyjump": {
        const val = stripSurroundingQuotes(rawVal).trim();
        if (val.toLowerCase() === "none") {
          current.proxyJumpExplicitNone = true;
          current.proxyJump = undefined;
        } else {
          current.proxyJump = val;
        }
        current.seenKeys.add(key);
        break;
      }
      case "forwardagent": {
        const parsed = parseYesNo(stripSurroundingQuotes(rawVal));
        if (parsed !== undefined) {
          current.agentForwarding = parsed;
          current.seenKeys.add(key);
        }
        break;
      }
      case "serveraliveinterval": {
        const rawNum = stripSurroundingQuotes(rawVal).trim();
        if (/^\d{1,4}$/.test(rawNum)) {
          const sec = Number(rawNum);
          if (sec >= 0 && sec <= 3600) {
            current.keepAliveSec = sec;
            current.seenKeys.add(key);
          }
        }
        break;
      }
    }
  }

  // Collect concrete host aliases in order of first appearance
  const concreteAliases: string[] = [];
  const seenAliases = new Set<string>();
  for (const s of stanzas) {
    if (s.isMatch) continue;
    for (const alias of s.aliases) {
      if (!alias || /[*?!]/.test(alias) || seenAliases.has(alias)) continue;
      seenAliases.add(alias);
      concreteAliases.push(alias);
    }
  }

  const drafts: ImportedHostDraft[] = [];
  for (const alias of concreteAliases) {
    let address: string | undefined;
    let username: string | undefined;
    let port: number | undefined;
    let identityFile: string | undefined;
    let proxyJump: string | undefined;
    let proxyJumpSeen = false;
    let agentForwarding: boolean | undefined;
    let keepAliveSec: number | undefined;
    const envVars: Record<string, string> = {};
    const localForwards: ImportedForwardRule[] = [];
    const remoteForwards: ImportedForwardRule[] = [];
    const dynamicForwards: ImportedDynamicForward[] = [];

    for (const s of stanzas) {
      if (s.isMatch) continue;
      if (!matchOpenSshHostPattern(alias, s.aliases)) continue;

      if (address === undefined && s.address !== undefined) {
        address = expandOpenSshHostName(s.address, alias);
      }
      if (username === undefined && s.username !== undefined) {
        username = s.username;
      }
      if (port === undefined && s.port !== undefined) {
        port = s.port;
      }
      if (identityFile === undefined && s.identityFile !== undefined) {
        identityFile = s.identityFile;
      }
      if (!proxyJumpSeen && s.seenKeys.has("proxyjump")) {
        proxyJumpSeen = true;
        proxyJump = s.proxyJumpExplicitNone ? undefined : s.proxyJump;
      }
      if (agentForwarding === undefined && s.agentForwarding !== undefined) {
        agentForwarding = s.agentForwarding;
      }
      if (keepAliveSec === undefined && s.keepAliveSec !== undefined) {
        keepAliveSec = s.keepAliveSec;
      }
      for (const [k, v] of Object.entries(s.envVars)) {
        if (!(k in envVars) && Object.keys(envVars).length < MAX_IMPORTED_ENV_VARS) {
          envVars[k] = v;
        }
      }
      if (s.localForwards.length > 0) localForwards.push(...s.localForwards);
      if (s.remoteForwards.length > 0) remoteForwards.push(...s.remoteForwards);
      if (s.dynamicForwards.length > 0) dynamicForwards.push(...s.dynamicForwards);
    }

    const draft: ImportedHostDraft = {
      label: alias,
      address: address || alias,
      port: port ?? 22,
      username,
      identityFile,
      proxyJump,
      localForwards,
    };
    if (agentForwarding !== undefined) draft.agentForwarding = agentForwarding;
    if (keepAliveSec !== undefined) draft.keepAliveSec = keepAliveSec;
    if (Object.keys(envVars).length > 0) draft.envVars = envVars;
    if (remoteForwards.length > 0) draft.remoteForwards = remoteForwards;
    if (dynamicForwards.length > 0) draft.dynamicForwards = dynamicForwards;
    drafts.push(draft);
  }

  return drafts;
}

function unescapeRegString(raw: string): string {
  return raw.replace(/\\(.)/g, "$1");
}

/**
 * Parses exported PuTTY .reg session files into host drafts (decoding invalid % escapes safely).
 */
export function parsePuttyReg(regText: string): ImportedHostDraft[] {
  const cleanText = regText.replace(/^\uFEFF/, "");
  const sections = cleanText.split(/\r?\n\[/);
  const drafts: ImportedHostDraft[] = [];
  const sessionsMarkerRe = /\\sessions\\(.+)$/i;

  for (const sec of sections) {
    const headerEnd = sec.indexOf("]");
    if (headerEnd === -1) continue;
    const header = sec.slice(0, headerEnd);
    const markerMatch = sessionsMarkerRe.exec(header);
    if (!markerMatch) continue;
    const rawSegment = markerMatch[1];
    if (!rawSegment || rawSegment.toLowerCase() === "default%20settings") continue;
    const rawName = safeDecodeUriComponent(rawSegment);
    if (!rawName || rawName.toLowerCase() === "default settings") continue;

    const body = sec.slice(headerEnd + 1);
    const protoMatch = /^"Protocol"="((?:[^"\\]|\\.)*)"/mi.exec(body);
    const proto = protoMatch ? unescapeRegString(protoMatch[1]).toLowerCase() : "ssh";
    if (proto && proto !== "ssh") continue;

    const hostMatch = /^"HostName"="((?:[^"\\]|\\.)*)"/mi.exec(body);
    const userMatch = /^"UserName"="((?:[^"\\]|\\.)*)"/mi.exec(body);
    const portMatch = /^"PortNumber"=dword:([0-9a-fA-F]+)/mi.exec(body);
    let address = hostMatch?.[1] ? unescapeRegString(hostMatch[1]).trim() : "";
    let username = userMatch?.[1] ? unescapeRegString(userMatch[1]).trim() : undefined;
    if (!address) continue;

    const atIdx = address.lastIndexOf("@");
    if (atIdx > 0) {
      username = username || address.slice(0, atIdx);
      address = address.slice(atIdx + 1);
    }
    address = stripIpv6Brackets(address);

    const parsedPort = portMatch ? Number.parseInt(portMatch[1], 16) : 22;
    const port = Number.isInteger(parsedPort) && parsedPort >= 1 && parsedPort <= 65535 ? parsedPort : 22;

    drafts.push({
      label: rawName,
      address,
      port,
      username: username || undefined,
      localForwards: [],
    });
  }

  return drafts;
}

const SSH_ARG_FLAGS = new Set(["-b", "-c", "-D", "-E", "-e", "-F", "-I", "-i", "-J", "-L", "-l", "-m", "-O", "-o", "-p", "-Q", "-R", "-S", "-W", "-w"]);

/**
 * Parses quick-connect strings including IPv4, domains, quoted/attached flags, and bracketed/bare IPv6.
 */
export function parseQuickConnect(rawInput: string): QuickConnectTarget | null {
  const input = rawInput.trim();
  if (!input) return null;

  if (["local", "pwsh", "powershell", "cmd", "wsl", "bash", "zsh"].includes(input.toLowerCase())) {
    return {
      protocol: "local",
      address: input,
      port: 0,
    };
  }

  // Handle standard ssh://user@host:port or ssh://[2001:db8::1]:2222 URIs cleanly
  if (/^ssh:\/\//i.test(input)) {
    const rest = input.slice(6).replace(/[/?#].*$/, "");
    if (!rest) return null;
    const atPos = rest.lastIndexOf("@");
    const uriUser = atPos !== -1 ? safeDecodeUriComponent(rest.slice(0, atPos)).trim() || undefined : undefined;
    const authority = atPos !== -1 ? rest.slice(atPos + 1) : rest;
    const parsedUriHost = splitHostAndPort(authority);
    if (parsedUriHost.invalidPort || !parsedUriHost.host || /\s/.test(parsedUriHost.host)) return null;
    return {
      protocol: "ssh",
      username: uriUser,
      address: parsedUriHost.host,
      port: parsedUriHost.port ?? 22,
    };
  }

  const tokens = splitShellTokens(input);
  if (tokens.length === 0) return null;
  let i = 0;
  if (tokens[0].toLowerCase() === "ssh") {
    i = 1;
  }

  let port = 22;
  let username: string | undefined;
  let identityFile: string | undefined;
  let targetToken = "";

  while (i < tokens.length) {
    const tok = tokens[i];
    if (tok === "-p") {
      if (!tokens[i + 1]) return null;
      const p = parseStrictPort(tokens[i + 1]);
      if (p === undefined) return null;
      port = p;
      i += 2;
      continue;
    }
    if (tok.startsWith("-p") && tok.length > 2) {
      const p = parseStrictPort(tok.slice(2));
      if (p === undefined) return null;
      port = p;
      i += 1;
      continue;
    }
    if (tok === "-i" && tokens[i + 1]) {
      identityFile = tokens[i + 1];
      i += 2;
      continue;
    }
    if (tok.startsWith("-i") && tok.length > 2) {
      identityFile = tok.slice(2);
      i += 1;
      continue;
    }
    if (tok === "-l" && tokens[i + 1]) {
      username = tokens[i + 1];
      i += 2;
      continue;
    }
    if (tok.startsWith("-l") && tok.length > 2) {
      username = tok.slice(2);
      i += 1;
      continue;
    }
    if (SSH_ARG_FLAGS.has(tok) && tokens[i + 1]) {
      i += 2;
      continue;
    }
    if (tok.startsWith("-")) {
      i += 1;
      continue;
    }
    if (!targetToken) {
      targetToken = tok;
    }
    i += 1;
  }

  if (!targetToken) return null;

  const atIdx = targetToken.lastIndexOf("@");
  let hostPart = targetToken;
  if (atIdx !== -1) {
    username = targetToken.slice(0, atIdx) || username;
    hostPart = targetToken.slice(atIdx + 1);
  }

  const parsedEndpoint = splitHostAndPort(hostPart);
  if (parsedEndpoint.invalidPort) return null;
  hostPart = parsedEndpoint.host;
  if (parsedEndpoint.port !== undefined) port = parsedEndpoint.port;

  if (!hostPart || /\s/.test(hostPart)) return null;
  const looksLikeHost =
    hostPart === "localhost" ||
    isValidIpv4(hostPart) ||
    isValidBareIpv6(hostPart) ||
    /^[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/.test(hostPart);

  if (!looksLikeHost && tokens[0].toLowerCase() !== "ssh" && atIdx === -1) {
    return null;
  }

  return {
    protocol: "ssh",
    username,
    address: hostPart,
    port,
    identityFile,
  };
}

export function buildImportedEntities(
  drafts: ImportedHostDraft[],
  vaultId: string,
  groupId: string | null = null
): { hosts: HostConfig[]; tunnels: PortForwardRule[] } {
  const now = Date.now();
  const hosts: HostConfig[] = [];
  const tunnels: PortForwardRule[] = [];
  const assignedIds = drafts.map(() => `host_${randomUuid()}`);
  const idByLabel = new Map<string, string>();
  for (let i = 0; i < drafts.length; i += 1) {
    const key = drafts[i].label.trim().toLowerCase();
    if (key && !idByLabel.has(key)) {
      idByLabel.set(key, assignedIds[i]);
    }
  }

  for (let i = 0; i < drafts.length; i += 1) {
    const draft = drafts[i];
    const hostId = assignedIds[i];
    const noteParts: string[] = [];
    if (draft.identityFile) noteParts.push(`Imported IdentityFile: ${draft.identityFile}`);
    let jumpHostId: string | undefined;
    if (draft.proxyJump) {
      const jumpKey = draft.proxyJump.trim().toLowerCase();
      const matchedJump = idByLabel.get(jumpKey);
      if (matchedJump && matchedJump !== hostId) {
        jumpHostId = matchedJump;
      } else {
        noteParts.push(`ProxyJump: ${draft.proxyJump}`);
      }
    }

    hosts.push({
      id: hostId,
      vaultId,
      groupId,
      label: draft.label,
      address: draft.address,
      port: draft.port,
      protocol: "ssh",
      environment: "dev",
      tags: ["imported"],
      notes: noteParts.join("\n"),
      username: draft.username,
      jumpHostId,
      legacyKex: false,
      agentForwarding: draft.agentForwarding ?? false,
      keepAliveSec: draft.keepAliveSec ?? 15,
      envVars: draft.envVars && Object.keys(draft.envVars).length > 0 ? { ...draft.envVars } : undefined,
      updatedAt: now,
      hlc: `${now}:0:local`,
    });

    for (const fwd of draft.localForwards) {
      tunnels.push({
        id: `tun_${randomUuid()}`,
        vaultId,
        label: `${draft.label} :${fwd.localPort}`,
        hostId,
        direction: "local",
        bindAddress: fwd.bindAddress,
        localPort: fwd.localPort,
        targetHost: fwd.targetHost,
        targetPort: fwd.targetPort,
        autoStart: false,
        updatedAt: now,
        hlc: `${now}:0:local`,
      });
    }

    for (const fwd of draft.remoteForwards ?? []) {
      tunnels.push({
        id: `tun_${randomUuid()}`,
        vaultId,
        label: `${draft.label} -R :${fwd.localPort}`,
        hostId,
        direction: "remote",
        bindAddress: fwd.bindAddress,
        localPort: fwd.localPort,
        targetHost: fwd.targetHost,
        targetPort: fwd.targetPort,
        autoStart: false,
        updatedAt: now,
        hlc: `${now}:0:local`,
      });
    }

    for (const dyn of draft.dynamicForwards ?? []) {
      tunnels.push({
        id: `tun_${randomUuid()}`,
        vaultId,
        label: `${draft.label} SOCKS :${dyn.localPort}`,
        hostId,
        direction: "dynamic",
        bindAddress: dyn.bindAddress,
        localPort: dyn.localPort,
        targetHost: "127.0.0.1",
        targetPort: 0,
        autoStart: false,
        updatedAt: now,
        hlc: `${now}:0:local`,
      });
    }
  }

  return { hosts, tunnels };
}

function sanitizeSshToken(raw: string): string {
  const cleaned = raw
    .replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029#!*?"'=]/g, "")
    .trim()
    .replace(/\s+/g, "-");
  if (!cleaned || cleaned.startsWith("-")) return "";
  return cleaned;
}

function formatForwardHostPort(host: string, port: number): string | null {
  const safeHost = sanitizeSshToken(stripIpv6Brackets(host));
  if (!safeHost || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  const formattedHost = safeHost.includes(":") ? `[${safeHost}]` : safeHost;
  return `${formattedHost}:${port}`;
}

/**
 * Exports active SSH HostConfig entries into clean ~/.ssh/config text without exporting secrets.
 * Resolves full ancestor group inheritance, deduplicates colliding Host aliases, and emits optional tunnel forwards.
 */
export function exportHostsToOpenSshConfig(
  hosts: HostConfig[],
  groupsMap: Map<string, HostGroup> = new Map(),
  idsMap: Map<string, IdentityRecord> = new Map(),
  tunnels: PortForwardRule[] = []
): string {
  const active = hosts.filter((h) => !h.deleted && h.protocol === "ssh" && h.address.trim());
  const usedAliases = new Set<string>();
  const aliasById = new Map<string, string>();
  const sanitizedHostNameById = new Map<string, string>();

  for (const h of active) {
    const hostName = sanitizeSshToken(h.address);
    if (!hostName) continue;
    sanitizedHostNameById.set(h.id, hostName);
    const baseAlias = sanitizeSshToken(h.label) || hostName;
    let alias = baseAlias;
    let suffix = 2;
    while (usedAliases.has(alias.toLowerCase())) {
      alias = `${baseAlias}-${suffix}`;
      suffix += 1;
    }
    usedAliases.add(alias.toLowerCase());
    aliasById.set(h.id, alias);
  }

  const tunnelsByHost = new Map<string, PortForwardRule[]>();
  for (const t of tunnels) {
    if (t.deleted) continue;
    const list = tunnelsByHost.get(t.hostId) ?? [];
    list.push(t);
    tunnelsByHost.set(t.hostId, list);
  }

  const blocks: string[] = [];
  for (const h of active) {
    const hostName = sanitizedHostNameById.get(h.id);
    const alias = aliasById.get(h.id);
    if (!hostName || !alias) continue;

    const eff = resolveEffectiveHostConfig(h, groupsMap, idsMap, new Map());
    const hasExplicitUser = Boolean(
      h.username ||
        eff.inheritedFrom.username
    );
    const resolvedUser = hasExplicitUser ? sanitizeSshToken(eff.username) : "";
    const jumpAlias =
      eff.jumpHostId && eff.jumpHostId !== h.id ? aliasById.get(eff.jumpHostId) : undefined;

    const lines = [`Host ${alias}`, `  HostName ${hostName}`];
    if (resolvedUser) lines.push(`  User ${resolvedUser}`);
    if (h.port && h.port !== 22) lines.push(`  Port ${h.port}`);
    if (jumpAlias) lines.push(`  ProxyJump ${jumpAlias}`);
    if (h.agentForwarding) lines.push("  ForwardAgent yes");
    if (Number.isInteger(h.keepAliveSec) && h.keepAliveSec > 0 && h.keepAliveSec !== 15) {
      lines.push(`  ServerAliveInterval ${h.keepAliveSec}`);
    }
    for (const [envKey, envVal] of Object.entries(eff.envVars ?? {})) {
      if (!SSH_ENV_KEY_RE.test(envKey) || envVal.length > 4096 || SSH_ENV_CTRL_RE.test(envVal)) continue;
      if (/[\s"'\\]/.test(envVal)) {
        lines.push(`  SetEnv ${envKey}="${envVal.replace(/["\\]/g, "\\$&")}"`);
      } else {
        lines.push(`  SetEnv ${envKey}=${envVal}`);
      }
    }

    for (const tun of tunnelsByHost.get(h.id) ?? []) {
      const bindSpec = formatForwardHostPort(tun.bindAddress || "127.0.0.1", tun.localPort);
      if (!bindSpec) continue;
      if (tun.direction === "dynamic") {
        lines.push(`  DynamicForward ${bindSpec}`);
      } else {
        const targetSpec = formatForwardHostPort(tun.targetHost || "127.0.0.1", tun.targetPort);
        if (!targetSpec) continue;
        lines.push(`  ${tun.direction === "remote" ? "RemoteForward" : "LocalForward"} ${bindSpec} ${targetSpec}`);
      }
    }

    blocks.push(lines.join("\n"));
  }

  return blocks.join("\n\n") + (blocks.length > 0 ? "\n" : "");
}
