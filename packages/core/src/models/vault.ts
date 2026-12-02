import { z } from "zod";

export const EnvironmentKindSchema = z.enum(["prod", "staging", "dev", "local"]);
export type EnvironmentKind = z.infer<typeof EnvironmentKindSchema>;

export const ProtocolKindSchema = z.enum(["ssh", "mosh", "telnet", "serial", "local"]);
export type ProtocolKind = z.infer<typeof ProtocolKindSchema>;

export const ProxyConfigSchema = z.object({
  type: z.enum(["socks5", "socks4", "http"]),
  host: z.string().min(1),
  port: z.number().int().min(1).max(65535),
  username: z.string().optional(),
  password: z.string().optional(),
});
export type ProxyConfig = z.infer<typeof ProxyConfigSchema>;

export const SerialConfigSchema = z.object({
  portName: z.string().min(1),
  baudRate: z.number().int().positive().default(115200),
  dataBits: z.union([z.literal(7), z.literal(8)]).default(8),
  stopBits: z.union([z.literal(1), z.literal(2)]).default(1),
  parity: z.enum(["none", "even", "odd"]).default("none"),
  flowControl: z.enum(["none", "rtscts", "xonxoff"]).default("none"),
});
export type SerialConfig = z.infer<typeof SerialConfigSchema>;

export const VaultRoleSchema = z.enum(["owner", "admin", "editor", "connect-only"]);
export type VaultRole = z.infer<typeof VaultRoleSchema>;

export const VaultSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  kind: z.enum(["personal", "team"]),
  role: VaultRoleSchema.default("owner"),
  updatedAt: z.number().int().nonnegative(),
  hlc: z.string().default("0:0:local"),
  deleted: z.boolean().optional(),
});
export type Vault = z.infer<typeof VaultSchema>;

export const IdentityRecordSchema = z.object({
  id: z.string().min(1),
  vaultId: z.string().min(1),
  label: z.string().min(1),
  username: z.string().min(1),
  password: z.string().optional(),
  keyId: z.string().optional(),
  updatedAt: z.number().int().nonnegative(),
  hlc: z.string().default("0:0:local"),
  deleted: z.boolean().optional(),
});
export type IdentityRecord = z.infer<typeof IdentityRecordSchema>;

export const SshKeyAlgorithmSchema = z.enum(["ed25519", "rsa", "ecdsa", "fido2"]);
export type SshKeyAlgorithm = z.infer<typeof SshKeyAlgorithmSchema>;

export const SshKeyRecordSchema = z.object({
  id: z.string().min(1),
  vaultId: z.string().min(1),
  label: z.string().min(1),
  algorithm: SshKeyAlgorithmSchema,
  fingerprintSha256: z.string().min(1),
  publicKey: z.string().min(1),
  privateKeyPem: z.string().optional(),
  certificate: z.string().optional(),
  passphrase: z.string().optional(),
  updatedAt: z.number().int().nonnegative(),
  hlc: z.string().default("0:0:local"),
  deleted: z.boolean().optional(),
});
export type SshKeyRecord = z.infer<typeof SshKeyRecordSchema>;

export const HostGroupSchema = z.object({
  id: z.string().min(1),
  vaultId: z.string().min(1),
  parentId: z.string().nullable().default(null),
  name: z.string().min(1),
  username: z.string().optional(),
  identityId: z.string().optional(),
  keyId: z.string().optional(),
  jumpHostId: z.string().optional(),
  proxy: ProxyConfigSchema.optional(),
  themeId: z.string().max(128).optional(),
  envVars: z.record(z.string().max(128), z.string().max(4096)).optional(),
  startupSnippetId: z.string().max(128).optional(),
  updatedAt: z.number().int().nonnegative(),
  hlc: z.string().default("0:0:local"),
  deleted: z.boolean().optional(),
});
export type HostGroup = z.infer<typeof HostGroupSchema>;

export const HostConfigSchema = z.object({
  id: z.string().min(1),
  vaultId: z.string().min(1),
  groupId: z.string().nullable().default(null),
  label: z.string().min(1),
  address: z.string().min(1),
  port: z.number().int().min(1).max(65535).default(22),
  protocol: ProtocolKindSchema.default("ssh"),
  environment: EnvironmentKindSchema.default("dev"),
  osHint: z.string().optional(),
  tags: z.array(z.string()).default([]),
  notes: z.string().default(""),
  username: z.string().optional(),
  password: z.string().optional(),
  identityId: z.string().optional(),
  keyId: z.string().optional(),
  jumpHostId: z.string().optional(),
  proxy: ProxyConfigSchema.optional(),
  themeId: z.string().max(128).optional(),
  envVars: z.record(z.string().max(128), z.string().max(4096)).optional(),
  startupSnippetId: z.string().max(128).optional(),
  legacyKex: z.boolean().default(false),
  agentForwarding: z.boolean().default(false),
  keepAliveSec: z.number().int().nonnegative().default(15),
  serial: SerialConfigSchema.optional(),
  lastConnectedAt: z.number().int().nonnegative().optional(),
  updatedAt: z.number().int().nonnegative(),
  hlc: z.string().default("0:0:local"),
  deleted: z.boolean().optional(),
});
export type HostConfig = z.infer<typeof HostConfigSchema>;

export const KnownHostRecordSchema = z.object({
  id: z.string().min(1),
  host: z.string().min(1),
  port: z.number().int().min(1).max(65535).default(22),
  keyType: z.string().min(1),
  fingerprintSha256: z.string().min(1),
  publicKeyBase64: z.string().default(""),
  firstSeenAt: z.number().int().nonnegative(),
  lastSeenAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
  hlc: z.string().default("0:0:local"),
  deleted: z.boolean().optional(),
});
export type KnownHostRecord = z.infer<typeof KnownHostRecordSchema>;

export const TunnelDirectionSchema = z.enum(["local", "remote", "dynamic"]);
export type TunnelDirection = z.infer<typeof TunnelDirectionSchema>;

export const PortForwardRuleSchema = z.object({
  id: z.string().min(1),
  vaultId: z.string().min(1),
  label: z.string().min(1),
  hostId: z.string().min(1),
  direction: TunnelDirectionSchema,
  bindAddress: z.string().default("127.0.0.1"),
  localPort: z.number().int().min(1).max(65535),
  targetHost: z.string().default("127.0.0.1"),
  targetPort: z.number().int().min(0).max(65535).default(0),
  autoStart: z.boolean().default(false),
  updatedAt: z.number().int().nonnegative(),
  hlc: z.string().default("0:0:local"),
  deleted: z.boolean().optional(),
});
export type PortForwardRule = z.infer<typeof PortForwardRuleSchema>;

export const SnippetRecordSchema = z.object({
  id: z.string().min(1),
  vaultId: z.string().min(1),
  packageName: z.string().default("General"),
  name: z.string().min(1),
  script: z.string().min(1),
  tags: z.array(z.string()).default([]),
  updatedAt: z.number().int().nonnegative(),
  hlc: z.string().default("0:0:local"),
  deleted: z.boolean().optional(),
});
export type SnippetRecord = z.infer<typeof SnippetRecordSchema>;

export const WorkspacePresetSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  hostIds: z.array(z.string()),
  layout: z.enum(["single", "split-v", "split-h", "grid-2x2"]).default("split-v"),
  updatedAt: z.number().int().nonnegative(),
  hlc: z.string().default("0:0:local"),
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
  commandHistory?: string[];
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
});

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
  commandHistory: z.array(z.string().max(4096)).max(500).optional(),
});

const FORBIDDEN_JSON_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/**
 * Safely parses JSON while stripping prototype-pollution keys and optionally validating against a Zod schema.
 */
export function parseSafeJson<T>(raw: string, schema?: z.ZodType<T>): T {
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
