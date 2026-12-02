import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { SyncEnvelope } from "@terminvox/core";
import type { StoredVaultPayload } from "@terminvox/transport";

export interface MultiplayerRoom {
  roomId: string;
  sessionId: string;
  mode: "read-only" | "read-write";
  createdAt: number;
}

export class SyncStore {
  private dataDir: string;
  private syncLogs = new Map<string, SyncEnvelope[]>();
  private rooms = new Map<string, MultiplayerRoom>();

  constructor(dataDir = process.env.TERMINVOX_DATA_DIR || path.join(os.homedir(), ".terminvox")) {
    this.dataDir = dataDir;
  }

  private get vaultPath(): string {
    return path.join(this.dataDir, "vault.enc.json");
  }

  private get syncPath(): string {
    return path.join(this.dataDir, "sync-envelopes.json");
  }

  async init(): Promise<void> {
    await fs.mkdir(this.dataDir, { recursive: true });
    try {
      const raw = await fs.readFile(this.syncPath, "utf8");
      const parsed = JSON.parse(raw) as Record<string, SyncEnvelope[]>;
      for (const [k, v] of Object.entries(parsed)) {
        this.syncLogs.set(k, v);
      }
    } catch {
      // No sync history yet
    }
  }

  async loadVault(): Promise<StoredVaultPayload | null> {
    try {
      const raw = await fs.readFile(this.vaultPath, "utf8");
      return JSON.parse(raw) as StoredVaultPayload;
    } catch {
      return null;
    }
  }

  async saveVault(payload: StoredVaultPayload): Promise<void> {
    await fs.mkdir(this.dataDir, { recursive: true });
    await fs.writeFile(this.vaultPath, JSON.stringify(payload, null, 2), "utf8");
  }

  async pushEnvelope(vaultId: string, envelope: SyncEnvelope): Promise<number> {
    const list = this.syncLogs.get(vaultId) ?? [];
    const nextRev = list.length > 0 ? list[list.length - 1].revision + 1 : 1;
    const stored: SyncEnvelope = { ...envelope, vaultId, revision: nextRev };
    list.push(stored);
    this.syncLogs.set(vaultId, list);
    await fs.mkdir(this.dataDir, { recursive: true });
    const serialized = Object.fromEntries(this.syncLogs.entries());
    await fs.writeFile(this.syncPath, JSON.stringify(serialized), "utf8");
    return nextRev;
  }

  pullEnvelopes(vaultId: string, sinceRevision: number): { envelopes: SyncEnvelope[]; latestRevision: number } {
    const list = this.syncLogs.get(vaultId) ?? [];
    const envelopes = list.filter((e) => e.revision > sinceRevision);
    const latestRevision = list.length > 0 ? list[list.length - 1].revision : 0;
    return { envelopes, latestRevision };
  }

  createRoom(sessionId: string, mode: "read-only" | "read-write"): MultiplayerRoom {
    const roomId = `vox_${Math.random().toString(36).slice(2, 10)}`;
    const room: MultiplayerRoom = { roomId, sessionId, mode, createdAt: Date.now() };
    this.rooms.set(roomId, room);
    return room;
  }

  getRoom(roomId: string): MultiplayerRoom | undefined {
    return this.rooms.get(roomId);
  }
}
