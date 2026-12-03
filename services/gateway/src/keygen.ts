import crypto from "node:crypto";
import ssh2Pkg from "ssh2";
import type { GeneratedKeyPairResult } from "@terminvox/transport";

const { utils } = ssh2Pkg;

export function computeSshFingerprintSha256(rawPublicKeyBlob: Buffer): string {
  const hash = crypto.createHash("sha256").update(rawPublicKeyBlob).digest("base64");
  return `SHA256:${hash.replace(/=+$/, "")}`;
}

const MAX_KEYGEN_ATTEMPTS = 8;

export function generateOpenSshKeypair(
  algorithm: "ed25519" | "rsa" | "ecdsa",
  comment = "terminvox"
): GeneratedKeyPairResult {
  const opts =
    algorithm === "rsa"
      ? { bits: 3072, comment }
      : algorithm === "ecdsa"
        ? { bits: 256, comment }
        : { comment };

  const keyUtils = utils as unknown as {
    generateKeyPairSync: (
      type: "ed25519" | "rsa" | "ecdsa",
      options?: { bits?: number; comment?: string }
    ) => { private: string; public: string };
    parseKey: (data: string | Buffer) => unknown;
  };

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

  const pubParts = kp.public.trim().split(/\s+/);
  const rawBlob = Buffer.from(pubParts[1] ?? "", "base64");

  return {
    algorithm,
    publicKey: kp.public.trim(),
    privateKeyPem: kp.private,
    fingerprintSha256: computeSshFingerprintSha256(rawBlob),
  };
}
