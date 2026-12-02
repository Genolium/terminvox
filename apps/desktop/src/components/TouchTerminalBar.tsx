import { useState } from "react";
import { Button, Glass } from "glisse";
import { useTerminvoxStore } from "../store/useTerminvoxStore";

export function TouchTerminalBar({ sessionId }: { sessionId: string }) {
  const sendTerminalInput = useTerminvoxStore((s) => s.sendTerminalInput);
  const terminalFontSize = useTerminvoxStore((s) => s.terminalFontSize);
  const setTerminalFontSize = useTerminvoxStore((s) => s.setTerminalFontSize);

  const [ctrlSticky, setCtrlSticky] = useState(false);
  const [altSticky, setAltSticky] = useState(false);

  const sendKey = (raw: string, charForModifier?: string) => {
    if (ctrlSticky && charForModifier) {
      const code = charForModifier.toUpperCase().charCodeAt(0) - 64;
      if (code >= 1 && code <= 26) {
        sendTerminalInput(sessionId, String.fromCharCode(code));
        setCtrlSticky(false);
        return;
      }
    }
    if (altSticky) {
      sendTerminalInput(sessionId, `\x1b${raw}`);
      setAltSticky(false);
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
        <Button size="sm" variant={ctrlSticky ? "filled" : "glass"} onClick={() => setCtrlSticky((v) => !v)}>
          Ctrl
        </Button>
        <Button size="sm" variant={altSticky ? "filled" : "glass"} onClick={() => setAltSticky((v) => !v)}>
          Alt
        </Button>
        <Button size="sm" onClick={() => sendKey("\x03")}>
          ^C
        </Button>
        <Button size="sm" onClick={() => sendKey("|")}>
          |
        </Button>
        <Button size="sm" onClick={() => sendKey("/")}>
          /
        </Button>
        <Button size="sm" onClick={() => sendKey("~")}>
          ~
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
