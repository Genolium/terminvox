import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import os from "node:os";
import type { LocalShellRequest, SshSessionInfo, TerminalServerEvent } from "@terminvox/transport";

interface LocalSession {
  id: string;
  proc: ChildProcessWithoutNullStreams;
  lineBuffer: string;
  isWindowsShell: boolean;
}

export class LocalShellManager {
  private sessions = new Map<string, LocalSession>();
  private emit: (ev: TerminalServerEvent) => void;

  constructor(emit: (ev: TerminalServerEvent) => void) {
    this.emit = emit;
  }

  openSession(req: LocalShellRequest): SshSessionInfo {
    const isWin = process.platform === "win32";
    let bin: string;
    let args: string[] = [];

    if (isWin) {
      if (req.shell === "cmd") {
        bin = "cmd.exe";
        args = ["/Q", "/K", "chcp 65001 >nul"];
      } else if (req.shell === "wsl") {
        bin = "wsl.exe";
        args = [];
      } else {
        bin = req.shell === "pwsh" ? "pwsh.exe" : "powershell.exe";
        args = ["-NoLogo", "-NoExit", "-Command", "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8"];
      }
    } else {
      bin = req.shell && req.shell !== "auto" ? req.shell : process.env.SHELL || "/bin/bash";
      args = ["-i"];
    }

    const proc = spawn(bin, args, {
      cwd: req.cwd || os.homedir(),
      env: { ...process.env, TERM: "xterm-256color" },
      windowsHide: true,
    });

    const session: LocalSession = {
      id: req.sessionId,
      proc,
      lineBuffer: "",
      isWindowsShell: isWin,
    };
    this.sessions.set(req.sessionId, session);

    const normalizeCrLf = (text: string) => text.replace(/\r?\n/g, "\r\n");

    proc.stdout.on("data", (chunk: Buffer) => {
      this.emit({ type: "data", sessionId: req.sessionId, data: normalizeCrLf(chunk.toString("utf8")) });
    });

    proc.stderr.on("data", (chunk: Buffer) => {
      this.emit({ type: "data", sessionId: req.sessionId, data: normalizeCrLf(chunk.toString("utf8")) });
    });

    proc.on("error", (err) => {
      this.emit({ type: "error", sessionId: req.sessionId, message: err.message });
    });

    proc.on("close", (code) => {
      this.sessions.delete(req.sessionId);
      this.emit({ type: "exit", sessionId: req.sessionId, code });
    });

    // Emit initial prompt banner
    const label = isWin ? `${bin} (Local)` : `${bin}`;
    this.emit({
      type: "data",
      sessionId: req.sessionId,
      data: `\x1b[32mTerminvox Local Shell\x1b[0m · ${label} · ${req.cwd || os.homedir()}\r\n`,
    });

    return {
      sessionId: req.sessionId,
      kind: "local",
      osHint: process.platform,
    };
  }

  write(sessionId: string, data: string): boolean {
    const s = this.sessions.get(sessionId);
    if (!s) return false;

    if (!s.isWindowsShell) {
      s.proc.stdin.write(data);
      return true;
    }

    // Without ConPTY/PTY, pipe-attached Windows PowerShell doesn't echo typed characters back.
    // Echo printable characters locally to xterm and flush complete lines on Enter.
    for (const ch of data) {
      if (ch === "\r" || ch === "\n") {
        const line = s.lineBuffer;
        s.lineBuffer = "";
        this.emit({ type: "data", sessionId, data: "\r\n" });
        s.proc.stdin.write(line + "\n");
      } else if (ch === "\x7f" || ch === "\b") {
        if (s.lineBuffer.length > 0) {
          s.lineBuffer = s.lineBuffer.slice(0, -1);
          this.emit({ type: "data", sessionId, data: "\b \b" });
        }
      } else if (ch === "\x03") {
        s.lineBuffer = "";
        this.emit({ type: "data", sessionId, data: "^C\r\n" });
        s.proc.stdin.write("\n");
      } else if (ch >= " ") {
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
}
