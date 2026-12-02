import { useState } from "react";
import { Button, Input, Select } from "glisse";
import { backend, useTerminvoxStore } from "../store/useTerminvoxStore";

export function KeychainSecurityView() {
  const snapshot = useTerminvoxStore((s) => s.snapshot);
  const addKeyRecord = useTerminvoxStore((s) => s.addKeyRecord);
  const persistSnapshot = useTerminvoxStore((s) => s.persistSnapshot);
  const initializeVaultWithPassword = useTerminvoxStore((s) => s.initializeVaultWithPassword);
  const masterKey = useTerminvoxStore((s) => s.masterKey);
  const syncServerUrl = useTerminvoxStore((s) => s.syncServerUrl);
  const setSyncServerUrl = useTerminvoxStore((s) => s.setSyncServerUrl);
  const syncNow = useTerminvoxStore((s) => s.syncNow);
  const syncStatus = useTerminvoxStore((s) => s.syncStatus);
  const voxAiConfig = useTerminvoxStore((s) => s.voxAiConfig);
  const setVoxAiConfig = useTerminvoxStore((s) => s.setVoxAiConfig);

  const [keyLabel, setKeyLabel] = useState("prod-ed25519");
  const [algo, setAlgo] = useState<"ed25519" | "rsa" | "ecdsa">("ed25519");
  const [copyTargetHostId, setCopyTargetHostId] = useState(snapshot.hosts[0]?.id ?? "");
  const [newPassword, setNewPassword] = useState("");
  const [feedback, setFeedback] = useState<string | null>(null);

  const handleGenerateKey = async () => {
    setFeedback(null);
    const res = await backend.generateSshKey(algo, keyLabel.trim() || "terminvox");
    const now = Date.now();
    await addKeyRecord({
      id: `key_${crypto.randomUUID().slice(0, 8)}`,
      vaultId: snapshot.vaults[0].id,
      label: keyLabel.trim() || `${algo}-key`,
      algorithm: res.algorithm,
      fingerprintSha256: res.fingerprintSha256,
      publicKey: res.publicKey,
      privateKeyPem: res.privateKeyPem,
      updatedAt: now,
      hlc: `${now}:0:desktop`,
    });
    setFeedback(`Ключ ${keyLabel} создан (${res.fingerprintSha256})`);
  };

  const handleCopyId = async (publicKey: string) => {
    const host = snapshot.hosts.find((h) => h.id === copyTargetHostId);
    if (!host) return;
    setFeedback(null);
    try {
      await backend.exportPublicKeyToHost(
        {
          address: host.address,
          port: host.port,
          username: host.username || "root",
          password: host.password,
          trustOnFirstUse: true,
        },
        publicKey
      );
      setFeedback(`Публичный ключ установлен в ~/.ssh/authorized_keys на ${host.label}`);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div
      style={{
        height: "100%",
        padding: "70px 24px 24px",
        display: "flex",
        flexDirection: "column",
        gap: 20,
        overflowY: "auto",
      }}
    >
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <div>
          <h2 style={{ fontSize: 17, fontWeight: 600 }}>Keychain, Known Hosts и Zero-Knowledge E2EE Синхронизация</h2>
          <p style={{ fontSize: 13, color: "#9CA3AF" }}>
            Генератор OpenSSH-ключей, экспорт ssh-copy-id в 1 клик, защита от MitM и Self-Hosted VoxSync.
          </p>
        </div>
        {feedback && <span style={{ fontSize: 12.5, color: "#34D399" }}>{feedback}</span>}
      </div>

      {/* Key Generator + Keys Table */}
      <div
        style={{
          padding: 16,
          borderRadius: 14,
          border: "1px solid var(--tvx-border)",
          background: "var(--tvx-surface)",
          display: "flex",
          flexDirection: "column",
          gap: 12,
        }}
      >
        <div style={{ display: "flex", gap: 10, alignItems: "end" }}>
          <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 4 }}>
            <label htmlFor="keygen-label" style={{ fontSize: 12, color: "#9CA3AF" }}>Название ключа</label>
            <Input id="keygen-label" size="sm" value={keyLabel} onValueChange={setKeyLabel} />
          </div>
          <div style={{ width: 160, display: "flex", flexDirection: "column", gap: 4 }}>
            <label htmlFor="keygen-algo" style={{ fontSize: 12, color: "#9CA3AF" }}>Алгоритм</label>
            <Select
              id="keygen-algo"
              aria-label="Алгоритм ключа"
              size="sm"
              value={algo}
              onValueChange={(v) => setAlgo(v as "ed25519" | "rsa" | "ecdsa")}
              items={[
                { value: "ed25519", label: "Ed25519 (Рек.)" },
                { value: "ecdsa", label: "ECDSA P-256" },
                { value: "rsa", label: "RSA 3072" },
              ]}
            />
          </div>
          <Button size="sm" variant="filled" onClick={() => void handleGenerateKey()}>
            Сгенерировать SSH-ключ
          </Button>
          <div style={{ width: 200, display: "flex", flexDirection: "column", gap: 4 }}>
            <label htmlFor="copyid-host" style={{ fontSize: 12, color: "#9CA3AF" }}>Цель для ssh-copy-id</label>
            <Select
              id="copyid-host"
              aria-label="Хост для ssh-copy-id"
              size="sm"
              value={copyTargetHostId}
              onValueChange={setCopyTargetHostId}
              items={snapshot.hosts.filter((h) => !h.deleted).map((h) => ({ value: h.id, label: h.label }))}
            />
          </div>
        </div>

        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5 }}>
          <thead>
            <tr style={{ color: "#9CA3AF", textAlign: "left", borderBottom: "1px solid var(--tvx-border)" }}>
              <th style={{ padding: "8px 6px", fontWeight: 500 }}>Имя</th>
              <th style={{ padding: "8px 6px", fontWeight: 500 }}>Тип</th>
              <th style={{ padding: "8px 6px", fontWeight: 500 }}>Отпечаток SHA256</th>
              <th style={{ padding: "8px 6px", fontWeight: 500, textAlign: "right" }}>Действия</th>
            </tr>
          </thead>
          <tbody>
            {snapshot.keys
              .filter((k) => !k.deleted)
              .map((k) => (
                <tr key={k.id} style={{ borderBottom: "1px solid rgba(255,255,255,0.05)" }}>
                  <td style={{ padding: "9px 6px", fontWeight: 600 }}>{k.label}</td>
                  <td style={{ padding: "9px 6px", fontFamily: "var(--tvx-mono)" }}>{k.algorithm}</td>
                  <td style={{ padding: "9px 6px", fontFamily: "var(--tvx-mono)", color: "#9CA3AF" }}>
                    {k.fingerprintSha256}
                  </td>
                  <td style={{ padding: "9px 6px", textAlign: "right" }}>
                    <div style={{ display: "inline-flex", gap: 6 }}>
                      <Button
                        size="sm"
                        onClick={() => {
                          void navigator.clipboard.writeText(k.publicKey);
                          setFeedback("Публичный ключ скопирован");
                        }}
                      >
                        Копировать .pub
                      </Button>
                      <Button size="sm" onClick={() => void handleCopyId(k.publicKey)}>
                        ssh-copy-id
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>

      {/* E2EE Master Password + Self-Hosted VoxSync + VoxAI Settings */}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
        <div
          style={{
            padding: 16,
            borderRadius: 14,
            border: "1px solid var(--tvx-border)",
            background: "var(--tvx-surface)",
            display: "flex",
            flexDirection: "column",
            gap: 12,
          }}
        >
          <h3 style={{ fontSize: 15, fontWeight: 600 }}>VoxSync · Облако или Self-Hosted Docker</h3>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <label htmlFor="sync-url" style={{ fontSize: 12, color: "#9CA3AF" }}>URL сервера синхронизации (E2EE)</label>
            <Input id="sync-url" size="sm" value={syncServerUrl} onValueChange={setSyncServerUrl} />
          </div>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span style={{ fontSize: 12.5, color: "#9CA3AF" }}>{syncStatus}</span>
            <Button size="sm" variant="filled" onClick={() => void syncNow()}>
              Синхронизировать сейчас
            </Button>
          </div>

          <div style={{ borderTop: "1px solid var(--tvx-border)", paddingTop: 12, display: "flex", gap: 8, alignItems: "end" }}>
            <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 4 }}>
              <label htmlFor="new-master-pw" style={{ fontSize: 12, color: "#9CA3AF" }}>
                {masterKey ? "Сменить мастер-пароль сейфа" : "Установить мастер-пароль E2EE"}
              </label>
              <Input
                id="new-master-pw"
                type="password"
                size="sm"
                value={newPassword}
                onValueChange={setNewPassword}
                placeholder="Минимум 8 символов..."
              />
            </div>
            <Button
              size="sm"
              onClick={async () => {
                if (newPassword.length < 4) return;
                await initializeVaultWithPassword(newPassword);
                setNewPassword("");
                setFeedback("Сейф зашифрован ключом Scrypt + XChaCha20-Poly1305");
              }}
            >
              Сохранить пароль
            </Button>
          </div>
        </div>

        {/* Known Hosts + VoxAI BYOK */}
        <div
          style={{
            padding: 16,
            borderRadius: 14,
            border: "1px solid var(--tvx-border)",
            background: "var(--tvx-surface)",
            display: "flex",
            flexDirection: "column",
            gap: 12,
          }}
        >
          <h3 style={{ fontSize: 15, fontWeight: 600 }}>VoxAI Провайдер (BYOK / Локальный Ollama)</h3>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
            <Select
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
            <Input
              aria-label="Модель ИИ"
              size="sm"
              value={voxAiConfig.model}
              onValueChange={(model) => setVoxAiConfig({ model })}
              placeholder="gemini-2.5-flash"
            />
          </div>
          <Input
            aria-label="API Ключ или Endpoint"
            size="sm"
            type="password"
            value={voxAiConfig.apiKey}
            onValueChange={(apiKey) => setVoxAiConfig({ apiKey })}
            placeholder="API ключ (для Gemini/OpenAI) или пусто для Ollama"
          />

          <div style={{ borderTop: "1px solid var(--tvx-border)", paddingTop: 10 }}>
            <h4 style={{ fontSize: 13.5, fontWeight: 600, marginBottom: 6 }}>
              Known Hosts ({snapshot.knownHosts.filter((k) => !k.deleted).length})
            </h4>
            {snapshot.knownHosts
              .filter((k) => !k.deleted)
              .slice(0, 4)
              .map((kh) => (
                <div
                  key={kh.id}
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    fontSize: 12,
                    padding: "4px 0",
                  }}
                >
                  <span style={{ fontFamily: "var(--tvx-mono)" }}>
                    {kh.host}:{kh.port} — {kh.fingerprintSha256.slice(0, 26)}...
                  </span>
                  <Button
                    size="sm"
                    destructive
                    onClick={() =>
                      void persistSnapshot({
                        ...snapshot,
                        knownHosts: snapshot.knownHosts.filter((x) => x.id !== kh.id),
                      })
                    }
                  >
                    Удалить
                  </Button>
                </div>
              ))}
          </div>
        </div>
      </div>
    </div>
  );
}
