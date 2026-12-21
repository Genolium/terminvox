import fsSync from "node:fs";
import fs from "node:fs/promises";
import type http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import zlib from "node:zlib";

const gzipAsync = promisify(zlib.gzip);

const HTML_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self' http: https: ws: wss:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'";
const SVG_CSP = "default-src 'none'; style-src 'unsafe-inline'";

const COMPRESSIBLE_EXTS = new Set([".html", ".js", ".css", ".svg", ".json", ".webmanifest"]);

export const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

export function resolveDefaultStaticDir(): string | null {
  const explicit = process.env.TERMINVOX_STATIC_DIR;
  if (explicit && fsSync.existsSync(explicit)) return path.resolve(explicit);
  const candidate = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../apps/desktop/dist");
  return fsSync.existsSync(candidate) ? candidate : null;
}

export function matchesIfNoneMatch(headerValue: string | undefined, etag: string): boolean {
  if (!headerValue) return false;
  const trimmed = headerValue.trim();
  if (!trimmed) return false;
  if (trimmed === "*") return true;
  return trimmed.split(",").some((part) => part.trim() === etag);
}

function appendVary(existing: string | undefined, value: string): string {
  if (!existing || !existing.trim()) return value;
  const parts = existing.split(",").map((p) => p.trim().toLowerCase());
  if (parts.includes(value.toLowerCase())) return existing;
  return `${existing}, ${value}`;
}

export interface ServeStaticOptions {
  staticDir: string | null;
  pathname: string;
  baseHeaders: Record<string, string>;
  onJsonError: (status: number, message: string) => void;
}

export async function serveStaticRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  opts: ServeStaticOptions
): Promise<void> {
  const { staticDir, pathname, baseHeaders, onJsonError } = opts;
  if (!staticDir) {
    onJsonError(404, "Not found");
    return;
  }

  let decodedPathname: string;
  try {
    decodedPathname = decodeURIComponent(pathname);
  } catch {
    onJsonError(400, "Malformed URL path");
    return;
  }

  const relPath = decodedPathname === "/" ? "index.html" : decodedPathname.replace(/^\/+/, "");
  const resolved = path.resolve(staticDir, relPath);
  const safeBase = staticDir.endsWith(path.sep) ? staticDir : staticDir + path.sep;
  if (resolved !== staticDir && !resolved.startsWith(safeBase)) {
    onJsonError(403, "Forbidden path");
    return;
  }

  let realBase: string;
  try {
    realBase = await fs.realpath(staticDir);
  } catch {
    onJsonError(404, "Static file not found");
    return;
  }
  const safeRealBase = realBase.endsWith(path.sep) ? realBase : realBase + path.sep;

  let targetFile = resolved;
  let isHtml = targetFile.toLowerCase().endsWith(".html");
  let targetStat: Awaited<ReturnType<typeof fs.stat>> | null = null;
  try {
    const st = await fs.stat(targetFile);
    if (st.isFile()) {
      const realTarget = await fs.realpath(targetFile);
      if (realTarget !== realBase && !realTarget.startsWith(safeRealBase)) {
        onJsonError(403, "Forbidden path");
        return;
      }
      targetFile = realTarget;
      targetStat = st;
    }
  } catch {
    // Fallback to SPA index.html
  }

  if (!targetStat) {
    const fallbackFile = path.join(staticDir, "index.html");
    isHtml = true;
    try {
      const realFallback = await fs.realpath(fallbackFile);
      if (realFallback !== realBase && !realFallback.startsWith(safeRealBase)) {
        onJsonError(403, "Forbidden path");
        return;
      }
      targetFile = realFallback;
    } catch {
      onJsonError(404, "Static file not found");
      return;
    }
  }

  try {
    const st = targetStat ?? (await fs.stat(targetFile));
    const ext = path.extname(targetFile).toLowerCase();
    const etag = `W/"${st.size}-${Math.trunc(st.mtimeMs)}"`;
    const compressible = st.size > 1024 && COMPRESSIBLE_EXTS.has(ext);
    const headers: Record<string, string> = {
      ...baseHeaders,
      "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
      "Content-Length": String(st.size),
      ETag: etag,
      "Cache-Control": targetFile.includes(`${path.sep}assets${path.sep}`)
        ? "public, max-age=31536000, immutable"
        : "no-cache",
    };
    if (compressible) {
      headers.Vary = appendVary(headers.Vary, "Accept-Encoding");
    }
    if (isHtml) {
      headers["Content-Security-Policy"] = HTML_CSP;
    } else if (ext === ".svg") {
      headers["Content-Security-Policy"] = SVG_CSP;
    }

    const ifNoneMatch = typeof req.headers["if-none-match"] === "string" ? req.headers["if-none-match"] : undefined;
    if (matchesIfNoneMatch(ifNoneMatch, etag)) {
      const notModifiedHeaders: Record<string, string> = { ...headers };
      delete notModifiedHeaders["Content-Length"];
      res.writeHead(304, notModifiedHeaders);
      res.end();
      return;
    }

    if (req.method === "HEAD") {
      res.writeHead(200, headers);
      res.end();
      return;
    }

    const data = await fs.readFile(targetFile);
    const acceptEncoding = typeof req.headers["accept-encoding"] === "string" ? req.headers["accept-encoding"] : "";
    if (compressible && /\bgzip\b/i.test(acceptEncoding)) {
      const gz = await gzipAsync(data);
      headers["Content-Encoding"] = "gzip";
      headers["Content-Length"] = String(gz.length);
      res.writeHead(200, headers);
      res.end(gz);
      return;
    }

    res.writeHead(200, headers);
    res.end(data);
  } catch {
    onJsonError(404, "Static file not found");
  }
}
