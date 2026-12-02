import { useState } from "react";
import { Button, Glass, Input } from "glisse";
import { useTerminvoxStore } from "../store/useTerminvoxStore";

export function VaultGate() {
  const hasEncryptedVaultOnDisk = useTerminvoxStore((s) => s.hasEncryptedVaultOnDisk);
  const unlockVault = useTerminvoxStore((s) => s.unlockVault);
  const initializeVaultWithPassword = useTerminvoxStore((s) => s.initializeVaultWithPassword);
  const bypassLockForDemo = useTerminvoxStore((s) => s.bypassLockForDemo);

  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password.trim()) return;
    setBusy(true);
    setError(null);
    try {
      if (hasEncryptedVaultOnDisk) {
        await unlockVault(password);
      } else {
        await initializeVaultWithPassword(password);
      }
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
        background: "#0B0C0E",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <div style={{ width: 420, maxWidth: "calc(100vw - 32px)" }}>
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
          <div>
            <h1 style={{ fontSize: 20, fontWeight: 600, marginBottom: 6 }}>
              {hasEncryptedVaultOnDisk ? "Сейф Terminvox заблокирован" : "Защита сейфа E2EE"}
            </h1>
            <p style={{ fontSize: 13, color: "#9CA3AF", lineHeight: 1.5 }}>
              Ключ шифрования (Scrypt + XChaCha20-Poly1305) вычисляется только в памяти вашего устройства.
            </p>
          </div>

          <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <label htmlFor="vault-master-pw" style={{ fontSize: 12.5, color: "#D1D5DB" }}>
              Мастер-пароль
            </label>
            <Input
              id="vault-master-pw"
              type="password"
              value={password}
              onValueChange={setPassword}
              placeholder="Введите мастер-пароль..."
            />
            {error && <div style={{ fontSize: 12.5, color: "#FCA5A5" }}>{error}</div>}
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 4 }}>
              <Button type="button" onClick={bypassLockForDemo}>
                Локальный режим без пароля
              </Button>
              <Button type="submit" variant="filled" loading={busy}>
                {hasEncryptedVaultOnDisk ? "Разблокировать" : "Зашифровать"}
              </Button>
            </div>
          </form>
        </Glass>
      </div>
    </div>
  );
}
