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

export function contrastRatio(hexA: string, hexB: string): number {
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
  const target =
    contrastRatio(fg, bg) >= minRatio
      ? fg
      : contrastRatio("#000000", bg) >= contrastRatio("#FFFFFF", bg)
        ? "#000000"
        : "#FFFFFF";
  for (let step = 0.15; step <= 0.99; step += 0.15) {
    const adjusted = mixHex(candidate, target, step);
    if (contrastRatio(adjusted, bg) >= minRatio) return adjusted;
  }
  return target;
}

export interface ComputedThemeTokens {
  isDark: boolean;
  bg: string;
  fg: string;
  surface: string;
  elevated: string;
  secondaryText: string;
  mutedText: string;
  accent: string;
  onAccent: string;
  onDanger: string;
  destructiveFill: string;
  emerald: string;
  danger: string;
  warning: string;
}

function ensureReadableAgainstAll(
  candidate: string,
  bgs: string[],
  fallback: string,
  minRatio = 4.5
): string {
  if (bgs.every((b) => contrastRatio(candidate, b) >= minRatio)) return candidate;
  let current = candidate;
  for (const b of bgs) {
    current = ensureReadableColor(current, b, fallback, minRatio);
  }
  if (bgs.every((b) => contrastRatio(current, b) >= minRatio)) return current;
  for (const target of ["#FFFFFF", "#000000", fallback]) {
    if (bgs.every((b) => contrastRatio(target, b) >= minRatio)) return target;
  }
  return fallback;
}

/**
 * Computes WCAG-hardened UI CSS tokens from any built-in or imported TerminalTheme.
 */
export function computeThemeTokens(theme: TerminalTheme): ComputedThemeTokens {
  const isDark = theme.isDark;
  const bg = theme.background;
  const fgFallback = isDark ? "#F4F4F5" : "#111827";
  let fg = ensureReadableColor(theme.foreground, bg, fgFallback, 4.5);

  const isMidLuminanceDark = isDark && relativeLuminance(bg) > 0.08;
  const isMidLuminanceLight = !isDark && relativeLuminance(bg) < 0.35;
  const surface = isMidLuminanceDark
    ? mixHex(bg, "#000000", 0.16)
    : isMidLuminanceLight
      ? mixHex(bg, "#FFFFFF", 0.22)
      : mixHex(bg, fg, isDark ? 0.055 : 0.045);
  const elevated = isMidLuminanceDark
    ? mixHex(bg, "#000000", 0.24)
    : isMidLuminanceLight
      ? mixHex(bg, "#FFFFFF", 0.32)
      : mixHex(bg, fg, isDark ? 0.095 : 0.085);

  // Ensure foreground remains >= 4.5:1 against bg, surface, and elevated
  fg = ensureReadableAgainstAll(fg, [bg, surface, elevated], fgFallback, 4.5);

  const secondaryCandidate = mixHex(fg, bg, 0.16);
  let secondaryText = ensureReadableColor(secondaryCandidate, surface, fg, 5.5);
  secondaryText = ensureReadableColor(secondaryText, bg, fg, 4.5);

  const mutedCandidate = mixHex(fg, bg, isDark ? 0.32 : 0.36);
  let mutedText = ensureReadableColor(mutedCandidate, surface, fg, 4.5);
  mutedText = ensureReadableAgainstAll(mutedText, [surface, bg], fg, 4.5);

  const accentFallback = isDark ? "#38BDF8" : "#0369A1";
  const rawAccent =
    theme.id !== "terminvox-aether" && colorChroma(theme.cursor) >= 48
      ? theme.cursor
      : theme.brightCyan || theme.cyan || theme.blue;
  let accent = ensureReadableAgainstAll(rawAccent, [surface, bg], accentFallback, 4.5);
  let onAccent =
    contrastRatio("#FFFFFF", accent) >= contrastRatio("#111318", accent) ? "#FFFFFF" : "#111318";
  if (contrastRatio(onAccent, accent) < 4.5) {
    const nudgeTarget = onAccent === "#FFFFFF" ? "#000000" : "#FFFFFF";
    let resolved = false;
    for (let step = 0.05; step <= 0.95; step += 0.05) {
      const adj = mixHex(accent, nudgeTarget, step);
      if (
        contrastRatio(onAccent, adj) >= 4.5 &&
        contrastRatio(adj, surface) >= 4.5 &&
        contrastRatio(adj, bg) >= 4.5
      ) {
        accent = adj;
        resolved = true;
        break;
      }
    }
    if (!resolved) {
      accent = ensureReadableAgainstAll(accentFallback, [surface, bg], fgFallback, 4.5);
      onAccent =
        contrastRatio("#FFFFFF", accent) >= contrastRatio("#111318", accent) ? "#FFFFFF" : "#111318";
    }
  }

  const emerald = ensureReadableAgainstAll(
    theme.brightGreen || theme.green,
    [surface, bg],
    isDark ? "#34D399" : "#047857",
    4.5
  );
  const danger = ensureReadableAgainstAll(
    theme.brightRed || theme.red,
    [surface, bg],
    isDark ? "#FCA5A5" : "#B91C1C",
    4.5
  );
  const warning = ensureReadableAgainstAll(
    theme.brightYellow || theme.yellow,
    [surface, bg],
    isDark ? "#FBBF24" : "#92400E",
    4.5
  );
  const onDanger = "#FFFFFF";
  const destructiveFill = "#DC2626";

  return {
    isDark,
    bg,
    fg,
    surface,
    elevated,
    secondaryText,
    mutedText,
    accent,
    onAccent,
    onDanger,
    destructiveFill,
    emerald,
    danger,
    warning,
  };
}

/**
 * Applies any built-in or imported TerminalTheme across the entire Terminvox UI shell
 * (surfaces, typography, borders, Glisse accents, dark/light data-theme, and scrollbars).
 */
export function applyAppTheme(theme: TerminalTheme): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const tokens = computeThemeTokens(theme);
  const {
    isDark,
    bg,
    fg,
    surface,
    elevated,
    secondaryText,
    mutedText,
    accent,
    onAccent,
    onDanger,
    destructiveFill,
    emerald,
    danger,
    warning,
  } = tokens;

  root.dataset.theme = isDark ? "dark" : "light";
  root.style.colorScheme = isDark ? "dark" : "light";

  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    metaTheme.setAttribute("content", bg);
  }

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
  root.style.setProperty("--tvx-on-danger", onDanger);
  root.style.setProperty("--lg-destructive", destructiveFill);
  root.style.setProperty("--tvx-danger-soft", rgba(danger, isDark ? 0.15 : 0.12));
  root.style.setProperty("--tvx-warning", warning);
  root.style.setProperty("--tvx-toolbar-bg", rgba(bg, isDark ? 0.84 : 0.88));
  root.style.setProperty("--tvx-overlay", rgba(isDark ? "#050608" : "#0F172A", isDark ? 0.58 : 0.28));
  root.style.setProperty("--tvx-scrollbar", rgba(fg, isDark ? 0.20 : 0.24));
  root.style.setProperty("--lg-fill", accent);
}
