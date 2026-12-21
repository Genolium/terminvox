import { Button, Glass, SegmentedControl } from "glisse";
import {
  Code2,
  FolderSync,
  HelpCircle,
  KeyRound,
  Lock,
  Network,
  Palette,
  Search,
  Server,
  Settings,
  Terminal,
} from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { useIsMobile } from "../hooks/useIsMobile";
import { collectLeafPanes, useTerminvoxStore, type AppSection } from "../store/useTerminvoxStore";
import { TerminvoxLogo } from "./TerminvoxLogo";

export function DynamicVoxCapsule() {
  const isMobile = useIsMobile();
  const section = useTerminvoxStore((s) => s.section);
  const setSection = useTerminvoxStore((s) => s.setSection);
  const setPaletteOpen = useTerminvoxStore((s) => s.setPaletteOpen);
  const setShortcutsOpen = useTerminvoxStore((s) => s.setShortcutsOpen);
  const paletteOpen = useTerminvoxStore((s) => s.paletteOpen);
  const openSettings = useTerminvoxStore((s) => s.openSettings);
  const tabCount = useTerminvoxStore((s) => s.tabs.length);
  const activeTunnelCount = useTerminvoxStore((s) => s.activeTunnels.length);
  const lockVault = useTerminvoxStore((s) => s.lockVault);
  const hasMasterKey = useTerminvoxStore((s) => Boolean(s.masterKey));
  const authEmail = useTerminvoxStore((s) => s.authUser?.email);
  const authDisplayName = useTerminvoxStore((s) => s.authUser?.displayName);
  const gatewayOnline = useTerminvoxStore((s) => s.gatewayOnline);
  const gatewayAuthRequired = useTerminvoxStore((s) => s.gatewayAuthRequired);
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
  const needsVoxSyncLogin = gatewayOnline && gatewayAuthRequired && !authEmail;

  if (isMobile) {
    const mobileTabs: Array<{
      id: AppSection;
      label: string;
      badge?: number;
      icon: typeof Server;
    }> = [
      { id: "hosts", label: "Хосты", icon: Server },
      { id: "shell", label: "Шелл", badge: tabCount > 0 ? tabCount : undefined, icon: Terminal },
      { id: "sftp", label: "SFTP", icon: FolderSync },
      { id: "tunnels", label: "Туннели", badge: activeTunnelCount > 0 ? activeTunnelCount : undefined, icon: Network },
      { id: "keychain", label: "Ключи", icon: KeyRound },
      { id: "snippets", label: "Снипп.", icon: Code2 },
    ];

    return (
      <>
        <header
          style={{
            position: "fixed",
            top: 0,
            left: 0,
            right: 0,
            zIndex: 40,
            padding: "calc(8px + var(--tvx-safe-top)) 12px 8px",
            background: "var(--tvx-toolbar-bg)",
            borderBottom: "1px solid var(--tvx-border)",
            backdropFilter: "blur(16px)",
            WebkitBackdropFilter: "blur(16px)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0, flex: 1 }}>
            <TerminvoxLogo
              width={22}
              height={13}
              tone={isProd ? "danger" : gatewayOnline ? "brand" : "warning"}
            />
            <span
              style={{
                fontSize: 13.5,
                fontWeight: 600,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {activeContextTitle}
            </span>
            {!gatewayOnline ? (
              <button
                type="button"
                onClick={() => void refreshGatewayHealth()}
                title="Шлюз недоступен. Нажмите для повтора"
                style={{
                  border: "none",
                  background: "transparent",
                  fontFamily: "var(--tvx-mono)",
                  fontSize: 11,
                  color: "var(--tvx-warning)",
                  cursor: "pointer",
                  whiteSpace: "nowrap",
                  flexShrink: 0,
                }}
              >
                Offline ↻
              </button>
            ) : needsVoxSyncLogin ? (
              <button
                type="button"
                onClick={() => openSettings("account")}
                title="Шлюз требует входа в VoxSync для SSH/SFTP"
                style={{
                  border: "none",
                  background: "transparent",
                  fontFamily: "var(--tvx-mono)",
                  fontSize: 11,
                  color: "var(--tvx-accent)",
                  cursor: "pointer",
                  whiteSpace: "nowrap",
                  flexShrink: 0,
                }}
              >
                Войти · VoxSync
              </button>
            ) : (
              activeMeta && (
                <span
                  style={{
                    fontFamily: "var(--tvx-mono)",
                    fontSize: 11,
                    color: "var(--tvx-muted)",
                    whiteSpace: "nowrap",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                  }}
                >
                  {activeMeta}
                </span>
              )
            )}
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
            <Button
              size="sm"
              aria-label="Быстрый поиск и команды"
              icon={<Search size={14} strokeWidth={1.7} />}
              onClick={() => setPaletteOpen(!paletteOpen)}
            />
            <Button
              size="sm"
              aria-label="Темы оформления"
              icon={<Palette size={14} strokeWidth={1.7} />}
              onClick={() => openSettings("themes")}
            />
            <Button
              size="sm"
              aria-label="Настройки и аккаунт"
              icon={<Settings size={14} strokeWidth={1.7} />}
              onClick={() => openSettings("account")}
            />
            {hasMasterKey && (
              <Button
                size="sm"
                aria-label="Заблокировать сейф"
                icon={<Lock size={14} strokeWidth={1.7} />}
                onClick={lockVault}
              />
            )}
          </div>
        </header>

        <nav
          aria-label="Разделы Terminvox"
          style={{
            position: "fixed",
            bottom: 0,
            left: 0,
            right: 0,
            zIndex: 40,
            padding: "6px 6px calc(6px + var(--tvx-safe-bottom))",
            background: "var(--tvx-toolbar-bg)",
            borderTop: "1px solid var(--tvx-border)",
            backdropFilter: "blur(16px)",
            WebkitBackdropFilter: "blur(16px)",
            display: "flex",
            alignItems: "stretch",
            justifyContent: "space-around",
            gap: 2,
          }}
        >
          {mobileTabs.map((item) => {
            const Icon = item.icon;
            const active = section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-current={active ? "page" : undefined}
                onClick={() => setSection(item.id)}
                style={{
                  position: "relative",
                  flex: 1,
                  minWidth: 0,
                  minHeight: 48,
                  padding: "4px 2px",
                  border: "none",
                  borderRadius: 12,
                  background: active ? "var(--tvx-accent-soft)" : "transparent",
                  color: active ? "var(--tvx-accent)" : "var(--tvx-muted)",
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 3,
                  cursor: "pointer",
                  WebkitTapHighlightColor: "transparent",
                }}
              >
                <Icon size={17} strokeWidth={active ? 2 : 1.65} />
                <span
                  style={{
                    fontSize: 10.5,
                    fontWeight: active ? 600 : 500,
                    lineHeight: 1.1,
                    whiteSpace: "nowrap",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    maxWidth: "100%",
                  }}
                >
                  {item.label}
                </span>
                {typeof item.badge === "number" && (
                  <span
                    style={{
                      position: "absolute",
                      top: 3,
                      right: 8,
                      minWidth: 15,
                      height: 15,
                      padding: "0 4px",
                      borderRadius: 999,
                      background: "var(--tvx-accent)",
                      color: "var(--tvx-on-accent, #ffffff)",
                      fontFamily: "var(--tvx-mono)",
                      fontSize: 9.5,
                      fontWeight: 700,
                      lineHeight: "15px",
                      textAlign: "center",
                    }}
                  >
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </>
    );
  }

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
          <TerminvoxLogo
            width={24}
            height={14}
            tone={isProd ? "danger" : gatewayOnline ? "brand" : "warning"}
          />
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
          ) : needsVoxSyncLogin ? (
            <button
              type="button"
              onClick={() => openSettings("account")}
              title="Шлюз требует входа в VoxSync для SSH/SFTP"
              style={{
                border: "none",
                background: "transparent",
                fontFamily: "var(--tvx-mono)",
                fontSize: 11.5,
                color: "var(--tvx-accent)",
                cursor: "pointer",
                whiteSpace: "nowrap",
              }}
            >
              Войти · VoxSync
            </button>
          ) : (
            activeMeta && (
              <span style={{ fontFamily: "var(--tvx-mono)", fontSize: 11.5, color: "var(--tvx-muted)", whiteSpace: "nowrap" }}>
                {activeMeta}
              </span>
            )
          )}
        </div>

        <nav aria-label="Основная навигация" title="Переключение разделов: Alt+1..Alt+6">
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
        </nav>

        <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
          <Button
            size="sm"
            aria-label="Горячие клавиши"
            title="Горячие клавиши (? или Ctrl+/)"
            icon={<HelpCircle size={13} strokeWidth={1.65} />}
            onClick={() => setShortcutsOpen(true)}
          />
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
