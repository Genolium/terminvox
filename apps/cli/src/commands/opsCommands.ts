import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseOpenSshConfig, parseQuickConnect, TERMINVOX_THEMES } from "@terminvox/core";
import {
  buildSshHostConfig,
  CLI_VERSION,
  csvEscapeCell,
  expandTilde,
  parseConnectionFlags,
  parseProbeTargets,
  parseUserHostEndpoint,
  readDefaultPublicKey,
  stripAnsiControls,
  stripAnsiKeepNewlines,
  tokenFile,
  writeFileAtomic,
  type CliCtx,
  type OfflineCliCtx,
} from "../cliUtils.js";

export function runThemes(ctx: OfflineCliCtx, args: string[], afterDash: string[]): void {
  const q = [...args.slice(1), ...afterDash].join(" ").trim().toLowerCase();
  const matched = TERMINVOX_THEMES.filter(
    (t) => !q || t.id.toLowerCase().includes(q) || t.name.toLowerCase().includes(q) || t.category.includes(q)
  );
  const lines = matched.map((t) => `${t.id.padEnd(24)} ${t.name.padEnd(26)} [${t.isDark ? "dark" : "light"} · ${t.category}]`);
  ctx.printOutput(
    matched.map((t) => ({ id: t.id, name: t.name, category: t.category, isDark: t.isDark })),
    lines.join("\n")
  );
}

export async function runImportSshConfig(ctx: OfflineCliCtx, args: string[]): Promise<void> {
  const importArgs = args.slice(1);
  const csvMode = importArgs.includes("--csv");
  const customPath = importArgs.find((a) => !a.startsWith("-"));
  const cfgPath = customPath ? path.resolve(expandTilde(customPath)) : path.join(os.homedir(), ".ssh", "config");
  const raw = await fs.readFile(cfgPath, "utf8");
  const drafts = parseOpenSshConfig(raw);
  if (csvMode && !ctx.jsonMode) {
    const header = "label,username,address,port,proxyJump,identityFile,agentForwarding,keepAliveSec";
    const rows = drafts.map((d) =>
      [
        d.label,
        d.username || "root",
        d.address,
        String(d.port),
        d.proxyJump || "",
        d.identityFile || "",
        d.agentForwarding ? "true" : "false",
        d.keepAliveSec !== undefined ? String(d.keepAliveSec) : "",
      ]
        .map(csvEscapeCell)
        .join(",")
    );
    console.log([header, ...rows].join("\n"));
    return;
  }
  const lines = [
    `Parsed ${drafts.length} hosts from ${stripAnsiControls(cfgPath)}:`,
    ...drafts.map((d) => `  - ${stripAnsiControls(d.label)}: ${stripAnsiControls(d.username || "root")}@${stripAnsiControls(d.address)}:${d.port}`),
  ];
  ctx.printOutput(drafts, lines.join("\n"));
}

export function runParse(args: string[], afterDash: string[]): void {
  const rawInput = [...args.slice(1), ...afterDash].join(" ");
  const parsed = parseQuickConnect(rawInput);
  console.log(JSON.stringify(parsed, null, 2));
}

export async function runHealth(ctx: CliCtx): Promise<void> {
  const h = await ctx.transport.health();
  ctx.printOutput(h);
}

export async function runMetrics(ctx: CliCtx): Promise<void> {
  const m = await ctx.transport.metrics();
  const human = [
    `Gateway:  v${stripAnsiControls(m.version)} (Node ${stripAnsiControls(m.nodeVersion)})`,
    `Uptime:   ${m.uptimeSec}s`,
    `Sessions: ${m.scopeSessions} · Tunnels: ${m.activeTunnels} · WS Clients: ${m.wsClients}`,
    `Memory:   ${m.memoryRssMb} MB RSS`,
  ].join("\n");
  ctx.printOutput(m, human);
}

export async function runDoctor(ctx: CliCtx): Promise<void> {
  const report: Record<string, unknown> = { gatewayUrl: ctx.gatewayUrl, ok: false, cliVersion: CLI_VERSION };
  const lines: string[] = [`Gateway URL: ${stripAnsiControls(ctx.gatewayUrl)}`];
  let gatewayAuthRequired = false;
  try {
    const h = await ctx.transport.health();
    report.ok = true;
    report.gateway = h;
    gatewayAuthRequired = Boolean(h.authRequired);
    const caps: string[] = [];
    if (h.authRequired) caps.push("authRequired=true");
    if (h.hostLocalDisabled) caps.push("hostLocalDisabled=true");
    const capsStr = caps.length > 0 ? `, ${caps.join(", ")}` : "";
    lines.push(
      `[OK] Gateway healthy (v${stripAnsiControls(h.version)}, platform=${stripAnsiControls(h.platform)}${capsStr})`
    );
  } catch (err) {
    const msg = stripAnsiControls(err instanceof Error ? err.message : String(err));
    report.gatewayError = msg;
    lines.push(`[FAIL] Gateway unreachable: ${msg}`);
    process.exitCode = 1;
  }
  let tokenValid = false;
  if (ctx.token) {
    try {
      const me = await ctx.transport.authMe();
      tokenValid = true;
      report.user = me.user.email;
      report.devices = me.devices.length;
      lines.push(
        `[OK] Token valid for ${stripAnsiControls(me.user.email)} (${me.devices.length} active device(s))`
      );
    } catch (err) {
      const msg = stripAnsiControls(err instanceof Error ? err.message : String(err));
      report.tokenError = msg;
      lines.push(`[WARN] Saved CLI token invalid/expired: ${msg}`);
    }
  } else if (gatewayAuthRequired) {
    report.authWarning = "Gateway requires VoxSync authentication";
    lines.push(`[WARN] Gateway requires VoxSync authentication (run: tvx login <email>)`);
  } else {
    lines.push(`[INFO] No saved CLI token at ${stripAnsiControls(tokenFile)}`);
  }
  if (report.ok === true && (!gatewayAuthRequired || tokenValid)) {
    try {
      const m = await ctx.transport.metrics();
      report.metrics = m;
      lines.push(
        `[OK] Metrics: ${m.scopeSessions} session(s), ${m.activeTunnels} tunnel(s), ${m.wsClients} WS client(s), ${m.memoryRssMb} MB RSS, uptime ${m.uptimeSec}s`
      );
    } catch {
      // Ignore if gateway build does not expose /api/metrics
    }
  }
  const sshCfg = path.join(os.homedir(), ".ssh", "config");
  try {
    const raw = await fs.readFile(sshCfg, "utf8");
    const count = parseOpenSshConfig(raw).length;
    report.sshConfigHosts = count;
    lines.push(`[OK] Readable ${stripAnsiControls(sshCfg)} (${count} host block(s))`);
  } catch {
    lines.push(`[INFO] No readable ${stripAnsiControls(sshCfg)}`);
  }
  ctx.printOutput(report, lines.join("\n"));
}

export async function runProbe(ctx: CliCtx, args: string[]): Promise<void> {
  const rawProbeArgs = args.slice(1);
  let timeoutMs = 3000;
  const probeArgs: string[] = [];
  for (let i = 0; i < rawProbeArgs.length; i += 1) {
    const tok = rawProbeArgs[i];
    if (tok === "--timeout") {
      const rawVal = rawProbeArgs[i + 1];
      if (!rawVal || !/^\d+$/.test(rawVal.trim())) {
        throw new Error("Usage: --timeout <ms> must be an integer between 500 and 5000");
      }
      const parsedMs = Number(rawVal.trim());
      if (!Number.isInteger(parsedMs) || parsedMs < 500 || parsedMs > 5000) {
        throw new Error(`Invalid --timeout "${stripAnsiControls(rawVal)}": expected 500..5000 ms`);
      }
      timeoutMs = parsedMs;
      i += 1;
      continue;
    }
    probeArgs.push(tok);
  }
  const strict = probeArgs.includes("--strict");
  const cfgFlagIdx = probeArgs.indexOf("--from-ssh-config");
  let targets: Array<{ id: string; address: string; port: number }>;

  if (cfgFlagIdx !== -1) {
    const maybePath = probeArgs[cfgFlagIdx + 1];
    const cfgPath =
      maybePath && !maybePath.startsWith("-")
        ? path.resolve(expandTilde(maybePath))
        : path.join(os.homedir(), ".ssh", "config");
    const raw = await fs.readFile(cfgPath, "utf8");
    const drafts = parseOpenSshConfig(raw);
    if (drafts.length === 0) {
      ctx.printOutput([], `No SSH hosts found in ${stripAnsiControls(cfgPath)}`);
      return;
    }
    targets = drafts.map((d, idx) => ({ id: `cli_${idx}`, address: d.address, port: d.port || 22 }));
  } else {
    const filteredTargets = probeArgs.filter((a) => a !== "--strict");
    targets = parseProbeTargets(filteredTargets);
  }

  const results = await ctx.transport.probeHosts(targets, timeoutMs);
  const targetById = new Map(targets.map((t) => [t.id, t]));
  const resultById = new Map(results.map((r) => [r.id, r]));
  const orderedResults = targets.map((t) => resultById.get(t.id) ?? { id: t.id, reachable: false, error: "No result" });

  if (strict && orderedResults.some((r) => !r.reachable)) {
    process.exitCode = 1;
  }
  const lines = orderedResults.map((r) => {
    const target = targetById.get(r.id);
    const label = target ? `${stripAnsiControls(target.address)}:${target.port}` : stripAnsiControls(r.id);
    const status = r.reachable
      ? `OK (${r.rttMs ?? 0} ms)`
      : `UNREACHABLE (${stripAnsiControls(r.error || "failed")})`;
    const banner = r.banner ? ` [${stripAnsiControls(r.banner)}]` : "";
    return `${label} -> ${status}${banner}`;
  });
  ctx.printOutput(orderedResults, lines.join("\n"));
}

export async function runExec(ctx: CliCtx, args: string[], afterDash: string[]): Promise<void> {
  const parsed = parseConnectionFlags(args.slice(1));
  const targetListRaw = parsed.positional[0];
  const commandParts = afterDash.length > 0 ? afterDash : parsed.positional.slice(1);
  const command = commandParts.join(" ").trim();
  if (!targetListRaw || !command) {
    throw new Error("Usage: tvx exec <user@host[:port],...> [-i key] [--user u] [--password pw|-] -- <command>");
  }
  const rawHosts = targetListRaw.split(",").map((s) => s.trim()).filter(Boolean);
  if (rawHosts.length === 0) throw new Error("At least one target host is required");
  const endpoints = rawHosts.map((t) => parseUserHostEndpoint(t, parsed.userOverride));
  const baseHost = await buildSshHostConfig(endpoints[0], {
    identityPath: parsed.identityPath,
    passwordArg: parsed.passwordArg,
    askPasswordIfMissing: true,
  });
  const targets = endpoints.map((ep, idx) => ({
    hostId: `cli_exec_${idx}`,
    label: `${ep.username}@${ep.address}:${ep.port}`,
    host: {
      ...baseHost,
      address: ep.address,
      port: ep.port,
      username: ep.username,
    },
  }));
  const results = await ctx.transport.runMultiExec(targets, command);
  if (results.some((r) => Boolean(r.error) || r.exitCode !== 0)) {
    process.exitCode = 1;
  }
  const lines = results.map((r) => {
    const header = `=== ${stripAnsiControls(r.label)} (exit ${r.exitCode}, ${r.durationMs}ms) ===`;
    const bodyParts: string[] = [header];
    if (r.error) bodyParts.push(`ERROR: ${stripAnsiControls(r.error)}`);
    if (r.stdout) bodyParts.push(stripAnsiKeepNewlines(r.stdout.replace(/\r?\n$/, "")));
    if (r.stderr) bodyParts.push(`STDERR: ${stripAnsiKeepNewlines(r.stderr.replace(/\r?\n$/, ""))}`);
    return bodyParts.join("\n");
  });
  ctx.printOutput(results, lines.join("\n\n"));
}

export async function runSshCopyId(ctx: CliCtx, args: string[]): Promise<void> {
  const parsed = parseConnectionFlags(args.slice(1));
  const targetRaw = parsed.positional[0];
  if (!targetRaw) {
    throw new Error("Usage: tvx ssh-copy-id <user@host[:port]> [pubKeyPath] [-i key] [--password pw|-]");
  }
  const endpoint = parseUserHostEndpoint(targetRaw, parsed.userOverride);
  const { pubKeyPath, publicKey } = await readDefaultPublicKey(parsed.positional[1]);
  const host = await buildSshHostConfig(endpoint, {
    identityPath: parsed.identityPath,
    passwordArg: parsed.passwordArg,
    askPasswordIfMissing: true,
  });
  await ctx.transport.exportPublicKeyToHost(host, publicKey);
  ctx.printOutput(
    { ok: true, target: `${endpoint.username}@${endpoint.address}:${endpoint.port}`, pubKeyPath },
    `Installed public key from ${stripAnsiControls(pubKeyPath)} on ${stripAnsiControls(endpoint.username)}@${stripAnsiControls(endpoint.address)}:${endpoint.port}`
  );
}

export async function runAi(ctx: CliCtx, args: string[], afterDash: string[]): Promise<void> {
  const promptParts = [...args.slice(1), ...afterDash];
  const prompt = promptParts.join(" ").trim();
  if (!prompt) throw new Error("Usage: tvx ai [--] <prompt...>");
  const rawProv = (process.env.TVX_AI_PROVIDER || "ollama").toLowerCase();
  const provider = rawProv === "gemini" || rawProv === "openai" ? rawProv : "ollama";
  const res = await ctx.transport.askVoxAi({
    provider,
    apiKey: process.env.TVX_AI_KEY || undefined,
    endpoint: process.env.TVX_AI_ENDPOINT || undefined,
    model: process.env.TVX_AI_MODEL || undefined,
    prompt,
  });
  ctx.printOutput(
    res,
    `[${stripAnsiControls(res.risk.toUpperCase())}] ${stripAnsiControls(res.command)}\n${stripAnsiKeepNewlines(res.explanation)}`
  );
}

export async function runKeygen(ctx: CliCtx, args: string[]): Promise<void> {
  const kgArgs = args.slice(1);
  const force = kgArgs.includes("--force");
  const showPrivate = kgArgs.includes("--show-private");
  let outPath: string | undefined;
  const positional: string[] = [];

  for (let i = 0; i < kgArgs.length; i += 1) {
    const tok = kgArgs[i];
    if (tok === "--force" || tok === "--show-private") continue;
    if (tok === "--out") {
      const next = kgArgs[i + 1];
      if (!next || next.startsWith("-")) {
        throw new Error("Usage: tvx keygen [ed25519|rsa|ecdsa] [comment] [--out <path>] [--force] [--show-private] [--json]");
      }
      outPath = next;
      i += 1;
      continue;
    }
    positional.push(tok);
  }

  const rawAlgo = positional[0] || "ed25519";
  if (rawAlgo !== "ed25519" && rawAlgo !== "rsa" && rawAlgo !== "ecdsa") {
    throw new Error(`Unsupported algorithm "${stripAnsiControls(rawAlgo)}". Use ed25519, rsa, or ecdsa.`);
  }

  let resolvedPriv: string | undefined;
  let resolvedPub: string | undefined;
  if (outPath) {
    resolvedPriv = path.resolve(expandTilde(outPath));
    resolvedPub = `${resolvedPriv}.pub`;
    if (!force) {
      for (const candidate of [resolvedPriv, resolvedPub]) {
        try {
          await fs.access(candidate);
          throw new Error(`Refusing to overwrite existing file "${stripAnsiControls(candidate)}" (pass --force to replace)`);
        } catch (err) {
          if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
        }
      }
    }
  }

  const kp = await ctx.transport.generateSshKey(rawAlgo, positional[1] || "tvx-cli");
  if (resolvedPriv && resolvedPub) {
    await fs.mkdir(path.dirname(resolvedPriv), { recursive: true, mode: 0o700 });
    if (force) {
      await writeFileAtomic(resolvedPriv, kp.privateKeyPem, 0o600);
      await writeFileAtomic(resolvedPub, `${kp.publicKey}\n`, 0o644);
    } else {
      await fs.writeFile(resolvedPriv, kp.privateKeyPem, { encoding: "utf8", mode: 0o600, flag: "wx" });
      try {
        await fs.writeFile(resolvedPub, `${kp.publicKey}\n`, { encoding: "utf8", mode: 0o644, flag: "wx" });
      } catch (err) {
        await fs.rm(resolvedPriv, { force: true }).catch(() => {});
        throw err;
      }
      if (process.platform !== "win32") await fs.chmod(resolvedPriv, 0o600).catch(() => {});
    }
    if (process.platform === "win32") {
      console.error(`[tvx] WARNING: On Windows verify NTFS ACLs restrict access to "${stripAnsiControls(resolvedPriv)}" (e.g. icacls).`);
    }
  }

  if (ctx.jsonMode) {
    const payload: Record<string, unknown> = {
      algorithm: kp.algorithm,
      publicKey: kp.publicKey,
      fingerprintSha256: kp.fingerprintSha256,
      savedPrivatePath: resolvedPriv,
      savedPublicPath: resolvedPub,
    };
    if (!resolvedPriv || showPrivate) {
      payload.privateKeyPem = kp.privateKeyPem;
    }
    ctx.printOutput(payload);
    return;
  }
  console.log(`Algorithm:   ${stripAnsiControls(kp.algorithm)}`);
  console.log(`Fingerprint: ${stripAnsiControls(kp.fingerprintSha256)}`);
  console.log(`Public Key:\n${stripAnsiControls(kp.publicKey)}`);
  if (resolvedPriv) {
    console.log(`Saved private key (0600) to ${stripAnsiControls(resolvedPriv)} and public key to ${stripAnsiControls(resolvedPub ?? `${resolvedPriv}.pub`)}`);
  } else {
    console.log(`\nPrivate Key (save securely, pass --out <path> to write file):\n${kp.privateKeyPem}`);
  }
}
