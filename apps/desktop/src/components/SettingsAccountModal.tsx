import { useMemo, useState } from "react";
import { Button, Input, Modal, SearchField, SegmentedControl, Select, Switch } from "glisse";
import {
  mergeVaultSnapshots,
  parseItermColorsXml,
  parseSafeJson,
  randomUuid,
  TERMINVOX_THEMES,
  VaultSnapshotSchema,
  type HostConfig,
  type TerminalTheme,
} from "@terminvox/core";
import { normalizeGatewayUrl } from "@terminvox/transport";
import { DEFAULT_VOXAI_MODELS, formatLocalDateStamp, isMixedContentBlocked, useTerminvoxStore, type SettingsTab } from "../store/useTerminvoxStore";

function formatAuditTimestamp(ts: number): string {
  try {
    return new Intl.DateTimeFormat("ru-RU", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      timeZoneName: "shortOffset",
    }).format(new Date(ts));
  } catch {
    return new Date(ts).toLocaleString("ru-RU");
  }
}

export function SettingsAccountModal() {
  const settingsOpen = useTerminvoxStore((s) => s.settingsOpen);
  const settingsTab = useTerminvoxStore((s) => s.settingsTab);
  const openSettings = useTerminvoxStore((s) => s.openSettings);
  const closeSettings = useTerminvoxStore((s) => s.closeSettings);

  const authUser = useTerminvoxStore((s) => s.authUser);
  const authDevices = useTerminvoxStore((s) => s.authDevices);
  const auditLogs = useTerminvoxStore((s) => s.auditLogs);
  const refreshAuditLogs = useTerminvoxStore((s) => s.refreshAuditLogs);
  const registerAccount = useTerminvoxStore((s) => s.registerAccount);
  const loginAccount = useTerminvoxStore((s) => s.loginAccount);
  const logoutAccount = useTerminvoxStore((s) => s.logoutAccount);
  const revokeAuthSession = useTerminvoxStore((s) => s.revokeAuthSession);
  const logoutOtherDevices = useTerminvoxStore((s) => s.logoutOtherDevices);

  const syncServerUrl = useTerminvoxStore((s) => s.syncServerUrl);
  const setSyncServerUrl = useTerminvoxStore((s) => s.setSyncServerUrl);
  const syncNow = useTerminvoxStore((s) => s.syncNow);
  const syncStatus = useTerminvoxStore((s) => s.syncStatus);
  const gatewayOnline = useTerminvoxStore((s) => s.gatewayOnline);
  const gatewayError = useTerminvoxStore((s) => s.gatewayError);
  const refreshGatewayHealth = useTerminvoxStore((s) => s.refreshGatewayHealth);

  const masterKey = useTerminvoxStore((s) => s.masterKey);
  const initializeVaultWithPassword = useTerminvoxStore((s) => s.initializeVaultWithPassword);
  const resetLocalVault = useTerminvoxStore((s) => s.resetLocalVault);
  const autoLockMinutes = useTerminvoxStore((s) => s.autoLockMinutes);
  const setAutoLockMinutes = useTerminvoxStore((s) => s.setAutoLockMinutes);

  const snapshot = useTerminvoxStore((s) => s.snapshot);
  const persistSnapshot = useTerminvoxStore((s) => s.persistSnapshot);
  const setDefaultTheme = useTerminvoxStore((s) => s.setDefaultTheme);
  const addCustomTheme = useTerminvoxStore((s) => s.addCustomTheme);
  const terminalFontSize = useTerminvoxStore((s) => s.terminalFontSize);
  const setTerminalFontSize = useTerminvoxStore((s) => s.setTerminalFontSize);
  const cursorBlink = useTerminvoxStore((s) => s.cursorBlink);
  const setCursorBlink = useTerminvoxStore((s) => s.setCursorBlink);
  const terminalSyntaxHighlight = useTerminvoxStore((s) => s.terminalSyntaxHighlight);
  const setTerminalSyntaxHighlight = useTerminvoxStore((s) => s.setTerminalSyntaxHighlight);

  const voxAiConfig = useTerminvoxStore((s) => s.voxAiConfig);
  const setVoxAiConfig = useTerminvoxStore((s) => s.setVoxAiConfig);

  // Account auth sub-form when local
  const [authMode, setAuthMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("");
  const [pass, setPass] = useState("");
  const [feedback, setFeedback] = useState<string | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [checkingServer, setCheckingServer] = useState(false);
  const [busy, setBusy] = useState(false);

  // Security password form
  const [newMasterPw, setNewMasterPw] = useState("");
  const [confirmReset, setConfirmReset] = useState(false);

  // Theme search + iTerm2 import
  const [themeQuery, setThemeQuery] = useState("");
  const [itermName, setItermName] = useState("");
  const [itermXml, setItermXml] = useState("");

  // Cloud JSON import
  const [cloudJson, setCloudJson] = useState("");
  const [cloudMsg, setCloudMsg] = useState<string | null>(null);

  const allThemes: TerminalTheme[] = useMemo(
    () => [...snapshot.customThemes, ...TERMINVOX_THEMES],
    [snapshot.customThemes]
  );

  const filteredThemes = useMemo(() => {
    const q = themeQuery.trim().toLowerCase();
    if (!q) return allThemes;
    return allThemes.filter(
      (t) => t.name.toLowerCase().includes(q) || t.category.includes(q) || t.id.toLowerCase().includes(q)
    );
  }, [allThemes, themeQuery]);

  const handleAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    setAuthError(null);
    const trimmedEmail = email.trim();
    if (!trimmedEmail || !pass) {
      setAuthError("Введите email и пароль аккаунта.");
      return;
    }
    if (authMode === "register" && pass.length < 6) {
      setAuthError("Пароль должен содержать не менее 6 символов.");
      return;
    }
    setBusy(true);
    try {
      if (authMode === "register") {
        await registerAccount(trimmedEmail, pass);
        setFeedback("Аккаунт создан и подключён.");
      } else {
        await loginAccount(trimmedEmail, pass);
        setFeedback("Вход выполнен.");
      }
      setPass("");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Ошибка входа";
      if (/failed to fetch|networkerror|load failed|timed out|abort/i.test(msg)) {
        setAuthError(
          `Не удалось подключиться к серверу ${syncServerUrl || "VoxSync"}. Проверьте адрес, порт и доступность шлюза.`
        );
      } else {
        setAuthError(msg);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleExportBackup = () => {
    const data = JSON.stringify(snapshot, null, 2);
    const blob = new Blob([data], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `terminvox-backup-${formatLocalDateStamp()}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleImportBackupFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const raw = await file.text();
      const imported = parseSafeJson(raw, VaultSnapshotSchema);
      const merged = mergeVaultSnapshots(snapshot, imported);
      await persistSnapshot(merged);
      setFeedback(`Резервная копия импортирована (хостов: ${merged.hosts.filter((h) => !h.deleted).length}).`);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : "Неверный формат файла резервной копии.");
    } finally {
      e.target.value = "";
    }
  };

  const handleImportCloudInventory = async () => {
    setCloudMsg(null);
    if (!cloudJson.trim()) return;
    try {
      const parsed = parseSafeJson<Record<string, unknown>>(cloudJson);
      if (!parsed || typeof parsed !== "object") {
        throw new Error("Ожидается JSON-объект или массив инвентаря.");
      }
      const now = Date.now();
      const imported: HostConfig[] = [];

      // Tailscale `tailscale status --json` format
      if (parsed.Peer && typeof parsed.Peer === "object") {
        for (const peer of Object.values(parsed.Peer as Record<string, Record<string, unknown>>)) {
          const ips = Array.isArray(peer.TailscaleIPs) ? (peer.TailscaleIPs as string[]) : [];
          const dns = typeof peer.DNSName === "string" ? peer.DNSName.replace(/\.$/, "") : "";
          const hostName = typeof peer.HostName === "string" ? peer.HostName : dns;
          if (ips[0] || dns) {
            imported.push({
              id: `host_${randomUuid().slice(0, 8)}`,
              vaultId: snapshot.vaults[0].id,
              groupId: null,
              label: hostName || ips[0],
              address: ips[0] || dns,
              port: 22,
              protocol: "ssh",
              environment: "dev",
              osHint: typeof peer.OS === "string" ? peer.OS : undefined,
              tags: ["tailscale"],
              notes: dns ? `Tailscale: ${dns}` : "",
              legacyKex: false,
              agentForwarding: false,
              keepAliveSec: 15,
              updatedAt: now,
              hlc: `${now}:0:desktop`,
            });
          }
        }
      }

      // Generic array (AWS / DigitalOcean / Hetzner instances)
      const list = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed.servers)
          ? parsed.servers
          : Array.isArray(parsed.droplets)
            ? parsed.droplets
            : Array.isArray(parsed.Reservations)
              ? (parsed.Reservations as Array<{ Instances?: unknown[] }>).flatMap((r) => r.Instances ?? [])
              : [];

      for (const rawItem of list as Array<Record<string, unknown>>) {
        const ip =
          (typeof rawItem.PublicIpAddress === "string" && rawItem.PublicIpAddress) ||
          (typeof rawItem.PrivateIpAddress === "string" && rawItem.PrivateIpAddress) ||
          (typeof rawItem.ip === "string" && rawItem.ip) ||
          (typeof rawItem.address === "string" && rawItem.address) ||
          "";
        const label =
          (typeof rawItem.name === "string" && rawItem.name) ||
          (typeof rawItem.InstanceId === "string" && rawItem.InstanceId) ||
          ip;
        if (ip) {
          imported.push({
            id: `host_${randomUuid().slice(0, 8)}`,
            vaultId: snapshot.vaults[0].id,
            groupId: null,
            label: String(label),
            address: ip,
            port: 22,
            protocol: "ssh",
            environment: "prod",
            tags: ["cloud-import"],
            notes: "",
            legacyKex: false,
            agentForwarding: false,
            keepAliveSec: 15,
            updatedAt: now,
            hlc: `${now}:0:desktop`,
          });
        }
      }

      if (imported.length === 0) {
        setCloudMsg("Не найдено хостов в JSON (поддерживается Tailscale status --json, AWS EC2, Hetzner, DigitalOcean).");
        return;
      }

      await persistSnapshot({ ...snapshot, hosts: [...imported, ...snapshot.hosts] });
      setCloudMsg(`Импортировано облачных хостов: ${imported.length}`);
      setCloudJson("");
    } catch {
      setCloudMsg("Некорректный JSON.");
    }
  };

  const mixedContentBlocked = isMixedContentBlocked(syncServerUrl);

  return (
    <Modal
      open={settingsOpen}
      onOpenChange={(o) => {
        if (!o) closeSettings();
      }}
      title="Профиль, VoxSync и Настройки"
      size="lg"
      style={{ "--lg-modal-width": "640px" } as React.CSSProperties}
      footer={<Button onClick={closeSettings}>Готово</Button>}
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        <div className="tvx-no-scrollbar" style={{ display: "flex", overflowX: "auto", paddingBottom: 2 }}>
          <SegmentedControl
            aria-label="Разделы настроек"
            size="sm"
            style={{ "--lg-tab-width": "126px" } as React.CSSProperties}
            value={settingsTab}
            onValueChange={(v) => openSettings(v as SettingsTab)}
            items={[
              { value: "account", label: "Аккаунт" },
              { value: "security", label: "Безопасность" },
              { value: "themes", label: `Темы (${allThemes.length})` },
              { value: "ai", label: "VoxAI" },
            ]}
          />
        </div>

        {feedback && <div style={{ fontSize: 12.5, color: "var(--tvx-emerald)" }}>{feedback}</div>}

        {settingsTab === "account" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <label htmlFor="set-sync-url" style={{ fontSize: 12, color: "var(--tvx-muted)" }}>
                URL сервера VoxSync (Cloud или Self-Hosted Docker)
              </label>
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <div style={{ flex: 1 }}>
                  <Input id="set-sync-url" size="sm" value={syncServerUrl} onValueChange={setSyncServerUrl} />
                </div>
                <Button
                  size="sm"
                  loading={checkingServer}
                  disabled={checkingServer}
                  onClick={async () => {
                    setCheckingServer(true);
                    try {
                      await refreshGatewayHealth();
                    } finally {
                      setCheckingServer(false);
                    }
                  }}
                >
                  Проверить
                </Button>
              </div>
              {!mixedContentBlocked && (
                <div
                  style={{
                    fontSize: 11.5,
                    color: gatewayOnline ? "var(--tvx-emerald)" : "var(--tvx-warning)",
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                    marginTop: 2,
                  }}
                >
                  <span>{gatewayOnline ? "● Шлюз онлайн и готов ко входу" : "● Шлюз пока недоступен"}</span>
                  {!gatewayOnline && gatewayError && (
                    <span style={{ color: "var(--tvx-muted)", fontFamily: "var(--tvx-mono)" }}>({gatewayError})</span>
                  )}
                </div>
              )}
              {mixedContentBlocked && (() => {
                const safeSyncUrl = normalizeGatewayUrl(syncServerUrl);
                return (
                  <div
                    style={{
                      marginTop: 4,
                      padding: "8px 10px",
                      borderRadius: 10,
                      border: "1px solid var(--tvx-warning)",
                      background: "rgba(251, 191, 36, 0.1)",
                      color: "var(--tvx-warning)",
                      fontSize: 12,
                      lineHeight: 1.45,
                    }}
                  >
                    Браузер блокирует обращение с HTTPS-страницы к HTTP-адресу ({syncServerUrl}) из-за политики Mixed Content. Откройте напрямую{" "}
                    {safeSyncUrl ? (
                      <a
                        href={safeSyncUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        style={{ color: "var(--tvx-accent)", textDecoration: "underline" }}
                      >
                        {safeSyncUrl}
                      </a>
                    ) : (
                      <span>корректный URL</span>
                    )}{" "}
                    либо настройте HTTPS перед шлюзом. Нативное приложение (ПК/Android/iOS) подключается без этого ограничения.
                  </div>
                );
              })()}
            </div>

            {authUser ? (
              <div
                style={{
                  padding: 14,
                  borderRadius: 12,
                  border: "1px solid var(--tvx-border)",
                  background: "var(--tvx-surface)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 10,
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 14 }}>{authUser.displayName}</div>
                    <div style={{ fontFamily: "var(--tvx-mono)", fontSize: 12, color: "var(--tvx-muted)" }}>{authUser.email}</div>
                  </div>
                  <Button size="sm" onClick={() => void logoutAccount()}>
                    Выйти
                  </Button>
                </div>

                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 12.5, gap: 8, flexWrap: "wrap" }}>
                  <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                    <span style={{ color: "var(--tvx-muted)" }}>{syncStatus}</span>
                    <span style={{ fontSize: 11, color: masterKey ? "var(--tvx-emerald)" : "var(--tvx-warning)" }}>
                      {masterKey
                        ? "Автосинхронизация E2EE включена (при изменениях и каждые 30 сек)"
                        : "Для автосинхронизации задайте мастер-пароль во вкладке «Безопасность»."}
                    </span>
                  </div>
                  <Button size="sm" variant="filled" onClick={() => void syncNow()}>
                    Синхронизировать сейчас
                  </Button>
                </div>

                {authDevices.length > 0 && (
                  <div style={{ borderTop: "1px solid var(--tvx-border)", paddingTop: 8, display: "flex", flexDirection: "column", gap: 6 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                      <div style={{ fontSize: 12, fontWeight: 600 }}>Активные устройства ({authDevices.length})</div>
                      {authDevices.some((d) => !d.current) && (
                        <Button
                          size="sm"
                          onClick={async () => {
                            try {
                              const count = await logoutOtherDevices();
                              setFeedback(`Отозвано других устройств: ${count}`);
                            } catch (err) {
                              setFeedback(err instanceof Error ? err.message : String(err));
                            }
                          }}
                        >
                          Завершить остальные
                        </Button>
                      )}
                    </div>
                    {authDevices.slice(0, 6).map((d) => (
                      <div
                        key={d.id || d.tokenPrefix}
                        style={{
                          fontSize: 12,
                          color: "var(--tvx-text-secondary)",
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          gap: 8,
                        }}
                      >
                        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {d.deviceName}{d.current ? " (текущее)" : ""}
                        </span>
                        <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                          <span style={{ fontFamily: "var(--tvx-mono)", color: "var(--tvx-muted)" }}>{d.tokenPrefix}</span>
                          {!d.current && d.id && (
                            <Button
                              size="sm"
                              destructive
                              onClick={async () => {
                                try {
                                  await revokeAuthSession(d.id!);
                                  setFeedback(`Сеанс "${d.deviceName}" отозван.`);
                                } catch (err) {
                                  setFeedback(err instanceof Error ? err.message : String(err));
                                }
                              }}
                            >
                              ×
                            </Button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <form
                onSubmit={handleAuth}
                style={{
                  padding: 14,
                  borderRadius: 12,
                  border: "1px solid var(--tvx-border)",
                  background: "var(--tvx-surface)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 10,
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <span style={{ fontSize: 13.5, fontWeight: 600 }}>Подключить аккаунт VoxSync</span>
                  <SegmentedControl
                    aria-label="Вход или регистрация"
                    size="sm"
                    style={{ "--lg-tab-width": "104px" } as React.CSSProperties}
                    value={authMode}
                    onValueChange={(v) => {
                      setAuthMode(v as "login" | "register");
                      setAuthError(null);
                    }}
                    items={[
                      { value: "login", label: "Вход" },
                      { value: "register", label: "Регистрация" },
                    ]}
                  />
                </div>
                <div className="tvx-auth-inline-grid">
                  <Input
                    aria-label="Email"
                    size="sm"
                    type="email"
                    value={email}
                    onValueChange={setEmail}
                    placeholder="email@company.io"
                  />
                  <Input
                    aria-label="Пароль"
                    size="sm"
                    type="password"
                    value={pass}
                    onValueChange={setPass}
                    placeholder="Пароль"
                  />
                  <Button type="submit" size="sm" variant="filled" loading={busy} disabled={busy}>
                    {authMode === "register" ? "Создать" : "Войти"}
                  </Button>
                </div>
                {authError && <div style={{ fontSize: 12.5, color: "var(--tvx-danger)" }}>{authError}</div>}
              </form>
            )}

            <div style={{ borderTop: "1px solid var(--tvx-border)", paddingTop: 10 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                <span style={{ fontSize: 13, fontWeight: 600 }}>Журнал аудита подключений ({auditLogs.length})</span>
                <Button size="sm" onClick={() => void refreshAuditLogs()}>
                  Обновить
                </Button>
              </div>
              {auditLogs.slice(0, 5).map((log) => (
                <div
                  key={log.id}
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    gap: 8,
                    flexWrap: "wrap",
                    fontSize: 12,
                    padding: "3px 0",
                    color: "var(--tvx-text-secondary)",
                  }}
                >
                  <span>
                    {log.action} · <span style={{ fontFamily: "var(--tvx-mono)", color: "var(--tvx-accent)" }}>{log.target}</span>
                  </span>
                  <span style={{ fontFamily: "var(--tvx-mono)", color: "var(--tvx-muted)" }}>
                    {formatAuditTimestamp(log.timestamp)}
                  </span>
                </div>
              ))}
              {auditLogs.length === 0 && <div style={{ fontSize: 12, color: "var(--tvx-muted)" }}>Событий пока нет.</div>}
            </div>
          </div>
        )}

        {settingsTab === "security" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div style={{ display: "flex", gap: 8, alignItems: "end", flexWrap: "wrap" }}>
              <div style={{ flex: "1 1 200px", minWidth: 0, display: "flex", flexDirection: "column", gap: 4 }}>
                <label htmlFor="sec-master-pw" style={{ fontSize: 12, color: "var(--tvx-muted)" }}>
                  {masterKey ? "Задать новый мастер-пароль E2EE" : "Установить мастер-пароль E2EE (Scrypt + XChaCha20)"}
                </label>
                <Input
                  id="sec-master-pw"
                  type="password"
                  size="sm"
                  value={newMasterPw}
                  onValueChange={setNewMasterPw}
                  placeholder="Минимум 6 символов"
                />
              </div>
              <Button
                size="sm"
                variant="filled"
                onClick={async () => {
                  if (newMasterPw.length < 6) {
                    setFeedback("Мастер-пароль должен содержать минимум 6 символов.");
                    return;
                  }
                  try {
                    await initializeVaultWithPassword(newMasterPw);
                    setNewMasterPw("");
                    setFeedback("Сейф перешифрован новым мастер-паролем.");
                  } catch (err) {
                    setFeedback(err instanceof Error ? err.message : "Не удалось обновить мастер-пароль.");
                  }
                }}
              >
                Применить пароль
              </Button>
            </div>

            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <span style={{ fontSize: 13 }}>Автоблокировка сейфа при простое</span>
              <Select
                aria-label="Автоблокировка"
                size="sm"
                value={String(autoLockMinutes)}
                onValueChange={(v) => setAutoLockMinutes(Number.parseInt(v, 10) || 0)}
                items={[
                  { value: "0", label: "Отключена" },
                  { value: "5", label: "5 минут" },
                  { value: "15", label: "15 минут" },
                  { value: "60", label: "60 минут" },
                ]}
              />
            </div>

            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", borderTop: "1px solid var(--tvx-border)", paddingTop: 12 }}>
              <Button size="sm" onClick={handleExportBackup}>
                Экспорт (.json)
              </Button>
              <label style={{ display: "inline-flex", alignItems: "center", cursor: "pointer" }}>
                <input
                  type="file"
                  accept="application/json,.json"
                  onChange={(e) => void handleImportBackupFile(e)}
                  style={{ display: "none" }}
                />
                <span
                  style={{
                    fontSize: 12.5,
                    padding: "6px 12px",
                    borderRadius: 999,
                    border: "1px solid var(--tvx-border)",
                    background: "var(--tvx-subtle)",
                    color: "var(--tvx-text)",
                  }}
                >
                  Импорт (.json)
                </span>
              </label>
              {confirmReset ? (
                <>
                  <Button size="sm" destructive onClick={() => void resetLocalVault()}>
                    Подтвердить полный сброс сейфа
                  </Button>
                  <Button size="sm" onClick={() => setConfirmReset(false)}>
                    Отмена
                  </Button>
                </>
              ) : (
                <Button size="sm" destructive onClick={() => setConfirmReset(true)}>
                  Сбросить локальный сейф
                </Button>
              )}
            </div>
          </div>
        )}

        {settingsTab === "themes" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span style={{ fontSize: 12.5, color: "var(--tvx-muted)" }}>Шрифт терминала: {terminalFontSize}px</span>
                <Button size="sm" onClick={() => setTerminalFontSize(terminalFontSize - 1)}>
                  A-
                </Button>
                <Button size="sm" onClick={() => setTerminalFontSize(terminalFontSize + 1)}>
                  A+
                </Button>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span style={{ fontSize: 12.5, color: "var(--tvx-muted)" }}>Мигающий курсор</span>
                <Switch aria-label="Мигающий курсор" checked={cursorBlink} onCheckedChange={setCursorBlink} />
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span style={{ fontSize: 12.5, color: "var(--tvx-muted)" }}>Подсветка синтаксиса</span>
                <Switch
                  aria-label="Подсветка синтаксиса"
                  checked={terminalSyntaxHighlight}
                  onCheckedChange={setTerminalSyntaxHighlight}
                />
              </div>
              <div style={{ flex: "1 1 180px", maxWidth: "100%" }}>
                <SearchField aria-label="Поиск темы" size="sm" value={themeQuery} onValueChange={setThemeQuery} placeholder="Dracula, Nord..." />
              </div>
            </div>

            <div
              style={{
                maxHeight: 280,
                overflowY: "auto",
                display: "grid",
                gridTemplateColumns: "repeat(auto-fill, minmax(195px, 1fr))",
                gap: 8,
              }}
            >
              {filteredThemes.map((th) => {
                const isCurrent = snapshot.defaultThemeId === th.id;
                return (
                  <button
                    key={th.id}
                    type="button"
                    onClick={() => void setDefaultTheme(th.id)}
                    style={{
                      textAlign: "left",
                      padding: 10,
                      borderRadius: 10,
                      border: isCurrent ? "1.5px solid var(--tvx-accent)" : "1px solid var(--tvx-border)",
                      background: th.background,
                      color: th.foreground,
                      cursor: "pointer",
                      display: "flex",
                      flexDirection: "column",
                      gap: 6,
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12.5, fontWeight: 600 }}>
                      <span>{th.name}</span>
                      {isCurrent && <span style={{ color: "var(--tvx-accent)" }}>●</span>}
                    </div>
                    <div
                      style={{
                        fontFamily: "var(--tvx-mono)",
                        fontSize: 10.5,
                        lineHeight: 1.35,
                        whiteSpace: "nowrap",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                      }}
                    >
                      <span style={{ color: th.brightRed, fontWeight: 700 }}>root</span>
                      <span style={{ color: th.brightBlack }}>@</span>
                      <span style={{ color: th.brightMagenta, fontWeight: 700 }}>vps</span>
                      <span style={{ color: th.brightBlack }}>:</span>
                      <span style={{ color: th.brightCyan, fontWeight: 700 }}>/etc</span>
                      <span style={{ color: th.brightRed, fontWeight: 700 }}># </span>
                      <span style={{ color: th.brightGreen, fontWeight: 700 }}>ls</span>{" "}
                      <span style={{ color: th.brightYellow, fontWeight: 700 }}>-la</span>
                    </div>
                    <div style={{ display: "flex", gap: 3 }}>
                      {[th.red, th.green, th.yellow, th.blue, th.magenta, th.cyan].map((hex, i) => (
                        <span key={i} style={{ flex: 1, height: 4, background: hex }} />
                      ))}
                    </div>
                  </button>
                );
              })}
            </div>

            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <div style={{ flex: "1 1 140px", minWidth: 0 }}>
                <Input aria-label="Имя .itermcolors темы" size="sm" value={itermName} onValueChange={setItermName} placeholder="Имя темы" />
              </div>
              <div style={{ flex: "2 1 180px", minWidth: 0 }}>
                <Input aria-label="XML .itermcolors" size="sm" value={itermXml} onValueChange={setItermXml} placeholder="XML из .itermcolors..." />
              </div>
              <Button
                size="sm"
                onClick={async () => {
                  if (!itermXml.trim()) return;
                  try {
                    const theme = parseItermColorsXml(itermXml, itermName.trim() || "Custom iTerm2");
                    await addCustomTheme(theme);
                    await setDefaultTheme(theme.id);
                    setItermXml("");
                    setFeedback(`Тема "${theme.name}" добавлена.`);
                  } catch (err) {
                    setFeedback(err instanceof Error ? err.message : "Не удалось разобрать XML .itermcolors.");
                  }
                }}
              >
                Импорт
              </Button>
            </div>
          </div>
        )}

        {settingsTab === "ai" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div className="tvx-modal-grid">
              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <label htmlFor="ai-prov" style={{ fontSize: 12, color: "var(--tvx-muted)" }}>Провайдер VoxAI (Ctrl+I)</label>
                <Select
                  id="ai-prov"
                  aria-label="Провайдер ИИ"
                  size="sm"
                  value={voxAiConfig.provider}
                  onValueChange={(v) => setVoxAiConfig({ provider: v as "gemini" | "openai" | "ollama" })}
                  items={[
                    { value: "ollama", label: "Ollama (Локально)" },
                    { value: "gemini", label: "Google Gemini" },
                    { value: "openai", label: "OpenAI / Compatible" },
                  ]}
                />
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <label htmlFor="ai-mod" style={{ fontSize: 12, color: "var(--tvx-muted)" }}>Модель</label>
                <Input
                  id="ai-mod"
                  size="sm"
                  value={voxAiConfig.model}
                  onValueChange={(model) => setVoxAiConfig({ model })}
                  placeholder={DEFAULT_VOXAI_MODELS[voxAiConfig.provider]}
                />
              </div>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <label htmlFor="ai-endpoint" style={{ fontSize: 12, color: "var(--tvx-muted)" }}>
                Endpoint URL (опционально для Self-Hosted Ollama / OpenAI-compatible)
              </label>
              <Input
                id="ai-endpoint"
                aria-label="Endpoint URL VoxAI"
                size="sm"
                value={voxAiConfig.endpoint}
                onValueChange={(endpoint) => setVoxAiConfig({ endpoint })}
                placeholder={
                  voxAiConfig.provider === "ollama"
                    ? "http://127.0.0.1:11434/api/chat"
                    : voxAiConfig.provider === "openai"
                      ? "https://api.openai.com/v1/chat/completions"
                      : "По умолчанию (Google Gemini API)"
                }
              />
            </div>
            <Input
              aria-label="API ключ VoxAI"
              size="sm"
              type="password"
              value={voxAiConfig.apiKey}
              onValueChange={(apiKey) => setVoxAiConfig({ apiKey })}
              placeholder="API ключ Gemini / OpenAI (не требуется для Ollama)"
            />

            <div style={{ borderTop: "1px solid var(--tvx-border)", paddingTop: 12, display: "flex", flexDirection: "column", gap: 8 }}>
              <label htmlFor="cloud-inv-json" style={{ fontSize: 12.5, fontWeight: 600 }}>
                Импорт инвентаря из облаков (Tailscale / AWS EC2 / DigitalOcean / Hetzner JSON)
              </label>
              <textarea
                id="cloud-inv-json"
                rows={4}
                value={cloudJson}
                onChange={(e) => setCloudJson(e.target.value)}
                placeholder="Вставьте вывод `tailscale status --json` или JSON-ответ AWS/Hetzner/DO..."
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
              />
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <span style={{ fontSize: 12, color: "var(--tvx-emerald)" }}>{cloudMsg || ""}</span>
                <Button size="sm" variant="filled" onClick={() => void handleImportCloudInventory()}>
                  Импортировать серверы
                </Button>
              </div>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
