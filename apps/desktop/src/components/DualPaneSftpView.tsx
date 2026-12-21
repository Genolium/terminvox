import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { Button, Progress, SegmentedControl, Switch } from "glisse";
import { getThemeById, toBase64 } from "@terminvox/core";
import type { SftpEntry } from "@terminvox/transport";
import { useIsMobile } from "../hooks/useIsMobile";
import { backend, useTerminvoxStore } from "../store/useTerminvoxStore";
import { SftpActionModals } from "./sftp/SftpActionModals";
import { SftpPane } from "./sftp/SftpPane";
import {
  createClientTransferId,
  executeCloudFolderUpload,
  executeSftpEntryTransfer,
  invokeTauriCommand,
  isNativeDesktop,
} from "./sftp/sftpTransferRunner";
import {
  formatFileSize,
  getParentDirPath,
  IMAGE_EXT_RE,
  loadSftpBookmarks,
  MAX_BOOKMARKS_PER_SOURCE,
  sanitizeFileName,
  saveSftpBookmarks,
  sortAndFilterSftpEntries,
  type SftpKindFilter,
} from "./sftp/sftpUtils";

const RemoteFileEditorModal = lazy(() =>
  import("./sftp/RemoteFileEditorModal").then((m) => ({ default: m.RemoteFileEditorModal }))
);

const MAX_BROWSER_UPLOAD_BYTES = 512 * 1024 * 1024;
const MAX_IMAGE_PREVIEW_BYTES = 5 * 1024 * 1024;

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
  const upsertTransferItem = useTerminvoxStore((s) => s.upsertTransferItem);
  const activeControllersRef = useRef<Map<string, AbortController>>(new Map());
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
  const [activeSide, setActiveSide] = useState<"left" | "right">("right");
  const [selectedLeft, setSelectedLeft] = useState<Set<string>>(() => new Set());
  const [selectedRight, setSelectedRight] = useState<Set<string>>(() => new Set());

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

  const handleCancelTransfer = useCallback((transferId: string) => {
    const ctrl = activeControllersRef.current.get(transferId);
    if (ctrl) ctrl.abort();
    void backend.sftpCancelTransfer(transferId).catch(() => {});
  }, []);

  const handleTransfer = async (fromSide: "left" | "right", entry: SftpEntry): Promise<{ cancelled?: boolean }> => {
    const src = fromSide === "left" ? leftSource : rightSource;
    const dst = fromSide === "left" ? rightSource : leftSource;
    const dstDir = fromSide === "left" ? rightPath : leftPath;
    const toSide = fromSide === "left" ? "right" : "left";
    if (!src) return {};

    const transferId = createClientTransferId();
    const ctrl = new AbortController();
    activeControllersRef.current.set(transferId, ctrl);
    try {
      const outcome = await executeSftpEntryTransfer({
        backend,
        entry,
        src,
        dst,
        dstDir,
        localFsCloudDisabled,
        transferId,
        signal: ctrl.signal,
        upsertTransfer: upsertTransferItem,
      });
      reportStatus(outcome.message, false);
      if (outcome.shouldReloadTarget && dst) {
        void loadPane(toSide, dst, dstDir);
      }
      return { cancelled: outcome.cancelled };
    } catch (err) {
      reportStatus(err instanceof Error ? err.message : String(err), true);
      return {};
    } finally {
      activeControllersRef.current.delete(transferId);
    }
  };

  const handleCloudUploadFolder = async (fromSide: "left" | "right", files: FileList) => {
    const targetSide = fromSide === "left" ? "right" : "left";
    const targetSession = targetSide === "right" ? rightSource : leftSource;
    const targetDir = targetSide === "right" ? rightPath : leftPath;
    if (!targetSession || targetSession === "local") return;

    const transferId = createClientTransferId();
    const ctrl = new AbortController();
    activeControllersRef.current.set(transferId, ctrl);
    try {
      const res = await executeCloudFolderUpload({
        backend,
        sessionId: targetSession,
        remoteBaseDir: targetDir,
        files,
        transferId,
        signal: ctrl.signal,
        upsertTransfer: upsertTransferItem,
      });
      reportStatus(
        res.cancelled
          ? `Загрузка папки отменена (успело: ${res.files})`
          : `Загружена папка: ${res.files} файл(ов), ${res.dirs} папок`
      );
      void loadPane(targetSide, targetSession, targetDir);
    } catch (err) {
      reportStatus(err instanceof Error ? err.message : String(err), true);
    } finally {
      activeControllersRef.current.delete(transferId);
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
    const chosen = entriesList.filter((e) => selected.has(e.path));
    for (const item of chosen) {
      const outcome = await handleTransfer(fromSide, item);
      if (outcome.cancelled) break;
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

  const handleDragHoverChange = (side: "left" | "right", hovering: boolean) => {
    if (hovering) setDragHoverSide(side);
    else setDragHoverSide((cur) => (cur === side ? null : cur));
  };

  const handleCrossDrop = (fromSide: "left" | "right", path: string) => {
    const srcEntries = fromSide === "left" ? leftEntries : rightEntries;
    const dragged = srcEntries.find((x) => x.path === path);
    if (dragged) void handleTransfer(fromSide, dragged);
  };

  const handleCloudUpload = (fromSide: "left" | "right", files: FileList) => {
    const targetSide = fromSide === "left" ? "right" : "left";
    const targetSession = targetSide === "right" ? rightSource : leftSource;
    const targetDir = targetSide === "right" ? rightPath : leftPath;
    if (targetSession && targetSession !== "local") {
      void handleDropFiles(targetSide, targetSession, targetDir, files);
    }
  };

  const handleCopyPath = (path: string) => {
    void navigator.clipboard?.writeText(path).catch(() => {});
    reportStatus(`Путь скопирован: ${path}`);
  };

  const isPaneDisconnected = (source: string) =>
    Boolean(
      source &&
        source !== "local" &&
        !source.startsWith("host:") &&
        !sshSessions.some((s) => s.id === source)
    );

  const sharedPaneHandlers = {
    sourceOptions,
    fallbackSessionId: sshSessions[0]?.id ?? "",
    savedHostsCount: savedHosts.length,
    authNeeded,
    localFsCloudDisabled,
    isMobile,
    sortBy,
    sortDir,
    onActivate: setActiveSide,
    onDragHoverChange: handleDragHoverChange,
    onCrossDrop: handleCrossDrop,
    onDropFiles: (side: "left" | "right", src: string, dirPath: string, files: FileList) => {
      void handleDropFiles(side, src, dirPath, files);
    },
    onCloudUpload: handleCloudUpload,
    onCloudUploadFolder: (fromSide: "left" | "right", files: FileList) => {
      void handleCloudUploadFolder(fromSide, files);
    },
    onSelectSource: (side: "left" | "right", val: string) => {
      void handleSelectSource(side, val);
    },
    onResetDisconnectedSource: applyPaneSource,
    onLoadPane: (side: "left" | "right", src: string, pathVal: string) => {
      void loadPane(side, src, pathVal);
    },
    onToggleBookmark: toggleBookmark,
    onOpenInTerminal: openSftpDirInTerminal,
    onOpenMkdir: (side: "left" | "right", src: string, dirPath: string) => {
      setMkdirName("");
      setMkdirTarget({ side, source: src, dirPath });
    },
    onOpenNewFile: (side: "left" | "right", src: string, dirPath: string) => {
      setNewFileName("");
      setNewFileTarget({ side, source: src, dirPath });
    },
    onOpenRename: (side: "left" | "right", src: string, dirPath: string, entry: SftpEntry) => {
      setRenameName(entry.name);
      setRenameTarget({ side, source: src, dirPath, entry });
    },
    onOpenDelete: (side: "left" | "right", src: string, entry: SftpEntry) => {
      setDeleteTarget({ side, source: src, entry });
    },
    onOpenBatchDelete: (side: "left" | "right", src: string, entries: SftpEntry[]) => {
      setBatchDeleteTarget({ side, source: src, entries });
    },
    onOpenChmod: (side: "left" | "right", sessionId: string, entry: SftpEntry) => {
      setChmodTarget({ side, sessionId, entry });
      setOctalMode(entry.modeOctal);
    },
    onOpenEditor: (side: "left" | "right", sessionId: string, entry: SftpEntry) => {
      void openRemoteEditor(side, sessionId, entry);
    },
    onOpenPreview: (side: "left" | "right", src: string, entry: SftpEntry) => {
      void openPreview(side, src, entry);
    },
    onTransfer: (fromSide: "left" | "right", entry: SftpEntry) => {
      void handleTransfer(fromSide, entry);
    },
    onBatchTransfer: (fromSide: "left" | "right", entries: SftpEntry[], selected: Set<string>) => {
      void triggerSftpBatchTransfer(fromSide, entries, selected);
    },
    onCopyPath: handleCopyPath,
    onToggleSort: toggleSort,
    onOpenAccountSettings: () => openSettings("account"),
    onOpenNewHostModal: () => openHostModal(null),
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
            Local ↔ Remote (файлы и папки), прямой стриминг Remote ↔ Remote, отмена передач и Drag-and-Drop.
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
        {(!isMobile || mobilePane === "left") && (
          <SftpPane
            side="left"
            source={leftSource}
            oppositeSource={rightSource}
            pathVal={leftPath}
            setPathVal={setLeftPath}
            entries={leftEntries}
            visible={visibleLeftEntries}
            filterTerm={leftFilter}
            setFilterTerm={setLeftFilter}
            kindFilter={leftKindFilter}
            setKindFilter={setLeftKindFilter}
            selectedSet={selectedLeft}
            setSelectedSet={setSelectedLeft}
            bookmarks={leftSource ? (bookmarksBySource[getBookmarkKey(leftSource)] ?? []) : []}
            sessionDisconnected={isPaneDisconnected(leftSource)}
            isActive={activeSide === "left"}
            isDragHover={dragHoverSide === "left"}
            {...sharedPaneHandlers}
          />
        )}
        {(!isMobile || mobilePane === "right") && (
          <SftpPane
            side="right"
            source={rightSource}
            oppositeSource={leftSource}
            pathVal={rightPath}
            setPathVal={setRightPath}
            entries={rightEntries}
            visible={visibleRightEntries}
            filterTerm={rightFilter}
            setFilterTerm={setRightFilter}
            kindFilter={rightKindFilter}
            setKindFilter={setRightKindFilter}
            selectedSet={selectedRight}
            setSelectedSet={setSelectedRight}
            bookmarks={rightSource ? (bookmarksBySource[getBookmarkKey(rightSource)] ?? []) : []}
            sessionDisconnected={isPaneDisconnected(rightSource)}
            isActive={activeSide === "right"}
            isDragHover={dragHoverSide === "right"}
            {...sharedPaneHandlers}
          />
        )}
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
          {[...transfers]
            .filter((t) => !dismissedTransferIds.has(t.transferId))
            .sort((a, b) => Number(b.status === "running") - Number(a.status === "running"))
            .slice(0, 4)
            .map((tx) => {
            const pct =
              tx.totalBytes > 0
                ? Math.min(100, Math.round((tx.bytesSent / tx.totalBytes) * 100))
                : tx.totalFiles && tx.totalFiles > 0 && typeof tx.filesDone === "number"
                  ? Math.min(100, Math.round((tx.filesDone / tx.totalFiles) * 100))
                  : tx.status === "done"
                    ? 100
                    : 0;
            const statusColor =
              tx.status === "error"
                ? "var(--tvx-danger)"
                : tx.status === "cancelled"
                  ? "var(--tvx-warning)"
                  : tx.status === "running"
                    ? "var(--tvx-accent)"
                    : "var(--tvx-emerald)";
            const statusLabel =
              tx.status === "running"
                ? "передача"
                : tx.status === "done"
                  ? "готово"
                  : tx.status === "cancelled"
                    ? "отменено"
                    : "ошибка";
            const filesLabel =
              typeof tx.totalFiles === "number"
                ? ` · ${tx.filesDone ?? 0}/${tx.totalFiles} файл.`
                : "";
            return (
              <div key={tx.transferId} style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 12, gap: 8, flexWrap: "wrap" }}>
                  <span style={{ overflowWrap: "anywhere" }}>{tx.fileName}</span>
                  <div style={{ display: "inline-flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <span
                      style={{
                        fontFamily: "var(--tvx-mono)",
                        color: statusColor,
                      }}
                    >
                      {`${formatFileSize(tx.bytesSent)} / ${formatFileSize(tx.totalBytes)}${filesLabel} (${pct}% · ${statusLabel})`}
                    </span>
                    {tx.status === "running" ? (
                      <Button
                        size="sm"
                        destructive
                        aria-label={`Отменить передачу ${tx.fileName}`}
                        onClick={() => handleCancelTransfer(tx.transferId)}
                      >
                        Отменить
                      </Button>
                    ) : (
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
                <Progress aria-label={`Прогресс ${tx.fileName}`} value={pct} max={100} />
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
