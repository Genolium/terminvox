import {
  resolveEffectiveHostConfig,
  type HostConfig,
  type HostGroup,
  type IdentityRecord,
  type PortForwardRule,
  type SshKeyRecord,
} from "@terminvox/core";

function formatSshHostToken(host: string): string {
  const clean = host.trim();
  if (clean.includes(":") && !clean.startsWith("[")) {
    return `[${clean}]`;
  }
  return clean;
}

function formatJumpSpec(username: string, address: string, port: number): string {
  const userPart = username ? `${username}@` : "";
  const hostPart = formatSshHostToken(address);
  const portPart = port !== 22 ? `:${port}` : "";
  return `${userPart}${hostPart}${portPart}`;
}

/**
 * Builds an equivalent OpenSSH CLI command including up to 3 `-J` bastion jump hops.
 */
export function buildSshCliCommand(
  host: HostConfig,
  eff: { username: string; jumpHostId?: string },
  hostsById: ReadonlyMap<string, HostConfig>,
  groupsMap: ReadonlyMap<string, HostGroup>,
  idsMap: ReadonlyMap<string, IdentityRecord>,
  keysMap: ReadonlyMap<string, SshKeyRecord>,
  defaultThemeId: string
): string {
  const hops: string[] = [];
  const visited = new Set<string>([host.id]);
  let curJumpId = eff.jumpHostId;
  while (curJumpId && hops.length < 3 && !visited.has(curJumpId)) {
    const jHost = hostsById.get(curJumpId);
    if (!jHost || jHost.deleted) break;
    visited.add(curJumpId);
    const jEff = resolveEffectiveHostConfig(jHost, groupsMap, idsMap, keysMap, defaultThemeId);
    hops.push(formatJumpSpec(jEff.username, jHost.address, jHost.port));
    curJumpId = jEff.jumpHostId;
  }
  hops.reverse();

  const parts = ["ssh"];
  if (hops.length > 0) {
    parts.push("-J", hops.join(","));
  }
  if (host.port !== 22) {
    parts.push("-p", String(host.port));
  }
  const userPart = eff.username ? `${eff.username}@` : "";
  parts.push(`${userPart}${formatSshHostToken(host.address)}`);
  return parts.join(" ");
}

/**
 * Builds an equivalent OpenSSH CLI port-forwarding command (`-L`, `-R`, or `-D`).
 */
export function buildTunnelCliCommand(rule: PortForwardRule, host: HostConfig, username: string): string {
  const parts = ["ssh", "-N"];
  if (host.port !== 22) {
    parts.push("-p", String(host.port));
  }
  const bindHost = formatSshHostToken(rule.bindAddress || "127.0.0.1");
  const targetHost = formatSshHostToken(rule.targetHost || "127.0.0.1");
  if (rule.direction === "local") {
    parts.push("-L", `${bindHost}:${rule.localPort}:${targetHost}:${rule.targetPort}`);
  } else if (rule.direction === "remote") {
    parts.push("-R", `${bindHost}:${rule.localPort}:${targetHost}:${rule.targetPort}`);
  } else {
    parts.push("-D", `${bindHost}:${rule.localPort}`);
  }
  const userPart = username ? `${username}@` : "";
  parts.push(`${userPart}${formatSshHostToken(host.address)}`);
  return parts.join(" ");
}
