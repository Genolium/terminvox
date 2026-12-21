import dns from "node:dns/promises";
import net from "node:net";
import type { HostProbeResult, HostProbeTarget, SshConnectRequest } from "@terminvox/transport";
import { HttpError } from "./httpUtils.js";
import { classifyIpOrHost, isLoopbackOrMetadata, stripHostZone } from "./netSecurity.js";

export type PinnableSshHost = SshConnectRequest["host"] & { connectAddress?: string };

export function stripClientConnectAddress(node: SshConnectRequest["host"]): PinnableSshHost {
  const copy = { ...(node as Record<string, unknown>) } as Record<string, unknown>;
  delete copy.connectAddress;
  if (copy.jumpHost && typeof copy.jumpHost === "object") {
    copy.jumpHost = stripClientConnectAddress(copy.jumpHost as SshConnectRequest["host"]);
  }
  return copy as PinnableSshHost;
}

export async function assertAllowedSshTarget(
  rawHost: SshConnectRequest["host"],
  disableHostLocal: boolean
): Promise<PinnableSshHost> {
  const sanitized = stripClientConnectAddress(rawHost);
  if (!disableHostLocal) return sanitized;

  // Walk to outermost hop without mutating input object so we can pin its validated IP
  const chain: PinnableSshHost[] = [sanitized];
  let cur: PinnableSshHost = sanitized;
  let depth = 0;
  while (cur.jumpHost && depth < 4) {
    const next = cur.jumpHost as PinnableSshHost;
    chain.push(next);
    cur = next;
    depth += 1;
  }

  const checkAndResolve = async (rawAddr: string): Promise<string | undefined> => {
    const clean = stripHostZone(rawAddr);
    if (!clean) return undefined;
    if (isLoopbackOrMetadata(clean)) {
      throw new HttpError(403, "Подключение к loopback и metadata-адресам шлюза отключено в облачном Bastion-режиме");
    }
    if (net.isIP(clean)) {
      return clean;
    }
    let resolved;
    try {
      resolved = await dns.lookup(clean, { all: true });
    } catch {
      throw new HttpError(403, "Не удалось безопасно разрешить DNS-имя целевого SSH-хоста в Bastion-режиме");
    }
    if (!resolved || resolved.length === 0) {
      throw new HttpError(403, "Целевой SSH-адрес не вернул IP-записи в Bastion-режиме");
    }
    for (const entry of resolved) {
      if (isLoopbackOrMetadata(entry.address)) {
        throw new HttpError(403, "Целевой SSH-адрес разрешается в запрещённый loopback или metadata IP");
      }
    }
    return resolved[0].address;
  };

  const pinnedOuter = await checkAndResolve(cur.address);
  if (pinnedOuter) {
    cur.connectAddress = pinnedOuter;
  }
  if (sanitized.proxy?.host && !sanitized.jumpHost) {
    await checkAndResolve(sanitized.proxy.host);
  }
  return sanitized;
}

export async function probeSingleHost(
  target: HostProbeTarget,
  timeoutMs: number,
  disableHostLocal: boolean
): Promise<HostProbeResult> {
  const id = typeof target?.id === "string" ? target.id : "";
  const address = typeof target?.address === "string" ? target.address.trim() : "";
  const port = Number(target?.port);
  if (!id || !address || !Number.isInteger(port) || port < 1 || port > 65535) {
    return { id, reachable: false, error: "Invalid host/port" };
  }

  const hostClass = classifyIpOrHost(address);
  if (hostClass === "metadata") {
    return { id, reachable: false, error: "Forbidden metadata/link-local target" };
  }
  if (disableHostLocal && hostClass === "loopback") {
    return { id, reachable: false, error: "Loopback probe disabled on bastion" };
  }

  let connectHost = stripHostZone(address);
  if (!net.isIP(connectHost)) {
    try {
      const addrs = await dns.lookup(connectHost, { all: true });
      for (const a of addrs) {
        const cls = classifyIpOrHost(a.address);
        if (cls === "metadata") {
          return { id, reachable: false, error: "Resolved to forbidden metadata IP" };
        }
        if (disableHostLocal && cls === "loopback") {
          return { id, reachable: false, error: "Resolved to loopback in bastion mode" };
        }
      }
      if (addrs[0]?.address) connectHost = addrs[0].address;
    } catch (err) {
      return { id, reachable: false, error: err instanceof Error ? err.message : "DNS resolution failed" };
    }
  }

  return await new Promise<HostProbeResult>((resolve) => {
    const started = performance.now();
    let settled = false;
    let banner = "";
    const socket = net.createConnection({ host: connectHost, port });
    socket.setTimeout(timeoutMs);

    const finish = (res: HostProbeResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(bannerWaitTimer);
      try {
        socket.destroy();
      } catch {
        // Ignore
      }
      resolve(res);
    };

    let bannerWaitTimer: ReturnType<typeof setTimeout> | undefined;
    let connectRttMs = 0;

    socket.once("connect", () => {
      connectRttMs = Math.max(1, Math.round(performance.now() - started));
      // Briefly wait up to 250ms for optional SSH-2.0 banner without failing TCP reachability
      bannerWaitTimer = setTimeout(() => {
        finish({ id, reachable: true, rttMs: connectRttMs });
      }, 250);
    });

    socket.on("data", (chunk: Buffer) => {
      banner += chunk.toString("utf8");
      const lineBreak = banner.indexOf("\n");
      if (lineBreak !== -1 || banner.length >= 160) {
        const cleanBanner = banner
          .slice(0, lineBreak === -1 ? 160 : lineBreak)
          .replace(/[\x00-\x1f\x7f]/g, "")
          .trim();
        finish({
          id,
          reachable: true,
          rttMs: connectRttMs || Math.max(1, Math.round(performance.now() - started)),
          banner: cleanBanner || undefined,
        });
      }
    });

    socket.once("timeout", () => {
      if (connectRttMs > 0) {
        finish({ id, reachable: true, rttMs: connectRttMs });
      } else {
        finish({ id, reachable: false, error: "Connection timed out" });
      }
    });

    socket.once("error", (err) => {
      if (connectRttMs > 0) {
        finish({ id, reachable: true, rttMs: connectRttMs });
      } else {
        finish({ id, reachable: false, error: err.message });
      }
    });
  });
}
