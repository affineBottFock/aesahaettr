/**
 * Pure TypeScript secp256k1 + BIP-340 Schnorr signing & Nostr NIP-01 event helpers (`view/nostr-sign.ts`).
 *
 * Zero external dependencies and zero `node:*` imports — uses native ES `bigint` arithmetic +
 * `sha256Sync` from `storage/cid-codec.ts`. Enables any browser tab (even on non-secure origins)
 * to generate an ephemeral Nostr keypair, sign NIP-01 events (kind 29333 ephemeral WebRTC signaling
 * and kind 30078/29334 async wire/CAR dead-drops), and verify incoming event IDs / signatures.
 *
 * Note: Nostr keys here are purely ephemeral transport-layer rendezvous handles. Layer-0 Æsahættr
 * molecules remain 100% identity-free and independently verified by `aesa-verifier.wasm` + `core/`.
 */

import { sha256Sync } from "../storage/cid-codec.ts";

// secp256k1 domain parameters
const P = 0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2fn;
const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const GX = 0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n;
const GY = 0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n;

type Point = { readonly x: bigint; readonly y: bigint } | null;

function mod(a: bigint, m: bigint): bigint {
  const r = a % m;
  return r >= 0n ? r : r + m;
}

function modPow(base: bigint, exp: bigint, m: bigint): bigint {
  let result = 1n;
  let b = mod(base, m);
  let e = exp;
  while (e > 0n) {
    if ((e & 1n) === 1n) result = (result * b) % m;
    b = (b * b) % m;
    e >>= 1n;
  }
  return result;
}

function modInv(a: bigint, m: bigint): bigint {
  // Extended Euclidean algorithm
  let t = 0n;
  let newT = 1n;
  let r = m;
  let newR = mod(a, m);
  while (newR !== 0n) {
    const q = r / newR;
    [t, newT] = [newT, t - q * newT];
    [r, newR] = [newR, r - q * newR];
  }
  if (r !== 1n) throw new Error("Modular inverse does not exist");
  return t < 0n ? t + m : t;
}

function pointAdd(p1: Point, p2: Point): Point {
  if (p1 === null) return p2;
  if (p2 === null) return p1;
  if (p1.x === p2.x) {
    if (p1.y !== p2.y || p1.y === 0n) return null;
    const lam = mod(3n * p1.x * p1.x * modInv(2n * p1.y, P), P);
    const x3 = mod(lam * lam - 2n * p1.x, P);
    const y3 = mod(lam * (p1.x - x3) - p1.y, P);
    return { x: x3, y: y3 };
  }
  const lam = mod((p2.y - p1.y) * modInv(p2.x - p1.x, P), P);
  const x3 = mod(lam * lam - p1.x - p2.x, P);
  const y3 = mod(lam * (p1.x - x3) - p1.y, P);
  return { x: x3, y: y3 };
}

function pointMul(k: bigint, pt: Point = { x: GX, y: GY }): Point {
  let scalar = mod(k, N);
  if (scalar === 0n || pt === null) return null;
  let acc: Point = null;
  let cur: Point = pt;
  while (scalar > 0n) {
    if ((scalar & 1n) === 1n) acc = pointAdd(acc, cur);
    cur = pointAdd(cur, cur);
    scalar >>= 1n;
  }
  return acc;
}

function liftX(x: bigint): Point {
  if (x < 0n || x >= P) return null;
  const c = mod(modPow(x, 3n, P) + 7n, P);
  const y = modPow(c, (P + 1n) >> 2n, P);
  if (mod(y * y, P) !== c) return null;
  return { x, y: (y & 1n) === 0n ? y : P - y };
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, "0");
  }
  return out;
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim().replace(/^0x/i, "");
  if (clean.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(clean)) {
    throw new Error("Invalid hex string");
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToBigInt(bytes: Uint8Array): bigint {
  let v = 0n;
  for (let i = 0; i < bytes.length; i++) {
    v = (v << 8n) | BigInt(bytes[i]!);
  }
  return v;
}

function bigIntTo32Bytes(v: bigint): Uint8Array {
  const out = new Uint8Array(32);
  let cur = v;
  for (let i = 31; i >= 0; i--) {
    out[i] = Number(cur & 0xffn);
    cur >>= 8n;
  }
  return out;
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

const tagHashCache = new Map<string, Uint8Array>();

function taggedHash(tag: string, msg: Uint8Array): Uint8Array {
  let th = tagHashCache.get(tag);
  if (!th) {
    th = sha256Sync(new TextEncoder().encode(tag));
    tagHashCache.set(tag, th);
  }
  return sha256Sync(concatBytes([th, th, msg]));
}

function randomBytes32(): Uint8Array {
  const out = new Uint8Array(32);
  if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(out);
    return out;
  }
  for (let i = 0; i < 32; i++) out[i] = Math.floor(Math.random() * 256);
  return out;
}

/** Generate a fresh secp256k1 private key (32 bytes, 1 <= d < N) and x-only BIP-340 pubkey hex. */
export function generateNostrKeypair(): {
  readonly privKey: Uint8Array;
  readonly privKeyHex: string;
  readonly pubkeyHex: string;
} {
  for (;;) {
    const raw = randomBytes32();
    const d = bytesToBigInt(raw);
    if (d >= 1n && d < N) {
      const pt = pointMul(d);
      if (pt) {
        return {
          privKey: raw,
          privKeyHex: bytesToHex(raw),
          pubkeyHex: bytesToHex(bigIntTo32Bytes(pt.x)),
        };
      }
    }
  }
}

/** Derive the 32-byte x-only BIP-340 public key hex from a 32-byte secp256k1 private key. */
export function getPublicKeyHex(privKey: Uint8Array): string {
  const d = bytesToBigInt(privKey);
  if (d < 1n || d >= N) throw new RangeError("Private key out of range [1, N-1]");
  const pt = pointMul(d);
  if (!pt) throw new Error("Invalid point");
  return bytesToHex(bigIntTo32Bytes(pt.x));
}

/**
 * Compute a BIP-340 Schnorr signature over a 32-byte message hash `msg32`.
 * Uses deterministic/aux-randomized nonce per BIP-340 spec.
 */
export function schnorrSign(
  msg32: Uint8Array,
  privKey: Uint8Array,
  auxRand32: Uint8Array = randomBytes32(),
): Uint8Array {
  if (msg32.length !== 32) throw new RangeError("BIP-340 message must be 32 bytes");
  if (privKey.length !== 32) throw new RangeError("Private key must be 32 bytes");

  const d0 = bytesToBigInt(privKey);
  if (d0 < 1n || d0 >= N) throw new RangeError("Private key out of range");
  const Ppt = pointMul(d0);
  if (!Ppt) throw new Error("Invalid private key");

  const d = (Ppt.y & 1n) === 0n ? d0 : N - d0;
  const pxBytes = bigIntTo32Bytes(Ppt.x);

  const auxHash = taggedHash("BIP0340/aux", auxRand32);
  const dBytes = bigIntTo32Bytes(d);
  const t = new Uint8Array(32);
  for (let i = 0; i < 32; i++) t[i] = dBytes[i]! ^ auxHash[i]!;

  const rand = taggedHash("BIP0340/nonce", concatBytes([t, pxBytes, msg32]));
  const k0 = mod(bytesToBigInt(rand), N);
  if (k0 === 0n) throw new Error("Zero nonce generated");

  const R = pointMul(k0);
  if (!R) throw new Error("Invalid nonce point");
  const k = (R.y & 1n) === 0n ? k0 : N - k0;
  const rxBytes = bigIntTo32Bytes(R.x);

  const eHash = taggedHash("BIP0340/challenge", concatBytes([rxBytes, pxBytes, msg32]));
  const e = mod(bytesToBigInt(eHash), N);
  const s = mod(k + e * d, N);
  const sBytes = bigIntTo32Bytes(s);

  return concatBytes([rxBytes, sBytes]);
}

/** Verify a 64-byte BIP-340 Schnorr signature over a 32-byte message hash and 32-byte x-only pubkey. */
export function schnorrVerify(
  sig64: Uint8Array,
  msg32: Uint8Array,
  pubkey32: Uint8Array,
): boolean {
  if (sig64.length !== 64 || msg32.length !== 32 || pubkey32.length !== 32) return false;
  const px = bytesToBigInt(pubkey32);
  const Ppt = liftX(px);
  if (!Ppt) return false;

  const rx = bytesToBigInt(sig64.subarray(0, 32));
  const s = bytesToBigInt(sig64.subarray(32, 64));
  if (rx >= P || s >= N) return false;

  const eHash = taggedHash(
    "BIP0340/challenge",
    concatBytes([sig64.subarray(0, 32), pubkey32, msg32]),
  );
  const e = mod(bytesToBigInt(eHash), N);

  const sG = pointMul(s);
  const eP = pointMul(e, Ppt);
  if (!eP) return false;
  const negEP: Point = { x: eP.x, y: P - eP.y };
  const R = pointAdd(sG, negEP);
  if (!R) return false;
  if ((R.y & 1n) !== 0n) return false;
  return R.x === rx;
}

export type NostrEvent = {
  readonly id: string;
  readonly pubkey: string;
  readonly created_at: number;
  readonly kind: number;
  readonly tags: readonly (readonly string[])[];
  readonly content: string;
  readonly sig: string;
};

/** Build and BIP-340 sign a NIP-01 Nostr event. */
export function createSignedNostrEvent(
  draft: {
    readonly kind: number;
    readonly tags: readonly (readonly string[])[];
    readonly content: string;
    readonly created_at?: number;
  },
  privKey: Uint8Array,
): NostrEvent {
  const pubkey = getPublicKeyHex(privKey);
  const created_at = draft.created_at ?? Math.floor(Date.now() / 1000);
  const serialized = JSON.stringify([0, pubkey, created_at, draft.kind, draft.tags, draft.content]);
  const idBytes = sha256Sync(new TextEncoder().encode(serialized));
  const id = bytesToHex(idBytes);
  const sig = bytesToHex(schnorrSign(idBytes, privKey));
  return {
    id,
    pubkey,
    created_at,
    kind: draft.kind,
    tags: draft.tags,
    content: draft.content,
    sig,
  };
}

/** Verify a NIP-01 Nostr event's SHA-256 `id` and BIP-340 Schnorr `sig`. */
export function verifyNostrEvent(ev: NostrEvent): boolean {
  try {
    if (
      !ev ||
      typeof ev.id !== "string" ||
      typeof ev.pubkey !== "string" ||
      typeof ev.sig !== "string" ||
      typeof ev.created_at !== "number" ||
      typeof ev.kind !== "number" ||
      !Array.isArray(ev.tags) ||
      typeof ev.content !== "string"
    ) {
      return false;
    }
    const serialized = JSON.stringify([0, ev.pubkey, ev.created_at, ev.kind, ev.tags, ev.content]);
    const idBytes = sha256Sync(new TextEncoder().encode(serialized));
    if (bytesToHex(idBytes) !== ev.id) return false;
    return schnorrVerify(hexToBytes(ev.sig), idBytes, hexToBytes(ev.pubkey));
  } catch {
    return false;
  }
}
