import { Button, Select } from "glisse";
import type { HostConfig, HostGroup } from "@terminvox/core";
import type { HostProbeResult } from "@terminvox/transport";

export interface ProbeSummary {
  reachable: number;
  unreachable: number;
  avgRttMs: number | null;
}

export interface RecentHostsStripProps {
  hosts: HostConfig[];
  hostProbes: Record<string, HostProbeResult>;
  onConnect: (host: HostConfig) => void;
}

export function RecentHostsStrip({ hosts, hostProbes, onConnect }: RecentHostsStripProps) {
  if (hosts.length === 0) return null;
  return (
    <div className="tvx-no-scrollbar" style={{ display: "flex", alignItems: "center", gap: 8, overflowX: "auto", flexShrink: 0 }}>
      <span style={{ fontSize: 11.5, color: "var(--tvx-muted)", fontWeight: 600, whiteSpace: "nowrap" }}>
        Недавние:
      </span>
      {hosts.map((h) => {
        const probe = hostProbes[h.id];
        return (
          <Button
            key={h.id}
            size="sm"
            variant="glass"
            onClick={() => onConnect(h)}
            title={`Подключиться к ${h.label} (${h.address})`}
          >
            <span>{h.label}</span>
            {probe && (
              <span
                style={{
                  marginLeft: 6,
                  fontFamily: "var(--tvx-mono)",
                  fontSize: 10.5,
                  color: probe.reachable ? "var(--tvx-emerald)" : "var(--tvx-danger)",
                }}
              >
                {probe.reachable ? `${probe.rttMs ?? 0}мс` : "off"}
              </span>
            )}
          </Button>
        );
      })}
    </div>
  );
}

export interface ProbeSummaryBarProps {
  summary: ProbeSummary;
}

export function ProbeSummaryBar({ summary }: ProbeSummaryBarProps) {
  return (
    <div
      role="status"
      style={{
        display: "flex",
        alignItems: "center",
        gap: 12,
        flexWrap: "wrap",
        fontSize: 12,
        color: "var(--tvx-text-secondary)",
        padding: "6px 12px",
        borderRadius: 10,
        border: "1px solid var(--tvx-border-soft)",
        background: "var(--tvx-surface)",
        flexShrink: 0,
      }}
    >
      <span style={{ color: "var(--tvx-emerald)", fontWeight: 600 }}>Доступно: {summary.reachable}</span>
      <span style={{ color: summary.unreachable > 0 ? "var(--tvx-danger)" : "var(--tvx-muted)", fontWeight: 600 }}>
        Недоступно: {summary.unreachable}
      </span>
      {summary.avgRttMs !== null && (
        <span style={{ fontFamily: "var(--tvx-mono)", color: "var(--tvx-muted)" }}>
          Средний RTT: {summary.avgRttMs} мс
        </span>
      )}
    </div>
  );
}

export interface BatchHostActionsBarProps {
  selectedHosts: HostConfig[];
  activeGroups: HostGroup[];
  batchGroupId: string;
  onBatchGroupIdChange: (groupId: string) => void;
  onOpenInSplits: () => void;
  onProbeSelected: () => void;
  onMoveToGroup: () => void;
  onRequestDelete: () => void;
  onClearSelection: () => void;
}

export function BatchHostActionsBar({
  selectedHosts,
  activeGroups,
  batchGroupId,
  onBatchGroupIdChange,
  onOpenInSplits,
  onProbeSelected,
  onMoveToGroup,
  onRequestDelete,
  onClearSelection,
}: BatchHostActionsBarProps) {
  if (selectedHosts.length === 0) return null;
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 8,
        flexWrap: "wrap",
        padding: "8px 12px",
        borderRadius: 12,
        border: "1px solid var(--tvx-accent-border)",
        background: "var(--tvx-accent-soft)",
        flexShrink: 0,
      }}
    >
      <span style={{ fontSize: 12.5, fontWeight: 600 }}>Выбрано хостов: {selectedHosts.length}</span>
      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
        <Button size="sm" variant="filled" onClick={onOpenInSplits}>
          Открыть в сплитах
        </Button>
        <Button size="sm" onClick={onProbeSelected}>
          Проверить TCP
        </Button>
        {activeGroups.length > 0 && (
          <>
            <Select
              aria-label="Назначить группу выбранным хостам"
              size="sm"
              value={batchGroupId}
              onValueChange={onBatchGroupIdChange}
              items={[
                { value: "", label: "Без группы" },
                ...activeGroups.map((g) => ({ value: g.id, label: g.name })),
              ]}
            />
            <Button size="sm" onClick={onMoveToGroup}>
              В группу
            </Button>
          </>
        )}
        <Button size="sm" destructive onClick={onRequestDelete}>
          Удалить
        </Button>
        <Button size="sm" onClick={onClearSelection}>
          Снять выбор
        </Button>
      </div>
    </div>
  );
}
