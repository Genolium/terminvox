import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

const writeQueues = new Map<string, Promise<void>>();

async function renameWithWindowsRetry(src: string, dst: string): Promise<void> {
  const maxAttempts = process.platform === "win32" ? 4 : 1;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      await fs.rename(src, dst);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (attempt + 1 < maxAttempts && (code === "EPERM" || code === "EACCES" || code === "EBUSY")) {
        await new Promise((r) => setTimeout(r, 15 * (attempt + 1)));
        continue;
      }
      throw err;
    }
  }
}

function enqueueFileOp(filePath: string, task: () => Promise<void>): Promise<void> {
  const queueKey = path.resolve(filePath);
  const prev = writeQueues.get(queueKey) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(task);
  writeQueues.set(queueKey, next);
  return next.finally(() => {
    if (writeQueues.get(queueKey) === next) {
      writeQueues.delete(queueKey);
    }
  });
}

/**
 * Serializes and atomically writes JSON to disk via temp-file + rename with restrictive 0o600 permissions.
 * Cleans up temp files on error and prevents partial-file corruption under concurrent writes.
 */
export async function writeJsonAtomic(filePath: string, data: unknown, compact = false): Promise<void> {
  await enqueueFileOp(filePath, async () => {
    await fs.mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
    const tmp = `${filePath}.${crypto.randomBytes(6).toString("hex")}.tmp`;
    const body = compact ? JSON.stringify(data) : JSON.stringify(data, null, 2);
    try {
      const fh = await fs.open(tmp, "wx", 0o600);
      try {
        await fh.writeFile(body, "utf8");
        await fh.sync();
      } finally {
        await fh.close();
      }
      await renameWithWindowsRetry(tmp, filePath);
    } catch (err) {
      await fs.rm(tmp, { force: true }).catch(() => {});
      throw err;
    }
  });
}

/**
 * Serializes file deletion on the same per-path queue as `writeJsonAtomic`
 * so concurrent save/delete sequences never resurrect deleted files.
 */
export async function removeFileQueued(filePath: string): Promise<void> {
  await enqueueFileOp(filePath, async () => {
    await fs.rm(filePath, { force: true });
  });
}
