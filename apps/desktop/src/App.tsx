import { Component, lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { getThemeById } from "@terminvox/core";
import { Button } from "glisse";
import { AuthOnboardingFlow } from "./components/AuthOnboardingFlow";
import { CommandPalette } from "./components/CommandPalette";
import { DynamicVoxCapsule } from "./components/DynamicVoxCapsule";
import { HostEditorModal } from "./components/HostEditorModal";
import { HostsVaultView } from "./components/HostsVaultView";
import { TerminvoxLogo } from "./components/TerminvoxLogo";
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

class WorkspaceErrorBoundary extends Component<{ children: ReactNode }, { hasError: boolean; message: string }> {
  state = { hasError: false, message: "" };

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, message: error.message || "Непредвиденная ошибка интерфейса" };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div
          style={{
            width: "100%",
            height: "100%",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: 12,
            padding: 24,
            textAlign: "center",
            color: "var(--tvx-text)",
          }}
        >
          <div style={{ fontSize: 16, fontWeight: 600 }}>Сбой модуля интерфейса</div>
          <div style={{ fontSize: 13, color: "var(--tvx-muted)", maxWidth: 440 }}>{this.state.message}</div>
          <Button variant="filled" onClick={() => this.setState({ hasError: false, message: "" })}>
            Перезагрузить экран
          </Button>
        </div>
      );
    }
    return this.props.children;
  }
}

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
  const authUser = useTerminvoxStore((s) => s.authUser);
  const gatewayOnline = useTerminvoxStore((s) => s.gatewayOnline);
  const syncNow = useTerminvoxStore((s) => s.syncNow);
  const lockVault = useTerminvoxStore((s) => s.lockVault);
  const customThemes = useTerminvoxStore((s) => s.snapshot.customThemes);
  const hasOpenTabs = useTerminvoxStore((s) => s.tabs.length > 0);
  const resolvedThemeId = useTerminvoxStore((s) => {
    if (s.section !== "shell") return s.snapshot.defaultThemeId;
    const activeTab = s.tabs.find((t) => t.id === s.activeTabId) ?? s.tabs[0];
    if (!activeTab) return s.snapshot.defaultThemeId;
    const leaves = collectLeafPanes(activeTab.root);
    const focused = leaves.find((l) => l.paneId === activeTab.activePaneId) ?? leaves[0];
    const sid = focused?.sessionId;
    return (sid && s.sessions[sid]?.themeId) || s.snapshot.defaultThemeId;
  });

  const [mountedSections, setMountedSections] = useState<Set<AppSection>>(() => new Set(["hosts"]));

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  // Keep previously opened sections & terminal workspace mounted across navigation switches
  useEffect(() => {
    setMountedSections((prev) => {
      const needShell = hasOpenTabs && !prev.has("shell");
      const needCur = !prev.has(section);
      if (!needShell && !needCur) return prev;
      const next = new Set(prev);
      next.add(section);
      if (hasOpenTabs) next.add("shell");
      return next;
    });
  }, [section, hasOpenTabs]);

  // Apply selected terminal/default theme globally across the entire app shell
  useEffect(() => {
    applyAppTheme(getThemeById(resolvedThemeId, customThemes));
  }, [resolvedThemeId, customThemes]);

  // Idle auto-lock timer when encrypted vault is unlocked (throttled every 5s)
  useEffect(() => {
    if (lifecycle !== "ready" || !masterKey || autoLockMinutes <= 0) return;
    let timer: number | undefined;
    let lastResetAt = 0;
    const resetTimer = (force = false) => {
      const now = Date.now();
      if (!force && now - lastResetAt < 5_000) return;
      lastResetAt = now;
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        lockVault();
      }, autoLockMinutes * 60_000);
    };
    resetTimer(true);
    const onActivity = () => resetTimer(false);
    const events: Array<keyof WindowEventMap> = ["mousemove", "keydown", "mousedown", "touchstart"];
    for (const ev of events) window.addEventListener(ev, onActivity, { passive: true });
    return () => {
      if (timer) window.clearTimeout(timer);
      for (const ev of events) window.removeEventListener(ev, onActivity);
    };
  }, [lifecycle, masterKey, autoLockMinutes, lockVault]);

  // Automatic background E2EE VoxSync polling + focus/online sync
  useEffect(() => {
    if (lifecycle !== "ready" || !authUser || !masterKey || !gatewayOnline) return;
    void syncNow({ silent: true });
    const interval = window.setInterval(() => {
      void syncNow({ silent: true });
    }, 30_000);
    const onWakeSync = () => {
      if (document.visibilityState === "hidden") return;
      void syncNow({ silent: true });
    };
    window.addEventListener("focus", onWakeSync);
    window.addEventListener("online", onWakeSync);
    document.addEventListener("visibilitychange", onWakeSync);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("focus", onWakeSync);
      window.removeEventListener("online", onWakeSync);
      document.removeEventListener("visibilitychange", onWakeSync);
    };
  }, [lifecycle, authUser, masterKey, gatewayOnline, syncNow]);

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
        <TerminvoxLogo width={26} height={15} />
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
      }}
    >
      {lifecycle === "ready" && (
        <>
          <DynamicVoxCapsule />
          <main style={{ position: "relative", width: "100%", height: "100%" }}>
            <WorkspaceErrorBoundary>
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
            </WorkspaceErrorBoundary>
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
