import { useEffect, useRef, useState } from "react";
import "@xterm/xterm/css/xterm.css";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { Button, Glass } from "glisse";
import { getThemeById, TerminalSyntaxHighlighter } from "@terminvox/core";
import { backend, useTerminvoxStore } from "../store/useTerminvoxStore";
import { mapThemeToXterm } from "./terminal/xtermHelpers";

export function MultiplayerRoomView({ roomId }: { roomId: string }) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const highlighterRef = useRef<TerminalSyntaxHighlighter | null>(null);
  const leaveMultiplayerRoom = useTerminvoxStore((s) => s.leaveMultiplayerRoom);
  const gatewayAuthRequired = useTerminvoxStore((s) => s.gatewayAuthRequired);
  const authUser = useTerminvoxStore((s) => s.authUser);
  const defaultThemeId = useTerminvoxStore((s) => s.snapshot.defaultThemeId);
  const customThemes = useTerminvoxStore((s) => s.snapshot.customThemes);
  const terminalFontSize = useTerminvoxStore((s) => s.terminalFontSize);
  const cursorBlink = useTerminvoxStore((s) => s.cursorBlink);
  const terminalSyntaxHighlight = useTerminvoxStore((s) => s.terminalSyntaxHighlight);
  const [mode, setMode] = useState<"read-only" | "read-write">("read-only");
  const [roomError, setRoomError] = useState<string | null>(null);

  useEffect(() => {
    if (gatewayAuthRequired && !authUser) {
      setRoomError(
        "Этот шлюз требует авторизации VoxSync для подключения к Multiplayer-комнате. Войдите в аккаунт и откройте ссылку снова."
      );
      return;
    }
    setRoomError(null);
    const el = hostRef.current;
    if (!el) return;
    const theme = getThemeById(defaultThemeId, customThemes);
    const term = new Terminal({
      cursorBlink,
      fontFamily: '"Geist Mono", "Cascadia Mono", monospace',
      fontSize: terminalFontSize,
      theme: mapThemeToXterm(theme),
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    fit.fit();
    termRef.current = term;
    fitRef.current = fit;

    const highlighter = new TerminalSyntaxHighlighter({
      enabled: useTerminvoxStore.getState().terminalSyntaxHighlight,
    });
    highlighterRef.current = highlighter;

    let currentMode: "read-only" | "read-write" = "read-only";
    const unsub = backend.onEvent((ev) => {
      if (ev.type === "ws-status" && ev.status === "connected") {
        backend.joinMultiplayerRoom(roomId);
      } else if (ev.type === "multiplayer-meta" && ev.roomId === roomId) {
        currentMode = ev.mode;
        setMode(ev.mode);
        setRoomError(null);
      } else if (ev.type === "multiplayer-data" && ev.roomId === roomId) {
        if (ev.data.length > 32_768) {
          highlighter.reset();
          term.write(ev.data);
        } else {
          term.write(highlighter.processChunk(ev.data, term.buffer.active.type === "alternate"));
        }
      } else if (ev.type === "multiplayer-error" && ev.roomId === roomId) {
        setRoomError(ev.message);
      }
    });

    backend.joinMultiplayerRoom(roomId);
    const inputSub = term.onData((data) => {
      if (currentMode === "read-write") {
        backend.sendMultiplayerInput(roomId, data);
      }
    });

    let resizeRaf: number | null = null;
    const obs = new ResizeObserver(() => {
      if (el.clientWidth === 0 || el.clientHeight === 0) return;
      if (resizeRaf !== null) return;
      resizeRaf = requestAnimationFrame(() => {
        resizeRaf = null;
        if (el.clientWidth === 0 || el.clientHeight === 0) return;
        try {
          fit.fit();
        } catch {
          // Ignore transient layout tick
        }
      });
    });
    obs.observe(el);

    return () => {
      if (resizeRaf !== null) cancelAnimationFrame(resizeRaf);
      obs.disconnect();
      inputSub.dispose();
      backend.leaveMultiplayerRoom(roomId);
      unsub();
      highlighter.reset();
      highlighterRef.current = null;
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
  }, [roomId, gatewayAuthRequired, authUser]);

  useEffect(() => {
    highlighterRef.current?.setEnabled(terminalSyntaxHighlight);
  }, [terminalSyntaxHighlight]);

  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    term.options.theme = mapThemeToXterm(getThemeById(defaultThemeId, customThemes));
    term.options.fontSize = terminalFontSize;
    term.options.cursorBlink = cursorBlink;
    try {
      fitRef.current?.fit();
    } catch {
      // Ignore fit timing during unmount
    }
  }, [defaultThemeId, customThemes, terminalFontSize, cursorBlink]);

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
      {roomError && (
        <div
          role="alert"
          style={{
            margin: "14px 18px 0",
            padding: "12px 16px",
            borderRadius: 12,
            background: "var(--tvx-danger-soft)",
            border: "1px solid var(--tvx-danger)",
            color: "var(--tvx-danger)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            flexWrap: "wrap",
          }}
        >
          <span style={{ fontSize: 13 }}>{roomError}</span>
          <Button size="sm" onClick={leaveMultiplayerRoom}>
            Вернуться к хостам
          </Button>
        </div>
      )}
      <div ref={hostRef} className="tvx-xterm-host" style={{ flex: 1, minHeight: 0 }} />
    </div>
  );
}
