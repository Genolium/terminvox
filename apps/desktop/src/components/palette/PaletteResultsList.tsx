import { Button, Switch } from "glisse";
import type { HostConfig, PortForwardRule, SnippetRecord, TerminalTheme, parseQuickConnect } from "@terminvox/core";
import { HighlightedText } from "./paletteFuzzy";

export interface PaletteGlobalAction {
  id: string;
  label: string;
  hint: string;
  run: () => Promise<unknown> | unknown;
}

export interface PaletteResultsListProps {
  quickParsed: ReturnType<typeof parseQuickConnect>;
  trimmedQuery: string;
  activeActionId?: string;
  selectableCount: number;
  activeTabId: string | null;
  filteredTabs: Array<{ id: string; title: string }>;
  filteredHosts: Array<{ host: HostConfig; labelIndices: number[] | undefined }>;
  filteredTunnels: PortForwardRule[];
  activeTunnels: Array<{ ruleId: string }>;
  filteredSnippets: Array<{ snip: SnippetRecord; nameIndices: number[] | undefined }>;
  filteredHistory: string[];
  filteredThemes: TerminalTheme[];
  globalActions: PaletteGlobalAction[];
  getHostUsername: (host: HostConfig) => string;
  onQuickConnect: () => void;
  onSelectTab: (tabId: string) => void;
  onOpenHost: (host: HostConfig) => void;
  onEditHost: (hostId: string) => void;
  onToggleTunnel: (rule: PortForwardRule) => void;
  onRunSnippet: (snip: SnippetRecord) => void;
  onSelectHistory: (cmd: string) => void;
  onApplyTheme: (themeId: string) => void;
  onRunAction: (act: PaletteGlobalAction) => void;
}

export function PaletteResultsList({
  quickParsed,
  trimmedQuery,
  activeActionId,
  selectableCount,
  activeTabId,
  filteredTabs,
  filteredHosts,
  filteredTunnels,
  activeTunnels,
  filteredSnippets,
  filteredHistory,
  filteredThemes,
  globalActions,
  getHostUsername,
  onQuickConnect,
  onSelectTab,
  onOpenHost,
  onEditHost,
  onToggleTunnel,
  onRunSnippet,
  onSelectHistory,
  onApplyTheme,
  onRunAction,
}: PaletteResultsListProps) {
  return (
    <div
      id="tvx-palette-listbox"
      role="listbox"
      aria-label="Результаты командной палитры"
      style={{ display: "flex", flexDirection: "column", gap: 3 }}
    >
      {quickParsed && (
        <button
          id="tvx-pal-quick"
          role="option"
          aria-selected={activeActionId === "quick"}
          type="button"
          onClick={onQuickConnect}
          style={{
            textAlign: "left",
            width: "100%",
            padding: "10px 12px",
            borderRadius: 12,
            border: activeActionId === "quick" ? "1.5px solid var(--tvx-accent)" : "1px solid var(--tvx-accent-border)",
            background: "var(--tvx-accent-soft)",
            color: "var(--tvx-text)",
            cursor: "pointer",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            marginBottom: 4,
          }}
        >
          <div>
            <div style={{ fontSize: 13.5, fontWeight: 600 }}>
              {quickParsed.protocol === "local"
                ? `Открыть локальный шелл (${quickParsed.address})`
                : `Быстрое SSH-подключение: ${quickParsed.username || "root"}@${quickParsed.address}:${quickParsed.port}`}
            </div>
            <div style={{ fontSize: 11.5, color: "var(--tvx-text-secondary)" }}>Нажмите Enter для запуска сессии</div>
          </div>
          <span style={{ fontFamily: "var(--tvx-mono)", fontSize: 12 }}>Enter</span>
        </button>
      )}
      {filteredTabs.map((tab) => {
        const id = `tab:${tab.id}`;
        const isSelected = activeActionId === id;
        return (
          <button
            key={id}
            id={`tvx-pal-${id}`}
            role="option"
            aria-selected={isSelected}
            type="button"
            onClick={() => onSelectTab(tab.id)}
            style={{
              textAlign: "left",
              width: "100%",
              padding: "8px 12px",
              borderRadius: 12,
              border: isSelected ? "1px solid var(--tvx-accent-border)" : "1px solid transparent",
              background: isSelected ? "var(--tvx-accent-soft)" : "transparent",
              color: "var(--tvx-text)",
              cursor: "pointer",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <span style={{ width: 64, fontSize: 11.5, color: "var(--tvx-emerald)", fontWeight: 600 }}>Вкладка</span>
              <span style={{ fontSize: 13, fontWeight: 500 }}>{tab.title}</span>
            </div>
            <span style={{ fontFamily: "var(--tvx-mono)", fontSize: 11.5, color: "var(--tvx-muted)" }}>
              {tab.id === activeTabId ? "Активна" : "Перейти"}
            </span>
          </button>
        );
      })}

      {filteredHosts.map(({ host, labelIndices }) => {
        const username = getHostUsername(host);
        const id = `host:${host.id}`;
        const isSelected = activeActionId === id;
        return (
          <div
            key={id}
            role="presentation"
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              padding: "4px 6px",
              borderRadius: 12,
              background: isSelected ? "var(--tvx-accent-soft)" : "var(--tvx-subtle)",
              border: isSelected ? "1px solid var(--tvx-accent-border)" : "1px solid transparent",
            }}
          >
            <button
              id={`tvx-pal-${id}`}
              role="option"
              aria-selected={isSelected}
              type="button"
              onClick={() => onOpenHost(host)}
              style={{
                flex: 1,
                textAlign: "left",
                padding: "6px 8px",
                border: "none",
                background: "transparent",
                color: "var(--tvx-text)",
                cursor: "pointer",
                display: "flex",
                alignItems: "center",
                gap: 12,
              }}
            >
              <span
                style={{
                  width: 64,
                  fontSize: 11.5,
                  color: host.environment === "prod" ? "var(--tvx-danger)" : "var(--tvx-muted)",
                  fontWeight: host.environment === "prod" ? 700 : 500,
                }}
              >
                {host.pinned ? "★ " : ""}
                {host.environment === "prod" ? "PROD" : host.protocol.toUpperCase()}
              </span>
              <div>
                <div style={{ fontSize: 13.5, fontWeight: 600 }}>
                  <HighlightedText text={host.label} indices={labelIndices} />
                </div>
                <div style={{ fontFamily: "var(--tvx-mono)", fontSize: 11.5, color: "var(--tvx-muted)" }}>
                  {username}@{host.address}:{host.port}
                </div>
              </div>
            </button>
            <Button size="sm" onClick={() => onEditHost(host.id)}>
              Изм.
            </Button>
          </div>
        );
      })}

      {filteredTunnels.map((rule) => {
        const id = `tunnel:${rule.id}`;
        const isSelected = activeActionId === id;
        const live = activeTunnels.find((a) => a.ruleId === rule.id);
        return (
          <div
            key={id}
            role="presentation"
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              padding: "4px 6px",
              borderRadius: 12,
              background: isSelected ? "var(--tvx-accent-soft)" : "transparent",
              border: isSelected ? "1px solid var(--tvx-accent-border)" : "1px solid transparent",
            }}
          >
            <button
              id={`tvx-pal-${id}`}
              role="option"
              aria-selected={isSelected}
              type="button"
              onClick={() => onToggleTunnel(rule)}
              style={{
                flex: 1,
                textAlign: "left",
                padding: "6px 8px",
                border: "none",
                background: "transparent",
                color: "var(--tvx-text)",
                cursor: "pointer",
                display: "flex",
                alignItems: "center",
                gap: 12,
              }}
            >
              <span style={{ width: 64, fontSize: 11.5, color: live ? "var(--tvx-emerald)" : "var(--tvx-muted)", fontWeight: 600 }}>
                Туннель
              </span>
              <div>
                <div style={{ fontSize: 13, fontWeight: 500 }}>{rule.label}</div>
                <div style={{ fontFamily: "var(--tvx-mono)", fontSize: 11.5, color: "var(--tvx-muted)" }}>
                  {rule.bindAddress}:{rule.localPort}
                  {rule.direction !== "dynamic" ? ` -> ${rule.targetHost}:${rule.targetPort}` : " SOCKS5"}
                </div>
              </div>
            </button>
            <Switch
              aria-label={`Переключить туннель ${rule.label}`}
              checked={Boolean(live)}
              onCheckedChange={() => onToggleTunnel(rule)}
            />
          </div>
        );
      })}

      {filteredSnippets.map(({ snip, nameIndices }) => {
        const id = `snip:${snip.id}`;
        const isSelected = activeActionId === id;
        return (
          <button
            key={id}
            id={`tvx-pal-${id}`}
            role="option"
            aria-selected={isSelected}
            type="button"
            onClick={() => onRunSnippet(snip)}
            style={{
              textAlign: "left",
              width: "100%",
              padding: "8px 12px",
              borderRadius: 12,
              border: isSelected ? "1px solid var(--tvx-accent-border)" : "1px solid transparent",
              background: isSelected ? "var(--tvx-accent-soft)" : "transparent",
              color: "var(--tvx-text)",
              cursor: "pointer",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <span style={{ width: 64, fontSize: 11.5, color: "var(--tvx-muted)" }}>Сниппет</span>
              <div>
                <div style={{ fontSize: 13, fontWeight: 500 }}>
                  <HighlightedText text={snip.name} indices={nameIndices} />
                </div>
                <div style={{ fontFamily: "var(--tvx-mono)", fontSize: 11.5, color: "var(--tvx-muted)" }}>
                  {snip.script}
                </div>
              </div>
            </div>
            <span style={{ fontFamily: "var(--tvx-mono)", fontSize: 11.5, color: "var(--tvx-text-secondary)" }}>
              Вставить
            </span>
          </button>
        );
      })}

      {filteredHistory.map((cmd, histIdx) => {
        const id = `hist:${histIdx}`;
        const isSelected = activeActionId === id;
        return (
          <button
            key={id}
            id={`tvx-pal-hist-${histIdx}`}
            role="option"
            aria-selected={isSelected}
            type="button"
            onClick={() => onSelectHistory(cmd)}
            style={{
              textAlign: "left",
              width: "100%",
              padding: "8px 12px",
              borderRadius: 12,
              border: isSelected ? "1px solid var(--tvx-accent-border)" : "1px solid transparent",
              background: isSelected ? "var(--tvx-accent-soft)" : "transparent",
              color: "var(--tvx-text)",
              cursor: "pointer",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 12, minWidth: 0 }}>
              <span style={{ width: 64, fontSize: 11.5, color: "var(--tvx-muted)", flexShrink: 0 }}>История</span>
              <span
                style={{
                  fontFamily: "var(--tvx-mono)",
                  fontSize: 12.5,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {cmd}
              </span>
            </div>
            <span style={{ fontFamily: "var(--tvx-mono)", fontSize: 11.5, color: "var(--tvx-text-secondary)" }}>
              В шелл
            </span>
          </button>
        );
      })}

      {filteredThemes.map((th) => {
        const id = `theme:${th.id}`;
        const isSelected = activeActionId === id;
        const swatches = [th.background, th.foreground, th.cursor, th.green, th.blue, th.magenta];
        return (
          <button
            key={id}
            id={`tvx-pal-${id}`}
            role="option"
            aria-selected={isSelected}
            type="button"
            onClick={() => onApplyTheme(th.id)}
            style={{
              textAlign: "left",
              width: "100%",
              padding: "8px 12px",
              borderRadius: 12,
              border: isSelected ? "1px solid var(--tvx-accent-border)" : "1px solid transparent",
              background: isSelected ? "var(--tvx-accent-soft)" : "transparent",
              color: "var(--tvx-text)",
              cursor: "pointer",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <span style={{ width: 64, fontSize: 11.5, color: "var(--tvx-muted)" }}>Тема</span>
              <span style={{ fontSize: 13, fontWeight: 500 }}>{th.name}</span>
              <span style={{ display: "inline-flex", gap: 3 }}>
                {swatches.map((hex, i) => (
                  <span
                    key={i}
                    style={{
                      width: 10,
                      height: 10,
                      borderRadius: 3,
                      background: hex,
                      border: "1px solid var(--tvx-border)",
                    }}
                  />
                ))}
              </span>
            </div>
            <span style={{ fontFamily: "var(--tvx-mono)", fontSize: 11.5, color: "var(--tvx-text-secondary)" }}>
              Применить
            </span>
          </button>
        );
      })}

      {globalActions.map((act) => {
        const isSelected = activeActionId === act.id;
        return (
          <button
            key={act.id}
            id={`tvx-pal-${act.id}`}
            role="option"
            aria-selected={isSelected}
            type="button"
            onClick={() => onRunAction(act)}
            style={{
              textAlign: "left",
              width: "100%",
              padding: "8px 12px",
              borderRadius: 12,
              border: isSelected ? "1px solid var(--tvx-accent-border)" : "1px solid transparent",
              background: isSelected ? "var(--tvx-accent-soft)" : "transparent",
              color: "var(--tvx-text)",
              cursor: "pointer",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <span style={{ width: 64, fontSize: 11.5, color: "var(--tvx-accent)" }}>Команда</span>
              <span style={{ fontSize: 13, fontWeight: 500 }}>{act.label}</span>
            </div>
            <span style={{ fontFamily: "var(--tvx-mono)", fontSize: 11.5, color: "var(--tvx-muted)" }}>{act.hint}</span>
          </button>
        );
      })}
      {selectableCount === 0 && trimmedQuery && (
        <div style={{ padding: "18px 12px", textAlign: "center", fontSize: 13, color: "var(--tvx-muted)" }}>
          Ничего не найдено по запросу «{trimmedQuery}».
        </div>
      )}
    </div>
  );
}
