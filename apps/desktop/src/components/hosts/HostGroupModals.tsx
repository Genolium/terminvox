import { Button, Dialog, Input, Modal, Select } from "glisse";
import { TERMINVOX_THEMES, type HostConfig, type HostGroup, type SshKeyRecord, type TerminalTheme } from "@terminvox/core";

export interface HostGroupModalsProps {
  groupModalOpen: boolean;
  setGroupModalOpen: (open: boolean) => void;
  editingGroup: HostGroup | null;
  confirmDeleteGroup: boolean;
  setConfirmDeleteGroup: (v: boolean) => void;
  grpName: string;
  setGrpName: (v: string) => void;
  grpParentId: string;
  setGrpParentId: (v: string) => void;
  grpUser: string;
  setGrpUser: (v: string) => void;
  grpKeyId: string;
  setGrpKeyId: (v: string) => void;
  grpJumpId: string;
  setGrpJumpId: (v: string) => void;
  grpThemeId: string;
  setGrpThemeId: (v: string) => void;
  parentGroupCandidates: Array<{ group: HostGroup; depth: number }>;
  snapKeys: readonly SshKeyRecord[];
  activeHosts: readonly HostConfig[];
  customThemes: readonly TerminalTheme[];
  selectedGroupId: string;
  setSelectedGroupId: (id: string) => void;
  vaultError: string | null;
  setVaultError: (err: string | null) => void;
  handleSaveGroup: () => Promise<void>;
  deleteGroup: (id: string) => Promise<void>;
  batchConfirmDelete: boolean;
  setBatchConfirmDelete: (open: boolean) => void;
  selectedHosts: readonly HostConfig[];
  batchDeleteHosts: (ids: string[]) => Promise<void>;
  setSelectedHostIds: (next: Set<string>) => void;
}

export function HostGroupModals({
  groupModalOpen,
  setGroupModalOpen,
  editingGroup,
  confirmDeleteGroup,
  setConfirmDeleteGroup,
  grpName,
  setGrpName,
  grpParentId,
  setGrpParentId,
  grpUser,
  setGrpUser,
  grpKeyId,
  setGrpKeyId,
  grpJumpId,
  setGrpJumpId,
  grpThemeId,
  setGrpThemeId,
  parentGroupCandidates,
  snapKeys,
  activeHosts,
  customThemes,
  selectedGroupId,
  setSelectedGroupId,
  vaultError,
  setVaultError,
  handleSaveGroup,
  deleteGroup,
  batchConfirmDelete,
  setBatchConfirmDelete,
  selectedHosts,
  batchDeleteHosts,
  setSelectedHostIds,
}: HostGroupModalsProps) {
  return (
    <>
      <Modal
        open={groupModalOpen}
        onOpenChange={setGroupModalOpen}
        title={editingGroup ? `Группа: ${editingGroup.name}` : "Новая группа хостов"}
        size="sm"
        footer={
          <div style={{ display: "flex", justifyContent: "space-between", width: "100%", gap: 8, flexWrap: "wrap" }}>
            {editingGroup ? (
              confirmDeleteGroup ? (
                <div style={{ display: "flex", gap: 6 }}>
                  <Button
                    destructive
                    variant="filled"
                    onClick={async () => {
                      setVaultError(null);
                      try {
                        await deleteGroup(editingGroup.id);
                        if (selectedGroupId === editingGroup.id) {
                          setSelectedGroupId("all");
                        }
                        setConfirmDeleteGroup(false);
                        setGroupModalOpen(false);
                      } catch (err) {
                        setVaultError(err instanceof Error ? err.message : String(err));
                      }
                    }}
                  >
                    Подтвердить
                  </Button>
                  <Button onClick={() => setConfirmDeleteGroup(false)}>Отмена</Button>
                </div>
              ) : (
                <Button destructive onClick={() => setConfirmDeleteGroup(true)}>
                  Удалить
                </Button>
              )
            ) : (
              <span />
            )}
            <div style={{ display: "flex", gap: 8 }}>
              <Button onClick={() => setGroupModalOpen(false)}>Отмена</Button>
              <Button variant="filled" onClick={() => void handleSaveGroup()}>
                Сохранить
              </Button>
            </div>
          </div>
        }
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <label htmlFor="grp-name" style={{ fontSize: 12, color: "var(--tvx-muted)" }}>
              Название группы
            </label>
            <Input id="grp-name" value={grpName} onValueChange={setGrpName} placeholder="Production · EU" />
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <label htmlFor="grp-parent" style={{ fontSize: 12, color: "var(--tvx-muted)" }}>
              Родительская группа (вложенное наследование)
            </label>
            <Select
              id="grp-parent"
              aria-label="Родительская группа"
              value={grpParentId}
              onValueChange={setGrpParentId}
              items={[
                { value: "", label: "Корневой уровень" },
                ...parentGroupCandidates.map(({ group: pg, depth }) => ({
                  value: pg.id,
                  label: `${depth > 0 ? `${"— ".repeat(depth)}` : ""}${pg.name}`,
                })),
              ]}
            />
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <label htmlFor="grp-user" style={{ fontSize: 12, color: "var(--tvx-muted)" }}>
              Имя пользователя по умолчанию (наследуется хостами)
            </label>
            <Input id="grp-user" value={grpUser} onValueChange={setGrpUser} placeholder="ubuntu" />
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <label htmlFor="grp-key" style={{ fontSize: 12, color: "var(--tvx-muted)" }}>
              SSH-ключ группы
            </label>
            <Select
              id="grp-key"
              aria-label="Ключ группы"
              value={grpKeyId}
              onValueChange={setGrpKeyId}
              items={[
                { value: "", label: "Не задан" },
                ...snapKeys.filter((k) => !k.deleted).map((k) => ({ value: k.id, label: k.label })),
              ]}
            />
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <label htmlFor="grp-jump" style={{ fontSize: 12, color: "var(--tvx-muted)" }}>
              Jump Host (Бастион) для всей группы
            </label>
            <Select
              id="grp-jump"
              aria-label="Jump Host группы"
              value={grpJumpId}
              onValueChange={setGrpJumpId}
              items={[
                { value: "", label: "Прямое подключение" },
                ...activeHosts.map((h) => ({ value: h.id, label: h.label })),
              ]}
            />
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <label htmlFor="grp-theme" style={{ fontSize: 12, color: "var(--tvx-muted)" }}>
              Цветовая тема группы
            </label>
            <Select
              id="grp-theme"
              aria-label="Тема группы"
              value={grpThemeId}
              onValueChange={setGrpThemeId}
              items={[
                { value: "", label: "Глобальная тема" },
                ...customThemes.map((t) => ({ value: t.id, label: `${t.name} (iTerm)` })),
                ...TERMINVOX_THEMES.map((t) => ({ value: t.id, label: t.name })),
              ]}
            />
          </div>
          {vaultError && (
            <div role="alert" style={{ fontSize: 12.5, color: "var(--tvx-danger)" }}>
              {vaultError}
            </div>
          )}
        </div>
      </Modal>

      <Dialog
        open={batchConfirmDelete}
        onOpenChange={setBatchConfirmDelete}
        title={`Удалить выбранные хосты (${selectedHosts.length})?`}
        description="Выбранные серверы будут перемещены в корзину синхронизации."
        actions={
          <>
            <Button onClick={() => setBatchConfirmDelete(false)}>Отмена</Button>
            <Button
              variant="filled"
              destructive
              onClick={async () => {
                setVaultError(null);
                try {
                  await batchDeleteHosts(selectedHosts.map((h) => h.id));
                  setSelectedHostIds(new Set());
                  setBatchConfirmDelete(false);
                } catch (err) {
                  setVaultError(err instanceof Error ? err.message : String(err));
                }
              }}
            >
              Удалить
            </Button>
          </>
        }
      />
    </>
  );
}
