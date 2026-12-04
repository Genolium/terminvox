import { useEffect, useMemo, useState } from "react";
import { Button, Input, Select, Switch } from "glisse";
import type { TunnelDirection } from "@terminvox/core";
import { useIsMobile } from "../hooks/useIsMobile";
import { useTerminvoxStore } from "../store/useTerminvoxStore";

function formatTrafficBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 Б";
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} КБ`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} ГБ`;
}

export function TunnelStudioView() {
  const isMobile = useIsMobile();
  const snapHosts = useTerminvoxStore((s) => s.snapshot.hosts);
  const snapTunnels = useTerminvoxStore((s) => s.snapshot.tunnels);
  const defaultVaultId = useTerminvoxStore((s) => s.snapshot.vaults[0]?.id ?? "vault_personal");
  const section = useTerminvoxStore((s) => s.section);
  const activeTunnels = useTerminvoxStore((s) => s.activeTunnels);
  const refreshTunnels = useTerminvoxStore((s) => s.refreshTunnels);
  const addTunnelRule = useTerminvoxStore((s) => s.addTunnelRule);
  const deleteTunnelRule = useTerminvoxStore((s) => s.deleteTunnelRule);
  const toggleTunnel = useTerminvoxStore((s) => s.toggleTunnel);
  const openHostModal = useTerminvoxStore((s) => s.openHostModal);

  useEffect(() => {
    if (section !== "tunnels" || activeTunnels.length === 0) return;
    const timer = window.setInterval(() => {
      void refreshTunnels();
    }, 4000);
    return () => window.clearInterval(timer);
  }, [section, activeTunnels.length, refreshTunnels]);

  const hosts = useMemo(
    () => snapHosts.filter((h) => !h.deleted && h.protocol === "ssh"),
    [snapHosts]
  );
  const rules = useMemo(() => snapTunnels.filter((t) => !t.deleted), [snapTunnels]);
  const hostsById = useMemo(() => new Map(hosts.map((h) => [h.id, h])), [hosts]);
  const activeByRuleId = useMemo(() => new Map(activeTunnels.map((a) => [a.ruleId, a])), [activeTunnels]);

  const [label, setLabel] = useState("");
  const [hostId, setHostId] = useState(hosts[0]?.id ?? "");

  useEffect(() => {
    if (hosts.length === 0) {
      if (hostId) setHostId("");
      return;
    }
    if (!hosts.some((h) => h.id === hostId)) {
      setHostId(hosts[0].id);
    }
  }, [hosts, hostId]);
  const [direction, setDirection] = useState<TunnelDirection>("local");
  const [localPort, setLocalPort] = useState("");
  const [targetHost, setTargetHost] = useState("127.0.0.1");
  const [targetPort, setTargetPort] = useState("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const handleCreate = async () => {
    const resolvedHostId = hostId || hosts[0]?.id || "";
    const vaultId = defaultVaultId;
    const parsedLocal = Number.parseInt(localPort, 10);
    const parsedTarget = direction === "dynamic" ? 0 : Number.parseInt(targetPort, 10);
    if (!vaultId || !label.trim() || !resolvedHostId) {
      setErrorMsg("Укажите название и SSH-хост.");
      return;
    }
    if (!Number.isInteger(parsedLocal) || parsedLocal < 1 || parsedLocal > 65535) {
      setErrorMsg("Локальный порт должен быть числом от 1 до 65535.");
      return;
    }
    if (direction !== "dynamic" && (!Number.isInteger(parsedTarget) || parsedTarget < 1 || parsedTarget > 65535)) {
      setErrorMsg("Целевой порт должен быть числом от 1 до 65535.");
      return;
    }
    setErrorMsg(null);
    try {
      await addTunnelRule({
        vaultId,
        label: label.trim(),
        hostId: resolvedHostId,
        direction,
        bindAddress: "127.0.0.1",
        localPort: parsedLocal,
        targetHost: targetHost.trim() || "127.0.0.1",
        targetPort: parsedTarget,
        autoStart: false,
      });
      setLabel("");
      setLocalPort("");
      setTargetPort("");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRestartTunnel = async (rule: (typeof rules)[number]) => {
    setErrorMsg(null);
    try {
      await toggleTunnel(rule);
      await toggleTunnel(rule);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeleteRule = async (ruleId: string) => {
    setErrorMsg(null);
    try {
      await deleteTunnelRule(ruleId);
      setConfirmDeleteId(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div
      className="tvx-page"
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 18,
        overflowY: "auto",
      }}
    >
      <div>
        <h2 style={{ fontSize: 17, fontWeight: 600 }}>VoxTunnel · Проброс портов (-L / -R / -D SOCKS5)</h2>
        <p style={{ fontSize: 13, color: "var(--tvx-muted)" }}>
          Туннели работают в фоне через шифрованный SSH-канал без необходимости держать открытым окно терминала.
        </p>
      </div>

      {/* Builder Bar */}
      <div
        className="tvx-tunnel-builder"
        style={{
          padding: 14,
          borderRadius: 14,
          border: "1px solid var(--tvx-border)",
          background: "var(--tvx-surface)",
        }}
      >
        <div className="tvx-span-full" style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <label htmlFor="tun-lbl" style={{ fontSize: 11.5, color: "var(--tvx-muted)" }}>Название</label>
          <Input id="tun-lbl" size="sm" value={label} onValueChange={setLabel} placeholder="Postgres Primary" />
        </div>
        <div className="tvx-span-full" style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <label htmlFor="tun-host" style={{ fontSize: 11.5, color: "var(--tvx-muted)" }}>SSH-хост</label>
          <Select
            id="tun-host"
            aria-label="SSH-хост туннеля"
            size="sm"
            value={hostId || hosts[0]?.id || ""}
            onValueChange={setHostId}
            items={
              hosts.length > 0
                ? hosts.map((h) => ({ value: h.id, label: h.label }))
                : [{ value: "", label: "Нет SSH-хостов" }]
            }
          />
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <label htmlFor="tun-dir" style={{ fontSize: 11.5, color: "var(--tvx-muted)" }}>Режим</label>
          <Select
            id="tun-dir"
            aria-label="Режим туннеля"
            size="sm"
            value={direction}
            onValueChange={(v) => setDirection(v as TunnelDirection)}
            items={[
              { value: "local", label: "Local (-L)" },
              { value: "remote", label: "Remote (-R)" },
              { value: "dynamic", label: "SOCKS5 (-D)" },
            ]}
          />
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <label htmlFor="tun-lp" style={{ fontSize: 11.5, color: "var(--tvx-muted)" }}>Лок. порт</label>
          <Input id="tun-lp" size="sm" value={localPort} onValueChange={setLocalPort} placeholder="15432" />
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <label htmlFor="tun-th" style={{ fontSize: 11.5, color: "var(--tvx-muted)" }}>Цель</label>
          <Input id="tun-th" size="sm" value={targetHost} onValueChange={setTargetHost} disabled={direction === "dynamic"} />
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <label htmlFor="tun-tp" style={{ fontSize: 11.5, color: "var(--tvx-muted)" }}>Цел. порт</label>
          <Input id="tun-tp" size="sm" value={targetPort} onValueChange={setTargetPort} disabled={direction === "dynamic"} placeholder="5432" />
        </div>
        <Button className="tvx-span-full" size="sm" variant="filled" onClick={() => void handleCreate()}>
          Создать
        </Button>
      </div>

      {errorMsg && (
        <div role="alert" style={{ fontSize: 12.5, color: "var(--tvx-danger)" }}>
          {errorMsg}
        </div>
      )}

      {/* Rules Table or Empty State */}
      {rules.length === 0 ? (
        <div
          style={{
            padding: 28,
            borderRadius: 14,
            border: "1px dashed var(--tvx-border)",
            background: "var(--tvx-surface)",
            textAlign: "center",
            color: "var(--tvx-muted)",
            fontSize: 13,
            display: "flex",
            flexDirection: "column",
            gap: 10,
            alignItems: "center",
          }}
        >
          <span>
            {hosts.length === 0
              ? "Чтобы настроить SSH-туннель, сначала добавьте хотя бы один SSH-сервер."
              : "Правил проброса портов пока нет. Заполните форму выше, чтобы создать -L, -R или SOCKS5-туннель."}
          </span>
          {hosts.length === 0 && (
            <Button size="sm" variant="filled" onClick={() => openHostModal(null)}>
              + Добавить SSH-сервер
            </Button>
          )}
        </div>
      ) : isMobile ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {rules.map((rule) => {
            const live = activeByRuleId.get(rule.id);
            const hostLabel = hostsById.get(rule.hostId)?.label || rule.hostId;
            return (
              <div
                key={rule.id}
                style={{
                  padding: 14,
                  borderRadius: 14,
                  border: "1px solid var(--tvx-border)",
                  background: "var(--tvx-surface)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 8,
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                  <span style={{ fontWeight: 600, fontSize: 14 }}>{rule.label}</span>
                  <span style={{ fontFamily: "var(--tvx-mono)", fontSize: 12, color: "var(--tvx-accent)" }}>
                    {rule.direction === "local" ? "-L Local" : rule.direction === "remote" ? "-R Remote" : "-D SOCKS5"}
                  </span>
                </div>
                <div style={{ fontFamily: "var(--tvx-mono)", fontSize: 12, color: "var(--tvx-text-secondary)", overflowWrap: "anywhere" }}>
                  {rule.bindAddress}:{rule.localPort} ──▶ {hostLabel}
                  {rule.direction !== "dynamic" ? ` ──▶ ${rule.targetHost}:${rule.targetPort}` : " (SOCKS5)"}
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                    <span
                      style={{
                        fontFamily: "var(--tvx-mono)",
                        fontSize: 11.5,
                        color: live?.status === "error" ? "var(--tvx-danger)" : "var(--tvx-muted)",
                      }}
                    >
                      {live?.status === "error"
                        ? `Сбой: ${live.error || "обрыв SSH-канала"}`
                        : live
                          ? `${live.activeConnections} conn · ${formatTrafficBytes(live.bytesRx + live.bytesTx)}`
                          : "Остановлен"}
                    </span>
                  </div>
                  <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                    {live?.status === "error" && (
                      <Button size="sm" onClick={() => void handleRestartTunnel(rule)}>
                        Перезапустить
                      </Button>
                    )}
                    <Switch
                      aria-label={`Переключить ${rule.label}`}
                      checked={live?.status === "active"}
                      onCheckedChange={async () => {
                        setErrorMsg(null);
                        try {
                          await toggleTunnel(rule);
                        } catch (err) {
                          setErrorMsg(err instanceof Error ? err.message : String(err));
                        }
                      }}
                    />
                    {confirmDeleteId === rule.id ? (
                      <>
                        <Button size="sm" destructive variant="filled" onClick={() => void handleDeleteRule(rule.id)}>
                          Удалить
                        </Button>
                        <Button size="sm" onClick={() => setConfirmDeleteId(null)}>
                          Отмена
                        </Button>
                      </>
                    ) : (
                      <Button
                        size="sm"
                        destructive
                        aria-label={`Удалить туннель ${rule.label}`}
                        onClick={() => setConfirmDeleteId(rule.id)}
                      >
                        ×
                      </Button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div
          style={{
            border: "1px solid var(--tvx-border)",
            borderRadius: 14,
            background: "var(--tvx-surface)",
            overflow: "hidden",
          }}
        >
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
            <thead>
              <tr style={{ color: "var(--tvx-muted)", textAlign: "left", borderBottom: "1px solid var(--tvx-border)" }}>
                <th style={{ padding: "12px 16px", fontWeight: 500 }}>Правило</th>
                <th style={{ padding: "12px 16px", fontWeight: 500 }}>Тип</th>
                <th style={{ padding: "12px 16px", fontWeight: 500 }}>Маршрут</th>
                <th style={{ padding: "12px 16px", fontWeight: 500, textAlign: "right" }}>Соединения / Трафик</th>
                <th style={{ padding: "12px 16px", fontWeight: 500, textAlign: "right" }}>Управление</th>
              </tr>
            </thead>
            <tbody>
              {rules.map((rule) => {
                const live = activeByRuleId.get(rule.id);
                const hostLabel = hostsById.get(rule.hostId)?.label || rule.hostId;
                return (
                  <tr key={rule.id} style={{ borderBottom: "1px solid var(--tvx-border-soft)" }}>
                    <td style={{ padding: "12px 16px", fontWeight: 600 }}>{rule.label}</td>
                    <td style={{ padding: "12px 16px", fontFamily: "var(--tvx-mono)", color: "var(--tvx-accent)" }}>
                      {rule.direction === "local" ? "-L Local" : rule.direction === "remote" ? "-R Remote" : "-D SOCKS5"}
                    </td>
                    <td style={{ padding: "12px 16px", fontFamily: "var(--tvx-mono)", fontSize: 12.5 }}>
                      {rule.bindAddress}:{rule.localPort} ──▶ {hostLabel}
                      {rule.direction !== "dynamic" ? ` ──▶ ${rule.targetHost}:${rule.targetPort}` : " (SOCKS5)"}
                    </td>
                    <td
                      style={{
                        padding: "12px 16px",
                        textAlign: "right",
                        fontFamily: "var(--tvx-mono)",
                        color: live?.status === "error" ? "var(--tvx-danger)" : "var(--tvx-muted)",
                      }}
                    >
                      {live?.status === "error"
                        ? `Сбой: ${live.error || "обрыв SSH"}`
                        : live
                          ? `${live.activeConnections} conn · ${formatTrafficBytes(live.bytesRx + live.bytesTx)}`
                          : "Остановлен"}
                    </td>
                    <td style={{ padding: "12px 16px", textAlign: "right" }}>
                      <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                        {live?.status === "error" && (
                          <Button size="sm" onClick={() => void handleRestartTunnel(rule)}>
                            Перезапустить
                          </Button>
                        )}
                        <Switch
                          aria-label={`Переключить ${rule.label}`}
                          checked={live?.status === "active"}
                          onCheckedChange={async () => {
                            setErrorMsg(null);
                            try {
                              await toggleTunnel(rule);
                            } catch (err) {
                              setErrorMsg(err instanceof Error ? err.message : String(err));
                            }
                          }}
                        />
                        {confirmDeleteId === rule.id ? (
                          <>
                            <Button size="sm" destructive variant="filled" onClick={() => void handleDeleteRule(rule.id)}>
                              Удалить
                            </Button>
                            <Button size="sm" onClick={() => setConfirmDeleteId(null)}>
                              Отмена
                            </Button>
                          </>
                        ) : (
                          <Button
                            size="sm"
                            destructive
                            aria-label={`Удалить туннель ${rule.label}`}
                            onClick={() => setConfirmDeleteId(rule.id)}
                          >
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
  );
}
