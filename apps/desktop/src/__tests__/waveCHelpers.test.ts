import { describe, expect, it } from "vitest";
import {
  encryptPayload,
  generateTeamKeypair,
  generateVaultKey,
  signEnvelopeDigest,
  unwrapVaultKeyForMember,
  wrapVaultKeyForMember,
  buildTeamEnvelopeDigest,
  type HostConfig,
} from "@terminvox/core";
import type { TeamVaultSummary } from "@terminvox/transport";
import {
  createEmptyTeamContent,
  generateTeamVaultId,
  openTeamVaultPayload,
  prepareMemberRemovalRotation,
  sealTeamVaultPayload,
} from "../components/keychain/teamVaultCrypto";

describe("Wave C teamVaultCrypto helpers", () => {
  const sampleHost: HostConfig = {
    id: "thost_12345678",
    vaultId: "team_0123456789abcdef",
    groupId: null,
    label: "prod-web-1",
    address: "198.51.100.10",
    port: 22,
    username: "deploy",
    protocol: "ssh",
    environment: "prod",
    tags: ["web"],
    notes: "Shared node",
    legacyKex: false,
    agentForwarding: false,
    keepAliveSec: 15,
    updatedAt: 1000,
    hlc: "1000:0:desktop",
  };

  it("seals, opens, and rejects tampered ciphertext, signatures, or unknown senders", () => {
    const vaultId = generateTeamVaultId();
    expect(vaultId).toMatch(/^team_[a-f0-9]{16}$/);

    const alice = generateTeamKeypair();
    const bob = generateTeamKeypair();
    const eve = generateTeamKeypair();
    const teamKey = generateVaultKey();

    const content = {
      ...createEmptyTeamContent(1000),
      hosts: [{ ...sampleHost, vaultId }],
    };
    const env = sealTeamVaultPayload({
      vaultId,
      keyVersion: 1,
      teamKey,
      content,
      senderKeypair: alice,
      hlc: "1000:0:alice",
      revision: 1,
    });

    const summaryForBob: TeamVaultSummary = {
      id: vaultId,
      name: "Infra",
      createdByUserId: "u_alice",
      keyVersion: 1,
      revision: 1,
      myRole: "editor",
      myWrappedKey: wrapVaultKeyForMember(teamKey, bob.x25519PublicB64, vaultId),
      members: [
        {
          userId: "u_alice",
          email: "alice@example.com",
          displayName: "Alice",
          role: "owner",
          x25519PublicB64: alice.x25519PublicB64,
          ed25519PublicB64: alice.ed25519PublicB64,
          addedAt: 1000,
          addedByUserId: "u_alice",
        },
        {
          userId: "u_bob",
          email: "bob@example.com",
          displayName: "Bob",
          role: "editor",
          x25519PublicB64: bob.x25519PublicB64,
          ed25519PublicB64: bob.ed25519PublicB64,
          addedAt: 1000,
          addedByUserId: "u_alice",
        },
      ],
      latestEnvelope: env,
      createdAt: 1000,
      updatedAt: 1000,
    };

    const opened = openTeamVaultPayload({ vault: summaryForBob, myKeypair: bob });
    expect(opened.verifiedSenderEmail).toBe("alice@example.com");
    expect(opened.content.hosts[0]?.label).toBe("prod-web-1");

    // Tampered signature rejected
    expect(() =>
      openTeamVaultPayload({
        vault: {
          ...summaryForBob,
          latestEnvelope: { ...env, signatureB64: signEnvelopeDigest(bob.ed25519PrivateB64, "wrong-digest") },
        },
        myKeypair: bob,
      })
    ).toThrow(/подпись Ed25519/);

    // Unknown sender rejected
    const eveDigest = buildTeamEnvelopeDigest(vaultId, 1, env.hlc, env.blob);
    expect(() =>
      openTeamVaultPayload({
        vault: {
          ...summaryForBob,
          latestEnvelope: {
            ...env,
            senderPubB64: eve.ed25519PublicB64,
            signatureB64: signEnvelopeDigest(eve.ed25519PrivateB64, eveDigest),
          },
        },
        myKeypair: bob,
      })
    ).toThrow(/Отправитель конверта/);

    // Tampered blob signed by Alice still fails AEAD / signature check
    const swappedBlob = encryptPayload(teamKey, createEmptyTeamContent(2000), `team-vault:${vaultId}:kv1`);
    expect(() =>
      openTeamVaultPayload({
        vault: { ...summaryForBob, latestEnvelope: { ...env, blob: swappedBlob } },
        myKeypair: bob,
      })
    ).toThrow(/подпись Ed25519/);
  });

  it("rotates the team vault key on member removal so the removed member cannot decrypt kv2", () => {
    const vaultId = generateTeamVaultId();
    const alice = generateTeamKeypair();
    const bob = generateTeamKeypair();
    const charlie = generateTeamKeypair();
    const oldKey = generateVaultKey();
    const content = { ...createEmptyTeamContent(1000), hosts: [{ ...sampleHost, vaultId }] };
    const envV1 = sealTeamVaultPayload({
      vaultId,
      keyVersion: 1,
      teamKey: oldKey,
      content,
      senderKeypair: alice,
      hlc: "1000:0:alice",
      revision: 1,
    });

    const vaultV1: TeamVaultSummary = {
      id: vaultId,
      name: "Ops",
      createdByUserId: "u_alice",
      keyVersion: 1,
      revision: 1,
      myRole: "owner",
      myWrappedKey: wrapVaultKeyForMember(oldKey, alice.x25519PublicB64, vaultId),
      members: [
        {
          userId: "u_alice",
          email: "alice@example.com",
          displayName: "Alice",
          role: "owner",
          x25519PublicB64: alice.x25519PublicB64,
          ed25519PublicB64: alice.ed25519PublicB64,
          addedAt: 1000,
          addedByUserId: "u_alice",
        },
        {
          userId: "u_bob",
          email: "bob@example.com",
          displayName: "Bob",
          role: "editor",
          x25519PublicB64: bob.x25519PublicB64,
          ed25519PublicB64: bob.ed25519PublicB64,
          addedAt: 1000,
          addedByUserId: "u_alice",
        },
        {
          userId: "u_charlie",
          email: "charlie@example.com",
          displayName: "Charlie",
          role: "connect-only",
          x25519PublicB64: charlie.x25519PublicB64,
          ed25519PublicB64: charlie.ed25519PublicB64,
          addedAt: 1000,
          addedByUserId: "u_alice",
        },
      ],
      latestEnvelope: envV1,
      createdAt: 1000,
      updatedAt: 1000,
    };

    const rotation = prepareMemberRemovalRotation({
      vault: vaultV1,
      targetUserId: "u_bob",
      currentContent: content,
      myKeypair: alice,
      hlc: "2000:0:alice",
    });

    expect(rotation.keyVersion).toBe(2);
    expect(rotation.wrappedKeysByUserId.u_bob).toBeUndefined();
    expect(rotation.wrappedKeysByUserId.u_alice).toBeDefined();
    expect(rotation.wrappedKeysByUserId.u_charlie).toBeDefined();

    // Old key fails to unwrap or decrypt v2
    const charlieNextKey = unwrapVaultKeyForMember(
      rotation.wrappedKeysByUserId.u_charlie,
      charlie.x25519PrivateB64,
      vaultId
    );
    expect(Buffer.from(charlieNextKey).equals(Buffer.from(oldKey))).toBe(false);

    const vaultV2ForCharlie: TeamVaultSummary = {
      ...vaultV1,
      keyVersion: 2,
      revision: 2,
      myRole: "connect-only",
      myWrappedKey: rotation.wrappedKeysByUserId.u_charlie,
      members: vaultV1.members.filter((m) => m.userId !== "u_bob"),
      latestEnvelope: rotation.envelope,
    };
    const reopened = openTeamVaultPayload({ vault: vaultV2ForCharlie, myKeypair: charlie });
    expect(reopened.content.hosts[0]?.label).toBe("prod-web-1");
    expect(reopened.verifiedSenderEmail).toBe("alice@example.com");

    // Attempting to decrypt v2 with Bob's old wrapped key fails
    expect(() =>
      openTeamVaultPayload({
        vault: {
          ...vaultV2ForCharlie,
          myWrappedKey: wrapVaultKeyForMember(oldKey, bob.x25519PublicB64, vaultId),
        },
        myKeypair: bob,
      })
    ).toThrow();
  });
});
