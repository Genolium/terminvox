import { useCallback, useEffect, useMemo, useState } from "react";
import { Button, Checkbox, Input, Select } from "glisse";
import { Copy, Download, KeyRound, Plus, RefreshCw, ShieldCheck, Terminal, Trash2, Users } from "lucide-react";
import {
  computeTeamKeyFingerprint,
  generateTeamKeypair,
  generateVaultKey,
  randomUuid,
  tickHlc,
  unwrapVaultKeyForMember,
  wrapVaultKeyForMember,
  zeroizeBytes,
  type HostConfig,
  type TeamKeypair,
  type TeamVaultContent,
  type VaultRole,
} from "@terminvox/core";
import type { TeamVaultSummary } from "@terminvox/transport";
import { useIsMobile } from "../../hooks/useIsMobile";
import { backend, useTerminvoxStore } from "../../store/useTerminvoxStore";
import { copyTextSafe } from "../../utils/clipboard";
import {
  createEmptyTeamContent,
  generateTeamVaultId,
  openTeamVaultPayload,
  prepareMemberRemovalRotation,
  sealTeamVaultPayload,
} from "./teamVaultCrypto";

export interface TeamVaultsPanelProps {
  onFeedback: (msg: string | null, isError?: boolean) => void;
}

export function TeamVaultsPanel({ onFeedback }: TeamVaultsPanelProps) {
  const isMobile = useIsMobile();
  const authUser = useTerminvoxStore((s) => s.authUser);
  const gatewayOnline = useTerminvoxStore((s) => s.gatewayOnline);
  const snapshot = useTerminvoxStore((s) => s.snapshot);
  const persistSnapshot = useTerminvoxStore((s) => s.persistSnapshot);
  const openSettings = useTerminvoxStore((s) => s.openSettings);
  const openHostSession = useTerminvoxStore((s) => s.openHostSession);
  const upsertHost = useTerminvoxStore((s) => s.upsertHost);

  const personalSshHosts = useMemo(
    () => snapshot.hosts.filter((h) => !h.deleted && h.protocol === "ssh"),
    [snapshot.hosts]
  );

  const [vaults, setVaults] = useState<TeamVaultSummary[]>([]);
  const [selectedVaultId, setSelectedVaultId] = useState<string>("");
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [newVaultName, setNewVaultName] = useState("");
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<VaultRole>("editor");
  const [shareHostId, setShareHostId] = useState<string>(personalSshHosts[0]?.id ?? "");
  const [includeSecrets, setIncludeSecrets] = useState(false);
  const [confirmDeleteVaultId, setConfirmDeleteVaultId] = useState<string | null>(null);
  const [decrypted, setDecrypted] = useState<{
    vaultId: string;
    content: TeamVaultContent;
    verifiedSenderEmail: string;
  } | null>(null);
  const [decryptError, setDecryptError] = useState<string | null>(null);

  useEffect(() => {
    if (personalSshHosts.length === 0) {
      setShareHostId("");
    } else if (!personalSshHosts.some((h) => h.id === shareHostId)) {
      setShareHostId(personalSshHosts[0].id);
    }
  }, [personalSshHosts, shareHostId]);

  const ensureTeamKeypair = useCallback(async (): Promise<TeamKeypair> => {
    const snap = useTerminvoxStore.getState().snapshot;
    let kp = snap.teamKeypair;
    if (!kp) {
      kp = generateTeamKeypair();
      const now = Date.now();
      await persistSnapshot({
        ...snap,
        teamKeypair: kp,
        teamKeypairHlc: tickHlc(snap.teamKeypairHlc ?? "0:0:desktop", now, "desktop"),
      });
    }
    await backend.teamRegisterPublicKeys({
      x25519PublicB64: kp.x25519PublicB64,
      ed25519PublicB64: kp.ed25519PublicB64,
    });
    return kp;
  }, [persistSnapshot]);

  const loadVaults = useCallback(async () => {
    if (!authUser || !gatewayOnline) return;
    setLoading(true);
    try {
      await ensureTeamKeypair();
      const res = await backend.teamListVaults();
      setVaults(res.vaults);
      setSelectedVaultId((prev) =>
        prev && res.vaults.some((v) => v.id === prev) ? prev : res.vaults[0]?.id ?? ""
      );
    } catch (err) {
      onFeedback(err instanceof Error ? err.message : String(err), true);
    } finally {
      setLoading(false);
    }
  }, [authUser, ensureTeamKeypair, gatewayOnline, onFeedback]);

  useEffect(() => {
    void loadVaults();
  }, [loadVaults]);

  const selectedVault = useMemo(
    () => vaults.find((v) => v.id === selectedVaultId) ?? null,
    [vaults, selectedVaultId]
  );

  useEffect(() => {
    const kp = snapshot.teamKeypair;
    if (!selectedVault || !kp) {
      setDecrypted(null);
      setDecryptError(null);
      return;
    }
    let openedKey: Uint8Array | null = null;
    try {
      const opened = openTeamVaultPayload({ vault: selectedVault, myKeypair: kp });
      openedKey = opened.teamKey;
      setDecrypted({
        vaultId: selectedVault.id,
        content: opened.content,
        verifiedSenderEmail: opened.verifiedSenderEmail,
      });
      setDecryptError(null);
    } catch (err) {
      setDecrypted(null);
      setDecryptError(err instanceof Error ? err.message : String(err));
    } finally {
      zeroizeBytes(openedKey);
    }
  }, [selectedVault, snapshot.teamKeypair]);

  const handleCreateVault = async () => {
    const name = newVaultName.trim();
    if (!name || busy) return;
    setBusy(true);
    let teamKey: Uint8Array | null = null;
    try {
      const kp = await ensureTeamKeypair();
      const vaultId = generateTeamVaultId();
      teamKey = generateVaultKey();
      const ownerWrappedKey = wrapVaultKeyForMember(teamKey, kp.x25519PublicB64, vaultId);
      const now = Date.now();
      const initialEnvelope = sealTeamVaultPayload({
        vaultId,
        keyVersion: 1,
        teamKey,
        content: createEmptyTeamContent(now),
        senderKeypair: kp,
        hlc: `${now}:0:desktop`,
      });
      const res = await backend.teamCreateVault({ vaultId, name, ownerWrappedKey, initialEnvelope });
      setVaults((prev) => [res.vault, ...prev]);
      setSelectedVaultId(res.vault.id);
      setNewVaultName("");
      onFeedback(`Командный сейф «${res.vault.name}» создан (E2EE X25519 + Ed25519).`);
    } catch (err) {
      onFeedback(err instanceof Error ? err.message : String(err), true);
    } finally {
      zeroizeBytes(teamKey);
      setBusy(false);
    }
  };

  const handleInviteMember = async () => {
    const email = inviteEmail.trim().toLowerCase();
    if (!selectedVault || !email || busy) return;
    setBusy(true);
    let teamKey: Uint8Array | null = null;
    try {
      const kp = await ensureTeamKeypair();
      const targetUser = await backend.teamLookupUserByEmail(email);
      teamKey = unwrapVaultKeyForMember(selectedVault.myWrappedKey, kp.x25519PrivateB64, selectedVault.id);
      const wrappedKey = wrapVaultKeyForMember(teamKey, targetUser.x25519PublicB64, selectedVault.id);
      const res = await backend.teamInviteMember(selectedVault.id, { email, role: inviteRole, wrappedKey });
      setVaults((prev) => prev.map((v) => (v.id === res.vault.id ? res.vault : v)));
      setInviteEmail("");
      onFeedback(`Участник ${targetUser.email} добавлен (${inviteRole}).`);
    } catch (err) {
      onFeedback(err instanceof Error ? err.message : String(err), true);
    } finally {
      zeroizeBytes(teamKey);
      setBusy(false);
    }
  };

  const handleRemoveMember = async (targetUserId: string, targetEmail: string) => {
    if (!selectedVault || !decrypted || decrypted.vaultId !== selectedVault.id || busy) return;
    setBusy(true);
    try {
      const kp = await ensureTeamKeypair();
      const rotation = prepareMemberRemovalRotation({
        vault: selectedVault,
        targetUserId,
        currentContent: decrypted.content,
        myKeypair: kp,
        hlc: `${Date.now()}:0:desktop`,
      });
      const res = await backend.teamRemoveMember(selectedVault.id, targetUserId, rotation);
      const nextVault = res.vault;
      setVaults((prev) =>
        nextVault ? prev.map((v) => (v.id === nextVault.id ? nextVault : v)) : prev.filter((v) => v.id !== selectedVault.id)
      );
      onFeedback(`Участник ${targetEmail} удалён; ключ сейфа ротирован до v${rotation.keyVersion}.`);
    } catch (err) {
      onFeedback(err instanceof Error ? err.message : String(err), true);
    } finally {
      setBusy(false);
    }
  };

  const handleShareHost = async () => {
    if (!selectedVault || !decrypted || decrypted.vaultId !== selectedVault.id || !shareHostId || busy) return;
    const sourceHost = personalSshHosts.find((h) => h.id === shareHostId);
    if (!sourceHost) return;
    setBusy(true);
    let teamKey: Uint8Array | null = null;
    try {
      const kp = await ensureTeamKeypair();
      teamKey = unwrapVaultKeyForMember(selectedVault.myWrappedKey, kp.x25519PrivateB64, selectedVault.id);
      const now = Date.now();
      const sanitizedHost: HostConfig = {
        ...sourceHost,
        id: `thost_${randomUuid().slice(0, 8)}`,
        vaultId: selectedVault.id,
        groupId: null,
        identityId: undefined,
        keyId: includeSecrets ? sourceHost.keyId : undefined,
        password: includeSecrets ? sourceHost.password : undefined,
        jumpHostId: undefined,
        updatedAt: now,
        hlc: `${now}:0:desktop`,
      };
      const nextContent: TeamVaultContent = {
        ...decrypted.content,
        hosts: [sanitizedHost, ...decrypted.content.hosts],
        updatedAt: now,
      };
      const envelope = sealTeamVaultPayload({
        vaultId: selectedVault.id,
        keyVersion: selectedVault.keyVersion,
        teamKey,
        content: nextContent,
        senderKeypair: kp,
        hlc: `${now}:0:desktop`,
        revision: selectedVault.revision + 1,
      });
      await backend.teamPushEnvelope(selectedVault.id, envelope, selectedVault.keyVersion);
      await loadVaults();
      onFeedback(`Хост «${sourceHost.label}» опубликован в «${selectedVault.name}» (E2EE).`);
    } catch (err) {
      onFeedback(err instanceof Error ? err.message : String(err), true);
    } finally {
      zeroizeBytes(teamKey);
      setBusy(false);
    }
  };

  const handleDeleteVault = async (vaultId: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await backend.teamDeleteVault(vaultId);
      setConfirmDeleteVaultId(null);
      setVaults((prev) => prev.filter((v) => v.id !== vaultId));
      setSelectedVaultId((prev) => (prev === vaultId ? "" : prev));
      onFeedback("Командный сейф удалён.");
    } catch (err) {
      onFeedback(err instanceof Error ? err.message : String(err), true);
    } finally {
      setBusy(false);
    }
  };

  if (!authUser || !gatewayOnline) {
    return (
      <div
        style={{
          padding: 28,
          borderRadius: 16,
          border: "1px dashed var(--tvx-border)",
          background: "var(--tvx-surface-glass)",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: 12,
          textAlign: "center",
        }}
      >
        <Users size={24} color="var(--tvx-accent)" />
        <strong style={{ fontSize: 15 }}>Командные сейфы E2EE требуют подключения к VoxSync</strong>
        <span style={{ fontSize: 13, color: "var(--tvx-muted)", maxWidth: 460 }}>
          Ключи сейфов оборачиваются через X25519 + HKDF-SHA256, а конверты подписываются Ed25519 на клиенте. Шлюз хранит только шифртекст.
        </span>
        <Button size="sm" variant="filled" onClick={() => openSettings("account")}>
          Открыть аккаунт VoxSync
        </Button>
      </div>
    );
  }

  const myFingerprint = snapshot.teamKeypair
    ? computeTeamKeyFingerprint(snapshot.teamKeypair.ed25519PublicB64)
    : "не создан";
  const canAdmin = selectedVault?.myRole === "owner" || selectedVault?.myRole === "admin";
  const canEdit = canAdmin || selectedVault?.myRole === "editor";

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      {/* Identity fingerprint & create bar */}
      <div
        style={{
          padding: 14,
          borderRadius: 14,
          border: "1px solid var(--tvx-border)",
          background: "var(--tvx-surface)",
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 10,
          flexWrap: "wrap",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <KeyRound size={15} color="var(--tvx-accent)" />
          <span style={{ fontSize: 12.5, color: "var(--tvx-muted)" }}>Ваш E2EE-отпечаток:</span>
          <code style={{ fontFamily: "var(--tvx-mono)", fontSize: 12, color: "var(--tvx-text)" }}>{myFingerprint}</code>
          {snapshot.teamKeypair && (
            <Button
              size="sm"
              aria-label="Скопировать E2EE-отпечаток"
              icon={<Copy size={12} strokeWidth={1.7} />}
              onClick={() => void copyTextSafe(myFingerprint)}
            />
          )}
        </div>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
          <div style={{ width: isMobile ? 170 : 210 }}>
            <Input
              aria-label="Название нового командного сейфа"
              size="sm"
              value={newVaultName}
              onValueChange={setNewVaultName}
              placeholder="Новый командный сейф..."
            />
          </div>
          <Button
            size="sm"
            variant="filled"
            loading={busy}
            disabled={!newVaultName.trim()}
            icon={<Plus size={12} strokeWidth={1.8} />}
            onClick={() => void handleCreateVault()}
          >
            Создать
          </Button>
          <Button
            size="sm"
            loading={loading}
            aria-label="Обновить командные сейфы"
            icon={<RefreshCw size={12} strokeWidth={1.8} />}
            onClick={() => void loadVaults()}
          />
        </div>
      </div>

      {/* Vault selector pills */}
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
        {vaults.length === 0 && !loading ? (
          <div style={{ fontSize: 13, color: "var(--tvx-muted)" }}>
            Командных сейфов пока нет. Создайте первый выше или попросите администратора пригласить ваш email ({authUser.email}).
          </div>
        ) : (
          vaults.map((v) => (
            <Button
              key={v.id}
              size="sm"
              variant={v.id === selectedVaultId ? "filled" : "glass"}
              onClick={() => setSelectedVaultId(v.id)}
            >
              {`${v.name} · v${v.keyVersion} (${v.myRole})`}
            </Button>
          ))
        )}
      </div>

      {selectedVault && (
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          {/* Vault header */}
          <div
            style={{
              padding: 14,
              borderRadius: 14,
              border: "1px solid var(--tvx-border)",
              background: "var(--tvx-surface)",
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 10,
              flexWrap: "wrap",
            }}
          >
            <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <strong style={{ fontSize: 15 }}>{selectedVault.name}</strong>
                <span style={{ fontFamily: "var(--tvx-mono)", fontSize: 11, color: "var(--tvx-accent)" }}>
                  {`E2EE v${selectedVault.keyVersion} · rev ${selectedVault.revision} · ${selectedVault.myRole}`}
                </span>
              </div>
              {decrypted && decrypted.verifiedSenderEmail && (
                <div style={{ display: "flex", alignItems: "center", gap: 5, fontSize: 11.5, color: "var(--tvx-emerald)" }}>
                  <ShieldCheck size={13} />
                  <span>{`Подпись Ed25519 проверена: ${decrypted.verifiedSenderEmail}`}</span>
                </div>
              )}
              {decryptError && (
                <div role="alert" style={{ fontSize: 12, color: "var(--tvx-danger)" }}>
                  {decryptError}
                </div>
              )}
            </div>
            {selectedVault.myRole === "owner" && (
              <div style={{ display: "flex", gap: 6 }}>
                {confirmDeleteVaultId === selectedVault.id ? (
                  <>
                    <Button size="sm" destructive variant="filled" onClick={() => void handleDeleteVault(selectedVault.id)}>
                      Удалить сейф
                    </Button>
                    <Button size="sm" onClick={() => setConfirmDeleteVaultId(null)}>
                      Отмена
                    </Button>
                  </>
                ) : (
                  <Button
                    size="sm"
                    destructive
                    icon={<Trash2 size={12} />}
                    onClick={() => setConfirmDeleteVaultId(selectedVault.id)}
                  >
                    Удалить
                  </Button>
                )}
              </div>
            )}
          </div>

          {/* Members & RBAC */}
          <div
            style={{
              padding: 14,
              borderRadius: 14,
              border: "1px solid var(--tvx-border)",
              background: "var(--tvx-surface)",
              display: "flex",
              flexDirection: "column",
              gap: 10,
            }}
          >
            <strong style={{ fontSize: 13.5 }}>{`Участники (${selectedVault.members.length})`}</strong>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {selectedVault.members.map((m) => {
                const isSelf = m.userId === authUser.id;
                const canRemove = canAdmin && !isSelf && !(m.role === "owner" && selectedVault.myRole !== "owner");
                return (
                  <div
                    key={m.userId}
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 8,
                      flexWrap: "wrap",
                      padding: "6px 10px",
                      borderRadius: 10,
                      background: "var(--tvx-subtle)",
                      fontSize: 12,
                    }}
                  >
                    <div style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
                      <span>
                        <strong>{m.displayName}</strong> {`(${m.email}) · ${m.role}${isSelf ? " · вы" : ""}`}
                      </span>
                      <span style={{ fontFamily: "var(--tvx-mono)", fontSize: 11, color: "var(--tvx-muted)" }}>
                        {computeTeamKeyFingerprint(m.ed25519PublicB64)}
                      </span>
                    </div>
                    {canRemove && (
                      <Button
                        size="sm"
                        destructive
                        disabled={busy || !decrypted}
                        onClick={() => void handleRemoveMember(m.userId, m.email)}
                      >
                        Удалить + Ротация
                      </Button>
                    )}
                  </div>
                );
              })}
            </div>
            {canAdmin && (
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", paddingTop: 4 }}>
                <div style={{ flex: "1 1 200px", minWidth: 0 }}>
                  <Input
                    aria-label="Email участника для приглашения"
                    size="sm"
                    value={inviteEmail}
                    onValueChange={setInviteEmail}
                    placeholder="colleague@company.io"
                  />
                </div>
                <Select
                  aria-label="Роль участника"
                  size="sm"
                  value={inviteRole}
                  onValueChange={(v) => setInviteRole(v as VaultRole)}
                  items={[
                    { value: "editor", label: "editor" },
                    { value: "connect-only", label: "connect-only" },
                    { value: "admin", label: "admin" },
                  ]}
                />
                <Button
                  size="sm"
                  variant="filled"
                  disabled={busy || !inviteEmail.trim()}
                  onClick={() => void handleInviteMember()}
                >
                  Пригласить
                </Button>
              </div>
            )}
          </div>

          {/* Shared hosts */}
          <div
            style={{
              padding: 14,
              borderRadius: 14,
              border: "1px solid var(--tvx-border)",
              background: "var(--tvx-surface)",
              display: "flex",
              flexDirection: "column",
              gap: 10,
            }}
          >
            <strong style={{ fontSize: 13.5 }}>
              {`Общие серверы (${decrypted?.vaultId === selectedVault.id ? decrypted.content.hosts.length : 0})`}
            </strong>
            {canEdit && personalSshHosts.length > 0 && (
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                <div style={{ minWidth: isMobile ? "100%" : 220 }}>
                  <Select
                    aria-label="Личный хост для публикации"
                    size="sm"
                    value={shareHostId}
                    onValueChange={setShareHostId}
                    items={personalSshHosts.map((h) => ({ value: h.id, label: `${h.label} (${h.address})` }))}
                  />
                </div>
                <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, cursor: "pointer" }}>
                  <Checkbox checked={includeSecrets} onCheckedChange={(c) => setIncludeSecrets(Boolean(c))} />
                  <span>Включить пароль (E2EE)</span>
                </label>
                <Button size="sm" variant="filled" disabled={busy || !shareHostId || !decrypted} onClick={() => void handleShareHost()}>
                  Опубликовать в сейф
                </Button>
              </div>
            )}

            {decrypted?.vaultId === selectedVault.id && decrypted.content.hosts.length === 0 ? (
              <div style={{ fontSize: 12.5, color: "var(--tvx-muted)" }}>
                В этом командном сейфе пока нет опубликованных хостов.
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {(decrypted?.vaultId === selectedVault.id ? decrypted.content.hosts : []).map((h) => (
                  <div
                    key={h.id}
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 8,
                      flexWrap: "wrap",
                      padding: "8px 10px",
                      borderRadius: 10,
                      background: "var(--tvx-subtle)",
                    }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 600, fontSize: 13 }}>{h.label}</div>
                      <div style={{ fontFamily: "var(--tvx-mono)", fontSize: 11.5, color: "var(--tvx-muted)" }}>
                        {`${h.username || "root"}@${h.address}:${h.port} · ${h.environment.toUpperCase()}`}
                      </div>
                    </div>
                    <div style={{ display: "flex", gap: 6 }}>
                      <Button
                        size="sm"
                        variant="filled"
                        icon={<Terminal size={12} />}
                        onClick={() => void openHostSession(h)}
                      >
                        Подключить
                      </Button>
                      <Button
                        size="sm"
                        icon={<Download size={12} />}
                        onClick={async () => {
                          try {
                            await upsertHost({
                              ...h,
                              id: undefined,
                              vaultId: snapshot.vaults[0]?.id ?? "vault_personal",
                            });
                            onFeedback(`Хост «${h.label}» импортирован в личный сейф.`);
                          } catch (err) {
                            onFeedback(err instanceof Error ? err.message : String(err), true);
                          }
                        }}
                      >
                        В личный
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
