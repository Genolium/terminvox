import { useState } from "react";
import { Button, Dialog, Glass, Input } from "glisse";
import { useIsMobile } from "../hooks/useIsMobile";
import { useTerminvoxStore } from "../store/useTerminvoxStore";
import { TerminvoxLogo } from "./TerminvoxLogo";

export function VaultGate() {
  const isMobile = useIsMobile();
  const authUser = useTerminvoxStore((s) => s.authUser);
  const unlockVault = useTerminvoxStore((s) => s.unlockVault);
  const resetLocalVault = useTerminvoxStore((s) => s.resetLocalVault);

  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password || busy) return;
    setBusy(true);
    setError(null);
    try {
      await unlockVault(password);
      setPassword("");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isAuthErr = /401|403|unauthorized|токен|сесс/i.test(msg);
      const isNetworkErr = /fetch|network|timeout|abort|502|503|504|500|HTTP 5\d\d|ECONN|Failed to fetch/i.test(msg);
      setError(
        isAuthErr
          ? "Сессия истекла или отозвана. Выполните сброс и войдите заново."
          : isNetworkErr
            ? `Ошибка подключения к шлюзу: ${msg}`
            : "Неверный мастер-пароль. Расшифровка XChaCha20-Poly1305 отклонена."
      );
    } finally {
      setBusy(false);
    }
  };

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
      <div style={{ width: 420, maxWidth: "100%", margin: "auto 0" }}>
        <Glass
          variant="regular"
          style={{
            borderRadius: 22,
            padding: isMobile ? 18 : 24,
            display: "flex",
            flexDirection: "column",
            gap: isMobile ? 14 : 16,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <TerminvoxLogo width={24} height={14} />
              <span style={{ fontSize: 13.5, fontWeight: 600 }}>Terminvox</span>
            </div>
            <span style={{ fontFamily: "var(--tvx-mono)", fontSize: 11.5, color: "var(--tvx-muted)" }}>
              {authUser ? authUser.email : "Локальный сейф"}
            </span>
          </div>

          <div>
            <h1 style={{ fontSize: 20, fontWeight: 600, marginBottom: 6 }}>Сейф заблокирован</h1>
            <p style={{ fontSize: 13, color: "var(--tvx-muted)", lineHeight: 1.5 }}>
              Введите мастер-пароль для расшифровки хостов, ключей и паролей (Scrypt + XChaCha20-Poly1305).
            </p>
          </div>

          <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <label htmlFor="vault-master-pw" style={{ fontSize: 12.5, color: "var(--tvx-text-secondary)" }}>
              Мастер-пароль
            </label>
            <Input
              id="vault-master-pw"
              type="password"
              autoFocus
              style={{ width: "100%" }}
              value={password}
              onValueChange={setPassword}
              placeholder="Введите мастер-пароль..."
            />
            {error && (
              <div role="alert" style={{ fontSize: 12.5, color: "var(--tvx-danger)" }}>
                {error}
              </div>
            )}
            <div style={{ display: "flex", gap: 8, justifyContent: "space-between", marginTop: 4, flexWrap: "wrap" }}>
              <Button type="button" destructive onClick={() => setConfirmResetOpen(true)}>
                Сбросить / Выйти
              </Button>
              <Button type="submit" variant="filled" loading={busy} disabled={busy || !password}>
                Разблокировать
              </Button>
            </div>
          </form>
        </Glass>
      </div>

      <Dialog
        open={confirmResetOpen}
        onOpenChange={setConfirmResetOpen}
        title="Сбросить локальный сейф и выйти?"
        description="Локальная зашифрованная копия и активная сессия на этом устройстве будут удалены, после чего откроется стартовый экран входа."
        actions={
          <>
            <Button onClick={() => setConfirmResetOpen(false)}>Отмена</Button>
            <Button
              variant="filled"
              destructive
              onClick={() => {
                setConfirmResetOpen(false);
                void resetLocalVault();
              }}
            >
              Сбросить и выйти
            </Button>
          </>
        }
      />
    </div>
  );
}
