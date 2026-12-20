import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Button, Checkbox, Dialog, Glass, Input, Modal, Progress, Select } from "glisse";
import { X } from "lucide-react";
import {
  extractSnippetParams,
  renderSnippet,
  type HostConfig,
  type SnippetRecord,
  type SshKeyRecord,
} from "@terminvox/core";
import type { VoxPulseMetrics } from "@terminvox/transport";
import { useTerminvoxStore, type LiveSession } from "../../store/useTerminvoxStore";
import type { AiSuggestionResult, SearchMatchState } from "./xtermHelpers";

export function TerminalSearchBar({
  searchBoxRef,
  searchTerm,
  caseSensitive,
  useRegex,
  matchState,
  onChangeTerm,
  onToggleCaseSensitive,
  onToggleRegex,
  onFindPrev,
  onFindNext,
  onClose,
}: {
  searchBoxRef: RefObject<HTMLDivElement | null>;
  searchTerm: string;
  caseSensitive: boolean;
  useRegex: boolean;
  matchState: SearchMatchState | null;
  onChangeTerm: (val: string) => void;
  onToggleCaseSensitive: () => void;
  onToggleRegex: () => void;
  onFindPrev: () => void;
  onFindNext: () => void;
  onClose: () => void;
}) {
  const counterLabel =
    !searchTerm.trim()
      ? ""
      : matchState && matchState.resultCount > 0
        ? matchState.resultIndex >= 0
          ? `${matchState.resultIndex + 1} / ${matchState.resultCount}`
          : `${matchState.resultCount} совп.`
        : "0 / 0";

  return (
    <div
      ref={searchBoxRef}
      role="search"
      aria-label="Поиск в терминале"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          onClose();
        } else if (e.key === "Enter" && searchTerm) {
          e.preventDefault();
          if (e.shiftKey) onFindPrev();
          else onFindNext();
        }
      }}
      style={{
        padding: "6px 14px",
        background: "var(--tvx-surface)",
        borderBottom: "1px solid var(--tvx-border)",
        display: "flex",
        gap: 6,
        alignItems: "center",
        flexWrap: "wrap",
      }}
    >
      <div style={{ flex: "1 1 200px", minWidth: 160 }}>
        <Input
          aria-label="Поиск в терминале"
          size="sm"
          value={searchTerm}
          onValueChange={onChangeTerm}
          placeholder="Поиск по выводу (Enter / Shift+Enter / Esc)..."
        />
      </div>
      {counterLabel && (
        <span
          aria-live="polite"
          style={{
            fontFamily: "var(--tvx-mono)",
            fontSize: 11.5,
            color: matchState && matchState.resultCount > 0 ? "var(--tvx-text-secondary)" : "var(--tvx-danger)",
            padding: "0 4px",
            whiteSpace: "nowrap",
          }}
        >
          {counterLabel}
        </span>
      )}
      <Button
        size="sm"
        variant={caseSensitive ? "filled" : "glass"}
        aria-pressed={caseSensitive}
        aria-label="Учитывать регистр"
        title="Учитывать регистр"
        onClick={onToggleCaseSensitive}
      >
        Aa
      </Button>
      <Button
        size="sm"
        variant={useRegex ? "filled" : "glass"}
        aria-pressed={useRegex}
        aria-label="Регулярное выражение"
        title="Регулярное выражение"
        onClick={onToggleRegex}
      >
        .*
      </Button>
      <Button size="sm" onClick={onFindPrev}>
        Назад
      </Button>
      <Button size="sm" onClick={onFindNext}>
        Далее
      </Button>
      <Button size="sm" aria-label="Закрыть поиск" onClick={onClose}>
        Закрыть
      </Button>
    </div>
  );
}

export function VoxAiDrawer({
  aiPrompt,
  aiBusy,
  aiError,
  aiResult,
  osHint,
  onChangePrompt,
  onSubmitPrompt,
  onExplainError,
  onInsertCommand,
  onClose,
}: {
  aiPrompt: string;
  aiBusy: boolean;
  aiError: string | null;
  aiResult: AiSuggestionResult | null;
  osHint?: string;
  onChangePrompt: (val: string) => void;
  onSubmitPrompt: () => void;
  onExplainError: () => void;
  onInsertCommand: (cmd: string) => void;
  onClose: () => void;
}) {
  const [copied, setCopied] = useState(false);

  const riskColor =
    aiResult?.risk === "destructive"
      ? "var(--tvx-danger)"
      : aiResult?.risk === "modifies"
        ? "var(--tvx-warning)"
        : "var(--tvx-emerald)";

  const riskLabel =
    aiResult?.risk === "destructive"
      ? "ОПАСНАЯ"
      : aiResult?.risk === "modifies"
        ? "ИЗМЕНЯЕТ СИСТЕМУ"
        : "БЕЗОПАСНАЯ";

  return (
    <div style={{ position: "absolute", bottom: 18, left: 18, right: 18, zIndex: 25 }}>
      <Glass variant="regular" style={{ borderRadius: 16, padding: 14, display: "flex", flexDirection: "column", gap: 10 }}>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <div style={{ flex: "1 1 220px", minWidth: 180 }}>
            <Input
              aria-label="Запрос к VoxAI"
              size="sm"
              autoFocus
              value={aiPrompt}
              onValueChange={onChangePrompt}
              placeholder={`Опишите задачу (${osHint || "Linux/POSIX"})...`}
              onKeyDown={(e) => {
                if (e.key === "Enter") onSubmitPrompt();
                if (e.key === "Escape") onClose();
              }}
            />
          </div>
          <Button size="sm" variant="filled" loading={aiBusy} onClick={onSubmitPrompt}>
            Сгенерировать
          </Button>
          <Button size="sm" disabled={aiBusy} onClick={onExplainError} title="Проанализировать последний вывод терминала">
            Объяснить ошибку
          </Button>
          <Button size="sm" aria-label="Скрыть VoxAI" onClick={onClose}>
            Скрыть
          </Button>
        </div>

        {aiError && (
          <div role="alert" style={{ fontSize: 12, color: "var(--tvx-danger)" }}>
            {aiError}
          </div>
        )}

        {aiResult && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              padding: "10px 12px",
              borderRadius: 10,
              background: "var(--tvx-surface)",
              border: "1px solid var(--tvx-border)",
              gap: 12,
              flexWrap: "wrap",
            }}
          >
            <div style={{ flex: "1 1 240px", minWidth: 0 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4, flexWrap: "wrap" }}>
                <span
                  style={{
                    fontSize: 10.5,
                    fontWeight: 700,
                    padding: "1px 7px",
                    borderRadius: 999,
                    border: `1px solid ${riskColor}`,
                    color: riskColor,
                  }}
                >
                  {riskLabel}
                </span>
                <pre
                  style={{
                    fontFamily: "var(--tvx-mono)",
                    fontSize: 12.5,
                    color: "var(--tvx-emerald)",
                    whiteSpace: "pre-wrap",
                    wordBreak: "break-all",
                    margin: 0,
                  }}
                >
                  {aiResult.command}
                </pre>
              </div>
              <div style={{ fontSize: 12, color: "var(--tvx-text-secondary)" }}>{aiResult.explanation}</div>
            </div>
            <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
              <Button
                size="sm"
                onClick={async () => {
                  await navigator.clipboard?.writeText(aiResult.command).catch(() => {});
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1400);
                }}
              >
                {copied ? "Скопировано" : "Копировать"}
              </Button>
              <Button size="sm" variant="filled" onClick={() => onInsertCommand(aiResult.command)}>
                Вставить
              </Button>
            </div>
          </div>
        )}
      </Glass>
    </div>
  );
}

export function VoxPulsePanel({
  pulseData,
  pulseError,
  onRefresh,
  onClose,
}: {
  pulseData: VoxPulseMetrics | null;
  pulseError: string | null;
  onRefresh: () => void;
  onClose: () => void;
}) {
  const memPercent =
    pulseData && pulseData.memTotalMb > 0
      ? Math.min(100, Math.round((pulseData.memUsedMb / pulseData.memTotalMb) * 100))
      : 0;

  return (
    <div style={{ position: "absolute", top: 48, right: 14, width: 320, maxWidth: "calc(100vw - 28px)", zIndex: 25 }}>
      <Glass variant="regular" style={{ borderRadius: 16, padding: 14, display: "flex", flexDirection: "column", gap: 10 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
          <div>
            <div style={{ fontWeight: 600, fontSize: 13.5 }}>VoxPulse Телеметрия</div>
            <div style={{ fontSize: 11, color: "var(--tvx-muted)" }}>Автообновление 5с</div>
          </div>
          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <Button size="sm" onClick={onRefresh}>
              Обновить
            </Button>
            <Button
              size="sm"
              aria-label="Закрыть VoxPulse"
              icon={<X size={13} strokeWidth={1.8} />}
              onClick={onClose}
            />
          </div>
        </div>

        {pulseError && (
          <div role="alert" style={{ fontSize: 12, color: "var(--tvx-danger)" }}>
            {pulseError}
          </div>
        )}

        {pulseData && (
          <div style={{ display: "flex", flexDirection: "column", gap: 9, fontSize: 12.5 }}>
            <div>
              <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 4 }}>
                <span style={{ color: "var(--tvx-muted)" }}>Загрузка CPU</span>
                <span style={{ fontFamily: "var(--tvx-mono)" }}>{pulseData.cpuPercent}%</span>
              </div>
              <Progress aria-label="Загрузка CPU" value={pulseData.cpuPercent} max={100} />
            </div>

            <div>
              <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 4 }}>
                <span style={{ color: "var(--tvx-muted)" }}>ОЗУ (RAM)</span>
                <span style={{ fontFamily: "var(--tvx-mono)" }}>
                  {pulseData.memUsedMb} / {pulseData.memTotalMb} МБ ({memPercent}%)
                </span>
              </div>
              <Progress aria-label="Использование ОЗУ" value={memPercent} max={100} />
            </div>

            <div>
              <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 4 }}>
                <span style={{ color: "var(--tvx-muted)" }}>Диск ({pulseData.diskMount})</span>
                <span style={{ fontFamily: "var(--tvx-mono)" }}>{pulseData.diskUsedPercent}%</span>
              </div>
              <Progress aria-label="Использование диска" value={pulseData.diskUsedPercent} max={100} />
            </div>

            <div style={{ fontSize: 11.5, color: "var(--tvx-muted)" }}>Uptime: {pulseData.uptimeText}</div>

            {pulseData.containers.length > 0 && (
              <div style={{ borderTop: "1px solid var(--tvx-border)", paddingTop: 8 }}>
                <div style={{ fontWeight: 600, marginBottom: 4 }}>Docker ({pulseData.containers.length})</div>
                {pulseData.containers.map((c) => (
                  <div key={c.name} style={{ fontFamily: "var(--tvx-mono)", fontSize: 11.5, color: "var(--tvx-text-secondary)" }}>
                    {c.name} — {c.status}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </Glass>
    </div>
  );
}

export function InteractiveAuthOverlay({
  session,
  keys,
  promptKeyId,
  promptPassword,
  saveCredentials,
  authError,
  authBusy,
  isMobileViewport,
  onChangeKeyId,
  onChangePassword,
  onChangeSaveCredentials,
  onCancel,
  onSubmit,
}: {
  session: LiveSession;
  keys: SshKeyRecord[];
  promptKeyId: string;
  promptPassword: string;
  saveCredentials: boolean;
  authError: string | null;
  authBusy: boolean;
  isMobileViewport: boolean;
  onChangeKeyId: (val: string) => void;
  onChangePassword: (val: string) => void;
  onChangeSaveCredentials: (val: boolean) => void;
  onCancel: () => void;
  onSubmit: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const st = useTerminvoxStore.getState();
      if (st.paletteOpen || st.settingsOpen || st.shortcutsOpen || st.hostModalOpen) return;
      if (e.key === "Escape") {
        e.preventDefault();
        onCancel();
        return;
      }
      if (e.key === "Tab" && dialogRef.current) {
        const focusable = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
          )
        );
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onCancel]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Аутентификация ${session.title}`}
      style={{
        position: "absolute",
        inset: isMobileViewport ? 12 : 40,
        zIndex: 20,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: "var(--tvx-overlay)",
        padding: isMobileViewport ? 10 : 16,
        overflowY: "auto",
      }}
    >
      <div ref={dialogRef} style={{ width: 400, maxWidth: "100%" }}>
        <Glass variant="regular" style={{ width: "100%", borderRadius: 18, padding: 20, display: "flex", flexDirection: "column", gap: 12 }}>
          <div>
            <h3 style={{ fontSize: 16, fontWeight: 600 }}>Аутентификация: {session.title}</h3>
            <p style={{ fontSize: 12.5, color: "var(--tvx-muted)", marginTop: 4 }}>
              Для этого сервера не заданы учётные данные. Введите пароль или выберите SSH-ключ из Keychain.
            </p>
          </div>
          {keys.length > 0 && (
            <Select
              aria-label="SSH-ключ"
              size="sm"
              value={promptKeyId}
              onValueChange={onChangeKeyId}
              items={[{ value: "", label: "Использовать пароль ниже" }, ...keys.map((k) => ({ value: k.id, label: k.label }))]}
            />
          )}
          <Input
            aria-label="Пароль SSH"
            type="password"
            size="sm"
            autoFocus
            value={promptPassword}
            onValueChange={onChangePassword}
            placeholder="Пароль или passphrase..."
            onKeyDown={(e) => {
              if (e.key === "Enter") onSubmit();
            }}
          />
          {session.hostId && (
            <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, color: "var(--tvx-text-secondary)", cursor: "pointer" }}>
              <Checkbox checked={saveCredentials} onCheckedChange={onChangeSaveCredentials} />
              <span>Сохранить в зашифрованном сейфе для этого хоста</span>
            </label>
          )}
          {authError && (
            <div role="alert" style={{ fontSize: 12, color: "var(--tvx-danger)" }}>
              {authError}
            </div>
          )}
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <Button size="sm" onClick={onCancel}>
              Отмена
            </Button>
            <Button size="sm" variant="filled" loading={authBusy} onClick={onSubmit}>
              Войти
            </Button>
          </div>
        </Glass>
      </div>
    </div>
  );
}

export function MitmVerificationDialog({
  check,
  onReject,
  onTrust,
}: {
  check: NonNullable<LiveSession["pendingMitmCheck"]>;
  onReject: () => void;
  onTrust: () => void;
}) {
  return (
    <Dialog
      open
      dismissible={false}
      title={
        check.isMismatch
          ? "Внимание: ключ удалённого сервера изменился (MitM)"
          : "Подтвердите отпечаток нового SSH-сервера"
      }
      description={`Сервер ${check.host.address} предъявил отпечаток ${check.fingerprintSha256}. Доверять этому ключу и сохранить в Known Hosts?`}
      actions={
        <>
          <Button onClick={onReject}>Отключиться</Button>
          <Button variant="filled" destructive={check.isMismatch} onClick={onTrust}>
            Доверять и подключиться
          </Button>
        </>
      }
    />
  );
}

export function DangerousPasteDialog({
  text,
  onCancel,
  onConfirm,
}: {
  text: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const previewLimit = 4000;
  const truncated = text.length > previewLimit;
  const preview = truncated
    ? `${text.slice(0, previewLimit)}\n... (+${text.length - previewLimit} симв.)`
    : text;
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onCancel();
      }}
      title="Внимание: потенциально опасная многострочная вставка"
      description={
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <span>Буфер содержит потенциально опасные команды или переводы строк ({text.length} симв.):</span>
          <pre
            style={{
              margin: 0,
              padding: "10px 12px",
              maxHeight: 240,
              overflowY: "auto",
              overflowX: "auto",
              borderRadius: 8,
              background: "var(--tvx-bg)",
              border: "1px solid var(--tvx-border)",
              fontFamily: "var(--tvx-mono)",
              fontSize: 11.5,
              color: "var(--tvx-text)",
              whiteSpace: "pre-wrap",
              wordBreak: "break-all",
              textAlign: "left",
            }}
          >
            {preview}
          </pre>
        </div>
      }
      actions={
        <>
          <Button onClick={onCancel}>Отменить вставку</Button>
          <Button variant="filled" destructive onClick={onConfirm}>
            Всё равно вставить
          </Button>
        </>
      }
    />
  );
}

export function ShareSessionModal({
  open,
  shareLink,
  shareError,
  onOpenChange,
  onCreateShare,
}: {
  open: boolean;
  shareLink: string | null;
  shareError: string | null;
  onOpenChange: (open: boolean) => void;
  onCreateShare: (mode: "read-only" | "read-write") => void;
}) {
  const [copiedLink, setCopiedLink] = useState(false);

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Совместная сессия (Multiplayer)"
      size="sm"
      footer={<Button onClick={() => onOpenChange(false)}>Закрыть</Button>}
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <p style={{ fontSize: 13, color: "var(--tvx-muted)" }}>
          Поделитесь живым потоком терминала с коллегой в реальном времени.
        </p>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <Button onClick={() => onCreateShare("read-only")}>Ссылка (Только чтение)</Button>
          <Button variant="filled" onClick={() => onCreateShare("read-write")}>
            Ссылка (Co-Pilot ввод)
          </Button>
        </div>
        {shareError && (
          <div role="alert" style={{ fontSize: 12, color: "var(--tvx-danger)" }}>
            {shareError}
          </div>
        )}
        {shareLink && (
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <Input aria-label="Ссылка на комнату" value={shareLink} readOnly style={{ flex: 1 }} />
            <Button
              size="sm"
              onClick={() => {
                void navigator.clipboard?.writeText(shareLink).then(() => {
                  setCopiedLink(true);
                  setTimeout(() => setCopiedLink(false), 1600);
                }).catch(() => {});
              }}
            >
              {copiedLink ? "Скопировано" : "Копировать"}
            </Button>
          </div>
        )}
      </div>
    </Modal>
  );
}

export function InlineSnippetPicker({
  snippets,
  hostContext,
  onInsert,
  onClose,
}: {
  snippets: SnippetRecord[];
  hostContext?: Partial<HostConfig> & { effectiveUsername?: string };
  onInsert: (rendered: string, executeNow: boolean) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [paramValues, setParamValues] = useState<Record<string, string>>({});

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return snippets
      .filter((s) => !s.deleted)
      .filter(
        (s) =>
          !q ||
          s.name.toLowerCase().includes(q) ||
          s.script.toLowerCase().includes(q) ||
          s.tags.some((t) => t.toLowerCase().includes(q))
      )
      .slice(0, 12);
  }, [snippets, query]);

  const activeSnippet = filtered[Math.min(selectedIdx, Math.max(0, filtered.length - 1))] ?? null;
  const params = useMemo(
    () => (activeSnippet ? extractSnippetParams(activeSnippet.script) : []),
    [activeSnippet]
  );

  useEffect(() => {
    setParamValues({});
  }, [activeSnippet?.id]);

  const preview = useMemo(() => {
    if (!activeSnippet) return "";
    return renderSnippet(activeSnippet.script, paramValues, hostContext);
  }, [activeSnippet, paramValues, hostContext]);

  return (
    <div
      role="dialog"
      aria-label="Быстрая вставка сниппета"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          onClose();
        } else if (e.key === "ArrowDown" && filtered.length > 0 && !(e.target instanceof HTMLInputElement && e.target.dataset.paramField)) {
          e.preventDefault();
          setSelectedIdx((i) => (i + 1) % filtered.length);
        } else if (e.key === "ArrowUp" && filtered.length > 0 && !(e.target instanceof HTMLInputElement && e.target.dataset.paramField)) {
          e.preventDefault();
          setSelectedIdx((i) => (i - 1 + filtered.length) % filtered.length);
        } else if (e.key === "Enter" && activeSnippet && !e.shiftKey) {
          e.preventDefault();
          onInsert(preview, e.ctrlKey || e.metaKey);
        }
      }}
      style={{
        position: "absolute",
        top: 52,
        left: 16,
        right: 16,
        maxWidth: 620,
        zIndex: 26,
      }}
    >
      <Glass
        variant="regular"
        style={{
          borderRadius: 14,
          padding: 12,
          display: "flex",
          flexDirection: "column",
          gap: 10,
          boxShadow: "0 14px 36px rgba(0, 0, 0, 0.4)",
        }}
      >
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <div style={{ flex: 1 }}>
            <Input
              aria-label="Поиск сниппетов"
              size="sm"
              autoFocus
              value={query}
              onValueChange={(v) => {
                setQuery(v);
                setSelectedIdx(0);
              }}
              placeholder="Найти сниппет по имени, тегу или команде (↑↓ выбор, Enter вставка)..."
            />
          </div>
          <Button size="sm" aria-label="Закрыть сниппеты" onClick={onClose}>
            Закрыть
          </Button>
        </div>

        {filtered.length === 0 ? (
          <div style={{ fontSize: 12.5, color: "var(--tvx-muted)", padding: "8px 4px" }}>
            Сниппеты не найдены. Создайте шаблоны в разделе «Сниппеты».
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 4, maxHeight: 170, overflowY: "auto" }}>
            {filtered.map((snip, idx) => {
              const selected = snip.id === activeSnippet?.id;
              return (
                <button
                  key={snip.id}
                  type="button"
                  onClick={() => setSelectedIdx(idx)}
                  style={{
                    textAlign: "left",
                    border: selected ? "1px solid var(--tvx-accent-border)" : "1px solid transparent",
                    background: selected ? "var(--tvx-accent-soft)" : "var(--tvx-subtle)",
                    borderRadius: 8,
                    padding: "6px 10px",
                    cursor: "pointer",
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 8,
                    color: "var(--tvx-text)",
                  }}
                >
                  <span style={{ fontWeight: 600, fontSize: 12.5, whiteSpace: "nowrap" }}>{snip.name}</span>
                  <span
                    style={{
                      fontFamily: "var(--tvx-mono)",
                      fontSize: 11,
                      color: "var(--tvx-muted)",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {snip.script}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {activeSnippet && (
          <div style={{ display: "flex", flexDirection: "column", gap: 8, borderTop: "1px solid var(--tvx-border)", paddingTop: 8 }}>
            {params.length > 0 && (
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 8 }}>
                {params.map((p) => (
                  <label key={p.name} style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 11.5, color: "var(--tvx-muted)" }}>
                    <span>{p.name}</span>
                    <Input
                      data-param-field="1"
                      aria-label={`Параметр ${p.name}`}
                      size="sm"
                      value={paramValues[p.name] ?? p.defaultValue}
                      onValueChange={(v) => setParamValues((prev) => ({ ...prev, [p.name]: v }))}
                      placeholder={p.defaultValue || "значение"}
                    />
                  </label>
                ))}
              </div>
            )}
            <pre
              style={{
                margin: 0,
                padding: "8px 10px",
                borderRadius: 8,
                background: "var(--tvx-bg)",
                border: "1px solid var(--tvx-border)",
                fontFamily: "var(--tvx-mono)",
                fontSize: 12,
                color: "var(--tvx-emerald)",
                whiteSpace: "pre-wrap",
                wordBreak: "break-all",
                maxHeight: 110,
                overflowY: "auto",
              }}
            >
              {preview}
            </pre>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <Button size="sm" onClick={() => onInsert(preview, false)}>
                Вставить в строку
              </Button>
              <Button size="sm" variant="filled" onClick={() => onInsert(preview, true)}>
                Выполнить
              </Button>
            </div>
          </div>
        )}
      </Glass>
    </div>
  );
}
