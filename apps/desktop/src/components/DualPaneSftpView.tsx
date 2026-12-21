import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { Button, Checkbox, Dialog, Input, Modal, Progress, SegmentedControl, Select, Switch } from "glisse";
import { getThemeById, toBase64 } from "@terminvox/core";
import { isTauriEnvironment, type SftpEntry } from "@terminvox/transport";
import { useIsMobile } from "../hooks/useIsMobile";
import { backend, useTerminvoxStore } from "../store/useTerminvoxStore";
import { downloadBlobFile } from "../utils/downloadBlob";

const RemoteFileEditorModal = lazy(() =>
  import("./sftp/RemoteFileEditorModal").then((m) => ({ default: m.RemoteFileEditorModal }))
);

const MAX_BROWSER_UPLOAD_BYTES = 512 * 1024 * 1024;
const MAX_IMAGE_PREVIEW_BYTES = 5 * 1024 * 1024;
const SFTP_BOOKMARKS_KEY = "terminvox_sftp_bookmarks_v1";
const MAX_BOOKMARKS_PER_SOURCE = 12;

function loadSftpBookmarks(): Record<string, string[]> {
  try {
    const raw = localStorage.getItem(SFTP_BOOKMARKS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (Array.isArray(v)) {
        out[k] = v.filter((x): x is string => typeof x === "string" && x.length > 0).slice(0, MAX_BOOKMARKS_PER_SOURCE);
      }
    }
    return out;
  } catch {
    return {};
  }
}

function saveSftpBookmarks(map: Record<string, string[]>): void {
  try {
    localStorage.setItem(SFTP_BOOKMARKS_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors
  }
}
const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|svg)$/i;
const OCTAL_MODE_RE = /^[0-7]{3,4}$/;
const SFTP_DRAG_MIME = "application/x-terminvox-sftp";
const sftpNameCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

function sortAndFilterSftpEntries(
  entries: SftpEntry[],
  showHidden: boolean,
  filterTermRaw: string,
  sortBy: "name" | "size" | "mode",
  sortDir: "asc" | "desc"
): SftpEntry[] {
  const filterTerm = filterTermRaw.trim().toLowerCase();
  return entries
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
      else cmp = sftpNameCollator.compare(a.name, b.name);
      return sortDir === "asc" ? cmp : -cmp;
    });
}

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
  const { snapHosts, defaultThemeId, customThemes } = useTerminvoxStore(
    useShallow((s) => ({
      snapHosts: s.snapshot.hosts,
      defaultThemeId: s.snapshot.defaultThemeId,
      customThemes: s.snapshot.customThemes,
    }))
  );
  const section = useTerminvoxStore((s) => s.section);
  const gatewayHostLocalDisabled = useTerminvoxStore((s) => s.gatewayHostLocalDisabled);
  const gatewayAuthRequired = useTerminvoxStore((s) => s.gatewayAuthRequired);
  const authUser = useTerminvoxStore((s) => s.authUser);
  const openSettings = useTerminvoxStore((s) => s.openSettings);
  const hostLocalBlocked = gatewayHostLocalDisabled && !isNativeDesktop();
  const authNeeded = gatewayAuthRequired && !authUser;
  const sessionsMap = useTerminvoxStore((s) => s.sessions);
  const sshSessions = useMemo(
    () =>
      Object.values(sessionsMap)
        .filter((sess) => sess.kind === "ssh" && sess.status === "connected")
        .map((sess) => ({ id: sess.id, title: sess.title, hostId: sess.hostId })),
    [sessionsMap]
  );
  const transfers = useTerminvoxStore((s) => s.transfers);
  const openHostSession = useTerminvoxStore((s) => s.openHostSession);
  const openHostModal = useTerminvoxStore((s) => s.openHostModal);
  const openSftpDirInTerminal = useTerminvoxStore((s) => s.openSftpDirInTerminal);
  const sftpInitialHostId = useTerminvoxStore((s) => s.sftpInitialHostId);
  const clearSftpInitialHostId = useTerminvoxStore((s) => s.clearSftpInitialHostId);
  const sftpTarget = useTerminvoxStore((s) => s.sftpTarget);
  const appTheme = getThemeById(defaultThemeId, customThemes);
  const skipAutoLoadRef = useRef<{ left?: boolean; right?: boolean }>({});
  const loadSeqRef = useRef<{ left: number; right: number }>({ left: 0, right: 0 });

  const savedHosts = useMemo(
    () => snapHosts.filter((h) => !h.deleted && h.protocol === "ssh"),
    [snapHosts]
  );

  const [leftSource, setLeftSource] = useState<string>(() =>
    sftpTarget?.source === "local" ? "local" : "local"
  );
  const [rightSource, setRightSource] = useState<string>(() =>
    sftpTarget && sftpTarget.source !== "local" ? sftpTarget.source : sshSessions[0]?.id || ""
  );
  const [leftPath, setLeftPath] = useState<string>(() =>
    sftpTarget?.source === "local" ? sftpTarget.path : ""
  );
  const [rightPath, setRightPath] = useState<string>(() =>
    sftpTarget && sftpTarget.source !== "local" ? sftpTarget.path : "."
  );
  const [bookmarksBySource, setBookmarksBySource] = useState<Record<string, string[]>>(() => loadSftpBookmarks());
  const [leftEntries, setLeftEntries] = useState<SftpEntry[]>([]);
  const [rightEntries, setRightEntries] = useState<SftpEntry[]>([]);
  const [leftFilter, setLeftFilter] = useState("");
  const [rightFilter, setRightFilter] = useState("");
  const [showHidden, setShowHidden] = useState(true);
  const [mobilePane, setMobilePane] = useState<"left" | "right">(() => (sshSessions.length > 0 ? "right" : "left"));
  const [localFsCloudDisabled, setLocalFsCloudDisabled] = useState(() => hostLocalBlocked);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [statusIsError, setStatusIsError] = useState(false);
  const [dragHoverSide, setDragHoverSide] = useState<"left" | "right" | null>(null);
  const dragDepthRef = useRef<{ left: number; right: number }>({ left: 0, right: 0 });
  const [activeSide, setActiveSide] = useState<"left" | "right">("right");
  const [selectedLeft, setSelectedLeft] = useState<Set<string>>(() => new Set());
  const [selectedRight, setSelectedRight] = useState<Set<string>>(() => new Set());
  const leftUploadInputRef = useRef<HTMLInputElement | null>(null);
  const rightUploadInputRef = useRef<HTMLInputElement | null>(null);

  const reportStatus = useCallback((msg: string, isError = false) => {
    setStatusMessage(msg);
    setStatusIsError(isError);
  }, []);

  // Lazy CodeMirror editor modal state
  const [editorTarget, setEditorTarget] = useState<{ sessionId: string; path: string; content: string } | null>(null);

  // Image / File Details preview modal
  const [previewTarget, setPreviewTarget] = useState<{
    side: "left" | "right";
    source: string;
    entry: SftpEntry;
    imageDataUrl?: string;
  } | null>(null);
  const [dismissedTransferIds, setDismissedTransferIds] = useState<Set<string>>(() => new Set());

  // Batch delete confirmation state
  const [batchDeleteTarget, setBatchDeleteTarget] = useState<{
    side: "left" | "right";
    source: string;
    entries: SftpEntry[];
  } | null>(null);

  // New folder, rename, delete confirmation & chmod modal states
  const [mkdirTarget, setMkdirTarget] = useState<{ side: "left" | "right"; source: string; dirPath: string } | null>(null);
  const [mkdirName, setMkdirName] = useState("");
  const [newFileTarget, setNewFileTarget] = useState<{ side: "left" | "right"; source: string; dirPath: string } | null>(null);
  const [newFileName, setNewFileName] = useState("");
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

  const getBookmarkKey = (source: string): string => {
    if (source === "local") return "local";
    const sess = sshSessions.find((s) => s.id === source);
    return sess?.hostId ? `host:${sess.hostId}` : source;
  };

  const toggleBookmark = (source: string, pathVal: string) => {
    const clean = pathVal.trim();
    if (!source || !clean) return;
    const key = getBookmarkKey(source);
    setBookmarksBySource((prev) => {
      const cur = prev[key] ?? [];
      const nextList = cur.includes(clean)
        ? cur.filter((p) => p !== clean)
        : [clean, ...cur].slice(0, MAX_BOOKMARKS_PER_SOURCE);
      const nextMap = { ...prev, [key]: nextList };
      saveSftpBookmarks(nextMap);
      return nextMap;
    });
  };

  const applyPaneSource = (side: "left" | "right", nextSource: string) => {
    const prevSource = side === "left" ? leftSource : rightSource;
    const nextIsLocal = nextSource === "local";
    if (prevSource !== nextSource) {
      if (side === "left") {
        setLeftPath(nextIsLocal ? "" : ".");
        setLeftEntries([]);
        setSelectedLeft(new Set());
      } else {
        setRightPath(nextIsLocal ? "" : ".");
        setRightEntries([]);
        setSelectedRight(new Set());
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
  }, [sftpInitialHostId, clearSftpInitialHostId, sshSessions, rightSource]);

  useEffect(() => {
    if (hostLocalBlocked) {
      setLocalFsCloudDisabled(true);
    }
  }, [hostLocalBlocked]);

  const loadPane = async (side: "left" | "right", source: string, pathVal: string) => {
    if (!source || source.startsWith("host:")) return;
    if (source === "local" && hostLocalBlocked) {
      setLocalFsCloudDisabled(true);
      if (side === "left") setLeftEntries([]);
      else setRightEntries([]);
      return;
    }
    if (authNeeded) {
      if (side === "left") setLeftEntries([]);
      else setRightEntries([]);
      return;
    }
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
        setSelectedLeft(new Set());
      } else {
        setRightPath(res.path);
        setRightEntries(res.entries);
        setSelectedRight(new Set());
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
      skipAutoLoadRef.current.left = true;
      setLeftSource("local");
      setLeftPath(sftpTarget.path);
      void loadPane("left", "local", sftpTarget.path);
    } else {
      skipAutoLoadRef.current.right = true;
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
  }, [leftSource, authNeeded, hostLocalBlocked]);

  useEffect(() => {
    if (skipAutoLoadRef.current.right) {
      skipAutoLoadRef.current.right = false;
      return;
    }
    if (rightSource) void loadPane("right", rightSource, rightPath);
  }, [rightSource, authNeeded, hostLocalBlocked]);

  const openRemoteEditor = async (side: "left" | "right", sessionId: string, entry: SftpEntry) => {
    if (entry.isDirectory) return;
    if (IMAGE_EXT_RE.test(entry.name)) {
      await openPreview(side, sessionId, entry);
      return;
    }
    try {
      const file = await backend.sftpReadFile(sessionId, entry.path);
      setEditorTarget({ sessionId, path: file.path, content: file.content });
    } catch (err) {
      reportStatus(err instanceof Error ? err.message : String(err), true);
    }
  };

  const openPreview = async (side: "left" | "right", source: string, entry: SftpEntry) => {
    if (!entry.isDirectory && source !== "local" && IMAGE_EXT_RE.test(entry.name) && entry.size <= MAX_IMAGE_PREVIEW_BYTES) {
      try {
        const res = await backend.sftpReadFile(source, entry.path, "base64");
        const ext = entry.name.split(".").pop()?.toLowerCase() ?? "png";
        const mime = ext === "svg" ? "image/svg+xml" : ext === "jpg" ? "image/jpeg" : `image/${ext}`;
        const b64 = res.encoding === "base64" ? res.content : toBase64(new TextEncoder().encode(res.content));
        setPreviewTarget({ side, source, entry, imageDataUrl: `data:${mime};base64,${b64}` });
        return;
      } catch {
        // Fallback to metadata-only view
      }
    }
    setPreviewTarget({ side, source, entry });
  };

  const handleDropFiles = async (side: "left" | "right", source: string, dirPath: string, files: FileList) => {
    setDragHoverSide(null);
    dragDepthRef.current[side] = 0;
    if (!source || source === "local" || files.length === 0) return;
    try {
      let uploaded = 0;
      for (const file of Array.from(files)) {
        if (file.size > MAX_BROWSER_UPLOAD_BYTES) {
          throw new Error(`Файл "${file.name}" превышает лимит потоковой загрузки (512 МБ).`);
        }
        const safeName = sanitizeFileName(file.name);
        const target = dirPath.endsWith("/") ? `${dirPath}${safeName}` : `${dirPath}/${safeName}`;
        await backend.sftpUploadBlob(source, target, file);
        uploaded += 1;
      }
      reportStatus(`Загружено файлов: ${uploaded}`);
      void loadPane(side, source, dirPath);
    } catch (err) {
      reportStatus(err instanceof Error ? err.message : String(err), true);
    }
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
          const blob = await backend.sftpDownloadBlob(src, entry.path);
          downloadBlobFile(safeName, blob);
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

  const triggerSftpBatchTransfer = async (
    fromSide: "left" | "right",
    entriesList: SftpEntry[],
    selected: Set<string>
  ) => {
    const chosen = entriesList.filter((e) => selected.has(e.path) && !e.isDirectory);
    for (const item of chosen) {
      await handleTransfer(fromSide, item);
    }
  };

  const visibleLeftEntries = useMemo(
    () => sortAndFilterSftpEntries(leftEntries, showHidden, leftFilter, sortBy, sortDir),
    [leftEntries, showHidden, leftFilter, sortBy, sortDir]
  );
  const visibleRightEntries = useMemo(
    () => sortAndFilterSftpEntries(rightEntries, showHidden, rightFilter, sortBy, sortDir),
    [rightEntries, showHidden, rightFilter, sortBy, sortDir]
  );

  const kbdStateRef = useRef({
    activeSide,
    leftSource,
    rightSource,
    leftPath,
    rightPath,
    leftEntries,
    rightEntries,
    selectedLeft,
    selectedRight,
  });
  kbdStateRef.current = {
    activeSide,
    leftSource,
    rightSource,
    leftPath,
    rightPath,
    leftEntries,
    rightEntries,
    selectedLeft,
    selectedRight,
  };

  useEffect(() => {
    if (
      section !== "sftp" ||
      editorTarget ||
      mkdirTarget ||
      newFileTarget ||
      renameTarget ||
      deleteTarget ||
      batchDeleteTarget ||
      chmodTarget ||
      previewTarget
    ) {
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      const stStore = useTerminvoxStore.getState();
      if (stStore.paletteOpen || stStore.shortcutsOpen || stStore.hostModalOpen || stStore.settingsOpen) {
        return;
      }
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)
      ) {
        return;
      }
      const st = kbdStateRef.current;
      const side = st.activeSide;
      const source = side === "left" ? st.leftSource : st.rightSource;
      const dirPath = side === "left" ? st.leftPath : st.rightPath;
      const entriesList = side === "left" ? st.leftEntries : st.rightEntries;
      const selected = side === "left" ? st.selectedLeft : st.selectedRight;
      if (!source) return;

      if (e.key === "Backspace") {
        e.preventDefault();
        void loadPane(side, source, getParentDirPath(dirPath));
      } else if (e.key === "F7" && source !== "local") {
        e.preventDefault();
        setMkdirName("");
        setMkdirTarget({ side, source, dirPath });
      } else if (e.key === "F2" && source !== "local" && selected.size === 1) {
        const onlyPath = Array.from(selected)[0];
        const entry = entriesList.find((x) => x.path === onlyPath);
        if (entry) {
          e.preventDefault();
          setRenameName(entry.name);
          setRenameTarget({ side, source, dirPath, entry });
        }
      } else if (e.key === "Delete" && source !== "local" && selected.size > 0) {
        const chosen = entriesList.filter((x) => selected.has(x.path));
        if (chosen.length === 1) {
          e.preventDefault();
          setDeleteTarget({ side, source, entry: chosen[0] });
        } else if (chosen.length > 1) {
          e.preventDefault();
          setBatchDeleteTarget({ side, source, entries: chosen });
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [section, editorTarget, mkdirTarget, renameTarget, deleteTarget, batchDeleteTarget, previewTarget]);

  const renderPane = (
    side: "left" | "right",
    source: string,
    pathVal: string,
    setPathVal: (v: string) => void,
    entries: SftpEntry[],
    visible: SftpEntry[]
  ) => {
    const rawFilter = side === "left" ? leftFilter : rightFilter;
    const setFilterTerm = side === "left" ? setLeftFilter : setRightFilter;
    const selectedSet = side === "left" ? selectedLeft : selectedRight;
    const setSelectedSet = side === "left" ? setSelectedLeft : setSelectedRight;
    const uploadRef = side === "left" ? leftUploadInputRef : rightUploadInputRef;
    const oppositeSource = side === "left" ? rightSource : leftSource;
    const isDropZone = source && source !== "local";
    const sessionDisconnected = Boolean(
      source &&
        source !== "local" &&
        !source.startsWith("host:") &&
        !sshSessions.some((s) => s.id === source)
    );
    const breadcrumbs = source ? parseBreadcrumbSegments(pathVal) : [];
    const selectedEntries = entries.filter((e) => selectedSet.has(e.path));
    const allVisibleSelected = visible.length > 0 && visible.every((e) => selectedSet.has(e.path));

    return (
      <div
        onMouseDown={() => setActiveSide(side)}
        onDragEnter={(e) => {
          const hasCrossDrag = Array.from(e.dataTransfer.types).includes(SFTP_DRAG_MIME);
          if (!isDropZone && !hasCrossDrag) return;
          e.preventDefault();
          dragDepthRef.current[side] += 1;
          setDragHoverSide(side);
        }}
        onDragOver={(e) => {
          const hasCrossDrag = Array.from(e.dataTransfer.types).includes(SFTP_DRAG_MIME);
          if (!isDropZone && !hasCrossDrag) return;
          e.preventDefault();
        }}
        onDragLeave={() => {
          if (dragDepthRef.current[side] === 0) return;
          dragDepthRef.current[side] = Math.max(0, dragDepthRef.current[side] - 1);
          if (dragDepthRef.current[side] === 0) {
            setDragHoverSide((cur) => (cur === side ? null : cur));
          }
        }}
        onDrop={(e) => {
          dragDepthRef.current[side] = 0;
          setDragHoverSide(null);
          const crossRaw = e.dataTransfer.getData(SFTP_DRAG_MIME);
          if (crossRaw) {
            e.preventDefault();
            try {
              const payload = JSON.parse(crossRaw) as { fromSide: "left" | "right"; path: string };
              if (payload.fromSide !== side) {
                const srcEntries = payload.fromSide === "left" ? leftEntries : rightEntries;
                const dragged = srcEntries.find((x) => x.path === payload.path);
                if (dragged) void handleTransfer(payload.fromSide, dragged);
              }
            } catch {
              // Ignore malformed D&D payload
            }
            return;
          }
          if (!isDropZone) return;
          e.preventDefault();
          if (e.dataTransfer.files.length > 0) {
            void handleDropFiles(side, source, pathVal, e.dataTransfer.files);
          }
        }}
        style={{
          flex: 1,
          display: "flex",
          flexDirection: "column",
          border:
            dragHoverSide === side
              ? "1.5px dashed var(--tvx-accent)"
              : activeSide === side
                ? "1px solid var(--tvx-accent-border)"
                : "1px solid var(--tvx-border)",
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
            <div style={{ minWidth: isMobile ? "100%" : 210 }}>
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
              <>
                <Button
                  size="sm"
                  variant={(bookmarksBySource[getBookmarkKey(source)] ?? []).includes(pathVal.trim()) ? "filled" : "glass"}
                  title="Закладка текущей папки"
                  aria-label="Закладка текущей папки"
                  onClick={() => toggleBookmark(source, pathVal)}
                >
                  ★
                </Button>
                <Button size="sm" onClick={() => void loadPane(side, source, pathVal)}>
                  Обновить
                </Button>
              </>
            )}
            {source && source !== "local" && (
              <>
                <Button
                  size="sm"
                  title="Открыть текущую папку в терминале (cd)"
                  onClick={() => openSftpDirInTerminal(source, pathVal)}
                >
                  В терминал
                </Button>
                <Button
                  size="sm"
                  onClick={() => {
                    setMkdirName("");
                    setMkdirTarget({ side, source, dirPath: pathVal });
                  }}
                >
                  + Папка
                </Button>
                <Button
                  size="sm"
                  onClick={() => {
                    setNewFileName("");
                    setNewFileTarget({ side, source, dirPath: pathVal });
                  }}
                >
                  + Файл
                </Button>
              </>
            )}
          </div>
          {source && (bookmarksBySource[getBookmarkKey(source)] ?? []).length > 0 && (
            <div className="tvx-no-scrollbar" style={{ display: "flex", alignItems: "center", gap: 6, overflowX: "auto" }}>
              <span style={{ fontSize: 11, color: "var(--tvx-muted)", flexShrink: 0 }}>Закладки:</span>
              {(bookmarksBySource[getBookmarkKey(source)] ?? []).map((bm) => (
                <button
                  key={bm}
                  type="button"
                  onClick={() => void loadPane(side, source, bm)}
                  style={{
                    border: "1px solid var(--tvx-border)",
                    background: pathVal === bm ? "var(--tvx-accent-soft)" : "var(--tvx-subtle)",
                    color: pathVal === bm ? "var(--tvx-accent)" : "var(--tvx-text-secondary)",
                    fontFamily: "var(--tvx-mono)",
                    fontSize: 11,
                    padding: "1px 7px",
                    borderRadius: 6,
                    cursor: "pointer",
                    flexShrink: 0,
                  }}
                >
                  {bm}
                </button>
              ))}
            </div>
          )}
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
                  value={rawFilter}
                  onValueChange={setFilterTerm}
                  placeholder="Фильтр..."
                />
              </div>
            </div>
          )}
          {selectedEntries.length > 0 && (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                padding: "4px 8px",
                borderRadius: 8,
                background: "var(--tvx-accent-soft)",
                fontSize: 12,
                flexWrap: "wrap",
              }}
            >
              <span>Выбрано: {selectedEntries.length}</span>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                <Button size="sm" onClick={() => void triggerSftpBatchTransfer(side, entries, selectedSet)}>
                  {side === "left" ? "Передать →" : "Скачать / →"}
                </Button>
                {source !== "local" && (
                  <Button
                    size="sm"
                    destructive
                    onClick={() => setBatchDeleteTarget({ side, source, entries: selectedEntries })}
                  >
                    Удалить ({selectedEntries.length})
                  </Button>
                )}
                <Button size="sm" onClick={() => setSelectedSet(new Set())}>
                  Сбросить
                </Button>
              </div>
            </div>
          )}
          {sessionDisconnected && (
            <div
              role="alert"
              style={{
                padding: "6px 10px",
                borderRadius: 8,
                background: "var(--tvx-danger-soft)",
                color: "var(--tvx-danger)",
                fontSize: 12,
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 8,
              }}
            >
              <span>SSH-сессия для этой панели отключена.</span>
              <Button size="sm" onClick={() => applyPaneSource(side, sshSessions[0]?.id ?? "")}>
                Сбросить
              </Button>
            </div>
          )}
        </div>

        <div style={{ flex: 1, overflowY: "auto", padding: "4px 8px" }}>
          {authNeeded ? (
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
              <strong style={{ color: "var(--tvx-text)", fontSize: 13.5 }}>Требуется вход в VoxSync</strong>
              <span style={{ maxWidth: 360, lineHeight: 1.5 }}>
                Этот шлюз работает в защищённом режиме. Войдите в аккаунт VoxSync, чтобы просматривать и передавать файлы по SFTP.
              </span>
              <Button size="sm" variant="filled" onClick={() => openSettings("account")}>
                Войти в VoxSync
              </Button>
            </div>
          ) : !source ? (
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
                aria-label="Выбрать файлы для загрузки по SFTP"
                className="tvx-sr-only"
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
                  <th style={{ padding: "8px 4px", width: 28 }}>
                    <Checkbox
                      aria-label={`Выбрать все файлы в панели ${side}`}
                      checked={allVisibleSelected}
                      onCheckedChange={(chk) => {
                        setSelectedSet(chk ? new Set(visible.map((e) => e.path)) : new Set());
                      }}
                    />
                  </th>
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
                {visible.map((entry) => {
                  const isChecked = selectedSet.has(entry.path);
                  return (
                  <tr
                    key={entry.path}
                    className="tvx-row-hover"
                    draggable={!entry.isDirectory}
                    onDragStart={(e) => {
                      e.dataTransfer.setData(
                        SFTP_DRAG_MIME,
                        JSON.stringify({ fromSide: side, path: entry.path })
                      );
                    }}
                    style={{
                      borderBottom: "1px solid var(--tvx-border-soft)",
                      background: isChecked ? "var(--tvx-accent-soft)" : undefined,
                    }}
                  >
                    <td style={{ padding: "7px 4px" }}>
                      <Checkbox
                        aria-label={`Выбрать ${entry.name}`}
                        checked={isChecked}
                        onCheckedChange={(chk) => {
                          setSelectedSet((prev) => {
                            const next = new Set(prev);
                            if (chk) next.add(entry.path);
                            else next.delete(entry.path);
                            return next;
                          });
                        }}
                      />
                    </td>
                    <td style={{ padding: "7px 6px", maxWidth: isMobile ? 160 : undefined }}>
                      <button
                        type="button"
                        onClick={() => {
                          if (entry.isDirectory) {
                            void loadPane(side, source, entry.path);
                          } else if (source !== "local") {
                            void openRemoteEditor(side, source, entry);
                          } else {
                            void openPreview(side, source, entry);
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
                        {entry.isSymlink && (
                          <span
                            title="Символическая ссылка"
                            style={{ marginLeft: 5, fontSize: 11, color: "var(--tvx-warning)", fontFamily: "var(--tvx-mono)" }}
                          >
                            →
                          </span>
                        )}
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
                          title="Свойства и предпросмотр"
                          onClick={() => void openPreview(side, source, entry)}
                        >
                          Инфо
                        </Button>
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
                          <Button
                            size="sm"
                            aria-label={side === "left" ? `Отправить ${entry.name} в правую панель` : `Скачать или передать ${entry.name}`}
                            onClick={() => void handleTransfer(side, entry)}
                          >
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
                );
                })}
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
            <span
              role={statusIsError ? "alert" : "status"}
              style={{ fontSize: 12.5, color: statusIsError ? "var(--tvx-danger)" : "var(--tvx-emerald)" }}
            >
              {statusMessage}
            </span>
          )}
          <div style={{ display: "inline-flex", alignItems: "center", gap: 8, flexShrink: 0, whiteSpace: "nowrap" }}>
            <span style={{ fontSize: 12.5, color: "var(--tvx-muted)" }}>Скрытые файлы</span>
            <Switch aria-label="Показывать скрытые файлы" checked={showHidden} onCheckedChange={setShowHidden} />
          </div>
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
        {(!isMobile || mobilePane === "left") &&
          renderPane("left", leftSource, leftPath, setLeftPath, leftEntries, visibleLeftEntries)}
        {(!isMobile || mobilePane === "right") &&
          renderPane("right", rightSource, rightPath, setRightPath, rightEntries, visibleRightEntries)}
      </div>

      {transfers.filter((t) => !dismissedTransferIds.has(t.transferId)).length > 0 && (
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
          {transfers
            .filter((t) => !dismissedTransferIds.has(t.transferId))
            .slice(0, 2)
            .map((tx) => {
            const pct = tx.totalBytes > 0 ? Math.min(100, Math.round((tx.bytesSent / tx.totalBytes) * 100)) : 100;
            return (
              <div key={tx.transferId} style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 12, gap: 8 }}>
                  <span>{tx.fileName}</span>
                  <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                    <span
                      style={{
                        fontFamily: "var(--tvx-mono)",
                        color: tx.status === "error" ? "var(--tvx-danger)" : "var(--tvx-emerald)",
                      }}
                    >
                      {formatFileSize(tx.bytesSent)} / {formatFileSize(tx.totalBytes)} ({pct}% · {tx.status})
                    </span>
                    {tx.status !== "running" && (
                      <Button
                        size="sm"
                        aria-label={`Скрыть передачу ${tx.fileName}`}
                        onClick={() =>
                          setDismissedTransferIds((prev) => {
                            const next = new Set(prev);
                            next.add(tx.transferId);
                            return next;
                          })
                        }
                      >
                        ×
                      </Button>
                    )}
                  </div>
                </div>
                <Progress aria-label={`Прогресс ${tx.fileName}`} value={tx.bytesSent} max={Math.max(tx.totalBytes, 1)} />
              </div>
            );
          })}
        </div>
      )}

      {previewTarget && (
        <Modal
          open
          onOpenChange={(o) => {
            if (!o) setPreviewTarget(null);
          }}
          title={previewTarget.entry.name}
          size="md"
          footer={
            <div style={{ display: "flex", gap: 8 }}>
              {previewTarget.source !== "local" &&
                !previewTarget.entry.isDirectory &&
                /\.svg$/i.test(previewTarget.entry.name) && (
                  <Button
                    variant="filled"
                    onClick={async () => {
                      const pt = previewTarget;
                      setPreviewTarget(null);
                      try {
                        const file = await backend.sftpReadFile(pt.source, pt.entry.path, "utf8");
                        setEditorTarget({ sessionId: pt.source, path: file.path, content: file.content });
                      } catch (err) {
                        reportStatus(err instanceof Error ? err.message : String(err), true);
                      }
                    }}
                  >
                    Открыть в редакторе
                  </Button>
                )}
              {previewTarget.source !== "local" && (
                <Button
                  onClick={() => {
                    const pt = previewTarget;
                    setPreviewTarget(null);
                    setOctalMode(pt.entry.modeOctal);
                    setChmodTarget({ side: pt.side, sessionId: pt.source, entry: pt.entry });
                  }}
                >
                  Права (chmod)
                </Button>
              )}
              <Button onClick={() => setPreviewTarget(null)}>Закрыть</Button>
            </div>
          }
        >
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            {previewTarget.imageDataUrl && (
              <div style={{ display: "flex", justifyContent: "center", background: "var(--tvx-bg)", padding: 12, borderRadius: 10 }}>
                <img
                  src={previewTarget.imageDataUrl}
                  alt={previewTarget.entry.name}
                  style={{ maxWidth: "100%", maxHeight: 340, objectFit: "contain", borderRadius: 6 }}
                />
              </div>
            )}
            <div style={{ display: "grid", gridTemplateColumns: "120px 1fr", gap: 6, fontSize: 12.5 }}>
              <span style={{ color: "var(--tvx-muted)" }}>Полный путь:</span>
              <span style={{ fontFamily: "var(--tvx-mono)", wordBreak: "break-all" }}>{previewTarget.entry.path}</span>
              <span style={{ color: "var(--tvx-muted)" }}>Тип:</span>
              <span>{previewTarget.entry.isDirectory ? "Директория" : "Файл"}</span>
              <span style={{ color: "var(--tvx-muted)" }}>Размер:</span>
              <span style={{ fontFamily: "var(--tvx-mono)" }}>{formatFileSize(previewTarget.entry.size)}</span>
              <span style={{ color: "var(--tvx-muted)" }}>Права:</span>
              <span style={{ fontFamily: "var(--tvx-mono)" }}>{previewTarget.entry.modeOctal}</span>
              <span style={{ color: "var(--tvx-muted)" }}>Изменён:</span>
              <span style={{ fontFamily: "var(--tvx-mono)" }}>
                {previewTarget.entry.mtimeMs
                  ? new Intl.DateTimeFormat("ru-RU", { dateStyle: "short", timeStyle: "medium" }).format(
                      new Date(previewTarget.entry.mtimeMs)
                    )
                  : "—"}
              </span>
            </div>
          </div>
        </Modal>
      )}

      {batchDeleteTarget && (
        <Dialog
          open
          onOpenChange={(o) => {
            if (!o) setBatchDeleteTarget(null);
          }}
          title={`Удалить выбранные объекты (${batchDeleteTarget.entries.length})?`}
          description={batchDeleteTarget.entries.map((e) => e.name).slice(0, 6).join(", ")}
          actions={
            <>
              <Button onClick={() => setBatchDeleteTarget(null)}>Отмена</Button>
              <Button
                variant="filled"
                destructive
                onClick={async () => {
                  const target = batchDeleteTarget;
                  setBatchDeleteTarget(null);
                  let deleted = 0;
                  for (const entry of target.entries) {
                    try {
                      await backend.sftpDelete(target.source, entry.path, entry.isDirectory);
                      deleted += 1;
                    } catch (err) {
                      reportStatus(err instanceof Error ? err.message : String(err), true);
                    }
                  }
                  reportStatus(`Удалено объектов: ${deleted}`);
                  const reloadPath = target.side === "left" ? leftPath : rightPath;
                  void loadPane(target.side, target.source, reloadPath);
                }}
              >
                Удалить все
              </Button>
            </>
          }
        />
      )}

      <Suspense fallback={null}>
        {editorTarget && (
          <RemoteFileEditorModal
            target={editorTarget}
            isDark={appTheme.isDark}
            onSaved={(sid, pathSaved) => {
              reportStatus(`Файл сохранён по SFTP: ${pathSaved}`);
              if (rightSource === sid) void loadPane("right", rightSource, rightPath);
              if (leftSource === sid) void loadPane("left", leftSource, leftPath);
            }}
            onClose={() => setEditorTarget(null)}
            onError={(msg) => reportStatus(msg, true)}
          />
        )}
      </Suspense>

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
            onKeyDown={async (e) => {
              if (e.key !== "Enter" || !mkdirTarget) return;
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
          />
        </div>
      </Modal>

      {/* Create Remote File Modal */}
      <Modal
        open={Boolean(newFileTarget)}
        onOpenChange={(open) => {
          if (!open) setNewFileTarget(null);
        }}
        title="Создать файл на сервере"
        size="sm"
        footer={
          <div style={{ display: "flex", gap: 8 }}>
            <Button onClick={() => setNewFileTarget(null)}>Отмена</Button>
            <Button
              variant="filled"
              onClick={() => {
                if (!newFileTarget) return;
                try {
                  const safeFile = sanitizeFileName(newFileName);
                  const nextPath = newFileTarget.dirPath.endsWith("/")
                    ? `${newFileTarget.dirPath}${safeFile}`
                    : `${newFileTarget.dirPath}/${safeFile}`;
                  const sessionId = newFileTarget.source;
                  setNewFileTarget(null);
                  setEditorTarget({ sessionId, path: nextPath, content: "" });
                } catch (err) {
                  reportStatus(err instanceof Error ? err.message : String(err), true);
                }
              }}
            >
              Открыть редактор
            </Button>
          </div>
        }
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <label htmlFor="sftp-newfile-name" style={{ fontSize: 12.5, color: "var(--tvx-muted)" }}>
            Имя нового файла ({newFileTarget?.dirPath})
          </label>
          <Input
            id="sftp-newfile-name"
            value={newFileName}
            onValueChange={setNewFileName}
            placeholder="например, .env или docker-compose.yml"
            onKeyDown={(e) => {
              if (e.key !== "Enter" || !newFileTarget) return;
              try {
                const safeFile = sanitizeFileName(newFileName);
                const nextPath = newFileTarget.dirPath.endsWith("/")
                  ? `${newFileTarget.dirPath}${safeFile}`
                  : `${newFileTarget.dirPath}/${safeFile}`;
                const sessionId = newFileTarget.source;
                setNewFileTarget(null);
                setEditorTarget({ sessionId, path: nextPath, content: "" });
              } catch (err) {
                reportStatus(err instanceof Error ? err.message : String(err), true);
              }
            }}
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
          <Input
            id="sftp-rename-input"
            value={renameName}
            onValueChange={setRenameName}
            onKeyDown={async (e) => {
              if (e.key !== "Enter" || !renameTarget) return;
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
          />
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
