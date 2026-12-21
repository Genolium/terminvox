import { xchacha20poly1305 } from "@noble/ciphers/chacha";
import { randomBytes } from "@noble/ciphers/webcrypto";
import { ed25519, x25519 } from "@noble/curves/ed25519";
import { hkdf } from "@noble/hashes/hkdf";
import { scrypt, scryptAsync } from "@noble/hashes/scrypt";
import { sha256 } from "@noble/hashes/sha256";
import type { z } from "zod";
import { parseSafeJson, type EncryptedBlob } from "../models/vault.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const MIN_SALT_BYTES = 16;
const MIN_SCRYPT_N = 1024;
const MAX_SCRYPT_N = 1 << 20;

function isValidScryptN(costN: number): boolean {
  if (!Number.isSafeInteger(costN) || costN < MIN_SCRYPT_N || costN > MAX_SCRYPT_N) {
    return false;
  }
  return Math.log2(costN) % 1 === 0;
}

function isAllZeroBytes(buf: Uint8Array): boolean {
  let acc = 0;
  for (let i = 0; i < buf.length; i++) {
    acc |= buf[i];
  }
  return acc === 0;
}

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
  if (!Number.isInteger(length) || length < MIN_SALT_BYTES || length > 1024) {
    throw new Error(`generateSalt requires an integer length between ${MIN_SALT_BYTES} and 1024`);
  }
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
  if (typeof password !== "string") {
    throw new Error("deriveMasterKey requires a string password");
  }
  if (!(salt instanceof Uint8Array) || salt.length < MIN_SALT_BYTES) {
    throw new Error(`deriveMasterKey requires a salt of at least ${MIN_SALT_BYTES} bytes`);
  }
  if (!isValidScryptN(costN)) {
    throw new Error(`deriveMasterKey requires a power-of-two costN between ${MIN_SCRYPT_N} and ${MAX_SCRYPT_N}`);
  }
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

/**
 * Asynchronous non-blocking Scrypt KDF that yields to the event loop between blocks.
 */
export async function deriveMasterKeyAsync(
  password: string,
  salt: Uint8Array,
  costN = 32768
): Promise<Uint8Array> {
  if (typeof password !== "string") {
    throw new Error("deriveMasterKeyAsync requires a string password");
  }
  if (!(salt instanceof Uint8Array) || salt.length < MIN_SALT_BYTES) {
    throw new Error(`deriveMasterKeyAsync requires a salt of at least ${MIN_SALT_BYTES} bytes`);
  }
  if (!isValidScryptN(costN)) {
    throw new Error(`deriveMasterKeyAsync requires a power-of-two costN between ${MIN_SCRYPT_N} and ${MAX_SCRYPT_N}`);
  }
  const pwBytes = encoder.encode(password);
  try {
    return await scryptAsync(pwBytes, salt, {
      N: costN,
      r: 8,
      p: 1,
      dkLen: 32,
      asyncTick: 8,
    });
  } finally {
    zeroizeBytes(pwBytes);
  }
}

export function encryptBytes(
  key: Uint8Array,
  plaintextBytes: Uint8Array,
  aadContext: string
): EncryptedBlob {
  if (!(key instanceof Uint8Array) || key.length !== 32) {
    throw new Error("encryptBytes requires a 32-byte key");
  }
  const nonce = randomBytes(24);
  const aad = encoder.encode(aadContext);
  const cipher = xchacha20poly1305(key, nonce, aad);
  const ciphertext = cipher.encrypt(plaintextBytes);
  return {
    v: 1,
    alg: "xchacha20-poly1305",
    nonceB64: toBase64(nonce),
    ciphertextB64: toBase64(ciphertext),
  };
}

export function decryptBytes(
  key: Uint8Array,
  blob: EncryptedBlob,
  aadContext: string
): Uint8Array {
  if (!(key instanceof Uint8Array) || key.length !== 32) {
    throw new Error("decryptBytes requires a 32-byte key");
  }
  if (
    !blob ||
    blob.v !== 1 ||
    blob.alg !== "xchacha20-poly1305" ||
    typeof blob.nonceB64 !== "string" ||
    typeof blob.ciphertextB64 !== "string"
  ) {
    throw new Error("Unsupported or malformed encrypted blob envelope");
  }
  const nonce = fromBase64(blob.nonceB64);
  if (nonce.length !== 24) {
    throw new Error("Invalid XChaCha20-Poly1305 nonce length");
  }
  const ciphertext = fromBase64(blob.ciphertextB64);
  if (ciphertext.length < 16) {
    throw new Error("Malformed XChaCha20-Poly1305 ciphertext");
  }
  const aad = encoder.encode(aadContext);
  const cipher = xchacha20poly1305(key, nonce, aad);
  return cipher.decrypt(ciphertext);
}

export function encryptPayload(
  key: Uint8Array,
  plaintext: unknown,
  aadContext: string
): EncryptedBlob {
  if (!(key instanceof Uint8Array) || key.length !== 32) {
    throw new Error("encryptPayload requires a 32-byte key");
  }
  const serialized = JSON.stringify(plaintext);
  if (serialized === undefined) {
    throw new Error("encryptPayload cannot encrypt undefined values");
  }
  const data = encoder.encode(serialized);
  try {
    return encryptBytes(key, data, aadContext);
  } finally {
    zeroizeBytes(data);
  }
}

export function decryptPayload<T>(
  key: Uint8Array,
  blob: EncryptedBlob,
  aadContext: string,
  schema?: z.ZodType<T>
): T {
  const plaintext = decryptBytes(key, blob, aadContext);
  try {
    return parseSafeJson<T>(decoder.decode(plaintext), schema);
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
  version?: 1 | 2;
}

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

/**
 * Seals a 256-bit Team Vault Key for a recipient's X25519 public key using ephemeral ECDH + HKDF-SHA256
 * with full KEM context binding (ephemeralPub || recipientPub in HKDF info and AEAD AAD).
 */
export function wrapVaultKeyForMember(
  vaultKey: Uint8Array,
  recipientX25519PubB64: string,
  vaultId: string
): WrappedTeamVaultKey {
  if (!(vaultKey instanceof Uint8Array) || vaultKey.length !== 32) {
    throw new Error("wrapVaultKeyForMember requires a 32-byte vaultKey");
  }
  if (!vaultId || typeof vaultId !== "string") {
    throw new Error("wrapVaultKeyForMember requires a non-empty vaultId");
  }
  const recipientPub = fromBase64(recipientX25519PubB64);
  if (recipientPub.length !== 32) {
    throw new Error("wrapVaultKeyForMember requires a 32-byte X25519 recipient public key");
  }
  const ephPriv = x25519.utils.randomPrivateKey();
  const ephPub = x25519.getPublicKey(ephPriv);
  let shared: Uint8Array | undefined;
  let wrappingKey: Uint8Array | undefined;
  try {
    shared = x25519.getSharedSecret(ephPriv, recipientPub);
    if (isAllZeroBytes(shared)) {
      throw new Error("Invalid X25519 shared secret (small-order public key)");
    }
    const kemContext = concatBytes(ephPub, recipientPub);
    const info = concatBytes(encoder.encode("terminvox-team-key-v2:"), kemContext);
    wrappingKey = hkdf(sha256, shared, encoder.encode(vaultId), info, 32);
    const ephPubB64 = toBase64(ephPub);
    const recipientPubB64 = toBase64(recipientPub);
    const aadContext = `team-wrap-v2:${vaultId}:${ephPubB64}:${recipientPubB64}`;
    const blob = encryptBytes(wrappingKey, vaultKey, aadContext);
    return {
      version: 2,
      ephemeralPubB64: ephPubB64,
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
  if (!wrapped || typeof wrapped.ephemeralPubB64 !== "string" || !wrapped.blob) {
    throw new Error("Malformed wrapped team vault key");
  }
  if (!vaultId || typeof vaultId !== "string") {
    throw new Error("unwrapVaultKeyForMember requires a non-empty vaultId");
  }
  let privBytes: Uint8Array | undefined;
  let shared: Uint8Array | undefined;
  let wrappingKey: Uint8Array | undefined;
  try {
    privBytes = fromBase64(recipientX25519PrivB64);
    const ephPub = fromBase64(wrapped.ephemeralPubB64);
    if (privBytes.length !== 32 || ephPub.length !== 32) {
      throw new Error("Invalid X25519 key length");
    }
    shared = x25519.getSharedSecret(privBytes, ephPub);
    if (isAllZeroBytes(shared)) {
      throw new Error("Invalid X25519 shared secret (small-order public key)");
    }
    if (wrapped.version === 2) {
      const recipientPub = x25519.getPublicKey(privBytes);
      const kemContext = concatBytes(ephPub, recipientPub);
      const info = concatBytes(encoder.encode("terminvox-team-key-v2:"), kemContext);
      wrappingKey = hkdf(sha256, shared, encoder.encode(vaultId), info, 32);
      const aadContext = `team-wrap-v2:${vaultId}:${toBase64(ephPub)}:${toBase64(recipientPub)}`;
      const keyBytes = decryptBytes(wrappingKey, wrapped.blob, aadContext);
      if (keyBytes.length !== 32) {
        zeroizeBytes(keyBytes);
        throw new Error("Unwrapped team vault key has invalid length");
      }
      return keyBytes;
    }

    if (wrapped.version !== undefined && wrapped.version !== 1) {
      throw new Error(`Unsupported wrapped vault key version: ${String(wrapped.version)}`);
    }

    // Legacy v1 compatibility unwrap
    wrappingKey = hkdf(sha256, shared, encoder.encode(vaultId), encoder.encode("terminvox-team-key-v1"), 32);
    const decoded = decryptPayload<{ vaultKeyB64?: string }>(wrappingKey, wrapped.blob, `team-wrap:${vaultId}`);
    if (!decoded || typeof decoded.vaultKeyB64 !== "string") {
      throw new Error("Malformed legacy wrapped vault key payload");
    }
    const keyBytes = fromBase64(decoded.vaultKeyB64);
    if (keyBytes.length !== 32) {
      zeroizeBytes(keyBytes);
      throw new Error("Unwrapped legacy team vault key has invalid length");
    }
    return keyBytes;
  } finally {
    zeroizeBytes(privBytes);
    zeroizeBytes(shared);
    zeroizeBytes(wrappingKey);
  }
}

export function signEnvelopeDigest(ed25519PrivB64: string, digestInput: string): string {
  const priv = fromBase64(ed25519PrivB64);
  if (priv.length !== 32) {
    zeroizeBytes(priv);
    throw new Error("signEnvelopeDigest requires a 32-byte Ed25519 private key");
  }
  try {
    const sig = ed25519.sign(encoder.encode(digestInput), priv);
    return toBase64(sig);
  } finally {
    zeroizeBytes(priv);
  }
}

export function verifyEnvelopeDigest(
  ed25519PubB64: string,
  digestInput: string,
  signatureB64: string
): boolean {
  try {
    if (typeof ed25519PubB64 !== "string" || typeof signatureB64 !== "string" || typeof digestInput !== "string") {
      return false;
    }
    const sig = fromBase64(signatureB64);
    const pub = fromBase64(ed25519PubB64);
    if (sig.length !== 64 || pub.length !== 32) return false;
    return ed25519.verify(sig, encoder.encode(digestInput), pub);
  } catch {
    return false;
  }
}

export function buildTeamEnvelopeDigest(
  vaultId: string,
  keyVersion: number,
  hlc: string,
  blob: EncryptedBlob
): string {
  return `team-env-v1:${vaultId}:kv${keyVersion}:${hlc}:${blob.nonceB64}:${blob.ciphertextB64}`;
}

export function computeTeamKeyFingerprint(ed25519PublicB64: string): string {
  try {
    if (typeof ed25519PublicB64 !== "string" || !ed25519PublicB64.trim()) return "invalid";
    const pub = fromBase64(ed25519PublicB64);
    if (pub.length !== 32) return "invalid";
    const digest = sha256(pub);
    const hex = Array.from(digest.subarray(0, 8), (b) => b.toString(16).padStart(2, "0")).join("");
    return `ED25519:${hex.toUpperCase()}`;
  } catch {
    return "invalid";
  }
}

/**
 * Computes the standard OpenSSH SHA256 fingerprint synchronously using pure-JS @noble/hashes/sha256.
 * Works identically across HTTP, HTTPS, Node, and native Tauri runtimes.
 */
export function computeOpenSshPubKeyFingerprint(publicKey: string): string | null {
  const parts = publicKey.trim().split(/\s+/);
  const b64 = parts.length >= 2 ? parts[1] : "";
  if (!b64) return null;
  try {
    const bytes = fromBase64(b64);
    if (bytes.length === 0) return null;
    const digest = sha256(bytes);
    return `SHA256:${toBase64(digest).replace(/=+$/, "")}`;
  } catch {
    return null;
  }
}

/**
 * Detects OpenSSH key algorithm from an optional public key or PEM / openssh-key-v1 private key header.
 */
export function detectPrivateKeyAlgorithm(
  privateKeyPem: string,
  publicKey?: string
): "ed25519" | "rsa" | "ecdsa" {
  const pubTrimmed = (publicKey ?? "").trim();
  if (pubTrimmed.includes("ssh-rsa")) return "rsa";
  if (pubTrimmed.includes("ecdsa-sha2-")) return "ecdsa";
  if (pubTrimmed.includes("ssh-ed25519")) return "ed25519";

  const privTrimmed = privateKeyPem.trim();
  if (privTrimmed.includes("RSA PRIVATE KEY")) return "rsa";
  if (privTrimmed.includes("EC PRIVATE KEY")) return "ecdsa";

  const opensshMatch = privTrimmed.match(
    /-----BEGIN OPENSSH PRIVATE KEY-----([\s\S]*?)-----END OPENSSH PRIVATE KEY-----/
  );
  if (opensshMatch) {
    try {
      const b64 = opensshMatch[1].replace(/\s+/g, "");
      const bytes = fromBase64(b64);
      const limit = Math.min(bytes.length, 1024);
      let ascii = "";
      for (let i = 0; i < limit; i++) {
        ascii += String.fromCharCode(bytes[i]);
      }
      if (ascii.startsWith("openssh-key-v1\0")) {
        if (ascii.includes("ssh-rsa")) return "rsa";
        if (ascii.includes("ecdsa-sha2-")) return "ecdsa";
        if (ascii.includes("ssh-ed25519")) return "ed25519";
      }
    } catch {
      // Fall back to default below on malformed base64
    }
  }
  return "ed25519";
}
