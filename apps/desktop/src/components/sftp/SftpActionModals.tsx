import { Button, Checkbox, Dialog, Input, Modal } from "glisse";
import type { SftpEntry } from "@terminvox/transport";
import { backend } from "../../store/useTerminvoxStore";
import {
  formatFileSize,
  getParentDirPath,
  normalizeOctalThreeDigits,
  OCTAL_MODE_RE,
  sanitizeFileName,
  toggleOctalBit,
} from "./sftpUtils";

export interface SftpPreviewTarget {
  side: "left" | "right";
  source: string;
  entry: SftpEntry;
  imageDataUrl?: string;
}

export interface SftpBatchDeleteTarget {
  side: "left" | "right";
  source: string;
  entries: SftpEntry[];
}

export interface SftpDirActionTarget {
  side: "left" | "right";
  source: string;
  dirPath: string;
}

export interface SftpRenameTarget {
  side: "left" | "right";
  source: string;
  dirPath: string;
  entry: SftpEntry;
}

export interface SftpDeleteTarget {
  side: "left" | "right";
  source: string;
  entry: SftpEntry;
}

export interface SftpChmodTarget {
  side: "left" | "right";
  sessionId: string;
  entry: SftpEntry;
}

export interface SftpActionModalsProps {
  leftPath: string;
  rightPath: string;
  previewTarget: SftpPreviewTarget | null;
  setPreviewTarget: (t: SftpPreviewTarget | null) => void;
  setEditorTarget: (t: { sessionId: string; path: string; content: string } | null) => void;
  batchDeleteTarget: SftpBatchDeleteTarget | null;
  setBatchDeleteTarget: (t: SftpBatchDeleteTarget | null) => void;
  mkdirTarget: SftpDirActionTarget | null;
  setMkdirTarget: (t: SftpDirActionTarget | null) => void;
  mkdirName: string;
  setMkdirName: (v: string) => void;
  newFileTarget: SftpDirActionTarget | null;
  setNewFileTarget: (t: SftpDirActionTarget | null) => void;
  newFileName: string;
  setNewFileName: (v: string) => void;
  renameTarget: SftpRenameTarget | null;
  setRenameTarget: (t: SftpRenameTarget | null) => void;
  renameName: string;
  setRenameName: (v: string) => void;
  deleteTarget: SftpDeleteTarget | null;
  setDeleteTarget: (t: SftpDeleteTarget | null) => void;
  chmodTarget: SftpChmodTarget | null;
  setChmodTarget: (t: SftpChmodTarget | null) => void;
  octalMode: string;
  setOctalMode: (v: string | ((prev: string) => string)) => void;
  loadPane: (side: "left" | "right", source: string, pathVal: string) => Promise<void>;
  reportStatus: (msg: string, isError?: boolean) => void;
}

export function SftpActionModals({
  leftPath,
  rightPath,
  previewTarget,
  setPreviewTarget,
  setEditorTarget,
  batchDeleteTarget,
  setBatchDeleteTarget,
  mkdirTarget,
  setMkdirTarget,
  mkdirName,
  setMkdirName,
  newFileTarget,
  setNewFileTarget,
  newFileName,
  setNewFileName,
  renameTarget,
  setRenameTarget,
  renameName,
  setRenameName,
  deleteTarget,
  setDeleteTarget,
  chmodTarget,
  setChmodTarget,
  octalMode,
  setOctalMode,
  loadPane,
  reportStatus,
}: SftpActionModalsProps) {
  const submitMkdir = async () => {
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
  };

  const submitNewFile = () => {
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
  };

  const submitRename = async () => {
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
  };

  return (
    <>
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
              <span>
                {previewTarget.entry.isSymlink
                  ? previewTarget.entry.isDirectory
                    ? "Симлинк на директорию"
                    : "Символическая ссылка"
                  : previewTarget.entry.isDirectory
                    ? "Директория"
                    : "Файл"}
              </span>
              {previewTarget.entry.isSymlink && previewTarget.entry.symlinkTarget && (
                <>
                  <span style={{ color: "var(--tvx-muted)" }}>Цель ссылки:</span>
                  <span style={{ fontFamily: "var(--tvx-mono)", color: "var(--tvx-warning)", wordBreak: "break-all" }}>
                    {previewTarget.entry.symlinkTarget}
                  </span>
                </>
              )}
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
            <Button variant="filled" onClick={() => void submitMkdir()}>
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
            onKeyDown={(e) => {
              if (e.key === "Enter") void submitMkdir();
            }}
          />
        </div>
      </Modal>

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
            <Button variant="filled" onClick={submitNewFile}>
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
              if (e.key === "Enter") submitNewFile();
            }}
          />
        </div>
      </Modal>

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
            <Button variant="filled" onClick={() => void submitRename()}>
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
            onKeyDown={(e) => {
              if (e.key === "Enter") void submitRename();
            }}
          />
        </div>
      </Modal>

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
                  const entryName = chmodTarget.entry.name;
                  setChmodTarget(null);
                  reportStatus(`Права обновлены (${cleanMode}): ${entryName}`);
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
    </>
  );
}
