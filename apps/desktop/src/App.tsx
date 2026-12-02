import { lazy, Suspense, useEffect } from "react";
import { AuthOnboardingFlow } from "./components/AuthOnboardingFlow";
import { CommandPalette } from "./components/CommandPalette";
import { DynamicVoxCapsule } from "./components/DynamicVoxCapsule";
import { HostEditorModal } from "./components/HostEditorModal";
import { HostsVaultView } from "./components/HostsVaultView";
import { VaultGate } from "./components/VaultGate";
import { useTerminvoxStore } from "./store/useTerminvoxStore";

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
        color: "#9CA3AF",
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

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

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
          color: "#9CA3AF",
          fontSize: 13.5,
        }}
      >
        <svg width="24" height="14" viewBox="0 0 22 14" fill="none" aria-hidden="true">
          <path
            d="M1 7C3.8 1.5 6.8 1.5 9.6 7C12.4 12.5 15.4 12.5 18.2 7C19.4 4.5 20.4 4.5 21 7"
            stroke="#38BDF8"
            strokeWidth="1.75"
            strokeLinecap="round"
          />
        </svg>
        <span>Инициализация сейфа Terminvox...</span>
      </div>
    );
  }

  return (
    <div style={{ position: "relative", width: "100%", height: "100%", background: "var(--tvx-bg)" }}>
      {lifecycle === "ready" && (
        <>
          <DynamicVoxCapsule />
          <main data-glisse-backdrop="" style={{ width: "100%", height: "100%" }}>
            <Suspense fallback={<ViewFallback />}>
              {section === "hosts" && <HostsVaultView />}
              {section === "shell" && <TerminalWorkspace />}
              {section === "sftp" && <DualPaneSftpView />}
              {section === "tunnels" && <TunnelStudioView />}
              {section === "keychain" && <KeychainSecurityView />}
              {section === "snippets" && <SnippetsMultiExecView />}
            </Suspense>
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
