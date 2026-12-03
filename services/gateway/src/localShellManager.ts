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
}

const ALLOWED_SHELLS = new Set(["auto", "pwsh", "powershell", "cmd", "wsl", "bash", "zsh"]);
const MAX_LINE_BUFFER_CHARS = 65_536;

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
      env: { ...process.env, TERM: "xterm-256color" },
      windowsHide: true,
    });

    const session: LocalSession = {
      id: req.sessionId,
      proc,
      lineBuffer: "",
      isWindowsShell: isWin,
      isPowershell,
    };
    this.sessions.set(req.sessionId, session);

    // Swallow async EPIPE/broken-pipe errors if child exits mid-write
    proc.stdin.on("error", () => {});

    const outDecoder = new StringDecoder("utf8");
    const errDecoder = new StringDecoder("utf8");
    const normalizeCrLf = (text: string) => text.replace(/\r?\n/g, "\r\n");

    proc.stdout.on("data", (chunk: Buffer) => {
      const text = outDecoder.write(chunk);
      if (text) this.emit({ type: "data", sessionId: req.sessionId, data: normalizeCrLf(text) });
    });

    proc.stderr.on("data", (chunk: Buffer) => {
      const text = errDecoder.write(chunk);
      if (text) this.emit({ type: "data", sessionId: req.sessionId, data: normalizeCrLf(text) });
    });

    proc.on("error", (err) => {
      if (this.sessions.get(req.sessionId) !== session) return;
      this.emit({ type: "error", sessionId: req.sessionId, message: err.message });
    });

    proc.on("close", (code) => {
      const remOut = outDecoder.end();
      const remErr = errDecoder.end();
      if (this.sessions.get(req.sessionId) !== session) return;
      if (remOut) this.emit({ type: "data", sessionId: req.sessionId, data: normalizeCrLf(remOut) });
      if (remErr) this.emit({ type: "data", sessionId: req.sessionId, data: normalizeCrLf(remErr) });
      this.sessions.delete(req.sessionId);
      this.emit({ type: "exit", sessionId: req.sessionId, code });
    });

    const label = isWin ? `${bin} (Local)` : `${bin}`;
    const cwdUri = cwd.replace(/\\/g, "/");
    const banner =
      `\x1b[38;5;75m● Terminvox Local Shell\x1b[0m · ${label}\r\n` +
      `\x1b[90mНачальная директория:\x1b[0m \x1b[36m${cwd}\x1b[0m\r\n` +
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

    if (!s.isWindowsShell) {
      s.proc.stdin.write(data);
      return true;
    }

    for (const ch of data) {
      if (ch === "\r" || ch === "\n") {
        const line = s.lineBuffer;
        s.lineBuffer = "";
        this.emit({ type: "data", sessionId, data: "\r\n" });
        if (!s.proc.killed && s.proc.stdin.writable) s.proc.stdin.write(line + "\n");
      } else if (ch === "\x7f" || ch === "\b") {
        if (s.lineBuffer.length > 0) {
          s.lineBuffer = s.lineBuffer.slice(0, -1);
          this.emit({ type: "data", sessionId, data: "\b \b" });
        }
      } else if (ch === "\x15") {
        if (s.lineBuffer.length > 0) {
          this.emit({ type: "data", sessionId, data: "\b \b".repeat(s.lineBuffer.length) });
          s.lineBuffer = "";
        }
      } else if (ch === "\x03") {
        s.lineBuffer = "";
        this.emit({ type: "data", sessionId, data: "^C\r\n" });
        if (!s.proc.killed && s.proc.stdin.writable) s.proc.stdin.write("\n");
      } else if (ch >= " " && s.lineBuffer.length < MAX_LINE_BUFFER_CHARS) {
        s.lineBuffer += ch;
        this.emit({ type: "data", sessionId, data: ch });
      }
    }
    return true;
  }

  close(sessionId: string): boolean {
    const s = this.sessions.get(sessionId);
    if (!s) return false;
    s.proc.kill();
    this.sessions.delete(sessionId);
    return true;
  }

  closeAll(): void {
    for (const id of Array.from(this.sessions.keys())) {
      this.close(id);
    }
  }
}
