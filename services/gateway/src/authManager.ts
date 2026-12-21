import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { parseSafeJson } from "@terminvox/core";
import type { AuthUser, DeviceSessionInfo } from "@terminvox/transport";
import { writeJsonAtomic } from "./atomicFs.js";

const scryptAsync = promisify(crypto.scrypt);
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const LAST_SEEN_FLUSH_MS = 5 * 60 * 1000;
const MAX_SESSIONS_PER_USER = 25;
const RATE_WINDOW_MS = 60_000;
const MAX_AUTH_FAILURES_PER_WINDOW = 10;
const MAX_RATE_BUCKETS = 10_000;
const DUMMY_SALT_HEX = "00112233445566778899aabbccddeeff";

interface StoredUserRecord {
  id: string;
  email: string;
  displayName: string;
  saltHex: string;
  passwordHashHex: string;
  createdAt: number;
}

interface StoredSessionRecord {
  tokenHash: string;
  tokenPrefix: string;
  userId: string;
  deviceName: string;
  createdAt: number;
  lastSeenAt: number;
  // Legacy field for seamless migration of pre-2.4.0 plaintext auth-sessions.json entries
  token?: string;
}

function hashToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken, "utf8").digest("hex");
}

function stripControlChars(raw: string): string {
  return raw.replace(/[\x00-\x1f\x7f\x80-\x9f]/g, "").trim();
}

export class AuthError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export class AuthManager {
  private dataDir: string;
  private users = new Map<string, StoredUserRecord>();
  private usersByEmail = new Map<string, StoredUserRecord>();
  // Keyed by SHA-256(token)
  private sessions = new Map<string, StoredSessionRecord>();
  private rateBuckets = new Map<string, { count: number; resetAt: number }>();
  private pendingRegistrations = new Set<string>();
  private lastSessionsFlushAt = 0;

  constructor(dataDir = process.env.TERMINVOX_DATA_DIR || path.join(os.homedir(), ".terminvox")) {
    this.dataDir = dataDir;
  }

  private get usersPath(): string {
    return path.join(this.dataDir, "users.json");
  }

  private get sessionsPath(): string {
    return path.join(this.dataDir, "auth-sessions.json");
  }

  async init(): Promise<void> {
    await fs.mkdir(this.dataDir, { recursive: true, mode: 0o700 });
    try {
      const rawUsers = await fs.readFile(this.usersPath, "utf8");
      const list = parseSafeJson<StoredUserRecord[]>(rawUsers);
      if (Array.isArray(list)) {
        for (const u of list) {
          if (
            !u ||
            typeof u !== "object" ||
            typeof u.id !== "string" || !u.id ||
            typeof u.email !== "string" || !u.email ||
            typeof u.saltHex !== "string" || !u.saltHex ||
            typeof u.passwordHashHex !== "string" || !u.passwordHashHex
          ) {
            continue;
          }
          this.users.set(u.id, u);
          this.usersByEmail.set(u.email.toLowerCase(), u);
        }
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
        console.warn("[authManager] failed to load users.json:", err instanceof Error ? err.message : String(err));
      }
    }
    try {
      const rawSessions = await fs.readFile(this.sessionsPath, "utf8");
      const list = parseSafeJson<StoredSessionRecord[]>(rawSessions);
      const now = Date.now();
      let migratedLegacy = false;
      if (Array.isArray(list)) {
        for (const s of list) {
          if (
            !s ||
            typeof s !== "object" ||
            typeof s.userId !== "string" || !s.userId ||
            typeof s.lastSeenAt !== "number" || !Number.isFinite(s.lastSeenAt)
          ) {
            continue;
          }
          if (now - s.lastSeenAt > SESSION_TTL_MS) continue;
          if (typeof s.token === "string" && s.token) {
            migratedLegacy = true;
            const digest = hashToken(s.token);
            this.sessions.set(digest, {
              tokenHash: digest,
              tokenPrefix: s.tokenPrefix || `${s.token.slice(0, 12)}...`,
              userId: s.userId,
              deviceName: s.deviceName,
              createdAt: s.createdAt,
              lastSeenAt: s.lastSeenAt,
            });
          } else if (typeof s.tokenHash === "string" && s.tokenHash) {
            this.sessions.set(s.tokenHash, {
              tokenHash: s.tokenHash,
              tokenPrefix: s.tokenPrefix || "tvx_...",
              userId: s.userId,
              deviceName: s.deviceName,
              createdAt: s.createdAt,
              lastSeenAt: s.lastSeenAt,
            });
          }
        }
      }
      if (migratedLegacy) {
        await this.persistSessions();
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
        console.warn("[authManager] failed to load auth-sessions.json:", err instanceof Error ? err.message : String(err));
      }
    }
  }

  private async persistSessions(): Promise<void> {
    this.lastSessionsFlushAt = Date.now();
    await writeJsonAtomic(this.sessionsPath, Array.from(this.sessions.values()));
  }

  private checkRateLimit(bucketKey: string, maxAttempts = MAX_AUTH_FAILURES_PER_WINDOW): void {
    const now = Date.now();
    if (this.rateBuckets.size > 1000) {
      for (const [k, v] of this.rateBuckets.entries()) {
        if (now >= v.resetAt) this.rateBuckets.delete(k);
      }
      // Evict only non-locked entries first if still full so attackers cannot flush locked buckets
      if (this.rateBuckets.size >= MAX_RATE_BUCKETS) {
        for (const [k, v] of this.rateBuckets.entries()) {
          if (v.count < maxAttempts) {
            this.rateBuckets.delete(k);
            if (this.rateBuckets.size < MAX_RATE_BUCKETS) break;
          }
        }
      }
      if (this.rateBuckets.size >= MAX_RATE_BUCKETS) {
        const oldestKey = this.rateBuckets.keys().next().value;
        if (oldestKey !== undefined) this.rateBuckets.delete(oldestKey);
      }
    }
    const cur = this.rateBuckets.get(bucketKey);
    if (!cur || now >= cur.resetAt) {
      this.rateBuckets.set(bucketKey, { count: 1, resetAt: now + RATE_WINDOW_MS });
      return;
    }
    cur.count += 1;
    if (cur.count > maxAttempts) {
      throw new AuthError("Слишком много попыток входа. Повторите через минуту.", 429);
    }
  }

  private clearRateLimit(bucketKey: string): void {
    this.rateBuckets.delete(bucketKey);
  }

  private async hashPassword(password: string, saltHex: string): Promise<string> {
    const derived = (await scryptAsync(password, saltHex, 64)) as Buffer;
    return derived.toString("hex");
  }

  private toPublicUser(u: StoredUserRecord): AuthUser {
    return {
      id: u.id,
      email: u.email,
      displayName: u.displayName,
      createdAt: u.createdAt,
    };
  }

  async register(
    params: { email: string; password: string; displayName?: string; deviceName?: string },
    clientIp = "local"
  ): Promise<{ token: string; user: AuthUser; evictedTokenHashes: string[] }> {
    this.checkRateLimit(`reg:${clientIp}`);
    if (typeof params?.email !== "string" || typeof params?.password !== "string") {
      throw new AuthError("Укажите корректный email и пароль.", 400);
    }
    const email = params.email.trim().toLowerCase();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
      throw new AuthError("Укажите корректный email.", 400);
    }
    if (params.password.length < 6 || params.password.length > 512) {
      throw new AuthError("Пароль аккаунта должен содержать от 6 до 512 символов.", 400);
    }
    const displayNameRaw = typeof params.displayName === "string" ? params.displayName : "";
    const deviceNameRaw = typeof params.deviceName === "string" ? params.deviceName : undefined;
    if (this.usersByEmail.has(email) || this.pendingRegistrations.has(email)) {
      throw new AuthError("Аккаунт с таким email уже зарегистрирован.", 409);
    }

    this.pendingRegistrations.add(email);
    try {
      const saltHex = crypto.randomBytes(16).toString("hex");
      const passwordHashHex = await this.hashPassword(params.password, saltHex);
      const userRecord: StoredUserRecord = {
        id: `usr_${crypto.randomBytes(8).toString("hex")}`,
        email,
        displayName: (stripControlChars(displayNameRaw) || email.split("@")[0] || "Engineer").slice(0, 80),
        saltHex,
        passwordHashHex,
        createdAt: Date.now(),
      };

      this.users.set(userRecord.id, userRecord);
      this.usersByEmail.set(email, userRecord);
      try {
        await writeJsonAtomic(this.usersPath, Array.from(this.users.values()));
      } catch (err) {
        this.users.delete(userRecord.id);
        this.usersByEmail.delete(email);
        throw err;
      }

      const { token, evictedTokenHashes } = await this.createSession(userRecord.id, deviceNameRaw);
      return { token, user: this.toPublicUser(userRecord), evictedTokenHashes };
    } finally {
      this.pendingRegistrations.delete(email);
    }
  }

  async login(
    params: { email: string; password: string; deviceName?: string },
    clientIp = "local"
  ): Promise<{ token: string; user: AuthUser; evictedTokenHashes: string[] }> {
    const email = typeof params?.email === "string" ? params.email.trim().toLowerCase() : "";
    this.checkRateLimit(`login-ip:${clientIp}`, 30);
    this.checkRateLimit(`login:${clientIp}:${email}`, MAX_AUTH_FAILURES_PER_WINDOW);

    if (typeof params?.password !== "string") {
      throw new AuthError("Неверный email или пароль.", 401);
    }
    if (params.password.length > 512) {
      throw new AuthError("Пароль аккаунта не должен превышать 512 символов.", 400);
    }

    const userRecord = email ? this.usersByEmail.get(email) : undefined;
    if (!userRecord || !params.password) {
      // Constant-work scrypt mitigation prevents email-enumeration timing side channel
      await this.hashPassword(params.password || "dummy-password", DUMMY_SALT_HEX);
      throw new AuthError("Неверный email или пароль.", 401);
    }

    const candidateHex = await this.hashPassword(params.password, userRecord.saltHex);
    const expectedBuf = Buffer.from(userRecord.passwordHashHex, "hex");
    const candidateBuf = Buffer.from(candidateHex, "hex");
    if (expectedBuf.length !== candidateBuf.length || !crypto.timingSafeEqual(expectedBuf, candidateBuf)) {
      throw new AuthError("Неверный email или пароль.", 401);
    }

    this.clearRateLimit(`login:${clientIp}:${email}`);
    const deviceNameRaw = typeof params.deviceName === "string" ? params.deviceName : undefined;
    const { token, evictedTokenHashes } = await this.createSession(userRecord.id, deviceNameRaw);
    return { token, user: this.toPublicUser(userRecord), evictedTokenHashes };
  }

  private async createSession(
    userId: string,
    deviceName?: string
  ): Promise<{ token: string; evictedTokenHashes: string[] }> {
    const now = Date.now();
    // Prune expired sessions opportunistically
    for (const [hash, sess] of this.sessions.entries()) {
      if (now - sess.lastSeenAt > SESSION_TTL_MS) {
        this.sessions.delete(hash);
      }
    }
    // Enforce per-user session cap by evicting oldest session(s)
    const evictedTokenHashes: string[] = [];
    const evictedRecords: StoredSessionRecord[] = [];
    const userSessions = Array.from(this.sessions.values())
      .filter((s) => s.userId === userId)
      .sort((a, b) => a.lastSeenAt - b.lastSeenAt);
    while (userSessions.length >= MAX_SESSIONS_PER_USER) {
      const oldest = userSessions.shift();
      if (oldest) {
        this.sessions.delete(oldest.tokenHash);
        evictedTokenHashes.push(oldest.tokenHash);
        evictedRecords.push(oldest);
      }
    }

    const token = `tvx_${crypto.randomBytes(24).toString("hex")}`;
    const tokenHash = hashToken(token);
    const sess: StoredSessionRecord = {
      tokenHash,
      tokenPrefix: `${token.slice(0, 12)}...`,
      userId,
      deviceName: (stripControlChars(deviceName ?? "") || `${os.hostname()} (${os.platform()})`).slice(0, 100),
      createdAt: now,
      lastSeenAt: now,
    };
    this.sessions.set(tokenHash, sess);
    try {
      await this.persistSessions();
    } catch (err) {
      this.sessions.delete(tokenHash);
      for (const rec of evictedRecords) {
        this.sessions.set(rec.tokenHash, rec);
      }
      throw err;
    }
    return { token, evictedTokenHashes };
  }

  hasActiveSessionsForUser(userId: string): boolean {
    const now = Date.now();
    for (const s of this.sessions.values()) {
      if (s.userId === userId && now - s.lastSeenAt <= SESSION_TTL_MS) return true;
    }
    return false;
  }

  extractToken(authHeader?: string): string | null {
    if (typeof authHeader !== "string" || !authHeader) return null;
    if (/^bearer\s+/i.test(authHeader)) {
      return authHeader.replace(/^bearer\s+/i, "").trim() || null;
    }
    return authHeader.trim() || null;
  }

  authenticate(authHeaderOrToken?: string): { user: AuthUser; token: string } | null {
    const token = this.extractToken(authHeaderOrToken);
    if (!token) return null;
    const tokenHash = hashToken(token);
    const sess = this.sessions.get(tokenHash);
    if (!sess) return null;
    const now = Date.now();
    if (now - sess.lastSeenAt > SESSION_TTL_MS) {
      this.sessions.delete(tokenHash);
      return null;
    }
    const user = this.users.get(sess.userId);
    if (!user) return null;
    const prevSeen = sess.lastSeenAt;
    sess.lastSeenAt = now;
    if (now - prevSeen > LAST_SEEN_FLUSH_MS && now - this.lastSessionsFlushAt > LAST_SEEN_FLUSH_MS) {
      void this.persistSessions().catch(() => {});
    }
    return { user: this.toPublicUser(user), token };
  }

  listUserDevices(userId: string, currentToken: string): DeviceSessionInfo[] {
    const currentHash = hashToken(currentToken);
    const devices: DeviceSessionInfo[] = [];
    const now = Date.now();
    for (const s of this.sessions.values()) {
      if (s.userId === userId && now - s.lastSeenAt <= SESSION_TTL_MS) {
        devices.push({
          id: s.tokenHash.slice(0, 16),
          tokenPrefix: s.tokenPrefix,
          deviceName: s.deviceName,
          createdAt: s.createdAt,
          lastSeenAt: s.lastSeenAt,
          current: s.tokenHash === currentHash,
        });
      }
    }
    return devices.sort((a, b) => b.lastSeenAt - a.lastSeenAt);
  }

  async logoutAll(userId: string, exceptToken?: string): Promise<string[]> {
    const keepHash = exceptToken ? hashToken(this.extractToken(exceptToken) || "") : null;
    const revokedHashes: string[] = [];
    for (const [hash, s] of this.sessions.entries()) {
      if (s.userId === userId && hash !== keepHash) {
        this.sessions.delete(hash);
        revokedHashes.push(hash);
      }
    }
    if (revokedHashes.length > 0) {
      await this.persistSessions();
    }
    return revokedHashes;
  }

  async revokeSessionById(userId: string, sessionId: string): Promise<string | null> {
    const cleanId = sessionId.trim();
    if (!cleanId) return null;
    for (const [hash, s] of this.sessions.entries()) {
      if (s.userId === userId && (hash.slice(0, 16) === cleanId || s.tokenPrefix === cleanId)) {
        this.sessions.delete(hash);
        await this.persistSessions();
        return hash;
      }
    }
    return null;
  }

  async logout(authHeaderOrToken?: string): Promise<void> {
    const token = this.extractToken(authHeaderOrToken);
    if (!token) return;
    if (this.sessions.delete(hashToken(token))) {
      await this.persistSessions();
    }
  }
}
