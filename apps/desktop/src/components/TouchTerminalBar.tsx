import { useEffect, useSyncExternalStore } from "react";
import { Button, Glass } from "glisse";
import { useTerminvoxStore } from "../store/useTerminvoxStore";

interface StickyModifierState {
  ctrl: boolean;
  alt: boolean;
}

const EMPTY_MODIFIERS: StickyModifierState = { ctrl: false, alt: false };
const stickyModifierMap = new Map<string, StickyModifierState>();
const stickyListeners = new Set<() => void>();

function notifyModifierListeners() {
  for (const listener of stickyListeners) {
    listener();
  }
}

function getStickyModifiers(sessionId: string): StickyModifierState {
  return stickyModifierMap.get(sessionId) ?? EMPTY_MODIFIERS;
}

function setStickyModifiers(sessionId: string, next: StickyModifierState) {
  if (!next.ctrl && !next.alt) {
    stickyModifierMap.delete(sessionId);
  } else {
    stickyModifierMap.set(sessionId, next);
  }
  notifyModifierListeners();
}

function subscribeStickyModifiers(listener: () => void): () => void {
  stickyListeners.add(listener);
  return () => {
    stickyListeners.delete(listener);
  };
}

/**
 * Applies and consumes any sticky TouchTerminalBar Ctrl/Alt modifier for a session's input stream.
 */
export function applyTouchModifiers(sessionId: string, data: string): string {
  const mods = stickyModifierMap.get(sessionId);
  if (!mods || (!mods.ctrl && !mods.alt) || !data) {
    return data;
  }

  let transformed = data;
  if (mods.ctrl) {
    if (data.length === 1) {
      if (data === " " || data === "@") {
        transformed = "\x00";
      } else if (data === "[") {
        transformed = "\x1b";
      } else if (data === "\\") {
        transformed = "\x1c";
      } else if (data === "]") {
        transformed = "\x1d";
      } else if (data === "^") {
        transformed = "\x1e";
      } else if (data === "_") {
        transformed = "\x1f";
      } else {
        const upper = data.toUpperCase();
        const code = upper.charCodeAt(0) - 64;
        if (code >= 1 && code <= 26) {
          transformed = String.fromCharCode(code);
        }
      }
    } else if (/^\x1b\[[ABCD]$/.test(data)) {
      transformed = `\x1b[1;5${data[2]}`;
    }
  }
  if (mods.alt && !transformed.startsWith("\x1b")) {
    transformed = `\x1b${transformed}`;
  }

  setStickyModifiers(sessionId, EMPTY_MODIFIERS);
  return transformed;
}

export function TouchTerminalBar({
  sessionId,
  onPasteText,
}: {
  sessionId: string;
  onPasteText?: (text: string) => void;
}) {
  const sendTerminalInput = useTerminvoxStore((s) => s.sendTerminalInput);
  const terminalFontSize = useTerminvoxStore((s) => s.terminalFontSize);
  const setTerminalFontSize = useTerminvoxStore((s) => s.setTerminalFontSize);

  useEffect(() => {
    return () => {
      if (stickyModifierMap.delete(sessionId)) {
        notifyModifierListeners();
      }
    };
  }, [sessionId]);

  const modifiers = useSyncExternalStore(
    subscribeStickyModifiers,
    () => getStickyModifiers(sessionId),
    () => EMPTY_MODIFIERS
  );
  const ctrlSticky = modifiers.ctrl;
  const altSticky = modifiers.alt;

  const sendKey = (raw: string, charForModifier?: string) => {
    if (ctrlSticky && charForModifier) {
      const code = charForModifier.toUpperCase().charCodeAt(0) - 64;
      if (code >= 1 && code <= 26) {
        const prefix = altSticky ? "\x1b" : "";
        sendTerminalInput(sessionId, `${prefix}${String.fromCharCode(code)}`);
        setStickyModifiers(sessionId, EMPTY_MODIFIERS);
        return;
      }
    }
    if (altSticky) {
      sendTerminalInput(sessionId, raw.startsWith("\x1b") ? raw : `\x1b${raw}`);
      setStickyModifiers(sessionId, EMPTY_MODIFIERS);
      return;
    }
    sendTerminalInput(sessionId, raw);
  };

  const preventFocusSteal = (e: React.MouseEvent | React.PointerEvent) => {
    e.preventDefault();
  };

  return (
    <div
      className="tvx-touchbar"
      style={{ padding: "6px 10px", background: "var(--tvx-toolbar-bg)", borderTop: "1px solid var(--tvx-border)" }}
    >
      <Glass
        variant="regular"
        className="tvx-no-scrollbar"
        style={{
          borderRadius: 12,
          padding: "4px 6px",
          display: "flex",
          alignItems: "center",
          gap: 6,
          overflowX: "auto",
        }}
      >
        <Button size="sm" aria-label="Клавиша Escape" onMouseDown={preventFocusSteal} onPointerDown={preventFocusSteal} onClick={() => sendKey("\x1b")}>
          Esc
        </Button>
        <Button size="sm" aria-label="Клавиша Tab" onMouseDown={preventFocusSteal} onPointerDown={preventFocusSteal} onClick={() => sendKey("\t")}>
          Tab
        </Button>
        <Button
          size="sm"
          aria-pressed={ctrlSticky}
          aria-label="Модификатор Ctrl"
          variant={ctrlSticky ? "filled" : "glass"}
          onMouseDown={preventFocusSteal}
          onClick={() => setStickyModifiers(sessionId, { ctrl: !ctrlSticky, alt: altSticky })}
        >
          Ctrl
        </Button>
        <Button
          size="sm"
          aria-pressed={altSticky}
          aria-label="Модификатор Alt"
          variant={altSticky ? "filled" : "glass"}
          onMouseDown={preventFocusSteal}
          onClick={() => setStickyModifiers(sessionId, { ctrl: ctrlSticky, alt: !altSticky })}
        >
          Alt
        </Button>
        <Button size="sm" aria-label="Отправить Ctrl+C" onMouseDown={preventFocusSteal} onPointerDown={preventFocusSteal} onClick={() => sendKey("\x03", "c")}>
          ^C
        </Button>
        <Button size="sm" aria-label="Очистить экран Ctrl+L" title="Очистить экран (Ctrl+L)" onMouseDown={preventFocusSteal} onPointerDown={preventFocusSteal} onClick={() => sendKey("\x0c", "l")}>
          ^L
        </Button>
        <Button size="sm" aria-label="Поиск по истории Ctrl+R" title="Поиск по истории оболочки (Ctrl+R)" onMouseDown={preventFocusSteal} onPointerDown={preventFocusSteal} onClick={() => sendKey("\x12", "r")}>
          ^R
        </Button>
        <Button size="sm" aria-label="Конец ввода Ctrl+D" title="EOF / закрыть оболочку (Ctrl+D)" onMouseDown={preventFocusSteal} onPointerDown={preventFocusSteal} onClick={() => sendKey("\x04", "d")}>
          ^D
        </Button>
        <Button size="sm" aria-label="Приостановить процесс Ctrl+Z" title="Приостановить процесс (Ctrl+Z)" onMouseDown={preventFocusSteal} onPointerDown={preventFocusSteal} onClick={() => sendKey("\x1a", "z")}>
          ^Z
        </Button>
        <Button size="sm" aria-label="Вставить из буфера обмена" onMouseDown={preventFocusSteal} onPointerDown={preventFocusSteal} onClick={() => {
          void navigator.clipboard?.readText().then((txt) => {
            if (!txt) return;
            if (onPasteText) onPasteText(txt);
            else sendTerminalInput(sessionId, txt);
          }).catch(() => {});
        }}>
          Вставить
        </Button>
        <Button size="sm" aria-label="Символ вертикальной черты" onMouseDown={preventFocusSteal} onPointerDown={preventFocusSteal} onClick={() => sendKey("|", "|")}>
          |
        </Button>
        <Button size="sm" aria-label="Символ слеш" onMouseDown={preventFocusSteal} onPointerDown={preventFocusSteal} onClick={() => sendKey("/", "/")}>
          /
        </Button>
        <Button size="sm" aria-label="Символ тильда" onMouseDown={preventFocusSteal} onPointerDown={preventFocusSteal} onClick={() => sendKey("~", "~")}>
          ~
        </Button>
        <Button size="sm" aria-label="Клавиша Home" onMouseDown={preventFocusSteal} onPointerDown={preventFocusSteal} onClick={() => sendKey("\x1b[H")}>
          Home
        </Button>
        <Button size="sm" aria-label="Клавиша End" onMouseDown={preventFocusSteal} onPointerDown={preventFocusSteal} onClick={() => sendKey("\x1b[F")}>
          End
        </Button>
        <Button size="sm" aria-label="Страница вверх PgUp" onMouseDown={preventFocusSteal} onPointerDown={preventFocusSteal} onClick={() => sendKey("\x1b[5~")}>
          PgUp
        </Button>
        <Button size="sm" aria-label="Страница вниз PgDn" onMouseDown={preventFocusSteal} onPointerDown={preventFocusSteal} onClick={() => sendKey("\x1b[6~")}>
          PgDn
        </Button>
        <Button size="sm" aria-label="Стрелка вверх" onMouseDown={preventFocusSteal} onPointerDown={preventFocusSteal} onClick={() => sendKey("\x1b[A")}>
          ↑
        </Button>
        <Button size="sm" aria-label="Стрелка вниз" onMouseDown={preventFocusSteal} onPointerDown={preventFocusSteal} onClick={() => sendKey("\x1b[B")}>
          ↓
        </Button>
        <Button size="sm" aria-label="Стрелка влево" onMouseDown={preventFocusSteal} onPointerDown={preventFocusSteal} onClick={() => sendKey("\x1b[D")}>
          ←
        </Button>
        <Button size="sm" aria-label="Стрелка вправо" onMouseDown={preventFocusSteal} onPointerDown={preventFocusSteal} onClick={() => sendKey("\x1b[C")}>
          →
        </Button>
        <Button size="sm" aria-label="Уменьшить размер шрифта" onMouseDown={preventFocusSteal} onPointerDown={preventFocusSteal} onClick={() => setTerminalFontSize(terminalFontSize - 1)}>
          A-
        </Button>
        <Button size="sm" aria-label="Увеличить размер шрифта" onMouseDown={preventFocusSteal} onPointerDown={preventFocusSteal} onClick={() => setTerminalFontSize(terminalFontSize + 1)}>
          A+
        </Button>
      </Glass>
    </div>
  );
}
