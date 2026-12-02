import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { AuthUser, DeviceSessionInfo } from "@terminvox/transport";

interface StoredUserRecord {
  id: string;
  email: string;
  displayName: string;
  saltHex: string;
  passwordHashHex: string;
  createdAt: number;
}

interface StoredSessionRecord {
  token: string;
  userId: string;
  deviceName: string;
  createdAt: number;
  lastSeenAt: number;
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
  private sessions = new Map<string, StoredSessionRecord>();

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
    await fs.mkdir(this.dataDir, { recursive: true });
    try {
      const rawUsers = await fs.readFile(this.usersPath, "utf8");
      const list = JSON.parse(rawUsers) as StoredUserRecord[];
      for (const u of list) {
        this.users.set(u.id, u);
        this.usersByEmail.set(u.email.toLowerCase(), u);
      }
    } catch {
      // Fresh instance
    }
    try {
      const rawSessions = await fs.readFile(this.sessionsPath, "utf8");
      const list = JSON.parse(rawSessions) as StoredSessionRecord[];
      for (const s of list) {
        this.sessions.set(s.token, s);
      }
    } catch {
      // Fresh sessions
    }
  }

  private async persistUsers(): Promise<void> {
    await fs.mkdir(this.dataDir, { recursive: true });
    await fs.writeFile(this.usersPath, JSON.stringify(Array.from(this.users.values()), null, 2), "utf8");
  }

  private async persistSessions(): Promise<void> {
    await fs.mkdir(this.dataDir, { recursive: true });
    await fs.writeFile(this.sessionsPath, JSON.stringify(Array.from(this.sessions.values()), null, 2), "utf8");
  }

  private hashPassword(password: string, saltHex: string): string {
    return crypto.scryptSync(password, saltHex, 64).toString("hex");
  }

  private toPublicUser(u: StoredUserRecord): AuthUser {
    return {
      id: u.id,
      email: u.email,
      displayName: u.displayName,
      createdAt: u.createdAt,
    };
  }

  async register(params: {
    email: string;
    password: string;
    displayName?: string;
    deviceName?: string;
  }): Promise<{ token: string; user: AuthUser }> {
    const email = params.email.trim().toLowerCase();
    if (!email || !email.includes("@")) {
      throw new AuthError("Укажите корректный email.", 400);
    }
    if (!params.password || params.password.length < 6) {
      throw new AuthError("Пароль аккаунта должен содержать минимум 6 символов.", 400);
    }
    if (this.usersByEmail.has(email)) {
      throw new AuthError("Аккаунт с таким email уже зарегистрирован.", 409);
    }

    const saltHex = crypto.randomBytes(16).toString("hex");
    const userRecord: StoredUserRecord = {
      id: `usr_${crypto.randomBytes(8).toString("hex")}`,
      email,
      displayName: params.displayName?.trim() || email.split("@")[0] || "Engineer",
      saltHex,
      passwordHashHex: this.hashPassword(params.password, saltHex),
      createdAt: Date.now(),
    };

    this.users.set(userRecord.id, userRecord);
    this.usersByEmail.set(email, userRecord);
    await this.persistUsers();

    const token = await this.createSession(userRecord.id, params.deviceName);
    return { token, user: this.toPublicUser(userRecord) };
  }

  async login(params: {
    email: string;
    password: string;
    deviceName?: string;
  }): Promise<{ token: string; user: AuthUser }> {
    const email = params.email.trim().toLowerCase();
    const userRecord = this.usersByEmail.get(email);
    if (!userRecord) {
      throw new AuthError("Неверный email или пароль.", 401);
    }

    const candidateHex = this.hashPassword(params.password, userRecord.saltHex);
    const expectedBuf = Buffer.from(userRecord.passwordHashHex, "hex");
    const candidateBuf = Buffer.from(candidateHex, "hex");
    if (expectedBuf.length !== candidateBuf.length || !crypto.timingSafeEqual(expectedBuf, candidateBuf)) {
      throw new AuthError("Неверный email или пароль.", 401);
    }

    const token = await this.createSession(userRecord.id, params.deviceName);
    return { token, user: this.toPublicUser(userRecord) };
  }

  private async createSession(userId: string, deviceName?: string): Promise<string> {
    const now = Date.now();
    const token = `tvx_${crypto.randomBytes(24).toString("hex")}`;
    const sess: StoredSessionRecord = {
      token,
      userId,
      deviceName: deviceName?.trim() || `${os.hostname()} (${os.platform()})`,
      createdAt: now,
      lastSeenAt: now,
    };
    this.sessions.set(token, sess);
    await this.persistSessions();
    return token;
  }

  extractToken(authHeader?: string): string | null {
    if (!authHeader) return null;
    if (authHeader.startsWith("Bearer ")) {
      return authHeader.slice(7).trim() || null;
    }
    return authHeader.trim() || null;
  }

  authenticate(authHeaderOrToken?: string): { user: AuthUser; token: string } | null {
    const token = this.extractToken(authHeaderOrToken);
    if (!token) return null;
    const sess = this.sessions.get(token);
    if (!sess) return null;
    const user = this.users.get(sess.userId);
    if (!user) return null;
    sess.lastSeenAt = Date.now();
    return { user: this.toPublicUser(user), token };
  }

  listUserDevices(userId: string, currentToken: string): DeviceSessionInfo[] {
    const devices: DeviceSessionInfo[] = [];
    for (const s of this.sessions.values()) {
      if (s.userId === userId) {
        devices.push({
          tokenPrefix: `${s.token.slice(0, 12)}...`,
          deviceName: s.deviceName,
          createdAt: s.createdAt,
          lastSeenAt: s.lastSeenAt,
          current: s.token === currentToken,
        });
      }
    }
    return devices.sort((a, b) => b.lastSeenAt - a.lastSeenAt);
  }

  async logout(authHeaderOrToken?: string): Promise<void> {
    const token = this.extractToken(authHeaderOrToken);
    if (!token) return;
    if (this.sessions.delete(token)) {
      await this.persistSessions();
    }
  }
}
