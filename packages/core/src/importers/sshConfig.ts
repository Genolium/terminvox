import { randomUuid } from "../crypto/e2ee.js";
import type { HostConfig, PortForwardRule } from "../models/vault.js";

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

function splitHostAndPort(token: string): { host: string; port?: number } {
  const bracketed = /^\[([^\]]+)\](?::(\d+))?$/.exec(token);
  if (bracketed) {
    const p = bracketed[2] ? Number.parseInt(bracketed[2], 10) : undefined;
    return {
      host: bracketed[1],
      port: p && p > 0 && p <= 65535 ? p : undefined,
    };
  }
  const colonIdx = token.lastIndexOf(":");
  if (colonIdx > 0 && token.indexOf(":") === colonIdx) {
    const p = Number.parseInt(token.slice(colonIdx + 1), 10);
    if (Number.isInteger(p) && p > 0 && p <= 65535) {
      return { host: token.slice(0, colonIdx), port: p };
    }
  }
  return { host: token };
}

/**
 * Parses standard OpenSSH ~/.ssh/config files into structured host drafts.
 */
export function parseOpenSshConfig(configText: string): ImportedHostDraft[] {
  const lines = configText.split(/\r?\n/);
  const drafts: ImportedHostDraft[] = [];
  let current: ImportedHostDraft | null = null;

  const flush = () => {
    if (current && current.label !== "*" && !current.label.includes("*")) {
      drafts.push({
        ...current,
        address: current.address || current.label,
      });
    }
    current = null;
  };

  for (const rawLine of lines) {
    const trimmed = stripUnquotedComment(rawLine);
    if (!trimmed) continue;

    const eqIdx = trimmed.indexOf("=");
    const spaceMatch = /^(\S+)\s+(.+)$/.exec(trimmed);
    let key = "";
    let value = "";
    if (eqIdx > 0 && (!spaceMatch || eqIdx < trimmed.indexOf(" "))) {
      key = trimmed.slice(0, eqIdx).trim().toLowerCase();
      value = trimmed.slice(eqIdx + 1).trim();
    } else if (spaceMatch) {
      key = spaceMatch[1].toLowerCase();
      value = spaceMatch[2].trim();
    } else {
      continue;
    }

    if (key === "host") {
      flush();
      const firstAlias = value.split(/\s+/)[0] ?? "";
      current = {
        label: firstAlias,
        address: "",
        port: 22,
        localForwards: [],
      };
      continue;
    }

    if (!current) continue;

    switch (key) {
      case "hostname":
        current.address = value;
        break;
      case "user":
        current.username = value;
        break;
      case "port": {
        const parsed = Number.parseInt(value, 10);
        if (Number.isInteger(parsed) && parsed > 0 && parsed <= 65535) {
          current.port = parsed;
        }
        break;
      }
      case "identityfile":
        current.identityFile = value.replace(/^["']|["']$/g, "");
        break;
      case "proxyjump":
        current.proxyJump = value;
        break;
      case "localforward": {
        // Format: [bind_address:]port host:hostport (supports [::1]:port)
        const parts = value.split(/\s+/);
        if (parts.length >= 2) {
          const leftParsed = splitHostAndPort(parts[0]);
          const rightParsed = splitHostAndPort(parts[1]);
          const localPort = leftParsed.port ?? (Number.parseInt(parts[0], 10) || 0);
          const bindAddress = leftParsed.port ? leftParsed.host : "127.0.0.1";
          const targetHost = rightParsed.host || "127.0.0.1";
          const targetPort = rightParsed.port ?? 0;
          if (localPort > 0 && localPort <= 65535 && targetPort > 0 && targetPort <= 65535) {
            current.localForwards.push({
              bindAddress,
              localPort,
              targetHost,
              targetPort,
            });
          }
        }
        break;
      }
    }
  }

  flush();
  return drafts;
}

/**
 * Parses exported PuTTY .reg session files into host drafts (decoding invalid % escapes safely).
 */
export function parsePuttyReg(regText: string): ImportedHostDraft[] {
  const sections = regText.split(/\r?\n\[/);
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
    const hostMatch = /"HostName"="([^"]+)"/.exec(body);
    const userMatch = /"UserName"="([^"]+)"/.exec(body);
    const portMatch = /"PortNumber"=dword:([0-9a-fA-F]+)/.exec(body);
    const address = hostMatch?.[1];
    if (!address) continue;

    drafts.push({
      label: rawName,
      address,
      port: portMatch ? Number.parseInt(portMatch[1], 16) : 22,
      username: userMatch?.[1] || undefined,
      localForwards: [],
    });
  }

  return drafts;
}

/**
 * Parses quick-connect strings including IPv4, domains, and bracketed IPv6 ([2001:db8::1]:2222).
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

  const tokens = input.split(/\s+/);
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
      const p = Number.parseInt(tokens[i + 1], 10);
      if (Number.isInteger(p) && p > 0 && p <= 65535) port = p;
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
    if (!tok.startsWith("-")) {
      targetToken = tok;
    }
    i += 1;
  }

  if (!targetToken) return null;

  const atIdx = targetToken.indexOf("@");
  let hostPart = targetToken;
  if (atIdx !== -1) {
    username = targetToken.slice(0, atIdx) || username;
    hostPart = targetToken.slice(atIdx + 1);
  }

  const parsedEndpoint = splitHostAndPort(hostPart);
  hostPart = parsedEndpoint.host;
  if (parsedEndpoint.port) port = parsedEndpoint.port;

  if (!hostPart || hostPart.includes(" ")) return null;
  const looksLikeHost =
    hostPart === "localhost" ||
    /^[a-zA-Z0-9.-]+\.[a-zA-Z0-9.-]+$/.test(hostPart) ||
    /^\d{1,3}(\.\d{1,3}){3}$/.test(hostPart) ||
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
    const hostId = `host_${randomUuid().slice(0, 8)}`;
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
      notes: draft.identityFile ? `Imported IdentityFile: ${draft.identityFile}` : "",
      username: draft.username,
      legacyKex: false,
      agentForwarding: false,
      keepAliveSec: 15,
      updatedAt: now,
      hlc: `${now}:0:local`,
    });

    for (const fwd of draft.localForwards) {
      tunnels.push({
        id: `tun_${randomUuid().slice(0, 8)}`,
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
