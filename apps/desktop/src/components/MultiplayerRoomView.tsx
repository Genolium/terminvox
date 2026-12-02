import { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { Button, Glass } from "glisse";
import { getThemeById } from "@terminvox/core";
import { backend, useTerminvoxStore } from "../store/useTerminvoxStore";

export function MultiplayerRoomView({ roomId }: { roomId: string }) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const leaveMultiplayerRoom = useTerminvoxStore((s) => s.leaveMultiplayerRoom);
  const defaultThemeId = useTerminvoxStore((s) => s.snapshot.defaultThemeId);
  const terminalFontSize = useTerminvoxStore((s) => s.terminalFontSize);
  const [mode, setMode] = useState<"read-only" | "read-write">("read-only");

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const theme = getThemeById(defaultThemeId, []);
    const term = new Terminal({
      cursorBlink: true,
      fontFamily: '"Geist Mono", "Cascadia Mono", monospace',
      fontSize: terminalFontSize,
      theme,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    fit.fit();

    let currentMode: "read-only" | "read-write" = "read-only";
    const unsub = backend.onEvent((ev) => {
      if (ev.type === "multiplayer-meta" && ev.roomId === roomId) {
        currentMode = ev.mode;
        setMode(ev.mode);
      } else if (ev.type === "multiplayer-data" && ev.roomId === roomId) {
        term.write(ev.data);
      }
    });

    backend.joinMultiplayerRoom(roomId);
    const inputSub = term.onData((data) => {
      if (currentMode === "read-write") {
        backend.sendMultiplayerInput(roomId, data);
      }
    });

    const obs = new ResizeObserver(() => {
      try {
        fit.fit();
      } catch {
        // Ignore
      }
    });
    obs.observe(el);

    return () => {
      obs.disconnect();
      inputSub.dispose();
      unsub();
      term.dispose();
    };
  }, [roomId, defaultThemeId, terminalFontSize]);

  return (
    <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", background: "var(--tvx-bg)" }}>
      <div style={{ padding: "10px 18px", display: "flex", justifyContent: "space-between", alignItems: "center", borderBottom: "1px solid var(--tvx-border)" }}>
        <Glass variant="regular" style={{ borderRadius: 999, padding: "5px 14px", display: "flex", alignItems: "center", gap: 10 }}>
          <span style={{ fontWeight: 600, fontSize: 13 }}>Terminvox Multiplayer</span>
          <span style={{ fontFamily: "var(--tvx-mono)", fontSize: 11.5, color: mode === "read-write" ? "var(--tvx-emerald)" : "var(--tvx-accent)" }}>
            {roomId} · {mode === "read-write" ? "CO-PILOT ВВОД" : "ТОЛЬКО ЧТЕНИЕ"}
          </span>
        </Glass>
        <Button size="sm" onClick={leaveMultiplayerRoom}>
          Выйти из комнаты
        </Button>
      </div>
      <div ref={hostRef} className="tvx-xterm-host" style={{ flex: 1, minHeight: 0 }} />
    </div>
  );
}
