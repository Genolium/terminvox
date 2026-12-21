import crypto from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import ssh2Pkg from "ssh2";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  buildTeamEnvelopeDigest,
  decryptPayload,
  encryptPayload,
  generateTeamKeypair,
  generateVaultKey,
  signEnvelopeDigest,
  TeamVaultContentSchema,
  unwrapVaultKeyForMember,
  wrapVaultKeyForMember,
} from "@terminvox/core";
import { WsBridgeTransport } from "@terminvox/transport";
import { generateOpenSshKeypair } from "../keygen.js";
import { createCrLfNormalizer } from "../localShellManager.js";
import { classifyIpOrHost, isLoopbackOrMetadata, isRestrictedBastionIp } from "../netSecurity.js";
import { createGatewayServer } from "../server.js";
import { SyncStore } from "../syncStore.js";
import { APP_VERSION } from "../version.js";

const { Server: SshServer, utils: sshUtils } = ssh2Pkg;

describe("@terminvox/gateway end-to-end SSH/SFTP/Tunnel/Sync integration", () => {
  let tmpDataDir: string;
  let gateway: Awaited<ReturnType<typeof createGatewayServer>>;
  let gatewayPort: number;
  let sshServer: InstanceType<typeof SshServer>;
  let sshPort: number;
  let echoServer: net.Server;
  let echoPort: number;
  let clientKeys: ReturnType<typeof generateOpenSshKeypair>;
  let serverHostFp: string;

  const virtualFiles = new Map<string, { content: Buffer; mode: number }>([
    ["/hello.txt", { content: Buffer.from("terminvox-initial-file"), mode: 0o100644 }],
  ]);
  const virtualDirs = new Set<string>(["/"]);
  const virtualSymlinks = new Map<string, { targetMode: number }>();
  const sftpDeleteOps: Array<{ op: "REMOVE" | "RMDIR"; path: string }> = [];

  beforeAll(async () => {
    tmpDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "terminvox-gw-test-"));

    // 1. Real TCP echo target behind SSH server for -L port forwarding test
    echoServer = net.createServer((sock) => {
      sock.on("data", (d) => sock.write(Buffer.concat([Buffer.from("ECHO:"), d])));
    });
    await new Promise<void>((resolve) => echoServer.listen(0, "127.0.0.1", resolve));
    echoPort = (echoServer.address() as net.AddressInfo).port;

    // 2. Real Ed25519 host key & client keypair
    const hostKeyPair = crypto.generateKeyPairSync("ed25519", {
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
      publicKeyEncoding: { type: "spki", format: "pem" },
    });
    const hostOpenSsh = generateOpenSshKeypair("ed25519", "server-host");
    clientKeys = generateOpenSshKeypair("ed25519", "test-client");
    // Use hostOpenSsh's private key for ssh2.Server and match its exact fingerprint!
    serverHostFp = hostOpenSsh.fingerprintSha256;
    const parsedHostKey = sshUtils.parseKey(hostOpenSsh.privateKeyPem);
    if (parsedHostKey instanceof Error) throw parsedHostKey;
    void hostKeyPair;

    // 3. Real in-memory ssh2.Server (auth, pty, shell, exec, sftp, direct-tcpip)
    sshServer = new SshServer({ hostKeys: [hostOpenSsh.privateKeyPem] }, (client) => {
      client.on("error", () => {
        // Expected during MitM rejection test when client aborts KEX
      });

      client.on("authentication", (ctx) => {
        if (ctx.method === "publickey" || ctx.method === "password") {
          ctx.accept();
        } else {
          ctx.reject(["publickey", "password"]);
        }
      });

      client.on("ready", () => {
        client.on("session", (accept) => {
          const session = accept();
          session.on("pty", (acceptPty) => acceptPty());
          session.on("shell", (acceptShell) => {
            const stream = acceptShell();
            stream.write("welcome-to-terminvox-ssh\r\n");
            stream.on("data", (chunk: Buffer) => {
              stream.write(chunk);
            });
          });
          session.on("exec", (acceptExec, _reject, info) => {
            const stream = acceptExec();
            if (info.command.includes("===CPU===")) {
              stream.write(
                [
                  "===CPU===",
                  "42.5",
                  "===MEM===",
                  "512 2048",
                  "===DISK===",
                  "68% /",
                  "===LOAD===",
                  "0.42 0.31 0.25",
                  "===UPTIME===",
                  "up 3 days, 2 hours",
                  "===DOCKER===",
                  "nginx|Up 3 days|nginx:alpine",
                ].join("\n") + "\n"
              );
            } else {
              stream.write(`EXEC_OK:${info.command}`);
            }
            stream.exit(0);
            stream.end();
          });

          session.on("sftp", (acceptSftp) => {
            const sftp = acceptSftp();
            const openHandles = new Map<number, { path: string; chunks: Buffer[]; isWrite: boolean; sent?: boolean }>();
            let nextHandle = 1;
            const normRemote = (p: string) => (p === "." ? "/" : path.posix.normalize(p.startsWith("/") ? p : `/${p}`));

            sftp.on("REALPATH", (reqid, reqPath) => {
              sftp.name(reqid, [{ filename: normRemote(reqPath), longname: normRemote(reqPath), attrs: { mode: 0o040755, uid: 0, gid: 0, size: 0, atime: 0, mtime: 0 } }]);
            });

            sftp.on("STAT", (reqid, rawPath) => {
              const reqPath = normRemote(rawPath);
              const link = virtualSymlinks.get(reqPath);
              if (link) {
                return sftp.attrs(reqid, {
                  mode: link.targetMode,
                  uid: 0,
                  gid: 0,
                  size: 0,
                  atime: Math.floor(Date.now() / 1000),
                  mtime: Math.floor(Date.now() / 1000),
                });
              }
              if (virtualDirs.has(reqPath)) {
                return sftp.attrs(reqid, {
                  mode: 0o040755,
                  uid: 0,
                  gid: 0,
                  size: 0,
                  atime: Math.floor(Date.now() / 1000),
                  mtime: Math.floor(Date.now() / 1000),
                });
              }
              const file = virtualFiles.get(reqPath);
              if (!file) return sftp.status(reqid, 2);
              sftp.attrs(reqid, {
                mode: file.mode,
                uid: 0,
                gid: 0,
                size: file.content.length,
                atime: Math.floor(Date.now() / 1000),
                mtime: Math.floor(Date.now() / 1000),
              });
            });

            sftp.on("LSTAT", (reqid, rawPath) => {
              const reqPath = normRemote(rawPath);
              if (virtualSymlinks.has(reqPath)) {
                return sftp.attrs(reqid, {
                  mode: 0o120777,
                  uid: 0,
                  gid: 0,
                  size: 0,
                  atime: Math.floor(Date.now() / 1000),
                  mtime: Math.floor(Date.now() / 1000),
                });
              }
              if (virtualDirs.has(reqPath)) {
                return sftp.attrs(reqid, {
                  mode: 0o040755,
                  uid: 0,
                  gid: 0,
                  size: 0,
                  atime: Math.floor(Date.now() / 1000),
                  mtime: Math.floor(Date.now() / 1000),
                });
              }
              const file = virtualFiles.get(reqPath);
              if (!file) return sftp.status(reqid, 2);
              sftp.attrs(reqid, {
                mode: file.mode,
                uid: 0,
                gid: 0,
                size: file.content.length,
                atime: Math.floor(Date.now() / 1000),
                mtime: Math.floor(Date.now() / 1000),
              });
            });

            sftp.on("MKDIR", (reqid, rawPath) => {
              const reqPath = normRemote(rawPath);
              if (virtualDirs.has(reqPath) || virtualFiles.has(reqPath)) {
                return sftp.status(reqid, 4);
              }
              virtualDirs.add(reqPath);
              sftp.status(reqid, 0);
            });

            sftp.on("OPENDIR", (reqid, dirPath) => {
              const id = nextHandle++;
              const handle = Buffer.alloc(4);
              handle.writeUInt32BE(id, 0);
              openHandles.set(id, { path: normRemote(dirPath), chunks: [], isWrite: false, sent: false });
              sftp.handle(reqid, handle);
            });

            sftp.on("READDIR", (reqid, handle) => {
              const h = openHandles.get(handle.readUInt32BE(0));
              if (!h || h.sent) {
                return sftp.status(reqid, 1);
              }
              h.sent = true;
              const targetDir = h.path;
              const items: Array<{
                filename: string;
                longname: string;
                attrs: { mode: number; uid: number; gid: number; size: number; atime: number; mtime: number };
              }> = [];
              for (const d of virtualDirs) {
                if (d === "/" || path.posix.dirname(d) !== targetDir) continue;
                const name = path.posix.basename(d);
                items.push({
                  filename: name,
                  longname: name,
                  attrs: { mode: 0o040755, uid: 0, gid: 0, size: 0, atime: 1700000000, mtime: 1700000000 },
                });
              }
              for (const [p, f] of virtualFiles.entries()) {
                if (path.posix.dirname(p) !== targetDir) continue;
                const name = path.posix.basename(p);
                items.push({
                  filename: name,
                  longname: name,
                  attrs: {
                    mode: f.mode,
                    uid: 0,
                    gid: 0,
                    size: f.content.length,
                    atime: 1700000000,
                    mtime: 1700000000,
                  },
                });
              }
              for (const p of virtualSymlinks.keys()) {
                if (path.posix.dirname(p) !== targetDir) continue;
                const name = path.posix.basename(p);
                items.push({
                  filename: name,
                  longname: name,
                  attrs: { mode: 0o120777, uid: 0, gid: 0, size: 0, atime: 1700000000, mtime: 1700000000 },
                });
              }
              sftp.name(reqid, items);
            });

            sftp.on("OPEN", (reqid, filename, flags) => {
              const isWrite = (flags & 0x02) !== 0 || (flags & 0x08) !== 0;
              if (!isWrite && !virtualFiles.has(filename)) return sftp.status(reqid, 2);
              const id = nextHandle++;
              openHandles.set(id, { path: filename, chunks: [], isWrite });
              const handle = Buffer.alloc(4);
              handle.writeUInt32BE(id, 0);
              sftp.handle(reqid, handle);
            });

            sftp.on("WRITE", (reqid, handle, _offset, data) => {
              const h = openHandles.get(handle.readUInt32BE(0));
              if (!h) return sftp.status(reqid, 4);
              h.chunks.push(Buffer.from(data));
              sftp.status(reqid, 0);
            });

            sftp.on("READ", (reqid, handle, offset, length) => {
              const h = openHandles.get(handle.readUInt32BE(0));
              const file = h ? virtualFiles.get(h.path) : undefined;
              if (!file || offset >= file.content.length) return sftp.status(reqid, 1);
              sftp.data(reqid, file.content.subarray(offset, offset + length));
            });

            sftp.on("CLOSE", (reqid, handle) => {
              const id = handle.readUInt32BE(0);
              const h = openHandles.get(id);
              if (h && h.isWrite) {
                virtualFiles.set(h.path, { content: Buffer.concat(h.chunks), mode: 0o100644 });
              }
              openHandles.delete(id);
              sftp.status(reqid, 0);
            });

            sftp.on("SETSTAT", (reqid, reqPath, attrs) => {
              const file = virtualFiles.get(reqPath);
              if (!file) return sftp.status(reqid, 2);
              if (typeof attrs.mode === "number") file.mode = 0o100000 | (attrs.mode & 0o777);
              sftp.status(reqid, 0);
            });

            sftp.on("REMOVE", (reqid, reqPath) => {
              sftpDeleteOps.push({ op: "REMOVE", path: reqPath });
              virtualFiles.delete(reqPath);
              virtualSymlinks.delete(reqPath);
              sftp.status(reqid, 0);
            });

            sftp.on("RMDIR", (reqid, reqPath) => {
              sftpDeleteOps.push({ op: "RMDIR", path: reqPath });
              virtualFiles.delete(reqPath);
              virtualSymlinks.delete(reqPath);
              sftp.status(reqid, 0);
            });

            sftp.on("RENAME", (reqid, oldPath, newPath) => {
              const file = virtualFiles.get(oldPath);
              if (!file) return sftp.status(reqid, 2);
              virtualFiles.delete(oldPath);
              virtualFiles.set(newPath, file);
              sftp.status(reqid, 0);
            });
          });
        });

        client.on("tcpip", (accept, _reject, info) => {
          const channel = accept();
          const target = net.connect(info.destPort, info.destIP);
          channel.pipe(target).pipe(channel);
          channel.once("close", () => target.destroy());
          target.once("close", () => channel.destroy());
        });
      });
    });

    await new Promise<void>((resolve) => sshServer.listen(0, "127.0.0.1", resolve));
    sshPort = (sshServer.address() as net.AddressInfo).port;

    gateway = await createGatewayServer(tmpDataDir);
    await new Promise<void>((resolve) => gateway.server.listen(0, "127.0.0.1", resolve));
    gatewayPort = (gateway.server.address() as net.AddressInfo).port;
  });

  afterAll(async () => {
    gateway.server.closeAllConnections?.();
    await gateway.closeAll();
    sshServer.close();
    echoServer.close();
    await fs.rm(tmpDataDir, { recursive: true, force: true });
  });

  it("generates OpenSSH keys, runs MultiExec, verifies Known Hosts & rejects MitM", async () => {
    const transport = new WsBridgeTransport(`http://127.0.0.1:${gatewayPort}`);

    const gen = await transport.generateSshKey("ed25519", "ci-test");
    expect(gen.publicKey.startsWith("ssh-ed25519 ")).toBe(true);
    expect(gen.fingerprintSha256.startsWith("SHA256:")).toBe(true);

    // MultiExec with valid fingerprint passes
    const results = await transport.runMultiExec(
      [
        {
          hostId: "h1",
          label: "in-memory-ssh",
          host: {
            address: "127.0.0.1",
            port: sshPort,
            username: "deploy",
            privateKeyPem: clientKeys.privateKeyPem,
            expectedFingerprintSha256: serverHostFp,
          },
        },
      ],
      "uname -a"
    );
    expect(results[0].exitCode).toBe(0);
    expect(results[0].stdout).toBe("EXEC_OK:uname -a");

    // MitM mismatch test: wrong expectedFingerprintSha256 must fail!
    await expect(
      transport.openSsh({
        sessionId: "mitm-test",
        host: {
          address: "127.0.0.1",
          port: sshPort,
          username: "deploy",
          privateKeyPem: clientKeys.privateKeyPem,
          expectedFingerprintSha256: "SHA256:WRONG_MITM_FINGERPRINT",
        },
      })
    ).rejects.toThrow(/mismatch/i);
  });

  it("performs real SFTP write/list/read/chmod/delete and -L port forwarding", async () => {
    const transport = new WsBridgeTransport(`http://127.0.0.1:${gatewayPort}`);

    const session = await transport.openSsh({
      sessionId: "sftp-sess-1",
      host: {
        address: "127.0.0.1",
        port: sshPort,
        username: "deploy",
        privateKeyPem: clientKeys.privateKeyPem,
        trustOnFirstUse: true,
      },
    });
    expect(session.fingerprintSha256).toBe(serverHostFp);

    // SFTP Write + List + Read + Chmod + Delete
    await transport.sftpWriteFile("sftp-sess-1", "/nginx.conf", "worker_processes auto;");
    const listing = await transport.sftpList("sftp-sess-1", "/");
    expect(listing.entries.some((e) => e.name === "nginx.conf")).toBe(true);

    const file = await transport.sftpReadFile("sftp-sess-1", "/nginx.conf");
    expect(file.content).toBe("worker_processes auto;");

    // Binary base64 SFTP write + read lossless round-trip
    const binPayload = Buffer.from([0x00, 0xff, 0x80, 0x54, 0x56, 0x58, 0x01, 0xfe]);
    await transport.sftpWriteFile("sftp-sess-1", "/blob.bin", binPayload.toString("base64"), false, "base64");
    const binRead = await transport.sftpReadFile("sftp-sess-1", "/blob.bin", "base64");
    expect(binRead.encoding).toBe("base64");
    expect(Buffer.from(binRead.content, "base64").equals(binPayload)).toBe(true);
    await transport.sftpDelete("sftp-sess-1", "/blob.bin", false);

    await transport.sftpChmod("sftp-sess-1", "/nginx.conf", "0755");
    const afterChmod = await transport.sftpList("sftp-sess-1", "/");
    expect(afterChmod.entries.find((e) => e.name === "nginx.conf")?.modeOctal).toBe("0755");

    await transport.sftpDelete("sftp-sess-1", "/nginx.conf", false);
    await transport.closeSession("sftp-sess-1");

    // Local -L Port Forwarding test
    const freePortServer = net.createServer();
    await new Promise<void>((resolve) => freePortServer.listen(0, "127.0.0.1", resolve));
    const localTunnelPort = (freePortServer.address() as net.AddressInfo).port;
    await new Promise<void>((resolve) => freePortServer.close(() => resolve()));

    const tunnel = await transport.startTunnel(
      {
        id: "tun-echo",
        vaultId: "v1",
        label: "Echo Tunnel",
        hostId: "h1",
        direction: "local",
        bindAddress: "127.0.0.1",
        localPort: localTunnelPort,
        targetHost: "127.0.0.1",
        targetPort: echoPort,
        autoStart: false,
        updatedAt: Date.now(),
        hlc: "1:0:test",
      },
      {
        address: "127.0.0.1",
        port: sshPort,
        username: "deploy",
        privateKeyPem: clientKeys.privateKeyPem,
        trustOnFirstUse: true,
      }
    );
    expect(tunnel.status).toBe("active");

    const echoed = await new Promise<string>((resolve, reject) => {
      const sock = net.connect(localTunnelPort, "127.0.0.1", () => sock.write("theremin"));
      sock.on("data", (d) => {
        sock.destroy();
        resolve(d.toString("utf8"));
      });
      sock.on("error", reject);
    });
    expect(echoed).toBe("ECHO:theremin");
    await transport.stopTunnel("tun-echo");
  });

  it("persists local encrypted vault and pushes/pulls Zero-Knowledge E2EE sync envelopes", async () => {
    const transport = new WsBridgeTransport(`http://127.0.0.1:${gatewayPort}`);
    const key = generateVaultKey();
    const blob = encryptPayload(key, { hello: "vault" }, "vault:main:1");

    await transport.saveEncryptedVault({
      saltB64: "c2FsdA==",
      blob,
      updatedAt: 12345,
    });
    const loaded = await transport.loadEncryptedVault();
    expect(loaded?.blob.ciphertextB64).toBe(blob.ciphertextB64);

    const pushRes = await transport.syncPush("team-1", {
      vaultId: "team-1",
      recordId: "rec-1",
      revision: 0,
      hlc: "100:0:desktop",
      blob,
    });
    expect(pushRes.revision).toBe(1);

    const pulled = await transport.syncPull("team-1", 0);
    expect(pulled.latestRevision).toBe(1);
    expect(pulled.envelopes).toHaveLength(1);
  });

  it("registers users, isolates encrypted vaults per user, tracks audit logs, and revokes tokens on logout", async () => {
    const clientA = new WsBridgeTransport(`http://127.0.0.1:${gatewayPort}`, null);
    const clientB = new WsBridgeTransport(`http://127.0.0.1:${gatewayPort}`, null);

    const regA = await clientA.authRegister({
      email: "alice@terminvox.dev",
      password: "strong-password-A",
      displayName: "Alice",
      deviceName: "MacBook Pro",
    });
    expect(regA.user.email).toBe("alice@terminvox.dev");
    expect(clientA.getAuthToken()).toBe(regA.token);

    const regB = await clientB.authRegister({
      email: "bob@terminvox.dev",
      password: "strong-password-B",
      displayName: "Bob",
      deviceName: "Linux Workstation",
    });
    expect(regB.user.id).not.toBe(regA.user.id);

    const keyA = generateVaultKey();
    const blobA = encryptPayload(keyA, { secret: "alice-only" }, "vault:a:1");
    await clientA.saveEncryptedVault({ saltB64: "c2FsdEE=", blob: blobA, updatedAt: 100 });

    const vaultSeenByB = await clientB.loadEncryptedVault();
    expect(vaultSeenByB).toBeNull();

    const vaultSeenByA = await clientA.loadEncryptedVault();
    expect(vaultSeenByA?.blob.ciphertextB64).toBe(blobA.ciphertextB64);

    await clientA.appendAuditLog("ssh.connect", "10.0.0.10");
    const auditA = await clientA.listAuditLogs();
    expect(auditA.logs.some((l) => l.action === "ssh.connect" && l.target === "10.0.0.10")).toBe(true);

    await clientA.authLogout();
    expect(clientA.getAuthToken()).toBeNull();
    await expect(clientA.authMe()).rejects.toThrow();

    const relogin = await clientA.authLogin({
      email: "alice@terminvox.dev",
      password: "strong-password-A",
      deviceName: "Windows Desktop",
    });
    expect(relogin.user.email).toBe("alice@terminvox.dev");
    const me = await clientA.authMe();
    expect(me.devices.length).toBeGreaterThanOrEqual(1);
  });

  it("enforces security hardening: rejects CORS evil origin, oversized bodies (413), malformed JSON (400), SSH pubkey injection, and truncated SOCKS5 packets", async () => {
    const baseUrl = `http://127.0.0.1:${gatewayPort}`;
    const transport = new WsBridgeTransport(baseUrl, null);

    // 1. CORS origin guard rejects cross-site browser origin
    const evilOriginRes = await fetch(`${baseUrl}/api/health`, {
      headers: { Origin: "https://evil-attacker.example" },
    });
    expect(evilOriginRes.status).toBe(403);

    // 2. Malformed JSON returns 400 Bad Request
    const badJsonRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{bad-json",
    });
    expect(badJsonRes.status).toBe(400);

    // 3. Oversized JSON payload (>2MB default) returns 413 Payload Too Large
    const bigPayload = JSON.stringify({ junk: "A".repeat(2_200_000) });
    const tooLargeRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: bigPayload,
    });
    expect(tooLargeRes.status).toBe(413);

    // 4. copyPublicKey blocks command injection payloads before touching SSH
    await expect(
      transport.exportPublicKeyToHost(
        {
          address: "127.0.0.1",
          port: sshPort,
          username: "deploy",
          privateKeyPem: clientKeys.privateKeyPem,
          trustOnFirstUse: true,
        },
        "ssh-ed25519 AAAA'; rm -rf /tmp/pwn; #"
      )
    ).rejects.toThrow();

    // 5. Truncated SOCKS5 packet must close socket gracefully without crashing gateway
    const freeSockServer = net.createServer();
    await new Promise<void>((resolve) => freeSockServer.listen(0, "127.0.0.1", resolve));
    const socksPort = (freeSockServer.address() as net.AddressInfo).port;
    await new Promise<void>((resolve) => freeSockServer.close(() => resolve()));

    await transport.startTunnel(
      {
        id: "tun-socks-sec",
        vaultId: "v1",
        label: "SOCKS5 Security Check",
        hostId: "h1",
        direction: "dynamic",
        bindAddress: "127.0.0.1",
        localPort: socksPort,
        targetHost: "127.0.0.1",
        targetPort: 0,
        autoStart: false,
        updatedAt: Date.now(),
        hlc: "1:0:test",
      },
      {
        address: "127.0.0.1",
        port: sshPort,
        username: "deploy",
        privateKeyPem: clientKeys.privateKeyPem,
        trustOnFirstUse: true,
      }
    );

    await new Promise<void>((resolve) => {
      const s = net.connect(socksPort, "127.0.0.1", () => {
        s.write(Buffer.from([0x05, 0x01, 0x00]));
      });
      s.once("data", () => {
        // Send truncated IPv4 SOCKS5 header (must not trigger RangeError crash)
        s.end(Buffer.from([0x05, 0x01, 0x00, 0x01, 127]));
      });
      s.on("close", () => resolve());
      s.on("error", () => resolve());
    });

    await transport.stopTunnel("tun-socks-sec");
    const stillAlive = await transport.health();
    expect(stillAlive.ok).toBe(true);
  });

  it("returns initial cwd and non-empty initialBuffer for local shell and SSH sessions", async () => {
    const transport = new WsBridgeTransport(`http://127.0.0.1:${gatewayPort}`);

    const localSess = await transport.openLocalShell({ sessionId: "loc-init-test", shell: "auto" });
    expect(localSess.cwd).toBeTruthy();
    expect(localSess.initialBuffer).toContain("Начальная директория");
    await transport.closeSession("loc-init-test");

    const sshSess = await transport.openSsh({
      sessionId: "ssh-init-test",
      host: {
        address: "127.0.0.1",
        port: sshPort,
        username: "deploy",
        privateKeyPem: clientKeys.privateKeyPem,
        trustOnFirstUse: true,
      },
    });
    expect(sshSess.cwd).toBeTruthy();
    expect(sshSess.initialBuffer).toContain("Начальная директория");
    expect(sshSess.initialBuffer).toContain("welcome-to-terminvox-ssh");
    await transport.closeSession("ssh-init-test");
  });

  it("prevents duplicate concurrent register TOCTOU race, enforces tunnel RBAC, HEAD /api/health, URL decoding & SSRF hardening", async () => {
    const baseUrl = `http://127.0.0.1:${gatewayPort}`;

    // 1. Concurrent registration of the exact same email yields one 200 and one 409
    const raceEmail = `race_${Date.now()}@terminvox.dev`;
    const [r1, r2] = await Promise.all([
      fetch(`${baseUrl}/api/auth/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: raceEmail, password: "Password123!" }),
      }),
      fetch(`${baseUrl}/api/auth/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: raceEmail, password: "Password123!" }),
      }),
    ]);
    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([200, 409]);

    // 2. HEAD /api/health returns 200 with empty body and strict security headers
    const headRes = await fetch(`${baseUrl}/api/health`, { method: "HEAD" });
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get("cache-control")).toBe("no-store");
    expect(headRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(headRes.headers.get("x-frame-options")).toBe("DENY");
    expect(await headRes.text()).toBe("");

    // 3. Malformed URL percent-encoding returns 400 (not 500)
    const badParamRes = await fetch(`${baseUrl}/api/sessions/%E0%A4%A`, { method: "DELETE" });
    expect(badParamRes.status).toBe(400);

    // 4. Invalid keygen algorithm rejected with 400
    const badKeyRes = await fetch(`${baseUrl}/api/keys/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ algorithm: "des-56" }),
    });
    expect(badKeyRes.status).toBe(400);

    // 5. SSRF blocks Alibaba/cloud metadata IP 100.100.100.200 and IPv4-mapped IPv6 [::ffff:169.254.169.254]
    for (const ssrfTarget of ["http://100.100.100.200/v1", "http://[::ffff:169.254.169.254]/v1"]) {
      const ssrfRes = await fetch(`${baseUrl}/api/ai/command`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider: "ollama", endpoint: ssrfTarget, prompt: "check disk" }),
      });
      expect(ssrfRes.status).toBe(403);
    }

    // 6. Tunnel RBAC isolation between userA and userB
    const userA = new WsBridgeTransport(baseUrl);
    await userA.authRegister({ email: `tun_a_${Date.now()}@terminvox.dev`, password: "Password123!" });
    const userB = new WsBridgeTransport(baseUrl);
    await userB.authRegister({ email: `tun_b_${Date.now()}@terminvox.dev`, password: "Password123!" });

    const freeSockServer = net.createServer();
    await new Promise<void>((resolve) => freeSockServer.listen(0, "127.0.0.1", resolve));
    const tunPort = (freeSockServer.address() as net.AddressInfo).port;
    await new Promise<void>((resolve) => freeSockServer.close(() => resolve()));

    await userA.startTunnel(
      {
        id: "tun-rbac-owned",
        vaultId: "v1",
        label: "RBAC Tunnel",
        hostId: "h1",
        direction: "local",
        bindAddress: "127.0.0.1",
        localPort: tunPort,
        targetHost: "127.0.0.1",
        targetPort: echoPort,
        autoStart: false,
        updatedAt: Date.now(),
        hlc: "1:0:a",
      },
      {
        address: "127.0.0.1",
        port: sshPort,
        username: "deploy",
        privateKeyPem: clientKeys.privateKeyPem,
        trustOnFirstUse: true,
      }
    );

    const bTunnels = await userB.listTunnels();
    expect(bTunnels.some((t) => t.ruleId === "tun-rbac-owned")).toBe(false);
    await expect(userB.stopTunnel("tun-rbac-owned")).rejects.toThrow(/Доступ|чужому|403/i);
    await userA.stopTunnel("tun-rbac-owned");
  });

  it("always generates parseable Ed25519 OpenSSH private keys across 500 iterations", () => {
    for (let i = 0; i < 500; i++) {
      const kp = generateOpenSshKeypair("ed25519", "stress");
      const parsed = sshUtils.parseKey(kp.privateKeyPem);
      expect(parsed instanceof Error).toBe(false);
    }
  });

  it("isolates tenant WebSocket events, closes WS on logout, rejects injected pubkeys & private SSRF, and hashes tokens at rest", async () => {
    const baseUrl = `http://127.0.0.1:${gatewayPort}`;
    const userA = new WsBridgeTransport(baseUrl);
    const userB = new WsBridgeTransport(baseUrl);
    const regA = await userA.authRegister({ email: `iso_a_${Date.now()}@terminvox.dev`, password: "Password123!" });
    await userB.authRegister({ email: `iso_b_${Date.now()}@terminvox.dev`, password: "Password123!" });

    // 1. Verify raw bearer token is NEVER stored plaintext in auth-sessions.json
    const sessionsFile = await fs.readFile(path.join(tmpDataDir, "auth-sessions.json"), "utf8");
    expect(sessionsFile).not.toContain(regA.token);
    const expectedHash = crypto.createHash("sha256").update(regA.token).digest("hex");
    expect(sessionsFile).toContain(expectedHash);

    // 2. Injecting newline into copy-id public key fails with 400
    const badCopyRes = await fetch(`${baseUrl}/api/keys/copy-id`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${regA.token}`,
      },
      body: JSON.stringify({
        host: { address: "127.0.0.1", port: sshPort, username: "deploy" },
        publicKey: `${clientKeys.publicKey}\ncommand="/bin/sh"`,
      }),
    });
    expect(badCopyRes.status).toBe(400);

    // 3. Metadata SSRF & embedded credentials rejected on /api/ai/command even for OpenAI provider
    const ssrfMeta = await fetch(`${baseUrl}/api/ai/command`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider: "openai",
        apiKey: "sk-test",
        endpoint: "http://169.254.169.254/latest/meta-data",
        prompt: "uptime",
      }),
    });
    expect(ssrfMeta.status).toBe(403);

    const badCredsUrl = await fetch(`${baseUrl}/api/ai/command`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider: "openai",
        apiKey: "sk-test",
        endpoint: "https://user:pass@api.openai.com/v1",
        prompt: "uptime",
      }),
    });
    expect(badCredsUrl.status).toBe(400);

    // 4. Cross-tenant WebSocket isolation + immediate disconnect when userA logs out
    const aEvents: string[] = [];
    const bEvents: string[] = [];
    const offA = userA.onEvent((ev) => {
      if (ev.type === "data") aEvents.push(ev.sessionId);
    });
    const offB = userB.onEvent((ev) => {
      if (ev.type === "data") bEvents.push(ev.sessionId);
    });

    await new Promise((r) => setTimeout(r, 150));

    await userA.openSsh({
      sessionId: "tenant-iso-sess-a",
      host: {
        address: "127.0.0.1",
        port: sshPort,
        username: "deploy",
        privateKeyPem: clientKeys.privateKeyPem,
        trustOnFirstUse: true,
      },
    });
    userA.writeTerminal("tenant-iso-sess-a", "echo isolated\r");
    await new Promise((r) => setTimeout(r, 250));

    expect(aEvents.includes("tenant-iso-sess-a")).toBe(true);
    expect(bEvents.includes("tenant-iso-sess-a")).toBe(false);

    await userA.closeSession("tenant-iso-sess-a");
    await userA.authLogout();
    offA();
    offB();
    userA.dispose();
    userB.dispose();
  });

  it("enforces device session management (revoke single + logout-all), login password cap, audit sanitization, and SFTP Cyrillic/0-byte rename", async () => {
    const baseUrl = `http://127.0.0.1:${gatewayPort}`;
    const dev1 = new WsBridgeTransport(baseUrl);
    const dev2 = new WsBridgeTransport(baseUrl);

    // Oversized password (>512 chars) rejected prior to scrypt
    const longRegRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "capuser@terminvox.dev",
        password: "x".repeat(600),
      }),
    });
    expect(longRegRes.status).toBe(400);

    const email = `sess_${Date.now()}@terminvox.dev`;
    await dev1.authRegister({ email, password: "Str0ngPass#123", deviceName: "dev-primary" });
    await dev2.authLogin({ email, password: "Str0ngPass#123", deviceName: "dev-secondary" });

    const off1 = dev1.onEvent(() => {});
    const off2 = dev2.onEvent(() => {});
    await new Promise((r) => setTimeout(r, 150));

    const meBefore = await dev1.authMe();
    expect(meBefore.devices.length).toBeGreaterThanOrEqual(2);
    const secondaryDevice = meBefore.devices.find((d) => d.deviceName === "dev-secondary");
    expect(secondaryDevice?.id).toBeTruthy();

    // Revoke single remote device session
    await dev1.authRevokeSession(secondaryDevice!.id!);

    const meAfterSingle = await dev1.authMe();
    expect(meAfterSingle.devices.some((d) => d.id === secondaryDevice!.id)).toBe(false);

    // Login a 3rd device and test logout-all keeping only dev1
    const dev3 = new WsBridgeTransport(baseUrl);
    await dev3.authLogin({ email, password: "Str0ngPass#123", deviceName: "dev-third" });
    const allRes = await dev1.authLogoutAll();
    expect(allRes.revoked).toBeGreaterThanOrEqual(1);

    const meAfterAll = await dev1.authMe();
    expect(meAfterAll.devices).toHaveLength(1);
    expect(meAfterAll.devices[0].current).toBe(true);

    // Audit control-character stripping
    await dev1.appendAuditLog("test\x1b[31m-evil\nline", "host\x07-ctrl");
    const { logs } = await dev1.listAuditLogs();
    const foundAudit = logs.find((e) => e.action.includes("test"));
    expect(foundAudit).toBeDefined();
    expect(foundAudit?.action).not.toContain("\x1b");
    expect(foundAudit?.action).not.toContain("\n");
    expect(foundAudit?.target).not.toContain("\x07");

    // SFTP UTF-8 Cyrillic + 0-byte file + Rename round-trip
    const sftpSess = "sftp-cyrillic-sess";
    await dev1.openSsh({
      sessionId: sftpSess,
      host: {
        address: "127.0.0.1",
        port: sshPort,
        username: "deploy",
        privateKeyPem: clientKeys.privateKeyPem,
        expectedFingerprintSha256: serverHostFp,
      },
    });

    await dev1.sftpWriteFile(sftpSess, "/пустой-файл.txt", "", false, "base64");
    const emptyRead = await dev1.sftpReadFile(sftpSess, "/пустой-файл.txt", "base64");
    expect(emptyRead.content).toBe("");

    await dev1.sftpRename(sftpSess, "/пустой-файл.txt", "/переименован-файл.txt");
    const renamedRead = await dev1.sftpReadFile(sftpSess, "/переименован-файл.txt", "base64");
    expect(renamedRead.content).toBe("");
    await dev1.sftpDelete(sftpSess, "/переименован-файл.txt", false);

      // SFTP delete root `/` is rejected
      await expect(dev1.sftpDelete(sftpSess, "/", true)).rejects.toThrow();

      await dev1.closeSession(sftpSess);
    await dev1.authLogout();
    off1();
    off2();
    dev1.dispose();
    dev2.dispose();
    dev3.dispose();
  });

  it("enforces hardened fail-closed mode (requireAuth + disableHostLocal + SSRF + rightmost XFF proxy + probeHosts + OPTIONS 204)", async () => {
    const prevTrustProxy = process.env.TERMINVOX_TRUST_PROXY;
    const prevDisableLocal = process.env.TERMINVOX_DISABLE_HOST_LOCAL;
    const prevRequireAuth = process.env.TERMINVOX_REQUIRE_AUTH;
    process.env.TERMINVOX_TRUST_PROXY = "1";
    process.env.TERMINVOX_DISABLE_HOST_LOCAL = "1";
    process.env.TERMINVOX_REQUIRE_AUTH = "1";
    const hardenedDir = await fs.mkdtemp(path.join(os.tmpdir(), "terminvox-hardened-"));
    const hardened = await createGatewayServer(hardenedDir);
    await new Promise<void>((resolve) => {
      hardened.server.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = hardened.server.address();
    if (!addr || typeof addr === "string") throw new Error("hardened port failed");
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const optRes = await fetch(`${baseUrl}/api/health`, {
        method: "OPTIONS",
        headers: { Origin: baseUrl },
      });
      expect(optRes.status).toBe(204);
      expect(await optRes.text()).toBe("");

      const healthRes = await fetch(`${baseUrl}/api/health`);
      expect(healthRes.status).toBe(200);
      expect(healthRes.headers.get("content-security-policy")).toContain("default-src 'none'");

      const unauthAudit = await fetch(`${baseUrl}/api/audit`);
      expect(unauthAudit.status).toBe(401);

      const unauthPull = await fetch(`${baseUrl}/api/vault/pull`);
      expect(unauthPull.status).toBe(401);

      const regRes = await fetch(`${baseUrl}/api/auth/register`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Forwarded-For": "10.0.0.2, 203.0.113.77",
        },
        body: JSON.stringify({
          email: "hardened@terminvox.dev",
          password: "HardenedPass#999",
          deviceName: "hardened-client",
        }),
      });
      expect(regRes.status).toBe(200);
      const regData = (await regRes.json()) as { token: string };
      expect(regData.token).toBeTruthy();

      // disableHostLocal rejects local PTY spawn with 403
      const localRes = await fetch(`${baseUrl}/api/sessions/local`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${regData.token}`,
        },
        body: JSON.stringify({ sessionId: "forbidden-local" }),
      });
      expect(localRes.status).toBe(403);

      // SSRF protection blocks private IPv4 endpoint with 403
      const aiRes = await fetch(`${baseUrl}/api/ai/command`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${regData.token}`,
        },
        body: JSON.stringify({
          provider: "openai",
          apiKey: "sk-test",
          endpoint: "http://192.168.1.10/v1",
          prompt: "uptime",
        }),
      });
      expect(aiRes.status).toBe(403);

      // Host probe blocks metadata & loopback in bastion mode while probing echoPort cleanly
      const probeRes = await fetch(`${baseUrl}/api/hosts/probe`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${regData.token}`,
        },
        body: JSON.stringify({
          targets: [
            { id: "meta", address: "169.254.169.254", port: 80 },
            { id: "loop", address: "127.0.0.1", port: sshPort },
            { id: "loop-alt", address: "127.0.0.2", port: sshPort },
            { id: "loop-v6", address: "::ffff:127.0.0.1", port: sshPort },
          ],
          timeoutMs: 1200,
        }),
      });
      expect(probeRes.status).toBe(200);
      const probeJson = (await probeRes.json()) as {
        results: Array<{ id: string; reachable: boolean; rttMs?: number; error?: string }>;
      };
      expect(probeJson.results.find((r) => r.id === "meta")?.reachable).toBe(false);
      expect(probeJson.results.find((r) => r.id === "loop")?.reachable).toBe(false);
      expect(probeJson.results.find((r) => r.id === "loop-alt")?.reachable).toBe(false);
      expect(probeJson.results.find((r) => r.id === "loop-v6")?.reachable).toBe(false);

      // Bastion mode rejects SSH, tunnel, ssh-copy-id & multiexec dialing loopback / cloud metadata (even on outer JumpHost)
      const bastionSshLoop = await fetch(`${baseUrl}/api/sessions/ssh`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${regData.token}` },
        body: JSON.stringify({
          sessionId: "bastion_ssrf_1",
          host: { address: "127.0.0.1", port: sshPort, username: "ops" },
        }),
      });
      expect(bastionSshLoop.status).toBe(403);

      const bastionSshMeta = await fetch(`${baseUrl}/api/sessions/ssh`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${regData.token}` },
        body: JSON.stringify({
          sessionId: "bastion_ssrf_2",
          host: {
            address: "203.0.113.10",
            port: 22,
            username: "ops",
            jumpHost: { address: "127.0.0.2", port: 22, username: "bastion" },
          },
        }),
      });
      expect(bastionSshMeta.status).toBe(403);

      const bastionTunnel = await fetch(`${baseUrl}/api/tunnels/start`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${regData.token}` },
        body: JSON.stringify({
          rule: {
            id: "tun_ssrf",
            vaultId: "v1",
            hostId: "h1",
            label: "ssrf",
            direction: "local",
            bindAddress: "127.0.0.1",
            localPort: 19999,
            targetHost: "127.0.0.1",
            targetPort: 80,
            updatedAt: 1,
            hlc: "1:0:t",
          },
          host: { address: "169.254.169.254", port: 22, username: "ops" },
        }),
      });
      expect(bastionTunnel.status).toBe(403);

      const bastionCopyId = await fetch(`${baseUrl}/api/keys/copy-id`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${regData.token}` },
        body: JSON.stringify({
          host: { address: "127.0.0.1", port: sshPort, username: "ops" },
          publicKey: clientKeys.publicKey,
        }),
      });
      expect(bastionCopyId.status).toBe(403);

      const bastionMultiExec = await fetch(`${baseUrl}/api/multiexec`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${regData.token}` },
        body: JSON.stringify({
          targets: [{ hostId: "h1", label: "loop", host: { address: "169.254.169.254", port: 22, username: "ops" } }],
          command: "id",
        }),
      });
      expect(bastionMultiExec.status).toBe(403);

      // Trusted rightmost XFF IP: spoofing different leftmost IPs still hits rate limit on rightmost 198.51.100.1
      for (let i = 0; i < 10; i += 1) {
        await fetch(`${baseUrl}/api/auth/login`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Forwarded-For": `203.0.113.${i + 1}, 198.51.100.1`,
          },
          body: JSON.stringify({ email: "hardened@terminvox.dev", password: "WrongPassword#1" }),
        });
      }
      const lockedIp1 = await fetch(`${baseUrl}/api/auth/login`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Forwarded-For": "203.0.113.250, 198.51.100.1",
        },
        body: JSON.stringify({ email: "hardened@terminvox.dev", password: "WrongPassword#1" }),
      });
      expect(lockedIp1.status).toBe(429);

      const distinctIp2 = await fetch(`${baseUrl}/api/auth/login`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Forwarded-For": "198.51.100.2",
        },
        body: JSON.stringify({ email: "hardened@terminvox.dev", password: "WrongPassword#1" }),
      });
      expect(distinctIp2.status).toBe(401);

      // WS revocation regression: invalid re-auth resets scope & closes WS
      const { WebSocket: WsClient } = await import("ws");
      await new Promise<void>((resolve, reject) => {
        const ws = new WsClient(`${baseUrl.replace("http", "ws")}/ws`, { headers: { Origin: baseUrl } });
        let sawAuthOk = false;
        ws.on("open", () => {
          ws.send(JSON.stringify({ type: "auth", token: regData.token }));
        });
        ws.on("message", (buf) => {
          const msg = JSON.parse(String(buf)) as { type: string };
          if (msg.type === "auth-ok") {
            sawAuthOk = true;
            ws.send(JSON.stringify({ type: "auth", token: "invalid-token-attempt" }));
          }
        });
        ws.on("close", (code) => {
          if (sawAuthOk && code === 4001) resolve();
          else reject(new Error(`Unexpected close: sawAuthOk=${sawAuthOk}, code=${code}`));
        });
        ws.on("error", reject);
      });
    } finally {
      await hardened.closeAll();
      await fs.rm(hardenedDir, { recursive: true, force: true });
      if (prevTrustProxy === undefined) delete process.env.TERMINVOX_TRUST_PROXY;
      else process.env.TERMINVOX_TRUST_PROXY = prevTrustProxy;
      if (prevDisableLocal === undefined) delete process.env.TERMINVOX_DISABLE_HOST_LOCAL;
      else process.env.TERMINVOX_DISABLE_HOST_LOCAL = prevDisableLocal;
      if (prevRequireAuth === undefined) delete process.env.TERMINVOX_REQUIRE_AUTH;
      else process.env.TERMINVOX_REQUIRE_AUTH = prevRequireAuth;
    }
  });

  it("probes reachable SSH banner and persists partitioned sync/audit files across SyncStore restarts", async () => {
    const baseUrl = `http://127.0.0.1:${gatewayPort}`;
    const tr = new WsBridgeTransport(baseUrl);
    const probeResults = await tr.probeHosts([{ id: "local-ssh", address: "127.0.0.1", port: sshPort }], 2000);
    expect(probeResults).toHaveLength(1);
    expect(probeResults[0].reachable).toBe(true);
    expect(probeResults[0].rttMs).toBeGreaterThanOrEqual(1);
    expect(probeResults[0].banner).toContain("SSH-2.0-");

    // Push encrypted envelope and verify partitioned sync dir exists
    const vk = generateVaultKey();
    const blob = encryptPayload(vk, { hello: "partitioned" }, "v-part:rec-1");
    const pushRes = await tr.syncPush("v-part", {
      vaultId: "v-part",
      recordId: "rec-1",
      revision: 1,
      hlc: `${Date.now()}:0:test`,
      blob,
    });
    expect(pushRes.revision).toBeGreaterThanOrEqual(1);

    const syncFiles = await fs.readdir(path.join(tmpDataDir, "sync"));
    expect(syncFiles.some((f) => f.endsWith(".json"))).toBe(true);
    tr.dispose();
  });

  it("normalizes VoxAI endpoint suffixes, forwards terminalTail context, and propagates upstream errors", async () => {
    const receivedPaths: string[] = [];
    let receivedPrompt = "";
    let forceStatus = 200;

    const mockAiServer = http.createServer((req, res) => {
      receivedPaths.push(req.url ?? "");
      let raw = "";
      req.on("data", (d) => (raw += d.toString("utf8")));
      req.on("end", () => {
        if (forceStatus !== 200) {
          res.statusCode = forceStatus;
          res.end("upstream failure");
          return;
        }
        try {
          const parsed = JSON.parse(raw) as { prompt?: string };
          receivedPrompt = parsed.prompt ?? "";
        } catch {
          receivedPrompt = "";
        }
        res.setHeader("Content-Type", "application/json");
        res.end(
          JSON.stringify({
            response: JSON.stringify({
              command: "journalctl -u nginx -n 50",
              explanation: "Inspect nginx errors from tail",
              risk: "safe",
            }),
          })
        );
      });
    });

    await new Promise<void>((resolve) => mockAiServer.listen(0, "127.0.0.1", resolve));
    const aiPort = (mockAiServer.address() as net.AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${gatewayPort}`;

    try {
      const okRes = await fetch(`${baseUrl}/api/ai/command`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: "ollama",
          endpoint: `http://127.0.0.1:${aiPort}/api/generate/`,
          model: "qwen2.5-coder:7b",
          prompt: "show nginx errors",
          terminalTail: "nginx: [emerg] bind() to 0.0.0.0:80 failed",
        }),
      });
      expect(okRes.status).toBe(200);
      const okJson = (await okRes.json()) as { command: string; risk: string };
      expect(okJson.command).toBe("journalctl -u nginx -n 50");
      expect(receivedPaths[0]).toBe("/api/generate");
      expect(receivedPrompt).toContain("bind() to 0.0.0.0:80 failed");

      forceStatus = 500;
      const errRes = await fetch(`${baseUrl}/api/ai/command`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: "ollama",
          endpoint: `http://127.0.0.1:${aiPort}`,
          prompt: "uptime",
        }),
      });
      expect(errRes.status).toBe(502);
    } finally {
      await new Promise<void>((resolve) => mockAiServer.close(() => resolve()));
    }
  });

  it("handles multiplayer share/error frames, SFTP symlinked dir listing/unlink safety, and 404 on unknown sessions", async () => {
    const baseUrl = `http://127.0.0.1:${gatewayPort}`;
    const missingList = await fetch(`${baseUrl}/api/sftp/list`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: "nonexistent-session", path: "/" }),
    });
    expect(missingList.status).toBe(404);

    // Connect an SSH session and add a symlinked directory inside virtualSymlinks
    virtualSymlinks.set("/linkdir", { targetMode: 0o040755 });
    sftpDeleteOps.length = 0;

    const tr = new WsBridgeTransport(baseUrl);
    const sid = `sess_sym_${Date.now()}`;
    try {
      await tr.openSsh({
        sessionId: sid,
        host: {
          address: "127.0.0.1",
          port: sshPort,
          username: "tester",
          privateKeyPem: clientKeys.privateKeyPem,
          expectedFingerprintSha256: serverHostFp,
        },
      });

      const listRes = await tr.sftpList(sid, "/");
      const linkEntry = listRes.entries.find((e) => e.name === "linkdir");
      expect(linkEntry?.isSymlink).toBe(true);
      expect(linkEntry?.isDirectory).toBe(true);

      // Deleting a symlinked directory must use REMOVE (unlink semantics), never RMDIR
      await tr.sftpDelete(sid, "/linkdir", true);
      expect(sftpDeleteOps.some((d) => d.path === "/linkdir" && d.op === "REMOVE")).toBe(true);
      expect(sftpDeleteOps.some((d) => d.path === "/linkdir" && d.op === "RMDIR")).toBe(false);

      // Create multiplayer room and test valid join + missing room multiplayer-error over WS
      const roomRes = await fetch(`${baseUrl}/api/multiplayer/rooms`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: sid, mode: "read-only" }),
      });
      expect(roomRes.status).toBe(200);
      const { roomId } = (await roomRes.json()) as { roomId: string };
      expect(roomId).toBeTruthy();

      const { WebSocket: WsClient } = await import("ws");
      const frames = await new Promise<Array<{ type: string; mode?: string; message?: string }>>((resolve, reject) => {
        const ws = new WsClient(`${baseUrl.replace("http", "ws")}/ws`, { headers: { Origin: baseUrl } });
        const collected: Array<{ type: string; mode?: string; message?: string }> = [];
        ws.on("open", () => {
          ws.send(JSON.stringify({ type: "multiplayer-join", roomId }));
          ws.send(JSON.stringify({ type: "multiplayer-join", roomId: "rm_does_not_exist" }));
        });
        ws.on("message", (buf) => {
          const parsed = JSON.parse(String(buf)) as { type: string; mode?: string; message?: string };
          if (parsed.type === "multiplayer-meta" || parsed.type === "multiplayer-error") {
            collected.push(parsed);
            if (collected.some((f) => f.type === "multiplayer-meta") && collected.some((f) => f.type === "multiplayer-error")) {
              ws.close();
              resolve(collected);
            }
          }
        });
        ws.on("error", reject);
      });

      expect(frames.find((f) => f.type === "multiplayer-meta")?.mode).toBe("read-only");
      expect(frames.find((f) => f.type === "multiplayer-error")?.message).toContain("не найдена");
    } finally {
      virtualSymlinks.clear();
      await tr.closeSession(sid).catch(() => {});
      tr.dispose();
    }
  });

  it("purges multiplayer rooms on DELETE /api/sessions/:id, logs sftp.delete audit, preserves Vary on gzip, and rate-limits /api/audit", async () => {
    const isolatedDir = await fs.mkdtemp(path.join(os.tmpdir(), "tvx-gw-c13-"));
    const staticDir = path.join(isolatedDir, "static");
    await fs.mkdir(staticDir, { recursive: true });
    await fs.writeFile(path.join(staticDir, "app.js"), "console.log('" + "x".repeat(2048) + "');", "utf8");

    const prevStatic = process.env.TERMINVOX_STATIC_DIR;
    process.env.TERMINVOX_STATIC_DIR = staticDir;
    const gw2 = await createGatewayServer(isolatedDir);
    await new Promise<void>((resolve) => gw2.server.listen(0, "127.0.0.1", resolve));
    const port2 = (gw2.server.address() as net.AddressInfo).port;
    const url2 = `http://127.0.0.1:${port2}`;
    const tr2 = new WsBridgeTransport(url2);
    const sid = `sess_purge_${Date.now()}`;

    try {
      // 1. Gzip static asset preserves both Origin & Accept-Encoding in Vary
      const gzRes = await fetch(`${url2}/app.js`, {
        headers: { Origin: url2, "Accept-Encoding": "gzip" },
      });
      expect(gzRes.status).toBe(200);
      const vary = (gzRes.headers.get("vary") ?? "").toLowerCase();
      expect(vary).toContain("origin");
      expect(vary).toContain("accept-encoding");

      // 2. Multiplayer room is purged immediately on DELETE /api/sessions/:id + sftp.delete recorded in audit
      await tr2.openSsh({
        sessionId: sid,
        host: {
          address: "127.0.0.1",
          port: sshPort,
          username: "tester",
          privateKeyPem: clientKeys.privateKeyPem,
          expectedFingerprintSha256: serverHostFp,
        },
      });
      await tr2.sftpWriteFile(sid, "/audit-me.txt", "temp");
      await tr2.sftpDelete(sid, "/audit-me.txt", false);

      const roomRes = await fetch(`${url2}/api/multiplayer/rooms`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: sid, mode: "read-only" }),
      });
      const { roomId } = (await roomRes.json()) as { roomId: string };
      await tr2.closeSession(sid);

      const { WebSocket: WsClient } = await import("ws");
      const errMsg = await new Promise<string>((resolve, reject) => {
        const ws = new WsClient(`${url2.replace("http", "ws")}/ws`, { headers: { Origin: url2 } });
        ws.on("open", () => ws.send(JSON.stringify({ type: "multiplayer-join", roomId })));
        ws.on("message", (buf) => {
          const parsed = JSON.parse(String(buf)) as { type: string; message?: string };
          if (parsed.type === "multiplayer-error") {
            ws.close();
            resolve(parsed.message ?? "");
          }
        });
        ws.on("error", reject);
      });
      expect(errMsg).toContain("не найдена");

      const { logs } = await tr2.listAuditLogs();
      expect(logs.some((l) => l.action === "sftp.delete" && l.target.includes("/audit-me.txt"))).toBe(true);

      // 3. POST /api/audit rate limit (60/min -> 61st fails with 429)
      let hit429 = false;
      for (let i = 0; i < 65; i += 1) {
        const aRes = await fetch(`${url2}/api/audit`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "test.rate", target: `n-${i}` }),
        });
        if (aRes.status === 429) {
          hit429 = true;
          break;
        }
      }
      expect(hit429).toBe(true);
    } finally {
      tr2.dispose();
      gw2.server.closeAllConnections?.();
      await gw2.closeAll();
      await fs.rm(isolatedDir, { recursive: true, force: true });
      if (prevStatic === undefined) delete process.env.TERMINVOX_STATIC_DIR;
      else process.env.TERMINVOX_STATIC_DIR = prevStatic;
    }
  });

  it("blocks expanded IPv4-mapped/NAT64 IPv6 SSRF, isolates corrupt SyncStore files, and unsubscribes multiplayer-leave", async () => {
    // 1. Canonical IPv4/IPv6 classifier matrix
    const blockedLoopbackOrMeta = [
      "127.0.0.1",
      "127.0.0.2",
      "0.0.0.1",
      "169.254.169.254",
      "100.100.100.200",
      "localhost",
      "foo.localhost",
      "metadata.google.internal",
      "::1",
      "0:0:0:0:0:0:0:1",
      "::ffff:7f00:1",
      "0:0:0:0:0:ffff:7f00:1",
      "0:0:0:0:0:ffff:127.0.0.1",
      "::ffff:a9fe:a9fe",
      "0:0:0:0:0:ffff:a9fe:a9fe",
      "::ffff:0:7f00:1",
      "::7f00:1",
      "fd00:ec2::254",
      "fd00:0ec2::254",
      "fe80::1%eth0",
    ];
    for (const addr of blockedLoopbackOrMeta) {
      expect(isLoopbackOrMetadata(addr), `expected loopback/meta for ${addr}`).toBe(true);
      expect(isRestrictedBastionIp(addr), `expected restricted for ${addr}`).toBe(true);
    }
    expect(classifyIpOrHost("10.0.0.1")).toBe("private");
    expect(classifyIpOrHost("fec0::1")).toBe("private");
    expect(classifyIpOrHost("100::1")).toBe("private");
    expect(classifyIpOrHost("2002:7f00:0001::")).toBe("private");
    expect(classifyIpOrHost("8.8.8.8")).toBe("public");
    expect(classifyIpOrHost("2606:4700:4700::1111")).toBe("public");

    // 2. SyncStore corrupt file fault isolation + disk revision persistence (no overwrite to rev 1)
    const storeDir = await fs.mkdtemp(path.join(os.tmpdir(), "terminvox-sync-iso-"));
    try {
      const store1 = new SyncStore(storeDir);
      await store1.init();
      const vk = generateVaultKey();
      const blob = encryptPayload(vk, { ok: 1 }, "v1:r1");
      const rev1 = await store1.pushEnvelope("v1", { vaultId: "v1", recordId: "r1", revision: 1, hlc: "1:0:a", blob }, "tenantA");
      expect(rev1).toBe(1);
      // Plant a corrupt JSON file that sorts alphabetically before tenantA's file
      await fs.writeFile(path.join(storeDir, "sync", "000_corrupt.json"), "{broken json!!!", "utf8");
      const store2 = new SyncStore(storeDir);
      await store2.init();
      expect(store2.pullEnvelopes("v1", 0, "tenantA").latestRevision).toBe(1);
      const rev2 = await store2.pushEnvelope("v1", { vaultId: "v1", recordId: "r2", revision: 2, hlc: "2:0:a", blob }, "tenantA");
      expect(rev2).toBe(2);

      // Verify per-scope vault quota does not evict tenantA
      for (let i = 0; i < 64; i++) {
        await store2.pushEnvelope(`vb_${i}`, { vaultId: `vb_${i}`, recordId: "r", revision: 1, hlc: "1:0:b", blob }, "tenantB");
      }
      await expect(
        store2.pushEnvelope("vb_overflow", { vaultId: "vb_overflow", recordId: "r", revision: 1, hlc: "1:0:b", blob }, "tenantB")
      ).rejects.toThrow(/quota exceeded/);
      expect(store2.pullEnvelopes("v1", 0, "tenantA").latestRevision).toBe(2);
    } finally {
      await fs.rm(storeDir, { recursive: true, force: true });
    }

    // 3. Multiplayer leave stops streaming subsequent terminal output to the unsubscribed WS
    const baseUrl = `http://127.0.0.1:${gatewayPort}`;
    const tr = new WsBridgeTransport(baseUrl);
    const sid = `sess_mp_leave_${Date.now()}`;
    try {
      await tr.openLocalShell({ sessionId: sid, shell: "auto" });
      const roomRes = await fetch(`${baseUrl}/api/multiplayer/rooms`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: sid, mode: "read-only" }),
      });
      const { roomId } = (await roomRes.json()) as { roomId: string };
      const { WebSocket: WsClient } = await import("ws");
      const receivedAfterLeave: string[] = [];
      let left = false;
      await new Promise<void>((resolve, reject) => {
        const ws = new WsClient(`${baseUrl.replace("http", "ws")}/ws`, { headers: { Origin: baseUrl } });
        ws.on("open", () => {
          ws.send(JSON.stringify({ type: "multiplayer-join", roomId }));
        });
        ws.on("message", (buf) => {
          const msg = JSON.parse(String(buf)) as { type: string; roomId?: string; data?: string };
          if (msg.type === "multiplayer-meta" && msg.roomId === roomId && !left) {
            left = true;
            ws.send(JSON.stringify({ type: "multiplayer-leave", roomId }));
            setTimeout(() => {
              tr.writeTerminal(sid, "echo AFTER_LEAVE_SENTINEL_99\r");
              setTimeout(() => {
                ws.close();
                resolve();
              }, 350);
            }, 100);
          } else if (left && msg.type === "multiplayer-data" && msg.roomId === roomId && msg.data) {
            receivedAfterLeave.push(msg.data);
          }
        });
        ws.on("error", reject);
      });
      expect(receivedAfterLeave.join("")).not.toContain("AFTER_LEAVE_SENTINEL_99");
    } finally {
      await tr.closeSession(sid).catch(() => {});
      tr.dispose();
    }
  });

  it("Sprint 2 P1: extracts real host key type, prevents stale session exit race, guards SFTP self-copy, fixes CRLF split, hardens auth/vault/ETag", async () => {
    // 1. CRLF chunk-split preservation ("hello\r" + "\nworld" -> "hello\r\nworld")
    const norm = createCrLfNormalizer();
    expect(norm("hello\r", "out") + norm("\nworld\n", "out")).toBe("hello\r\nworld\r\n");

    // 2. Real host-key algorithm, rapid same-sessionId reconnect race, and SFTP self-copy guard
    const baseUrl = `http://127.0.0.1:${gatewayPort}`;
    const tr = new WsBridgeTransport(baseUrl);
    const sid = `sess_race_${Date.now()}`;
    const exitEvents: string[] = [];
    const unsub = tr.onEvent((ev) => {
      if (ev.type === "exit" && ev.sessionId === sid) exitEvents.push(ev.sessionId);
    });
    const hostReq = {
      address: "127.0.0.1",
      port: sshPort,
      username: "ops",
      privateKeyPem: clientKeys.privateKeyPem,
      expectedFingerprintSha256: serverHostFp,
      trustOnFirstUse: false,
    };
    try {
      const info1 = await tr.openSsh({ sessionId: sid, host: hostReq, cols: 80, rows: 24 });
      expect(info1.keyType).toBe("ssh-ed25519");

      // Rapidly replace session A with session B using the same sessionId
      const info2 = await tr.openSsh({ sessionId: sid, host: hostReq, cols: 80, rows: 24 });
      expect(info2.keyType).toBe("ssh-ed25519");
      await new Promise((r) => setTimeout(r, 250));
      // Stale session A finalize must NOT emit exit or kill session B
      expect(exitEvents).toHaveLength(0);
      const listing = await tr.sftpList(sid, "/");
      expect(listing.entries.some((e) => e.name === "hello.txt")).toBe(true);

      // SFTP self-copy must fail BEFORE truncating /hello.txt
      await expect(tr.sftpTransferRemoteToRemote(sid, "/hello.txt", sid, "/hello.txt")).rejects.toThrow(/совпадают/);
      const intact = await tr.sftpReadFile(sid, "/hello.txt");
      expect(intact.content).toBe("terminvox-initial-file");

      // uploadLocal + downloadLocal atomic round-trip
      const localTmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "terminvox-sftp-rt-"));
      try {
        const srcLocal = path.join(localTmpDir, "up.txt");
        const dstLocal = path.join(localTmpDir, "down.txt");
        await fs.writeFile(srcLocal, "atomic-sftp-roundtrip-ok", "utf8");
        const upRes = await tr.sftpUploadLocal(sid, srcLocal, "/up-rt.txt");
        expect(upRes.bytes).toBeGreaterThan(0);
        const dlRes = await tr.sftpDownloadLocal(sid, "/up-rt.txt", dstLocal);
        expect(dlRes.bytes).toBeGreaterThan(0);
        expect(await fs.readFile(dstLocal, "utf8")).toBe("atomic-sftp-roundtrip-ok");
      } finally {
        await fs.rm(localTmpDir, { recursive: true, force: true });
      }
    } finally {
      unsub();
      await tr.closeSession(sid).catch(() => {});
      tr.dispose();
    }

    // 3. Isolated server: reg rate-limit persists across success, X-Real-IP ignored, case-insensitive bearer, PUT /api/vault Zod, ETag 304
    const prevTrust = process.env.TERMINVOX_TRUST_PROXY;
    const prevStatic = process.env.TERMINVOX_STATIC_DIR;
    const prevProxyHeader = process.env.TERMINVOX_PROXY_IP_HEADER;
    const isoDir = await fs.mkdtemp(path.join(os.tmpdir(), "terminvox-s2-iso-"));
    const staticDir = path.join(isoDir, "static");
    await fs.mkdir(staticDir, { recursive: true });
    await fs.writeFile(path.join(staticDir, "index.html"), "<html>ok</html>", "utf8");
    process.env.TERMINVOX_TRUST_PROXY = "1";
    delete process.env.TERMINVOX_PROXY_IP_HEADER;
    process.env.TERMINVOX_STATIC_DIR = staticDir;
    const gwIso = await createGatewayServer(isoDir);
    await new Promise<void>((resolve) => gwIso.server.listen(0, "127.0.0.1", resolve));
    const isoPort = (gwIso.server.address() as net.AddressInfo).port;
    const isoUrl = `http://127.0.0.1:${isoPort}`;
    try {
      // Static ETag -> 304 Not Modified
      const st1 = await fetch(`${isoUrl}/`);
      expect(st1.status).toBe(200);
      const etag = st1.headers.get("etag");
      expect(etag).toBeTruthy();
      const st2 = await fetch(`${isoUrl}/`, { headers: { "If-None-Match": etag! } });
      expect(st2.status).toBe(304);

      // PUT /api/vault rejects malformed blob
      const badVault = await fetch(`${isoUrl}/api/vault`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ saltB64: "short", blob: { bogus: true } }),
      });
      expect(badVault.status).toBe(400);

      // Spoofed X-Real-IP is ignored by default when TERMINVOX_PROXY_IP_HEADER is unset; 11th register hits 429
      let firstToken = "";
      let hit429 = false;
      for (let i = 0; i < 12; i++) {
        const reg = await fetch(`${isoUrl}/api/auth/register`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Real-IP": `203.0.113.${i + 1}`,
            "X-Forwarded-For": "198.51.100.77",
          },
          body: JSON.stringify({
            email: `user${i}@terminvox.dev`,
            password: "ValidPassword#123",
          }),
        });
        if (i === 0 && reg.status === 200) {
          firstToken = ((await reg.json()) as { token: string }).token;
        }
        if (reg.status === 429) {
          hit429 = true;
          break;
        }
      }
      expect(hit429).toBe(true);
      expect(firstToken).toBeTruthy();

      // Case-insensitive RFC 9110 `bearer <token>` scheme
      const meRes = await fetch(`${isoUrl}/api/auth/me`, {
        headers: { Authorization: `bearer ${firstToken}` },
      });
      expect(meRes.status).toBe(200);
    } finally {
      gwIso.server.closeAllConnections?.();
      await gwIso.closeAll();
      await fs.rm(isoDir, { recursive: true, force: true });
      if (prevTrust === undefined) delete process.env.TERMINVOX_TRUST_PROXY;
      else process.env.TERMINVOX_TRUST_PROXY = prevTrust;
      if (prevStatic === undefined) delete process.env.TERMINVOX_STATIC_DIR;
      else process.env.TERMINVOX_STATIC_DIR = prevStatic;
      if (prevProxyHeader === undefined) delete process.env.TERMINVOX_PROXY_IP_HEADER;
      else process.env.TERMINVOX_PROXY_IP_HEADER = prevProxyHeader;
    }
  });

  it("Sprint 4: streams binary SFTP uploads and downloads with safe headers and directory rejection", async () => {
    const transport = new WsBridgeTransport(`http://127.0.0.1:${gatewayPort}`);
    await transport.openSsh({
      sessionId: "sftp-stream-1",
      host: {
        address: "127.0.0.1",
        port: sshPort,
        username: "deploy",
        privateKeyPem: clientKeys.privateKeyPem,
        trustOnFirstUse: true,
      },
    });
    try {
      const payload = Buffer.alloc(65536);
      for (let i = 0; i < payload.length; i += 1) {
        payload[i] = (i * 31 + 7) & 0xff;
      }

      const upRes = await transport.sftpUploadBlob("sftp-stream-1", "/stream-test.bin", payload);
      expect(upRes.bytes).toBe(payload.length);

      const dlBlob = await transport.sftpDownloadBlob("sftp-stream-1", "/stream-test.bin");
      const dlBuf = Buffer.from(await dlBlob.arrayBuffer());
      expect(dlBuf.equals(payload)).toBe(true);

      // Verify response headers directly
      const rawDl = await fetch(
        `http://127.0.0.1:${gatewayPort}/api/sftp/download-stream?sessionId=sftp-stream-1&path=${encodeURIComponent("/stream-test.bin")}`
      );
      expect(rawDl.status).toBe(200);
      expect(rawDl.headers.get("x-content-type-options")).toBe("nosniff");
      expect(rawDl.headers.get("content-disposition")).toContain("attachment;");
      expect(rawDl.headers.get("content-disposition")).toContain("stream-test.bin");
      await rawDl.arrayBuffer();

      // Reject downloading a directory
      const dirDl = await fetch(
        `http://127.0.0.1:${gatewayPort}/api/sftp/download-stream?sessionId=sftp-stream-1&path=${encodeURIComponent("/")}`
      );
      expect(dirDl.status).toBeGreaterThanOrEqual(400);

      // Unknown session -> 404
      const missingDl = await fetch(
        `http://127.0.0.1:${gatewayPort}/api/sftp/download-stream?sessionId=missing-sess&path=${encodeURIComponent("/stream-test.bin")}`
      );
      expect(missingDl.status).toBe(404);

      await transport.sftpDelete("sftp-stream-1", "/stream-test.bin", false);
    } finally {
      await transport.closeSession("sftp-stream-1").catch(() => {});
      transport.dispose();
    }
  });

  it("Sprint 8: echoes valid X-Request-Id, sanitizes invalid IDs, protects /api/metrics, and resolves local symlink targets", async () => {
    // 1. Valid vs invalid X-Request-Id
    const okReqId = await fetch(`http://127.0.0.1:${gatewayPort}/api/health`, {
      headers: { "X-Request-Id": "req-abc_123.test" },
    });
    expect(okReqId.status).toBe(200);
    expect(okReqId.headers.get("x-request-id")).toBe("req-abc_123.test");

    const badReqId = await fetch(`http://127.0.0.1:${gatewayPort}/api/health`, {
      headers: { "X-Request-Id": "bad id with spaces!@#" },
    });
    expect(badReqId.status).toBe(200);
    const fallbackId = badReqId.headers.get("x-request-id") || "";
    expect(fallbackId).not.toBe("bad id with spaces!@#");
    expect(/^[0-9a-f-]{36}$/i.test(fallbackId)).toBe(true);

    // 2. /api/metrics on open gateway returns valid shape
    const openMetrics = await fetch(`http://127.0.0.1:${gatewayPort}/api/metrics`);
    expect(openMetrics.status).toBe(200);
    const mJson = (await openMetrics.json()) as {
      ok: boolean;
      version: string;
      uptimeSec: number;
      memoryRssMb: number;
      scopeSessions: number;
      activeTunnels: number;
      wsClients: number;
    };
    expect(mJson.ok).toBe(true);
    expect(mJson.version).toBe(APP_VERSION);
    expect(mJson.uptimeSec).toBeGreaterThanOrEqual(0);
    expect(mJson.memoryRssMb).toBeGreaterThan(0);

    // 3. /api/metrics requires auth when TERMINVOX_REQUIRE_AUTH=1
    const isoDir = await fs.mkdtemp(path.join(os.tmpdir(), "tvx-s8-metrics-"));
    const prevReqAuth = process.env.TERMINVOX_REQUIRE_AUTH;
    process.env.TERMINVOX_REQUIRE_AUTH = "1";
    const gwAuth = await createGatewayServer(isoDir);
    try {
      await new Promise<void>((resolve) => gwAuth.server.listen(0, "127.0.0.1", resolve));
      const addr = gwAuth.server.address() as { port: number };
      const authUrl = `http://127.0.0.1:${addr.port}`;

      const unauth = await fetch(`${authUrl}/api/metrics`);
      expect(unauth.status).toBe(401);

      const reg = await fetch(`${authUrl}/api/auth/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "s8@example.com", password: "StrongPassword123!" }),
      });
      expect(reg.status).toBe(200);
      const { token } = (await reg.json()) as { token: string };
      const authed = await fetch(`${authUrl}/api/metrics`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(authed.status).toBe(200);
      expect(((await authed.json()) as { ok: boolean }).ok).toBe(true);
    } finally {
      gwAuth.server.closeAllConnections?.();
      await gwAuth.closeAll();
      await fs.rm(isoDir, { recursive: true, force: true });
      if (prevReqAuth === undefined) delete process.env.TERMINVOX_REQUIRE_AUTH;
      else process.env.TERMINVOX_REQUIRE_AUTH = prevReqAuth;
    }

    // 4. Local symlink target resolution (gracefully skip if OS denies symlink privilege)
    const linkDir = await fs.mkdtemp(path.join(os.tmpdir(), "tvx-s8-sym-"));
    try {
      const targetFile = path.join(linkDir, "real.txt");
      const linkPath = path.join(linkDir, "link.txt");
      await fs.writeFile(targetFile, "symlink-body", "utf8");
      let created = false;
      try {
        await fs.symlink(targetFile, linkPath, "file");
        created = true;
      } catch {
        // Windows without Developer Mode/admin denies symlink creation
      }
      if (created) {
        const listRes = await fetch(`http://127.0.0.1:${gatewayPort}/api/local-fs/list`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ path: linkDir }),
        });
        expect(listRes.status).toBe(200);
        const data = (await listRes.json()) as { entries: Array<{ name: string; isSymlink: boolean; symlinkTarget?: string }> };
        const linkEntry = data.entries.find((e) => e.name === "link.txt");
        expect(linkEntry?.isSymlink).toBe(true);
        expect(linkEntry?.symlinkTarget).toBe(targetFile);
      }
    } finally {
      await fs.rm(linkDir, { recursive: true, force: true });
    }
  });

  it("Wave B: recursive SFTP folder transfer, symlink skip, transfer cancellation, and VoxPulse Fleet", async () => {
    const tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), "tvx-waveb-"));
    const srcDir = path.join(tmpBase, "src-dir");
    const dstDir = path.join(tmpBase, "dst-dir");
    await fs.mkdir(path.join(srcDir, "nested"), { recursive: true });
    await fs.writeFile(path.join(srcDir, "root.txt"), "hello-root-waveb", "utf8");
    await fs.writeFile(path.join(srcDir, "nested", "deep.bin"), Buffer.from([1, 2, 3, 4, 5, 250]));
    let symlinkCreated = false;
    try {
      await fs.symlink(path.join(srcDir, "root.txt"), path.join(srcDir, "skip-me.lnk"), "file");
      symlinkCreated = true;
    } catch {
      // Windows without symlink privilege
    }

    const transport = new WsBridgeTransport(`http://127.0.0.1:${gatewayPort}`, null);
    try {
      await transport.openSsh({
        sessionId: "waveb-sftp-1",
        host: {
          address: "127.0.0.1",
          port: sshPort,
          username: "dev",
          privateKeyPem: clientKeys.privateKeyPem,
          expectedFingerprintSha256: serverHostFp,
        },
      });

      // 1. Upload nested local dir -> remote (skips symlink if created)
      const upRes = await transport.sftpUploadDirLocal("waveb-sftp-1", srcDir, "/wb-up", {
        transferId: "tx_wb_upload",
      });
      expect(upRes.files).toBe(2);
      expect(upRes.dirs).toBe(2);
      expect(upRes.bytes).toBe(Buffer.byteLength("hello-root-waveb") + 6);
      if (symlinkCreated) {
        expect(upRes.skippedSymlinks).toBe(1);
      }
      expect(virtualFiles.has("/wb-up/skip-me.lnk")).toBe(false);

      // 2. Remote -> Remote folder copy + self-containment guard
      await expect(
        transport.sftpTransferDirRemoteToRemote("waveb-sftp-1", "/wb-up", "waveb-sftp-1", "/wb-up/sub")
      ).rejects.toThrow(/самой себя/);

      const r2rRes = await transport.sftpTransferDirRemoteToRemote("waveb-sftp-1", "/wb-up", "waveb-sftp-1", "/wb-r2r");
      expect(r2rRes.files).toBe(2);
      expect(r2rRes.dirs).toBe(2);

      // 3. Download remote dir -> fresh local dir and verify byte equality
      const dlRes = await transport.sftpDownloadDirLocal("waveb-sftp-1", "/wb-r2r", dstDir, {
        transferId: "tx_wb_download",
      });
      expect(dlRes.files).toBe(2);
      expect(dlRes.dirs).toBe(2);
      expect(await fs.readFile(path.join(dstDir, "root.txt"), "utf8")).toBe("hello-root-waveb");
      expect(Array.from(await fs.readFile(path.join(dstDir, "nested", "deep.bin")))).toEqual([1, 2, 3, 4, 5, 250]);

      // 4. Cancel unknown transfer returns { ok: true, cancelled: false }
      const cancelUnknown = await transport.sftpCancelTransfer("tx_nonexistent_123");
      expect(cancelUnknown).toEqual({ ok: true, cancelled: false });

      // 5. VoxPulse Fleet (active session + ephemeral host)
      const fleet = await transport.fetchVoxPulseFleet([
        { hostId: "h-live", label: "live-node", sessionId: "waveb-sftp-1" },
        {
          hostId: "h-eph",
          label: "ephemeral-node",
          host: {
            address: "127.0.0.1",
            port: sshPort,
            username: "dev",
            privateKeyPem: clientKeys.privateKeyPem,
            expectedFingerprintSha256: serverHostFp,
          },
        },
      ]);
      expect(fleet.items).toHaveLength(2);
      const liveItem = fleet.items.find((i) => i.hostId === "h-live");
      const ephItem = fleet.items.find((i) => i.hostId === "h-eph");
      expect(liveItem?.ok).toBe(true);
      expect(liveItem?.source).toBe("session");
      expect(liveItem?.metrics?.cpuPercent).toBe(42.5);
      expect(liveItem?.metrics?.memUsedMb).toBe(512);
      expect(liveItem?.metrics?.diskUsedPercent).toBe(68);
      expect(liveItem?.metrics?.loadAvg).toBe("0.42 0.31 0.25");
      expect(liveItem?.metrics?.containers[0]?.name).toBe("nginx");
      expect(ephItem?.ok).toBe(true);
      expect(ephItem?.source).toBe("ephemeral");
      expect(ephItem?.metrics?.cpuPercent).toBe(42.5);

      // 6. Cross-scope cancel is rejected with 403 when auth is enabled
      const isoDir = await fs.mkdtemp(path.join(os.tmpdir(), "tvx-wb-auth-"));
      const prevReqAuth = process.env.TERMINVOX_REQUIRE_AUTH;
      process.env.TERMINVOX_REQUIRE_AUTH = "1";
      const gwAuth = await createGatewayServer(isoDir);
      try {
        await new Promise<void>((resolve) => gwAuth.server.listen(0, "127.0.0.1", resolve));
        const authUrl = `http://127.0.0.1:${(gwAuth.server.address() as net.AddressInfo).port}`;
        const regA = await (
          await fetch(`${authUrl}/api/auth/register`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: "wba@example.com", password: "StrongPassword123!" }),
          })
        ).json() as { token: string };
        const regB = await (
          await fetch(`${authUrl}/api/auth/register`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: "wbb@example.com", password: "StrongPassword123!" }),
          })
        ).json() as { token: string };

        // Register a fake active transfer owned by user A directly in sftpManager to test cross-scope 403
        const txA = await fetch(`${authUrl}/api/sessions/ssh`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${regA.token}` },
          body: JSON.stringify({
            sessionId: "wb-owner-a",
            host: {
              address: "127.0.0.1",
              port: sshPort,
              username: "dev",
              privateKeyPem: clientKeys.privateKeyPem,
              expectedFingerprintSha256: serverHostFp,
            },
          }),
        });
        expect(txA.status).toBe(200);

        const crossPulse = await fetch(`${authUrl}/api/pulse/fleet`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${regB.token}` },
          body: JSON.stringify({
            targets: [{ hostId: "h-cross", label: "cross", sessionId: "wb-owner-a" }],
          }),
        });
        expect(crossPulse.status).toBe(403);
      } finally {
        gwAuth.server.closeAllConnections?.();
        await gwAuth.closeAll();
        await fs.rm(isoDir, { recursive: true, force: true });
        if (prevReqAuth === undefined) delete process.env.TERMINVOX_REQUIRE_AUTH;
        else process.env.TERMINVOX_REQUIRE_AUTH = prevReqAuth;
      }
    } finally {
      await transport.closeSession("waveb-sftp-1").catch(() => {});
      transport.dispose();
      await fs.rm(tmpBase, { recursive: true, force: true });
      for (const p of Array.from(virtualFiles.keys())) {
        if (p.startsWith("/wb-up/") || p.startsWith("/wb-r2r/")) virtualFiles.delete(p);
      }
      for (const d of Array.from(virtualDirs)) {
        if (d === "/wb-up" || d.startsWith("/wb-up/") || d === "/wb-r2r" || d.startsWith("/wb-r2r/")) {
          virtualDirs.delete(d);
        }
      }
    }
  });

  it("Wave C: enforces Team Vaults E2EE (X25519 wrap, Ed25519 signature check, RBAC, stale keyVersion 409, and key rotation on removal)", async () => {
    const isoDir = await fs.mkdtemp(path.join(os.tmpdir(), "tvx-wc-team-"));
    const prevReqAuth = process.env.TERMINVOX_REQUIRE_AUTH;
    process.env.TERMINVOX_REQUIRE_AUTH = "1";
    const gw = await createGatewayServer(isoDir);
    await new Promise<void>((resolve) => gw.server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${(gw.server.address() as net.AddressInfo).port}`;

    const aliceTr = new WsBridgeTransport(url);
    const bobTr = new WsBridgeTransport(url);
    const charlieTr = new WsBridgeTransport(url);

    try {
      const regAlice = await aliceTr.authRegister({ email: "alice-team@example.com", password: "StrongPassword123!" });
      const regBob = await bobTr.authRegister({ email: "bob-team@example.com", password: "StrongPassword123!" });
      const regCharlie = await charlieTr.authRegister({ email: "charlie-team@example.com", password: "StrongPassword123!" });

      const aliceKp = generateTeamKeypair();
      const bobKp = generateTeamKeypair();
      const charlieKp = generateTeamKeypair();

      await aliceTr.teamRegisterPublicKeys({
        x25519PublicB64: aliceKp.x25519PublicB64,
        ed25519PublicB64: aliceKp.ed25519PublicB64,
      });
      await bobTr.teamRegisterPublicKeys({
        x25519PublicB64: bobKp.x25519PublicB64,
        ed25519PublicB64: bobKp.ed25519PublicB64,
      });
      await charlieTr.teamRegisterPublicKeys({
        x25519PublicB64: charlieKp.x25519PublicB64,
        ed25519PublicB64: charlieKp.ed25519PublicB64,
      });

      const vaultId = "team_0123456789abcdef";
      const keyV1 = generateVaultKey();
      const seal = (
        key: Uint8Array,
        keyVersion: number,
        kp: typeof aliceKp,
        hosts: Array<Record<string, unknown>>,
        hlc: string
      ) => {
        const content = {
          version: 1 as const,
          hosts,
          groups: [],
          snippets: [],
          tunnels: [],
          updatedAt: Date.now(),
        };
        const blob = encryptPayload(key, content, `team-vault:${vaultId}:kv${keyVersion}`);
        const digest = buildTeamEnvelopeDigest(vaultId, keyVersion, hlc, blob);
        const signatureB64 = signEnvelopeDigest(kp.ed25519PrivateB64, digest);
        return {
          vaultId,
          recordId: `kv${keyVersion}`,
          revision: 0,
          hlc,
          senderPubB64: kp.ed25519PublicB64,
          signatureB64,
          blob,
        };
      };

      const initEnv = seal(keyV1, 1, aliceKp, [], "100:0:alice");
      const created = await aliceTr.teamCreateVault({
        vaultId,
        name: "Core Infra",
        ownerWrappedKey: wrapVaultKeyForMember(keyV1, aliceKp.x25519PublicB64, vaultId),
        initialEnvelope: initEnv,
      });
      expect(created.vault.id).toBe(vaultId);
      expect(created.vault.keyVersion).toBe(1);

      // Invite Bob (editor) and Charlie (connect-only)
      const bobKeys = await aliceTr.teamLookupUserByEmail("bob-team@example.com");
      const charlieKeys = await aliceTr.teamLookupUserByEmail("charlie-team@example.com");
      await aliceTr.teamInviteMember(vaultId, {
        email: bobKeys.email,
        role: "editor",
        wrappedKey: wrapVaultKeyForMember(keyV1, bobKeys.x25519PublicB64, vaultId),
      });
      await aliceTr.teamInviteMember(vaultId, {
        email: charlieKeys.email,
        role: "connect-only",
        wrappedKey: wrapVaultKeyForMember(keyV1, charlieKeys.x25519PublicB64, vaultId),
      });

      const sharedHost = {
        id: "thost_aabbccdd",
        vaultId,
        groupId: null,
        label: "eu-prod-1",
        address: "198.51.100.42",
        port: 22,
        username: "deploy",
        protocol: "ssh",
        environment: "prod",
        tags: [],
        notes: "",
        legacyKex: false,
        agentForwarding: false,
        keepAliveSec: 15,
        updatedAt: 200,
        hlc: "200:0:bob",
      };

      // 1. Tampered signature -> 400
      const validBobEnv = seal(keyV1, 1, bobKp, [sharedHost], "200:0:bob");
      const tamperedRes = await fetch(`${url}/api/team/vaults/${vaultId}/push`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${regBob.token}` },
        body: JSON.stringify({
          keyVersion: 1,
          envelope: { ...validBobEnv, signatureB64: signEnvelopeDigest(bobKp.ed25519PrivateB64, "bad-digest") },
        }),
      });
      expect(tamperedRes.status).toBe(400);

      // 2. Charlie (connect-only) push -> 403
      const charlieEnv = seal(keyV1, 1, charlieKp, [sharedHost], "201:0:charlie");
      const charliePushRes = await fetch(`${url}/api/team/vaults/${vaultId}/push`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${regCharlie.token}` },
        body: JSON.stringify({ keyVersion: 1, envelope: charlieEnv }),
      });
      expect(charliePushRes.status).toBe(403);

      // 3. Stale keyVersion -> 409
      const staleRes = await fetch(`${url}/api/team/vaults/${vaultId}/push`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${regBob.token}` },
        body: JSON.stringify({ keyVersion: 99, envelope: validBobEnv }),
      });
      expect(staleRes.status).toBe(409);

      // 4. Bob (editor) pushes valid signed envelope
      const bobPush = await bobTr.teamPushEnvelope(vaultId, validBobEnv, 1);
      expect(bobPush.revision).toBeGreaterThanOrEqual(2);

      // 5. Alice removes Bob with kv2 key rotation
      const keyV2 = generateVaultKey();
      const envV2 = seal(keyV2, 2, aliceKp, [sharedHost], "300:0:alice");
      const removed = await aliceTr.teamRemoveMember(vaultId, regBob.user.id, {
        keyVersion: 2,
        wrappedKeysByUserId: {
          [regAlice.user.id]: wrapVaultKeyForMember(keyV2, aliceKp.x25519PublicB64, vaultId),
          [regCharlie.user.id]: wrapVaultKeyForMember(keyV2, charlieKp.x25519PublicB64, vaultId),
        },
        envelope: envV2,
      });
      expect(removed.vault?.keyVersion).toBe(2);
      expect(removed.vault?.members.some((m) => m.userId === regBob.user.id)).toBe(false);

      // 6. Bob no longer sees vault and old kv1 key cannot decrypt kv2 blob
      const bobList = await bobTr.teamListVaults();
      expect(bobList.vaults).toHaveLength(0);
      expect(() =>
        decryptPayload(keyV1, envV2.blob, `team-vault:${vaultId}:kv2`, TeamVaultContentSchema)
      ).toThrow();

      // 7. Charlie unwraps kv2 and decrypts shared host
      const charlieList = await charlieTr.teamListVaults();
      expect(charlieList.vaults).toHaveLength(1);
      const cv = charlieList.vaults[0];
      expect(cv.keyVersion).toBe(2);
      const charlieKeyV2 = unwrapVaultKeyForMember(cv.myWrappedKey, charlieKp.x25519PrivateB64, vaultId);
      const decoded = decryptPayload(charlieKeyV2, cv.latestEnvelope!.blob, `team-vault:${vaultId}:kv2`, TeamVaultContentSchema);
      expect(decoded.hosts[0]?.label).toBe("eu-prod-1");

      // 8. Owner deletes vault
      await aliceTr.teamDeleteVault(vaultId);
      expect((await aliceTr.teamListVaults()).vaults).toHaveLength(0);
      expect((await charlieTr.teamListVaults()).vaults).toHaveLength(0);
    } finally {
      aliceTr.dispose();
      bobTr.dispose();
      charlieTr.dispose();
      gw.server.closeAllConnections?.();
      await gw.closeAll();
      await fs.rm(isoDir, { recursive: true, force: true });
      if (prevReqAuth === undefined) delete process.env.TERMINVOX_REQUIRE_AUTH;
      else process.env.TERMINVOX_REQUIRE_AUTH = prevReqAuth;
    }
  });
});
