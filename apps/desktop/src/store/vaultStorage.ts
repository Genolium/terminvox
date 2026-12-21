import {
  parseSafeJson,
  resolveEffectiveHostConfig,
  type HostConfig,
  type VaultSnapshot,
} from "@terminvox/core";
import type {
  SshConnectRequest,
  SshJumpHostConfig,
  StoredVaultPayload,
} from "@terminvox/transport";

export interface VoxAiConfig {
  provider: "gemini" | "openai" | "ollama";
  apiKey: string;
  endpoint: string;
  model: string;
}

export const ONBOARDING_DONE_KEY = "terminvox_onboarding_done";
export const ACCOUNT_MODE_KEY = "terminvox_account_mode";
export const PLAIN_VAULT_KEY = "terminvox_plain_local_vault";
export const ENCRYPTED_LOCAL_VAULT_KEY = "terminvox_encrypted_local_vault";
export const FONT_SIZE_KEY = "terminvox_font_size";
export const CURSOR_BLINK_KEY = "terminvox_cursor_blink";
export const SYNTAX_HIGHLIGHT_KEY = "terminvox_syntax_highlight";
export const COPY_ON_SELECT_KEY = "terminvox_copy_on_select";
export const RIGHT_CLICK_PASTE_KEY = "terminvox_right_click_paste";
export const AUTOLOCK_KEY = "terminvox_autolock_minutes";
export const GATEWAY_URL_KEY = "terminvox_gateway_url";
export const VOXAI_STORAGE_KEY = "terminvox_voxai_config";
export const CMD_HISTORY_KEY = "terminvox_cmd_history";
export const MAX_CMD_HISTORY = 300;

export function safeStorageGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function safeStorageSet(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Ignore storage quota or restricted privacy contexts
  }
}

export function safeStorageRemove(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // Ignore
  }
}

export function loadLocalFallbackEncryptedVault(): StoredVaultPayload | null {
  const raw = safeStorageGet(ENCRYPTED_LOCAL_VAULT_KEY);
  if (!raw) return null;
  try {
    const parsed = parseSafeJson<Partial<StoredVaultPayload>>(raw);
    if (
      parsed &&
      typeof parsed.saltB64 === "string" &&
      parsed.saltB64.length > 0 &&
      parsed.blob &&
      typeof parsed.blob === "object" &&
      typeof parsed.blob.ciphertextB64 === "string" &&
      typeof parsed.blob.nonceB64 === "string" &&
      typeof parsed.updatedAt === "number"
    ) {
      return parsed as StoredVaultPayload;
    }
  } catch {
    // Ignore malformed local encrypted fallback
  }
  return null;
}

export function saveLocalFallbackEncryptedVault(payload: StoredVaultPayload): void {
  safeStorageSet(ENCRYPTED_LOCAL_VAULT_KEY, JSON.stringify(payload));
}

export function deleteLocalFallbackEncryptedVault(): void {
  safeStorageRemove(ENCRYPTED_LOCAL_VAULT_KEY);
}

export function parseAutoLockMinutes(): number {
  const raw = safeStorageGet(AUTOLOCK_KEY);
  if (raw === null) return 15;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed >= 0 && parsed <= 1440 ? parsed : 15;
}

export function loadSavedCommandHistory(): string[] {
  try {
    const raw = safeStorageGet(CMD_HISTORY_KEY);
    if (!raw) return [];
    const parsed = parseSafeJson<unknown>(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((x): x is string => typeof x === "string" && x.trim().length > 1).slice(0, MAX_CMD_HISTORY);
    }
  } catch {
    // Fallback cleanly
  }
  return [];
}

export function formatLocalDateStamp(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function createEmptySnapshot(): VaultSnapshot {
  const now = Date.now();
  const hlc = `${now}:0:desktop`;
  return {
    version: 1,
    vaults: [{ id: "vault_personal", name: "Личный сейф", kind: "personal", role: "owner", updatedAt: now, hlc }],
    groups: [],
    hosts: [],
    identities: [],
    keys: [],
    knownHosts: [],
    tunnels: [],
    snippets: [],
    workspaces: [],
    customThemes: [],
    defaultThemeId: "terminvox-aether",
    commandHistory: [],
  };
}

export const MAX_JUMP_HOPS = 3;

export function buildSshHostConnectPayload(
  snapshot: VaultSnapshot,
  host: HostConfig,
  trustOnFirstUse: boolean,
  overrides?: { password?: string; passphrase?: string }
): SshConnectRequest["host"] {
  const groupsMap = new Map(snapshot.groups.map((g) => [g.id, g]));
  const idsMap = new Map(snapshot.identities.map((i) => [i.id, i]));
  const keysMap = new Map(snapshot.keys.map((k) => [k.id, k]));
  const hostsMap = new Map(snapshot.hosts.map((h) => [h.id, h]));
  const eff = resolveEffectiveHostConfig(host, groupsMap, idsMap, keysMap, snapshot.defaultThemeId);

  const known = snapshot.knownHosts.find(
    (k) => !k.deleted && k.host === host.address && k.port === host.port
  );

  const visited = new Set<string>([host.id]);
  const buildJumpHop = (jumpId: string | undefined, depth: number): SshJumpHostConfig | undefined => {
    if (!jumpId || depth >= MAX_JUMP_HOPS || visited.has(jumpId)) return undefined;
    const jHost = hostsMap.get(jumpId);
    if (!jHost || jHost.deleted) return undefined;
    visited.add(jumpId);
    const jEff = resolveEffectiveHostConfig(jHost, groupsMap, idsMap, keysMap, snapshot.defaultThemeId);
    const jKnown = snapshot.knownHosts.find(
      (k) => !k.deleted && k.host === jHost.address && k.port === jHost.port
    );
    return {
      address: jHost.address,
      port: jHost.port,
      username: jEff.username,
      password: jEff.password,
      privateKeyPem: jEff.privateKeyPem,
      passphrase: jEff.passphrase,
      expectedFingerprintSha256: jKnown?.fingerprintSha256,
      trustOnFirstUse: jKnown ? false : true,
      jumpHost: buildJumpHop(jEff.jumpHostId, depth + 1),
    };
  };

  return {
    address: host.address,
    port: host.port,
    username: eff.username,
    password: overrides?.password ?? eff.password,
    privateKeyPem: eff.privateKeyPem,
    certificate: eff.certificate,
    passphrase: overrides?.passphrase ?? eff.passphrase,
    proxy: eff.proxy,
    envVars: eff.envVars,
    legacyKex: host.legacyKex,
    agentForwarding: host.agentForwarding,
    keepAliveSec: host.keepAliveSec,
    expectedFingerprintSha256: trustOnFirstUse ? undefined : known?.fingerprintSha256,
    trustOnFirstUse,
    jumpHost: buildJumpHop(eff.jumpHostId, 0),
  };
}

export const DEFAULT_VOXAI_MODELS: Record<VoxAiConfig["provider"], string> = {
  ollama: "qwen2.5-coder:7b",
  gemini: "gemini-2.5-flash",
  openai: "gpt-4o-mini",
};

export const DEFAULT_MODEL_VALUES = new Set(Object.values(DEFAULT_VOXAI_MODELS));

export function loadSavedAiConfig(): VoxAiConfig {
  try {
    const raw = safeStorageGet(VOXAI_STORAGE_KEY);
    if (raw) {
      const parsed = parseSafeJson<Partial<VoxAiConfig>>(raw);
      const provider: VoxAiConfig["provider"] =
        parsed.provider === "gemini" || parsed.provider === "openai" || parsed.provider === "ollama"
          ? parsed.provider
          : "ollama";
      const rawModel = (parsed.model || "").trim();
      const model =
        !rawModel || (DEFAULT_MODEL_VALUES.has(rawModel) && rawModel !== DEFAULT_VOXAI_MODELS[provider])
          ? DEFAULT_VOXAI_MODELS[provider]
          : rawModel;
      return {
        provider,
        apiKey: parsed.apiKey || "",
        endpoint: parsed.endpoint || "http://127.0.0.1:11434",
        model,
      };
    }
  } catch {
    // Fallback to defaults
  }
  return {
    provider: "ollama",
    apiKey: "",
    endpoint: "http://127.0.0.1:11434",
    model: DEFAULT_VOXAI_MODELS.ollama,
  };
}

export function loadSavedSyncRevision(userId: string | undefined): number {
  if (!userId) return 0;
  try {
    const raw = safeStorageGet(`terminvox_sync_rev_${userId}`);
    const parsed = raw ? Number.parseInt(raw, 10) : 0;
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  } catch {
    return 0;
  }
}

export function saveSyncRevision(userId: string | undefined, rev: number): void {
  if (!userId) return;
  safeStorageSet(`terminvox_sync_rev_${userId}`, String(rev));
}
