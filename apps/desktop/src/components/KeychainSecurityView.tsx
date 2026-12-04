import { useEffect, useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import type { SshConnectRequest } from "@terminvox/transport";
import { randomUuid, resolveEffectiveHostConfig, tickHlc } from "@terminvox/core";

async function computeOpenSshPubFingerprint(publicKey: string): Promise<string | null> {
  const parts = publicKey.trim().split(/\s+/);
  const b64 = parts.length >= 2 ? parts[1] : "";
  if (!b64 || typeof crypto === "undefined" || !crypto.subtle) return null;
  try {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    const arr = new Uint8Array(digest);
    let out = "";
    for (let i = 0; i < arr.length; i++) out += String.fromCharCode(arr[i]);
    return `SHA256:${btoa(out).replace(/=+$/, "")}`;
  } catch {
    return null;
  }
}
import { Button, Input, Modal, Select } from "glisse";
import { useIsMobile } from "../hooks/useIsMobile";
import { backend, formatLocalDateStamp, useTerminvoxStore } from "../store/useTerminvoxStore";

function copyTextSafe(text: string): void {
  if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    void navigator.clipboard.writeText(text).catch(() => {});
    return;
  }
  if (typeof document === "undefined") return;
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  try {
    document.execCommand("copy");
  } catch {
    // Best-effort clipboard fallback for non-secure HTTP contexts
  } finally {
    document.body.removeChild(ta);
  }
}

export function KeychainSecurityView() {
  const isMobile = useIsMobile();
  const { snapHosts, snapKeys, snapIdentities, snapKnownHosts, defaultVaultId } = useTerminvoxStore(
    useShallow((s) => ({
      snapHosts: s.snapshot.hosts,
      snapKeys: s.snapshot.keys,
      snapIdentities: s.snapshot.identities,
      snapKnownHosts: s.snapshot.knownHosts,
      defaultVaultId: s.snapshot.vaults[0]?.id ?? "vault_personal",
    }))
  );
  const addKeyRecord = useTerminvoxStore((s) => s.addKeyRecord);
  const deleteKeyRecord = useTerminvoxStore((s) => s.deleteKeyRecord);
  const addIdentityRecord = useTerminvoxStore((s) => s.addIdentityRecord);
  const deleteIdentityRecord = useTerminvoxStore((s) => s.deleteIdentityRecord);
  const persistSnapshot = useTerminvoxStore((s) => s.persistSnapshot);

  const activeHosts = useMemo(() => snapHosts.filter((h) => !h.deleted), [snapHosts]);
  const activeKeys = useMemo(() => snapKeys.filter((k) => !k.deleted), [snapKeys]);
  const activeIdentities = useMemo(() => snapIdentities.filter((i) => !i.deleted), [snapIdentities]);
  const activeKnownHosts = useMemo(() => snapKnownHosts.filter((k) => !k.deleted), [snapKnownHosts]);

  const [keyLabel, setKeyLabel] = useState("");
  const [algo, setAlgo] = useState<"ed25519" | "rsa" | "ecdsa">("ed25519");
  const [copyTargetHostId, setCopyTargetHostId] = useState(activeHosts[0]?.id ?? "");
  const [feedback, setFeedbackState] = useState<{ text: string; isError: boolean } | null>(null);
  const setFeedback = (msg: string | null, isError = false) => {
    setFeedbackState(msg ? { text: msg, isError } : null);
  };

  useEffect(() => {
    if (activeHosts.length === 0) {
      if (copyTargetHostId) setCopyTargetHostId("");
      return;
    }
    if (!activeHosts.some((h) => h.id === copyTargetHostId)) {
      setCopyTargetHostId(activeHosts[0].id);
    }
  }, [activeHosts, copyTargetHostId]);

  // Import existing key modal
  const [importOpen, setImportOpen] = useState(false);
  const [importLabel, setImportLabel] = useState("");
  const [importPublic, setImportPublic] = useState("");
  const [importPrivate, setImportPrivate] = useState("");

  // New identity form
  const [idLabel, setIdLabel] = useState("");
  const [idUser, setIdUser] = useState("");
  const [idPass, setIdPass] = useState("");
  const [idKeyId, setIdKeyId] = useState("");
  const [confirmDeleteKeyId, setConfirmDeleteKeyId] = useState<string | null>(null);
  const [confirmDeleteIdentId, setConfirmDeleteIdentId] = useState<string | null>(null);
  const [confirmDeleteKnownHostId, setConfirmDeleteKnownHostId] = useState<string | null>(null);

  const handleGenerateKey = async () => {
    setFeedback(null);
    try {
      const label = keyLabel.trim() || `${algo}-${formatLocalDateStamp()}`;
      const res = await backend.generateSshKey(algo, label);
      const now = Date.now();
      await addKeyRecord({
        id: `key_${randomUuid().slice(0, 8)}`,
        vaultId: defaultVaultId,
        label,
        algorithm: res.algorithm,
        fingerprintSha256: res.fingerprintSha256,
        publicKey: res.publicKey,
        privateKeyPem: res.privateKeyPem,
        updatedAt: now,
        hlc: `${now}:0:desktop`,
      });
      setKeyLabel("");
      setFeedback(`Ключ ${label} создан (${res.fingerprintSha256})`);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : String(err), true);
    }
  };

  const handleImportKey = async () => {
    if (!importLabel.trim() || !importPrivate.trim()) {
      setFeedback("Укажите название и содержимое приватного ключа (PEM / OpenSSH).", true);
      return;
    }
    const privTrimmed = importPrivate.trim();
    if (!/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(privTrimmed)) {
      setFeedback("Некорректный формат приватного ключа: ожидается PEM / OpenSSH заголовок.", true);
      return;
    }
    const pubTrimmed = importPublic.trim();
    const detectedAlgo: "ed25519" | "rsa" | "ecdsa" =
      pubTrimmed.includes("ssh-rsa") || privTrimmed.includes("RSA PRIVATE KEY")
        ? "rsa"
        : pubTrimmed.includes("ecdsa-sha2") || privTrimmed.includes("EC PRIVATE KEY")
          ? "ecdsa"
          : "ed25519";
    setFeedback(null);
    try {
      const now = Date.now();
      const computedFp = pubTrimmed ? await computeOpenSshPubFingerprint(pubTrimmed) : null;
      await addKeyRecord({
        id: `key_${randomUuid().slice(0, 8)}`,
        vaultId: defaultVaultId,
        label: importLabel.trim(),
        algorithm: detectedAlgo,
        fingerprintSha256: computedFp || `SHA256:imported_${now.toString(36)}`,
        publicKey: pubTrimmed || "(imported private key)",
        privateKeyPem: privTrimmed,
        updatedAt: now,
        hlc: `${now}:0:desktop`,
      });
      setImportLabel("");
      setImportPublic("");
      setImportPrivate("");
      setImportOpen(false);
      setFeedback("Приватный ключ сохранён в зашифрованном Keychain.");
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : String(err), true);
    }
  };

  const handleCopyId = async (publicKey: string) => {
    const host = activeHosts.find((h) => h.id === copyTargetHostId);
    if (!host) {
      setFeedback("Сначала выберите целевой хост для ssh-copy-id.", true);
      return;
    }
    setFeedback(null);
    try {
      const snap = useTerminvoxStore.getState().snapshot;
      const groupsMap = new Map(snap.groups.filter((g) => !g.deleted).map((g) => [g.id, g]));
      const idsMap = new Map(activeIdentities.map((i) => [i.id, i]));
      const keysMap = new Map(activeKeys.map((k) => [k.id, k]));
      const eff = resolveEffectiveHostConfig(host, groupsMap, idsMap, keysMap, snap.defaultThemeId);
      const known = activeKnownHosts.find((k) => k.host === host.address && k.port === host.port);
      let jumpHost: SshConnectRequest["host"]["jumpHost"] | undefined;
      if (eff.jumpHostId) {
        const jHost = activeHosts.find((h) => h.id === eff.jumpHostId);
        if (jHost) {
          const jEff = resolveEffectiveHostConfig(jHost, groupsMap, idsMap, keysMap, snap.defaultThemeId);
          const jKnown = activeKnownHosts.find((k) => k.host === jHost.address && k.port === jHost.port);
          jumpHost = {
            address: jHost.address,
            port: jHost.port,
            username: jEff.username || "root",
            password: jEff.password,
            privateKeyPem: jEff.privateKeyPem,
            passphrase: jEff.passphrase,
            expectedFingerprintSha256: jKnown?.fingerprintSha256,
            trustOnFirstUse: !jKnown,
          };
        }
      }
      await backend.exportPublicKeyToHost(
        {
          address: host.address,
          port: host.port,
          username: eff.username || "root",
          password: eff.password,
          privateKeyPem: eff.privateKeyPem,
          passphrase: eff.passphrase,
          expectedFingerprintSha256: known?.fingerprintSha256,
          trustOnFirstUse: !known,
          legacyKex: host.legacyKex,
          agentForwarding: host.agentForwarding,
          jumpHost,
        },
        publicKey
      );
      setFeedback(`Публичный ключ установлен в ~/.ssh/authorized_keys на ${host.label}`);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : String(err), true);
    }
  };

  const handleAddIdentity = async () => {
    if (!idLabel.trim() || !idUser.trim()) {
      setFeedback("Укажите название профиля Identity и логин.", true);
      return;
    }
    setFeedback(null);
    try {
      const now = Date.now();
      await addIdentityRecord({
        id: `ident_${randomUuid().slice(0, 8)}`,
        vaultId: defaultVaultId,
        label: idLabel.trim(),
        username: idUser.trim(),
        password: idPass || undefined,
        keyId: idKeyId || undefined,
        updatedAt: now,
        hlc: `${now}:0:desktop`,
      });
      setIdLabel("");
      setIdUser("");
      setIdPass("");
      setIdKeyId("");
      setFeedback("Личность добавлена в Keychain.");
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : String(err), true);
    }
  };

  return (
    <div
      className="tvx-page"
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 20,
        overflowY: "auto",
      }}
    >
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <div>
          <h2 style={{ fontSize: 17, fontWeight: 600 }}>Keychain · SSH-ключи, Identities и Known Hosts</h2>
          <p style={{ fontSize: 13, color: "var(--tvx-muted)" }}>
            Генерация и импорт OpenSSH-ключей, многоразовые профили входа (Identities) и защита от MitM.
          </p>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          {feedback && (
            <span
              role={feedback.isError ? "alert" : "status"}
              style={{ fontSize: 12.5, color: feedback.isError ? "var(--tvx-danger)" : "var(--tvx-emerald)" }}
            >
              {feedback.text}
            </span>
          )}
          <Button size="sm" onClick={() => setImportOpen(true)}>
            Импорт .pem / ключа
          </Button>
        </div>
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
        <div style={{ display: "flex", gap: 10, alignItems: "end", flexWrap: "wrap" }}>
          <div style={{ flex: 1, minWidth: 180, display: "flex", flexDirection: "column", gap: 4 }}>
            <label htmlFor="keygen-label" style={{ fontSize: 12, color: "var(--tvx-muted)" }}>
              Название ключа
            </label>
            <Input
              id="keygen-label"
              size="sm"
              value={keyLabel}
              onValueChange={setKeyLabel}
              placeholder="work-ed25519"
            />
          </div>
          <div style={{ width: isMobile ? "100%" : 160, display: "flex", flexDirection: "column", gap: 4 }}>
            <label htmlFor="keygen-algo" style={{ fontSize: 12, color: "var(--tvx-muted)" }}>
              Алгоритм
            </label>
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
          {activeHosts.length > 0 && (
            <div style={{ width: isMobile ? "100%" : 200, display: "flex", flexDirection: "column", gap: 4 }}>
              <label htmlFor="copyid-host" style={{ fontSize: 12, color: "var(--tvx-muted)" }}>
                Цель для ssh-copy-id
              </label>
              <Select
                id="copyid-host"
                aria-label="Хост для ssh-copy-id"
                size="sm"
                value={copyTargetHostId}
                onValueChange={setCopyTargetHostId}
                items={activeHosts.map((h) => ({ value: h.id, label: h.label }))}
              />
            </div>
          )}
        </div>

        {activeKeys.length === 0 ? (
          <div style={{ padding: 18, textAlign: "center", fontSize: 13, color: "var(--tvx-muted)" }}>
            В сейфе пока нет SSH-ключей. Сгенерируйте новую пару Ed25519 или импортируйте существующий приватный ключ.
          </div>
        ) : isMobile ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {activeKeys.map((k) => (
              <div
                key={k.id}
                style={{
                  padding: 12,
                  borderRadius: 10,
                  border: "1px solid var(--tvx-border-soft)",
                  background: "var(--tvx-elevated)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 8,
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                  <span style={{ fontWeight: 600, fontSize: 13.5 }}>{k.label}</span>
                  <span style={{ fontFamily: "var(--tvx-mono)", fontSize: 11.5, color: "var(--tvx-accent)" }}>{k.algorithm}</span>
                </div>
                <div style={{ fontFamily: "var(--tvx-mono)", fontSize: 11.5, color: "var(--tvx-muted)", overflowWrap: "anywhere" }}>
                  {k.fingerprintSha256}
                </div>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  <Button
                    size="sm"
                    onClick={() => {
                      copyTextSafe(k.publicKey);
                      setFeedback("Публичный ключ скопирован");
                    }}
                  >
                    Копировать .pub
                  </Button>
                  {activeHosts.length > 0 && (
                    <Button size="sm" onClick={() => void handleCopyId(k.publicKey)}>
                      ssh-copy-id
                    </Button>
                  )}
                  {confirmDeleteKeyId === k.id ? (
                    <>
                      <Button
                        size="sm"
                        destructive
                        variant="filled"
                        onClick={() => {
                          setConfirmDeleteKeyId(null);
                          void deleteKeyRecord(k.id);
                        }}
                      >
                        Удалить
                      </Button>
                      <Button size="sm" onClick={() => setConfirmDeleteKeyId(null)}>
                        Отмена
                      </Button>
                    </>
                  ) : (
                    <Button size="sm" destructive aria-label={`Удалить ключ ${k.label}`} onClick={() => setConfirmDeleteKeyId(k.id)}>
                      ×
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5 }}>
            <thead>
              <tr style={{ color: "var(--tvx-muted)", textAlign: "left", borderBottom: "1px solid var(--tvx-border)" }}>
                <th style={{ padding: "8px 6px", fontWeight: 500 }}>Имя</th>
                <th style={{ padding: "8px 6px", fontWeight: 500 }}>Тип</th>
                <th style={{ padding: "8px 6px", fontWeight: 500 }}>Отпечаток SHA256</th>
                <th style={{ padding: "8px 6px", fontWeight: 500, textAlign: "right" }}>Действия</th>
              </tr>
            </thead>
            <tbody>
              {activeKeys.map((k) => (
                <tr key={k.id} style={{ borderBottom: "1px solid var(--tvx-border-soft)" }}>
                  <td style={{ padding: "9px 6px", fontWeight: 600 }}>{k.label}</td>
                  <td style={{ padding: "9px 6px", fontFamily: "var(--tvx-mono)" }}>{k.algorithm}</td>
                  <td style={{ padding: "9px 6px", fontFamily: "var(--tvx-mono)", color: "var(--tvx-muted)" }}>
                    {k.fingerprintSha256}
                  </td>
                  <td style={{ padding: "9px 6px", textAlign: "right" }}>
                    <div style={{ display: "inline-flex", gap: 6 }}>
                      <Button
                        size="sm"
                        onClick={() => {
                          copyTextSafe(k.publicKey);
                          setFeedback("Публичный ключ скопирован");
                        }}
                      >
                        Копировать .pub
                      </Button>
                      {activeHosts.length > 0 && (
                        <Button size="sm" onClick={() => void handleCopyId(k.publicKey)}>
                          ssh-copy-id
                        </Button>
                      )}
                      {confirmDeleteKeyId === k.id ? (
                        <>
                          <Button
                            size="sm"
                            destructive
                            variant="filled"
                            onClick={() => {
                              setConfirmDeleteKeyId(null);
                              void deleteKeyRecord(k.id);
                            }}
                          >
                            Удалить
                          </Button>
                          <Button size="sm" onClick={() => setConfirmDeleteKeyId(null)}>
                            Отмена
                          </Button>
                        </>
                      ) : (
                        <Button size="sm" destructive aria-label={`Удалить ключ ${k.label}`} onClick={() => setConfirmDeleteKeyId(k.id)}>
                          ×
                        </Button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* Bottom 2 Columns: Identities + Known Hosts */}
      <div className="tvx-grid-2">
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
          <h3 style={{ fontSize: 15, fontWeight: 600 }}>Identities (связки логин + ключ/пароль)</h3>
          <div className="tvx-identity-grid">
            <Input aria-label="Название профиля" size="sm" value={idLabel} onValueChange={setIdLabel} placeholder="DevOps" />
            <Input aria-label="Логин" size="sm" value={idUser} onValueChange={setIdUser} placeholder="ubuntu" />
            <Input aria-label="Пароль" size="sm" type="password" value={idPass} onValueChange={setIdPass} placeholder="Пароль (опц.)" />
            <Button
              className="tvx-span-full"
              size="sm"
              variant="filled"
              style={{ whiteSpace: "nowrap" }}
              onClick={() => void handleAddIdentity()}
            >
              + Добавить
            </Button>
          </div>
          {activeKeys.length > 0 && (
            <Select
              aria-label="Привязанный SSH-ключ"
              size="sm"
              value={idKeyId}
              onValueChange={setIdKeyId}
              items={[{ value: "", label: "Без привязанного ключа" }, ...activeKeys.map((k) => ({ value: k.id, label: k.label }))]}
            />
          )}
          {activeIdentities.length === 0 ? (
            <div style={{ fontSize: 12.5, color: "var(--tvx-muted)" }}>Нет сохранённых Identities.</div>
          ) : (
            activeIdentities.map((ident) => (
              <div
                key={ident.id}
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  padding: "6px 0",
                  borderBottom: "1px solid var(--tvx-border-soft)",
                  fontSize: 12.5,
                }}
              >
                <span>
                  <strong>{ident.label}</strong> · <span style={{ fontFamily: "var(--tvx-mono)", color: "var(--tvx-muted)" }}>{ident.username}</span>
                </span>
                {confirmDeleteIdentId === ident.id ? (
                  <div style={{ display: "inline-flex", gap: 6 }}>
                    <Button
                      size="sm"
                      destructive
                      variant="filled"
                      onClick={() => {
                        setConfirmDeleteIdentId(null);
                        void deleteIdentityRecord(ident.id);
                      }}
                    >
                      Удалить
                    </Button>
                    <Button size="sm" onClick={() => setConfirmDeleteIdentId(null)}>
                      Отмена
                    </Button>
                  </div>
                ) : (
                  <Button size="sm" destructive onClick={() => setConfirmDeleteIdentId(ident.id)}>
                    Удалить
                  </Button>
                )}
              </div>
            ))
          )}
        </div>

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
          <h3 style={{ fontSize: 15, fontWeight: 600 }}>Known Hosts · Защита от MitM ({activeKnownHosts.length})</h3>
          {activeKnownHosts.length === 0 ? (
            <div style={{ fontSize: 12.5, color: "var(--tvx-muted)" }}>
              Доверенные отпечатки SHA256 серверов появятся здесь автоматически после первого SSH-подключения.
            </div>
          ) : (
            activeKnownHosts.map((kh) => (
              <div
                key={kh.id}
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  fontSize: 12,
                  padding: "4px 0",
                  borderBottom: "1px solid var(--tvx-border-soft)",
                }}
              >
                <span style={{ fontFamily: "var(--tvx-mono)" }}>
                  {kh.host}:{kh.port} — {kh.fingerprintSha256.slice(0, 28)}...
                </span>
                {confirmDeleteKnownHostId === kh.id ? (
                  <div style={{ display: "inline-flex", gap: 6 }}>
                    <Button
                      size="sm"
                      destructive
                      variant="filled"
                      onClick={async () => {
                        try {
                          const now = Date.now();
                          const nextHlc = tickHlc(kh.hlc, now, "desktop");
                          const snap = useTerminvoxStore.getState().snapshot;
                          await persistSnapshot({
                            ...snap,
                            knownHosts: snap.knownHosts.map((x) =>
                              x.id === kh.id ? { ...x, deleted: true, updatedAt: now, hlc: nextHlc } : x
                            ),
                          });
                          setConfirmDeleteKnownHostId(null);
                          setFeedback(`Отпечаток ${kh.host}:${kh.port} отозван.`);
                        } catch (err) {
                          setFeedback(err instanceof Error ? err.message : String(err), true);
                        }
                      }}
                    >
                      Отозвать
                    </Button>
                    <Button size="sm" onClick={() => setConfirmDeleteKnownHostId(null)}>
                      Отмена
                    </Button>
                  </div>
                ) : (
                  <Button size="sm" destructive onClick={() => setConfirmDeleteKnownHostId(kh.id)}>
                    Отозвать
                  </Button>
                )}
              </div>
            ))
          )}
        </div>
      </div>

      {/* Import Key Modal */}
      <Modal
        open={importOpen}
        onOpenChange={setImportOpen}
        title="Импортировать существующий SSH-ключ"
        size="sm"
        footer={
          <div style={{ display: "flex", gap: 8 }}>
            <Button onClick={() => setImportOpen(false)}>Отмена</Button>
            <Button variant="filled" onClick={() => void handleImportKey()}>
              Сохранить в Keychain
            </Button>
          </div>
        }
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <Input
            aria-label="Название импортируемого ключа"
            size="sm"
            value={importLabel}
            onValueChange={setImportLabel}
            placeholder="Название ключа (например: legacy-prod)"
          />
          <Input
            aria-label="Публичный ключ (.pub)"
            size="sm"
            value={importPublic}
            onValueChange={setImportPublic}
            placeholder="ssh-ed25519 AAAA... (необязательно)"
          />
          <textarea
            aria-label="Приватный ключ PEM / OpenSSH"
            rows={6}
            value={importPrivate}
            onChange={(e) => setImportPrivate(e.target.value)}
            placeholder={"-----BEGIN OPENSSH PRIVATE KEY-----\n...\n-----END OPENSSH PRIVATE KEY-----"}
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
        </div>
      </Modal>
    </div>
  );
}
