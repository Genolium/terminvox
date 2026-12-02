import type { VaultSnapshot } from "../models/vault.js";

export interface SyncableRecord {
  id: string;
  updatedAt: number;
  hlc: string;
  deleted?: boolean;
}

/**
 * Parses an HLC string of the form "<physicalMs>:<counter>:<nodeId>".
 */
export function parseHlc(hlc: string): [number, number, string] {
  const parts = hlc.split(":");
  const phys = Number.parseInt(parts[0] ?? "0", 10) || 0;
  const counter = Number.parseInt(parts[1] ?? "0", 10) || 0;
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

const MAX_FUTURE_DRIFT_MS = 5 * 60 * 1000;

export function tickHlc(prevHlc: string, nowMs: number, nodeId: string): string {
  const [prevPhys, prevCounter] = parseHlc(prevHlc);
  // Protect against a single far-future skewed device clock poisoning subsequent timestamps
  if (prevPhys > nowMs + MAX_FUTURE_DRIFT_MS || nowMs > prevPhys) {
    return `${nowMs}:0:${nodeId}`;
  }
  return `${prevPhys}:${prevCounter + 1}:${nodeId}`;
}

export function mergeRecordLists<T extends SyncableRecord>(local: T[], remote: T[]): T[] {
  const merged = new Map<string, T>();
  for (const item of local) {
    merged.set(item.id, item);
  }
  for (const item of remote) {
    const existing = merged.get(item.id);
    if (!existing || compareHlc(item.hlc, existing.hlc) > 0) {
      merged.set(item.id, item);
    }
  }
  return Array.from(merged.values());
}

function maxVaultHlc(snap: VaultSnapshot): string {
  let max = "0:0:local";
  for (const v of snap.vaults) {
    if (compareHlc(v.hlc, max) > 0) max = v.hlc;
  }
  return max;
}

/**
 * Deterministic, offline-safe LWW-CRDT merge of two decrypted vault snapshots.
 */
export function mergeVaultSnapshots(local: VaultSnapshot, remote: VaultSnapshot): VaultSnapshot {
  const remoteNewer = compareHlc(maxVaultHlc(remote), maxVaultHlc(local)) >= 0;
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
    customThemes: [...local.customThemes, ...remote.customThemes.filter((rt) => !local.customThemes.some((lt) => lt.id === rt.id))],
    defaultThemeId: remoteNewer ? remote.defaultThemeId || local.defaultThemeId : local.defaultThemeId || remote.defaultThemeId,
  };
}
