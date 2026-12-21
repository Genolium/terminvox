import { describe, expect, it } from "vitest";
import type { SftpEntry } from "@terminvox/transport";
import { detectBinaryContent, detectLineEnding } from "../components/sftp/RemoteFileEditorModal";
import {
  formatFileSize,
  getParentDirPath,
  parseBreadcrumbSegments,
  sanitizeFileName,
  sortAndFilterSftpEntries,
  summarizeSftpEntries,
  toggleOctalBit,
} from "../components/sftp/sftpUtils";

function makeEntry(overrides: Partial<SftpEntry>): SftpEntry {
  return {
    name: "file.txt",
    path: "/tmp/file.txt",
    isDirectory: false,
    isSymlink: false,
    size: 100,
    mode: 0o100644,
    modeOctal: "0644",
    uid: 0,
    gid: 0,
    mtimeMs: 0,
    ...overrides,
  };
}

describe("RemoteFileEditorModal helpers", () => {
  it("detects binary vs text content accurately", () => {
    expect(detectBinaryContent("worker_processes auto;\nhttp {}\n")).toBe(false);
    expect(detectBinaryContent("hello\x00world")).toBe(true);
    expect(detectBinaryContent("\x01\x02\x03\x04\x05\x06abc")).toBe(true);
    expect(detectBinaryContent("")).toBe(false);
  });

  it("detects CRLF vs LF line endings", () => {
    expect(detectLineEnding("line1\r\nline2\r\n")).toBe("CRLF");
    expect(detectLineEnding("line1\nline2\n")).toBe("LF");
    expect(detectLineEnding("single-line")).toBe("LF");
  });
});

describe("sftpUtils helpers", () => {
  it("parses POSIX & Windows breadcrumbs and parent paths", () => {
    expect(parseBreadcrumbSegments("/etc/nginx/sites-available")).toEqual([
      { label: "/", path: "/" },
      { label: "etc", path: "/etc" },
      { label: "nginx", path: "/etc/nginx" },
      { label: "sites-available", path: "/etc/nginx/sites-available" },
    ]);
    expect(parseBreadcrumbSegments("C:\\Users\\ops\\keys")).toEqual([
      { label: "C:\\", path: "C:\\" },
      { label: "Users", path: "C:\\Users" },
      { label: "ops", path: "C:\\Users\\ops" },
      { label: "keys", path: "C:\\Users\\ops\\keys" },
    ]);
    expect(getParentDirPath("/etc/nginx/nginx.conf")).toBe("/etc/nginx");
    expect(getParentDirPath("C:\\Users\\ops")).toBe("C:\\Users");
    expect(getParentDirPath("C:\\Users")).toBe("C:\\");
  });

  it("handles chmod bits, filename sanitization, filtering, sorting, and summary stats", () => {
    expect(toggleOctalBit("0644", 0, 1)).toBe("0744");
    expect(toggleOctalBit("0755", 2, 1)).toBe("0754");
    expect(sanitizeFileName("../dir/app.conf\x00")).toBe("app.conf");
    expect(() => sanitizeFileName("..")).toThrow();
    expect(formatFileSize(2048)).toBe("2.0 КБ");

    const entries = [
      makeEntry({ name: ".env", path: "/srv/.env", size: 50 }),
      makeEntry({ name: "z.log", path: "/srv/z.log", size: 400 }),
      makeEntry({ name: "a.log", path: "/srv/a.log", size: 100 }),
      makeEntry({ name: "logs", path: "/srv/logs", isDirectory: true, size: 0 }),
    ];
    expect(sortAndFilterSftpEntries(entries, false, "", "name", "asc").map((e) => e.name)).toEqual([
      "logs",
      "a.log",
      "z.log",
    ]);
    expect(sortAndFilterSftpEntries(entries, true, "log", "size", "desc").map((e) => e.name)).toEqual([
      "logs",
      "z.log",
      "a.log",
    ]);
    expect(summarizeSftpEntries(entries, new Set(["/srv/z.log", "/srv/logs"]))).toEqual({
      dirs: 1,
      files: 3,
      totalBytes: 550,
      selectedCount: 2,
      selectedBytes: 400,
    });
  });

  it("filters SFTP entries by kind (all, dirs, files, links)", () => {
    const entries = [
      makeEntry({ name: "etc", path: "/etc", isDirectory: true, size: 0 }),
      makeEntry({ name: "app.conf", path: "/app.conf", size: 120 }),
      makeEntry({ name: "current", path: "/current", isSymlink: true, symlinkTarget: "/releases/v2", size: 12 }),
      makeEntry({ name: "dir-link", path: "/dir-link", isDirectory: true, isSymlink: true, symlinkTarget: "/opt", size: 0 }),
    ];

    expect(sortAndFilterSftpEntries(entries, true, "", "name", "asc", "all")).toHaveLength(4);
    expect(sortAndFilterSftpEntries(entries, true, "", "name", "asc", "dirs").map((e) => e.name)).toEqual([
      "dir-link",
      "etc",
    ]);
    expect(sortAndFilterSftpEntries(entries, true, "", "name", "asc", "files").map((e) => e.name)).toEqual([
      "app.conf",
    ]);
    expect(sortAndFilterSftpEntries(entries, true, "", "name", "asc", "links").map((e) => e.name)).toEqual([
      "dir-link",
      "current",
    ]);
  });
});
