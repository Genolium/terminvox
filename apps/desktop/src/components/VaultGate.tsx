import { useState } from "react";
import { Button, Dialog, Glass, Input } from "glisse";
import { useTerminvoxStore } from "../store/useTerminvoxStore";

export function VaultGate() {
  const authUser = useTerminvoxStore((s) => s.authUser);
  const unlockVault = useTerminvoxStore((s) => s.unlockVault);
  const resetLocalVault = useTerminvoxStore((s) => s.resetLocalVault);

  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password) return;
    setBusy(true);
    setError(null);
    try {
      await unlockVault(password);
    } catch {
      setError("Неверный мастер-пароль. Расшифровка XChaCha20-Poly1305 отклонена.");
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
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 16,
      }}
    >
      <div style={{ width: 420, maxWidth: "100%" }}>
        <Glass
          variant="regular"
          style={{
            borderRadius: 22,
            padding: 24,
            display: "flex",
            flexDirection: "column",
            gap: 16,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <svg width="20" height="12" viewBox="0 0 22 14" fill="none" aria-hidden="true">
                <path
                  d="M1 7C3.8 1.5 6.8 1.5 9.6 7C12.4 12.5 15.4 12.5 18.2 7C19.4 4.5 20.4 4.5 21 7"
                  stroke="var(--tvx-accent)"
                  strokeWidth="1.75"
                  strokeLinecap="round"
                />
              </svg>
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
              style={{ width: "100%" }}
              value={password}
              onValueChange={setPassword}
              placeholder="Введите мастер-пароль..."
            />
            {error && <div style={{ fontSize: 12.5, color: "var(--tvx-danger)" }}>{error}</div>}
            <div style={{ display: "flex", gap: 8, justifyContent: "space-between", marginTop: 4 }}>
              <Button type="button" destructive onClick={() => setConfirmResetOpen(true)}>
                Сбросить / Выйти
              </Button>
              <Button type="submit" variant="filled" loading={busy}>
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
