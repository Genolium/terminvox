import { xchacha20poly1305 } from "@noble/ciphers/chacha";
import { randomBytes } from "@noble/ciphers/webcrypto";
import { ed25519, x25519 } from "@noble/curves/ed25519";
import { hkdf } from "@noble/hashes/hkdf";
import { scrypt } from "@noble/hashes/scrypt";
import { sha256 } from "@noble/hashes/sha256";
import { parseSafeJson, type EncryptedBlob } from "../models/vault.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/**
 * Zeroizes sensitive byte buffers in memory (best-effort wipe for JS typed arrays).
 */
export function zeroizeBytes(buf: Uint8Array | null | undefined): void {
  if (buf) buf.fill(0);
}

/**
 * Chunked O(N) Base64 encoder safe for large binary payloads without call-stack overflow or O(N^2) string concat.
 */
export function toBase64(bytes: Uint8Array): string {
  const chunkSize = 8192;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    parts.push(String.fromCharCode(...slice));
  }
  return btoa(parts.join(""));
}

export function fromBase64(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function generateSalt(length = 16): Uint8Array {
  return randomBytes(length);
}

export function generateVaultKey(): Uint8Array {
  return randomBytes(32);
}

/**
 * Generates an RFC 4122 v4 UUID safely in non-secure HTTP contexts (e.g. self-hosted LAN/VPS IP URLs)
 * where `crypto.randomUUID` is unavailable, using CSPRNG `randomBytes` (`crypto.getRandomValues`).
 */
export function randomUuid(): string {
  if (typeof globalThis.crypto !== "undefined" && typeof globalThis.crypto.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  const bytes = randomBytes(16);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Memory-hard KDF (Scrypt N=2^15, r=8, p=1 -> 32 MB) portable across Browser, Node, and Mobile.
 */
export function deriveMasterKey(
  password: string,
  salt: Uint8Array,
  costN = 32768
): Uint8Array {
  const pwBytes = encoder.encode(password);
  try {
    return scrypt(pwBytes, salt, {
      N: costN,
      r: 8,
      p: 1,
      dkLen: 32,
    });
  } finally {
    zeroizeBytes(pwBytes);
  }
}

export function encryptPayload(
  key: Uint8Array,
  plaintext: unknown,
  aadContext: string
): EncryptedBlob {
  if (key.length !== 32) {
    throw new Error("encryptPayload requires a 32-byte key");
  }
  const nonce = randomBytes(24);
  const aad = encoder.encode(aadContext);
  const data = encoder.encode(JSON.stringify(plaintext));
  try {
    const cipher = xchacha20poly1305(key, nonce, aad);
    const ciphertext = cipher.encrypt(data);
    return {
      v: 1,
      alg: "xchacha20-poly1305",
      nonceB64: toBase64(nonce),
      ciphertextB64: toBase64(ciphertext),
    };
  } finally {
    zeroizeBytes(data);
  }
}

export function decryptPayload<T>(
  key: Uint8Array,
  blob: EncryptedBlob,
  aadContext: string
): T {
  if (key.length !== 32) {
    throw new Error("decryptPayload requires a 32-byte key");
  }
  if (!blob || blob.v !== 1 || blob.alg !== "xchacha20-poly1305") {
    throw new Error("Unsupported or malformed encrypted blob envelope");
  }
  const nonce = fromBase64(blob.nonceB64);
  if (nonce.length !== 24) {
    throw new Error("Invalid XChaCha20-Poly1305 nonce length");
  }
  const ciphertext = fromBase64(blob.ciphertextB64);
  const aad = encoder.encode(aadContext);
  const cipher = xchacha20poly1305(key, nonce, aad);
  const plaintext = cipher.decrypt(ciphertext);
  try {
    return parseSafeJson<T>(decoder.decode(plaintext));
  } finally {
    zeroizeBytes(plaintext);
  }
}

export interface TeamKeypair {
  x25519PrivateB64: string;
  x25519PublicB64: string;
  ed25519PrivateB64: string;
  ed25519PublicB64: string;
}

export function generateTeamKeypair(): TeamKeypair {
  const xPriv = x25519.utils.randomPrivateKey();
  const edPriv = ed25519.utils.randomPrivateKey();
  try {
    const xPub = x25519.getPublicKey(xPriv);
    const edPub = ed25519.getPublicKey(edPriv);
    return {
      x25519PrivateB64: toBase64(xPriv),
      x25519PublicB64: toBase64(xPub),
      ed25519PrivateB64: toBase64(edPriv),
      ed25519PublicB64: toBase64(edPub),
    };
  } finally {
    zeroizeBytes(xPriv);
    zeroizeBytes(edPriv);
  }
}

export interface WrappedTeamVaultKey {
  ephemeralPubB64: string;
  blob: EncryptedBlob;
}

/**
 * Seals a 256-bit Team Vault Key for a recipient's X25519 public key using ephemeral ECDH + HKDF-SHA256.
 */
export function wrapVaultKeyForMember(
  vaultKey: Uint8Array,
  recipientX25519PubB64: string,
  vaultId: string
): WrappedTeamVaultKey {
  const ephPriv = x25519.utils.randomPrivateKey();
  const ephPub = x25519.getPublicKey(ephPriv);
  let shared: Uint8Array | undefined;
  let wrappingKey: Uint8Array | undefined;
  try {
    shared = x25519.getSharedSecret(ephPriv, fromBase64(recipientX25519PubB64));
    wrappingKey = hkdf(sha256, shared, encoder.encode(vaultId), encoder.encode("terminvox-team-key-v1"), 32);
    const blob = encryptPayload(wrappingKey, { vaultKeyB64: toBase64(vaultKey) }, `team-wrap:${vaultId}`);
    return {
      ephemeralPubB64: toBase64(ephPub),
      blob,
    };
  } finally {
    zeroizeBytes(ephPriv);
    zeroizeBytes(shared);
    zeroizeBytes(wrappingKey);
  }
}

export function unwrapVaultKeyForMember(
  wrapped: WrappedTeamVaultKey,
  recipientX25519PrivB64: string,
  vaultId: string
): Uint8Array {
  const privBytes = fromBase64(recipientX25519PrivB64);
  let shared: Uint8Array | undefined;
  let wrappingKey: Uint8Array | undefined;
  try {
    shared = x25519.getSharedSecret(privBytes, fromBase64(wrapped.ephemeralPubB64));
    wrappingKey = hkdf(sha256, shared, encoder.encode(vaultId), encoder.encode("terminvox-team-key-v1"), 32);
    const decoded = decryptPayload<{ vaultKeyB64: string }>(wrappingKey, wrapped.blob, `team-wrap:${vaultId}`);
    return fromBase64(decoded.vaultKeyB64);
  } finally {
    zeroizeBytes(privBytes);
    zeroizeBytes(shared);
    zeroizeBytes(wrappingKey);
  }
}

export function signEnvelopeDigest(ed25519PrivB64: string, digestInput: string): string {
  const sig = ed25519.sign(encoder.encode(digestInput), fromBase64(ed25519PrivB64));
  return toBase64(sig);
}

export function verifyEnvelopeDigest(
  ed25519PubB64: string,
  digestInput: string,
  signatureB64: string
): boolean {
  return ed25519.verify(
    fromBase64(signatureB64),
    encoder.encode(digestInput),
    fromBase64(ed25519PubB64)
  );
}
