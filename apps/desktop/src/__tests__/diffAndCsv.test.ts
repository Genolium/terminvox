import { describe, expect, it } from "vitest";
import { buildDiffSummary, csvSafeCell } from "../utils/textHelpers";

describe("LCS unified diff and CSV sanitization helpers", () => {
  it("detects identical content cleanly", () => {
    expect(buildDiffSummary("a\nb\nc", "a\nb\nc")).toBe("Изменений нет.");
  });

  it("handles top-line insertion cleanly without false diffs on shifted trailing lines", () => {
    const orig = ["line1", "line2", "line3", "line4", "line5"].join("\n");
    const updated = ["inserted", "line1", "line2", "line3", "line4", "line5"].join("\n");
    const diff = buildDiffSummary(orig, updated);
    const lines = diff.split("\n");
    expect(lines[0]).toBe("+ inserted");
    expect(lines.some((l) => l.startsWith("- "))).toBe(false);
    expect(lines).toContain("  line1");
  });

  it("shows modification with surrounding context and elides distant unchanged lines", () => {
    const orig = Array.from({ length: 10 }, (_, i) => `row-${i}`).join("\n");
    const next = Array.from({ length: 10 }, (_, i) => (i === 5 ? "row-5-edited" : `row-${i}`)).join("\n");
    const diff = buildDiffSummary(orig, next);
    expect(diff).toContain("- row-5");
    expect(diff).toContain("+ row-5-edited");
    expect(diff).toContain("  row-4");
    expect(diff).toContain("  row-6");
    expect(diff).toContain("...");
  });

  it("falls back gracefully above 800 lines per side", () => {
    const orig = Array.from({ length: 850 }, (_, i) => `l-${i}`).join("\n");
    const updated = Array.from({ length: 850 }, (_, i) => (i === 400 ? "l-400-mod" : `l-${i}`)).join("\n");
    const diff = buildDiffSummary(orig, updated);
    expect(diff).toContain("- l-400");
    expect(diff).toContain("+ l-400-mod");
  });

  it("guards CSV cells against formula injection and escapes quotes", () => {
    expect(csvSafeCell('=cmd|"calc"!A0')).toBe('"\'=cmd|""calc""!A0"');
    expect(csvSafeCell("+SUM(A1:A2)")).toBe('"\'+SUM(A1:A2)"');
    expect(csvSafeCell("-1+1")).toBe('"\'-1+1"');
    expect(csvSafeCell("@evil")).toBe('"\'@evil"');
    expect(csvSafeCell('plain "text"')).toBe('"plain ""text"""');
  });
});
