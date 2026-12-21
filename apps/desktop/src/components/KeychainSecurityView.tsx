import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { Button, Input, Modal, SearchField, SegmentedControl, Select } from "glisse";
import {
  computeOpenSshPubKeyFingerprint,
  detectPrivateKeyAlgorithm,
  randomUuid,
  tickHlc,
} from "@terminvox/core";
import { useIsMobile } from "../hooks/useIsMobile";
import { backend, buildSshHostConnectPayload, formatLocalDateStamp, useTerminvoxStore } from "../store/useTerminvoxStore";
import { copyTextSafe } from "../utils/clipboard";
import { downloadTextFile } from "../utils/downloadBlob";

const TeamVaultsPanel = lazy(() =>
  import("./keychain/TeamVaultsPanel").then((m) => ({ default: m.TeamVaultsPanel }))
);

export function KeychainSecurityView() {
  const isMobile = useIsMobile();
  const { snapHosts, snapGroups, snapKeys, snapIdentities, snapKnownHosts, defaultVaultId } = useTerminvoxStore(
    useShallow((s) => ({
      snapHosts: s.snapshot.hosts,
      snapGroups: s.snapshot.groups,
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
  const keychainSubTab = useTerminvoxStore((s) => s.keychainSubTab);
  const setKeychainSubTab = useTerminvoxStore((s) => s.setKeychainSubTab);

  const activeHosts = useMemo(() => snapHosts.filter((h) => !h.deleted), [snapHosts]);
  const activeGroups = useMemo(() => snapGroups.filter((g) => !g.deleted), [snapGroups]);
  const activeKeys = useMemo(() => snapKeys.filter((k) => !k.deleted), [snapKeys]);
  const activeIdentities = useMemo(() => snapIdentities.filter((i) => !i.deleted), [snapIdentities]);
  const activeKnownHosts = useMemo(() => snapKnownHosts.filter((k) => !k.deleted), [snapKnownHosts]);

  const keyUsageMap = useMemo(() => {
    const map = new Map<string, string[]>();
    const add = (keyId: string | undefined, label: string) => {
      if (!keyId) return;
      const list = map.get(keyId) ?? [];
      list.push(label);
      map.set(keyId, list);
    };
    for (const h of activeHosts) add(h.keyId, `Хост: ${h.label}`);
    for (const g of activeGroups) add(g.keyId, `Группа: ${g.name}`);
    for (const i of activeIdentities) add(i.keyId, `Identity: ${i.label}`);
    return map;
  }, [activeHosts, activeGroups, activeIdentities]);

  const identityUsageMap = useMemo(() => {
    const map = new Map<string, string[]>();
    const add = (id: string | undefined, label: string) => {
      if (!id) return;
      const list = map.get(id) ?? [];
      list.push(label);
      map.set(id, list);
    };
    for (const h of activeHosts) add(h.identityId, `Хост: ${h.label}`);
    for (const g of activeGroups) add(g.identityId, `Группа: ${g.name}`);
    return map;
  }, [activeHosts, activeGroups]);

  const [keyLabel, setKeyLabel] = useState("");
  const [algo, setAlgo] = useState<"ed25519" | "rsa" | "ecdsa">("ed25519");
  const [copyTargetHostId, setCopyTargetHostId] = useState(activeHosts[0]?.id ?? "");
  const [feedback, setFeedbackState] = useState<{ text: string; isError: boolean } | null>(null);
  const setFeedback = useCallback((msg: string | null, isError = false) => {
    setFeedbackState(msg ? { text: msg, isError } : null);
  }, []);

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
  const [importPassphrase, setImportPassphrase] = useState("");
  const [importCertificate, setImportCertificate] = useState("");
  const [importError, setImportError] = useState<string | null>(null);
  const privFileRef = useRef<HTMLInputElement | null>(null);
  const pubFileRef = useRef<HTMLInputElement | null>(null);

  const [knownHostQuery, setKnownHostQuery] = useState("");
  const filteredKnownHosts = useMemo(() => {
    const q = knownHostQuery.trim().toLowerCase();
    if (!q) return activeKnownHosts;
    return activeKnownHosts.filter(
      (kh) =>
        kh.host.toLowerCase().includes(q) ||
        kh.keyType.toLowerCase().includes(q) ||
        kh.fingerprintSha256.toLowerCase().includes(q)
    );
  }, [activeKnownHosts, knownHostQuery]);

  const closeImportModal = () => {
    setImportOpen(false);
    setImportLabel("");
    setImportPublic("");
    setImportPrivate("");
    setImportPassphrase("");
    setImportCertificate("");
    setImportError(null);
  };

  // New identity form
  const [idLabel, setIdLabel] = useState("");
  const [idUser, setIdUser] = useState("");
  const [idPass, setIdPass] = useState("");
  const [idKeyId, setIdKeyId] = useState("");
  const [confirmDeleteKeyId, setConfirmDeleteKeyId] = useState<string | null>(null);
  const [confirmDeleteIdentId, setConfirmDeleteIdentId] = useState<string | null>(null);
  const [confirmDeleteKnownHostId, setConfirmDeleteKnownHostId] = useState<string | null>(null);
  const [generatingKey, setGeneratingKey] = useState(false);
  const [importingKey, setImportingKey] = useState(false);
  const [copyingKeyId, setCopyingKeyId] = useState<string | null>(null);

  const handleGenerateKey = async () => {
    if (generatingKey) return;
    setGeneratingKey(true);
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
    } finally {
      setGeneratingKey(false);
    }
  };

  const handleImportKey = async () => {
    if (importingKey) return;
    if (!importLabel.trim() || !importPrivate.trim()) {
      setImportError("Укажите название и содержимое приватного ключа (PEM / OpenSSH).");
      return;
    }
    const privTrimmed = importPrivate.trim();
    if (!/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(privTrimmed)) {
      setImportError("Некорректный формат приватного ключа: ожидается PEM / OpenSSH заголовок.");
      return;
    }
    const pubTrimmed = importPublic.trim();
    const detectedAlgo = detectPrivateKeyAlgorithm(privTrimmed, pubTrimmed);
    setImportingKey(true);
    setImportError(null);
    setFeedback(null);
    try {
      const now = Date.now();
      const computedFp = pubTrimmed ? computeOpenSshPubKeyFingerprint(pubTrimmed) : null;
      await addKeyRecord({
        id: `key_${randomUuid().slice(0, 8)}`,
        vaultId: defaultVaultId,
        label: importLabel.trim(),
        algorithm: detectedAlgo,
        fingerprintSha256: computedFp || `SHA256:imported_${now.toString(36)}`,
        publicKey: pubTrimmed || "(imported private key)",
        privateKeyPem: privTrimmed,
        certificate: importCertificate.trim() || undefined,
        passphrase: importPassphrase || undefined,
        updatedAt: now,
        hlc: `${now}:0:desktop`,
      });
      closeImportModal();
      setFeedback("Приватный ключ сохранён в зашифрованном Keychain.");
    } catch (err) {
      setImportError(err instanceof Error ? err.message : String(err));
    } finally {
      setImportingKey(false);
    }
  };

  const handleCopyId = async (keyId: string, publicKey: string) => {
    if (copyingKeyId !== null) return;
    const host = activeHosts.find((h) => h.id === copyTargetHostId);
    if (!host) {
      setFeedback("Сначала выберите целевой хост для ssh-copy-id.", true);
      return;
    }
    setCopyingKeyId(keyId);
    setFeedback(null);
    try {
      const snap = useTerminvoxStore.getState().snapshot;
      const known = activeKnownHosts.find((k) => k.host === host.address && k.port === host.port);
      const payload = buildSshHostConnectPayload(snap, host, !known);
      if (!payload.username) payload.username = "root";
      await backend.exportPublicKeyToHost(payload, publicKey);
      setFeedback(`Публичный ключ установлен в ~/.ssh/authorized_keys на ${host.label}`);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : String(err), true);
    } finally {
      setCopyingKeyId(null);
    }
  };

  const isDownloadablePubKey = (publicKey: string): boolean => /^(?:ssh-|ecdsa-|sk-)/i.test(publicKey.trim());

  const handleDownloadPublicKey = (label: string, publicKey: string) => {
    const trimmed = publicKey.trim();
    if (!isDownloadablePubKey(trimmed)) return;
    const safeName = label.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "") || "id_terminvox";
    downloadTextFile(`${safeName}.pub`, `${trimmed}\n`, "text/plain;charset=utf-8");
    setFeedback(`Публичный ключ ${safeName}.pub скачан.`);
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
          {keychainSubTab === "keys" && (
            <Button size="sm" onClick={() => setImportOpen(true)}>
              Импорт .pem / ключа
            </Button>
          )}
        </div>
      </div>

      <div className="tvx-segmented-full" style={{ "--tvx-seg-count": 2, maxWidth: 420 } as React.CSSProperties}>
        <SegmentedControl
          aria-label="Режим хранилища ключей"
          size="sm"
          value={keychainSubTab}
          onValueChange={(v) => setKeychainSubTab(v as "keys" | "team")}
          items={[
            { value: "keys", label: "SSH-ключи и доступы" },
            { value: "team", label: "Командные сейфы E2EE" },
          ]}
        />
      </div>

      {keychainSubTab === "team" ? (
        <Suspense
          fallback={
            <div style={{ padding: 24, fontSize: 13, color: "var(--tvx-muted)" }}>
              Загрузка командных сейфов E2EE...
            </div>
          }
        >
          <TeamVaultsPanel onFeedback={setFeedback} />
        </Suspense>
      ) : (
        <>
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
          <Button
            size="sm"
            variant="filled"
            loading={generatingKey}
            disabled={generatingKey}
            onClick={() => void handleGenerateKey()}
          >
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
            {activeKeys.map((k) => {
              const usages = keyUsageMap.get(k.id) ?? [];
              return (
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
                {usages.length > 0 && (
                  <div style={{ fontSize: 11, color: "var(--tvx-text-secondary)" }} title={usages.join(", ")}>
                    Используется: {usages.length} ({usages.slice(0, 2).join(", ")})
                  </div>
                )}
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  <Button
                    size="sm"
                    onClick={() => {
                      void copyTextSafe(k.publicKey).then((ok) =>
                        setFeedback(ok ? "Публичный ключ скопирован" : "Не удалось скопировать ключ", !ok)
                      );
                    }}
                  >
                    Копировать .pub
                  </Button>
                  {isDownloadablePubKey(k.publicKey) && (
                    <Button size="sm" onClick={() => handleDownloadPublicKey(k.label, k.publicKey)}>
                      Скачать .pub
                    </Button>
                  )}
                  {activeHosts.length > 0 && (
                    <Button
                      size="sm"
                      loading={copyingKeyId === k.id}
                      disabled={copyingKeyId !== null}
                      onClick={() => void handleCopyId(k.id, k.publicKey)}
                    >
                      ssh-copy-id
                    </Button>
                  )}
                  {confirmDeleteKeyId === k.id ? (
                    <>
                      <Button
                        size="sm"
                        destructive
                        variant="filled"
                        title={usages.length > 0 ? `Используется: ${usages.join(", ")}` : undefined}
                        onClick={() => {
                          setConfirmDeleteKeyId(null);
                          void deleteKeyRecord(k.id);
                        }}
                      >
                        {usages.length > 0 ? `Удалить (${usages.length} связей)` : "Удалить"}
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
              );
            })}
          </div>
        ) : (
          <div className="tvx-table-wrap">
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5 }}>
            <thead>
              <tr style={{ color: "var(--tvx-muted)", textAlign: "left", borderBottom: "1px solid var(--tvx-border)" }}>
                <th style={{ padding: "8px 6px", fontWeight: 500 }}>Имя</th>
                <th style={{ padding: "8px 6px", fontWeight: 500 }}>Тип</th>
                <th style={{ padding: "8px 6px", fontWeight: 500 }}>Отпечаток SHA256</th>
                <th style={{ padding: "8px 6px", fontWeight: 500 }}>Используется</th>
                <th style={{ padding: "8px 6px", fontWeight: 500, textAlign: "right" }}>Действия</th>
              </tr>
            </thead>
            <tbody>
              {activeKeys.map((k) => {
                const usages = keyUsageMap.get(k.id) ?? [];
                return (
                <tr key={k.id} style={{ borderBottom: "1px solid var(--tvx-border-soft)" }}>
                  <td style={{ padding: "9px 6px", fontWeight: 600 }}>{k.label}</td>
                  <td style={{ padding: "9px 6px", fontFamily: "var(--tvx-mono)" }}>{k.algorithm}</td>
                  <td style={{ padding: "9px 6px", fontFamily: "var(--tvx-mono)", color: "var(--tvx-muted)" }}>
                    {k.fingerprintSha256}
                  </td>
                  <td style={{ padding: "9px 6px", fontSize: 12, color: usages.length > 0 ? "var(--tvx-text-secondary)" : "var(--tvx-muted)" }} title={usages.join("\n") || undefined}>
                    {usages.length > 0 ? `${usages.length} связ.` : "—"}
                  </td>
                  <td style={{ padding: "9px 6px", textAlign: "right" }}>
                    <div style={{ display: "inline-flex", gap: 6 }}>
                      <Button
                        size="sm"
                        onClick={() => {
                          void copyTextSafe(k.publicKey).then((ok) =>
                            setFeedback(ok ? "Публичный ключ скопирован" : "Не удалось скопировать ключ", !ok)
                          );
                        }}
                      >
                        Копировать .pub
                      </Button>
                      {isDownloadablePubKey(k.publicKey) && (
                        <Button size="sm" onClick={() => handleDownloadPublicKey(k.label, k.publicKey)}>
                          Скачать .pub
                        </Button>
                      )}
                      {activeHosts.length > 0 && (
                        <Button
                          size="sm"
                          loading={copyingKeyId === k.id}
                          disabled={copyingKeyId !== null}
                          onClick={() => void handleCopyId(k.id, k.publicKey)}
                        >
                          ssh-copy-id
                        </Button>
                      )}
                      {confirmDeleteKeyId === k.id ? (
                        <>
                          <Button
                            size="sm"
                            destructive
                            variant="filled"
                            title={usages.length > 0 ? `Используется: ${usages.join(", ")}` : undefined}
                            onClick={() => {
                              setConfirmDeleteKeyId(null);
                              void deleteKeyRecord(k.id);
                            }}
                          >
                            {usages.length > 0 ? `Удалить (${usages.length})` : "Удалить"}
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
                );
              })}
            </tbody>
          </table>
          </div>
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
            activeIdentities.map((ident) => {
              const usages = identityUsageMap.get(ident.id) ?? [];
              return (
              <div
                key={ident.id}
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  padding: "6px 0",
                  borderBottom: "1px solid var(--tvx-border-soft)",
                  fontSize: 12.5,
                  gap: 8,
                }}
              >
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6, flexWrap: "wrap", minWidth: 0 }}>
                  <strong>{ident.label}</strong> · <span style={{ fontFamily: "var(--tvx-mono)", color: "var(--tvx-muted)" }}>{ident.username}</span>
                  {usages.length > 0 && (
                    <span
                      title={usages.join("\n")}
                      style={{
                        fontSize: 10.5,
                        padding: "1px 6px",
                        borderRadius: 5,
                        background: "var(--tvx-subtle)",
                        color: "var(--tvx-text-secondary)",
                      }}
                    >
                      {usages.length} связ.
                    </span>
                  )}
                </span>
                {confirmDeleteIdentId === ident.id ? (
                  <div style={{ display: "inline-flex", gap: 6 }}>
                    <Button
                      size="sm"
                      destructive
                      variant="filled"
                      title={usages.length > 0 ? `Используется: ${usages.join(", ")}` : undefined}
                      onClick={() => {
                        setConfirmDeleteIdentId(null);
                        void deleteIdentityRecord(ident.id);
                      }}
                    >
                      {usages.length > 0 ? `Удалить (${usages.length})` : "Удалить"}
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
              );
            })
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
          {activeKnownHosts.length > 0 && (
            <SearchField
              aria-label="Поиск по Known Hosts"
              size="sm"
              value={knownHostQuery}
              onValueChange={setKnownHostQuery}
              placeholder="Хост, тип ключа или SHA256..."
            />
          )}
          {activeKnownHosts.length === 0 ? (
            <div style={{ fontSize: 12.5, color: "var(--tvx-muted)" }}>
              Доверенные отпечатки SHA256 серверов появятся здесь автоматически после первого SSH-подключения.
            </div>
          ) : filteredKnownHosts.length === 0 ? (
            <div style={{ fontSize: 12.5, color: "var(--tvx-muted)" }}>По запросу записи не найдены.</div>
          ) : (
            filteredKnownHosts.map((kh) => (
              <div
                key={kh.id}
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 8,
                  flexWrap: "wrap",
                  fontSize: 12,
                  padding: "6px 0",
                  borderBottom: "1px solid var(--tvx-border-soft)",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", minWidth: 0 }}>
                  <span style={{ fontFamily: "var(--tvx-mono)", fontWeight: 600 }}>
                    {kh.host}:{kh.port}
                  </span>
                  <span
                    style={{
                      fontFamily: "var(--tvx-mono)",
                      fontSize: 10.5,
                      padding: "1px 6px",
                      borderRadius: 5,
                      background: "var(--tvx-subtle)",
                      color: "var(--tvx-accent)",
                    }}
                  >
                    {kh.keyType}
                  </span>
                  <span style={{ fontFamily: "var(--tvx-mono)", color: "var(--tvx-muted)" }} title={kh.fingerprintSha256}>
                    {kh.fingerprintSha256.slice(0, 26)}...
                  </span>
                </div>
                <div style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
                  <Button
                    size="sm"
                    onClick={() => {
                      void copyTextSafe(kh.fingerprintSha256).then((ok) =>
                        setFeedback(ok ? "Отпечаток SHA256 скопирован" : "Не удалось скопировать", !ok)
                      );
                    }}
                  >
                    Копировать
                  </Button>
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
              </div>
            ))
          )}
        </div>
      </div>
        </>
      )}

      {/* Import Key Modal */}
      <Modal
        open={importOpen}
        onOpenChange={(o) => {
          if (!o) closeImportModal();
          else setImportOpen(true);
        }}
        title="Импортировать существующий SSH-ключ"
        size="sm"
        footer={
          <div style={{ display: "flex", gap: 8 }}>
            <Button onClick={closeImportModal}>Отмена</Button>
            <Button variant="filled" loading={importingKey} disabled={importingKey} onClick={() => void handleImportKey()}>
              Сохранить в Keychain
            </Button>
          </div>
        }
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <input
              ref={privFileRef}
              type="file"
              aria-label="Выбрать приватный ключ"
              className="tvx-sr-only"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                try {
                  setImportPrivate(await file.text());
                  if (!importLabel.trim()) setImportLabel(file.name.replace(/\.(pem|key)$/i, ""));
                } catch {
                  setImportError("Не удалось прочитать файл приватного ключа.");
                } finally {
                  e.target.value = "";
                }
              }}
            />
            <input
              ref={pubFileRef}
              type="file"
              accept=".pub,text/plain"
              aria-label="Выбрать публичный ключ"
              className="tvx-sr-only"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                try {
                  setImportPublic(await file.text());
                } catch {
                  setImportError("Не удалось прочитать файл публичного ключа.");
                } finally {
                  e.target.value = "";
                }
              }}
            />
            <Button size="sm" onClick={() => privFileRef.current?.click()}>
              Файл .pem / key
            </Button>
            <Button size="sm" onClick={() => pubFileRef.current?.click()}>
              Файл .pub
            </Button>
          </div>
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
          <Input
            aria-label="Passphrase ключа"
            type="password"
            size="sm"
            value={importPassphrase}
            onValueChange={setImportPassphrase}
            placeholder="Passphrase приватного ключа (необязательно)"
          />
          <Input
            aria-label="OpenSSH сертификат (-cert.pub)"
            size="sm"
            value={importCertificate}
            onValueChange={setImportCertificate}
            placeholder="OpenSSH сертификат (необязательно)"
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
          {importError && (
            <div role="alert" style={{ fontSize: 12.5, color: "var(--tvx-danger)" }}>
              {importError}
            </div>
          )}
        </div>
      </Modal>
    </div>
  );
}
