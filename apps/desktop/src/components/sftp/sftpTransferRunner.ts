import { randomUuid, toBase64 } from "@terminvox/core";
import {
  isTauriEnvironment,
  type SftpEntry,
  type SftpFolderTransferResult,
  type TerminvoxBackend,
} from "@terminvox/transport";
import type { TransferProgressItem } from "../../store/storeTypes";
import { downloadBlobFile } from "../../utils/downloadBlob";
import { sanitizeFileName } from "./sftpUtils";

const MAX_CLIENT_RECURSIVE_DEPTH = 32;
const MAX_CLIENT_RECURSIVE_FILES = 2_000;
const MAX_BROWSER_UPLOAD_BYTES = 512 * 1024 * 1024;

export function isNativeDesktop(): boolean {
  return (
    isTauriEnvironment() &&
    typeof navigator !== "undefined" &&
    !/android|iphone|ipad|ipod/i.test(navigator.userAgent)
  );
}

export async function invokeTauriCommand<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const internals = (
    window as unknown as {
      __TAURI_INTERNALS__?: { invoke?: <R>(command: string, payload?: Record<string, unknown>) => Promise<R> };
    }
  ).__TAURI_INTERNALS__;
  if (!internals?.invoke) {
    throw new Error("Tauri IPC недоступен в текущем окне");
  }
  return internals.invoke<T>(cmd, args);
}

export function createClientTransferId(): string {
  return `tx_ui_${randomUuid().replace(/-/g, "").slice(0, 12)}`;
}

export function isTransferCancelledError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { code?: unknown; name?: unknown };
  return e.code === "TRANSFER_CANCELLED" || e.name === "AbortError";
}

function makeCancelledError(): Error & { code: string } {
  const err = new Error("Передача отменена пользователем") as Error & { code: string };
  err.name = "AbortError";
  err.code = "TRANSFER_CANCELLED";
  return err;
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw makeCancelledError();
  }
}

function joinRemote(base: string, name: string): string {
  return base.endsWith("/") ? `${base}${name}` : `${base}/${name}`;
}

function joinLocal(base: string, name: string): string {
  const sep = base.includes("\\") ? "\\" : "/";
  return base.endsWith(sep) ? `${base}${name}` : `${base}${sep}${name}`;
}

export interface ExecuteSftpTransferParams {
  backend: TerminvoxBackend;
  entry: SftpEntry;
  src: string;
  dst: string;
  dstDir: string;
  localFsCloudDisabled: boolean;
  transferId: string;
  signal: AbortSignal;
  upsertTransfer: (item: TransferProgressItem) => void;
}

export interface ExecuteSftpTransferOutcome {
  message: string;
  cancelled?: boolean;
  shouldReloadTarget: boolean;
}

async function ensureRemoteDirQuiet(backend: TerminvoxBackend, sessionId: string, dirPath: string): Promise<void> {
  try {
    await backend.sftpMkdir(sessionId, dirPath);
  } catch (err) {
    // Allow already-existing directory when listing it succeeds
    try {
      await backend.sftpList(sessionId, dirPath);
    } catch {
      throw err;
    }
  }
}

async function uploadLocalDirNative(
  params: ExecuteSftpTransferParams,
  safeName: string,
  targetRoot: string
): Promise<SftpFolderTransferResult> {
  const { backend, entry, dst, transferId, signal, upsertTransfer } = params;
  const dirs: string[][] = [[]];
  const files: Array<{ rel: string[]; srcPath: string; size: number }> = [];
  let totalBytes = 0;
  let skippedSymlinks = 0;

  const walk = async (absDir: string, rel: string[], depth: number): Promise<void> => {
    throwIfAborted(signal);
    if (depth > MAX_CLIENT_RECURSIVE_DEPTH) {
      throw new Error(`Превышена максимальная глубина вложенности (${MAX_CLIENT_RECURSIVE_DEPTH})`);
    }
    const listed = await invokeTauriCommand<{ path: string; entries: SftpEntry[] }>("list_local_fs", {
      path: absDir,
    });
    for (const child of listed.entries) {
      throwIfAborted(signal);
      if (child.isSymlink) {
        skippedSymlinks += 1;
        continue;
      }
      const nextRel = [...rel, sanitizeFileName(child.name)];
      if (child.isDirectory) {
        dirs.push(nextRel);
        await walk(child.path, nextRel, depth + 1);
      } else {
        if (files.length >= MAX_CLIENT_RECURSIVE_FILES) {
          throw new Error(`Превышен лимит файлов при рекурсивной передаче (${MAX_CLIENT_RECURSIVE_FILES})`);
        }
        totalBytes += child.size;
        files.push({ rel: nextRel, srcPath: child.path, size: child.size });
      }
    }
  };

  await walk(entry.path, [], 0);
  let bytesSent = 0;
  let filesDone = 0;
  upsertTransfer({
    transferId,
    fileName: safeName,
    bytesSent: 0,
    totalBytes,
    filesDone: 0,
    totalFiles: files.length,
    status: "running",
  });

  for (const rel of dirs) {
    throwIfAborted(signal);
    const dirTarget = rel.reduce((acc, part) => joinRemote(acc, part), targetRoot);
    await ensureRemoteDirQuiet(backend, dst, dirTarget);
  }

  for (const file of files) {
    throwIfAborted(signal);
    const fileTarget = file.rel.reduce((acc, part) => joinRemote(acc, part), targetRoot);
    const b64 = await invokeTauriCommand<string>("read_local_file_base64", { path: file.srcPath });
    throwIfAborted(signal);
    await backend.sftpWriteFile(dst, fileTarget, b64, false, "base64");
    bytesSent += file.size;
    filesDone += 1;
    upsertTransfer({
      transferId,
      fileName: safeName,
      bytesSent,
      totalBytes,
      filesDone,
      totalFiles: files.length,
      status: "running",
    });
  }

  upsertTransfer({
    transferId,
    fileName: safeName,
    bytesSent,
    totalBytes: Math.max(bytesSent, totalBytes),
    filesDone,
    totalFiles: files.length,
    status: "done",
  });
  return { files: files.length, dirs: dirs.length, bytes: bytesSent, skippedSymlinks };
}

async function downloadRemoteDirNative(
  params: ExecuteSftpTransferParams,
  safeName: string,
  targetRoot: string
): Promise<SftpFolderTransferResult> {
  const { backend, entry, src, transferId, signal, upsertTransfer } = params;
  const dirs: string[][] = [[]];
  const files: Array<{ rel: string[]; srcPath: string; size: number }> = [];
  let totalBytes = 0;
  let skippedSymlinks = 0;

  const walk = async (absDir: string, rel: string[], depth: number): Promise<void> => {
    throwIfAborted(signal);
    if (depth > MAX_CLIENT_RECURSIVE_DEPTH) {
      throw new Error(`Превышена максимальная глубина вложенности (${MAX_CLIENT_RECURSIVE_DEPTH})`);
    }
    const listed = await backend.sftpList(src, absDir);
    for (const child of listed.entries) {
      throwIfAborted(signal);
      if (child.isSymlink) {
        skippedSymlinks += 1;
        continue;
      }
      const nextRel = [...rel, sanitizeFileName(child.name)];
      if (child.isDirectory) {
        dirs.push(nextRel);
        await walk(child.path, nextRel, depth + 1);
      } else {
        if (files.length >= MAX_CLIENT_RECURSIVE_FILES) {
          throw new Error(`Превышен лимит файлов при рекурсивной передаче (${MAX_CLIENT_RECURSIVE_FILES})`);
        }
        totalBytes += child.size;
        files.push({ rel: nextRel, srcPath: child.path, size: child.size });
      }
    }
  };

  await walk(entry.path, [], 0);
  let bytesSent = 0;
  let filesDone = 0;
  upsertTransfer({
    transferId,
    fileName: safeName,
    bytesSent: 0,
    totalBytes,
    filesDone: 0,
    totalFiles: files.length,
    status: "running",
  });

  for (const rel of dirs) {
    throwIfAborted(signal);
    const dirTarget = rel.reduce((acc, part) => joinLocal(acc, part), targetRoot);
    await invokeTauriCommand<void>("mkdir_local_fs", { path: dirTarget });
  }

  for (const file of files) {
    throwIfAborted(signal);
    const fileTarget = file.rel.reduce((acc, part) => joinLocal(acc, part), targetRoot);
    const remoteFile = await backend.sftpReadFile(src, file.srcPath, "base64");
    throwIfAborted(signal);
    const contentBase64 =
      remoteFile.encoding === "base64" ? remoteFile.content : toBase64(new TextEncoder().encode(remoteFile.content));
    await invokeTauriCommand<number>("write_local_file_base64", { path: fileTarget, contentBase64 });
    bytesSent += file.size;
    filesDone += 1;
    upsertTransfer({
      transferId,
      fileName: safeName,
      bytesSent,
      totalBytes,
      filesDone,
      totalFiles: files.length,
      status: "running",
    });
  }

  upsertTransfer({
    transferId,
    fileName: safeName,
    bytesSent,
    totalBytes: Math.max(bytesSent, totalBytes),
    filesDone,
    totalFiles: files.length,
    status: "done",
  });
  return { files: files.length, dirs: dirs.length, bytes: bytesSent, skippedSymlinks };
}

export async function executeSftpEntryTransfer(params: ExecuteSftpTransferParams): Promise<ExecuteSftpTransferOutcome> {
  const { backend, entry, src, dst, dstDir, localFsCloudDisabled, transferId, signal, upsertTransfer } = params;
  const safeName = sanitizeFileName(entry.name);
  const native = isNativeDesktop();

  try {
    if (entry.isDirectory) {
      if (src === "local" && dst && dst !== "local") {
        const targetPath = joinRemote(dstDir, safeName);
        const res = native
          ? await uploadLocalDirNative(params, safeName, targetPath)
          : await backend.sftpUploadDirLocal(dst, entry.path, targetPath, { transferId, signal });
        const skippedNote = res.skippedSymlinks > 0 ? `, пропущено ссылок: ${res.skippedSymlinks}` : "";
        return {
          message: `Загружена папка ${safeName} (файлов: ${res.files}, папок: ${res.dirs}${skippedNote})`,
          shouldReloadTarget: true,
        };
      }
      if (src !== "local" && (!dst || dst === "local")) {
        if (localFsCloudDisabled || !dst) {
          throw new Error(
            "Рекурсивное скачивание папок доступно в настольном приложении Terminvox или при локальном шлюзе. В браузере откройте папку и выберите файлы внутри."
          );
        }
        const targetPath = joinLocal(dstDir, safeName);
        const res = native
          ? await downloadRemoteDirNative(params, safeName, targetPath)
          : await backend.sftpDownloadDirLocal(src, entry.path, targetPath, { transferId, signal });
        const skippedNote = res.skippedSymlinks > 0 ? `, пропущено ссылок: ${res.skippedSymlinks}` : "";
        return {
          message: `Скачана папка ${safeName} (файлов: ${res.files}, папок: ${res.dirs}${skippedNote})`,
          shouldReloadTarget: true,
        };
      }
      if (src !== "local" && dst && dst !== "local") {
        const targetPath = joinRemote(dstDir, safeName);
        const res = await backend.sftpTransferDirRemoteToRemote(src, entry.path, dst, targetPath, {
          transferId,
          signal,
        });
        const skippedNote = res.skippedSymlinks > 0 ? `, пропущено ссылок: ${res.skippedSymlinks}` : "";
        return {
          message: `Передана папка ${safeName} по Remote ↔ Remote (файлов: ${res.files}, папок: ${res.dirs}${skippedNote})`,
          shouldReloadTarget: true,
        };
      }
      return { message: "Выберите удалённую панель назначения для передачи папки.", shouldReloadTarget: false };
    }

    if (src === "local" && dst && dst !== "local") {
      const targetPath = joinRemote(dstDir, safeName);
      if (native) {
        upsertTransfer({ transferId, fileName: safeName, bytesSent: 0, totalBytes: entry.size, status: "running" });
        const b64 = await invokeTauriCommand<string>("read_local_file_base64", { path: entry.path });
        throwIfAborted(signal);
        await backend.sftpWriteFile(dst, targetPath, b64, false, "base64");
        upsertTransfer({
          transferId,
          fileName: safeName,
          bytesSent: entry.size,
          totalBytes: entry.size,
          status: "done",
        });
      } else {
        await backend.sftpUploadLocal(dst, entry.path, targetPath, { transferId, signal });
      }
      return { message: `Загружен на сервер: ${safeName}`, shouldReloadTarget: true };
    }

    if (src !== "local" && (!dst || dst === "local")) {
      if (native && dst === "local") {
        const targetPath = joinLocal(dstDir, safeName);
        upsertTransfer({ transferId, fileName: safeName, bytesSent: 0, totalBytes: entry.size, status: "running" });
        const file = await backend.sftpReadFile(src, entry.path, "base64");
        throwIfAborted(signal);
        const contentBase64 =
          file.encoding === "base64" ? file.content : toBase64(new TextEncoder().encode(file.content));
        await invokeTauriCommand<number>("write_local_file_base64", { path: targetPath, contentBase64 });
        upsertTransfer({
          transferId,
          fileName: safeName,
          bytesSent: entry.size,
          totalBytes: entry.size,
          status: "done",
        });
        return { message: `Скачан локально: ${targetPath}`, shouldReloadTarget: true };
      }
      if (localFsCloudDisabled || !dst) {
        upsertTransfer({ transferId, fileName: safeName, bytesSent: 0, totalBytes: entry.size, status: "running" });
        const blob = await backend.sftpDownloadBlob(src, entry.path, { transferId, signal });
        downloadBlobFile(safeName, blob);
        upsertTransfer({
          transferId,
          fileName: safeName,
          bytesSent: entry.size,
          totalBytes: entry.size,
          status: "done",
        });
        return { message: `Скачивание начато: ${safeName}`, shouldReloadTarget: false };
      }
      const targetPath = joinLocal(dstDir, safeName);
      await backend.sftpDownloadLocal(src, entry.path, targetPath, { transferId, signal });
      return { message: `Скачан локально: ${targetPath}`, shouldReloadTarget: true };
    }

    if (src !== "local" && dst && dst !== "local") {
      const targetPath = joinRemote(dstDir, safeName);
      await backend.sftpTransferRemoteToRemote(src, entry.path, dst, targetPath, { transferId, signal });
      return { message: `Передан по Remote ↔ Remote: ${safeName}`, shouldReloadTarget: true };
    }
    return { message: "Выберите панель назначения.", shouldReloadTarget: false };
  } catch (err) {
    if (isTransferCancelledError(err)) {
      upsertTransfer({
        transferId,
        fileName: safeName,
        bytesSent: 0,
        totalBytes: entry.isDirectory ? 0 : entry.size,
        status: "cancelled",
      });
      return { message: `Передача отменена: ${safeName}`, cancelled: true, shouldReloadTarget: true };
    }
    throw err;
  }
}

export async function executeCloudFolderUpload(params: {
  backend: TerminvoxBackend;
  sessionId: string;
  remoteBaseDir: string;
  files: FileList;
  transferId: string;
  signal: AbortSignal;
  upsertTransfer: (item: TransferProgressItem) => void;
}): Promise<{ files: number; dirs: number; cancelled?: boolean }> {
  const { backend, sessionId, remoteBaseDir, files, transferId, signal, upsertTransfer } = params;
  const list = Array.from(files);
  if (list.length === 0) return { files: 0, dirs: 0 };
  if (list.length > MAX_CLIENT_RECURSIVE_FILES) {
    throw new Error(`Превышен лимит файлов при загрузке папки (${MAX_CLIENT_RECURSIVE_FILES})`);
  }

  let totalBytes = 0;
  const planned: Array<{ file: File; relParts: string[] }> = [];
  const dirSet = new Set<string>();

  for (const file of list) {
    if (file.size > MAX_BROWSER_UPLOAD_BYTES) {
      throw new Error(`Файл "${file.name}" превышает лимит потоковой загрузки (512 МБ).`);
    }
    const relRaw = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
    const rawParts = relRaw.split(/[\\/]+/).filter(Boolean);
    const relParts = rawParts.map((seg) => sanitizeFileName(seg)).filter((seg) => seg && seg !== "." && seg !== "..");
    if (relParts.length === 0) continue;
    totalBytes += file.size;
    planned.push({ file, relParts });
    for (let i = 1; i < relParts.length; i++) {
      dirSet.add(relParts.slice(0, i).join("/"));
    }
  }

  const label = planned[0]?.relParts.length > 1 ? planned[0].relParts[0] : "Папка";
  const orderedDirs = Array.from(dirSet).sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b));
  let bytesSent = 0;
  let filesDone = 0;

  upsertTransfer({
    transferId,
    fileName: label,
    bytesSent: 0,
    totalBytes,
    filesDone: 0,
    totalFiles: planned.length,
    status: "running",
  });

  try {
    for (const relDir of orderedDirs) {
      throwIfAborted(signal);
      const targetDir = relDir.split("/").reduce((acc, part) => joinRemote(acc, part), remoteBaseDir);
      await ensureRemoteDirQuiet(backend, sessionId, targetDir);
    }

    for (const item of planned) {
      throwIfAborted(signal);
      const targetFile = item.relParts.reduce((acc, part) => joinRemote(acc, part), remoteBaseDir);
      await backend.sftpUploadBlob(sessionId, targetFile, item.file, {
        transferId: `${transferId}_${filesDone}`,
        signal,
      });
      bytesSent += item.file.size;
      filesDone += 1;
      upsertTransfer({
        transferId,
        fileName: label,
        bytesSent,
        totalBytes,
        filesDone,
        totalFiles: planned.length,
        status: "running",
      });
    }

    upsertTransfer({
      transferId,
      fileName: label,
      bytesSent,
      totalBytes: Math.max(bytesSent, totalBytes),
      filesDone,
      totalFiles: planned.length,
      status: "done",
    });
    return { files: filesDone, dirs: orderedDirs.length };
  } catch (err) {
    if (isTransferCancelledError(err)) {
      upsertTransfer({
        transferId,
        fileName: label,
        bytesSent,
        totalBytes,
        filesDone,
        totalFiles: planned.length,
        status: "cancelled",
      });
      return { files: filesDone, dirs: orderedDirs.length, cancelled: true };
    }
    upsertTransfer({
      transferId,
      fileName: label,
      bytesSent,
      totalBytes,
      filesDone,
      totalFiles: planned.length,
      status: "error",
    });
    throw err;
  }
}
