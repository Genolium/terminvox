import { describe, expect, it } from "vitest";
import {
  HostConfigSchema,
  IdentityRecordSchema,
  PortForwardRuleSchema,
  WorkspacePresetSchema,
  TERMINVOX_THEMES,
  TerminalSyntaxHighlighter,
  STARTER_SNIPPET_PACKS,
  buildStarterSnippets,
  buildImportedEntities,
  buildTeamEnvelopeDigest,
  clampRemoteHlc,
  compactVaultSnapshot,
  compareHlc,
  compareSemver,
  computeOpenSshPubKeyFingerprint,
  computeTeamKeyFingerprint,
  decryptPayload,
  deriveMasterKey,
  deriveMasterKeyAsync,
  detectPrivateKeyAlgorithm,
  encryptPayload,
  exportHostsToOpenSshConfig,
  extractSnippetParams,
  generateSalt,
  generateTeamKeypair,
  generateVaultKey,
  getThemeById,
  highlightTerminalLine,
  isNewerVersion,
  mergeVaultSnapshots,
  parseHlc,
  parseItermColorsXml,
  parseOpenSshConfig,
  parsePuttyReg,
  parseQuickConnect,
  parseSafeJson,
  parseSemver,
  pickPlatformReleaseAsset,
  pruneTombstones,
  randomUuid,
  renderSnippet,
  renderSnippetPartial,
  resolveEffectiveHostConfig,
  signEnvelopeDigest,
  tickHlc,
  toBase64,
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

  it("highlights prompts, ls listings, logs and metrics using only 16-color ANSI codes while preserving plain text", () => {
    const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");

    const samples = [
      "Last login: Thu Dec  3 00:25:52 2026 from 5.42.220.14",
      "root@vultr:~#",
      "deploy@edge-01:/var/log$ journalctl -u nginx --since -10m | grep ERROR",
      "root@vultr:/# ls -la",
      "total 32",
      "drwx------  2 root root  4096 Dec  2 19:07 .ssh",
      "-rw-r--r--  1 root root   607 Nov  8 20:20 .bashrc",
      "-rwxr-xr-x  1 ops  ops   2048 Dec  3 09:00 deploy.sh",
      "lrwxrwxrwx  1 root root    11 Dec  1 10:00 current -> /opt/app",
      "bin  boot  dev  etc  home  initrd.img  lib  vmlinuz.old",
      '2026-12-03T11:01:27Z ERROR "upstream": timeout connecting to https://terminvox.learnkit.ru/ws at 10.0.0.5:47821 RTT=12ms',
      "Service nginx ACTIVE OK · 99.9% uptime · SHA256:abcdef1234567890",
    ];

    for (const line of samples) {
      const colored = highlightTerminalLine(line);
      // Must preserve exact visible characters and whitespace
      expect(stripAnsi(colored)).toBe(line);
      // Must add 16-color SGR codes without hardcoded 256/24-bit color sequences
      expect(colored).toContain("\x1b[");
      expect(colored).not.toMatch(/\x1b\[(?:38|48);(?:5|2);/);
    }

    // Specific semantic expectations
    expect(highlightTerminalLine("root@vultr:/# ls -la")).toContain("\x1b[1;91mroot\x1b[");
    expect(highlightTerminalLine("root@vultr:/# ls -la")).toContain("\x1b[1;92mls\x1b[");
    expect(highlightTerminalLine("root@vultr:/# ls -la")).toContain("\x1b[1;93m-la\x1b[");
    expect(highlightTerminalLine("bin  etc  .bashrc")).toContain("\x1b[1;94mbin\x1b[");
    expect(highlightTerminalLine("bin  etc  .bashrc")).toContain("\x1b[96m.bashrc\x1b[");
  });

  it("safely handles alt-screen, remote colors, split escapes, and single-char interactive echo", () => {
    const hl = new TerminalSyntaxHighlighter({ enabled: true });

    // 1. Respects remote ANSI colors and resumes highlighting after reset
    const remoteColored = "\x1b[32mERROR\x1b[0m\nERROR on /var/log";
    const out1 = hl.processChunk(remoteColored);
    expect(out1.startsWith("\x1b[32mERROR\x1b[0m\n\x1b[1;91mERROR")).toBe(true);

    // 2. Skips alternate screen (vim/htop) and resumes after leaving alt screen
    const altChunk = "\x1b[?1049hERROR inside vim\x1b[?1049l\nERROR after vim";
    const out2 = hl.processChunk(altChunk);
    expect(out2).toContain("\x1b[?1049hERROR inside vim\x1b[?1049l");
    expect(out2).toContain("\x1b[1;91mERROR\x1b[");

    // 3. Buffers split ANSI CSI sequences across TCP chunks
    hl.reset();
    const partA = hl.processChunk("\x1b[3");
    const partB = hl.processChunk("2mERROR\x1b[0m");
    expect(partA).toBe("");
    expect(partB).toBe("\x1b[32mERROR\x1b[0m");

    // 4. Single-char interactive echo, backspace, and CR progress bars pass through raw
    hl.reset();
    expect(hl.processChunk("l")).toBe("l");
    expect(hl.processChunk("s")).toBe("s");
    expect(hl.processChunk("\b \b")).toBe("\b \b");
    expect(hl.processChunk("\r50% done")).toBe("\r50% done");

    // 5. Disabled mode passes chunks untouched
    hl.setEnabled(false);
    expect(hl.processChunk("ERROR on /etc\n")).toBe("ERROR on /etc\n");
  });

  it("handles async scrypt, KEM v2 binding, malformed signatures, and strict schema validation", async () => {
    const salt = generateSalt();
    const syncKey = deriveMasterKey("vault-passphrase", salt, 1024);
    const asyncKey = await deriveMasterKeyAsync("vault-passphrase", salt, 1024);
    expect(asyncKey).toEqual(syncKey);
    await expect(deriveMasterKeyAsync("pw", new Uint8Array(8), 1024)).rejects.toThrow(/salt/);
    await expect(deriveMasterKeyAsync("pw", salt, 1000)).rejects.toThrow(/power-of-two/);

    const vaultKey = generateVaultKey();
    const alice = generateTeamKeypair();
    const bob = generateTeamKeypair();
    const wrappedForAlice = wrapVaultKeyForMember(vaultKey, alice.x25519PublicB64, "team-vault-1");
    expect(wrappedForAlice.version).toBe(2);
    expect(unwrapVaultKeyForMember(wrappedForAlice, alice.x25519PrivateB64, "team-vault-1")).toEqual(vaultKey);
    expect(() => unwrapVaultKeyForMember(wrappedForAlice, bob.x25519PrivateB64, "team-vault-1")).toThrow();

    expect(verifyEnvelopeDigest(alice.ed25519PublicB64, "digest", "not-valid-b64!!")).toBe(false);
    expect(verifyEnvelopeDigest(alice.ed25519PublicB64, "digest", "AAAA")).toBe(false);

    expect(() =>
      HostConfigSchema.parse({
        id: "h1",
        vaultId: "v1",
        label: "Injected",
        address: "10.0.0.1\r\nProxyCommand calc",
        port: 22,
        updatedAt: 1,
        hlc: "1:0:a",
      })
    ).toThrow();

    expect(() =>
      PortForwardRuleSchema.parse({
        id: "t1",
        vaultId: "v1",
        label: "Bad Target",
        hostId: "h1",
        direction: "local",
        localPort: 8080,
        targetHost: "127.0.0.1",
        targetPort: 0,
        updatedAt: 1,
        hlc: "1:0:a",
      })
    ).toThrow();

    expect(() => parseSafeJson("{\"a\":1}", undefined, 4)).toThrow(/allowed limit/);
  });

  it("ensures CRDT snapshot commutativity, HLC drift clamping, and tombstone pruning", () => {
    const baseTime = 1_700_000_000_000;
    const clamped = clampRemoteHlc(`${baseTime + 99_999_999}:3:bad:node`, baseTime);
    const [phys, cnt, node] = parseHlc(clamped);
    expect(phys).toBeLessThanOrEqual(baseTime + 5 * 60 * 1000);
    expect(cnt).toBe(3);
    expect(node).toBe("bad_node");

    const pruned = pruneTombstones(
      [
        { id: "keep-live", updatedAt: 100, hlc: "100:0:a", deleted: false },
        { id: "keep-fresh-del", updatedAt: baseTime - 1000, hlc: `${baseTime - 1000}:0:a`, deleted: true },
        { id: "drop-old-del", updatedAt: baseTime - 100_000, hlc: `${baseTime - 100_000}:0:a`, deleted: true },
      ],
      baseTime,
      10_000
    );
    expect(pruned.map((r) => r.id)).toEqual(["keep-live", "keep-fresh-del"]);

    const customTheme = { ...getThemeById("dracula"), id: "custom-comm", name: "Commutative" };
    const snapA: VaultSnapshot = {
      version: 1,
      vaults: [{ id: "v1", name: "Main", kind: "personal", role: "owner", updatedAt: 1, hlc: "10:0:a" }],
      groups: [],
      hosts: [
        {
          id: "h1",
          vaultId: "v1",
          groupId: null,
          label: "TieHostA",
          address: "10.0.0.1",
          port: 22,
          protocol: "ssh",
          environment: "dev",
          tags: [],
          notes: "",
          legacyKex: false,
          agentForwarding: false,
          keepAliveSec: 15,
          updatedAt: 50,
          hlc: "50:0:a",
        },
      ],
      identities: [],
      keys: [],
      knownHosts: [],
      tunnels: [],
      snippets: [],
      workspaces: [],
      customThemes: [customTheme],
      defaultThemeId: "dracula",
      commandHistory: ["ls -la", "df -h"],
    };
    const snapB: VaultSnapshot = {
      ...snapA,
      hosts: [{ ...snapA.hosts[0], label: "TieHostB" }],
      defaultThemeId: "nord",
      commandHistory: ["df -h", "git status"],
    };
    expect(mergeVaultSnapshots(snapA, snapB)).toEqual(mergeVaultSnapshots(snapB, snapA));
  });

  it("handles stateful VT edge cases, shell quoting, SSH config inheritance/Match, and iTerm scientific XML", () => {
    const hl = new TerminalSyntaxHighlighter({ enabled: true });

    // Split OSC ST across chunks and >128 byte OSC title should buffer cleanly until ST closes and never leak styling
    const oscPart1 = hl.processChunk(`\x1b]0;${"x".repeat(200)}\x1b`);
    const oscPart2 = hl.processChunk("\\ERROR after osc\n");
    expect(oscPart1).toBe("");
    expect(oscPart2).toContain(`\x1b]0;${"x".repeat(200)}\x1b\\`);
    expect(oscPart2).toContain("\x1b[1;91mERROR");

    // Colon SGR & DCS passthrough should stay untouched
    hl.reset();
    expect(hl.processChunk("\x1bP1$r0 m\x1b\\ok\n")).toContain("\x1bP1$r0 m\x1b\\");
    expect(hl.processChunk("\x1b[38:2::255:0:0mRED\x1b[0m\n")).toContain("\x1b[38:2::255:0:0mRED\x1b[0m");

    // Combined alt-screen sequence ?1049;1000;2004h pauses syntax rewriting until ?1049l
    const combinedAlt = hl.processChunk("\x1b[?1049;1000;2004hERROR in htop\x1b[?1049;1000;2004l\nERROR outside");
    expect(combinedAlt).toContain("\x1b[?1049;1000;2004hERROR in htop\x1b[?1049;1000;2004l");
    expect(combinedAlt).toContain("\x1b[1;91mERROR\x1b[");

    // Apostrophes, email addresses, negative numbers vs flags, diff/systemd/JSON
    expect(highlightTerminalLine("don't fail user@example.com 50% 12мс -5")).not.toContain("NaN");
    expect(highlightTerminalLine("don't touch").includes("touch")).toBe(true);
    expect(highlightTerminalLine("user@example.com 99%:")).not.toContain("\x1b[1;92m");
    expect(highlightTerminalLine('{"status":"ok","port":443}')).toContain("\x1b[95m\"status\"\x1b[");
    expect(highlightTerminalLine("--- a/file.ts")).toContain("\x1b[90m");
    expect(highlightTerminalLine("-removed")).toContain("\x1b[31m");
    expect(highlightTerminalLine("+added")).toContain("\x1b[32m");

    // POSIX shell-escaped snippet param
    expect(renderSnippet("grep {{pattern|sh}} /var/log/syslog", { pattern: "foo'bar baz" })).toBe(
      "grep 'foo'\\''bar baz' /var/log/syslog"
    );

    // OpenSSH multi-alias, Host *, Match isolation, first-match-wins
    const drafts = parseOpenSshConfig(`
Host web-1 web-2
  HostName 10.1.0.10
  User deploy
  User ignored-second

Match host *.internal
  User match-only

Host *
  Port 2222
`);
    expect(drafts.map((d) => d.label)).toEqual(["web-1", "web-2"]);
    expect(drafts[0].username).toBe("deploy");
    expect(drafts[0].port).toBe(2222);

    // iTerm scientific notation XML + luminance detection
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>Background Color</key><dict><key>Red Component</key><real>1.5e-2</real><key>Green Component</key><real>2e-2</real><key>Blue Component</key><real>0.03</real></dict>
  <key>Foreground Color</key><dict><key>Red Component</key><real>0.95</real><key>Green Component</key><real>0.95</real><key>Blue Component</key><real>0.98</real></dict>
</dict></plist>`;
    const parsedTheme = parseItermColorsXml(xml, "Тест Тема");
    expect(parsedTheme.isDark).toBe(true);
    expect(parsedTheme.id.startsWith("custom-")).toBe(true);
  });

  it("highlights K8s statuses, context-guarded HTTP codes, YAML keys and handles 10k lines without ReDoS", () => {
    const hl = new TerminalSyntaxHighlighter({ enabled: true });

    const k8s = hl.processChunk(
      "pod/api-7b9   0/1   CrashLoopBackOff   OOMKilled   Evicted   ContainerCreating   Completed\r\n"
    );
    expect(k8s).toContain("CrashLoopBackOff");
    expect(k8s).toContain("OOMKilled");
    expect(k8s).toContain("Evicted");
    expect(k8s).toContain("ContainerCreating");
    expect(k8s).toContain("Completed");
    expect(k8s).toContain("\x1b[");

    const http = hl.processChunk("HTTP/1.1 200 OK status=502 code: 404 version 5000\r\n");
    expect(http).toContain("200");
    expect(http).toContain("502");
    expect(http).toContain("404");

    const yaml = hl.processChunk("  replicas: 3\r\n");
    expect(yaml).toContain("\x1b[");

    const sampleLine =
      "2026-12-03T12:00:00.000Z INFO GET https://terminvox.learnkit.ru/api/health HTTP/1.1 200 192.168.10.25 status=200 pod/web Running path=/var/log/terminvox.log ";
    const started = performance.now();
    for (let i = 0; i < 10_000; i += 1) {
      hl.processChunk(sampleLine + (i % 97) + "\n");
    }
    const elapsedMs = performance.now() - started;
    expect(elapsedMs).toBeLessThan(1500);

    // Pathological backtracking input must also finish quickly
    const evil = "https://" + "a/".repeat(500) + " " + "ERROR ".repeat(200) + "\n";
    const evilStart = performance.now();
    hl.processChunk(evil);
    expect(performance.now() - evilStart).toBeLessThan(250);
  });

  it("satisfies CRDT commutativity, idempotency, and associativity across 50 randomized vault snapshots", () => {
    let seed = 0x517cc1b7;
    const nextRand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0x100000000;
    };

    const makeSnapshot = (nodeId: string, iter: number): VaultSnapshot => {
      const baseTs = 1730000000000 + iter * 100;
      const hosts: HostConfig[] = [];
      for (let h = 0; h < 4; h += 1) {
        const id = `host-${h}`;
        const ts = baseTs + Math.floor(nextRand() * 5000);
        const hlc = `${ts}:${Math.floor(nextRand() * 5)}:${nodeId}`;
        const deleted = nextRand() < 0.25;
        hosts.push({
          id,
          vaultId: "v1",
          groupId: null,
          label: `${nodeId}-${h}-${iter}`,
          address: `10.0.${h}.10`,
          port: 22,
          protocol: "ssh",
          environment: "dev",
          tags: ["fuzz"],
          notes: "",
          legacyKex: false,
          agentForwarding: false,
          keepAliveSec: 15,
          updatedAt: ts,
          hlc,
          deleted,
        });
      }
      const themePool = ["terminvox-dark", "dracula", "nord", "tokyo-night", ""];
      const defaultThemeId = themePool[Math.floor(nextRand() * themePool.length)];
      const includeThemeHlc = nextRand() < 0.7;
      const defaultThemeHlc = `${baseTs + Math.floor(nextRand() * 5000)}:${Math.floor(nextRand() * 3)}:${nodeId}`;
      const customThemes = [];
      for (let t = 0; t < 2; t += 1) {
        if (nextRand() < 0.65) {
          const tTs = baseTs + Math.floor(nextRand() * 5000);
          const withMeta = nextRand() < 0.7;
          customThemes.push({
            ...getThemeById("dracula"),
            id: `custom-${t}`,
            name: `Theme-${nodeId}-${iter}-${t}`,
            category: "custom" as const,
            ...(withMeta
              ? {
                  updatedAt: tTs,
                  hlc: `${tTs}:${Math.floor(nextRand() * 3)}:${nodeId}`,
                  deleted: nextRand() < 0.3,
                }
              : {}),
          });
        }
      }
      const cmdPool = ["ls -la", "docker ps", "git status", "htop", "df -h", "uptime", "free -m"];
      const commandHistory: string[] = [];
      const commandHistoryMeta: Record<string, string> = {};
      const useMeta = nextRand() < 0.6;
      const cmdCount = Math.floor(nextRand() * 5);
      for (let k = 0; k < cmdCount; k += 1) {
        const c = cmdPool[Math.floor(nextRand() * cmdPool.length)];
        if (!commandHistory.includes(c)) {
          commandHistory.push(c);
          if (useMeta) {
            commandHistoryMeta[c] = `${baseTs + Math.floor(nextRand() * 5000)}:${Math.floor(nextRand() * 3)}:${nodeId}`;
          }
        }
      }
      const snap: VaultSnapshot = {
        version: 1,
        vaults: [],
        groups: [],
        hosts,
        identities: [],
        keys: [],
        knownHosts: [],
        tunnels: [],
        snippets: [],
        workspaces: [],
        customThemes,
        defaultThemeId,
        commandHistory,
      };
      if (includeThemeHlc) snap.defaultThemeHlc = defaultThemeHlc;
      if (useMeta && Object.keys(commandHistoryMeta).length > 0) snap.commandHistoryMeta = commandHistoryMeta;
      return snap;
    };

    const byId = <T extends { id: string }>(list: T[]) => [...list].sort((x, y) => x.id.localeCompare(y.id));
    const normalizeSnap = (s: VaultSnapshot) => ({
      hosts: byId(s.hosts),
      customThemes: byId(s.customThemes),
      defaultThemeId: s.defaultThemeId,
      defaultThemeHlc: s.defaultThemeHlc,
      commandHistory: s.commandHistory,
      commandHistoryMeta: s.commandHistoryMeta,
    });

    for (let i = 0; i < 50; i += 1) {
      const a = makeSnapshot("node-a", i);
      const b = makeSnapshot("node-b", i + 100);
      const c = makeSnapshot("node-c", i + 200);
      const clampNow = 1730000010000;

      // Commutativity: merge(a, b) === merge(b, a)
      const ab = mergeVaultSnapshots(a, b, clampNow);
      const ba = mergeVaultSnapshots(b, a, clampNow);
      expect(normalizeSnap(ab)).toEqual(normalizeSnap(ba));

      // Idempotency: merge(ab, b) === ab
      const abb = mergeVaultSnapshots(ab, b, clampNow);
      expect(normalizeSnap(abb)).toEqual(normalizeSnap(ab));

      // Associativity: merge(merge(a, b), c) === merge(a, merge(b, c))
      const abcLeft = mergeVaultSnapshots(mergeVaultSnapshots(a, b, clampNow), c, clampNow);
      const abcRight = mergeVaultSnapshots(a, mergeVaultSnapshots(b, c, clampNow), clampNow);
      expect(normalizeSnap(abcLeft)).toEqual(normalizeSnap(abcRight));
    }
  });

  it("round-trips exportHostsToOpenSshConfig -> parseOpenSshConfig without leaking secrets", () => {
    const now = Date.now();
    const groups = new Map<string, HostGroup>([
      ["grp-prod", { id: "grp-prod", vaultId: "v1", parentId: null, name: "Production", updatedAt: now, hlc: `${now}:0:a` }],
    ]);
    const identities = new Map<string, IdentityRecord>([
      [
        "id-ops",
        {
          id: "id-ops",
          vaultId: "v1",
          label: "Ops Identity",
          username: "deploy",
          keyId: "key-1",
          updatedAt: now,
          hlc: `${now}:0:a`,
        },
      ],
    ]);
    const hosts: HostConfig[] = [
      {
        id: "bastion-1",
        vaultId: "v1",
        groupId: null,
        label: "bastion-eu",
        address: "198.51.100.10",
        port: 2222,
        protocol: "ssh",
        environment: "prod",
        username: "jump",
        password: "SUPER_SECRET_PASSWORD_DO_NOT_EXPORT",
        tags: ["edge", "eu"],
        notes: "",
        legacyKex: false,
        agentForwarding: false,
        keepAliveSec: 15,
        updatedAt: now,
        hlc: `${now}:0:a`,
      },
      {
        id: "app-1",
        vaultId: "v1",
        groupId: "grp-prod",
        label: "prod-api",
        address: "10.20.30.40",
        port: 22,
        protocol: "ssh",
        environment: "prod",
        identityId: "id-ops",
        jumpHostId: "bastion-1",
        agentForwarding: true,
        tags: ["api", "k8s"],
        notes: "",
        legacyKex: false,
        keepAliveSec: 15,
        updatedAt: now,
        hlc: `${now}:0:a`,
      },
    ];

    const exported = exportHostsToOpenSshConfig(hosts, groups, identities);
    expect(exported).not.toContain("SUPER_SECRET_PASSWORD_DO_NOT_EXPORT");
    expect(exported).toContain("ProxyJump bastion-eu");
    expect(exported).toContain("User deploy");
    expect(exported).toContain("ForwardAgent yes");

    const reimported = parseOpenSshConfig(exported);
    expect(reimported).toHaveLength(2);
    const reApi = reimported.find((h) => h.label === "prod-api");
    expect(reApi?.address).toBe("10.20.30.40");
    expect(reApi?.username).toBe("deploy");
    expect(reApi?.proxyJump).toBe("bastion-eu");
  });

  it("highlights ls -la regular files properly, merges commandHistory associatively, rejects unknown KEM version & hostile SSH tokens", () => {
    const line = "-rw-r--r-- 1 deploy deploy 2048 Dec  4 12:00 config.yaml";
    const highlighted = highlightTerminalLine(line);
    expect(highlighted.startsWith("\x1b[31m-rw-r--r--")).toBe(false);
    expect(highlighted).toContain("config.yaml");
    expect(highlighted).toContain("2048");

    const hlDisabled = new TerminalSyntaxHighlighter({ enabled: false });
    expect(hlDisabled.processChunk(line + "\n")).toBe(line + "\n");

    // 3-way commandHistory associativity
    const baseSnap = (history: string[], hlc: string): VaultSnapshot => ({
      version: 1,
      vaults: [{ id: "v1", name: "Default", kind: "personal", role: "owner", updatedAt: 1, hlc }],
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
      commandHistory: history,
    });
    const sa = baseSnap(["docker ps", "ls -la", "git status"], "100:0:a");
    const sb = baseSnap(["kubectl get pods", "docker ps", "uptime"], "200:0:b");
    const sc = baseSnap(["htop", "ls -la", "df -h"], "300:0:c");
    const leftAssoc = mergeVaultSnapshots(mergeVaultSnapshots(sa, sb), sc);
    const rightAssoc = mergeVaultSnapshots(sa, mergeVaultSnapshots(sb, sc));
    expect(leftAssoc.commandHistory).toEqual(rightAssoc.commandHistory);
    expect(mergeVaultSnapshots(sa, sb).commandHistory).toEqual(mergeVaultSnapshots(sb, sa).commandHistory);

    // Unknown KEM version rejected cleanly
    const alice = generateTeamKeypair();
    const bob = generateTeamKeypair();
    const vk = generateVaultKey();
    const wrapped = wrapVaultKeyForMember(vk, bob.x25519PublicB64, "v1");
    expect(() =>
      unwrapVaultKeyForMember({ ...wrapped, version: 99 as never }, bob.x25519PrivateB64, "v1")
    ).toThrow(/Unsupported wrapped vault key version/i);
    zeroizeBytes(vk);
    void alice;

    // Multi-stanza parse preserving Port 22 and omitting HostName fallback in first block
    const multiStanza = parseOpenSshConfig(`
Host edge
  Port 22
  User ops

Host edge
  HostName 203.0.113.55
  Port 2222
`);
    expect(multiStanza[0].address).toBe("203.0.113.55");
    expect(multiStanza[0].port).toBe(22);

    // Export blocks option injection (leading `-`) and comments `#`
    const now = Date.now();
    const hostileExport = exportHostsToOpenSshConfig([
      {
        id: "bad-host",
        vaultId: "v1",
        groupId: null,
        label: "-oProxyCommand=calc # comment",
        address: "-badhost",
        port: 22,
        protocol: "ssh",
        environment: "dev",
        tags: [],
        notes: "",
        legacyKex: false,
        agentForwarding: false,
        keepAliveSec: 15,
        updatedAt: now,
        hlc: `${now}:0:a`,
      },
    ]);
    expect(hostileExport.trim()).toBe("");

    // Host explicit identityId username wins over group username
    const grp = new Map<string, HostGroup>([
      ["g1", { id: "g1", vaultId: "v1", parentId: null, name: "Grp", username: "grpuser", updatedAt: 1, hlc: "1:0:a" }],
    ]);
    const ids = new Map<string, IdentityRecord>([
      ["id1", { id: "id1", vaultId: "v1", label: "Explicit", username: "iduser", updatedAt: 1, hlc: "1:0:a" }],
    ]);
    const eff = resolveEffectiveHostConfig(
      {
        id: "h-exp",
        vaultId: "v1",
        groupId: "g1",
        identityId: "id1",
        label: "exp",
        address: "10.0.0.1",
        port: 22,
        protocol: "ssh",
        environment: "dev",
        tags: [],
        notes: "",
        legacyKex: false,
        agentForwarding: false,
        keepAliveSec: 15,
        updatedAt: 1,
        hlc: "1:0:a",
      },
      grp,
      ids,
      new Map()
    );
    expect(eff.username).toBe("iduser");
  });

  it("parses ssh:// quick-connect URLs and preserves split CSI/OSC sequences & JSON fast-path", () => {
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

    // JSON key-colon fast-path highlights key, whereas plain prose without quotes/colons keeps no JSON magenta
    const jsonLine = highlightTerminalLine('  "status"  : "ok"');
    expect(jsonLine).toContain('\x1b[95m"status"\x1b[');
    const proseLine = highlightTerminalLine("plain text line with status word");
    expect(proseLine).not.toContain("\x1b[95m");

    // Split CSI sequence across two processChunk() calls preserves both CSI and subsequent token highlighting
    const hl = new TerminalSyntaxHighlighter({ enabled: true });
    const part1 = hl.processChunk("hello \x1b[38;2;255");
    const part2 = hl.processChunk(";100;50mERROR /var/log/syslog\n");
    const combined = part1 + part2;
    expect(combined).toContain("\x1b[38;2;255;100;50m");
    expect(combined).toContain("/var/log/syslog");

    // Split OSC ST sequence across two chunks preserves title cleanly
    const osc1 = hl.processChunk("\x1b]0;Terminvox");
    const osc2 = hl.processChunk(" Title\x1b\\OK\n");
    expect(osc1 + osc2).toContain("\x1b]0;Terminvox Title\x1b\\");
  });

  it("enforces Sprint 1 P0 crypto, schema bounds, and OpenSSH export injection defenses", async () => {
    const salt = generateSalt();
    // Reject costN above cap and 32-bit overflow power-of-two trick (3 * 2^32)
    expect(() => deriveMasterKey("pw", salt, 1 << 21)).toThrow(/costN/);
    expect(() => deriveMasterKey("pw", salt, 3 * 2 ** 32)).toThrow(/costN/);
    await expect(deriveMasterKeyAsync("pw", salt, 1 << 21)).rejects.toThrow(/costN/);
    expect(() => generateSalt(4)).toThrow(/length/);

    // Reject all-zero & low-order X25519 recipient public keys when wrapping vault key
    const vk = generateVaultKey();
    const zeroPubB64 = toBase64(new Uint8Array(32));
    expect(() => wrapVaultKeyForMember(vk, zeroPubB64, "team-1")).toThrow(/small-order|invalid private or public key/i);
    const order1Pub = new Uint8Array(32);
    order1Pub[0] = 1;
    expect(() => wrapVaultKeyForMember(vk, toBase64(order1Pub), "team-1")).toThrow(/small-order|invalid private or public key/i);

    // Canonicalize base64 padding/whitespace in KEM v2 AAD
    const alice = generateTeamKeypair();
    const unpaddedPub = alice.x25519PublicB64.replace(/=+$/, "");
    const wrapped = wrapVaultKeyForMember(vk, unpaddedPub, "team-2");
    expect(unwrapVaultKeyForMember(wrapped, alice.x25519PrivateB64, "team-2")).toEqual(vk);

    // Reject invalid IdentityRecord control chars and oversized WorkspacePreset hostIds
    expect(() =>
      IdentityRecordSchema.parse({
        id: "id1",
        vaultId: "v1",
        label: "Ops",
        username: "root\x1b[2J",
        updatedAt: 1,
        hlc: "1:0:a",
      })
    ).toThrow();
    expect(() =>
      WorkspacePresetSchema.parse({
        id: "wp1",
        name: "Huge",
        hostIds: Array.from({ length: 17 }, (_, i) => `h${i}`),
        updatedAt: 1,
        hlc: "1:0:a",
      })
    ).toThrow();
    expect(() =>
      HostConfigSchema.parse({
        id: "h-opt",
        vaultId: "v1",
        label: "Bad Option Host",
        address: "-oProxyCommand=calc",
        port: 22,
        protocol: "ssh",
        updatedAt: 1,
        hlc: "1:0:a",
      })
    ).toThrow();

    // exportHostsToOpenSshConfig must never fall back to raw unsanitized address or emit injected directives
    const exported = exportHostsToOpenSshConfig([
      {
        id: "h-inj",
        vaultId: "v1",
        groupId: null,
        label: "---",
        address: "10.0.0.1\nProxyCommand calc",
        port: 22,
        protocol: "ssh",
        environment: "dev",
        tags: [],
        notes: "",
        legacyKex: false,
        agentForwarding: false,
        keepAliveSec: 15,
        updatedAt: 1,
        hlc: "1:0:a",
      },
    ]);
    expect(exported).not.toContain("\nProxyCommand");
    expect(exported).toContain("Host 10.0.0.1ProxyCommand-calc");
  });

  it("Sprint 3: validates CRDT history overflow/compaction, OpenSSH glob/negation/Windows paths, filters, inheritance, and highlighter v2", () => {
    // 1. CRDT history >300 overflow associativity + compactVaultSnapshot
    const makeCmdList = (prefix: string, count: number) =>
      Array.from({ length: count }, (_, i) => `${prefix}-cmd-${i}`);
    const makeOverflowSnap = (prefix: string, ts: number, node: string): VaultSnapshot => ({
      version: 1,
      vaults: [{ id: "v1", name: "Main", kind: "personal", role: "owner", updatedAt: ts, hlc: `${ts}:0:${node}` }],
      groups: [],
      hosts: [
        {
          id: `old-del-${prefix}`,
          vaultId: "v1",
          groupId: null,
          label: "old-del",
          address: "10.0.0.1",
          port: 22,
          protocol: "ssh",
          environment: "dev",
          tags: [],
          notes: "",
          legacyKex: false,
          agentForwarding: false,
          keepAliveSec: 15,
          updatedAt: 1000,
          hlc: "1000:0:a",
          deleted: true,
        },
      ],
      identities: [],
      keys: [],
      knownHosts: [],
      tunnels: [],
      snippets: [],
      workspaces: [],
      customThemes: [
        {
          ...getThemeById("dracula"),
          id: `old-theme-${prefix}`,
          category: "custom",
          updatedAt: 1000,
          hlc: "1000:0:a",
          deleted: true,
        },
      ],
      defaultThemeId: "terminvox-dark",
      commandHistory: makeCmdList(prefix, 220),
    });
    const ovA = makeOverflowSnap("a", 10000, "a");
    const ovB = makeOverflowSnap("b", 10000, "b");
    const ovC = makeOverflowSnap("c", 10000, "c");
    const ovLeft = mergeVaultSnapshots(mergeVaultSnapshots(ovA, ovB), ovC);
    const ovRight = mergeVaultSnapshots(ovA, mergeVaultSnapshots(ovB, ovC));
    expect(ovLeft.commandHistory).toHaveLength(300);
    expect(ovLeft.commandHistory).toEqual(ovRight.commandHistory);
    expect(ovLeft.commandHistoryMeta).toEqual(ovRight.commandHistoryMeta);

    const compacted = compactVaultSnapshot(ovLeft, 10_000_000_000, 1_000_000);
    expect(compacted.hosts).toHaveLength(0);
    expect(compacted.customThemes).toHaveLength(0);
    expect(Object.keys(compacted.commandHistoryMeta ?? {}).length).toBeLessThanOrEqual(300);

    // tickHlc / clampRemoteHlc recover invalid nowMs using current clock
    const recoveredHlc = tickHlc("0:0:node", Number.NaN, "node");
    expect(parseHlc(recoveredHlc)[0]).toBeGreaterThan(1_600_000_000_000);

    // 2. OpenSSH parser: implicit top-level defaults, Host * !bastion, Windows backslash path, ProxyJump none, %h, forwards
    const advCfg = `
ServerAliveInterval 45
ForwardAgent yes

Host bastion
  HostName 203.0.113.10
  ProxyJump none
  IdentityFile "C:\\Users\\alice\\.ssh\\id_ed25519"

Host app-*
  HostName %h.internal.local
  LocalForward :8080 127.0.0.1:80
  RemoteForward 0.0.0.0:9090 127.0.0.1:9090
  DynamicForward 1080

Host * !bastion
  User deploy
  ProxyJump bastion
`;
    const advDrafts = parseOpenSshConfig(advCfg);
    const bastionDraft = advDrafts.find((d) => d.label === "bastion");
    const appDraft = advDrafts.find((d) => d.label === "app-*");
    expect(appDraft).toBeUndefined();
    expect(bastionDraft?.proxyJump).toBeUndefined();
    expect(bastionDraft?.identityFile).toBe("C:\\Users\\alice\\.ssh\\id_ed25519");
    expect(bastionDraft?.keepAliveSec).toBe(45);
    expect(bastionDraft?.agentForwarding).toBe(true);

    const concreteCfg = advCfg.replace("Host app-*", "Host app-1");
    const concreteDrafts = parseOpenSshConfig(concreteCfg);
    const app1 = concreteDrafts.find((d) => d.label === "app-1");
    expect(app1?.address).toBe("app-1.internal.local");
    expect(app1?.username).toBe("deploy");
    expect(app1?.proxyJump).toBe("bastion");
    expect(app1?.localForwards[0]).toEqual({
      bindAddress: "0.0.0.0",
      localPort: 8080,
      targetHost: "127.0.0.1",
      targetPort: 80,
    });
    expect(app1?.remoteForwards?.[0]?.localPort).toBe(9090);
    expect(app1?.dynamicForwards?.[0]?.localPort).toBe(1080);

    const built = buildImportedEntities(concreteDrafts, "v1");
    const builtBastion = built.hosts.find((h) => h.label === "bastion");
    const builtApp1 = built.hosts.find((h) => h.label === "app-1");
    expect(builtApp1?.jumpHostId).toBe(builtBastion?.id);
    expect(builtApp1?.agentForwarding).toBe(true);
    expect(builtApp1?.keepAliveSec).toBe(45);
    expect(built.tunnels.map((t) => t.direction).sort()).toEqual(["dynamic", "local", "remote"]);

    // Export deduplicates colliding aliases, walks ancestor group chain, emits keepAlive & tunnels
    const gRoot = new Map<string, HostGroup>([
      ["g-r", { id: "g-r", vaultId: "v1", parentId: null, name: "Root", username: "rootops", updatedAt: 1, hlc: "1:0:a" }],
      ["g-c", { id: "g-c", vaultId: "v1", parentId: "g-r", name: "Child", updatedAt: 1, hlc: "1:0:a" }],
    ]);
    const dupExport = exportHostsToOpenSshConfig(
      [
        {
          id: "h1",
          vaultId: "v1",
          groupId: "g-c",
          label: "api",
          address: "10.0.0.1",
          port: 22,
          protocol: "ssh",
          environment: "prod",
          tags: [],
          notes: "",
          legacyKex: false,
          agentForwarding: false,
          keepAliveSec: 30,
          updatedAt: 1,
          hlc: "1:0:a",
        },
        {
          id: "h2",
          vaultId: "v1",
          groupId: null,
          label: "api",
          address: "10.0.0.2",
          port: 22,
          protocol: "ssh",
          environment: "prod",
          jumpHostId: "h1",
          tags: [],
          notes: "",
          legacyKex: false,
          agentForwarding: false,
          keepAliveSec: 15,
          updatedAt: 1,
          hlc: "1:0:a",
        },
      ],
      gRoot,
      new Map(),
      [
        {
          id: "t1",
          vaultId: "v1",
          label: "web",
          hostId: "h1",
          direction: "local",
          bindAddress: "127.0.0.1",
          localPort: 8080,
          targetHost: "127.0.0.1",
          targetPort: 80,
          autoStart: false,
          updatedAt: 1,
          hlc: "1:0:a",
        },
      ]
    );
    expect(dupExport).toContain("Host api\n");
    expect(dupExport).toContain("Host api-2\n");
    expect(dupExport).toContain("User rootops");
    expect(dupExport).toContain("ServerAliveInterval 30");
    expect(dupExport).toContain("LocalForward 127.0.0.1:8080 127.0.0.1:80");

    // 3. QuickConnect & PuTTY hardening
    expect(parseQuickConnect("deploy@10.0.0.1:99999")).toBeNull();
    expect(parseQuickConnect("ssh -p 99999 deploy@10.0.0.1")).toBeNull();
    expect(parseQuickConnect("ssh -p2222 -lops -i~/.ssh/id 10.0.0.5")).toMatchObject({
      protocol: "ssh",
      username: "ops",
      address: "10.0.0.5",
      port: 2222,
      identityFile: "~/.ssh/id",
    });
    expect(parseQuickConnect("not:valid:host")).toBeNull();
    const puttyLower = `
[HKEY_CURRENT_USER\\Software\\SimonTatham\\PuTTY\\sessions\\LowerBox]
"Protocol"="ssh"
"HostName"="10.0.0.77"
"PortNumber"=dword:00000016
`;
    expect(parsePuttyReg(puttyLower)[0]).toMatchObject({ label: "LowerBox", address: "10.0.0.77", port: 22 });

    // 4. Snippet filters & host builtins
    const tmpl = "echo {{msg=it's|ps}} {{j=a\"b|json}} {{u=a b/c|url}} {{v|sh=x'y}} {{host.env}} {{host.tags}}";
    expect(extractSnippetParams(tmpl)).toEqual([
      { name: "msg", defaultValue: "it's" },
      { name: "j", defaultValue: 'a"b' },
      { name: "u", defaultValue: "a b/c" },
      { name: "v", defaultValue: "x'y" },
    ]);
    const renderedTmpl = renderSnippet(tmpl, {}, { environment: "prod", tags: ["web", "eu"] });
    expect(renderedTmpl).toContain("'it''s'");
    expect(renderedTmpl).toContain('"a\\"b"');
    expect(renderedTmpl).toContain("a%20b%2Fc");
    expect(renderedTmpl).toContain("'x'\\''y'");
    expect(renderedTmpl).toContain("prod web,eu");
    expect(renderSnippet("echo {{x}}", { x: "ok\x1b[31m\nrm" })).toBe("echo ok[31mrm");

    // 5. Inheritance explicit identity keyId wins over group keyId
    const inhGroups = new Map<string, HostGroup>([
      ["g1", { id: "g1", vaultId: "v1", parentId: null, name: "Grp", username: "grpuser", keyId: "k-grp", updatedAt: 1, hlc: "1:0:a" }],
    ]);
    const inhIds = new Map<string, IdentityRecord>([
      ["id1", { id: "id1", vaultId: "v1", label: "DeployId", username: "iduser", keyId: "k-id", updatedAt: 1, hlc: "1:0:a" }],
    ]);
    const inhKeys = new Map<string, SshKeyRecord>([
      ["k-grp", { id: "k-grp", vaultId: "v1", label: "GrpKey", algorithm: "ed25519", fingerprintSha256: "SHA256:g", publicKey: "ssh-ed25519 G", privateKeyPem: "GRP-PEM", updatedAt: 1, hlc: "1:0:a" }],
      ["k-id", { id: "k-id", vaultId: "v1", label: "IdKey", algorithm: "ed25519", fingerprintSha256: "SHA256:i", publicKey: "ssh-ed25519 I", privateKeyPem: "ID-PEM", updatedAt: 1, hlc: "1:0:a" }],
    ]);
    const effInh = resolveEffectiveHostConfig(
      {
        id: "h-inh",
        vaultId: "v1",
        groupId: "g1",
        identityId: "id1",
        label: "srv",
        address: "10.0.0.8",
        port: 22,
        protocol: "ssh",
        environment: "prod",
        tags: [],
        notes: "",
        legacyKex: false,
        agentForwarding: false,
        keepAliveSec: 15,
        updatedAt: 1,
        hlc: "1:0:a",
      },
      inhGroups,
      inhIds,
      inhKeys
    );
    expect(effInh.username).toBe("iduser");
    expect(effInh.keyId).toBe("k-id");
    expect(effInh.privateKeyPem).toBe("ID-PEM");
    expect(effInh.inheritedFrom.username).toBe("DeployId");
    expect(effInh.inheritedFrom.keyId).toBe("DeployId");

    // 6. Syntax highlighter v2: mid-line reset not diff-red, Cyrillic ls -la & итого, OSC 8 ';', interrupted OSC, cursor control split, >200-char JSON string
    const hl = new TerminalSyntaxHighlighter({ enabled: true });
    const midReset = hl.processChunk("\x1b[32mfoo\x1b[0m-bar\n");
    expect(midReset).not.toContain("\x1b[31m-bar");

    const ruTotal = highlightTerminalLine("итого 32");
    expect(ruTotal).toContain("\x1b[90mитого\x1b[");
    const ruLs = highlightTerminalLine("-rw-r--r-- 1 root root 1024 дек  4 12:00 app.conf");
    expect(ruLs.startsWith("\x1b[31m-rw-r--r--")).toBe(false);
    expect(ruLs).toContain("app.conf");
    const fullTimeLs = highlightTerminalLine("-rwxr-xr-x 1 ops ops 512 2026-12-04 12:00:01.123456789 +0300 run.sh");
    expect(fullTimeLs).toContain("run.sh");

    hl.reset();
    hl.processChunk("\x1b[3");
    hl.setEnabled(false);
    hl.setEnabled(true);
    expect(hl.processChunk("ERROR /var/log\n")).toContain("\x1b[1;91mERROR");

    hl.reset();
    const osc8 = hl.processChunk("\x1b]8;;https://example.com/a;b\x07click here\x1b]8;;\x07\n");
    expect(osc8).toContain("https://example.com/a;b");

    hl.reset();
    const interrupted = hl.processChunk("\x1b]0;unterminated\x1b[31mRED\x1b[0m\n");
    expect(interrupted).toContain("\x1b[31mRED\x1b[0m");

    hl.reset();
    const ctlLine = hl.processChunk("\x1b[10dERROR skipped\nERROR painted\n");
    expect(ctlLine).toContain("\x1b[10dERROR skipped\n\x1b[1;91mERROR");

    const longStr = `"${"a".repeat(220)}"`;
    expect(highlightTerminalLine(`{"payload":${longStr}}`)).toContain(`\x1b[32m${longStr}\x1b[`);
  });

  it("Sprint 5: computes OpenSSH SHA256 fingerprints in pure JS and detects private key algorithms", () => {
    // Known synthetic blob "hello" -> SHA-256 base64 = "LPJNul+wow4m6DsqxbninhsWHlwfp0JecwQzYpOLmCQ"
    const pubHello = `ssh-ed25519 ${toBase64(new TextEncoder().encode("hello"))} ops@box`;
    expect(computeOpenSshPubKeyFingerprint(pubHello)).toBe(
      "SHA256:LPJNul+wow4m6DsqxbninhsWHlwfp0JecwQzYpOLmCQ"
    );
    expect(computeOpenSshPubKeyFingerprint("ssh-ed25519")).toBeNull();
    expect(computeOpenSshPubKeyFingerprint("")).toBeNull();
    expect(computeOpenSshPubKeyFingerprint("ssh-ed25519 !!!invalid-b64!!!")).toBeNull();

    expect(detectPrivateKeyAlgorithm("-----BEGIN RSA PRIVATE KEY-----\n...")).toBe("rsa");
    expect(detectPrivateKeyAlgorithm("-----BEGIN EC PRIVATE KEY-----\n...")).toBe("ecdsa");
    expect(detectPrivateKeyAlgorithm("-----BEGIN PRIVATE KEY-----\n...", "ssh-rsa AAAA test")).toBe("rsa");
    expect(detectPrivateKeyAlgorithm("-----BEGIN PRIVATE KEY-----\n...", "ecdsa-sha2-nistp256 AAAA test")).toBe("ecdsa");

    const enc = new TextEncoder();
    const mkOpenSshKey = (algoStr: string) => {
      const payload = enc.encode(`openssh-key-v1\0\0\0\0\x04none\0\0\0\0${algoStr}\0\0`);
      return `-----BEGIN OPENSSH PRIVATE KEY-----\n${toBase64(payload)}\n-----END OPENSSH PRIVATE KEY-----`;
    };
    expect(detectPrivateKeyAlgorithm(mkOpenSshKey("ssh-rsa"))).toBe("rsa");
    expect(detectPrivateKeyAlgorithm(mkOpenSshKey("ecdsa-sha2-nistp256"))).toBe("ecdsa");
    expect(detectPrivateKeyAlgorithm(mkOpenSshKey("ssh-ed25519"))).toBe("ed25519");
  });

  it("Sprint 8: STARTER_SNIPPET_PACKS are valid, shell-safe, and deduplicate idempotently", () => {
    expect(STARTER_SNIPPET_PACKS.length).toBe(4);
    const total = STARTER_SNIPPET_PACKS.reduce((acc, p) => acc + p.snippets.length, 0);
    expect(total).toBe(14);

    for (const pack of STARTER_SNIPPET_PACKS) {
      for (const tpl of pack.snippets) {
        expect(tpl.name.trim().length).toBeGreaterThan(0);
        expect(tpl.script.trim().length).toBeGreaterThan(0);
        const params = extractSnippetParams(tpl.script);
        const vals: Record<string, string> = {};
        for (const p of params) {
          vals[p.name] = "svc'$(id)";
        }
        const rendered = renderSnippet(tpl.script, vals);
        expect(rendered.length).toBeGreaterThan(0);
        if (tpl.script.includes("|sh")) {
          expect(rendered).not.toContain("'svc'$(id)'");
        }
      }
    }

    const first = buildStarterSnippets(["docker"], "vault_1", [], 1000);
    expect(first.length).toBe(4);
    const second = buildStarterSnippets(["docker", "linux"], "vault_1", first, 2000);
    expect(second.length).toBe(4);
    expect(second.every((s) => s.packageName === "Systemd")).toBe(true);
    const third = buildStarterSnippets(["docker", "linux"], "vault_1", [...first, ...second], 3000);
    expect(third.length).toBe(0);
  });

  it("Sprint 12: round-trips OpenSSH SetEnv safely and highlights Compose logs & v2.1 statuses without altering text", () => {
    const cfg = `
Host web-1
  HostName 198.51.100.40
  User deploy
  SetEnv APP_ENV=prod GREETING="hello world"
  SetEnv INJECT="bad\x07value"

Host *
  SetEnv LC_ALL=C.UTF-8 BAD-KEY=1
  SetEnv APP_ENV=shared
`;
    const drafts = parseOpenSshConfig(cfg);
    expect(drafts).toHaveLength(1);
    expect(drafts[0].envVars).toEqual({
      LC_ALL: "C.UTF-8",
      APP_ENV: "prod",
      GREETING: "hello world",
    });

    const { hosts } = buildImportedEntities(drafts, "vault_1");
    expect(hosts[0].envVars).toEqual(drafts[0].envVars);

    const exported = exportHostsToOpenSshConfig(hosts);
    expect(exported).toContain("SetEnv LC_ALL=C.UTF-8");
    expect(exported).toContain("SetEnv APP_ENV=prod");
    expect(exported).toContain('SetEnv GREETING="hello world"');
    expect(exported).not.toContain("BAD-KEY");
    expect(exported).not.toContain("INJECT");

    const reimported = parseOpenSshConfig(exported);
    expect(reimported[0].envVars).toEqual({
      LC_ALL: "C.UTF-8",
      APP_ENV: "prod",
      GREETING: "hello world",
    });

    const composeLine = "api-1  | 2026-12-21T01:00:00Z ERROR UNHEALTHY DEGRADED RELOADING SYNCED";
    const highlighted = highlightTerminalLine(composeLine);
    expect(highlighted).toContain("\x1b[1;36mapi-1\x1b[");
    expect(highlighted).toContain("\x1b[1;91mUNHEALTHY\x1b[");
    expect(highlighted).toContain("\x1b[1;91mDEGRADED\x1b[");
    expect(highlighted).toContain("\x1b[1;93mRELOADING\x1b[");
    expect(highlighted).toContain("\x1b[1;92mSYNCED\x1b[");
    expect(highlighted.replace(/\x1b\[[0-9;]*m/g, "")).toBe(composeLine);
  });

  it("Sprint 20: escapes PowerShell typographic single-quote delimiters in |ps filter", () => {
    const payload = "a'b\u2018c\u2019d\u201ae\u201bf";
    const rendered = renderSnippet("Write-Host {{msg|ps}}", { msg: payload });
    expect(rendered).toBe("Write-Host 'a''b\u2018\u2018c\u2019\u2019d\u201a\u201ae\u201b\u201bf'");
  });

  it("Sprint 20: renderSnippetPartial substitutes user params and pipe defaults while preserving {{host.*}}", () => {
    const tpl = "echo {{host.label}} {{host.ip|sh}} {{host.env}} {{cmd=a|b|sh}} {{note|ps}}";
    const partial = renderSnippetPartial(tpl, { note: "it's\u2019ok" });
    expect(partial).toBe("echo {{host.label}} {{host.ip|sh}} {{host.env}} 'a|b' 'it''s\u2019\u2019ok'");
  });

  it("Wave C: parses/compares semver, picks platform assets, computes team digest/fingerprint, and merges teamKeypair deterministically", () => {
    expect(parseSemver("v2.11.0-rc.1+build.4")).toEqual({ major: 2, minor: 11, patch: 0, pre: "rc.1" });
    expect(parseSemver("not-a-version")).toBeNull();
    expect(compareSemver("2.10.1", "2.11.0")).toBe(-1);
    expect(compareSemver("2.11.0", "2.11.0-beta.1")).toBe(1);
    expect(compareSemver("2.11.0-alpha.2", "2.11.0-alpha.10")).toBe(-1);
    expect(isNewerVersion("2.10.1", "v2.11.0")).toBe(true);
    expect(isNewerVersion("2.11.0", "2.10.9")).toBe(false);

    const assets = [
      { name: "Terminvox_2.11.0_x64-setup.exe" },
      { name: "Terminvox_2.11.0_x64_en-US.msi" },
      { name: "Terminvox_2.11.0_aarch64.dmg" },
      { name: "Terminvox_2.11.0_amd64.AppImage" },
      { name: "Terminvox_2.11.0_android_universal.apk" },
    ];
    expect(pickPlatformReleaseAsset(assets, "win32")?.name).toBe("Terminvox_2.11.0_x64_en-US.msi");
    expect(pickPlatformReleaseAsset(assets, "darwin")?.name).toBe("Terminvox_2.11.0_aarch64.dmg");
    expect(pickPlatformReleaseAsset(assets, "linux")?.name).toBe("Terminvox_2.11.0_amd64.AppImage");
    expect(pickPlatformReleaseAsset(assets, "android")?.name).toBe("Terminvox_2.11.0_android_universal.apk");
    expect(pickPlatformReleaseAsset(assets, "freebsd")).toBeNull();

    const kpA = generateTeamKeypair();
    const kpB = generateTeamKeypair();
    const fpA = computeTeamKeyFingerprint(kpA.ed25519PublicB64);
    expect(fpA).toMatch(/^ED25519:[0-9A-F]{16}$/);
    expect(fpA).not.toBe(computeTeamKeyFingerprint(kpB.ed25519PublicB64));

    const vk = generateVaultKey();
    const blob = encryptPayload(vk, { ok: true }, "team-aad");
    const d1 = buildTeamEnvelopeDigest("team_0123456789ab", 1, "100:0:a", blob);
    const d2 = buildTeamEnvelopeDigest("team_0123456789ab", 2, "100:0:a", blob);
    expect(d1).not.toBe(d2);
    expect(d1).toBe(buildTeamEnvelopeDigest("team_0123456789ab", 1, "100:0:a", blob));

    const baseSnap: VaultSnapshot = {
      version: 1,
      vaults: [{ id: "v1", name: "Main", kind: "personal", role: "owner", updatedAt: 100, hlc: "100:0:a" }],
      groups: [],
      hosts: [],
      identities: [],
      keys: [],
      knownHosts: [],
      tunnels: [],
      snippets: [],
      workspaces: [],
      customThemes: [],
      defaultThemeId: "dracula",
    };
    const snapA: VaultSnapshot = { ...baseSnap, teamKeypair: kpA, teamKeypairHlc: "200:0:a" };
    const snapB: VaultSnapshot = { ...baseSnap, teamKeypair: kpB, teamKeypairHlc: "300:0:b" };
    const mergedAB = mergeVaultSnapshots(snapA, snapB, 1000);
    const mergedBA = mergeVaultSnapshots(snapB, snapA, 1000);
    expect(mergedAB.teamKeypair).toEqual(kpB);
    expect(mergedAB.teamKeypairHlc).toBe("300:0:b");
    expect(mergedBA.teamKeypair).toEqual(kpB);
    expect(compactVaultSnapshot(mergedAB, 1000).teamKeypair).toEqual(kpB);
    expect(mergeVaultSnapshots(mergedAB, mergedAB, 1000).teamKeypair).toEqual(kpB);
  });
});
