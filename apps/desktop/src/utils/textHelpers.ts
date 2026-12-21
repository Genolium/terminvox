import {
  parseSafeJson,
  randomUuid,
  resolveEffectiveHostConfig,
  type HostConfig,
  type HostGroup,
  type IdentityRecord,
  type SshKeyRecord,
} from "@terminvox/core";

export function csvSafeCell(val: unknown): string {
  const s = String(val ?? "");
  const safe = /^[\s\x00-\x1f]*[=+\-@]|^[\t\r\n]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function formatCsvWithBom(header: string[], rows: unknown[][]): string {
  return (
    "\uFEFF" +
    [header.map(csvSafeCell).join(","), ...rows.map((r) => r.map(csvSafeCell).join(","))].join("\r\n")
  );
}

/**
 * Exports host inventory metadata into a formula-safe UTF-8 BOM CSV.
 * Passwords, passphrases, and private keys are never included.
 */
export function exportHostsToCsv(
  hosts: readonly HostConfig[],
  groupsMap: ReadonlyMap<string, HostGroup>,
  idsMap: ReadonlyMap<string, IdentityRecord>,
  keysMap: ReadonlyMap<string, SshKeyRecord>,
  defaultThemeId: string
): string {
  const header = [
    "Название",
    "Адрес",
    "Порт",
    "Пользователь",
    "Протокол",
    "Среда",
    "Группа",
    "Теги",
    "Заметки",
  ];
  const rows = hosts.map((host) => {
    const eff = resolveEffectiveHostConfig(host, groupsMap, idsMap, keysMap, defaultThemeId);
    const groupName = host.groupId ? (groupsMap.get(host.groupId)?.name ?? "") : "";
    return [
      host.label,
      host.address,
      host.port,
      eff.username,
      host.protocol,
      host.environment,
      groupName,
      host.tags.join(", "),
      host.notes ?? "",
    ];
  });
  return formatCsvWithBom(header, rows);
}

export function escapeMarkdownFence(text: string): string {
  let maxRun = 0;
  for (const m of text.matchAll(/`+/g)) {
    if (m[0].length > maxRun) maxRun = m[0].length;
  }
  return "`".repeat(Math.max(3, maxRun + 1));
}

export function formatUptimeCompact(uptimeSec: number): string {
  if (!Number.isFinite(uptimeSec) || uptimeSec <= 0) return "0с";
  const total = Math.floor(uptimeSec);
  if (total < 60) return `${total}с`;
  const days = Math.floor(total / 86_400);
  const hours = Math.floor((total % 86_400) / 3_600);
  const minutes = Math.floor((total % 3_600) / 60);
  const seconds = total % 60;
  if (days >= 1) return `${days}д ${hours}ч`;
  if (hours >= 1) return `${hours}ч ${minutes}м`;
  return `${minutes}м ${seconds}с`;
}

const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const ENV_CTRL_RE = /[\x00-\x1f\x7f-\x9f\u2028\u2029]/;
const MAX_ENV_VARS = 128;
const MAX_ENV_VALUE_LEN = 2048;

export function formatEnvVarsText(envVars?: Record<string, string>): string {
  if (!envVars) return "";
  const keys = Object.keys(envVars).sort((a, b) => a.localeCompare(b));
  if (keys.length === 0) return "";
  return keys.map((k) => `${k}=${envVars[k]}`).join("\n");
}

export function parseEnvVarsText(raw: string): { envVars?: Record<string, string>; error?: string } {
  const out: Record<string, string> = {};
  let count = 0;
  for (const rawLine of raw.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = rawLine.indexOf("=");
    if (eqIdx <= 0) {
      return { error: `Некорректная строка окружения: «${trimmed.slice(0, 40)}» (ожидается KEY=VALUE).` };
    }
    const key = rawLine.slice(0, eqIdx).trim();
    const val = rawLine.slice(eqIdx + 1);
    if (!ENV_KEY_RE.test(key)) {
      return { error: `Недопустимое имя переменной окружения: «${key.slice(0, 40)}».` };
    }
    if (ENV_CTRL_RE.test(val)) {
      return { error: `Значение переменной «${key}» содержит недопустимые управляющие символы.` };
    }
    if (val.length > MAX_ENV_VALUE_LEN) {
      return { error: `Значение переменной «${key}» превышает лимит ${MAX_ENV_VALUE_LEN} символов.` };
    }
    if (!Object.prototype.hasOwnProperty.call(out, key)) {
      count += 1;
      if (count > MAX_ENV_VARS) {
        return { error: `Превышен лимит переменных окружения (${MAX_ENV_VARS}).` };
      }
    }
    out[key] = val;
  }
  return count > 0 ? { envVars: out } : { envVars: undefined };
}

function isValidInventoryAddress(addr: string): boolean {
  const trimmed = addr.trim();
  if (!trimmed || trimmed.length > 255) return false;
  if (trimmed.startsWith("-")) return false;
  if (/[\x00-\x1f\x7f-\x9f\u2028\u2029\s]/.test(trimmed)) return false;
  return true;
}

function pushCloudHost(
  out: HostConfig[],
  seen: Set<string>,
  vaultId: string,
  now: number,
  entry: {
    label: string;
    address: string;
    port?: number;
    username?: string;
    osHint?: string;
    environment?: HostConfig["environment"];
    tags: string[];
    notes: string;
  }
): void {
  const cleanAddr = entry.address.trim();
  if (!isValidInventoryAddress(cleanAddr)) return;
  const port =
    typeof entry.port === "number" && Number.isInteger(entry.port) && entry.port >= 1 && entry.port <= 65535
      ? entry.port
      : 22;
  const dedupeKey = `${cleanAddr.toLowerCase()}:${port}`;
  if (seen.has(dedupeKey)) return;
  seen.add(dedupeKey);
  out.push({
    id: `host_${randomUuid().slice(0, 8)}`,
    vaultId,
    groupId: null,
    label: (entry.label.trim() || cleanAddr).slice(0, 128),
    address: cleanAddr,
    port,
    protocol: "ssh",
    environment: entry.environment ?? "prod",
    osHint: entry.osHint?.trim() || undefined,
    tags: entry.tags.map((t) => t.trim()).filter(Boolean).slice(0, 20),
    notes: entry.notes.trim().slice(0, 1024),
    username: entry.username?.trim() || undefined,
    legacyKex: false,
    agentForwarding: false,
    keepAliveSec: 15,
    updatedAt: now,
    hlc: `${now}:0:desktop`,
  });
}

/**
 * Parses Tailscale status JSON, Hetzner Cloud `servers`, DigitalOcean `droplets`,
 * AWS EC2 `Reservations`, or generic JSON arrays into validated HostConfig records.
 */
export function parseCloudInventoryJson(raw: string, vaultId: string, now = Date.now()): HostConfig[] {
  const parsed = parseSafeJson<unknown>(raw);
  if (!parsed || typeof parsed !== "object") {
    throw new Error("Ожидается JSON-объект или массив инвентаря.");
  }

  const out: HostConfig[] = [];
  const seen = new Set<string>();
  const obj = Array.isArray(parsed) ? null : (parsed as Record<string, unknown>);

  // 1. Tailscale `tailscale status --json`
  if (obj && obj.Peer && typeof obj.Peer === "object" && !Array.isArray(obj.Peer)) {
    for (const peerRaw of Object.values(obj.Peer as Record<string, unknown>)) {
      if (!peerRaw || typeof peerRaw !== "object") continue;
      const peer = peerRaw as Record<string, unknown>;
      const ips = Array.isArray(peer.TailscaleIPs)
        ? peer.TailscaleIPs.filter((v): v is string => typeof v === "string")
        : [];
      const dns = typeof peer.DNSName === "string" ? peer.DNSName.replace(/\.$/, "") : "";
      const hostName = typeof peer.HostName === "string" ? peer.HostName : dns;
      const addr = ips[0] || dns;
      if (!addr) continue;
      pushCloudHost(out, seen, vaultId, now, {
        label: hostName || addr,
        address: addr,
        osHint: typeof peer.OS === "string" ? peer.OS : undefined,
        environment: "dev",
        tags: ["tailscale"],
        notes: dns ? `Tailscale: ${dns}` : "",
      });
    }
  }

  // 2. Hetzner Cloud (`{ servers: [...] }`)
  if (obj && Array.isArray(obj.servers)) {
    for (const itemRaw of obj.servers) {
      if (!itemRaw || typeof itemRaw !== "object") continue;
      const item = itemRaw as Record<string, unknown>;
      const pubNet = (item.public_net && typeof item.public_net === "object"
        ? item.public_net
        : null) as Record<string, Record<string, unknown> | undefined> | null;
      const privNet = Array.isArray(item.private_net)
        ? (item.private_net[0] as Record<string, unknown> | undefined)
        : undefined;
      const addr =
        (typeof pubNet?.ipv4?.ip === "string" && pubNet.ipv4.ip) ||
        (typeof pubNet?.ipv6?.ip === "string" && pubNet.ipv6.ip) ||
        (typeof privNet?.ip === "string" && privNet.ip) ||
        (typeof item.ip === "string" && item.ip) ||
        (typeof item.address === "string" && item.address) ||
        "";
      if (!addr) continue;
      const labels =
        item.labels && typeof item.labels === "object" && !Array.isArray(item.labels)
          ? Object.keys(item.labels as Record<string, unknown>)
          : [];
      const serverType = (item.server_type as Record<string, unknown> | undefined)?.name;
      const dcName = (item.datacenter as Record<string, unknown> | undefined)?.name;
      const notes = [
        typeof serverType === "string" ? `type=${serverType}` : "",
        typeof dcName === "string" ? `dc=${dcName}` : "",
      ]
        .filter(Boolean)
        .join(", ");
      pushCloudHost(out, seen, vaultId, now, {
        label: (typeof item.name === "string" && item.name) || addr,
        address: addr,
        tags: ["hetzner", ...labels],
        notes,
      });
    }
  }

  // 3. DigitalOcean (`{ droplets: [...] }`)
  if (obj && Array.isArray(obj.droplets)) {
    for (const itemRaw of obj.droplets) {
      if (!itemRaw || typeof itemRaw !== "object") continue;
      const item = itemRaw as Record<string, unknown>;
      const networks =
        item.networks && typeof item.networks === "object"
          ? (item.networks as { v4?: unknown[]; v6?: unknown[] })
          : undefined;
      const v4List = Array.isArray(networks?.v4)
        ? (networks.v4.filter((x) => x && typeof x === "object") as Array<Record<string, unknown>>)
        : [];
      const v6List = Array.isArray(networks?.v6)
        ? (networks.v6.filter((x) => x && typeof x === "object") as Array<Record<string, unknown>>)
        : [];
      const pubV4 = v4List.find((n) => n.type === "public" && typeof n.ip_address === "string");
      const firstV4 = v4List.find((n) => typeof n.ip_address === "string");
      const firstV6 = v6List.find((n) => typeof n.ip_address === "string");
      const addr =
        (typeof pubV4?.ip_address === "string" && pubV4.ip_address) ||
        (typeof firstV4?.ip_address === "string" && firstV4.ip_address) ||
        (typeof firstV6?.ip_address === "string" && firstV6.ip_address) ||
        (typeof item.ip === "string" && item.ip) ||
        (typeof item.address === "string" && item.address) ||
        "";
      if (!addr) continue;
      const doTags = Array.isArray(item.tags)
        ? item.tags.filter((t): t is string => typeof t === "string")
        : [];
      const regionSlug = (item.region as Record<string, unknown> | undefined)?.slug;
      const sizeSlug = typeof item.size_slug === "string" ? item.size_slug : "";
      const notes = [typeof regionSlug === "string" ? `region=${regionSlug}` : "", sizeSlug ? `size=${sizeSlug}` : ""]
        .filter(Boolean)
        .join(", ");
      pushCloudHost(out, seen, vaultId, now, {
        label: (typeof item.name === "string" && item.name) || addr,
        address: addr,
        tags: ["digitalocean", ...doTags],
        notes,
      });
    }
  }

  // 4. AWS EC2 (`{ Reservations: [{ Instances: [...] }] }`)
  if (obj && Array.isArray(obj.Reservations)) {
    const instances = obj.Reservations.flatMap((r) =>
      r && typeof r === "object" && Array.isArray((r as Record<string, unknown>).Instances)
        ? ((r as Record<string, unknown>).Instances as unknown[])
        : []
    );
    for (const itemRaw of instances) {
      if (!itemRaw || typeof itemRaw !== "object") continue;
      const item = itemRaw as Record<string, unknown>;
      const addr =
        (typeof item.PublicIpAddress === "string" && item.PublicIpAddress) ||
        (typeof item.PrivateIpAddress === "string" && item.PrivateIpAddress) ||
        (typeof item.PublicDnsName === "string" && item.PublicDnsName) ||
        "";
      if (!addr) continue;
      const awsTags = Array.isArray(item.Tags)
        ? (item.Tags.filter((t) => t && typeof t === "object") as Array<Record<string, unknown>>)
        : [];
      const nameTag = awsTags.find((t) => t.Key === "Name" && typeof t.Value === "string");
      const otherTagVals = awsTags
        .filter((t) => t.Key !== "Name" && typeof t.Value === "string" && t.Value.trim())
        .map((t) => String(t.Value));
      const az = (item.Placement as Record<string, unknown> | undefined)?.AvailabilityZone;
      const notes = [
        typeof item.InstanceType === "string" ? `type=${item.InstanceType}` : "",
        typeof az === "string" ? `az=${az}` : "",
      ]
        .filter(Boolean)
        .join(", ");
      pushCloudHost(out, seen, vaultId, now, {
        label:
          (typeof nameTag?.Value === "string" && nameTag.Value) ||
          (typeof item.InstanceId === "string" && item.InstanceId) ||
          addr,
        address: addr,
        tags: ["aws-ec2", ...otherTagVals],
        notes,
      });
    }
  }

  // 5. Generic array (supports generic objects & direct EC2 instances)
  if (Array.isArray(parsed)) {
    for (const itemRaw of parsed) {
      if (!itemRaw || typeof itemRaw !== "object") continue;
      const item = itemRaw as Record<string, unknown>;
      const addr =
        (typeof item.PublicIpAddress === "string" && item.PublicIpAddress) ||
        (typeof item.PrivateIpAddress === "string" && item.PrivateIpAddress) ||
        (typeof item.PublicDnsName === "string" && item.PublicDnsName) ||
        (typeof item.ip === "string" && item.ip) ||
        (typeof item.address === "string" && item.address) ||
        (typeof item.host === "string" && item.host) ||
        "";
      if (!addr) continue;
      const awsTags = Array.isArray(item.Tags)
        ? (item.Tags.filter((t) => t && typeof t === "object") as Array<Record<string, unknown>>)
        : [];
      const nameTag = awsTags.find((t) => t.Key === "Name" && typeof t.Value === "string");
      const parsedPort =
        typeof item.port === "number"
          ? item.port
          : typeof item.port === "string" && /^\d+$/.test(item.port.trim())
            ? Number.parseInt(item.port, 10)
            : 22;
      pushCloudHost(out, seen, vaultId, now, {
        label:
          (typeof item.name === "string" && item.name) ||
          (typeof item.label === "string" && item.label) ||
          (typeof nameTag?.Value === "string" && nameTag.Value) ||
          (typeof item.InstanceId === "string" && item.InstanceId) ||
          addr,
        address: addr,
        port: parsedPort,
        username: typeof item.username === "string" ? item.username : undefined,
        tags: Array.isArray(item.tags)
          ? ["cloud-import", ...item.tags.filter((t): t is string => typeof t === "string")]
          : ["cloud-import"],
        notes: typeof item.notes === "string" ? item.notes : "",
      });
    }
  }

  return out;
}

export function buildDiffSummary(original: string, updated: string): string {
  if (original === updated) return "Изменений нет.";
  const a = original.split("\n");
  const b = updated.split("\n");
  const m = a.length;
  const n = b.length;

  // Compute exact LCS DP for files up to 800 lines per side; fall back to bounded scan above
  if (m <= 800 && n <= 800) {
    const dp = new Int32Array((m + 1) * (n + 1));
    const stride = n + 1;
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        if (a[i] === b[j]) {
          dp[i * stride + j] = dp[(i + 1) * stride + (j + 1)] + 1;
        } else {
          const down = dp[(i + 1) * stride + j];
          const right = dp[i * stride + (j + 1)];
          dp[i * stride + j] = down >= right ? down : right;
        }
      }
    }
    const ops: Array<{ kind: " " | "-" | "+"; line: string }> = [];
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (a[i] === b[j]) {
        ops.push({ kind: " ", line: a[i] });
        i += 1;
        j += 1;
      } else if (dp[(i + 1) * stride + j] >= dp[i * stride + (j + 1)]) {
        ops.push({ kind: "-", line: a[i] });
        i += 1;
      } else {
        ops.push({ kind: "+", line: b[j] });
        j += 1;
      }
    }
    while (i < m) ops.push({ kind: "-", line: a[i++] });
    while (j < n) ops.push({ kind: "+", line: b[j++] });

    const out: string[] = [];
    for (let k = 0; k < ops.length; k++) {
      const nearChange =
        ops[k].kind !== " " ||
        (k > 0 && ops[k - 1].kind !== " ") ||
        (k + 1 < ops.length && ops[k + 1].kind !== " ");
      if (nearChange) {
        out.push(`${ops[k].kind} ${ops[k].line}`);
      } else if (out.length > 0 && out[out.length - 1] !== "...") {
        out.push("...");
      }
    }
    return out.length > 0 ? out.join("\n") : "Изменений нет.";
  }

  let prefix = 0;
  while (prefix < m && prefix < n && a[prefix] === b[prefix]) prefix += 1;
  let suffix = 0;
  while (m - 1 - suffix > prefix && n - 1 - suffix > prefix && a[m - 1 - suffix] === b[n - 1 - suffix]) {
    suffix += 1;
  }
  const out: string[] = [];
  for (let i = prefix; i < m - suffix; i++) out.push(`- ${a[i]}`);
  for (let j = prefix; j < n - suffix; j++) out.push(`+ ${b[j]}`);
  return out.length > 0 ? out.join("\n") : "Изменений нет.";
}
