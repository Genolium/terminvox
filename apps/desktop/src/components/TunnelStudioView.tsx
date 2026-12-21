import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Button, Input, Select, Switch } from "glisse";
import { resolveEffectiveHostConfig, type TunnelDirection } from "@terminvox/core";
import { useIsMobile } from "../hooks/useIsMobile";
import { useTerminvoxStore } from "../store/useTerminvoxStore";
import { copyTextSafe } from "../utils/clipboard";
import { buildTunnelCliCommand } from "../utils/sshCommand";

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
  const snapGroups = useTerminvoxStore((s) => s.snapshot.groups);
  const snapIdentities = useTerminvoxStore((s) => s.snapshot.identities);
  const snapKeys = useTerminvoxStore((s) => s.snapshot.keys);
  const defaultThemeId = useTerminvoxStore((s) => s.snapshot.defaultThemeId);
  const snapTunnels = useTerminvoxStore((s) => s.snapshot.tunnels);
  const defaultVaultId = useTerminvoxStore((s) => s.snapshot.vaults[0]?.id ?? "vault_personal");
  const section = useTerminvoxStore((s) => s.section);
  const activeTunnels = useTerminvoxStore((s) => s.activeTunnels);
  const refreshTunnels = useTerminvoxStore((s) => s.refreshTunnels);
  const addTunnelRule = useTerminvoxStore((s) => s.addTunnelRule);
  const updateTunnelRule = useTerminvoxStore((s) => s.updateTunnelRule);
  const deleteTunnelRule = useTerminvoxStore((s) => s.deleteTunnelRule);
  const startTunnel = useTerminvoxStore((s) => s.startTunnel);
  const stopTunnel = useTerminvoxStore((s) => s.stopTunnel);
  const restartTunnel = useTerminvoxStore((s) => s.restartTunnel);
  const startAutoStartTunnels = useTerminvoxStore((s) => s.startAutoStartTunnels);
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
  const groupsMap = useMemo(() => new Map(snapGroups.filter((g) => !g.deleted).map((g) => [g.id, g])), [snapGroups]);
  const idsMap = useMemo(() => new Map(snapIdentities.filter((i) => !i.deleted).map((i) => [i.id, i])), [snapIdentities]);
  const keysMap = useMemo(() => new Map(snapKeys.filter((k) => !k.deleted).map((k) => [k.id, k])), [snapKeys]);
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
  const [bindAddress, setBindAddress] = useState("127.0.0.1");
  const [localPort, setLocalPort] = useState("");
  const [targetHost, setTargetHost] = useState("127.0.0.1");
  const [targetPort, setTargetPort] = useState("");
  const [autoStart, setAutoStart] = useState(false);
  const [busyRuleIds, setBusyRuleIds] = useState<Set<string>>(() => new Set());
  const [copiedRuleId, setCopiedRuleId] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [startingAuto, setStartingAuto] = useState(false);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const tunnelSummary = useMemo(() => {
    let activeCount = 0;
    let totalConns = 0;
    let totalBytes = 0;
    for (const t of activeTunnels) {
      if (t.status === "active") activeCount += 1;
      totalConns += t.activeConnections;
      totalBytes += t.bytesRx + t.bytesTx;
    }
    return { activeCount, totalConns, totalBytes };
  }, [activeTunnels]);

  const stoppedAutoStartRules = useMemo(
    () => rules.filter((r) => r.autoStart && !activeByRuleId.has(r.id) && hostsById.has(r.hostId)),
    [rules, activeByRuleId, hostsById]
  );

  const setRuleBusy = (ruleId: string, busy: boolean) => {
    setBusyRuleIds((prev) => {
      const next = new Set(prev);
      if (busy) next.add(ruleId);
      else next.delete(ruleId);
      return next;
    });
  };

  const bindsOverlap = (a: string, b: string): boolean => {
    const na = a.trim().toLowerCase() || "127.0.0.1";
    const nb = b.trim().toLowerCase() || "127.0.0.1";
    return na === nb || na === "0.0.0.0" || nb === "0.0.0.0" || na === "::" || nb === "::";
  };

  const formatRoute = (rule: (typeof rules)[number], hostLabel: string): string => {
    if (rule.direction === "remote") {
      return `${hostLabel}:${rule.localPort} ──▶ ${rule.targetHost}:${rule.targetPort} (Remote -R)`;
    }
    if (rule.direction === "dynamic") {
      return `${rule.bindAddress}:${rule.localPort} ──▶ ${hostLabel} (SOCKS5)`;
    }
    return `${rule.bindAddress}:${rule.localPort} ──▶ ${hostLabel} ──▶ ${rule.targetHost}:${rule.targetPort}`;
  };

  const scheduleCopiedClear = (marker: string) => {
    setCopiedRuleId(marker);
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => {
      copyTimerRef.current = null;
      setCopiedRuleId((c) => (c === marker ? null : c));
    }, 1600);
  };

  const copyCliForRule = async (rule: (typeof rules)[number]) => {
    const host = hostsById.get(rule.hostId);
    if (!host) return;
    const eff = resolveEffectiveHostConfig(host, groupsMap, idsMap, keysMap, defaultThemeId);
    const cmd = buildTunnelCliCommand(rule, host, eff.username);
    if (await copyTextSafe(cmd)) {
      scheduleCopiedClear(`cli:${rule.id}`);
    }
  };

  const copyLocalEndpointForRule = async (rule: (typeof rules)[number]) => {
    const hostPart = rule.bindAddress === "0.0.0.0" ? "127.0.0.1" : rule.bindAddress.includes(":") ? `[${rule.bindAddress}]` : rule.bindAddress;
    const val = `http://${hostPart}:${rule.localPort}`;
    if (await copyTextSafe(val)) {
      scheduleCopiedClear(`url:${rule.id}`);
    }
  };

  const handleCreate = async () => {
    if (creating) return;
    const resolvedHostId = hostId || hosts[0]?.id || "";
    const vaultId = defaultVaultId;
    const lpStr = localPort.trim();
    const tpStr = targetPort.trim();
    const parsedLocal = /^\d+$/.test(lpStr) ? Number.parseInt(lpStr, 10) : NaN;
    const parsedTarget = direction === "dynamic" ? 0 : /^\d+$/.test(tpStr) ? Number.parseInt(tpStr, 10) : NaN;
    if (!vaultId || !label.trim() || !resolvedHostId) {
      setErrorMsg("Укажите название и SSH-хост.");
      return;
    }
    if (!Number.isInteger(parsedLocal) || parsedLocal < 1 || parsedLocal > 65535) {
      setErrorMsg(
        direction === "remote"
          ? "Удалённый порт должен быть числом от 1 до 65535."
          : "Локальный порт должен быть числом от 1 до 65535."
      );
      return;
    }
    if (direction !== "dynamic" && (!Number.isInteger(parsedTarget) || parsedTarget < 1 || parsedTarget > 65535)) {
      setErrorMsg(
        direction === "remote"
          ? "Локальный порт цели должен быть числом от 1 до 65535."
          : "Целевой порт должен быть числом от 1 до 65535."
      );
      return;
    }
    if (direction !== "remote") {
      const conflict = rules.find(
        (r) =>
          r.direction !== "remote" &&
          r.localPort === parsedLocal &&
          bindsOverlap(r.bindAddress, bindAddress)
      );
      if (conflict) {
        setErrorMsg(`Конфликт портов: ${bindAddress}:${parsedLocal} уже занят правилом «${conflict.label}».`);
        return;
      }
    }
    setErrorMsg(null);
    setCreating(true);
    try {
      await addTunnelRule({
        vaultId,
        label: label.trim(),
        hostId: resolvedHostId,
        direction,
        bindAddress,
        localPort: parsedLocal,
        targetHost: targetHost.trim() || "127.0.0.1",
        targetPort: parsedTarget,
        autoStart,
      });
      setLabel("");
      setLocalPort("");
      setTargetPort("");
      setAutoStart(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setCreating(false);
    }
  };

  const handleToggleTunnel = async (rule: (typeof rules)[number], shouldStart: boolean) => {
    if (busyRuleIds.has(rule.id)) return;
    setRuleBusy(rule.id, true);
    setErrorMsg(null);
    try {
      if (shouldStart) await startTunnel(rule);
      else await stopTunnel(rule.id);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setRuleBusy(rule.id, false);
    }
  };

  const handleRestartTunnel = async (rule: (typeof rules)[number]) => {
    if (busyRuleIds.has(rule.id)) return;
    setRuleBusy(rule.id, true);
    setErrorMsg(null);
    try {
      await restartTunnel(rule);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setRuleBusy(rule.id, false);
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

  const onBuilderKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" && !creating) {
      e.preventDefault();
      void handleCreate();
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
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
        <div>
          <h2 style={{ fontSize: 17, fontWeight: 600 }}>VoxTunnel · Проброс портов (-L / -R / -D SOCKS5)</h2>
          <p style={{ fontSize: 13, color: "var(--tvx-muted)" }}>
            Туннели работают в фоне через шифрованный SSH-канал без необходимости держать открытым окно терминала.
          </p>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          {activeTunnels.length > 0 && (
            <span
              role="status"
              style={{
                fontFamily: "var(--tvx-mono)",
                fontSize: 12,
                padding: "5px 10px",
                borderRadius: 999,
                border: "1px solid var(--tvx-border)",
                background: "var(--tvx-surface)",
                color: "var(--tvx-emerald)",
              }}
            >
              Активно: {tunnelSummary.activeCount} · {tunnelSummary.totalConns} conn · {formatTrafficBytes(tunnelSummary.totalBytes)}
            </span>
          )}
          {stoppedAutoStartRules.length > 0 && (
            <Button
              size="sm"
              variant="filled"
              loading={startingAuto}
              disabled={startingAuto}
              onClick={async () => {
                setStartingAuto(true);
                setErrorMsg(null);
                try {
                  const res = await startAutoStartTunnels();
                  if (res.started === 0 && res.failed === 0) {
                    const settled = await Promise.allSettled(stoppedAutoStartRules.map((r) => startTunnel(r)));
                    const fails = settled.filter((x) => x.status === "rejected").length;
                    if (fails > 0) setErrorMsg(`Не удалось запустить автозапуск для ${fails} правил(а).`);
                  } else if (res.failed > 0) {
                    setErrorMsg(`Запущено: ${res.started}, ошибок: ${res.failed}.`);
                  }
                } catch (err) {
                  setErrorMsg(err instanceof Error ? err.message : String(err));
                } finally {
                  setStartingAuto(false);
                }
              }}
            >
              Запустить автозапуск ({stoppedAutoStartRules.length})
            </Button>
          )}
        </div>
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
          <Input id="tun-lbl" size="sm" value={label} onValueChange={setLabel} onKeyDown={onBuilderKeyDown} placeholder="Postgres Primary" />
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
          <label htmlFor="tun-lp" style={{ fontSize: 11.5, color: "var(--tvx-muted)" }}>
            {direction === "remote" ? "Удал. порт" : "Лок. порт"}
          </label>
          <Input id="tun-lp" size="sm" value={localPort} onValueChange={setLocalPort} onKeyDown={onBuilderKeyDown} placeholder={direction === "remote" ? "8080" : "15432"} />
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <label htmlFor="tun-th" style={{ fontSize: 11.5, color: "var(--tvx-muted)" }}>
            {direction === "remote" ? "Лок. хост" : "Цель"}
          </label>
          <Input id="tun-th" size="sm" value={targetHost} onValueChange={setTargetHost} onKeyDown={onBuilderKeyDown} disabled={direction === "dynamic"} />
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <label htmlFor="tun-tp" style={{ fontSize: 11.5, color: "var(--tvx-muted)" }}>
            {direction === "remote" ? "Лок. порт" : "Цел. порт"}
          </label>
          <Input id="tun-tp" size="sm" value={targetPort} onValueChange={setTargetPort} onKeyDown={onBuilderKeyDown} disabled={direction === "dynamic"} placeholder="5432" />
        </div>
        <div className="tvx-span-full" style={{ gridColumn: "1 / -1", display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap", paddingTop: 4 }}>
          <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
            <label htmlFor="tun-bind" style={{ fontSize: 11.5, color: "var(--tvx-muted)", whiteSpace: "nowrap" }}>
              Bind-адрес
            </label>
            <Select
              id="tun-bind"
              aria-label="Bind-адрес туннеля"
              size="sm"
              value={bindAddress}
              onValueChange={setBindAddress}
              items={[
                { value: "127.0.0.1", label: "127.0.0.1 (localhost)" },
                { value: "0.0.0.0", label: "0.0.0.0 (LAN)" },
                { value: "::1", label: "::1 (IPv6 local)" },
              ]}
            />
          </div>
          <div style={{ display: "inline-flex", alignItems: "center", gap: 8, whiteSpace: "nowrap" }}>
            <span style={{ fontSize: 11.5, color: "var(--tvx-muted)" }}>Автозапуск</span>
            <Switch aria-label="Автозапуск туннеля" checked={autoStart} onCheckedChange={setAutoStart} />
          </div>
          <Button
            size="sm"
            variant="filled"
            loading={creating}
            disabled={creating}
            style={{ marginLeft: isMobile ? undefined : "auto" }}
            onClick={() => void handleCreate()}
          >
            Создать
          </Button>
        </div>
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
            const isBusy = busyRuleIds.has(rule.id);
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
                  {formatRoute(rule, hostLabel)}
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
                  <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                    <Button size="sm" onClick={() => void copyCliForRule(rule)} title="Скопировать ssh-команду">
                      {copiedRuleId === `cli:${rule.id}` ? "Скопир." : "ssh"}
                    </Button>
                    {live?.status === "active" && rule.direction === "local" && (
                      <Button size="sm" onClick={() => void copyLocalEndpointForRule(rule)} title="Скопировать локальный URL">
                        {copiedRuleId === `url:${rule.id}` ? "Скопир." : "URL"}
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant={rule.autoStart ? "filled" : "glass"}
                      onClick={() => void updateTunnelRule(rule.id, { autoStart: !rule.autoStart })}
                    >
                      Auto
                    </Button>
                    {live?.status === "error" && (
                      <Button size="sm" disabled={isBusy} loading={isBusy} onClick={() => void handleRestartTunnel(rule)}>
                        Перезапустить
                      </Button>
                    )}
                    <Switch
                      aria-label={`Переключить ${rule.label}`}
                      disabled={isBusy}
                      checked={live?.status === "active"}
                      onCheckedChange={(checked) => void handleToggleTunnel(rule, checked)}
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
          className="tvx-table-wrap"
          style={{
            border: "1px solid var(--tvx-border)",
            borderRadius: 14,
            background: "var(--tvx-surface)",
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
                const isBusy = busyRuleIds.has(rule.id);
                const hostLabel = hostsById.get(rule.hostId)?.label || rule.hostId;
                return (
                  <tr key={rule.id} style={{ borderBottom: "1px solid var(--tvx-border-soft)" }}>
                    <td style={{ padding: "12px 16px", fontWeight: 600 }}>
                      <span>{rule.label}</span>
                      {rule.autoStart && (
                        <span style={{ marginLeft: 8, fontSize: 10.5, fontWeight: 500, color: "var(--tvx-accent)" }}>
                          auto
                        </span>
                      )}
                    </td>
                    <td style={{ padding: "12px 16px", fontFamily: "var(--tvx-mono)", color: "var(--tvx-accent)" }}>
                      {rule.direction === "local" ? "-L Local" : rule.direction === "remote" ? "-R Remote" : "-D SOCKS5"}
                    </td>
                    <td style={{ padding: "12px 16px", fontFamily: "var(--tvx-mono)", fontSize: 12.5 }}>
                      {formatRoute(rule, hostLabel)}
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
                      <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                        <Button size="sm" onClick={() => void copyCliForRule(rule)} title="Скопировать эквивалентную ssh-команду">
                          {copiedRuleId === `cli:${rule.id}` ? "Скопир." : "ssh"}
                        </Button>
                        {live?.status === "active" && rule.direction === "local" && (
                          <Button size="sm" onClick={() => void copyLocalEndpointForRule(rule)} title="Скопировать локальный URL">
                            {copiedRuleId === `url:${rule.id}` ? "Скопир." : "URL"}
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant={rule.autoStart ? "filled" : "glass"}
                          title="Автозапуск туннеля"
                          onClick={() => void updateTunnelRule(rule.id, { autoStart: !rule.autoStart })}
                        >
                          Auto
                        </Button>
                        {live?.status === "error" && (
                          <Button size="sm" disabled={isBusy} loading={isBusy} onClick={() => void handleRestartTunnel(rule)}>
                            Перезапустить
                          </Button>
                        )}
                        <Switch
                          aria-label={`Переключить ${rule.label}`}
                          disabled={isBusy}
                          checked={live?.status === "active"}
                          onCheckedChange={(checked) => void handleToggleTunnel(rule, checked)}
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
