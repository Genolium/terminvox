import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { SFTPWrapper } from "ssh2";
import type { SftpEntry, TerminalServerEvent } from "@terminvox/transport";
import { execSshCommand, type SshManager } from "./sshManager.js";

function toOctal(mode: number): string {
  return "0" + (mode & 0o777).toString(8).padStart(3, "0");
}

function joinPosix(base: string, name: string): string {
  if (!base || base === ".") return name;
  return base.endsWith("/") ? `${base}${name}` : `${base}/${name}`;
}

export class SftpManager {
  private sftpCache = new Map<string, Promise<SFTPWrapper>>();
  private sshManager: SshManager;
  private emit: (ev: TerminalServerEvent) => void;

  constructor(sshManager: SshManager, emit: (ev: TerminalServerEvent) => void) {
    this.sshManager = sshManager;
    this.emit = emit;
  }

  private getSftp(sessionId: string): Promise<SFTPWrapper> {
    const existing = this.sftpCache.get(sessionId);
    if (existing) return existing;

    const session = this.sshManager.getSession(sessionId);
    if (!session) {
      throw new Error(`Active SSH session not found: ${sessionId}`);
    }

    const promise = new Promise<SFTPWrapper>((resolve, reject) => {
      session.client.sftp((err, sftp) => {
        if (err) {
          this.sftpCache.delete(sessionId);
          reject(err);
        } else {
          sftp.on("close", () => this.sftpCache.delete(sessionId));
          resolve(sftp);
        }
      });
    });

    this.sftpCache.set(sessionId, promise);
    return promise;
  }

  async listRemote(sessionId: string, remotePath: string): Promise<{ path: string; entries: SftpEntry[] }> {
    const sftp = await this.getSftp(sessionId);
    const resolvedPath = await new Promise<string>((resolve) => {
      sftp.realpath(remotePath || ".", (err, abs) => resolve(err ? remotePath || "/" : abs));
    });

    const list = await new Promise<Array<{ filename: string; attrs: { mode: number; size: number; uid: number; gid: number; mtime: number } }>>(
      (resolve, reject) => {
        sftp.readdir(resolvedPath, (err, items) => {
          if (err) reject(err);
          else resolve(items as never);
        });
      }
    );

    const entries: SftpEntry[] = list
      .filter((item) => item.filename !== "." && item.filename !== "..")
      .map((item) => {
        const mode = item.attrs.mode;
        const isDir = (mode & 0o170000) === 0o040000;
        const isLink = (mode & 0o170000) === 0o120000;
        return {
          name: item.filename,
          path: joinPosix(resolvedPath, item.filename),
          isDirectory: isDir,
          isSymlink: isLink,
          size: item.attrs.size,
          mode,
          modeOctal: toOctal(mode),
          uid: item.attrs.uid,
          gid: item.attrs.gid,
          mtimeMs: item.attrs.mtime * 1000,
        };
      })
      .sort((a, b) => Number(b.isDirectory) - Number(a.isDirectory) || a.name.localeCompare(b.name));

    return { path: resolvedPath, entries };
  }

  async readRemoteFile(sessionId: string, remotePath: string): Promise<{ path: string; content: string }> {
    const sftp = await this.getSftp(sessionId);
    const content = await new Promise<string>((resolve, reject) => {
      const chunks: Buffer[] = [];
      const rs = sftp.createReadStream(remotePath);
      rs.on("data", (c: Buffer) => chunks.push(c));
      rs.on("error", reject);
      rs.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    });
    return { path: remotePath, content };
  }

  async writeRemoteFile(sessionId: string, remotePath: string, content: string, useSudo = false): Promise<void> {
    if (!useSudo) {
      const sftp = await this.getSftp(sessionId);
      await new Promise<void>((resolve, reject) => {
        const ws = sftp.createWriteStream(remotePath);
        ws.on("error", reject);
        ws.on("close", () => resolve());
        ws.end(Buffer.from(content, "utf8"));
      });
      return;
    }

    const session = this.sshManager.getSession(sessionId);
    if (!session) throw new Error("SSH session not found");
    const tmpPath = `/tmp/.terminvox-edit-${Date.now()}`;
    const sftp = await this.getSftp(sessionId);
    await new Promise<void>((resolve, reject) => {
      const ws = sftp.createWriteStream(tmpPath);
      ws.on("error", reject);
      ws.on("close", () => resolve());
      ws.end(Buffer.from(content, "utf8"));
    });
    const escapedTarget = remotePath.replace(/'/g, "'\\''");
    const res = await execSshCommand(session.client, `sudo mv '${tmpPath}' '${escapedTarget}'`);
    if (res.exitCode !== 0) {
      throw new Error(res.stderr || `sudo mv failed with code ${res.exitCode}`);
    }
  }

  async mkdir(sessionId: string, remotePath: string): Promise<void> {
    const sftp = await this.getSftp(sessionId);
    await new Promise<void>((resolve, reject) => {
      sftp.mkdir(remotePath, (err) => (err ? reject(err) : resolve()));
    });
  }

  async delete(sessionId: string, remotePath: string, isDir: boolean): Promise<void> {
    const sftp = await this.getSftp(sessionId);
    if (!isDir) {
      await new Promise<void>((resolve, reject) => {
        sftp.unlink(remotePath, (err) => (err ? reject(err) : resolve()));
      });
      return;
    }
    const listing = await this.listRemote(sessionId, remotePath);
    for (const child of listing.entries) {
      await this.delete(sessionId, child.path, child.isDirectory);
    }
    await new Promise<void>((resolve, reject) => {
      sftp.rmdir(remotePath, (err) => (err ? reject(err) : resolve()));
    });
  }

  async rename(sessionId: string, oldPath: string, newPath: string): Promise<void> {
    const sftp = await this.getSftp(sessionId);
    await new Promise<void>((resolve, reject) => {
      sftp.rename(oldPath, newPath, (err) => (err ? reject(err) : resolve()));
    });
  }

  async chmod(sessionId: string, remotePath: string, octalMode: string): Promise<void> {
    const sftp = await this.getSftp(sessionId);
    const numeric = Number.parseInt(octalMode, 8);
    await new Promise<void>((resolve, reject) => {
      sftp.chmod(remotePath, numeric, (err) => (err ? reject(err) : resolve()));
    });
  }

  async uploadLocal(sessionId: string, localPath: string, remotePath: string): Promise<{ bytes: number }> {
    const sftp = await this.getSftp(sessionId);
    const stat = await fsp.stat(localPath);
    const transferId = `tx_${Date.now()}`;
    const fileName = path.basename(localPath);
    let bytesSent = 0;

    await new Promise<void>((resolve, reject) => {
      const rs = fs.createReadStream(localPath);
      const ws = sftp.createWriteStream(remotePath);
      rs.on("data", (chunk: string | Buffer) => {
        bytesSent += typeof chunk === "string" ? Buffer.byteLength(chunk) : chunk.length;
        this.emit({
          type: "transfer",
          transferId,
          fileName,
          bytesSent,
          totalBytes: stat.size,
          status: "running",
        });
      });
      rs.on("error", reject);
      ws.on("error", reject);
      ws.on("close", () => {
        this.emit({
          type: "transfer",
          transferId,
          fileName,
          bytesSent: stat.size,
          totalBytes: stat.size,
          status: "done",
        });
        resolve();
      });
      rs.pipe(ws);
    });

    return { bytes: stat.size };
  }

  async downloadLocal(sessionId: string, remotePath: string, localPath: string): Promise<{ bytes: number }> {
    const sftp = await this.getSftp(sessionId);
    const stat = await new Promise<{ size: number }>((resolve, reject) => {
      sftp.stat(remotePath, (err, st) => (err ? reject(err) : resolve(st)));
    });
    const transferId = `tx_${Date.now()}`;
    const fileName = path.basename(remotePath);
    let bytesSent = 0;

    await fsp.mkdir(path.dirname(localPath), { recursive: true });
    await new Promise<void>((resolve, reject) => {
      const rs = sftp.createReadStream(remotePath);
      const ws = fs.createWriteStream(localPath);
      rs.on("data", (chunk: string | Buffer) => {
        bytesSent += typeof chunk === "string" ? Buffer.byteLength(chunk) : chunk.length;
        this.emit({
          type: "transfer",
          transferId,
          fileName,
          bytesSent,
          totalBytes: stat.size,
          status: "running",
        });
      });
      rs.on("error", reject);
      ws.on("error", reject);
      ws.on("close", () => {
        this.emit({
          type: "transfer",
          transferId,
          fileName,
          bytesSent: stat.size,
          totalBytes: stat.size,
          status: "done",
        });
        resolve();
      });
      rs.pipe(ws);
    });

    return { bytes: stat.size };
  }

  /**
   * Direct Remote-to-Remote streaming across two distinct SSH/SFTP sessions without touching local disk.
   */
  async transferRemoteToRemote(
    srcSessionId: string,
    srcPath: string,
    dstSessionId: string,
    dstPath: string
  ): Promise<{ bytes: number }> {
    const [srcSftp, dstSftp] = await Promise.all([this.getSftp(srcSessionId), this.getSftp(dstSessionId)]);
    const stat = await new Promise<{ size: number }>((resolve, reject) => {
      srcSftp.stat(srcPath, (err, st) => (err ? reject(err) : resolve(st)));
    });
    const transferId = `tx_${Date.now()}`;
    const fileName = path.posix.basename(srcPath);
    let bytesSent = 0;

    await new Promise<void>((resolve, reject) => {
      const rs = srcSftp.createReadStream(srcPath);
      const ws = dstSftp.createWriteStream(dstPath);
      rs.on("data", (chunk: string | Buffer) => {
        bytesSent += typeof chunk === "string" ? Buffer.byteLength(chunk) : chunk.length;
        this.emit({
          type: "transfer",
          transferId,
          fileName,
          bytesSent,
          totalBytes: stat.size,
          status: "running",
        });
      });
      rs.on("error", reject);
      ws.on("error", reject);
      ws.on("close", () => {
        this.emit({
          type: "transfer",
          transferId,
          fileName,
          bytesSent: stat.size,
          totalBytes: stat.size,
          status: "done",
        });
        resolve();
      });
      rs.pipe(ws);
    });

    return { bytes: stat.size };
  }

  async listLocal(localPath?: string): Promise<{ path: string; entries: SftpEntry[] }> {
    const target = localPath ? path.resolve(localPath) : os.homedir();
    const dirents = await fsp.readdir(target, { withFileTypes: true });
    const entries: SftpEntry[] = [];

    for (const d of dirents) {
      const full = path.join(target, d.name);
      try {
        const st = await fsp.stat(full);
        entries.push({
          name: d.name,
          path: full,
          isDirectory: d.isDirectory(),
          isSymlink: d.isSymbolicLink(),
          size: st.size,
          mode: st.mode,
          modeOctal: toOctal(st.mode),
          uid: st.uid,
          gid: st.gid,
          mtimeMs: st.mtimeMs,
        });
      } catch {
        // Skip unreadable OS system entries (e.g. Windows junction locks)
      }
    }

    entries.sort((a, b) => Number(b.isDirectory) - Number(a.isDirectory) || a.name.localeCompare(b.name));
    return { path: target, entries };
  }
}
