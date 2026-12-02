import { lazy, Suspense, useEffect, useState } from "react";
import { getThemeById } from "@terminvox/core";
import { AuthOnboardingFlow } from "./components/AuthOnboardingFlow";
import { CommandPalette } from "./components/CommandPalette";
import { DynamicVoxCapsule } from "./components/DynamicVoxCapsule";
import { HostEditorModal } from "./components/HostEditorModal";
import { HostsVaultView } from "./components/HostsVaultView";
import { VaultGate } from "./components/VaultGate";
import { collectLeafPanes, useTerminvoxStore, type AppSection } from "./store/useTerminvoxStore";
import { applyAppTheme } from "./styles/themeEngine";

const DualPaneSftpView = lazy(() => import("./components/DualPaneSftpView").then((m) => ({ default: m.DualPaneSftpView })));
const KeychainSecurityView = lazy(() =>
  import("./components/KeychainSecurityView").then((m) => ({ default: m.KeychainSecurityView }))
);
const MultiplayerRoomView = lazy(() =>
  import("./components/MultiplayerRoomView").then((m) => ({ default: m.MultiplayerRoomView }))
);
const SettingsAccountModal = lazy(() =>
  import("./components/SettingsAccountModal").then((m) => ({ default: m.SettingsAccountModal }))
);
const SnippetsMultiExecView = lazy(() =>
  import("./components/SnippetsMultiExecView").then((m) => ({ default: m.SnippetsMultiExecView }))
);
const TerminalWorkspace = lazy(() =>
  import("./components/TerminalWorkspace").then((m) => ({ default: m.TerminalWorkspace }))
);
const TunnelStudioView = lazy(() =>
  import("./components/TunnelStudioView").then((m) => ({ default: m.TunnelStudioView }))
);

function ViewFallback() {
  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        color: "var(--tvx-muted)",
        fontSize: 13,
      }}
    >
      Загрузка модуля...
    </div>
  );
}

export function App() {
  const bootstrap = useTerminvoxStore((s) => s.bootstrap);
  const lifecycle = useTerminvoxStore((s) => s.lifecycle);
  const section = useTerminvoxStore((s) => s.section);
  const activeMultiplayerRoomId = useTerminvoxStore((s) => s.activeMultiplayerRoomId);
  const autoLockMinutes = useTerminvoxStore((s) => s.autoLockMinutes);
  const masterKey = useTerminvoxStore((s) => s.masterKey);
  const lockVault = useTerminvoxStore((s) => s.lockVault);
  const defaultThemeId = useTerminvoxStore((s) => s.snapshot.defaultThemeId);
  const customThemes = useTerminvoxStore((s) => s.snapshot.customThemes);
  const tabs = useTerminvoxStore((s) => s.tabs);
  const activeTabId = useTerminvoxStore((s) => s.activeTabId);
  const sessions = useTerminvoxStore((s) => s.sessions);

  const [mountedSections, setMountedSections] = useState<Set<AppSection>>(() => new Set(["hosts"]));

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  // Keep previously opened sections & terminal workspace mounted across navigation switches
  useEffect(() => {
    setMountedSections((prev) => {
      const needShell = tabs.length > 0 && !prev.has("shell");
      const needCur = !prev.has(section);
      if (!needShell && !needCur) return prev;
      const next = new Set(prev);
      next.add(section);
      if (tabs.length > 0) next.add("shell");
      return next;
    });
  }, [section, tabs.length]);

  // Apply selected terminal/default theme globally across the entire app shell
  const activeTab = tabs.find((t) => t.id === activeTabId) ?? tabs[0];
  const focusedLeaf = activeTab
    ? collectLeafPanes(activeTab.root).find((l) => l.paneId === activeTab.activePaneId) ??
      collectLeafPanes(activeTab.root)[0]
    : undefined;
  const activeSessionThemeId = focusedLeaf ? sessions[focusedLeaf.sessionId]?.themeId : undefined;
  const resolvedThemeId = section === "shell" && activeSessionThemeId ? activeSessionThemeId : defaultThemeId;

  useEffect(() => {
    applyAppTheme(getThemeById(resolvedThemeId, customThemes));
  }, [resolvedThemeId, customThemes]);

  // Idle auto-lock timer when encrypted vault is unlocked
  useEffect(() => {
    if (lifecycle !== "ready" || !masterKey || autoLockMinutes <= 0) return;
    let timer: number | undefined;
    const resetTimer = () => {
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        lockVault();
      }, autoLockMinutes * 60_000);
    };
    resetTimer();
    const events: Array<keyof WindowEventMap> = ["mousemove", "keydown", "mousedown", "touchstart"];
    for (const ev of events) window.addEventListener(ev, resetTimer, { passive: true });
    return () => {
      if (timer) window.clearTimeout(timer);
      for (const ev of events) window.removeEventListener(ev, resetTimer);
    };
  }, [lifecycle, masterKey, autoLockMinutes, lockVault]);

  if (activeMultiplayerRoomId) {
    return (
      <Suspense fallback={<ViewFallback />}>
        <MultiplayerRoomView roomId={activeMultiplayerRoomId} />
      </Suspense>
    );
  }

  if (lifecycle === "booting") {
    return (
      <div
        style={{
          width: "100%",
          height: "100%",
          background: "var(--tvx-bg)",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          gap: 10,
          color: "var(--tvx-muted)",
          fontSize: 13.5,
        }}
      >
        <svg width="24" height="14" viewBox="0 0 22 14" fill="none" aria-hidden="true">
          <path
            d="M1 7C3.8 1.5 6.8 1.5 9.6 7C12.4 12.5 15.4 12.5 18.2 7C19.4 4.5 20.4 4.5 21 7"
            stroke="var(--tvx-accent)"
            strokeWidth="1.75"
            strokeLinecap="round"
          />
        </svg>
        <span>Инициализация сейфа Terminvox...</span>
      </div>
    );
  }

  return (
    <div
      style={{
        position: "relative",
        width: "100%",
        height: "100%",
        background: "var(--tvx-bg)",
        paddingTop: "var(--tvx-safe-top)",
        paddingBottom: "var(--tvx-safe-bottom)",
      }}
    >
      {lifecycle === "ready" && (
        <>
          <DynamicVoxCapsule />
          <main data-glisse-backdrop="" style={{ position: "relative", width: "100%", height: "100%" }}>
            {mountedSections.has("hosts") && (
              <div style={{ width: "100%", height: "100%", display: section === "hosts" ? "block" : "none" }}>
                <HostsVaultView />
              </div>
            )}
            {mountedSections.has("shell") && (
              <div style={{ width: "100%", height: "100%", display: section === "shell" ? "block" : "none" }}>
                <Suspense fallback={<ViewFallback />}>
                  <TerminalWorkspace />
                </Suspense>
              </div>
            )}
            {mountedSections.has("sftp") && (
              <div style={{ width: "100%", height: "100%", display: section === "sftp" ? "block" : "none" }}>
                <Suspense fallback={<ViewFallback />}>
                  <DualPaneSftpView />
                </Suspense>
              </div>
            )}
            {mountedSections.has("tunnels") && (
              <div style={{ width: "100%", height: "100%", display: section === "tunnels" ? "block" : "none" }}>
                <Suspense fallback={<ViewFallback />}>
                  <TunnelStudioView />
                </Suspense>
              </div>
            )}
            {mountedSections.has("keychain") && (
              <div style={{ width: "100%", height: "100%", display: section === "keychain" ? "block" : "none" }}>
                <Suspense fallback={<ViewFallback />}>
                  <KeychainSecurityView />
                </Suspense>
              </div>
            )}
            {mountedSections.has("snippets") && (
              <div style={{ width: "100%", height: "100%", display: section === "snippets" ? "block" : "none" }}>
                <Suspense fallback={<ViewFallback />}>
                  <SnippetsMultiExecView />
                </Suspense>
              </div>
            )}
          </main>
          <CommandPalette />
          <HostEditorModal />
          <Suspense fallback={null}>
            <SettingsAccountModal />
          </Suspense>
        </>
      )}

      {lifecycle === "onboarding" && <AuthOnboardingFlow />}
      {lifecycle === "locked" && <VaultGate />}
    </div>
  );
}
