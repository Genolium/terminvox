import crypto from "node:crypto";
import ssh2Pkg from "ssh2";
import type { GeneratedKeyPairResult } from "@terminvox/transport";

const { utils } = ssh2Pkg;

export function computeSshFingerprintSha256(rawPublicKeyBlob: Buffer): string {
  const hash = crypto.createHash("sha256").update(rawPublicKeyBlob).digest("base64");
  return `SHA256:${hash.replace(/=+$/, "")}`;
}

const MAX_KEYGEN_ATTEMPTS = 8;

type KeyUtilsCompat = {
  generateKeyPair: (
    type: "ed25519" | "rsa" | "ecdsa",
    options: { bits?: number; comment?: string },
    cb: (err: Error | undefined, keys: { private: string; public: string }) => void
  ) => void;
  generateKeyPairSync: (
    type: "ed25519" | "rsa" | "ecdsa",
    options?: { bits?: number; comment?: string }
  ) => { private: string; public: string };
  parseKey: (data: string | Buffer) => unknown;
};

const keyUtils = utils as unknown as KeyUtilsCompat;

function buildKeygenOpts(algorithm: "ed25519" | "rsa" | "ecdsa", comment: string) {
  return algorithm === "rsa"
    ? { bits: 3072, comment }
    : algorithm === "ecdsa"
      ? { bits: 256, comment }
      : { comment };
}

function formatKeypairResult(
  algorithm: "ed25519" | "rsa" | "ecdsa",
  kp: { private: string; public: string }
): GeneratedKeyPairResult {
  const pubParts = kp.public.trim().split(/\s+/);
  const rawBlob = Buffer.from(pubParts[1] ?? "", "base64");
  return {
    algorithm,
    publicKey: kp.public.trim(),
    privateKeyPem: kp.private,
    fingerprintSha256: computeSshFingerprintSha256(rawBlob),
  };
}

export function generateOpenSshKeypair(
  algorithm: "ed25519" | "rsa" | "ecdsa",
  comment = "terminvox"
): GeneratedKeyPairResult {
  const opts = buildKeygenOpts(algorithm, comment);
  let kp: { private: string; public: string } | null = null;
  let lastError: unknown = null;

  for (let attempt = 0; attempt < MAX_KEYGEN_ATTEMPTS; attempt++) {
    const candidate = keyUtils.generateKeyPairSync(algorithm, opts);
    const parsed = keyUtils.parseKey(candidate.private);
    if (!(parsed instanceof Error)) {
      kp = candidate;
      break;
    }
    lastError = parsed;
  }

  if (!kp) {
    throw lastError instanceof Error
      ? lastError
      : new Error("Failed to generate valid OpenSSH keypair");
  }

  return formatKeypairResult(algorithm, kp);
}

/**
 * Asynchronous OpenSSH keypair generator using ssh2's non-blocking crypto path
 * so 3072-bit RSA keygen does not stall the gateway event loop.
 */
export async function generateOpenSshKeypairAsync(
  algorithm: "ed25519" | "rsa" | "ecdsa",
  comment = "terminvox"
): Promise<GeneratedKeyPairResult> {
  const opts = buildKeygenOpts(algorithm, comment);
  let lastError: unknown = null;

  for (let attempt = 0; attempt < MAX_KEYGEN_ATTEMPTS; attempt++) {
    const candidate = await new Promise<{ private: string; public: string }>((resolve, reject) => {
      keyUtils.generateKeyPair(algorithm, opts, (err, keys) => {
        if (err) reject(err);
        else resolve(keys);
      });
    });
    const parsed = keyUtils.parseKey(candidate.private);
    if (!(parsed instanceof Error)) {
      return formatKeypairResult(algorithm, candidate);
    }
    lastError = parsed;
  }

  throw lastError instanceof Error
    ? lastError
    : new Error("Failed to generate valid OpenSSH keypair");
}
