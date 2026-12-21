import {
  extractSnippetParams,
  parseQuickConnect,
  randomUuid,
  renderSnippet,
  resolveEffectiveHostConfig,
  tickHlc,
  type HostConfig,
  type KnownHostRecord,
} from "@terminvox/core";
import {
  appendTreeNode,
  collectLeafPanes,
  removeTreePane,
  replaceLeafSession,
  updateSplitNodeRatio,
  type WorkspaceTab,
} from "../splitTree";
import {
  clearSessionBuffer,
  emitBufferedChunkToListeners,
  getSessionBuffer,
  getSessionBufferLength,
} from "../sessionBuffer";
import type { LiveSession, StoreGet, StoreRuntime, StoreSet, TerminvoxState } from "../storeTypes";
import { MAX_JUMP_HOPS } from "../vaultStorage";

type SessionsTunnelsActions = Pick<
  TerminvoxState,
  | "openLocalShell"
  | "openHostSession"
  | "openQuickConnect"
  | "reconnectSession"
  | "submitPendingCredentials"
  | "launchWorkspacePreset"
  | "setActiveTab"
  | "renameTab"
  | "duplicateSession"
  | "closeTab"
  | "splitPane"
  | "closePane"
  | "setActivePane"
  | "updateSplitRatio"
  | "toggleBroadcast"
  | "setBroadcastSessionIncluded"
  | "stopBroadcast"
  | "sendTerminalInput"
  | "setSessionTheme"
  | "startTunnel"
  | "stopTunnel"
  | "restartTunnel"
  | "toggleTunnel"
  | "refreshTunnels"
  | "startAutoStartTunnels"
>;

export function createSessionsTunnelsSlice(
  set: StoreSet,
  get: StoreGet,
  rt: StoreRuntime
): SessionsTunnelsActions {
  const placeSessionInWorkspace = (
    session: LiveSession,
    tabTitle: string,
    opts?: { inSplit?: "vertical" | "horizontal"; targetPaneId?: string; switchToShell?: boolean }
  ): { tabId: string; paneId: string } => {
    const paneId = opts?.targetPaneId || `pane_${randomUuid().slice(0, 8)}`;
    const switchToShell = opts?.switchToShell !== false;

    let resultingTabId = "";
    let replacedSessionId: string | undefined;
    set((s) => {
      const activeTab = s.tabs.find((t) => t.id === s.activeTabId) ?? s.tabs[0];

      // Replace existing leaf pane (used by reconnect / submitting credentials)
      if (opts?.targetPaneId) {
        const targetTab = s.tabs.find((t) => collectLeafPanes(t.root).some((p) => p.paneId === opts.targetPaneId));
        if (targetTab) {
          const prevLeaf = collectLeafPanes(targetTab.root).find((p) => p.paneId === opts.targetPaneId);
          replacedSessionId = prevLeaf?.sessionId;
          const updatedRoot = replaceLeafSession(targetTab.root, opts.targetPaneId, session.id);
          resultingTabId = targetTab.id;
          const nextSessions = { ...s.sessions, [session.id]: session };
          if (replacedSessionId && replacedSessionId !== session.id) {
            delete nextSessions[replacedSessionId];
          }
          const nextBroadcastIds =
            replacedSessionId && replacedSessionId !== session.id
              ? s.broadcastSessionIds.map((id) => (id === replacedSessionId ? session.id : id))
              : s.broadcastSessionIds;
          return {
            section: switchToShell ? "shell" : s.section,
            paletteOpen: false,
            tabs: s.tabs.map((t) => (t.id === targetTab.id ? { ...t, root: updatedRoot, activePaneId: paneId } : t)),
            sessions: nextSessions,
            broadcastSessionIds: nextBroadcastIds,
          };
        }
      }

      // Split explicitly requested inside current active tab
      if (opts?.inSplit && activeTab) {
        const nextRoot = appendTreeNode(activeTab.root, activeTab.activePaneId, opts.inSplit, {
          kind: "leaf",
          paneId,
          sessionId: session.id,
        });
        resultingTabId = activeTab.id;
        const tabSessionIds = new Set(collectLeafPanes(activeTab.root).map((p) => p.sessionId));
        const shouldBroadcast =
          s.broadcastEnabled &&
          s.broadcastSessionIds.some((id) => tabSessionIds.has(id)) &&
          !s.broadcastSessionIds.includes(session.id);
        return {
          section: switchToShell ? "shell" : s.section,
          paletteOpen: false,
          tabs: s.tabs.map((t) =>
            t.id === activeTab.id ? { ...t, title: `${t.title} + ${tabTitle}`, root: nextRoot, activePaneId: paneId } : t
          ),
          sessions: { ...s.sessions, [session.id]: session },
          broadcastSessionIds: shouldBroadcast ? [...s.broadcastSessionIds, session.id] : s.broadcastSessionIds,
        };
      }

      // Default: always open a clean single-pane tab
      const newTabId = `tab_${randomUuid().slice(0, 8)}`;
      resultingTabId = newTabId;
      const newTab: WorkspaceTab = {
        id: newTabId,
        title: tabTitle,
        root: { kind: "leaf", paneId, sessionId: session.id },
        activePaneId: paneId,
      };

      return {
        section: switchToShell ? "shell" : s.section,
        paletteOpen: false,
        activeTabId: newTabId,
        tabs: [...s.tabs, newTab],
        sessions: { ...s.sessions, [session.id]: session },
      };
    });
    if (replacedSessionId && replacedSessionId !== session.id) {
      clearSessionBuffer(replacedSessionId);
    }

    return { tabId: resultingTabId, paneId };
  };

  return {
    openLocalShell: async (shell = "auto", opts) => {
      const sessionId = `sess_${randomUuid().slice(0, 8)}`;
      const defaultThemeId = get().snapshot.defaultThemeId;
      const title = shell === "auto" ? "Local Shell" : `Local (${shell})`;

      const newSession: LiveSession = {
        id: sessionId,
        title,
        kind: "local",
        shellProfile: shell,
        environment: "local",
        themeId: defaultThemeId,
        status: "connecting",
        rttMs: 0,
        cwd: "",
        routeLabel: "Локальный хост (PTY / Shell)",
      };

      placeSessionInWorkspace(newSession, title, {
        inSplit: opts?.inSplit,
        targetPaneId: opts?.targetPaneId,
      });

      try {
        const info = await rt.backend.openLocalShell({ sessionId, shell });
        if (!get().sessions[sessionId]) {
          void rt.backend.closeSession(sessionId).catch(() => {});
          clearSessionBuffer(sessionId);
          return sessionId;
        }
        if (getSessionBufferLength(sessionId) === 0 && info.initialBuffer) {
          emitBufferedChunkToListeners(sessionId, info.initialBuffer);
        }
        set((s) => {
          const cur = s.sessions[sessionId];
          if (!cur) return s;
          return {
            sessions: {
              ...s.sessions,
              [sessionId]: {
                ...cur,
                status: "connected",
                cwd: info.cwd || cur.cwd,
                osHint: info.osHint,
              },
            },
          };
        });
      } catch (err) {
        set((s) => {
          const cur = s.sessions[sessionId];
          if (!cur) return s;
          return {
            sessions: {
              ...s.sessions,
              [sessionId]: {
                ...cur,
                status: "error",
                errorMessage: err instanceof Error ? err.message : String(err),
              },
            },
          };
        });
      }
      return sessionId;
    },

    openHostSession: async (host, opts) => {
      const snap = get().snapshot;
      const groupsMap = new Map(snap.groups.map((g) => [g.id, g]));
      const idsMap = new Map(snap.identities.map((i) => [i.id, i]));
      const keysMap = new Map(snap.keys.map((k) => [k.id, k]));
      const eff = resolveEffectiveHostConfig(host, groupsMap, idsMap, keysMap, snap.defaultThemeId);

      const sessionId = `sess_${randomUuid().slice(0, 8)}`;
      const hostsById = new Map(snap.hosts.map((h) => [h.id, h]));
      const jumpLabels: string[] = [];
      const visitedRoute = new Set<string>([host.id]);
      let curJumpId = eff.jumpHostId;
      while (curJumpId && jumpLabels.length < MAX_JUMP_HOPS && !visitedRoute.has(curJumpId)) {
        const jHost = hostsById.get(curJumpId);
        if (!jHost || jHost.deleted) break;
        visitedRoute.add(curJumpId);
        jumpLabels.push(jHost.label);
        const jEff = resolveEffectiveHostConfig(jHost, groupsMap, idsMap, keysMap, snap.defaultThemeId);
        curJumpId = jEff.jumpHostId;
      }

      const effectivePassword = opts?.oneTimePassword ?? eff.password;
      const effectivePassphrase = opts?.oneTimePassphrase ?? eff.passphrase;
      const hasAnyAuth = Boolean(effectivePassword || eff.privateKeyPem);

      const sessionTitle = `${eff.username}@${host.label}`;
      // Never retain plaintext password inside in-memory LiveSession records (keeps lockVault clean)
      const sanitizedHostMeta: HostConfig = { ...host, password: undefined };
      const newSession: LiveSession = {
        id: sessionId,
        title: sessionTitle,
        hostId: host.id,
        hostConfig: sanitizedHostMeta,
        kind: "ssh",
        environment: host.environment,
        themeId: eff.themeId,
        status: hasAnyAuth ? "connecting" : "awaiting-credentials",
        cwd: "~",
        routeLabel:
          jumpLabels.length > 0
            ? `Локальный ПК -> ${jumpLabels.reverse().join(" -> ")} -> ${host.address}:${host.port}`
            : `${host.address}:${host.port}`,
        pendingAuthHost: hasAnyAuth ? undefined : sanitizedHostMeta,
      };

      placeSessionInWorkspace(newSession, host.label, {
        inSplit: opts?.inSplit,
        targetPaneId: opts?.targetPaneId,
        switchToShell: opts?.switchToShell,
      });

      if (!hasAnyAuth) {
        return sessionId;
      }

      try {
        const known = snap.knownHosts.find((k) => !k.deleted && k.host === host.address && k.port === host.port);
        const trustOnFirstUse = opts?.trustCurrentKey ?? !known;
        const sshHost = rt.buildSshHostPayload(host, trustOnFirstUse, {
          password: effectivePassword,
          passphrase: effectivePassphrase,
        });
        const info = await rt.backend.openSsh({ sessionId, host: sshHost, cols: 120, rows: 34 });
        if (!get().sessions[sessionId] || get().lifecycle !== "ready") {
          void rt.backend.closeSession(sessionId).catch(() => {});
          clearSessionBuffer(sessionId);
          return sessionId;
        }
        if (getSessionBuffer(sessionId).length === 0 && info.initialBuffer) {
          emitBufferedChunkToListeners(sessionId, info.initialBuffer);
        }

        if (info.fingerprintSha256 && (!known || opts?.trustCurrentKey)) {
          const now = Date.now();
          const nextKnown: KnownHostRecord = {
            id: known?.id ?? `kh_${randomUuid().slice(0, 8)}`,
            host: host.address,
            port: host.port,
            keyType: info.keyType || "ssh-ed25519",
            fingerprintSha256: info.fingerprintSha256,
            publicKeyBase64: "",
            firstSeenAt: known?.firstSeenAt ?? now,
            lastSeenAt: now,
            updatedAt: now,
            hlc: `${now}:0:desktop`,
          };
          const freshSnap = get().snapshot;
          const filtered = freshSnap.knownHosts.filter((k) => k.id !== nextKnown.id);
          await get().persistSnapshot({ ...freshSnap, knownHosts: [nextKnown, ...filtered] });
        }

        // Update lastConnectedAt on saved hosts
        const currentSnap = get().snapshot;
        if (currentSnap.hosts.some((h) => h.id === host.id)) {
          const connectedNow = Date.now();
          const updatedHosts = currentSnap.hosts.map((h) =>
            h.id === host.id
              ? {
                  ...h,
                  lastConnectedAt: connectedNow,
                  updatedAt: connectedNow,
                  hlc: tickHlc(h.hlc, connectedNow, "desktop"),
                }
              : h
          );
          void get().persistSnapshot({ ...currentSnap, hosts: updatedHosts }).catch(() => {});
        }

        void rt.backend.appendAuditLog("ssh.connect", `${eff.username}@${host.address}:${host.port}`).catch(() => {});

        set((s) => {
          const cur = s.sessions[sessionId];
          if (!cur) return s;
          return {
            sessions: {
              ...s.sessions,
              [sessionId]: {
                ...cur,
                status: "connected",
                rttMs: info.rttMs,
                cwd: info.cwd ?? cur.cwd,
                osHint: info.osHint,
                fingerprintSha256: info.fingerprintSha256,
              },
            },
          };
        });

        // Auto-execute startup snippet once connected when all params have defaults or none
        if (eff.startupSnippetId) {
          const startupSnip = get().snapshot.snippets.find(
            (sn) => !sn.deleted && sn.id === eff.startupSnippetId
          );
          if (startupSnip) {
            const reqParams = extractSnippetParams(startupSnip.script);
            const allResolved = reqParams.every((p) => Boolean(p.defaultValue));
            if (allResolved) {
              const rendered = renderSnippet(startupSnip.script, {}, { ...host, username: eff.username }).trimEnd();
              if (rendered) {
                setTimeout(() => {
                  const cur = get().sessions[sessionId];
                  if (cur && cur.status === "connected") {
                    rt.backend.writeTerminal(sessionId, `${rendered}\r`);
                  }
                }, 120);
              }
            }
          }
        }
      } catch (err) {
        const e = err as Error & { code?: string; fingerprintSha256?: string };
        const isMitm = e.code === "HOST_KEY_MISMATCH" || e.code === "HOST_KEY_UNKNOWN";
        set((s) => {
          const cur = s.sessions[sessionId];
          if (!cur) return s;
          return {
            sessions: {
              ...s.sessions,
              [sessionId]: {
                ...cur,
                status: "error",
                errorMessage: e.message,
                pendingMitmCheck:
                  isMitm && e.fingerprintSha256
                    ? {
                        host: sanitizedHostMeta,
                        fingerprintSha256: e.fingerprintSha256,
                        isMismatch: e.code === "HOST_KEY_MISMATCH",
                      }
                    : undefined,
              },
            },
          };
        });
      }
      return sessionId;
    },

    openQuickConnect: async (input) => {
      const parsed = parseQuickConnect(input);
      if (!parsed) return;
      set({ paletteOpen: false });
      if (parsed.protocol === "local") {
        const rawProfile = parsed.address.trim().toLowerCase();
        const shellProfile: "auto" | "pwsh" | "cmd" | "wsl" | "bash" | "zsh" =
          rawProfile === "powershell" || rawProfile === "pwsh"
            ? "pwsh"
            : rawProfile === "cmd" || rawProfile === "wsl" || rawProfile === "bash" || rawProfile === "zsh"
              ? rawProfile
              : "auto";
        await get().openLocalShell(shellProfile);
        return;
      }
      const draft: HostConfig = {
        id: `quick_${Date.now()}`,
        vaultId: get().snapshot.vaults[0]?.id ?? "vault_personal",
        groupId: null,
        label: parsed.address,
        address: parsed.address,
        port: parsed.port,
        protocol: "ssh",
        environment: "dev",
        tags: ["quick-connect"],
        notes: "",
        username: parsed.username || "root",
        legacyKex: false,
        agentForwarding: false,
        keepAliveSec: 15,
        updatedAt: Date.now(),
        hlc: `${Date.now()}:0:desktop`,
      };
      await get().openHostSession(draft);
    },

    reconnectSession: async (paneId) => {
      const { tabs, sessions, snapshot } = get();
      const tab = tabs.find((t) => collectLeafPanes(t.root).some((l) => l.paneId === paneId));
      const leaf = tab ? collectLeafPanes(tab.root).find((l) => l.paneId === paneId) : undefined;
      const oldSession = leaf ? sessions[leaf.sessionId] : undefined;
      if (!oldSession) return;

      await rt.backend.closeSession(oldSession.id).catch(() => {});
      clearSessionBuffer(oldSession.id);
      if (oldSession.kind === "local") {
        await get().openLocalShell(oldSession.shellProfile ?? "auto", { targetPaneId: paneId });
      } else {
        const liveHost =
          (oldSession.hostId ? snapshot.hosts.find((h) => h.id === oldSession.hostId && !h.deleted) : undefined) ??
          oldSession.hostConfig;
        if (liveHost) {
          await get().openHostSession(liveHost, { targetPaneId: paneId });
        }
      }
    },

    submitPendingCredentials: async (paneId, creds) => {
      const { tabs, sessions, snapshot } = get();
      const tab = tabs.find((t) => collectLeafPanes(t.root).some((l) => l.paneId === paneId));
      const leaf = tab ? collectLeafPanes(tab.root).find((l) => l.paneId === paneId) : undefined;
      const oldSession = leaf ? sessions[leaf.sessionId] : undefined;
      const baseHost =
        (oldSession?.hostId ? snapshot.hosts.find((h) => h.id === oldSession.hostId && !h.deleted) : undefined) ??
        oldSession?.pendingAuthHost ??
        oldSession?.hostConfig;
      if (!baseHost) return;

      const effectiveKeyId = creds.keyId || baseHost.keyId;
      const selectedKey = effectiveKeyId
        ? snapshot.keys.find((k) => !k.deleted && k.id === effectiveKeyId)
        : undefined;

      if (selectedKey) {
        let targetHost: HostConfig = { ...baseHost, keyId: selectedKey.id };
        if (creds.saveToHost && snapshot.hosts.some((h) => h.id === baseHost.id)) {
          targetHost = await get().upsertHost(targetHost);
        }
        await get().openHostSession(targetHost, {
          targetPaneId: paneId,
          oneTimePassphrase: creds.password || undefined,
        });
        return;
      }

      let targetHost: HostConfig = {
        ...baseHost,
        password: creds.password ?? baseHost.password,
      };
      if (creds.saveToHost && snapshot.hosts.some((h) => h.id === baseHost.id)) {
        targetHost = await get().upsertHost(targetHost);
      }
      await get().openHostSession(targetHost, {
        targetPaneId: paneId,
        oneTimePassword: creds.password,
      });
    },

    launchWorkspacePreset: async (preset) => {
      const hostsMap = new Map(get().snapshot.hosts.map((h) => [h.id, h]));
      const targets = preset.hostIds.map((id) => hostsMap.get(id)).filter((h): h is HostConfig => Boolean(h && !h.deleted));
      if (targets.length === 0) return;

      await get().openHostSession(targets[0]);
      for (let i = 1; i < targets.length; i++) {
        await get().openHostSession(targets[i], {
          inSplit: preset.layout === "split-h" ? "horizontal" : "vertical",
        });
      }
    },

    setActiveTab: (activeTabId) =>
      set((s) => ({
        activeTabId,
        section: "shell",
        unreadTabIds: s.unreadTabIds.filter((id) => id !== activeTabId),
      })),

    renameTab: (tabId, title) => {
      const clean = title.trim().slice(0, 64);
      if (!clean) return;
      set((s) => ({
        tabs: s.tabs.map((t) => (t.id === tabId ? { ...t, title: clean } : t)),
      }));
    },

    duplicateSession: async (sessionId) => {
      const { sessions, snapshot } = get();
      const sess = sessions[sessionId];
      if (!sess) return;
      if (sess.kind === "local") {
        await get().openLocalShell(sess.shellProfile ?? "auto");
        return;
      }
      const liveHost =
        (sess.hostId ? snapshot.hosts.find((h) => h.id === sess.hostId && !h.deleted) : undefined) ??
        sess.hostConfig;
      if (liveHost) {
        await get().openHostSession(liveHost);
      }
    },

    closeTab: async (tabId) => {
      const tab = get().tabs.find((t) => t.id === tabId);
      if (!tab) return;
      const leaves = collectLeafPanes(tab.root);
      const closedIds = new Set(leaves.map((l) => l.sessionId));
      for (const leaf of leaves) {
        clearSessionBuffer(leaf.sessionId);
      }
      // Optimistically remove tab and sessions so slow/offline gateways never block UI
      set((s) => {
        const nextTabs = s.tabs.filter((t) => t.id !== tabId);
        const nextSessions = { ...s.sessions };
        for (const leaf of leaves) {
          delete nextSessions[leaf.sessionId];
        }
        const nextActiveId =
          s.activeTabId === tabId ? (nextTabs[nextTabs.length - 1]?.id ?? null) : s.activeTabId;
        const nextBroadcastIds = s.broadcastSessionIds.filter((id) => !closedIds.has(id));
        return {
          tabs: nextTabs,
          activeTabId: nextActiveId,
          unreadTabIds: s.unreadTabIds.filter((id) => id !== tabId),
          sessions: nextSessions,
          broadcastSessionIds: nextBroadcastIds,
          broadcastEnabled: nextBroadcastIds.length > 0 ? s.broadcastEnabled : false,
        };
      });
      await Promise.allSettled(leaves.map((leaf) => rt.backend.closeSession(leaf.sessionId).catch(() => {})));
    },

    splitPane: async (paneId, dir) => {
      const st = get();
      const targetTab = st.tabs.find((t) => collectLeafPanes(t.root).some((p) => p.paneId === paneId));
      const targetLeaf = targetTab
        ? collectLeafPanes(targetTab.root).find((p) => p.paneId === paneId)
        : undefined;
      const oldSession = targetLeaf ? st.sessions[targetLeaf.sessionId] : undefined;
      if (targetTab) {
        set((s) => ({
          tabs: s.tabs.map((t) => (t.id === targetTab.id ? { ...t, activePaneId: paneId } : t)),
        }));
      }
      if (oldSession?.kind === "ssh") {
        const liveHost =
          (oldSession.hostId
            ? st.snapshot.hosts.find((h) => h.id === oldSession.hostId && !h.deleted)
            : undefined) ?? oldSession.hostConfig;
        if (liveHost) {
          await get().openHostSession(liveHost, { inSplit: dir });
          return;
        }
      }
      await get().openLocalShell(oldSession?.shellProfile ?? "auto", { inSplit: dir });
    },

    closePane: async (paneId) => {
      const initialTab = get().tabs.find((t) => collectLeafPanes(t.root).some((p) => p.paneId === paneId));
      if (!initialTab) return;

      const target = collectLeafPanes(initialTab.root).find((p) => p.paneId === paneId);
      if (target) {
        clearSessionBuffer(target.sessionId);
      }

      // Optimistically update pane tree before waiting on gateway close
      set((s) => {
        const curTab = s.tabs.find((t) => collectLeafPanes(t.root).some((p) => p.paneId === paneId));
        if (!curTab) return s;
        const nextRoot = removeTreePane(curTab.root, paneId);
        const nextSessions = { ...s.sessions };
        if (target) delete nextSessions[target.sessionId];
        const nextBroadcastIds = target
          ? s.broadcastSessionIds.filter((id) => id !== target.sessionId)
          : s.broadcastSessionIds;

        if (!nextRoot) {
          const nextTabs = s.tabs.filter((t) => t.id !== curTab.id);
          return {
            tabs: nextTabs,
            activeTabId:
              s.activeTabId === curTab.id ? (nextTabs[nextTabs.length - 1]?.id ?? null) : s.activeTabId,
            unreadTabIds: s.unreadTabIds.filter((id) => id !== curTab.id),
            sessions: nextSessions,
            broadcastSessionIds: nextBroadcastIds,
            broadcastEnabled: nextBroadcastIds.length > 0 ? s.broadcastEnabled : false,
          };
        }

        const remaining = collectLeafPanes(nextRoot);
        return {
          tabs: s.tabs.map((t) =>
            t.id === curTab.id
              ? {
                  ...t,
                  root: nextRoot,
                  activePaneId: remaining.some((p) => p.paneId === t.activePaneId)
                    ? t.activePaneId
                    : remaining[0].paneId,
                }
              : t
          ),
          sessions: nextSessions,
          broadcastSessionIds: nextBroadcastIds,
          broadcastEnabled: nextBroadcastIds.length > 0 ? s.broadcastEnabled : false,
        };
      });
      if (target) {
        await rt.backend.closeSession(target.sessionId).catch(() => {});
      }
    },

    setActivePane: (paneId) =>
      set((s) => {
        let changed = false;
        const nextTabs = s.tabs.map((t) => {
          if (t.activePaneId === paneId) return t;
          if (!collectLeafPanes(t.root).some((p) => p.paneId === paneId)) return t;
          changed = true;
          return { ...t, activePaneId: paneId };
        });
        return changed ? { tabs: nextTabs } : s;
      }),

    updateSplitRatio: (tabId, splitId, ratio) =>
      set((s) => ({
        tabs: s.tabs.map((t) => (t.id === tabId ? { ...t, root: updateSplitNodeRatio(t.root, splitId, ratio) } : t)),
      })),

    toggleBroadcast: () =>
      set((s) => {
        const activeTab = s.tabs.find((t) => t.id === s.activeTabId);
        const targetIds = activeTab ? collectLeafPanes(activeTab.root).map((p) => p.sessionId) : [];
        return {
          broadcastEnabled: !s.broadcastEnabled,
          broadcastSessionIds: !s.broadcastEnabled ? targetIds : [],
        };
      }),

    setBroadcastSessionIncluded: (sessionId, included) =>
      set((s) => {
        const nextIds = included
          ? s.broadcastSessionIds.includes(sessionId)
            ? s.broadcastSessionIds
            : [...s.broadcastSessionIds, sessionId]
          : s.broadcastSessionIds.filter((id) => id !== sessionId);
        return {
          broadcastSessionIds: nextIds,
          broadcastEnabled: nextIds.length > 0 ? s.broadcastEnabled : false,
        };
      }),

    stopBroadcast: () => set({ broadcastEnabled: false, broadcastSessionIds: [] }),

    sendTerminalInput: (sessionId, data) => {
      const { broadcastEnabled, broadcastSessionIds } = get();
      if (broadcastEnabled && broadcastSessionIds.length > 0 && broadcastSessionIds.includes(sessionId)) {
        for (const id of broadcastSessionIds) {
          rt.backend.writeTerminal(id, data);
        }
      } else {
        rt.backend.writeTerminal(sessionId, data);
      }
    },

    setSessionTheme: (sessionId, themeId) => {
      set((s) => {
        const cur = s.sessions[sessionId];
        if (!cur) return s;
        return {
          sessions: { ...s.sessions, [sessionId]: { ...cur, themeId } },
        };
      });
    },

    startTunnel: async (rule) => {
      const snap = get().snapshot;
      const host = snap.hosts.find((h) => h.id === rule.hostId && !h.deleted);
      if (!host) throw new Error("Целевой хост для туннеля не найден");
      const known = snap.knownHosts.find((k) => !k.deleted && k.host === host.address && k.port === host.port);
      await rt.backend.startTunnel(rule, rt.buildSshHostPayload(host, !known));
      await get().refreshTunnels();
    },

    stopTunnel: async (ruleId) => {
      await rt.backend.stopTunnel(ruleId);
      await get().refreshTunnels();
    },

    restartTunnel: async (rule) => {
      await rt.backend.stopTunnel(rule.id).catch(() => {});
      await get().startTunnel(rule);
    },

    toggleTunnel: async (rule) => {
      const active = get().activeTunnels.find((t) => t.ruleId === rule.id);
      if (active) {
        await get().stopTunnel(rule.id);
      } else {
        await get().startTunnel(rule);
      }
    },

    refreshTunnels: async () => {
      if (get().gatewayAuthRequired && !get().authUser && !rt.backend.getAuthToken()) return;
      try {
        const list = await rt.backend.listTunnels();
        set({ activeTunnels: list });
      } catch {
        // Ignore if gateway offline
      }
    },

    startAutoStartTunnels: () => {
      if (rt.autoStartInFlight) return rt.autoStartInFlight;
      const run = (async () => {
        const st = get();
        if (st.lifecycle !== "ready" || !rt.canUseGatewayProtectedApi()) {
          return { started: 0, failed: 0 };
        }
        const runKey = `${st.authUser?.id ?? "local"}:${st.snapshot.vaults[0]?.id ?? "vault"}`;
        if (rt.autoStartDoneKey === runKey) {
          return { started: 0, failed: 0 };
        }
        rt.autoStartDoneKey = runKey;
        await get().refreshTunnels();
        const latest = get();
        const activeIds = new Set(latest.activeTunnels.map((t) => t.ruleId));
        const liveHostIds = new Set(latest.snapshot.hosts.filter((h) => !h.deleted).map((h) => h.id));
        const eligible = latest.snapshot.tunnels.filter(
          (r) => !r.deleted && r.autoStart && !activeIds.has(r.id) && liveHostIds.has(r.hostId)
        );
        if (eligible.length === 0) {
          return { started: 0, failed: 0 };
        }
        const results = await Promise.allSettled(eligible.map((r) => get().startTunnel(r)));
        let started = 0;
        let failed = 0;
        for (const r of results) {
          if (r.status === "fulfilled") started += 1;
          else failed += 1;
        }
        return { started, failed };
      })();
      rt.autoStartInFlight = run;
      void run.finally(() => {
        if (rt.autoStartInFlight === run) rt.autoStartInFlight = null;
      });
      return run;
    },
  };
}
