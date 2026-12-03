import { useEffect, useState } from "react";
import { Button, Input, Modal, Select, Switch } from "glisse";
import { buildImportedEntities, parseOpenSshConfig, parsePuttyReg, TERMINVOX_THEMES, type EnvironmentKind } from "@terminvox/core";
import { useTerminvoxStore } from "../store/useTerminvoxStore";

export function HostEditorModal() {
  const hostModalOpen = useTerminvoxStore((s) => s.hostModalOpen);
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
  const [tagsText, setTagsText] = useState("");
  const [notes, setNotes] = useState("");
  const [environment, setEnvironment] = useState<EnvironmentKind>("dev");
  const [legacyKex, setLegacyKex] = useState(false);
  const [agentForwarding, setAgentForwarding] = useState(false);
  const [importText, setImportText] = useState("");
  const [importResult, setImportResult] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    if (!hostModalOpen) return;
    setTab("host");
    setImportResult(null);
    setSaveError(null);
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
      setTagsText(existing.tags.join(", "));
      setNotes(existing.notes ?? "");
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
      setTagsText("");
      setNotes("");
      setEnvironment("dev");
      setLegacyKex(false);
      setAgentForwarding(false);
    }
  }, [hostModalOpen, existing?.id]);

  const handleSave = async () => {
    if (!label.trim() || !address.trim()) {
      setSaveError("Укажите название и адрес хоста.");
      return;
    }
    const rawPort = Number.parseInt(port, 10);
    const clampedPort = Number.isFinite(rawPort) ? Math.min(65535, Math.max(1, rawPort)) : 22;
    const tags = tagsText
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean)
      .slice(0, 20);
    setSaveError(null);
    try {
      const saved = await upsertHost({
        id: existing?.id,
        label: label.trim(),
        address: address.trim(),
        port: clampedPort,
        username: username.trim() || undefined,
        password: password || undefined,
        identityId: identityId || undefined,
        groupId: groupId || null,
        keyId: keyId || undefined,
        jumpHostId: jumpHostId || undefined,
        themeId: themeId || undefined,
        tags,
        notes: notes.trim(),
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
    try {
      const drafts = importText.includes("[HKEY_") ? parsePuttyReg(importText) : parseOpenSshConfig(importText);
      if (drafts.length === 0) {
        setImportResult("Не найдено записей Host в формате OpenSSH config или PuTTY .reg");
        return;
      }
      const { hosts, tunnels } = buildImportedEntities(drafts, snapshot.vaults[0].id, groupId || null);
      await persistSnapshot({
        ...snapshot,
        hosts: [...hosts, ...snapshot.hosts],
        tunnels: [...tunnels, ...snapshot.tunnels],
      });
      setImportResult(`Импортировано хостов: ${hosts.length}, туннелей: ${tunnels.length}`);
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
              <Button
                destructive
                onClick={async () => {
                  try {
                    await deleteHost(existing.id);
                    closeHostModal();
                  } catch (err) {
                    setSaveError(err instanceof Error ? err.message : String(err));
                  }
                }}
              >
                Удалить
              </Button>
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
            <label htmlFor="h-user" style={{ fontSize: 12, color: "var(--tvx-muted)" }}>Пользователь (или наследуется)</label>
            <Input id="h-user" value={username} onValueChange={setUsername} placeholder="deploy" />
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
          {saveError && (
            <div style={{ gridColumn: "1 / -1", fontSize: 12.5, color: "var(--tvx-danger)" }}>{saveError}</div>
          )}
          <div style={{ gridColumn: "1 / -1", display: "flex", justifyContent: "space-between", paddingTop: 6 }}>
            <span style={{ fontSize: 12.5 }}>Legacy KEX (Cisco/MikroTik sha1/cbc)</span>
            <Switch aria-label="Legacy KEX" checked={legacyKex} onCheckedChange={setLegacyKex} />
          </div>
          <div style={{ gridColumn: "1 / -1", display: "flex", justifyContent: "space-between" }}>
            <span style={{ fontSize: 12.5 }}>SSH Agent Forwarding</span>
            <Switch aria-label="Agent Forwarding" checked={agentForwarding} onCheckedChange={setAgentForwarding} />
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
          {importResult && <div style={{ fontSize: 12.5, color: "var(--tvx-emerald)" }}>{importResult}</div>}
        </div>
      )}
    </Modal>
  );
}
