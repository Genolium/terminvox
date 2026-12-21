import type { Dispatch, SetStateAction } from "react";
import { Button, Checkbox, Input } from "glisse";
import type { HostConfig } from "@terminvox/core";
import type { MultiExecItemResult } from "@terminvox/transport";
import { formatLocalDateStamp } from "../../store/useTerminvoxStore";
import { copyTextSafe } from "../../utils/clipboard";
import { downloadTextFile } from "../../utils/downloadBlob";
import { buildDiffSummary, escapeMarkdownFence } from "../../utils/textHelpers";

function formatCombinedOutput(r: MultiExecItemResult): string {
  if (r.stdout && r.stderr) return `${r.stdout}\n--- STDERR ---\n${r.stderr}`;
  return r.stdout || r.stderr || r.error || "";
}

export interface MultiExecPanelProps {
  hosts: HostConfig[];
  selectedHostIds: string[];
  setSelectedHostIds: Dispatch<SetStateAction<string[]>>;
  activeSelectedIds: string[];
  multiCmd: string;
  setMultiCmd: (v: string) => void;
  multiResults: MultiExecItemResult[];
  multiError: string | null;
  running: boolean;
  showDiff: boolean;
  setShowDiff: Dispatch<SetStateAction<boolean>>;
  commandHistory: string[];
  onOpenHostModal: (id: string | null) => void;
  onRunMultiExec: () => void;
  onSaveCmdToSnippets: () => void;
}

export function MultiExecPanel({
  hosts,
  selectedHostIds,
  setSelectedHostIds,
  activeSelectedIds,
  multiCmd,
  setMultiCmd,
  multiResults,
  multiError,
  running,
  showDiff,
  setShowDiff,
  commandHistory,
  onOpenHostModal,
  onRunMultiExec,
  onSaveCmdToSnippets,
}: MultiExecPanelProps) {
  return (
    <div
      style={{
        padding: 16,
        borderRadius: 14,
        border: "1px solid var(--tvx-border)",
        background: "var(--tvx-surface)",
        display: "flex",
        flexDirection: "column",
        gap: 14,
      }}
    >
      <h2 style={{ fontSize: 16, fontWeight: 600 }}>MultiExec · Параллельный запуск на серверах</h2>

      {hosts.length === 0 ? (
        <div style={{ padding: 20, textAlign: "center", fontSize: 13, color: "var(--tvx-muted)", display: "flex", flexDirection: "column", gap: 10, alignItems: "center" }}>
          <span>Добавьте SSH-серверы в сейф, чтобы запускать команды сразу на нескольких хостах.</span>
          <Button size="sm" variant="filled" onClick={() => onOpenHostModal(null)}>
            + Добавить хост
          </Button>
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <Button size="sm" onClick={() => setSelectedHostIds(hosts.map((h) => h.id))}>
              Выбрать все
            </Button>
            <Button size="sm" onClick={() => setSelectedHostIds([])}>
              Снять все
            </Button>
            {hosts.some((h) => h.environment === "prod") && (
              <Button size="sm" onClick={() => setSelectedHostIds(hosts.filter((h) => h.environment === "prod").map((h) => h.id))}>
                PROD
              </Button>
            )}
            {hosts.some((h) => h.environment === "dev") && (
              <Button size="sm" onClick={() => setSelectedHostIds(hosts.filter((h) => h.environment === "dev").map((h) => h.id))}>
                DEV
              </Button>
            )}
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
            {hosts.map((h) => (
              <label key={h.id} style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12.5, cursor: "pointer" }}>
                <Checkbox
                  checked={selectedHostIds.includes(h.id)}
                  onCheckedChange={(chk) =>
                    setSelectedHostIds((prev) => (chk ? [...prev, h.id] : prev.filter((id) => id !== h.id)))
                  }
                />
                <span>{h.label}</span>
              </label>
            ))}
          </div>
        </div>
      )}

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <div style={{ flex: "1 1 180px", minWidth: 0 }}>
          <Input
            aria-label="Команда MultiExec"
            size="sm"
            value={multiCmd}
            onValueChange={setMultiCmd}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !running && activeSelectedIds.length > 0 && multiCmd.trim()) {
                onRunMultiExec();
              }
            }}
            placeholder="uname -a && uptime"
          />
        </div>
        <Button
          size="sm"
          variant="filled"
          loading={running}
          disabled={hosts.length === 0 || activeSelectedIds.length === 0}
          onClick={onRunMultiExec}
        >
          Выполнить ({activeSelectedIds.length})
        </Button>
        {multiCmd.trim().length > 0 && (
          <Button size="sm" onClick={onSaveCmdToSnippets}>
            В сниппеты
          </Button>
        )}
        {multiResults.length > 0 && (
          <>
            {multiResults.length >= 2 && (
              <Button
                size="sm"
                variant={showDiff ? "filled" : "glass"}
                onClick={() => setShowDiff((v) => !v)}
              >
                Сравнить с базой (Diff)
              </Button>
            )}
            <Button
              size="sm"
              onClick={() => {
                const cmdFence = escapeMarkdownFence(multiCmd);
                const md = [
                  `# Отчёт MultiExec (${formatLocalDateStamp()})`,
                  `Команда:\n${cmdFence}sh\n${multiCmd}\n${cmdFence}`,
                  "",
                  ...multiResults.map((r) => {
                    const body = formatCombinedOutput(r);
                    const fence = escapeMarkdownFence(body);
                    const header = r.error ? `Error: ${r.error}` : `exit ${r.exitCode}, ${r.durationMs} мс`;
                    return `## ${r.label} (${header})\n${fence}text\n${body}\n${fence}`;
                  }),
                ].join("\n");
                downloadTextFile(`multiexec-${formatLocalDateStamp()}.md`, md, "text/markdown");
              }}
            >
              Отчёт .md
            </Button>
            <Button
              size="sm"
              onClick={() =>
                downloadTextFile(
                  `multiexec-${formatLocalDateStamp()}.json`,
                  JSON.stringify({ command: multiCmd, generatedAt: new Date().toISOString(), results: multiResults }, null, 2),
                  "application/json"
                )
              }
            >
              Отчёт .json
            </Button>
          </>
        )}
      </div>

      {multiError && (
        <div role="alert" style={{ fontSize: 12.5, color: "var(--tvx-danger)" }}>
          {multiError}
        </div>
      )}

      {commandHistory.length > 0 && (
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
          <span style={{ fontSize: 11.5, color: "var(--tvx-muted)" }}>Недавние:</span>
          {commandHistory.slice(0, 5).map((cmd) => (
            <button
              key={cmd}
              type="button"
              onClick={() => setMultiCmd(cmd)}
              style={{
                border: "1px solid var(--tvx-border)",
                background: "var(--tvx-subtle)",
                color: "var(--tvx-text-secondary)",
                fontFamily: "var(--tvx-mono)",
                fontSize: 11,
                padding: "3px 8px",
                borderRadius: 6,
                cursor: "pointer",
                maxWidth: 200,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {cmd}
            </button>
          ))}
        </div>
      )}

      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        {multiResults.map((r, idx) => {
          const combined = formatCombinedOutput(r);
          const baselineText = idx > 0 && multiResults[0] ? formatCombinedOutput(multiResults[0]) : "";
          const isDiffMode = showDiff && multiResults.length >= 2 && idx > 0;
          const diffSummary = isDiffMode ? buildDiffSummary(baselineText, combined) : "";
          const isIdentical = isDiffMode && baselineText === combined;
          return (
            <div
              key={r.hostId}
              style={{
                padding: 12,
                borderRadius: 10,
                border: "1px solid var(--tvx-border)",
                background: "var(--tvx-bg)",
                fontFamily: "var(--tvx-mono)",
                fontSize: 12,
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 6, flexWrap: "wrap" }}>
                <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                  <span style={{ fontWeight: 600 }}>{r.label}</span>
                  {showDiff && multiResults.length >= 2 && idx === 0 && (
                    <span style={{ fontSize: 10.5, padding: "1px 6px", borderRadius: 5, background: "var(--tvx-accent-soft)", color: "var(--tvx-accent)" }}>
                      База
                    </span>
                  )}
                  {isIdentical && (
                    <span style={{ fontSize: 10.5, padding: "1px 6px", borderRadius: 5, background: "var(--tvx-subtle)", color: "var(--tvx-emerald)" }}>
                      Идентичен базе
                    </span>
                  )}
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <span style={{ color: r.exitCode === 0 && !r.error ? "var(--tvx-emerald)" : "var(--tvx-danger)" }}>
                    {r.error ? `Error: ${r.error}` : `Exit ${r.exitCode} · ${r.durationMs} мс`}
                  </span>
                  <Button
                    size="sm"
                    onClick={() => {
                      void copyTextSafe(isDiffMode ? diffSummary : combined);
                    }}
                  >
                    Копировать
                  </Button>
                </div>
              </div>
              {isDiffMode ? (
                isIdentical ? (
                  <div style={{ fontSize: 11.5, color: "var(--tvx-emerald)" }}>Вывод полностью совпадает с «{multiResults[0].label}».</div>
                ) : (
                  <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
                    {diffSummary.split("\n").map((line, li) => (
                      <div
                        key={li}
                        style={{
                          color: line.startsWith("+")
                            ? "var(--tvx-emerald)"
                            : line.startsWith("-")
                              ? "var(--tvx-danger)"
                              : "var(--tvx-text-secondary)",
                        }}
                      >
                        {line}
                      </div>
                    ))}
                  </pre>
                )
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  {(r.stdout || (!r.stderr && !r.error)) && (
                    <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", color: "var(--tvx-text-secondary)" }}>
                      {r.stdout || ""}
                    </pre>
                  )}
                  {r.stderr && (
                    <div>
                      <div style={{ fontSize: 10.5, fontWeight: 700, color: "var(--tvx-danger)", marginBottom: 2 }}>STDERR</div>
                      <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", color: "var(--tvx-danger)" }}>{r.stderr}</pre>
                    </div>
                  )}
                  {!r.stdout && !r.stderr && r.error && (
                    <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", color: "var(--tvx-danger)" }}>{r.error}</pre>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
