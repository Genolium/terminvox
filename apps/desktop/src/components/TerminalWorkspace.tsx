import { useCallback, useEffect, useState } from "react";
import "@xterm/xterm/css/xterm.css";
import { Button, Select } from "glisse";
import { isTauriEnvironment } from "@terminvox/transport";
import { useIsMobile } from "../hooks/useIsMobile";
import { collectLeafPanes, useTerminvoxStore } from "../store/useTerminvoxStore";
import { SplitTreeRenderer } from "./terminal/SplitTreeRenderer";
import { SplitLeafPane } from "./terminal/TerminalPane";
import { BroadcastSafetyBar, TerminalTabBar } from "./terminal/TerminalTabBar";

export function TerminalWorkspace() {
  const isMobile = useIsMobile();
  const tabs = useTerminvoxStore((s) => s.tabs);
  const activeTabId = useTerminvoxStore((s) => s.activeTabId);
  const unreadTabIds = useTerminvoxStore((s) => s.unreadTabIds);
  const section = useTerminvoxStore((s) => s.section);
  const setActiveTab = useTerminvoxStore((s) => s.setActiveTab);
  const renameTab = useTerminvoxStore((s) => s.renameTab);
  const closeTab = useTerminvoxStore((s) => s.closeTab);
  const openLocalShell = useTerminvoxStore((s) => s.openLocalShell);
  const gatewayHostLocalDisabled = useTerminvoxStore((s) => s.gatewayHostLocalDisabled);
  const localShellAvailable = isTauriEnvironment() || !gatewayHostLocalDisabled;
  const setActivePane = useTerminvoxStore((s) => s.setActivePane);
  const setSection = useTerminvoxStore((s) => s.setSection);
  const setPaletteOpen = useTerminvoxStore((s) => s.setPaletteOpen);
  const saveWorkspacePreset = useTerminvoxStore((s) => s.saveWorkspacePreset);
  const broadcastEnabled = useTerminvoxStore((s) => s.broadcastEnabled);
  const broadcastSessionIds = useTerminvoxStore((s) => s.broadcastSessionIds);
  const sessionsMap = useTerminvoxStore((s) => s.sessions);
  const setBroadcastSessionIncluded = useTerminvoxStore((s) => s.setBroadcastSessionIncluded);
  const stopBroadcast = useTerminvoxStore((s) => s.stopBroadcast);

  const [newShellChoice, setNewShellChoice] = useState<"auto" | "pwsh" | "cmd" | "wsl" | "bash" | "zsh">("auto");
  const [zoomedByTab, setZoomedByTab] = useState<Record<string, string | null>>({});

  useEffect(() => {
    const liveIds = new Set(tabs.map((t) => t.id));
    setZoomedByTab((prev) => {
      let changed = false;
      const next: Record<string, string | null> = {};
      for (const [k, v] of Object.entries(prev)) {
        if (liveIds.has(k)) next[k] = v;
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [tabs]);

  const handleToggleZoom = useCallback((tId: string, pId: string) => {
    setZoomedByTab((prev) => ({
      ...prev,
      [tId]: prev[tId] === pId ? null : pId,
    }));
  }, []);

  // Alt+[ / Alt+] cycles focus between split panes in the active tab
  useEffect(() => {
    if (section !== "shell") return;
    const active = tabs.find((t) => t.id === activeTabId) ?? tabs[0];
    if (!active) return;
    const leaves = collectLeafPanes(active.root);
    if (leaves.length < 2) return;
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (e.code !== "BracketLeft" && e.code !== "BracketRight") return;
      e.preventDefault();
      const idx = Math.max(0, leaves.findIndex((l) => l.paneId === active.activePaneId));
      const nextIdx =
        e.code === "BracketLeft" ? (idx - 1 + leaves.length) % leaves.length : (idx + 1) % leaves.length;
      setActivePane(leaves[nextIdx].paneId);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [activeTabId, section, setActivePane, tabs]);

  // Ctrl+Tab / Ctrl+Shift+Tab switches workspace tabs when shell view is active
  useEffect(() => {
    if (section !== "shell" || tabs.length < 2) return;
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.key !== "Tab") return;
      e.preventDefault();
      const idx = Math.max(0, tabs.findIndex((t) => t.id === activeTabId));
      const nextIdx = e.shiftKey ? (idx - 1 + tabs.length) % tabs.length : (idx + 1) % tabs.length;
      setActiveTab(tabs[nextIdx].id);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [activeTabId, section, setActiveTab, tabs]);

  const activeTab = tabs.find((t) => t.id === activeTabId) ?? tabs[0];

  if (tabs.length === 0 || !activeTab) {
    return (
      <div
        className="tvx-page"
        style={{
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: 16,
          overflowY: "auto",
        }}
      >
        <div style={{ textAlign: "center", maxWidth: 460 }}>
          <h2 style={{ fontSize: 18, fontWeight: 600, marginBottom: 6 }}>Нет открытых вкладок терминала</h2>
          <p style={{ fontSize: 13.5, color: "var(--tvx-muted)", lineHeight: 1.5 }}>
            Откройте SSH-сервер из инвентаря «Хосты» (через ⌘K) или запустите чистую локальную консоль.
          </p>
        </div>
        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", justifyContent: "center" }}>
          {localShellAvailable && (
            <>
              <Select
                aria-label="Профиль шелла"
                size="sm"
                value={newShellChoice}
                onValueChange={(v) => setNewShellChoice(v as typeof newShellChoice)}
                items={[
                  { value: "auto", label: "Авто (Shell)" },
                  { value: "pwsh", label: "PowerShell" },
                  { value: "wsl", label: "WSL" },
                  { value: "cmd", label: "CMD" },
                  { value: "bash", label: "Bash" },
                  { value: "zsh", label: "Zsh" },
                ]}
              />
              <Button variant="filled" onClick={() => void openLocalShell(newShellChoice)}>
                + Локальный терминал
              </Button>
            </>
          )}
          <Button variant={localShellAvailable ? "glass" : "filled"} onClick={() => setSection("hosts")}>
            Перейти к Хостам
          </Button>
          <Button onClick={() => setPaletteOpen(true)}>⌘K Быстрый вход</Button>
        </div>
      </div>
    );
  }

  const leafCount = collectLeafPanes(activeTab.root).length;

  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        paddingTop: isMobile ? "calc(58px + var(--tvx-safe-top))" : "calc(56px + var(--tvx-safe-top))",
        paddingBottom: isMobile ? "calc(62px + var(--tvx-safe-bottom))" : "var(--tvx-safe-bottom)",
        display: "flex",
        flexDirection: "column",
      }}
    >
      <TerminalTabBar
        tabs={tabs}
        activeTab={activeTab}
        unreadTabIds={unreadTabIds}
        isMobile={isMobile}
        localShellAvailable={localShellAvailable}
        leafCount={leafCount}
        onSelectTab={setActiveTab}
        onRenameTab={renameTab}
        onCloseTab={(tabId) => void closeTab(tabId)}
        onOpenLocalShell={() => void openLocalShell("auto")}
        onOpenPalette={() => setPaletteOpen(true)}
        onSaveWorkspacePreset={(title) => void saveWorkspacePreset(title)}
      />

      {/* Tab-scoped Broadcast Safety Bar */}
      {broadcastEnabled && activeTab && (
        <BroadcastSafetyBar
          activeTab={activeTab}
          broadcastSessionIds={broadcastSessionIds}
          sessionsMap={sessionsMap}
          onToggleSession={setBroadcastSessionIncluded}
          onStopBroadcast={stopBroadcast}
        />
      )}

      {/* Keep-Alive Tab Canvases */}
      <div style={{ flex: 1, minHeight: 0, position: "relative" }}>
        {tabs.map((tab) => {
          const isTabActive = tab.id === activeTab.id;
          const tabLeaves = collectLeafPanes(tab.root);
          const candidateZoomId = zoomedByTab[tab.id] ?? null;
          const zoomedPaneId =
            candidateZoomId && tabLeaves.length > 1 && tabLeaves.some((l) => l.paneId === candidateZoomId)
              ? candidateZoomId
              : null;

          return (
            <div
              key={tab.id}
              style={{
                position: "absolute",
                inset: 0,
                display: isTabActive ? "flex" : "none",
                minWidth: 0,
                minHeight: 0,
              }}
            >
              <SplitTreeRenderer
                tabId={tab.id}
                activePaneId={tab.activePaneId}
                node={tab.root}
                isVisible={section === "shell" && isTabActive}
                zoomedPaneId={zoomedPaneId}
                renderPane={({ tabId: tId, paneId: pId, activePaneId: actId, sessionId, isVisible: vis, isZoomed }) => (
                  <SplitLeafPane
                    tabId={tId}
                    paneId={pId}
                    activePaneId={actId}
                    sessionId={sessionId}
                    isVisible={vis}
                    isZoomed={isZoomed}
                    onToggleZoom={handleToggleZoom}
                  />
                )}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}
