/**
 * Pure TypeScript CIDv1 wire helpers, SHA-256 fallback & JCS canonical JSON (`storage/cid-codec.ts`).
 *
 * Zero `node:*` imports — works identically in Node.js and browser Web Workers.
 * Uses Web Crypto (`crypto.subtle`) when available (HTTPS / `localhost` / Node 20+), and
 * falls back seamlessly to pure-TS FIPS 180-4 SHA-256 on non-secure origins (e.g. LAN HTTP,
 * `file://`, or custom local hostnames where browsers omit `crypto.subtle`).
 */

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

export function base32Encode(bytes: Uint8Array): string {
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

export function base32Decode(str: string): Uint8Array {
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

/** Pack a 32-byte SHA-256 digest into raw binary CIDv1 bytes `<version=1><codec><0x12><0x20><sha256>`. */
export function cidV1BytesFromDigest(digest32: Uint8Array, codec: CidCodec = CODEC_RAW): Uint8Array {
  if (digest32.length !== 32) {
    throw new RangeError(`Expected 32-byte SHA-256 digest, got ${digest32.length}`);
  }
  const ver = encodeUvarint(0x01);
  const c = encodeUvarint(codec);
  const full = new Uint8Array(ver.length + c.length + 2 + 32);
  full.set(ver, 0);
  full.set(c, ver.length);
  full[ver.length + c.length] = 0x12; // sha2-256
  full[ver.length + c.length + 1] = 0x20; // 32 bytes
  full.set(digest32, ver.length + c.length + 2);
  return full;
}

/** Encode raw binary CIDv1 bytes into canonical lowercase base32 multibase string (`b...`). */
export function encodeCidV1String(cidBytes: Uint8Array): string {
  return "b" + base32Encode(cidBytes);
}

/** Quick structural sanity check for our base32 CIDv1 strings (`bafkrei...` / `baguqee...`). */
export function isValidCidV1(cid: string): boolean {
  return /^b[a-z2-7]{50,}$/.test(cid);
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

// ── Pure TypeScript FIPS 180-4 SHA-256 fallback (for non-secure browser contexts) ─

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** Pure-TS synchronous FIPS 180-4 SHA-256 returning a 32-byte digest. */
export function sha256Sync(bytes: Uint8Array): Uint8Array {
  const len = bytes.length;
  const totalLen = ((len + 9 + 63) >>> 6) << 6;
  const padded = new Uint8Array(totalLen);
  padded.set(bytes);
  padded[len] = 0x80;
  const bitLenHi = Math.floor(len / 0x20000000);
  const bitLenLo = (len << 3) >>> 0;
  const dv = new DataView(padded.buffer);
  dv.setUint32(totalLen - 8, bitLenHi, false);
  dv.setUint32(totalLen - 4, bitLenLo, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);

  for (let off = 0; off < totalLen; off += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = dv.getUint32(off + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const w15 = w[i - 15]!;
      const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
      const w2 = w[i - 2]!;
      const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outDv = new DataView(out.buffer);
  outDv.setUint32(0, h0, false);
  outDv.setUint32(4, h1, false);
  outDv.setUint32(8, h2, false);
  outDv.setUint32(12, h3, false);
  outDv.setUint32(16, h4, false);
  outDv.setUint32(20, h5, false);
  outDv.setUint32(24, h6, false);
  outDv.setUint32(28, h7, false);
  return out;
}

/**
 * Async SHA-256 digest: uses hardware-accelerated Web Crypto (`crypto.subtle`) when available,
 * and falls back transparently to pure-TS FIPS 180-4 `sha256Sync` on non-secure HTTP origins.
 */
export async function sha256Async(bytes: Uint8Array): Promise<Uint8Array> {
  const subtle = globalThis.crypto?.subtle;
  if (subtle) {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    return new Uint8Array(await subtle.digest("SHA-256", copy));
  }
  return sha256Sync(bytes);
}

/** Async SHA-256 CIDv1 computation (Web Crypto with automatic pure-TS fallback). */
export async function computeCidV1Async(bytes: Uint8Array, codec: CidCodec = CODEC_RAW): Promise<string> {
  const digest = await sha256Async(bytes);
  return encodeCidV1String(cidV1BytesFromDigest(digest, codec));
}

/** Async canonical `dag-json` block encoding via Web Crypto. */
export async function encodeDagJsonBlockAsync(value: unknown): Promise<{
  readonly cid: string;
  readonly bytes: Uint8Array;
}> {
  const text = canonicalJson(value);
  const bytes = new TextEncoder().encode(text);
  const cid = await computeCidV1Async(bytes, CODEC_DAG_JSON);
  return { cid, bytes };
}
