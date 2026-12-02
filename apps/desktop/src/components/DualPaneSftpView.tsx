import { useEffect, useRef, useState } from "react";
import { EditorState } from "@codemirror/state";
import { EditorView, basicSetup } from "codemirror";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { yaml } from "@codemirror/lang-yaml";
import { oneDark } from "@codemirror/theme-one-dark";
import { Button, Input, Modal, Progress, Select, Switch } from "glisse";
import type { SftpEntry } from "@terminvox/transport";
import { backend, useTerminvoxStore } from "../store/useTerminvoxStore";

export function DualPaneSftpView() {
  const sessions = useTerminvoxStore((s) => s.sessions);
  const transfers = useTerminvoxStore((s) => s.transfers);
  const sshSessions = Object.values(sessions).filter((s) => s.kind === "ssh" && s.status === "connected");

  const [leftSource, setLeftSource] = useState<string>("local");
  const [rightSource, setRightSource] = useState<string>(sshSessions[0]?.id || "");
  const [leftPath, setLeftPath] = useState<string>("");
  const [rightPath, setRightPath] = useState<string>(".");
  const [leftEntries, setLeftEntries] = useState<SftpEntry[]>([]);
  const [rightEntries, setRightEntries] = useState<SftpEntry[]>([]);
  const [showHidden, setShowHidden] = useState(true);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  // CodeMirror editor modal state
  const [editorTarget, setEditorTarget] = useState<{ sessionId: string; path: string; content: string } | null>(null);
  const [useSudoSave, setUseSudoSave] = useState(false);
  const editorHostRef = useRef<HTMLDivElement | null>(null);
  const editorViewRef = useRef<EditorView | null>(null);

  // chmod modal state
  const [chmodTarget, setChmodTarget] = useState<{ sessionId: string; entry: SftpEntry } | null>(null);
  const [octalMode, setOctalMode] = useState("0644");

  useEffect(() => {
    if (!rightSource && sshSessions[0]) {
      setRightSource(sshSessions[0].id);
    }
  }, [sshSessions, rightSource]);

  const loadPane = async (side: "left" | "right", source: string, pathVal: string) => {
    if (!source) return;
    try {
      const res =
        source === "local"
          ? await backend.localFsList(pathVal || undefined)
          : await backend.sftpList(source, pathVal || ".");
      if (side === "left") {
        setLeftPath(res.path);
        setLeftEntries(res.entries);
      } else {
        setRightPath(res.path);
        setRightEntries(res.entries);
      }
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : String(err));
    }
  };

  useEffect(() => {
    void loadPane("left", leftSource, leftPath);
  }, [leftSource]);

  useEffect(() => {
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
      extensions: [basicSetup, oneDark, ...ext],
    });
    const view = new EditorView({ state, parent: editorHostRef.current });
    editorViewRef.current = view;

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

  const handleSaveEditor = async () => {
    if (!editorTarget || !editorViewRef.current) return;
    const nextText = editorViewRef.current.state.doc.toString();
    await backend.sftpWriteFile(editorTarget.sessionId, editorTarget.path, nextText, useSudoSave);
    setStatusMessage(`Файл сохранён по SFTP: ${editorTarget.path}`);
    setEditorTarget(null);
    if (rightSource === editorTarget.sessionId) void loadPane("right", rightSource, rightPath);
    if (leftSource === editorTarget.sessionId) void loadPane("left", leftSource, leftPath);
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
    { value: "local", label: "Локальный компьютер" },
    ...sshSessions.map((s) => ({ value: s.id, label: `Remote: ${s.title}` })),
  ];

  const renderPane = (
    side: "left" | "right",
    source: string,
    setSource: (v: string) => void,
    pathVal: string,
    setPathVal: (v: string) => void,
    entries: SftpEntry[]
  ) => {
    const visible = showHidden ? entries : entries.filter((e) => !e.name.startsWith("."));
    return (
      <div
        style={{
          flex: 1,
          display: "flex",
          flexDirection: "column",
          border: "1px solid var(--tvx-border)",
          borderRadius: 14,
          background: "var(--tvx-surface)",
          overflow: "hidden",
          minWidth: 0,
        }}
      >
        <div
          style={{
            padding: "10px 14px",
            borderBottom: "1px solid var(--tvx-border)",
            display: "flex",
            gap: 8,
            alignItems: "center",
          }}
        >
          <Select aria-label={`Источник ${side}`} size="sm" value={source} onValueChange={setSource} items={sourceOptions} />
          <div style={{ flex: 1 }}>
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
            <div style={{ padding: 24, fontSize: 13, color: "#9CA3AF" }}>
              Откройте хотя бы одну SSH-сессию, чтобы просматривать удалённые файлы по SFTP.
            </div>
          ) : (
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5 }}>
              <thead>
                <tr style={{ color: "#9CA3AF", textAlign: "left", borderBottom: "1px solid var(--tvx-border)" }}>
                  <th style={{ padding: "8px 6px", fontWeight: 500 }}>Имя</th>
                  <th style={{ padding: "8px 6px", fontWeight: 500, textAlign: "right" }}>Размер</th>
                  <th style={{ padding: "8px 6px", fontWeight: 500, textAlign: "right" }}>Права</th>
                  <th style={{ padding: "8px 6px", fontWeight: 500, textAlign: "right" }}>Действия</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((entry) => (
                  <tr key={entry.path} style={{ borderBottom: "1px solid rgba(255,255,255,0.04)" }}>
                    <td style={{ padding: "7px 6px" }}>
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
                          color: entry.isDirectory ? "#38BDF8" : "#F4F4F5",
                          fontWeight: entry.isDirectory ? 600 : 400,
                          cursor: "pointer",
                          textAlign: "left",
                        }}
                      >
                        {entry.isDirectory ? `${entry.name}/` : entry.name}
                      </button>
                    </td>
                    <td style={{ padding: "7px 6px", textAlign: "right", fontFamily: "var(--tvx-mono)", color: "#9CA3AF" }}>
                      {entry.isDirectory ? "DIR" : `${entry.size} Б`}
                    </td>
                    <td style={{ padding: "7px 6px", textAlign: "right", fontFamily: "var(--tvx-mono)", color: "#34D399" }}>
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
                            color: "#34D399",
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
      style={{
        height: "100%",
        padding: "70px 18px 18px",
        display: "flex",
        flexDirection: "column",
        gap: 12,
      }}
    >
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <div>
          <h2 style={{ fontSize: 16, fontWeight: 600 }}>VoxTransfer · Двухпанельный SFTP</h2>
          <p style={{ fontSize: 12.5, color: "#9CA3AF" }}>
            Поддерживает Local ↔ Remote и прямой стриминг Remote A ↔ Remote B без промежуточной записи на диск.
          </p>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          {statusMessage && <span style={{ fontSize: 12.5, color: "#34D399" }}>{statusMessage}</span>}
          <span style={{ fontSize: 12.5, color: "#9CA3AF" }}>Скрытые файлы</span>
          <Switch aria-label="Показывать скрытые файлы" checked={showHidden} onCheckedChange={setShowHidden} />
        </div>
      </div>

      <div style={{ flex: 1, display: "flex", gap: 12, minHeight: 0 }}>
        {renderPane("left", leftSource, setLeftSource, leftPath, setLeftPath, leftEntries)}
        {renderPane("right", rightSource, setRightSource, rightPath, setRightPath, rightEntries)}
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
                <span style={{ fontFamily: "var(--tvx-mono)", color: "#34D399" }}>
                  {tx.bytesSent} / {tx.totalBytes} Б ({tx.status})
                </span>
              </div>
              <Progress aria-label={`Прогресс ${tx.fileName}`} value={tx.bytesSent} max={Math.max(tx.totalBytes, 1)} />
            </div>
          ))}
        </div>
      )}

      {/* CodeMirror 6 Remote File Editor Modal */}
      <Modal
        open={Boolean(editorTarget)}
        onOpenChange={(open) => {
          if (!open) setEditorTarget(null);
        }}
        title={editorTarget ? `Редактор: ${editorTarget.path}` : "Редактор"}
        footer={
          <div style={{ display: "flex", justifyContent: "space-between", width: "100%", alignItems: "center" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <span style={{ fontSize: 12.5 }}>Сохранить через sudo</span>
              <Switch aria-label="Сохранить через sudo" checked={useSudoSave} onCheckedChange={setUseSudoSave} />
            </div>
            <div style={{ display: "flex", gap: 8 }}>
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
            height: 400,
            borderRadius: 10,
            overflow: "hidden",
            border: "1px solid var(--tvx-border)",
          }}
        />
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
          <label htmlFor="chmod-octal" style={{ fontSize: 12.5, color: "#9CA3AF" }}>
            Восьмеричный режим (например, 0644, 0755, 0600)
          </label>
          <Input id="chmod-octal" value={octalMode} onValueChange={setOctalMode} />
        </div>
      </Modal>
    </div>
  );
}
