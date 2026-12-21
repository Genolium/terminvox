import {
  formatSafeTimestamp,
  resolvePasswordArg,
  saveToken,
  stripAnsiControls,
  warnIfInsecureRemoteHttp,
  type CliCtx,
} from "../cliUtils.js";

export async function runRegister(ctx: CliCtx, args: string[]): Promise<void> {
  const email = args[1];
  if (!email) throw new Error("Usage: tvx register <email> [password|-]");
  const password = await resolvePasswordArg(args[2]);
  if (!password) throw new Error("Password is required");
  warnIfInsecureRemoteHttp(ctx.gatewayUrl);
  const res = await ctx.transport.authRegister({ email, password, deviceName: "tvx-cli" });
  await saveToken(res.token);
  ctx.printOutput(
    res.user,
    `Registered and logged in as ${stripAnsiControls(res.user.email)} (${stripAnsiControls(res.user.id)})`
  );
}

export async function runLogin(ctx: CliCtx, args: string[]): Promise<void> {
  const email = args[1];
  if (!email) throw new Error("Usage: tvx login <email> [password|-]");
  const password = await resolvePasswordArg(args[2]);
  if (!password) throw new Error("Password is required");
  warnIfInsecureRemoteHttp(ctx.gatewayUrl);
  const res = await ctx.transport.authLogin({ email, password, deviceName: "tvx-cli" });
  await saveToken(res.token);
  ctx.printOutput(res.user, `Logged in as ${stripAnsiControls(res.user.email)}`);
}

export async function runWhoami(ctx: CliCtx): Promise<void> {
  const me = await ctx.transport.authMe();
  ctx.printOutput(me);
}

export async function runLogout(ctx: CliCtx): Promise<void> {
  try {
    await ctx.transport.authLogout();
  } finally {
    await saveToken(null);
  }
  ctx.printOutput({ ok: true }, "Logged out.");
}

export async function runLogoutAll(ctx: CliCtx): Promise<void> {
  const res = await ctx.transport.authLogoutAll();
  ctx.printOutput(res, `Revoked ${res.revoked} other active device session(s).`);
}

export async function runRevoke(ctx: CliCtx, args: string[]): Promise<void> {
  const sessionId = args[1];
  if (!sessionId) throw new Error("Usage: tvx revoke <sessionId>");
  await ctx.transport.authRevokeSession(sessionId);
  ctx.printOutput({ revoked: sessionId }, `Revoked session ${stripAnsiControls(sessionId)}.`);
}

export async function runAudit(ctx: CliCtx, args: string[]): Promise<void> {
  let limit = 20;
  let actionPrefix = "";
  const auditArgs = args.slice(1);
  for (let i = 0; i < auditArgs.length; i += 1) {
    if (auditArgs[i] === "--limit" && auditArgs[i + 1]) {
      const parsed = Number.parseInt(auditArgs[i + 1], 10);
      if (Number.isFinite(parsed)) limit = Math.min(200, Math.max(1, parsed));
      i += 1;
    } else if (auditArgs[i] === "--action" && auditArgs[i + 1]) {
      actionPrefix = auditArgs[i + 1].trim().toLowerCase();
      i += 1;
    }
  }
  const { logs } = await ctx.transport.listAuditLogs();
  const filtered = actionPrefix
    ? logs.filter((l) => l.action.toLowerCase().startsWith(actionPrefix))
    : logs;
  const sliced = filtered.slice(0, limit);
  if (sliced.length === 0) {
    ctx.printOutput([], "No audit events recorded.");
    return;
  }
  const lines = sliced.map((l) => {
    const ts = formatSafeTimestamp(l.timestamp);
    return `${ts} [${stripAnsiControls(l.actorEmail)}] ${stripAnsiControls(l.action)} -> ${stripAnsiControls(l.target)}`;
  });
  ctx.printOutput(sliced, lines.join("\n"));
}
