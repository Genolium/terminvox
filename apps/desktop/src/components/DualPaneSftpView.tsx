import { useEffect, useRef, useState } from "react";
import { EditorState } from "@codemirror/state";
import { EditorView, basicSetup } from "codemirror";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { yaml } from "@codemirror/lang-yaml";
import { oneDark } from "@codemirror/theme-one-dark";
import { Button, Input, Modal, Progress, SegmentedControl, Select, Switch } from "glisse";
import { getThemeById, toBase64 } from "@terminvox/core";
import type { SftpEntry } from "@terminvox/transport";
import { useIsMobile } from "../hooks/useIsMobile";
import { backend, useTerminvoxStore } from "../store/useTerminvoxStore";

export function DualPaneSftpView() {
  const isMobile = useIsMobile();
  const snapshot = useTerminvoxStore((s) => s.snapshot);
  const sessions = useTerminvoxStore((s) => s.sessions);
  const transfers = useTerminvoxStore((s) => s.transfers);
  const openHostSession = useTerminvoxStore((s) => s.openHostSession);
  const openHostModal = useTerminvoxStore((s) => s.openHostModal);
  const sftpInitialHostId = useTerminvoxStore((s) => s.sftpInitialHostId);
  const sftpTarget = useTerminvoxStore((s) => s.sftpTarget);
  const appTheme = getThemeById(snapshot.defaultThemeId, snapshot.customThemes);
  const skipAutoLoadRef = useRef<{ left?: boolean; right?: boolean }>({});
  const loadSeqRef = useRef<{ left: number; right: number }>({ left: 0, right: 0 });

  const sshSessions = Object.values(sessions).filter((s) => s.kind === "ssh" && s.status === "connected");
  const savedHosts = snapshot.hosts.filter((h) => !h.deleted && h.protocol === "ssh");

  const [leftSource, setLeftSource] = useState<string>("local");
  const [rightSource, setRightSource] = useState<string>(sshSessions[0]?.id || "");
  const [leftPath, setLeftPath] = useState<string>("");
  const [rightPath, setRightPath] = useState<string>(".");
  const [leftEntries, setLeftEntries] = useState<SftpEntry[]>([]);
  const [rightEntries, setRightEntries] = useState<SftpEntry[]>([]);
  const [showHidden, setShowHidden] = useState(true);
  const [mobilePane, setMobilePane] = useState<"left" | "right">(() => (sshSessions.length > 0 ? "right" : "left"));
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [dragHoverSide, setDragHoverSide] = useState<"left" | "right" | null>(null);

  // CodeMirror editor modal state
  const [editorTarget, setEditorTarget] = useState<{ sessionId: string; path: string; content: string } | null>(null);
  const [useSudoSave, setUseSudoSave] = useState(false);
  const [showDiffPreview, setShowDiffPreview] = useState(false);
  const [diffText, setDiffText] = useState("");
  const editorHostRef = useRef<HTMLDivElement | null>(null);
  const editorViewRef = useRef<EditorView | null>(null);

  // chmod modal state
  const [chmodTarget, setChmodTarget] = useState<{ sessionId: string; entry: SftpEntry } | null>(null);
  const [octalMode, setOctalMode] = useState("0644");

  const handleSelectSource = async (side: "left" | "right", val: string) => {
    if (val.startsWith("host:")) {
      const hostId = val.slice(5);
      const existingSess = sshSessions.find((s) => s.hostId === hostId);
      if (existingSess) {
        if (side === "left") setLeftSource(existingSess.id);
        else setRightSource(existingSess.id);
        return;
      }
      const host = savedHosts.find((h) => h.id === hostId);
      if (!host) return;
      setStatusMessage(`Подключение SFTP к ${host.label}...`);
      const sid = await openHostSession(host, { switchToShell: false });
      const created = useTerminvoxStore.getState().sessions[sid];
      if (created?.status === "connected") {
        if (side === "left") setLeftSource(sid);
        else setRightSource(sid);
        setStatusMessage(`SFTP подключён к ${host.label}`);
      } else {
        setStatusMessage(`Не удалось автоматически подключить ${host.label} — проверьте учётные данные или откройте вкладку терминала.`);
      }
      return;
    }
    if (side === "left") setLeftSource(val);
    else setRightSource(val);
  };

  useEffect(() => {
    if (sftpInitialHostId) {
      void handleSelectSource("right", `host:${sftpInitialHostId}`);
      return;
    }
    if (!rightSource && sshSessions[0]) {
      setRightSource(sshSessions[0].id);
    }
  }, [sftpInitialHostId]);

  const loadPane = async (side: "left" | "right", source: string, pathVal: string) => {
    if (!source || source.startsWith("host:")) return;
    const seq = (loadSeqRef.current[side] += 1);
    try {
      const res =
        source === "local"
          ? await backend.localFsList(pathVal || undefined)
          : await backend.sftpList(source, pathVal || ".");
      if (seq !== loadSeqRef.current[side]) return;
      if (side === "left") {
        setLeftPath(res.path);
        setLeftEntries(res.entries);
      } else {
        setRightPath(res.path);
        setRightEntries(res.entries);
      }
    } catch (err) {
      if (seq !== loadSeqRef.current[side]) return;
      setStatusMessage(err instanceof Error ? err.message : String(err));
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

  // Mount CodeMirror 6 editor when editorTarget opens
  useEffect(() => {
    if (!editorTarget || !editorHostRef.current) return;
    const ext = editorTarget.path.endsWith(".json")
      ? [json()]
      : editorTarget.path.endsWith(".yml") || editorTarget.path.endsWith(".yaml")
        ? [yaml()]
        : [javascript()];

    const state = EditorState.create({
      doc: editorTarget.content,
      extensions: appTheme.isDark ? [basicSetup, oneDark, ...ext] : [basicSetup, ...ext],
    });
    const view = new EditorView({ state, parent: editorHostRef.current });
    editorViewRef.current = view;
    setShowDiffPreview(false);

    return () => {
      view.destroy();
      editorViewRef.current = null;
    };
  }, [editorTarget]);

  const openRemoteEditor = async (sessionId: string, entry: SftpEntry) => {
    if (entry.isDirectory) return;
    const file = await backend.sftpReadFile(sessionId, entry.path);
    setEditorTarget({ sessionId, path: file.path, content: file.content });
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
    const nextText = editorViewRef.current.state.doc.toString();
    await backend.sftpWriteFile(editorTarget.sessionId, editorTarget.path, nextText, useSudoSave);
    setStatusMessage(`Файл сохранён по SFTP: ${editorTarget.path}`);
    setEditorTarget(null);
    if (rightSource === editorTarget.sessionId) void loadPane("right", rightSource, rightPath);
    if (leftSource === editorTarget.sessionId) void loadPane("left", leftSource, leftPath);
  };

  const handleDropFiles = async (side: "left" | "right", source: string, dirPath: string, files: FileList) => {
    setDragHoverSide(null);
    if (!source || source === "local" || files.length === 0) return;
    for (const file of Array.from(files)) {
      const buf = new Uint8Array(await file.arrayBuffer());
      const b64 = toBase64(buf);
      const target = dirPath.endsWith("/") ? `${dirPath}${file.name}` : `${dirPath}/${file.name}`;
      await backend.sftpWriteFile(source, target, b64, false, "base64");
    }
    setStatusMessage(`Загружено файлов (Drag & Drop): ${files.length}`);
    void loadPane(side, source, dirPath);
  };

  const handleTransfer = async (fromSide: "left" | "right", entry: SftpEntry) => {
    if (entry.isDirectory) return;
    const src = fromSide === "left" ? leftSource : rightSource;
    const dst = fromSide === "left" ? rightSource : leftSource;
    const dstDir = fromSide === "left" ? rightPath : leftPath;
    if (!src || !dst) return;

    if (src === "local" && dst !== "local") {
      const targetPath = dstDir.endsWith("/") ? `${dstDir}${entry.name}` : `${dstDir}/${entry.name}`;
      await backend.sftpUploadLocal(dst, entry.path, targetPath);
      void loadPane(fromSide === "left" ? "right" : "left", dst, dstDir);
    } else if (src !== "local" && dst === "local") {
      const sep = dstDir.includes("\\") ? "\\" : "/";
      const targetPath = dstDir.endsWith(sep) ? `${dstDir}${entry.name}` : `${dstDir}${sep}${entry.name}`;
      await backend.sftpDownloadLocal(src, entry.path, targetPath);
      void loadPane(fromSide === "left" ? "right" : "left", dst, dstDir);
    } else if (src !== "local" && dst !== "local") {
      const targetPath = dstDir.endsWith("/") ? `${dstDir}${entry.name}` : `${dstDir}/${entry.name}`;
      await backend.sftpTransferRemoteToRemote(src, entry.path, dst, targetPath);
      void loadPane(fromSide === "left" ? "right" : "left", dst, dstDir);
    }
  };

  const sourceOptions = [
    { value: "", label: "Выберите сервер..." },
    { value: "local", label: "Локальный компьютер" },
    ...sshSessions.map((s) => ({ value: s.id, label: `Открытая сессия: ${s.title}` })),
    ...savedHosts
      .filter((h) => !sshSessions.some((s) => s.hostId === h.id))
      .map((h) => ({ value: `host:${h.id}`, label: `Подключить: ${h.label} (${h.address})` })),
  ];

  const renderPane = (
    side: "left" | "right",
    source: string,
    pathVal: string,
    setPathVal: (v: string) => void,
    entries: SftpEntry[]
  ) => {
    const visible = showHidden ? entries : entries.filter((e) => !e.name.startsWith("."));
    const isDropZone = source && source !== "local";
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
            gap: 8,
            alignItems: "center",
            flexWrap: "wrap",
          }}
        >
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
              const sep = pathVal.includes("\\") ? "\\" : "/";
              const parts = pathVal.split(sep).filter(Boolean);
              parts.pop();
              const parent = pathVal.startsWith("/") ? "/" + parts.join("/") : parts.join("\\") || "C:\\";
              void loadPane(side, source, parent);
            }}
          >
            Вверх
          </Button>
          {source && source !== "local" && (
            <Button
              size="sm"
              onClick={async () => {
                const name = window.prompt("Имя новой папки:");
                if (name) {
                  const next = pathVal.endsWith("/") ? `${pathVal}${name}` : `${pathVal}/${name}`;
                  await backend.sftpMkdir(source, next);
                  void loadPane(side, source, pathVal);
                }
              }}
            >
              + Папка
            </Button>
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
          ) : (
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5 }}>
              <thead>
                <tr style={{ color: "var(--tvx-muted)", textAlign: "left", borderBottom: "1px solid var(--tvx-border)" }}>
                  <th style={{ padding: "8px 6px", fontWeight: 500 }}>Имя</th>
                  <th style={{ padding: "8px 6px", fontWeight: 500, textAlign: "right" }}>Размер</th>
                  {!isMobile && <th style={{ padding: "8px 6px", fontWeight: 500, textAlign: "right" }}>Права</th>}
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
                      {entry.isDirectory ? "DIR" : `${entry.size} Б`}
                    </td>
                    {!isMobile && (
                      <td style={{ padding: "7px 6px", textAlign: "right", fontFamily: "var(--tvx-mono)", color: "var(--tvx-emerald)" }}>
                        {source !== "local" ? (
                          <button
                            type="button"
                            onClick={() => {
                              setChmodTarget({ sessionId: source, entry });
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
                        {!entry.isDirectory && rightSource && (
                          <Button size="sm" onClick={() => void handleTransfer(side, entry)}>
                            {side === "left" ? "→" : "←"}
                          </Button>
                        )}
                        {source !== "local" && (
                          <Button
                            size="sm"
                            destructive
                            onClick={async () => {
                              await backend.sftpDelete(source, entry.path, entry.isDirectory);
                              void loadPane(side, source, pathVal);
                            }}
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
          {statusMessage && <span style={{ fontSize: 12.5, color: "var(--tvx-emerald)" }}>{statusMessage}</span>}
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
          {transfers.slice(0, 2).map((tx) => (
            <div key={tx.transferId} style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12 }}>
                <span>{tx.fileName}</span>
                <span style={{ fontFamily: "var(--tvx-mono)", color: "var(--tvx-emerald)" }}>
                  {tx.bytesSent} / {tx.totalBytes} Б ({tx.status})
                </span>
              </div>
              <Progress aria-label={`Прогресс ${tx.fileName}`} value={tx.bytesSent} max={Math.max(tx.totalBytes, 1)} />
            </div>
          ))}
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
          ref={editorHostRef}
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
              onClick={async () => {
                if (!chmodTarget) return;
                await backend.sftpChmod(chmodTarget.sessionId, chmodTarget.entry.path, octalMode);
                setChmodTarget(null);
                if (rightSource) void loadPane("right", rightSource, rightPath);
              }}
            >
              Применить {octalMode}
            </Button>
          </div>
        }
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <label htmlFor="chmod-octal" style={{ fontSize: 12.5, color: "var(--tvx-muted)" }}>
            Восьмеричный режим (например, 0644, 0755, 0600)
          </label>
          <Input id="chmod-octal" value={octalMode} onValueChange={setOctalMode} />
        </div>
      </Modal>
    </div>
  );
}
