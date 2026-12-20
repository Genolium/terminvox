import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { Button, Modal, Select } from "glisse";
import { Pause, Play, RotateCcw, Upload, Download } from "lucide-react";
import type { TerminalTheme } from "@terminvox/core";
import { downloadTextFile } from "../../utils/downloadBlob";
import { mapThemeToXterm } from "./xtermHelpers";

interface CastEvent {
  time: number;
  type: "o" | "r";
  data: string;
}

interface ParsedCast {
  title: string;
  width: number;
  height: number;
  events: CastEvent[];
  duration: number;
}

const MAX_IDLE_GAP_SEC = 2;

function parseAsciicastV2(raw: string): ParsedCast {
  const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length === 0) {
    throw new Error("Файл записи пуст");
  }
  let width = 100;
  let height = 30;
  let title = "Запись сессии";
  const header = JSON.parse(lines[0]) as { width?: unknown; height?: unknown; title?: unknown };
  if (typeof header.width === "number" && header.width >= 20 && header.width <= 400) {
    width = Math.floor(header.width);
  }
  if (typeof header.height === "number" && header.height >= 5 && header.height <= 200) {
    height = Math.floor(header.height);
  }
  if (typeof header.title === "string" && header.title.trim()) {
    title = header.title.trim();
  }

  const events: CastEvent[] = [];
  let prevRawTime = 0;
  let virtualTime = 0;
  for (let i = 1; i < lines.length; i += 1) {
    try {
      const tuple = JSON.parse(lines[i]) as unknown;
      if (!Array.isArray(tuple) || tuple.length < 3) continue;
      const t = Number(tuple[0]);
      const kind = tuple[1];
      const data = tuple[2];
      if (!Number.isFinite(t) || t < 0 || (kind !== "o" && kind !== "r") || typeof data !== "string") continue;
      const delta = Math.max(0, t - prevRawTime);
      prevRawTime = Math.max(prevRawTime, t);
      virtualTime += Math.min(delta, MAX_IDLE_GAP_SEC);
      events.push({ time: virtualTime, type: kind, data });
    } catch {
      // Skip malformed event line
    }
  }
  return { title, width, height, events, duration: virtualTime };
}

function formatSeconds(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const mm = String(Math.floor(s / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return `${mm}:${ss}`;
}

export function CastReplayModal({
  open,
  initialCastText,
  theme,
  onClose,
}: {
  open: boolean;
  initialCastText: string | null;
  theme: TerminalTheme;
  onClose: () => void;
}) {
  const [castText, setCastText] = useState<string | null>(initialCastText);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<"0.5" | "1" | "2" | "4">("1");
  const [currentTime, setCurrentTime] = useState(0);
  const [hostNode, setHostNode] = useState<HTMLDivElement | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const eventIdxRef = useRef(0);
  const currentTimeRef = useRef(0);
  const lastFrameRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    if (open && initialCastText && !castText) {
      setCastText(initialCastText);
    }
  }, [open, initialCastText, castText]);

  const parsed = useMemo<ParsedCast | null>(() => {
    if (!castText) return null;
    try {
      setLoadError(null);
      return parseAsciicastV2(castText);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err));
      return null;
    }
  }, [castText]);

  const applyFrameUpTo = useCallback((targetTime: number, cast: ParsedCast) => {
    const term = termRef.current;
    if (!term) return;
    term.reset();
    let idx = 0;
    const chunks: string[] = [];
    let nextCols = cast.width;
    let nextRows = cast.height;
    while (idx < cast.events.length && cast.events[idx].time <= targetTime) {
      const ev = cast.events[idx];
      if (ev.type === "o") {
        chunks.push(ev.data);
      } else {
        const m = /^(\d+)x(\d+)$/.exec(ev.data);
        if (m) {
          nextCols = Math.max(20, Math.min(300, Number(m[1])));
          nextRows = Math.max(5, Math.min(120, Number(m[2])));
        }
      }
      idx += 1;
    }
    term.resize(nextCols, nextRows);
    if (chunks.length > 0) term.write(chunks.join(""));
    eventIdxRef.current = idx;
    currentTimeRef.current = targetTime;
    setCurrentTime(targetTime);
  }, []);

  useEffect(() => {
    if (!open || !hostNode || !parsed) return;
    const term = new Terminal({
      disableStdin: true,
      cursorBlink: false,
      fontFamily: '"Geist Mono", "Cascadia Mono", monospace',
      fontSize: 12.5,
      lineHeight: 1.4,
      cols: parsed.width,
      rows: parsed.height,
      theme: mapThemeToXterm(theme),
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(hostNode);
    try {
      fit.fit();
    } catch {
      // Keep header cols/rows
    }
    termRef.current = term;
    eventIdxRef.current = 0;
    currentTimeRef.current = 0;
    setCurrentTime(0);
    setPlaying(parsed.events.length > 0);

    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      termRef.current = null;
      term.dispose();
    };
  }, [open, hostNode, parsed, theme]);

  useEffect(() => {
    if (!playing || !parsed || !open) {
      lastFrameRef.current = null;
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      return;
    }

    const mult = Number(speed);
    const tick = (now: number) => {
      const prevNow = lastFrameRef.current ?? now;
      lastFrameRef.current = now;
      const dt = Math.min(0.1, (now - prevNow) / 1000) * mult;
      const nextTime = Math.min(parsed.duration, currentTimeRef.current + dt);
      currentTimeRef.current = nextTime;

      const term = termRef.current;
      let idx = eventIdxRef.current;
      const out: string[] = [];
      while (idx < parsed.events.length && parsed.events[idx].time <= nextTime) {
        const ev = parsed.events[idx];
        if (ev.type === "o") {
          out.push(ev.data);
        } else if (term) {
          if (out.length > 0) {
            term.write(out.join(""));
            out.length = 0;
          }
          const m = /^(\d+)x(\d+)$/.exec(ev.data);
          if (m) {
            term.resize(
              Math.max(20, Math.min(300, Number(m[1]))),
              Math.max(5, Math.min(120, Number(m[2])))
            );
          }
        }
        idx += 1;
      }
      if (term && out.length > 0) term.write(out.join(""));
      eventIdxRef.current = idx;
      setCurrentTime(nextTime);

      if (nextTime >= parsed.duration) {
        setPlaying(false);
        rafRef.current = null;
        return;
      }
      rafRef.current = requestAnimationFrame(tick);
    };

    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [playing, parsed, speed, open]);

  return (
    <Modal
      open={open}
      onOpenChange={(isOpen) => {
        if (!isOpen) {
          setPlaying(false);
          onClose();
        }
      }}
      title={parsed ? `Плеер записи: ${parsed.title}` : "Плеер записей (.cast)"}
      size="lg"
      footer={
        <div style={{ display: "flex", justifyContent: "space-between", width: "100%", gap: 8, flexWrap: "wrap" }}>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <input
              ref={fileInputRef}
              type="file"
              accept=".cast,.txt,.json"
              className="tvx-sr-only"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                void file.text().then((txt) => {
                  setCastText(txt);
                  setPlaying(false);
                });
                e.target.value = "";
              }}
            />
            <Button size="sm" icon={<Upload size={13} />} onClick={() => fileInputRef.current?.click()}>
              Открыть .cast
            </Button>
            {castText && parsed && (
              <Button
                size="sm"
                icon={<Download size={13} />}
                onClick={() =>
                  downloadTextFile(`${parsed.title.replace(/[^a-zA-Z0-9_-]/g, "_")}.cast`, castText, "application/x-asciicast")
                }
              >
                Скачать .cast
              </Button>
            )}
          </div>
          <Button onClick={onClose}>Закрыть</Button>
        </div>
      }
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        {loadError && (
          <div role="alert" style={{ fontSize: 12.5, color: "var(--tvx-danger)" }}>
            Ошибка чтения записи: {loadError}
          </div>
        )}
        {!parsed ? (
          <div
            style={{
              height: 280,
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              gap: 10,
              borderRadius: 10,
              border: "1px dashed var(--tvx-border)",
              color: "var(--tvx-muted)",
              fontSize: 13,
              padding: 20,
              textAlign: "center",
            }}
          >
            <span>Запишите сессию в меню панели или выберите локальный файл Asciicast v2 (.cast).</span>
            <Button size="sm" variant="filled" onClick={() => fileInputRef.current?.click()}>
              Выбрать файл .cast
            </Button>
          </div>
        ) : (
          <>
            <div
              ref={setHostNode}
              style={{
                height: 360,
                width: "100%",
                borderRadius: 10,
                overflow: "hidden",
                border: "1px solid var(--tvx-border)",
                background: theme.background,
              }}
            />
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <Button
                size="sm"
                variant="filled"
                icon={playing ? <Pause size={13} /> : <Play size={13} />}
                onClick={() => {
                  if (currentTimeRef.current >= parsed.duration) {
                    applyFrameUpTo(0, parsed);
                    setPlaying(true);
                  } else {
                    setPlaying((v) => !v);
                  }
                }}
              >
                {playing ? "Пауза" : "Играть"}
              </Button>
              <Button
                size="sm"
                icon={<RotateCcw size={13} />}
                onClick={() => {
                  setPlaying(false);
                  applyFrameUpTo(0, parsed);
                }}
              >
                Сначала
              </Button>
              <input
                aria-label="Позиция воспроизведения"
                type="range"
                min={0}
                max={Math.max(parsed.duration, 0.01)}
                step={0.05}
                value={currentTime}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  setPlaying(false);
                  applyFrameUpTo(val, parsed);
                }}
                style={{ flex: 1, minWidth: 140 }}
              />
              <span style={{ fontFamily: "var(--tvx-mono)", fontSize: 11.5, color: "var(--tvx-muted)", whiteSpace: "nowrap" }}>
                {formatSeconds(currentTime)} / {formatSeconds(parsed.duration)}
              </span>
              <Select
                aria-label="Скорость воспроизведения"
                size="sm"
                value={speed}
                onValueChange={(v) => setSpeed(v as typeof speed)}
                items={[
                  { value: "0.5", label: "0.5×" },
                  { value: "1", label: "1×" },
                  { value: "2", label: "2×" },
                  { value: "4", label: "4×" },
                ]}
              />
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
