import { z } from "zod";

const NO_CONTROL_RE = /^[^\x00-\x1f\x7f-\x9f\u2028\u2029]*$/;
const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const EnvVarsSchema = z
  .record(z.string().min(1).max(128).regex(ENV_KEY_RE), z.string().max(4096))
  .refine((r) => Object.keys(r).length <= 128, {
    message: "Too many environment variables (max 128)",
  })
  .optional();

export const EnvironmentKindSchema = z.enum(["prod", "staging", "dev", "local"]);
export type EnvironmentKind = z.infer<typeof EnvironmentKindSchema>;

export const ProtocolKindSchema = z.enum(["ssh", "mosh", "telnet", "serial", "local"]);
export type ProtocolKind = z.infer<typeof ProtocolKindSchema>;

export const ProxyConfigSchema = z.object({
  type: z.enum(["socks5", "socks4", "http"]),
  host: z.string().min(1).max(255).regex(NO_CONTROL_RE),
  port: z.number().int().min(1).max(65535),
  username: z.string().max(128).regex(NO_CONTROL_RE).optional(),
  password: z.string().max(512).optional(),
});
export type ProxyConfig = z.infer<typeof ProxyConfigSchema>;

export const SerialConfigSchema = z.object({
  portName: z.string().min(1).max(255).regex(NO_CONTROL_RE),
  baudRate: z.number().int().min(300).max(4_000_000).default(115200),
  dataBits: z.union([z.literal(7), z.literal(8)]).default(8),
  stopBits: z.union([z.literal(1), z.literal(2)]).default(1),
  parity: z.enum(["none", "even", "odd"]).default("none"),
  flowControl: z.enum(["none", "rtscts", "xonxoff"]).default("none"),
});
export type SerialConfig = z.infer<typeof SerialConfigSchema>;

export const VaultRoleSchema = z.enum(["owner", "admin", "editor", "connect-only"]);
export type VaultRole = z.infer<typeof VaultRoleSchema>;

export const VaultSchema = z.object({
  id: z.string().min(1).max(128),
  name: z.string().min(1).max(256).regex(NO_CONTROL_RE),
  kind: z.enum(["personal", "team"]),
  role: VaultRoleSchema.default("owner"),
  updatedAt: z.number().int().nonnegative(),
  hlc: z.string().max(128).default("0:0:local"),
  deleted: z.boolean().optional(),
});
export type Vault = z.infer<typeof VaultSchema>;

export const IdentityRecordSchema = z.object({
  id: z.string().min(1).max(128),
  vaultId: z.string().min(1).max(128),
  label: z.string().min(1).max(256).regex(NO_CONTROL_RE),
  username: z.string().min(1).max(128).regex(NO_CONTROL_RE),
  password: z.string().max(1024).optional(),
  keyId: z.string().max(128).optional(),
  updatedAt: z.number().int().nonnegative(),
  hlc: z.string().max(128).default("0:0:local"),
  deleted: z.boolean().optional(),
});
export type IdentityRecord = z.infer<typeof IdentityRecordSchema>;

export const SshKeyAlgorithmSchema = z.enum(["ed25519", "rsa", "ecdsa", "fido2"]);
export type SshKeyAlgorithm = z.infer<typeof SshKeyAlgorithmSchema>;

export const SshKeyRecordSchema = z.object({
  id: z.string().min(1).max(128),
  vaultId: z.string().min(1).max(128),
  label: z.string().min(1).max(256),
  algorithm: SshKeyAlgorithmSchema,
  fingerprintSha256: z.string().min(1).max(256),
  publicKey: z.string().min(1).max(32768),
  privateKeyPem: z.string().max(65536).optional(),
  certificate: z.string().max(65536).optional(),
  passphrase: z.string().max(512).optional(),
  updatedAt: z.number().int().nonnegative(),
  hlc: z.string().max(128).default("0:0:local"),
  deleted: z.boolean().optional(),
});
export type SshKeyRecord = z.infer<typeof SshKeyRecordSchema>;

export const HostGroupSchema = z.object({
  id: z.string().min(1).max(128),
  vaultId: z.string().min(1).max(128),
  parentId: z.string().max(128).nullable().default(null),
  name: z.string().min(1).max(256),
  username: z.string().max(128).regex(NO_CONTROL_RE).optional(),
  identityId: z.string().max(128).optional(),
  keyId: z.string().max(128).optional(),
  jumpHostId: z.string().max(128).optional(),
  proxy: ProxyConfigSchema.optional(),
  themeId: z.string().max(128).optional(),
  envVars: EnvVarsSchema,
  startupSnippetId: z.string().max(128).optional(),
  updatedAt: z.number().int().nonnegative(),
  hlc: z.string().max(128).default("0:0:local"),
  deleted: z.boolean().optional(),
});
export type HostGroup = z.infer<typeof HostGroupSchema>;

export const HostConfigSchema = z
  .object({
    id: z.string().min(1).max(128),
    vaultId: z.string().min(1).max(128),
    groupId: z.string().max(128).nullable().default(null),
    label: z.string().min(1).max(256),
    address: z.string().min(1).max(255).regex(NO_CONTROL_RE),
    port: z.number().int().min(0).max(65535).default(22),
    protocol: ProtocolKindSchema.default("ssh"),
    environment: EnvironmentKindSchema.default("dev"),
    osHint: z.string().max(256).optional(),
    tags: z.array(z.string().max(64)).max(64).default([]),
    notes: z.string().max(16384).default(""),
    username: z.string().max(128).regex(NO_CONTROL_RE).optional(),
    password: z.string().max(1024).optional(),
    identityId: z.string().max(128).optional(),
    keyId: z.string().max(128).optional(),
    jumpHostId: z.string().max(128).optional(),
    proxy: ProxyConfigSchema.optional(),
    themeId: z.string().max(128).optional(),
    envVars: EnvVarsSchema,
    startupSnippetId: z.string().max(128).optional(),
    legacyKex: z.boolean().default(false),
    agentForwarding: z.boolean().default(false),
    keepAliveSec: z.number().int().min(0).max(3600).default(15),
    serial: SerialConfigSchema.optional(),
    pinned: z.boolean().optional(),
    lastConnectedAt: z.number().int().nonnegative().optional(),
    updatedAt: z.number().int().nonnegative(),
    hlc: z.string().max(128).default("0:0:local"),
    deleted: z.boolean().optional(),
  })
  .refine((h) => h.protocol === "local" || h.protocol === "serial" || h.port >= 1, {
    message: "Network hosts require port 1-65535",
    path: ["port"],
  })
  .refine(
    (h) =>
      h.protocol === "local" ||
      h.protocol === "serial" ||
      (!/\s/.test(h.address) && !h.address.startsWith("-")),
    {
      message: "Network host address must not contain whitespace or start with '-'",
      path: ["address"],
    }
  );
export type HostConfig = z.infer<typeof HostConfigSchema>;

export const KnownHostRecordSchema = z.object({
  id: z.string().min(1).max(128),
  host: z.string().min(1).max(255).regex(NO_CONTROL_RE),
  port: z.number().int().min(1).max(65535).default(22),
  keyType: z.string().min(1).max(64),
  fingerprintSha256: z.string().min(1).max(256),
  publicKeyBase64: z.string().max(32768).default(""),
  firstSeenAt: z.number().int().nonnegative(),
  lastSeenAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
  hlc: z.string().max(128).default("0:0:local"),
  deleted: z.boolean().optional(),
});
export type KnownHostRecord = z.infer<typeof KnownHostRecordSchema>;

export const TunnelDirectionSchema = z.enum(["local", "remote", "dynamic"]);
export type TunnelDirection = z.infer<typeof TunnelDirectionSchema>;

export const PortForwardRuleSchema = z
  .object({
    id: z.string().min(1).max(128),
    vaultId: z.string().min(1).max(128),
    label: z.string().min(1).max(256),
    hostId: z.string().min(1).max(128),
    direction: TunnelDirectionSchema,
    bindAddress: z.string().max(255).regex(NO_CONTROL_RE).default("127.0.0.1"),
    localPort: z.number().int().min(1).max(65535),
    targetHost: z.string().max(255).regex(NO_CONTROL_RE).default("127.0.0.1"),
    targetPort: z.number().int().min(0).max(65535).default(0),
    autoStart: z.boolean().default(false),
    updatedAt: z.number().int().nonnegative(),
    hlc: z.string().max(128).default("0:0:local"),
    deleted: z.boolean().optional(),
  })
  .refine((r) => r.direction === "dynamic" || r.targetPort >= 1, {
    message: "Local/remote tunnels require targetPort 1-65535",
    path: ["targetPort"],
  });
export type PortForwardRule = z.infer<typeof PortForwardRuleSchema>;

export const SnippetRecordSchema = z.object({
  id: z.string().min(1).max(128),
  vaultId: z.string().min(1).max(128),
  packageName: z.string().max(128).default("General"),
  name: z.string().min(1).max(256),
  script: z.string().min(1).max(65536),
  tags: z.array(z.string().max(64)).max(64).default([]),
  updatedAt: z.number().int().nonnegative(),
  hlc: z.string().max(128).default("0:0:local"),
  deleted: z.boolean().optional(),
});
export type SnippetRecord = z.infer<typeof SnippetRecordSchema>;

export const WorkspacePresetSchema = z.object({
  id: z.string().min(1).max(128),
  name: z.string().min(1).max(256).regex(NO_CONTROL_RE),
  hostIds: z.array(z.string().min(1).max(128)).max(16),
  layout: z.enum(["single", "split-v", "split-h", "grid-2x2"]).default("split-v"),
  updatedAt: z.number().int().nonnegative(),
  hlc: z.string().max(128).default("0:0:local"),
  deleted: z.boolean().optional(),
});
export type WorkspacePreset = z.infer<typeof WorkspacePresetSchema>;

export interface TerminalTheme {
  id: string;
  name: string;
  category: "core" | "dev" | "modern" | "retro" | "specialty" | "custom";
  isDark: boolean;
  background: string;
  foreground: string;
  cursor: string;
  cursorAccent: string;
  selectionBackground: string;
  black: string;
  red: string;
  green: string;
  yellow: string;
  blue: string;
  magenta: string;
  cyan: string;
  white: string;
  brightBlack: string;
  brightRed: string;
  brightGreen: string;
  brightYellow: string;
  brightBlue: string;
  brightMagenta: string;
  brightCyan: string;
  brightWhite: string;
  updatedAt?: number;
  hlc?: string;
  deleted?: boolean;
}

export interface VaultSnapshot {
  version: 1;
  vaults: Vault[];
  groups: HostGroup[];
  hosts: HostConfig[];
  identities: IdentityRecord[];
  keys: SshKeyRecord[];
  knownHosts: KnownHostRecord[];
  tunnels: PortForwardRule[];
  snippets: SnippetRecord[];
  workspaces: WorkspacePreset[];
  customThemes: TerminalTheme[];
  defaultThemeId: string;
  defaultThemeHlc?: string;
  commandHistory?: string[];
  commandHistoryMeta?: Record<string, string>;
  teamKeypair?: TeamKeypairRecord;
  teamKeypairHlc?: string;
}

export interface EncryptedBlob {
  v: 1;
  alg: "xchacha20-poly1305";
  nonceB64: string;
  ciphertextB64: string;
}

export const TerminalThemeSchema = z.object({
  id: z.string().min(1).max(128),
  name: z.string().min(1).max(128),
  category: z.enum(["core", "dev", "modern", "retro", "specialty", "custom"]),
  isDark: z.boolean(),
  background: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
  foreground: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
  cursor: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
  cursorAccent: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
  selectionBackground: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
  black: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
  red: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
  green: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
  yellow: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
  blue: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
  magenta: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
  cyan: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
  white: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
  brightBlack: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
  brightRed: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
  brightGreen: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
  brightYellow: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
  brightBlue: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
  brightMagenta: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
  brightCyan: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
  brightWhite: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
  updatedAt: z.number().int().nonnegative().optional(),
  hlc: z.string().max(128).optional(),
  deleted: z.boolean().optional(),
});

export const EncryptedBlobSchema = z.object({
  v: z.literal(1),
  alg: z.literal("xchacha20-poly1305"),
  nonceB64: z.string().min(16).max(64),
  ciphertextB64: z.string().min(16).max(32 * 1024 * 1024),
});

export const TeamKeypairSchema = z.object({
  x25519PrivateB64: z.string().min(32).max(128),
  x25519PublicB64: z.string().min(32).max(128),
  ed25519PrivateB64: z.string().min(32).max(128),
  ed25519PublicB64: z.string().min(32).max(128),
});
export type TeamKeypairRecord = z.infer<typeof TeamKeypairSchema>;

export const WrappedTeamVaultKeySchema = z.object({
  version: z.union([z.literal(1), z.literal(2)]).optional(),
  ephemeralPubB64: z.string().min(32).max(128),
  blob: EncryptedBlobSchema,
});

export const TeamVaultContentSchema = z.object({
  version: z.literal(1),
  hosts: z.array(HostConfigSchema).max(2000),
  groups: z.array(HostGroupSchema).max(500),
  snippets: z.array(SnippetRecordSchema).max(1000),
  tunnels: z.array(PortForwardRuleSchema).max(500),
  updatedAt: z.number().int().nonnegative(),
});
export type TeamVaultContent = z.infer<typeof TeamVaultContentSchema>;

export const VaultSnapshotSchema = z.object({
  version: z.literal(1),
  vaults: z.array(VaultSchema).min(1).max(100),
  groups: z.array(HostGroupSchema).max(2000),
  hosts: z.array(HostConfigSchema).max(10000),
  identities: z.array(IdentityRecordSchema).max(2000),
  keys: z.array(SshKeyRecordSchema).max(2000),
  knownHosts: z.array(KnownHostRecordSchema).max(10000),
  tunnels: z.array(PortForwardRuleSchema).max(2000),
  snippets: z.array(SnippetRecordSchema).max(5000),
  workspaces: z.array(WorkspacePresetSchema).max(500),
  customThemes: z.array(TerminalThemeSchema).max(200),
  defaultThemeId: z.string().min(1).max(128),
  defaultThemeHlc: z.string().max(128).optional(),
  commandHistory: z.array(z.string().max(4096)).max(500).optional(),
  commandHistoryMeta: z
    .record(z.string().max(4096), z.string().max(128))
    .refine((r) => Object.keys(r).length <= 500, {
      message: "Too many commandHistoryMeta entries (max 500)",
    })
    .optional(),
  teamKeypair: TeamKeypairSchema.optional(),
  teamKeypairHlc: z.string().max(128).optional(),
});

const FORBIDDEN_JSON_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const DEFAULT_MAX_JSON_BYTES = 16 * 1024 * 1024;

export const SyncEnvelopeSchema = z.object({
  vaultId: z.string().min(1).max(128),
  recordId: z.string().min(1).max(128),
  revision: z.number().int().nonnegative(),
  hlc: z.string().min(1).max(128),
  senderPubB64: z.string().max(128).optional(),
  signatureB64: z.string().max(256).optional(),
  blob: EncryptedBlobSchema,
});

/**
 * Safely parses JSON while stripping prototype-pollution keys and optionally validating against a Zod schema.
 */
export function parseSafeJson<T>(raw: string, schema?: z.ZodType<T>, maxBytes = DEFAULT_MAX_JSON_BYTES): T {
  if (typeof raw !== "string" || raw.length > maxBytes) {
    throw new Error(`JSON payload exceeds allowed limit (${maxBytes} chars)`);
  }
  const parsed = JSON.parse(raw, (key, value) => (FORBIDDEN_JSON_KEYS.has(key) ? undefined : value)) as unknown;
  return schema ? schema.parse(parsed) : (parsed as T);
}

export interface SyncEnvelope {
  vaultId: string;
  recordId: string;
  revision: number;
  hlc: string;
  senderPubB64?: string;
  signatureB64?: string;
  blob: EncryptedBlob;
}
