/**
 * Bytes ↔ terminated dyadic model word `.w1`, prefix chains, versioned wire form.
 */

import {
  type Rational,
  type Word,
  bitAt,
  bitLength,
  fromRational,
  reduceRational,
  toRational,
  wordFromBitString,
} from "../word/index.ts";

/** Version 0 conventions — see spec/conventions.md. */
export const CODEC_VERSION = 0 as const;

/** Default wire safety bounds for `deserializeWord` (DoS protection). */
export const MAX_WIRE_WORD_PREPERIOD = 65536 as const;
export const MAX_WIRE_WORD_PERIOD = 4096 as const;

/**
 * Decode a terminated dyadic model word `.w1(0)` back into its exact data bits `(N, L, bitStr)`.
 * Inverse of `angleFromBitInteger(N, L)` / `wordFromBytes(bytes)`.
 */
export function bitsFromWord(w: Word): { N: bigint; L: number; bitStr: string } {
  const r = toRational(w);
  let den = r.den;
  let exp = 0;
  while (den % 2n === 0n) {
    den /= 2n;
    exp++;
  }
  if (den !== 1n || exp < 1 || (r.num & 1n) === 0n) {
    throw new Error("bitsFromWord expects a terminated dyadic model tip .w1(0)");
  }
  const L = exp - 1;
  const N = (r.num - 1n) >> 1n;
  let bitStr = "";
  for (let i = L - 1; i >= 0; i--) {
    bitStr += (N >> BigInt(i)) & 1n ? "1" : "0";
  }
  return { N, L, bitStr };
}

/**
 * Decode a byte-aligned terminated dyadic model word `.w1(0)` back into raw bytes (`Uint8Array`).
 * Inverse of `wordFromBytes(bytes)`. Throws if `L % 8 !== 0` or `w` is not a terminated dyadic tip.
 */
export function bytesFromWord(w: Word): Uint8Array {
  const { bitStr, L } = bitsFromWord(w);
  if (L % 8 !== 0) {
    throw new Error(`bytesFromWord requires byte-aligned bit length (got L=${L})`);
  }
  const out = new Uint8Array(L / 8);
  for (let i = 0; i < out.length; i++) {
    let b = 0;
    for (let j = 0; j < 8; j++) {
      b = (b << 1) | (bitStr[i * 8 + j] === "1" ? 1 : 0);
    }
    out[i] = b;
  }
  return out;
}

/**
 * For a bit-string of length L with MSB-first integer value N,
 * the model tip is (2N + 1) / 2^(L+1).
 */
export function angleFromBitInteger(N: bigint, L: number): Rational {
  if (L < 0) throw new Error("L ≥ 0");
  if (L === 0) {
    // empty string → tip 1/2
    return { num: 1n, den: 2n };
  }
  const num = 2n * N + 1n;
  const den = 1n << BigInt(L + 1);
  return reduceRational(num, den);
}

/** Pack bits MSB-first from a byte payload (version 0). */
export function bitsFromBytes(bytes: Uint8Array): { N: bigint; L: number; bitStr: string } {
  let N = 0n;
  let L = 0;
  let bitStr = "";
  for (const b of bytes) {
    for (let i = 7; i >= 0; i--) {
      const bit = (b >> i) & 1;
      N = (N << 1n) | BigInt(bit);
      bitStr += bit ? "1" : "0";
      L++;
    }
  }
  return { N, L, bitStr };
}

/** Model word for a UTF-8 / raw byte string (terminated dyadic). */
export function wordFromBytes(bytes: Uint8Array): Word {
  const { N, L } = bitsFromBytes(bytes);
  const { num, den } = angleFromBitInteger(N, L);
  return fromRational(num, den);
}

/** Model word for a single byte (e.g. ASCII `'A'`). */
export function wordFromByte(byte: number): Word {
  return wordFromBytes(Uint8Array.of(byte & 0xff));
}

/**
 * Prefix chain for a payload: empty → 1/2, then each successive data-bit tip
 * `(2N_k+1)/2^(k+1)` for k = 1..L. Length L+1.
 */
export function prefixChainFromBytes(bytes: Uint8Array): Word[] {
  const { bitStr, L } = bitsFromBytes(bytes);
  const out: Word[] = [fromRational(1n, 2n)];
  let N = 0n;
  for (let k = 1; k <= L; k++) {
    N = (N << 1n) | BigInt(bitStr[k - 1] === "1" ? 1 : 0);
    const { num, den } = angleFromBitInteger(N, k);
    out.push(fromRational(num, den));
  }
  return out;
}

/** Prefix chain already stored as a terminated model word's data bits (works for ANY bit length L). */
export function prefixChainFromWord(w: Word): Word[] {
  const { bitStr, L } = bitsFromWord(w);
  const out: Word[] = [fromRational(1n, 2n)];
  let N = 0n;
  for (let k = 1; k <= L; k++) {
    N = (N << 1n) | BigInt(bitStr[k - 1] === "1" ? 1 : 0);
    const { num, den } = angleFromBitInteger(N, k);
    out.push(fromRational(num, den));
  }
  return out;
}

/** All generation-`g` tips: L = g-1 data bits ⇒ den = 2^g, odd numerators. Count = 2^{g-1}. */
export function generationTips(generation: number): Word[] {
  if (generation < 1) throw new Error("generation ≥ 1");
  const L = generation - 1;
  const count = 1 << L;
  const out: Word[] = [];
  for (let N = 0; N < count; N++) {
    const { num, den } = angleFromBitInteger(BigInt(N), L);
    out.push(fromRational(num, den));
  }
  return out;
}

export type WireWord = {
  version: typeof CODEC_VERSION;
  preperiod: number;
  period: number;
  /** MSB-first bit payload, zero-padded on the right to a whole number of bytes. */
  payload: Uint8Array;
};

export function serializeWord(w: Word, version: typeof CODEC_VERSION = CODEC_VERSION): Uint8Array {
  if (version !== 0) throw new Error(`unsupported codec version ${version}`);
  const len = bitLength(w);
  const byteLen = Math.ceil(len / 8);
  const payload = new Uint8Array(byteLen);
  for (let i = 0; i < len; i++) {
    if (bitAt(w, i) === 1) {
      const bi = i >> 3;
      const bj = 7 - (i & 7);
      payload[bi]! |= 1 << bj;
    }
  }
  const out = new Uint8Array(9 + byteLen);
  out[0] = version;
  const pp = w.preperiod >>> 0;
  const per = w.period >>> 0;
  out[1] = (pp >>> 24) & 0xff;
  out[2] = (pp >>> 16) & 0xff;
  out[3] = (pp >>> 8) & 0xff;
  out[4] = pp & 0xff;
  out[5] = (per >>> 24) & 0xff;
  out[6] = (per >>> 16) & 0xff;
  out[7] = (per >>> 8) & 0xff;
  out[8] = per & 0xff;
  out.set(payload, 9);
  return out;
}

export type WireWordDecodeLimits = {
  readonly maxPreperiod?: number;
  readonly maxPeriod?: number;
};

export function deserializeWord(
  buf: Uint8Array,
  limits: WireWordDecodeLimits = {},
): Word {
  if (buf.length < 9) throw new Error("wire buffer too short");
  const version = buf[0];
  if (version !== CODEC_VERSION) throw new Error(`unsupported codec version ${version}`);
  const maxPreperiod = limits.maxPreperiod ?? MAX_WIRE_WORD_PREPERIOD;
  const maxPeriod = limits.maxPeriod ?? MAX_WIRE_WORD_PERIOD;
  const preperiod =
    ((buf[1]! << 24) | (buf[2]! << 16) | (buf[3]! << 8) | buf[4]!) >>> 0;
  const period =
    ((buf[5]! << 24) | (buf[6]! << 16) | (buf[7]! << 8) | buf[8]!) >>> 0;
  if (period < 1) throw new Error("wire word period must be >= 1");
  if (preperiod > maxPreperiod) {
    throw new Error(`wire word preperiod ${preperiod} exceeds limit ${maxPreperiod}`);
  }
  if (period > maxPeriod) {
    throw new Error(`wire word period ${period} exceeds limit ${maxPeriod}`);
  }
  const len = preperiod + period;
  const expectedByteLen = Math.ceil(len / 8);
  const payload = buf.subarray(9);
  if (payload.length < expectedByteLen) {
    throw new Error("wire word buffer truncated");
  }
  if (payload.length > expectedByteLen) {
    throw new Error("trailing bytes in wire word");
  }
  const unusedBits = expectedByteLen * 8 - len;
  if (unusedBits > 0) {
    const mask = (1 << unusedBits) - 1;
    if ((payload[expectedByteLen - 1]! & mask) !== 0) {
      throw new Error("non-zero padding bits in wire word");
    }
  }
  let bitStr = "";
  for (let i = 0; i < len; i++) {
    const bi = i >> 3;
    const bj = 7 - (i & 7);
    const bit = (payload[bi]! >> bj) & 1;
    bitStr += bit ? "1" : "0";
  }
  return wordFromBitString(preperiod, period, bitStr);
}

export function rationalToString(r: Rational): string {
  return `${r.num}/${r.den}`;
}
