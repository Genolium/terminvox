import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { SFTPWrapper } from "ssh2";
import type { SftpEntry, SftpFolderTransferResult, SftpTransferOptions, TerminalServerEvent } from "@terminvox/transport";
import {
  destroyStreams,
  normalizeClientTransferId,
  runDownloadDirLocal,
  runTransferDirRemoteToRemote,
  runUploadDirLocal,
  TransferCancelledError,
} from "./sftpFolderTransfer.js";
import { execSshCommand, type SshManager } from "./sshManager.js";

export { TransferCancelledError };

const MAX_READ_FILE_BYTES = 5 * 1024 * 1024;
const MAX_WRITE_FILE_BYTES = 16 * 1024 * 1024;
const MAX_STREAM_UPLOAD_BYTES = 512 * 1024 * 1024;
const MAX_LOCAL_ENTRIES = 5_000;
const STAT_CONCURRENCY = 32;
const DELETE_CONCURRENCY = 8;
const SFTP_STREAM_IDLE_MS = 60_000;
const SFTP_RPC_TIMEOUT_MS = 20_000;
const PROGRESS_THROTTLE_MS = 150;

function sftpCall<T>(
  invoke: (cb: (err: Error | null | undefined, res: T) => void) => void,
  timeoutMs = SFTP_RPC_TIMEOUT_MS
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(`SFTP operation timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    timer.unref?.();
    invoke((err, res) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(res);
    });
  });
}

function sftpVoidCall(
  invoke: (cb: (err?: Error | null) => void) => void,
  timeoutMs = SFTP_RPC_TIMEOUT_MS
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(`SFTP operation timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    timer.unref?.();
    invoke((err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve();
    });
  });
}

function isRegularMode(mode: number): boolean {
  return (mode & 0o170000) === 0o100000;
}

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

function assertValidLocalPath(p: unknown, label = "localPath"): string {
  if (typeof p !== "string" || !p.trim() || p.length > 4096 || p.includes("\0")) {
    throw new Error(`Некорректный локальный путь (${label})`);
  }
  return path.resolve(p);
}

function writeBufferToStream(
  ws: ReturnType<SFTPWrapper["createWriteStream"]>,
  buf: Buffer,
  idleMs = SFTP_STREAM_IDLE_MS
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    let opened = false;
    let errored = false;
    let idleTimer: NodeJS.Timeout | undefined;
    const armTimer = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        const err = new Error("SFTP write timeout: stalled transfer");
        try {
          ws.destroy();
        } catch {
          // Ignore
        }
        fail(err);
      }, idleMs);
      idleTimer.unref?.();
    };
    const cleanup = () => {
      if (idleTimer) clearTimeout(idleTimer);
    };
    const succeed = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };
    armTimer();
    ws.once("open", () => {
      opened = true;
    });
    ws.on("drain", armTimer);
    ws.on("error", (err: Error) => {
      errored = true;
      fail(err);
    });
    // ssh2 WriteStream._final calls destroy() which suppresses Node 'finish';
    // verify both remote open and exact ACKed bytesWritten on close instead.
    ws.on("close", () => {
      if (errored) return;
      const written = (ws as unknown as { bytesWritten?: number }).bytesWritten ?? 0;
      if (opened && written === buf.length) {
        succeed();
      } else {
        fail(new Error(`SFTP write stream closed before completing transfer (${written}/${buf.length} bytes)`));
      }
    });
    if (buf.length > 0) {
      ws.end(buf);
    } else {
      ws.once("open", () => ws.end());
    }
  });
}

export class SftpManager {
  private sftpCache = new Map<string, Promise<SFTPWrapper>>();
  private activeTransfers = new Map<string, { sessionId: string; controller: AbortController }>();
  private sshManager: SshManager;
  private emit: (ev: TerminalServerEvent) => void;

  constructor(sshManager: SshManager, emit: (ev: TerminalServerEvent) => void) {
    this.sshManager = sshManager;
    this.emit = emit;
  }

  cancelTransfer(transferId: string, assertSession?: (sessionId: string) => void): boolean {
    const entry = this.activeTransfers.get(transferId);
    if (!entry) return false;
    assertSession?.(entry.sessionId);
    entry.controller.abort(new TransferCancelledError());
    return true;
  }

  private getSftp(sessionId: string): Promise<SFTPWrapper> {
    const existing = this.sftpCache.get(sessionId);
    if (existing) return existing;

    const session = this.sshManager.getSession(sessionId);
    if (!session) {
      throw new Error(`Active SSH session not found: ${sessionId}`);
    }

    const promise: Promise<SFTPWrapper> = new Promise<SFTPWrapper>((resolve, reject) => {
      let settled = false;
      const evict = () => {
        if (this.sftpCache.get(sessionId) === promise) {
          this.sftpCache.delete(sessionId);
        }
      };
      const sftpTimer = setTimeout(() => {
        if (settled) return;
        settled = true;
        session.client.off("close", onSshGone);
        session.client.off("error", onSshGone);
        evict();
        reject(new Error(`SFTP subsystem timed out after ${SFTP_RPC_TIMEOUT_MS}ms`));
      }, SFTP_RPC_TIMEOUT_MS);
      sftpTimer.unref?.();

      const onSshGone = () => {
        clearTimeout(sftpTimer);
        evict();
        if (!settled) {
          settled = true;
          reject(new Error(`SSH connection closed before SFTP ready: ${sessionId}`));
        }
      };
      session.client.once("close", onSshGone);
      session.client.once("error", onSshGone);

      session.client.sftp((err, sftp) => {
        clearTimeout(sftpTimer);
        session.client.off("close", onSshGone);
        session.client.off("error", onSshGone);
        if (settled) {
          if (sftp) {
            try {
              sftp.end();
            } catch {
              // Ignore
            }
          }
          return;
        }
        settled = true;
        if (err) {
          evict();
          reject(err);
        } else {
          sftp.on("close", evict);
          sftp.on("error", evict);
          resolve(sftp);
        }
      });
    });

    this.sftpCache.set(sessionId, promise);
    return promise;
  }

  invalidateSession(sessionId: string): void {
    for (const entry of this.activeTransfers.values()) {
      if (entry.sessionId === sessionId) {
        entry.controller.abort(new TransferCancelledError("SSH-сессия закрыта во время передачи"));
      }
    }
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
    const resolvedPath = await sftpCall<string>((cb) => sftp.realpath(safePath, cb)).catch(() =>
      safePath === "." ? "/" : safePath
    );

    const list = await sftpCall<
      Array<{ filename: string; attrs: { mode: number; size: number; uid: number; gid: number; mtime: number } }>
    >((cb) => sftp.readdir(resolvedPath, cb as never));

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
      });

    // Resolve symlink targets via bounded stat so symlinked directories can be navigated cleanly,
    // while keeping isSymlink: true so recursive delete still uses lstat safely.
    const symlinkEntries = entries.filter((e) => e.isSymlink);
    for (let i = 0; i < symlinkEntries.length; i += STAT_CONCURRENCY) {
      const batch = symlinkEntries.slice(i, i + STAT_CONCURRENCY);
      await Promise.all(
        batch.map(async (entry) => {
          try {
            const [st, linkTarget] = await Promise.all([
              sftpCall<{ mode: number; size: number }>((cb) => sftp.stat(entry.path, cb as never)),
              sftpCall<string>((cb) => sftp.readlink(entry.path, cb as never)).catch(() => undefined),
            ]);
            entry.isDirectory = (st.mode & 0o170000) === 0o040000;
            if (!entry.isDirectory && Number.isFinite(st.size)) {
              entry.size = st.size;
            }
            if (typeof linkTarget === "string" && linkTarget.length > 0) {
              entry.symlinkTarget = linkTarget;
            }
          } catch {
            // Broken symlink or unreadable target remains non-directory file entry
            entry.isDirectory = false;
            const linkTarget = await sftpCall<string>((cb) => sftp.readlink(entry.path, cb as never)).catch(
              () => undefined
            );
            if (typeof linkTarget === "string" && linkTarget.length > 0) {
              entry.symlinkTarget = linkTarget;
            }
          }
        })
      );
    }

    entries.sort((a, b) => Number(b.isDirectory) - Number(a.isDirectory) || a.name.localeCompare(b.name));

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
    const stat = await sftpCall<{ size: number; mode: number }>((cb) => sftp.stat(safePath, cb as never));
    if (!isRegularMode(stat.mode)) {
      throw new Error("Можно открывать только обычные файлы (не директории, FIFO или устройства)");
    }
    if (stat.size > MAX_READ_FILE_BYTES) {
      throw new Error(`Файл слишком велик для встроенного редактора/передачи (${stat.size} байт; лимит ${MAX_READ_FILE_BYTES} байт).`);
    }

    const content = await new Promise<string>((resolve, reject) => {
      const chunks: Buffer[] = [];
      let total = 0;
      let ended = false;
      const rs = sftp.createReadStream(safePath);
      const timer = setTimeout(() => {
        rs.destroy(new Error("SFTP read stream timed out"));
      }, SFTP_STREAM_IDLE_MS);
      timer.unref?.();
      const bump = () => timer.refresh?.();
      rs.on("data", (c: Buffer) => {
        bump();
        total += c.length;
        if (total > MAX_READ_FILE_BYTES) {
          clearTimeout(timer);
          rs.destroy(new Error("File exceeded read limit"));
          return;
        }
        chunks.push(c);
      });
      rs.once("error", (err: Error) => {
        clearTimeout(timer);
        reject(err);
      });
      rs.once("end", () => {
        ended = true;
        clearTimeout(timer);
        resolve(Buffer.concat(chunks).toString(encoding));
      });
      rs.once("close", () => {
        clearTimeout(timer);
        if (!ended) reject(new Error("SFTP read stream closed prematurely"));
      });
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
    if (typeof content !== "string") {
      throw new Error("Содержимое файла должно быть строкой");
    }
    if (encoding !== "utf8" && encoding !== "base64") {
      throw new Error(`Неподдерживаемая кодировка записи: ${String(encoding)}`);
    }
    const buf = Buffer.from(content, encoding);
    if (buf.length > MAX_WRITE_FILE_BYTES) {
      throw new Error(`Размер записываемого файла превышает лимит ${MAX_WRITE_FILE_BYTES} байт`);
    }
    if (!useSudo) {
      const sftp = await this.getSftp(sessionId);
      await writeBufferToStream(sftp.createWriteStream(safePath), buf);
      return;
    }

    const session = this.sshManager.getSession(sessionId);
    if (!session) throw new Error("SSH session not found");
    // Unpredictable temp filename + 0600 mode prevents /tmp symlink/race attacks;
    // sudo tee preserves target root ownership & mode instead of transferring ownership to non-root user.
    const tmpPath = `/tmp/.tvx-${crypto.randomBytes(12).toString("hex")}`;
    const sftp = await this.getSftp(sessionId);
    try {
      await writeBufferToStream(sftp.createWriteStream(tmpPath, { flags: "wx", mode: 0o600 }), buf);
      const escapedTarget = safePath.replace(/'/g, "'\\''");
      const res = await execSshCommand(
        session.client,
        `sh -c 'sudo -n tee -- "$1" < "$2" >/dev/null' _ '${escapedTarget}' '${tmpPath}'`
      );
      if (res.exitCode !== 0) {
        throw new Error(res.stderr || `sudo tee failed with code ${res.exitCode}`);
      }
    } finally {
      await sftpVoidCall((cb) => sftp.unlink(tmpPath, cb)).catch(() => {});
    }
  }

  async mkdir(sessionId: string, remotePath: string): Promise<void> {
    const safePath = assertValidRemotePath(remotePath);
    const sftp = await this.getSftp(sessionId);
    await sftpVoidCall((cb) => sftp.mkdir(safePath, cb));
  }

  async delete(sessionId: string, remotePath: string, isDir: boolean, depth = 0): Promise<void> {
    if (depth > 64) {
      throw new Error("Превышена максимальная глубина рекурсивного удаления (64)");
    }
    const safePath = assertValidRemotePath(remotePath);
    const norm = path.posix.normalize(safePath.trim());
    if (norm === "/" || norm === "." || norm === ".." || norm === "") {
      throw new Error("Запрещено удаление корневой или относительной системной директории");
    }
    const sftp = await this.getSftp(sessionId);
    // Fail closed if lstat fails so we never recursively descend into unresolved symlinks
    const lstat = await sftpCall<{ mode: number }>((cb) => sftp.lstat(safePath, cb));
    const isSymlink = (lstat.mode & 0o170000) === 0o120000;
    const realIsDir = (lstat.mode & 0o170000) === 0o040000;
    if (!isDir || isSymlink || !realIsDir) {
      await sftpVoidCall((cb) => sftp.unlink(safePath, cb));
      return;
    }
    const rawItems = await sftpCall<Array<{ filename: string; attrs: { mode: number } }>>((cb) =>
      sftp.readdir(safePath, cb as never)
    );
    const children = rawItems.filter((item) => item.filename !== "." && item.filename !== "..");
    for (let i = 0; i < children.length; i += DELETE_CONCURRENCY) {
      const batch = children.slice(i, i + DELETE_CONCURRENCY);
      await Promise.all(
        batch.map((child) => {
          const childMode = child.attrs?.mode ?? 0;
          const childIsDir = (childMode & 0o170000) === 0o040000;
          const childIsLink = (childMode & 0o170000) === 0o120000;
          return this.delete(sessionId, joinPosix(safePath, child.filename), childIsDir && !childIsLink, depth + 1);
        })
      );
    }
    await sftpVoidCall((cb) => sftp.rmdir(safePath, cb));
  }

  async rename(sessionId: string, oldPath: string, newPath: string): Promise<void> {
    const safeOld = assertValidRemotePath(oldPath, "oldPath");
    const safeNew = assertValidRemotePath(newPath, "newPath");
    const sftp = await this.getSftp(sessionId);
    await sftpVoidCall((cb) => sftp.rename(safeOld, safeNew, cb));
  }

  async chmod(sessionId: string, remotePath: string, octalMode: string): Promise<void> {
    const safePath = assertValidRemotePath(remotePath);
    if (!/^[0-7]{3,4}$/.test(octalMode.trim())) {
      throw new Error(`Некорректный восьмеричный режим chmod: ${octalMode}`);
    }
    const sftp = await this.getSftp(sessionId);
    const numeric = Number.parseInt(octalMode, 8);
    await sftpVoidCall((cb) => sftp.chmod(safePath, numeric, cb));
  }

  private registerTransfer(
    sessionId: string,
    opts?: SftpTransferOptions
  ): { transferId: string; controller: AbortController; cleanup: () => void } {
    const transferId = normalizeClientTransferId(opts?.transferId);
    const controller = new AbortController();
    if (opts?.signal?.aborted) {
      controller.abort(new TransferCancelledError());
    }
    const onExternalAbort = () => controller.abort(new TransferCancelledError());
    if (opts?.signal) {
      opts.signal.addEventListener("abort", onExternalAbort, { once: true });
    }
    this.activeTransfers.set(transferId, { sessionId, controller });
    return {
      transferId,
      controller,
      cleanup: () => {
        if (opts?.signal) opts.signal.removeEventListener("abort", onExternalAbort);
        if (this.activeTransfers.get(transferId)?.controller === controller) {
          this.activeTransfers.delete(transferId);
        }
      },
    };
  }

  private trackTransfer(
    sessionId: string,
    fileName: string,
    totalBytes: number,
    rs: NodeJS.ReadableStream,
    ws: NodeJS.WritableStream,
    upstream?: NodeJS.ReadableStream,
    opts?: SftpTransferOptions
  ): Promise<{ bytes: number }> {
    const { transferId, controller, cleanup } = this.registerTransfer(sessionId, opts);
    const signal = controller.signal;
    if (signal.aborted) {
      destroyStreams([upstream, rs, ws], new TransferCancelledError());
      cleanup();
      this.emit({ type: "transfer", sessionId, transferId, fileName, bytesSent: 0, totalBytes, status: "cancelled" });
      return Promise.reject(new TransferCancelledError());
    }

    let bytesSent = 0;
    let lastEmitAt = 0;
    const onAbort = () => {
      destroyStreams([upstream, rs, ws], new TransferCancelledError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
    const idleTimer = setTimeout(() => {
      destroyStreams([upstream, rs, ws], new Error("Transfer stream idle timeout"));
    }, SFTP_STREAM_IDLE_MS);
    idleTimer.unref?.();

    const onData = (chunk: string | Buffer) => {
      idleTimer.refresh?.();
      bytesSent += typeof chunk === "string" ? Buffer.byteLength(chunk) : chunk.length;
      const now = Date.now();
      if (now - lastEmitAt >= PROGRESS_THROTTLE_MS) {
        lastEmitAt = now;
        this.emit({ type: "transfer", sessionId, transferId, fileName, bytesSent, totalBytes, status: "running" });
      }
    };
    rs.on("data", onData);

    const pipePromise = upstream
      ? pipeline(upstream, rs as NodeJS.ReadWriteStream, ws)
      : pipeline(rs, ws);

    return pipePromise.then(
      () => {
        clearTimeout(idleTimer);
        signal.removeEventListener("abort", onAbort);
        if ("off" in rs && typeof rs.off === "function") rs.off("data", onData);
        cleanup();
        const finalBytes = bytesSent > 0 ? bytesSent : totalBytes;
        this.emit({ type: "transfer", sessionId, transferId, fileName, bytesSent: finalBytes, totalBytes: finalBytes, status: "done" });
        return { bytes: finalBytes };
      },
      (err) => {
        clearTimeout(idleTimer);
        signal.removeEventListener("abort", onAbort);
        if ("off" in rs && typeof rs.off === "function") rs.off("data", onData);
        cleanup();
        const cancelled = signal.aborted || err instanceof TransferCancelledError;
        this.emit({
          type: "transfer",
          sessionId,
          transferId,
          fileName,
          bytesSent,
          totalBytes,
          status: cancelled ? "cancelled" : "error",
        });
        throw cancelled ? new TransferCancelledError() : err;
      }
    );
  }

  async uploadLocal(
    sessionId: string,
    localPath: string,
    remotePath: string,
    opts?: SftpTransferOptions
  ): Promise<{ bytes: number }> {
    const safeLocal = assertValidLocalPath(localPath);
    const safeRemote = assertValidRemotePath(remotePath);
    const sftp = await this.getSftp(sessionId);
    const stat = await fsp.stat(safeLocal);
    if (!stat.isFile()) {
      throw new Error("Можно загружать только обычные файлы");
    }
    const rs = fs.createReadStream(safeLocal);
    const ws = sftp.createWriteStream(safeRemote);
    return await this.trackTransfer(sessionId, path.basename(safeLocal), stat.size, rs, ws, undefined, opts);
  }

  async downloadLocal(
    sessionId: string,
    remotePath: string,
    localPath: string,
    opts?: SftpTransferOptions
  ): Promise<{ bytes: number }> {
    const safeRemote = assertValidRemotePath(remotePath);
    const safeLocal = assertValidLocalPath(localPath);
    const sftp = await this.getSftp(sessionId);
    const stat = await sftpCall<{ size: number; mode: number }>((cb) => sftp.stat(safeRemote, cb as never));
    if (!isRegularMode(stat.mode)) {
      throw new Error("Можно скачивать только обычные файлы (не директории или специальные узлы)");
    }
    await fsp.mkdir(path.dirname(safeLocal), { recursive: true });
    const tmpLocal = `${safeLocal}.tvx-${crypto.randomBytes(6).toString("hex")}.tmp`;
    const rs = sftp.createReadStream(safeRemote);
    const ws = fs.createWriteStream(tmpLocal, { flags: "wx", mode: 0o600 });
    try {
      const result = await this.trackTransfer(sessionId, path.posix.basename(safeRemote), stat.size, rs, ws, undefined, opts);
      await fsp.rename(tmpLocal, safeLocal);
      return result;
    } catch (err) {
      await fsp.rm(tmpLocal, { force: true }).catch(() => {});
      throw err;
    }
  }

  async transferRemoteToRemote(
    srcSessionId: string,
    srcPath: string,
    dstSessionId: string,
    dstPath: string,
    opts?: SftpTransferOptions
  ): Promise<{ bytes: number }> {
    const safeSrc = assertValidRemotePath(srcPath, "srcPath");
    const safeDst = assertValidRemotePath(dstPath, "dstPath");
    const [srcSftp, dstSftp] = await Promise.all([this.getSftp(srcSessionId), this.getSftp(dstSessionId)]);
    if (srcSessionId === dstSessionId) {
      const [realSrc, realDst] = await Promise.all([
        sftpCall<string>((cb) => srcSftp.realpath(safeSrc, cb)).catch(() => path.posix.resolve(safeSrc)),
        sftpCall<string>((cb) => dstSftp.realpath(safeDst, cb)).catch(() => path.posix.resolve(safeDst)),
      ]);
      if (realSrc === realDst) {
        throw new Error("Исходный и целевой путь совпадают; копирование поверх самого файла отменено");
      }
    }
    const stat = await sftpCall<{ size: number; mode: number }>((cb) => srcSftp.stat(safeSrc, cb as never));
    if (!isRegularMode(stat.mode)) {
      throw new Error("Можно передавать только обычные файлы");
    }
    const rs = srcSftp.createReadStream(safeSrc);
    const ws = dstSftp.createWriteStream(safeDst);
    return await this.trackTransfer(srcSessionId, path.posix.basename(safeSrc), stat.size, rs, ws, undefined, opts);
  }

  async uploadDirLocal(
    sessionId: string,
    localDir: string,
    remoteDir: string,
    opts?: SftpTransferOptions
  ): Promise<SftpFolderTransferResult> {
    const safeLocal = assertValidLocalPath(localDir, "localDir");
    const safeRemote = assertValidRemotePath(remoteDir, "remoteDir");
    const sftp = await this.getSftp(sessionId);
    const { transferId, controller, cleanup } = this.registerTransfer(sessionId, opts);
    try {
      return await runUploadDirLocal({
        sessionId,
        transferId,
        sftp,
        localDir: safeLocal,
        remoteDir: safeRemote,
        signal: controller.signal,
        emit: this.emit,
      });
    } finally {
      cleanup();
    }
  }

  async downloadDirLocal(
    sessionId: string,
    remoteDir: string,
    localDir: string,
    opts?: SftpTransferOptions
  ): Promise<SftpFolderTransferResult> {
    const safeRemote = assertValidRemotePath(remoteDir, "remoteDir");
    const safeLocal = assertValidLocalPath(localDir, "localDir");
    const sftp = await this.getSftp(sessionId);
    const { transferId, controller, cleanup } = this.registerTransfer(sessionId, opts);
    try {
      return await runDownloadDirLocal({
        sessionId,
        transferId,
        sftp,
        remoteDir: safeRemote,
        localDir: safeLocal,
        signal: controller.signal,
        emit: this.emit,
      });
    } finally {
      cleanup();
    }
  }

  async transferDirRemoteToRemote(
    srcSessionId: string,
    srcDir: string,
    dstSessionId: string,
    dstDir: string,
    opts?: SftpTransferOptions
  ): Promise<SftpFolderTransferResult> {
    const safeSrc = assertValidRemotePath(srcDir, "srcDir");
    const safeDst = assertValidRemotePath(dstDir, "dstDir");
    const [srcSftp, dstSftp] = await Promise.all([this.getSftp(srcSessionId), this.getSftp(dstSessionId)]);
    const { transferId, controller, cleanup } = this.registerTransfer(srcSessionId, opts);
    try {
      return await runTransferDirRemoteToRemote({
        srcSessionId,
        dstSessionId,
        transferId,
        srcSftp,
        dstSftp,
        srcDir: safeSrc,
        dstDir: safeDst,
        signal: controller.signal,
        emit: this.emit,
      });
    } finally {
      cleanup();
    }
  }

  async openRemoteReadStream(
    sessionId: string,
    remotePath: string
  ): Promise<{ path: string; fileName: string; size: number; stream: ReturnType<SFTPWrapper["createReadStream"]> }> {
    const safePath = assertValidRemotePath(remotePath);
    const sftp = await this.getSftp(sessionId);
    const stat = await sftpCall<{ size: number; mode: number }>((cb) => sftp.stat(safePath, cb as never));
    if (!isRegularMode(stat.mode)) {
      throw new Error("Можно скачивать только обычные файлы");
    }
    return {
      path: safePath,
      fileName: path.posix.basename(safePath) || "download",
      size: stat.size,
      stream: sftp.createReadStream(safePath),
    };
  }

  async writeRemoteStream(
    sessionId: string,
    remotePath: string,
    sourceStream: NodeJS.ReadableStream,
    expectedSize?: number,
    opts?: SftpTransferOptions
  ): Promise<{ bytes: number }> {
    const safePath = assertValidRemotePath(remotePath);
    if (expectedSize !== undefined && Number.isFinite(expectedSize) && expectedSize > MAX_STREAM_UPLOAD_BYTES) {
      throw new Error(`Размер загружаемого файла превышает лимит ${MAX_STREAM_UPLOAD_BYTES} байт`);
    }
    const sftp = await this.getSftp(sessionId);
    let total = 0;
    const limiter = new Transform({
      transform(chunk, _enc, cb) {
        total += Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(String(chunk));
        if (total > MAX_STREAM_UPLOAD_BYTES) {
          cb(new Error(`Размер загружаемого файла превышает лимит ${MAX_STREAM_UPLOAD_BYTES} байт`));
          return;
        }
        cb(null, chunk);
      },
    });
    const ws = sftp.createWriteStream(safePath);
    return await this.trackTransfer(
      sessionId,
      path.posix.basename(safePath) || "upload",
      expectedSize && expectedSize > 0 ? expectedSize : 0,
      limiter,
      ws,
      sourceStream,
      opts
    );
  }

  async listLocal(localPath?: string): Promise<{ path: string; entries: SftpEntry[] }> {
    const target = localPath ? assertValidLocalPath(localPath) : os.homedir();
    const dirents = (await fsp.readdir(target, { withFileTypes: true })).slice(0, MAX_LOCAL_ENTRIES);
    const entries: SftpEntry[] = [];

    // Batched parallel stat calls reduce latency on large local directories
    for (let i = 0; i < dirents.length; i += STAT_CONCURRENCY) {
      const batch = dirents.slice(i, i + STAT_CONCURRENCY);
      const settled = await Promise.all(
        batch.map(async (d): Promise<SftpEntry | null> => {
          const full = path.join(target, d.name);
          try {
            const sym = d.isSymbolicLink();
            const [st, symlinkTarget] = await Promise.all([
              fsp.stat(full).catch(() => fsp.lstat(full)),
              sym ? fsp.readlink(full).catch(() => undefined) : Promise.resolve(undefined),
            ]);
            return {
              name: d.name,
              path: full,
              isDirectory: st.isDirectory(),
              isSymlink: sym,
              ...(symlinkTarget ? { symlinkTarget } : {}),
              size: st.isDirectory() ? 0 : st.size,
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
