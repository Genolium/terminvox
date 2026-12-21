import {
  VaultSnapshotSchema,
  decryptPayload,
  deriveMasterKeyAsync,
  encryptPayload,
  fromBase64,
  generateSalt,
  mergeVaultSnapshots,
  parseSafeJson,
  toBase64,
  zeroizeBytes,
  type VaultSnapshot,
} from "@terminvox/core";
import { normalizeGatewayUrl, type AuthUser, type DeviceSessionInfo, type StoredVaultPayload } from "@terminvox/transport";
import { clearSessionBuffer } from "../sessionBuffer";
import {
  MIXED_CONTENT_STATUS,
  isMixedContentBlocked,
  type LiveSession,
  type StoreGet,
  type StoreRuntime,
  type StoreSet,
  type TerminvoxState,
} from "../storeTypes";
import {
  ACCOUNT_MODE_KEY,
  CMD_HISTORY_KEY,
  DEFAULT_VOXAI_MODELS,
  GATEWAY_URL_KEY,
  ONBOARDING_DONE_KEY,
  PLAIN_VAULT_KEY,
  VOXAI_STORAGE_KEY,
  createEmptySnapshot,
  deleteLocalFallbackEncryptedVault,
  loadLocalFallbackEncryptedVault,
  loadSavedCommandHistory,
  loadSavedSyncRevision,
  safeStorageGet,
  safeStorageRemove,
  safeStorageSet,
  saveLocalFallbackEncryptedVault,
} from "../vaultStorage";

type AuthVaultActions = Pick<
  TerminvoxState,
  | "bootstrap"
  | "refreshGatewayHealth"
  | "registerAccount"
  | "loginAccount"
  | "chooseLocalMode"
  | "completeOnboarding"
  | "logoutAccount"
  | "revokeAuthSession"
  | "logoutOtherDevices"
  | "refreshAuditLogs"
  | "unlockVault"
  | "initializeVaultWithPassword"
  | "lockVault"
  | "resetLocalVault"
  | "persistSnapshot"
  | "leaveMultiplayerRoom"
>;

export function createAuthVaultSlice(set: StoreSet, get: StoreGet, rt: StoreRuntime): AuthVaultActions {
  return {
    bootstrap: () => {
      if (rt.bootstrapInFlight) return rt.bootstrapInFlight;
      rt.bootstrapInFlight = (async () => {
        const urlParams = new URLSearchParams(window.location.search);
        const roomParam = urlParams.get("room");
        if (roomParam) {
          set({ activeMultiplayerRoomId: roomParam, lifecycle: "ready" });
        }

        try {
          const health = await rt.backend.health();
          set({
            gatewayOnline: health.ok,
            gatewayError: null,
            gatewayPlatform: health.platform,
            gatewayAuthRequired: Boolean(health.authRequired),
            gatewayHostLocalDisabled: Boolean(health.hostLocalDisabled),
          });
          try {
            rt.ensureEventSubscription();
          } catch {
            // Transport event stream must never abort vault initialization (e.g. Mixed Content SecurityError)
          }

          let loggedUser: AuthUser | null = null;
          let devices: DeviceSessionInfo[] = [];
          if (rt.backend.getAuthToken()) {
            try {
              const me = await rt.backend.authMe();
              loggedUser = me.user;
              devices = me.devices;
              safeStorageSet(ACCOUNT_MODE_KEY, "cloud");
              set({
                authUser: loggedUser,
                authDevices: devices,
                accountMode: "cloud",
                syncRevision: loadSavedSyncRevision(loggedUser.id),
                syncStatus: `Подключён ${loggedUser.email}`,
              });
            } catch {
              rt.backend.setAuthToken(null);
            }
          }

          const canCallProtected = !health.authRequired || Boolean(loggedUser);
          let stored: StoredVaultPayload | null = null;
          if (canCallProtected) {
            stored = await rt.backend.loadEncryptedVault();
            if (!stored && !loggedUser) {
              stored = loadLocalFallbackEncryptedVault();
            }
          } else {
            stored = loadLocalFallbackEncryptedVault();
          }
          if (stored) {
            set({
              hasEncryptedVaultOnDisk: true,
              vaultSaltB64: stored.saltB64,
              lifecycle: roomParam ? "ready" : "locked",
              section: "hosts",
            });
          } else {
            const done = safeStorageGet(ONBOARDING_DONE_KEY) === "1";
            if (done) {
              let nextSnap = createEmptySnapshot();
              const plainRaw = safeStorageGet(PLAIN_VAULT_KEY);
              if (plainRaw) {
                try {
                  nextSnap = parseSafeJson(plainRaw, VaultSnapshotSchema);
                } catch {
                  // Corrupted or invalid local cache falls back to empty vault
                }
              }
              set({
                snapshot: nextSnap,
                commandHistory:
                  nextSnap.commandHistory && nextSnap.commandHistory.length > 0
                    ? nextSnap.commandHistory
                    : loadSavedCommandHistory(),
                accountMode: loggedUser ? "cloud" : "local",
                lifecycle: "ready",
                section: "hosts",
              });
            } else {
              set({
                lifecycle: roomParam ? "ready" : "onboarding",
                section: "hosts",
              });
            }
          }

          if (canCallProtected) {
            await get().refreshTunnels();
            await get().refreshAuditLogs();
          }
        } catch (err) {
          try {
            rt.ensureEventSubscription();
          } catch {
            // Transport event stream must never abort offline fallback
          }
          const localEnc = loadLocalFallbackEncryptedVault();
          const done = safeStorageGet(ONBOARDING_DONE_KEY) === "1";
          const isMixedContent = isMixedContentBlocked(rt.backend.getBaseUrl(), err);
          const msg = err instanceof Error ? err.message : "Шлюз недоступен";
          if (localEnc && !roomParam) {
            set({
              gatewayOnline: false,
              gatewayError: isMixedContent ? MIXED_CONTENT_STATUS : msg,
              hasEncryptedVaultOnDisk: true,
              vaultSaltB64: localEnc.saltB64,
              lifecycle: "locked",
              section: "hosts",
              ...(isMixedContent ? { syncStatus: MIXED_CONTENT_STATUS } : {}),
            });
            return;
          }
          let nextSnap = createEmptySnapshot();
          const plainRaw = safeStorageGet(PLAIN_VAULT_KEY);
          if (plainRaw) {
            try {
              nextSnap = parseSafeJson(plainRaw, VaultSnapshotSchema);
            } catch {
              // Ignore
            }
          }
          set({
            gatewayOnline: false,
            gatewayError: isMixedContent ? MIXED_CONTENT_STATUS : msg,
            snapshot: nextSnap,
            lifecycle: roomParam ? "ready" : done ? "ready" : "onboarding",
            section: "hosts",
            ...(isMixedContent ? { syncStatus: MIXED_CONTENT_STATUS } : {}),
          });
        }
      })();
      return rt.bootstrapInFlight;
    },

    refreshGatewayHealth: async () => {
      try {
        const trimmed = get().syncServerUrl.trim();
        if (trimmed) {
          try {
            const normalized = normalizeGatewayUrl(trimmed);
            if (normalized !== rt.backend.getBaseUrl()) {
              rt.backend.setBaseUrl(normalized);
              safeStorageSet(GATEWAY_URL_KEY, normalized);
            }
          } catch {
            // Keep current backend URL if input is still incomplete
          }
        }
        const health = await rt.backend.health();
        set({
          gatewayOnline: health.ok,
          gatewayError: null,
          gatewayPlatform: health.platform,
          gatewayAuthRequired: Boolean(health.authRequired),
          gatewayHostLocalDisabled: Boolean(health.hostLocalDisabled),
        });
      } catch (err) {
        const mixed = isMixedContentBlocked(rt.backend.getBaseUrl(), err);
        const msg = err instanceof Error ? err.message : "Шлюз недоступен";
        set({
          gatewayOnline: false,
          gatewayError: mixed ? MIXED_CONTENT_STATUS : msg,
          ...(mixed ? { syncStatus: MIXED_CONTENT_STATUS } : {}),
        });
      }
    },

    registerAccount: async (email, password, displayName) => {
      const targetUrl = get().syncServerUrl.trim();
      if (targetUrl) {
        const normalized = normalizeGatewayUrl(targetUrl);
        rt.backend.setBaseUrl(normalized);
        safeStorageSet(GATEWAY_URL_KEY, normalized);
      }
      const res = await rt.backend.authRegister({
        email,
        password,
        displayName,
        deviceName: `${get().gatewayPlatform} client`,
      });
      safeStorageSet(ACCOUNT_MODE_KEY, "cloud");
      set({
        authUser: res.user,
        accountMode: "cloud",
        gatewayOnline: true,
        gatewayError: null,
        syncRevision: loadSavedSyncRevision(res.user.id),
        syncStatus: `Аккаунт ${res.user.email} подключён`,
      });
      const stored = await rt.backend.loadEncryptedVault();
      if (stored && get().masterKey) {
        try {
          const remoteSnap = decryptPayload<VaultSnapshot>(get().masterKey!, stored.blob, "terminvox-vault:v1");
          const merged = mergeVaultSnapshots(get().snapshot, remoteSnap);
          await get().persistSnapshot(merged, { skipAutoSync: true });
        } catch {
          // Different vault epoch on server; keep current or unlock separately
        }
      } else if (get().masterKey) {
        await get().persistSnapshot(get().snapshot, { skipAutoSync: true });
        deleteLocalFallbackEncryptedVault();
      }
      if (get().masterKey) {
        void get().syncNow({ silent: true });
      }
      await get().refreshTunnels();
      await get().refreshAuditLogs();
    },

    loginAccount: async (email, password) => {
      const targetUrl = get().syncServerUrl.trim();
      if (targetUrl) {
        const normalized = normalizeGatewayUrl(targetUrl);
        rt.backend.setBaseUrl(normalized);
        safeStorageSet(GATEWAY_URL_KEY, normalized);
      }
      const res = await rt.backend.authLogin({
        email,
        password,
        deviceName: `${get().gatewayPlatform} client`,
      });
      safeStorageSet(ACCOUNT_MODE_KEY, "cloud");
      set({
        authUser: res.user,
        accountMode: "cloud",
        gatewayOnline: true,
        gatewayError: null,
        syncRevision: loadSavedSyncRevision(res.user.id),
        syncStatus: `Вход выполнен: ${res.user.email}`,
      });
      const me = await rt.backend.authMe().catch(() => null);
      if (me) set({ authDevices: me.devices });

      const stored = await rt.backend.loadEncryptedVault();
      if (stored) {
        if (get().masterKey) {
          try {
            const remoteSnap = decryptPayload<VaultSnapshot>(get().masterKey!, stored.blob, "terminvox-vault:v1");
            const merged = mergeVaultSnapshots(get().snapshot, remoteSnap);
            await get().persistSnapshot(merged, { skipAutoSync: true });
            set({ hasEncryptedVaultOnDisk: true, vaultSaltB64: stored.saltB64 });
            void get().syncNow({ silent: true });
            await get().refreshTunnels();
            await get().refreshAuditLogs();
            return;
          } catch {
            // Account vault uses another master password -> lock cleanly for unlock
          }
        }
        zeroizeBytes(get().masterKey);
        rt.clearCommandPersistTimer();
        rt.clearAutoSyncTimer();
        set({
          hasEncryptedVaultOnDisk: true,
          vaultSaltB64: stored.saltB64,
          masterKey: null,
          snapshot: createEmptySnapshot(),
          commandHistory: [],
          lifecycle: "locked",
        });
      } else if (get().masterKey) {
        await get().persistSnapshot(get().snapshot, { skipAutoSync: true });
        deleteLocalFallbackEncryptedVault();
        void get().syncNow({ silent: true });
      }
      await get().refreshTunnels();
      await get().refreshAuditLogs();
    },

    chooseLocalMode: () => {
      if (rt.backend.getAuthToken()) {
        void rt.backend.authLogout().catch(() => {});
        rt.backend.setAuthToken(null);
      }
      safeStorageSet(ACCOUNT_MODE_KEY, "local");
      set({
        accountMode: "local",
        authUser: null,
        authDevices: [],
        syncStatus: "Локальное хранилище (без облака)",
      });
    },

    completeOnboarding: async ({ masterPassword, importedHosts, importedTunnels }) => {
      let nextSnap = get().snapshot;
      if ((importedHosts && importedHosts.length > 0) || (importedTunnels && importedTunnels.length > 0)) {
        nextSnap = {
          ...nextSnap,
          hosts: [...(importedHosts ?? []), ...nextSnap.hosts],
          tunnels: [...(importedTunnels ?? []), ...nextSnap.tunnels],
        };
      }

      if (masterPassword && masterPassword.trim().length > 0) {
        const salt = generateSalt(16);
        const saltB64 = toBase64(salt);
        const key = await deriveMasterKeyAsync(masterPassword, salt, 16384);
        const blob = encryptPayload(key, nextSnap, "terminvox-vault:v1");
        const payload: StoredVaultPayload = { saltB64, blob, updatedAt: Date.now() };
        try {
          if (rt.canUseGatewayProtectedApi()) {
            await rt.backend.saveEncryptedVault(payload);
            deleteLocalFallbackEncryptedVault();
          } else {
            saveLocalFallbackEncryptedVault(payload);
          }
        } catch (err) {
          zeroizeBytes(key);
          throw err;
        }
        safeStorageRemove(PLAIN_VAULT_KEY);
        safeStorageSet(ONBOARDING_DONE_KEY, "1");
        set({
          masterKey: key,
          vaultSaltB64: saltB64,
          hasEncryptedVaultOnDisk: true,
          snapshot: nextSnap,
          lifecycle: "ready",
          section: "hosts",
        });
        if (get().authUser) {
          void get().syncNow({ silent: true });
        }
      } else {
        safeStorageSet(PLAIN_VAULT_KEY, JSON.stringify(nextSnap));
        safeStorageSet(ONBOARDING_DONE_KEY, "1");
        set({
          snapshot: nextSnap,
          lifecycle: "ready",
          section: "hosts",
        });
      }
    },

    logoutAccount: async () => {
      rt.clearAutoSyncTimer();
      rt.autoStartDoneKey = null;
      try {
        await rt.backend.authLogout();
      } catch {
        rt.backend.setAuthToken(null);
      }
      safeStorageSet(ACCOUNT_MODE_KEY, "local");
      set({
        authUser: null,
        authDevices: [],
        activeTunnels: [],
        auditLogs: [],
        accountMode: "local",
        syncStatus: "Выход выполнен (Локальный режим)",
      });
    },

    revokeAuthSession: async (sessionId) => {
      await rt.backend.authRevokeSession(sessionId);
      const me = await rt.backend.authMe().catch(() => null);
      if (me) {
        set({ authUser: me.user, authDevices: me.devices });
      }
      await get().refreshAuditLogs();
    },

    logoutOtherDevices: async () => {
      const res = await rt.backend.authLogoutAll();
      const me = await rt.backend.authMe().catch(() => null);
      if (me) {
        set({ authUser: me.user, authDevices: me.devices });
      }
      await get().refreshAuditLogs();
      return res.revoked;
    },

    refreshAuditLogs: async () => {
      if (get().gatewayAuthRequired && !get().authUser && !rt.backend.getAuthToken()) return;
      try {
        const res = await rt.backend.listAuditLogs();
        set({ auditLogs: res.logs });
      } catch {
        // Offline or unreachable
      }
    },

    unlockVault: async (password) => {
      if (rt.unlockInFlight) return rt.unlockInFlight;
      const run = (async () => {
        let stored: StoredVaultPayload | null = null;
        if (rt.canUseGatewayProtectedApi()) {
          stored = await rt.backend.loadEncryptedVault().catch(() => null);
          if (!stored) stored = loadLocalFallbackEncryptedVault();
        } else {
          stored = loadLocalFallbackEncryptedVault();
        }
        if (!stored) throw new Error("Зашифрованный сейф не найден");
        const key = await deriveMasterKeyAsync(password, fromBase64(stored.saltB64), 16384);
        let snap: VaultSnapshot;
        try {
          snap = VaultSnapshotSchema.parse(decryptPayload<VaultSnapshot>(key, stored.blob, "terminvox-vault:v1"));
        } catch (err) {
          zeroizeBytes(key);
          throw err;
        }
        const prevKey = get().masterKey;
        if (prevKey && prevKey !== key) {
          zeroizeBytes(prevKey);
        }
        safeStorageSet(ONBOARDING_DONE_KEY, "1");
        set({
          masterKey: key,
          vaultSaltB64: stored.saltB64,
          snapshot: snap,
          commandHistory: snap.commandHistory ?? [],
          hasEncryptedVaultOnDisk: true,
          lifecycle: "ready",
        });
        if (get().authUser) {
          void get().syncNow({ silent: true });
        }
      })();
      rt.unlockInFlight = run;
      try {
        await run;
      } finally {
        if (rt.unlockInFlight === run) rt.unlockInFlight = null;
      }
    },

    initializeVaultWithPassword: async (password) => {
      const prevKey = get().masterKey;
      const salt = generateSalt(16);
      const saltB64 = toBase64(salt);
      const key = await deriveMasterKeyAsync(password, salt, 16384);
      const snap = get().snapshot;
      const blob = encryptPayload(key, snap, "terminvox-vault:v1");
      const payload: StoredVaultPayload = { saltB64, blob, updatedAt: Date.now() };
      try {
        if (rt.canUseGatewayProtectedApi()) {
          await rt.backend.saveEncryptedVault(payload);
          deleteLocalFallbackEncryptedVault();
        } else {
          saveLocalFallbackEncryptedVault(payload);
        }
      } catch (err) {
        zeroizeBytes(key);
        throw err;
      }
      zeroizeBytes(prevKey);
      safeStorageRemove(PLAIN_VAULT_KEY);
      safeStorageSet(ONBOARDING_DONE_KEY, "1");
      set({
        masterKey: key,
        vaultSaltB64: saltB64,
        hasEncryptedVaultOnDisk: true,
        lifecycle: "ready",
      });
      if (get().authUser) {
        void get().syncNow({ silent: true });
      }
    },

    lockVault: () => {
      rt.clearAutoSyncTimer();
      rt.clearCommandPersistTimer();
      rt.pendingCommandHistoryMeta = {};
      rt.autoStartDoneKey = null;
      const key = get().masterKey;
      if (!key) return;
      zeroizeBytes(key);
      for (const sid of Object.keys(get().sessions)) {
        clearSessionBuffer(sid);
      }
      set((s) => {
        const sanitizedSessions: Record<string, LiveSession> = {};
        for (const [sid, sess] of Object.entries(s.sessions)) {
          sanitizedSessions[sid] = {
            ...sess,
            hostConfig: sess.hostConfig ? { ...sess.hostConfig, password: undefined } : undefined,
            pendingAuthHost: undefined,
            pendingMitmCheck: undefined,
          };
        }
        return {
          masterKey: null,
          snapshot: createEmptySnapshot(),
          commandHistory: [],
          voxAiConfig: { ...s.voxAiConfig, apiKey: "" },
          sessions: sanitizedSessions,
          lifecycle: "locked",
          paletteOpen: false,
          settingsOpen: false,
          hostModalOpen: false,
          shortcutsOpen: false,
        };
      });
    },

    resetLocalVault: async () => {
      rt.clearAutoSyncTimer();
      rt.clearCommandPersistTimer();
      rt.pendingCommandHistoryMeta = {};
      rt.autoStartDoneKey = null;
      if (rt.healthCheckTimer) {
        clearTimeout(rt.healthCheckTimer);
        rt.healthCheckTimer = null;
      }
      rt.bootstrapInFlight = null;
      zeroizeBytes(get().masterKey);
      const activeIds = Object.keys(get().sessions);
      const activeTunnelIds = get().activeTunnels.map((t) => t.ruleId);
      for (const sid of activeIds) {
        clearSessionBuffer(sid);
        await rt.backend.closeSession(sid).catch(() => {});
      }
      for (const tid of activeTunnelIds) {
        await rt.backend.stopTunnel(tid).catch(() => {});
      }
      deleteLocalFallbackEncryptedVault();
      if (rt.canUseGatewayProtectedApi()) {
        try {
          await rt.backend.deleteEncryptedVault();
        } catch {
          // Ignore if gateway offline
        }
      }
      try {
        await rt.backend.authLogout();
      } catch {
        rt.backend.setAuthToken(null);
      }
      safeStorageRemove(ONBOARDING_DONE_KEY);
      safeStorageRemove(PLAIN_VAULT_KEY);
      safeStorageRemove(CMD_HISTORY_KEY);
      safeStorageRemove(VOXAI_STORAGE_KEY);
      safeStorageSet(ACCOUNT_MODE_KEY, "unconfigured");
      set({
        lifecycle: "onboarding",
        accountMode: "unconfigured",
        authUser: null,
        authDevices: [],
        hasEncryptedVaultOnDisk: false,
        masterKey: null,
        vaultSaltB64: null,
        snapshot: createEmptySnapshot(),
        commandHistory: [],
        voxAiConfig: {
          provider: "ollama",
          apiKey: "",
          endpoint: "http://127.0.0.1:11434",
          model: DEFAULT_VOXAI_MODELS.ollama,
        },
        tabs: [],
        activeTabId: null,
        sessions: {},
        activeTunnels: [],
        broadcastEnabled: false,
        broadcastSessionIds: [],
        section: "hosts",
        settingsOpen: false,
        hostModalOpen: false,
        shortcutsOpen: false,
      });
    },

    persistSnapshot: async (next, opts) => {
      if (get().lifecycle !== "ready") return;
      set({ snapshot: next });
      const runSave = rt.persistQueue
        .catch(() => {})
        .then(async () => {
          const { masterKey, vaultSaltB64, authUser, gatewayOnline, hasEncryptedVaultOnDisk, lifecycle } = get();
          if (lifecycle !== "ready") return;
          if (masterKey && vaultSaltB64) {
            const blob = encryptPayload(masterKey, next, "terminvox-vault:v1");
            const payload: StoredVaultPayload = { saltB64: vaultSaltB64, blob, updatedAt: Date.now() };
            if (rt.canUseGatewayProtectedApi()) {
              await rt.backend.saveEncryptedVault(payload);
              deleteLocalFallbackEncryptedVault();
            } else {
              saveLocalFallbackEncryptedVault(payload);
            }
          } else if (!hasEncryptedVaultOnDisk) {
            safeStorageSet(PLAIN_VAULT_KEY, JSON.stringify(next));
          }
          if (!opts?.skipAutoSync) {
            rt.localChangeSeq += 1;
            if (authUser && masterKey && gatewayOnline) {
              rt.scheduleAutoSync(1500);
            }
          }
        });
      rt.persistQueue = runSave;
      await runSave;
    },

    leaveMultiplayerRoom: () => {
      const url = new URL(window.location.href);
      url.searchParams.delete("room");
      window.history.replaceState({}, "", url.toString());
      const st = get();
      if (st.hasEncryptedVaultOnDisk && !st.masterKey) {
        set({ activeMultiplayerRoomId: null, lifecycle: "locked" });
      } else if (safeStorageGet(ONBOARDING_DONE_KEY) !== "1") {
        set({ activeMultiplayerRoomId: null, lifecycle: "onboarding" });
      } else {
        set({ activeMultiplayerRoomId: null });
      }
    },
  };
}
