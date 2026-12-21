import { useMemo, useState } from "react";
import { Button, SearchField } from "glisse";
import { formatLocalDateStamp, useTerminvoxStore } from "../../store/useTerminvoxStore";
import { downloadTextFile } from "../../utils/downloadBlob";
import { formatCsvWithBom } from "../../utils/textHelpers";

type AuditCategory = "all" | "auth" | "ssh" | "sftp" | "tunnel";

function formatAuditTimestamp(ts: number): string {
  if (!Number.isFinite(ts)) return "—";
  try {
    return new Intl.DateTimeFormat("ru-RU", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      timeZoneName: "shortOffset",
    }).format(new Date(ts));
  } catch {
    return new Date(ts).toLocaleString("ru-RU");
  }
}

export function SettingsAuditPanel() {
  const auditLogs = useTerminvoxStore((s) => s.auditLogs);
  const refreshAuditLogs = useTerminvoxStore((s) => s.refreshAuditLogs);

  const [auditQuery, setAuditQuery] = useState("");
  const [auditCategory, setAuditCategory] = useState<AuditCategory>("all");
  const [refreshing, setRefreshing] = useState(false);

  const filteredAudit = useMemo(() => {
    const q = auditQuery.trim().toLowerCase();
    return auditLogs.filter((log) => {
      const act = log.action.toLowerCase();
      if (auditCategory === "auth" && !act.startsWith("auth")) return false;
      if (auditCategory === "ssh" && !act.startsWith("ssh") && !act.startsWith("multiexec") && !act.startsWith("key")) return false;
      if (auditCategory === "sftp" && !act.startsWith("sftp")) return false;
      if (auditCategory === "tunnel" && !act.startsWith("tunnel")) return false;
      if (!q) return true;
      return (
        act.includes(q) ||
        log.target.toLowerCase().includes(q) ||
        log.actorEmail.toLowerCase().includes(q)
      );
    });
  }, [auditLogs, auditCategory, auditQuery]);

  const handleRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await refreshAuditLogs();
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <div style={{ borderTop: "1px solid var(--tvx-border)", paddingTop: 10, display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <span style={{ fontSize: 13, fontWeight: 600 }}>
          Журнал аудита подключений ({filteredAudit.length} / {auditLogs.length})
        </span>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          <Button
            size="sm"
            disabled={filteredAudit.length === 0}
            onClick={() => {
              const csv = formatCsvWithBom(
                ["Timestamp", "Actor", "Action", "Target"],
                filteredAudit.map((l) => [formatAuditTimestamp(l.timestamp), l.actorEmail, l.action, l.target])
              );
              downloadTextFile(`terminvox-audit-${formatLocalDateStamp()}.csv`, csv, "text/csv;charset=utf-8");
            }}
          >
            Экспорт .csv
          </Button>
          <Button
            size="sm"
            disabled={filteredAudit.length === 0}
            onClick={() =>
              downloadTextFile(
                `terminvox-audit-${formatLocalDateStamp()}.json`,
                JSON.stringify(filteredAudit, null, 2),
                "application/json"
              )
            }
          >
            Экспорт .json
          </Button>
          <Button size="sm" loading={refreshing} disabled={refreshing} onClick={() => void handleRefresh()}>
            Обновить
          </Button>
        </div>
      </div>

      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
        <div style={{ flex: "1 1 180px", minWidth: 0 }}>
          <SearchField
            aria-label="Поиск по журналу аудита"
            size="sm"
            value={auditQuery}
            onValueChange={setAuditQuery}
            placeholder="Действие, цель или email..."
          />
        </div>
        {(
          [
            { id: "all", label: "Все" },
            { id: "auth", label: "Auth" },
            { id: "ssh", label: "SSH" },
            { id: "sftp", label: "SFTP" },
            { id: "tunnel", label: "Туннели" },
          ] as const
        ).map((cat) => (
          <Button
            key={cat.id}
            size="sm"
            variant={auditCategory === cat.id ? "filled" : "glass"}
            onClick={() => setAuditCategory(cat.id)}
          >
            {cat.label}
          </Button>
        ))}
      </div>

      <div
        style={{
          maxHeight: 240,
          overflowY: "auto",
          border: "1px solid var(--tvx-border-soft)",
          borderRadius: 10,
          padding: "4px 10px",
          background: "var(--tvx-surface)",
        }}
      >
        {filteredAudit.length === 0 ? (
          <div style={{ fontSize: 12, color: "var(--tvx-muted)", padding: "8px 0" }}>Нет записей по фильтру.</div>
        ) : (
          filteredAudit.map((log) => (
            <div
              key={log.id}
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 8,
                flexWrap: "wrap",
                fontSize: 12,
                padding: "5px 0",
                borderBottom: "1px solid var(--tvx-border-soft)",
                color: "var(--tvx-text-secondary)",
              }}
            >
              <div style={{ minWidth: 0 }}>
                <span style={{ fontWeight: 600 }}>{log.action}</span>
                {" · "}
                <span style={{ fontFamily: "var(--tvx-mono)", color: "var(--tvx-accent)" }}>{log.target}</span>
                <span style={{ color: "var(--tvx-muted)", marginLeft: 6 }}>({log.actorEmail})</span>
              </div>
              <span style={{ fontFamily: "var(--tvx-mono)", fontSize: 11, color: "var(--tvx-muted)" }}>
                {formatAuditTimestamp(log.timestamp)}
              </span>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
