import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseSafeJson, type SyncEnvelope } from "@terminvox/core";
import type { AuditLogEntry, StoredVaultPayload } from "@terminvox/transport";
import { removeFileQueued, writeJsonAtomic } from "./atomicFs.js";

const MAX_ROOM_TAIL_BYTES = 65_536;
const MAX_ROOM_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_ROOMS_PER_SCOPE = 16;
const MAX_VAULTS_PER_SCOPE = 64;
const MAX_SYNC_LOGS_PER_VAULT = 20;

export interface MultiplayerRoom {
  roomId: string;
  sessionId: string;
  scopeKey: string;
  mode: "read-only" | "read-write";
  createdAt: number;
  tailChunks: string[];
  tailBytes: number;
}

export class SyncStore {
  private dataDir: string;
  private syncLogs = new Map<string, SyncEnvelope[]>();
  private auditLogs = new Map<string, AuditLogEntry[]>();
  private rooms = new Map<string, MultiplayerRoom>();
  private roomsBySessionId = new Map<string, Set<string>>();
  private opQueues = new Map<string, Promise<unknown>>();

  private enqueueOp<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.opQueues.get(key) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    const tracked = next
      .then(
        () => undefined,
        () => undefined
      )
      .finally(() => {
        if (this.opQueues.get(key) === tracked) {
          this.opQueues.delete(key);
        }
      });
    this.opQueues.set(key, tracked);
    return next;
  }

  constructor(dataDir = process.env.TERMINVOX_DATA_DIR || path.join(os.homedir(), ".terminvox")) {
    this.dataDir = dataDir;
  }

  private get vaultsDir(): string {
    return path.join(this.dataDir, "vaults");
  }

  private get syncDir(): string {
    return path.join(this.dataDir, "sync");
  }

  private get auditsDir(): string {
    return path.join(this.dataDir, "audits");
  }

  private safeFileSlug(raw: string): string {
    const clean = raw.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 48) || "default";
    const digest = crypto.createHash("sha256").update(raw, "utf8").digest("hex").slice(0, 12);
    return `${clean}_${digest}`;
  }

  private vaultPath(scopeKey = "local"): string {
    const safeScope = scopeKey.replace(/[^a-zA-Z0-9_-]/g, "_");
    return path.join(this.vaultsDir, `${safeScope}.enc.json`);
  }

  private syncLogFilePath(scopeKey: string, vaultId: string): string {
    return path.join(this.syncDir, `${this.safeFileSlug(`${scopeKey}:${vaultId}`)}.json`);
  }

  private auditFilePath(scopeKey: string): string {
    return path.join(this.auditsDir, `${this.safeFileSlug(scopeKey)}.json`);
  }

  private get legacyVaultPath(): string {
    return path.join(this.dataDir, "vault.enc.json");
  }

  private get legacySyncPath(): string {
    return path.join(this.dataDir, "sync-envelopes.json");
  }

  private get legacyAuditPath(): string {
    return path.join(this.dataDir, "audit-logs.json");
  }

  async init(): Promise<void> {
    await fs.mkdir(this.dataDir, { recursive: true, mode: 0o700 });
    await Promise.all([
      fs.mkdir(this.vaultsDir, { recursive: true, mode: 0o700 }),
      fs.mkdir(this.syncDir, { recursive: true, mode: 0o700 }),
      fs.mkdir(this.auditsDir, { recursive: true, mode: 0o700 }),
    ]);

    // Load partitioned per-scope/per-vault sync logs first (per-file fault isolation)
    try {
      const syncFiles = await fs.readdir(this.syncDir);
      for (const file of syncFiles) {
        if (!file.endsWith(".json")) continue;
        const fullPath = path.join(this.syncDir, file);
        try {
          const raw = await fs.readFile(fullPath, "utf8");
          const parsed = parseSafeJson<{ key: string; envelopes: SyncEnvelope[] }>(raw, undefined, 32 * 1024 * 1024);
          if (parsed && typeof parsed.key === "string" && Array.isArray(parsed.envelopes)) {
            this.syncLogs.set(parsed.key, parsed.envelopes);
          }
        } catch (err) {
          console.warn(`[syncStore] skipped corrupt sync file ${file}:`, err instanceof Error ? err.message : String(err));
        }
      }
    } catch {
      // Directory empty
    }

    // Load legacy monolithic sync-envelopes.json for any un-migrated scopes
    try {
      const raw = await fs.readFile(this.legacySyncPath, "utf8");
      const parsed = parseSafeJson<Record<string, SyncEnvelope[]>>(raw, undefined, 32 * 1024 * 1024);
      if (parsed && typeof parsed === "object") {
        for (const [k, v] of Object.entries(parsed)) {
          if (Array.isArray(v) && !this.syncLogs.has(k)) this.syncLogs.set(k, v);
        }
      }
    } catch {
      // No legacy sync history
    }

    // Load partitioned per-scope audit logs (per-file fault isolation)
    try {
      const auditFiles = await fs.readdir(this.auditsDir);
      for (const file of auditFiles) {
        if (!file.endsWith(".json")) continue;
        const fullPath = path.join(this.auditsDir, file);
        try {
          const raw = await fs.readFile(fullPath, "utf8");
          const parsed = parseSafeJson<{ scopeKey: string; entries: AuditLogEntry[] }>(raw);
          if (parsed && typeof parsed.scopeKey === "string" && Array.isArray(parsed.entries)) {
            this.auditLogs.set(parsed.scopeKey, parsed.entries);
          }
        } catch (err) {
          console.warn(`[syncStore] skipped corrupt audit file ${file}:`, err instanceof Error ? err.message : String(err));
        }
      }
    } catch {
      // Directory empty
    }

    // Load legacy audit-logs.json for any un-migrated scopes
    try {
      const rawAudit = await fs.readFile(this.legacyAuditPath, "utf8");
      const parsedAudit = parseSafeJson<Record<string, AuditLogEntry[]>>(rawAudit);
      if (parsedAudit && typeof parsedAudit === "object") {
        for (const [k, v] of Object.entries(parsedAudit)) {
          if (Array.isArray(v) && !this.auditLogs.has(k)) this.auditLogs.set(k, v);
        }
      }
    } catch {
      // No legacy audit history
    }
  }

  async loadVault(scopeKey = "local"): Promise<StoredVaultPayload | null> {
    try {
      const raw = await fs.readFile(this.vaultPath(scopeKey), "utf8");
      return parseSafeJson<StoredVaultPayload>(raw);
    } catch {
      if (scopeKey === "local") {
        try {
          const legacy = await fs.readFile(this.legacyVaultPath, "utf8");
          return parseSafeJson<StoredVaultPayload>(legacy);
        } catch {
          return null;
        }
      }
      return null;
    }
  }

  async saveVault(payload: StoredVaultPayload, scopeKey = "local"): Promise<void> {
    await writeJsonAtomic(this.vaultPath(scopeKey), payload, true);
  }

  async deleteVault(scopeKey = "local"): Promise<void> {
    await removeFileQueued(this.vaultPath(scopeKey));
    if (scopeKey === "local") {
      await removeFileQueued(this.legacyVaultPath);
    }
  }

  async pushEnvelope(vaultId: string, envelope: SyncEnvelope, scopeKey = "local"): Promise<number> {
    if (!vaultId || vaultId.length > 128) {
      throw new Error("Invalid vaultId");
    }
    const compositeKey = `${scopeKey}:${vaultId}`;
    return this.enqueueOp(`sync:${compositeKey}`, async () => {
      let list = this.syncLogs.get(compositeKey);
      if (!list) {
        // Try loading from disk first so we never reset revision to 1 over an existing persisted file
        try {
          const raw = await fs.readFile(this.syncLogFilePath(scopeKey, vaultId), "utf8");
          const parsed = parseSafeJson<{ key: string; envelopes: SyncEnvelope[] }>(raw, undefined, 32 * 1024 * 1024);
          if (parsed && parsed.key === compositeKey && Array.isArray(parsed.envelopes)) {
            list = parsed.envelopes;
          }
        } catch {
          // Brand-new vault sync log
        }
      }
      if (!list) {
        const prefix = `${scopeKey}:`;
        let scopeVaultCount = 0;
        for (const k of this.syncLogs.keys()) {
          if (k.startsWith(prefix)) scopeVaultCount += 1;
        }
        if (scopeVaultCount >= MAX_VAULTS_PER_SCOPE) {
          throw new Error(`Vault sync quota exceeded for scope (max ${MAX_VAULTS_PER_SCOPE})`);
        }
        list = [];
      }
      const nextRev = list.length > 0 ? list[list.length - 1].revision + 1 : 1;
      const stored: SyncEnvelope = { ...envelope, vaultId, revision: nextRev };
      list.push(stored);
      // Bound sync history to latest snapshots per vault (each envelope carries full merged snapshot)
      if (list.length > MAX_SYNC_LOGS_PER_VAULT) {
        list.splice(0, list.length - MAX_SYNC_LOGS_PER_VAULT);
      }
      this.syncLogs.set(compositeKey, list);
      await writeJsonAtomic(this.syncLogFilePath(scopeKey, vaultId), { key: compositeKey, envelopes: list }, true);
      return nextRev;
    });
  }

  pullEnvelopes(
    vaultId: string,
    sinceRevision: number,
    scopeKey = "local"
  ): { envelopes: SyncEnvelope[]; latestRevision: number } {
    const compositeKey = `${scopeKey}:${vaultId}`;
    const list = this.syncLogs.get(compositeKey) ?? [];
    const envelopes = list.filter((e) => e.revision > sinceRevision);
    const latestRevision = list.length > 0 ? list[list.length - 1].revision : 0;
    return { envelopes, latestRevision };
  }

  async appendAudit(scopeKey: string, entry: Omit<AuditLogEntry, "id" | "timestamp">): Promise<AuditLogEntry> {
    return this.enqueueOp(`audit:${scopeKey}`, async () => {
      let existing = this.auditLogs.get(scopeKey);
      if (!existing) {
        try {
          const raw = await fs.readFile(this.auditFilePath(scopeKey), "utf8");
          const parsed = parseSafeJson<{ scopeKey: string; entries: AuditLogEntry[] }>(raw);
          if (parsed && parsed.scopeKey === scopeKey && Array.isArray(parsed.entries)) {
            existing = parsed.entries;
          }
        } catch {
          // Brand-new audit log for this scope
        }
      }
      const item: AuditLogEntry = {
        id: `aud_${Date.now()}_${crypto.randomBytes(6).toString("hex")}`,
        timestamp: Date.now(),
        ...entry,
      };
      const list = [item, ...(existing ?? [])].slice(0, 200);
      this.auditLogs.set(scopeKey, list);
      await writeJsonAtomic(this.auditFilePath(scopeKey), { scopeKey, entries: list });
      return item;
    });
  }

  listAudits(scopeKey: string): AuditLogEntry[] {
    return this.auditLogs.get(scopeKey) ?? [];
  }

  private unlinkRoom(room: MultiplayerRoom): void {
    this.rooms.delete(room.roomId);
    const set = this.roomsBySessionId.get(room.sessionId);
    if (set) {
      set.delete(room.roomId);
      if (set.size === 0) this.roomsBySessionId.delete(room.sessionId);
    }
  }

  createRoom(
    sessionId: string,
    mode: "read-only" | "read-write",
    scopeKey = "local"
  ): { room: MultiplayerRoom; evictedRoomIds: string[] } {
    const now = Date.now();
    const evictedRoomIds: string[] = [];
    for (const r of Array.from(this.rooms.values())) {
      if (now - r.createdAt > MAX_ROOM_AGE_MS) {
        this.unlinkRoom(r);
        evictedRoomIds.push(r.roomId);
      }
    }
    const scopeRooms = Array.from(this.rooms.values()).filter((r) => r.scopeKey === scopeKey);
    while (scopeRooms.length >= MAX_ROOMS_PER_SCOPE) {
      const oldest = scopeRooms.shift();
      if (oldest) {
        this.unlinkRoom(oldest);
        evictedRoomIds.push(oldest.roomId);
      }
    }
    const roomId = `vox_${crypto.randomBytes(12).toString("hex")}`;
    const room: MultiplayerRoom = {
      roomId,
      sessionId,
      scopeKey,
      mode,
      createdAt: now,
      tailChunks: [],
      tailBytes: 0,
    };
    this.rooms.set(roomId, room);
    const set = this.roomsBySessionId.get(sessionId) ?? new Set<string>();
    set.add(roomId);
    this.roomsBySessionId.set(sessionId, set);
    return { room, evictedRoomIds };
  }

  removeRoomsForSession(sessionId: string): string[] {
    const set = this.roomsBySessionId.get(sessionId);
    if (!set) return [];
    const removed = Array.from(set);
    for (const id of removed) {
      this.rooms.delete(id);
    }
    this.roomsBySessionId.delete(sessionId);
    return removed;
  }

  recordRoomOutput(sessionId: string, chunk: string): MultiplayerRoom[] {
    const roomIds = this.roomsBySessionId.get(sessionId);
    if (!roomIds || roomIds.size === 0) return [];
    const safeChunk = chunk.length > MAX_ROOM_TAIL_BYTES ? chunk.slice(-MAX_ROOM_TAIL_BYTES) : chunk;
    const matching: MultiplayerRoom[] = [];
    for (const roomId of roomIds) {
      const room = this.rooms.get(roomId);
      if (!room) continue;
      room.tailChunks.push(safeChunk);
      room.tailBytes += safeChunk.length;
      while ((room.tailBytes > MAX_ROOM_TAIL_BYTES || room.tailChunks.length > 150) && room.tailChunks.length > 1) {
        const removed = room.tailChunks.shift()!;
        room.tailBytes -= removed.length;
      }
      matching.push(room);
    }
    return matching;
  }

  getRoom(roomId: string): MultiplayerRoom | undefined {
    const room = this.rooms.get(roomId);
    if (room && Date.now() - room.createdAt > MAX_ROOM_AGE_MS) {
      this.unlinkRoom(room);
      return undefined;
    }
    return room;
  }
}
