import { useMemo, useState } from "react";
import { Button, Checkbox, Input, Modal } from "glisse";
import {
  extractSnippetParams,
  parseSafeJson,
  renderSnippet,
  resolveEffectiveHostConfig,
  type SnippetRecord,
} from "@terminvox/core";
import type { MultiExecItemResult } from "@terminvox/transport";
import { backend, getActiveTabSessionId, useTerminvoxStore } from "../store/useTerminvoxStore";

export function SnippetsMultiExecView() {
  const snapshot = useTerminvoxStore((s) => s.snapshot);
  const addSnippet = useTerminvoxStore((s) => s.addSnippet);
  const deleteSnippet = useTerminvoxStore((s) => s.deleteSnippet);
  const tabs = useTerminvoxStore((s) => s.tabs);
  const activeTabId = useTerminvoxStore((s) => s.activeTabId);
  const sendTerminalInput = useTerminvoxStore((s) => s.sendTerminalInput);
  const setSection = useTerminvoxStore((s) => s.setSection);
  const openHostModal = useTerminvoxStore((s) => s.openHostModal);
  const commandHistory = useTerminvoxStore((s) => s.commandHistory);
  const recordCommand = useTerminvoxStore((s) => s.recordCommand);

  const hosts = useMemo(
    () => snapshot.hosts.filter((h) => !h.deleted && h.protocol === "ssh"),
    [snapshot.hosts]
  );
  const snippets = useMemo(() => snapshot.snippets.filter((s) => !s.deleted), [snapshot.snippets]);

  const [selectedHostIds, setSelectedHostIds] = useState<string[]>(hosts.slice(0, 2).map((h) => h.id));
  const [multiCmd, setMultiCmd] = useState("");
  const [multiResults, setMultiResults] = useState<MultiExecItemResult[]>([]);
  const [multiError, setMultiError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);

  const [newName, setNewName] = useState("");
  const [newScript, setNewScript] = useState("");
  const [paramSnippet, setParamSnippet] = useState<SnippetRecord | null>(null);
  const [paramValues, setParamValues] = useState<Record<string, string>>({});

  const activeSessionId = getActiveTabSessionId(tabs, activeTabId);
  const activeSelectedIds = useMemo(
    () => selectedHostIds.filter((id) => hosts.some((h) => h.id === id)),
    [selectedHostIds, hosts]
  );
  const knownByEndpoint = useMemo(
    () => new Map(snapshot.knownHosts.filter((k) => !k.deleted).map((k) => [`${k.host}:${k.port}`, k])),
    [snapshot.knownHosts]
  );

  const handleRunMultiExec = async () => {
    if (!multiCmd.trim() || activeSelectedIds.length === 0) return;
    recordCommand(multiCmd);
    setMultiError(null);
    setRunning(true);
    try {
      const groupsMap = new Map(snapshot.groups.map((g) => [g.id, g]));
      const idsMap = new Map(snapshot.identities.map((i) => [i.id, i]));
      const keysMap = new Map(snapshot.keys.map((k) => [k.id, k]));

      const targets = hosts
        .filter((h) => activeSelectedIds.includes(h.id))
        .map((h) => {
          const eff = resolveEffectiveHostConfig(h, groupsMap, idsMap, keysMap, snapshot.defaultThemeId);
          const known = knownByEndpoint.get(`${h.address}:${h.port}`);
          return {
            hostId: h.id,
            label: h.label,
            host: {
              address: h.address,
              port: h.port,
              username: eff.username,
              password: eff.password,
              privateKeyPem: eff.privateKeyPem,
              passphrase: eff.passphrase,
              expectedFingerprintSha256: known?.fingerprintSha256,
              trustOnFirstUse: !known,
              legacyKex: h.legacyKex,
            },
          };
        });

      const res = await backend.runMultiExec(targets, multiCmd);
      setMultiResults(res);
    } catch (err) {
      setMultiError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  };

  const launchSnippet = (snip: SnippetRecord) => {
    const params = extractSnippetParams(snip.script);
    if (params.length > 0) {
      const defaults: Record<string, string> = {};
      for (const p of params) defaults[p.name] = p.defaultValue;
      setParamValues(defaults);
      setParamSnippet(snip);
      return;
    }
    const cmd = renderSnippet(snip.script, {});
    if (activeSessionId) {
      sendTerminalInput(activeSessionId, cmd + "\r");
      setSection("shell");
    } else {
      setMultiCmd(cmd);
    }
  };

  return (
    <div
      className="tvx-page tvx-grid-2"
      style={{
        gap: 18,
        overflowY: "auto",
      }}
    >
      {/* Left: Parameterized Snippets */}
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
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <h2 style={{ fontSize: 16, fontWeight: 600 }}>Сниппеты с переменными {"{{var=default}}"}</h2>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {snippets.length > 0 && (
              <Button
                size="sm"
                onClick={() => {
                  const json = JSON.stringify(
                    snippets.map((s) => ({ packageName: s.packageName, name: s.name, script: s.script, tags: s.tags })),
                    null,
                    2
                  );
                  const blob = new Blob([json], { type: "application/json" });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement("a");
                  a.href = url;
                  a.download = "terminvox-snippets.json";
                  a.click();
                  setTimeout(() => URL.revokeObjectURL(url), 1000);
                }}
              >
                Экспорт JSON
              </Button>
            )}
            <label style={{ display: "inline-flex", alignItems: "center", cursor: "pointer" }}>
              <input
                type="file"
                accept="application/json,.json"
                style={{ display: "none" }}
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  const vaultId = snapshot.vaults[0]?.id;
                  if (!file || !vaultId) return;
                  setMultiError(null);
                  try {
                    const parsed = parseSafeJson<unknown>(await file.text());
                    if (!Array.isArray(parsed)) throw new Error("Ожидается JSON-массив сниппетов");
                    for (const item of parsed.slice(0, 100)) {
                      if (!item || typeof item !== "object") continue;
                      const obj = item as Record<string, unknown>;
                      const name = typeof obj.name === "string" ? obj.name.trim() : "";
                      const script = typeof obj.script === "string" ? obj.script.trim() : "";
                      if (!name || !script) continue;
                      await addSnippet({
                        vaultId,
                        packageName: typeof obj.packageName === "string" && obj.packageName.trim() ? obj.packageName.trim() : "Imported",
                        name: name.slice(0, 100),
                        script: script.slice(0, 4000),
                        tags: Array.isArray(obj.tags) ? obj.tags.filter((t): t is string => typeof t === "string").slice(0, 10) : [],
                      });
                    }
                  } catch (err) {
                    setMultiError(err instanceof Error ? err.message : String(err));
                  } finally {
                    e.target.value = "";
                  }
                }}
              />
              <span
                style={{
                  fontSize: 12,
                  padding: "5px 10px",
                  borderRadius: 999,
                  border: "1px solid var(--tvx-border)",
                  background: "var(--tvx-subtle)",
                  color: "var(--tvx-text)",
                }}
              >
                Импорт JSON
              </span>
            </label>
          </div>
        </div>

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <div style={{ flex: "1 1 140px", minWidth: 0 }}>
            <Input
              aria-label="Название сниппета"
              size="sm"
              value={newName}
              onValueChange={setNewName}
              placeholder="Название сниппета"
            />
          </div>
          <div style={{ flex: "2 1 200px", minWidth: 0 }}>
            <Input
              aria-label="Команда сниппета"
              size="sm"
              value={newScript}
              onValueChange={setNewScript}
              placeholder="docker logs --tail {{lines=100}} {{app}}"
            />
          </div>
          <Button
            size="sm"
            variant="filled"
            onClick={async () => {
              const vaultId = snapshot.vaults[0]?.id;
              if (!newName.trim() || !newScript.trim() || !vaultId) return;
              setMultiError(null);
              try {
                await addSnippet({
                  vaultId,
                  packageName: "Custom",
                  name: newName.trim(),
                  script: newScript.trim(),
                  tags: [],
                });
                setNewName("");
                setNewScript("");
              } catch (err) {
                setMultiError(err instanceof Error ? err.message : String(err));
              }
            }}
          >
            Добавить
          </Button>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {snippets.length === 0 ? (
            <div style={{ padding: 20, textAlign: "center", fontSize: 13, color: "var(--tvx-muted)" }}>
              Сохранённых сниппетов пока нет. Добавьте шаблон команды с параметрами {"{{name=default}}"}.
            </div>
          ) : (
            snippets.map((snip) => (
              <div
                key={snip.id}
                style={{
                  padding: "10px 12px",
                  borderRadius: 10,
                  border: "1px solid var(--tvx-border)",
                  background: "var(--tvx-elevated)",
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 10,
                  flexWrap: "wrap",
                }}
              >
                <div style={{ minWidth: 0, flex: "1 1 180px" }}>
                  <div style={{ fontSize: 13.5, fontWeight: 600 }}>{snip.name}</div>
                  <div style={{ fontFamily: "var(--tvx-mono)", fontSize: 12, color: "var(--tvx-accent)", overflowWrap: "anywhere" }}>{snip.script}</div>
                </div>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  <Button size="sm" onClick={() => setMultiCmd(renderSnippet(snip.script, {}))}>
                    В MultiExec
                  </Button>
                  <Button size="sm" variant="filled" onClick={() => launchSnippet(snip)}>
                    Запустить
                  </Button>
                  <Button
                    size="sm"
                    destructive
                    onClick={async () => {
                      setMultiError(null);
                      try {
                        await deleteSnippet(snip.id);
                      } catch (err) {
                        setMultiError(err instanceof Error ? err.message : String(err));
                      }
                    }}
                  >
                    ×
                  </Button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Right: Parallel MultiExec */}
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
            <Button size="sm" variant="filled" onClick={() => openHostModal(null)}>
              + Добавить хост
            </Button>
          </div>
        ) : (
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
        )}

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <div style={{ flex: "1 1 180px", minWidth: 0 }}>
            <Input
              aria-label="Команда MultiExec"
              size="sm"
              value={multiCmd}
              onValueChange={setMultiCmd}
              placeholder="uname -a && uptime"
            />
          </div>
          <Button
            size="sm"
            variant="filled"
            loading={running}
            disabled={hosts.length === 0 || activeSelectedIds.length === 0}
            onClick={() => void handleRunMultiExec()}
          >
            Выполнить ({activeSelectedIds.length})
          </Button>
        </div>

        {multiError && <div style={{ fontSize: 12.5, color: "var(--tvx-danger)" }}>{multiError}</div>}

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
          {multiResults.map((r) => (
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
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 6 }}>
                <span style={{ fontWeight: 600 }}>{r.label}</span>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <span style={{ color: r.exitCode === 0 ? "var(--tvx-emerald)" : "var(--tvx-danger)" }}>
                    {r.error ? `Error: ${r.error}` : `Exit ${r.exitCode} · ${r.durationMs} мс`}
                  </span>
                  <Button
                    size="sm"
                    onClick={() => {
                      const text = r.stdout || r.stderr || r.error || "";
                      void navigator.clipboard?.writeText(text).catch(() => {});
                    }}
                  >
                    Копировать
                  </Button>
                </div>
              </div>
              <pre style={{ whiteSpace: "pre-wrap", color: "var(--tvx-text-secondary)" }}>{r.stdout || r.stderr || r.error}</pre>
            </div>
          ))}
        </div>
      </div>

      {/* Parameterized Snippet Prompt Modal */}
      <Modal
        open={Boolean(paramSnippet)}
        onOpenChange={(o) => {
          if (!o) setParamSnippet(null);
        }}
        title={paramSnippet ? `Параметры: ${paramSnippet.name}` : "Параметры"}
        size="sm"
        footer={
          <div style={{ display: "flex", gap: 8 }}>
            <Button onClick={() => setParamSnippet(null)}>Отмена</Button>
            <Button
              variant="filled"
              onClick={() => {
                if (!paramSnippet) return;
                const rendered = renderSnippet(paramSnippet.script, paramValues);
                setParamSnippet(null);
                if (activeSessionId) {
                  sendTerminalInput(activeSessionId, rendered + "\r");
                  setSection("shell");
                } else {
                  setMultiCmd(rendered);
                }
              }}
            >
              Выполнить команду
            </Button>
          </div>
        }
      >
        {paramSnippet && (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {extractSnippetParams(paramSnippet.script).map((p) => (
              <div key={p.name} style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <label htmlFor={`param-${p.name}`} style={{ fontSize: 12, color: "var(--tvx-muted)" }}>
                  {p.name}
                </label>
                <Input
                  id={`param-${p.name}`}
                  value={paramValues[p.name] ?? ""}
                  onValueChange={(v) => setParamValues((prev) => ({ ...prev, [p.name]: v }))}
                />
              </div>
            ))}
          </div>
        )}
      </Modal>
    </div>
  );
}
