import type { TerminalTheme, VaultSnapshot } from "../models/vault.js";

export interface SyncableRecord {
  id: string;
  updatedAt: number;
  hlc: string;
  deleted?: boolean;
}

const MAX_FUTURE_DRIFT_MS = 5 * 60 * 1000;
const DEFAULT_TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const STRICT_UINT_RE = /^\d+$/;

/**
 * Parses an HLC string of the form "<physicalMs>:<counter>:<nodeId>".
 */
export function parseHlc(hlc: string): [number, number, string] {
  if (typeof hlc !== "string" || !hlc) return [0, 0, "local"];
  const parts = hlc.split(":");
  const rawPhysStr = parts[0] ?? "0";
  const rawCntStr = parts[1] ?? "0";
  const rawPhys = STRICT_UINT_RE.test(rawPhysStr) ? Number(rawPhysStr) : 0;
  const rawCounter = STRICT_UINT_RE.test(rawCntStr) ? Number(rawCntStr) : 0;
  const phys = Number.isSafeInteger(rawPhys) && rawPhys > 0 ? rawPhys : 0;
  const counter = Number.isSafeInteger(rawCounter) && rawCounter > 0 ? rawCounter : 0;
  const nodeId = parts.slice(2).join(":") || "local";
  return [phys, counter, nodeId];
}

export function compareHlc(a: string, b: string): number {
  const [pa, ca, na] = parseHlc(a);
  const [pb, cb, nb] = parseHlc(b);
  if (pa !== pb) return pa - pb;
  if (ca !== cb) return ca - cb;
  return na < nb ? -1 : na > nb ? 1 : 0;
}

function sanitizeNodeId(nodeId: string): string {
  const clean = (nodeId || "local").replace(/:/g, "_").trim();
  return clean || "local";
}

export function tickHlc(prevHlc: string, nowMs: number, nodeId: string): string {
  const [prevPhys, prevCounter] = parseHlc(prevHlc);
  const safeNow = Number.isFinite(nowMs) && nowMs > 0 ? Math.floor(nowMs) : Date.now();
  const safeNode = sanitizeNodeId(nodeId);
  // Protect against a single far-future skewed device clock poisoning subsequent timestamps
  if (prevPhys > safeNow + MAX_FUTURE_DRIFT_MS || safeNow > prevPhys) {
    return `${safeNow}:0:${safeNode}`;
  }
  return `${prevPhys}:${prevCounter + 1}:${safeNode}`;
}

/**
 * Clamps a potentially future-skewed incoming remote HLC to nowMs + MAX_FUTURE_DRIFT_MS
 * so a misconfigured peer clock cannot permanently lock out healthy devices.
 */
export function clampRemoteHlc(hlc: string, nowMs = Date.now()): string {
  const [phys, counter, nodeId] = parseHlc(hlc);
  const safeNow = Number.isFinite(nowMs) && nowMs > 0 ? Math.floor(nowMs) : Date.now();
  const maxAllowed = safeNow + MAX_FUTURE_DRIFT_MS;
  if (phys > maxAllowed) {
    return `${maxAllowed}:${counter}:${sanitizeNodeId(nodeId)}`;
  }
  return `${phys}:${counter}:${sanitizeNodeId(nodeId)}`;
}

function canonicalJson(val: unknown): string {
  if (val === null || typeof val !== "object") return JSON.stringify(val);
  if (Array.isArray(val)) return `[${val.map(canonicalJson).join(",")}]`;
  const obj = val as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  const pairs: string[] = [];
  for (const k of keys) {
    if (obj[k] !== undefined) {
      pairs.push(`${JSON.stringify(k)}:${canonicalJson(obj[k])}`);
    }
  }
  return `{${pairs.join(",")}}`;
}

function chooseRecordDeterministic<T extends SyncableRecord>(a: T, b: T): T {
  const cmp = compareHlc(b.hlc, a.hlc);
  if (cmp > 0) return b;
  if (cmp < 0) return a;
  if (b.updatedAt !== a.updatedAt) return b.updatedAt > a.updatedAt ? b : a;
  const delA = a.deleted ? 1 : 0;
  const delB = b.deleted ? 1 : 0;
  if (delA !== delB) return delB > delA ? b : a;
  const jsonA = canonicalJson(a);
  const jsonB = canonicalJson(b);
  return jsonB > jsonA ? b : a;
}

export function mergeRecordLists<T extends SyncableRecord>(
  local: T[],
  remote: T[],
  nowMs?: number
): T[] {
  const merged = new Map<string, T>();
  const clamp = nowMs !== undefined;
  for (const list of [local, remote]) {
    for (const rawItem of list) {
      const item = clamp ? { ...rawItem, hlc: clampRemoteHlc(rawItem.hlc, nowMs) } : rawItem;
      const existing = merged.get(item.id);
      if (!existing) {
        merged.set(item.id, item);
      } else {
        merged.set(item.id, chooseRecordDeterministic(existing, item));
      }
    }
  }
  return Array.from(merged.values()).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * Removes expired deleted tombstones older than `ttlMs` to keep snapshot sizes below Zod caps.
 */
export function pruneTombstones<T extends SyncableRecord>(
  records: T[],
  nowMs = Date.now(),
  ttlMs = DEFAULT_TOMBSTONE_TTL_MS
): T[] {
  const safeNow = Number.isFinite(nowMs) && nowMs > 0 ? Math.floor(nowMs) : Date.now();
  const cutoff = safeNow - Math.max(0, ttlMs);
  return records.filter((r) => {
    if (!r.deleted) return true;
    const [phys] = parseHlc(r.hlc);
    const ts = phys > 0 ? phys : r.updatedAt;
    return ts >= cutoff;
  });
}

function maxSnapshotHlc(snap: VaultSnapshot): string {
  let max = "0:0:local";
  const collections: ReadonlyArray<ReadonlyArray<{ hlc: string }>> = [
    snap.vaults,
    snap.groups,
    snap.hosts,
    snap.identities,
    snap.keys,
    snap.knownHosts,
    snap.tunnels,
    snap.snippets,
    snap.workspaces,
  ];
  for (const list of collections) {
    for (const item of list) {
      if (compareHlc(item.hlc, max) > 0) max = item.hlc;
    }
  }
  return max;
}

const MAX_COMMAND_HISTORY = 300;
const SNAPSHOT_LIMITS = {
  vaults: 100,
  groups: 2000,
  hosts: 10000,
  identities: 2000,
  keys: 2000,
  knownHosts: 10000,
  tunnels: 2000,
  snippets: 5000,
  workspaces: 500,
  customThemes: 200,
} as const;

function chooseThemeDeterministic(a: TerminalTheme, b: TerminalTheme): TerminalTheme {
  const cmp = compareHlc(b.hlc ?? "", a.hlc ?? "");
  if (cmp > 0) return b;
  if (cmp < 0) return a;
  const updA = a.updatedAt ?? 0;
  const updB = b.updatedAt ?? 0;
  if (updB !== updA) return updB > updA ? b : a;
  const delA = a.deleted ? 1 : 0;
  const delB = b.deleted ? 1 : 0;
  if (delA !== delB) return delB > delA ? b : a;
  return canonicalJson(b) > canonicalJson(a) ? b : a;
}

function mergeCustomThemes(
  local: TerminalTheme[],
  remote: TerminalTheme[],
  nowMs?: number
): TerminalTheme[] {
  const merged = new Map<string, TerminalTheme>();
  const clamp = nowMs !== undefined;
  for (const list of [local, remote]) {
    for (const rawTheme of list) {
      const theme =
        clamp && rawTheme.hlc !== undefined
          ? { ...rawTheme, hlc: clampRemoteHlc(rawTheme.hlc, nowMs) }
          : rawTheme;
      const existing = merged.get(theme.id);
      if (!existing) {
        merged.set(theme.id, theme);
      } else {
        merged.set(theme.id, chooseThemeDeterministic(existing, theme));
      }
    }
  }
  return Array.from(merged.values()).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function resolveThemeEntry(
  snap: VaultSnapshot,
  fallbackHlc: string,
  nowMs?: number
): { id: string; hlc: string } {
  const id = typeof snap.defaultThemeId === "string" ? snap.defaultThemeId : "";
  const rawHlc = snap.defaultThemeHlc ?? fallbackHlc;
  const hlc = nowMs !== undefined ? clampRemoteHlc(rawHlc, nowMs) : rawHlc;
  return { id, hlc };
}

function chooseDefaultTheme(
  a: { id: string; hlc: string },
  b: { id: string; hlc: string }
): { id: string; hlc: string } {
  if (Boolean(a.id) !== Boolean(b.id)) return b.id ? b : a;
  const cmp = compareHlc(b.hlc, a.hlc);
  if (cmp > 0) return b;
  if (cmp < 0) return a;
  return b.id > a.id ? b : a;
}

function extractHistoryMap(
  snap: VaultSnapshot,
  fallbackHlc: string,
  nowMs?: number
): Map<string, string> {
  const map = new Map<string, string>();
  const [basePhys, baseCnt, baseNode] = parseHlc(fallbackHlc);
  const safeCnt = Math.min(baseCnt, 9_000_000_000_000);
  const safeNode = sanitizeNodeId(baseNode);
  const meta = snap.commandHistoryMeta;
  const list = snap.commandHistory ?? [];

  const upsert = (cmd: string, rawHlc: string) => {
    const hlc = nowMs !== undefined ? clampRemoteHlc(rawHlc, nowMs) : rawHlc;
    const prev = map.get(cmd);
    if (!prev || compareHlc(hlc, prev) > 0) {
      map.set(cmd, hlc);
    }
  };

  for (let idx = 0; idx < list.length; idx += 1) {
    const entry = list[idx];
    if (typeof entry !== "string" || !entry) continue;
    const metaHlc = meta && Object.prototype.hasOwnProperty.call(meta, entry) ? meta[entry] : undefined;
    const rawHlc =
      typeof metaHlc === "string" && metaHlc
        ? metaHlc
        : `${basePhys}:${safeCnt * 1000 + (999 - Math.min(idx, 999))}:${safeNode}`;
    upsert(entry, rawHlc);
  }

  if (meta && typeof meta === "object") {
    for (const [cmd, rawHlc] of Object.entries(meta)) {
      if (!cmd || typeof rawHlc !== "string" || !rawHlc) continue;
      upsert(cmd, rawHlc);
    }
  }

  return map;
}

function mergeCommandHistoryJoin(
  local: VaultSnapshot,
  remote: VaultSnapshot,
  localFallbackHlc: string,
  remoteFallbackHlc: string,
  nowMs?: number
): { commandHistory: string[]; commandHistoryMeta?: Record<string, string> } {
  const merged = extractHistoryMap(local, localFallbackHlc, nowMs);
  const remoteMap = extractHistoryMap(remote, remoteFallbackHlc, nowMs);
  for (const [cmd, hlc] of remoteMap.entries()) {
    const prev = merged.get(cmd);
    if (!prev || compareHlc(hlc, prev) > 0) {
      merged.set(cmd, hlc);
    }
  }

  const ordered = Array.from(merged.entries())
    .sort((a, b) => {
      const cmp = compareHlc(b[1], a[1]);
      if (cmp !== 0) return cmp;
      return b[0] > a[0] ? 1 : b[0] < a[0] ? -1 : 0;
    })
    .slice(0, MAX_COMMAND_HISTORY);

  if (ordered.length === 0) {
    return { commandHistory: [] };
  }
  const commandHistory = ordered.map(([cmd]) => cmd);
  const commandHistoryMeta: Record<string, string> = {};
  for (const [cmd, hlc] of ordered) {
    commandHistoryMeta[cmd] = hlc;
  }
  return { commandHistory, commandHistoryMeta };
}

/**
 * Deterministic, commutative, associative, and idempotent LWW-CRDT join of two decrypted vault snapshots.
 */
export function mergeVaultSnapshots(
  local: VaultSnapshot,
  remote: VaultSnapshot,
  nowMs?: number
): VaultSnapshot {
  const localMaxHlc = maxSnapshotHlc(local);
  const remoteMaxHlc = maxSnapshotHlc(remote);
  const localTheme = resolveThemeEntry(local, localMaxHlc, nowMs);
  const remoteTheme = resolveThemeEntry(remote, remoteMaxHlc, nowMs);
  const chosenTheme = chooseDefaultTheme(localTheme, remoteTheme);
  const preserveThemeHlc =
    Boolean(local.defaultThemeHlc || remote.defaultThemeHlc) ||
    (Boolean(chosenTheme.id) && chosenTheme.hlc !== "0:0:local");
  const { commandHistory, commandHistoryMeta } = mergeCommandHistoryJoin(
    local,
    remote,
    localMaxHlc,
    remoteMaxHlc,
    nowMs
  );

  const out: VaultSnapshot = {
    version: 1,
    vaults: mergeRecordLists(local.vaults, remote.vaults, nowMs),
    groups: mergeRecordLists(local.groups, remote.groups, nowMs),
    hosts: mergeRecordLists(local.hosts, remote.hosts, nowMs),
    identities: mergeRecordLists(local.identities, remote.identities, nowMs),
    keys: mergeRecordLists(local.keys, remote.keys, nowMs),
    knownHosts: mergeRecordLists(local.knownHosts, remote.knownHosts, nowMs),
    tunnels: mergeRecordLists(local.tunnels, remote.tunnels, nowMs),
    snippets: mergeRecordLists(local.snippets, remote.snippets, nowMs),
    workspaces: mergeRecordLists(local.workspaces, remote.workspaces, nowMs),
    customThemes: mergeCustomThemes(local.customThemes, remote.customThemes, nowMs),
    defaultThemeId: chosenTheme.id,
    commandHistory,
  };
  if (preserveThemeHlc) {
    out.defaultThemeHlc = chosenTheme.hlc;
  }
  if (commandHistoryMeta) {
    out.commandHistoryMeta = commandHistoryMeta;
  }
  if (local.teamKeypair && remote.teamKeypair) {
    const rawLocalHlc = local.teamKeypairHlc ?? "0:0:local";
    const rawRemoteHlc = remote.teamKeypairHlc ?? "0:0:local";
    const lHlc = nowMs !== undefined ? clampRemoteHlc(rawLocalHlc, nowMs) : rawLocalHlc;
    const rHlc = nowMs !== undefined ? clampRemoteHlc(rawRemoteHlc, nowMs) : rawRemoteHlc;
    const cmp = compareHlc(rHlc, lHlc);
    const pickRemote =
      cmp > 0 ||
      (cmp === 0 && remote.teamKeypair.ed25519PublicB64 > local.teamKeypair.ed25519PublicB64);
    out.teamKeypair = pickRemote ? remote.teamKeypair : local.teamKeypair;
    out.teamKeypairHlc = pickRemote ? rHlc : lHlc;
  } else if (local.teamKeypair) {
    out.teamKeypair = local.teamKeypair;
    if (local.teamKeypairHlc) {
      out.teamKeypairHlc = nowMs !== undefined ? clampRemoteHlc(local.teamKeypairHlc, nowMs) : local.teamKeypairHlc;
    }
  } else if (remote.teamKeypair) {
    out.teamKeypair = remote.teamKeypair;
    if (remote.teamKeypairHlc) {
      out.teamKeypairHlc = nowMs !== undefined ? clampRemoteHlc(remote.teamKeypairHlc, nowMs) : remote.teamKeypairHlc;
    }
  }
  return out;
}

function capRecordList<T extends SyncableRecord>(records: T[], maxLen: number): T[] {
  if (records.length <= maxLen) return records;
  const kept = [...records]
    .sort((a, b) => {
      const delDiff = (a.deleted ? 1 : 0) - (b.deleted ? 1 : 0);
      if (delDiff !== 0) return delDiff;
      const cmp = compareHlc(b.hlc, a.hlc);
      if (cmp !== 0) return cmp;
      if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    })
    .slice(0, maxLen);
  return kept.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function compactCustomThemes(
  themes: TerminalTheme[],
  nowMs: number,
  ttlMs: number
): TerminalTheme[] {
  const safeNow = Number.isFinite(nowMs) && nowMs > 0 ? Math.floor(nowMs) : Date.now();
  const cutoff = safeNow - Math.max(0, ttlMs);
  const pruned = themes.filter((t) => {
    if (!t.deleted) return true;
    const [phys] = parseHlc(t.hlc ?? "");
    const ts = phys > 0 ? phys : (t.updatedAt ?? 0);
    return ts >= cutoff;
  });
  if (pruned.length <= SNAPSHOT_LIMITS.customThemes) return pruned;
  return [...pruned]
    .sort((a, b) => {
      const delDiff = (a.deleted ? 1 : 0) - (b.deleted ? 1 : 0);
      if (delDiff !== 0) return delDiff;
      const cmp = compareHlc(b.hlc ?? "", a.hlc ?? "");
      if (cmp !== 0) return cmp;
      const updDiff = (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
      if (updDiff !== 0) return updDiff;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    })
    .slice(0, SNAPSHOT_LIMITS.customThemes)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * Prunes expired tombstones across all vault collections and enforces VaultSnapshotSchema array caps.
 */
export function compactVaultSnapshot(
  snap: VaultSnapshot,
  nowMs = Date.now(),
  ttlMs = DEFAULT_TOMBSTONE_TTL_MS
): VaultSnapshot {
  const safeNow = Number.isFinite(nowMs) && nowMs > 0 ? Math.floor(nowMs) : Date.now();
  const commandHistory = (snap.commandHistory ?? []).filter((c) => typeof c === "string" && c.length > 0).slice(0, MAX_COMMAND_HISTORY);
  let commandHistoryMeta: Record<string, string> | undefined;
  if (snap.commandHistoryMeta && commandHistory.length > 0) {
    const allowed = new Set(commandHistory);
    const trimmedMeta: Record<string, string> = {};
    for (const [k, v] of Object.entries(snap.commandHistoryMeta)) {
      if (allowed.has(k) && typeof v === "string" && v) {
        trimmedMeta[k] = v;
      }
    }
    if (Object.keys(trimmedMeta).length > 0) {
      commandHistoryMeta = trimmedMeta;
    }
  }

  const out: VaultSnapshot = {
    version: 1,
    vaults: capRecordList(pruneTombstones(snap.vaults, safeNow, ttlMs), SNAPSHOT_LIMITS.vaults),
    groups: capRecordList(pruneTombstones(snap.groups, safeNow, ttlMs), SNAPSHOT_LIMITS.groups),
    hosts: capRecordList(pruneTombstones(snap.hosts, safeNow, ttlMs), SNAPSHOT_LIMITS.hosts),
    identities: capRecordList(pruneTombstones(snap.identities, safeNow, ttlMs), SNAPSHOT_LIMITS.identities),
    keys: capRecordList(pruneTombstones(snap.keys, safeNow, ttlMs), SNAPSHOT_LIMITS.keys),
    knownHosts: capRecordList(pruneTombstones(snap.knownHosts, safeNow, ttlMs), SNAPSHOT_LIMITS.knownHosts),
    tunnels: capRecordList(pruneTombstones(snap.tunnels, safeNow, ttlMs), SNAPSHOT_LIMITS.tunnels),
    snippets: capRecordList(pruneTombstones(snap.snippets, safeNow, ttlMs), SNAPSHOT_LIMITS.snippets),
    workspaces: capRecordList(pruneTombstones(snap.workspaces, safeNow, ttlMs), SNAPSHOT_LIMITS.workspaces),
    customThemes: compactCustomThemes(snap.customThemes, safeNow, ttlMs),
    defaultThemeId: snap.defaultThemeId,
    commandHistory,
  };
  if (snap.defaultThemeHlc) {
    out.defaultThemeHlc = snap.defaultThemeHlc;
  }
  if (commandHistoryMeta) {
    out.commandHistoryMeta = commandHistoryMeta;
  }
  if (snap.teamKeypair) {
    out.teamKeypair = snap.teamKeypair;
    if (snap.teamKeypairHlc) {
      out.teamKeypairHlc = snap.teamKeypairHlc;
    }
  }
  return out;
}
