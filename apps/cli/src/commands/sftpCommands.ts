import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {
  buildSshHostConfig,
  expandTilde,
  MAX_SFTP_STREAM_BYTES,
  parseConnectionFlags,
  parseUserHostEndpoint,
  stripAnsiControls,
  stripAnsiKeepNewlines,
  writeFileAtomicBytes,
  type CliCtx,
} from "../cliUtils.js";

export async function runSftp(ctx: CliCtx, args: string[]): Promise<void> {
  const parsed = parseConnectionFlags(args.slice(1));
  const [sub, targetRaw, arg3, arg4] = parsed.positional;
  if (!sub || !targetRaw || !arg3) {
    throw new Error(
      "Usage: tvx sftp <ls|cat|get|put|mkdir|rm|chmod> <user@host[:port]> <path> [localOrRemotePath|mode] [-i key] [--password pw|-]"
    );
  }
  if (!["ls", "cat", "get", "put", "mkdir", "rm", "chmod"].includes(sub)) {
    throw new Error(
      `Unsupported sftp operation "${stripAnsiControls(sub)}". Use ls, cat, get, put, mkdir, rm, or chmod.`
    );
  }
  if (sub === "chmod" && !arg4) {
    throw new Error("Usage: tvx sftp chmod <user@host[:p]> <remotePath> <octalMode>");
  }
  if (sub === "put" && !arg4) {
    throw new Error("Usage: tvx sftp put <user@host[:p]> <localPath> <remotePath>");
  }
  const endpoint = parseUserHostEndpoint(targetRaw, parsed.userOverride);
  const host = await buildSshHostConfig(endpoint, {
    identityPath: parsed.identityPath,
    passwordArg: parsed.passwordArg,
    askPasswordIfMissing: true,
  });
  const sessionId = `tvx_sftp_${crypto.randomBytes(6).toString("hex")}`;
  await ctx.transport.openSsh({ sessionId, host });
  try {
    if (sub === "ls") {
      const res = await ctx.transport.sftpList(sessionId, arg3);
      const lines = res.entries.map((e) => {
        const kind = e.isDirectory ? "d" : e.isSymlink ? "l" : "-";
        return `${kind} ${stripAnsiControls(e.modeOctal)} ${String(e.size).padStart(10)} ${stripAnsiControls(e.name)}`;
      });
      ctx.printOutput(res, lines.join("\n"));
    } else if (sub === "cat") {
      const res = await ctx.transport.sftpReadFile(sessionId, arg3, "utf8");
      if (ctx.jsonMode) ctx.printOutput(res);
      else process.stdout.write(stripAnsiKeepNewlines(res.content));
    } else if (sub === "get") {
      const remotePath = arg3;
      let destPath: string;
      if (arg4) {
        destPath = path.resolve(expandTilde(arg4));
      } else {
        const base = path.posix.basename(remotePath.replace(/\\/g, "/"));
        if (!base || base === "." || base === ".." || base.includes("/") || base.includes("\\")) {
          throw new Error(`Cannot derive local filename from remote path "${stripAnsiControls(remotePath)}"; pass [localPath]`);
        }
        destPath = path.resolve(process.cwd(), base);
      }
      const blob = await ctx.transport.sftpDownloadBlob(sessionId, remotePath);
      const bytes = Buffer.from(await blob.arrayBuffer());
      await fs.mkdir(path.dirname(destPath), { recursive: true });
      await writeFileAtomicBytes(destPath, bytes, 0o600);
      ctx.printOutput(
        { ok: true, remotePath, localPath: destPath, bytes: bytes.length },
        `Downloaded ${stripAnsiControls(remotePath)} -> ${stripAnsiControls(destPath)} (${bytes.length} bytes)`
      );
    } else if (sub === "put") {
      const localPath = path.resolve(expandTilde(arg3));
      const remotePath = arg4;
      const st = await fs.stat(localPath);
      if (!st.isFile()) {
        throw new Error(`Local path is not a file: "${stripAnsiControls(localPath)}"`);
      }
      if (st.size > MAX_SFTP_STREAM_BYTES) {
        throw new Error(`Local file exceeds streaming SFTP limit (512 MiB): ${st.size} bytes`);
      }
      const data = await fs.readFile(localPath);
      const res = await ctx.transport.sftpUploadBlob(sessionId, remotePath, data);
      ctx.printOutput(
        { ok: true, localPath, remotePath, bytes: res.bytes },
        `Uploaded ${stripAnsiControls(localPath)} -> ${stripAnsiControls(remotePath)} (${res.bytes} bytes)`
      );
    } else if (sub === "mkdir") {
      await ctx.transport.sftpMkdir(sessionId, arg3);
      ctx.printOutput({ ok: true, path: arg3 }, `Created ${stripAnsiControls(arg3)}`);
    } else if (sub === "rm") {
      await ctx.transport.sftpDelete(sessionId, arg3, false);
      ctx.printOutput({ ok: true, path: arg3 }, `Deleted ${stripAnsiControls(arg3)}`);
    } else if (sub === "chmod") {
      await ctx.transport.sftpChmod(sessionId, arg3, arg4);
      ctx.printOutput({ ok: true, path: arg3, mode: arg4 }, `Changed mode of ${stripAnsiControls(arg3)} to ${stripAnsiControls(arg4)}`);
    }
  } finally {
    await ctx.transport.closeSession(sessionId).catch(() => {});
  }
}
