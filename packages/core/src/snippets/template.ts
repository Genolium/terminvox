import type { HostConfig } from "../models/vault.js";

export type SnippetFilter = "sh" | "ps" | "json" | "url";

export interface SnippetParam {
  name: string;
  defaultValue: string;
}

const HOST_BUILTINS = new Set([
  "host.ip",
  "host.address",
  "host.label",
  "host.user",
  "host.port",
  "host.env",
  "host.tags",
]);

const VALID_FILTERS = new Set<string>(["sh", "ps", "json", "url"]);

function createParamRegex(): RegExp {
  return /\{\{\s*([a-zA-Z0-9_.-]+)([^}]*)\}\}/g;
}

function parseParamTail(rawTail: string): { filter?: SnippetFilter; defaultValue: string } | null {
  const tail = rawTail.trim();
  if (!tail) return { defaultValue: "" };

  // Form 1: |filter or |filter=default
  if (tail.startsWith("|")) {
    const m = /^\|\s*(sh|ps|json|url)(?:\s*=\s*([\s\S]*))?$/.exec(tail);
    if (!m) return null;
    return { filter: m[1] as SnippetFilter, defaultValue: (m[2] ?? "").trim() };
  }

  // Form 2: =default or =default|filter
  if (tail.startsWith("=")) {
    const body = tail.slice(1);
    const pipeIdx = body.lastIndexOf("|");
    if (pipeIdx !== -1) {
      const candidateFilter = body.slice(pipeIdx + 1).trim();
      if (VALID_FILTERS.has(candidateFilter)) {
        return {
          filter: candidateFilter as SnippetFilter,
          defaultValue: body.slice(0, pipeIdx).trim(),
        };
      }
    }
    return { defaultValue: body.trim() };
  }

  return null;
}

function sanitizeControl(raw: string): string {
  return raw.replace(/[\x00-\x08\x0a-\x1f\x7f-\x9f\u2028\u2029]/g, "");
}

function applyFilter(val: string, filter?: SnippetFilter): string {
  if (filter === "sh") return `'${val.replace(/'/g, `'\\''`)}'`;
  if (filter === "ps") return `'${val.replace(/['\u2018\u2019\u201a\u201b]/g, (q) => q + q)}'`;
  if (filter === "json") return JSON.stringify(val);
  if (filter === "url") return encodeURIComponent(val);
  return val;
}

/**
 * Extracts user-fillable {{var=default}} parameters from a snippet script (stateless per call).
 * Supports both {{var|filter=default}} and {{var=default|filter}} forms.
 */
export function extractSnippetParams(script: string): SnippetParam[] {
  const seen = new Map<string, string>();
  const re = createParamRegex();
  let match: RegExpExecArray | null;

  while ((match = re.exec(script)) !== null) {
    const name = match[1];
    if (HOST_BUILTINS.has(name)) continue;
    const parsedTail = parseParamTail(match[2] ?? "");
    if (!parsedTail) continue;
    const def = parsedTail.defaultValue;
    const existing = seen.get(name);
    if (existing === undefined) {
      seen.set(name, def);
    } else if (existing === "" && def !== "") {
      seen.set(name, def);
    }
  }

  return Array.from(seen.entries()).map(([name, defaultValue]) => ({
    name,
    defaultValue,
  }));
}

/**
 * Substitutes {{var}} parameters (with optional |sh, |ps, |json, or |url escaping)
 * and {{host.*}} context variables.
 */
export function renderSnippet(
  script: string,
  values: Record<string, string | undefined>,
  host?: Partial<HostConfig> & { effectiveUsername?: string }
): string {
  return script.replace(createParamRegex(), (full, name: string, rawTail = "") => {
    const parsedTail = parseParamTail(rawTail);
    if (!parsedTail) return full;

    let val: string;
    if (name === "host.ip" || name === "host.address") val = sanitizeControl(host?.address ?? "");
    else if (name === "host.label") val = sanitizeControl(host?.label ?? "");
    else if (name === "host.user") val = sanitizeControl(host?.effectiveUsername ?? host?.username ?? "");
    else if (name === "host.port") val = String(host?.port ?? 22);
    else if (name === "host.env") val = sanitizeControl(host?.environment ?? "");
    else if (name === "host.tags") val = sanitizeControl((host?.tags ?? []).join(","));
    else if (Object.prototype.hasOwnProperty.call(values, name) && typeof values[name] === "string") {
      val = sanitizeControl(values[name] as string);
    } else {
      val = sanitizeControl(parsedTail.defaultValue);
    }
    return applyFilter(val, parsedTail.filter);
  });
}

/**
 * Substitutes only user-supplied {{var}} placeholders while preserving {{host.*}}
 * built-in tokens intact for per-host MultiExec expansion.
 */
export function renderSnippetPartial(
  script: string,
  values: Record<string, string | undefined>
): string {
  return script.replace(createParamRegex(), (full, name: string, rawTail = "") => {
    if (HOST_BUILTINS.has(name) || name.toLowerCase().startsWith("host.")) return full;
    const parsedTail = parseParamTail(rawTail);
    if (!parsedTail) return full;
    const val =
      Object.prototype.hasOwnProperty.call(values, name) && typeof values[name] === "string"
        ? sanitizeControl(values[name] as string)
        : sanitizeControl(parsedTail.defaultValue);
    return applyFilter(val, parsedTail.filter);
  });
}
