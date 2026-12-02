import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

const writeQueues = new Map<string, Promise<void>>();

/**
 * Serializes and atomically writes JSON to disk via temp-file + rename with restrictive 0o600 permissions.
 * Prevents partial-file corruption under concurrent writes and secret exposure on multi-user hosts.
 */
export async function writeJsonAtomic(filePath: string, data: unknown): Promise<void> {
  const prev = writeQueues.get(filePath) ?? Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(async () => {
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      const tmp = `${filePath}.${crypto.randomBytes(6).toString("hex")}.tmp`;
      const body = JSON.stringify(data, null, 2);
      await fs.writeFile(tmp, body, { encoding: "utf8", mode: 0o600 });
      await fs.rename(tmp, filePath);
    });
  writeQueues.set(filePath, next);
  try {
    await next;
  } finally {
    if (writeQueues.get(filePath) === next) {
      writeQueues.delete(filePath);
    }
  }
}
