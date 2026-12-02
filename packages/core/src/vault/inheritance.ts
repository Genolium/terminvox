import type {
  HostConfig,
  HostGroup,
  IdentityRecord,
  ProxyConfig,
  SshKeyRecord,
} from "../models/vault.js";

export type InheritableField =
  | "username"
  | "identityId"
  | "keyId"
  | "jumpHostId"
  | "proxy"
  | "themeId"
  | "startupSnippetId"
  | "envVars";

export interface EffectiveHostConfig {
  host: HostConfig;
  username: string;
  password?: string;
  privateKeyPem?: string;
  passphrase?: string;
  certificate?: string;
  identityId?: string;
  keyId?: string;
  jumpHostId?: string;
  proxy?: ProxyConfig;
  themeId: string;
  startupSnippetId?: string;
  envVars: Record<string, string>;
  /** Tracks which group supplied each inherited field, or "host" when set directly. */
  inheritedFrom: Partial<Record<InheritableField, string>>;
}

/**
 * Resolves effective connection settings for a host by walking its ancestor group chain
 * (closest group wins, direct host properties override group values).
 */
export function resolveEffectiveHostConfig(
  host: HostConfig,
  groupsById: ReadonlyMap<string, HostGroup>,
  identitiesById: ReadonlyMap<string, IdentityRecord>,
  keysById: ReadonlyMap<string, SshKeyRecord>,
  globalDefaultThemeId = "terminvox-aether"
): EffectiveHostConfig {
  // Build group chain from root -> leaf with cycle protection
  const chain: HostGroup[] = [];
  const visited = new Set<string>();
  let cursor = host.groupId;
  while (cursor && !visited.has(cursor)) {
    visited.add(cursor);
    const grp = groupsById.get(cursor);
    if (!grp || grp.deleted) break;
    chain.unshift(grp);
    cursor = grp.parentId;
  }

  const inheritedFrom: Partial<Record<InheritableField, string>> = {};
  let username: string | undefined;
  let identityId: string | undefined;
  let keyId: string | undefined;
  let jumpHostId: string | undefined;
  let proxy: ProxyConfig | undefined;
  let themeId: string | undefined;
  let startupSnippetId: string | undefined;
  let envVars: Record<string, string> = {};

  for (const grp of chain) {
    if (grp.username !== undefined) {
      username = grp.username;
      inheritedFrom.username = grp.name;
    }
    if (grp.identityId !== undefined) {
      identityId = grp.identityId;
      inheritedFrom.identityId = grp.name;
    }
    if (grp.keyId !== undefined) {
      keyId = grp.keyId;
      inheritedFrom.keyId = grp.name;
    }
    if (grp.jumpHostId !== undefined) {
      jumpHostId = grp.jumpHostId;
      inheritedFrom.jumpHostId = grp.name;
    }
    if (grp.proxy !== undefined) {
      proxy = grp.proxy;
      inheritedFrom.proxy = grp.name;
    }
    if (grp.themeId !== undefined) {
      themeId = grp.themeId;
      inheritedFrom.themeId = grp.name;
    }
    if (grp.startupSnippetId !== undefined) {
      startupSnippetId = grp.startupSnippetId;
      inheritedFrom.startupSnippetId = grp.name;
    }
    if (grp.envVars) {
      envVars = { ...envVars, ...grp.envVars };
      inheritedFrom.envVars = grp.name;
    }
  }

  // Apply direct host overrides
  if (host.username !== undefined && host.username !== "") {
    username = host.username;
    inheritedFrom.username = "host";
  }
  if (host.identityId !== undefined) {
    identityId = host.identityId;
    inheritedFrom.identityId = "host";
  }
  if (host.keyId !== undefined) {
    keyId = host.keyId;
    inheritedFrom.keyId = "host";
  }
  if (host.jumpHostId !== undefined) {
    jumpHostId = host.jumpHostId;
    inheritedFrom.jumpHostId = "host";
  }
  if (host.proxy !== undefined) {
    proxy = host.proxy;
    inheritedFrom.proxy = "host";
  }
  if (host.themeId !== undefined) {
    themeId = host.themeId;
    inheritedFrom.themeId = "host";
  }
  if (host.startupSnippetId !== undefined) {
    startupSnippetId = host.startupSnippetId;
    inheritedFrom.startupSnippetId = "host";
  }
  if (host.envVars && Object.keys(host.envVars).length > 0) {
    envVars = { ...envVars, ...host.envVars };
    inheritedFrom.envVars = "host";
  }

  // Resolve Identity credentials (Identity fills username/password/keyId when not overridden)
  const rawIdentity = identityId ? identitiesById.get(identityId) : undefined;
  const identity = rawIdentity && !rawIdentity.deleted ? rawIdentity : undefined;
  const resolvedUsername = username || identity?.username || "root";
  const resolvedPassword = host.password ?? identity?.password;
  const resolvedKeyId = keyId ?? identity?.keyId;
  const rawKey = resolvedKeyId ? keysById.get(resolvedKeyId) : undefined;
  const key = rawKey && !rawKey.deleted ? rawKey : undefined;

  return {
    host,
    username: resolvedUsername,
    password: resolvedPassword,
    privateKeyPem: key?.privateKeyPem,
    passphrase: key?.passphrase,
    certificate: key?.certificate,
    identityId,
    keyId: resolvedKeyId,
    jumpHostId,
    proxy,
    themeId: themeId || globalDefaultThemeId,
    startupSnippetId,
    envVars,
    inheritedFrom,
  };
}
