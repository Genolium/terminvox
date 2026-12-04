import dns from "node:dns/promises";
import net from "node:net";
import type { Duplex } from "node:stream";
import type { Client } from "ssh2";
import type { PortForwardRule } from "@terminvox/core";
import type { ActiveTunnelInfo, SshConnectRequest } from "@terminvox/transport";
import { connectSshClient } from "./sshManager.js";

interface ManagedTunnel {
  rule: PortForwardRule;
  client: Client;
  jumpClients: Client[];
  server?: net.Server;
  sockets: Set<net.Socket>;
  activeConnections: number;
  bytesRx: number;
  bytesTx: number;
  status: "active" | "error";
  error?: string;
}

function closeJumpList(clients: Client[]): void {
  for (let i = clients.length - 1; i >= 0; i--) {
    try {
      clients[i].end();
    } catch {
      // Ignore
    }
  }
}

function attachSafeBridge(a: Duplex, b: Duplex, onClose: () => void): void {
  let closed = false;
  let aClosed = false;
  let bClosed = false;
  const finish = () => {
    if (closed) return;
    closed = true;
    try {
      a.destroy();
    } catch {
      // Ignore
    }
    try {
      b.destroy();
    } catch {
      // Ignore
    }
    onClose();
  };
  a.on("error", finish);
  b.on("error", finish);
  a.on("close", () => {
    aClosed = true;
    if (bClosed) finish();
    else {
      try {
        b.end();
      } catch {
        finish();
      }
    }
  });
  b.on("close", () => {
    bClosed = true;
    if (aClosed) finish();
    else {
      try {
        a.end();
      } catch {
        finish();
      }
    }
  });
  a.pipe(b).pipe(a);
}

function expandIpv6(ip: string): number[] | null {
  const halves = ip.split("::");
  if (halves.length > 2) return null;
  const parsePart = (p: string) => (p ? p.split(":").map((g) => Number.parseInt(g, 16)) : []);
  const left = parsePart(halves[0]);
  const right = halves.length === 2 ? parsePart(halves[1]) : [];
  if (left.some((n) => !Number.isFinite(n)) || right.some((n) => !Number.isFinite(n))) return null;
  const missing = 8 - (left.length + right.length);
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

export function isRestrictedBastionIp(rawIp: string): boolean {
  let ip = rawIp.toLowerCase().replace(/^\[|\]$/g, "");
  const zoneIdx = ip.indexOf("%");
  if (zoneIdx !== -1) ip = ip.slice(0, zoneIdx);
  if (ip.startsWith("::ffff:")) {
    const rest = ip.slice(7);
    const hexPair = rest.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
    if (hexPair) {
      const hi = Number.parseInt(hexPair[1], 16);
      const lo = Number.parseInt(hexPair[2], 16);
      ip = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
    } else {
      ip = rest;
    }
  }
  const ipVer = net.isIP(ip);
  if (ipVer === 4) {
    const parts = ip.split(".").map((n) => Number.parseInt(n, 10));
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true; // 0.0.0.0/8, 10.0.0.0/8, 127.0.0.0/8
    if (a === 169 && b === 254) return true; // link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
    if (a === 192 && b === 168) return true; // RFC1918
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10 + Alibaba metadata
    if (a >= 224) return true; // multicast (224.0.0.0/4) + reserved (240.0.0.0/4)
    return false;
  }
  if (ipVer === 6) {
    const segs = expandIpv6(ip);
    if (!segs) return true;
    const isZeroPrefix = segs.slice(0, 7).every((s) => s === 0);
    if (isZeroPrefix && (segs[7] === 0 || segs[7] === 1)) return true; // :: and ::1 (any form)
    if ((segs[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((segs[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
    if (segs[0] === 0xff00 || (segs[0] & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    if (segs[0] === 0x0064 && segs[1] === 0xff9b) return true; // NAT64 64:ff9b:: & 64:ff9b:1::
    if (segs[0] === 0x2001 && segs[1] === 0x0db8) return true; // Documentation
    return false;
  }
  return false;
}

async function assertSafeBastionRemoteTarget(targetHost: string): Promise<string> {
  const host = (targetHost || "127.0.0.1").trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!host || host === "localhost" || host.endsWith(".localhost") || host === "metadata.google.internal" || host === "metadata.goog") {
    throw new Error("Reverse tunnel (-R) target host is forbidden in Bastion mode");
  }
  if (net.isIP(host)) {
    if (isRestrictedBastionIp(host)) {
      throw new Error("Reverse tunnel (-R) target IP is forbidden in Bastion mode");
    }
    return host;
  }
  const addrs = await dns.lookup(host, { all: true });
  if (addrs.length === 0) {
    throw new Error(`Unable to resolve reverse tunnel target host: ${host}`);
  }
  for (const entry of addrs) {
    if (isRestrictedBastionIp(entry.address)) {
      throw new Error("Reverse tunnel (-R) resolved to forbidden internal/metadata IP in Bastion mode");
    }
  }
  return addrs[0].address;
}

export class TunnelManager {
  private tunnels = new Map<string, ManagedTunnel>();
  private startingRules = new Set<string>();
  private bastionMode: boolean;

  constructor(options: { bastionMode?: boolean } = {}) {
    this.bastionMode = Boolean(options.bastionMode);
  }

  list(): ActiveTunnelInfo[] {
    return Array.from(this.tunnels.values()).map((t) => ({
      ruleId: t.rule.id,
      label: t.rule.label,
      direction: t.rule.direction,
      bindAddress: t.rule.bindAddress,
      localPort: t.rule.localPort,
      targetHost: t.rule.targetHost,
      targetPort: t.rule.targetPort,
      status: t.status,
      activeConnections: t.activeConnections,
      bytesRx: t.bytesRx,
      bytesTx: t.bytesTx,
      error: t.error,
    }));
  }

  async start(rule: PortForwardRule, host: SshConnectRequest["host"]): Promise<ActiveTunnelInfo> {
    if (!Number.isInteger(rule.localPort) || rule.localPort < 1 || rule.localPort > 65535) {
      throw new Error(`Некорректный локальный порт туннеля: ${rule.localPort}`);
    }
    if (rule.direction !== "local" && rule.direction !== "remote" && rule.direction !== "dynamic") {
      throw new Error(`Неподдерживаемое направление туннеля: ${String(rule.direction)}`);
    }
    if (
      !Number.isInteger(rule.targetPort) ||
      (rule.direction === "dynamic" ? rule.targetPort < 0 || rule.targetPort > 65535 : rule.targetPort < 1 || rule.targetPort > 65535)
    ) {
      throw new Error(`Некорректный целевой порт туннеля: ${rule.targetPort}`);
    }
    if (this.startingRules.has(rule.id)) {
      throw new Error("Туннель уже запускается, повторите через секунду");
    }
    this.startingRules.add(rule.id);

    try {
      if (this.tunnels.has(rule.id)) {
        await this.stop(rule.id);
      }

      const effectiveBindAddress = this.bastionMode ? "127.0.0.1" : rule.bindAddress || "127.0.0.1";
      const normalizedRule: PortForwardRule = { ...rule, bindAddress: effectiveBindAddress };

      let resolvedRemoteTarget: string | null = null;
      if (normalizedRule.direction === "remote" && this.bastionMode) {
        resolvedRemoteTarget = await assertSafeBastionRemoteTarget(normalizedRule.targetHost);
      }

      const { client, jumpClients } = await connectSshClient(host);
      const managed: ManagedTunnel = {
        rule: normalizedRule,
        client,
        jumpClients,
        sockets: new Set(),
        activeConnections: 0,
        bytesRx: 0,
        bytesTx: 0,
        status: "active",
      };

      const teardownRuntime = (errMsg?: string) => {
        if (this.tunnels.get(normalizedRule.id) !== managed) return;
        managed.status = "error";
        if (errMsg) managed.error = errMsg;
        else if (!managed.error) managed.error = "SSH connection closed";
        for (const sock of managed.sockets) {
          try {
            sock.destroy();
          } catch {
            // Ignore
          }
        }
        managed.sockets.clear();
        if (managed.server) {
          try {
            managed.server.close();
          } catch {
            // Ignore
          }
          managed.server = undefined;
        }
        closeJumpList(managed.jumpClients);
      };

      client.on("error", (err) => {
        managed.status = "error";
        managed.error = err.message;
      });
      client.on("close", () => {
        teardownRuntime();
      });

      if (normalizedRule.direction === "local") {
        const server = net.createServer((socket) => {
          managed.sockets.add(socket);
          managed.activeConnections += 1;
          let decremented = false;
          const release = () => {
            managed.sockets.delete(socket);
            if (decremented) return;
            decremented = true;
            managed.activeConnections = Math.max(0, managed.activeConnections - 1);
          };
          socket.on("error", release);

          client.forwardOut(
            socket.remoteAddress || "127.0.0.1",
            socket.remotePort || 0,
            normalizedRule.targetHost,
            normalizedRule.targetPort,
            (err, stream) => {
              if (err || socket.destroyed) {
                if (stream) {
                  try {
                    stream.destroy();
                  } catch {
                    // Ignore
                  }
                }
                release();
                socket.destroy();
                return;
              }
              socket.on("data", (d) => {
                managed.bytesTx += d.length;
              });
              stream.on("data", (d: Buffer) => {
                managed.bytesRx += d.length;
              });
              attachSafeBridge(socket, stream, release);
            }
          );
        });

        await new Promise<void>((resolve, reject) => {
          server.once("error", reject);
          server.listen(normalizedRule.localPort, effectiveBindAddress, () => {
            server.off("error", reject);
            resolve();
          });
        }).catch((err) => {
          client.end();
          closeJumpList(jumpClients);
          throw err;
        });
        server.on("error", (err) => {
          managed.status = "error";
          managed.error = err.message;
        });
        managed.server = server;
      } else if (normalizedRule.direction === "remote") {
        await new Promise<void>((resolve, reject) => {
          client.forwardIn(normalizedRule.bindAddress || "127.0.0.1", normalizedRule.localPort, (err) => {
            if (err) reject(err);
            else resolve();
          });
        }).catch((err) => {
          client.end();
          closeJumpList(jumpClients);
          throw err;
        });

        client.on("tcp connection", (_info, accept) => {
          const stream = accept();
          managed.activeConnections += 1;
          let decremented = false;
          const connectHost = resolvedRemoteTarget || normalizedRule.targetHost || "127.0.0.1";
          const localSock = net.connect(normalizedRule.targetPort, connectHost);
          managed.sockets.add(localSock);
          const connectTimer = setTimeout(() => {
            if (localSock.connecting) {
              localSock.destroy(new Error("Reverse tunnel local connect timeout"));
            }
          }, 10_000);
          localSock.once("connect", () => clearTimeout(connectTimer));
          localSock.once("close", () => clearTimeout(connectTimer));
          const release = () => {
            clearTimeout(connectTimer);
            managed.sockets.delete(localSock);
            if (decremented) return;
            decremented = true;
            managed.activeConnections = Math.max(0, managed.activeConnections - 1);
          };
          stream.on("data", (d: Buffer) => {
            managed.bytesRx += d.length;
          });
          localSock.on("data", (d) => {
            managed.bytesTx += d.length;
          });
          attachSafeBridge(localSock, stream, release);
        });
      } else {
        // Dynamic SOCKS5 RFC 1928 proxy with full bounds-checked packet assembly
        const server = net.createServer((socket) => {
          managed.sockets.add(socket);
          managed.activeConnections += 1;
          let decremented = false;
          const release = () => {
            managed.sockets.delete(socket);
            if (decremented) return;
            decremented = true;
            managed.activeConnections = Math.max(0, managed.activeConnections - 1);
          };

          let stage: "greeting" | "request" | "bridged" = "greeting";
          let buf = Buffer.alloc(0);

          const handshakeTimer = setTimeout(() => {
            if (stage !== "bridged") socket.destroy();
          }, 10_000);

          const abortSocket = () => {
            clearTimeout(handshakeTimer);
            socket.destroy();
            release();
          };

          socket.on("error", abortSocket);
          socket.once("close", () => {
            clearTimeout(handshakeTimer);
            release();
          });

          const onData = (chunk: Buffer) => {
            if (stage === "bridged") return;
            buf = Buffer.concat([buf, chunk]);
            if (buf.length > 4096) {
              abortSocket();
              return;
            }

            if (stage === "greeting") {
              if (buf.length < 2) return;
              if (buf[0] !== 0x05) {
                abortSocket();
                return;
              }
              const nMethods = buf[1];
              if (buf.length < 2 + nMethods) return;
              const methods = buf.subarray(2, 2 + nMethods);
              if (!methods.includes(0x00)) {
                socket.end(Buffer.from([0x05, 0xff]));
                return;
              }
              buf = buf.subarray(2 + nMethods);
              stage = "request";
              socket.write(Buffer.from([0x05, 0x00]));
              if (buf.length === 0) return;
            }

            if (stage === "request") {
              if (buf.length < 4) return;
              if (buf[0] !== 0x05 || buf[1] !== 0x01) {
                socket.end(Buffer.from([0x05, 0x07, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
                return;
              }

              const atyp = buf[3];
              let destHost = "";
              let portOffset = 0;

              if (atyp === 0x01) {
                if (buf.length < 10) return;
                destHost = `${buf[4]}.${buf[5]}.${buf[6]}.${buf[7]}`;
                portOffset = 8;
              } else if (atyp === 0x03) {
                if (buf.length < 5) return;
                const len = buf[4];
                if (len === 0 || buf.length < 7 + len) return;
                destHost = buf.subarray(5, 5 + len).toString("utf8");
                portOffset = 5 + len;
              } else if (atyp === 0x04) {
                if (buf.length < 22) return;
                const parts: string[] = [];
                for (let p = 4; p < 20; p += 2) {
                  parts.push(buf.readUInt16BE(p).toString(16));
                }
                destHost = parts.join(":");
                portOffset = 20;
              } else {
                socket.end(Buffer.from([0x05, 0x08, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
                return;
              }

              const destPort = buf.readUInt16BE(portOffset);
              const pipelinedData = buf.subarray(portOffset + 2);
              buf = Buffer.alloc(0);
              stage = "bridged";
              clearTimeout(handshakeTimer);
              socket.off("data", onData);
              socket.pause();

              client.forwardOut("127.0.0.1", 0, destHost, destPort, (err, stream) => {
                if (err || socket.destroyed) {
                  if (stream) {
                    try {
                      stream.destroy();
                    } catch {
                      // Ignore
                    }
                  }
                  if (!socket.destroyed) {
                    socket.end(Buffer.from([0x05, 0x05, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
                  }
                  release();
                  return;
                }
                socket.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
                if (pipelinedData.length > 0) {
                  managed.bytesTx += pipelinedData.length;
                  stream.write(pipelinedData);
                }
                socket.on("data", (d) => {
                  managed.bytesTx += d.length;
                });
                stream.on("data", (d: Buffer) => {
                  managed.bytesRx += d.length;
                });
                attachSafeBridge(socket, stream, release);
                socket.resume();
              });
            }
          };

          socket.on("data", onData);
        });

        await new Promise<void>((resolve, reject) => {
          server.once("error", reject);
          server.listen(normalizedRule.localPort, effectiveBindAddress, () => {
            server.off("error", reject);
            resolve();
          });
        }).catch((err) => {
          client.end();
          closeJumpList(jumpClients);
          throw err;
        });
        server.on("error", (err) => {
          managed.status = "error";
          managed.error = err.message;
        });
        managed.server = server;
      }

      this.tunnels.set(normalizedRule.id, managed);
      return this.list().find((item) => item.ruleId === normalizedRule.id)!;
    } finally {
      this.startingRules.delete(rule.id);
    }
  }

  async stop(ruleId: string): Promise<void> {
    const t = this.tunnels.get(ruleId);
    if (!t) return;
    // Remove first so concurrent stop() calls are idempotent
    this.tunnels.delete(ruleId);
    for (const sock of t.sockets) {
      sock.destroy();
    }
    t.sockets.clear();
    if (t.server) {
      await new Promise<void>((resolve) => t.server!.close(() => resolve()));
    }
    if (t.rule.direction === "remote") {
      try {
        t.client.unforwardIn(t.rule.bindAddress || "127.0.0.1", t.rule.localPort, () => {});
      } catch {
        // Ignore
      }
    }
    t.client.end();
    closeJumpList(t.jumpClients);
  }

  async stopAll(): Promise<void> {
    for (const id of Array.from(this.tunnels.keys())) {
      await this.stop(id);
    }
  }
}
