import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { encryptPayload, type HostConfig } from "@terminvox/core";
import type { SshSessionInfo, TerminalServerEvent } from "@terminvox/transport";
import { applyTouchModifiers } from "../components/TouchTerminalBar";
import { buildSshCliCommand, buildTunnelCliCommand } from "../utils/sshCommand";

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
let currentHref = "http://127.0.0.1:47821/";
let capturedEventCb: ((ev: TerminalServerEvent) => void) | null = null;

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
        get protocol() {
          return new URL(currentHref).protocol;
        },
        get origin() {
          return new URL(currentHref).origin;
        },
        get hostname() {
          return new URL(currentHref).hostname;
        },
        get search() {
          return new URL(currentHref).search;
        },
        get href() {
          return currentHref;
        },
      },
      history: {
        replaceState: (_state: unknown, _title: string, nextUrl?: string | URL | null) => {
          if (typeof nextUrl === "string") currentHref = nextUrl;
          else if (nextUrl instanceof URL) currentHref = nextUrl.toString();
        },
      },
      addEventListener: () => {},
      removeEventListener: () => {},
    },
    configurable: true,
    writable: true,
  });

  storeMod = await import("../store/useTerminvoxStore");
  const origOnEvent = storeMod.backend.onEvent.bind(storeMod.backend);
  vi.spyOn(storeMod.backend, "onEvent").mockImplementation((cb) => {
    capturedEventCb = cb;
    return origOnEvent(cb);
  });
  vi.spyOn(storeMod.backend, "health").mockResolvedValue({
    ok: false,
    version: "test",
    platform: "win32",
    cwd: "D:\\Projects",
  });
  await storeMod.useTerminvoxStore.getState().bootstrap();
});

beforeEach(() => {
  memoryStorage.clear();
  currentHref = "http://127.0.0.1:47821/";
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
    tabs: [],
    activeTabId: null,
    broadcastEnabled: false,
    broadcastSessionIds: [],
    activeMultiplayerRoomId: null,
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Store workspace, session lifecycle, and buffer invariants", () => {
  it("setActivePane preserves referential equality when selecting already-active pane", () => {
    const initialTabs = [
      {
        id: "tab_1",
        title: "Split Tab",
        activePaneId: "pane_a",
        root: {
          kind: "split" as const,
          id: "split_1",
          direction: "vertical" as const,
          ratio: 0.5,
          first: { kind: "leaf" as const, paneId: "pane_a", sessionId: "s_a" },
          second: { kind: "leaf" as const, paneId: "pane_b", sessionId: "s_b" },
        },
      },
    ];
    storeMod.useTerminvoxStore.setState({ tabs: initialTabs, activeTabId: "tab_1" });

    storeMod.useTerminvoxStore.getState().setActivePane("pane_a");
    expect(storeMod.useTerminvoxStore.getState().tabs).toBe(initialTabs);

    storeMod.useTerminvoxStore.getState().setActivePane("pane_b");
    expect(storeMod.useTerminvoxStore.getState().tabs[0].activePaneId).toBe("pane_b");
  });

  it("aborts ghost local session if its tab is closed before backend resolves", async () => {
    let resolveOpen!: (val: SshSessionInfo) => void;
    vi.spyOn(storeMod.backend, "openLocalShell").mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveOpen = resolve;
        })
    );
    const closeSpy = vi.spyOn(storeMod.backend, "closeSession").mockResolvedValue();

    const openPromise = storeMod.useTerminvoxStore.getState().openLocalShell("auto");
    const createdTab = storeMod.useTerminvoxStore.getState().tabs[0];
    expect(createdTab).toBeTruthy();

    await storeMod.useTerminvoxStore.getState().closeTab(createdTab.id);
    expect(storeMod.useTerminvoxStore.getState().tabs).toHaveLength(0);

    resolveOpen({ sessionId: "ignored", kind: "local", cwd: "/tmp", osHint: "linux" });
    const returnedSessionId = await openPromise;

    expect(storeMod.useTerminvoxStore.getState().sessions[returnedSessionId]).toBeUndefined();
    expect(closeSpy).toHaveBeenCalledWith(returnedSessionId);
  });

  it("cleans replaced session and propagates broadcastSessionIds on reconnect and split", async () => {
    let seq = 0;
    vi.spyOn(storeMod.backend, "openLocalShell").mockImplementation(async ({ sessionId }) => {
      seq += 1;
      return { sessionId, kind: "local", cwd: `/cwd-${seq}`, osHint: "linux" };
    });
    vi.spyOn(storeMod.backend, "closeSession").mockResolvedValue();

    const firstId = await storeMod.useTerminvoxStore.getState().openLocalShell("auto");
    storeMod.useTerminvoxStore.getState().toggleBroadcast();
    expect(storeMod.useTerminvoxStore.getState().broadcastEnabled).toBe(true);
    expect(storeMod.useTerminvoxStore.getState().broadcastSessionIds).toEqual([firstId]);

    const paneId = storeMod.useTerminvoxStore.getState().tabs[0].activePaneId;
    const secondId = await storeMod.useTerminvoxStore
      .getState()
      .openLocalShell("auto", { targetPaneId: paneId });

    expect(storeMod.useTerminvoxStore.getState().sessions[firstId]).toBeUndefined();
    expect(storeMod.useTerminvoxStore.getState().sessions[secondId]?.status).toBe("connected");
    expect(storeMod.useTerminvoxStore.getState().broadcastSessionIds).toEqual([secondId]);

    const thirdId = await storeMod.useTerminvoxStore
      .getState()
      .openLocalShell("auto", { inSplit: "vertical" });
    expect(storeMod.useTerminvoxStore.getState().broadcastSessionIds).toEqual([secondId, thirdId]);
  });

  it("saves workspace presets with accurate split-h/split-v layout and rejects hostless tabs", async () => {
    expect(await storeMod.useTerminvoxStore.getState().saveWorkspacePreset("No Tab")).toBe(false);

    const makeHost = (id: string): HostConfig => ({
      id,
      vaultId: "vault_personal",
      groupId: null,
      label: id,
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
      hlc: "1:0:test",
    });

    storeMod.useTerminvoxStore.setState({
      sessions: {
        s1: {
          id: "s1",
          hostId: "h1",
          hostConfig: makeHost("h1"),
          title: "H1",
          kind: "ssh",
          environment: "dev",
          themeId: "terminvox-aether",
          status: "connected",
          routeLabel: "direct",
        },
        s2: {
          id: "s2",
          hostId: "h2",
          hostConfig: makeHost("h2"),
          title: "H2",
          kind: "ssh",
          environment: "dev",
          themeId: "terminvox-aether",
          status: "connected",
          routeLabel: "direct",
        },
      },
      activeTabId: "tab_h",
      tabs: [
        {
          id: "tab_h",
          title: "H Split",
          activePaneId: "p1",
          root: {
            kind: "split",
            id: "sp_h",
            direction: "horizontal",
            ratio: 0.5,
            first: { kind: "leaf", paneId: "p1", sessionId: "s1" },
            second: { kind: "leaf", paneId: "p2", sessionId: "s2" },
          },
        },
        {
          id: "tab_v",
          title: "V Split",
          activePaneId: "p3",
          root: {
            kind: "split",
            id: "sp_v",
            direction: "vertical",
            ratio: 0.5,
            first: { kind: "leaf", paneId: "p3", sessionId: "s1" },
            second: { kind: "leaf", paneId: "p4", sessionId: "s2" },
          },
        },
      ],
    });

    expect(await storeMod.useTerminvoxStore.getState().saveWorkspacePreset("Horiz Preset")).toBe(true);
    storeMod.useTerminvoxStore.setState({ activeTabId: "tab_v" });
    expect(await storeMod.useTerminvoxStore.getState().saveWorkspacePreset("Vert Preset")).toBe(true);

    const presets = storeMod.useTerminvoxStore.getState().snapshot.workspaces;
    expect(presets.find((p) => p.name === "Horiz Preset")?.layout).toBe("split-h");
    expect(presets.find((p) => p.name === "Vert Preset")?.layout).toBe("split-v");
  });

  it("leaveMultiplayerRoom restores locked or onboarding lifecycle based on disk vault state", () => {
    currentHref = "http://127.0.0.1:47821/?room=rm_demo";
    storeMod.useTerminvoxStore.setState({
      activeMultiplayerRoomId: "rm_demo",
      hasEncryptedVaultOnDisk: true,
      masterKey: null,
      lifecycle: "ready",
    });

    storeMod.useTerminvoxStore.getState().leaveMultiplayerRoom();
    expect(storeMod.useTerminvoxStore.getState().activeMultiplayerRoomId).toBeNull();
    expect(storeMod.useTerminvoxStore.getState().lifecycle).toBe("locked");
    expect(new URL(currentHref).searchParams.get("room")).toBeNull();

    currentHref = "http://127.0.0.1:47821/?room=rm_second";
    storeMod.useTerminvoxStore.setState({
      activeMultiplayerRoomId: "rm_second",
      hasEncryptedVaultOnDisk: false,
      masterKey: null,
      lifecycle: "ready",
    });
    storeMod.useTerminvoxStore.getState().leaveMultiplayerRoom();
    expect(storeMod.useTerminvoxStore.getState().lifecycle).toBe("onboarding");
  });

  it("ws-status connected auto-recovers gatewayOnline and refreshes tunnels, and buffer compacts cleanly", () => {
    expect(capturedEventCb).toBeTruthy();
    const listTunnelsSpy = vi.spyOn(storeMod.backend, "listTunnels").mockResolvedValue([]);

    capturedEventCb?.({ type: "ws-status", status: "connected" });
    expect(storeMod.useTerminvoxStore.getState().gatewayOnline).toBe(true);
    expect(listTunnelsSpy).toHaveBeenCalled();

    // Feed 80 chunks totaling > 256_000 chars and ensure buffer compacts past cursor threshold cleanly
    const chunk = "A".repeat(4000);
    for (let i = 0; i < 80; i += 1) {
      capturedEventCb?.({ type: "data", sessionId: "buf_sess", data: `${i.toString().padStart(2, "0")}:${chunk}` });
    }
    const buf = storeMod.getSessionBuffer("buf_sess");
    expect(buf.length).toBeLessThanOrEqual(256_000);
    expect(buf.endsWith(`79:${chunk}`)).toBe(true);
    storeMod.clearSessionScrollback("buf_sess");
    expect(storeMod.getSessionBuffer("buf_sess")).toBe("");
  });

  it("buildSshHostConnectPayload resolves multi-hop JumpHost chains with MitM verification, cycle guard & deleted skip", () => {
    const base = storeMod.createEmptySnapshot();
    const mkHost = (id: string, address: string, jumpHostId?: string): HostConfig => ({
      id,
      vaultId: "vault_personal",
      groupId: null,
      label: id,
      address,
      port: 22,
      protocol: "ssh",
      environment: "dev",
      tags: [],
      notes: "",
      username: "ops",
      jumpHostId,
      legacyKex: false,
      agentForwarding: false,
      keepAliveSec: 15,
      updatedAt: 1,
      hlc: "1:0:t",
    });

    const outer = mkHost("outer", "10.0.1.1");
    const inner = mkHost("inner", "10.0.2.1", "outer");
    const deletedHop = { ...mkHost("del", "10.0.3.1"), deleted: true };
    const cycA = mkHost("cycA", "10.0.4.1", "cycB");
    const cycB = mkHost("cycB", "10.0.4.2", "cycA");
    const target = mkHost("target", "10.0.5.1", "inner");
    const targetDeletedJump = mkHost("targetDel", "10.0.5.2", "del");

    const snap = {
      ...base,
      hosts: [outer, inner, deletedHop, cycA, cycB, target, targetDeletedJump],
      knownHosts: [
        {
          id: "kh_inner",
          host: "10.0.2.1",
          port: 22,
          keyType: "ssh-ed25519",
          fingerprintSha256: "SHA256:InnerPinned",
          publicKeyBase64: "",
          firstSeenAt: 1,
          lastSeenAt: 1,
          updatedAt: 1,
          hlc: "1:0:t",
        },
      ],
    };

    const payload = storeMod.buildSshHostConnectPayload(snap, target, true);
    expect(payload.jumpHost?.address).toBe("10.0.2.1");
    expect(payload.jumpHost?.expectedFingerprintSha256).toBe("SHA256:InnerPinned");
    expect(payload.jumpHost?.trustOnFirstUse).toBe(false);
    expect(payload.jumpHost?.jumpHost?.address).toBe("10.0.1.1");
    expect(payload.jumpHost?.jumpHost?.expectedFingerprintSha256).toBeUndefined();
    expect(payload.jumpHost?.jumpHost?.trustOnFirstUse).toBe(true);

    const skippedPayload = storeMod.buildSshHostConnectPayload(snap, targetDeletedJump, true);
    expect(skippedPayload.jumpHost).toBeUndefined();

    const cyclicPayload = storeMod.buildSshHostConnectPayload(snap, cycA, true);
    expect(cyclicPayload.jumpHost?.address).toBe("10.0.4.2");
    expect(cyclicPayload.jumpHost?.jumpHost).toBeUndefined();
  });

  it("handles ws-status disconnected, auth-error token wipe, sync-update, openQuickConnect profile, renameTab, duplicateSession & unreadTabIds", async () => {
    expect(capturedEventCb).toBeTruthy();
    storeMod.useTerminvoxStore.setState({
      gatewayOnline: true,
      authUser: { id: "u1", email: "ops@example.com", displayName: "Ops", createdAt: 1 },
    });
    const clearTokenSpy = vi.spyOn(storeMod.backend, "setAuthToken");

    capturedEventCb?.({ type: "ws-status", status: "disconnected" });
    expect(storeMod.useTerminvoxStore.getState().gatewayOnline).toBe(false);

    vi.useFakeTimers();
    try {
      const pullSpy = vi.spyOn(storeMod.backend, "syncPull").mockResolvedValue({ envelopes: [], latestRevision: 5 });
      storeMod.useTerminvoxStore.setState({
        lifecycle: "ready",
        gatewayOnline: true,
        masterKey: new Uint8Array(32),
        syncRevision: 1,
        authUser: { id: "u1", email: "ops@example.com", displayName: "Ops", createdAt: 1 },
      });
      capturedEventCb?.({ type: "sync-update", vaultId: "vault_personal", revision: 5 });
      await vi.advanceTimersByTimeAsync(300);
      expect(pullSpy).toHaveBeenCalled();
      pullSpy.mockRestore();
    } finally {
      vi.useRealTimers();
    }

    capturedEventCb?.({ type: "auth-error", message: "Revoked" });
    expect(clearTokenSpy).toHaveBeenCalledWith(null);
    expect(storeMod.useTerminvoxStore.getState().authUser).toBeNull();

    // openQuickConnect("wsl") must pass "wsl" instead of "auto"
    const openLocalSpy = vi.spyOn(storeMod.useTerminvoxStore.getState(), "openLocalShell").mockResolvedValue("sess_wsl");
    await storeMod.useTerminvoxStore.getState().openQuickConnect("wsl");
    expect(openLocalSpy).toHaveBeenCalledWith("wsl");
    openLocalSpy.mockRestore();

    // Tab rename, background unread tracking, and duplicateSession
    let seq = 0;
    vi.spyOn(storeMod.backend, "openLocalShell").mockImplementation(async ({ sessionId }) => {
      seq += 1;
      return { sessionId, kind: "local", cwd: `/tmp/${seq}`, osHint: "linux" };
    });
    const firstSessId = await storeMod.useTerminvoxStore.getState().openLocalShell("bash");
    const firstTabId = storeMod.useTerminvoxStore.getState().tabs[0].id;
    storeMod.useTerminvoxStore.getState().renameTab(firstTabId, "  Prod Console  ");
    expect(storeMod.useTerminvoxStore.getState().tabs[0].title).toBe("Prod Console");
    storeMod.useTerminvoxStore.getState().renameTab(firstTabId, "   ");
    expect(storeMod.useTerminvoxStore.getState().tabs[0].title).toBe("Prod Console");

    // Duplicate opens a second tab (becomes active) while firstTabId goes to background
    await storeMod.useTerminvoxStore.getState().duplicateSession(firstSessId);
    expect(storeMod.useTerminvoxStore.getState().tabs).toHaveLength(2);
    expect(storeMod.useTerminvoxStore.getState().activeTabId).not.toBe(firstTabId);

    // Data event for background tab sets unreadTabIds; switching back clears it
    capturedEventCb?.({ type: "data", sessionId: firstSessId, data: "bg output\r\n" });
    expect(storeMod.useTerminvoxStore.getState().unreadTabIds).toContain(firstTabId);
    storeMod.useTerminvoxStore.getState().setActiveTab(firstTabId);
    expect(storeMod.useTerminvoxStore.getState().unreadTabIds).not.toContain(firstTabId);
  });

  it("enforces Sprint 1 P0 clearable fields, lock/reset secret wiping, chooseLocalMode logout, and command secret filters", async () => {
    // 1. upsertHost clears password/username/keyId when explicitly passed as undefined, preserves when omitted
    const created = await storeMod.useTerminvoxStore.getState().upsertHost({
      label: "Prod DB",
      address: "10.0.0.5",
      username: "admin",
      password: "super-secret-password",
      keyId: "key_1",
      envVars: { APP_ENV: "prod" },
    });
    expect(created.password).toBe("super-secret-password");
    expect(created.envVars).toEqual({ APP_ENV: "prod" });

    // Omitting password preserves it
    const renamed = await storeMod.useTerminvoxStore.getState().upsertHost({
      id: created.id,
      label: "Prod DB Renamed",
      address: "10.0.0.5",
    });
    expect(renamed.password).toBe("super-secret-password");
    expect(renamed.username).toBe("admin");

    // Passing password: undefined explicitly clears it
    const cleared = await storeMod.useTerminvoxStore.getState().upsertHost({
      id: created.id,
      label: "Prod DB Renamed",
      address: "10.0.0.5",
      password: undefined,
      username: undefined,
      keyId: undefined,
    });
    expect(cleared.password).toBeUndefined();
    expect(cleared.username).toBeUndefined();
    expect(cleared.keyId).toBeUndefined();

    // Same for upsertGroup
    const grp = await storeMod.useTerminvoxStore.getState().upsertGroup({
      name: "Core",
      username: "ops",
      keyId: "key_grp",
      identityId: "id_1",
    });
    const grpCleared = await storeMod.useTerminvoxStore.getState().upsertGroup({
      id: grp.id,
      name: "Core",
      username: undefined,
      keyId: undefined,
    });
    expect(grpCleared.username).toBeUndefined();
    expect(grpCleared.keyId).toBeUndefined();
    expect(grpCleared.identityId).toBe("id_1");

    // 2. recordCommand ignores leading space and secret assignments/flags, skips localStorage when vault encrypted on disk
    storeMod.useTerminvoxStore.setState({ hasEncryptedVaultOnDisk: true, masterKey: null, commandHistory: [] });
    storeMod.useTerminvoxStore.getState().recordCommand(" secret-cmd");
    storeMod.useTerminvoxStore.getState().recordCommand("export DB_PASSWORD=hunter2");
    storeMod.useTerminvoxStore.getState().recordCommand("mysql -u root --password=abc");
    storeMod.useTerminvoxStore.getState().recordCommand("ls -la /var/log");
    expect(storeMod.useTerminvoxStore.getState().commandHistory).toEqual(["ls -la /var/log"]);
    expect(memoryStorage.getItem("terminvox_cmd_history")).toBeNull();

    // 3. persistSnapshot must NOT mutate snapshot while locked
    storeMod.useTerminvoxStore.setState({
      lifecycle: "locked",
      snapshot: storeMod.createEmptySnapshot(),
    });
    await storeMod.useTerminvoxStore.getState().persistSnapshot({
      ...storeMod.createEmptySnapshot(),
      hosts: [created],
    });
    expect(storeMod.useTerminvoxStore.getState().snapshot.hosts).toHaveLength(0);

    // 4. lockVault clears voxAiConfig.apiKey and closes all modals
    storeMod.useTerminvoxStore.setState({
      lifecycle: "ready",
      masterKey: new Uint8Array(32).fill(7),
      hasEncryptedVaultOnDisk: true,
      hostModalOpen: true,
      shortcutsOpen: true,
      paletteOpen: true,
      settingsOpen: true,
      voxAiConfig: { provider: "openai", apiKey: "sk-live-secret", endpoint: "", model: "gpt-4o-mini" },
    });
    storeMod.useTerminvoxStore.getState().lockVault();
    const afterLock = storeMod.useTerminvoxStore.getState();
    expect(afterLock.voxAiConfig.apiKey).toBe("");
    expect(afterLock.hostModalOpen).toBe(false);
    expect(afterLock.shortcutsOpen).toBe(false);
    expect(afterLock.paletteOpen).toBe(false);
    expect(afterLock.settingsOpen).toBe(false);

    // 5. chooseLocalMode clears active auth token
    vi.spyOn(storeMod.backend, "getAuthToken").mockReturnValue("tok_live_123");
    const logoutSpy = vi.spyOn(storeMod.backend, "authLogout").mockResolvedValue(undefined);
    const setTokenSpy = vi.spyOn(storeMod.backend, "setAuthToken");
    storeMod.useTerminvoxStore.getState().chooseLocalMode();
    expect(logoutSpy).toHaveBeenCalled();
    expect(setTokenSpy).toHaveBeenCalledWith(null);

    // 6. resetLocalVault removes VOXAI_STORAGE_KEY and wipes voxAiConfig
    memoryStorage.setItem("terminvox_voxai_config", JSON.stringify({ provider: "openai", apiKey: "sk-old", endpoint: "", model: "gpt-4o-mini" }));
    vi.spyOn(storeMod.backend, "deleteEncryptedVault").mockResolvedValue(undefined);
    await storeMod.useTerminvoxStore.getState().resetLocalVault();
    expect(memoryStorage.getItem("terminvox_voxai_config")).toBeNull();
    expect(storeMod.useTerminvoxStore.getState().voxAiConfig.apiKey).toBe("");
  });

  it("Sprint 4: extracts root/tilde CWDs, maps ~/subdir for SFTP, routes key passphrase safely, splits same SSH host, syncs history, and handles extended Ctrl touch modifiers", async () => {
    // 1. extractCwdFromTerminalData handles root `/` and OSC title `~/sub`
    expect(storeMod.extractCwdFromTerminalData("\x1b]7;file://vultr/\x07")).toBe("/");
    expect(storeMod.extractCwdFromTerminalData("\x1b]0;root@box: ~/projects\x07")).toBe("~/projects");
    expect(storeMod.extractCwdFromTerminalData("\x1b]0;root@box: /var/log\x07")).toBe("/var/log");

    // 2. openLocationInSftp converts ~/projects -> ./projects for SSH
    storeMod.useTerminvoxStore.setState({
      sessions: {
        ssh_1: {
          id: "ssh_1",
          title: "ops@app",
          kind: "ssh",
          environment: "prod",
          themeId: "terminvox-aether",
          status: "connected",
          cwd: "~/projects",
          routeLabel: "10.0.0.1:22",
        },
      },
    });
    storeMod.useTerminvoxStore.getState().openLocationInSftp("ssh_1");
    expect(storeMod.useTerminvoxStore.getState().sftpTarget?.path).toBe("./projects");
    expect(storeMod.useTerminvoxStore.getState().section).toBe("sftp");

    // 3. submitPendingCredentials uses oneTimePassphrase when key is selected (does not overwrite password)
    const snap = storeMod.createEmptySnapshot();
    const keyHost: HostConfig = {
      id: "h_key",
      vaultId: "vault_personal",
      groupId: null,
      label: "KeyHost",
      address: "10.0.0.9",
      port: 22,
      protocol: "ssh",
      environment: "prod",
      tags: [],
      notes: "",
      username: "deploy",
      password: "original-login-pw",
      keyId: "k_1",
      legacyKex: false,
      agentForwarding: false,
      keepAliveSec: 15,
      updatedAt: 1,
      hlc: "1:0:t",
    };
    const snapWithKey = {
      ...snap,
      hosts: [keyHost],
      keys: [
        {
          id: "k_1",
          vaultId: "vault_personal",
          label: "ProdKey",
          algorithm: "ed25519" as const,
          fingerprintSha256: "SHA256:abc",
          publicKey: "ssh-ed25519 AAAA",
          privateKeyPem: "ENCRYPTED-PEM",
          updatedAt: 1,
          hlc: "1:0:t",
        },
      ],
    };
    storeMod.useTerminvoxStore.setState({
      snapshot: snapWithKey,
      tabs: [
        {
          id: "t_cred",
          title: "KeyHost",
          activePaneId: "p_cred",
          root: { kind: "leaf", paneId: "p_cred", sessionId: "s_cred" },
        },
      ],
      activeTabId: "t_cred",
      sessions: {
        s_cred: {
          id: "s_cred",
          hostId: "h_key",
          hostConfig: { ...keyHost, password: undefined },
          pendingAuthHost: { ...keyHost, password: undefined },
          title: "deploy@KeyHost",
          kind: "ssh",
          environment: "prod",
          themeId: "terminvox-aether",
          status: "awaiting-credentials",
          routeLabel: "10.0.0.9:22",
        },
      },
    });
    const openHostSpy = vi.spyOn(storeMod.useTerminvoxStore.getState(), "openHostSession").mockResolvedValue("s_new");
    await storeMod.useTerminvoxStore.getState().submitPendingCredentials("p_cred", {
      keyId: "k_1",
      password: "my-key-passphrase",
      saveToHost: false,
    });
    expect(openHostSpy).toHaveBeenCalledWith(
      expect.objectContaining({ id: "h_key", password: "original-login-pw", keyId: "k_1" }),
      expect.objectContaining({ targetPaneId: "p_cred", oneTimePassphrase: "my-key-passphrase" })
    );

    // 4. splitPane splits an SSH pane with the same SSH host (not local shell)
    openHostSpy.mockClear();
    await storeMod.useTerminvoxStore.getState().splitPane("p_cred", "vertical");
    expect(openHostSpy).toHaveBeenCalledWith(
      expect.objectContaining({ id: "h_key" }),
      expect.objectContaining({ inSplit: "vertical" })
    );
    openHostSpy.mockRestore();

    // 5. setBroadcastSessionIncluded & stopBroadcast
    storeMod.useTerminvoxStore.setState({ broadcastEnabled: true, broadcastSessionIds: ["s1", "s2"] });
    storeMod.useTerminvoxStore.getState().setBroadcastSessionIncluded("s1", false);
    expect(storeMod.useTerminvoxStore.getState().broadcastSessionIds).toEqual(["s2"]);
    storeMod.useTerminvoxStore.getState().stopBroadcast();
    expect(storeMod.useTerminvoxStore.getState().broadcastEnabled).toBe(false);
    expect(storeMod.useTerminvoxStore.getState().broadcastSessionIds).toEqual([]);

    // 6. syncNow propagates remote commandHistory into Zustand top-level state
    const masterKey = new Uint8Array(32).fill(9);
    const remoteSnap = {
      ...storeMod.createEmptySnapshot(),
      commandHistory: ["kubectl get pods", "docker ps"],
      commandHistoryMeta: {
        "kubectl get pods": "9999999999999:0:remote",
        "docker ps": "9999999999998:0:remote",
      },
    };
    const vaultId = remoteSnap.vaults[0].id;
    const remoteBlob = encryptPayload(masterKey, remoteSnap, `${vaultId}:rec_hist:v2`);
    vi.spyOn(storeMod.backend, "syncPull").mockResolvedValue({
      latestRevision: 3,
      envelopes: [
        {
          vaultId,
          recordId: "rec_hist",
          revision: 3,
          hlc: "9999999999999:0:remote",
          blob: remoteBlob,
        },
      ],
    });
    vi.spyOn(storeMod.backend, "saveEncryptedVault").mockResolvedValue(undefined);
    vi.spyOn(storeMod.backend, "syncPush").mockResolvedValue({ revision: 4 });
    storeMod.useTerminvoxStore.setState({
      lifecycle: "ready",
      gatewayOnline: true,
      masterKey,
      vaultSaltB64: "c2FsdA==",
      syncRevision: 0,
      commandHistory: [],
      authUser: { id: "u_hist", email: "h@x.io", displayName: "H", createdAt: 1 },
      snapshot: storeMod.createEmptySnapshot(),
    });
    await storeMod.useTerminvoxStore.getState().syncNow({ silent: true });
    expect(storeMod.useTerminvoxStore.getState().commandHistory).toEqual(["kubectl get pods", "docker ps"]);

    // 7. TouchTerminalBar applyTouchModifiers works cleanly as no-op when inactive
    expect(applyTouchModifiers("inactive_sess", "a")).toBe("a");
  });

  it("Sprint 5: explicit tunnel lifecycle, batch host ops, deleteGroup re-parenting, and SSH CLI builders", async () => {
    const h1 = await storeMod.useTerminvoxStore.getState().upsertHost({
      label: "bastion",
      address: "2001:db8::1",
      port: 2222,
      username: "jump",
    });
    const h2 = await storeMod.useTerminvoxStore.getState().upsertHost({
      label: "target",
      address: "10.0.0.10",
      port: 22,
      username: "ops",
      jumpHostId: h1.id,
    });
    const rule = await storeMod.useTerminvoxStore.getState().addTunnelRule({
      vaultId: "vault_personal",
      label: "PG",
      hostId: h2.id,
      direction: "local",
      bindAddress: "127.0.0.1",
      localPort: 15432,
      targetHost: "127.0.0.1",
      targetPort: 5432,
      autoStart: false,
    });

    const callOrder: string[] = [];
    vi.spyOn(storeMod.backend, "stopTunnel").mockImplementation(async () => {
      callOrder.push("stop");
    });
    vi.spyOn(storeMod.backend, "startTunnel").mockImplementation(async () => {
      callOrder.push("start");
      return {
        ruleId: rule.id,
        label: rule.label,
        hostId: rule.hostId,
        direction: rule.direction,
        bindAddress: rule.bindAddress,
        localPort: rule.localPort,
        targetHost: rule.targetHost,
        targetPort: rule.targetPort,
        status: "active",
        activeConnections: 0,
        bytesRx: 0,
        bytesTx: 0,
        startedAt: Date.now(),
      };
    });
    vi.spyOn(storeMod.backend, "listTunnels").mockResolvedValue([]);

    await storeMod.useTerminvoxStore.getState().startTunnel(rule);
    await storeMod.useTerminvoxStore.getState().stopTunnel(rule.id);
    callOrder.length = 0;
    await storeMod.useTerminvoxStore.getState().restartTunnel(rule);
    expect(callOrder).toEqual(["stop", "start"]);

    await storeMod.useTerminvoxStore.getState().updateTunnelRule(rule.id, { autoStart: true });
    expect(
      storeMod.useTerminvoxStore.getState().snapshot.tunnels.find((t) => t.id === rule.id)?.autoStart
    ).toBe(true);

    // Nested group re-parenting on deleteGroup
    const rootGrp = await storeMod.useTerminvoxStore.getState().upsertGroup({ name: "Root" });
    const midGrp = await storeMod.useTerminvoxStore.getState().upsertGroup({
      name: "Mid",
      parentId: rootGrp.id,
    });
    const leafGrp = await storeMod.useTerminvoxStore.getState().upsertGroup({
      name: "Leaf",
      parentId: midGrp.id,
    });
    await storeMod.useTerminvoxStore.getState().batchMoveHostsToGroup([h1.id, h2.id], midGrp.id);
    expect(
      storeMod.useTerminvoxStore
        .getState()
        .snapshot.hosts.filter((h) => !h.deleted)
        .every((h) => h.groupId === midGrp.id)
    ).toBe(true);

    await storeMod.useTerminvoxStore.getState().deleteGroup(midGrp.id);
    const afterDelSnap = storeMod.useTerminvoxStore.getState().snapshot;
    expect(afterDelSnap.groups.find((g) => g.id === leafGrp.id)?.parentId).toBe(rootGrp.id);
    expect(afterDelSnap.hosts.find((h) => h.id === h1.id)?.groupId).toBe(rootGrp.id);

    await storeMod.useTerminvoxStore.getState().batchDeleteHosts([h1.id, h2.id]);
    expect(
      storeMod.useTerminvoxStore.getState().snapshot.hosts.filter((h) => !h.deleted)
    ).toHaveLength(0);

    // CLI builders (IPv6 jump host + -L/-R/-D)
    const hostsById = new Map([
      [h1.id, h1],
      [h2.id, h2],
    ]);
    expect(
      buildSshCliCommand(h2, { username: "ops", jumpHostId: h1.id }, hostsById, new Map(), new Map(), new Map(), "dracula")
    ).toBe("ssh -J jump@[2001:db8::1]:2222 ops@10.0.0.10");
    expect(buildTunnelCliCommand(rule, h1, "jump")).toBe(
      "ssh -N -p 2222 -L 127.0.0.1:15432:127.0.0.1:5432 jump@[2001:db8::1]"
    );
    expect(buildTunnelCliCommand({ ...rule, direction: "remote" }, h2, "ops")).toBe(
      "ssh -N -R 127.0.0.1:15432:127.0.0.1:5432 ops@10.0.0.10"
    );
    expect(buildTunnelCliCommand({ ...rule, direction: "dynamic" }, h2, "ops")).toBe(
      "ssh -N -D 127.0.0.1:15432 ops@10.0.0.10"
    );
  });

  it("Sprint 7: bootstrap() handles authRequired=true without 401 spam and supports local E2EE fallback vault", async () => {
    memoryStorage.clear();
    storeMod.backend.setAuthToken(null);
    await storeMod.useTerminvoxStore.getState().resetLocalVault();

    vi.spyOn(storeMod.backend, "health").mockResolvedValue({
      ok: true,
      version: "2.9.0",
      platform: "linux",
      cwd: "/",
      authRequired: true,
      hostLocalDisabled: true,
    });
    const loadVaultSpy = vi.spyOn(storeMod.backend, "loadEncryptedVault").mockResolvedValue(null);
    const saveVaultSpy = vi.spyOn(storeMod.backend, "saveEncryptedVault").mockResolvedValue(undefined);
    const listTunnelsSpy = vi.spyOn(storeMod.backend, "listTunnels").mockResolvedValue([]);
    const listAuditSpy = vi.spyOn(storeMod.backend, "listAuditLogs").mockResolvedValue({ logs: [] });

    await storeMod.useTerminvoxStore.getState().bootstrap();
    const afterBoot = storeMod.useTerminvoxStore.getState();
    expect(afterBoot.gatewayOnline).toBe(true);
    expect(afterBoot.gatewayAuthRequired).toBe(true);
    expect(afterBoot.gatewayHostLocalDisabled).toBe(true);
    expect(afterBoot.lifecycle).toBe("onboarding");
    expect(loadVaultSpy).not.toHaveBeenCalled();
    expect(listTunnelsSpy).not.toHaveBeenCalled();
    expect(listAuditSpy).not.toHaveBeenCalled();

    // Complete onboarding with master password -> persists to ENCRYPTED_LOCAL_VAULT_KEY without calling server /api/vault
    await storeMod.useTerminvoxStore.getState().completeOnboarding({
      masterPassword: "LocalStrongPassword!2026",
    });
    expect(saveVaultSpy).not.toHaveBeenCalled();
    expect(memoryStorage.getItem(storeMod.ENCRYPTED_LOCAL_VAULT_KEY)).toBeTruthy();
    expect(storeMod.useTerminvoxStore.getState().lifecycle).toBe("ready");

    // Lock & unlock cleanly from local encrypted fallback
    storeMod.useTerminvoxStore.getState().lockVault();
    expect(storeMod.useTerminvoxStore.getState().lifecycle).toBe("locked");

    await storeMod.useTerminvoxStore.getState().unlockVault("LocalStrongPassword!2026");
    expect(storeMod.useTerminvoxStore.getState().lifecycle).toBe("ready");
    expect(loadVaultSpy).not.toHaveBeenCalled();
  });

  it("Sprint 7: startAutoStartTunnels starts stopped autoStart rules once and isolates failures", async () => {
    await storeMod.useTerminvoxStore.getState().resetLocalVault();
    storeMod.useTerminvoxStore.setState({
      lifecycle: "ready",
      gatewayOnline: true,
      gatewayAuthRequired: false,
      gatewayHostLocalDisabled: false,
      activeTunnels: [],
      snapshot: storeMod.createEmptySnapshot(),
    });
    const host = await storeMod.useTerminvoxStore.getState().upsertHost({
      label: "app-srv",
      address: "10.0.0.20",
      port: 22,
      username: "ops",
    });
    const rOk = await storeMod.useTerminvoxStore.getState().addTunnelRule({
      vaultId: "vault_personal",
      label: "OK-Tun",
      hostId: host.id,
      direction: "local",
      bindAddress: "127.0.0.1",
      localPort: 15432,
      targetHost: "127.0.0.1",
      targetPort: 5432,
      autoStart: true,
    });
    const rFail = await storeMod.useTerminvoxStore.getState().addTunnelRule({
      vaultId: "vault_personal",
      label: "Fail-Tun",
      hostId: host.id,
      direction: "local",
      bindAddress: "127.0.0.1",
      localPort: 16379,
      targetHost: "127.0.0.1",
      targetPort: 6379,
      autoStart: true,
    });
    await storeMod.useTerminvoxStore.getState().addTunnelRule({
      vaultId: "vault_personal",
      label: "Manual-Tun",
      hostId: host.id,
      direction: "local",
      bindAddress: "127.0.0.1",
      localPort: 18080,
      targetHost: "127.0.0.1",
      targetPort: 8080,
      autoStart: false,
    });

    vi.spyOn(storeMod.backend, "listTunnels").mockResolvedValue([]);
    const startSpy = vi.spyOn(storeMod.backend, "startTunnel").mockImplementation(async (rule) => {
      if (rule.id === rFail.id) throw new Error("port busy");
      return {
        ruleId: rule.id,
        label: rule.label,
        direction: rule.direction,
        bindAddress: rule.bindAddress,
        localPort: rule.localPort,
        targetHost: rule.targetHost,
        targetPort: rule.targetPort,
        status: "active",
        activeConnections: 0,
        bytesRx: 0,
        bytesTx: 0,
      };
    });

    const first = await storeMod.useTerminvoxStore.getState().startAutoStartTunnels();
    expect(first).toEqual({ started: 1, failed: 1 });
    expect(startSpy).toHaveBeenCalledTimes(2);
    expect(startSpy.mock.calls.some(([r]) => r.id === rOk.id)).toBe(true);
    expect(startSpy.mock.calls.some(([r]) => r.id === rFail.id)).toBe(true);

    // Calling again in same unlocked epoch is a no-op
    const second = await storeMod.useTerminvoxStore.getState().startAutoStartTunnels();
    expect(second).toEqual({ started: 0, failed: 0 });
    expect(startSpy).toHaveBeenCalledTimes(2);
  });

  it("Sprint 14: deleteHost & batchDeleteHosts stop active tunnels for deleted hosts and prune hostProbes", async () => {
    await storeMod.useTerminvoxStore.getState().resetLocalVault();
    storeMod.useTerminvoxStore.setState({
      lifecycle: "ready",
      gatewayOnline: true,
      gatewayAuthRequired: false,
      snapshot: storeMod.createEmptySnapshot(),
    });
    const h1 = await storeMod.useTerminvoxStore.getState().upsertHost({
      label: "web-1",
      address: "10.0.0.11",
      port: 22,
      username: "ops",
    });
    const h2 = await storeMod.useTerminvoxStore.getState().upsertHost({
      label: "db-1",
      address: "10.0.0.12",
      port: 22,
      username: "ops",
    });
    const rule1 = await storeMod.useTerminvoxStore.getState().addTunnelRule({
      vaultId: "vault_personal",
      label: "DB Forward",
      hostId: h1.id,
      direction: "local",
      bindAddress: "127.0.0.1",
      localPort: 15433,
      targetHost: "127.0.0.1",
      targetPort: 5432,
      autoStart: false,
    });
    storeMod.useTerminvoxStore.setState({
      activeTunnels: [
        {
          ruleId: rule1.id,
          label: rule1.label,
          direction: rule1.direction,
          bindAddress: rule1.bindAddress,
          localPort: rule1.localPort,
          targetHost: rule1.targetHost,
          targetPort: rule1.targetPort,
          status: "active",
          activeConnections: 0,
          bytesRx: 0,
          bytesTx: 0,
        },
      ],
      hostProbes: {
        [h1.id]: { id: h1.id, reachable: true, rttMs: 5 },
        [h2.id]: { id: h2.id, reachable: false, error: "timeout" },
      },
    });
    const stopSpy = vi.spyOn(storeMod.backend, "stopTunnel").mockResolvedValue(undefined);
    const listSpy = vi.spyOn(storeMod.backend, "listTunnels").mockResolvedValue([]);

    await storeMod.useTerminvoxStore.getState().deleteHost(h1.id);
    expect(stopSpy).toHaveBeenCalledWith(rule1.id);
    expect(listSpy).toHaveBeenCalled();
    expect(storeMod.useTerminvoxStore.getState().hostProbes[h1.id]).toBeUndefined();
    expect(storeMod.useTerminvoxStore.getState().hostProbes[h2.id]).toBeDefined();

    await storeMod.useTerminvoxStore.getState().batchDeleteHosts([h2.id]);
    expect(storeMod.useTerminvoxStore.getState().hostProbes[h2.id]).toBeUndefined();
  });

  it("batchMoveHostsToGroup updates groupId without pruning hostProbes or stopping active tunnels", async () => {
    await storeMod.useTerminvoxStore.getState().resetLocalVault();
    storeMod.useTerminvoxStore.setState({
      lifecycle: "ready",
      gatewayOnline: true,
      gatewayAuthRequired: false,
      snapshot: storeMod.createEmptySnapshot(),
    });
    const grp = await storeMod.useTerminvoxStore.getState().upsertGroup({ name: "Prod" });
    const h1 = await storeMod.useTerminvoxStore.getState().upsertHost({
      label: "api-1",
      address: "10.0.0.31",
      port: 22,
      username: "ops",
    });
    const rule = await storeMod.useTerminvoxStore.getState().addTunnelRule({
      vaultId: "vault_personal",
      label: "API Forward",
      hostId: h1.id,
      direction: "local",
      bindAddress: "127.0.0.1",
      localPort: 15434,
      targetHost: "127.0.0.1",
      targetPort: 5432,
      autoStart: false,
    });
    storeMod.useTerminvoxStore.setState({
      activeTunnels: [
        {
          ruleId: rule.id,
          label: rule.label,
          direction: rule.direction,
          bindAddress: rule.bindAddress,
          localPort: rule.localPort,
          targetHost: rule.targetHost,
          targetPort: rule.targetPort,
          status: "active",
          activeConnections: 1,
          bytesRx: 100,
          bytesTx: 200,
        },
      ],
      hostProbes: {
        [h1.id]: { id: h1.id, reachable: true, rttMs: 9 },
      },
    });
    const stopSpy = vi.spyOn(storeMod.backend, "stopTunnel").mockResolvedValue(undefined);

    await storeMod.useTerminvoxStore.getState().batchMoveHostsToGroup([h1.id], grp.id);
    const st = storeMod.useTerminvoxStore.getState();
    expect(st.snapshot.hosts.find((h) => h.id === h1.id)?.groupId).toBe(grp.id);
    expect(st.hostProbes[h1.id]).toEqual({ id: h1.id, reachable: true, rttMs: 9 });
    expect(stopSpy).not.toHaveBeenCalled();
  });

  it("Sprint 14: setSyncServerUrl cross-origin clears stale auth/tunnels/audit and unlockVault coalesces concurrent calls", async () => {
    await storeMod.useTerminvoxStore.getState().resetLocalVault();
    vi.useFakeTimers();
    try {
      vi.spyOn(storeMod.backend, "health").mockResolvedValue({
        ok: true,
        version: "2.9.0",
        platform: "linux",
        cwd: "/",
        authRequired: true,
        hostLocalDisabled: true,
      });
      storeMod.useTerminvoxStore.setState({
        lifecycle: "ready",
        gatewayOnline: true,
        gatewayAuthRequired: true,
        gatewayHostLocalDisabled: true,
        authUser: { id: "u1", email: "ops@example.com", displayName: "Ops", createdAt: 1 },
        authDevices: [{ id: "dev1", deviceName: "PC", tokenPrefix: "tvx_dev1", createdAt: 1, lastSeenAt: 1, current: true }],
        auditLogs: [{ id: "a1", timestamp: 1, actorEmail: "ops@example.com", action: "auth.login", target: "PC" }],
        activeTunnels: [
          {
            ruleId: "t1",
            label: "T1",
            direction: "local",
            bindAddress: "127.0.0.1",
            localPort: 8080,
            targetHost: "127.0.0.1",
            targetPort: 80,
            status: "active",
            activeConnections: 0,
            bytesRx: 0,
            bytesTx: 0,
          },
        ],
      });

      storeMod.useTerminvoxStore.getState().setSyncServerUrl("http://127.0.0.2:47821");
      const stAfter = storeMod.useTerminvoxStore.getState();
      expect(stAfter.authUser).toBeNull();
      expect(stAfter.authDevices).toEqual([]);
      expect(stAfter.auditLogs).toEqual([]);
      expect(stAfter.activeTunnels).toEqual([]);
      expect(stAfter.gatewayAuthRequired).toBe(false);
      expect(stAfter.gatewayHostLocalDisabled).toBe(false);

      // Restore default origin cleanly
      storeMod.useTerminvoxStore.getState().setSyncServerUrl("http://127.0.0.1:47821");
      await vi.runOnlyPendingTimersAsync();
    } finally {
      vi.useRealTimers();
    }

    // Create encrypted local fallback vault and verify concurrent unlockVault calls coalesce
    storeMod.useTerminvoxStore.setState({
      lifecycle: "onboarding",
      gatewayOnline: false,
      gatewayAuthRequired: false,
      snapshot: storeMod.createEmptySnapshot(),
    });
    await storeMod.useTerminvoxStore.getState().completeOnboarding({
      masterPassword: "CoalescePassword!2026",
    });
    storeMod.useTerminvoxStore.getState().lockVault();
    expect(storeMod.useTerminvoxStore.getState().lifecycle).toBe("locked");

    const loadSpy = vi.spyOn(storeMod.backend, "loadEncryptedVault").mockResolvedValue(null);
    await Promise.all([
      storeMod.useTerminvoxStore.getState().unlockVault("CoalescePassword!2026"),
      storeMod.useTerminvoxStore.getState().unlockVault("CoalescePassword!2026"),
    ]);
    expect(storeMod.useTerminvoxStore.getState().lifecycle).toBe("ready");
    expect(storeMod.useTerminvoxStore.getState().masterKey).toBeTruthy();
    expect(loadSpy).not.toHaveBeenCalled();
  });
});
