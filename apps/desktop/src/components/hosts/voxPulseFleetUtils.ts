import type { VoxPulseFleetItem } from "@terminvox/transport";

export type ResourceSeverity = "ok" | "warn" | "critical";
export type FleetSortMode = "load" | "cpu" | "ram" | "disk" | "name";

export function getResourceSeverity(pct: number): ResourceSeverity {
  if (!Number.isFinite(pct) || pct < 70) return "ok";
  if (pct >= 85) return "critical";
  return "warn";
}

export function getRamPercent(item: VoxPulseFleetItem): number {
  const m = item.metrics;
  if (!m || m.memTotalMb <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((m.memUsedMb / m.memTotalMb) * 100)));
}

export function isFleetItemAlert(item: VoxPulseFleetItem): boolean {
  if (!item.ok || !item.metrics) return true;
  return (
    item.metrics.cpuPercent >= 85 ||
    getRamPercent(item) >= 85 ||
    item.metrics.diskUsedPercent >= 85
  );
}

export interface FleetSummary {
  total: number;
  online: number;
  failed: number;
  alerts: number;
  avgCpu: number;
  avgRamPct: number;
  maxDiskPct: number;
  totalContainers: number;
}

export function computeFleetSummary(items: VoxPulseFleetItem[]): FleetSummary {
  let online = 0;
  let failed = 0;
  let alerts = 0;
  let cpuSum = 0;
  let ramSum = 0;
  let maxDiskPct = 0;
  let totalContainers = 0;

  for (const item of items) {
    if (!item.ok || !item.metrics) {
      failed += 1;
      alerts += 1;
      continue;
    }
    online += 1;
    const ramPct = getRamPercent(item);
    cpuSum += item.metrics.cpuPercent;
    ramSum += ramPct;
    if (item.metrics.diskUsedPercent > maxDiskPct) {
      maxDiskPct = item.metrics.diskUsedPercent;
    }
    totalContainers += item.metrics.containers.length;
    if (isFleetItemAlert(item)) {
      alerts += 1;
    }
  }

  return {
    total: items.length,
    online,
    failed,
    alerts,
    avgCpu: online > 0 ? Math.round((cpuSum / online) * 10) / 10 : 0,
    avgRamPct: online > 0 ? Math.round(ramSum / online) : 0,
    maxDiskPct,
    totalContainers,
  };
}

function getPeakScore(item: VoxPulseFleetItem): number {
  if (!item.ok || !item.metrics) return 1000;
  return Math.max(item.metrics.cpuPercent, getRamPercent(item), item.metrics.diskUsedPercent);
}

export function sortFleetItems(items: VoxPulseFleetItem[], mode: FleetSortMode): VoxPulseFleetItem[] {
  const copy = [...items];
  copy.sort((a, b) => {
    if (mode === "name") {
      return a.label.localeCompare(b.label);
    }
    if (mode === "cpu") {
      const av = a.ok && a.metrics ? a.metrics.cpuPercent : -1;
      const bv = b.ok && b.metrics ? b.metrics.cpuPercent : -1;
      return bv - av || a.label.localeCompare(b.label);
    }
    if (mode === "ram") {
      const av = a.ok && a.metrics ? getRamPercent(a) : -1;
      const bv = b.ok && b.metrics ? getRamPercent(b) : -1;
      return bv - av || a.label.localeCompare(b.label);
    }
    if (mode === "disk") {
      const av = a.ok && a.metrics ? a.metrics.diskUsedPercent : -1;
      const bv = b.ok && b.metrics ? b.metrics.diskUsedPercent : -1;
      return bv - av || a.label.localeCompare(b.label);
    }
    return getPeakScore(b) - getPeakScore(a) || a.label.localeCompare(b.label);
  });
  return copy;
}
