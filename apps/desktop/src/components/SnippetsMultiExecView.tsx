import { useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { Button, Checkbox, Input, Modal, SearchField } from "glisse";
import {
  extractSnippetParams,
  parseSafeJson,
  randomUuid,
  renderSnippet,
  resolveEffectiveHostConfig,
  tickHlc,
  type SnippetRecord,
} from "@terminvox/core";
import type { MultiExecItemResult, SshConnectRequest } from "@terminvox/transport";
import { backend, formatLocalDateStamp, getActiveTabSessionId, useTerminvoxStore } from "../store/useTerminvoxStore";
import { downloadTextFile } from "../utils/downloadBlob";

export function SnippetsMultiExecView() {
  const { snapHosts, snapSnippets, snapKnownHosts, defaultVaultId } = useTerminvoxStore(
    useShallow((s) => ({
      snapHosts: s.snapshot.hosts,
      snapSnippets: s.snapshot.snippets,
      snapKnownHosts: s.snapshot.knownHosts,
      defaultVaultId: s.snapshot.vaults[0]?.id ?? "vault_personal",
    }))
  );
  const upsertSnippet = useTerminvoxStore((s) => s.upsertSnippet);
  const deleteSnippet = useTerminvoxStore((s) => s.deleteSnippet);
  const persistSnapshot = useTerminvoxStore((s) => s.persistSnapshot);
  const { activeSessionId, activeSessionTitle, activeSessionHostConfig } = useTerminvoxStore(
    useShallow((s) => {
      const sid = getActiveTabSessionId(s.tabs, s.activeTabId);
      const sess = sid ? s.sessions[sid] : undefined;
      return {
        activeSessionId: sid,
        activeSessionTitle: sess?.title,
        activeSessionHostConfig: sess?.hostConfig,
      };
    })
  );
  const sendTerminalInput = useTerminvoxStore((s) => s.sendTerminalInput);
  const setSection = useTerminvoxStore((s) => s.setSection);
  const openHostModal = useTerminvoxStore((s) => s.openHostModal);
  const commandHistory = useTerminvoxStore((s) => s.commandHistory);
  const recordCommand = useTerminvoxStore((s) => s.recordCommand);

  const hosts = useMemo(
    () => snapHosts.filter((h) => !h.deleted && h.protocol === "ssh"),
    [snapHosts]
  );
  const snippets = useMemo(() => snapSnippets.filter((s) => !s.deleted), [snapSnippets]);

  const [selectedHostIds, setSelectedHostIds] = useState<string[]>(hosts.slice(0, 2).map((h) => h.id));
  const [multiCmd, setMultiCmd] = useState("");
  const [multiResults, setMultiResults] = useState<MultiExecItemResult[]>([]);
  const [multiError, setMultiError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);

  const [editingSnippetId, setEditingSnippetId] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [newScript, setNewScript] = useState("");
  const [newFolder, setNewFolder] = useState("Custom");
  const [newTags, setNewTags] = useState("");
  const [snippetQuery, setSnippetQuery] = useState("");
  const [folderFilter, setFolderFilter] = useState("all");
  const [confirmDeleteSnippetId, setConfirmDeleteSnippetId] = useState<string | null>(null);
  const [paramSnippet, setParamSnippet] = useState<SnippetRecord | null>(null);
  const [paramValues, setParamValues] = useState<Record<string, string>>({});
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const { hostTemplateContext, resolvedHostForTemplate } = useMemo(() => {
    if (!activeSessionId) {
      return { hostTemplateContext: {} as Record<string, string>, resolvedHostForTemplate: undefined };
    }
    const baseHost = activeSessionHostConfig;
    let resolvedUser = baseHost?.username ?? "";
    if (baseHost) {
      const snap = useTerminvoxStore.getState().snapshot;
      const gMap = new Map(snap.groups.map((g) => [g.id, g]));
      const iMap = new Map(snap.identities.map((i) => [i.id, i]));
      const kMap = new Map(snap.keys.map((k) => [k.id, k]));
      resolvedUser = resolveEffectiveHostConfig(baseHost, gMap, iMap, kMap, snap.defaultThemeId).username || resolvedUser;
    }
    const label = baseHost?.label ?? activeSessionTitle ?? "";
    const address = baseHost?.address ?? "";
    const port = baseHost?.port ?? 22;
    return {
      hostTemplateContext: {
        "host.label": label,
        "host.address": address,
        "host.ip": address,
        "host.port": String(port),
        "host.user": resolvedUser,
      },
      resolvedHostForTemplate: baseHost ? { ...baseHost, username: resolvedUser } : undefined,
    };
  }, [activeSessionId, activeSessionTitle, activeSessionHostConfig]);

  const folders = useMemo(() => {
    const set = new Set<string>();
    for (const s of snippets) {
      if (s.packageName?.trim()) set.add(s.packageName.trim());
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [snippets]);

  const filteredSnippets = useMemo(() => {
    const q = snippetQuery.trim().toLowerCase();
    return snippets.filter((s) => {
      if (folderFilter !== "all" && (s.packageName || "Custom") !== folderFilter) return false;
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        s.script.toLowerCase().includes(q) ||
        (s.packageName && s.packageName.toLowerCase().includes(q)) ||
        s.tags.some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [snippets, folderFilter, snippetQuery]);
  const activeSelectedIds = useMemo(
    () => selectedHostIds.filter((id) => hosts.some((h) => h.id === id)),
    [selectedHostIds, hosts]
  );
  const knownByEndpoint = useMemo(
    () => new Map(snapKnownHosts.filter((k) => !k.deleted).map((k) => [`${k.host}:${k.port}`, k])),
    [snapKnownHosts]
  );

  const handleRunMultiExec = async () => {
    if (!multiCmd.trim() || activeSelectedIds.length === 0) return;
    recordCommand(multiCmd);
    setMultiError(null);
    setRunning(true);
    try {
      const snap = useTerminvoxStore.getState().snapshot;
      const groupsMap = new Map(snap.groups.map((g) => [g.id, g]));
      const idsMap = new Map(snap.identities.map((i) => [i.id, i]));
      const keysMap = new Map(snap.keys.map((k) => [k.id, k]));

      const hostsById = new Map(snap.hosts.map((x) => [x.id, x]));

      const targets = hosts
        .filter((h) => activeSelectedIds.includes(h.id))
        .map((h) => {
          const eff = resolveEffectiveHostConfig(h, groupsMap, idsMap, keysMap, snap.defaultThemeId);
          const known = knownByEndpoint.get(`${h.address}:${h.port}`);
          let jumpHost: SshConnectRequest["host"]["jumpHost"] | undefined;
          if (eff.jumpHostId) {
            const jHost = hostsById.get(eff.jumpHostId);
            if (jHost) {
              const jEff = resolveEffectiveHostConfig(jHost, groupsMap, idsMap, keysMap, snap.defaultThemeId);
              const jKnown = knownByEndpoint.get(`${jHost.address}:${jHost.port}`);
              jumpHost = {
                address: jHost.address,
                port: jHost.port,
                username: jEff.username,
                password: jEff.password,
                privateKeyPem: jEff.privateKeyPem,
                passphrase: jEff.passphrase,
                expectedFingerprintSha256: jKnown?.fingerprintSha256,
                trustOnFirstUse: !jKnown,
              };
            }
          }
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
              agentForwarding: h.agentForwarding,
              keepAliveSec: h.keepAliveSec,
              jumpHost,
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
    const params = extractSnippetParams(snip.script).filter(
      (p) => !Object.prototype.hasOwnProperty.call(hostTemplateContext, p.name)
    );
    if (params.length > 0) {
      const defaults: Record<string, string> = {};
      for (const p of params) defaults[p.name] = p.defaultValue;
      setParamValues(defaults);
      setParamSnippet(snip);
      return;
    }
    const cmd = renderSnippet(snip.script, hostTemplateContext, resolvedHostForTemplate);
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
                  downloadTextFile("terminvox-snippets.json", json, "application/json");
                }}
              >
                Экспорт JSON
              </Button>
            )}
            <input
              ref={importInputRef}
              type="file"
              aria-label="Импорт сниппетов JSON"
              accept="application/json,.json"
              className="tvx-sr-only"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                const vaultId = defaultVaultId;
                if (!file || !vaultId) return;
                setMultiError(null);
                try {
                  const parsed = parseSafeJson<unknown>(await file.text());
                  if (!Array.isArray(parsed)) throw new Error("Ожидается JSON-массив сниппетов");
                  const now = Date.now();
                  const batch: SnippetRecord[] = [];
                  for (const item of parsed.slice(0, 100)) {
                    if (!item || typeof item !== "object") continue;
                    const obj = item as Record<string, unknown>;
                    const name = typeof obj.name === "string" ? obj.name.trim() : "";
                    const script = typeof obj.script === "string" ? obj.script.trim() : "";
                    if (!name || !script) continue;
                    batch.push({
                      id: `snip_${randomUuid().slice(0, 8)}`,
                      vaultId,
                      packageName: typeof obj.packageName === "string" && obj.packageName.trim() ? obj.packageName.trim() : "Imported",
                      name: name.slice(0, 100),
                      script: script.slice(0, 4000),
                      tags: Array.isArray(obj.tags) ? obj.tags.filter((t): t is string => typeof t === "string").slice(0, 10) : [],
                      updatedAt: now,
                      hlc: tickHlc(`${now}:0:desktop`, now, "desktop"),
                    });
                  }
                  if (batch.length > 0) {
                    const snap = useTerminvoxStore.getState().snapshot;
                    await persistSnapshot({ ...snap, snippets: [...batch, ...snap.snippets] });
                  } else {
                    setMultiError("В файле не найдено валидных сниппетов (нужны name и script).");
                  }
                } catch (err) {
                  setMultiError(err instanceof Error ? err.message : String(err));
                } finally {
                  e.target.value = "";
                }
              }}
            />
            <Button size="sm" onClick={() => importInputRef.current?.click()}>
              Импорт JSON
            </Button>
          </div>
        </div>

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <div style={{ flex: "1 1 130px", minWidth: 0 }}>
            <Input
              aria-label="Папка сниппета"
              size="sm"
              value={newFolder}
              onValueChange={setNewFolder}
              placeholder="Папка (Custom)"
            />
          </div>
          <div style={{ flex: "1 1 150px", minWidth: 0 }}>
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
          <div style={{ flex: "1 1 130px", minWidth: 0 }}>
            <Input
              aria-label="Теги сниппета"
              size="sm"
              value={newTags}
              onValueChange={setNewTags}
              placeholder="Теги через запятую"
            />
          </div>
          <Button
            size="sm"
            variant="filled"
            onClick={async () => {
              const vaultId = defaultVaultId;
              if (!newName.trim() || !newScript.trim()) {
                setMultiError("Укажите название и команду сниппета.");
                return;
              }
              if (!vaultId) return;
              setMultiError(null);
              try {
                const tags = newTags
                  .split(",")
                  .map((t) => t.trim())
                  .filter(Boolean)
                  .slice(0, 10);
                await upsertSnippet({
                  id: editingSnippetId ?? undefined,
                  vaultId,
                  packageName: newFolder.trim() || "Custom",
                  name: newName.trim(),
                  script: newScript.trim(),
                  tags,
                });
                setEditingSnippetId(null);
                setNewName("");
                setNewScript("");
                setNewTags("");
              } catch (err) {
                setMultiError(err instanceof Error ? err.message : String(err));
              }
            }}
          >
            {editingSnippetId ? "Сохранить" : "Добавить"}
          </Button>
          {editingSnippetId && (
            <Button
              size="sm"
              onClick={() => {
                setEditingSnippetId(null);
                setNewName("");
                setNewScript("");
                setNewFolder("Custom");
                setNewTags("");
              }}
            >
              Отмена
            </Button>
          )}
        </div>

        {snippets.length > 0 && (
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
            <div style={{ flex: "1 1 170px", minWidth: 0 }}>
              <SearchField
                aria-label="Поиск сниппетов"
                size="sm"
                value={snippetQuery}
                onValueChange={setSnippetQuery}
                placeholder="Поиск сниппетов..."
              />
            </div>
            <Button
              size="sm"
              variant={folderFilter === "all" ? "filled" : "glass"}
              onClick={() => setFolderFilter("all")}
            >
              Все папки ({snippets.length})
            </Button>
            {folders.map((folder) => (
              <Button
                key={folder}
                size="sm"
                variant={folderFilter === folder ? "filled" : "glass"}
                onClick={() => setFolderFilter(folder)}
              >
                {folder}
              </Button>
            ))}
          </div>
        )}

        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {filteredSnippets.length === 0 ? (
            <div style={{ padding: 20, textAlign: "center", fontSize: 13, color: "var(--tvx-muted)" }}>
              {snippets.length === 0
                ? 'Сохранённых сниппетов пока нет. Добавьте шаблон команды с параметрами {{name=default}}.'
                : "По фильтру сниппеты не найдены."}
            </div>
          ) : (
            filteredSnippets.map((snip) => (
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
                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                    <span style={{ fontSize: 13.5, fontWeight: 600 }}>{snip.name}</span>
                    {snip.packageName && (
                      <span
                        style={{
                          fontSize: 10.5,
                          padding: "1px 6px",
                          borderRadius: 5,
                          background: "var(--tvx-subtle)",
                          color: "var(--tvx-muted)",
                        }}
                      >
                        {snip.packageName}
                      </span>
                    )}
                    {snip.tags.map((t) => (
                      <span key={t} style={{ fontSize: 10.5, color: "var(--tvx-text-secondary)" }}>
                        #{t}
                      </span>
                    ))}
                  </div>
                  <div style={{ fontFamily: "var(--tvx-mono)", fontSize: 12, color: "var(--tvx-accent)", overflowWrap: "anywhere", marginTop: 2 }}>
                    {snip.script}
                  </div>
                </div>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  <Button
                    size="sm"
                    onClick={() => {
                      setEditingSnippetId(snip.id);
                      setNewFolder(snip.packageName || "Custom");
                      setNewName(snip.name);
                      setNewScript(snip.script);
                      setNewTags(snip.tags.join(", "));
                    }}
                  >
                    Изм.
                  </Button>
                  <Button size="sm" onClick={() => setMultiCmd(renderSnippet(snip.script, hostTemplateContext, resolvedHostForTemplate))}>
                    В MultiExec
                  </Button>
                  <Button size="sm" variant="filled" onClick={() => launchSnippet(snip)}>
                    Запустить
                  </Button>
                  {confirmDeleteSnippetId === snip.id ? (
                    <>
                      <Button
                        size="sm"
                        destructive
                        variant="filled"
                        onClick={async () => {
                          setMultiError(null);
                          try {
                            await deleteSnippet(snip.id);
                            setConfirmDeleteSnippetId(null);
                          } catch (err) {
                            setMultiError(err instanceof Error ? err.message : String(err));
                          }
                        }}
                      >
                        Удалить
                      </Button>
                      <Button size="sm" onClick={() => setConfirmDeleteSnippetId(null)}>
                        Отмена
                      </Button>
                    </>
                  ) : (
                    <Button
                      size="sm"
                      destructive
                      aria-label={`Удалить сниппет ${snip.name}`}
                      onClick={() => setConfirmDeleteSnippetId(snip.id)}
                    >
                      ×
                    </Button>
                  )}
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
                  void handleRunMultiExec();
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
            onClick={() => void handleRunMultiExec()}
          >
            Выполнить ({activeSelectedIds.length})
          </Button>
          {multiResults.length > 0 && (
            <>
              <Button
                size="sm"
                onClick={() => {
                  const md = [
                    `# Отчёт MultiExec (${formatLocalDateStamp()})`,
                    `Команда: \`${multiCmd}\``,
                    "",
                    ...multiResults.map(
                      (r) =>
                        `## ${r.label} (${r.error ? `Error: ${r.error}` : `exit ${r.exitCode}, ${r.durationMs} мс`})\n\`\`\`text\n${r.stdout || r.stderr || r.error || ""}\n\`\`\``
                    ),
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
                const rendered = renderSnippet(
                  paramSnippet.script,
                  { ...hostTemplateContext, ...paramValues },
                  resolvedHostForTemplate
                );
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
            {extractSnippetParams(paramSnippet.script)
              .filter((p) => !Object.prototype.hasOwnProperty.call(hostTemplateContext, p.name))
              .map((p) => (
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
