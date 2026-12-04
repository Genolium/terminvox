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
  const safeNow = Number.isFinite(nowMs) && nowMs > 0 ? Math.floor(nowMs) : 0;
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
  const safeNow = Number.isFinite(nowMs) && nowMs > 0 ? Math.floor(nowMs) : 0;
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

export function mergeRecordLists<T extends SyncableRecord>(local: T[], remote: T[]): T[] {
  const merged = new Map<string, T>();
  for (const list of [local, remote]) {
    for (const item of list) {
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

function mergeCommandHistories(primary: string[] = [], secondary: string[] = []): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const list of [primary, secondary]) {
    for (const entry of list) {
      const normalized = typeof entry === "string" ? entry : "";
      if (!normalized || seen.has(normalized)) continue;
      seen.add(normalized);
      out.push(normalized);
      if (out.length >= MAX_COMMAND_HISTORY) return out;
    }
  }
  return out;
}

function mergeCustomThemes(local: TerminalTheme[], remote: TerminalTheme[]): TerminalTheme[] {
  const merged = new Map<string, TerminalTheme>();
  for (const list of [local, remote]) {
    for (const theme of list) {
      const existing = merged.get(theme.id);
      if (!existing) {
        merged.set(theme.id, theme);
      } else {
        const aJson = canonicalJson(existing);
        const bJson = canonicalJson(theme);
        merged.set(theme.id, bJson > aJson ? theme : existing);
      }
    }
  }
  return Array.from(merged.values()).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function isSecondSnapshotPreferred(first: VaultSnapshot, second: VaultSnapshot): boolean {
  const cmp = compareHlc(maxSnapshotHlc(second), maxSnapshotHlc(first));
  if (cmp !== 0) return cmp > 0;
  if (second.defaultThemeId !== first.defaultThemeId) {
    return second.defaultThemeId > first.defaultThemeId;
  }
  const h1 = canonicalJson(first.commandHistory ?? []);
  const h2 = canonicalJson(second.commandHistory ?? []);
  return h2 > h1;
}

/**
 * Deterministic, commutative, offline-safe LWW-CRDT merge of two decrypted vault snapshots.
 */
export function mergeVaultSnapshots(local: VaultSnapshot, remote: VaultSnapshot): VaultSnapshot {
  const remoteWins = isSecondSnapshotPreferred(local, remote);
  const commandHistory = remoteWins
    ? mergeCommandHistories(remote.commandHistory, local.commandHistory)
    : mergeCommandHistories(local.commandHistory, remote.commandHistory);
  return {
    version: 1,
    vaults: mergeRecordLists(local.vaults, remote.vaults),
    groups: mergeRecordLists(local.groups, remote.groups),
    hosts: mergeRecordLists(local.hosts, remote.hosts),
    identities: mergeRecordLists(local.identities, remote.identities),
    keys: mergeRecordLists(local.keys, remote.keys),
    knownHosts: mergeRecordLists(local.knownHosts, remote.knownHosts),
    tunnels: mergeRecordLists(local.tunnels, remote.tunnels),
    snippets: mergeRecordLists(local.snippets, remote.snippets),
    workspaces: mergeRecordLists(local.workspaces, remote.workspaces),
    customThemes: mergeCustomThemes(local.customThemes, remote.customThemes),
    defaultThemeId: remoteWins ? remote.defaultThemeId || local.defaultThemeId : local.defaultThemeId || remote.defaultThemeId,
    commandHistory,
  };
}
