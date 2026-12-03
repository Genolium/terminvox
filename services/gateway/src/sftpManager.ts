import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import type { SFTPWrapper } from "ssh2";
import type { SftpEntry, TerminalServerEvent } from "@terminvox/transport";
import { execSshCommand, type SshManager } from "./sshManager.js";

const MAX_READ_FILE_BYTES = 5 * 1024 * 1024;
const STAT_CONCURRENCY = 32;

function toOctal(mode: number): string {
  return "0" + (mode & 0o777).toString(8).padStart(3, "0");
}

function joinPosix(base: string, name: string): string {
  if (!base || base === ".") return name;
  return base.endsWith("/") ? `${base}${name}` : `${base}/${name}`;
}

function assertValidRemotePath(p: unknown, label = "remotePath"): string {
  if (typeof p !== "string" || p.length === 0 || p.length > 4096 || p.includes("\0")) {
    throw new Error(`Некорректный путь SFTP (${label})`);
  }
  return p;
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
          sftp.on("error", () => this.sftpCache.delete(sessionId));
          resolve(sftp);
        }
      });
    });

    this.sftpCache.set(sessionId, promise);
    return promise;
  }

  invalidateSession(sessionId: string): void {
    const pending = this.sftpCache.get(sessionId);
    if (!pending) return;
    this.sftpCache.delete(sessionId);
    void pending
      .then((sftp) => {
        try {
          sftp.end();
        } catch {
          // Ignore close errors
        }
      })
      .catch(() => {});
  }

  async listRemote(sessionId: string, remotePath: string): Promise<{ path: string; entries: SftpEntry[] }> {
    const safePath = remotePath ? assertValidRemotePath(remotePath) : ".";
    const sftp = await this.getSftp(sessionId);
    const resolvedPath = await new Promise<string>((resolve) => {
      sftp.realpath(safePath, (err, abs) => resolve(err ? (safePath === "." ? "/" : safePath) : abs));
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

  async readRemoteFile(
    sessionId: string,
    remotePath: string,
    encoding: "utf8" | "base64" = "utf8"
  ): Promise<{ path: string; content: string; encoding: "utf8" | "base64" }> {
    if (encoding !== "utf8" && encoding !== "base64") {
      throw new Error(`Неподдерживаемая кодировка чтения: ${String(encoding)}`);
    }
    const safePath = assertValidRemotePath(remotePath);
    const sftp = await this.getSftp(sessionId);
    const stat = await new Promise<{ size: number }>((resolve, reject) => {
      sftp.stat(safePath, (err, st) => (err ? reject(err) : resolve(st)));
    });
    if (stat.size > MAX_READ_FILE_BYTES) {
      throw new Error(`Файл слишком велик для встроенного редактора/передачи (${stat.size} байт; лимит ${MAX_READ_FILE_BYTES} байт).`);
    }

    const content = await new Promise<string>((resolve, reject) => {
      const chunks: Buffer[] = [];
      let total = 0;
      const rs = sftp.createReadStream(safePath);
      rs.on("data", (c: Buffer) => {
        total += c.length;
        if (total > MAX_READ_FILE_BYTES) {
          rs.destroy(new Error("File exceeded read limit"));
          return;
        }
        chunks.push(c);
      });
      rs.on("error", reject);
      rs.on("end", () => resolve(Buffer.concat(chunks).toString(encoding)));
    });
    return { path: safePath, content, encoding };
  }

  async writeRemoteFile(
    sessionId: string,
    remotePath: string,
    content: string,
    useSudo = false,
    encoding: "utf8" | "base64" = "utf8"
  ): Promise<void> {
    const safePath = assertValidRemotePath(remotePath);
    if (encoding !== "utf8" && encoding !== "base64") {
      throw new Error(`Неподдерживаемая кодировка записи: ${String(encoding)}`);
    }
    const buf = Buffer.from(content, encoding);
    if (!useSudo) {
      const sftp = await this.getSftp(sessionId);
      await new Promise<void>((resolve, reject) => {
        const ws = sftp.createWriteStream(safePath);
        ws.on("error", reject);
        ws.on("close", () => resolve());
        ws.end(buf);
      });
      return;
    }

    const session = this.sshManager.getSession(sessionId);
    if (!session) throw new Error("SSH session not found");
    // Unpredictable temp filename + 0600 mode prevents /tmp symlink/race attacks
    const tmpPath = `/tmp/.tvx-${crypto.randomBytes(12).toString("hex")}`;
    const sftp = await this.getSftp(sessionId);
    await new Promise<void>((resolve, reject) => {
      const ws = sftp.createWriteStream(tmpPath, { mode: 0o600 });
      ws.on("error", reject);
      ws.on("close", () => resolve());
      ws.end(buf);
    });
    const escapedTarget = safePath.replace(/'/g, "'\\''");
    try {
      const res = await execSshCommand(session.client, `sudo mv '${tmpPath}' '${escapedTarget}'`);
      if (res.exitCode !== 0) {
        throw new Error(res.stderr || `sudo mv failed with code ${res.exitCode}`);
      }
    } catch (err) {
      await execSshCommand(session.client, `rm -f '${tmpPath}'`).catch(() => {});
      throw err;
    }
  }

  async mkdir(sessionId: string, remotePath: string): Promise<void> {
    const safePath = assertValidRemotePath(remotePath);
    const sftp = await this.getSftp(sessionId);
    await new Promise<void>((resolve, reject) => {
      sftp.mkdir(safePath, (err) => (err ? reject(err) : resolve()));
    });
  }

  async delete(sessionId: string, remotePath: string, isDir: boolean, depth = 0): Promise<void> {
    if (depth > 64) {
      throw new Error("Превышена максимальная глубина рекурсивного удаления (64)");
    }
    const safePath = assertValidRemotePath(remotePath);
    const sftp = await this.getSftp(sessionId);
    // Check lstat so we never recursively descend through symlinks
    const lstatMode = await new Promise<number | null>((resolve) => {
      sftp.lstat(safePath, (err, st) => resolve(err ? null : st.mode));
    });
    const isSymlink = lstatMode !== null && (lstatMode & 0o170000) === 0o120000;
    if (!isDir || isSymlink) {
      await new Promise<void>((resolve, reject) => {
        sftp.unlink(safePath, (err) => (err ? reject(err) : resolve()));
      });
      return;
    }
    const listing = await this.listRemote(sessionId, safePath);
    for (const child of listing.entries) {
      await this.delete(sessionId, child.path, child.isDirectory && !child.isSymlink, depth + 1);
    }
    await new Promise<void>((resolve, reject) => {
      sftp.rmdir(safePath, (err) => (err ? reject(err) : resolve()));
    });
  }

  async rename(sessionId: string, oldPath: string, newPath: string): Promise<void> {
    const safeOld = assertValidRemotePath(oldPath, "oldPath");
    const safeNew = assertValidRemotePath(newPath, "newPath");
    const sftp = await this.getSftp(sessionId);
    await new Promise<void>((resolve, reject) => {
      sftp.rename(safeOld, safeNew, (err) => (err ? reject(err) : resolve()));
    });
  }

  async chmod(sessionId: string, remotePath: string, octalMode: string): Promise<void> {
    const safePath = assertValidRemotePath(remotePath);
    if (!/^[0-7]{3,4}$/.test(octalMode.trim())) {
      throw new Error(`Некорректный восьмеричный режим chmod: ${octalMode}`);
    }
    const sftp = await this.getSftp(sessionId);
    const numeric = Number.parseInt(octalMode, 8);
    await new Promise<void>((resolve, reject) => {
      sftp.chmod(safePath, numeric, (err) => (err ? reject(err) : resolve()));
    });
  }

  async uploadLocal(sessionId: string, localPath: string, remotePath: string): Promise<{ bytes: number }> {
    const safeRemote = assertValidRemotePath(remotePath);
    const sftp = await this.getSftp(sessionId);
    const stat = await fsp.stat(localPath);
    const transferId = `tx_${crypto.randomBytes(6).toString("hex")}`;
    const fileName = path.basename(localPath);
    let bytesSent = 0;

    const rs = fs.createReadStream(localPath);
    const ws = sftp.createWriteStream(safeRemote);
    rs.on("data", (chunk: string | Buffer) => {
      bytesSent += typeof chunk === "string" ? Buffer.byteLength(chunk) : chunk.length;
      this.emit({ type: "transfer", transferId, fileName, bytesSent, totalBytes: stat.size, status: "running" });
    });

    try {
      await pipeline(rs, ws);
      this.emit({ type: "transfer", transferId, fileName, bytesSent: stat.size, totalBytes: stat.size, status: "done" });
      return { bytes: stat.size };
    } catch (err) {
      this.emit({ type: "transfer", transferId, fileName, bytesSent, totalBytes: stat.size, status: "error" });
      throw err;
    }
  }

  async downloadLocal(sessionId: string, remotePath: string, localPath: string): Promise<{ bytes: number }> {
    const safeRemote = assertValidRemotePath(remotePath);
    const sftp = await this.getSftp(sessionId);
    const stat = await new Promise<{ size: number }>((resolve, reject) => {
      sftp.stat(safeRemote, (err, st) => (err ? reject(err) : resolve(st)));
    });
    const transferId = `tx_${crypto.randomBytes(6).toString("hex")}`;
    const fileName = path.basename(safeRemote);
    let bytesSent = 0;

    await fsp.mkdir(path.dirname(localPath), { recursive: true });
    const rs = sftp.createReadStream(safeRemote);
    const ws = fs.createWriteStream(localPath);
    rs.on("data", (chunk: string | Buffer) => {
      bytesSent += typeof chunk === "string" ? Buffer.byteLength(chunk) : chunk.length;
      this.emit({ type: "transfer", transferId, fileName, bytesSent, totalBytes: stat.size, status: "running" });
    });

    try {
      await pipeline(rs, ws);
      this.emit({ type: "transfer", transferId, fileName, bytesSent: stat.size, totalBytes: stat.size, status: "done" });
      return { bytes: stat.size };
    } catch (err) {
      this.emit({ type: "transfer", transferId, fileName, bytesSent, totalBytes: stat.size, status: "error" });
      throw err;
    }
  }

  async transferRemoteToRemote(
    srcSessionId: string,
    srcPath: string,
    dstSessionId: string,
    dstPath: string
  ): Promise<{ bytes: number }> {
    const safeSrc = assertValidRemotePath(srcPath, "srcPath");
    const safeDst = assertValidRemotePath(dstPath, "dstPath");
    const [srcSftp, dstSftp] = await Promise.all([this.getSftp(srcSessionId), this.getSftp(dstSessionId)]);
    const stat = await new Promise<{ size: number }>((resolve, reject) => {
      srcSftp.stat(safeSrc, (err, st) => (err ? reject(err) : resolve(st)));
    });
    const transferId = `tx_${crypto.randomBytes(6).toString("hex")}`;
    const fileName = path.posix.basename(safeSrc);
    let bytesSent = 0;

    const rs = srcSftp.createReadStream(safeSrc);
    const ws = dstSftp.createWriteStream(safeDst);
    rs.on("data", (chunk: string | Buffer) => {
      bytesSent += typeof chunk === "string" ? Buffer.byteLength(chunk) : chunk.length;
      this.emit({ type: "transfer", transferId, fileName, bytesSent, totalBytes: stat.size, status: "running" });
    });

    try {
      await pipeline(rs, ws);
      this.emit({ type: "transfer", transferId, fileName, bytesSent: stat.size, totalBytes: stat.size, status: "done" });
      return { bytes: stat.size };
    } catch (err) {
      this.emit({ type: "transfer", transferId, fileName, bytesSent, totalBytes: stat.size, status: "error" });
      throw err;
    }
  }

  async listLocal(localPath?: string): Promise<{ path: string; entries: SftpEntry[] }> {
    const target = localPath ? path.resolve(localPath) : os.homedir();
    const dirents = await fsp.readdir(target, { withFileTypes: true });
    const entries: SftpEntry[] = [];

    // Batched parallel stat calls reduce latency on large local directories
    for (let i = 0; i < dirents.length; i += STAT_CONCURRENCY) {
      const batch = dirents.slice(i, i + STAT_CONCURRENCY);
      const settled = await Promise.all(
        batch.map(async (d): Promise<SftpEntry | null> => {
          const full = path.join(target, d.name);
          try {
            const st = await fsp.stat(full);
            return {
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
            };
          } catch {
            return null;
          }
        })
      );
      for (const item of settled) {
        if (item) entries.push(item);
      }
    }

    entries.sort((a, b) => Number(b.isDirectory) - Number(a.isDirectory) || a.name.localeCompare(b.name));
    return { path: target, entries };
  }
}
