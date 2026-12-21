import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import type { SFTPWrapper } from "ssh2";
import type { SftpFolderTransferResult, TerminalServerEvent } from "@terminvox/transport";

export const MAX_RECURSIVE_DEPTH = 32;
export const MAX_RECURSIVE_FILES = 2_000;
export const MAX_RECURSIVE_TOTAL_BYTES = 512 * 1024 * 1024;
export const PROGRESS_THROTTLE_MS = 150;
const SFTP_RPC_TIMEOUT_MS = 20_000;
const SFTP_STREAM_IDLE_MS = 60_000;

export class TransferCancelledError extends Error {
  readonly code = "TRANSFER_CANCELLED";

  constructor(message = "Передача отменена пользователем") {
    super(message);
    this.name = "TransferCancelledError";
  }
}

export function normalizeClientTransferId(raw?: string): string {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (/^[a-zA-Z0-9_-]{4,64}$/.test(trimmed)) {
    return trimmed;
  }
  return `tx_${crypto.randomBytes(6).toString("hex")}`;
}

export function isValidChildName(name: string): boolean {
  if (!name || name === "." || name === "..") return false;
  return !name.includes("/") && !name.includes("\\") && !name.includes("\0");
}

function joinPosix(base: string, name: string): string {
  if (!base || base === ".") return name;
  return base.endsWith("/") ? `${base}${name}` : `${base}/${name}`;
}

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

export async function ensureRemoteDir(sftp: SFTPWrapper, dirPath: string): Promise<void> {
  try {
    await sftpVoidCall((cb) => sftp.mkdir(dirPath, cb));
  } catch (err) {
    try {
      const st = await sftpCall<{ mode: number }>((cb) => sftp.stat(dirPath, cb as never));
      if ((st.mode & 0o170000) === 0o040000) {
        return;
      }
    } catch {
      // Rethrow original mkdir error below
    }
    throw err;
  }
}

export function destroyStreams(streams: Array<NodeJS.ReadableStream | NodeJS.WritableStream | undefined>, err: Error): void {
  for (const st of streams) {
    if (st && "destroy" in st && typeof st.destroy === "function") {
      try {
        st.destroy(err);
      } catch {
        // Ignore close errors
      }
    }
  }
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new TransferCancelledError();
  }
}

export async function pipeStreamAbortable(
  rs: NodeJS.ReadableStream,
  ws: NodeJS.WritableStream,
  signal: AbortSignal,
  onBytes: (delta: number) => void,
  idleMs = SFTP_STREAM_IDLE_MS
): Promise<number> {
  throwIfAborted(signal);
  let bytesInFile = 0;
  const idleTimer = setTimeout(() => {
    destroyStreams([rs, ws], new Error("Transfer stream idle timeout"));
  }, idleMs);
  idleTimer.unref?.();

  const onAbort = () => {
    destroyStreams([rs, ws], new TransferCancelledError());
  };
  signal.addEventListener("abort", onAbort, { once: true });

  const onData = (chunk: string | Buffer) => {
    idleTimer.refresh?.();
    const delta = typeof chunk === "string" ? Buffer.byteLength(chunk) : chunk.length;
    bytesInFile += delta;
    onBytes(delta);
  };
  rs.on("data", onData);

  try {
    await pipeline(rs, ws);
    return bytesInFile;
  } catch (err) {
    if (signal.aborted) {
      throw new TransferCancelledError();
    }
    throw err;
  } finally {
    clearTimeout(idleTimer);
    signal.removeEventListener("abort", onAbort);
    if ("off" in rs && typeof rs.off === "function") {
      rs.off("data", onData);
    }
  }
}

interface ManifestFile {
  relParts: string[];
  srcPath: string;
  size: number;
}

interface FolderManifest {
  dirs: string[][];
  files: ManifestFile[];
  totalBytes: number;
  skippedSymlinks: number;
}

type EmitFn = (ev: TerminalServerEvent) => void;

function emitFolderProgress(
  emit: EmitFn,
  sessionId: string,
  transferId: string,
  fileName: string,
  bytesSent: number,
  totalBytes: number,
  filesDone: number,
  totalFiles: number,
  status: "running" | "done" | "error" | "cancelled"
): void {
  emit({
    type: "transfer",
    sessionId,
    transferId,
    fileName,
    bytesSent,
    totalBytes,
    filesDone,
    totalFiles,
    status,
  });
}

async function walkLocalDir(rootDir: string, signal: AbortSignal): Promise<FolderManifest> {
  const rootStat = await fsp.lstat(rootDir);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new Error("Исходный локальный путь должен быть обычной директорией (не символической ссылкой)");
  }
  const manifest: FolderManifest = { dirs: [[]], files: [], totalBytes: 0, skippedSymlinks: 0 };

  const visit = async (absDir: string, relParts: string[], depth: number): Promise<void> => {
    throwIfAborted(signal);
    if (depth > MAX_RECURSIVE_DEPTH) {
      throw new Error(`Превышена максимальная глубина вложенности (${MAX_RECURSIVE_DEPTH})`);
    }
    const entries = await fsp.readdir(absDir);
    entries.sort((a, b) => a.localeCompare(b));
    for (const name of entries) {
      throwIfAborted(signal);
      if (!isValidChildName(name)) continue;
      const full = path.join(absDir, name);
      const lst = await fsp.lstat(full);
      if (lst.isSymbolicLink()) {
        manifest.skippedSymlinks += 1;
        continue;
      }
      const nextRel = [...relParts, name];
      if (lst.isDirectory()) {
        manifest.dirs.push(nextRel);
        await visit(full, nextRel, depth + 1);
      } else if (lst.isFile()) {
        if (manifest.files.length >= MAX_RECURSIVE_FILES) {
          throw new Error(`Превышен лимит файлов при рекурсивной передаче (${MAX_RECURSIVE_FILES})`);
        }
        if (manifest.totalBytes + lst.size > MAX_RECURSIVE_TOTAL_BYTES) {
          throw new Error(`Суммарный размер папки превышает лимит (${MAX_RECURSIVE_TOTAL_BYTES} байт)`);
        }
        manifest.totalBytes += lst.size;
        manifest.files.push({ relParts: nextRel, srcPath: full, size: lst.size });
      }
    }
  };

  await visit(rootDir, [], 0);
  return manifest;
}

async function walkRemoteDir(sftp: SFTPWrapper, rootDir: string, signal: AbortSignal): Promise<FolderManifest> {
  const rootStat = await sftpCall<{ mode: number }>((cb) => sftp.lstat(rootDir, cb as never));
  const rootIsLink = (rootStat.mode & 0o170000) === 0o120000;
  const rootIsDir = (rootStat.mode & 0o170000) === 0o040000;
  if (rootIsLink || !rootIsDir) {
    throw new Error("Исходный удалённый путь должен быть обычной директорией (не символической ссылкой)");
  }
  const manifest: FolderManifest = { dirs: [[]], files: [], totalBytes: 0, skippedSymlinks: 0 };

  const visit = async (absDir: string, relParts: string[], depth: number): Promise<void> => {
    throwIfAborted(signal);
    if (depth > MAX_RECURSIVE_DEPTH) {
      throw new Error(`Превышена максимальная глубина вложенности (${MAX_RECURSIVE_DEPTH})`);
    }
    const rawItems = await sftpCall<Array<{ filename: string; attrs?: { mode: number; size: number } }>>((cb) =>
      sftp.readdir(absDir, cb as never)
    );
    const items = rawItems
      .filter((it) => isValidChildName(it.filename))
      .sort((a, b) => a.filename.localeCompare(b.filename));

    for (const item of items) {
      throwIfAborted(signal);
      const childPath = joinPosix(absDir, item.filename);
      const lst = await sftpCall<{ mode: number; size: number }>((cb) => sftp.lstat(childPath, cb as never));
      const modeType = lst.mode & 0o170000;
      if (modeType === 0o120000) {
        manifest.skippedSymlinks += 1;
        continue;
      }
      const nextRel = [...relParts, item.filename];
      if (modeType === 0o040000) {
        manifest.dirs.push(nextRel);
        await visit(childPath, nextRel, depth + 1);
      } else if (modeType === 0o100000) {
        const fileSize = Number.isFinite(lst.size) && lst.size >= 0 ? lst.size : 0;
        if (manifest.files.length >= MAX_RECURSIVE_FILES) {
          throw new Error(`Превышен лимит файлов при рекурсивной передаче (${MAX_RECURSIVE_FILES})`);
        }
        if (manifest.totalBytes + fileSize > MAX_RECURSIVE_TOTAL_BYTES) {
          throw new Error(`Суммарный размер папки превышает лимит (${MAX_RECURSIVE_TOTAL_BYTES} байт)`);
        }
        manifest.totalBytes += fileSize;
        manifest.files.push({ relParts: nextRel, srcPath: childPath, size: fileSize });
      }
    }
  };

  await visit(rootDir, [], 0);
  return manifest;
}

export async function runUploadDirLocal(params: {
  sessionId: string;
  transferId: string;
  sftp: SFTPWrapper;
  localDir: string;
  remoteDir: string;
  signal: AbortSignal;
  emit: EmitFn;
}): Promise<SftpFolderTransferResult> {
  const { sessionId, transferId, sftp, localDir, remoteDir, signal, emit } = params;
  const folderLabel = path.basename(localDir) || "folder";
  let bytesSent = 0;
  let totalBytes = 0;
  let filesDone = 0;
  let totalFiles = 0;

  try {
    const manifest = await walkLocalDir(localDir, signal);
    totalBytes = manifest.totalBytes;
    totalFiles = manifest.files.length;
    emitFolderProgress(emit, sessionId, transferId, folderLabel, 0, totalBytes, 0, totalFiles, "running");

    for (const relParts of manifest.dirs) {
      throwIfAborted(signal);
      const targetDir = relParts.reduce((acc, part) => joinPosix(acc, part), remoteDir);
      await ensureRemoteDir(sftp, targetDir);
    }

    let lastEmitAt = Date.now();
    for (const file of manifest.files) {
      throwIfAborted(signal);
      const targetFile = file.relParts.reduce((acc, part) => joinPosix(acc, part), remoteDir);
      const rs = fs.createReadStream(file.srcPath);
      const ws = sftp.createWriteStream(targetFile);
      await pipeStreamAbortable(rs, ws, signal, (delta) => {
        bytesSent += delta;
        const now = Date.now();
        if (now - lastEmitAt >= PROGRESS_THROTTLE_MS) {
          lastEmitAt = now;
          emitFolderProgress(emit, sessionId, transferId, folderLabel, bytesSent, totalBytes, filesDone, totalFiles, "running");
        }
      });
      filesDone += 1;
      emitFolderProgress(emit, sessionId, transferId, folderLabel, bytesSent, totalBytes, filesDone, totalFiles, "running");
    }

    const finalBytes = bytesSent > 0 ? bytesSent : totalBytes;
    emitFolderProgress(emit, sessionId, transferId, folderLabel, finalBytes, finalBytes, filesDone, totalFiles, "done");
    return {
      files: manifest.files.length,
      dirs: manifest.dirs.length,
      bytes: finalBytes,
      skippedSymlinks: manifest.skippedSymlinks,
    };
  } catch (err) {
    const cancelled = signal.aborted || err instanceof TransferCancelledError;
    emitFolderProgress(
      emit,
      sessionId,
      transferId,
      folderLabel,
      bytesSent,
      totalBytes,
      filesDone,
      totalFiles,
      cancelled ? "cancelled" : "error"
    );
    throw cancelled ? new TransferCancelledError() : err;
  }
}

export async function runDownloadDirLocal(params: {
  sessionId: string;
  transferId: string;
  sftp: SFTPWrapper;
  remoteDir: string;
  localDir: string;
  signal: AbortSignal;
  emit: EmitFn;
}): Promise<SftpFolderTransferResult> {
  const { sessionId, transferId, sftp, remoteDir, localDir, signal, emit } = params;
  const folderLabel = path.posix.basename(remoteDir) || "folder";
  let bytesSent = 0;
  let totalBytes = 0;
  let filesDone = 0;
  let totalFiles = 0;

  try {
    const manifest = await walkRemoteDir(sftp, remoteDir, signal);
    totalBytes = manifest.totalBytes;
    totalFiles = manifest.files.length;
    emitFolderProgress(emit, sessionId, transferId, folderLabel, 0, totalBytes, 0, totalFiles, "running");

    for (const relParts of manifest.dirs) {
      throwIfAborted(signal);
      const targetDir = path.join(localDir, ...relParts);
      await fsp.mkdir(targetDir, { recursive: true });
    }

    let lastEmitAt = Date.now();
    for (const file of manifest.files) {
      throwIfAborted(signal);
      const targetFile = path.join(localDir, ...file.relParts);
      const tmpLocal = `${targetFile}.tvx-${crypto.randomBytes(6).toString("hex")}.tmp`;
      const rs = sftp.createReadStream(file.srcPath);
      const ws = fs.createWriteStream(tmpLocal, { flags: "wx", mode: 0o600 });
      try {
        await pipeStreamAbortable(rs, ws, signal, (delta) => {
          bytesSent += delta;
          const now = Date.now();
          if (now - lastEmitAt >= PROGRESS_THROTTLE_MS) {
            lastEmitAt = now;
            emitFolderProgress(emit, sessionId, transferId, folderLabel, bytesSent, totalBytes, filesDone, totalFiles, "running");
          }
        });
        await fsp.rename(tmpLocal, targetFile);
      } catch (err) {
        await fsp.rm(tmpLocal, { force: true }).catch(() => {});
        throw err;
      }
      filesDone += 1;
      emitFolderProgress(emit, sessionId, transferId, folderLabel, bytesSent, totalBytes, filesDone, totalFiles, "running");
    }

    const finalBytes = bytesSent > 0 ? bytesSent : totalBytes;
    emitFolderProgress(emit, sessionId, transferId, folderLabel, finalBytes, finalBytes, filesDone, totalFiles, "done");
    return {
      files: manifest.files.length,
      dirs: manifest.dirs.length,
      bytes: finalBytes,
      skippedSymlinks: manifest.skippedSymlinks,
    };
  } catch (err) {
    const cancelled = signal.aborted || err instanceof TransferCancelledError;
    emitFolderProgress(
      emit,
      sessionId,
      transferId,
      folderLabel,
      bytesSent,
      totalBytes,
      filesDone,
      totalFiles,
      cancelled ? "cancelled" : "error"
    );
    throw cancelled ? new TransferCancelledError() : err;
  }
}

export async function runTransferDirRemoteToRemote(params: {
  srcSessionId: string;
  dstSessionId: string;
  transferId: string;
  srcSftp: SFTPWrapper;
  dstSftp: SFTPWrapper;
  srcDir: string;
  dstDir: string;
  signal: AbortSignal;
  emit: EmitFn;
}): Promise<SftpFolderTransferResult> {
  const { srcSessionId, dstSessionId, transferId, srcSftp, dstSftp, srcDir, dstDir, signal, emit } = params;
  const folderLabel = path.posix.basename(srcDir) || "folder";

  if (srcSessionId === dstSessionId) {
    const [realSrc, realDst] = await Promise.all([
      sftpCall<string>((cb) => srcSftp.realpath(srcDir, cb)).catch(() => path.posix.resolve(srcDir)),
      sftpCall<string>((cb) => dstSftp.realpath(dstDir, cb)).catch(() => path.posix.resolve(dstDir)),
    ]);
    const normSrc = path.posix.normalize(realSrc);
    const normDst = path.posix.normalize(realDst);
    const srcPrefix = normSrc.endsWith("/") ? normSrc : `${normSrc}/`;
    if (normDst === normSrc || normDst.startsWith(srcPrefix)) {
      throw new Error("Нельзя копировать директорию внутрь самой себя");
    }
  }

  let bytesSent = 0;
  let totalBytes = 0;
  let filesDone = 0;
  let totalFiles = 0;

  try {
    const manifest = await walkRemoteDir(srcSftp, srcDir, signal);
    totalBytes = manifest.totalBytes;
    totalFiles = manifest.files.length;
    emitFolderProgress(emit, srcSessionId, transferId, folderLabel, 0, totalBytes, 0, totalFiles, "running");

    for (const relParts of manifest.dirs) {
      throwIfAborted(signal);
      const targetDir = relParts.reduce((acc, part) => joinPosix(acc, part), dstDir);
      await ensureRemoteDir(dstSftp, targetDir);
    }

    let lastEmitAt = Date.now();
    for (const file of manifest.files) {
      throwIfAborted(signal);
      const targetFile = file.relParts.reduce((acc, part) => joinPosix(acc, part), dstDir);
      const rs = srcSftp.createReadStream(file.srcPath);
      const ws = dstSftp.createWriteStream(targetFile);
      await pipeStreamAbortable(rs, ws, signal, (delta) => {
        bytesSent += delta;
        const now = Date.now();
        if (now - lastEmitAt >= PROGRESS_THROTTLE_MS) {
          lastEmitAt = now;
          emitFolderProgress(emit, srcSessionId, transferId, folderLabel, bytesSent, totalBytes, filesDone, totalFiles, "running");
        }
      });
      filesDone += 1;
      emitFolderProgress(emit, srcSessionId, transferId, folderLabel, bytesSent, totalBytes, filesDone, totalFiles, "running");
    }

    const finalBytes = bytesSent > 0 ? bytesSent : totalBytes;
    emitFolderProgress(emit, srcSessionId, transferId, folderLabel, finalBytes, finalBytes, filesDone, totalFiles, "done");
    return {
      files: manifest.files.length,
      dirs: manifest.dirs.length,
      bytes: finalBytes,
      skippedSymlinks: manifest.skippedSymlinks,
    };
  } catch (err) {
    const cancelled = signal.aborted || err instanceof TransferCancelledError;
    emitFolderProgress(
      emit,
      srcSessionId,
      transferId,
      folderLabel,
      bytesSent,
      totalBytes,
      filesDone,
      totalFiles,
      cancelled ? "cancelled" : "error"
    );
    throw cancelled ? new TransferCancelledError() : err;
  }
}
