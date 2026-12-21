import { Component, lazy, Suspense, useEffect, useRef, useState, type ErrorInfo, type ReactNode } from "react";
import { getThemeById } from "@terminvox/core";
import { Button } from "glisse";
import { DynamicVoxCapsule } from "./components/DynamicVoxCapsule";
import { HostsVaultView } from "./components/HostsVaultView";
import { TerminvoxLogo } from "./components/TerminvoxLogo";
import { collectLeafPanes, useTerminvoxStore, type AppSection } from "./store/useTerminvoxStore";
import { applyAppTheme } from "./styles/themeEngine";

const AuthOnboardingFlow = lazy(() =>
  import("./components/AuthOnboardingFlow").then((m) => ({ default: m.AuthOnboardingFlow }))
);
const CommandPalette = lazy(() =>
  import("./components/CommandPalette").then((m) => ({ default: m.CommandPalette }))
);
const DualPaneSftpView = lazy(() =>
  import("./components/DualPaneSftpView").then((m) => ({ default: m.DualPaneSftpView }))
);
const HostEditorModal = lazy(() =>
  import("./components/HostEditorModal").then((m) => ({ default: m.HostEditorModal }))
);
const KeyboardShortcutsModal = lazy(() =>
  import("./components/KeyboardShortcutsModal").then((m) => ({ default: m.KeyboardShortcutsModal }))
);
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
const VaultGate = lazy(() =>
  import("./components/VaultGate").then((m) => ({ default: m.VaultGate }))
);

class WorkspaceErrorBoundary extends Component<{ children: ReactNode }, { hasError: boolean; message: string }> {
  state = { hasError: false, message: "" };

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, message: error.message || "Непредвиденная ошибка интерфейса" };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[Terminvox UI ErrorBoundary]", error.message, info.componentStack);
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
  const gatewayAuthRequired = useTerminvoxStore((s) => s.gatewayAuthRequired);
  const hasAutoStartTunnels = useTerminvoxStore((s) => s.snapshot.tunnels.some((t) => !t.deleted && t.autoStart));
  const startAutoStartTunnels = useTerminvoxStore((s) => s.startAutoStartTunnels);
  const refreshGatewayHealth = useTerminvoxStore((s) => s.refreshGatewayHealth);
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

  const setSection = useTerminvoxStore((s) => s.setSection);
  const setShortcutsOpen = useTerminvoxStore((s) => s.setShortcutsOpen);
  const setPaletteOpen = useTerminvoxStore((s) => s.setPaletteOpen);
  const paletteOpen = useTerminvoxStore((s) => s.paletteOpen);
  const shortcutsOpen = useTerminvoxStore((s) => s.shortcutsOpen);
  const hostModalOpen = useTerminvoxStore((s) => s.hostModalOpen);
  const settingsOpen = useTerminvoxStore((s) => s.settingsOpen);
  const lastActivityAtRef = useRef<number>(Date.now());
  const lastWakeSyncAtRef = useRef<number>(0);

  const [mountedSections, setMountedSections] = useState<Set<AppSection>>(() => new Set(["hosts"]));

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  // Global Alt+1..Alt+6 section navigation, Ctrl+K palette & ? / Ctrl+/ shortcuts modal
  useEffect(() => {
    if (lifecycle !== "ready") return;
    const sectionsOrder: AppSection[] = ["hosts", "shell", "sftp", "tunnels", "keychain", "snippets"];
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inEditable = Boolean(
        target &&
          (target.tagName === "INPUT" ||
            target.tagName === "TEXTAREA" ||
            target.tagName === "SELECT" ||
            target.isContentEditable)
      );

      if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.code === "KeyK" || e.key.toLowerCase() === "k")) {
        e.preventDefault();
        setPaletteOpen(!useTerminvoxStore.getState().paletteOpen);
        return;
      }

      if (e.key === "Escape" && useTerminvoxStore.getState().paletteOpen) {
        setPaletteOpen(false);
        return;
      }

      if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.code === "Slash" || e.key === "/")) {
        e.preventDefault();
        setShortcutsOpen(!useTerminvoxStore.getState().shortcutsOpen);
        return;
      }

      if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key === "?" && !inEditable && !target?.closest(".xterm")) {
        e.preventDefault();
        setShortcutsOpen(!useTerminvoxStore.getState().shortcutsOpen);
        return;
      }

      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const digitMatch = /^Digit([1-6])$/.exec(e.code);
      const num = digitMatch ? Number.parseInt(digitMatch[1], 10) : Number.parseInt(e.key, 10);
      if (num < 1 || num > sectionsOrder.length) return;
      if (inEditable) return;
      e.preventDefault();
      setSection(sectionsOrder[num - 1]);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lifecycle, setPaletteOpen, setSection, setShortcutsOpen]);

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

  // Sleep-proof idle auto-lock: enforces deadline across laptop sleep/background tabs
  useEffect(() => {
    if (lifecycle !== "ready" || !masterKey || autoLockMinutes <= 0) return;
    const idleLimitMs = autoLockMinutes * 60_000;
    lastActivityAtRef.current = Date.now();
    let timer: number | undefined;
    let lastThrottleAt = 0;

    const scheduleTimer = (remainingMs: number) => {
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (Date.now() - lastActivityAtRef.current >= idleLimitMs) {
          lockVault();
        } else {
          scheduleTimer(Math.max(1000, idleLimitMs - (Date.now() - lastActivityAtRef.current)));
        }
      }, remainingMs);
    };

    const resetTimer = (force = false) => {
      const now = Date.now();
      if (!force && now - lastThrottleAt < 5_000) return;
      lastThrottleAt = now;
      lastActivityAtRef.current = now;
      scheduleTimer(idleLimitMs);
    };

    const checkSleepExpiry = () => {
      if (document.visibilityState === "hidden") return;
      if (Date.now() - lastActivityAtRef.current >= idleLimitMs) {
        lockVault();
      }
    };

    resetTimer(true);
    const onActivity = () => resetTimer(false);
    const heartbeat = window.setInterval(checkSleepExpiry, 15_000);
    const events: Array<keyof WindowEventMap> = ["mousemove", "keydown", "mousedown", "touchstart", "wheel"];
    for (const ev of events) window.addEventListener(ev, onActivity, { passive: true });
    document.addEventListener("visibilitychange", checkSleepExpiry);
    window.addEventListener("focus", checkSleepExpiry);
    return () => {
      if (timer) window.clearTimeout(timer);
      window.clearInterval(heartbeat);
      for (const ev of events) window.removeEventListener(ev, onActivity);
      document.removeEventListener("visibilitychange", checkSleepExpiry);
      window.removeEventListener("focus", checkSleepExpiry);
    };
  }, [lifecycle, masterKey, autoLockMinutes, lockVault]);

  // Automatic background E2EE VoxSync polling + deduplicated focus/online sync
  useEffect(() => {
    if (lifecycle !== "ready" || !authUser || !masterKey || !gatewayOnline) return;
    void syncNow({ silent: true });
    const interval = window.setInterval(() => {
      void syncNow({ silent: true });
    }, 30_000);
    const onWakeSync = () => {
      if (document.visibilityState === "hidden") return;
      const now = Date.now();
      if (now - lastWakeSyncAtRef.current < 3_000) return;
      lastWakeSyncAtRef.current = now;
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

  // Recover gatewayOnline immediately when browser connectivity returns
  useEffect(() => {
    const onOnline = () => void refreshGatewayHealth();
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [refreshGatewayHealth]);

  // Launch configured autoStart SSH tunnels once vault is ready & gateway is accessible
  useEffect(() => {
    if (lifecycle !== "ready" || !gatewayOnline || !hasAutoStartTunnels) return;
    if (gatewayAuthRequired && !authUser) return;
    void startAutoStartTunnels();
  }, [lifecycle, gatewayOnline, gatewayAuthRequired, authUser, hasAutoStartTunnels, startAutoStartTunnels]);

  if (activeMultiplayerRoomId) {
    return (
      <WorkspaceErrorBoundary>
        <Suspense fallback={<ViewFallback />}>
          <MultiplayerRoomView roomId={activeMultiplayerRoomId} />
        </Suspense>
      </WorkspaceErrorBoundary>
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
            {mountedSections.has("hosts") && (
              <div style={{ width: "100%", height: "100%", display: section === "hosts" ? "block" : "none" }}>
                <WorkspaceErrorBoundary>
                  <HostsVaultView />
                </WorkspaceErrorBoundary>
              </div>
            )}
            {mountedSections.has("shell") && (
              <div style={{ width: "100%", height: "100%", display: section === "shell" ? "block" : "none" }}>
                <WorkspaceErrorBoundary>
                  <Suspense fallback={<ViewFallback />}>
                    <TerminalWorkspace />
                  </Suspense>
                </WorkspaceErrorBoundary>
              </div>
            )}
            {mountedSections.has("sftp") && (
              <div style={{ width: "100%", height: "100%", display: section === "sftp" ? "block" : "none" }}>
                <WorkspaceErrorBoundary>
                  <Suspense fallback={<ViewFallback />}>
                    <DualPaneSftpView />
                  </Suspense>
                </WorkspaceErrorBoundary>
              </div>
            )}
            {mountedSections.has("tunnels") && (
              <div style={{ width: "100%", height: "100%", display: section === "tunnels" ? "block" : "none" }}>
                <WorkspaceErrorBoundary>
                  <Suspense fallback={<ViewFallback />}>
                    <TunnelStudioView />
                  </Suspense>
                </WorkspaceErrorBoundary>
              </div>
            )}
            {mountedSections.has("keychain") && (
              <div style={{ width: "100%", height: "100%", display: section === "keychain" ? "block" : "none" }}>
                <WorkspaceErrorBoundary>
                  <Suspense fallback={<ViewFallback />}>
                    <KeychainSecurityView />
                  </Suspense>
                </WorkspaceErrorBoundary>
              </div>
            )}
            {mountedSections.has("snippets") && (
              <div style={{ width: "100%", height: "100%", display: section === "snippets" ? "block" : "none" }}>
                <WorkspaceErrorBoundary>
                  <Suspense fallback={<ViewFallback />}>
                    <SnippetsMultiExecView />
                  </Suspense>
                </WorkspaceErrorBoundary>
              </div>
            )}
          </main>
          <Suspense fallback={null}>
            {paletteOpen && <CommandPalette />}
            {shortcutsOpen && <KeyboardShortcutsModal />}
            {hostModalOpen && <HostEditorModal />}
            {settingsOpen && <SettingsAccountModal />}
          </Suspense>
        </>
      )}

      {lifecycle === "onboarding" && (
        <Suspense fallback={<ViewFallback />}>
          <AuthOnboardingFlow />
        </Suspense>
      )}
      {lifecycle === "locked" && (
        <Suspense fallback={<ViewFallback />}>
          <VaultGate />
        </Suspense>
      )}
    </div>
  );
}
