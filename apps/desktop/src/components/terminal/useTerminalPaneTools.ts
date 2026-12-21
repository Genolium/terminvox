import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { Terminal } from "@xterm/xterm";
import { isTauriEnvironment, type VoxPulseMetrics } from "@terminvox/transport";
import { backend, type LiveSession, type VoxAiConfig } from "../../store/useTerminvoxStore";
import { downloadTextFile } from "../../utils/downloadBlob";
import { extractTerminalTail, type AiSuggestionResult } from "./xtermHelpers";

export function useCastRecorder(termRef: RefObject<Terminal | null>, sessionTitle: string) {
  const [recording, setRecording] = useState(false);
  const [lastCastText, setLastCastText] = useState<string | null>(null);
  const castStartRef = useRef<number>(0);
  const castEventsRef = useRef<Array<[number, "o" | "r", string]>>([]);
  const castBytesRef = useRef(0);
  const recordingRef = useRef(false);
  const toggleRecordingRef = useRef<() => void>(() => {});

  const toggleRecording = useCallback(() => {
    if (!recordingRef.current) {
      recordingRef.current = true;
      castStartRef.current = performance.now();
      castEventsRef.current = [];
      castBytesRef.current = 0;
      setRecording(true);
    } else {
      recordingRef.current = false;
      setRecording(false);
      const cols = termRef.current?.cols ?? 120;
      const rows = termRef.current?.rows ?? 34;
      const header = JSON.stringify({
        version: 2,
        width: cols,
        height: rows,
        timestamp: Math.floor(Date.now() / 1000),
        title: sessionTitle,
      });
      const lines = [header, ...castEventsRef.current.map((ev) => JSON.stringify(ev))].join("\n");
      castEventsRef.current = [];
      castBytesRef.current = 0;
      setLastCastText(lines);
      downloadTextFile(`${sessionTitle.replace(/[^a-zA-Z0-9_-]/g, "_")}.cast`, lines, "application/x-asciicast");
    }
  }, [sessionTitle, termRef]);
  toggleRecordingRef.current = toggleRecording;

  const recordResize = useCallback((cols: number, rows: number) => {
    if (!recordingRef.current) return;
    const dt = (performance.now() - castStartRef.current) / 1000;
    castEventsRef.current.push([Number(dt.toFixed(4)), "r", `${cols}x${rows}`]);
  }, []);

  const recordOutput = useCallback((batch: string) => {
    if (!recordingRef.current) return;
    const dt = (performance.now() - castStartRef.current) / 1000;
    castEventsRef.current.push([Number(dt.toFixed(4)), "o", batch]);
    castBytesRef.current += batch.length;
    if (castEventsRef.current.length >= 100_000 || castBytesRef.current >= 25 * 1024 * 1024) {
      toggleRecordingRef.current();
    }
  }, []);

  const resetCastBuffer = useCallback(() => {
    castEventsRef.current = [];
    castBytesRef.current = 0;
  }, []);

  return { recording, lastCastText, toggleRecording, recordResize, recordOutput, resetCastBuffer };
}

export function useVoxPulsePoller(sessionId: string, sessionKind: LiveSession["kind"], isVisible: boolean) {
  const [pulseOpen, setPulseOpen] = useState(false);
  const [pulseData, setPulseData] = useState<VoxPulseMetrics | null>(null);
  const [pulseError, setPulseError] = useState<string | null>(null);

  const loadPulse = useCallback(async () => {
    if (sessionKind !== "ssh") {
      setPulseError("VoxPulse доступен для активных SSH-сессий");
      return;
    }
    setPulseError(null);
    try {
      const m = await backend.fetchVoxPulse(sessionId);
      setPulseData(m);
    } catch (err) {
      setPulseError(err instanceof Error ? err.message : String(err));
    }
  }, [sessionId, sessionKind]);

  // Fetch immediately and poll sequentially every 5s while VoxPulse is open (prevents overlap & stale unmount sets)
  useEffect(() => {
    if (!pulseOpen || !isVisible) return;
    let cancelled = false;
    let timer: number | undefined;

    const pollLoop = async () => {
      if (cancelled) return;
      if (sessionKind !== "ssh") {
        setPulseError("VoxPulse доступен для активных SSH-сессий");
        return;
      }
      setPulseError(null);
      try {
        const m = await backend.fetchVoxPulse(sessionId);
        if (!cancelled) setPulseData(m);
      } catch (err) {
        if (!cancelled) setPulseError(err instanceof Error ? err.message : String(err));
      } finally {
        if (!cancelled) {
          timer = window.setTimeout(() => void pollLoop(), 5000);
        }
      }
    };

    void pollLoop();
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [pulseOpen, isVisible, sessionId, sessionKind]);

  const togglePulse = useCallback(() => setPulseOpen((v) => !v), []);

  return { pulseOpen, setPulseOpen, togglePulse, pulseData, pulseError, loadPulse };
}

export function useVoxAiSession(
  termRef: RefObject<Terminal | null>,
  osHint: string | undefined,
  voxAiConfig: VoxAiConfig
) {
  const [aiOpen, setAiOpen] = useState(false);
  const [aiPrompt, setAiPrompt] = useState("");
  const [aiResult, setAiResult] = useState<AiSuggestionResult | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiBusy, setAiBusy] = useState(false);
  const aiReqSeqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const runAiRequest = async (promptText: string) => {
    if (!promptText.trim()) return;
    const reqId = (aiReqSeqRef.current += 1);
    setAiBusy(true);
    setAiError(null);
    try {
      const tail = extractTerminalTail(termRef.current, 35);
      const res = await backend.askVoxAi({
        provider: voxAiConfig.provider,
        apiKey: voxAiConfig.apiKey || undefined,
        endpoint: voxAiConfig.endpoint || undefined,
        model: voxAiConfig.model || undefined,
        prompt: promptText,
        osHint,
        terminalTail: tail || undefined,
      });
      if (mountedRef.current && reqId === aiReqSeqRef.current) {
        setAiResult(res);
      }
    } catch (err) {
      if (mountedRef.current && reqId === aiReqSeqRef.current) {
        setAiError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (mountedRef.current && reqId === aiReqSeqRef.current) {
        setAiBusy(false);
      }
    }
  };

  const toggleAi = useCallback(() => setAiOpen((v) => !v), []);

  return { aiOpen, setAiOpen, toggleAi, aiPrompt, setAiPrompt, aiResult, aiError, aiBusy, runAiRequest };
}

export function useSessionShare(sessionId: string) {
  const [shareOpen, setShareOpen] = useState(false);
  const [shareLink, setShareLink] = useState<string | null>(null);
  const [shareError, setShareError] = useState<string | null>(null);

  // Clear stale share room URL when session changes / reconnects
  useEffect(() => {
    setShareLink(null);
    setShareError(null);
  }, [sessionId]);

  const handleCreateShare = async (mode: "read-only" | "read-write") => {
    setShareError(null);
    try {
      const res = await backend.createMultiplayerRoom(sessionId, mode);
      const basePath = (window.location.pathname || "").replace(/\/index\.html$/i, "").replace(/\/+$/, "");
      const shareBase = isTauriEnvironment()
        ? backend.getBaseUrl()
        : `${window.location.origin}${basePath && basePath !== "/" ? basePath : ""}`;
      setShareLink(`${shareBase}/?room=${encodeURIComponent(res.roomId)}`);
    } catch (err) {
      setShareError(err instanceof Error ? err.message : String(err));
    }
  };

  return { shareOpen, setShareOpen, shareLink, shareError, handleCreateShare };
}
