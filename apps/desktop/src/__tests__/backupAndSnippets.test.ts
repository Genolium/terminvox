import { describe, expect, it } from "vitest";
import {
  VaultSnapshotSchema,
  decryptPayload,
  deriveMasterKeyAsync,
  encryptPayload,
  extractSnippetParams,
  generateSalt,
  parseQuickConnect,
  renderSnippet,
  toBase64,
  fromBase64,
  zeroizeBytes,
} from "@terminvox/core";

describe("Encrypted backup restore, parameterized snippets, and quick-connect URLs", () => {
  it("decrypts cross-device .tvx.json encrypted backup with embedded salt via async Argon2id", async () => {
    const remoteSalt = generateSalt();
    const password = "CrossDevice!Backup#2026";
    const remoteKey = await deriveMasterKeyAsync(password, remoteSalt, 16384);

    const payload = {
      version: 1 as const,
      vaults: [{ id: "vault_personal", name: "Personal", kind: "personal" as const, updatedAt: 1, hlc: "1:0:r" }],
      groups: [],
      hosts: [
        {
          id: "h_restored",
          vaultId: "vault_personal",
          groupId: null,
          label: "Prod DB",
          address: "10.90.1.5",
          port: 2222,
          protocol: "ssh" as const,
          environment: "prod" as const,
          tags: ["db"],
          notes: "",
          legacyKex: false,
          agentForwarding: false,
          keepAliveSec: 15,
          updatedAt: 1,
          hlc: "1:0:r",
        },
      ],
      identities: [],
      keys: [],
      snippets: [],
      tunnels: [],
      knownHosts: [],
      workspaces: [],
      customThemes: [],
      defaultThemeId: "terminvox-aether",
      commandHistory: ["pg_isready"],
    };

    const aad = "terminvox-backup-v2";
    const blob = encryptPayload(remoteKey, payload, aad);
    const exportedJson = JSON.stringify({
      format: "terminvox-encrypted-backup-v2",
      saltB64: toBase64(remoteSalt),
      aad,
      blob,
    });
    zeroizeBytes(remoteKey);

    const parsed = JSON.parse(exportedJson) as {
      format: string;
      saltB64: string;
      aad: string;
      blob: typeof blob;
    };
    const restoreKey = await deriveMasterKeyAsync(password, fromBase64(parsed.saltB64), 16384);
    try {
      const restored = VaultSnapshotSchema.parse(decryptPayload(restoreKey, parsed.blob, parsed.aad));
      expect(restored.hosts[0]?.label).toBe("Prod DB");
      expect(restored.hosts[0]?.port).toBe(2222);
      expect(restored.commandHistory).toEqual(["pg_isready"]);

      const wrongKey = await deriveMasterKeyAsync("wrong-password", fromBase64(parsed.saltB64), 16384);
      try {
        expect(() => decryptPayload(wrongKey, parsed.blob, parsed.aad)).toThrow();
      } finally {
        zeroizeBytes(wrongKey);
      }
    } finally {
      zeroizeBytes(restoreKey);
    }
  });

  it("renders {{host.*}} placeholders cleanly with inherited user and falls back gracefully", () => {
    const tpl = "ssh -p {{port=22}} {{host.user}}@{{host.ip}} # {{host.label}} ({{host.port}})";
    expect(extractSnippetParams(tpl)).toEqual([{ name: "port", defaultValue: "22" }]);

    const rendered = renderSnippet(
      tpl,
      { port: "2222" },
      { label: "edge-ru", address: "203.0.113.10", port: 2222, effectiveUsername: "deploy" }
    );
    expect(rendered).toBe("ssh -p 2222 deploy@203.0.113.10 # edge-ru (2222)");

    const noHost = renderSnippet("echo {{host.label}} {{msg=hi}}", {}, undefined);
    expect(noHost).toBe("echo  hi");
  });

  it("parses ssh:// URLs cleanly with user, IPv4, IPv6, and port", () => {
    expect(parseQuickConnect("ssh://deploy@10.0.0.1:2222")).toMatchObject({
      protocol: "ssh",
      username: "deploy",
      address: "10.0.0.1",
      port: 2222,
    });
    expect(parseQuickConnect("ssh://ops@[2001:db8::1]:2222")).toMatchObject({
      protocol: "ssh",
      username: "ops",
      address: "2001:db8::1",
      port: 2222,
    });
  });
});
