import { Button, Modal } from "glisse";
import { STARTER_SNIPPET_PACKS } from "@terminvox/core";

export interface StarterPacksModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  message: string | null;
  installing: boolean;
  onInstallPacks: (packIds: string[]) => void;
}

export function StarterPacksModal({
  open,
  onOpenChange,
  message,
  installing,
  onInstallPacks,
}: StarterPacksModalProps) {
  const totalCount = STARTER_SNIPPET_PACKS.reduce((acc, p) => acc + p.snippets.length, 0);

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Библиотека DevOps-шаблонов"
      size="lg"
      footer={
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "space-between", width: "100%" }}>
          <Button onClick={() => onOpenChange(false)}>Закрыть</Button>
          <Button
            variant="filled"
            disabled={installing}
            onClick={() => onInstallPacks(STARTER_SNIPPET_PACKS.map((p) => p.id))}
          >
            Установить все ({totalCount})
          </Button>
        </div>
      }
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        {message && (
          <div role="status" style={{ fontSize: 12.5, color: "var(--tvx-emerald)" }}>
            {message}
          </div>
        )}
        {STARTER_SNIPPET_PACKS.map((pack) => (
          <section
            key={pack.id}
            aria-label={pack.title}
            style={{
              padding: 12,
              borderRadius: 12,
              border: "1px solid var(--tvx-border)",
              background: "var(--tvx-surface)",
              display: "flex",
              flexDirection: "column",
              gap: 8,
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <div>
                <div style={{ fontSize: 14, fontWeight: 600 }}>{pack.title}</div>
                <div style={{ fontSize: 12, color: "var(--tvx-muted)" }}>{pack.description}</div>
              </div>
              <Button
                size="sm"
                variant="filled"
                disabled={installing}
                onClick={() => onInstallPacks([pack.id])}
              >
                Установить пакет ({pack.snippets.length})
              </Button>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {pack.snippets.map((tpl) => (
                <div
                  key={tpl.name}
                  style={{
                    padding: "6px 8px",
                    borderRadius: 8,
                    background: "var(--tvx-elevated)",
                    fontSize: 12,
                  }}
                >
                  <div style={{ fontWeight: 600 }}>{tpl.name}</div>
                  <div style={{ fontFamily: "var(--tvx-mono)", fontSize: 11.5, color: "var(--tvx-accent)", overflowWrap: "anywhere" }}>
                    {tpl.script}
                  </div>
                </div>
              ))}
            </div>
          </section>
        ))}
      </div>
    </Modal>
  );
}
