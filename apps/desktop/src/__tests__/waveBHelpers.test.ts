import { describe, expect, it } from "vitest";
import type { VoxPulseFleetItem } from "@terminvox/transport";
import {
  computeFleetSummary,
  getRamPercent,
  getResourceSeverity,
  isFleetItemAlert,
  sortFleetItems,
} from "../components/hosts/voxPulseFleetUtils";
import { isTransferCancelledError } from "../components/sftp/sftpTransferRunner";

function makeItem(overrides: Partial<VoxPulseFleetItem> & { hostId: string; label: string }): VoxPulseFleetItem {
  return {
    source: "session",
    ok: true,
    rttMs: 12,
    metrics: {
      cpuPercent: 20,
      memUsedMb: 512,
      memTotalMb: 2048,
      diskUsedPercent: 40,
      diskMount: "/",
      uptimeText: "up 2 days",
      containers: [],
      collectedAt: 1000,
    },
    ...overrides,
  };
}

describe("Wave B helpers", () => {
  it("classifies resource severity thresholds cleanly", () => {
    expect(getResourceSeverity(0)).toBe("ok");
    expect(getResourceSeverity(69.9)).toBe("ok");
    expect(getResourceSeverity(70)).toBe("warn");
    expect(getResourceSeverity(84.9)).toBe("warn");
    expect(getResourceSeverity(85)).toBe("critical");
    expect(getResourceSeverity(Number.NaN)).toBe("ok");
  });

  it("computes RAM percentage, alerts, and fleet summary accurately", () => {
    const okNode = makeItem({
      hostId: "a",
      label: "alpha",
      metrics: {
        cpuPercent: 25,
        memUsedMb: 512,
        memTotalMb: 2048,
        diskUsedPercent: 50,
        diskMount: "/",
        uptimeText: "up 1d",
        containers: [{ name: "web", status: "Up", image: "nginx" }],
        collectedAt: 1,
      },
    });
    const hotNode = makeItem({
      hostId: "b",
      label: "beta",
      metrics: {
        cpuPercent: 91,
        memUsedMb: 900,
        memTotalMb: 1000,
        diskUsedPercent: 72,
        diskMount: "/",
        uptimeText: "up 5d",
        containers: [
          { name: "db", status: "Up", image: "pg" },
          { name: "cache", status: "Up", image: "redis" },
        ],
        collectedAt: 1,
      },
    });
    const downNode = makeItem({
      hostId: "c",
      label: "gamma",
      ok: false,
      metrics: undefined,
      error: "Connection refused",
    });

    expect(getRamPercent(okNode)).toBe(25);
    expect(getRamPercent(downNode)).toBe(0);
    expect(isFleetItemAlert(okNode)).toBe(false);
    expect(isFleetItemAlert(hotNode)).toBe(true);
    expect(isFleetItemAlert(downNode)).toBe(true);

    const summary = computeFleetSummary([okNode, hotNode, downNode]);
    expect(summary).toEqual({
      total: 3,
      online: 2,
      failed: 1,
      alerts: 2,
      avgCpu: 58,
      avgRamPct: 58,
      maxDiskPct: 72,
      totalContainers: 3,
    });
  });

  it("sorts fleet items by load, cpu, ram, disk, and name", () => {
    const a = makeItem({ hostId: "a", label: "zeta" });
    const b = makeItem({
      hostId: "b",
      label: "alpha",
      metrics: {
        cpuPercent: 80,
        memUsedMb: 256,
        memTotalMb: 1024,
        diskUsedPercent: 92,
        diskMount: "/",
        uptimeText: "up 1d",
        containers: [],
        collectedAt: 1,
      },
    });
    const c = makeItem({ hostId: "c", label: "mid", ok: false, metrics: undefined, error: "err" });

    expect(sortFleetItems([a, b, c], "load").map((i) => i.hostId)).toEqual(["c", "b", "a"]);
    expect(sortFleetItems([a, b, c], "cpu").map((i) => i.hostId)).toEqual(["b", "a", "c"]);
    expect(sortFleetItems([a, b, c], "disk").map((i) => i.hostId)).toEqual(["b", "a", "c"]);
    expect(sortFleetItems([a, b, c], "name").map((i) => i.hostId)).toEqual(["b", "c", "a"]);
  });

  it("detects cancelled transfer errors by code or AbortError name", () => {
    const byCode = Object.assign(new Error("cancelled"), { code: "TRANSFER_CANCELLED" });
    const byName = Object.assign(new Error("aborted"), { name: "AbortError" });
    expect(isTransferCancelledError(byCode)).toBe(true);
    expect(isTransferCancelledError(byName)).toBe(true);
    expect(isTransferCancelledError(new Error("other"))).toBe(false);
    expect(isTransferCancelledError(null)).toBe(false);
  });
});
