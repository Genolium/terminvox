import crypto from "node:crypto";
import type { Readable } from "node:stream";
import { Client, type ClientChannel, type ConnectConfig } from "ssh2";
import type {
  MultiExecItemResult,
  SshConnectRequest,
  SshSessionInfo,
  TerminalServerEvent,
  VoxPulseMetrics,
} from "@terminvox/transport";

export interface ManagedSshSession {
  id: string;
  client: Client;
  jumpClient?: Client;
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

export function buildSshClientConfig(
  host: SshConnectRequest["host"],
  onHostKeySeen: (fp: string, keyType: string) => void
): ConnectConfig {
  const cfg: ConnectConfig = {
    host: host.address,
    port: host.port || 22,
    username: host.username,
    readyTimeout: 15000,
    keepaliveInterval: (host.keepAliveSec ?? 15) * 1000,
    keepaliveCountMax: 4,
    hostVerifier: (keyHashOrBuffer: unknown) => {
      const raw = Buffer.isBuffer(keyHashOrBuffer)
        ? keyHashOrBuffer
        : Buffer.from(String(keyHashOrBuffer), "hex");
      const digest = crypto.createHash("sha256").update(raw).digest("base64").replace(/=+$/, "");
      const fp = `SHA256:${digest}`;
      onHostKeySeen(fp, "ssh-host-key");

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
  host: SshConnectRequest["host"]
): Promise<{ client: Client; jumpClient?: Client; fingerprintSha256: string; keyType: string }> {
  let jumpClient: Client | undefined;
  let sockStream: NodeJS.ReadWriteStream | undefined;

  if (host.jumpHost) {
    const jumpConn = await connectSshClient({
      ...host.jumpHost,
      trustOnFirstUse: true,
    });
    jumpClient = jumpConn.client;
    sockStream = await new Promise<NodeJS.ReadWriteStream>((resolve, reject) => {
      jumpClient!.forwardOut("127.0.0.1", 0, host.address, host.port || 22, (err, stream) => {
        if (err) reject(err);
        else resolve(stream);
      });
    });
  }

  return await new Promise((resolve, reject) => {
    const client = new Client();
    let seenFp = "";
    let seenType = "ssh-ed25519";
    let settled = false;

    const cfg = buildSshClientConfig(host, (fp, kt) => {
      seenFp = fp;
      seenType = kt;
    });
    if (sockStream) {
      cfg.sock = sockStream as unknown as Readable;
    }

    client.on("keyboard-interactive", (_name, _instr, _lang, prompts, finish) => {
      finish(prompts.map(() => host.password ?? ""));
    });

    client.on("ready", () => {
      settled = true;
      resolve({ client, jumpClient, fingerprintSha256: seenFp, keyType: seenType });
    });

    client.on("error", (err) => {
      if (settled) return;
      settled = true;
      if (jumpClient) jumpClient.end();

      if (err.message.toLowerCase().includes("verification failed")) {
        const code = host.expectedFingerprintSha256 ? "HOST_KEY_MISMATCH" : "HOST_KEY_UNKNOWN";
        reject(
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
      reject(err);
    });

    client.connect(cfg);
  });
}

export function execSshCommand(
  client: Client,
  command: string,
  timeoutMs = 12000
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      reject(new Error(`Command timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    client.exec(command, (err, stream) => {
      if (err) {
        clearTimeout(timer);
        reject(err);
        return;
      }
      stream.on("data", (chunk: Buffer) => {
        stdout += chunk.toString("utf8");
      });
      stream.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf8");
      });
      stream.on("close", (code: number | null) => {
        clearTimeout(timer);
        resolve({ exitCode: code ?? 0, stdout, stderr });
      });
    });
  });
}

export class SshManager {
  private sessions = new Map<string, ManagedSshSession>();
  private emit: (ev: TerminalServerEvent) => void;

  constructor(emit: (ev: TerminalServerEvent) => void) {
    this.emit = emit;
  }

  getSession(sessionId: string): ManagedSshSession | undefined {
    return this.sessions.get(sessionId);
  }

  async openSession(req: SshConnectRequest): Promise<SshSessionInfo> {
    const start = Date.now();
    const { client, jumpClient, fingerprintSha256, keyType } = await connectSshClient(req.host);
    const rttMs = Date.now() - start;

    const stream = await new Promise<ClientChannel>((resolve, reject) => {
      client.shell(
        {
          term: "xterm-256color",
          cols: req.cols ?? 120,
          rows: req.rows ?? 34,
        },
        (err, channel) => {
          if (err) reject(err);
          else resolve(channel);
        }
      );
    });

    const managed: ManagedSshSession = {
      id: req.sessionId,
      client,
      jumpClient,
      stream,
      fingerprintSha256,
      keyType,
    };
    this.sessions.set(req.sessionId, managed);

    stream.on("data", (chunk: Buffer) => {
      this.emit({ type: "data", sessionId: req.sessionId, data: chunk.toString("utf8") });
    });

    stream.stderr.on("data", (chunk: Buffer) => {
      this.emit({ type: "data", sessionId: req.sessionId, data: chunk.toString("utf8") });
    });

    stream.on("close", () => {
      this.sessions.delete(req.sessionId);
      client.end();
      if (jumpClient) jumpClient.end();
      this.emit({ type: "exit", sessionId: req.sessionId, code: 0 });
    });

    client.on("error", (err) => {
      this.emit({ type: "error", sessionId: req.sessionId, message: err.message });
    });

    return {
      sessionId: req.sessionId,
      kind: "ssh",
      fingerprintSha256,
      keyType,
      rttMs,
    };
  }

  write(sessionId: string, data: string): boolean {
    const s = this.sessions.get(sessionId);
    if (!s) return false;
    s.stream.write(data);
    return true;
  }

  resize(sessionId: string, cols: number, rows: number): void {
    const s = this.sessions.get(sessionId);
    if (!s) return;
    s.stream.setWindow(rows, cols, 0, 0);
  }

  close(sessionId: string): boolean {
    const s = this.sessions.get(sessionId);
    if (!s) return false;
    s.stream.end();
    s.client.end();
    if (s.jumpClient) s.jumpClient.end();
    this.sessions.delete(sessionId);
    return true;
  }

  async copyPublicKey(host: SshConnectRequest["host"], publicKey: string): Promise<void> {
    const { client, jumpClient } = await connectSshClient(host);
    try {
      const escaped = publicKey.trim().replace(/'/g, "'\\''");
      const cmd = `mkdir -p ~/.ssh && chmod 700 ~/.ssh && grep -qxF '${escaped}' ~/.ssh/authorized_keys 2>/dev/null || echo '${escaped}' >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys`;
      const res = await execSshCommand(client, cmd);
      if (res.exitCode !== 0) {
        throw new Error(res.stderr || `ssh-copy-id failed with exit ${res.exitCode}`);
      }
    } finally {
      client.end();
      if (jumpClient) jumpClient.end();
    }
  }

  async runMultiExec(
    targets: Array<{ hostId: string; label: string; host: SshConnectRequest["host"] }>,
    command: string
  ): Promise<MultiExecItemResult[]> {
    return await Promise.all(
      targets.map(async (t) => {
        const started = Date.now();
        try {
          const { client, jumpClient } = await connectSshClient(t.host);
          try {
            const res = await execSshCommand(client, command, 20000);
            return {
              hostId: t.hostId,
              label: t.label,
              exitCode: res.exitCode,
              stdout: res.stdout,
              stderr: res.stderr,
              durationMs: Date.now() - started,
            };
          } finally {
            client.end();
            if (jumpClient) jumpClient.end();
          }
        } catch (err) {
          return {
            hostId: t.hostId,
            label: t.label,
            exitCode: -1,
            stdout: "",
            stderr: "",
            durationMs: Date.now() - started,
            error: err instanceof Error ? err.message : String(err),
          };
        }
      })
    );
  }

  async fetchVoxPulse(sessionId: string): Promise<VoxPulseMetrics> {
    const s = this.sessions.get(sessionId);
    if (!s) {
      throw new Error("Active SSH session not found for VoxPulse telemetry");
    }
    const probeScript = [
      "echo '===CPU==='",
      "awk '/^cpu /{u=$2+$4; t=$2+$3+$4+$5+$6+$7+$8; if(t>0) printf \"%.1f\\n\", (u*100)/t; else print 0}' /proc/stat 2>/dev/null || top -bn1 2>/dev/null | head -n 5",
      "echo '===MEM==='",
      "free -m 2>/dev/null | awk '/Mem:/{print $3, $2}' || echo '0 0'",
      "echo '===DISK==='",
      "df -P / 2>/dev/null | tail -n 1 | awk '{print $5, $6}' || echo '0% /'",
      "echo '===UPTIME==='",
      "uptime -p 2>/dev/null || uptime",
      "echo '===DOCKER==='",
      "docker ps --format '{{.Names}}|{{.Status}}|{{.Image}}' 2>/dev/null | head -n 8 || true",
    ].join("; ");

    const res = await execSshCommand(s.client, probeScript, 6000);
    const lines = res.stdout.split(/\r?\n/);
    let section = "";
    let cpuPercent = 0;
    let memUsedMb = 0;
    let memTotalMb = 0;
    let diskUsedPercent = 0;
    let diskMount = "/";
    let uptimeText = "";
    const containers: Array<{ name: string; status: string; image: string }> = [];

    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      if (line.startsWith("===") && line.endsWith("===")) {
        section = line;
        continue;
      }
      if (section === "===CPU===" && cpuPercent === 0) {
        const val = Number.parseFloat(line);
        if (!Number.isNaN(val)) cpuPercent = val;
      } else if (section === "===MEM===") {
        const parts = line.split(/\s+/);
        memUsedMb = Number.parseInt(parts[0] ?? "0", 10) || 0;
        memTotalMb = Number.parseInt(parts[1] ?? "0", 10) || 0;
      } else if (section === "===DISK===") {
        const parts = line.split(/\s+/);
        diskUsedPercent = Number.parseInt((parts[0] ?? "0").replace("%", ""), 10) || 0;
        diskMount = parts[1] ?? "/";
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
      containers,
      collectedAt: Date.now(),
    };
  }
}
