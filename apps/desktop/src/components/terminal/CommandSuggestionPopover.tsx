import { X } from "lucide-react";
import type { CommandSuggestion, SuggestionAnchor } from "./xtermHelpers";

export function CommandSuggestionPopover({
  suggestions,
  selectedIdx,
  historyOpen,
  typedLine,
  anchor,
  hasCommandHistory,
  onApply,
  onClearHistory,
  onDismiss,
}: {
  suggestions: CommandSuggestion[];
  selectedIdx: number;
  historyOpen: boolean;
  typedLine: string;
  anchor: SuggestionAnchor;
  hasCommandHistory: boolean;
  onApply: (cmd: string, executeNow: boolean) => void;
  onClearHistory: () => void;
  onDismiss: () => void;
}) {
  const isEmptyHistory = historyOpen && typedLine.trim().length === 0 && suggestions.length === 0;
  if (suggestions.length === 0 && !isEmptyHistory) return null;

  return (
    <div
      role="listbox"
      aria-label="Подсказки команд"
      data-placement={anchor.placement}
      style={{
        position: "absolute",
        ...(anchor.top !== undefined ? { top: anchor.top } : {}),
        ...(anchor.bottom !== undefined ? { bottom: anchor.bottom } : {}),
        ...(anchor.left !== undefined ? { left: anchor.left } : {}),
        ...(anchor.right !== undefined ? { right: anchor.right } : {}),
        width: "max-content",
        minWidth: Math.min(260, anchor.maxWidth),
        maxWidth: anchor.maxWidth,
        maxHeight: anchor.maxHeight,
        overflowY: "auto",
        zIndex: 22,
        background: "var(--tvx-surface)",
        border: "1px solid var(--tvx-border)",
        borderRadius: 10,
        padding: 5,
        boxShadow: "0 12px 32px rgba(0, 0, 0, 0.35)",
        display: "flex",
        flexDirection: "column",
        gap: 2,
      }}
    >
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 10,
          padding: "2px 6px 4px",
          fontSize: 11,
          color: "var(--tvx-muted)",
        }}
      >
        <span>
          {historyOpen && typedLine.trim().length === 0
            ? `Недавние команды (${suggestions.length})`
            : "Подсказки · Tab / → дополнить · ↑↓ выбор · Esc"}
        </span>
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
          {historyOpen && hasCommandHistory && (
            <button
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                onClearHistory();
              }}
              style={{
                border: "none",
                background: "transparent",
                color: "var(--tvx-danger)",
                fontSize: 11,
                cursor: "pointer",
              }}
            >
              Очистить
            </button>
          )}
          <button
            type="button"
            aria-label="Скрыть подсказки"
            title="Скрыть подсказки (Esc)"
            onMouseDown={(e) => {
              e.preventDefault();
              onDismiss();
            }}
            style={{
              border: "none",
              background: "transparent",
              color: "var(--tvx-muted)",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              padding: 2,
              borderRadius: 4,
              cursor: "pointer",
            }}
          >
            <X size={12} strokeWidth={1.8} />
          </button>
        </div>
      </div>

      {isEmptyHistory ? (
        <div style={{ padding: "8px 6px", fontSize: 12, color: "var(--tvx-muted)" }}>
          История команд пуста — выполненные команды появятся здесь автоматически.
        </div>
      ) : suggestions.map((item, idx) => {
        const active = idx === Math.min(selectedIdx, suggestions.length - 1);
        return (
          <div
            key={`${item.source}-${item.cmd}`}
            role="option"
            aria-selected={active}
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              padding: "5px 8px",
              borderRadius: 8,
              background: active ? "var(--tvx-accent-soft)" : "transparent",
              border: active ? "1px solid var(--tvx-accent-border)" : "1px solid transparent",
            }}
          >
            <button
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
              }}
              onClick={() => onApply(item.cmd, false)}
              style={{
                flex: 1,
                minWidth: 0,
                border: "none",
                background: "transparent",
                textAlign: "left",
                cursor: "pointer",
                display: "flex",
                alignItems: "center",
                gap: 8,
                color: "var(--tvx-text)",
                fontFamily: "var(--tvx-mono)",
                fontSize: 12,
              }}
            >
              <span
                style={{
                  fontFamily: "var(--tvx-sans)",
                  fontSize: 10.5,
                  fontWeight: 600,
                  padding: "1px 6px",
                  borderRadius: 5,
                  background: "var(--tvx-subtle)",
                  color: item.source === "history" ? "var(--tvx-accent)" : "var(--tvx-muted)",
                  flexShrink: 0,
                }}
              >
                {item.source === "history" ? "История" : item.source === "snippet" ? item.label || "Сниппет" : "Шаблон"}
              </span>
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{item.cmd}</span>
            </button>
            <button
              type="button"
              aria-label={`Выполнить команду ${item.cmd}`}
              title="Выполнить сразу"
              onMouseDown={(e) => {
                e.preventDefault();
              }}
              onClick={() => onApply(item.cmd, true)}
              style={{
                border: "1px solid var(--tvx-border)",
                background: "var(--tvx-elevated)",
                color: "var(--tvx-text-secondary)",
                borderRadius: 6,
                padding: "2px 7px",
                fontSize: 11,
                cursor: "pointer",
                flexShrink: 0,
              }}
            >
              ↵
            </button>
          </div>
        );
      })}
    </div>
  );
}
