import { Button, Glass, SegmentedControl } from "glisse";
import { Lock, Palette, Settings } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { collectLeafPanes, useTerminvoxStore, type AppSection } from "../store/useTerminvoxStore";

export function DynamicVoxCapsule() {
  const section = useTerminvoxStore((s) => s.section);
  const setSection = useTerminvoxStore((s) => s.setSection);
  const setPaletteOpen = useTerminvoxStore((s) => s.setPaletteOpen);
  const paletteOpen = useTerminvoxStore((s) => s.paletteOpen);
  const openSettings = useTerminvoxStore((s) => s.openSettings);
  const tabCount = useTerminvoxStore((s) => s.tabs.length);
  const activeTunnelCount = useTerminvoxStore((s) => s.activeTunnels.length);
  const lockVault = useTerminvoxStore((s) => s.lockVault);
  const hasMasterKey = useTerminvoxStore((s) => Boolean(s.masterKey));
  const authEmail = useTerminvoxStore((s) => s.authUser?.email);
  const authDisplayName = useTerminvoxStore((s) => s.authUser?.displayName);
  const gatewayOnline = useTerminvoxStore((s) => s.gatewayOnline);
  const refreshGatewayHealth = useTerminvoxStore((s) => s.refreshGatewayHealth);

  const { activeContextTitle, activeMeta, isProd } = useTerminvoxStore(
    useShallow((s) => {
      if (s.section === "shell") {
        const activeTab = s.tabs.find((t) => t.id === s.activeTabId);
        if (activeTab) {
          const leaf = collectLeafPanes(activeTab.root).find((l) => l.paneId === activeTab.activePaneId);
          const sess = leaf ? s.sessions[leaf.sessionId] : undefined;
          if (sess) {
            return {
              activeContextTitle: sess.title,
              activeMeta: typeof sess.rttMs === "number" ? `${sess.rttMs} мс` : sess.kind === "local" ? "PTY" : "",
              isProd: sess.environment === "prod",
            };
          }
        }
      }
      return {
        activeContextTitle: "Terminvox",
        activeMeta: s.gatewayOnline ? s.authUser?.displayName ?? "Готов" : "Offline",
        isProd: false,
      };
    })
  );

  const profileLabel = authEmail ? authEmail.split("@")[0] : authDisplayName || "Локально";

  return (
    <div
      style={{
        position: "fixed",
        top: "calc(12px + var(--tvx-safe-top))",
        left: "50%",
        transform: "translateX(-50%)",
        zIndex: 40,
        maxWidth: "calc(100vw - 24px)",
      }}
    >
      <Glass
        variant="regular"
        className="tvx-no-scrollbar"
        style={{
          borderRadius: 999,
          padding: "5px 10px 5px 16px",
          display: "flex",
          alignItems: "center",
          gap: 12,
          overflowX: "auto",
        }}
      >
        {/* Theremin Resonant Wave + Context */}
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
          <svg width="22" height="14" viewBox="0 0 22 14" fill="none" aria-hidden="true">
            <path
              d="M1 7C3.8 1.5 6.8 1.5 9.6 7C12.4 12.5 15.4 12.5 18.2 7C19.4 4.5 20.4 4.5 21 7"
              stroke={isProd ? "var(--tvx-danger)" : gatewayOnline ? "var(--tvx-text)" : "var(--tvx-warning)"}
              strokeWidth="1.65"
              strokeLinecap="round"
            />
          </svg>
          <span style={{ fontSize: 13, fontWeight: 600, whiteSpace: "nowrap" }}>{activeContextTitle}</span>
          {!gatewayOnline ? (
            <button
              type="button"
              onClick={() => void refreshGatewayHealth()}
              title="Шлюз недоступен. Нажмите для повтора"
              style={{
                border: "none",
                background: "transparent",
                fontFamily: "var(--tvx-mono)",
                fontSize: 11.5,
                color: "var(--tvx-warning)",
                cursor: "pointer",
                whiteSpace: "nowrap",
              }}
            >
              Offline ↻
            </button>
          ) : (
            activeMeta && (
              <span style={{ fontFamily: "var(--tvx-mono)", fontSize: 11.5, color: "var(--tvx-muted)", whiteSpace: "nowrap" }}>
                {activeMeta}
              </span>
            )
          )}
        </div>

        <SegmentedControl
          aria-label="Разделы Terminvox"
          size="sm"
          value={section}
          onValueChange={(v) => setSection(v as AppSection)}
          items={[
            { value: "hosts", label: "Хосты" },
            { value: "shell", label: tabCount > 0 ? `Терминал (${tabCount})` : "Терминал" },
            { value: "sftp", label: "SFTP" },
            {
              value: "tunnels",
              label: activeTunnelCount > 0 ? `Туннели (${activeTunnelCount})` : "Туннели",
            },
            { value: "keychain", label: "Ключи" },
            { value: "snippets", label: "Сниппеты" },
          ]}
        />

        <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
          <Button
            size="sm"
            aria-label="Темы оформления"
            icon={<Palette size={13} strokeWidth={1.65} />}
            onClick={() => openSettings("themes")}
          />
          <Button size="sm" style={{ whiteSpace: "nowrap" }} onClick={() => setPaletteOpen(!paletteOpen)}>
            ⌘K
          </Button>
          <Button
            size="sm"
            style={{ whiteSpace: "nowrap" }}
            icon={<Settings size={13} strokeWidth={1.65} />}
            onClick={() => openSettings("account")}
          >
            {profileLabel}
          </Button>
          {hasMasterKey && (
            <Button
              size="sm"
              aria-label="Заблокировать сейф"
              icon={<Lock size={14} strokeWidth={1.65} />}
              onClick={lockVault}
            />
          )}
        </div>
      </Glass>
    </div>
  );
}
