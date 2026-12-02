import type { HostConfig } from "../models/vault.js";

export interface SnippetParam {
  name: string;
  defaultValue: string;
}

const HOST_BUILTINS = new Set(["host.ip", "host.address", "host.label", "host.user", "host.port"]);

function createParamRegex(): RegExp {
  return /\{\{\s*([a-zA-Z0-9_.-]+)(?:=([^}]*))?\s*\}\}/g;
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
    const def = (match[2] ?? "").trim();
    if (!seen.has(name)) {
      seen.set(name, def);
    }
  }

  return Array.from(seen.entries()).map(([name, defaultValue]) => ({
    name,
    defaultValue,
  }));
}

/**
 * Substitutes {{var}} parameters and {{host.*}} context variables into a runnable command.
 */
export function renderSnippet(
  script: string,
  values: Record<string, string>,
  host?: Partial<HostConfig> & { effectiveUsername?: string }
): string {
  return script.replace(createParamRegex(), (_full, name: string, rawDef?: string) => {
    if (name === "host.ip" || name === "host.address") return host?.address ?? "";
    if (name === "host.label") return host?.label ?? "";
    if (name === "host.user") return host?.effectiveUsername ?? host?.username ?? "";
    if (name === "host.port") return String(host?.port ?? 22);
    if (Object.prototype.hasOwnProperty.call(values, name)) {
      return values[name];
    }
    return (rawDef ?? "").trim();
  });
}
