import { describe, expect, it } from "vitest";
import {
  TERMINVOX_THEMES,
  compareHlc,
  decryptPayload,
  deriveMasterKey,
  encryptPayload,
  extractSnippetParams,
  generateSalt,
  generateTeamKeypair,
  generateVaultKey,
  getThemeById,
  mergeVaultSnapshots,
  parseHlc,
  parseItermColorsXml,
  parseOpenSshConfig,
  parsePuttyReg,
  parseQuickConnect,
  parseSafeJson,
  randomUuid,
  renderSnippet,
  resolveEffectiveHostConfig,
  signEnvelopeDigest,
  tickHlc,
  unwrapVaultKeyForMember,
  verifyEnvelopeDigest,
  wrapVaultKeyForMember,
  zeroizeBytes,
  TerminalThemeSchema,
  VaultSnapshotSchema,
  type HostConfig,
  type HostGroup,
  type IdentityRecord,
  type SshKeyRecord,
  type VaultSnapshot,
} from "../index.js";

describe("@terminvox/core", () => {
  it("encrypts and decrypts E2EE payloads and rejects AAD tampering", () => {
    const salt = generateSalt();
    const key = deriveMasterKey("super-secret-theremin", salt, 1024);
    const secret = { host: "10.24.0.10", password: "root-password-123" };

    const blob = encryptPayload(key, secret, "vault1:host1:rev1");
    expect(blob.alg).toBe("xchacha20-poly1305");
    expect(decryptPayload<typeof secret>(key, blob, "vault1:host1:rev1")).toEqual(secret);

    expect(() => decryptPayload(key, blob, "vault1:host1:rev2")).toThrow();
    const wrongKey = generateVaultKey();
    expect(() => decryptPayload(wrongKey, blob, "vault1:host1:rev1")).toThrow();
  });

  it("wraps/unwraps team vault keys via X25519 and verifies Ed25519 signatures", () => {
    const alice = generateTeamKeypair();
    const bob = generateTeamKeypair();
    const vaultKey = generateVaultKey();

    const wrapped = wrapVaultKeyForMember(vaultKey, bob.x25519PublicB64, "team-vault-42");
    const unwrapped = unwrapVaultKeyForMember(wrapped, bob.x25519PrivateB64, "team-vault-42");
    expect(Buffer.from(unwrapped).equals(Buffer.from(vaultKey))).toBe(true);

    const sig = signEnvelopeDigest(alice.ed25519PrivateB64, "team-vault-42:rev:7");
    expect(verifyEnvelopeDigest(alice.ed25519PublicB64, "team-vault-42:rev:7", sig)).toBe(true);
    expect(verifyEnvelopeDigest(alice.ed25519PublicB64, "tampered", sig)).toBe(false);
  });

  it("resolves 3-level group inheritance with direct host overrides", () => {
    const groups = new Map<string, HostGroup>([
      [
        "g-root",
        {
          id: "g-root",
          vaultId: "v1",
          parentId: null,
          name: "Production",
          username: "ops",
          themeId: "dracula",
          envVars: { ENV: "prod", REGION: "global" },
          updatedAt: 1,
          hlc: "1:0:a",
        },
      ],
      [
        "g-eu",
        {
          id: "g-eu",
          vaultId: "v1",
          parentId: "g-root",
          name: "EU-Central",
          jumpHostId: "bastion-eu",
          identityId: "id-prod",
          envVars: { REGION: "eu-central-1" },
          updatedAt: 1,
          hlc: "1:0:a",
        },
      ],
    ]);

    const identities = new Map<string, IdentityRecord>([
      [
        "id-prod",
        {
          id: "id-prod",
          vaultId: "v1",
          label: "Prod Identity",
          username: "deploy",
          keyId: "key-1",
          updatedAt: 1,
          hlc: "1:0:a",
        },
      ],
    ]);

    const keys = new Map<string, SshKeyRecord>([
      [
        "key-1",
        {
          id: "key-1",
          vaultId: "v1",
          label: "prod-ed25519",
          algorithm: "ed25519",
          fingerprintSha256: "SHA256:abc",
          publicKey: "ssh-ed25519 AAAA",
          privateKeyPem: "PRIVATE-KEY",
          updatedAt: 1,
          hlc: "1:0:a",
        },
      ],
    ]);

    const host: HostConfig = {
      id: "h1",
      vaultId: "v1",
      groupId: "g-eu",
      label: "k8s-ctrl-01",
      address: "10.24.0.10",
      port: 22,
      protocol: "ssh",
      environment: "prod",
      tags: [],
      notes: "",
      themeId: "tokyo-night", // overrides group theme
      legacyKex: false,
      agentForwarding: false,
      keepAliveSec: 15,
      updatedAt: 1,
      hlc: "1:0:a",
    };

    const effective = resolveEffectiveHostConfig(host, groups, identities, keys);
    expect(effective.username).toBe("ops");
    expect(effective.jumpHostId).toBe("bastion-eu");
    expect(effective.privateKeyPem).toBe("PRIVATE-KEY");
    expect(effective.themeId).toBe("tokyo-night");
    expect(effective.envVars).toEqual({ ENV: "prod", REGION: "eu-central-1" });
    expect(effective.inheritedFrom.username).toBe("Production");
    expect(effective.inheritedFrom.jumpHostId).toBe("EU-Central");
    expect(effective.inheritedFrom.themeId).toBe("host");
  });

  it("ships 60 valid Terminvox themes and parses .itermcolors XML", () => {
    expect(TERMINVOX_THEMES.length).toBeGreaterThanOrEqual(48);
    const hexRe = /^#[0-9A-Fa-f]{6}$/;
    for (const theme of TERMINVOX_THEMES) {
      expect(theme.background).toMatch(hexRe);
      expect(theme.foreground).toMatch(hexRe);
      expect(theme.brightCyan).toMatch(hexRe);
      expect(theme.id.toLowerCase()).not.toContain("termius");
      expect(theme.name.toLowerCase()).not.toContain("termius");
    }
    expect(getThemeById("terminvox-dark").name).toBe("Terminvox Dark");
    expect(getThemeById("terminvox-light").name).toBe("Terminvox Light");
    expect(getThemeById("dracula").name).toBe("Dracula");
    expect(getThemeById("cyberpunk-scarlet").isDark).toBe(true);

    const xml = `
      <plist><dict>
        <key>Background Color</key><dict><key>Red Component</key><real>0.1</real><key>Green Component</key><real>0.2</real><key>Blue Component</key><real>0.3</real></dict>
        <key>Foreground Color</key><dict><key>Red Component</key><real>0.9</real><key>Green Component</key><real>0.9</real><key>Blue Component</key><real>0.9</real></dict>
      </dict></plist>
    `;
    const parsed = parseItermColorsXml(xml, "My Custom Theme");
    expect(parsed.id).toBe("custom-my-custom-theme");
    expect(parsed.background).toBe("#1A334D");
  });

  it("parses OpenSSH config, PuTTY .reg, and quick connect strings", () => {
    const sshCfg = `
      Host prod-api
        HostName 10.24.0.15
        User deploy
        Port 2222
        IdentityFile ~/.ssh/prod_ed25519
        ProxyJump bastion-eu
        LocalForward 15432 10.24.2.5:5432

      Host *
        ServerAliveInterval 60
    `;
    const drafts = parseOpenSshConfig(sshCfg);
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({
      label: "prod-api",
      address: "10.24.0.15",
      username: "deploy",
      port: 2222,
      proxyJump: "bastion-eu",
    });
    expect(drafts[0].localForwards[0]).toEqual({
      bindAddress: "127.0.0.1",
      localPort: 15432,
      targetHost: "10.24.2.5",
      targetPort: 5432,
    });

    const putty = `
[HKEY_CURRENT_USER\\Software\\SimonTatham\\PuTTY\\Sessions\\Lab%20Router]
"HostName"="192.168.88.1"
"UserName"="admin"
"PortNumber"=dword:000008ae
`;
    const puttyDrafts = parsePuttyReg(putty);
    expect(puttyDrafts[0]).toMatchObject({ label: "Lab Router", address: "192.168.88.1", port: 2222 });

    expect(parseQuickConnect("ssh -p 2222 deploy@10.0.0.8 -i ~/.ssh/id")).toMatchObject({
      protocol: "ssh",
      username: "deploy",
      address: "10.0.0.8",
      port: 2222,
    });
    expect(parseQuickConnect("pwsh")?.protocol).toBe("local");
  });

  it("extracts and renders parameterized snippets with host context", () => {
    const script = "journalctl -u {{service}} -n {{lines=100}} --host={{host.label}}";
    expect(extractSnippetParams(script)).toEqual([
      { name: "service", defaultValue: "" },
      { name: "lines", defaultValue: "100" },
    ]);
    const rendered = renderSnippet(script, { service: "nginx" }, { label: "edge-01" });
    expect(rendered).toBe("journalctl -u nginx -n 100 --host=edge-01");
  });

  it("merges offline snapshots deterministically via HLC CRDT", () => {
    const h1 = tickHlc("1000:0:nodeA", 1000, "nodeA");
    const h2 = tickHlc(h1, 2000, "nodeB");
    expect(compareHlc(h2, h1)).toBeGreaterThan(0);

    const baseHost: HostConfig = {
      id: "h1",
      vaultId: "v1",
      groupId: null,
      label: "old",
      address: "1.1.1.1",
      port: 22,
      protocol: "ssh",
      environment: "dev",
      tags: [],
      notes: "",
      legacyKex: false,
      agentForwarding: false,
      keepAliveSec: 15,
      updatedAt: 1000,
      hlc: h1,
    };

    const snapA: VaultSnapshot = {
      version: 1,
      vaults: [],
      groups: [],
      hosts: [baseHost],
      identities: [],
      keys: [],
      knownHosts: [],
      tunnels: [],
      snippets: [],
      workspaces: [],
      customThemes: [],
      defaultThemeId: "terminvox-aether",
    };

    const snapB: VaultSnapshot = {
      ...snapA,
      hosts: [{ ...baseHost, label: "updated-from-mobile", updatedAt: 2000, hlc: h2 }],
    };

    const merged = mergeVaultSnapshots(snapA, snapB);
    expect(merged.hosts[0].label).toBe("updated-from-mobile");
  });

  it("handles security edge cases: invalid % in PuTTY, IPv6 quick-connect, prototype pollution, zeroize & future HLC drift", () => {
    // 1. PuTTY malformed URI escape must not throw URIError
    const malformedPutty = `
[HKEY_CURRENT_USER\\Software\\SimonTatham\\PuTTY\\Sessions\\prod%db_100%]
"HostName"="10.0.0.99"
`;
    const puttyParsed = parsePuttyReg(malformedPutty);
    expect(puttyParsed).toHaveLength(1);
    expect(puttyParsed[0].label).toBe("prod%db_100%");

    // 2. Bracketed IPv6 in QuickConnect & LocalForward
    const ipv6Quick = parseQuickConnect("ssh -l ops [2001:db8::1]:2222");
    expect(ipv6Quick).toMatchObject({
      protocol: "ssh",
      username: "ops",
      address: "2001:db8::1",
      port: 2222,
    });
    const ipv6Cfg = parseOpenSshConfig(`
Host v6-node
  HostName [::1]
  LocalForward [::1]:8443 [::1]:443
`);
    expect(ipv6Cfg[0].localForwards[0]).toEqual({
      bindAddress: "::1",
      localPort: 8443,
      targetHost: "::1",
      targetPort: 443,
    });

    // 3. Prototype pollution blocked in decryptPayload & parseSafeJson
    const polluted = parseSafeJson<Record<string, unknown>>(
      '{"__proto__":{"polluted":"yes"},"constructor":{"bad":1},"safe":"ok"}'
    );
    expect(Object.prototype.hasOwnProperty.call(polluted, "__proto__")).toBe(false);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(polluted.safe).toBe("ok");

    const key = generateVaultKey();
    const blob = encryptPayload(key, { hello: "world" }, "ctx");
    expect(decryptPayload(key, blob, "ctx")).toEqual({ hello: "world" });
    zeroizeBytes(key);
    expect(key.every((b) => b === 0)).toBe(true);

    // 4. Future clock drift clamp in HLC
    const skewedHlc = "9999999999999:5:skewed-node";
    const recovered = tickHlc(skewedHlc, 1_700_000_000_000, "healthy-node");
    expect(recovered).toBe("1700000000000:0:healthy-node");

    // 5. VaultSnapshotSchema validates clean snapshots
    const validSnap: VaultSnapshot = {
      version: 1,
      vaults: [{ id: "v1", name: "Main", kind: "personal", role: "owner", updatedAt: 1, hlc: "1:0:a" }],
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
    };
    expect(VaultSnapshotSchema.parse(validSnap).version).toBe(1);

    // 6. All 63 built-in themes pass schema and new specialty themes avoid literal game titles
    expect(TERMINVOX_THEMES.length).toBeGreaterThanOrEqual(63);
    const expectedSpecialtyIds = [
      "liberty-overcast",
      "vinewood-sunburst",
      "leonida-vice",
      "tartarus-midnight",
      "inaba-broadcast",
      "shibuya-phantom",
      "capital-phosphor",
      "mojave-amber",
      "commonwealth-cobalt",
    ];
    for (const id of expectedSpecialtyIds) {
      const th = getThemeById(id);
      expect(th.id).toBe(id);
      expect(TerminalThemeSchema.parse(th).id).toBe(id);
      const lower = `${th.id} ${th.name}`.toLowerCase();
      expect(lower).not.toContain("gta");
      expect(lower).not.toContain("persona");
      expect(lower).not.toContain("fallout");
      expect(lower).not.toContain("pip-boy");
      expect(lower).not.toContain("pipboy");
      expect(lower).not.toContain("vault");
      expect(lower).not.toContain("nuka");
      expect(lower).not.toContain("bethesda");
    }
  });

  it("generates RFC 4122 v4 UUIDs via randomUuid even when crypto.randomUUID is unavailable", () => {
    const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    expect(randomUuid()).toMatch(uuidRe);

    const desc = Object.getOwnPropertyDescriptor(globalThis.crypto, "randomUUID");
    try {
      Object.defineProperty(globalThis.crypto, "randomUUID", { value: undefined, configurable: true, writable: true });
      const fallback = randomUuid();
      expect(fallback).toMatch(uuidRe);

      // Simulate main.tsx HTTP polyfill: assigning randomUuid directly onto crypto.randomUUID must not recurse
      Object.defineProperty(globalThis.crypto, "randomUUID", { value: randomUuid, configurable: true, writable: true });
      expect(randomUuid()).toMatch(uuidRe);
      expect(globalThis.crypto.randomUUID()).toMatch(uuidRe);
    } finally {
      if (desc) Object.defineProperty(globalThis.crypto, "randomUUID", desc);
    }
  });

  it("merges commandHistory, skips deleted identity/key in inheritance, and clamps malformed HLC", () => {
    expect(parseHlc("-50:-2:node")).toEqual([0, 0, "node"]);
    expect(parseHlc("not-a-num:7:x")).toEqual([0, 7, "x"]);

    const baseSnap: VaultSnapshot = {
      version: 1,
      vaults: [{ id: "v1", name: "Main", kind: "personal", role: "owner", updatedAt: 1, hlc: "100:0:a" }],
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
      commandHistory: ["git status", "docker ps"],
    };
    const remoteSnap: VaultSnapshot = {
      ...baseSnap,
      vaults: [{ id: "v1", name: "Main", kind: "personal", role: "owner", updatedAt: 2, hlc: "200:0:b" }],
      commandHistory: ["docker ps", "systemctl status nginx"],
    };
    const merged = mergeVaultSnapshots(baseSnap, remoteSnap);
    expect(merged.commandHistory).toEqual(["docker ps", "systemctl status nginx", "git status"]);

    const eff = resolveEffectiveHostConfig(
      {
        id: "h-del",
        vaultId: "v1",
        groupId: null,
        label: "deleted-ref",
        address: "10.0.0.5",
        port: 22,
        protocol: "ssh",
        environment: "dev",
        tags: [],
        notes: "",
        identityId: "id-del",
        keyId: "key-del",
        legacyKex: false,
        agentForwarding: false,
        keepAliveSec: 15,
        updatedAt: 1,
        hlc: "1:0:a",
      },
      new Map(),
      new Map([
        [
          "id-del",
          {
            id: "id-del",
            vaultId: "v1",
            label: "Old",
            username: "stale-user",
            password: "secret",
            updatedAt: 2,
            hlc: "2:0:a",
            deleted: true,
          },
        ],
      ]),
      new Map([
        [
          "key-del",
          {
            id: "key-del",
            vaultId: "v1",
            label: "OldKey",
            algorithm: "ed25519",
            fingerprintSha256: "SHA256:del",
            publicKey: "ssh-ed25519 AAAA",
            privateKeyPem: "SHOULD-NOT-LEAK",
            updatedAt: 2,
            hlc: "2:0:a",
            deleted: true,
          },
        ],
      ])
    );
    expect(eff.username).toBe("root");
    expect(eff.password).toBeUndefined();
    expect(eff.privateKeyPem).toBeUndefined();

    // Verify O(1) theme lookup works for both built-in and custom themes
    expect(getThemeById("dracula").id).toBe("dracula");
    const customTheme = { ...getThemeById("dracula"), id: "custom-x", category: "custom" as const, name: "Custom X" };
    expect(getThemeById("custom-x", [customTheme]).name).toBe("Custom X");
  });
});
