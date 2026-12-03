import { useSyncExternalStore } from "react";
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
  if (mods.ctrl && data.length === 1) {
    const upper = data.toUpperCase();
    const code = upper.charCodeAt(0) - 64;
    if (code >= 1 && code <= 26) {
      transformed = String.fromCharCode(code);
    } else if (data === " ") {
      transformed = "\x00";
    }
  }
  if (mods.alt && !transformed.startsWith("\x1b")) {
    transformed = `\x1b${transformed}`;
  }

  setStickyModifiers(sessionId, EMPTY_MODIFIERS);
  return transformed;
}

export function TouchTerminalBar({ sessionId }: { sessionId: string }) {
  const sendTerminalInput = useTerminvoxStore((s) => s.sendTerminalInput);
  const terminalFontSize = useTerminvoxStore((s) => s.terminalFontSize);
  const setTerminalFontSize = useTerminvoxStore((s) => s.setTerminalFontSize);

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

  return (
    <div style={{ padding: "6px 10px", background: "var(--tvx-toolbar-bg)", borderTop: "1px solid var(--tvx-border)" }}>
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
        <Button size="sm" onClick={() => sendKey("\x1b")}>
          Esc
        </Button>
        <Button size="sm" onClick={() => sendKey("\t")}>
          Tab
        </Button>
        <Button
          size="sm"
          variant={ctrlSticky ? "filled" : "glass"}
          onClick={() => setStickyModifiers(sessionId, { ctrl: !ctrlSticky, alt: altSticky })}
        >
          Ctrl
        </Button>
        <Button
          size="sm"
          variant={altSticky ? "filled" : "glass"}
          onClick={() => setStickyModifiers(sessionId, { ctrl: ctrlSticky, alt: !altSticky })}
        >
          Alt
        </Button>
        <Button size="sm" onClick={() => sendKey("\x03", "c")}>
          ^C
        </Button>
        <Button size="sm" onClick={() => sendKey("\x0c", "l")} title="Очистить экран (Ctrl+L)">
          ^L
        </Button>
        <Button size="sm" onClick={() => sendKey("\x12", "r")} title="Поиск по истории оболочки (Ctrl+R)">
          ^R
        </Button>
        <Button size="sm" onClick={() => sendKey("|", "|")}>
          |
        </Button>
        <Button size="sm" onClick={() => sendKey("/", "/")}>
          /
        </Button>
        <Button size="sm" onClick={() => sendKey("~", "~")}>
          ~
        </Button>
        <Button size="sm" onClick={() => sendKey("\x1b[H")}>
          Home
        </Button>
        <Button size="sm" onClick={() => sendKey("\x1b[F")}>
          End
        </Button>
        <Button size="sm" onClick={() => sendKey("\x1b[A")}>
          ↑
        </Button>
        <Button size="sm" onClick={() => sendKey("\x1b[B")}>
          ↓
        </Button>
        <Button size="sm" onClick={() => sendKey("\x1b[D")}>
          ←
        </Button>
        <Button size="sm" onClick={() => sendKey("\x1b[C")}>
          →
        </Button>
        <Button size="sm" onClick={() => setTerminalFontSize(terminalFontSize - 1)}>
          A-
        </Button>
        <Button size="sm" onClick={() => setTerminalFontSize(terminalFontSize + 1)}>
          A+
        </Button>
      </Glass>
    </div>
  );
}
