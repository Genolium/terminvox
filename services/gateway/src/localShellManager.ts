import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import type { LocalShellRequest, SshSessionInfo, TerminalServerEvent } from "@terminvox/transport";

interface LocalSession {
  id: string;
  proc: ChildProcessWithoutNullStreams;
  lineBuffer: string;
  isWindowsShell: boolean;
  isPowershell: boolean;
  pendingCr: boolean;
}

const ALLOWED_SHELLS = new Set(["auto", "pwsh", "powershell", "cmd", "wsl", "bash", "zsh"]);
const MAX_LINE_BUFFER_CHARS = 65_536;

function stripControlChars(raw: string): string {
  return raw.replace(/[\x00-\x1f\x7f\x80-\x9f]/g, "");
}

function buildSafeChildEnv(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (typeof v !== "string") continue;
    // Avoid leaking gateway service secrets into child shell environment
    if (k.startsWith("TERMINVOX_") || k === "GITHUB_TOKEN" || k === "API_KEY") continue;
    out[k] = v;
  }
  out.TERM = "xterm-256color";
  return out;
}

export function createCrLfNormalizer(): (text: string, state: "out" | "err") => string {
  let outTrailingCr = false;
  let errTrailingCr = false;
  return (text: string, state: "out" | "err") => {
    let chunk = text;
    const hadCr = state === "out" ? outTrailingCr : errTrailingCr;
    let prefix = "";
    if (hadCr && chunk.startsWith("\n")) {
      prefix = "\n";
      chunk = chunk.slice(1);
    }
    const nextHadCr = chunk.endsWith("\r");
    if (state === "out") outTrailingCr = nextHadCr;
    else errTrailingCr = nextHadCr;
    return prefix + chunk.replace(/\r?\n/g, "\r\n");
  };
}

export class LocalShellManager {
  private sessions = new Map<string, LocalSession>();
  private emit: (ev: TerminalServerEvent) => void;

  constructor(emit: (ev: TerminalServerEvent) => void) {
    this.emit = emit;
  }

  openSession(req: LocalShellRequest): SshSessionInfo {
    if (typeof req.sessionId !== "string" || !req.sessionId.trim() || req.sessionId.length > 128) {
      throw new Error("Invalid local shell sessionId");
    }
    if (this.sessions.has(req.sessionId)) {
      this.close(req.sessionId);
    }
    const requestedShell = req.shell || "auto";
    if (!ALLOWED_SHELLS.has(requestedShell)) {
      throw new Error(`Недопустимый профиль шелла: ${requestedShell}`);
    }

    const isWin = process.platform === "win32";
    let bin: string;
    let args: string[] = [];
    let isPowershell = false;

    if (isWin) {
      if (requestedShell === "cmd") {
        bin = "cmd.exe";
        args = ["/K", "chcp 65001 >nul"];
      } else if (requestedShell === "wsl") {
        bin = "wsl.exe";
        args = [];
      } else {
        bin = requestedShell === "pwsh" ? "pwsh.exe" : "powershell.exe";
        isPowershell = true;
        args = [
          "-NoLogo",
          "-NoExit",
          "-Command",
          "[Console]::InputEncoding = [System.Text.Encoding]::UTF8; [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; function prompt { $e=[char]27; \"$e]7;file://localhost/$($PWD.Path -replace '\\\\','/')$([char]7)$e[36mPS $($PWD.Path)>$e[0m \" }",
        ];
      }
    } else {
      bin = requestedShell !== "auto" ? requestedShell : process.env.SHELL || "/bin/bash";
      args = ["-i"];
    }

    let cwd = os.homedir();
    if (req.cwd) {
      const candidate = path.resolve(req.cwd);
      try {
        if (fs.statSync(candidate).isDirectory()) cwd = candidate;
      } catch {
        // Fallback safely to homedir if directory does not exist
      }
    }

    const proc = spawn(bin, args, {
      cwd,
      env: buildSafeChildEnv(),
      windowsHide: true,
    });

    const session: LocalSession = {
      id: req.sessionId,
      proc,
      lineBuffer: "",
      isWindowsShell: isWin,
      isPowershell,
      pendingCr: false,
    };
    this.sessions.set(req.sessionId, session);

    // Swallow async EPIPE/broken-pipe errors if child exits mid-write
    proc.stdin.on("error", () => {});

    const outDecoder = new StringDecoder("utf8");
    const errDecoder = new StringDecoder("utf8");
    const normalizeCrLf = createCrLfNormalizer();

    proc.stdout.on("data", (chunk: Buffer) => {
      if (this.sessions.get(req.sessionId) !== session) return;
      const text = outDecoder.write(chunk);
      if (text) this.emit({ type: "data", sessionId: req.sessionId, data: normalizeCrLf(text, "out") });
    });

    proc.stderr.on("data", (chunk: Buffer) => {
      if (this.sessions.get(req.sessionId) !== session) return;
      const text = errDecoder.write(chunk);
      if (text) this.emit({ type: "data", sessionId: req.sessionId, data: normalizeCrLf(text, "err") });
    });

    proc.on("error", (err) => {
      if (this.sessions.get(req.sessionId) !== session) return;
      this.sessions.delete(req.sessionId);
      this.emit({ type: "error", sessionId: req.sessionId, message: err.message });
      this.emit({ type: "exit", sessionId: req.sessionId, code: -1 });
    });

    proc.on("close", (code) => {
      const remOut = outDecoder.end();
      const remErr = errDecoder.end();
      if (this.sessions.get(req.sessionId) !== session) return;
      if (remOut) this.emit({ type: "data", sessionId: req.sessionId, data: normalizeCrLf(remOut, "out") });
      if (remErr) this.emit({ type: "data", sessionId: req.sessionId, data: normalizeCrLf(remErr, "err") });
      this.sessions.delete(req.sessionId);
      this.emit({ type: "exit", sessionId: req.sessionId, code });
    });

    const label = isWin ? `${bin} (Local)` : `${bin}`;
    const safeCwd = stripControlChars(cwd);
    const cwdUri = safeCwd.replace(/\\/g, "/");
    const banner =
      `\x1b[1;92m● Terminvox Local Shell\x1b[0m \x1b[90m·\x1b[0m \x1b[1;96m${stripControlChars(label)}\x1b[0m\r\n` +
      `\x1b[90mНачальная директория:\x1b[0m \x1b[1;94m${safeCwd}\x1b[0m\r\n` +
      `\x1b]7;file://localhost/${encodeURI(cwdUri)}\x07`;
    this.emit({
      type: "data",
      sessionId: req.sessionId,
      data: banner,
    });
    const writeStdin = (chunk: string) => {
      if (!proc.killed && proc.stdin.writable) {
        proc.stdin.write(chunk);
      }
    };
    if (isPowershell) {
      // Trigger PowerShell's own interactive prompt cleanly once after banner
      writeStdin("\n");
    }

    return {
      sessionId: req.sessionId,
      kind: "local",
      osHint: process.platform,
      cwd,
      initialBuffer: banner,
    };
  }

  write(sessionId: string, data: string): boolean {
    const s = this.sessions.get(sessionId);
    if (!s || s.proc.killed || !s.proc.stdin.writable) return false;

    const safeWrite = (chunk: string): boolean => {
      if (s.proc.killed || !s.proc.stdin.writable) return false;
      try {
        s.proc.stdin.write(chunk);
        return true;
      } catch {
        return false;
      }
    };

    if (!s.isWindowsShell) {
      return safeWrite(data);
    }

    // Strip terminal escape sequences (arrows, function keys) so pipe-mode lineBuffer stays clean
    const stripped = data.replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1bO[ -~]?/g, "");
    const chars = Array.from(stripped);

    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i];
      if (ch === "\r") {
        s.pendingCr = true;
        const line = s.lineBuffer;
        s.lineBuffer = "";
        this.emit({ type: "data", sessionId, data: "\r\n" });
        safeWrite(line + "\n");
      } else if (ch === "\n") {
        if (s.pendingCr) {
          s.pendingCr = false;
          continue;
        }
        const line = s.lineBuffer;
        s.lineBuffer = "";
        this.emit({ type: "data", sessionId, data: "\r\n" });
        safeWrite(line + "\n");
      } else if (ch === "\x7f" || ch === "\b") {
        s.pendingCr = false;
        const bufChars = Array.from(s.lineBuffer);
        if (bufChars.length > 0) {
          bufChars.pop();
          s.lineBuffer = bufChars.join("");
          this.emit({ type: "data", sessionId, data: "\b \b" });
        }
      } else if (ch === "\x15") {
        s.pendingCr = false;
        const len = Array.from(s.lineBuffer).length;
        if (len > 0) {
          this.emit({ type: "data", sessionId, data: "\b \b".repeat(len) });
          s.lineBuffer = "";
        }
      } else if (ch === "\x03") {
        s.pendingCr = false;
        s.lineBuffer = "";
        this.emit({ type: "data", sessionId, data: "^C\r\n" });
        safeWrite("\n");
      } else if (ch >= " " && s.lineBuffer.length < MAX_LINE_BUFFER_CHARS) {
        s.pendingCr = false;
        s.lineBuffer += ch;
        this.emit({ type: "data", sessionId, data: ch });
      } else {
        s.pendingCr = false;
      }
    }
    return true;
  }

  close(sessionId: string): boolean {
    const s = this.sessions.get(sessionId);
    if (!s) return false;
    this.sessions.delete(sessionId);
    try {
      s.proc.stdin.end();
    } catch {
      // Ignore
    }
    if (process.platform === "win32") {
      try {
        s.proc.kill();
      } catch {
        // Ignore
      }
      if (s.proc.pid) {
        try {
          const killer = spawn("taskkill", ["/PID", String(s.proc.pid), "/T", "/F"], {
            stdio: "ignore",
            windowsHide: true,
          });
          killer.on("error", () => {});
          killer.unref();
        } catch {
          // Ignore
        }
      }
    } else {
      try {
        s.proc.kill("SIGHUP");
      } catch {
        // Ignore
      }
      const escalate = setTimeout(() => {
        if (s.proc.exitCode === null) {
          try {
            s.proc.kill("SIGKILL");
          } catch {
            // Ignore
          }
        }
      }, 1000);
      escalate.unref?.();
    }
    return true;
  }

  closeAll(): void {
    for (const id of Array.from(this.sessions.keys())) {
      this.close(id);
    }
  }
}
