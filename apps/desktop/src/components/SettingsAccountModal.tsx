import { useCallback, useEffect, useMemo, useState } from "react";
import { Button, Input, Modal, SearchField, SegmentedControl } from "glisse";
import { TERMINVOX_THEMES } from "@terminvox/core";
import { normalizeGatewayUrl, type GatewayMetrics } from "@terminvox/transport";
import { useIsMobile } from "../hooks/useIsMobile";
import { backend, formatLocalDateStamp, isMixedContentBlocked, useTerminvoxStore, type SettingsTab } from "../store/useTerminvoxStore";
import { downloadTextFile } from "../utils/downloadBlob";
import { formatCsvWithBom, formatUptimeCompact } from "../utils/textHelpers";
import { SettingsAiTab } from "./settings/SettingsAiTab";
import { SettingsSecurityTab } from "./settings/SettingsSecurityTab";
import { SettingsThemesTab } from "./settings/SettingsThemesTab";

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
  const isMobile = useIsMobile();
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
  const customThemesCount = useTerminvoxStore((s) => s.snapshot.customThemes.length);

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

  const [gatewayMetrics, setGatewayMetrics] = useState<GatewayMetrics | null>(null);
  const [loadingMetrics, setLoadingMetrics] = useState(false);

  // Audit filters
  const [auditQuery, setAuditQuery] = useState("");
  const [auditCategory, setAuditCategory] = useState<"all" | "auth" | "ssh" | "sftp" | "tunnel">("all");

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

  const handleCloseSettings = () => {
    setPass("");
    setAuthError(null);
    setFeedback(null);
    closeSettings();
  };

  const settingsTabItems: { value: SettingsTab; label: string }[] = [
    { value: "account", label: "Аккаунт" },
    { value: "security", label: "Безопасность" },
    { value: "themes", label: `Темы (${TERMINVOX_THEMES.length + customThemesCount})` },
    { value: "ai", label: "VoxAI" },
  ];

  const handleMobileTabKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const idx = settingsTabItems.findIndex((item) => item.value === settingsTab);
    if (idx === -1) return;
    let nextIdx = -1;
    if (e.key === "ArrowRight") nextIdx = (idx + 1) % settingsTabItems.length;
    else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + settingsTabItems.length) % settingsTabItems.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = settingsTabItems.length - 1;
    if (nextIdx === -1) return;
    e.preventDefault();
    const target = settingsTabItems[nextIdx];
    openSettings(target.value);
    const buttons = e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    buttons[nextIdx]?.focus();
  };

  const mixedContentBlocked = isMixedContentBlocked(syncServerUrl);
  const canFetchMetrics = gatewayOnline && !mixedContentBlocked && (!gatewayAuthRequired || Boolean(authUser));

  const fetchMetrics = useCallback(async () => {
    if (!canFetchMetrics || !backend.metrics) return;
    setLoadingMetrics(true);
    try {
      const m = await backend.metrics();
      setGatewayMetrics(m);
    } catch {
      setGatewayMetrics(null);
    } finally {
      setLoadingMetrics(false);
    }
  }, [canFetchMetrics]);

  useEffect(() => {
    if (!settingsOpen || settingsTab !== "account") return;
    if (!canFetchMetrics) {
      setGatewayMetrics(null);
      return;
    }
    let cancelled = false;
    setLoadingMetrics(true);
    backend.metrics?.()
      .then((m) => {
        if (!cancelled) setGatewayMetrics(m);
      })
      .catch(() => {
        if (!cancelled) setGatewayMetrics(null);
      })
      .finally(() => {
        if (!cancelled) setLoadingMetrics(false);
      });
    return () => {
      cancelled = true;
    };
  }, [settingsOpen, settingsTab, canFetchMetrics]);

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
        {isMobile ? (
          <div
            role="tablist"
            aria-label="Разделы настроек"
            className="tvx-settings-tabs-mobile"
            onKeyDown={handleMobileTabKeyDown}
          >
            {settingsTabItems.map((item) => (
              <button
                key={item.value}
                type="button"
                role="tab"
                aria-selected={settingsTab === item.value}
                tabIndex={settingsTab === item.value ? 0 : -1}
                className="tvx-settings-tab-btn"
                onClick={() => openSettings(item.value)}
              >
                {item.label}
              </button>
            ))}
          </div>
        ) : (
          <div className="tvx-segmented-full" style={{ "--tvx-seg-count": 4 } as React.CSSProperties}>
            <SegmentedControl
              aria-label="Разделы настроек"
              size="sm"
              value={settingsTab}
              onValueChange={(v) => openSettings(v as SettingsTab)}
              items={settingsTabItems}
            />
          </div>
        )}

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
              {canFetchMetrics && gatewayMetrics && (
                <div
                  style={{
                    marginTop: 4,
                    padding: "5px 9px",
                    borderRadius: 8,
                    border: "1px solid var(--tvx-border)",
                    background: "var(--tvx-subtle)",
                    fontFamily: "var(--tvx-mono)",
                    fontSize: 11,
                    color: "var(--tvx-text-secondary)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    flexWrap: "wrap",
                  }}
                >
                  <span>
                    {`v${gatewayMetrics.version} · Uptime ${formatUptimeCompact(gatewayMetrics.uptimeSec)} · Сессии: ${gatewayMetrics.scopeSessions} · Туннели: ${gatewayMetrics.activeTunnels} · WS: ${gatewayMetrics.wsClients} · RAM: ${gatewayMetrics.memoryRssMb} МБ`}
                  </span>
                  <button
                    type="button"
                    aria-label="Обновить метрики шлюза"
                    disabled={loadingMetrics}
                    onClick={() => void fetchMetrics()}
                    style={{
                      border: "none",
                      background: "transparent",
                      color: "var(--tvx-accent)",
                      cursor: loadingMetrics ? "default" : "pointer",
                      fontSize: 12,
                      padding: "0 2px",
                    }}
                  >
                    ↻
                  </button>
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

        {settingsOpen && settingsTab === "security" && <SettingsSecurityTab setFeedback={setFeedback} />}

        {settingsOpen && settingsTab === "themes" && <SettingsThemesTab setFeedback={setFeedback} />}

        {settingsOpen && settingsTab === "ai" && <SettingsAiTab />}
      </div>
    </Modal>
  );
}
