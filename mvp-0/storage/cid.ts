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
const BASE32_LOOKUP = new Int8Array(128).fill(-1);
for (let i = 0; i < BASE32_ALPHABET.length; i++) {
  BASE32_LOOKUP[BASE32_ALPHABET.charCodeAt(i)] = i;
}

export function encodeUvarint(value: number): Uint8Array {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`Invalid uvarint value: ${value}`);
  }
  const out: number[] = [];
  let v = value;
  while (v >= 0x80) {
    out.push((v & 0x7f) | 0x80);
    v = Math.floor(v / 128);
  }
  out.push(v);
  return new Uint8Array(out);
}

export function decodeUvarint(
  bytes: Uint8Array,
  offset = 0,
): { readonly value: number; readonly bytesRead: number } {
  let value = 0;
  let shift = 1;
  let i = offset;
  while (i < bytes.length) {
    const b = bytes[i++]!;
    value += (b & 0x7f) * shift;
    if ((b & 0x80) === 0) {
      if (!Number.isSafeInteger(value)) throw new RangeError("uvarint exceeds MAX_SAFE_INTEGER");
      return { value, bytesRead: i - offset };
    }
    shift *= 128;
    if (i - offset > 8) throw new RangeError("uvarint too long");
  }
  throw new RangeError("Truncated uvarint");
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

function base32Decode(str: string): Uint8Array {
  const out: number[] = [];
  let bits = 0;
  let value = 0;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code >= 128) throw new Error(`Invalid base32 char in CID: ${str[i]}`);
    const v = BASE32_LOOKUP[code]!;
    if (v < 0) throw new Error(`Invalid base32 char in CID: ${str[i]}`);
    value = (value << 5) | v;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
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

/** Compute raw binary CIDv1 bytes `<version=1><codec><0x12><0x20><sha256>`. */
export function computeCidV1Bytes(bytes: Uint8Array, codec: CidCodec = CODEC_RAW): Uint8Array {
  const digest = createHash("sha256").update(bytes).digest();
  const ver = encodeUvarint(0x01);
  const c = encodeUvarint(codec);
  const full = new Uint8Array(ver.length + c.length + 2 + digest.length);
  full.set(ver, 0);
  full.set(c, ver.length);
  full[ver.length + c.length] = 0x12; // sha2-256
  full[ver.length + c.length + 1] = 0x20; // 32 bytes
  full.set(digest, ver.length + c.length + 2);
  return full;
}

/** Encode raw binary CIDv1 bytes into canonical lowercase base32 multibase string (`b...`). */
export function encodeCidV1String(cidBytes: Uint8Array): string {
  return "b" + base32Encode(cidBytes);
}

/** Decode a base32 multibase CIDv1 string (`b...`) into its exact binary CIDv1 bytes. */
export function decodeCidV1Bytes(cid: string): Uint8Array {
  if (!isValidCidV1(cid)) throw new Error(`Invalid base32 CIDv1 string: ${cid}`);
  return base32Decode(cid.slice(1));
}

/** Parse binary CIDv1 bytes starting at `offset` and return its codec, multihash digest, and length. */
export function parseCidV1At(
  buf: Uint8Array,
  offset = 0,
): {
  readonly version: number;
  readonly codec: number;
  readonly hashCode: number;
  readonly digestLength: number;
  readonly digest: Uint8Array;
  readonly cidBytes: Uint8Array;
  readonly cidString: string;
  readonly bytesRead: number;
} {
  let cursor = offset;
  const ver = decodeUvarint(buf, cursor);
  cursor += ver.bytesRead;
  if (ver.value !== 1) throw new Error(`Unsupported CID version ${ver.value} (expected CIDv1)`);

  const codec = decodeUvarint(buf, cursor);
  cursor += codec.bytesRead;

  const hashCode = decodeUvarint(buf, cursor);
  cursor += hashCode.bytesRead;

  const digestLen = decodeUvarint(buf, cursor);
  cursor += digestLen.bytesRead;

  if (cursor + digestLen.value > buf.length) {
    throw new RangeError("Truncated CIDv1 multihash digest");
  }
  const digest = buf.subarray(cursor, cursor + digestLen.value);
  cursor += digestLen.value;

  const cidBytes = buf.slice(offset, cursor);
  return {
    version: ver.value,
    codec: codec.value,
    hashCode: hashCode.value,
    digestLength: digestLen.value,
    digest,
    cidBytes,
    cidString: encodeCidV1String(cidBytes),
    bytesRead: cursor - offset,
  };
}

/** Compute a deterministic IPLD CIDv1 (`base32` multibase `b...`) over raw bytes. */
export function computeCidV1(bytes: Uint8Array, codec: CidCodec = CODEC_RAW): string {
  return encodeCidV1String(computeCidV1Bytes(bytes, codec));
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
