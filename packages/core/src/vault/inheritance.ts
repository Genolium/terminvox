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

function nonEmpty(val: string | undefined): string | undefined {
  return typeof val === "string" && val.length > 0 ? val : undefined;
}

/**
 * Resolves effective connection settings for a host by walking its ancestor group chain
 * (closest group wins, direct host properties override group values, vault-scoped).
 */
export function resolveEffectiveHostConfig(
  host: HostConfig,
  groupsById: ReadonlyMap<string, HostGroup>,
  identitiesById: ReadonlyMap<string, IdentityRecord>,
  keysById: ReadonlyMap<string, SshKeyRecord>,
  globalDefaultThemeId = "terminvox-aether"
): EffectiveHostConfig {
  // Build group chain from leaf -> root, then reverse
  const chain: HostGroup[] = [];
  const visited = new Set<string>();
  let cursor = host.groupId;
  while (cursor && !visited.has(cursor)) {
    visited.add(cursor);
    const grp = groupsById.get(cursor);
    if (!grp || grp.deleted || grp.vaultId !== host.vaultId) break;
    chain.push(grp);
    cursor = grp.parentId;
  }
  chain.reverse();

  const inheritedFrom: Partial<Record<InheritableField, string>> = {};
  let username: string | undefined;
  let identityId: string | undefined;
  let keyId: string | undefined;
  let jumpHostId: string | undefined;
  let proxy: ProxyConfig | undefined;
  let themeId: string | undefined;
  let startupSnippetId: string | undefined;
  const envVars: Record<string, string> = {};

  for (const grp of chain) {
    const grpUser = nonEmpty(grp.username);
    if (grpUser) {
      username = grpUser;
      inheritedFrom.username = grp.name;
    }
    const grpIdRef = nonEmpty(grp.identityId);
    if (grpIdRef) {
      identityId = grpIdRef;
      inheritedFrom.identityId = grp.name;
    }
    const grpKeyRef = nonEmpty(grp.keyId);
    if (grpKeyRef) {
      keyId = grpKeyRef;
      inheritedFrom.keyId = grp.name;
    }
    const grpJump = nonEmpty(grp.jumpHostId);
    if (grpJump && grpJump !== host.id) {
      jumpHostId = grpJump;
      inheritedFrom.jumpHostId = grp.name;
    }
    if (grp.proxy !== undefined) {
      proxy = grp.proxy;
      inheritedFrom.proxy = grp.name;
    }
    const grpTheme = nonEmpty(grp.themeId);
    if (grpTheme) {
      themeId = grpTheme;
      inheritedFrom.themeId = grp.name;
    }
    const grpSnippet = nonEmpty(grp.startupSnippetId);
    if (grpSnippet) {
      startupSnippetId = grpSnippet;
      inheritedFrom.startupSnippetId = grp.name;
    }
    if (grp.envVars && Object.keys(grp.envVars).length > 0) {
      Object.assign(envVars, grp.envVars);
      inheritedFrom.envVars = grp.name;
    }
  }

  // Apply direct host overrides (ignoring empty string sentinel values)
  const hostUser = nonEmpty(host.username);
  if (hostUser) {
    username = hostUser;
    inheritedFrom.username = "host";
  }
  const hostIdRef = nonEmpty(host.identityId);
  if (hostIdRef) {
    identityId = hostIdRef;
    inheritedFrom.identityId = "host";
  }
  const hostKeyRef = nonEmpty(host.keyId);
  if (hostKeyRef) {
    keyId = hostKeyRef;
    inheritedFrom.keyId = "host";
  }
  const hostJump = nonEmpty(host.jumpHostId);
  if (hostJump && hostJump !== host.id) {
    jumpHostId = hostJump;
    inheritedFrom.jumpHostId = "host";
  }
  if (host.proxy !== undefined) {
    proxy = host.proxy;
    inheritedFrom.proxy = "host";
  }
  const hostTheme = nonEmpty(host.themeId);
  if (hostTheme) {
    themeId = hostTheme;
    inheritedFrom.themeId = "host";
  }
  const hostSnippet = nonEmpty(host.startupSnippetId);
  if (hostSnippet) {
    startupSnippetId = hostSnippet;
    inheritedFrom.startupSnippetId = "host";
  }
  if (host.envVars && Object.keys(host.envVars).length > 0) {
    Object.assign(envVars, host.envVars);
    inheritedFrom.envVars = "host";
  }

  // Resolve Identity credentials (vault-scoped & ignore deleted refs)
  const rawIdentity = identityId ? identitiesById.get(identityId) : undefined;
  const identity =
    rawIdentity && !rawIdentity.deleted && rawIdentity.vaultId === host.vaultId ? rawIdentity : undefined;
  const effectiveIdentityId = identity?.id;

  const explicitIdentitySelected = Boolean(hostIdRef && identity);
  const identityUser = nonEmpty(identity?.username);
  const resolvedUsername =
    hostUser ||
    (explicitIdentitySelected ? identityUser : undefined) ||
    username ||
    identityUser ||
    "root";
  if (!hostUser && identity && ((explicitIdentitySelected && identityUser) || (!username && identityUser))) {
    inheritedFrom.username = identity.label;
  }

  const resolvedPassword = nonEmpty(host.password) ?? nonEmpty(identity?.password);
  const identityKeyId = nonEmpty(identity?.keyId);
  const candidateKeyId =
    hostKeyRef ||
    (explicitIdentitySelected ? identityKeyId : undefined) ||
    keyId ||
    identityKeyId;
  const rawKey = candidateKeyId ? keysById.get(candidateKeyId) : undefined;
  const key = rawKey && !rawKey.deleted && rawKey.vaultId === host.vaultId ? rawKey : undefined;
  if (
    !hostKeyRef &&
    identity &&
    key &&
    ((explicitIdentitySelected && identityKeyId === key.id) || (!keyId && identityKeyId === key.id))
  ) {
    inheritedFrom.keyId = identity.label;
  }

  return {
    host,
    username: resolvedUsername,
    password: resolvedPassword,
    privateKeyPem: key?.privateKeyPem,
    passphrase: key?.passphrase,
    certificate: key?.certificate,
    identityId: effectiveIdentityId,
    keyId: key?.id,
    jumpHostId,
    proxy,
    themeId: themeId || globalDefaultThemeId,
    startupSnippetId,
    envVars,
    inheritedFrom,
  };
}
