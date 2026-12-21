#!/usr/bin/env node
import { WsBridgeTransport } from "@terminvox/transport";
import {
  CLI_VERSION,
  getGatewayUrl,
  loadSavedToken,
  stripAnsiControls,
  type CliCtx,
  type OfflineCliCtx,
} from "./cliUtils.js";
import {
  runAudit,
  runLogin,
  runLogout,
  runLogoutAll,
  runRegister,
  runRevoke,
  runWhoami,
} from "./commands/authCommands.js";
import {
  runAi,
  runDoctor,
  runExec,
  runHealth,
  runImportSshConfig,
  runKeygen,
  runMetrics,
  runParse,
  runProbe,
  runSshCopyId,
  runThemes,
} from "./commands/opsCommands.js";
import { runSftp } from "./commands/sftpCommands.js";
import { runTunnel, runTunnels } from "./commands/tunnelCommands.js";

const rawArgs = process.argv.slice(2);
const dashDashIdx = rawArgs.indexOf("--");
const beforeDash = dashDashIdx === -1 ? rawArgs : rawArgs.slice(0, dashDashIdx);
const afterDash = dashDashIdx === -1 ? [] : rawArgs.slice(dashDashIdx + 1);
const jsonMode = beforeDash.includes("--json");
const args = beforeDash.filter((a) => a !== "--json");
const cmd = args[0] || "--help";

function printOutput(data: unknown, humanText?: string): void {
  if (jsonMode || humanText === undefined) {
    console.log(JSON.stringify(data, null, 2));
  } else {
    console.log(humanText);
  }
}

function printHelp() {
  console.log(`Terminvox Companion CLI (tvx) v${CLI_VERSION}

Usage:
  tvx health [--json]                                  Check local/remote Terminvox gateway status
  tvx metrics [--json]                                 Show gateway runtime metrics (sessions, tunnels, RSS)
  tvx doctor [--json]                                  Run diagnostics on gateway, metrics, token, and ~/.ssh/config
  tvx probe <host[:port]> [...] [--timeout ms] [--strict] [--json]
                                                       Test TCP reachability & SSH banners via gateway (500..5000 ms)
  tvx probe --from-ssh-config [path] [--timeout ms] [--strict]
                                                       Probe all hosts discovered in OpenSSH config
  tvx exec <u@h[:p],...> [-i key] [--password pw|-] -- <cmd>
                                                       Run a command across one or more SSH hosts
  tvx ssh-copy-id <u@h[:p]> [pubKeyPath] [-i key] [--password pw|-]
                                                       Install an SSH public key onto a remote host
  tvx sftp <ls|cat|get|put|mkdir|rm|chmod> <u@h[:p]> <path> [arg] [-i key] [--password pw|-]
                                                       Run quick/streaming SFTP operations via gateway
  tvx register <email> [password|-]                    Register a VoxSync account (supports TVX_PASSWORD or stdin)
  tvx login <email> [password|-]                       Sign in to VoxSync (supports TVX_PASSWORD or stdin)
  tvx whoami                                           Show current authenticated user & active devices
  tvx logout                                           Revoke saved CLI session token
  tvx logout-all                                       Revoke all other active device sessions
  tvx revoke <sessionId>                               Revoke a specific device session ID
  tvx audit [--limit N] [--action PREFIX]              List recent connection & auth audit events
  tvx tunnels [--json]                                 List active SSH port-forwarding tunnels
  tvx tunnel start <L|R|D> <u@h[:p]> <spec> [--label name] [-i key] [--password pw|-]
                                                       Start an SSH tunnel (-L/-R/-D SOCKS5) via gateway
  tvx tunnel stop <ruleId>                             Stop an active SSH tunnel by rule ID
  tvx themes [query] [--json]                          List built-in terminal color themes
  tvx ai [--] <prompt...>                              Ask VoxAI (uses TVX_AI_PROVIDER/TVX_AI_KEY/TVX_AI_MODEL)
  tvx keygen [ed25519|rsa|ecdsa] [--out PATH] [--force] [--show-private]
                                                       Generate a new OpenSSH keypair via gateway
  tvx import-ssh-config [path] [--csv] [--json]        Parse ~/.ssh/config (or custom path) and list/export hosts
  tvx parse <quick-connect-cmd>                        Parse an ssh quick-connect command string
  tvx --version                                        Show CLI version
  tvx --help                                           Show this help message
`);
}

async function main() {
  const offlineCtx: OfflineCliCtx = { jsonMode, printOutput };

  switch (cmd) {
    case "--help":
    case "-h":
    case "help":
      printHelp();
      return;

    case "--version":
    case "-v":
    case "version":
      printOutput({ name: "tvx", version: CLI_VERSION }, `tvx v${CLI_VERSION}`);
      return;

    case "themes":
      runThemes(offlineCtx, args, afterDash);
      return;

    case "import-ssh-config":
      await runImportSshConfig(offlineCtx, args);
      return;

    case "parse":
      runParse(args, afterDash);
      return;
  }

  const gatewayUrl = getGatewayUrl();
  const token = await loadSavedToken();
  const transport = new WsBridgeTransport(gatewayUrl, token);
  const ctx: CliCtx = { jsonMode, printOutput, gatewayUrl, token, transport };

  try {
    switch (cmd) {
      case "health":
        await runHealth(ctx);
        return;
      case "metrics":
        await runMetrics(ctx);
        return;
      case "register":
        await runRegister(ctx, args);
        return;
      case "login":
        await runLogin(ctx, args);
        return;
      case "whoami":
        await runWhoami(ctx);
        return;
      case "logout":
        await runLogout(ctx);
        return;
      case "logout-all":
        await runLogoutAll(ctx);
        return;
      case "revoke":
        await runRevoke(ctx, args);
        return;
      case "doctor":
        await runDoctor(ctx);
        return;
      case "probe":
        await runProbe(ctx, args);
        return;
      case "exec":
        await runExec(ctx, args, afterDash);
        return;
      case "ssh-copy-id":
        await runSshCopyId(ctx, args);
        return;
      case "sftp":
        await runSftp(ctx, args);
        return;
      case "audit":
        await runAudit(ctx, args);
        return;
      case "tunnels":
        await runTunnels(ctx);
        return;
      case "tunnel":
        await runTunnel(ctx, args);
        return;
      case "ai":
        await runAi(ctx, args, afterDash);
        return;
      case "keygen":
        await runKeygen(ctx, args);
        return;
      default:
        console.error(`Unknown command: ${stripAnsiControls(cmd)}`);
        printHelp();
        process.exitCode = 1;
    }
  } finally {
    transport.dispose();
  }
}

main().catch((err) => {
  console.error(`[tvx] ${stripAnsiControls(err instanceof Error ? err.message : String(err))}`);
  process.exitCode = 1;
});
