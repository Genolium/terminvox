import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { SyncEnvelope } from "@terminvox/core";
import type { AuditLogEntry, StoredVaultPayload } from "@terminvox/transport";

export interface MultiplayerRoom {
  roomId: string;
  sessionId: string;
  mode: "read-only" | "read-write";
  createdAt: number;
  tailChunks: string[];
}

export class SyncStore {
  private dataDir: string;
  private syncLogs = new Map<string, SyncEnvelope[]>();
  private auditLogs = new Map<string, AuditLogEntry[]>();
  private rooms = new Map<string, MultiplayerRoom>();

  constructor(dataDir = process.env.TERMINVOX_DATA_DIR || path.join(os.homedir(), ".terminvox")) {
    this.dataDir = dataDir;
  }

  private vaultPath(scopeKey = "local"): string {
    const safeScope = scopeKey.replace(/[^a-zA-Z0-9_-]/g, "_");
    return path.join(this.dataDir, "vaults", `${safeScope}.enc.json`);
  }

  private get legacyVaultPath(): string {
    return path.join(this.dataDir, "vault.enc.json");
  }

  private get syncPath(): string {
    return path.join(this.dataDir, "sync-envelopes.json");
  }

  private get auditPath(): string {
    return path.join(this.dataDir, "audit-logs.json");
  }

  async init(): Promise<void> {
    await fs.mkdir(path.join(this.dataDir, "vaults"), { recursive: true });
    try {
      const raw = await fs.readFile(this.syncPath, "utf8");
      const parsed = JSON.parse(raw) as Record<string, SyncEnvelope[]>;
      for (const [k, v] of Object.entries(parsed)) {
        this.syncLogs.set(k, v);
      }
    } catch {
      // No sync history yet
    }
    try {
      const rawAudit = await fs.readFile(this.auditPath, "utf8");
      const parsedAudit = JSON.parse(rawAudit) as Record<string, AuditLogEntry[]>;
      for (const [k, v] of Object.entries(parsedAudit)) {
        this.auditLogs.set(k, v);
      }
    } catch {
      // No audit history yet
    }
  }

  async loadVault(scopeKey = "local"): Promise<StoredVaultPayload | null> {
    try {
      const raw = await fs.readFile(this.vaultPath(scopeKey), "utf8");
      return JSON.parse(raw) as StoredVaultPayload;
    } catch {
      if (scopeKey === "local") {
        try {
          const legacy = await fs.readFile(this.legacyVaultPath, "utf8");
          return JSON.parse(legacy) as StoredVaultPayload;
        } catch {
          return null;
        }
      }
      return null;
    }
  }

  async saveVault(payload: StoredVaultPayload, scopeKey = "local"): Promise<void> {
    const target = this.vaultPath(scopeKey);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, JSON.stringify(payload, null, 2), "utf8");
  }

  async deleteVault(scopeKey = "local"): Promise<void> {
    await fs.rm(this.vaultPath(scopeKey), { force: true });
    if (scopeKey === "local") {
      await fs.rm(this.legacyVaultPath, { force: true });
    }
  }

  async pushEnvelope(vaultId: string, envelope: SyncEnvelope, scopeKey = "local"): Promise<number> {
    const compositeKey = `${scopeKey}:${vaultId}`;
    const list = this.syncLogs.get(compositeKey) ?? [];
    const nextRev = list.length > 0 ? list[list.length - 1].revision + 1 : 1;
    const stored: SyncEnvelope = { ...envelope, vaultId, revision: nextRev };
    list.push(stored);
    this.syncLogs.set(compositeKey, list);
    await fs.mkdir(this.dataDir, { recursive: true });
    const serialized = Object.fromEntries(this.syncLogs.entries());
    await fs.writeFile(this.syncPath, JSON.stringify(serialized), "utf8");
    return nextRev;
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
    const item: AuditLogEntry = {
      id: `aud_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      timestamp: Date.now(),
      ...entry,
    };
    const list = [item, ...(this.auditLogs.get(scopeKey) ?? [])].slice(0, 200);
    this.auditLogs.set(scopeKey, list);
    await fs.mkdir(this.dataDir, { recursive: true });
    await fs.writeFile(this.auditPath, JSON.stringify(Object.fromEntries(this.auditLogs.entries())), "utf8");
    return item;
  }

  listAudits(scopeKey: string): AuditLogEntry[] {
    return this.auditLogs.get(scopeKey) ?? [];
  }

  createRoom(sessionId: string, mode: "read-only" | "read-write"): MultiplayerRoom {
    const roomId = `vox_${Math.random().toString(36).slice(2, 10)}`;
    const room: MultiplayerRoom = { roomId, sessionId, mode, createdAt: Date.now(), tailChunks: [] };
    this.rooms.set(roomId, room);
    return room;
  }

  recordRoomOutput(sessionId: string, chunk: string): MultiplayerRoom[] {
    const matching: MultiplayerRoom[] = [];
    for (const room of this.rooms.values()) {
      if (room.sessionId === sessionId) {
        room.tailChunks.push(chunk);
        if (room.tailChunks.length > 150) {
          room.tailChunks.shift();
        }
        matching.push(room);
      }
    }
    return matching;
  }

  getRoom(roomId: string): MultiplayerRoom | undefined {
    return this.rooms.get(roomId);
  }
}
