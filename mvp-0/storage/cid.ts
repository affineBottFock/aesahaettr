/**
 * Deterministic IPLD-compatible CIDv1 helpers (strictly Layer 1, outside `core/`).
 *
 * Encodes genuine standard CIDv1 strings (`b` + lowercase RFC 4648 base32 without padding):
 *   `<version=0x01><codec><multihash-sha2-256=0x12><length=0x20><32-byte digest>`
 *
 * Supported multicodecs:
 *   - `0x55` (`raw`)      — immutable raw `core/record` v4 wire mint blobs & media chunks
 *   - `0x0129` (`dag-json`) — canonical JSON witness snapshots & workspace manifests
 *
 * Zero external dependencies — drop-in compatible with IPFS / Helia / Kubo CAR stores.
 */

import { createHash } from "node:crypto";

export const CODEC_RAW = 0x55 as const;
export const CODEC_DAG_JSON = 0x0129 as const;
export type CidCodec = typeof CODEC_RAW | typeof CODEC_DAG_JSON;

const BASE32_ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";

function encodeUvarint(value: number): number[] {
  const out: number[] = [];
  let v = value >>> 0;
  while (v >= 0x80) {
    out.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  out.push(v);
  return out;
}

function base32Encode(bytes: Uint8Array): string {
  let out = "";
  let bits = 0;
  let value = 0;
  for (let i = 0; i < bytes.length; i++) {
    value = (value << 8) | bytes[i]!;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31]!;
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(value << (5 - bits)) & 31]!;
  }
  return out;
}

/** Deterministic canonical JSON serialization (recursively sorted object keys, no whitespace). */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return "[" + value.map((item) => canonicalJson(item)).join(",") + "]";
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return (
    "{" +
    keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(",") +
    "}"
  );
}

/** Compute a deterministic IPLD CIDv1 (`base32` multibase `b...`) over raw bytes. */
export function computeCidV1(bytes: Uint8Array, codec: CidCodec = CODEC_RAW): string {
  const digest = createHash("sha256").update(bytes).digest();
  const header = [...encodeUvarint(0x01), ...encodeUvarint(codec), 0x12, 0x20];
  const full = new Uint8Array(header.length + digest.length);
  full.set(header, 0);
  full.set(digest, header.length);
  return "b" + base32Encode(full);
}

/** Compute a canonical `dag-json` CIDv1 and its exact UTF-8 canonical bytes. */
export function encodeDagJsonBlock(value: unknown): {
  readonly cid: string;
  readonly bytes: Uint8Array;
} {
  const text = canonicalJson(value);
  const bytes = new TextEncoder().encode(text);
  const cid = computeCidV1(bytes, CODEC_DAG_JSON);
  return { cid, bytes };
}

/** Quick structural sanity check for our base32 CIDv1 strings (`bafkrei...` / `baguqee...`). */
export function isValidCidV1(cid: string): boolean {
  return /^b[a-z2-7]{50,}$/.test(cid);
}
