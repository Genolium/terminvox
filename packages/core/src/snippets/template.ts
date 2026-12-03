import type { HostConfig } from "../models/vault.js";

export interface SnippetParam {
  name: string;
  defaultValue: string;
}

const HOST_BUILTINS = new Set(["host.ip", "host.address", "host.label", "host.user", "host.port"]);

function createParamRegex(): RegExp {
  return /\{\{\s*([a-zA-Z0-9_.-]+)(?:\|(sh))?(?:\s*=\s*([^}]*))?\s*\}\}/g;
}

function sanitizeControl(raw: string): string {
  return raw.replace(/[\r\n\0]/g, "");
}

function posixShellQuote(raw: string): string {
  return `'${raw.replace(/'/g, `'\\''`)}'`;
}

/**
 * Extracts user-fillable {{var=default}} parameters from a snippet script (stateless per call).
 */
export function extractSnippetParams(script: string): SnippetParam[] {
  const seen = new Map<string, string>();
  const re = createParamRegex();
  let match: RegExpExecArray | null;

  while ((match = re.exec(script)) !== null) {
    const name = match[1];
    if (HOST_BUILTINS.has(name)) continue;
    const def = (match[3] ?? "").trim();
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
 * Substitutes {{var}} parameters (with optional |sh shell escaping) and {{host.*}} context variables.
 */
export function renderSnippet(
  script: string,
  values: Record<string, string | undefined>,
  host?: Partial<HostConfig> & { effectiveUsername?: string }
): string {
  return script.replace(createParamRegex(), (_full, name: string, filter?: string, rawDef?: string) => {
    let val: string;
    if (name === "host.ip" || name === "host.address") val = sanitizeControl(host?.address ?? "");
    else if (name === "host.label") val = sanitizeControl(host?.label ?? "");
    else if (name === "host.user") val = sanitizeControl(host?.effectiveUsername ?? host?.username ?? "");
    else if (name === "host.port") val = String(host?.port ?? 22);
    else if (Object.prototype.hasOwnProperty.call(values, name) && typeof values[name] === "string") {
      val = sanitizeControl(values[name] as string);
    } else {
      val = sanitizeControl((rawDef ?? "").trim());
    }
    return filter === "sh" ? posixShellQuote(val) : val;
  });
}
