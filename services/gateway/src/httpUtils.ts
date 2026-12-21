import dns from "node:dns/promises";
import net from "node:net";
import { classifyIpOrHost, stripHostZone } from "./netSecurity.js";

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export const MAX_AI_RESPONSE_BYTES = 2 * 1024 * 1024;

export async function readBoundedText(res: Response, maxBytes: number): Promise<string> {
  const body = res.body;
  if (!body) return "";
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new HttpError(502, "Ответ VoxAI превышает допустимый размер");
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength))).toString("utf8");
}

export function classifyIpOrHostname(hostname: string, blockPrivate: boolean): "metadata" | "private" | null {
  const cls = classifyIpOrHost(hostname);
  if (cls === "metadata") return "metadata";
  if (!blockPrivate) return null;
  if (cls === "loopback" || cls === "private") return "private";
  return null;
}

export async function assertValidEndpointUrl(rawUrl: string, disableHostLocal = false): Promise<string> {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    throw new HttpError(400, "Invalid AI endpoint URL");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    throw new HttpError(400, "Invalid AI endpoint protocol");
  }
  if (u.username || u.password) {
    throw new HttpError(400, "Endpoint URL must not contain embedded credentials");
  }

  const blockPrivate = disableHostLocal && process.env.TERMINVOX_ALLOW_PRIVATE_AI !== "1";
  const hostReason = classifyIpOrHostname(u.hostname, blockPrivate);
  if (hostReason === "metadata") {
    throw new HttpError(403, "Access to cloud metadata or link-local endpoint is forbidden");
  }
  if (hostReason === "private") {
    throw new HttpError(403, "Access to private/loopback AI endpoint is disabled on bastion host");
  }

  const cleanHost = stripHostZone(u.hostname);
  if (!net.isIP(cleanHost)) {
    try {
      const resolved = await dns.lookup(cleanHost, { all: true });
      if (resolved.length === 0 && blockPrivate) {
        throw new HttpError(403, "Unable to verify resolved AI endpoint IP in hardened mode");
      }
      for (const entry of resolved) {
        const ipReason = classifyIpOrHostname(entry.address, blockPrivate);
        if (ipReason === "metadata") {
          throw new HttpError(403, "Resolved AI endpoint points to forbidden cloud metadata/link-local address");
        }
        if (ipReason === "private") {
          throw new HttpError(403, "Resolved AI endpoint points to forbidden private/loopback address");
        }
      }
    } catch (err) {
      if (err instanceof HttpError) throw err;
      if (blockPrivate) {
        throw new HttpError(403, "Unable to verify resolved AI endpoint IP in hardened mode");
      }
    }
  }

  return `${u.origin}${u.pathname.replace(/\/+$/, "")}`;
}
