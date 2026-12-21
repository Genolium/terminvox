export interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  pre: string;
}

const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/;

export function parseSemver(raw: string): ParsedSemver | null {
  if (typeof raw !== "string") return null;
  const m = SEMVER_RE.exec(raw.trim());
  if (!m) return null;
  const major = Number.parseInt(m[1], 10);
  const minor = Number.parseInt(m[2], 10);
  const patch = Number.parseInt(m[3], 10);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null;
  }
  return { major, minor, patch, pre: m[4] ?? "" };
}

function comparePre(aPre: string, bPre: string): number {
  if (aPre === bPre) return 0;
  if (!aPre) return 1;
  if (!bPre) return -1;
  const aParts = aPre.split(".");
  const bParts = bPre.split(".");
  const len = Math.max(aParts.length, bParts.length);
  for (let i = 0; i < len; i += 1) {
    const ap = aParts[i];
    const bp = bParts[i];
    if (ap === undefined) return -1;
    if (bp === undefined) return 1;
    const aNum = /^\d+$/.test(ap) ? Number.parseInt(ap, 10) : null;
    const bNum = /^\d+$/.test(bp) ? Number.parseInt(bp, 10) : null;
    if (aNum !== null && bNum !== null) {
      if (aNum !== bNum) return aNum < bNum ? -1 : 1;
    } else if (aNum !== null) {
      return -1;
    } else if (bNum !== null) {
      return 1;
    } else if (ap !== bp) {
      return ap < bp ? -1 : 1;
    }
  }
  return 0;
}

export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;
  if (pa.major !== pb.major) return pa.major < pb.major ? -1 : 1;
  if (pa.minor !== pb.minor) return pa.minor < pb.minor ? -1 : 1;
  if (pa.patch !== pb.patch) return pa.patch < pb.patch ? -1 : 1;
  return comparePre(pa.pre, pb.pre);
}

export function isNewerVersion(current: string, candidate: string): boolean {
  return compareSemver(candidate, current) > 0;
}

export function pickPlatformReleaseAsset<T extends { name: string }>(assets: T[], platform: string): T | null {
  const norm = (platform || "").toLowerCase();
  const findExt = (exts: string[]): T | null => {
    for (const ext of exts) {
      const lowerExt = ext.toLowerCase();
      const found = assets.find((a) => a.name.toLowerCase().endsWith(lowerExt));
      if (found) return found;
    }
    return null;
  };
  if (norm === "darwin" || norm === "macos" || norm.includes("mac")) {
    return findExt([".dmg"]);
  }
  if (norm === "win32" || norm === "windows" || norm.startsWith("win")) {
    return findExt([".msi", ".exe"]);
  }
  if (norm === "linux") {
    return findExt([".appimage", ".deb"]);
  }
  if (norm === "android") {
    return findExt([".apk"]);
  }
  return null;
}
