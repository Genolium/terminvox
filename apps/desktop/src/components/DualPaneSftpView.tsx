import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EditorState } from "@codemirror/state";
import { EditorView, basicSetup } from "codemirror";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { yaml } from "@codemirror/lang-yaml";
import { oneDark } from "@codemirror/theme-one-dark";
import { Button, Checkbox, Dialog, Input, Modal, Progress, SegmentedControl, Select, Switch } from "glisse";
import { fromBase64, getThemeById, toBase64 } from "@terminvox/core";
import { isTauriEnvironment, type SftpEntry } from "@terminvox/transport";
import { useIsMobile } from "../hooks/useIsMobile";
import { backend, useTerminvoxStore } from "../store/useTerminvoxStore";

const MAX_BROWSER_UPLOAD_BYTES = 15 * 1024 * 1024;
const OCTAL_MODE_RE = /^[0-7]{3,4}$/;

function sanitizeFileName(raw: string): string {
  const leaf = raw.replace(/^.*[/\\]/, "").replace(/[\x00-\x1f\x7f]/g, "").trim();
  if (!leaf || leaf === "." || leaf === "..") {
    throw new Error(`Недопустимое имя файла или папки: "${raw}"`);
  }
  return leaf;
}

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 Б";
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} КБ`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} ГБ`;
}

function parseBreadcrumbSegments(pathVal: string): Array<{ label: string; path: string }> {
  if (!pathVal || pathVal === ".") return [{ label: "~", path: "." }];
  if (pathVal.includes("\\") || /^[A-Za-z]:/.test(pathVal)) {
    const clean = pathVal.replace(/[\\]+$/, "");
    const parts = clean.split("\\").filter(Boolean);
    if (parts.length === 0) return [{ label: "C:\\", path: "C:\\" }];
    return parts.map((part, idx) => {
      const slice = parts.slice(0, idx + 1);
      const joined = idx === 0 && /^[A-Za-z]:$/.test(part) ? `${part}\\` : slice.join("\\");
      return { label: idx === 0 ? joined : part, path: joined };
    });
  }
  const parts = pathVal.split("/").filter(Boolean);
  const segs: Array<{ label: string; path: string }> = [{ label: "/", path: "/" }];
  let acc = "";
  for (const part of parts) {
    acc += `/${part}`;
    segs.push({ label: part, path: acc });
  }
  return segs;
}

function normalizeOctalThreeDigits(mode: string): string | null {
  const trimmed = mode.trim();
  if (!OCTAL_MODE_RE.test(trimmed)) return null;
  return trimmed.slice(-3);
}

function toggleOctalBit(mode: string, groupIdx: 0 | 1 | 2, bitMask: 4 | 2 | 1): string {
  const three = normalizeOctalThreeDigits(mode) ?? "644";
  const prefix = mode.trim().length === 4 ? mode.trim()[0] : "0";
  const digits = three.split("").map((ch) => Number.parseInt(ch, 10));
  digits[groupIdx] ^= bitMask;
  return `${prefix}${digits.join("")}`;
}

function isNativeDesktop(): boolean {
  return (
    isTauriEnvironment() &&
    typeof navigator !== "undefined" &&
    !/android|iphone|ipad|ipod/i.test(navigator.userAgent)
  );
}

async function invokeTauriCommand<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const internals = (
    window as unknown as {
      __TAURI_INTERNALS__?: { invoke?: <R>(command: string, payload?: Record<string, unknown>) => Promise<R> };
    }
  ).__TAURI_INTERNALS__;
  if (!internals?.invoke) {
    throw new Error("Tauri IPC недоступен в текущем окне");
  }
  return internals.invoke<T>(cmd, args);
}

function getParentDirPath(pathVal: string): string {
  if (!pathVal) return "";
  if (pathVal.includes("\\") || /^[A-Za-z]:/.test(pathVal)) {
    const clean = pathVal.replace(/[\\]+$/, "");
    const parts = clean.split("\\").filter(Boolean);
    if (parts.length <= 1) {
      return parts[0] && /^[A-Za-z]:$/.test(parts[0]) ? `${parts[0]}\\` : "C:\\";
    }
    parts.pop();
    return parts.length === 1 && /^[A-Za-z]:$/.test(parts[0]) ? `${parts[0]}\\` : parts.join("\\");
  }
  const parts = pathVal.split("/").filter(Boolean);
  parts.pop();
  return "/" + parts.join("/");
}

export function DualPaneSftpView() {
  const isMobile = useIsMobile();
  const snapshot = useTerminvoxStore((s) => s.snapshot);
  const sessions = useTerminvoxStore((s) => s.sessions);
  const transfers = useTerminvoxStore((s) => s.transfers);
  const openHostSession = useTerminvoxStore((s) => s.openHostSession);
  const openHostModal = useTerminvoxStore((s) => s.openHostModal);
  const sftpInitialHostId = useTerminvoxStore((s) => s.sftpInitialHostId);
  const clearSftpInitialHostId = useTerminvoxStore((s) => s.clearSftpInitialHostId);
  const sftpTarget = useTerminvoxStore((s) => s.sftpTarget);
  const appTheme = getThemeById(snapshot.defaultThemeId, snapshot.customThemes);
  const skipAutoLoadRef = useRef<{ left?: boolean; right?: boolean }>({});
  const loadSeqRef = useRef<{ left: number; right: number }>({ left: 0, right: 0 });

  const sshSessions = useMemo(
    () => Object.values(sessions).filter((s) => s.kind === "ssh" && s.status === "connected"),
    [sessions]
  );
  const savedHosts = useMemo(
    () => snapshot.hosts.filter((h) => !h.deleted && h.protocol === "ssh"),
    [snapshot.hosts]
  );

  const [leftSource, setLeftSource] = useState<string>("local");
  const [rightSource, setRightSource] = useState<string>(sshSessions[0]?.id || "");
  const [leftPath, setLeftPath] = useState<string>("");
  const [rightPath, setRightPath] = useState<string>(".");
  const [leftEntries, setLeftEntries] = useState<SftpEntry[]>([]);
  const [rightEntries, setRightEntries] = useState<SftpEntry[]>([]);
  const [leftFilter, setLeftFilter] = useState("");
  const [rightFilter, setRightFilter] = useState("");
  const [showHidden, setShowHidden] = useState(true);
  const [mobilePane, setMobilePane] = useState<"left" | "right">(() => (sshSessions.length > 0 ? "right" : "left"));
  const [localFsCloudDisabled, setLocalFsCloudDisabled] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [statusIsError, setStatusIsError] = useState(false);
  const [dragHoverSide, setDragHoverSide] = useState<"left" | "right" | null>(null);
  const leftUploadInputRef = useRef<HTMLInputElement | null>(null);
  const rightUploadInputRef = useRef<HTMLInputElement | null>(null);

  const reportStatus = useCallback((msg: string, isError = false) => {
    setStatusMessage(msg);
    setStatusIsError(isError);
  }, []);

  // CodeMirror editor modal state
  const [editorTarget, setEditorTarget] = useState<{ sessionId: string; path: string; content: string } | null>(null);
  const [useSudoSave, setUseSudoSave] = useState(false);
  const [showDiffPreview, setShowDiffPreview] = useState(false);
  const [diffText, setDiffText] = useState("");
  const [editorHostNode, setEditorHostNode] = useState<HTMLDivElement | null>(null);
  const editorViewRef = useRef<EditorView | null>(null);

  // New folder, rename, delete confirmation & chmod modal states
  const [mkdirTarget, setMkdirTarget] = useState<{ side: "left" | "right"; source: string; dirPath: string } | null>(null);
  const [mkdirName, setMkdirName] = useState("");
  const [renameTarget, setRenameTarget] = useState<{ side: "left" | "right"; source: string; dirPath: string; entry: SftpEntry } | null>(null);
  const [renameName, setRenameName] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<{ side: "left" | "right"; source: string; entry: SftpEntry } | null>(null);
  const [chmodTarget, setChmodTarget] = useState<{ side: "left" | "right"; sessionId: string; entry: SftpEntry } | null>(null);
  const [octalMode, setOctalMode] = useState("0644");
  const [sortBy, setSortBy] = useState<"name" | "size" | "mode">("name");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");

  const toggleSort = (col: "name" | "size" | "mode") => {
    if (sortBy === col) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortBy(col);
      setSortDir("asc");
    }
  };

  const applyPaneSource = (side: "left" | "right", nextSource: string) => {
    const prevSource = side === "left" ? leftSource : rightSource;
    const prevWasLocal = prevSource === "local";
    const nextIsLocal = nextSource === "local";
    if (prevWasLocal !== nextIsLocal) {
      if (side === "left") {
        setLeftPath(nextIsLocal ? "" : ".");
        setLeftEntries([]);
      } else {
        setRightPath(nextIsLocal ? "" : ".");
        setRightEntries([]);
      }
    }
    if (side === "left") setLeftSource(nextSource);
    else setRightSource(nextSource);
  };

  const handleSelectSource = async (side: "left" | "right", val: string) => {
    if (val.startsWith("host:")) {
      const hostId = val.slice(5);
      const existingSess = sshSessions.find((s) => s.hostId === hostId);
      if (existingSess) {
        applyPaneSource(side, existingSess.id);
        return;
      }
      const host = savedHosts.find((h) => h.id === hostId);
      if (!host) return;
      reportStatus(`Подключение SFTP к ${host.label}...`);
      const sid = await openHostSession(host, { switchToShell: false });
      const created = useTerminvoxStore.getState().sessions[sid];
      if (created?.status === "connected") {
        applyPaneSource(side, sid);
        reportStatus(`SFTP подключён к ${host.label}`);
      } else {
        reportStatus(
          `Не удалось автоматически подключить ${host.label} — проверьте учётные данные или откройте вкладку терминала.`,
          true
        );
      }
      return;
    }
    applyPaneSource(side, val);
  };

  useEffect(() => {
    if (sftpInitialHostId) {
      clearSftpInitialHostId();
      void handleSelectSource("right", `host:${sftpInitialHostId}`);
      return;
    }
    if (!rightSource && sshSessions[0]) {
      applyPaneSource("right", sshSessions[0].id);
    }
  }, [sftpInitialHostId, clearSftpInitialHostId]);

  const loadPane = async (side: "left" | "right", source: string, pathVal: string) => {
    if (!source || source.startsWith("host:")) return;
    const seq = (loadSeqRef.current[side] += 1);
    try {
      let res: { path: string; entries: SftpEntry[] };
      if (source === "local") {
        if (isNativeDesktop()) {
          res = await invokeTauriCommand<{ path: string; entries: SftpEntry[] }>("list_local_fs", {
            path: pathVal || null,
          });
        } else {
          res = await backend.localFsList(pathVal || undefined);
        }
        if (seq !== loadSeqRef.current[side]) return;
        setLocalFsCloudDisabled(false);
      } else {
        res = await backend.sftpList(source, pathVal || ".");
        if (seq !== loadSeqRef.current[side]) return;
      }
      if (side === "left") {
        setLeftPath(res.path);
        setLeftEntries(res.entries);
      } else {
        setRightPath(res.path);
        setRightEntries(res.entries);
      }
    } catch (err) {
      if (seq !== loadSeqRef.current[side]) return;
      const errStatus = (err as { status?: number } | null)?.status;
      const errMsg = err instanceof Error ? err.message : String(err);
      if (source === "local" && (errStatus === 403 || errMsg.includes("отключён"))) {
        setLocalFsCloudDisabled(true);
        if (side === "left") setLeftEntries([]);
        else setRightEntries([]);
        return;
      }
      reportStatus(errMsg, true);
    }
  };

  useEffect(() => {
    if (!sftpTarget) return;
    if (sftpTarget.source === "local") {
      if (leftSource !== "local") skipAutoLoadRef.current.left = true;
      setLeftSource("local");
      setLeftPath(sftpTarget.path);
      void loadPane("left", "local", sftpTarget.path);
    } else {
      if (rightSource !== sftpTarget.source) skipAutoLoadRef.current.right = true;
      setRightSource(sftpTarget.source);
      setRightPath(sftpTarget.path);
      void loadPane("right", sftpTarget.source, sftpTarget.path);
    }
  }, [sftpTarget]);

  useEffect(() => {
    if (skipAutoLoadRef.current.left) {
      skipAutoLoadRef.current.left = false;
      return;
    }
    void loadPane("left", leftSource, leftPath);
  }, [leftSource]);

  useEffect(() => {
    if (skipAutoLoadRef.current.right) {
      skipAutoLoadRef.current.right = false;
      return;
    }
    if (rightSource) void loadPane("right", rightSource, rightPath);
  }, [rightSource]);

  // Mount CodeMirror 6 editor when editorTarget opens or theme switches
  useEffect(() => {
    if (!editorTarget || !editorHostNode) return;
    const lowerPath = editorTarget.path.toLowerCase();
    const ext = lowerPath.endsWith(".json")
      ? [json()]
      : lowerPath.endsWith(".yml") || lowerPath.endsWith(".yaml")
        ? [yaml()]
        : /\.(?:[cm]?[jt]sx?)$/.test(lowerPath)
          ? [javascript({ typescript: /\.tsx?$/.test(lowerPath), jsx: /\.[jt]sx$/.test(lowerPath) })]
          : [];

    const state = EditorState.create({
      doc: editorTarget.content,
      extensions: appTheme.isDark ? [basicSetup, oneDark, ...ext] : [basicSetup, ...ext],
    });
    const view = new EditorView({ state, parent: editorHostNode });
    editorViewRef.current = view;
    setShowDiffPreview(false);

    return () => {
      view.destroy();
      editorViewRef.current = null;
    };
  }, [editorTarget, editorHostNode, appTheme.isDark]);

  const openRemoteEditor = async (sessionId: string, entry: SftpEntry) => {
    if (entry.isDirectory) return;
    try {
      const file = await backend.sftpReadFile(sessionId, entry.path);
      setEditorTarget({ sessionId, path: file.path, content: file.content });
    } catch (err) {
      reportStatus(err instanceof Error ? err.message : String(err), true);
    }
  };

  const buildDiffSummary = (original: string, updated: string): string => {
    const a = original.split("\n");
    const b = updated.split("\n");
    const out: string[] = [];
    const maxLen = Math.max(a.length, b.length);
    for (let i = 0; i < maxLen; i++) {
      if (a[i] !== b[i]) {
        if (a[i] !== undefined) out.push(`- L${i + 1}: ${a[i]}`);
        if (b[i] !== undefined) out.push(`+ L${i + 1}: ${b[i]}`);
      }
    }
    return out.length > 0 ? out.join("\n") : "Изменений нет.";
  };

  const handleSaveEditor = async () => {
    if (!editorTarget || !editorViewRef.current) return;
    try {
      const nextText = editorViewRef.current.state.doc.toString();
      await backend.sftpWriteFile(editorTarget.sessionId, editorTarget.path, nextText, useSudoSave);
      reportStatus(`Файл сохранён по SFTP: ${editorTarget.path}`);
      setEditorTarget(null);
      if (rightSource === editorTarget.sessionId) void loadPane("right", rightSource, rightPath);
      if (leftSource === editorTarget.sessionId) void loadPane("left", leftSource, leftPath);
    } catch (err) {
      reportStatus(err instanceof Error ? err.message : String(err), true);
    }
  };

  const handleDropFiles = async (side: "left" | "right", source: string, dirPath: string, files: FileList) => {
    setDragHoverSide(null);
    if (!source || source === "local" || files.length === 0) return;
    try {
      let uploaded = 0;
      for (const file of Array.from(files)) {
        if (file.size > MAX_BROWSER_UPLOAD_BYTES) {
          throw new Error(`Файл "${file.name}" превышает лимит загрузки браузера (15 МБ). Используйте локальный SFTP или приложение для больших файлов.`);
        }
        const safeName = sanitizeFileName(file.name);
        const buf = new Uint8Array(await file.arrayBuffer());
        const b64 = toBase64(buf);
        const target = dirPath.endsWith("/") ? `${dirPath}${safeName}` : `${dirPath}/${safeName}`;
        await backend.sftpWriteFile(source, target, b64, false, "base64");
        uploaded += 1;
      }
      reportStatus(`Загружено файлов: ${uploaded}`);
      void loadPane(side, source, dirPath);
    } catch (err) {
      reportStatus(err instanceof Error ? err.message : String(err), true);
    }
  };

  const triggerBrowserDownload = (fileName: string, bytes: Uint8Array) => {
    const safeName = sanitizeFileName(fileName);
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const blob = new Blob([copy]);
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = safeName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleTransfer = async (fromSide: "left" | "right", entry: SftpEntry) => {
    if (entry.isDirectory) return;
    const src = fromSide === "left" ? leftSource : rightSource;
    const dst = fromSide === "left" ? rightSource : leftSource;
    const dstDir = fromSide === "left" ? rightPath : leftPath;
    const toSide = fromSide === "left" ? "right" : "left";
    if (!src) return;

    try {
      const safeName = sanitizeFileName(entry.name);
      if (src === "local" && dst && dst !== "local") {
        const targetPath = dstDir.endsWith("/") ? `${dstDir}${safeName}` : `${dstDir}/${safeName}`;
        if (isNativeDesktop()) {
          const b64 = await invokeTauriCommand<string>("read_local_file_base64", { path: entry.path });
          await backend.sftpWriteFile(dst, targetPath, b64, false, "base64");
        } else {
          await backend.sftpUploadLocal(dst, entry.path, targetPath);
        }
        reportStatus(`Загружен на сервер: ${safeName}`);
        void loadPane(toSide, dst, dstDir);
      } else if (src !== "local" && (!dst || dst === "local")) {
        if (isNativeDesktop() && dst === "local") {
          const sep = dstDir.includes("\\") ? "\\" : "/";
          const targetPath = dstDir.endsWith(sep) ? `${dstDir}${safeName}` : `${dstDir}${sep}${safeName}`;
          const file = await backend.sftpReadFile(src, entry.path, "base64");
          const contentBase64 =
            file.encoding === "base64" ? file.content : toBase64(new TextEncoder().encode(file.content));
          await invokeTauriCommand<number>("write_local_file_base64", { path: targetPath, contentBase64 });
          reportStatus(`Скачан локально: ${targetPath}`);
          void loadPane(toSide, dst, dstDir);
        } else if (localFsCloudDisabled || !dst) {
          const file = await backend.sftpReadFile(src, entry.path, "base64");
          const bytes =
            file.encoding === "base64" ? fromBase64(file.content) : new TextEncoder().encode(file.content);
          triggerBrowserDownload(safeName, bytes);
          reportStatus(`Скачивание начато: ${safeName}`);
        } else {
          const sep = dstDir.includes("\\") ? "\\" : "/";
          const targetPath = dstDir.endsWith(sep) ? `${dstDir}${safeName}` : `${dstDir}${sep}${safeName}`;
          await backend.sftpDownloadLocal(src, entry.path, targetPath);
          reportStatus(`Скачан локально: ${targetPath}`);
          void loadPane(toSide, dst, dstDir);
        }
      } else if (src !== "local" && dst && dst !== "local") {
        const targetPath = dstDir.endsWith("/") ? `${dstDir}${safeName}` : `${dstDir}/${safeName}`;
        await backend.sftpTransferRemoteToRemote(src, entry.path, dst, targetPath);
        reportStatus(`Передан по Remote ↔ Remote: ${safeName}`);
        void loadPane(toSide, dst, dstDir);
      }
    } catch (err) {
      reportStatus(err instanceof Error ? err.message : String(err), true);
    }
  };

  const sourceOptions = useMemo(
    () => [
      { value: "", label: "Выберите сервер..." },
      { value: "local", label: "Локальный компьютер" },
      ...sshSessions.map((s) => ({ value: s.id, label: `Открытая сессия: ${s.title}` })),
      ...savedHosts
        .filter((h) => !sshSessions.some((s) => s.hostId === h.id))
        .map((h) => ({ value: `host:${h.id}`, label: `Подключить: ${h.label} (${h.address})` })),
    ],
    [sshSessions, savedHosts]
  );

  const renderPane = (
    side: "left" | "right",
    source: string,
    pathVal: string,
    setPathVal: (v: string) => void,
    entries: SftpEntry[]
  ) => {
    const filterTerm = (side === "left" ? leftFilter : rightFilter).trim().toLowerCase();
    const setFilterTerm = side === "left" ? setLeftFilter : setRightFilter;
    const uploadRef = side === "left" ? leftUploadInputRef : rightUploadInputRef;
    const oppositeSource = side === "left" ? rightSource : leftSource;
    const visible = entries
      .filter((e) => {
        if (!showHidden && e.name.startsWith(".")) return false;
        if (filterTerm && !e.name.toLowerCase().includes(filterTerm)) return false;
        return true;
      })
      .sort((a, b) => {
        if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
        let cmp = 0;
        if (sortBy === "size") cmp = a.size - b.size;
        else if (sortBy === "mode") cmp = a.modeOctal.localeCompare(b.modeOctal);
        else cmp = a.name.localeCompare(b.name);
        return sortDir === "asc" ? cmp : -cmp;
      });
    const isDropZone = source && source !== "local";
    const breadcrumbs = source ? parseBreadcrumbSegments(pathVal) : [];
    return (
      <div
        onDragOver={(e) => {
          if (!isDropZone) return;
          e.preventDefault();
          setDragHoverSide(side);
        }}
        onDragLeave={() => setDragHoverSide(null)}
        onDrop={(e) => {
          if (!isDropZone) return;
          e.preventDefault();
          void handleDropFiles(side, source, pathVal, e.dataTransfer.files);
        }}
        style={{
          flex: 1,
          display: "flex",
          flexDirection: "column",
          border: dragHoverSide === side ? "1.5px dashed var(--tvx-accent)" : "1px solid var(--tvx-border)",
          borderRadius: 14,
          background: "var(--tvx-surface)",
          overflow: "hidden",
          minWidth: 0,
        }}
      >
        <div
          style={{
            padding: isMobile ? "8px 10px" : "10px 14px",
            borderBottom: "1px solid var(--tvx-border)",
            display: "flex",
            flexDirection: "column",
            gap: 8,
          }}
        >
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <div style={{ minWidth: isMobile ? "100%" : 190 }}>
              <Select
                aria-label={`Источник ${side}`}
                size="sm"
                value={source}
                onValueChange={(v) => void handleSelectSource(side, v)}
                items={sourceOptions}
              />
            </div>
            <div style={{ flex: 1, minWidth: 140 }}>
              <Input
                aria-label={`Путь ${side}`}
                size="sm"
                value={pathVal}
                onValueChange={setPathVal}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void loadPane(side, source, pathVal);
                }}
              />
            </div>
            <Button
              size="sm"
              onClick={() => {
                const parent = getParentDirPath(pathVal);
                void loadPane(side, source, parent);
              }}
            >
              Вверх
            </Button>
            {source && (
              <Button size="sm" onClick={() => void loadPane(side, source, pathVal)}>
                Обновить
              </Button>
            )}
            {source && source !== "local" && (
              <Button
                size="sm"
                onClick={() => {
                  setMkdirName("");
                  setMkdirTarget({ side, source, dirPath: pathVal });
                }}
              >
                + Папка
              </Button>
            )}
          </div>
          {source && !(source === "local" && localFsCloudDisabled) && (
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
              <div className="tvx-no-scrollbar" style={{ display: "flex", alignItems: "center", gap: 4, overflowX: "auto", minWidth: 0, flex: 1 }}>
                {breadcrumbs.map((seg, idx) => (
                  <span key={`${seg.path}-${idx}`} style={{ display: "inline-flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
                    {idx > 0 && <span style={{ color: "var(--tvx-muted)", fontSize: 11 }}>/</span>}
                    <button
                      type="button"
                      onClick={() => void loadPane(side, source, seg.path)}
                      style={{
                        border: "none",
                        background: idx === breadcrumbs.length - 1 ? "var(--tvx-accent-soft)" : "transparent",
                        color: idx === breadcrumbs.length - 1 ? "var(--tvx-accent)" : "var(--tvx-text-secondary)",
                        fontFamily: "var(--tvx-mono)",
                        fontSize: 11,
                        padding: "2px 6px",
                        borderRadius: 6,
                        cursor: "pointer",
                      }}
                    >
                      {seg.label}
                    </button>
                  </span>
                ))}
              </div>
              <div style={{ width: isMobile ? "100%" : 170 }}>
                <Input
                  aria-label={`Фильтр файлов ${side}`}
                  size="sm"
                  value={filterTerm}
                  onValueChange={setFilterTerm}
                  placeholder="Фильтр..."
                />
              </div>
            </div>
          )}
        </div>

        <div style={{ flex: 1, overflowY: "auto", padding: "4px 8px" }}>
          {!source ? (
            <div style={{ padding: 28, textAlign: "center", fontSize: 13, color: "var(--tvx-muted)", display: "flex", flexDirection: "column", gap: 10, alignItems: "center" }}>
              <span>
                {savedHosts.length === 0
                  ? "Нет сохранённых SSH-серверов для просмотра по SFTP."
                  : "Выберите сохранённый сервер или активную SSH-сессию в списке выше."}
              </span>
              {savedHosts.length === 0 && (
                <Button size="sm" variant="filled" onClick={() => openHostModal(null)}>
                  + Добавить SSH-сервер
                </Button>
              )}
            </div>
          ) : source === "local" && localFsCloudDisabled ? (
            <div
              style={{
                padding: 28,
                textAlign: "center",
                fontSize: 13,
                color: "var(--tvx-muted)",
                display: "flex",
                flexDirection: "column",
                gap: 12,
                alignItems: "center",
                justifyContent: "center",
                height: "100%",
              }}
            >
              <strong style={{ color: "var(--tvx-text)", fontSize: 13.5 }}>Облачный режим браузера</strong>
              <span style={{ maxWidth: 360, lineHeight: 1.5 }}>
                Прямой обзор локальных дисков доступен в настольном приложении Terminvox или при локальном шлюзе. В браузере загружайте файлы с устройства прямо на сервер и скачивайте файлы кнопкой ←.
              </span>
              <input
                ref={uploadRef}
                type="file"
                multiple
                style={{ display: "none" }}
                onChange={(e) => {
                  const files = e.target.files;
                  const targetSide = side === "left" ? "right" : "left";
                  const targetSession = targetSide === "right" ? rightSource : leftSource;
                  const targetDir = targetSide === "right" ? rightPath : leftPath;
                  if (files && files.length > 0 && targetSession && targetSession !== "local") {
                    void handleDropFiles(targetSide, targetSession, targetDir, files);
                  }
                  e.target.value = "";
                }}
              />
              <Button
                size="sm"
                variant="filled"
                disabled={!(oppositeSource && oppositeSource !== "local")}
                onClick={() => uploadRef.current?.click()}
              >
                Выбрать файлы и загрузить на сервер
              </Button>
            </div>
          ) : (
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5 }}>
              <thead>
                <tr style={{ color: "var(--tvx-muted)", textAlign: "left", borderBottom: "1px solid var(--tvx-border)" }}>
                  <th style={{ padding: "8px 6px", fontWeight: 500 }}>
                    <button
                      type="button"
                      onClick={() => toggleSort("name")}
                      style={{ border: "none", background: "transparent", color: "inherit", font: "inherit", cursor: "pointer" }}
                    >
                      Имя {sortBy === "name" ? (sortDir === "asc" ? "↑" : "↓") : ""}
                    </button>
                  </th>
                  <th style={{ padding: "8px 6px", fontWeight: 500, textAlign: "right" }}>
                    <button
                      type="button"
                      onClick={() => toggleSort("size")}
                      style={{ border: "none", background: "transparent", color: "inherit", font: "inherit", cursor: "pointer" }}
                    >
                      Размер {sortBy === "size" ? (sortDir === "asc" ? "↑" : "↓") : ""}
                    </button>
                  </th>
                  {!isMobile && (
                    <th style={{ padding: "8px 6px", fontWeight: 500, textAlign: "right" }}>
                      <button
                        type="button"
                        onClick={() => toggleSort("mode")}
                        style={{ border: "none", background: "transparent", color: "inherit", font: "inherit", cursor: "pointer" }}
                      >
                        Права {sortBy === "mode" ? (sortDir === "asc" ? "↑" : "↓") : ""}
                      </button>
                    </th>
                  )}
                  <th style={{ padding: "8px 6px", fontWeight: 500, textAlign: "right" }}>Действия</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((entry) => (
                  <tr key={entry.path} style={{ borderBottom: "1px solid var(--tvx-border-soft)" }}>
                    <td style={{ padding: "7px 6px", maxWidth: isMobile ? 160 : undefined }}>
                      <button
                        type="button"
                        onClick={() => {
                          if (entry.isDirectory) {
                            void loadPane(side, source, entry.path);
                          } else if (source !== "local") {
                            void openRemoteEditor(source, entry);
                          }
                        }}
                        style={{
                          border: "none",
                          background: "transparent",
                          color: entry.isDirectory ? "var(--tvx-accent)" : "var(--tvx-text)",
                          fontWeight: entry.isDirectory ? 600 : 400,
                          cursor: "pointer",
                          textAlign: "left",
                          wordBreak: "break-word",
                        }}
                      >
                        {entry.isDirectory ? `${entry.name}/` : entry.name}
                      </button>
                    </td>
                    <td style={{ padding: "7px 6px", textAlign: "right", fontFamily: "var(--tvx-mono)", color: "var(--tvx-muted)", whiteSpace: "nowrap" }}>
                      {entry.isDirectory ? "DIR" : formatFileSize(entry.size)}
                    </td>
                    {!isMobile && (
                      <td style={{ padding: "7px 6px", textAlign: "right", fontFamily: "var(--tvx-mono)", color: "var(--tvx-emerald)" }}>
                        {source !== "local" ? (
                          <button
                            type="button"
                            onClick={() => {
                              setChmodTarget({ side, sessionId: source, entry });
                              setOctalMode(entry.modeOctal);
                            }}
                            style={{
                              border: "none",
                              background: "transparent",
                              color: "var(--tvx-emerald)",
                              fontFamily: "var(--tvx-mono)",
                              cursor: "pointer",
                            }}
                          >
                            {entry.modeOctal}
                          </button>
                        ) : (
                          entry.modeOctal
                        )}
                      </td>
                    )}
                    <td style={{ padding: "7px 6px", textAlign: "right" }}>
                      <div style={{ display: "inline-flex", gap: 6 }}>
                        <Button
                          size="sm"
                          title="Скопировать путь"
                          onClick={() => {
                            void navigator.clipboard?.writeText(entry.path).catch(() => {});
                            reportStatus(`Путь скопирован: ${entry.path}`);
                          }}
                        >
                          Путь
                        </Button>
                        {source !== "local" && (
                          <Button
                            size="sm"
                            title={`Переименовать ${entry.name}`}
                            onClick={() => {
                              setRenameName(entry.name);
                              setRenameTarget({ side, source, dirPath: pathVal, entry });
                            }}
                          >
                            Переим.
                          </Button>
                        )}
                        {!entry.isDirectory && (source === "local" ? Boolean(oppositeSource && oppositeSource !== "local") : true) && (
                          <Button size="sm" onClick={() => void handleTransfer(side, entry)}>
                            {side === "left" ? "→" : "←"}
                          </Button>
                        )}
                        {source !== "local" && (
                          <Button
                            size="sm"
                            destructive
                            aria-label={`Удалить ${entry.name}`}
                            onClick={() => setDeleteTarget({ side, source, entry })}
                          >
                            ×
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    );
  };

  return (
    <div
      className="tvx-page"
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 12,
        overflow: "hidden",
      }}
    >
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <div>
          <h2 style={{ fontSize: 16, fontWeight: 600 }}>VoxTransfer · Двухпанельный SFTP</h2>
          <p style={{ fontSize: 12.5, color: "var(--tvx-muted)" }}>
            Local ↔ Remote, прямой стриминг Remote ↔ Remote и Drag-and-Drop загрузка с компьютера.
          </p>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          {statusMessage && (
            <span style={{ fontSize: 12.5, color: statusIsError ? "var(--tvx-danger)" : "var(--tvx-emerald)" }}>
              {statusMessage}
            </span>
          )}
          <span style={{ fontSize: 12.5, color: "var(--tvx-muted)" }}>Скрытые файлы</span>
          <Switch aria-label="Показывать скрытые файлы" checked={showHidden} onCheckedChange={setShowHidden} />
        </div>
      </div>

      {isMobile && (
        <div className="tvx-segmented-full" style={{ "--tvx-seg-count": 2, flexShrink: 0 } as React.CSSProperties}>
          <SegmentedControl
            aria-label="Панель SFTP"
            size="sm"
            value={mobilePane}
            onValueChange={(v) => setMobilePane(v as "left" | "right")}
            items={[
              { value: "left", label: "Локальный" },
              { value: "right", label: "Удалённый" },
            ]}
          />
        </div>
      )}

      <div style={{ flex: 1, display: "flex", gap: 12, minHeight: 0 }}>
        {(!isMobile || mobilePane === "left") && renderPane("left", leftSource, leftPath, setLeftPath, leftEntries)}
        {(!isMobile || mobilePane === "right") && renderPane("right", rightSource, rightPath, setRightPath, rightEntries)}
      </div>

      {transfers.length > 0 && (
        <div
          style={{
            padding: "10px 14px",
            borderRadius: 12,
            border: "1px solid var(--tvx-border)",
            background: "var(--tvx-surface)",
            display: "flex",
            flexDirection: "column",
            gap: 6,
          }}
        >
          {transfers.slice(0, 2).map((tx) => {
            const pct = tx.totalBytes > 0 ? Math.min(100, Math.round((tx.bytesSent / tx.totalBytes) * 100)) : 100;
            return (
              <div key={tx.transferId} style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12 }}>
                  <span>{tx.fileName}</span>
                  <span style={{ fontFamily: "var(--tvx-mono)", color: "var(--tvx-emerald)" }}>
                    {formatFileSize(tx.bytesSent)} / {formatFileSize(tx.totalBytes)} ({pct}% · {tx.status})
                  </span>
                </div>
                <Progress aria-label={`Прогресс ${tx.fileName}`} value={tx.bytesSent} max={Math.max(tx.totalBytes, 1)} />
              </div>
            );
          })}
        </div>
      )}

      {/* CodeMirror 6 Remote File Editor Modal + Diff */}
      <Modal
        open={Boolean(editorTarget)}
        onOpenChange={(open) => {
          if (!open) setEditorTarget(null);
        }}
        title={editorTarget ? `Редактор: ${editorTarget.path}` : "Редактор"}
        size="lg"
        footer={
          <div style={{ display: "flex", justifyContent: "space-between", width: "100%", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <span style={{ fontSize: 12.5 }}>Сохранить через sudo</span>
                <Switch aria-label="Сохранить через sudo" checked={useSudoSave} onCheckedChange={setUseSudoSave} />
              </div>
              <Button
                size="sm"
                onClick={() => {
                  if (!editorTarget || !editorViewRef.current) return;
                  setDiffText(buildDiffSummary(editorTarget.content, editorViewRef.current.state.doc.toString()));
                  setShowDiffPreview((v) => !v);
                }}
              >
                {showDiffPreview ? "Скрыть Diff" : "Показать Diff"}
              </Button>
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <Button onClick={() => setEditorTarget(null)}>Отмена</Button>
              <Button variant="filled" onClick={() => void handleSaveEditor()}>
                Сохранить на сервер
              </Button>
            </div>
          </div>
        }
      >
        <div
          ref={setEditorHostNode}
          style={{
            display: showDiffPreview ? "none" : "block",
            height: 400,
            borderRadius: 10,
            overflow: "hidden",
            border: "1px solid var(--tvx-border)",
          }}
        />
        {showDiffPreview && (
          <pre
            style={{
              height: 400,
              overflowY: "auto",
              padding: 12,
              borderRadius: 10,
              background: "var(--tvx-bg)",
              border: "1px solid var(--tvx-border)",
              fontFamily: "var(--tvx-mono)",
              fontSize: 12,
              color: "var(--tvx-text-secondary)",
              whiteSpace: "pre-wrap",
            }}
          >
            {diffText}
          </pre>
        )}
      </Modal>

      {/* Create Remote Directory Modal */}
      <Modal
        open={Boolean(mkdirTarget)}
        onOpenChange={(open) => {
          if (!open) setMkdirTarget(null);
        }}
        title="Создать папку на сервере"
        size="sm"
        footer={
          <div style={{ display: "flex", gap: 8 }}>
            <Button onClick={() => setMkdirTarget(null)}>Отмена</Button>
            <Button
              variant="filled"
              onClick={async () => {
                if (!mkdirTarget) return;
                try {
                  const safeFolder = sanitizeFileName(mkdirName);
                  const next = mkdirTarget.dirPath.endsWith("/")
                    ? `${mkdirTarget.dirPath}${safeFolder}`
                    : `${mkdirTarget.dirPath}/${safeFolder}`;
                  await backend.sftpMkdir(mkdirTarget.source, next);
                  reportStatus(`Создана папка: ${safeFolder}`);
                  const { side, source, dirPath } = mkdirTarget;
                  setMkdirTarget(null);
                  void loadPane(side, source, dirPath);
                } catch (err) {
                  reportStatus(err instanceof Error ? err.message : String(err), true);
                }
              }}
            >
              Создать
            </Button>
          </div>
        }
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <label htmlFor="sftp-mkdir-name" style={{ fontSize: 12.5, color: "var(--tvx-muted)" }}>
            Имя новой директории ({mkdirTarget?.dirPath})
          </label>
          <Input
            id="sftp-mkdir-name"
            value={mkdirName}
            onValueChange={setMkdirName}
            placeholder="например, backups"
          />
        </div>
      </Modal>

      {/* Rename Remote Item Modal */}
      <Modal
        open={Boolean(renameTarget)}
        onOpenChange={(open) => {
          if (!open) setRenameTarget(null);
        }}
        title={renameTarget ? `Переименовать: ${renameTarget.entry.name}` : "Переименовать"}
        size="sm"
        footer={
          <div style={{ display: "flex", gap: 8 }}>
            <Button onClick={() => setRenameTarget(null)}>Отмена</Button>
            <Button
              variant="filled"
              onClick={async () => {
                if (!renameTarget) return;
                try {
                  const safeNext = sanitizeFileName(renameName);
                  const parentDir = getParentDirPath(renameTarget.entry.path);
                  const newPath = parentDir === "/" ? `/${safeNext}` : `${parentDir}/${safeNext}`;
                  await backend.sftpRename(renameTarget.source, renameTarget.entry.path, newPath);
                  reportStatus(`Переименовано: ${safeNext}`);
                  const { side, source, dirPath } = renameTarget;
                  setRenameTarget(null);
                  void loadPane(side, source, dirPath);
                } catch (err) {
                  reportStatus(err instanceof Error ? err.message : String(err), true);
                }
              }}
            >
              Переименовать
            </Button>
          </div>
        }
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <label htmlFor="sftp-rename-input" style={{ fontSize: 12.5, color: "var(--tvx-muted)" }}>
            Новое имя объекта
          </label>
          <Input id="sftp-rename-input" value={renameName} onValueChange={setRenameName} />
        </div>
      </Modal>

      {/* Delete Confirmation Dialog */}
      {deleteTarget && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setDeleteTarget(null);
          }}
          title={deleteTarget.entry.isDirectory ? "Удалить удалённую папку?" : "Удалить удалённый файл?"}
          description={`Объект "${deleteTarget.entry.path}" будет удалён с сервера без возможности отмены.`}
          actions={
            <>
              <Button onClick={() => setDeleteTarget(null)}>Отмена</Button>
              <Button
                variant="filled"
                destructive
                onClick={async () => {
                  const target = deleteTarget;
                  try {
                    await backend.sftpDelete(target.source, target.entry.path, target.entry.isDirectory);
                    reportStatus(`Удалено: ${target.entry.name}`);
                    setDeleteTarget(null);
                    const reloadPath = target.side === "left" ? leftPath : rightPath;
                    void loadPane(target.side, target.source, reloadPath);
                  } catch (err) {
                    setDeleteTarget(null);
                    reportStatus(err instanceof Error ? err.message : String(err), true);
                  }
                }}
              >
                Удалить
              </Button>
            </>
          }
        />
      )}

      {/* Visual chmod Dialog */}
      <Modal
        open={Boolean(chmodTarget)}
        onOpenChange={(open) => {
          if (!open) setChmodTarget(null);
        }}
        title={chmodTarget ? `Права доступа (chmod): ${chmodTarget.entry.name}` : "Права"}
        size="sm"
        footer={
          <div style={{ display: "flex", gap: 8 }}>
            <Button onClick={() => setChmodTarget(null)}>Отмена</Button>
            <Button
              variant="filled"
              disabled={!OCTAL_MODE_RE.test(octalMode.trim())}
              onClick={async () => {
                if (!chmodTarget) return;
                const cleanMode = octalMode.trim();
                if (!OCTAL_MODE_RE.test(cleanMode)) {
                  reportStatus("Режим chmod должен состоять из 3 или 4 восьмеричных цифр (например, 0644).", true);
                  return;
                }
                try {
                  await backend.sftpChmod(chmodTarget.sessionId, chmodTarget.entry.path, cleanMode);
                  const { side, sessionId } = chmodTarget;
                  setChmodTarget(null);
                  reportStatus(`Права обновлены (${cleanMode}): ${chmodTarget.entry.name}`);
                  void loadPane(side, sessionId, side === "left" ? leftPath : rightPath);
                } catch (err) {
                  reportStatus(err instanceof Error ? err.message : String(err), true);
                }
              }}
            >
              Применить {octalMode}
            </Button>
          </div>
        }
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <label htmlFor="chmod-octal" style={{ fontSize: 12.5, color: "var(--tvx-muted)" }}>
            Восьмеричный режим (например, 0644, 0755, 0600)
          </label>
          <Input id="chmod-octal" value={octalMode} onValueChange={setOctalMode} />
          {(() => {
            const three = normalizeOctalThreeDigits(octalMode);
            if (!three) {
              return <span style={{ fontSize: 11.5, color: "var(--tvx-danger)" }}>Введите 3 или 4 цифры 0–7.</span>;
            }
            const digits = three.split("").map((d) => Number.parseInt(d, 10));
            const groups: Array<{ label: string; idx: 0 | 1 | 2 }> = [
              { label: "Владелец", idx: 0 },
              { label: "Группа", idx: 1 },
              { label: "Остальные", idx: 2 },
            ];
            return (
              <div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 12 }}>
                {groups.map((g) => (
                  <div key={g.label} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <span style={{ color: "var(--tvx-text-secondary)" }}>{g.label}</span>
                    <div style={{ display: "flex", gap: 12 }}>
                      {([
                        ["r", 4],
                        ["w", 2],
                        ["x", 1],
                      ] as const).map(([bitLabel, mask]) => (
                        <label key={bitLabel} style={{ display: "inline-flex", alignItems: "center", gap: 4, cursor: "pointer" }}>
                          <Checkbox
                            checked={Boolean(digits[g.idx] & mask)}
                            onCheckedChange={() => setOctalMode((prev) => toggleOctalBit(prev, g.idx, mask))}
                          />
                          <span style={{ fontFamily: "var(--tvx-mono)" }}>{bitLabel}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            );
          })()}
        </div>
      </Modal>
    </div>
  );
}
