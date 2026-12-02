import { Button, Glass, SegmentedControl } from "glisse";
import { Lock } from "lucide-react";
import { useTerminvoxStore, type AppSection } from "../store/useTerminvoxStore";

export function DynamicVoxCapsule() {
  const section = useTerminvoxStore((s) => s.section);
  const setSection = useTerminvoxStore((s) => s.setSection);
  const setPaletteOpen = useTerminvoxStore((s) => s.setPaletteOpen);
  const paletteOpen = useTerminvoxStore((s) => s.paletteOpen);
  const activePaneId = useTerminvoxStore((s) => s.activePaneId);
  const splitRoot = useTerminvoxStore((s) => s.splitRoot);
  const sessions = useTerminvoxStore((s) => s.sessions);
  const activeTunnels = useTerminvoxStore((s) => s.activeTunnels);
  const lockVault = useTerminvoxStore((s) => s.lockVault);
  const masterKey = useTerminvoxStore((s) => s.masterKey);

  // Resolve active session from splitRoot/activePaneId
  let activeSessionTitle = "Terminvox";
  let activeRtt = "";
  let isProd = false;

  if (splitRoot && activePaneId) {
    const findSession = (node: typeof splitRoot): string | null => {
      if (node.kind === "leaf") return node.paneId === activePaneId ? node.sessionId : null;
      return findSession(node.first) || findSession(node.second);
    };
    const sid = findSession(splitRoot);
    const sess = sid ? sessions[sid] : undefined;
    if (sess) {
      activeSessionTitle = sess.title;
      activeRtt = typeof sess.rttMs === "number" ? `${sess.rttMs} мс` : sess.kind === "local" ? "ConPTY" : "";
      isProd = sess.environment === "prod";
    }
  }

  return (
    <div
      style={{
        position: "fixed",
        top: 12,
        left: "50%",
        transform: "translateX(-50%)",
        zIndex: 40,
        maxWidth: "calc(100vw - 24px)",
      }}
    >
      <Glass
        variant="regular"
        style={{
          borderRadius: 999,
          padding: "5px 10px 5px 16px",
          display: "flex",
          alignItems: "center",
          gap: 14,
        }}
      >
        {/* Theremin Resonant Wave + Active Host */}
        <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
          <svg width="22" height="14" viewBox="0 0 22 14" fill="none" aria-hidden="true">
            <path
              d="M1 7C3.8 1.5 6.8 1.5 9.6 7C12.4 12.5 15.4 12.5 18.2 7C19.4 4.5 20.4 4.5 21 7"
              stroke={isProd ? "#FCA5A5" : "#FAFAFA"}
              strokeWidth="1.65"
              strokeLinecap="round"
            />
          </svg>
          <span style={{ fontSize: 13, fontWeight: 600, whiteSpace: "nowrap" }}>{activeSessionTitle}</span>
          {activeRtt && (
            <span style={{ fontFamily: "var(--tvx-mono)", fontSize: 11.5, color: "#A1A1AA", whiteSpace: "nowrap" }}>
              {activeRtt}
            </span>
          )}
        </div>

        <SegmentedControl
          aria-label="Разделы Terminvox"
          size="sm"
          value={section}
          onValueChange={(v) => setSection(v as AppSection)}
          items={[
            { value: "shell", label: "Шелл" },
            { value: "sftp", label: "SFTP" },
            {
              value: "tunnels",
              label: activeTunnels.length > 0 ? `Туннели (${activeTunnels.length})` : "Туннели",
            },
            { value: "keychain", label: "Ключи" },
            { value: "snippets", label: "Сниппеты" },
            { value: "themes", label: "Темы" },
          ]}
        />

        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <Button size="sm" style={{ whiteSpace: "nowrap" }} onClick={() => setPaletteOpen(!paletteOpen)}>
            ⌘K Хосты
          </Button>
          {masterKey && (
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
