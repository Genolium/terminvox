import { useEffect, useMemo, useState } from "react";
import { Button, Checkbox, Input, Modal, Select, Switch } from "glisse";
import {
  buildImportedEntities,
  getThemeById,
  parseOpenSshConfig,
  parsePuttyReg,
  resolveEffectiveHostConfig,
  TERMINVOX_THEMES,
  type EnvironmentKind,
  type HostConfig,
} from "@terminvox/core";
import { useTerminvoxStore } from "../store/useTerminvoxStore";
import { formatEnvVarsText, parseEnvVarsText } from "../utils/textHelpers";

export function HostEditorModal() {
  const hostModalOpen = useTerminvoxStore((s) => s.hostModalOpen);
  const hostModalInitialTab = useTerminvoxStore((s) => s.hostModalInitialTab);
  const editingHostId = useTerminvoxStore((s) => s.editingHostId);
  const closeHostModal = useTerminvoxStore((s) => s.closeHostModal);
  const snapshot = useTerminvoxStore((s) => s.snapshot);
  const upsertHost = useTerminvoxStore((s) => s.upsertHost);
  const deleteHost = useTerminvoxStore((s) => s.deleteHost);
  const persistSnapshot = useTerminvoxStore((s) => s.persistSnapshot);
  const openHostSession = useTerminvoxStore((s) => s.openHostSession);

  const existing = editingHostId ? snapshot.hosts.find((h) => h.id === editingHostId) : undefined;

  const [tab, setTab] = useState<"host" | "import">("host");
  const [label, setLabel] = useState("");
  const [address, setAddress] = useState("");
  const [port, setPort] = useState("22");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [identityId, setIdentityId] = useState<string>("");
  const [groupId, setGroupId] = useState<string>("");
  const [keyId, setKeyId] = useState<string>("");
  const [jumpHostId, setJumpHostId] = useState<string>("");
  const [themeId, setThemeId] = useState<string>("");
  const [startupSnippetId, setStartupSnippetId] = useState<string>("");
  const [keepAliveSec, setKeepAliveSec] = useState("15");
  const [tagsText, setTagsText] = useState("");
  const [notes, setNotes] = useState("");
  const [envVarsText, setEnvVarsText] = useState("");
  const [environment, setEnvironment] = useState<EnvironmentKind>("dev");
  const [legacyKex, setLegacyKex] = useState(false);
  const [agentForwarding, setAgentForwarding] = useState(false);
  const [importText, setImportText] = useState("");
  const [importResult, setImportResult] = useState<string | null>(null);
  const [skipDuplicates, setSkipDuplicates] = useState(true);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    if (!hostModalOpen) {
      setPassword("");
      setEnvVarsText("");
      setImportText("");
      return;
    }
    setTab(existing ? "host" : hostModalInitialTab);
    setImportResult(null);
    setSaveError(null);
    setConfirmDelete(false);
    setSkipDuplicates(true);
    if (existing) {
      setLabel(existing.label);
      setAddress(existing.address);
      setPort(String(existing.port));
      setUsername(existing.username ?? "");
      setPassword(existing.password ?? "");
      setIdentityId(existing.identityId ?? "");
      setGroupId(existing.groupId ?? "");
      setKeyId(existing.keyId ?? "");
      setJumpHostId(existing.jumpHostId ?? "");
      setThemeId(existing.themeId ?? "");
      setStartupSnippetId(existing.startupSnippetId ?? "");
      setKeepAliveSec(String(existing.keepAliveSec ?? 15));
      setTagsText(existing.tags.join(", "));
      setNotes(existing.notes ?? "");
      setEnvVarsText(formatEnvVarsText(existing.envVars));
      setEnvironment(existing.environment);
      setLegacyKex(existing.legacyKex);
      setAgentForwarding(existing.agentForwarding);
    } else {
      setLabel("");
      setAddress("");
      setPort("22");
      setUsername("");
      setPassword("");
      setIdentityId("");
      setGroupId("");
      setKeyId("");
      setJumpHostId("");
      setThemeId("");
      setStartupSnippetId("");
      setKeepAliveSec("15");
      setTagsText("");
      setNotes("");
      setEnvVarsText("");
      setEnvironment("dev");
      setLegacyKex(false);
      setAgentForwarding(false);
    }
  }, [hostModalOpen, hostModalInitialTab, existing?.id]);

  const groupsMap = useMemo(
    () => new Map(snapshot.groups.filter((g) => !g.deleted).map((g) => [g.id, g])),
    [snapshot.groups]
  );
  const idsMap = useMemo(
    () => new Map(snapshot.identities.filter((i) => !i.deleted).map((i) => [i.id, i])),
    [snapshot.identities]
  );
  const keysMap = useMemo(
    () => new Map(snapshot.keys.filter((k) => !k.deleted).map((k) => [k.id, k])),
    [snapshot.keys]
  );
  const hostsMap = useMemo(
    () => new Map(snapshot.hosts.filter((h) => !h.deleted).map((h) => [h.id, h])),
    [snapshot.hosts]
  );

  const selectedGroup = groupId ? groupsMap.get(groupId) : undefined;
  const selectedIdentity = identityId ? idsMap.get(identityId) : undefined;
  const resolvedThemePreview = useMemo(
    () => getThemeById(themeId || selectedGroup?.themeId || snapshot.defaultThemeId, snapshot.customThemes),
    [themeId, selectedGroup?.themeId, snapshot.defaultThemeId, snapshot.customThemes]
  );

  const effectivePreview = useMemo(() => {
    const vaultId = existing?.vaultId ?? snapshot.vaults[0]?.id ?? "vault_personal";
    const parsedPort = /^\d+$/.test(port.trim()) ? Number.parseInt(port.trim(), 10) : 22;
    const draftHost: HostConfig = {
      id: existing?.id ?? "__draft__",
      vaultId,
      groupId: groupId || null,
      label: label.trim() || "draft",
      address: address.trim() || "host",
      port: parsedPort >= 1 && parsedPort <= 65535 ? parsedPort : 22,
      protocol: existing?.protocol ?? "ssh",
      environment,
      tags: [],
      notes: "",
      username: username.trim() || undefined,
      password: password || undefined,
      identityId: identityId || undefined,
      keyId: keyId || undefined,
      jumpHostId: jumpHostId || undefined,
      themeId: themeId || undefined,
      startupSnippetId: startupSnippetId || undefined,
      legacyKex,
      agentForwarding,
      keepAliveSec: 15,
      updatedAt: 0,
      hlc: "0:0:desktop",
    };
    const eff = resolveEffectiveHostConfig(draftHost, groupsMap, idsMap, keysMap, snapshot.defaultThemeId);
    const keyObj = eff.keyId ? keysMap.get(eff.keyId) : undefined;
    const jumpObj = eff.jumpHostId ? hostsMap.get(eff.jumpHostId) : undefined;
    const themeObj = getThemeById(eff.themeId, snapshot.customThemes);
    const authLabel = keyObj
      ? `Ключ: ${keyObj.label}${eff.inheritedFrom.keyId && eff.inheritedFrom.keyId !== "host" ? ` (из ${eff.inheritedFrom.keyId})` : ""}`
      : eff.password
        ? eff.inheritedFrom.identityId && !password
          ? `Пароль Identity (${idsMap.get(eff.inheritedFrom.identityId)?.label ?? eff.inheritedFrom.identityId})`
          : "Пароль"
        : "Интерактивно / агент";
    return {
      endpoint: `${eff.username}@${draftHost.address}:${draftHost.port}`,
      userSource:
        eff.inheritedFrom.username && eff.inheritedFrom.username !== "host" ? eff.inheritedFrom.username : null,
      authLabel,
      jumpLabel: jumpObj?.label ?? null,
      jumpSource:
        eff.inheritedFrom.jumpHostId && eff.inheritedFrom.jumpHostId !== "host"
          ? eff.inheritedFrom.jumpHostId
          : null,
      themeName: themeObj.name,
      envVarCount: Object.keys(parseEnvVarsText(envVarsText).envVars ?? {}).length,
    };
  }, [
    existing,
    snapshot.vaults,
    snapshot.defaultThemeId,
    snapshot.customThemes,
    groupId,
    label,
    address,
    port,
    environment,
    username,
    password,
    identityId,
    keyId,
    jumpHostId,
    themeId,
    startupSnippetId,
    envVarsText,
    legacyKex,
    agentForwarding,
    groupsMap,
    idsMap,
    keysMap,
    hostsMap,
  ]);

  const parsedImportPreview = useMemo(() => {
    const raw = importText.trim();
    if (!raw) return null;
    try {
      const drafts = raw.includes("[HKEY_") ? parsePuttyReg(raw) : parseOpenSshConfig(raw);
      const existingKeys = new Set(
        snapshot.hosts
          .filter((h) => !h.deleted)
          .map((h) => `${h.address.toLowerCase()}:${h.port}`)
      );
      let duplicateCount = 0;
      for (const d of drafts) {
        if (existingKeys.has(`${d.address.toLowerCase()}:${d.port ?? 22}`)) {
          duplicateCount += 1;
        }
      }
      return { total: drafts.length, duplicateCount };
    } catch {
      return null;
    }
  }, [importText, snapshot.hosts]);

  const handleSave = async () => {
    const cleanLabel = label.trim();
    const cleanAddr = address.trim();
    if (!cleanLabel || !cleanAddr) {
      setSaveError("Укажите название и адрес хоста.");
      return;
    }
    if (/[\x00-\x1f\x7f-\x9f\u2028\u2029\s]/.test(cleanAddr) || cleanAddr.startsWith("-")) {
      setSaveError("Адрес хоста не должен содержать пробелов, управляющих символов или начинаться с «-».");
      return;
    }
    const portStr = port.trim();
    if (!/^\d+$/.test(portStr)) {
      setSaveError("Порт SSH должен быть целым числом от 1 до 65535.");
      return;
    }
    const parsedPort = Number.parseInt(portStr, 10);
    if (parsedPort < 1 || parsedPort > 65535) {
      setSaveError("Порт SSH должен быть в диапазоне 1–65535.");
      return;
    }
    const keepStr = keepAliveSec.trim();
    let parsedKeepAlive = 15;
    if (keepStr !== "") {
      if (!/^\d+$/.test(keepStr)) {
        setSaveError("KeepAlive должен быть целым числом от 0 до 3600 секунд.");
        return;
      }
      parsedKeepAlive = Number.parseInt(keepStr, 10);
      if (parsedKeepAlive < 0 || parsedKeepAlive > 3600) {
        setSaveError("KeepAlive должен быть в диапазоне 0–3600 секунд.");
        return;
      }
    }
    const envParsed = parseEnvVarsText(envVarsText);
    if (envParsed.error) {
      setSaveError(envParsed.error);
      return;
    }
    const tags = tagsText
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean)
      .slice(0, 20);
    setSaveError(null);
    try {
      const saved = await upsertHost({
        id: existing?.id,
        label: cleanLabel,
        address: cleanAddr,
        port: parsedPort,
        username: username.trim() || undefined,
        password: password || undefined,
        identityId: identityId || undefined,
        groupId: groupId || null,
        keyId: keyId || undefined,
        jumpHostId: jumpHostId || undefined,
        themeId: themeId || undefined,
        startupSnippetId: startupSnippetId || undefined,
        keepAliveSec: parsedKeepAlive,
        tags,
        notes: notes.trim(),
        envVars: envParsed.envVars,
        environment,
        legacyKex,
        agentForwarding,
      });
      closeHostModal();
      if (!existing) {
        await openHostSession(saved);
      }
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleImportText = async () => {
    setSaveError(null);
    setImportResult(null);
    try {
      const drafts = importText.includes("[HKEY_") ? parsePuttyReg(importText) : parseOpenSshConfig(importText);
      if (drafts.length === 0) {
        setImportResult("Не найдено записей Host в формате OpenSSH config или PuTTY .reg");
        return;
      }
      const existingKeys = new Set(
        snapshot.hosts
          .filter((h) => !h.deleted)
          .map((h) => `${h.address.toLowerCase()}:${h.port}`)
      );
      const filteredDrafts = skipDuplicates
        ? drafts.filter((d) => !existingKeys.has(`${d.address.toLowerCase()}:${d.port ?? 22}`))
        : drafts;
      const skippedCount = drafts.length - filteredDrafts.length;
      if (filteredDrafts.length === 0) {
        setImportResult(`Все найденные записи (${skippedCount}) уже есть в сейфе.`);
        return;
      }
      const { hosts, tunnels } = buildImportedEntities(filteredDrafts, snapshot.vaults[0]?.id ?? "vault_personal", groupId || null);
      await persistSnapshot({
        ...snapshot,
        hosts: [...hosts, ...snapshot.hosts],
        tunnels: [...tunnels, ...snapshot.tunnels],
      });
      const skipSuffix = skippedCount > 0 ? ` (пропущено дубликатов: ${skippedCount})` : "";
      setImportResult(`Импортировано хостов: ${hosts.length}, туннелей: ${tunnels.length}${skipSuffix}`);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <Modal
      open={hostModalOpen}
      onOpenChange={(open) => {
        if (!open) closeHostModal();
      }}
      title={existing ? `Настройка: ${existing.label}` : "Добавить сервер / Импорт"}
      size="sm"
      footer={
        tab === "host" ? (
          <div style={{ display: "flex", justifyContent: "space-between", width: "100%", gap: 8, flexWrap: "wrap" }}>
            {existing ? (
              confirmDelete ? (
                <div style={{ display: "flex", gap: 6 }}>
                  <Button
                    destructive
                    variant="filled"
                    onClick={async () => {
                      try {
                        await deleteHost(existing.id);
                        setConfirmDelete(false);
                        closeHostModal();
                      } catch (err) {
                        setSaveError(err instanceof Error ? err.message : String(err));
                      }
                    }}
                  >
                    Подтвердить удаление
                  </Button>
                  <Button onClick={() => setConfirmDelete(false)}>Отмена</Button>
                </div>
              ) : (
                <Button destructive onClick={() => setConfirmDelete(true)}>
                  Удалить
                </Button>
              )
            ) : (
              <span />
            )}
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <Button onClick={closeHostModal}>Отмена</Button>
              <Button variant="filled" onClick={() => void handleSave()}>
                {existing ? "Сохранить" : "Сохранить и подключиться"}
              </Button>
            </div>
          </div>
        ) : (
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <Button onClick={closeHostModal}>Закрыть</Button>
            <Button variant="filled" onClick={() => void handleImportText()}>
              Импортировать
            </Button>
          </div>
        )
      }
    >
      <div style={{ display: "flex", gap: 8, marginBottom: 14, flexWrap: "wrap" }}>
        <Button size="sm" variant={tab === "host" ? "filled" : "glass"} onClick={() => setTab("host")}>
          Параметры хоста
        </Button>
        <Button size="sm" variant={tab === "import" ? "filled" : "glass"} onClick={() => setTab("import")}>
          Импорт SSH Config / PuTTY
        </Button>
      </div>

      {tab === "host" ? (
        <div className="tvx-modal-grid">
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <label htmlFor="h-label" style={{ fontSize: 12, color: "var(--tvx-muted)" }}>Название</label>
            <Input id="h-label" value={label} onValueChange={setLabel} placeholder="prod-app-01" />
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <label htmlFor="h-addr" style={{ fontSize: 12, color: "var(--tvx-muted)" }}>Адрес (IP / FQDN)</label>
            <Input id="h-addr" value={address} onValueChange={setAddress} placeholder="10.24.0.10" />
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <label htmlFor="h-port" style={{ fontSize: 12, color: "var(--tvx-muted)" }}>Порт SSH</label>
            <Input id="h-port" value={port} onValueChange={setPort} placeholder="22" />
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <label htmlFor="h-user" style={{ fontSize: 12, color: "var(--tvx-muted)" }}>
              Пользователь ({selectedIdentity?.username || selectedGroup?.username ? `наследует: ${selectedIdentity?.username || selectedGroup?.username}` : "или наследуется"})
            </label>
            <Input
              id="h-user"
              value={username}
              onValueChange={setUsername}
              placeholder={selectedIdentity?.username || selectedGroup?.username || "deploy"}
            />
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <label htmlFor="h-pass" style={{ fontSize: 12, color: "var(--tvx-muted)" }}>Пароль / Passphrase</label>
            <Input id="h-pass" type="password" value={password} onValueChange={setPassword} placeholder="Необязательно при ключе" />
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <label htmlFor="h-group" style={{ fontSize: 12, color: "var(--tvx-muted)" }}>Группа (наследование)</label>
            <Select
              id="h-group"
              aria-label="Группа"
              value={groupId}
              onValueChange={setGroupId}
              items={[
                { value: "", label: "Без группы" },
                ...snapshot.groups.filter((g) => !g.deleted).map((g) => ({ value: g.id, label: g.name })),
              ]}
            />
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <label htmlFor="h-ident" style={{ fontSize: 12, color: "var(--tvx-muted)" }}>Identity (профиль входа)</label>
            <Select
              id="h-ident"
              aria-label="Identity"
              value={identityId}
              onValueChange={setIdentityId}
              items={[
                { value: "", label: "Не выбрано / Из группы" },
                ...snapshot.identities.filter((i) => !i.deleted).map((i) => ({ value: i.id, label: `${i.label} (${i.username})` })),
              ]}
            />
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <label htmlFor="h-key" style={{ fontSize: 12, color: "var(--tvx-muted)" }}>SSH-ключ из Keychain</label>
            <Select
              id="h-key"
              aria-label="SSH-ключ"
              value={keyId}
              onValueChange={setKeyId}
              items={[
                { value: "", label: "Наследовать / По умолчанию" },
                ...snapshot.keys.filter((k) => !k.deleted).map((k) => ({ value: k.id, label: k.label })),
              ]}
            />
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <label htmlFor="h-jump" style={{ fontSize: 12, color: "var(--tvx-muted)" }}>Jump Host (Бастион)</label>
            <Select
              id="h-jump"
              aria-label="Jump Host"
              value={jumpHostId}
              onValueChange={setJumpHostId}
              items={[
                { value: "", label: "Прямое подключение" },
                ...snapshot.hosts
                  .filter((h) => !h.deleted && h.id !== existing?.id)
                  .map((h) => ({ value: h.id, label: h.label })),
              ]}
            />
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <label htmlFor="h-env" style={{ fontSize: 12, color: "var(--tvx-muted)" }}>Контур безопасности</label>
            <Select
              id="h-env"
              aria-label="Контур"
              value={environment}
              onValueChange={(v) => setEnvironment(v as EnvironmentKind)}
              items={[
                { value: "prod", label: "Production (защита)" },
                { value: "staging", label: "Staging" },
                { value: "dev", label: "Development" },
              ]}
            />
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <label htmlFor="h-theme" style={{ fontSize: 12, color: "var(--tvx-muted)" }}>Цветовая тема терминала</label>
            <Select
              id="h-theme"
              aria-label="Тема терминала"
              value={themeId}
              onValueChange={setThemeId}
              items={[
                { value: "", label: "Наследовать / Глобальная" },
                ...snapshot.customThemes.map((t) => ({ value: t.id, label: `${t.name} (iTerm)` })),
                ...TERMINVOX_THEMES.map((t) => ({ value: t.id, label: t.name })),
              ]}
            />
            <div style={{ display: "flex", alignItems: "center", gap: 4, marginTop: 2 }}>
              <span style={{ fontSize: 10.5, color: "var(--tvx-muted)" }}>{resolvedThemePreview.name}:</span>
              {[
                resolvedThemePreview.background,
                resolvedThemePreview.foreground,
                resolvedThemePreview.red,
                resolvedThemePreview.green,
                resolvedThemePreview.blue,
                resolvedThemePreview.cyan,
              ].map((hex, i) => (
                <span
                  key={i}
                  style={{
                    width: 12,
                    height: 6,
                    borderRadius: 2,
                    background: hex,
                    border: "1px solid var(--tvx-border)",
                  }}
                />
              ))}
            </div>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <label htmlFor="h-keepalive" style={{ fontSize: 12, color: "var(--tvx-muted)" }}>KeepAlive (сек, 0–3600)</label>
            <Input id="h-keepalive" value={keepAliveSec} onValueChange={setKeepAliveSec} placeholder="15" />
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <label htmlFor="h-startup-snip" style={{ fontSize: 12, color: "var(--tvx-muted)" }}>Стартовый сниппет при входе</label>
            <Select
              id="h-startup-snip"
              aria-label="Стартовый сниппет"
              value={startupSnippetId}
              onValueChange={setStartupSnippetId}
              items={[
                { value: "", label: "Не запускать" },
                ...snapshot.snippets.filter((s) => !s.deleted).map((s) => ({ value: s.id, label: s.name })),
              ]}
            />
          </div>
          <div style={{ gridColumn: "1 / -1", display: "flex", flexDirection: "column", gap: 4 }}>
            <label htmlFor="h-tags" style={{ fontSize: 12, color: "var(--tvx-muted)" }}>Теги (через запятую)</label>
            <Input
              id="h-tags"
              value={tagsText}
              onValueChange={setTagsText}
              placeholder="k8s, eu-west, bastion"
            />
          </div>
          <div style={{ gridColumn: "1 / -1", display: "flex", flexDirection: "column", gap: 4 }}>
            <label htmlFor="h-notes" style={{ fontSize: 12, color: "var(--tvx-muted)" }}>Заметки</label>
            <Input
              id="h-notes"
              value={notes}
              onValueChange={setNotes}
              placeholder="Назначение узла, график обслуживания..."
            />
          </div>
          <div style={{ gridColumn: "1 / -1", display: "flex", flexDirection: "column", gap: 4 }}>
            <label htmlFor="h-envvars" style={{ fontSize: 12, color: "var(--tvx-muted)" }}>
              Переменные окружения (SetEnv, KEY=VALUE построчно)
            </label>
            <textarea
              id="h-envvars"
              rows={3}
              value={envVarsText}
              onChange={(e) => setEnvVarsText(e.target.value)}
              placeholder={"APP_ENV=production\nLANG=en_US.UTF-8"}
              style={{
                width: "100%",
                padding: 8,
                borderRadius: 10,
                border: "1px solid var(--tvx-border)",
                background: "var(--tvx-bg)",
                color: "var(--tvx-text)",
                fontFamily: "var(--tvx-mono)",
                fontSize: 12,
              }}
            />
          </div>
          {saveError && (
            <div role="alert" style={{ gridColumn: "1 / -1", fontSize: 12.5, color: "var(--tvx-danger)" }}>
              {saveError}
            </div>
          )}
          <div style={{ gridColumn: "1 / -1", display: "flex", justifyContent: "space-between", paddingTop: 6 }}>
            <span style={{ fontSize: 12.5 }}>Legacy KEX (Cisco/MikroTik sha1/cbc)</span>
            <Switch aria-label="Legacy KEX" checked={legacyKex} onCheckedChange={setLegacyKex} />
          </div>
          <div style={{ gridColumn: "1 / -1", display: "flex", justifyContent: "space-between" }}>
            <span style={{ fontSize: 12.5 }}>SSH Agent Forwarding</span>
            <Switch aria-label="Agent Forwarding" checked={agentForwarding} onCheckedChange={setAgentForwarding} />
          </div>
          <div
            style={{
              gridColumn: "1 / -1",
              padding: "10px 12px",
              borderRadius: 10,
              border: "1px solid var(--tvx-border-soft)",
              background: "var(--tvx-surface)",
              fontSize: 11.5,
              display: "flex",
              flexDirection: "column",
              gap: 3,
            }}
          >
            <div style={{ color: "var(--tvx-muted)", fontWeight: 600 }}>Итоговая конфигурация (с учётом наследования)</div>
            <div style={{ fontFamily: "var(--tvx-mono)", color: "var(--tvx-accent)", overflowWrap: "anywhere" }}>
              {effectivePreview.endpoint}
              {effectivePreview.userSource ? ` (user из ${effectivePreview.userSource})` : ""}
            </div>
            <div style={{ color: "var(--tvx-text-secondary)" }}>
              Аутентификация: {effectivePreview.authLabel}
              {effectivePreview.jumpLabel
                ? ` · Бастион: ${effectivePreview.jumpLabel}${effectivePreview.jumpSource ? ` (из ${effectivePreview.jumpSource})` : ""}`
                : ""}
              {` · Тема: ${effectivePreview.themeName}`}
              {effectivePreview.envVarCount > 0 ? ` · SetEnv: ${effectivePreview.envVarCount}` : ""}
            </div>
          </div>
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <label htmlFor="ssh-import-area" style={{ fontSize: 12.5, color: "var(--tvx-muted)" }}>
            Вставьте содержимое `~/.ssh/config` или экспорта PuTTY `.reg`:
          </label>
          <textarea
            id="ssh-import-area"
            value={importText}
            onChange={(e) => setImportText(e.target.value)}
            rows={9}
            style={{
              width: "100%",
              padding: 10,
              borderRadius: 10,
              border: "1px solid var(--tvx-border)",
              background: "var(--tvx-bg)",
              color: "var(--tvx-text)",
              fontFamily: "var(--tvx-mono)",
              fontSize: 12,
            }}
            placeholder={"Host prod-edge\n  HostName 10.24.0.10\n  User deploy\n  Port 2222"}
          />
          {parsedImportPreview && (
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap", fontSize: 12 }}>
              <span style={{ color: "var(--tvx-text-secondary)" }}>
                Найдено: {parsedImportPreview.total} · Уже в сейфе: {parsedImportPreview.duplicateCount}
              </span>
              <label style={{ display: "inline-flex", alignItems: "center", gap: 6, cursor: "pointer" }}>
                <Checkbox checked={skipDuplicates} onCheckedChange={setSkipDuplicates} />
                <span>Пропустить существующие (address:port)</span>
              </label>
            </div>
          )}
          {saveError && (
            <div role="alert" style={{ fontSize: 12.5, color: "var(--tvx-danger)" }}>
              {saveError}
            </div>
          )}
          {importResult && <div role="status" style={{ fontSize: 12.5, color: "var(--tvx-emerald)" }}>{importResult}</div>}
        </div>
      )}
    </Modal>
  );
}
