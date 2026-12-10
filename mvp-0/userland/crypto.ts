/**
 * `#userLand` Zero-Dependency AEAD Payload Encryption (`userland/crypto.ts`).
 *
 * Strictly outside frozen `core/` v0.4:
 *   - `core/` remains 100% key-free, hash-free, and pure-`bigint`.
 *   - Encrypts arbitrary UTF-8 or binary payloads into a compact, self-describing binary
 *     ciphertext envelope (`AENC` magic + v1 + salt/nonce + AES-256-GCM authTag + ciphertext)
 *     that slots directly into any `.w1` leaf (via `modelLeafFromBytes` / `tunedLeafFromBytes`)
 *     or Layer-1 `MediaManifest` without touching a single byte of `core/`.
 *   - Supports both:
 *       1. Raw 32-byte symmetric keys (`key: Uint8Array` / hex / base64url) for machine/service use.
 *       2. Passphrase-derived keys (`passphrase: string`) via `scryptSync` with per-envelope
 *          random 16-byte salt (safe for human-owned private vaults & cross-machine sync).
 *   - Optional AAD (Additional Authenticated Data), e.g. container lineage or workspace label,
 *     so ciphertext cannot be silently transplanted across contexts when AAD is bound.
 */

import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  scryptSync,
} from "node:crypto";

/** 4-byte magic prefix marking an encrypted `#userLand` leaf or media blob. */
export const AESA_ENC_MAGIC = new Uint8Array([0x41, 0x45, 0x4e, 0x43]); // "AENC"
export const AESA_ENC_VERSION = 1 as const;

/** Key-derivation / mode flags inside the binary envelope header. */
export const ENC_MODE_RAW_KEY = 0x01 as const;
export const ENC_MODE_PASSPHRASE_SCRYPT = 0x02 as const;

const NONCE_LEN = 12; // 96-bit AES-256-GCM IV
const TAG_LEN = 16;   // 128-bit GCM authentication tag
const SALT_LEN = 16;  // 128-bit scrypt salt (present when mode === ENC_MODE_PASSPHRASE_SCRYPT)

/** Conservative scrypt params (N=16384, r=8, p=1) — fast in Node, strong against offline brute force. */
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;

export type SealKeyMaterial =
  | { readonly key: Uint8Array }
  | { readonly passphrase: string };

export type EncryptedEnvelopeHeader = {
  readonly version: typeof AESA_ENC_VERSION;
  readonly mode: typeof ENC_MODE_RAW_KEY | typeof ENC_MODE_PASSPHRASE_SCRYPT;
  readonly salt: Uint8Array | null;
  readonly nonce: Uint8Array;
  readonly tag: Uint8Array;
  readonly ciphertext: Uint8Array;
};

/** Generate a fresh cryptographically strong 256-bit symmetric vault key. */
export function generateVaultKey(): Uint8Array {
  return new Uint8Array(randomBytes(32));
}

/** Encode a 32-byte vault key to base64url (safe for env vars / CLI flags). */
export function encodeVaultKey(key: Uint8Array): string {
  if (key.length !== 32) throw new Error(`Vault key must be exactly 32 bytes (got ${key.length})`);
  return Buffer.from(key).toString("base64url");
}

/** Decode a 32-byte vault key from hex (64 chars) or base64/base64url. */
export function decodeVaultKey(encoded: string): Uint8Array {
  const trimmed = encoded.trim();
  const buf = /^[0-9a-fA-F]{64}$/.test(trimmed)
    ? Buffer.from(trimmed, "hex")
    : Buffer.from(trimmed, "base64url");
  if (buf.length !== 32) {
    throw new Error(`Invalid vault key: expected 32 bytes (64 hex chars or 43-char base64url), got ${buf.length} bytes`);
  }
  return new Uint8Array(buf);
}

function deriveKey(material: SealKeyMaterial, salt: Uint8Array | null): Uint8Array {
  if ("key" in material) {
    if (material.key.length !== 32) {
      throw new Error(`AES-256-GCM key must be 32 bytes (got ${material.key.length})`);
    }
    return material.key;
  }
  if (!material.passphrase) {
    throw new Error("Encryption passphrase must not be empty");
  }
  if (!salt || salt.length !== SALT_LEN) {
    throw new Error("Missing or invalid scrypt salt");
  }
  return new Uint8Array(
    scryptSync(material.passphrase, salt, 32, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P }),
  );
}

/** Fast non-allocating check for whether a raw leaf or media byte buffer carries the `AENC` header. */
export function isEncryptedPayload(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 6 + NONCE_LEN + TAG_LEN &&
    bytes[0] === AESA_ENC_MAGIC[0] &&
    bytes[1] === AESA_ENC_MAGIC[1] &&
    bytes[2] === AESA_ENC_MAGIC[2] &&
    bytes[3] === AESA_ENC_MAGIC[3] &&
    bytes[4] === AESA_ENC_VERSION &&
    (bytes[5] === ENC_MODE_RAW_KEY || bytes[5] === ENC_MODE_PASSPHRASE_SCRYPT)
  );
}

/** Parse the binary `AENC` envelope without decrypting. Returns null if not an `AENC` payload. */
export function parseEncryptedPayload(bytes: Uint8Array): EncryptedEnvelopeHeader | null {
  if (!isEncryptedPayload(bytes)) return null;
  const mode = bytes[5] as typeof ENC_MODE_RAW_KEY | typeof ENC_MODE_PASSPHRASE_SCRYPT;
  let offset = 6;
  let salt: Uint8Array | null = null;
  if (mode === ENC_MODE_PASSPHRASE_SCRYPT) {
    if (bytes.length < offset + SALT_LEN + NONCE_LEN + TAG_LEN) return null;
    salt = bytes.subarray(offset, offset + SALT_LEN);
    offset += SALT_LEN;
  }
  const nonce = bytes.subarray(offset, offset + NONCE_LEN);
  offset += NONCE_LEN;
  const tag = bytes.subarray(offset, offset + TAG_LEN);
  offset += TAG_LEN;
  const ciphertext = bytes.subarray(offset);
  return {
    version: AESA_ENC_VERSION,
    mode,
    salt,
    nonce,
    tag,
    ciphertext,
  };
}

/**
 * Encrypt plaintext bytes (or UTF-8 string) with AES-256-GCM into a self-describing `AENC` v1 blob.
 * Overhead: 34 bytes (raw key) or 50 bytes (passphrase + random salt).
 */
export function sealPayload(
  plaintext: Uint8Array | string,
  material: SealKeyMaterial,
  opts: { readonly aad?: Uint8Array | string } = {},
): Uint8Array {
  const plainBytes =
    typeof plaintext === "string" ? new TextEncoder().encode(plaintext) : plaintext;
  const isPassphrase = "passphrase" in material;
  const mode = isPassphrase ? ENC_MODE_PASSPHRASE_SCRYPT : ENC_MODE_RAW_KEY;
  const salt = isPassphrase ? new Uint8Array(randomBytes(SALT_LEN)) : null;
  const key = deriveKey(material, salt);
  const nonce = new Uint8Array(randomBytes(NONCE_LEN));

  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  if (opts.aad !== undefined) {
    const aadBytes =
      typeof opts.aad === "string" ? new TextEncoder().encode(opts.aad) : opts.aad;
    cipher.setAAD(aadBytes);
  }
  const enc1 = cipher.update(plainBytes);
  const enc2 = cipher.final();
  const tag = cipher.getAuthTag();

  const headerLen = 6 + (salt ? SALT_LEN : 0) + NONCE_LEN + TAG_LEN;
  const out = new Uint8Array(headerLen + enc1.length + enc2.length);
  out.set(AESA_ENC_MAGIC, 0);
  out[4] = AESA_ENC_VERSION;
  out[5] = mode;
  let off = 6;
  if (salt) {
    out.set(salt, off);
    off += SALT_LEN;
  }
  out.set(nonce, off);
  off += NONCE_LEN;
  out.set(tag, off);
  off += TAG_LEN;
  out.set(enc1, off);
  off += enc1.length;
  out.set(enc2, off);
  return out;
}

/**
 * Decrypt and authenticate an `AENC` v1 blob with AES-256-GCM.
 * Throws if the key/passphrase is wrong, AAD mismatches, or a single bit was tampered with.
 */
export function openPayload(
  sealed: Uint8Array,
  material: SealKeyMaterial,
  opts: { readonly aad?: Uint8Array | string } = {},
): Uint8Array {
  const parsed = parseEncryptedPayload(sealed);
  if (!parsed) {
    throw new Error("Payload is not a valid AENC v1 encrypted envelope");
  }
  if (parsed.mode === ENC_MODE_RAW_KEY && !("key" in material)) {
    throw new Error("Envelope requires a raw 32-byte vault key, not a passphrase");
  }
  if (parsed.mode === ENC_MODE_PASSPHRASE_SCRYPT && !("passphrase" in material)) {
    throw new Error("Envelope requires a passphrase (scrypt mode), not a raw key");
  }
  const key = deriveKey(material, parsed.salt);
  const decipher = createDecipheriv("aes-256-gcm", key, parsed.nonce);
  if (opts.aad !== undefined) {
    const aadBytes =
      typeof opts.aad === "string" ? new TextEncoder().encode(opts.aad) : opts.aad;
    decipher.setAAD(aadBytes);
  }
  decipher.setAuthTag(parsed.tag);
  try {
    const dec1 = decipher.update(parsed.ciphertext);
    const dec2 = decipher.final();
    const out = new Uint8Array(dec1.length + dec2.length);
    out.set(dec1, 0);
    out.set(dec2, dec1.length);
    return out;
  } catch {
    throw new Error("Decryption failed: wrong key/passphrase, AAD mismatch, or tampered ciphertext");
  }
}

/** Convenience helper: decrypt an `AENC` v1 blob and decode as UTF-8. */
export function openPayloadText(
  sealed: Uint8Array,
  material: SealKeyMaterial,
  opts: { readonly aad?: Uint8Array | string } = {},
): string {
  return new TextDecoder().decode(openPayload(sealed, material, opts));
}
