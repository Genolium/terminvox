import {
  buildTeamEnvelopeDigest,
  decryptPayload,
  encryptPayload,
  generateVaultKey,
  randomUuid,
  signEnvelopeDigest,
  TeamVaultContentSchema,
  unwrapVaultKeyForMember,
  verifyEnvelopeDigest,
  wrapVaultKeyForMember,
  zeroizeBytes,
  type SyncEnvelope,
  type TeamKeypair,
  type TeamVaultContent,
  type WrappedTeamVaultKey,
} from "@terminvox/core";
import type { TeamVaultSummary } from "@terminvox/transport";

export function generateTeamVaultId(): string {
  return `team_${randomUuid().replace(/-/g, "").slice(0, 16)}`;
}

export function createEmptyTeamContent(now = Date.now()): TeamVaultContent {
  return {
    version: 1,
    hosts: [],
    groups: [],
    snippets: [],
    tunnels: [],
    updatedAt: now,
  };
}

export function sealTeamVaultPayload(params: {
  vaultId: string;
  keyVersion: number;
  teamKey: Uint8Array;
  content: TeamVaultContent;
  senderKeypair: TeamKeypair;
  hlc: string;
  revision?: number;
}): SyncEnvelope {
  const { vaultId, keyVersion, teamKey, content, senderKeypair, hlc, revision = 0 } = params;
  const aad = `team-vault:${vaultId}:kv${keyVersion}`;
  const blob = encryptPayload(teamKey, content, aad);
  const digest = buildTeamEnvelopeDigest(vaultId, keyVersion, hlc, blob);
  const signatureB64 = signEnvelopeDigest(senderKeypair.ed25519PrivateB64, digest);
  return {
    vaultId,
    recordId: `kv${keyVersion}`,
    revision,
    hlc,
    senderPubB64: senderKeypair.ed25519PublicB64,
    signatureB64,
    blob,
  };
}

export function openTeamVaultPayload(params: {
  vault: TeamVaultSummary;
  myKeypair: TeamKeypair;
}): { content: TeamVaultContent; teamKey: Uint8Array; verifiedSenderEmail: string } {
  const { vault, myKeypair } = params;
  const teamKey = unwrapVaultKeyForMember(vault.myWrappedKey, myKeypair.x25519PrivateB64, vault.id);
  try {
    if (!vault.latestEnvelope) {
      return { content: createEmptyTeamContent(vault.updatedAt), teamKey, verifiedSenderEmail: "" };
    }
    const env = vault.latestEnvelope;
    if (!env.senderPubB64 || !env.signatureB64) {
      throw new Error("Отсутствует цифровая подпись Ed25519 командного сейфа");
    }
    const signer = vault.members.find((m) => m.ed25519PublicB64 === env.senderPubB64);
    if (!signer) {
      throw new Error("Отправитель конверта не найден среди текущих участников сейфа");
    }
    const digest = buildTeamEnvelopeDigest(vault.id, vault.keyVersion, env.hlc, env.blob);
    if (!verifyEnvelopeDigest(signer.ed25519PublicB64, digest, env.signatureB64)) {
      throw new Error(`Нарушена подпись Ed25519 от ${signer.email}`);
    }
    const aad = `team-vault:${vault.id}:kv${vault.keyVersion}`;
    const content = decryptPayload(teamKey, env.blob, aad, TeamVaultContentSchema);
    return { content, teamKey, verifiedSenderEmail: signer.email };
  } catch (err) {
    zeroizeBytes(teamKey);
    throw err;
  }
}

export function prepareMemberRemovalRotation(params: {
  vault: TeamVaultSummary;
  targetUserId: string;
  currentContent: TeamVaultContent;
  myKeypair: TeamKeypair;
  hlc: string;
}): {
  keyVersion: number;
  wrappedKeysByUserId: Record<string, WrappedTeamVaultKey>;
  envelope: SyncEnvelope;
} {
  const { vault, targetUserId, currentContent, myKeypair, hlc } = params;
  const nextKeyVersion = vault.keyVersion + 1;
  const nextKey = generateVaultKey();
  try {
    const wrappedKeysByUserId: Record<string, WrappedTeamVaultKey> = {};
    for (const member of vault.members) {
      if (member.userId === targetUserId) continue;
      wrappedKeysByUserId[member.userId] = wrapVaultKeyForMember(nextKey, member.x25519PublicB64, vault.id);
    }
    const envelope = sealTeamVaultPayload({
      vaultId: vault.id,
      keyVersion: nextKeyVersion,
      teamKey: nextKey,
      content: { ...currentContent, updatedAt: Date.now() },
      senderKeypair: myKeypair,
      hlc,
      revision: vault.revision + 1,
    });
    return { keyVersion: nextKeyVersion, wrappedKeysByUserId, envelope };
  } finally {
    zeroizeBytes(nextKey);
  }
}
