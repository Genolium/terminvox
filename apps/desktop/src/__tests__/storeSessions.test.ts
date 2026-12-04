import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostConfig } from "@terminvox/core";
import type { SshSessionInfo, TerminalServerEvent } from "@terminvox/transport";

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
});
