import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const FALLBACK_VERSION = "2.10.1";

function readPackageVersion(): string {
  const baseDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(baseDir, "../../../package.json"),
    path.resolve(baseDir, "../../package.json"),
  ];
  for (const pkgPath of candidates) {
    try {
      const raw = fs.readFileSync(pkgPath, "utf8");
      const parsed = JSON.parse(raw) as { version?: unknown };
      if (typeof parsed.version === "string" && parsed.version.trim().length > 0) {
        return parsed.version.trim();
      }
    } catch {
      // Try next candidate
    }
  }
  return FALLBACK_VERSION;
}

export const APP_VERSION = readPackageVersion();
