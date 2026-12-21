import { useEffect, useState } from "react";
import { Button, Checkbox, Glass, Input, SegmentedControl } from "glisse";
import { buildImportedEntities, parseOpenSshConfig, type HostConfig, type PortForwardRule } from "@terminvox/core";
import { normalizeGatewayUrl } from "@terminvox/transport";
import { useIsMobile } from "../hooks/useIsMobile";
import { backend, isMixedContentBlocked, useTerminvoxStore } from "../store/useTerminvoxStore";
import { TerminvoxLogo } from "./TerminvoxLogo";

export function AuthOnboardingFlow() {
  const isMobile = useIsMobile();
  const gatewayOnline = useTerminvoxStore((s) => s.gatewayOnline);
  const gatewayAuthRequired = useTerminvoxStore((s) => s.gatewayAuthRequired);
  const gatewayHostLocalDisabled = useTerminvoxStore((s) => s.gatewayHostLocalDisabled);
  const authUser = useTerminvoxStore((s) => s.authUser);
  const refreshGatewayHealth = useTerminvoxStore((s) => s.refreshGatewayHealth);
  const syncServerUrl = useTerminvoxStore((s) => s.syncServerUrl);
  const setSyncServerUrl = useTerminvoxStore((s) => s.setSyncServerUrl);
  const registerAccount = useTerminvoxStore((s) => s.registerAccount);
  const loginAccount = useTerminvoxStore((s) => s.loginAccount);
  const chooseLocalMode = useTerminvoxStore((s) => s.chooseLocalMode);
  const completeOnboarding = useTerminvoxStore((s) => s.completeOnboarding);
  const hasEncryptedVaultOnDisk = useTerminvoxStore((s) => s.hasEncryptedVaultOnDisk);
  const snapshot = useTerminvoxStore((s) => s.snapshot);

  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [authTab, setAuthTab] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [showServerField, setShowServerField] = useState(false);

  const [masterPassword, setMasterPassword] = useState("");
  const [confirmMaster, setConfirmMaster] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [discoveredSshPath, setDiscoveredSshPath] = useState<string | null>(null);
  const [discoveredHosts, setDiscoveredHosts] = useState<HostConfig[]>([]);
  const [discoveredTunnels, setDiscoveredTunnels] = useState<PortForwardRule[]>([]);
  const [shouldImportSsh, setShouldImportSsh] = useState(false);

  useEffect(() => {
    if (step !== 3) return;
    if (!gatewayOnline || gatewayHostLocalDisabled || (gatewayAuthRequired && !authUser)) return;
    let cancelled = false;
    void backend
      .importLocalSshConfig()
      .then((res) => {
        if (cancelled || !res.raw.trim()) return;
        const drafts = parseOpenSshConfig(res.raw);
        if (drafts.length > 0) {
          const built = buildImportedEntities(drafts, snapshot.vaults[0]?.id ?? "vault_personal");
          setDiscoveredSshPath(res.path);
          setDiscoveredHosts(built.hosts);
          setDiscoveredTunnels(built.tunnels);
        }
      })
      .catch(() => {
        // Ignore if gateway unreachable or file absent
      });
    return () => {
      cancelled = true;
    };
  }, [step, snapshot.vaults, gatewayOnline, gatewayHostLocalDisabled, gatewayAuthRequired, authUser]);

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!email.trim() || !password) {
      setError("Введите email и пароль аккаунта.");
      return;
    }
    if (authTab === "register" && password.length < 6) {
      setError("Пароль должен содержать не менее 6 символов.");
      return;
    }
    setBusy(true);
    try {
      if (authTab === "register") {
        await registerAccount(email.trim(), password, displayName.trim() || undefined);
      } else {
        await loginAccount(email.trim(), password);
      }
      if (useTerminvoxStore.getState().lifecycle === "locked") {
        return;
      }
      setStep(2);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Не удалось выполнить вход.";
      if (/failed to fetch|networkerror|load failed|timed out|abort/i.test(msg)) {
        setError(
          `Не удалось подключиться к серверу ${syncServerUrl || "VoxSync"}. Проверьте URL, порт и доступность шлюза.`
        );
      } else {
        setError(msg);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleLocalStart = () => {
    setError(null);
    chooseLocalMode();
    setStep(2);
  };

  const handleVaultPasswordSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (masterPassword.length < 6) {
      setError("Мастер-пароль должен содержать не менее 6 символов.");
      return;
    }
    if (masterPassword !== confirmMaster) {
      setError("Введённые пароли не совпадают.");
      return;
    }
    setStep(3);
  };

  const handleFinish = async (importSelected: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await completeOnboarding({
        masterPassword: masterPassword || undefined,
        importedHosts: importSelected ? discoveredHosts : [],
        importedTunnels: importSelected ? discoveredTunnels : [],
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Ошибка сохранения сейфа.");
    } finally {
      setBusy(false);
    }
  };

  const strengthScore =
    masterPassword.length === 0
      ? 0
      : masterPassword.length < 6
        ? 1
        : masterPassword.length < 10
          ? 2
          : /[A-Z0-9!@#$%^&*]/.test(masterPassword)
            ? 4
            : 3;

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 80,
        background: "var(--tvx-bg)",
        overflowY: "auto",
        WebkitOverflowScrolling: "touch",
        display: "flex",
        alignItems: "flex-start",
        justifyContent: "center",
        padding: "calc(16px + var(--tvx-safe-top)) 14px calc(24px + var(--tvx-safe-bottom))",
      }}
    >
      <div style={{ width: 460, maxWidth: "100%", margin: "auto 0" }}>
        <Glass
          variant="regular"
          style={{
            borderRadius: 22,
            padding: isMobile ? 18 : 24,
            display: "flex",
            flexDirection: "column",
            gap: isMobile ? 14 : 18,
          }}
        >
          {/* Header with Theremin Wave & Step */}
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <TerminvoxLogo width={26} height={15} />
              <span style={{ fontSize: 15, fontWeight: 600 }}>Terminvox</span>
            </div>
            <span style={{ fontFamily: "var(--tvx-mono)", fontSize: 12, color: "var(--tvx-muted)" }}>Шаг {step} из 3</span>
          </div>

          {step === 1 && (
            <>
              <div>
                <h1 style={{ fontSize: 20, fontWeight: 600, marginBottom: 6 }}>Аккаунт синхронизации или локальный старт</h1>
                <p style={{ fontSize: 13, color: "var(--tvx-muted)", lineHeight: 1.5 }}>
                  Войдите в VoxSync (Cloud или Self-Hosted) для синхронизации хостов и ключей, либо работайте автономно на одном устройстве.
                </p>
              </div>

              <div className="tvx-segmented-full" style={{ "--tvx-seg-count": 2 } as React.CSSProperties}>
                <SegmentedControl
                  aria-label="Режим аккаунта"
                  size="sm"
                  value={authTab}
                  onValueChange={(v) => {
                    setAuthTab(v as "login" | "register");
                    setError(null);
                  }}
                  items={[
                    { value: "login", label: "Вход" },
                    { value: "register", label: "Регистрация" },
                  ]}
                />
              </div>

              <form onSubmit={handleAuthSubmit} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                {authTab === "register" && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    <label htmlFor="onb-name" style={{ fontSize: 12, color: "var(--tvx-text-secondary)" }}>
                      Имя (необязательно)
                    </label>
                    <Input id="onb-name" style={{ width: "100%" }} value={displayName} onValueChange={setDisplayName} placeholder="Alex Rivera" />
                  </div>
                )}

                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  <label htmlFor="onb-email" style={{ fontSize: 12, color: "var(--tvx-text-secondary)" }}>
                    Email
                  </label>
                  <Input
                    id="onb-email"
                    type="email"
                    style={{ width: "100%" }}
                    value={email}
                    onValueChange={setEmail}
                    placeholder="engineer@company.io"
                  />
                </div>

                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  <label htmlFor="onb-pass" style={{ fontSize: 12, color: "var(--tvx-text-secondary)" }}>
                    Пароль аккаунта
                  </label>
                  <Input
                    id="onb-pass"
                    type="password"
                    style={{ width: "100%" }}
                    value={password}
                    onValueChange={setPassword}
                    placeholder="Минимум 6 символов"
                  />
                </div>

                {showServerField ? (
                  <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    <label htmlFor="onb-srv" style={{ fontSize: 12, color: "var(--tvx-text-secondary)" }}>
                      Сервер VoxSync (Self-Hosted / Gateway)
                    </label>
                    <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                      <div style={{ flex: 1 }}>
                        <Input id="onb-srv" size="sm" style={{ width: "100%" }} value={syncServerUrl} onValueChange={setSyncServerUrl} />
                      </div>
                      <Button type="button" size="sm" onClick={() => void refreshGatewayHealth()}>
                        Проверить
                      </Button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setShowServerField(true)}
                    style={{
                      alignSelf: "flex-start",
                      border: "none",
                      background: "transparent",
                      color: "var(--tvx-accent)",
                      fontSize: 12,
                      cursor: "pointer",
                      padding: 0,
                      textAlign: "left",
                      lineHeight: 1.4,
                      wordBreak: "break-word",
                    }}
                  >
                    Указать свой Self-Hosted сервер ({syncServerUrl})
                  </button>
                )}

                {gatewayOnline && gatewayAuthRequired && (
                  <div
                    role="status"
                    style={{
                      fontSize: 12,
                      color: "var(--tvx-text-secondary)",
                      lineHeight: 1.5,
                      padding: "8px 10px",
                      borderRadius: 10,
                      border: "1px solid var(--tvx-accent-border)",
                      background: "var(--tvx-accent-soft)",
                    }}
                  >
                    Шлюз онлайн (защищённый режим VoxSync) — войдите или создайте аккаунт для SSH, SFTP и облачной синхронизации, либо работайте автономно в локальном режиме.
                  </div>
                )}

                {!gatewayOnline && (() => {
                  const trimmedUrl = syncServerUrl.trim();
                  if (isMixedContentBlocked(trimmedUrl)) {
                    const safeHref = normalizeGatewayUrl(trimmedUrl);
                    return (
                      <div
                        style={{
                          fontSize: 12,
                          color: "var(--tvx-warning)",
                          lineHeight: 1.5,
                          padding: "8px 10px",
                          borderRadius: 10,
                          border: "1px solid color-mix(in srgb, var(--tvx-warning) 35%, transparent)",
                          background: "color-mix(in srgb, var(--tvx-warning) 8%, transparent)",
                        }}
                      >
                        Со страницы HTTPS браузер блокирует подключение к <code>http://</code>-шлюзу (Mixed Content).{" "}
                        {safeHref ? (
                          <a
                            href={safeHref}
                            target="_blank"
                            rel="noopener noreferrer"
                            style={{ color: "var(--tvx-accent)", textDecoration: "underline", wordBreak: "break-all" }}
                          >
                            Открыть напрямую {safeHref}
                          </a>
                        ) : (
                          <span>Укажите корректный http/https адрес шлюза</span>
                        )}{" "}
                        или настройте HTTPS (Caddy/Nginx), либо выберите локальный режим ниже.
                      </div>
                    );
                  }
                  return (
                    <div style={{ fontSize: 12, color: "var(--tvx-warning)" }}>
                      Шлюз {syncServerUrl} пока недоступен — нажмите «Войти» после запуска сервера, проверьте URL или выберите локальный режим ниже.
                    </div>
                  );
                })()}

                {error && <div role="alert" style={{ fontSize: 12.5, color: "var(--tvx-danger)" }}>{error}</div>}

                <Button type="submit" variant="filled" loading={busy} disabled={busy}>
                  {authTab === "register" ? "Создать аккаунт и продолжить" : "Войти и продолжить"}
                </Button>
              </form>

              <div
                style={{
                  borderTop: "1px solid var(--tvx-border)",
                  paddingTop: 14,
                  display: "flex",
                  flexDirection: "column",
                  gap: 8,
                }}
              >
                <Button type="button" onClick={handleLocalStart}>
                  Работать локально без аккаунта
                </Button>
                <p style={{ fontSize: 11.5, color: "var(--tvx-muted)", textAlign: "center" }}>
                  Подключить аккаунт VoxSync и облачную синхронизацию можно в любой момент в Настройках.
                </p>
              </div>
            </>
          )}

          {step === 2 && (
            <>
              <div>
                <h1 style={{ fontSize: 20, fontWeight: 600, marginBottom: 6 }}>Мастер-пароль шифрования (E2EE)</h1>
                <p style={{ fontSize: 13, color: "var(--tvx-muted)", lineHeight: 1.5 }}>
                  Ключ XChaCha20-Poly1305 вычисляется только на вашем устройстве. Сервер никогда не видит пароли и приватные SSH-ключи.
                </p>
              </div>

              <form onSubmit={handleVaultPasswordSubmit} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  <label htmlFor="onb-master" style={{ fontSize: 12, color: "var(--tvx-text-secondary)" }}>
                    Мастер-пароль сейфа
                  </label>
                  <Input
                    id="onb-master"
                    type="password"
                    style={{ width: "100%" }}
                    value={masterPassword}
                    onValueChange={setMasterPassword}
                    placeholder="Надёжная фраза..."
                  />
                </div>

                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <div style={{ display: "flex", gap: 4, flex: 1 }}>
                    {[1, 2, 3, 4].map((lvl) => (
                      <span
                        key={lvl}
                        style={{
                          flex: 1,
                          height: 4,
                          borderRadius: 2,
                          background:
                            strengthScore >= lvl
                              ? strengthScore <= 1
                                ? "var(--tvx-danger)"
                                : strengthScore <= 2
                                  ? "var(--tvx-warning)"
                                  : "var(--tvx-emerald)"
                              : "var(--tvx-border)",
                        }}
                      />
                    ))}
                  </div>
                  {masterPassword.length > 0 && (
                    <span
                      role="status"
                      aria-live="polite"
                      style={{
                        fontSize: 11.5,
                        fontWeight: 600,
                        minWidth: 72,
                        textAlign: "right",
                        color:
                          strengthScore <= 1
                            ? "var(--tvx-danger)"
                            : strengthScore <= 2
                              ? "var(--tvx-warning)"
                              : "var(--tvx-emerald)",
                      }}
                    >
                      {strengthScore <= 1
                        ? "Слабый"
                        : strengthScore === 2
                          ? "Средний"
                          : strengthScore === 3
                            ? "Хороший"
                            : "Надёжный"}
                    </span>
                  )}
                </div>

                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  <label htmlFor="onb-master-confirm" style={{ fontSize: 12, color: "var(--tvx-text-secondary)" }}>
                    Повторите мастер-пароль
                  </label>
                  <Input
                    id="onb-master-confirm"
                    type="password"
                    style={{ width: "100%" }}
                    value={confirmMaster}
                    onValueChange={setConfirmMaster}
                    placeholder="Повторите ввод..."
                  />
                </div>

                {error && <div role="alert" style={{ fontSize: 12.5, color: "var(--tvx-danger)" }}>{error}</div>}

                <div style={{ display: "flex", justifyContent: "space-between", gap: 8, marginTop: 4, flexWrap: "wrap" }}>
                  <Button type="button" onClick={() => setStep(1)}>
                    Назад
                  </Button>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    {!hasEncryptedVaultOnDisk && (
                      <Button
                        type="button"
                        onClick={() => {
                          setMasterPassword("");
                          setError(null);
                          setStep(3);
                        }}
                      >
                        Без пароля
                      </Button>
                    )}
                    <Button type="submit" variant="filled">
                      Зашифровать сейф
                    </Button>
                  </div>
                </div>
              </form>
            </>
          )}

          {step === 3 && (
            <>
              <div>
                <h1 style={{ fontSize: 20, fontWeight: 600, marginBottom: 6 }}>Сейф готов к работе</h1>
                <p style={{ fontSize: 13, color: "var(--tvx-muted)", lineHeight: 1.5 }}>
                  Откроется чистый список серверов. Вы можете сразу перенести хосты из локального конфига OpenSSH или начать с нуля.
                </p>
              </div>

              {discoveredHosts.length > 0 ? (
                <div
                  style={{
                    padding: 14,
                    borderRadius: 12,
                    border: "1px solid var(--tvx-accent-border)",
                    background: "var(--tvx-accent-soft)",
                    display: "flex",
                    flexDirection: "column",
                    gap: 8,
                  }}
                >
                  <div style={{ fontSize: 13.5, fontWeight: 600 }}>
                    Найден конфиг {discoveredSshPath}
                  </div>
                  <div style={{ fontSize: 12.5, color: "var(--tvx-text-secondary)" }}>
                    Обнаружено серверов: {discoveredHosts.length}
                    {discoveredTunnels.length > 0 ? `, туннелей: ${discoveredTunnels.length}` : ""}.
                  </div>
                  <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, cursor: "pointer" }}>
                    <Checkbox checked={shouldImportSsh} onCheckedChange={setShouldImportSsh} />
                    <span>Импортировать найденные серверы при входе</span>
                  </label>
                </div>
              ) : (
                <div
                  style={{
                    padding: 14,
                    borderRadius: 12,
                    border: "1px solid var(--tvx-border)",
                    background: "var(--tvx-surface)",
                    fontSize: 12.5,
                    color: "var(--tvx-muted)",
                  }}
                >
                  {gatewayHostLocalDisabled ? (
                    <>
                      Автосканирование <code>~/.ssh/config</code> на стороне сервера отключено в режиме Cloud Bastion. Вы можете загрузить свой файл <code>~/.ssh/config</code> или PuTTY на экране «Хосты».
                    </>
                  ) : gatewayAuthRequired && !authUser ? (
                    <>
                      Автоимпорт локального <code>~/.ssh/config</code> доступен после входа в аккаунт VoxSync. Добавить первый сервер или загрузить файл вручную можно на экране «Хосты».
                    </>
                  ) : (
                    <>
                      Конфигурация <code>~/.ssh/config</code> пуста или не найдена. Добавить первый сервер или импортировать PuTTY/OpenSSH можно на экране «Хосты».
                    </>
                  )}
                </div>
              )}

              {error && <div role="alert" style={{ fontSize: 12.5, color: "var(--tvx-danger)" }}>{error}</div>}

              <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                <Button type="button" onClick={() => setStep(2)}>
                  Назад
                </Button>
                <Button
                  variant="filled"
                  loading={busy}
                  onClick={() => void handleFinish(discoveredHosts.length > 0 && shouldImportSsh)}
                >
                  {discoveredHosts.length > 0 && shouldImportSsh ? "Импортировать и открыть Хосты" : "Начать с чистого сейфа"}
                </Button>
              </div>
            </>
          )}
        </Glass>
      </div>
    </div>
  );
}
