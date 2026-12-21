import { useState } from "react";
import { Button, Checkbox } from "glisse";
import { collectLeafPanes, type WorkspaceTab } from "../../store/splitTree";
import type { LiveSession } from "../../store/useTerminvoxStore";

export interface TerminalTabBarProps {
  tabs: WorkspaceTab[];
  activeTab: WorkspaceTab;
  unreadTabIds: string[];
  isMobile: boolean;
  localShellAvailable: boolean;
  leafCount: number;
  onSelectTab: (tabId: string) => void;
  onRenameTab: (tabId: string, title: string) => void;
  onCloseTab: (tabId: string) => void;
  onOpenLocalShell: () => void;
  onOpenPalette: () => void;
  onSaveWorkspacePreset: (title: string) => void;
}

export function TerminalTabBar({
  tabs,
  activeTab,
  unreadTabIds,
  isMobile,
  localShellAvailable,
  leafCount,
  onSelectTab,
  onRenameTab,
  onCloseTab,
  onOpenLocalShell,
  onOpenPalette,
  onSaveWorkspacePreset,
}: TerminalTabBarProps) {
  const [editingTabId, setEditingTabId] = useState<string | null>(null);
  const [editingTabTitle, setEditingTabTitle] = useState("");

  return (
    <div
      style={{
        minHeight: 36,
        padding: "4px 12px",
        background: "var(--tvx-toolbar-bg)",
        borderBottom: "1px solid var(--tvx-border)",
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 8,
      }}
    >
      <div
        role="tablist"
        aria-label="Вкладки терминала"
        className="tvx-no-scrollbar"
        style={{ display: "flex", alignItems: "center", gap: 6, overflowX: "auto", minWidth: 0 }}
      >
        {tabs.map((tab, tabIdx) => {
          const isActive = tab.id === activeTab.id;
          const hasUnread = !isActive && unreadTabIds.includes(tab.id);
          const isRenaming = editingTabId === tab.id;
          return (
            <div
              key={tab.id}
              onMouseDown={(e) => {
                if (e.button === 1) e.preventDefault();
              }}
              onAuxClick={(e) => {
                if (e.button === 1) {
                  e.preventDefault();
                  onCloseTab(tab.id);
                }
              }}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 6,
                padding: "4px 8px 4px 10px",
                borderRadius: 8,
                background: isActive ? "var(--tvx-accent-soft)" : "var(--tvx-subtle)",
                border: isActive ? "1px solid var(--tvx-accent-border)" : "1px solid transparent",
                fontSize: 12,
                flexShrink: 0,
              }}
            >
              {hasUnread && (
                <span
                  aria-label="Есть новый вывод во вкладке"
                  title="Новый вывод в фоне"
                  style={{
                    fontSize: 9.5,
                    fontWeight: 700,
                    letterSpacing: "0.04em",
                    padding: "1px 4px",
                    borderRadius: 4,
                    background: "var(--tvx-accent)",
                    color: "var(--tvx-bg)",
                    lineHeight: 1.1,
                    flexShrink: 0,
                  }}
                >
                  UPD
                </span>
              )}
              {isRenaming ? (
                <input
                  autoFocus
                  aria-label="Новое имя вкладки"
                  value={editingTabTitle}
                  onChange={(e) => setEditingTabTitle(e.target.value)}
                  onBlur={() => {
                    onRenameTab(tab.id, editingTabTitle);
                    setEditingTabId(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      onRenameTab(tab.id, editingTabTitle);
                      setEditingTabId(null);
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      setEditingTabId(null);
                    }
                  }}
                  style={{
                    width: Math.max(80, Math.min(200, editingTabTitle.length * 8 + 16)),
                    fontSize: 12,
                    fontWeight: 600,
                    color: "var(--tvx-text)",
                    background: "var(--tvx-surface)",
                    border: "1px solid var(--tvx-accent-border)",
                    borderRadius: 4,
                    padding: "1px 5px",
                    outlineColor: "var(--tvx-accent)",
                  }}
                />
              ) : (
                <button
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  tabIndex={isActive ? 0 : -1}
                  title="Двойной клик — переименовать вкладку"
                  onClick={() => onSelectTab(tab.id)}
                  onDoubleClick={() => {
                    setEditingTabId(tab.id);
                    setEditingTabTitle(tab.title);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "ArrowRight") {
                      e.preventDefault();
                      const next = tabs[(tabIdx + 1) % tabs.length];
                      if (next) onSelectTab(next.id);
                    } else if (e.key === "ArrowLeft") {
                      e.preventDefault();
                      const prev = tabs[(tabIdx - 1 + tabs.length) % tabs.length];
                      if (prev) onSelectTab(prev.id);
                    }
                  }}
                  style={{
                    border: "none",
                    background: "transparent",
                    color: isActive ? "var(--tvx-text)" : "var(--tvx-muted)",
                    fontWeight: isActive ? 600 : 400,
                    cursor: "pointer",
                    whiteSpace: "nowrap",
                  }}
                >
                  {tab.title}
                </button>
              )}
              <button
                type="button"
                aria-label={`Закрыть вкладку ${tab.title}`}
                onClick={() => onCloseTab(tab.id)}
                style={{
                  border: "none",
                  background: "transparent",
                  color: "var(--tvx-muted)",
                  cursor: "pointer",
                  fontSize: 13,
                  lineHeight: 1,
                }}
              >
                ×
              </button>
            </div>
          );
        })}
        {localShellAvailable && (
          <Button size="sm" style={{ whiteSpace: "nowrap", flexShrink: 0 }} onClick={onOpenLocalShell}>
            + Вкладка
          </Button>
        )}
        <Button size="sm" style={{ whiteSpace: "nowrap", flexShrink: 0 }} onClick={onOpenPalette}>
          {isMobile ? "+ Хост" : "+ Хост (⌘K)"}
        </Button>
      </div>

      {leafCount > 1 && !isMobile && (
        <Button
          size="sm"
          style={{ whiteSpace: "nowrap", flexShrink: 0 }}
          onClick={() => onSaveWorkspacePreset(activeTab.title)}
        >
          Сохранить Workspace
        </Button>
      )}
    </div>
  );
}

export interface BroadcastSafetyBarProps {
  activeTab: WorkspaceTab;
  broadcastSessionIds: string[];
  sessionsMap: Record<string, LiveSession>;
  onToggleSession: (sessionId: string, included: boolean) => void;
  onStopBroadcast: () => void;
}

export function BroadcastSafetyBar({
  activeTab,
  broadcastSessionIds,
  sessionsMap,
  onToggleSession,
  onStopBroadcast,
}: BroadcastSafetyBarProps) {
  return (
    <div
      role="region"
      aria-label="Панель мультиввода"
      style={{
        padding: "5px 12px",
        background: "var(--tvx-warning-soft, var(--tvx-accent-soft))",
        borderBottom: "1px solid var(--tvx-warning)",
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 10,
        flexWrap: "wrap",
        fontSize: 12,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <span style={{ color: "var(--tvx-warning)", fontWeight: 700 }}>
          Мультиввод активен ({broadcastSessionIds.length}):
        </span>
        {collectLeafPanes(activeTab.root).map((leaf) => {
          const s = sessionsMap[leaf.sessionId];
          if (!s) return null;
          const included = broadcastSessionIds.includes(leaf.sessionId);
          return (
            <label
              key={leaf.paneId}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
                cursor: "pointer",
                color: s.environment === "prod" ? "var(--tvx-danger)" : "var(--tvx-text)",
                fontWeight: s.environment === "prod" ? 600 : 400,
              }}
            >
              <Checkbox
                checked={included}
                onCheckedChange={(chk) => onToggleSession(leaf.sessionId, Boolean(chk))}
              />
              <span>
                {s.environment === "prod" ? "[PROD] " : ""}
                {s.title}
              </span>
            </label>
          );
        })}
      </div>
      <Button size="sm" destructive onClick={onStopBroadcast}>
        Остановить мультиввод
      </Button>
    </div>
  );
}
