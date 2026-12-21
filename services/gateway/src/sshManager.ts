import crypto from "node:crypto";
import type { Readable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { Client, type ClientChannel, type ConnectConfig } from "ssh2";
import type {
  MultiExecItemResult,
  SshConnectRequest,
  SshSessionInfo,
  TerminalServerEvent,
  VoxPulseFleetItem,
  VoxPulseFleetTarget,
  VoxPulseMetrics,
} from "@terminvox/transport";

const MAX_EXEC_OUTPUT_BYTES = 2 * 1024 * 1024;
const MAX_EARLY_BUFFER_BYTES = 64 * 1024;
const MAX_MULTIEXEC_TARGETS = 50;
const MULTIEXEC_CONCURRENCY = 8;
const MAX_FLEET_TARGETS = 25;
const FLEET_CONCURRENCY = 5;

// Two /proc/stat samples 250ms apart give true live CPU% instead of cumulative boot average
const VOXPULSE_PROBE_SCRIPT = [
  "LC_ALL=C; export LC_ALL",
  "echo '===CPU==='",
  "{ read -r _ u1 n1 s1 i1 w1 q1 sq1 _ < /proc/stat && sleep 0.25 && read -r _ u2 n2 s2 i2 w2 q2 sq2 _ < /proc/stat && awk -v u1=\"$u1\" -v n1=\"$n1\" -v s1=\"$s1\" -v i1=\"$i1\" -v w1=\"$w1\" -v q1=\"$q1\" -v sq1=\"$sq1\" -v u2=\"$u2\" -v n2=\"$n2\" -v s2=\"$s2\" -v i2=\"$i2\" -v w2=\"$w2\" -v q2=\"$q2\" -v sq2=\"$sq2\" 'BEGIN{t1=u1+n1+s1+i1+w1+q1+sq1; t2=u2+n2+s2+i2+w2+q2+sq2; dt=t2-t1; di=(i2+w2)-(i1+w1); if(dt>0) printf \"%.1f\\n\", ((dt-di)*100)/dt; else print 0}'; } 2>/dev/null || top -bn1 2>/dev/null | awk '/Cpu\\(s\\)|CPU:/{for(i=1;i<=NF;i++) if($i~/id,?$/) {gsub(/[^0-9.]/,\"\",$(i-1)); if($(i-1)!=\"\") {printf \"%.1f\\n\", 100-$(i-1); exit}}}'",
  "echo '===MEM==='",
  "{ free -m 2>/dev/null | awk '/Mem:/{print $3, $2; ok=1} END{if(!ok) exit 1}'; } || awk '/MemTotal:/{t=int($2/1024)} /MemAvailable:/{a=int($2/1024)} END{if(t>0) print (t-a), t; else print \"0 0\"}' /proc/meminfo 2>/dev/null || echo '0 0'",
  "echo '===DISK==='",
  "df -P / 2>/dev/null | tail -n 1 | awk '{print $5, $6}' || echo '0% /'",
  "echo '===LOAD==='",
  "awk '{print $1, $2, $3}' /proc/loadavg 2>/dev/null || true",
  "echo '===UPTIME==='",
  "uptime -p 2>/dev/null || uptime",
  "echo '===DOCKER==='",
  "docker ps --format '{{.Names}}|{{.Status}}|{{.Image}}' 2>/dev/null | head -n 8 || true",
].join("; ");

export function parseVoxPulseOutput(stdout: string): VoxPulseMetrics {
  const lines = stdout.split(/\r?\n/);
  let section = "";
  let cpuPercent = 0;
  let cpuParsed = false;
  let memUsedMb = 0;
  let memTotalMb = 0;
  let diskUsedPercent = 0;
  let diskMount = "/";
  let loadAvg: string | undefined;
  let uptimeText = "";
  const containers: Array<{ name: string; status: string; image: string }> = [];

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("===") && line.endsWith("===")) {
      section = line;
      continue;
    }
    if (section === "===CPU===" && !cpuParsed) {
      const val = Number.parseFloat(line);
      if (Number.isFinite(val)) {
        cpuPercent = Math.max(0, Math.min(100, val));
        cpuParsed = true;
      }
    } else if (section === "===MEM===") {
      const parts = line.split(/\s+/);
      memUsedMb = Number.parseInt(parts[0] ?? "0", 10) || 0;
      memTotalMb = Number.parseInt(parts[1] ?? "0", 10) || 0;
    } else if (section === "===DISK===") {
      const parts = line.split(/\s+/);
      diskUsedPercent = Number.parseInt((parts[0] ?? "0").replace("%", ""), 10) || 0;
      diskMount = parts[1] ?? "/";
    } else if (section === "===LOAD===" && !loadAvg) {
      loadAvg = line.slice(0, 64);
    } else if (section === "===UPTIME===") {
      uptimeText = line;
    } else if (section === "===DOCKER===") {
      const [name, status, image] = line.split("|");
      if (name) containers.push({ name, status: status || "", image: image || "" });
    }
  }

  return {
    cpuPercent,
    memUsedMb,
    memTotalMb,
    diskUsedPercent,
    diskMount,
    uptimeText: uptimeText || "running",
    ...(loadAvg ? { loadAvg } : {}),
    containers,
    collectedAt: Date.now(),
  };
}

// Reject CR/LF/control chars strictly by matching only spaces [ ] instead of \s
export const OPENSSH_PUBKEY_RE =
  /^(ssh-(?:ed25519|rsa|dss)|ecdsa-sha2-nistp(?:256|384|521)|sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com)[ ]+[A-Za-z0-9+/=]{16,16384}(?:[ ]+[A-Za-z0-9._@+\- ]{1,128})?$/;

export function isValidOpenSshPublicKey(raw: string): boolean {
  const trimmed = raw.trim();
  return !/[\r\n\0]/.test(trimmed) && OPENSSH_PUBKEY_RE.test(trimmed);
}

function stripTerminalControlChars(raw: string): string {
  return raw.replace(/[\x00-\x1f\x7f\x80-\x9f]/g, "");
}

function closeClientList(clients: Client[]): void {
  for (let i = clients.length - 1; i >= 0; i--) {
    try {
      clients[i].end();
    } catch {
      // Ignore
    }
  }
}

export interface ManagedSshSession {
  id: string;
  generation: number;
  client: Client;
  jumpClients: Client[];
  stream: ClientChannel;
  fingerprintSha256: string;
  keyType: string;
  osHint?: string;
}

export class SshHostKeyError extends Error {
  readonly code: "HOST_KEY_UNKNOWN" | "HOST_KEY_MISMATCH";
  readonly fingerprintSha256: string;

  constructor(code: "HOST_KEY_UNKNOWN" | "HOST_KEY_MISMATCH", fingerprintSha256: string, message: string) {
    super(message);
    this.code = code;
    this.fingerprintSha256 = fingerprintSha256;
  }
}

function parseOpenSshKeyType(raw: Buffer): string {
  if (raw.length < 8) return "ssh-host-key";
  const algLen = raw.readUInt32BE(0);
  if (algLen === 0 || algLen > 64 || 4 + algLen > raw.length) return "ssh-host-key";
  const alg = raw.subarray(4, 4 + algLen).toString("ascii");
  return /^[a-z0-9@._-]+$/i.test(alg) ? alg : "ssh-host-key";
}

export function sanitizeShellEnv(envVars?: Record<string, string>): Record<string, string> | undefined {
  if (!envVars || typeof envVars !== "object") return undefined;
  const out: Record<string, string> = {};
  let count = 0;
  for (const [k, v] of Object.entries(envVars)) {
    if (count >= 128) break;
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) continue;
    if (typeof v !== "string" || v.length > 4096 || /[\r\n\0]/.test(v)) continue;
    out[k] = v;
    count += 1;
  }
  return count > 0 ? out : undefined;
}

export function buildSshClientConfig(
  host: SshConnectRequest["host"],
  onHostKeySeen: (fp: string, keyType: string) => void
): ConnectConfig {
  const rawKeepAlive = Number(host.keepAliveSec);
  const clampedKeepAlive = Number.isFinite(rawKeepAlive)
    ? Math.max(0, Math.min(3600, Math.round(rawKeepAlive)))
    : 15;
  const pinnedAddress = (host as { connectAddress?: string }).connectAddress;
  const cfg: ConnectConfig = {
    host: pinnedAddress || host.address,
    port: host.port || 22,
    username: host.username,
    readyTimeout: 15000,
    keepaliveInterval: clampedKeepAlive * 1000,
    keepaliveCountMax: 4,
    tryKeyboard: Boolean(host.password),
    hostVerifier: (keyHashOrBuffer: unknown) => {
      const raw = Buffer.isBuffer(keyHashOrBuffer)
        ? keyHashOrBuffer
        : Buffer.from(String(keyHashOrBuffer), "hex");
      const digest = crypto.createHash("sha256").update(raw).digest("base64").replace(/=+$/, "");
      const fp = `SHA256:${digest}`;
      onHostKeySeen(fp, parseOpenSshKeyType(raw));

      if (host.expectedFingerprintSha256) {
        return fp === host.expectedFingerprintSha256;
      }
      return host.trustOnFirstUse !== false;
    },
  };

  if (host.privateKeyPem) {
    cfg.privateKey = host.privateKeyPem;
    if (host.passphrase) cfg.passphrase = host.passphrase;
  }
  if (host.password) {
    cfg.password = host.password;
  }
  if (host.agentForwarding) {
    cfg.agentForward = true;
  }

  if (host.legacyKex) {
    cfg.algorithms = {
      kex: [
        "curve25519-sha256",
        "ecdh-sha2-nistp256",
        "diffie-hellman-group14-sha256",
        "diffie-hellman-group14-sha1",
        "diffie-hellman-group1-sha1",
      ],
      cipher: [
        "aes128-gcm@openssh.com",
        "aes256-gcm@openssh.com",
        "aes128-ctr",
        "aes256-ctr",
        "aes128-cbc",
        "3des-cbc",
      ],
      serverHostKey: [
        "ssh-ed25519",
        "ecdsa-sha2-nistp256",
        "rsa-sha2-512",
        "rsa-sha2-256",
        "ssh-rsa",
      ],
    };
  }

  return cfg;
}

export async function connectSshClient(
  host: SshConnectRequest["host"],
  depth = 0
): Promise<{ client: Client; jumpClients: Client[]; fingerprintSha256: string; keyType: string }> {
  if (depth > 3) {
    throw new Error("Jump host chain depth exceeded (max 3 hops)");
  }
  const jumpClients: Client[] = [];
  let sockStream: NodeJS.ReadWriteStream | undefined;

  if (host.jumpHost) {
    const jumpConn = await connectSshClient(
      {
        ...host.jumpHost,
        trustOnFirstUse: host.jumpHost.expectedFingerprintSha256 ? false : host.jumpHost.trustOnFirstUse !== false,
      },
      depth + 1
    );
    jumpClients.push(...jumpConn.jumpClients, jumpConn.client);
    try {
      sockStream = await new Promise<NodeJS.ReadWriteStream>((resolve, reject) => {
        let forwardSettled = false;
        const onJumpClose = () => {
          if (forwardSettled) return;
          forwardSettled = true;
          clearTimeout(jumpTimer);
          reject(new Error("JumpHost connection closed during forwardOut"));
        };
        const jumpTimer = setTimeout(() => {
          if (forwardSettled) return;
          forwardSettled = true;
          jumpConn.client.off("close", onJumpClose);
          reject(new Error("JumpHost forwardOut timed out after 15s"));
        }, 15_000);
        jumpTimer.unref?.();
        jumpConn.client.once("close", onJumpClose);
        try {
          jumpConn.client.forwardOut("127.0.0.1", 0, host.address, host.port || 22, (err, stream) => {
            clearTimeout(jumpTimer);
            jumpConn.client.off("close", onJumpClose);
            if (forwardSettled) {
              if (stream) {
                try {
                  stream.destroy();
                } catch {
                  // Ignore
                }
              }
              return;
            }
            forwardSettled = true;
            if (err) reject(err);
            else resolve(stream);
          });
        } catch (err) {
          clearTimeout(jumpTimer);
          jumpConn.client.off("close", onJumpClose);
          if (!forwardSettled) {
            forwardSettled = true;
            reject(err);
          }
        }
      });
    } catch (err) {
      closeClientList(jumpClients);
      throw err;
    }
  }

  return await new Promise((resolve, reject) => {
    const client = new Client();
    let seenFp = "";
    let seenType = "ssh-ed25519";
    let settled = false;

    const cleanupFailure = (err: Error) => {
      if (settled) return;
      settled = true;
      try {
        (sockStream as { destroy?: () => void } | undefined)?.destroy?.();
      } catch {
        // Ignore
      }
      try {
        client.end();
      } catch {
        // Ignore
      }
      closeClientList(jumpClients);
      reject(err);
    };

    const cfg = buildSshClientConfig(host, (fp, kt) => {
      seenFp = fp;
      seenType = kt;
    });
    if (sockStream) {
      cfg.sock = sockStream as unknown as Readable;
    }

    let kbPassword: string | undefined = host.password;
    const onKeyboardInteractive = (
      _name: string,
      _instr: string,
      _lang: string,
      prompts: Array<{ prompt: string; echo: boolean }>,
      finish: (responses: string[]) => void
    ) => {
      finish(prompts.map(() => kbPassword ?? ""));
    };
    (client as unknown as NodeJS.EventEmitter).on("keyboard-interactive", onKeyboardInteractive);

    client.on("ready", () => {
      kbPassword = undefined;
      (client as unknown as NodeJS.EventEmitter).removeListener("keyboard-interactive", onKeyboardInteractive);
      if (settled) return;
      settled = true;
      resolve({ client, jumpClients, fingerprintSha256: seenFp, keyType: seenType });
    });

    client.on("close", () => {
      if (!settled) {
        cleanupFailure(new Error(`SSH connection closed before ready (${host.address}:${host.port || 22})`));
      }
    });

    client.on("end", () => {
      if (!settled) {
        cleanupFailure(new Error(`SSH connection ended before ready (${host.address}:${host.port || 22})`));
      }
    });

    client.on("error", (err) => {
      if (settled) return;
      if (err.message.toLowerCase().includes("verification failed")) {
        const code = host.expectedFingerprintSha256 ? "HOST_KEY_MISMATCH" : "HOST_KEY_UNKNOWN";
        cleanupFailure(
          new SshHostKeyError(
            code,
            seenFp,
            code === "HOST_KEY_MISMATCH"
              ? `Host key mismatch for ${host.address}:${host.port}. Expected ${host.expectedFingerprintSha256}, got ${seenFp}`
              : `Unknown host key ${seenFp} for ${host.address}:${host.port}`
          )
        );
        return;
      }
      cleanupFailure(err);
    });

    try {
      client.connect(cfg);
    } catch (err) {
      cleanupFailure(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

export function execSshCommand(
  client: Client,
  command: string,
  timeoutMs = 12000
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const safeTimeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 12000;
  return new Promise((resolve, reject) => {
    const outDecoder = new StringDecoder("utf8");
    const errDecoder = new StringDecoder("utf8");
    let stdout = "";
    let stderr = "";
    let outBytes = 0;
    let errBytes = 0;
    let settled = false;
    let activeStream: ClientChannel | undefined;

    const finishError = (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      client.off("close", onClientClose);
      try {
        activeStream?.close();
        activeStream?.destroy();
      } catch {
        // Ignore
      }
      reject(err);
    };

    const onClientClose = () => finishError(new Error("SSH client closed during command execution"));
    client.on("close", onClientClose);

    const timer = setTimeout(() => {
      finishError(new Error(`Command timed out after ${safeTimeout}ms`));
    }, safeTimeout);
    timer.unref?.();

    client.exec(command, (err, stream) => {
      if (settled) {
        if (stream) {
          try {
            stream.close();
            stream.destroy();
          } catch {
            // Ignore
          }
        }
        return;
      }
      if (err) {
        finishError(err);
        return;
      }
      activeStream = stream;

      stream.on("data", (chunk: Buffer) => {
        if (outBytes < MAX_EXEC_OUTPUT_BYTES) {
          outBytes += chunk.length;
          stdout += outDecoder.write(chunk);
        }
      });
      stream.stderr.on("data", (chunk: Buffer) => {
        if (errBytes < MAX_EXEC_OUTPUT_BYTES) {
          errBytes += chunk.length;
          stderr += errDecoder.write(chunk);
        }
      });
      stream.on("error", (streamErr: Error) => {
        finishError(streamErr);
      });
      stream.on("close", (code: number | null, signal?: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        client.off("close", onClientClose);
        if (outBytes < MAX_EXEC_OUTPUT_BYTES) stdout += outDecoder.end();
        else outDecoder.end();
        if (errBytes < MAX_EXEC_OUTPUT_BYTES) stderr += errDecoder.end();
        else errDecoder.end();
        resolve({ exitCode: code ?? (signal ? 128 : 0), stdout, stderr });
      });
    });
  });
}

export class SshManager {
  private sessions = new Map<string, ManagedSshSession>();
  private generationSeq = 0;
  private latestGeneration = new Map<string, number>();
  private inFlightConnects = new Map<string, number>();
  private emit: (ev: TerminalServerEvent) => void;

  constructor(emit: (ev: TerminalServerEvent) => void) {
    this.emit = emit;
  }

  getSession(sessionId: string): ManagedSshSession | undefined {
    return this.sessions.get(sessionId);
  }

  async openSession(req: SshConnectRequest): Promise<SshSessionInfo> {
    if (typeof req.sessionId !== "string" || !req.sessionId.trim() || req.sessionId.length > 128) {
      throw new Error("Invalid SSH sessionId");
    }
    if (this.sessions.has(req.sessionId)) {
      this.close(req.sessionId);
    }
    const gen = ++this.generationSeq;
    this.latestGeneration.set(req.sessionId, gen);
    this.inFlightConnects.set(req.sessionId, (this.inFlightConnects.get(req.sessionId) ?? 0) + 1);

    let managed: ManagedSshSession;
    let rttMs: number;
    let fingerprintSha256: string;
    let keyType: string;
    let cwd = "~";
    let osHint: string | undefined;
    try {
      const start = Date.now();
      const conn = await connectSshClient(req.host);
      const { client, jumpClients } = conn;
      fingerprintSha256 = conn.fingerprintSha256;
      keyType = conn.keyType;

      // If a newer openSession or close() superseded us while connecting, abort cleanly
      if (this.latestGeneration.get(req.sessionId) !== gen) {
        client.end();
        closeClientList(jumpClients);
        throw new Error("SSH session was closed or superseded during connect");
      }
      rttMs = Date.now() - start;

      try {
        const probe = await execSshCommand(
          client,
          "printf '__TVX_CWD__=%s\\n__TVX_OS__=%s\\n' \"$(pwd 2>/dev/null || echo ~)\" \"$(uname -sr 2>/dev/null || true)\"",
          2500
        );
        if (probe.exitCode === 0 && probe.stdout.includes("__TVX_CWD__=")) {
          const cwdMatch = probe.stdout.match(/^__TVX_CWD__=(.+)$/m);
          if (cwdMatch?.[1]?.trim()) cwd = cwdMatch[1].trim();
          const osMatch = probe.stdout.match(/^__TVX_OS__=(.+)$/m);
          if (osMatch?.[1]?.trim()) osHint = osMatch[1].trim();
        }
      } catch {
        // Fallback safely when remote exec channel is restricted
      }

      if (this.latestGeneration.get(req.sessionId) !== gen) {
        client.end();
        closeClientList(jumpClients);
        throw new Error("SSH session was closed or superseded during probe");
      }

      let stream: ClientChannel;
      try {
        const safeEnv = sanitizeShellEnv(req.host.envVars);
        stream = await new Promise<ClientChannel>((resolve, reject) => {
          let shellSettled = false;
          const onClientClose = () => {
            if (shellSettled) return;
            shellSettled = true;
            clearTimeout(shellTimer);
            reject(new Error("SSH connection closed before shell channel opened"));
          };
          const shellTimer = setTimeout(() => {
            if (shellSettled) return;
            shellSettled = true;
            client.off("close", onClientClose);
            reject(new Error("SSH shell channel timed out after 15s"));
          }, 15_000);
          shellTimer.unref?.();
          client.once("close", onClientClose);
          const winOpts = {
            term: "xterm-256color",
            cols: req.cols ?? 120,
            rows: req.rows ?? 34,
          };
          const onShell = (err: Error | undefined, channel: ClientChannel) => {
            clearTimeout(shellTimer);
            client.off("close", onClientClose);
            if (shellSettled) {
              if (channel) {
                try {
                  channel.end();
                } catch {
                  // Ignore
                }
              }
              return;
            }
            shellSettled = true;
            if (err) reject(err);
            else resolve(channel);
          };
          if (safeEnv) {
            client.shell(winOpts, { env: safeEnv }, onShell);
          } else {
            client.shell(winOpts, onShell);
          }
        });
      } catch (err) {
        try {
          client.end();
        } catch {
          // Ignore
        }
        closeClientList(jumpClients);
        throw err;
      }

      if (this.latestGeneration.get(req.sessionId) !== gen) {
        try {
          stream.end();
        } catch {
          // Ignore
        }
        client.end();
        closeClientList(jumpClients);
        throw new Error("SSH session was closed or superseded");
      }

      managed = {
        id: req.sessionId,
        generation: gen,
        client,
        jumpClients,
        stream,
        fingerprintSha256,
        keyType,
        osHint,
      };
      this.sessions.set(req.sessionId, managed);
    } finally {
      const remaining = (this.inFlightConnects.get(req.sessionId) ?? 1) - 1;
      if (remaining <= 0) {
        this.inFlightConnects.delete(req.sessionId);
        this.latestGeneration.delete(req.sessionId);
      } else {
        this.inFlightConnects.set(req.sessionId, remaining);
      }
    }

    const { client, jumpClients, stream } = managed;

    // Stateful StringDecoders prevent multi-byte UTF-8 glyphs from corrupting at TCP chunk boundaries
    const outDecoder = new StringDecoder("utf8");
    const errDecoder = new StringDecoder("utf8");

    const safeUser = stripTerminalControlChars(req.host.username);
    const safeAddr = stripTerminalControlChars(req.host.address);
    const safeOs = osHint ? stripTerminalControlChars(osHint) : "";
    const safeCwd = stripTerminalControlChars(cwd);
    const escPath = safeCwd.startsWith("/") ? safeCwd : "/";
    const oscHost = safeAddr.includes(":") && !safeAddr.startsWith("[") ? `[${safeAddr}]` : safeAddr;
    const oscPath = encodeURI(escPath).replace(/[?#]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
    const banner =
      `\x1b[1;92m● Terminvox SSH\x1b[0m \x1b[90m·\x1b[0m \x1b[1;95m${safeUser}\x1b[90m@\x1b[1;96m${safeAddr}\x1b[90m:${req.host.port || 22}\x1b[0m` +
      `${safeOs ? ` \x1b[90m·\x1b[0m \x1b[33m${safeOs}\x1b[0m` : ""} \x1b[90m·\x1b[0m \x1b[93m${rttMs} мс\x1b[0m\r\n` +
      `\x1b[90mНачальная директория:\x1b[0m \x1b[1;94m${safeCwd}\x1b[0m\r\n` +
      `\x1b]7;file://${oscHost}${oscPath}\x07`;

    const earlyChunks: string[] = [banner];
    let earlyBytes = banner.length;
    let capturingInitial = true;
    this.emit({ type: "data", sessionId: req.sessionId, data: banner });

    const recordEarly = (text: string) => {
      if (!capturingInitial || earlyBytes >= MAX_EARLY_BUFFER_BYTES) return;
      earlyChunks.push(text);
      earlyBytes += text.length;
    };

    const isCurrent = () => this.sessions.get(req.sessionId) === managed;

    stream.on("data", (chunk: Buffer) => {
      if (!isCurrent()) return;
      const text = outDecoder.write(chunk);
      if (text) {
        recordEarly(text);
        this.emit({ type: "data", sessionId: req.sessionId, data: text });
      }
    });

    stream.stderr.on("data", (chunk: Buffer) => {
      if (!isCurrent()) return;
      const text = errDecoder.write(chunk);
      if (text) {
        recordEarly(text);
        this.emit({ type: "data", sessionId: req.sessionId, data: text });
      }
    });

    let exitCode: number | null = 0;
    stream.on("exit", (code: number | null, signal?: string) => {
      if (typeof code === "number") exitCode = code;
      else if (signal) exitCode = 128;
    });

    let finalized = false;
    const finalize = () => {
      if (finalized) return;
      finalized = true;
      if (this.latestGeneration.get(req.sessionId) === gen) {
        this.latestGeneration.delete(req.sessionId);
      }
      const wasCurrent = this.sessions.get(req.sessionId) === managed;
      const remOut = outDecoder.end();
      const remErr = errDecoder.end();
      if (wasCurrent) {
        if (remOut) this.emit({ type: "data", sessionId: req.sessionId, data: remOut });
        if (remErr) this.emit({ type: "data", sessionId: req.sessionId, data: remErr });
        this.sessions.delete(req.sessionId);
      }
      try {
        client.end();
      } catch {
        // Ignore
      }
      closeClientList(jumpClients);
      if (wasCurrent) {
        this.emit({ type: "exit", sessionId: req.sessionId, code: exitCode });
      }
    };

    stream.on("error", (err: Error) => {
      if (isCurrent()) {
        this.emit({ type: "error", sessionId: req.sessionId, message: err.message });
      }
      finalize();
    });
    stream.on("close", finalize);
    client.on("close", finalize);

    client.on("error", (err) => {
      if (isCurrent()) {
        this.emit({ type: "error", sessionId: req.sessionId, message: err.message });
      }
    });

    // Brief capture window so fast MOTD / initial shell prompt is included in initialBuffer
    await new Promise((r) => setTimeout(r, 90));
    capturingInitial = false;

    return {
      sessionId: req.sessionId,
      kind: "ssh",
      fingerprintSha256,
      keyType,
      rttMs,
      osHint,
      cwd,
      initialBuffer: earlyChunks.join(""),
    };
  }

  write(sessionId: string, data: string): boolean {
    const s = this.sessions.get(sessionId);
    if (!s || s.stream.destroyed) return false;
    try {
      s.stream.write(data);
      return true;
    } catch {
      return false;
    }
  }

  resize(sessionId: string, cols: number, rows: number): void {
    const s = this.sessions.get(sessionId);
    if (!s || s.stream.destroyed) return;
    const safeCols = Math.max(1, Math.min(500, Math.round(cols) || 80));
    const safeRows = Math.max(1, Math.min(200, Math.round(rows) || 24));
    try {
      s.stream.setWindow(safeRows, safeCols, 0, 0);
    } catch {
      // Ignore closed-channel resize error
    }
  }

  close(sessionId: string): boolean {
    if (this.inFlightConnects.has(sessionId)) {
      this.latestGeneration.set(sessionId, ++this.generationSeq);
    }
    const s = this.sessions.get(sessionId);
    if (!s) return false;
    this.sessions.delete(sessionId);
    try {
      s.stream.end();
    } catch {
      // Ignore
    }
    try {
      s.client.end();
    } catch {
      // Ignore
    }
    closeClientList(s.jumpClients);
    return true;
  }

  closeAll(): void {
    for (const id of Array.from(this.sessions.keys())) {
      this.close(id);
    }
  }

  async copyPublicKey(host: SshConnectRequest["host"], publicKey: string): Promise<void> {
    const trimmed = publicKey.trim();
    if (/[\r\n\0]/.test(trimmed) || !OPENSSH_PUBKEY_RE.test(trimmed)) {
      throw new Error("Некорректный формат публичного OpenSSH-ключа (отклонено во избежание инъекции).");
    }
    const { client, jumpClients } = await connectSshClient(host);
    try {
      const cmd = `mkdir -p ~/.ssh && chmod 700 ~/.ssh && touch ~/.ssh/authorized_keys && { grep -qxF -- '${trimmed}' ~/.ssh/authorized_keys 2>/dev/null || { [ ! -s ~/.ssh/authorized_keys ] || [ -z "$(tail -c 1 ~/.ssh/authorized_keys)" ] || printf '\\n' >> ~/.ssh/authorized_keys; printf '%s\\n' '${trimmed}' >> ~/.ssh/authorized_keys; }; } && chmod 600 ~/.ssh/authorized_keys`;
      const res = await execSshCommand(client, cmd);
      if (res.exitCode !== 0) {
        throw new Error(res.stderr || `ssh-copy-id failed with exit ${res.exitCode}`);
      }
    } finally {
      client.end();
      closeClientList(jumpClients);
    }
  }

  async runMultiExec(
    targets: Array<{ hostId: string; label: string; host: SshConnectRequest["host"] }>,
    command: string
  ): Promise<MultiExecItemResult[]> {
    const bounded = targets.slice(0, MAX_MULTIEXEC_TARGETS);
    const results: MultiExecItemResult[] = new Array(bounded.length);
    let nextIdx = 0;

    const worker = async () => {
      while (nextIdx < bounded.length) {
        const idx = nextIdx++;
        const t = bounded[idx];
        const started = Date.now();
        try {
          const { client, jumpClients } = await connectSshClient(t.host);
          try {
            const res = await execSshCommand(client, command, 20000);
            results[idx] = {
              hostId: t.hostId,
              label: t.label,
              exitCode: res.exitCode,
              stdout: res.stdout,
              stderr: res.stderr,
              durationMs: Date.now() - started,
            };
          } finally {
            client.end();
            closeClientList(jumpClients);
          }
        } catch (err) {
          results[idx] = {
            hostId: t.hostId,
            label: t.label,
            exitCode: -1,
            stdout: "",
            stderr: "",
            durationMs: Date.now() - started,
            error: err instanceof Error ? err.message : String(err),
          };
        }
      }
    };

    const poolSize = Math.min(MULTIEXEC_CONCURRENCY, bounded.length);
    await Promise.all(Array.from({ length: poolSize }, () => worker()));
    return results;
  }

  async fetchVoxPulse(sessionId: string): Promise<VoxPulseMetrics> {
    const s = this.sessions.get(sessionId);
    if (!s) {
      throw new Error("Active SSH session not found for VoxPulse telemetry");
    }
    const res = await execSshCommand(s.client, VOXPULSE_PROBE_SCRIPT, 7000);
    return parseVoxPulseOutput(res.stdout);
  }

  async fetchVoxPulseFleet(targets: VoxPulseFleetTarget[]): Promise<VoxPulseFleetItem[]> {
    const bounded = targets.slice(0, MAX_FLEET_TARGETS);
    const items: VoxPulseFleetItem[] = new Array(bounded.length);
    let nextIdx = 0;

    const worker = async () => {
      while (nextIdx < bounded.length) {
        const idx = nextIdx++;
        const t = bounded[idx];
        const started = Date.now();
        const existing = t.sessionId ? this.sessions.get(t.sessionId) : undefined;
        if (existing) {
          try {
            const res = await execSshCommand(existing.client, VOXPULSE_PROBE_SCRIPT, 7000);
            items[idx] = {
              hostId: t.hostId,
              label: t.label,
              sessionId: t.sessionId,
              source: "session",
              ok: true,
              rttMs: Math.max(0, Date.now() - started),
              metrics: parseVoxPulseOutput(res.stdout),
            };
          } catch (err) {
            items[idx] = {
              hostId: t.hostId,
              label: t.label,
              sessionId: t.sessionId,
              source: "session",
              ok: false,
              rttMs: Math.max(0, Date.now() - started),
              error: err instanceof Error ? err.message : String(err),
            };
          }
          continue;
        }
        if (!t.host) {
          items[idx] = {
            hostId: t.hostId,
            label: t.label,
            sessionId: t.sessionId,
            source: "session",
            ok: false,
            rttMs: Math.max(0, Date.now() - started),
            error: "Active SSH session not found for VoxPulse telemetry",
          };
          continue;
        }
        try {
          const { client, jumpClients } = await connectSshClient(t.host);
          try {
            const res = await execSshCommand(client, VOXPULSE_PROBE_SCRIPT, 7000);
            items[idx] = {
              hostId: t.hostId,
              label: t.label,
              source: "ephemeral",
              ok: true,
              rttMs: Math.max(0, Date.now() - started),
              metrics: parseVoxPulseOutput(res.stdout),
            };
          } finally {
            client.end();
            closeClientList(jumpClients);
          }
        } catch (err) {
          items[idx] = {
            hostId: t.hostId,
            label: t.label,
            source: "ephemeral",
            ok: false,
            rttMs: Math.max(0, Date.now() - started),
            error: err instanceof Error ? err.message : String(err),
          };
        }
      }
    };

    const poolSize = Math.min(FLEET_CONCURRENCY, bounded.length);
    await Promise.all(Array.from({ length: poolSize }, () => worker()));
    return items;
  }
}
