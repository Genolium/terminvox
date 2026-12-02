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
}

const ALLOWED_SHELLS = new Set(["auto", "pwsh", "powershell", "cmd", "wsl", "bash", "zsh"]);

export class LocalShellManager {
  private sessions = new Map<string, LocalSession>();
  private emit: (ev: TerminalServerEvent) => void;

  constructor(emit: (ev: TerminalServerEvent) => void) {
    this.emit = emit;
  }

  openSession(req: LocalShellRequest): SshSessionInfo {
    const requestedShell = req.shell || "auto";
    if (!ALLOWED_SHELLS.has(requestedShell)) {
      throw new Error(`Недопустимый профиль шелла: ${requestedShell}`);
    }

    const isWin = process.platform === "win32";
    let bin: string;
    let args: string[] = [];

    if (isWin) {
      if (requestedShell === "cmd") {
        bin = "cmd.exe";
        args = ["/Q", "/K", "chcp 65001 >nul"];
      } else if (requestedShell === "wsl") {
        bin = "wsl.exe";
        args = [];
      } else {
        bin = requestedShell === "pwsh" ? "pwsh.exe" : "powershell.exe";
        args = ["-NoLogo", "-NoExit", "-Command", "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8"];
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
    };
    this.sessions.set(req.sessionId, session);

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
      this.emit({ type: "error", sessionId: req.sessionId, message: err.message });
    });

    proc.on("close", (code) => {
      const remOut = outDecoder.end();
      const remErr = errDecoder.end();
      if (remOut) this.emit({ type: "data", sessionId: req.sessionId, data: normalizeCrLf(remOut) });
      if (remErr) this.emit({ type: "data", sessionId: req.sessionId, data: normalizeCrLf(remErr) });
      this.sessions.delete(req.sessionId);
      this.emit({ type: "exit", sessionId: req.sessionId, code });
    });

    const label = isWin ? `${bin} (Local)` : `${bin}`;
    this.emit({
      type: "data",
      sessionId: req.sessionId,
      data: `\x1b[32mTerminvox Local Shell\x1b[0m · ${label} · ${cwd}\r\n`,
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

  closeAll(): void {
    for (const id of Array.from(this.sessions.keys())) {
      this.close(id);
    }
  }
}
