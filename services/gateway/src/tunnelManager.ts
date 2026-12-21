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

const MAX_CONNECTIONS_PER_TUNNEL = 128;
const TUNNEL_FORWARD_TIMEOUT_MS = 15_000;
const HALF_CLOSE_GRACE_MS = 3_000;

function attachSafeBridge(a: Duplex, b: Duplex, onClose: () => void): void {
  let closed = false;
  let aClosed = false;
  let bClosed = false;
  let halfCloseTimer: NodeJS.Timeout | undefined;
  const finish = () => {
    if (closed) return;
    closed = true;
    if (halfCloseTimer) {
      clearTimeout(halfCloseTimer);
      halfCloseTimer = undefined;
    }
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
  const armHalfCloseTimer = () => {
    if (halfCloseTimer || closed) return;
    halfCloseTimer = setTimeout(finish, HALF_CLOSE_GRACE_MS);
    halfCloseTimer.unref?.();
  };
  a.on("error", finish);
  b.on("error", finish);
  a.on("close", () => {
    aClosed = true;
    if (bClosed) finish();
    else {
      armHalfCloseTimer();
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
      armHalfCloseTimer();
      try {
        a.end();
      } catch {
        finish();
      }
    }
  });
  a.pipe(b).pipe(a);
}

import { isRestrictedBastionIp, stripHostZone } from "./netSecurity.js";
export { isRestrictedBastionIp };

async function assertSafeBastionRemoteTarget(targetHost: string): Promise<string> {
  const host = stripHostZone(targetHost || "127.0.0.1").toLowerCase();
  if (!host || host === "localhost" || host.endsWith(".localhost") || host === "metadata.google.internal" || host === "metadata.goog" || host === "metadata.azure.internal") {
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

      let clientClosed = false;
      client.on("error", (err) => {
        managed.status = "error";
        managed.error = err.message;
      });
      client.on("close", () => {
        clientClosed = true;
        teardownRuntime();
      });

      if (normalizedRule.direction === "local") {
        const server = net.createServer((socket) => {
          if (managed.activeConnections >= MAX_CONNECTIONS_PER_TUNNEL) {
            socket.destroy();
            return;
          }
          managed.sockets.add(socket);
          managed.activeConnections += 1;
          let decremented = false;
          let fwdSettled = false;
          const release = () => {
            clearTimeout(fwdTimer);
            managed.sockets.delete(socket);
            if (decremented) return;
            decremented = true;
            managed.activeConnections = Math.max(0, managed.activeConnections - 1);
          };
          const fwdTimer = setTimeout(() => {
            if (fwdSettled) return;
            fwdSettled = true;
            release();
            socket.destroy();
          }, TUNNEL_FORWARD_TIMEOUT_MS);
          fwdTimer.unref?.();
          socket.on("error", release);
          socket.once("close", release);

          try {
            client.forwardOut(
              socket.remoteAddress || "127.0.0.1",
              socket.remotePort || 0,
              normalizedRule.targetHost,
              normalizedRule.targetPort,
              (err, stream) => {
                clearTimeout(fwdTimer);
                if (fwdSettled) {
                  if (stream) {
                    try {
                      stream.destroy();
                    } catch {
                      // Ignore
                    }
                  }
                  return;
                }
                fwdSettled = true;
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
          } catch {
            clearTimeout(fwdTimer);
            fwdSettled = true;
            release();
            socket.destroy();
          }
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

        client.on("tcp connection", (_info, accept, reject) => {
          if (managed.activeConnections >= MAX_CONNECTIONS_PER_TUNNEL) {
            reject();
            return;
          }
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
          connectTimer.unref?.();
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
          if (managed.activeConnections >= MAX_CONNECTIONS_PER_TUNNEL) {
            socket.destroy();
            return;
          }
          managed.sockets.add(socket);
          managed.activeConnections += 1;
          let decremented = false;
          let fwdTimer: NodeJS.Timeout | undefined;
          const release = () => {
            if (fwdTimer) {
              clearTimeout(fwdTimer);
              fwdTimer = undefined;
            }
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
          handshakeTimer.unref?.();

          const abortSocket = () => {
            clearTimeout(handshakeTimer);
            socket.destroy();
            release();
          };

          const failSocks = (reply: Buffer) => {
            stage = "bridged";
            clearTimeout(handshakeTimer);
            socket.off("data", onData);
            if (!socket.destroyed) {
              socket.end(reply);
              socket.once("finish", () => {
                if (!socket.destroyed) socket.destroy();
              });
              const closeGuard = setTimeout(() => {
                if (!socket.destroyed) socket.destroy();
              }, 2000);
              closeGuard.unref?.();
              socket.once("close", () => clearTimeout(closeGuard));
            }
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
                failSocks(Buffer.from([0x05, 0xff]));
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
                failSocks(Buffer.from([0x05, 0x07, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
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
                failSocks(Buffer.from([0x05, 0x08, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
                return;
              }

              const destPort = buf.readUInt16BE(portOffset);
              if (destPort === 0) {
                failSocks(Buffer.from([0x05, 0x05, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
                return;
              }
              const pipelinedData = buf.subarray(portOffset + 2);
              buf = Buffer.alloc(0);
              stage = "bridged";
              clearTimeout(handshakeTimer);
              socket.off("data", onData);
              socket.pause();

              let fwdSettled = false;
              fwdTimer = setTimeout(() => {
                if (fwdSettled) return;
                fwdSettled = true;
                if (!socket.destroyed) {
                  socket.end(Buffer.from([0x05, 0x04, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
                }
                release();
              }, TUNNEL_FORWARD_TIMEOUT_MS);
              fwdTimer.unref?.();

              try {
                client.forwardOut("127.0.0.1", 0, destHost, destPort, (err, stream) => {
                  if (fwdTimer) {
                    clearTimeout(fwdTimer);
                    fwdTimer = undefined;
                  }
                  if (fwdSettled) {
                    if (stream) {
                      try {
                        stream.destroy();
                      } catch {
                        // Ignore
                      }
                    }
                    return;
                  }
                  fwdSettled = true;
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
                  try {
                    socket.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
                    if (pipelinedData.length > 0) {
                      managed.bytesTx += pipelinedData.length;
                      stream.write(pipelinedData);
                    }
                  } catch {
                    try {
                      stream.destroy();
                    } catch {
                      // Ignore
                    }
                    if (!socket.destroyed) socket.destroy();
                    release();
                    return;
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
              } catch {
                if (fwdTimer) {
                  clearTimeout(fwdTimer);
                  fwdTimer = undefined;
                }
                fwdSettled = true;
                if (!socket.destroyed) socket.destroy();
                release();
              }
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

      if (clientClosed) {
        if (managed.server) {
          try {
            managed.server.close();
          } catch {
            // Ignore
          }
          managed.server = undefined;
        }
        for (const sock of managed.sockets) {
          try {
            sock.destroy();
          } catch {
            // Ignore
          }
        }
        managed.sockets.clear();
        closeJumpList(jumpClients);
        throw new Error("SSH connection closed while starting tunnel");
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
      try {
        sock.destroy();
      } catch {
        // Ignore
      }
    }
    t.sockets.clear();
    if (t.server) {
      const srv = t.server;
      await new Promise<void>((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          clearTimeout(closeTimer);
          resolve();
        };
        const closeTimer = setTimeout(finish, 2000);
        closeTimer.unref?.();
        try {
          srv.close(finish);
        } catch {
          finish();
        }
      });
    }
    if (t.rule.direction === "remote") {
      try {
        t.client.unforwardIn(t.rule.bindAddress || "127.0.0.1", t.rule.localPort, () => {});
      } catch {
        // Ignore
      }
    }
    try {
      t.client.end();
    } catch {
      // Ignore
    }
    closeJumpList(t.jumpClients);
  }

  async stopAll(): Promise<void> {
    for (const id of Array.from(this.tunnels.keys())) {
      await this.stop(id);
    }
  }
}
