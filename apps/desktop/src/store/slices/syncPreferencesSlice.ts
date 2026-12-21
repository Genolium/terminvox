import {
  VaultSnapshotSchema,
  compactVaultSnapshot,
  decryptPayload,
  encryptPayload,
  mergeVaultSnapshots,
  randomUuid,
  type VaultSnapshot,
} from "@terminvox/core";
import { normalizeGatewayUrl } from "@terminvox/transport";
import { collectLeafPanes } from "../splitTree";
import {
  MIXED_CONTENT_STATUS,
  isMixedContentBlocked,
  upsertTransferList,
  type StoreGet,
  type StoreRuntime,
  type StoreSet,
  type TerminvoxState,
} from "../storeTypes";
import {
  AUTOLOCK_KEY,
  CMD_HISTORY_KEY,
  COPY_ON_SELECT_KEY,
  CURSOR_BLINK_KEY,
  DEFAULT_MODEL_VALUES,
  DEFAULT_VOXAI_MODELS,
  FONT_SIZE_KEY,
  GATEWAY_URL_KEY,
  RIGHT_CLICK_PASTE_KEY,
  SYNTAX_HIGHLIGHT_KEY,
  VOXAI_STORAGE_KEY,
  safeStorageSet,
  saveSyncRevision,
  type VoxAiConfig,
} from "../vaultStorage";

type SyncPreferencesActions = Pick<
  TerminvoxState,
  | "setSection"
  | "setKeychainSubTab"
  | "setHostsViewMode"
  | "upsertTransferItem"
  | "setPaletteOpen"
  | "setShortcutsOpen"
  | "openHostModal"
  | "closeHostModal"
  | "openSettings"
  | "closeSettings"
  | "openHostInSftp"
  | "clearSftpInitialHostId"
  | "openLocationInSftp"
  | "openSftpDirInTerminal"
  | "setSyncServerUrl"
  | "syncNow"
  | "setVoxAiConfig"
  | "setTerminalFontSize"
  | "setCursorBlink"
  | "setTerminalSyntaxHighlight"
  | "setCopyOnSelect"
  | "setRightClickPaste"
  | "setAutoLockMinutes"
  | "setTouchBarForced"
>;

export function createSyncPreferencesSlice(
  set: StoreSet,
  get: StoreGet,
  rt: StoreRuntime
): SyncPreferencesActions {
  return {
    setSection: (section) =>
      set((s) => ({
        section,
        unreadTabIds:
          section === "shell" && s.activeTabId
            ? s.unreadTabIds.filter((id) => id !== s.activeTabId)
            : s.unreadTabIds,
      })),
    setKeychainSubTab: (keychainSubTab) => set({ keychainSubTab }),
    setHostsViewMode: (hostsViewMode) => set({ hostsViewMode }),
    upsertTransferItem: (item) =>
      set((s) => ({ transfers: upsertTransferList(s.transfers, item) })),
    setPaletteOpen: (paletteOpen) => set({ paletteOpen }),
    setShortcutsOpen: (shortcutsOpen) => set({ shortcutsOpen }),
    openHostModal: (hostId = null, initialTab = "host") =>
      set({ hostModalOpen: true, editingHostId: hostId, hostModalInitialTab: initialTab }),
    closeHostModal: () => set({ hostModalOpen: false, editingHostId: null, hostModalInitialTab: "host" }),
    openSettings: (tab = "account") => set({ settingsOpen: true, settingsTab: tab }),
    closeSettings: () => set({ settingsOpen: false }),

    openHostInSftp: async (hostId) => {
      set({ sftpInitialHostId: hostId, section: "sftp" });
    },
    clearSftpInitialHostId: () => set({ sftpInitialHostId: null }),

    openLocationInSftp: (sessionId) => {
      const sess = get().sessions[sessionId];
      if (!sess) return;
      const source = sess.kind === "local" ? "local" : sess.id;
      let targetPath: string;
      if (sess.kind === "local") {
        targetPath = sess.cwd && sess.cwd !== "~" ? sess.cwd : "";
      } else if (!sess.cwd || sess.cwd === "~") {
        targetPath = ".";
      } else if (sess.cwd.startsWith("~/")) {
        targetPath = `./${sess.cwd.slice(2)}`;
      } else {
        targetPath = sess.cwd;
      }
      set({
        sftpTarget: { source, path: targetPath, nonce: Date.now() },
        section: "sftp",
      });
    },

    openSftpDirInTerminal: (sessionId, remotePath) => {
      const st = get();
      const sess = st.sessions[sessionId];
      if (!sess) return;
      const ownerTab = st.tabs.find((t) => collectLeafPanes(t.root).some((p) => p.sessionId === sessionId));
      const ownerLeaf = ownerTab ? collectLeafPanes(ownerTab.root).find((p) => p.sessionId === sessionId) : undefined;
      set((s) => ({
        section: "shell",
        ...(ownerTab && ownerLeaf
          ? {
              activeTabId: ownerTab.id,
              tabs: s.tabs.map((t) => (t.id === ownerTab.id ? { ...t, activePaneId: ownerLeaf.paneId } : t)),
              unreadTabIds: s.unreadTabIds.filter((id) => id !== ownerTab.id),
            }
          : {}),
      }));
      if (sess.status === "connected" && remotePath) {
        const cleanPath = remotePath.replace(/[\x00-\x1f\x7f]/g, "");
        if (cleanPath && cleanPath !== ".") {
          rt.backend.writeTerminal(sessionId, `cd '${cleanPath.replace(/'/g, "'\\''")}'\r`);
        }
      }
    },

    setSyncServerUrl: (url) => {
      set({ syncServerUrl: url });
      const trimmed = url.trim();
      if (!trimmed) return;
      try {
        const prevOrigin = new URL(rt.backend.getBaseUrl()).origin;
        const normalized = normalizeGatewayUrl(trimmed);
        const nextOrigin = new URL(normalized).origin;
        rt.backend.setBaseUrl(normalized);
        safeStorageSet(GATEWAY_URL_KEY, normalized);
        if (prevOrigin !== nextOrigin) {
          rt.autoStartDoneKey = null;
          set({
            gatewayAuthRequired: false,
            gatewayHostLocalDisabled: false,
            authUser: null,
            authDevices: [],
            auditLogs: [],
            activeTunnels: [],
            syncStatus: "Сервер изменён — войдите в VoxSync при необходимости",
          });
        }
        if (rt.healthCheckTimer) clearTimeout(rt.healthCheckTimer);
        rt.healthCheckTimer = setTimeout(() => {
          rt.healthCheckTimer = null;
          void get().refreshGatewayHealth();
        }, 400);
      } catch {
        // User is still typing an incomplete URL
      }
    },

    syncNow: async (opts) => {
      if (rt.syncInFlight) return rt.syncInFlight;
      const st = get();
      const targetUrl = st.syncServerUrl.trim();
      if (isMixedContentBlocked(targetUrl)) {
        if (!opts?.silent) {
          set({
            gatewayOnline: false,
            syncStatus: MIXED_CONTENT_STATUS,
          });
        }
        return;
      }

      if (!st.authUser) {
        if (!opts?.silent) {
          set({ syncStatus: "Войдите в аккаунт VoxSync для облачной синхронизации." });
        }
        return;
      }

      if (!st.gatewayOnline) {
        if (opts?.silent) return;
        await get().refreshGatewayHealth();
        if (!get().gatewayOnline) {
          set({
            syncStatus: `Сервер ${targetUrl || rt.backend.getBaseUrl()} недоступен. Проверьте URL, порт и HTTPS/CORS.`,
          });
          return;
        }
      }

      if (!get().masterKey) {
        if (!opts?.silent) {
          set({ syncStatus: "Задайте мастер-пароль (Безопасность) для автосинхронизации E2EE" });
        }
        return;
      }

      const run = (async () => {
        try {
          const current = get();
          const currentKey = current.masterKey;
          if (!currentKey || !current.authUser || current.lifecycle !== "ready") return;
          const startChangeSeq = rt.localChangeSeq;
          const vaultId = current.snapshot.vaults[0]?.id || "vault_personal";
          const sinceRev = current.syncRevision;

          const pulled = await rt.backend.syncPull(vaultId, sinceRev);
          if (get().lifecycle !== "ready" || get().masterKey !== currentKey) return;

          let merged = get().snapshot;
          if (Object.keys(rt.pendingCommandHistoryMeta).length > 0) {
            const curHistory = get().commandHistory;
            const baseMeta = merged.commandHistoryMeta ?? {};
            const nextMeta: Record<string, string> = {};
            for (const c of curHistory) {
              const hlc = rt.pendingCommandHistoryMeta[c] ?? baseMeta[c];
              if (hlc) nextMeta[c] = hlc;
            }
            merged = { ...merged, commandHistory: curHistory, commandHistoryMeta: nextMeta };
          }
          let pulledAny = false;
          let latestRemoteSnap: VaultSnapshot | null = null;
          const nowMs = Date.now();
          for (const env of pulled.envelopes) {
            try {
              let decrypted: VaultSnapshot;
              try {
                decrypted = decryptPayload<VaultSnapshot>(
                  currentKey,
                  env.blob,
                  `${vaultId}:${env.recordId}:v2`
                );
              } catch {
                decrypted = decryptPayload<VaultSnapshot>(
                  currentKey,
                  env.blob,
                  `${vaultId}:${env.recordId}:${env.revision}`
                );
              }
              const parsedSnap = VaultSnapshotSchema.parse(decrypted);
              merged = mergeVaultSnapshots(merged, parsedSnap, nowMs);
              latestRemoteSnap = parsedSnap;
              pulledAny = true;
            } catch {
              // Skip envelopes from other key epochs or invalid schemas
            }
          }

          merged = compactVaultSnapshot(merged, nowMs);

          let nextRev = Math.max(sinceRev, pulled.latestRevision);
          const mergedChangedFromRemote =
            latestRemoteSnap !== null &&
            JSON.stringify(merged) !== JSON.stringify(compactVaultSnapshot(latestRemoteSnap, nowMs));
          const hasUnsyncedLocalChanges = startChangeSeq > rt.lastSyncedChangeSeq;
          const shouldPush =
            hasUnsyncedLocalChanges ||
            (sinceRev === 0 && pulled.latestRevision === 0) ||
            mergedChangedFromRemote;

          if (shouldPush) {
            if (get().lifecycle !== "ready" || get().masterKey !== currentKey) return;
            const pushRev = nextRev + 1;
            const recordId = `snap_${randomUuid().slice(0, 12)}`;
            const blob = encryptPayload(currentKey, merged, `${vaultId}:${recordId}:v2`);
            const push = await rt.backend.syncPush(vaultId, {
              vaultId,
              recordId,
              revision: pushRev,
              hlc: `${Date.now()}:0:desktop`,
              blob,
            });
            if (get().lifecycle !== "ready" || get().masterKey !== currentKey) return;
            nextRev = Math.max(nextRev, push.revision);
          }

          if (get().lifecycle !== "ready" || get().masterKey !== currentKey) return;
          rt.lastSyncedChangeSeq = Math.max(rt.lastSyncedChangeSeq, startChangeSeq);
          if (pulledAny) {
            const latestSnap = get().snapshot;
            const finalMerged = compactVaultSnapshot(mergeVaultSnapshots(latestSnap, merged, nowMs), nowMs);
            await get().persistSnapshot(finalMerged, { skipAutoSync: true });
            if (get().lifecycle !== "ready" || get().masterKey !== currentKey) return;
            const mergedHistory = finalMerged.commandHistory ?? [];
            set({ commandHistory: mergedHistory });
            if (!get().masterKey && !get().hasEncryptedVaultOnDisk) {
              safeStorageSet(CMD_HISTORY_KEY, JSON.stringify(mergedHistory));
            }
          }

          saveSyncRevision(current.authUser.id, nextRev);
          const timeStr = new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit" }).format(new Date());
          set({
            syncRevision: nextRev,
            syncStatus: `Автосинхронизация · rev ${nextRev} (${timeStr})`,
          });
          if (rt.localChangeSeq > startChangeSeq) {
            rt.scheduleAutoSync(800);
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const isAuthErr = /401|unauth|авториз|токен/i.test(msg);
          if (isAuthErr) {
            set({
              syncStatus: "Токен не найден на сервере — нажмите «Выйти» и войдите заново.",
            });
          } else {
            set({
              gatewayOnline: false,
              syncStatus: opts?.silent
                ? "Ожидание сервера синхронизации..."
                : `Не удалось подключиться к ${get().syncServerUrl}: ${msg}`,
            });
          }
        }
      })();

      rt.syncInFlight = run;
      try {
        await run;
      } finally {
        rt.syncInFlight = null;
      }
    },

    setVoxAiConfig: (cfg) =>
      set((s) => {
        const nextProvider = cfg.provider ?? s.voxAiConfig.provider;
        let nextModel = cfg.model !== undefined ? cfg.model : s.voxAiConfig.model;
        if (cfg.provider && cfg.provider !== s.voxAiConfig.provider && cfg.model === undefined) {
          const curTrimmed = s.voxAiConfig.model.trim();
          if (!curTrimmed || DEFAULT_MODEL_VALUES.has(curTrimmed)) {
            nextModel = DEFAULT_VOXAI_MODELS[nextProvider];
          }
        }
        const next: VoxAiConfig = {
          ...s.voxAiConfig,
          ...cfg,
          provider: nextProvider,
          model: nextModel,
        };
        const encryptActive = Boolean(s.masterKey || s.hasEncryptedVaultOnDisk);
        safeStorageSet(VOXAI_STORAGE_KEY, JSON.stringify(encryptActive ? { ...next, apiKey: "" } : next));
        return { voxAiConfig: next };
      }),

    setTerminalFontSize: (terminalFontSize) => {
      const clamped = Math.max(11, Math.min(22, terminalFontSize));
      safeStorageSet(FONT_SIZE_KEY, String(clamped));
      set({ terminalFontSize: clamped });
    },

    setCursorBlink: (cursorBlink) => {
      safeStorageSet(CURSOR_BLINK_KEY, cursorBlink ? "1" : "0");
      set({ cursorBlink });
    },

    setTerminalSyntaxHighlight: (terminalSyntaxHighlight) => {
      safeStorageSet(SYNTAX_HIGHLIGHT_KEY, terminalSyntaxHighlight ? "1" : "0");
      set({ terminalSyntaxHighlight });
    },

    setCopyOnSelect: (copyOnSelect) => {
      safeStorageSet(COPY_ON_SELECT_KEY, copyOnSelect ? "1" : "0");
      set({ copyOnSelect });
    },

    setRightClickPaste: (rightClickPaste) => {
      safeStorageSet(RIGHT_CLICK_PASTE_KEY, rightClickPaste ? "1" : "0");
      set({ rightClickPaste });
    },

    setAutoLockMinutes: (autoLockMinutes) => {
      safeStorageSet(AUTOLOCK_KEY, String(autoLockMinutes));
      set({ autoLockMinutes });
    },

    setTouchBarForced: (touchBarForced) => set({ touchBarForced }),
  };
}
