import { useEffect } from "react";
import { CommandPalette } from "./components/CommandPalette";
import { DualPaneSftpView } from "./components/DualPaneSftpView";
import { DynamicVoxCapsule } from "./components/DynamicVoxCapsule";
import { HostEditorModal } from "./components/HostEditorModal";
import { KeychainSecurityView } from "./components/KeychainSecurityView";
import { SnippetsMultiExecView } from "./components/SnippetsMultiExecView";
import { TerminalWorkspace } from "./components/TerminalWorkspace";
import { ThemeStudioView } from "./components/ThemeStudioView";
import { TunnelStudioView } from "./components/TunnelStudioView";
import { VaultGate } from "./components/VaultGate";
import { useTerminvoxStore } from "./store/useTerminvoxStore";

export function App() {
  const bootstrap = useTerminvoxStore((s) => s.bootstrap);
  const section = useTerminvoxStore((s) => s.section);
  const isVaultLocked = useTerminvoxStore((s) => s.isVaultLocked);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  return (
    <div style={{ position: "relative", width: "100%", height: "100%", background: "var(--tvx-bg)" }}>
      <DynamicVoxCapsule />

      <main data-glisse-backdrop="" style={{ width: "100%", height: "100%" }}>
        {section === "shell" && <TerminalWorkspace />}
        {section === "sftp" && <DualPaneSftpView />}
        {section === "tunnels" && <TunnelStudioView />}
        {section === "keychain" && <KeychainSecurityView />}
        {section === "snippets" && <SnippetsMultiExecView />}
        {section === "themes" && <ThemeStudioView />}
      </main>

      <CommandPalette />
      <HostEditorModal />
      {isVaultLocked && <VaultGate />}
    </div>
  );
}
