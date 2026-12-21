import { Button, Checkbox } from "glisse";
import { Star } from "lucide-react";
import {
  resolveEffectiveHostConfig,
  type HostConfig,
  type HostGroup,
  type IdentityRecord,
  type SshKeyRecord,
} from "@terminvox/core";
import type { HostProbeResult } from "@terminvox/transport";

export type EffectiveHostConfig = ReturnType<typeof resolveEffectiveHostConfig>;

export interface HostInventoryProps {
  filteredHosts: HostConfig[];
  effectiveByHostId: Map<string, EffectiveHostConfig>;
  groupsMap: Map<string, HostGroup>;
  idsMap: Map<string, IdentityRecord>;
  keysMap: Map<string, SshKeyRecord>;
  defaultThemeId: string;
  hostProbes: Record<string, HostProbeResult>;
  hasTabs: boolean;
  copiedHostId: string | null;
  selectedHostIds: Set<string>;
  getJumpChainLabels: (host: HostConfig) => string[];
  onToggleHostSelected: (hostId: string) => void;
  onSetSelectedHostIds: (next: Set<string>) => void;
  onToggleHostPinned: (hostId: string) => void;
  onOpenHostSession: (host: HostConfig, opts?: { inSplit?: "vertical" | "horizontal" }) => void;
  onOpenHostInSftp: (hostId: string) => void;
  onCopySshCommand: (host: HostConfig, eff: { username: string; jumpHostId?: string }) => void;
  onDuplicateHost: (host: HostConfig) => void;
  onEditHost: (hostId: string) => void;
}

function getEnvColor(env: HostConfig["environment"]): string {
  return env === "prod" ? "var(--tvx-danger)" : env === "staging" ? "var(--tvx-warning)" : "var(--tvx-muted)";
}

export function MobileHostCards({
  filteredHosts,
  effectiveByHostId,
  groupsMap,
  idsMap,
  keysMap,
  defaultThemeId,
  hostProbes,
  hasTabs,
  copiedHostId,
  onToggleHostPinned,
  onOpenHostSession,
  onOpenHostInSftp,
  onCopySshCommand,
  onDuplicateHost,
  onEditHost,
}: HostInventoryProps) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      {filteredHosts.map((host) => {
        const eff =
          effectiveByHostId.get(host.id) ??
          resolveEffectiveHostConfig(host, groupsMap, idsMap, keysMap, defaultThemeId);
        const envColor = getEnvColor(host.environment);

        return (
          <div
            key={host.id}
            style={{
              borderRadius: 14,
              border: "1px solid var(--tvx-border)",
              background: "var(--tvx-surface)",
              padding: 14,
              display: "flex",
              flexDirection: "column",
              gap: 10,
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}>
              <div style={{ minWidth: 0, display: "flex", alignItems: "flex-start", gap: 8 }}>
                <button
                  type="button"
                  aria-label={host.pinned ? `Открепить ${host.label}` : `Закрепить ${host.label}`}
                  onClick={() => onToggleHostPinned(host.id)}
                  style={{
                    border: "none",
                    background: "transparent",
                    padding: 2,
                    cursor: "pointer",
                    color: host.pinned ? "var(--tvx-warning)" : "var(--tvx-muted)",
                    flexShrink: 0,
                  }}
                >
                  <Star size={14} strokeWidth={1.8} fill={host.pinned ? "currentColor" : "none"} />
                </button>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 15, fontWeight: 600, overflowWrap: "anywhere" }}>{host.label}</div>
                  <div style={{ fontSize: 11.5, color: "var(--tvx-muted)" }}>
                    {host.protocol.toUpperCase()}
                    {host.groupId && groupsMap.get(host.groupId) ? ` · ${groupsMap.get(host.groupId)?.name}` : ""}
                  </div>
                </div>
              </div>
              <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 3, flexShrink: 0 }}>
                <span style={{ fontSize: 11, fontWeight: 700, color: envColor }}>
                  {host.environment.toUpperCase()}
                </span>
                {hostProbes[host.id] && (
                  <span
                    style={{
                      fontFamily: "var(--tvx-mono)",
                      fontSize: 10.5,
                      color: hostProbes[host.id].reachable ? "var(--tvx-emerald)" : "var(--tvx-danger)",
                    }}
                  >
                    {hostProbes[host.id].reachable ? `● ${hostProbes[host.id].rttMs ?? 0} мс` : "● Недоступен"}
                  </span>
                )}
              </div>
            </div>

            <div style={{ fontFamily: "var(--tvx-mono)", fontSize: 12.5, color: "var(--tvx-text-secondary)", overflowWrap: "anywhere" }}>
              {eff.username}@{host.address}:{host.port}
            </div>

            {host.tags.length > 0 && (
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                {host.tags.map((t) => (
                  <span
                    key={t}
                    style={{
                      fontSize: 11,
                      color: "var(--tvx-text-secondary)",
                      background: "var(--tvx-subtle)",
                      padding: "2px 6px",
                      borderRadius: 6,
                    }}
                  >
                    {t}
                  </span>
                ))}
              </div>
            )}

            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              <Button size="sm" variant="filled" onClick={() => onOpenHostSession(host)}>
                Подключиться
              </Button>
              {hasTabs && (
                <Button size="sm" onClick={() => onOpenHostSession(host, { inSplit: "vertical" })}>
                  Сплит
                </Button>
              )}
              <Button size="sm" onClick={() => onOpenHostInSftp(host.id)}>
                SFTP
              </Button>
              <Button size="sm" onClick={() => onCopySshCommand(host, eff)}>
                {copiedHostId === host.id ? "Скопировано" : "ssh"}
              </Button>
              <Button size="sm" onClick={() => onDuplicateHost(host)} title="Дублировать хост">
                Копия
              </Button>
              <Button size="sm" onClick={() => onEditHost(host.id)}>
                Изм.
              </Button>
            </div>
          </div>
        );
      })}
      {filteredHosts.length === 0 && (
        <div
          style={{
            padding: 24,
            borderRadius: 14,
            border: "1px solid var(--tvx-border)",
            background: "var(--tvx-surface)",
            textAlign: "center",
            color: "var(--tvx-muted)",
            fontSize: 13,
          }}
        >
          По фильтру ничего не найдено.
        </div>
      )}
    </div>
  );
}

export function DesktopHostGrid({
  filteredHosts,
  effectiveByHostId,
  groupsMap,
  idsMap,
  keysMap,
  defaultThemeId,
  hostProbes,
  selectedHostIds,
  getJumpChainLabels,
  onToggleHostSelected,
  onToggleHostPinned,
  onOpenHostSession,
  onOpenHostInSftp,
  onEditHost,
}: HostInventoryProps) {
  return (
    <div
      style={{
        flex: 1,
        overflowY: "auto",
        display: "grid",
        gridTemplateColumns: "repeat(auto-fill, minmax(290px, 1fr))",
        gap: 12,
        alignContent: "start",
      }}
    >
      {filteredHosts.map((host) => {
        const eff =
          effectiveByHostId.get(host.id) ??
          resolveEffectiveHostConfig(host, groupsMap, idsMap, keysMap, defaultThemeId);
        const jumpChain = getJumpChainLabels(host);
        const probe = hostProbes[host.id];
        const isSelected = selectedHostIds.has(host.id);
        return (
          <div
            key={host.id}
            className="tvx-row-hover"
            onDoubleClick={() => onOpenHostSession(host)}
            style={{
              borderRadius: 14,
              border: isSelected ? "1px solid var(--tvx-accent-border)" : "1px solid var(--tvx-border)",
              background: "var(--tvx-surface)",
              padding: 14,
              display: "flex",
              flexDirection: "column",
              gap: 10,
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                <Checkbox
                  aria-label={`Выбрать ${host.label}`}
                  checked={isSelected}
                  onCheckedChange={() => onToggleHostSelected(host.id)}
                />
                <button
                  type="button"
                  aria-label={host.pinned ? `Открепить ${host.label}` : `Закрепить ${host.label}`}
                  onClick={() => onToggleHostPinned(host.id)}
                  style={{
                    border: "none",
                    background: "transparent",
                    padding: 2,
                    cursor: "pointer",
                    color: host.pinned ? "var(--tvx-warning)" : "var(--tvx-muted)",
                  }}
                >
                  <Star size={14} strokeWidth={1.8} fill={host.pinned ? "currentColor" : "none"} />
                </button>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 600, fontSize: 14.5, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {host.label}
                  </div>
                  <div style={{ fontFamily: "var(--tvx-mono)", fontSize: 12, color: "var(--tvx-muted)" }}>
                    {eff.username}@{host.address}:{host.port}
                  </div>
                  {jumpChain.length > 0 && (
                    <div style={{ fontSize: 11, color: "var(--tvx-accent)", marginTop: 2 }}>
                      {jumpChain.join(" ⟶ ")} ⟶ {host.label}
                    </div>
                  )}
                  {host.notes.trim() && (
                    <div
                      title={host.notes}
                      style={{
                        fontSize: 11,
                        color: "var(--tvx-muted)",
                        marginTop: 2,
                        maxWidth: 260,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {host.notes}
                    </div>
                  )}
                </div>
              </div>
              <span
                style={{
                  fontSize: 11,
                  fontWeight: 700,
                  color: getEnvColor(host.environment),
                }}
              >
                {host.environment.toUpperCase()}
              </span>
            </div>
            {probe && (
              <div
                style={{
                  fontFamily: "var(--tvx-mono)",
                  fontSize: 11,
                  color: probe.reachable ? "var(--tvx-emerald)" : "var(--tvx-danger)",
                }}
              >
                {probe.reachable ? `● Доступен · ${probe.rttMs ?? 0} мс` : `● Недоступен${probe.error ? ` (${probe.error})` : ""}`}
              </div>
            )}
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: "auto" }}>
              <Button size="sm" variant="filled" onClick={() => onOpenHostSession(host)}>
                Подключиться
              </Button>
              <Button size="sm" onClick={() => onOpenHostInSftp(host.id)}>
                SFTP
              </Button>
              <Button size="sm" onClick={() => onEditHost(host.id)}>
                Изм.
              </Button>
            </div>
          </div>
        );
      })}
      {filteredHosts.length === 0 && (
        <div style={{ gridColumn: "1 / -1", padding: 28, textAlign: "center", color: "var(--tvx-muted)" }}>
          По фильтру ничего не найдено.
        </div>
      )}
    </div>
  );
}

export function DesktopHostTable({
  filteredHosts,
  effectiveByHostId,
  groupsMap,
  idsMap,
  keysMap,
  defaultThemeId,
  hostProbes,
  hasTabs,
  copiedHostId,
  selectedHostIds,
  getJumpChainLabels,
  onToggleHostSelected,
  onSetSelectedHostIds,
  onToggleHostPinned,
  onOpenHostSession,
  onOpenHostInSftp,
  onCopySshCommand,
  onDuplicateHost,
  onEditHost,
}: HostInventoryProps) {
  return (
    <div
      className="tvx-table-wrap"
      style={{
        flex: 1,
        borderRadius: 14,
        border: "1px solid var(--tvx-border)",
        background: "var(--tvx-surface)",
        overflowY: "auto",
      }}
    >
      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
        <thead>
          <tr style={{ color: "var(--tvx-muted)", textAlign: "left", borderBottom: "1px solid var(--tvx-border)" }}>
            <th style={{ padding: "12px 10px 12px 14px", width: 32 }}>
              <Checkbox
                aria-label="Выбрать все видимые хосты"
                checked={filteredHosts.length > 0 && filteredHosts.every((h) => selectedHostIds.has(h.id))}
                onCheckedChange={(checked) => {
                  if (checked) {
                    onSetSelectedHostIds(new Set(filteredHosts.map((h) => h.id)));
                  } else {
                    onSetSelectedHostIds(new Set());
                  }
                }}
              />
            </th>
            <th style={{ padding: "12px 16px", fontWeight: 500 }}>Хост</th>
            <th style={{ padding: "12px 16px", fontWeight: 500 }}>Адрес и маршрут</th>
            <th style={{ padding: "12px 16px", fontWeight: 500 }}>Контур / Статус</th>
            <th style={{ padding: "12px 16px", fontWeight: 500, textAlign: "right" }}>Действия</th>
          </tr>
        </thead>
        <tbody>
          {filteredHosts.map((host) => {
            const eff =
              effectiveByHostId.get(host.id) ??
              resolveEffectiveHostConfig(host, groupsMap, idsMap, keysMap, defaultThemeId);
            const jumpChain = getJumpChainLabels(host);
            const inheritedUser =
              eff.inheritedFrom.username && eff.inheritedFrom.username !== "host"
                ? eff.inheritedFrom.username
                : undefined;
            const probe = hostProbes[host.id];
            const isSelected = selectedHostIds.has(host.id);

            return (
              <tr
                key={host.id}
                className="tvx-row-hover"
                onDoubleClick={() => onOpenHostSession(host)}
                style={{ borderBottom: "1px solid var(--tvx-border-soft)" }}
              >
                <td style={{ padding: "12px 10px 12px 14px" }}>
                  <Checkbox
                    aria-label={`Выбрать ${host.label}`}
                    checked={isSelected}
                    onCheckedChange={() => onToggleHostSelected(host.id)}
                  />
                </td>
                <td style={{ padding: "12px 16px" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <button
                      type="button"
                      aria-label={host.pinned ? `Открепить ${host.label}` : `Закрепить ${host.label}`}
                      onClick={() => onToggleHostPinned(host.id)}
                      style={{
                        border: "none",
                        background: "transparent",
                        padding: 2,
                        cursor: "pointer",
                        color: host.pinned ? "var(--tvx-warning)" : "var(--tvx-muted)",
                        flexShrink: 0,
                      }}
                    >
                      <Star size={14} strokeWidth={1.8} fill={host.pinned ? "currentColor" : "none"} />
                    </button>
                    <div>
                      <div style={{ fontWeight: 600 }}>{host.label}</div>
                      <div style={{ fontSize: 11.5, color: "var(--tvx-muted)" }}>
                        {host.protocol.toUpperCase()}
                        {host.groupId && groupsMap.get(host.groupId) ? ` · ${groupsMap.get(host.groupId)?.name}` : ""}
                      </div>
                      {host.notes.trim() && (
                        <div
                          title={host.notes}
                          style={{
                            fontSize: 11,
                            color: "var(--tvx-muted)",
                            maxWidth: 260,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                            marginTop: 2,
                          }}
                        >
                          {host.notes}
                        </div>
                      )}
                    </div>
                  </div>
                </td>
                <td style={{ padding: "12px 16px", fontFamily: "var(--tvx-mono)", fontSize: 12.5 }}>
                  <div>
                    {eff.username}@{host.address}:{host.port}
                  </div>
                  {jumpChain.length > 0 && (
                    <div style={{ fontFamily: "var(--tvx-sans)", fontSize: 11, color: "var(--tvx-accent)", marginTop: 2 }}>
                      {jumpChain.join(" ⟶ ")} ⟶ {host.label}
                    </div>
                  )}
                  {inheritedUser && (
                    <div style={{ fontSize: 11, color: "var(--tvx-muted)" }}>наследует: {inheritedUser}</div>
                  )}
                </td>
                <td style={{ padding: "12px 16px" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                    <span
                      style={{
                        fontSize: 11,
                        fontWeight: 600,
                        color: getEnvColor(host.environment),
                      }}
                    >
                      {host.environment.toUpperCase()}
                    </span>
                    {probe && (
                      <span
                        style={{
                          fontFamily: "var(--tvx-mono)",
                          fontSize: 10.5,
                          padding: "1px 6px",
                          borderRadius: 999,
                          background: "var(--tvx-subtle)",
                          color: probe.reachable ? "var(--tvx-emerald)" : "var(--tvx-danger)",
                        }}
                        title={probe.banner || probe.error}
                      >
                        {probe.reachable ? `${probe.rttMs ?? 0} мс` : "Недоступен"}
                      </span>
                    )}
                    {host.tags.map((t) => (
                      <span
                        key={t}
                        style={{
                          fontSize: 11,
                          color: "var(--tvx-text-secondary)",
                          background: "var(--tvx-subtle)",
                          padding: "2px 6px",
                          borderRadius: 6,
                        }}
                      >
                        {t}
                      </span>
                    ))}
                  </div>
                </td>
                <td style={{ padding: "12px 16px", textAlign: "right" }}>
                  <div style={{ display: "inline-flex", gap: 6 }}>
                    <Button size="sm" variant="filled" onClick={() => onOpenHostSession(host)}>
                      Подключиться
                    </Button>
                    {hasTabs && (
                      <Button size="sm" onClick={() => onOpenHostSession(host, { inSplit: "vertical" })}>
                        В сплите
                      </Button>
                    )}
                    <Button size="sm" onClick={() => onOpenHostInSftp(host.id)}>
                      SFTP
                    </Button>
                    <Button size="sm" onClick={() => onCopySshCommand(host, eff)}>
                      {copiedHostId === host.id ? "Скопировано" : "ssh"}
                    </Button>
                    <Button size="sm" onClick={() => onDuplicateHost(host)} title="Дублировать хост">
                      Копия
                    </Button>
                    <Button size="sm" onClick={() => onEditHost(host.id)}>
                      Изм.
                    </Button>
                  </div>
                </td>
              </tr>
            );
          })}
          {filteredHosts.length === 0 && (
            <tr>
              <td colSpan={5} style={{ padding: 28, textAlign: "center", color: "var(--tvx-muted)" }}>
                По фильтру ничего не найдено.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
