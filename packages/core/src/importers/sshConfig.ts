import { randomUuid } from "../crypto/e2ee.js";
import type { HostConfig, HostGroup, IdentityRecord, PortForwardRule } from "../models/vault.js";

export interface ImportedHostDraft {
  label: string;
  address: string;
  port: number;
  username?: string;
  identityFile?: string;
  proxyJump?: string;
  localForwards: Array<{
    bindAddress: string;
    localPort: number;
    targetHost: string;
    targetPort: number;
  }>;
}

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
    if ((ch === '"' || ch === "'") && line[i - 1] !== "\\") {
      quote = quote === ch ? null : quote === null ? ch : quote;
    } else if (ch === "#" && quote === null) {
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
  if (!/^\d{1,5}$/.test(raw.trim())) return undefined;
  const p = Number(raw.trim());
  return p >= 1 && p <= 65535 ? p : undefined;
}

function splitHostAndPort(token: string): { host: string; port?: number } {
  const bracketed = /^\[([^\]]+)\](?::(\d+))?$/.exec(token);
  if (bracketed) {
    const p = bracketed[2] ? parseStrictPort(bracketed[2]) : undefined;
    return { host: bracketed[1], port: p };
  }
  const colonIdx = token.lastIndexOf(":");
  if (colonIdx > 0 && token.indexOf(":") === colonIdx) {
    const p = parseStrictPort(token.slice(colonIdx + 1));
    if (p !== undefined) {
      return { host: token.slice(0, colonIdx), port: p };
    }
  }
  return { host: token };
}

function splitShellTokens(input: string): string[] {
  const tokens: string[] = [];
  let cur = "";
  let quote: '"' | "'" | null = null;
  let inToken = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quote) {
      if (ch === "\\" && quote === '"' && i + 1 < input.length) {
        cur += input[++i];
      } else if (ch === quote) {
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

/**
 * Parses standard OpenSSH ~/.ssh/config files into structured host drafts
 * (first-match-wins, Match isolation, Host * fallback, multi-alias support).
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
    localForwards: ImportedHostDraft["localForwards"];
  }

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
      const aliases = splitShellTokens(rawVal);
      current = {
        aliases,
        isMatch: false,
        seenKeys: new Set(),
        localForwards: [],
      };
      stanzas.push(current);
      continue;
    }

    if (key === "match") {
      current = {
        aliases: [],
        isMatch: true,
        seenKeys: new Set(),
        localForwards: [],
      };
      stanzas.push(current);
      continue;
    }

    if (!current || current.isMatch) continue;

    if (key === "localforward") {
      const parts = splitShellTokens(rawVal);
      if (parts.length >= 2) {
        const leftParsed = splitHostAndPort(parts[0]);
        const rightParsed = splitHostAndPort(parts[1]);
        const localPort = leftParsed.port ?? parseStrictPort(parts[0]) ?? 0;
        const bindAddress = leftParsed.port ? stripIpv6Brackets(leftParsed.host) : "127.0.0.1";
        const targetHost = stripIpv6Brackets(rightParsed.host || "127.0.0.1");
        const targetPort = rightParsed.port ?? 0;
        if (localPort > 0 && localPort <= 65535 && targetPort > 0 && targetPort <= 65535) {
          current.localForwards.push({ bindAddress, localPort, targetHost, targetPort });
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
      case "proxyjump":
        current.proxyJump = stripSurroundingQuotes(rawVal);
        current.seenKeys.add(key);
        break;
    }
  }

  // Extract global Host * defaults
  let defaultUser: string | undefined;
  let defaultPort: number | undefined;
  let defaultIdentityFile: string | undefined;
  let defaultProxyJump: string | undefined;
  for (const s of stanzas) {
    if (!s.isMatch && s.aliases.includes("*")) {
      if (!defaultUser && s.username) defaultUser = s.username;
      if (!defaultPort && s.port) defaultPort = s.port;
      if (!defaultIdentityFile && s.identityFile) defaultIdentityFile = s.identityFile;
      if (!defaultProxyJump && s.proxyJump) defaultProxyJump = s.proxyJump;
    }
  }

  interface TrackedAliasDraft {
    draft: ImportedHostDraft;
    hasAddress: boolean;
    hasPort: boolean;
    hasUser: boolean;
    hasIdentityFile: boolean;
    hasProxyJump: boolean;
  }

  const byAlias = new Map<string, TrackedAliasDraft>();
  for (const s of stanzas) {
    if (s.isMatch) continue;
    for (const alias of s.aliases) {
      if (!alias || /[*?!]/.test(alias)) continue;
      const existing = byAlias.get(alias);
      if (existing) {
        if (!existing.hasAddress && s.address) {
          existing.draft.address = s.address;
          existing.hasAddress = true;
        }
        if (!existing.hasUser && s.username) {
          existing.draft.username = s.username;
          existing.hasUser = true;
        }
        if (!existing.hasPort && s.port !== undefined) {
          existing.draft.port = s.port;
          existing.hasPort = true;
        }
        if (!existing.hasIdentityFile && s.identityFile) {
          existing.draft.identityFile = s.identityFile;
          existing.hasIdentityFile = true;
        }
        if (!existing.hasProxyJump && s.proxyJump) {
          existing.draft.proxyJump = s.proxyJump;
          existing.hasProxyJump = true;
        }
        existing.draft.localForwards.push(...s.localForwards);
      } else {
        byAlias.set(alias, {
          hasAddress: Boolean(s.address),
          hasPort: s.port !== undefined,
          hasUser: Boolean(s.username),
          hasIdentityFile: Boolean(s.identityFile),
          hasProxyJump: Boolean(s.proxyJump),
          draft: {
            label: alias,
            address: s.address || alias,
            port: s.port ?? defaultPort ?? 22,
            username: s.username ?? defaultUser,
            identityFile: s.identityFile ?? defaultIdentityFile,
            proxyJump: s.proxyJump ?? defaultProxyJump,
            localForwards: [...s.localForwards],
          },
        });
      }
    }
  }

  return Array.from(byAlias.values()).map((entry) => entry.draft);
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

  for (const sec of sections) {
    const headerEnd = sec.indexOf("]");
    if (headerEnd === -1) continue;
    const header = sec.slice(0, headerEnd);
    const marker = "\\Sessions\\";
    const idx = header.indexOf(marker);
    if (idx === -1) continue;
    const rawSegment = header.slice(idx + marker.length);
    if (!rawSegment || rawSegment === "Default%20Settings") continue;
    const rawName = safeDecodeUriComponent(rawSegment);
    if (!rawName || rawName === "Default Settings") continue;

    const body = sec.slice(headerEnd + 1);
    const protoMatch = /"Protocol"="((?:[^"\\]|\\.)*)"/.exec(body);
    const proto = protoMatch ? unescapeRegString(protoMatch[1]).toLowerCase() : "ssh";
    if (proto && proto !== "ssh") continue;

    const hostMatch = /"HostName"="((?:[^"\\]|\\.)*)"/.exec(body);
    const userMatch = /"UserName"="((?:[^"\\]|\\.)*)"/.exec(body);
    const portMatch = /"PortNumber"=dword:([0-9a-fA-F]+)/.exec(body);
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

function isValidIpv4(host: string): boolean {
  const parts = host.split(".");
  if (parts.length !== 4) return false;
  return parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255);
}

/**
 * Parses quick-connect strings including IPv4, domains, quoted flags, and bracketed IPv6 ([2001:db8::1]:2222).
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
    if (!parsedUriHost.host || /\s/.test(parsedUriHost.host)) return null;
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
    if (tok === "-p" && tokens[i + 1]) {
      const p = parseStrictPort(tokens[i + 1]);
      if (p !== undefined) port = p;
      i += 2;
      continue;
    }
    if (tok === "-i" && tokens[i + 1]) {
      identityFile = tokens[i + 1];
      i += 2;
      continue;
    }
    if (tok === "-l" && tokens[i + 1]) {
      username = tokens[i + 1];
      i += 2;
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
  hostPart = parsedEndpoint.host;
  if (parsedEndpoint.port) port = parsedEndpoint.port;

  if (!hostPart || /\s/.test(hostPart)) return null;
  const looksLikeHost =
    hostPart === "localhost" ||
    isValidIpv4(hostPart) ||
    /^[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/.test(hostPart) ||
    hostPart.includes(":");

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

  for (const draft of drafts) {
    const hostId = `host_${randomUuid()}`;
    const noteParts: string[] = [];
    if (draft.identityFile) noteParts.push(`Imported IdentityFile: ${draft.identityFile}`);
    if (draft.proxyJump) noteParts.push(`ProxyJump: ${draft.proxyJump}`);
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
      legacyKex: false,
      agentForwarding: false,
      keepAliveSec: 15,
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

/**
 * Exports active SSH HostConfig entries into clean ~/.ssh/config text without exporting secrets.
 */
export function exportHostsToOpenSshConfig(
  hosts: HostConfig[],
  groupsMap: Map<string, HostGroup> = new Map(),
  idsMap: Map<string, IdentityRecord> = new Map()
): string {
  const active = hosts.filter((h) => !h.deleted && h.protocol === "ssh" && h.address.trim());
  const byId = new Map(active.map((h) => [h.id, h]));
  const blocks: string[] = [];

  for (const h of active) {
    const hostName = sanitizeSshToken(h.address);
    if (!hostName) continue;
    const rawAlias = sanitizeSshToken(h.label) || hostName;

    const grp = h.groupId ? groupsMap.get(h.groupId) : undefined;
    const ident = h.identityId ? idsMap.get(h.identityId) : undefined;
    const resolvedUser = sanitizeSshToken(h.username || (!ident?.deleted ? ident?.username : "") || (!grp?.deleted ? grp?.username : "") || "");
    const resolvedJumpId = h.jumpHostId || (!grp?.deleted ? grp?.jumpHostId : undefined);
    const jumpHost = resolvedJumpId && resolvedJumpId !== h.id ? byId.get(resolvedJumpId) : undefined;

    const lines = [`Host ${rawAlias}`, `  HostName ${hostName}`];
    if (resolvedUser) lines.push(`  User ${resolvedUser}`);
    if (h.port && h.port !== 22) lines.push(`  Port ${h.port}`);
    if (jumpHost) {
      const jumpHostName = sanitizeSshToken(jumpHost.address);
      const jumpAlias = sanitizeSshToken(jumpHost.label) || jumpHostName;
      if (jumpAlias) lines.push(`  ProxyJump ${jumpAlias}`);
    }
    if (h.agentForwarding) {
      lines.push("  ForwardAgent yes");
    }
    blocks.push(lines.join("\n"));
  }

  return blocks.join("\n\n") + (blocks.length > 0 ? "\n" : "");
}
