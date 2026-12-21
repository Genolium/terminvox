import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  TERMINVOX_THEMES,
  VaultSnapshotSchema,
  decryptPayload,
  deriveMasterKey,
  encryptPayload,
  generateSalt,
} from "@terminvox/core";
import { computeThemeTokens, contrastRatio } from "../styles/themeEngine";

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? (map.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

let storeMod: typeof import("../store/useTerminvoxStore");
let memoryStorage: Storage;

beforeAll(async () => {
  memoryStorage = createMemoryStorage();
  Object.defineProperty(globalThis, "localStorage", {
    value: memoryStorage,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "window", {
    value: {
      location: {
        protocol: "http:",
        origin: "http://127.0.0.1:47821",
        hostname: "127.0.0.1",
        search: "",
        href: "http://127.0.0.1:47821/",
      },
      history: {
        replaceState: () => {},
      },
      addEventListener: () => {},
      removeEventListener: () => {},
    },
    configurable: true,
    writable: true,
  });

  storeMod = await import("../store/useTerminvoxStore");
});

beforeEach(() => {
  memoryStorage.clear();
  storeMod.useTerminvoxStore.setState({
    lifecycle: "ready",
    hasEncryptedVaultOnDisk: false,
    masterKey: null,
    vaultSaltB64: null,
    authUser: null,
    gatewayOnline: false,
    snapshot: storeMod.createEmptySnapshot(),
    commandHistory: [],
    sessions: {},
  });
});

describe("Theme Engine WCAG AA contrast", () => {
  it("enforces AA contrast ratios across all built-in TERMINVOX_THEMES", () => {
    expect(TERMINVOX_THEMES.length).toBeGreaterThanOrEqual(60);
    for (const theme of TERMINVOX_THEMES) {
      const tokens = computeThemeTokens(theme);
      expect(
        contrastRatio(tokens.fg, tokens.bg),
        `${theme.id} fg/bg contrast`
      ).toBeGreaterThanOrEqual(4.45);
      expect(
        contrastRatio(tokens.fg, tokens.surface),
        `${theme.id} fg/surface contrast`
      ).toBeGreaterThanOrEqual(4.45);
      expect(
        contrastRatio(tokens.fg, tokens.elevated),
        `${theme.id} fg/elevated contrast`
      ).toBeGreaterThanOrEqual(4.45);
      expect(
        contrastRatio(tokens.secondaryText, tokens.surface),
        `${theme.id} secondaryText/surface contrast`
      ).toBeGreaterThanOrEqual(5.45);
      expect(
        contrastRatio(tokens.mutedText, tokens.surface),
        `${theme.id} mutedText/surface contrast`
      ).toBeGreaterThanOrEqual(4.45);
      expect(
        contrastRatio(tokens.mutedText, tokens.bg),
        `${theme.id} mutedText/bg contrast`
      ).toBeGreaterThanOrEqual(4.45);
      expect(
        contrastRatio(tokens.accent, tokens.surface),
        `${theme.id} accent/surface contrast`
      ).toBeGreaterThanOrEqual(4.45);
      expect(
        contrastRatio(tokens.accent, tokens.bg),
        `${theme.id} accent/bg contrast`
      ).toBeGreaterThanOrEqual(4.45);
      expect(
        contrastRatio(tokens.onAccent, tokens.accent),
        `${theme.id} onAccent/accent contrast`
      ).toBeGreaterThanOrEqual(4.45);
      expect(
        contrastRatio(tokens.onDanger, tokens.destructiveFill),
        `${theme.id} onDanger/destructiveFill contrast`
      ).toBeGreaterThanOrEqual(4.45);
      expect(
        contrastRatio(tokens.emerald, tokens.surface),
        `${theme.id} emerald/surface contrast`
      ).toBeGreaterThanOrEqual(4.45);
      expect(
        contrastRatio(tokens.emerald, tokens.bg),
        `${theme.id} emerald/bg contrast`
      ).toBeGreaterThanOrEqual(4.45);
      expect(
        contrastRatio(tokens.danger, tokens.surface),
        `${theme.id} danger/surface contrast`
      ).toBeGreaterThanOrEqual(4.45);
      expect(
        contrastRatio(tokens.danger, tokens.bg),
        `${theme.id} danger/bg contrast`
      ).toBeGreaterThanOrEqual(4.45);
      expect(
        contrastRatio(tokens.warning, tokens.surface),
        `${theme.id} warning/surface contrast`
      ).toBeGreaterThanOrEqual(4.45);
      expect(
        contrastRatio(tokens.warning, tokens.bg),
        `${theme.id} warning/bg contrast`
      ).toBeGreaterThanOrEqual(4.45);
    }
  });
});

describe("extractCwdFromTerminalData", () => {
  it("returns null fast when chunk contains no OSC escape", () => {
    expect(storeMod.extractCwdFromTerminalData("plain terminal output\r\n")).toBeNull();
  });

  it("extracts UNIX and encoded Windows paths from OSC 7", () => {
    expect(
      storeMod.extractCwdFromTerminalData("prompt \x1b]7;file://srv-01/var/log/nginx%20logs\x07$ ")
    ).toBe("/var/log/nginx logs");

    expect(
      storeMod.extractCwdFromTerminalData("\x1b]7;file://winbox/D%3A/Projects/thereminvox-ssh\x1b\\")
    ).toBe("D:\\Projects\\thereminvox-ssh");
  });

  it("extracts cwd fallback from OSC 0/2 title", () => {
    expect(
      storeMod.extractCwdFromTerminalData("\x1b]0;root@prod: ~/deployments/app\x07")
    ).toBe("~/deployments/app");
  });
});

describe("E2EE v2 sync envelope AAD & store safety", () => {
  it("decrypts v2 envelope regardless of server-assigned revision and retains legacy v1 fallback", () => {
    const salt = generateSalt();
    const key = deriveMasterKey("correct horse battery staple!", salt);
    const snap = storeMod.createEmptySnapshot();
    const vaultId = snap.vaults[0].id;
    const recordId = "snap_abc123456789";

    const v2Blob = encryptPayload(key, snap, `${vaultId}:${recordId}:v2`);
    const decryptedAfterServerBump = VaultSnapshotSchema.parse(
      decryptPayload(key, v2Blob, `${vaultId}:${recordId}:v2`)
    );
    expect(decryptedAfterServerBump.vaults[0].id).toBe(vaultId);

    const legacyBlob = encryptPayload(key, snap, `${vaultId}:snapshot:4`);
    const legacyDecrypted = VaultSnapshotSchema.parse(
      decryptPayload(key, legacyBlob, `${vaultId}:snapshot:4`)
    );
    expect(legacyDecrypted.vaults[0].id).toBe(vaultId);
  });

  it("never writes plaintext vault when locked or encrypted vault already exists, and writes when unlocked without key", async () => {
    const snap = storeMod.createEmptySnapshot();
    storeMod.useTerminvoxStore.setState({
      lifecycle: "locked",
      hasEncryptedVaultOnDisk: false,
      masterKey: null,
    });
    await storeMod.useTerminvoxStore.getState().persistSnapshot(snap);
    expect(memoryStorage.getItem(storeMod.PLAIN_VAULT_KEY)).toBeNull();

    storeMod.useTerminvoxStore.setState({
      lifecycle: "ready",
      hasEncryptedVaultOnDisk: true,
      masterKey: null,
    });
    await storeMod.useTerminvoxStore.getState().persistSnapshot(snap);
    expect(memoryStorage.getItem(storeMod.PLAIN_VAULT_KEY)).toBeNull();

    storeMod.useTerminvoxStore.setState({
      lifecycle: "ready",
      hasEncryptedVaultOnDisk: false,
      masterKey: null,
    });
    await storeMod.useTerminvoxStore.getState().persistSnapshot(snap);
    expect(memoryStorage.getItem(storeMod.PLAIN_VAULT_KEY)).toBeTruthy();
  });

  it("setSessionTheme only updates target session without mutating defaultThemeId or sibling sessions", () => {
    storeMod.useTerminvoxStore.setState({
      sessions: {
        s1: {
          id: "s1",
          hostId: "h1",
          title: "One",
          kind: "ssh",
          environment: "dev",
          status: "connected",
          themeId: "terminvox-aether",
          routeLabel: "direct",
          cwd: "~",
        },
        s2: {
          id: "s2",
          hostId: "h2",
          title: "Two",
          kind: "ssh",
          environment: "dev",
          status: "connected",
          themeId: "dracula-pro",
          routeLabel: "direct",
          cwd: "~",
        },
      },
    });

    const initialDefault = storeMod.useTerminvoxStore.getState().snapshot.defaultThemeId;
    storeMod.useTerminvoxStore.getState().setSessionTheme("s1", "nord-frost");
    const nextState = storeMod.useTerminvoxStore.getState();

    expect(nextState.sessions.s1.themeId).toBe("nord-frost");
    expect(nextState.sessions.s2.themeId).toBe("dracula-pro");
    expect(nextState.snapshot.defaultThemeId).toBe(initialDefault);
  });

  it("recordCommand updates commandHistory synchronously without mutating snapshot reference", () => {
    const initialSnap = storeMod.useTerminvoxStore.getState().snapshot;
    storeMod.useTerminvoxStore.getState().recordCommand("systemctl status nginx");
    const nextState = storeMod.useTerminvoxStore.getState();

    expect(nextState.commandHistory[0]).toBe("systemctl status nginx");
    expect(nextState.snapshot).toBe(initialSnap);
    expect(nextState.snapshot.commandHistory).toEqual([]);
  });
});
