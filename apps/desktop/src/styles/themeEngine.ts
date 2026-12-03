import type { TerminalTheme } from "@terminvox/core";

function parseHex(hex: string): [number, number, number] {
  const clean = hex.replace("#", "").trim();
  if (clean.length === 3) {
    return [
      Number.parseInt(clean[0] + clean[0], 16) || 0,
      Number.parseInt(clean[1] + clean[1], 16) || 0,
      Number.parseInt(clean[2] + clean[2], 16) || 0,
    ];
  }
  const full = clean.padEnd(6, "0").slice(0, 6);
  return [
    Number.parseInt(full.slice(0, 2), 16) || 0,
    Number.parseInt(full.slice(2, 4), 16) || 0,
    Number.parseInt(full.slice(4, 6), 16) || 0,
  ];
}

function toHex(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
  return `#${clamp(r)}${clamp(g)}${clamp(b)}`;
}

function mixHex(hexA: string, hexB: string, weightB: number): string {
  const [r1, g1, b1] = parseHex(hexA);
  const [r2, g2, b2] = parseHex(hexB);
  const w = Math.max(0, Math.min(1, weightB));
  return toHex(r1 + (r2 - r1) * w, g1 + (g2 - g1) * w, b1 + (b2 - b1) * w);
}

function rgba(hex: string, alpha: number): string {
  const [r, g, b] = parseHex(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function relativeLuminance(hex: string): number {
  const channels = parseHex(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrastRatio(hexA: string, hexB: string): number {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

function colorChroma(hex: string): number {
  const [r, g, b] = parseHex(hex);
  return Math.max(r, g, b) - Math.min(r, g, b);
}

function ensureReadableColor(candidate: string, bg: string, fg: string, minRatio = 3.5): string {
  if (contrastRatio(candidate, bg) >= minRatio) return candidate;
  for (let step = 0.25; step <= 0.9; step += 0.2) {
    const adjusted = mixHex(candidate, fg, step);
    if (contrastRatio(adjusted, bg) >= minRatio) return adjusted;
  }
  return fg;
}

/**
 * Applies any built-in or imported TerminalTheme across the entire Terminvox UI shell
 * (surfaces, typography, borders, Glisse accents, dark/light data-theme, and scrollbars).
 */
export function applyAppTheme(theme: TerminalTheme): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const isDark = theme.isDark;
  const bg = theme.background;
  const fg = ensureReadableColor(theme.foreground, bg, isDark ? "#F4F4F5" : "#111827", 4.5);

  const surface = mixHex(bg, fg, isDark ? 0.055 : 0.045);
  const elevated = mixHex(bg, fg, isDark ? 0.095 : 0.085);
  const secondaryText = mixHex(fg, bg, 0.18);
  const mutedText = mixHex(fg, bg, isDark ? 0.36 : 0.40);

  const rawAccent =
    theme.id !== "terminvox-aether" && colorChroma(theme.cursor) >= 48
      ? theme.cursor
      : theme.brightCyan || theme.cyan || theme.blue;
  const accent = ensureReadableColor(rawAccent, bg, isDark ? "#38BDF8" : "#0284C7", 3.6);
  const onAccent = contrastRatio("#FFFFFF", accent) >= 4.5 ? "#FFFFFF" : "#111318";
  const emerald = ensureReadableColor(theme.brightGreen || theme.green, bg, isDark ? "#34D399" : "#059669", 3.4);
  const danger = ensureReadableColor(theme.brightRed || theme.red, bg, isDark ? "#FCA5A5" : "#DC2626", 3.5);
  const warning = ensureReadableColor(theme.brightYellow || theme.yellow, bg, isDark ? "#FBBF24" : "#B45309", 3.4);

  root.dataset.theme = isDark ? "dark" : "light";
  root.style.colorScheme = isDark ? "dark" : "light";

  root.style.setProperty("--tvx-bg", bg);
  root.style.setProperty("--tvx-surface", surface);
  root.style.setProperty("--tvx-surface-glass", rgba(surface, isDark ? 0.68 : 0.72));
  root.style.setProperty("--tvx-elevated", elevated);
  root.style.setProperty("--tvx-subtle", rgba(fg, isDark ? 0.06 : 0.05));
  root.style.setProperty("--tvx-border", rgba(fg, isDark ? 0.15 : 0.14));
  root.style.setProperty("--tvx-border-soft", rgba(fg, isDark ? 0.07 : 0.08));
  root.style.setProperty("--tvx-text", fg);
  root.style.setProperty("--tvx-text-secondary", secondaryText);
  root.style.setProperty("--tvx-muted", mutedText);
  root.style.setProperty("--tvx-accent", accent);
  root.style.setProperty("--tvx-on-accent", onAccent);
  root.style.setProperty("--tvx-accent-soft", rgba(accent, isDark ? 0.16 : 0.14));
  root.style.setProperty("--tvx-accent-border", rgba(accent, isDark ? 0.45 : 0.40));
  root.style.setProperty("--tvx-emerald", emerald);
  root.style.setProperty("--tvx-danger", danger);
  root.style.setProperty("--tvx-danger-soft", rgba(danger, isDark ? 0.15 : 0.12));
  root.style.setProperty("--tvx-warning", warning);
  root.style.setProperty("--tvx-toolbar-bg", rgba(bg, isDark ? 0.84 : 0.88));
  root.style.setProperty("--tvx-overlay", rgba(isDark ? "#050608" : "#0F172A", isDark ? 0.58 : 0.28));
  root.style.setProperty("--tvx-scrollbar", rgba(fg, isDark ? 0.20 : 0.24));
  root.style.setProperty("--lg-fill", accent);
}
