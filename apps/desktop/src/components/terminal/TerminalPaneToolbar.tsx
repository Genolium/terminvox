import { memo } from "react";
import { Button, Menu, Select } from "glisse";
import {
  Activity,
  CircleDot,
  Copy,
  Download,
  Eraser,
  FolderOpen,
  History,
  Keyboard,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  PlayCircle,
  Radio,
  RefreshCw,
  Search,
  Share2,
  TerminalSquare,
} from "lucide-react";
import { useIsMobile } from "../../hooks/useIsMobile";
import type { LiveSession } from "../../store/useTerminvoxStore";

export const TerminalPaneToolbar = memo(function TerminalPaneToolbar({
  status,
  environment,
  title,
  routeLabel,
  latencyMs,
  cwd,
  kind,
  themeId,
  themeItems,
  fontSize,
  syntaxHighlight,
  historyOpen,
  searchOpen,
  recording,
  broadcastEnabled,
  broadcastCount,
  isZoomed,
  onOpenSftp,
  onChangeTheme,
  onDecreaseFont,
  onIncreaseFont,
  onToggleSyntaxHighlight,
  onToggleHistory,
  onToggleSearch,
  onToggleAi,
  onTogglePulse,
  onToggleRecording,
  onExportLog,
  onExportRawLog,
  onClearTerminal,
  onOpenShare,
  onOpenSnippets,
  onOpenCastPlayer,
  onSplitVertical,
  onSplitHorizontal,
  onToggleBroadcast,
  onToggleTouchBar,
  onToggleZoom,
  onDuplicate,
  onReconnect,
  onClosePane,
}: {
  status: LiveSession["status"];
  environment: LiveSession["environment"];
  title: string;
  routeLabel: string;
  latencyMs?: number;
  cwd?: string;
  kind: LiveSession["kind"];
  themeId: string;
  themeItems: Array<{ value: string; label: string }>;
  fontSize: number;
  syntaxHighlight: boolean;
  historyOpen: boolean;
  searchOpen: boolean;
  recording: boolean;
  broadcastEnabled: boolean;
  broadcastCount?: number;
  isZoomed: boolean;
  onOpenSftp: () => void;
  onChangeTheme: (val: string) => void;
  onDecreaseFont: () => void;
  onIncreaseFont: () => void;
  onToggleSyntaxHighlight: () => void;
  onToggleHistory: () => void;
  onToggleSearch: () => void;
  onToggleAi: () => void;
  onTogglePulse: () => void;
  onToggleRecording: () => void;
  onExportLog: () => void;
  onExportRawLog?: () => void;
  onClearTerminal: () => void;
  onOpenShare: () => void;
  onOpenSnippets: () => void;
  onOpenCastPlayer: () => void;
  onSplitVertical: () => void;
  onSplitHorizontal: () => void;
  onToggleBroadcast: () => void;
  onToggleTouchBar: () => void;
  onToggleZoom: () => void;
  onDuplicate?: () => void;
  onReconnect?: () => void;
  onClosePane: () => void;
}) {
  const isMobile = useIsMobile();
  const statusColor =
    status === "connected"
      ? "var(--tvx-emerald)"
      : status === "connecting" || status === "awaiting-credentials"
        ? "var(--tvx-warning)"
        : "var(--tvx-danger)";

  return (
    <div
      className={isMobile ? "tvx-no-scrollbar" : undefined}
      style={{
        height: isMobile ? 40 : undefined,
        minHeight: 40,
        padding: isMobile ? "4px 10px" : "5px 12px",
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        flexWrap: isMobile ? "nowrap" : "wrap",
        borderBottom: "1px solid var(--tvx-border-soft)",
        background: "var(--tvx-toolbar-bg)",
        fontSize: 12,
        color: "var(--tvx-muted)",
        rowGap: 6,
        columnGap: 8,
        overflowX: isMobile ? "auto" : "visible",
        minWidth: 0,
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 7,
          minWidth: 0,
          flexShrink: isMobile ? 0 : 1,
        }}
      >
        <span
          aria-label={`Статус: ${status}`}
          title={`Статус: ${status}`}
          style={{
            width: 8,
            height: 8,
            borderRadius: "50%",
            background: statusColor,
            flexShrink: 0,
          }}
        />
        {environment === "prod" && (
          <span style={{ color: "var(--tvx-danger)", fontWeight: 700, fontSize: 11, flexShrink: 0 }}>PROD</span>
        )}
        <span style={{ color: "var(--tvx-text)", fontWeight: 600, whiteSpace: "nowrap" }}>{title}</span>
        {!isMobile && (
          <span
            style={{
              fontFamily: "var(--tvx-mono)",
              fontSize: 11,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              maxWidth: 160,
            }}
            title={routeLabel}
          >
            {routeLabel}
          </span>
        )}
        {latencyMs != null && (
          <span
            style={{
              fontFamily: "var(--tvx-mono)",
              fontSize: 10.5,
              padding: "1px 6px",
              borderRadius: 999,
              background: "var(--tvx-subtle)",
              color: latencyMs < 120 ? "var(--tvx-emerald)" : latencyMs < 350 ? "var(--tvx-warning)" : "var(--tvx-danger)",
              fontWeight: 600,
            }}
            title="Время отклика (RTT)"
          >
            {latencyMs} мс
          </span>
        )}
        {cwd && (
          <button
            type="button"
            onClick={onOpenSftp}
            title="Открыть текущую директорию в SFTP"
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              padding: "2px 8px",
              borderRadius: 6,
              border: "1px solid var(--tvx-accent-border)",
              background: "var(--tvx-accent-soft)",
              color: "var(--tvx-accent)",
              fontFamily: "var(--tvx-mono)",
              fontSize: 11,
              cursor: "pointer",
              maxWidth: isMobile ? 130 : 180,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            <FolderOpen size={11} strokeWidth={1.8} />
            <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{cwd}</span>
          </button>
        )}
        {broadcastEnabled && (
          <span style={{ color: "var(--tvx-warning)", fontWeight: 700, whiteSpace: "nowrap" }}>
            Мультиввод{broadcastCount && broadcastCount > 1 ? ` (${broadcastCount})` : ""}
          </span>
        )}
        {recording && (
          <span style={{ color: "var(--tvx-danger)", fontWeight: 700, whiteSpace: "nowrap" }}>● REC</span>
        )}
      </div>

      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 5,
          flexWrap: isMobile ? "nowrap" : "wrap",
          flexShrink: isMobile ? 0 : 1,
        }}
      >
        <Select
          aria-label="Тема панели"
          size="sm"
          value={themeId}
          onValueChange={onChangeTheme}
          items={themeItems}
        />
        {!isMobile && (
          <div style={{ display: "inline-flex", alignItems: "center", gap: 2 }} title={`Размер шрифта: ${fontSize}px`}>
            <Button size="sm" aria-label="Уменьшить шрифт" onClick={onDecreaseFont}>
              A-
            </Button>
            <Button size="sm" aria-label="Увеличить шрифт" onClick={onIncreaseFont}>
              A+
            </Button>
          </div>
        )}
        <Button
          size="sm"
          variant={syntaxHighlight ? "filled" : "glass"}
          onClick={onToggleSyntaxHighlight}
          title="Подсветка синтаксиса вывода в цвета текущей темы"
        >
          Синтаксис
        </Button>
        <Button
          size="sm"
          variant={searchOpen ? "filled" : "glass"}
          icon={<Search size={12} strokeWidth={1.7} />}
          onClick={onToggleSearch}
          title="Поиск в выводе терминала (Ctrl+F)"
        >
          Поиск
        </Button>
        <Button
          size="sm"
          variant={historyOpen ? "filled" : "glass"}
          icon={<History size={12} strokeWidth={1.7} />}
          onClick={onToggleHistory}
          title="История и подсказки предыдущих команд"
        >
          История
        </Button>
        <Button
          size="sm"
          onClick={onToggleAi}
          title="VoxAI помощник (Ctrl+I)"
        >
          VoxAI
        </Button>
        {kind === "ssh" && (
          <Button
            size="sm"
            icon={<Activity size={12} strokeWidth={1.7} />}
            onClick={onTogglePulse}
            title="Мониторинг CPU / RAM / Docker (VoxPulse)"
          >
            VoxPulse
          </Button>
        )}
        <Button size="sm" onClick={onSplitVertical} title="Вертикальный сплит (Ctrl+Shift+D)">
          Сплит ⫿
        </Button>
        <Button size="sm" onClick={onSplitHorizontal} title="Горизонтальный сплит (Ctrl+Shift+E)">
          Сплит ⊟
        </Button>
        <Button
          size="sm"
          variant={isZoomed ? "filled" : "glass"}
          aria-label={isZoomed ? "Выйти из режима фокуса панели" : "Развернуть панель"}
          title={isZoomed ? "Восстановить раскладку (Ctrl+Shift+Enter)" : "Развернуть панель (Ctrl+Shift+Enter)"}
          icon={isZoomed ? <Minimize2 size={12} strokeWidth={1.7} /> : <Maximize2 size={12} strokeWidth={1.7} />}
          onClick={onToggleZoom}
        />
        <Menu
          aria-label="Дополнительные действия терминала"
          align="end"
          icon={<MoreHorizontal size={14} strokeWidth={1.8} />}
          items={[
            {
              label: recording ? "Остановить и скачать .cast" : "Запись сессии (.cast)",
              icon: <CircleDot size={13} strokeWidth={1.7} />,
              destructive: recording,
              onSelect: onToggleRecording,
            },
            {
              label: "Плеер записей (.cast)",
              icon: <PlayCircle size={13} strokeWidth={1.7} />,
              onSelect: onOpenCastPlayer,
            },
            {
              label: "Сниппеты (Ctrl+Shift+S)",
              icon: <TerminalSquare size={13} strokeWidth={1.7} />,
              onSelect: onOpenSnippets,
            },
            {
              label: "Скачать текстовый лог (.log)",
              icon: <Download size={13} strokeWidth={1.7} />,
              onSelect: onExportLog,
            },
            ...(onExportRawLog
              ? [
                  {
                    label: "Скачать сырой лог (.ansi)",
                    icon: <Download size={13} strokeWidth={1.7} />,
                    onSelect: onExportRawLog,
                  },
                ]
              : []),
            {
              label: "Очистить буфер терминала",
              icon: <Eraser size={13} strokeWidth={1.7} />,
              onSelect: onClearTerminal,
            },
            "separator",
            {
              label: broadcastEnabled ? "Выключить мультиввод" : "Мультиввод в сплиты",
              icon: <Radio size={13} strokeWidth={1.7} />,
              onSelect: onToggleBroadcast,
            },
            {
              label: "Совместная сессия (Share)",
              icon: <Share2 size={13} strokeWidth={1.7} />,
              onSelect: onOpenShare,
            },
            {
              label: "Сенсорная панель клавиш",
              icon: <Keyboard size={13} strokeWidth={1.7} />,
              onSelect: onToggleTouchBar,
            },
            ...(onDuplicate
              ? [
                  {
                    label: "Дублировать сессию",
                    icon: <Copy size={13} strokeWidth={1.7} />,
                    onSelect: onDuplicate,
                  },
                ]
              : []),
            ...(onReconnect
              ? [
                  {
                    label: "Переподключить панель (Ctrl+Shift+R)",
                    icon: <RefreshCw size={13} strokeWidth={1.7} />,
                    onSelect: onReconnect,
                  },
                ]
              : []),
          ]}
        />
        <Button size="sm" aria-label="Закрыть панель" onClick={onClosePane}>
          ×
        </Button>
      </div>
    </div>
  );
});
