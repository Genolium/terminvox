import type { SftpEntry } from "@terminvox/transport";

export const SFTP_BOOKMARKS_KEY = "terminvox_sftp_bookmarks_v1";
export const MAX_BOOKMARKS_PER_SOURCE = 12;
export const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|svg)$/i;
export const OCTAL_MODE_RE = /^[0-7]{3,4}$/;
export const SFTP_DRAG_MIME = "application/x-terminvox-sftp";

const sftpNameCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export function loadSftpBookmarks(): Record<string, string[]> {
  try {
    const raw = localStorage.getItem(SFTP_BOOKMARKS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (Array.isArray(v)) {
        out[k] = v.filter((x): x is string => typeof x === "string" && x.length > 0).slice(0, MAX_BOOKMARKS_PER_SOURCE);
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function saveSftpBookmarks(map: Record<string, string[]>): void {
  try {
    localStorage.setItem(SFTP_BOOKMARKS_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors
  }
}

export type SftpKindFilter = "all" | "dirs" | "files" | "links";

export function sortAndFilterSftpEntries(
  entries: SftpEntry[],
  showHidden: boolean,
  filterTermRaw: string,
  sortBy: "name" | "size" | "mode",
  sortDir: "asc" | "desc",
  kindFilter: SftpKindFilter = "all"
): SftpEntry[] {
  const filterTerm = filterTermRaw.trim().toLowerCase();
  return entries
    .filter((e) => {
      if (!showHidden && e.name.startsWith(".")) return false;
      if (filterTerm && !e.name.toLowerCase().includes(filterTerm)) return false;
      if (kindFilter === "dirs" && !e.isDirectory) return false;
      if (kindFilter === "files" && (e.isDirectory || e.isSymlink)) return false;
      if (kindFilter === "links" && !e.isSymlink) return false;
      return true;
    })
    .sort((a, b) => {
      if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
      let cmp = 0;
      if (sortBy === "size") cmp = a.size - b.size;
      else if (sortBy === "mode") cmp = a.modeOctal.localeCompare(b.modeOctal);
      else cmp = sftpNameCollator.compare(a.name, b.name);
      return sortDir === "asc" ? cmp : -cmp;
    });
}

export function sanitizeFileName(raw: string): string {
  const leaf = raw.replace(/^.*[/\\]/, "").replace(/[\x00-\x1f\x7f]/g, "").trim();
  if (!leaf || leaf === "." || leaf === "..") {
    throw new Error(`Недопустимое имя файла или папки: "${raw}"`);
  }
  return leaf;
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 Б";
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} КБ`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} ГБ`;
}

export function parseBreadcrumbSegments(pathVal: string): Array<{ label: string; path: string }> {
  if (!pathVal || pathVal === ".") return [{ label: "~", path: "." }];
  if (pathVal.includes("\\") || /^[A-Za-z]:/.test(pathVal)) {
    const clean = pathVal.replace(/[\\]+$/, "");
    const parts = clean.split("\\").filter(Boolean);
    if (parts.length === 0) return [{ label: "C:\\", path: "C:\\" }];
    return parts.map((part, idx) => {
      const slice = parts.slice(0, idx + 1);
      const joined = idx === 0 && /^[A-Za-z]:$/.test(part) ? `${part}\\` : slice.join("\\");
      return { label: idx === 0 ? joined : part, path: joined };
    });
  }
  const parts = pathVal.split("/").filter(Boolean);
  const segs: Array<{ label: string; path: string }> = [{ label: "/", path: "/" }];
  let acc = "";
  for (const part of parts) {
    acc += `/${part}`;
    segs.push({ label: part, path: acc });
  }
  return segs;
}

export function normalizeOctalThreeDigits(mode: string): string | null {
  const trimmed = mode.trim();
  if (!OCTAL_MODE_RE.test(trimmed)) return null;
  return trimmed.slice(-3);
}

export function toggleOctalBit(mode: string, groupIdx: 0 | 1 | 2, bitMask: 4 | 2 | 1): string {
  const three = normalizeOctalThreeDigits(mode) ?? "644";
  const prefix = mode.trim().length === 4 ? mode.trim()[0] : "0";
  const digits = three.split("").map((ch) => Number.parseInt(ch, 10));
  digits[groupIdx] ^= bitMask;
  return `${prefix}${digits.join("")}`;
}

export function getParentDirPath(pathVal: string): string {
  if (!pathVal) return "";
  if (pathVal.includes("\\") || /^[A-Za-z]:/.test(pathVal)) {
    const clean = pathVal.replace(/[\\]+$/, "");
    const parts = clean.split("\\").filter(Boolean);
    if (parts.length <= 1) {
      return parts[0] && /^[A-Za-z]:$/.test(parts[0]) ? `${parts[0]}\\` : "C:\\";
    }
    parts.pop();
    return parts.length === 1 && /^[A-Za-z]:$/.test(parts[0]) ? `${parts[0]}\\` : parts.join("\\");
  }
  const parts = pathVal.split("/").filter(Boolean);
  parts.pop();
  return "/" + parts.join("/");
}

export function summarizeSftpEntries(
  entries: readonly SftpEntry[],
  selectedPaths?: ReadonlySet<string>
): {
  dirs: number;
  files: number;
  totalBytes: number;
  selectedCount: number;
  selectedBytes: number;
} {
  let dirs = 0;
  let files = 0;
  let totalBytes = 0;
  let selectedCount = 0;
  let selectedBytes = 0;
  for (const e of entries) {
    if (e.isDirectory) {
      dirs += 1;
    } else {
      files += 1;
      if (Number.isFinite(e.size) && e.size > 0) totalBytes += e.size;
    }
    if (selectedPaths?.has(e.path)) {
      selectedCount += 1;
      if (!e.isDirectory && Number.isFinite(e.size) && e.size > 0) selectedBytes += e.size;
    }
  }
  return { dirs, files, totalBytes, selectedCount, selectedBytes };
}
