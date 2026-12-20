import type { Terminal } from "@xterm/xterm";
import type { ISearchOptions } from "@xterm/addon-search";
import type { TerminalTheme } from "@terminvox/core";

export const STARTER_COMMANDS = [
  "docker ps",
  "docker compose logs -f",
  "systemctl status ",
  "journalctl -xeu ",
  "ss -tulpn",
  "df -h",
  "git status",
  "kubectl get pods -A",
  "ls -la",
];

export interface CommandSuggestion {
  cmd: string;
  source: "history" | "snippet" | "starter";
  label?: string;
}

export interface SuggestionAnchor {
  placement: "below" | "above" | "toolbar";
  top?: number;
  bottom?: number;
  left?: number;
  right?: number;
  maxWidth: number;
  maxHeight: number;
}

export interface SearchMatchState {
  resultIndex: number;
  resultCount: number;
}

export interface AiSuggestionResult {
  command: string;
  explanation: string;
  risk: string;
}

export function mapThemeToXterm(theme: TerminalTheme) {
  return {
    background: theme.background,
    foreground: theme.foreground,
    cursor: theme.cursor,
    cursorAccent: theme.cursorAccent,
    selectionBackground: theme.selectionBackground,
    black: theme.black,
    red: theme.red,
    green: theme.green,
    yellow: theme.yellow,
    blue: theme.blue,
    magenta: theme.magenta,
    cyan: theme.cyan,
    white: theme.white,
    brightBlack: theme.brightBlack,
    brightRed: theme.brightRed,
    brightGreen: theme.brightGreen,
    brightYellow: theme.brightYellow,
    brightBlue: theme.brightBlue,
    brightMagenta: theme.brightMagenta,
    brightCyan: theme.brightCyan,
    brightWhite: theme.brightWhite,
  };
}

function toSixHex(color: string | undefined, fallback: string): string {
  if (!color) return fallback;
  const trimmed = color.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed;
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    const [, r, g, b] = trimmed;
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  return fallback;
}

export function getSearchDecorations(theme: TerminalTheme): ISearchOptions["decorations"] {
  return {
    matchBackground: toSixHex(theme.brightBlack, "#4B5563"),
    matchBorder: toSixHex(theme.brightYellow, "#FBBF24"),
    matchOverviewRuler: toSixHex(theme.yellow, "#EAB308"),
    activeMatchBackground: toSixHex(theme.yellow, "#F59E0B"),
    activeMatchBorder: toSixHex(theme.foreground, "#FFFFFF"),
    activeMatchColorOverviewRuler: toSixHex(theme.cyan, "#38BDF8"),
  };
}

export const DANGEROUS_MULTILINE_RE =
  /(?:\brm\s+(?:-[a-z]*[rf][a-z]*\b|--recursive\b|--force\b)|\bmkfs(?:\.[a-z0-9]+)?\b|\bdd\s+if=|\bsudo\s+rm\b|\b(?:shutdown|reboot|poweroff|halt|wipefs|shred)\b|\bchmod\s+-[a-z]*R\b|\b(?:curl|wget)\b[^\r\n|]*\|\s*(?:ba|z|da|a)?sh\b|>\s*\/dev\/(?:sd|nvme|vd|hd|xvd|mmcblk))/i;

export function isDangerousPaste(text: string): boolean {
  if (!text) return false;
  return /[\r\n]/.test(text) && DANGEROUS_MULTILINE_RE.test(text);
}

export function stripAnsi(raw: string): string {
  return raw
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "");
}

/**
 * Extracts the last `maxLines` non-empty lines from xterm buffer as safe context for VoxAI.
 */
export function extractTerminalTail(term: Terminal | null, maxLines = 35): string {
  if (!term) return "";
  const buf = term.buffer.active;
  const totalRows = buf.baseY + buf.cursorY + 1;
  const startRow = Math.max(0, totalRows - maxLines);
  const lines: string[] = [];
  for (let row = startRow; row < totalRows; row++) {
    const line = buf.getLine(row)?.translateToString(true);
    if (line !== undefined && line.length > 0) {
      lines.push(line);
    }
  }
  return lines.join("\n").slice(-3000);
}
