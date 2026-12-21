import type { TerminalServerEvent } from "@terminvox/transport";
import { collectLeafPanes, type WorkspaceTab } from "./splitTree";
import { appendSessionBuffer, extractCwdFromTerminalData, notifySessionListeners } from "./sessionBuffer";
import { upsertTransferList, type StoreGet, type StoreRuntime, type StoreSet, type TransferProgressItem } from "./storeTypes";

export function subscribeGatewayEvents(set: StoreSet, get: StoreGet, rt: StoreRuntime): void {
  if (rt.eventSubscribed) return;
  rt.eventSubscribed = true;
  rt.backend.onEvent((ev: TerminalServerEvent) => {
    if (ev.type === "data") {
      const st = get();
      if (st.lifecycle === "ready") {
        appendSessionBuffer(ev.sessionId, ev.data);
      }
      const nextCwd = extractCwdFromTerminalData(ev.data);
      const cur = st.sessions[ev.sessionId];
      const cwdChanged = Boolean(nextCwd && cur && cur.cwd !== nextCwd);
      let ownerTab: WorkspaceTab | undefined;
      let shouldMarkUnread = false;
      if (st.lifecycle === "ready" && (st.section !== "shell" || st.tabs.length > 1)) {
        ownerTab = st.tabs.find((t) => collectLeafPanes(t.root).some((p) => p.sessionId === ev.sessionId));
        shouldMarkUnread = Boolean(
          ownerTab &&
            (st.section !== "shell" || ownerTab.id !== st.activeTabId) &&
            !st.unreadTabIds.includes(ownerTab.id)
        );
      }
      if (cwdChanged || shouldMarkUnread) {
        set((s) => {
          const liveCur = s.sessions[ev.sessionId];
          const updateCwd = Boolean(nextCwd && liveCur && liveCur.cwd !== nextCwd);
          const liveAddUnread = Boolean(
            shouldMarkUnread &&
              ownerTab &&
              (s.section !== "shell" || ownerTab.id !== s.activeTabId) &&
              !s.unreadTabIds.includes(ownerTab.id)
          );
          if (!updateCwd && !liveAddUnread) return s;
          return {
            sessions:
              updateCwd && liveCur
                ? { ...s.sessions, [ev.sessionId]: { ...liveCur, cwd: nextCwd as string } }
                : s.sessions,
            unreadTabIds: liveAddUnread && ownerTab ? [...s.unreadTabIds, ownerTab.id] : s.unreadTabIds,
          };
        });
      }
      notifySessionListeners(ev.sessionId, ev.data);
    } else if (ev.type === "exit") {
      set((s) => {
        const cur = s.sessions[ev.sessionId];
        if (!cur) return s;
        const ownerTab = s.tabs.find((t) => collectLeafPanes(t.root).some((p) => p.sessionId === ev.sessionId));
        const shouldMarkUnread =
          s.lifecycle === "ready" &&
          ownerTab &&
          (s.section !== "shell" || ownerTab.id !== s.activeTabId) &&
          !s.unreadTabIds.includes(ownerTab.id);
        return {
          sessions: {
            ...s.sessions,
            [ev.sessionId]: { ...cur, status: "closed" },
          },
          unreadTabIds: shouldMarkUnread && ownerTab ? [...s.unreadTabIds, ownerTab.id] : s.unreadTabIds,
        };
      });
    } else if (ev.type === "error") {
      set((s) => {
        const cur = s.sessions[ev.sessionId];
        if (!cur) return s;
        return {
          sessions: {
            ...s.sessions,
            [ev.sessionId]: { ...cur, status: "error", errorMessage: ev.message },
          },
        };
      });
    } else if (ev.type === "transfer") {
      set((s) => {
        const item: TransferProgressItem = {
          transferId: ev.transferId,
          fileName: ev.fileName,
          bytesSent: ev.bytesSent,
          totalBytes: ev.totalBytes,
          ...(typeof ev.filesDone === "number" ? { filesDone: ev.filesDone } : {}),
          ...(typeof ev.totalFiles === "number" ? { totalFiles: ev.totalFiles } : {}),
          status: ev.status,
        };
        return { transfers: upsertTransferList(s.transfers, item) };
      });
    } else if (ev.type === "sync-update") {
      const st = get();
      if (st.lifecycle === "ready" && st.authUser && st.masterKey && ev.revision > st.syncRevision) {
        rt.scheduleAutoSync(250);
      }
    } else if (ev.type === "ws-status" && ev.status === "connected") {
      set({ gatewayOnline: true, gatewayError: null });
      const st = get();
      if (st.lifecycle === "ready") {
        void st.refreshTunnels();
        if (st.authUser && st.masterKey) {
          rt.scheduleAutoSync(400);
        }
      }
    } else if (ev.type === "ws-status" && ev.status === "disconnected") {
      set({ gatewayOnline: false });
    } else if (ev.type === "auth-error") {
      rt.backend.setAuthToken(null);
      set({
        authUser: null,
        authDevices: [],
        syncStatus: "Сессия отозвана или истекла — войдите снова в Настройках",
      });
    }
  });
}
