import { useEffect } from "react";
import { AuthOnboardingFlow } from "./components/AuthOnboardingFlow";
import { CommandPalette } from "./components/CommandPalette";
import { DualPaneSftpView } from "./components/DualPaneSftpView";
import { DynamicVoxCapsule } from "./components/DynamicVoxCapsule";
import { HostEditorModal } from "./components/HostEditorModal";
import { HostsVaultView } from "./components/HostsVaultView";
import { KeychainSecurityView } from "./components/KeychainSecurityView";
import { MultiplayerRoomView } from "./components/MultiplayerRoomView";
import { SettingsAccountModal } from "./components/SettingsAccountModal";
import { SnippetsMultiExecView } from "./components/SnippetsMultiExecView";
import { TerminalWorkspace } from "./components/TerminalWorkspace";
import { TunnelStudioView } from "./components/TunnelStudioView";
import { VaultGate } from "./components/VaultGate";
import { useTerminvoxStore } from "./store/useTerminvoxStore";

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
    return <MultiplayerRoomView roomId={activeMultiplayerRoomId} />;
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
            {section === "hosts" && <HostsVaultView />}
            {section === "shell" && <TerminalWorkspace />}
            {section === "sftp" && <DualPaneSftpView />}
            {section === "tunnels" && <TunnelStudioView />}
            {section === "keychain" && <KeychainSecurityView />}
            {section === "snippets" && <SnippetsMultiExecView />}
          </main>
          <CommandPalette />
          <HostEditorModal />
          <SettingsAccountModal />
        </>
      )}

      {lifecycle === "onboarding" && <AuthOnboardingFlow />}
      {lifecycle === "locked" && <VaultGate />}
    </div>
  );
}
