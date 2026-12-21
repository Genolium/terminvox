import { useRef, useState } from "react";
import { Button, Input, Select } from "glisse";
import {
  decryptPayload,
  deriveMasterKeyAsync,
  encryptPayload,
  fromBase64,
  mergeVaultSnapshots,
  parseSafeJson,
  VaultSnapshotSchema,
  zeroizeBytes,
  type VaultSnapshot,
} from "@terminvox/core";
import { formatLocalDateStamp, useTerminvoxStore } from "../../store/useTerminvoxStore";
import { downloadTextFile } from "../../utils/downloadBlob";

interface PendingEncryptedBackup {
  saltB64: string;
  blob: Parameters<typeof decryptPayload>[1];
  fileName: string;
}

interface PendingBackupPreview {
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
}

export function SettingsSecurityTab({
  setFeedback,
}: {
  setFeedback: (msg: string | null, isError?: boolean) => void;
}) {
  const masterKey = useTerminvoxStore((s) => s.masterKey);
  const vaultSaltB64 = useTerminvoxStore((s) => s.vaultSaltB64);
  const initializeVaultWithPassword = useTerminvoxStore((s) => s.initializeVaultWithPassword);
  const resetLocalVault = useTerminvoxStore((s) => s.resetLocalVault);
  const autoLockMinutes = useTerminvoxStore((s) => s.autoLockMinutes);
  const setAutoLockMinutes = useTerminvoxStore((s) => s.setAutoLockMinutes);
  const snapshot = useTerminvoxStore((s) => s.snapshot);
  const persistSnapshot = useTerminvoxStore((s) => s.persistSnapshot);

  const [newMasterPw, setNewMasterPw] = useState("");
  const [confirmMasterPw, setConfirmMasterPw] = useState("");
  const [confirmReset, setConfirmReset] = useState(false);
  const [confirmPlainExport, setConfirmPlainExport] = useState(false);
  const [pendingEncryptedBackup, setPendingEncryptedBackup] = useState<PendingEncryptedBackup | null>(null);
  const [pendingBackupPreview, setPendingBackupPreview] = useState<PendingBackupPreview | null>(null);
  const [backupDecryptPw, setBackupDecryptPw] = useState("");
  const [restoringBackup, setRestoringBackup] = useState(false);
  const backupInputRef = useRef<HTMLInputElement | null>(null);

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

  const computeBackupPreview = (fileName: string, imported: VaultSnapshot): PendingBackupPreview => {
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

  return (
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
            background: "var(--tvx-subtle)",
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
  );
}
