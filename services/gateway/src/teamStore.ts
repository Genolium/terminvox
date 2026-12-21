import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  buildTeamEnvelopeDigest,
  parseSafeJson,
  SyncEnvelopeSchema,
  verifyEnvelopeDigest,
  WrappedTeamVaultKeySchema,
  type SyncEnvelope,
  type VaultRole,
  type WrappedTeamVaultKey,
} from "@terminvox/core";
import type { AuthUser, TeamPublicKeys, TeamVaultMemberInfo, TeamVaultSummary } from "@terminvox/transport";
import { writeJsonAtomic } from "./atomicFs.js";
import { HttpError } from "./httpUtils.js";

const MAX_TEAM_VAULTS_PER_USER = 32;
const MAX_MEMBERS_PER_VAULT = 64;
const VALID_VAULT_ID_RE = /^team_[a-f0-9]{12,32}$/;
const VALID_ROLES = new Set<VaultRole>(["owner", "admin", "editor", "connect-only"]);

interface StoredTeamMember {
  userId: string;
  email: string;
  displayName: string;
  role: VaultRole;
  x25519PublicB64: string;
  ed25519PublicB64: string;
  wrappedKey: WrappedTeamVaultKey;
  addedAt: number;
  addedByUserId: string;
}

interface StoredTeamVault {
  id: string;
  name: string;
  createdByUserId: string;
  createdAt: number;
  updatedAt: number;
  keyVersion: number;
  revision: number;
  members: StoredTeamMember[];
  latestEnvelope: SyncEnvelope | null;
}

interface PersistedTeamData {
  version: 1;
  userKeys: TeamPublicKeys[];
  vaults: StoredTeamVault[];
}

function assertValid32ByteBase64(raw: unknown, label: string): string {
  if (typeof raw !== "string" || !raw.trim() || raw.length > 128) {
    throw new HttpError(400, `Некорректный ключ ${label}`);
  }
  const clean = raw.trim();
  const buf = Buffer.from(clean, "base64");
  if (buf.length !== 32) {
    throw new HttpError(400, `Ключ ${label} должен быть длиной 32 байта`);
  }
  return clean;
}

function assertValidWrappedKey(raw: unknown): WrappedTeamVaultKey {
  const parsed = WrappedTeamVaultKeySchema.safeParse(raw);
  if (!parsed.success) {
    throw new HttpError(400, "Некорректный формат обёрнутого ключа командного сейфа");
  }
  assertValid32ByteBase64(parsed.data.ephemeralPubB64, "ephemeralPubB64");
  return parsed.data;
}

function assertValidEnvelope(raw: unknown, expectedVaultId: string): SyncEnvelope {
  const parsed = SyncEnvelopeSchema.safeParse(raw);
  if (!parsed.success) {
    throw new HttpError(400, "Некорректный конверт синхронизации командного сейфа");
  }
  if (parsed.data.vaultId !== expectedVaultId) {
    throw new HttpError(400, "vaultId конверта не совпадает с целевым командным сейфом");
  }
  if (!parsed.data.senderPubB64 || !parsed.data.signatureB64) {
    throw new HttpError(400, "Командный конверт должен быть подписан ключом Ed25519 отправителя");
  }
  return parsed.data;
}

export class TeamStore {
  private dataDir: string;
  private userKeysById = new Map<string, TeamPublicKeys>();
  private userKeysByEmail = new Map<string, TeamPublicKeys>();
  private vaults = new Map<string, StoredTeamVault>();
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(dataDir = process.env.TERMINVOX_DATA_DIR || path.join(os.homedir(), ".terminvox")) {
    this.dataDir = dataDir;
  }

  private get filePath(): string {
    return path.join(this.dataDir, "team-vaults.json");
  }

  private enqueueWrite(): Promise<void> {
    const payload: PersistedTeamData = {
      version: 1,
      userKeys: Array.from(this.userKeysById.values()),
      vaults: Array.from(this.vaults.values()),
    };
    const next = this.writeQueue
      .catch(() => {})
      .then(() => writeJsonAtomic(this.filePath, payload, true));
    this.writeQueue = next.catch(() => {});
    return next;
  }

  async init(): Promise<void> {
    await fs.mkdir(this.dataDir, { recursive: true, mode: 0o700 });
    try {
      const raw = await fs.readFile(this.filePath, "utf8");
      const parsed = parseSafeJson<PersistedTeamData>(raw, undefined, 32 * 1024 * 1024);
      if (parsed && Array.isArray(parsed.userKeys)) {
        for (const k of parsed.userKeys) {
          if (k && typeof k.userId === "string" && typeof k.email === "string") {
            this.userKeysById.set(k.userId, k);
            this.userKeysByEmail.set(k.email.toLowerCase(), k);
          }
        }
      }
      if (parsed && Array.isArray(parsed.vaults)) {
        for (const v of parsed.vaults) {
          if (v && typeof v.id === "string" && Array.isArray(v.members)) {
            this.vaults.set(v.id, v);
          }
        }
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
        console.warn("[teamStore] failed to load team-vaults.json:", err instanceof Error ? err.message : String(err));
      }
    }
  }

  private toSummary(vault: StoredTeamVault, viewerUserId: string): TeamVaultSummary {
    const me = vault.members.find((m) => m.userId === viewerUserId);
    if (!me) {
      throw new HttpError(403, "Нет доступа к командному сейфу");
    }
    const members: TeamVaultMemberInfo[] = vault.members.map((m) => ({
      userId: m.userId,
      email: m.email,
      displayName: m.displayName,
      role: m.role,
      x25519PublicB64: m.x25519PublicB64,
      ed25519PublicB64: m.ed25519PublicB64,
      addedAt: m.addedAt,
      addedByUserId: m.addedByUserId,
    }));
    return {
      id: vault.id,
      name: vault.name,
      createdByUserId: vault.createdByUserId,
      createdAt: vault.createdAt,
      updatedAt: vault.updatedAt,
      keyVersion: vault.keyVersion,
      revision: vault.revision,
      myRole: me.role,
      myWrappedKey: me.wrappedKey,
      members,
      latestEnvelope: vault.latestEnvelope,
    };
  }

  async registerPublicKeys(
    user: AuthUser,
    keys: { x25519PublicB64: string; ed25519PublicB64: string }
  ): Promise<TeamPublicKeys> {
    const x25519PublicB64 = assertValid32ByteBase64(keys?.x25519PublicB64, "x25519PublicB64");
    const ed25519PublicB64 = assertValid32ByteBase64(keys?.ed25519PublicB64, "ed25519PublicB64");
    const record: TeamPublicKeys = {
      userId: user.id,
      email: user.email.toLowerCase(),
      displayName: user.displayName,
      x25519PublicB64,
      ed25519PublicB64,
      updatedAt: Date.now(),
    };
    this.userKeysById.set(user.id, record);
    this.userKeysByEmail.set(record.email, record);
    // Keep existing team memberships' displayed identity/keys synchronized
    for (const vault of this.vaults.values()) {
      const m = vault.members.find((x) => x.userId === user.id);
      if (m) {
        m.displayName = user.displayName;
        m.email = record.email;
        m.x25519PublicB64 = x25519PublicB64;
        m.ed25519PublicB64 = ed25519PublicB64;
      }
    }
    await this.enqueueWrite();
    return record;
  }

  lookupUserByEmail(email: string): TeamPublicKeys | null {
    const norm = (email || "").trim().toLowerCase();
    return this.userKeysByEmail.get(norm) ?? null;
  }

  getUserPublicKeys(userId: string): TeamPublicKeys | null {
    return this.userKeysById.get(userId) ?? null;
  }

  listVaultsForUser(userId: string): TeamVaultSummary[] {
    const out: TeamVaultSummary[] = [];
    for (const vault of this.vaults.values()) {
      if (vault.members.some((m) => m.userId === userId)) {
        out.push(this.toSummary(vault, userId));
      }
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async createVault(
    owner: AuthUser,
    params: {
      vaultId?: string;
      name: string;
      ownerWrappedKey: WrappedTeamVaultKey;
      initialEnvelope: SyncEnvelope;
    }
  ): Promise<TeamVaultSummary> {
    const ownerKeys = this.userKeysById.get(owner.id);
    if (!ownerKeys) {
      throw new HttpError(400, "Сначала зарегистрируйте публичные E2EE-ключи устройства (PUT /api/team/keys)");
    }
    const cleanName = typeof params?.name === "string" ? params.name.replace(/[\x00-\x1f\x7f]/g, "").trim().slice(0, 128) : "";
    if (!cleanName) {
      throw new HttpError(400, "Укажите название командного сейфа");
    }
    let userVaultCount = 0;
    for (const v of this.vaults.values()) {
      if (v.createdByUserId === owner.id) userVaultCount += 1;
    }
    if (userVaultCount >= MAX_TEAM_VAULTS_PER_USER) {
      throw new HttpError(429, `Превышен лимит командных сейфов (${MAX_TEAM_VAULTS_PER_USER})`);
    }
    const requestedId = typeof params.vaultId === "string" ? params.vaultId.trim() : "";
    const vaultId = requestedId || `team_${crypto.randomBytes(8).toString("hex")}`;
    if (!VALID_VAULT_ID_RE.test(vaultId)) {
      throw new HttpError(400, "Некорректный формат vaultId (ожидается team_<hex>)");
    }
    if (this.vaults.has(vaultId)) {
      throw new HttpError(409, "Командный сейф с таким vaultId уже существует");
    }

    const wrappedKey = assertValidWrappedKey(params.ownerWrappedKey);
    const envelope = assertValidEnvelope(params.initialEnvelope, vaultId);
    if (envelope.senderPubB64 !== ownerKeys.ed25519PublicB64) {
      throw new HttpError(400, "Ключ подписи конверта не совпадает с ключом владельца");
    }
    const digest = buildTeamEnvelopeDigest(vaultId, 1, envelope.hlc, envelope.blob);
    if (!verifyEnvelopeDigest(ownerKeys.ed25519PublicB64, digest, envelope.signatureB64!)) {
      throw new HttpError(400, "Недействительная подпись Ed25519 начального конверта");
    }

    const now = Date.now();
    const vault: StoredTeamVault = {
      id: vaultId,
      name: cleanName,
      createdByUserId: owner.id,
      createdAt: now,
      updatedAt: now,
      keyVersion: 1,
      revision: 1,
      members: [
        {
          userId: owner.id,
          email: owner.email.toLowerCase(),
          displayName: owner.displayName,
          role: "owner",
          x25519PublicB64: ownerKeys.x25519PublicB64,
          ed25519PublicB64: ownerKeys.ed25519PublicB64,
          wrappedKey,
          addedAt: now,
          addedByUserId: owner.id,
        },
      ],
      latestEnvelope: { ...envelope, revision: 1 },
    };
    this.vaults.set(vaultId, vault);
    await this.enqueueWrite();
    return this.toSummary(vault, owner.id);
  }

  async inviteMember(
    vaultId: string,
    actorUserId: string,
    params: { email: string; role: VaultRole; wrappedKey: WrappedTeamVaultKey }
  ): Promise<{ vault: TeamVaultSummary; memberIds: string[]; targetUserId: string }> {
    const vault = this.vaults.get(vaultId);
    if (!vault) throw new HttpError(404, "Командный сейф не найден");
    const actor = vault.members.find((m) => m.userId === actorUserId);
    if (!actor || (actor.role !== "owner" && actor.role !== "admin")) {
      throw new HttpError(403, "Приглашать участников могут только владелец и администратор");
    }
    if (!VALID_ROLES.has(params?.role)) {
      throw new HttpError(400, "Недопустимая роль участника");
    }
    if (params.role === "owner" && actor.role !== "owner") {
      throw new HttpError(403, "Только владелец может назначать роль owner");
    }
    const targetKeys = this.lookupUserByEmail(params.email);
    if (!targetKeys) {
      throw new HttpError(404, "Пользователь с таким email ещё не зарегистрировал E2EE-ключи в командных сейфах");
    }
    const wrappedKey = assertValidWrappedKey(params.wrappedKey);
    const existingIdx = vault.members.findIndex((m) => m.userId === targetKeys.userId);
    if (existingIdx === -1 && vault.members.length >= MAX_MEMBERS_PER_VAULT) {
      throw new HttpError(429, `Превышен лимит участников сейфа (${MAX_MEMBERS_PER_VAULT})`);
    }
    const now = Date.now();
    const memberRecord: StoredTeamMember = {
      userId: targetKeys.userId,
      email: targetKeys.email,
      displayName: targetKeys.displayName,
      role: params.role,
      x25519PublicB64: targetKeys.x25519PublicB64,
      ed25519PublicB64: targetKeys.ed25519PublicB64,
      wrappedKey,
      addedAt: now,
      addedByUserId: actorUserId,
    };
    if (existingIdx >= 0) {
      if (vault.members[existingIdx].role === "owner" && actor.role !== "owner") {
        throw new HttpError(403, "Администратор не может изменять права владельца");
      }
      vault.members[existingIdx] = memberRecord;
    } else {
      vault.members.push(memberRecord);
    }
    vault.updatedAt = now;
    await this.enqueueWrite();
    return {
      vault: this.toSummary(vault, actorUserId),
      memberIds: vault.members.map((m) => m.userId),
      targetUserId: targetKeys.userId,
    };
  }

  async removeMember(
    vaultId: string,
    actorUserId: string,
    targetUserId: string,
    rotation?: {
      keyVersion: number;
      wrappedKeysByUserId: Record<string, WrappedTeamVaultKey>;
      envelope: SyncEnvelope;
    }
  ): Promise<{ vault: TeamVaultSummary | null; remainingMemberIds: string[]; rotated: boolean; revision: number }> {
    const vault = this.vaults.get(vaultId);
    if (!vault) throw new HttpError(404, "Командный сейф не найден");
    const actor = vault.members.find((m) => m.userId === actorUserId);
    if (!actor) throw new HttpError(403, "Нет доступа к командному сейфу");
    const target = vault.members.find((m) => m.userId === targetUserId);
    if (!target) throw new HttpError(404, "Участник не найден");

    const isSelfLeave = actorUserId === targetUserId;
    if (!isSelfLeave && actor.role !== "owner" && actor.role !== "admin") {
      throw new HttpError(403, "Удалять участников могут только владелец и администратор");
    }
    if (!isSelfLeave && target.role === "owner" && actor.role !== "owner") {
      throw new HttpError(403, "Администратор не может удалить владельца");
    }
    const ownerCount = vault.members.filter((m) => m.role === "owner").length;
    if (target.role === "owner" && ownerCount <= 1) {
      throw new HttpError(400, "Нельзя удалить последнего владельца командного сейфа");
    }

    const remaining = vault.members.filter((m) => m.userId !== targetUserId);
    let rotated = false;
    const now = Date.now();

    if (rotation && typeof rotation === "object" && rotation.envelope) {
      if (rotation.keyVersion !== vault.keyVersion + 1) {
        throw new HttpError(409, `Ожидается keyVersion=${vault.keyVersion + 1} для ротации ключа`);
      }
      if (!rotation.wrappedKeysByUserId || typeof rotation.wrappedKeysByUserId !== "object") {
        throw new HttpError(400, "Отсутствуют обёрнутые ключи для оставшихся участников");
      }
      if (Object.prototype.hasOwnProperty.call(rotation.wrappedKeysByUserId, targetUserId)) {
        throw new HttpError(400, "Удаляемый участник не должен получать новый ключ ротации");
      }
      const nextEnvelope = assertValidEnvelope(rotation.envelope, vaultId);
      if (nextEnvelope.senderPubB64 !== actor.ed25519PublicB64) {
        throw new HttpError(400, "Подпись ротации не соответствует ключу Ed25519 инициатора");
      }
      const digest = buildTeamEnvelopeDigest(vaultId, rotation.keyVersion, nextEnvelope.hlc, nextEnvelope.blob);
      if (!verifyEnvelopeDigest(actor.ed25519PublicB64, digest, nextEnvelope.signatureB64!)) {
        throw new HttpError(400, "Недействительная подпись Ed25519 конверта ротации");
      }
      const validatedKeys = new Map<string, WrappedTeamVaultKey>();
      for (const rem of remaining) {
        const rawWrapped = rotation.wrappedKeysByUserId[rem.userId];
        if (!rawWrapped) {
          throw new HttpError(400, `Отсутствует новый обёрнутый ключ для участника ${rem.email}`);
        }
        validatedKeys.set(rem.userId, assertValidWrappedKey(rawWrapped));
      }
      vault.members = remaining.map((m) => ({ ...m, wrappedKey: validatedKeys.get(m.userId)! }));
      vault.keyVersion = rotation.keyVersion;
      vault.revision += 1;
      vault.latestEnvelope = { ...nextEnvelope, revision: vault.revision };
      rotated = true;
    } else {
      vault.members = remaining;
    }

    vault.updatedAt = now;
    await this.enqueueWrite();
    return {
      vault: isSelfLeave ? null : this.toSummary(vault, actorUserId),
      remainingMemberIds: vault.members.map((m) => m.userId),
      rotated,
      revision: vault.revision,
    };
  }

  async pushEnvelope(
    vaultId: string,
    actorUserId: string,
    rawEnvelope: SyncEnvelope,
    keyVersion: number
  ): Promise<{ revision: number; memberIds: string[] }> {
    const vault = this.vaults.get(vaultId);
    if (!vault) throw new HttpError(404, "Командный сейф не найден");
    const actor = vault.members.find((m) => m.userId === actorUserId);
    if (!actor) throw new HttpError(403, "Нет доступа к командному сейфу");
    if (actor.role === "connect-only") {
      throw new HttpError(403, "Роль connect-only разрешает только чтение и подключение");
    }
    if (keyVersion !== vault.keyVersion) {
      throw new HttpError(409, `Ключ сейфа устарел (актуальный keyVersion=${vault.keyVersion}); обновите список сейфов`);
    }
    const envelope = assertValidEnvelope(rawEnvelope, vaultId);
    if (envelope.senderPubB64 !== actor.ed25519PublicB64) {
      throw new HttpError(400, "Ключ подписи конверта не совпадает с вашим Ed25519-ключом");
    }
    const digest = buildTeamEnvelopeDigest(vaultId, keyVersion, envelope.hlc, envelope.blob);
    if (!verifyEnvelopeDigest(actor.ed25519PublicB64, digest, envelope.signatureB64!)) {
      throw new HttpError(400, "Недействительная подпись Ed25519 конверта");
    }
    vault.revision += 1;
    vault.updatedAt = Date.now();
    vault.latestEnvelope = { ...envelope, revision: vault.revision };
    await this.enqueueWrite();
    return {
      revision: vault.revision,
      memberIds: vault.members.map((m) => m.userId),
    };
  }

  async deleteVault(vaultId: string, actorUserId: string): Promise<string[]> {
    const vault = this.vaults.get(vaultId);
    if (!vault) throw new HttpError(404, "Командный сейф не найден");
    const actor = vault.members.find((m) => m.userId === actorUserId);
    if (!actor || actor.role !== "owner") {
      throw new HttpError(403, "Удалить командный сейф может только владелец");
    }
    const formerMembers = vault.members.map((m) => m.userId);
    this.vaults.delete(vaultId);
    await this.enqueueWrite();
    return formerMembers;
  }
}
