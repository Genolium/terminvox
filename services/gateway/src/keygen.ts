import crypto from "node:crypto";
import ssh2Pkg from "ssh2";
import type { GeneratedKeyPairResult } from "@terminvox/transport";

const { utils } = ssh2Pkg;

export function computeSshFingerprintSha256(rawPublicKeyBlob: Buffer): string {
  const hash = crypto.createHash("sha256").update(rawPublicKeyBlob).digest("base64");
  return `SHA256:${hash.replace(/=+$/, "")}`;
}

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

  const kp = (utils as unknown as {
    generateKeyPairSync: (
      type: "ed25519" | "rsa" | "ecdsa",
      options?: { bits?: number; comment?: string }
    ) => { private: string; public: string };
  }).generateKeyPairSync(algorithm, opts);

  const pubParts = kp.public.trim().split(/\s+/);
  const rawBlob = Buffer.from(pubParts[1] ?? "", "base64");

  return {
    algorithm,
    publicKey: kp.public.trim(),
    privateKeyPem: kp.private,
    fingerprintSha256: computeSshFingerprintSha256(rawBlob),
  };
}
