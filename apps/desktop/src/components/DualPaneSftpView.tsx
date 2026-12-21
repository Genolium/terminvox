import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { Button, Checkbox, Input, Progress, SegmentedControl, Select, Switch } from "glisse";
import { getThemeById, toBase64 } from "@terminvox/core";
import { isTauriEnvironment, type SftpEntry } from "@terminvox/transport";
import { useIsMobile } from "../hooks/useIsMobile";
import { backend, useTerminvoxStore } from "../store/useTerminvoxStore";
import { downloadBlobFile } from "../utils/downloadBlob";
import { SftpActionModals } from "./sftp/SftpActionModals";
import {
  formatFileSize,
  getParentDirPath,
  IMAGE_EXT_RE,
  loadSftpBookmarks,
  MAX_BOOKMARKS_PER_SOURCE,
  parseBreadcrumbSegments,
  sanitizeFileName,
  saveSftpBookmarks,
  SFTP_DRAG_MIME,
  sortAndFilterSftpEntries,
  summarizeSftpEntries,
  type SftpKindFilter,
} from "./sftp/sftpUtils";

const RemoteFileEditorModal = lazy(() =>
  import("./sftp/RemoteFileEditorModal").then((m) => ({ default: m.RemoteFileEditorModal }))
);

const MAX_BROWSER_UPLOAD_BYTES = 512 * 1024 * 1024;
const MAX_IMAGE_PREVIEW_BYTES = 5 * 1024 * 1024;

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
  const [leftKindFilter, setLeftKindFilter] = useState<SftpKindFilter>("all");
  const [rightKindFilter, setRightKindFilter] = useState<SftpKindFilter>("all");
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
    () => sortAndFilterSftpEntries(leftEntries, showHidden, leftFilter, sortBy, sortDir, leftKindFilter),
    [leftEntries, showHidden, leftFilter, sortBy, sortDir, leftKindFilter]
  );
  const visibleRightEntries = useMemo(
    () => sortAndFilterSftpEntries(rightEntries, showHidden, rightFilter, sortBy, sortDir, rightKindFilter),
    [rightEntries, showHidden, rightFilter, sortBy, sortDir, rightKindFilter]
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
    loadPane,
    openRemoteEditor,
    openPreview,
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
    loadPane,
    openRemoteEditor,
    openPreview,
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
        void st.loadPane(side, source, getParentDirPath(dirPath));
      } else if (e.key === "Enter" && selected.size === 1) {
        if (target && (target.tagName === "BUTTON" || target.tagName === "A")) return;
        const onlyPath = Array.from(selected)[0];
        const entry = entriesList.find((x) => x.path === onlyPath);
        if (entry) {
          e.preventDefault();
          if (entry.isDirectory) {
            void st.loadPane(side, source, entry.path);
          } else if (source !== "local") {
            void st.openRemoteEditor(side, source, entry);
          } else {
            void st.openPreview(side, source, entry);
          }
        }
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
  }, [section, editorTarget, mkdirTarget, newFileTarget, renameTarget, deleteTarget, batchDeleteTarget, chmodTarget, previewTarget]);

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
    const kindFilter = side === "left" ? leftKindFilter : rightKindFilter;
    const setKindFilter = side === "left" ? setLeftKindFilter : setRightKindFilter;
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
              <div style={{ display: "flex", alignItems: "center", gap: 6, width: isMobile ? "100%" : "auto", flexWrap: "nowrap" }}>
                {entries.length > 0 && (
                  <div style={{ width: isMobile ? 116 : 112, flexShrink: 0 }}>
                    <Select
                      aria-label={`Тип объектов ${side}`}
                      size="sm"
                      value={kindFilter}
                      onValueChange={(v) => setKindFilter(v as SftpKindFilter)}
                      items={[
                        { value: "all", label: "Все" },
                        { value: "dirs", label: "Папки" },
                        { value: "files", label: "Файлы" },
                        { value: "links", label: "Ссылки" },
                      ]}
                    />
                  </div>
                )}
                <div style={{ width: isMobile ? undefined : 170, flex: isMobile ? 1 : undefined, minWidth: 0 }}>
                  <Input
                    aria-label={`Фильтр файлов ${side}`}
                    size="sm"
                    value={rawFilter}
                    onValueChange={setFilterTerm}
                    placeholder="Фильтр..."
                  />
                </div>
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
                            title={
                              entry.symlinkTarget
                                ? `Символическая ссылка → ${entry.symlinkTarget}`
                                : "Символическая ссылка"
                            }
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
        {!authNeeded && source && !(source === "local" && localFsCloudDisabled) && (
          (() => {
            const sum = summarizeSftpEntries(visible, selectedSet);
            return (
              <div
                style={{
                  padding: "6px 12px",
                  borderTop: "1px solid var(--tvx-border)",
                  background: "var(--tvx-elevated)",
                  fontSize: 11.5,
                  fontFamily: "var(--tvx-mono)",
                  color: "var(--tvx-muted)",
                  display: "flex",
                  justifyContent: "space-between",
                  gap: 8,
                  flexWrap: "wrap",
                }}
              >
                <span>{`Папок: ${sum.dirs} · Файлов: ${sum.files} · Размер: ${formatFileSize(sum.totalBytes)}`}</span>
                {sum.selectedCount > 0 && (
                  <span style={{ color: "var(--tvx-accent)" }}>
                    {`Выбрано: ${sum.selectedCount} (${formatFileSize(sum.selectedBytes)})`}
                  </span>
                )}
              </div>
            );
          })()
        )}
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

      <SftpActionModals
        leftPath={leftPath}
        rightPath={rightPath}
        previewTarget={previewTarget}
        setPreviewTarget={setPreviewTarget}
        setEditorTarget={setEditorTarget}
        batchDeleteTarget={batchDeleteTarget}
        setBatchDeleteTarget={setBatchDeleteTarget}
        mkdirTarget={mkdirTarget}
        setMkdirTarget={setMkdirTarget}
        mkdirName={mkdirName}
        setMkdirName={setMkdirName}
        newFileTarget={newFileTarget}
        setNewFileTarget={setNewFileTarget}
        newFileName={newFileName}
        setNewFileName={setNewFileName}
        renameTarget={renameTarget}
        setRenameTarget={setRenameTarget}
        renameName={renameName}
        setRenameName={setRenameName}
        deleteTarget={deleteTarget}
        setDeleteTarget={setDeleteTarget}
        chmodTarget={chmodTarget}
        setChmodTarget={setChmodTarget}
        octalMode={octalMode}
        setOctalMode={setOctalMode}
        loadPane={loadPane}
        reportStatus={reportStatus}
      />
    </div>
  );
}
