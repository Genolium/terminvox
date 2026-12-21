import crypto from "node:crypto";
import type { PortForwardRule } from "@terminvox/core";
import {
  buildSshHostConfig,
  parseConnectionFlags,
  parseTunnelSpec,
  parseUserHostEndpoint,
  stripAnsiControls,
  type CliCtx,
} from "../cliUtils.js";

export async function runTunnels(ctx: CliCtx): Promise<void> {
  const list = await ctx.transport.listTunnels();
  if (list.length === 0) {
    ctx.printOutput([], "No active tunnels.");
    return;
  }
  const lines = list.map(
    (t) =>
      `${stripAnsiControls(t.ruleId)}: ${stripAnsiControls(t.direction.toUpperCase())} ${stripAnsiControls(t.bindAddress)}:${t.localPort} -> ${stripAnsiControls(t.targetHost)}:${t.targetPort} [${stripAnsiControls(t.status)}]`
  );
  ctx.printOutput(list, lines.join("\n"));
}

export async function runTunnel(ctx: CliCtx, args: string[]): Promise<void> {
  const sub = args[1];
  if (sub === "stop") {
    const ruleId = args[2];
    if (!ruleId) {
      throw new Error("Usage: tvx tunnel stop <ruleId>");
    }
    await ctx.transport.stopTunnel(ruleId);
    ctx.printOutput({ stopped: ruleId }, `Stopped tunnel ${stripAnsiControls(ruleId)}`);
    return;
  }
  if (sub === "start") {
    const rawTail = args.slice(2);
    let customLabel: string | undefined;
    const filteredTail: string[] = [];
    for (let i = 0; i < rawTail.length; i += 1) {
      if (rawTail[i] === "--label" && rawTail[i + 1]) {
        customLabel = rawTail[++i];
      } else {
        filteredTail.push(rawTail[i]);
      }
    }
    const parsed = parseConnectionFlags(filteredTail);
    const [dirRaw, targetRaw, specRaw] = parsed.positional;
    if (!dirRaw || !targetRaw || !specRaw) {
      throw new Error(
        "Usage: tvx tunnel start <L|R|D> <user@host[:port]> <spec> [--label name] [-i key] [--password pw|-]"
      );
    }
    const spec = parseTunnelSpec(dirRaw, specRaw);
    const endpoint = parseUserHostEndpoint(targetRaw, parsed.userOverride);
    const host = await buildSshHostConfig(endpoint, {
      identityPath: parsed.identityPath,
      passwordArg: parsed.passwordArg,
      askPasswordIfMissing: true,
    });
    const now = Date.now();
    const rule: PortForwardRule = {
      id: `tvx_tun_${crypto.randomBytes(6).toString("hex")}`,
      vaultId: "cli",
      label: customLabel || `${spec.direction.toUpperCase()} ${spec.localPort}`,
      hostId: "cli",
      direction: spec.direction,
      bindAddress: spec.bindAddress,
      localPort: spec.localPort,
      targetHost: spec.targetHost,
      targetPort: spec.targetPort,
      autoStart: false,
      updatedAt: now,
      hlc: `${now}:0:cli`,
    };
    const started = await ctx.transport.startTunnel(rule, host);
    ctx.printOutput(
      started,
      `Started tunnel ${stripAnsiControls(started.ruleId)}: ${stripAnsiControls(started.direction.toUpperCase())} ${stripAnsiControls(started.bindAddress)}:${started.localPort} -> ${stripAnsiControls(started.targetHost)}:${started.targetPort}`
    );
    return;
  }
  throw new Error("Usage: tvx tunnel <start|stop> ...");
}
