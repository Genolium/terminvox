import { memo, useMemo, useRef, type Dispatch, type SetStateAction } from "react";
import { Button, Checkbox, Input, Select } from "glisse";
import type { SftpEntry } from "@terminvox/transport";
import {
  formatFileSize,
  getParentDirPath,
  parseBreadcrumbSegments,
  SFTP_DRAG_MIME,
  summarizeSftpEntries,
  type SftpKindFilter,
} from "./sftpUtils";

export interface SftpPaneProps {
  side: "left" | "right";
  source: string;
  oppositeSource: string;
  pathVal: string;
  setPathVal: (v: string) => void;
  entries: SftpEntry[];
  visible: SftpEntry[];
  filterTerm: string;
  setFilterTerm: (v: string) => void;
  kindFilter: SftpKindFilter;
  setKindFilter: (v: SftpKindFilter) => void;
  selectedSet: Set<string>;
  setSelectedSet: Dispatch<SetStateAction<Set<string>>>;
  sourceOptions: Array<{ value: string; label: string }>;
  bookmarks: string[];
  sessionDisconnected: boolean;
  fallbackSessionId: string;
  savedHostsCount: number;
  authNeeded: boolean;
  localFsCloudDisabled: boolean;
  isMobile: boolean;
  isActive: boolean;
  isDragHover: boolean;
  sortBy: "name" | "size" | "mode";
  sortDir: "asc" | "desc";
  onActivate: (side: "left" | "right") => void;
  onDragHoverChange: (side: "left" | "right", hovering: boolean) => void;
  onCrossDrop: (fromSide: "left" | "right", path: string) => void;
  onDropFiles: (side: "left" | "right", source: string, dirPath: string, files: FileList) => void;
  onCloudUpload: (fromSide: "left" | "right", files: FileList) => void;
  onCloudUploadFolder: (fromSide: "left" | "right", files: FileList) => void;
  onSelectSource: (side: "left" | "right", val: string) => void;
  onResetDisconnectedSource: (side: "left" | "right", nextSource: string) => void;
  onLoadPane: (side: "left" | "right", source: string, pathVal: string) => void;
  onToggleBookmark: (source: string, pathVal: string) => void;
  onOpenInTerminal: (source: string, pathVal: string) => void;
  onOpenMkdir: (side: "left" | "right", source: string, dirPath: string) => void;
  onOpenNewFile: (side: "left" | "right", source: string, dirPath: string) => void;
  onOpenRename: (side: "left" | "right", source: string, dirPath: string, entry: SftpEntry) => void;
  onOpenDelete: (side: "left" | "right", source: string, entry: SftpEntry) => void;
  onOpenBatchDelete: (side: "left" | "right", source: string, entries: SftpEntry[]) => void;
  onOpenChmod: (side: "left" | "right", sessionId: string, entry: SftpEntry) => void;
  onOpenEditor: (side: "left" | "right", sessionId: string, entry: SftpEntry) => void;
  onOpenPreview: (side: "left" | "right", source: string, entry: SftpEntry) => void;
  onTransfer: (fromSide: "left" | "right", entry: SftpEntry) => void;
  onBatchTransfer: (fromSide: "left" | "right", entries: SftpEntry[], selected: Set<string>) => void;
  onCopyPath: (path: string) => void;
  onToggleSort: (col: "name" | "size" | "mode") => void;
  onOpenAccountSettings: () => void;
  onOpenNewHostModal: () => void;
}

export const SftpPane = memo(function SftpPane({
  side,
  source,
  oppositeSource,
  pathVal,
  setPathVal,
  entries,
  visible,
  filterTerm,
  setFilterTerm,
  kindFilter,
  setKindFilter,
  selectedSet,
  setSelectedSet,
  sourceOptions,
  bookmarks,
  sessionDisconnected,
  fallbackSessionId,
  savedHostsCount,
  authNeeded,
  localFsCloudDisabled,
  isMobile,
  isActive,
  isDragHover,
  sortBy,
  sortDir,
  onActivate,
  onDragHoverChange,
  onCrossDrop,
  onDropFiles,
  onCloudUpload,
  onCloudUploadFolder,
  onSelectSource,
  onResetDisconnectedSource,
  onLoadPane,
  onToggleBookmark,
  onOpenInTerminal,
  onOpenMkdir,
  onOpenNewFile,
  onOpenRename,
  onOpenDelete,
  onOpenBatchDelete,
  onOpenChmod,
  onOpenEditor,
  onOpenPreview,
  onTransfer,
  onBatchTransfer,
  onCopyPath,
  onToggleSort,
  onOpenAccountSettings,
  onOpenNewHostModal,
}: SftpPaneProps) {
  const dragDepthRef = useRef(0);
  const uploadRef = useRef<HTMLInputElement | null>(null);
  const uploadDirRef = useRef<HTMLInputElement | null>(null);
  const isDropZone = Boolean(source && source !== "local");

  const breadcrumbs = useMemo(() => (source ? parseBreadcrumbSegments(pathVal) : []), [source, pathVal]);
  const selectedEntries = useMemo(() => entries.filter((e) => selectedSet.has(e.path)), [entries, selectedSet]);
  const allVisibleSelected = visible.length > 0 && visible.every((e) => selectedSet.has(e.path));
  const summary = useMemo(() => summarizeSftpEntries(visible, selectedSet), [visible, selectedSet]);
  const isCurrentBookmarked = bookmarks.includes(pathVal.trim());

  return (
    <div
      onMouseDown={() => onActivate(side)}
      onDragEnter={(e) => {
        const hasCrossDrag = Array.from(e.dataTransfer.types).includes(SFTP_DRAG_MIME);
        if (!isDropZone && !hasCrossDrag) return;
        e.preventDefault();
        dragDepthRef.current += 1;
        onDragHoverChange(side, true);
      }}
      onDragOver={(e) => {
        const hasCrossDrag = Array.from(e.dataTransfer.types).includes(SFTP_DRAG_MIME);
        if (!isDropZone && !hasCrossDrag) return;
        e.preventDefault();
      }}
      onDragLeave={() => {
        if (dragDepthRef.current === 0) return;
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
        if (dragDepthRef.current === 0) {
          onDragHoverChange(side, false);
        }
      }}
      onDrop={(e) => {
        dragDepthRef.current = 0;
        onDragHoverChange(side, false);
        const crossRaw = e.dataTransfer.getData(SFTP_DRAG_MIME);
        if (crossRaw) {
          e.preventDefault();
          try {
            const payload = JSON.parse(crossRaw) as { fromSide: "left" | "right"; path: string };
            if (payload.fromSide !== side) {
              onCrossDrop(payload.fromSide, payload.path);
            }
          } catch {
            // Ignore malformed D&D payload
          }
          return;
        }
        if (!isDropZone) return;
        e.preventDefault();
        if (e.dataTransfer.files.length > 0) {
          onDropFiles(side, source, pathVal, e.dataTransfer.files);
        }
      }}
      style={{
        flex: 1,
        display: "flex",
        flexDirection: "column",
        border: isDragHover
          ? "1.5px dashed var(--tvx-accent)"
          : isActive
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
              onValueChange={(v) => onSelectSource(side, v)}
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
                if (e.key === "Enter") onLoadPane(side, source, pathVal);
              }}
            />
          </div>
          <Button
            size="sm"
            onClick={() => {
              const parent = getParentDirPath(pathVal);
              onLoadPane(side, source, parent);
            }}
          >
            Вверх
          </Button>
          {source && (
            <>
              <Button
                size="sm"
                variant={isCurrentBookmarked ? "filled" : "glass"}
                title="Закладка текущей папки"
                aria-label="Закладка текущей папки"
                onClick={() => onToggleBookmark(source, pathVal)}
              >
                ★
              </Button>
              <Button size="sm" onClick={() => onLoadPane(side, source, pathVal)}>
                Обновить
              </Button>
            </>
          )}
          {source && source !== "local" && (
            <>
              <Button
                size="sm"
                title="Открыть текущую папку в терминале (cd)"
                onClick={() => onOpenInTerminal(source, pathVal)}
              >
                В терминал
              </Button>
              <Button size="sm" onClick={() => onOpenMkdir(side, source, pathVal)}>
                + Папка
              </Button>
              <Button size="sm" onClick={() => onOpenNewFile(side, source, pathVal)}>
                + Файл
              </Button>
            </>
          )}
        </div>
        {source && bookmarks.length > 0 && (
          <div className="tvx-no-scrollbar" style={{ display: "flex", alignItems: "center", gap: 6, overflowX: "auto" }}>
            <span style={{ fontSize: 11, color: "var(--tvx-muted)", flexShrink: 0 }}>Закладки:</span>
            {bookmarks.map((bm) => (
              <button
                key={bm}
                type="button"
                onClick={() => onLoadPane(side, source, bm)}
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
                    onClick={() => onLoadPane(side, source, seg.path)}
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
                  value={filterTerm}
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
              <Button size="sm" onClick={() => onBatchTransfer(side, entries, selectedSet)}>
                {side === "left" ? "Передать →" : "Скачать / →"}
              </Button>
              {source !== "local" && (
                <Button size="sm" destructive onClick={() => onOpenBatchDelete(side, source, selectedEntries)}>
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
            <Button size="sm" onClick={() => onResetDisconnectedSource(side, fallbackSessionId)}>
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
            <Button size="sm" variant="filled" onClick={onOpenAccountSettings}>
              Войти в VoxSync
            </Button>
          </div>
        ) : !source ? (
          <div style={{ padding: 28, textAlign: "center", fontSize: 13, color: "var(--tvx-muted)", display: "flex", flexDirection: "column", gap: 10, alignItems: "center" }}>
            <span>
              {savedHostsCount === 0
                ? "Нет сохранённых SSH-серверов для просмотра по SFTP."
                : "Выберите сохранённый сервер или активную SSH-сессию в списке выше."}
            </span>
            {savedHostsCount === 0 && (
              <Button size="sm" variant="filled" onClick={onOpenNewHostModal}>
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
                if (files && files.length > 0) {
                  onCloudUpload(side, files);
                }
                e.target.value = "";
              }}
            />
            <input
              ref={uploadDirRef}
              type="file"
              multiple
              aria-label="Выбрать папку для загрузки по SFTP"
              className="tvx-sr-only"
              {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
              onChange={(e) => {
                const files = e.target.files;
                if (files && files.length > 0) {
                  onCloudUploadFolder(side, files);
                }
                e.target.value = "";
              }}
            />
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "center" }}>
              <Button
                size="sm"
                variant="filled"
                disabled={!(oppositeSource && oppositeSource !== "local")}
                onClick={() => uploadRef.current?.click()}
              >
                Выбрать файлы и загрузить на сервер
              </Button>
              <Button
                size="sm"
                disabled={!(oppositeSource && oppositeSource !== "local")}
                onClick={() => uploadDirRef.current?.click()}
              >
                Загрузить папку
              </Button>
            </div>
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
                    onClick={() => onToggleSort("name")}
                    style={{ border: "none", background: "transparent", color: "inherit", font: "inherit", cursor: "pointer" }}
                  >
                    Имя {sortBy === "name" ? (sortDir === "asc" ? "↑" : "↓") : ""}
                  </button>
                </th>
                <th style={{ padding: "8px 6px", fontWeight: 500, textAlign: "right" }}>
                  <button
                    type="button"
                    onClick={() => onToggleSort("size")}
                    style={{ border: "none", background: "transparent", color: "inherit", font: "inherit", cursor: "pointer" }}
                  >
                    Размер {sortBy === "size" ? (sortDir === "asc" ? "↑" : "↓") : ""}
                  </button>
                </th>
                {!isMobile && (
                  <th style={{ padding: "8px 6px", fontWeight: 500, textAlign: "right" }}>
                    <button
                      type="button"
                      onClick={() => onToggleSort("mode")}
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
                const canTransferEntry = entry.isDirectory
                  ? Boolean(oppositeSource && !(oppositeSource === "local" && localFsCloudDisabled))
                  : source === "local"
                    ? Boolean(oppositeSource && oppositeSource !== "local")
                    : true;
                return (
                  <tr
                    key={entry.path}
                    className="tvx-row-hover"
                    draggable={canTransferEntry}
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
                            onLoadPane(side, source, entry.path);
                          } else if (source !== "local") {
                            onOpenEditor(side, source, entry);
                          } else {
                            onOpenPreview(side, source, entry);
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
                            onClick={() => onOpenChmod(side, source, entry)}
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
                          onClick={() => onOpenPreview(side, source, entry)}
                        >
                          Инфо
                        </Button>
                        <Button
                          size="sm"
                          title="Скопировать путь"
                          onClick={() => onCopyPath(entry.path)}
                        >
                          Путь
                        </Button>
                        {source !== "local" && (
                          <Button
                            size="sm"
                            title={`Переименовать ${entry.name}`}
                            onClick={() => onOpenRename(side, source, pathVal, entry)}
                          >
                            Переим.
                          </Button>
                        )}
                        {canTransferEntry && (
                          <Button
                            size="sm"
                            title={entry.isDirectory ? "Передать папку рекурсивно" : undefined}
                            aria-label={side === "left" ? `Отправить ${entry.name} в правую панель` : `Скачать или передать ${entry.name}`}
                            onClick={() => onTransfer(side, entry)}
                          >
                            {side === "left" ? "→" : "←"}
                          </Button>
                        )}
                        {source !== "local" && (
                          <Button
                            size="sm"
                            destructive
                            aria-label={`Удалить ${entry.name}`}
                            onClick={() => onOpenDelete(side, source, entry)}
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
          <span>{`Папок: ${summary.dirs} · Файлов: ${summary.files} · Размер: ${formatFileSize(summary.totalBytes)}`}</span>
          {summary.selectedCount > 0 && (
            <span style={{ color: "var(--tvx-accent)" }}>
              {`Выбрано: ${summary.selectedCount} (${formatFileSize(summary.selectedBytes)})`}
            </span>
          )}
        </div>
      )}
    </div>
  );
});
