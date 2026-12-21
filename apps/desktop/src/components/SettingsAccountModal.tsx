import { useMemo, useRef, useState } from "react";
import { Button, Input, Modal, SearchField, SegmentedControl, Select, Switch } from "glisse";
import {
  decryptPayload,
  deriveMasterKeyAsync,
  encryptPayload,
  fromBase64,
  mergeVaultSnapshots,
  parseItermColorsXml,
  parseSafeJson,
  TERMINVOX_THEMES,
  VaultSnapshotSchema,
  zeroizeBytes,
  type TerminalTheme,
  type VaultSnapshot,
} from "@terminvox/core";
import { normalizeGatewayUrl } from "@terminvox/transport";
import { DEFAULT_VOXAI_MODELS, formatLocalDateStamp, isMixedContentBlocked, useTerminvoxStore, type SettingsTab } from "../store/useTerminvoxStore";
import { downloadTextFile } from "../utils/downloadBlob";
import { formatCsvWithBom, parseCloudInventoryJson } from "../utils/textHelpers";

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
  const gatewayAuthRequired = useTerminvoxStore((s) => s.gatewayAuthRequired);
  const gatewayHostLocalDisabled = useTerminvoxStore((s) => s.gatewayHostLocalDisabled);
  const refreshGatewayHealth = useTerminvoxStore((s) => s.refreshGatewayHealth);

  const masterKey = useTerminvoxStore((s) => s.masterKey);
  const vaultSaltB64 = useTerminvoxStore((s) => s.vaultSaltB64);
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
  const copyOnSelect = useTerminvoxStore((s) => s.copyOnSelect);
  const setCopyOnSelect = useTerminvoxStore((s) => s.setCopyOnSelect);
  const rightClickPaste = useTerminvoxStore((s) => s.rightClickPaste);
  const setRightClickPaste = useTerminvoxStore((s) => s.setRightClickPaste);

  const voxAiConfig = useTerminvoxStore((s) => s.voxAiConfig);
  const setVoxAiConfig = useTerminvoxStore((s) => s.setVoxAiConfig);

  // Account auth sub-form when local
  const [authMode, setAuthMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("");
  const [pass, setPass] = useState("");
  const [feedback, setFeedbackState] = useState<{ text: string; isError: boolean } | null>(null);
  const setFeedback = (msg: string | null, isError = false) => {
    setFeedbackState(msg ? { text: msg, isError } : null);
  };
  const [authError, setAuthError] = useState<string | null>(null);
  const [checkingServer, setCheckingServer] = useState(false);
  const [busy, setBusy] = useState(false);

  // Security password form & refs
  const [newMasterPw, setNewMasterPw] = useState("");
  const [confirmMasterPw, setConfirmMasterPw] = useState("");
  const [confirmReset, setConfirmReset] = useState(false);
  const [confirmPlainExport, setConfirmPlainExport] = useState(false);
  const [pendingEncryptedBackup, setPendingEncryptedBackup] = useState<{
    saltB64: string;
    blob: Parameters<typeof decryptPayload>[1];
    fileName: string;
  } | null>(null);
  const [pendingBackupPreview, setPendingBackupPreview] = useState<{
    fileName: string;
    merged: VaultSnapshot;
    stats: {
      addedHosts: number;
      updatedHosts: number;
      addedGroups: number;
      addedKeys: number;
      addedTunnels: number;
      addedSnippets: number;
    };
  } | null>(null);
  const [backupDecryptPw, setBackupDecryptPw] = useState("");
  const [restoringBackup, setRestoringBackup] = useState(false);
  const backupInputRef = useRef<HTMLInputElement | null>(null);
  const itermInputRef = useRef<HTMLInputElement | null>(null);

  // Theme search + category filter + iTerm2 import
  const [themeQuery, setThemeQuery] = useState("");
  const [themeFilter, setThemeFilter] = useState<
    "all" | "dark" | "light" | "custom" | "core" | "dev" | "modern" | "retro" | "specialty"
  >("all");
  const [itermName, setItermName] = useState("");
  const [itermXml, setItermXml] = useState("");

  // Cloud JSON import
  const [auditQuery, setAuditQuery] = useState("");
  const [auditCategory, setAuditCategory] = useState<"all" | "auth" | "ssh" | "sftp" | "tunnel">("all");
  const [cloudJson, setCloudJson] = useState("");
  const [cloudMsg, setCloudMsg] = useState<{ text: string; isError: boolean } | null>(null);

  const allThemes: TerminalTheme[] = useMemo(
    () => [...snapshot.customThemes, ...TERMINVOX_THEMES],
    [snapshot.customThemes]
  );

  const filteredAudit = useMemo(() => {
    const q = auditQuery.trim().toLowerCase();
    return auditLogs.filter((log) => {
      const act = log.action.toLowerCase();
      if (auditCategory === "auth" && !act.startsWith("auth")) return false;
      if (auditCategory === "ssh" && !act.startsWith("ssh") && !act.startsWith("multiexec") && !act.startsWith("key")) return false;
      if (auditCategory === "sftp" && !act.startsWith("sftp")) return false;
      if (auditCategory === "tunnel" && !act.startsWith("tunnel")) return false;
      if (!q) return true;
      return (
        act.includes(q) ||
        log.target.toLowerCase().includes(q) ||
        log.actorEmail.toLowerCase().includes(q)
      );
    });
  }, [auditLogs, auditCategory, auditQuery]);

  const filteredThemes = useMemo(() => {
    const q = themeQuery.trim().toLowerCase();
    return allThemes.filter((t) => {
      if (themeFilter === "dark" && !t.isDark) return false;
      if (themeFilter === "light" && t.isDark) return false;
      if (
        themeFilter !== "all" &&
        themeFilter !== "dark" &&
        themeFilter !== "light" &&
        t.category !== themeFilter
      ) {
        return false;
      }
      if (!q) return true;
      return t.name.toLowerCase().includes(q) || t.category.includes(q) || t.id.toLowerCase().includes(q);
    });
  }, [allThemes, themeFilter, themeQuery]);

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

  const handleExportPlainBackup = () => {
    const data = JSON.stringify(snapshot, null, 2);
    downloadTextFile(`terminvox-plain-backup-${formatLocalDateStamp()}.json`, data, "application/json");
    setFeedback("Незашифрованный JSON экспортирован. Храните файл в защищённом месте.");
  };

  const handleExportEncryptedBackup = () => {
    if (!masterKey || !vaultSaltB64) {
      setFeedback("Задайте мастер-пароль для создания зашифрованной резервной копии.", true);
      return;
    }
    const blob = encryptPayload(masterKey, snapshot, "terminvox-backup:v1");
    const payload = JSON.stringify(
      {
        format: "terminvox-encrypted-backup",
        version: 1,
        saltB64: vaultSaltB64,
        blob,
      },
      null,
      2
    );
    downloadTextFile(`terminvox-e2ee-backup-${formatLocalDateStamp()}.tvx.json`, payload, "application/json");
    setFeedback("Зашифрованная резервная копия (.tvx.json) сохранена.");
  };

  const computeBackupPreview = (fileName: string, imported: VaultSnapshot) => {
    const merged = mergeVaultSnapshots(snapshot, imported);
    const curHosts = new Map(snapshot.hosts.map((h) => [h.id, h]));
    let addedHosts = 0;
    let updatedHosts = 0;
    for (const h of merged.hosts) {
      if (h.deleted) continue;
      const prev = curHosts.get(h.id);
      if (!prev || prev.deleted) addedHosts += 1;
      else if (prev.hlc !== h.hlc) updatedHosts += 1;
    }
    const countAdded = <T extends { id: string; deleted?: boolean }>(cur: T[], next: T[]) => {
      const curIds = new Set(cur.filter((x) => !x.deleted).map((x) => x.id));
      return next.filter((x) => !x.deleted && !curIds.has(x.id)).length;
    };
    return {
      fileName,
      merged,
      stats: {
        addedHosts,
        updatedHosts,
        addedGroups: countAdded(snapshot.groups, merged.groups),
        addedKeys: countAdded(snapshot.keys, merged.keys),
        addedTunnels: countAdded(snapshot.tunnels, merged.tunnels),
        addedSnippets: countAdded(snapshot.snippets, merged.snippets),
      },
    };
  };

  const handleImportBackupFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setPendingEncryptedBackup(null);
    setPendingBackupPreview(null);
    setBackupDecryptPw("");
    try {
      const raw = await file.text();
      const rawObj = parseSafeJson<Record<string, unknown>>(raw);
      let imported: VaultSnapshot;
      if (rawObj && rawObj.format === "terminvox-encrypted-backup" && rawObj.blob) {
        const fileSalt = typeof rawObj.saltB64 === "string" ? rawObj.saltB64 : "";
        if (masterKey && fileSalt && fileSalt === vaultSaltB64) {
          const dec = decryptPayload(
            masterKey,
            rawObj.blob as Parameters<typeof decryptPayload>[1],
            "terminvox-backup:v1"
          );
          imported = VaultSnapshotSchema.parse(dec);
        } else {
          if (!fileSalt) {
            throw new Error("В зашифрованном бэкапе отсутствует saltB64.");
          }
          setPendingEncryptedBackup({
            saltB64: fileSalt,
            blob: rawObj.blob as Parameters<typeof decryptPayload>[1],
            fileName: file.name,
          });
          setFeedback(`Введите мастер-пароль для расшифровки файла «${file.name}».`);
          return;
        }
      } else {
        imported = VaultSnapshotSchema.parse(rawObj);
      }
      setPendingBackupPreview(computeBackupPreview(file.name, imported));
      setFeedback(`Файл «${file.name}» проверен. Подтвердите импорт после просмотра изменений.`);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : "Неверный формат файла резервной копии.", true);
    } finally {
      e.target.value = "";
    }
  };

  const handleUnlockEncryptedBackup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingEncryptedBackup || !backupDecryptPw) return;
    setRestoringBackup(true);
    let derived: Uint8Array | null = null;
    try {
      derived = await deriveMasterKeyAsync(
        backupDecryptPw,
        fromBase64(pendingEncryptedBackup.saltB64),
        16384
      );
      const dec = decryptPayload(derived, pendingEncryptedBackup.blob, "terminvox-backup:v1");
      const imported = VaultSnapshotSchema.parse(dec);
      const preview = computeBackupPreview(pendingEncryptedBackup.fileName, imported);
      setPendingEncryptedBackup(null);
      setBackupDecryptPw("");
      setPendingBackupPreview(preview);
      setFeedback(`Копия «${preview.fileName}» расшифрована. Проверьте предпросмотр перед применением.`);
    } catch {
      setFeedback("Неверный мастер-пароль для расшифровки резервной копии.", true);
    } finally {
      if (derived) zeroizeBytes(derived);
      setRestoringBackup(false);
    }
  };

  const handleImportCloudInventory = async () => {
    setCloudMsg(null);
    if (!cloudJson.trim()) return;
    try {
      const parsedHosts = parseCloudInventoryJson(
        cloudJson,
        snapshot.vaults[0]?.id ?? "vault_personal"
      );
      if (parsedHosts.length === 0) {
        setCloudMsg({
          text: "Не найдено хостов в JSON (поддерживается Tailscale status --json, AWS EC2, Hetzner, DigitalOcean).",
          isError: true,
        });
        return;
      }
      const existingKeys = new Set(
        snapshot.hosts
          .filter((h) => !h.deleted)
          .map((h) => `${h.address.toLowerCase()}:${h.port}`)
      );
      const imported = parsedHosts.filter(
        (h) => !existingKeys.has(`${h.address.toLowerCase()}:${h.port}`)
      );
      const skipped = parsedHosts.length - imported.length;
      if (imported.length === 0) {
        setCloudMsg({
          text: `Все найденные хосты (${skipped}) уже присутствуют в сейфе.`,
          isError: false,
        });
        return;
      }
      await persistSnapshot({ ...snapshot, hosts: [...imported, ...snapshot.hosts] });
      const skipNote = skipped > 0 ? ` (пропущено дубликатов: ${skipped})` : "";
      setCloudMsg({ text: `Импортировано облачных хостов: ${imported.length}${skipNote}`, isError: false });
      setCloudJson("");
    } catch (err) {
      setCloudMsg({ text: err instanceof Error ? err.message : "Некорректный JSON.", isError: true });
    }
  };

  const handleCloseSettings = () => {
    setNewMasterPw("");
    setConfirmMasterPw("");
    setConfirmPlainExport(false);
    setConfirmReset(false);
    setPendingBackupPreview(null);
    setPendingEncryptedBackup(null);
    setBackupDecryptPw("");
    closeSettings();
  };

  const mixedContentBlocked = isMixedContentBlocked(syncServerUrl);

  return (
    <Modal
      open={settingsOpen}
      onOpenChange={(o) => {
        if (!o) handleCloseSettings();
      }}
      title="Профиль, VoxSync и Настройки"
      size="lg"
      style={{ "--lg-modal-width": "640px" } as React.CSSProperties}
      footer={<Button onClick={handleCloseSettings}>Готово</Button>}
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

        {feedback && (
          <div
            role={feedback.isError ? "alert" : "status"}
            style={{ fontSize: 12.5, color: feedback.isError ? "var(--tvx-danger)" : "var(--tvx-emerald)" }}
          >
            {feedback.text}
          </div>
        )}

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
                  <span>
                    {gatewayOnline
                      ? `● Шлюз онлайн${gatewayAuthRequired ? " · защищённый режим VoxSync" : ""}${gatewayHostLocalDisabled ? " · Cloud Bastion" : ""}`
                      : "● Шлюз пока недоступен"}
                  </span>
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
                              setFeedback(err instanceof Error ? err.message : String(err), true);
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
                              aria-label={`Отозвать устройство ${d.deviceName}`}
                              onClick={async () => {
                                try {
                                  await revokeAuthSession(d.id!);
                                  setFeedback(`Сеанс "${d.deviceName}" отозван.`);
                                } catch (err) {
                                  setFeedback(err instanceof Error ? err.message : String(err), true);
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

            <div style={{ borderTop: "1px solid var(--tvx-border)", paddingTop: 10, display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <span style={{ fontSize: 13, fontWeight: 600 }}>
                  Журнал аудита подключений ({filteredAudit.length} / {auditLogs.length})
                </span>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  <Button
                    size="sm"
                    disabled={filteredAudit.length === 0}
                    onClick={() => {
                      const csv = formatCsvWithBom(
                        ["Timestamp", "Actor", "Action", "Target"],
                        filteredAudit.map((l) => [formatAuditTimestamp(l.timestamp), l.actorEmail, l.action, l.target])
                      );
                      downloadTextFile(`terminvox-audit-${formatLocalDateStamp()}.csv`, csv, "text/csv;charset=utf-8");
                    }}
                  >
                    Экспорт .csv
                  </Button>
                  <Button
                    size="sm"
                    disabled={filteredAudit.length === 0}
                    onClick={() =>
                      downloadTextFile(
                        `terminvox-audit-${formatLocalDateStamp()}.json`,
                        JSON.stringify(filteredAudit, null, 2),
                        "application/json"
                      )
                    }
                  >
                    Экспорт .json
                  </Button>
                  <Button size="sm" onClick={() => void refreshAuditLogs()}>
                    Обновить
                  </Button>
                </div>
              </div>

              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                <div style={{ flex: "1 1 180px", minWidth: 0 }}>
                  <SearchField
                    aria-label="Поиск по журналу аудита"
                    size="sm"
                    value={auditQuery}
                    onValueChange={setAuditQuery}
                    placeholder="Действие, цель или email..."
                  />
                </div>
                {(
                  [
                    { id: "all", label: "Все" },
                    { id: "auth", label: "Auth" },
                    { id: "ssh", label: "SSH" },
                    { id: "sftp", label: "SFTP" },
                    { id: "tunnel", label: "Туннели" },
                  ] as const
                ).map((cat) => (
                  <Button
                    key={cat.id}
                    size="sm"
                    variant={auditCategory === cat.id ? "filled" : "glass"}
                    onClick={() => setAuditCategory(cat.id)}
                  >
                    {cat.label}
                  </Button>
                ))}
              </div>

              <div
                style={{
                  maxHeight: 240,
                  overflowY: "auto",
                  border: "1px solid var(--tvx-border-soft)",
                  borderRadius: 10,
                  padding: "4px 10px",
                  background: "var(--tvx-surface)",
                }}
              >
                {(() => {
                  if (filteredAudit.length === 0) {
                    return <div style={{ fontSize: 12, color: "var(--tvx-muted)", padding: "8px 0" }}>Нет записей по фильтру.</div>;
                  }
                  return filteredAudit.map((log) => (
                    <div
                      key={log.id}
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: 8,
                        flexWrap: "wrap",
                        fontSize: 12,
                        padding: "5px 0",
                        borderBottom: "1px solid var(--tvx-border-soft)",
                        color: "var(--tvx-text-secondary)",
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <span style={{ fontWeight: 600 }}>{log.action}</span>
                        {" · "}
                        <span style={{ fontFamily: "var(--tvx-mono)", color: "var(--tvx-accent)" }}>{log.target}</span>
                        <span style={{ color: "var(--tvx-muted)", marginLeft: 6 }}>({log.actorEmail})</span>
                      </div>
                      <span style={{ fontFamily: "var(--tvx-mono)", fontSize: 11, color: "var(--tvx-muted)" }}>
                        {formatAuditTimestamp(log.timestamp)}
                      </span>
                    </div>
                  ));
                })()}
              </div>
            </div>
          </div>
        )}

        {settingsTab === "security" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div style={{ display: "flex", gap: 8, alignItems: "end", flexWrap: "wrap" }}>
              <div style={{ flex: "1 1 170px", minWidth: 0, display: "flex", flexDirection: "column", gap: 4 }}>
                <label htmlFor="sec-master-pw" style={{ fontSize: 12, color: "var(--tvx-muted)" }}>
                  {masterKey ? "Новый мастер-пароль" : "Мастер-пароль E2EE"}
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
              <div style={{ flex: "1 1 170px", minWidth: 0, display: "flex", flexDirection: "column", gap: 4 }}>
                <label htmlFor="sec-master-pw-confirm" style={{ fontSize: 12, color: "var(--tvx-muted)" }}>
                  Подтвердите пароль
                </label>
                <Input
                  id="sec-master-pw-confirm"
                  type="password"
                  size="sm"
                  value={confirmMasterPw}
                  onValueChange={setConfirmMasterPw}
                  placeholder="Повторите ввод"
                />
              </div>
              <Button
                size="sm"
                variant="filled"
                onClick={async () => {
                  if (newMasterPw.length < 6) {
                    setFeedback("Мастер-пароль должен содержать минимум 6 символов.", true);
                    return;
                  }
                  if (newMasterPw !== confirmMasterPw) {
                    setFeedback("Введённые мастер-пароли не совпадают.", true);
                    return;
                  }
                  try {
                    await initializeVaultWithPassword(newMasterPw);
                    setNewMasterPw("");
                    setConfirmMasterPw("");
                    setFeedback("Сейф перешифрован новым мастер-паролем.");
                  } catch (err) {
                    setFeedback(err instanceof Error ? err.message : "Не удалось обновить мастер-пароль.", true);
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
              <Button size="sm" variant="filled" disabled={!masterKey || !vaultSaltB64} onClick={handleExportEncryptedBackup}>
                Экспорт E2EE (.tvx.json)
              </Button>
              {confirmPlainExport ? (
                <>
                  <Button
                    size="sm"
                    destructive
                    variant="filled"
                    onClick={() => {
                      setConfirmPlainExport(false);
                      handleExportPlainBackup();
                    }}
                  >
                    Подтвердить экспорт без шифрования
                  </Button>
                  <Button size="sm" onClick={() => setConfirmPlainExport(false)}>
                    Отмена
                  </Button>
                </>
              ) : (
                <Button
                  size="sm"
                  onClick={() => setConfirmPlainExport(true)}
                  title="Внимание: файл содержит пароли/ключи в открытом JSON"
                >
                  Экспорт Plain (.json)
                </Button>
              )}
              <input
                ref={backupInputRef}
                type="file"
                aria-label="Импорт файла резервной копии JSON"
                accept="application/json,.json,.tvx.json"
                className="tvx-sr-only"
                onChange={(e) => void handleImportBackupFile(e)}
              />
              <Button size="sm" onClick={() => backupInputRef.current?.click()}>
                Импорт (.json / .tvx.json)
              </Button>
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

            {pendingEncryptedBackup && (
              <form
                onSubmit={(e) => void handleUnlockEncryptedBackup(e)}
                style={{
                  display: "flex",
                  gap: 8,
                  alignItems: "center",
                  flexWrap: "wrap",
                  padding: 10,
                  borderRadius: 10,
                  background: "var(--tvx-surface-soft)",
                  border: "1px solid var(--tvx-border)",
                }}
              >
                <Input
                  aria-label="Мастер-пароль резервной копии"
                  type="password"
                  size="sm"
                  autoFocus
                  value={backupDecryptPw}
                  onValueChange={setBackupDecryptPw}
                  placeholder={`Пароль для ${pendingEncryptedBackup.fileName}`}
                  style={{ flex: "1 1 200px" }}
                />
                <Button size="sm" variant="filled" type="submit" disabled={restoringBackup || !backupDecryptPw}>
                  {restoringBackup ? "Расшифровка..." : "Импортировать"}
                </Button>
                <Button
                  size="sm"
                  type="button"
                  onClick={() => {
                    setPendingEncryptedBackup(null);
                    setBackupDecryptPw("");
                  }}
                >
                  Отмена
                </Button>
              </form>
            )}

            {pendingBackupPreview && (
              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: 8,
                  padding: 12,
                  borderRadius: 10,
                  background: "var(--tvx-accent-soft)",
                  border: "1px solid var(--tvx-accent-border)",
                  fontSize: 12.5,
                }}
              >
                <div style={{ fontWeight: 600 }}>Предпросмотр восстановления: {pendingBackupPreview.fileName}</div>
                <div style={{ fontFamily: "var(--tvx-mono)", fontSize: 11.5, color: "var(--tvx-text-secondary)" }}>
                  {`Хостов +${pendingBackupPreview.stats.addedHosts} / ~${pendingBackupPreview.stats.updatedHosts} · Групп +${pendingBackupPreview.stats.addedGroups} · Ключей +${pendingBackupPreview.stats.addedKeys} · Туннелей +${pendingBackupPreview.stats.addedTunnels} · Сниппетов +${pendingBackupPreview.stats.addedSnippets}`}
                </div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <Button
                    size="sm"
                    variant="filled"
                    onClick={async () => {
                      const { merged, fileName } = pendingBackupPreview;
                      setPendingBackupPreview(null);
                      await persistSnapshot(merged);
                      setFeedback(
                        `Резервная копия «${fileName}» применена (хостов: ${merged.hosts.filter((h) => !h.deleted).length}).`
                      );
                    }}
                  >
                    Применить импорт
                  </Button>
                  <Button size="sm" onClick={() => setPendingBackupPreview(null)}>
                    Отмена
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}

        {settingsTab === "themes" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <span style={{ fontSize: 12.5, color: "var(--tvx-muted)" }}>Шрифт терминала: {terminalFontSize}px</span>
                  <Button size="sm" onClick={() => setTerminalFontSize(terminalFontSize - 1)}>
                    A-
                  </Button>
                  <Button size="sm" onClick={() => setTerminalFontSize(terminalFontSize + 1)}>
                    A+
                  </Button>
                </div>
                <div style={{ display: "inline-flex", alignItems: "center", gap: 8, whiteSpace: "nowrap" }}>
                  <span style={{ fontSize: 12.5, color: "var(--tvx-muted)" }}>Мигающий курсор</span>
                  <Switch aria-label="Мигающий курсор" checked={cursorBlink} onCheckedChange={setCursorBlink} />
                </div>
                <div style={{ display: "inline-flex", alignItems: "center", gap: 8, whiteSpace: "nowrap" }}>
                  <span style={{ fontSize: 12.5, color: "var(--tvx-muted)" }}>Подсветка синтаксиса</span>
                  <Switch
                    aria-label="Подсветка синтаксиса"
                    checked={terminalSyntaxHighlight}
                    onCheckedChange={setTerminalSyntaxHighlight}
                  />
                </div>
                <div style={{ display: "inline-flex", alignItems: "center", gap: 8, whiteSpace: "nowrap" }}>
                  <span style={{ fontSize: 12.5, color: "var(--tvx-muted)" }}>Копировать выделение</span>
                  <Switch
                    aria-label="Копировать при выделении текста"
                    checked={copyOnSelect}
                    onCheckedChange={setCopyOnSelect}
                  />
                </div>
                <div style={{ display: "inline-flex", alignItems: "center", gap: 8, whiteSpace: "nowrap" }}>
                  <span style={{ fontSize: 12.5, color: "var(--tvx-muted)" }}>ПКМ — вставка</span>
                  <Switch
                    aria-label="Вставка правой кнопкой мыши"
                    checked={rightClickPaste}
                    onCheckedChange={setRightClickPaste}
                  />
                </div>
              </div>
              <div style={{ width: "100%" }}>
                <SearchField aria-label="Поиск темы" size="sm" value={themeQuery} onValueChange={setThemeQuery} placeholder="Dracula, Nord..." />
              </div>
            </div>

            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              {(
                [
                  ["all", "Все"],
                  ["dark", "Тёмные"],
                  ["light", "Светлые"],
                  ["core", "Core"],
                  ["dev", "Dev"],
                  ["modern", "Modern"],
                  ["retro", "Retro"],
                  ["specialty", "Specialty"],
                  ["custom", "Custom"],
                ] as const
              ).map(([cat, label]) => (
                <Button
                  key={cat}
                  size="sm"
                  variant={themeFilter === cat ? "filled" : "glass"}
                  onClick={() => setThemeFilter(cat)}
                >
                  {label}
                </Button>
              ))}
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
              <div style={{ flex: "1 1 130px", minWidth: 0 }}>
                <Input aria-label="Имя .itermcolors темы" size="sm" value={itermName} onValueChange={setItermName} placeholder="Имя темы" />
              </div>
              <div style={{ flex: "2 1 170px", minWidth: 0 }}>
                <Input aria-label="XML .itermcolors" size="sm" value={itermXml} onValueChange={setItermXml} placeholder="XML из .itermcolors..." />
              </div>
              <input
                ref={itermInputRef}
                type="file"
                aria-label="Выбрать файл .itermcolors"
                accept=".itermcolors,application/xml,text/xml"
                className="tvx-sr-only"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  try {
                    const xmlText = await file.text();
                    const inferredName = itermName.trim() || file.name.replace(/\.itermcolors$/i, "");
                    const theme = parseItermColorsXml(xmlText, inferredName || "Custom iTerm2");
                    await addCustomTheme(theme);
                    await setDefaultTheme(theme.id);
                    setFeedback(`Тема "${theme.name}" импортирована из файла.`);
                  } catch (err) {
                    setFeedback(err instanceof Error ? err.message : "Не удалось разобрать .itermcolors файл.", true);
                  } finally {
                    e.target.value = "";
                  }
                }}
              />
              <Button size="sm" onClick={() => itermInputRef.current?.click()}>
                Файл .itermcolors
              </Button>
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
                    setFeedback(err instanceof Error ? err.message : "Не удалось разобрать XML .itermcolors.", true);
                  }
                }}
              >
                Импорт XML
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
                    ? "http://127.0.0.1:11434"
                    : voxAiConfig.provider === "openai"
                      ? "https://api.openai.com/v1"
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
                <span
                  role={cloudMsg?.isError ? "alert" : "status"}
                  style={{ fontSize: 12, color: cloudMsg?.isError ? "var(--tvx-danger)" : "var(--tvx-emerald)" }}
                >
                  {cloudMsg?.text || ""}
                </span>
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
