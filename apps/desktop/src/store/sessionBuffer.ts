export const MAX_SESSION_BUFFER_CHARS = 256_000;

const dataListeners = new Map<string, Set<(chunk: string) => void>>();
const sessionBuffers = new Map<string, { chunks: string[]; headIdx: number; totalLen: number }>();

export function getSessionBuffer(sessionId: string): string {
  const entry = sessionBuffers.get(sessionId);
  if (!entry || entry.headIdx >= entry.chunks.length) return "";
  if (entry.headIdx === 0 && entry.chunks.length === 1) return entry.chunks[0];
  const joined = entry.headIdx === 0 ? entry.chunks.join("") : entry.chunks.slice(entry.headIdx).join("");
  entry.chunks = [joined];
  entry.headIdx = 0;
  entry.totalLen = joined.length;
  return joined;
}

export function getSessionBufferLength(sessionId: string): number {
  return sessionBuffers.get(sessionId)?.totalLen ?? 0;
}

export function clearSessionScrollback(sessionId: string): void {
  sessionBuffers.delete(sessionId);
}

export function appendSessionBuffer(sessionId: string, chunk: string): void {
  if (!chunk) return;
  const normalizedChunk =
    chunk.length > MAX_SESSION_BUFFER_CHARS ? chunk.slice(chunk.length - MAX_SESSION_BUFFER_CHARS) : chunk;
  let entry = sessionBuffers.get(sessionId);
  if (!entry) {
    entry = { chunks: [normalizedChunk], headIdx: 0, totalLen: normalizedChunk.length };
    sessionBuffers.set(sessionId, entry);
    return;
  }
  entry.chunks.push(normalizedChunk);
  entry.totalLen += normalizedChunk.length;
  while (entry.totalLen > MAX_SESSION_BUFFER_CHARS && entry.chunks.length - entry.headIdx > 1) {
    const head = entry.chunks[entry.headIdx];
    if (entry.totalLen - head.length >= MAX_SESSION_BUFFER_CHARS) {
      entry.chunks[entry.headIdx] = "";
      entry.headIdx += 1;
      entry.totalLen -= head.length;
    } else {
      const trim = entry.totalLen - MAX_SESSION_BUFFER_CHARS;
      entry.chunks[entry.headIdx] = head.slice(trim);
      entry.totalLen = MAX_SESSION_BUFFER_CHARS;
      break;
    }
  }
  if (entry.headIdx >= 64) {
    entry.chunks = entry.chunks.slice(entry.headIdx);
    entry.headIdx = 0;
  }
}

export function clearSessionBuffer(sessionId: string): void {
  sessionBuffers.delete(sessionId);
}

export function notifySessionListeners(sessionId: string, chunk: string): void {
  const subs = dataListeners.get(sessionId);
  if (!subs) return;
  for (const cb of subs) {
    try {
      cb(chunk);
    } catch {
      // Isolate listener failure
    }
  }
}

export function emitBufferedChunkToListeners(sessionId: string, chunk: string): void {
  appendSessionBuffer(sessionId, chunk);
  notifySessionListeners(sessionId, chunk);
}

export function extractCwdFromTerminalData(chunk: string): string | null {
  if (!chunk || !chunk.includes("\x1b]")) return null;
  let latest: string | null = null;
  const osc7 = /\x1b\]7;file:\/\/[^/\x07\x1b]*\/([^\x07\x1b]*)(?:\x07|\x1b\\)/g;
  for (const m of chunk.matchAll(osc7)) {
    const raw = m[1] ?? "";
    if (!raw) {
      latest = "/";
      continue;
    }
    try {
      const decoded = decodeURIComponent(raw);
      if (/^[A-Za-z]:/.test(decoded)) {
        latest = decoded.replace(/\//g, "\\");
      } else {
        latest = decoded.startsWith("/") ? decoded : `/${decoded}`;
      }
    } catch {
      latest = raw.startsWith("/") ? raw : `/${raw}`;
    }
  }
  if (latest) return latest.replace(/[\x00-\x1f\x7f]/g, "") || null;

  const oscTitle = /\x1b\][02];[^:\x07\x1b]+:\s*(~[^\x07\x1b]*|\/[^\x07\x1b]*|[A-Za-z]:\\[^\x07\x1b]*)(?:\x07|\x1b\\)/g;
  for (const m of chunk.matchAll(oscTitle)) {
    const cleaned = m[1]?.replace(/[\x00-\x1f\x7f]/g, "").trim();
    if (cleaned) latest = cleaned;
  }
  return latest;
}

export function subscribeSessionData(sessionId: string, cb: (chunk: string) => void): () => void {
  const set = dataListeners.get(sessionId) ?? new Set();
  set.add(cb);
  dataListeners.set(sessionId, set);
  return () => {
    set.delete(cb);
    if (set.size === 0 && dataListeners.get(sessionId) === set) {
      dataListeners.delete(sessionId);
    }
  };
}
