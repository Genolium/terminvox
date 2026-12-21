import { useState } from "react";
import { Button, Input, Select } from "glisse";
import { DEFAULT_VOXAI_MODELS, useTerminvoxStore } from "../../store/useTerminvoxStore";
import { parseCloudInventoryJson } from "../../utils/textHelpers";

export function SettingsAiTab() {
  const snapshot = useTerminvoxStore((s) => s.snapshot);
  const persistSnapshot = useTerminvoxStore((s) => s.persistSnapshot);
  const voxAiConfig = useTerminvoxStore((s) => s.voxAiConfig);
  const setVoxAiConfig = useTerminvoxStore((s) => s.setVoxAiConfig);

  const [cloudJson, setCloudJson] = useState("");
  const [cloudMsg, setCloudMsg] = useState<{ text: string; isError: boolean } | null>(null);

  const handleImportCloudInventory = async () => {
    setCloudMsg(null);
    if (!cloudJson.trim()) return;
    try {
      const parsedHosts = parseCloudInventoryJson(
        cloudJson,
        snapshot.vaults[0]?.id ?? "vault_personal"
      );
      if (parsedHosts.length === 0) {
        setCloudMsg({
          text: "Не найдено хостов в JSON (поддерживается Tailscale status --json, AWS EC2, Hetzner, DigitalOcean).",
          isError: true,
        });
        return;
      }
      const existingKeys = new Set(
        snapshot.hosts
          .filter((h) => !h.deleted)
          .map((h) => `${h.address.toLowerCase()}:${h.port}`)
      );
      const imported = parsedHosts.filter(
        (h) => !existingKeys.has(`${h.address.toLowerCase()}:${h.port}`)
      );
      const skipped = parsedHosts.length - imported.length;
      if (imported.length === 0) {
        setCloudMsg({
          text: `Все найденные хосты (${skipped}) уже присутствуют в сейфе.`,
          isError: false,
        });
        return;
      }
      await persistSnapshot({ ...snapshot, hosts: [...imported, ...snapshot.hosts] });
      const skipNote = skipped > 0 ? ` (пропущено дубликатов: ${skipped})` : "";
      setCloudMsg({ text: `Импортировано облачных хостов: ${imported.length}${skipNote}`, isError: false });
      setCloudJson("");
    } catch (err) {
      setCloudMsg({ text: err instanceof Error ? err.message : "Некорректный JSON.", isError: true });
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div className="tvx-modal-grid">
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <label htmlFor="ai-prov" style={{ fontSize: 12, color: "var(--tvx-muted)" }}>Провайдер VoxAI (Ctrl+I)</label>
          <Select
            id="ai-prov"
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
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <label htmlFor="ai-mod" style={{ fontSize: 12, color: "var(--tvx-muted)" }}>Модель</label>
          <Input
            id="ai-mod"
            size="sm"
            value={voxAiConfig.model}
            onValueChange={(model) => setVoxAiConfig({ model })}
            placeholder={DEFAULT_VOXAI_MODELS[voxAiConfig.provider]}
          />
        </div>
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <label htmlFor="ai-endpoint" style={{ fontSize: 12, color: "var(--tvx-muted)" }}>
          Endpoint URL (опционально для Self-Hosted Ollama / OpenAI-compatible)
        </label>
        <Input
          id="ai-endpoint"
          aria-label="Endpoint URL VoxAI"
          size="sm"
          value={voxAiConfig.endpoint}
          onValueChange={(endpoint) => setVoxAiConfig({ endpoint })}
          placeholder={
            voxAiConfig.provider === "ollama"
              ? "http://127.0.0.1:11434"
              : voxAiConfig.provider === "openai"
                ? "https://api.openai.com/v1"
                : "По умолчанию (Google Gemini API)"
          }
        />
      </div>
      <Input
        aria-label="API ключ VoxAI"
        size="sm"
        type="password"
        value={voxAiConfig.apiKey}
        onValueChange={(apiKey) => setVoxAiConfig({ apiKey })}
        placeholder="API ключ Gemini / OpenAI (не требуется для Ollama)"
      />

      <div style={{ borderTop: "1px solid var(--tvx-border)", paddingTop: 12, display: "flex", flexDirection: "column", gap: 8 }}>
        <label htmlFor="cloud-inv-json" style={{ fontSize: 12.5, fontWeight: 600 }}>
          Импорт инвентаря из облаков (Tailscale / AWS EC2 / DigitalOcean / Hetzner JSON)
        </label>
        <textarea
          id="cloud-inv-json"
          rows={4}
          value={cloudJson}
          onChange={(e) => setCloudJson(e.target.value)}
          placeholder="Вставьте вывод `tailscale status --json` или JSON-ответ AWS/Hetzner/DO..."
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
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <span
            role={cloudMsg?.isError ? "alert" : "status"}
            style={{ fontSize: 12, color: cloudMsg?.isError ? "var(--tvx-danger)" : "var(--tvx-emerald)" }}
          >
            {cloudMsg?.text || ""}
          </span>
          <Button size="sm" variant="filled" onClick={() => void handleImportCloudInventory()}>
            Импортировать серверы
          </Button>
        </div>
      </div>
    </div>
  );
}
