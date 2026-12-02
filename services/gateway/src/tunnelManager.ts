import net from "node:net";
import type { Client } from "ssh2";
import type { PortForwardRule } from "@terminvox/core";
import type { ActiveTunnelInfo, SshConnectRequest } from "@terminvox/transport";
import { connectSshClient } from "./sshManager.js";

interface ManagedTunnel {
  rule: PortForwardRule;
  client: Client;
  jumpClient?: Client;
  server?: net.Server;
  activeConnections: number;
  bytesRx: number;
  bytesTx: number;
  status: "active" | "error";
  error?: string;
}

export class TunnelManager {
  private tunnels = new Map<string, ManagedTunnel>();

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
    if (this.tunnels.has(rule.id)) {
      await this.stop(rule.id);
    }

    const { client, jumpClient } = await connectSshClient(host);
    const managed: ManagedTunnel = {
      rule,
      client,
      jumpClient,
      activeConnections: 0,
      bytesRx: 0,
      bytesTx: 0,
      status: "active",
    };

    if (rule.direction === "local") {
      const server = net.createServer((socket) => {
        managed.activeConnections += 1;
        client.forwardOut(
          socket.remoteAddress || "127.0.0.1",
          socket.remotePort || 0,
          rule.targetHost,
          rule.targetPort,
          (err, stream) => {
            if (err) {
              managed.activeConnections = Math.max(0, managed.activeConnections - 1);
              socket.destroy();
              return;
            }
            socket.on("data", (d) => {
              managed.bytesTx += d.length;
            });
            stream.on("data", (d: Buffer) => {
              managed.bytesRx += d.length;
            });
            socket.pipe(stream).pipe(socket);
            const done = () => {
              managed.activeConnections = Math.max(0, managed.activeConnections - 1);
            };
            socket.once("close", done);
          }
        );
      });

      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(rule.localPort, rule.bindAddress || "127.0.0.1", () => {
          server.off("error", reject);
          resolve();
        });
      });
      managed.server = server;
    } else if (rule.direction === "remote") {
      await new Promise<void>((resolve, reject) => {
        client.forwardIn(rule.bindAddress || "127.0.0.1", rule.localPort, (err) => {
          if (err) reject(err);
          else resolve();
        });
      });

      client.on("tcp connection", (_info, accept) => {
        const stream = accept();
        managed.activeConnections += 1;
        const localSock = net.connect(rule.targetPort, rule.targetHost || "127.0.0.1");
        stream.on("data", (d: Buffer) => {
          managed.bytesRx += d.length;
        });
        localSock.on("data", (d) => {
          managed.bytesTx += d.length;
        });
        stream.pipe(localSock).pipe(stream);
        localSock.once("close", () => {
          managed.activeConnections = Math.max(0, managed.activeConnections - 1);
        });
      });
    } else {
      // Dynamic SOCKS5 RFC 1928 proxy
      const server = net.createServer((socket) => {
        managed.activeConnections += 1;
        socket.once("data", (greeting) => {
          if (greeting[0] !== 0x05) {
            socket.destroy();
            return;
          }
          socket.write(Buffer.from([0x05, 0x00]));
          socket.once("data", (reqBuf) => {
            if (reqBuf.length < 7 || reqBuf[0] !== 0x05 || reqBuf[1] !== 0x01) {
              socket.end(Buffer.from([0x05, 0x07, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
              return;
            }
            const atyp = reqBuf[3];
            let destHost = "";
            let offset = 4;
            if (atyp === 0x01) {
              destHost = `${reqBuf[4]}.${reqBuf[5]}.${reqBuf[6]}.${reqBuf[7]}`;
              offset = 8;
            } else if (atyp === 0x03) {
              const len = reqBuf[4];
              destHost = reqBuf.subarray(5, 5 + len).toString("utf8");
              offset = 5 + len;
            } else {
              socket.end(Buffer.from([0x05, 0x08, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
              return;
            }
            const destPort = reqBuf.readUInt16BE(offset);

            client.forwardOut("127.0.0.1", 0, destHost, destPort, (err, stream) => {
              if (err) {
                socket.end(Buffer.from([0x05, 0x05, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
                return;
              }
              socket.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
              socket.on("data", (d) => {
                managed.bytesTx += d.length;
              });
              stream.on("data", (d: Buffer) => {
                managed.bytesRx += d.length;
              });
              socket.pipe(stream).pipe(socket);
            });
          });
        });
        socket.once("close", () => {
          managed.activeConnections = Math.max(0, managed.activeConnections - 1);
        });
      });

      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(rule.localPort, rule.bindAddress || "127.0.0.1", () => {
          server.off("error", reject);
          resolve();
        });
      });
      managed.server = server;
    }

    this.tunnels.set(rule.id, managed);
    return this.list().find((item) => item.ruleId === rule.id)!;
  }

  async stop(ruleId: string): Promise<void> {
    const t = this.tunnels.get(ruleId);
    if (!t) return;
    if (t.server) {
      await new Promise<void>((resolve) => t.server!.close(() => resolve()));
    }
    t.client.end();
    if (t.jumpClient) t.jumpClient.end();
    this.tunnels.delete(ruleId);
  }

  async stopAll(): Promise<void> {
    for (const id of Array.from(this.tunnels.keys())) {
      await this.stop(id);
    }
  }
}
