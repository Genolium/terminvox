import { create } from "zustand";
import { createTransportBackend } from "@terminvox/transport";
import {
  collectLeafPanes,
  getActiveTabSessionId,
  type SplitNode,
  type WorkspaceTab,
} from "./splitTree";
import {
  clearSessionScrollback,
  extractCwdFromTerminalData,
  getSessionBuffer,
  subscribeSessionData,
} from "./sessionBuffer";
import {
  ACCOUNT_MODE_KEY,
  COPY_ON_SELECT_KEY,
  CURSOR_BLINK_KEY,
  DEFAULT_VOXAI_MODELS,
  ENCRYPTED_LOCAL_VAULT_KEY,
  FONT_SIZE_KEY,
  PLAIN_VAULT_KEY,
  RIGHT_CLICK_PASTE_KEY,
  SYNTAX_HIGHLIGHT_KEY,
  buildSshHostConnectPayload,
  createEmptySnapshot,
  formatLocalDateStamp,
  loadSavedAiConfig,
  loadSavedCommandHistory,
  parseAutoLockMinutes,
  safeStorageGet,
  type VoxAiConfig,
} from "./vaultStorage";
import {
  isMixedContentBlocked,
  type AccountMode,
  type AppLifecycle,
  type AppSection,
  type LiveSession,
  type SettingsTab,
  type StoreRuntime,
  type TerminvoxState,
  type TransferProgressItem,
} from "./storeTypes";
import { subscribeGatewayEvents } from "./storeEvents";
import { createAuthVaultSlice } from "./slices/authVaultSlice";
import { createVaultCrudSlice } from "./slices/vaultCrudSlice";
import { createSessionsTunnelsSlice } from "./slices/sessionsTunnelsSlice";
import { createSyncPreferencesSlice } from "./slices/syncPreferencesSlice";

export {
  DEFAULT_VOXAI_MODELS,
  ENCRYPTED_LOCAL_VAULT_KEY,
  PLAIN_VAULT_KEY,
  buildSshHostConnectPayload,
  clearSessionScrollback,
  collectLeafPanes,
  createEmptySnapshot,
  extractCwdFromTerminalData,
  formatLocalDateStamp,
  getActiveTabSessionId,
  getSessionBuffer,
  isMixedContentBlocked,
  subscribeSessionData,
  type AccountMode,
  type AppLifecycle,
  type AppSection,
  type LiveSession,
  type SettingsTab,
  type SplitNode,
  type TerminvoxState,
  type TransferProgressItem,
  type VoxAiConfig,
  type WorkspaceTab,
};

export const backend = createTransportBackend();

export const useTerminvoxStore = create<TerminvoxState>((set, get) => {
  const rt: StoreRuntime = {
    backend,
    bootstrapInFlight: null,
    eventSubscribed: false,
    syncInFlight: null,
    persistQueue: Promise.resolve(),
    autoSyncTimer: null,
    commandPersistTimer: null,
    pendingCommandHistoryMeta: {},
    healthCheckTimer: null,
    localChangeSeq: 0,
    lastSyncedChangeSeq: 0,
    autoStartDoneKey: null,
    autoStartInFlight: null,
    unlockInFlight: null,

    canUseGatewayProtectedApi: () => {
      const st = get();
      return st.gatewayOnline && (!st.gatewayAuthRequired || Boolean(st.authUser || backend.getAuthToken()));
    },

    clearAutoSyncTimer: () => {
      if (rt.autoSyncTimer) {
        clearTimeout(rt.autoSyncTimer);
        rt.autoSyncTimer = null;
      }
    },

    clearCommandPersistTimer: () => {
      if (rt.commandPersistTimer) {
        clearTimeout(rt.commandPersistTimer);
        rt.commandPersistTimer = null;
      }
    },

    scheduleAutoSync: (delayMs = 1500) => {
      rt.clearAutoSyncTimer();
      rt.autoSyncTimer = setTimeout(() => {
        rt.autoSyncTimer = null;
        const st = get();
        if (st.authUser && st.masterKey && st.gatewayOnline) {
          void st.syncNow({ silent: true });
        }
      }, delayMs);
    },

    ensureEventSubscription: () => {
      subscribeGatewayEvents(set, get, rt);
    },

    buildSshHostPayload: (host, trustOnFirstUse, overrides) =>
      buildSshHostConnectPayload(get().snapshot, host, trustOnFirstUse, overrides),

    cleanupDeletedHostsResources: async (targetIds, snap) => {
      if (targetIds.size === 0) return;
      set((s) => {
        let changed = false;
        const nextProbes: typeof s.hostProbes = {};
        for (const [hid, probe] of Object.entries(s.hostProbes)) {
          if (targetIds.has(hid)) {
            changed = true;
          } else {
            nextProbes[hid] = probe;
          }
        }
        return changed ? { hostProbes: nextProbes } : s;
      });
      const ruleHostById = new Map(snap.tunnels.map((r) => [r.id, r.hostId]));
      const matchingRuleIds = get()
        .activeTunnels.filter((t) => {
          const hId = ruleHostById.get(t.ruleId);
          return hId !== undefined && targetIds.has(hId);
        })
        .map((t) => t.ruleId);
      if (matchingRuleIds.length > 0) {
        await Promise.allSettled(matchingRuleIds.map((rid) => backend.stopTunnel(rid).catch(() => {})));
        await get().refreshTunnels();
      }
    },
  };

  return {
    lifecycle: "booting",
    accountMode: (safeStorageGet(ACCOUNT_MODE_KEY) as AccountMode) || "unconfigured",
    authUser: null,
    authDevices: [],
    auditLogs: [],
    gatewayOnline: false,
    gatewayError: null,
    gatewayPlatform: "windows",
    gatewayAuthRequired: false,
    gatewayHostLocalDisabled: false,

    section: "hosts",
    keychainSubTab: "keys",
    hostsViewMode: "list",
    paletteOpen: false,
    shortcutsOpen: false,
    hostModalOpen: false,
    hostModalInitialTab: "host",
    editingHostId: null,
    settingsOpen: false,
    settingsTab: "account",
    sftpInitialHostId: null,
    sftpTarget: null,

    hasEncryptedVaultOnDisk: false,
    masterKey: null,
    vaultSaltB64: null,
    snapshot: createEmptySnapshot(),
    commandHistory: loadSavedCommandHistory(),

    tabs: [],
    activeTabId: null,
    unreadTabIds: [],
    sessions: {},
    broadcastEnabled: false,
    broadcastSessionIds: [],

    activeTunnels: [],
    transfers: [],
    syncServerUrl: backend.getBaseUrl(),
    syncStatus: "Локальное хранилище",
    syncRevision: 0,
    voxAiConfig: loadSavedAiConfig(),

    terminalFontSize: Number.parseFloat(safeStorageGet(FONT_SIZE_KEY) || "13.5") || 13.5,
    cursorBlink: safeStorageGet(CURSOR_BLINK_KEY) !== "0",
    terminalSyntaxHighlight: safeStorageGet(SYNTAX_HIGHLIGHT_KEY) !== "0",
    copyOnSelect: safeStorageGet(COPY_ON_SELECT_KEY) === "1",
    rightClickPaste: safeStorageGet(RIGHT_CLICK_PASTE_KEY) !== "0",
    autoLockMinutes: parseAutoLockMinutes(),
    touchBarForced: false,
    activeMultiplayerRoomId: null,
    hostProbes: {},
    probingHosts: false,

    ...createAuthVaultSlice(set, get, rt),
    ...createVaultCrudSlice(set, get, rt),
    ...createSessionsTunnelsSlice(set, get, rt),
    ...createSyncPreferencesSlice(set, get, rt),
  };
});
