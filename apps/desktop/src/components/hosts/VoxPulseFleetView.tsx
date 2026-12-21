import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, Progress, Select } from "glisse";
import { Activity, AlertTriangle, FolderSync, RefreshCw, Terminal } from "lucide-react";
import type { HostConfig } from "@terminvox/core";
import type { VoxPulseFleetItem, VoxPulseFleetTarget } from "@terminvox/transport";
import { useIsMobile } from "../../hooks/useIsMobile";
import { backend, buildSshHostConnectPayload, useTerminvoxStore } from "../../store/useTerminvoxStore";
import {
  computeFleetSummary,
  getRamPercent,
  getResourceSeverity,
  isFleetItemAlert,
  sortFleetItems,
  type FleetSortMode,
} from "./voxPulseFleetUtils";

const MAX_FLEET_UI_TARGETS = 25;

function severityColor(pct: number): string {
  const sev = getResourceSeverity(pct);
  if (sev === "critical") return "var(--tvx-danger)";
  if (sev === "warn") return "var(--tvx-warning)";
  return "var(--tvx-emerald)";
}

function formatCollectedTime(ts: number | null): string {
  if (!ts) return "—";
  try {
    return new Intl.DateTimeFormat("ru-RU", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    }).format(new Date(ts));
  } catch {
    return new Date(ts).toLocaleTimeString("ru-RU");
  }
}

export interface VoxPulseFleetViewProps {
  hosts: HostConfig[];
  onOpenHost: (host: HostConfig) => Promise<string>;
  onOpenSftp: (hostId: string) => Promise<void>;
  onOpenSettings: () => void;
}

export function VoxPulseFleetView({
  hosts,
  onOpenHost,
  onOpenSftp,
  onOpenSettings,
}: VoxPulseFleetViewProps) {
  const isMobile = useIsMobile();
  const sessions = useTerminvoxStore((s) => s.sessions);
  const gatewayOnline = useTerminvoxStore((s) => s.gatewayOnline);
  const gatewayAuthRequired = useTerminvoxStore((s) => s.gatewayAuthRequired);
  const authUser = useTerminvoxStore((s) => s.authUser);

  const sshHosts = useMemo(() => hosts.filter((h) => !h.deleted && h.protocol === "ssh"), [hosts]);
  const connectedSessionByHostId = useMemo(() => {
    const map = new Map<string, string>();
    for (const sess of Object.values(sessions)) {
      if (sess.kind === "ssh" && sess.status === "connected" && sess.hostId && !map.has(sess.hostId)) {
        map.set(sess.hostId, sess.id);
      }
    }
    return map;
  }, [sessions]);

  const [scopeMode, setScopeMode] = useState<"sessions" | "filtered">(() =>
    connectedSessionByHostId.size > 0 ? "sessions" : "filtered"
  );
  const [refreshSec, setRefreshSec] = useState<string>("off");
  const [sortMode, setSortMode] = useState<FleetSortMode>("load");
  const [alertsOnly, setAlertsOnly] = useState(false);
  const [items, setItems] = useState<VoxPulseFleetItem[]>([]);
  const [collectedAt, setCollectedAt] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [refreshingHostId, setRefreshingHostId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const seqRef = useRef(0);

  const authNeeded = gatewayAuthRequired && !authUser;

  const targetHosts = useMemo(() => {
    if (scopeMode === "sessions") {
      return sshHosts.filter((h) => connectedSessionByHostId.has(h.id)).slice(0, MAX_FLEET_UI_TARGETS);
    }
    return sshHosts.slice(0, MAX_FLEET_UI_TARGETS);
  }, [scopeMode, sshHosts, connectedSessionByHostId]);

  const buildTargets = useCallback(
    (subset: HostConfig[]): VoxPulseFleetTarget[] => {
      const snap = useTerminvoxStore.getState().snapshot;
      const knownEndpoints = new Set(
        snap.knownHosts.filter((k) => !k.deleted).map((k) => `${k.host}:${k.port}`)
      );
      return subset.map((h) => {
        const sid = connectedSessionByHostId.get(h.id);
        if (sid) {
          return { hostId: h.id, label: h.label, sessionId: sid };
        }
        const known = knownEndpoints.has(`${h.address}:${h.port}`);
        return {
          hostId: h.id,
          label: h.label,
          host: buildSshHostConnectPayload(snap, h, !known),
        };
      });
    },
    [connectedSessionByHostId]
  );

  const pollFleet = useCallback(
    async (subset?: HostConfig[]) => {
      if (!gatewayOnline || authNeeded) return;
      const list = subset ?? targetHosts;
      if (list.length === 0) {
        if (!subset) setItems([]);
        return;
      }
      const isSingle = Boolean(subset && subset.length === 1);
      if (isSingle) {
        setRefreshingHostId(list[0].id);
      } else {
        abortRef.current?.abort();
        abortRef.current = new AbortController();
        setLoading(true);
      }
      const seq = isSingle ? seqRef.current : (seqRef.current += 1);
      const signal = isSingle ? undefined : abortRef.current?.signal;
      setErrorMsg(null);
      try {
        const res = await backend.fetchVoxPulseFleet(buildTargets(list), signal);
        if (!isSingle && seq !== seqRef.current) return;
        if (isSingle && res.items[0]) {
          const updated = res.items[0];
          setItems((prev) => {
            const idx = prev.findIndex((x) => x.hostId === updated.hostId);
            if (idx === -1) return [updated, ...prev];
            const next = [...prev];
            next[idx] = updated;
            return next;
          });
        } else {
          setItems(res.items);
        }
        setCollectedAt(res.collectedAt);
      } catch (err) {
        if ((err as { code?: string; name?: string } | null)?.code === "TRANSFER_CANCELLED") return;
        if ((err as { name?: string } | null)?.name === "AbortError") return;
        setErrorMsg(err instanceof Error ? err.message : String(err));
      } finally {
        if (isSingle) setRefreshingHostId(null);
        else if (seq === seqRef.current) setLoading(false);
      }
    },
    [authNeeded, buildTargets, gatewayOnline, targetHosts]
  );

  useEffect(() => {
    void pollFleet();
    return () => {
      abortRef.current?.abort();
    };
  }, [pollFleet]);

  useEffect(() => {
    const sec = Number.parseInt(refreshSec, 10);
    if (!Number.isFinite(sec) || sec <= 0 || !gatewayOnline || authNeeded || targetHosts.length === 0) {
      return;
    }
    const timer = window.setInterval(() => {
      if (document.visibilityState === "hidden") return;
      void pollFleet();
    }, sec * 1000);
    return () => window.clearInterval(timer);
  }, [authNeeded, gatewayOnline, pollFleet, refreshSec, targetHosts.length]);

  const summary = useMemo(() => computeFleetSummary(items), [items]);
  const visibleItems = useMemo(() => {
    const filtered = alertsOnly ? items.filter(isFleetItemAlert) : items;
    return sortFleetItems(filtered, sortMode);
  }, [alertsOnly, items, sortMode]);
  const hostById = useMemo(() => new Map(sshHosts.map((h) => [h.id, h])), [sshHosts]);

  if (!gatewayOnline) {
    return (
      <div
        style={{
          flex: 1,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: 10,
          borderRadius: 16,
          border: "1px dashed var(--tvx-border)",
          background: "var(--tvx-surface-glass)",
          padding: 28,
          textAlign: "center",
        }}
      >
        <Activity size={24} color="var(--tvx-warning)" />
        <strong style={{ fontSize: 15 }}>Шлюз офлайн</strong>
        <span style={{ fontSize: 13, color: "var(--tvx-muted)", maxWidth: 420 }}>
          VoxPulse Fleet собирает метрики CPU, RAM, диска и Docker через активный шлюз Terminvox.
        </span>
      </div>
    );
  }

  if (authNeeded) {
    return (
      <div
        style={{
          flex: 1,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: 12,
          borderRadius: 16,
          border: "1px dashed var(--tvx-border)",
          background: "var(--tvx-surface-glass)",
          padding: 28,
          textAlign: "center",
        }}
      >
        <strong style={{ fontSize: 15 }}>Требуется вход в VoxSync</strong>
        <span style={{ fontSize: 13, color: "var(--tvx-muted)", maxWidth: 420 }}>
          Войдите в аккаунт VoxSync, чтобы запрашивать телеметрию серверов через защищённый шлюз.
        </span>
        <Button size="sm" variant="filled" onClick={onOpenSettings}>
          Войти в VoxSync
        </Button>
      </div>
    );
  }

  return (
    <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 12, minHeight: 0, overflowY: "auto" }}>
      {/* Controls bar */}
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 8,
          flexWrap: "wrap",
          padding: "10px 12px",
          borderRadius: 14,
          border: "1px solid var(--tvx-border)",
          background: "var(--tvx-surface)",
        }}
      >
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
          <Button
            size="sm"
            variant={scopeMode === "sessions" ? "filled" : "glass"}
            onClick={() => setScopeMode("sessions")}
          >
            {`Активные сессии (${connectedSessionByHostId.size})`}
          </Button>
          <Button
            size="sm"
            variant={scopeMode === "filtered" ? "filled" : "glass"}
            onClick={() => setScopeMode("filtered")}
          >
            {`Все видимые (${Math.min(sshHosts.length, MAX_FLEET_UI_TARGETS)})`}
          </Button>
          <Button
            size="sm"
            variant={alertsOnly ? "filled" : "glass"}
            icon={<AlertTriangle size={12} strokeWidth={1.8} />}
            onClick={() => setAlertsOnly((v) => !v)}
          >
            {`Тревоги (${summary.alerts})`}
          </Button>
        </div>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
          <Select
            aria-label="Сортировка Fleet"
            size="sm"
            value={sortMode}
            onValueChange={(v) => setSortMode(v as FleetSortMode)}
            items={[
              { value: "load", label: "По нагрузке" },
              { value: "cpu", label: "По CPU" },
              { value: "ram", label: "По RAM" },
              { value: "disk", label: "По диску" },
              { value: "name", label: "По имени" },
            ]}
          />
          <Select
            aria-label="Автообновление Fleet"
            size="sm"
            value={refreshSec}
            onValueChange={setRefreshSec}
            items={[
              { value: "off", label: "Авто: выкл" },
              { value: "15", label: "Каждые 15с" },
              { value: "30", label: "Каждые 30с" },
              { value: "60", label: "Каждую 1м" },
            ]}
          />
          <Button
            size="sm"
            variant="filled"
            loading={loading}
            icon={<RefreshCw size={12} strokeWidth={1.8} />}
            disabled={targetHosts.length === 0}
            onClick={() => void pollFleet()}
          >
            Обновить
          </Button>
        </div>
      </div>

      {/* KPI summary */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: isMobile ? "repeat(2, minmax(0, 1fr))" : "repeat(6, minmax(0, 1fr))",
          gap: 8,
        }}
      >
        {[
          { label: "Онлайн", value: `${summary.online} / ${summary.total}`, color: "var(--tvx-emerald)" },
          { label: "Средний CPU", value: `${summary.avgCpu}%`, color: severityColor(summary.avgCpu) },
          { label: "Средний RAM", value: `${summary.avgRamPct}%`, color: severityColor(summary.avgRamPct) },
          { label: "Пик диска", value: `${summary.maxDiskPct}%`, color: severityColor(summary.maxDiskPct) },
          { label: "Контейнеры", value: String(summary.totalContainers), color: "var(--tvx-accent)" },
          {
            label: "Тревоги",
            value: String(summary.alerts),
            color: summary.alerts > 0 ? "var(--tvx-danger)" : "var(--tvx-emerald)",
          },
        ].map((kpi) => (
          <div
            key={kpi.label}
            style={{
              padding: "10px 12px",
              borderRadius: 12,
              border: "1px solid var(--tvx-border)",
              background: "var(--tvx-surface)",
              minWidth: 0,
            }}
          >
            <div style={{ fontSize: 11, color: "var(--tvx-muted)" }}>{kpi.label}</div>
            <div style={{ fontFamily: "var(--tvx-mono)", fontSize: 16, fontWeight: 700, color: kpi.color, marginTop: 2 }}>
              {kpi.value}
            </div>
          </div>
        ))}
      </div>

      {collectedAt && (
        <div style={{ fontSize: 11.5, color: "var(--tvx-muted)", fontFamily: "var(--tvx-mono)" }}>
          {`Последний сбор: ${formatCollectedTime(collectedAt)}${
            scopeMode === "filtered" && sshHosts.length > MAX_FLEET_UI_TARGETS
              ? ` · показано первых ${MAX_FLEET_UI_TARGETS} из ${sshHosts.length}`
              : ""
          }`}
        </div>
      )}

      {errorMsg && (
        <div role="alert" style={{ fontSize: 12.5, color: "var(--tvx-danger)" }}>
          {errorMsg}
        </div>
      )}

      {targetHosts.length === 0 ? (
        <div
          style={{
            padding: 28,
            borderRadius: 14,
            border: "1px dashed var(--tvx-border)",
            background: "var(--tvx-surface-glass)",
            textAlign: "center",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: 10,
          }}
        >
          <span style={{ fontSize: 13.5, color: "var(--tvx-muted)" }}>
            {scopeMode === "sessions"
              ? "Нет активных SSH-сессий. Откройте терминал или переключитесь на «Все видимые»."
              : "По текущему фильтру SSH-серверов не найдено."}
          </span>
          {scopeMode === "sessions" && sshHosts.length > 0 && (
            <Button size="sm" variant="filled" onClick={() => setScopeMode("filtered")}>
              {`Опросить все видимые (${Math.min(sshHosts.length, MAX_FLEET_UI_TARGETS)})`}
            </Button>
          )}
        </div>
      ) : visibleItems.length === 0 && !loading ? (
        <div style={{ padding: 24, textAlign: "center", fontSize: 13, color: "var(--tvx-muted)" }}>
          {alertsOnly ? "Критических тревог по серверам не обнаружено." : "Нажмите «Обновить» для сбора телеметрии."}
        </div>
      ) : (
        <div
          style={{
            display: "grid",
            gridTemplateColumns: isMobile ? "1fr" : "repeat(auto-fill, minmax(min(100%, 310px), 1fr))",
            gap: 12,
          }}
        >
          {visibleItems.map((item) => {
            const host = hostById.get(item.hostId);
            const m = item.metrics;
            const ramPct = getRamPercent(item);
            const isAlert = isFleetItemAlert(item);
            return (
              <div
                key={item.hostId}
                style={{
                  padding: 14,
                  borderRadius: 14,
                  border: isAlert ? "1px solid var(--tvx-danger)" : "1px solid var(--tvx-border)",
                  background: "var(--tvx-surface)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 10,
                  minWidth: 0,
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                      <strong style={{ fontSize: 14, overflowWrap: "anywhere" }}>{item.label}</strong>
                      {host && (
                        <span
                          style={{
                            fontSize: 10,
                            fontWeight: 700,
                            padding: "1px 6px",
                            borderRadius: 5,
                            background: host.environment === "prod" ? "var(--tvx-danger-soft)" : "var(--tvx-subtle)",
                            color: host.environment === "prod" ? "var(--tvx-danger)" : "var(--tvx-muted)",
                          }}
                        >
                          {host.environment.toUpperCase()}
                        </span>
                      )}
                    </div>
                    <div style={{ fontSize: 11, fontFamily: "var(--tvx-mono)", color: "var(--tvx-muted)", marginTop: 2 }}>
                      {`${item.source === "session" ? "Сессия" : "Зонд"} · ${item.rttMs} мс`}
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: 4, flexShrink: 0 }}>
                    {host && (
                      <>
                        <Button
                          size="sm"
                          aria-label={`Открыть терминал ${item.label}`}
                          title="Терминал"
                          icon={<Terminal size={12} strokeWidth={1.7} />}
                          onClick={() => void onOpenHost(host)}
                        />
                        <Button
                          size="sm"
                          aria-label={`Открыть SFTP ${item.label}`}
                          title="SFTP"
                          icon={<FolderSync size={12} strokeWidth={1.7} />}
                          onClick={() => void onOpenSftp(host.id)}
                        />
                        <Button
                          size="sm"
                          loading={refreshingHostId === item.hostId}
                          aria-label={`Обновить телеметрию ${item.label}`}
                          title="Обновить хост"
                          icon={<RefreshCw size={12} strokeWidth={1.7} />}
                          onClick={() => void pollFleet([host])}
                        />
                      </>
                    )}
                  </div>
                </div>

                {!item.ok || !m ? (
                  <div style={{ fontSize: 12, color: "var(--tvx-danger)", overflowWrap: "anywhere" }}>
                    {item.error || "Нет данных телеметрии"}
                  </div>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    <div>
                      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11.5, marginBottom: 3 }}>
                        <span style={{ color: "var(--tvx-text-secondary)" }}>
                          {`CPU${m.loadAvg ? ` · load ${m.loadAvg}` : ""}`}
                        </span>
                        <span style={{ fontFamily: "var(--tvx-mono)", color: severityColor(m.cpuPercent) }}>
                          {`${m.cpuPercent.toFixed(1)}%`}
                        </span>
                      </div>
                      <Progress aria-label={`CPU ${item.label}`} value={m.cpuPercent} max={100} />
                    </div>
                    <div>
                      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11.5, marginBottom: 3 }}>
                        <span style={{ color: "var(--tvx-text-secondary)" }}>RAM</span>
                        <span style={{ fontFamily: "var(--tvx-mono)", color: severityColor(ramPct) }}>
                          {`${m.memUsedMb} / ${m.memTotalMb} МБ (${ramPct}%)`}
                        </span>
                      </div>
                      <Progress aria-label={`RAM ${item.label}`} value={ramPct} max={100} />
                    </div>
                    <div>
                      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11.5, marginBottom: 3 }}>
                        <span style={{ color: "var(--tvx-text-secondary)" }}>{`Диск (${m.diskMount})`}</span>
                        <span style={{ fontFamily: "var(--tvx-mono)", color: severityColor(m.diskUsedPercent) }}>
                          {`${m.diskUsedPercent}%`}
                        </span>
                      </div>
                      <Progress aria-label={`Диск ${item.label}`} value={m.diskUsedPercent} max={100} />
                    </div>
                    <div style={{ fontSize: 11.5, color: "var(--tvx-muted)", overflowWrap: "anywhere" }}>
                      {`Uptime: ${m.uptimeText}`}
                    </div>
                    {m.containers.length > 0 && (
                      <div style={{ borderTop: "1px solid var(--tvx-border-soft)", paddingTop: 6, display: "flex", flexDirection: "column", gap: 3 }}>
                        <div style={{ fontSize: 11, color: "var(--tvx-muted)", fontWeight: 600 }}>
                          {`Docker (${m.containers.length})`}
                        </div>
                        {m.containers.slice(0, 4).map((c) => (
                          <div
                            key={c.name}
                            style={{
                              display: "flex",
                              justifyContent: "space-between",
                              gap: 8,
                              fontSize: 11,
                              fontFamily: "var(--tvx-mono)",
                            }}
                          >
                            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                              {c.name}
                            </span>
                            <span style={{ color: "var(--tvx-emerald)", flexShrink: 0 }}>{c.status}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
