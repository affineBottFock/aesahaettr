/**
 * Tuning substitution 0 ↦ B0, 1 ↦ B1; base composition; twin derivation.
 */

import {
  type Word,
  bitAt,
  bitLength,
  fromRational,
  toRational,
  wordFromBitString,
  wordsEqual,
} from "../word/index.ts";
import { isValidRootPair, lavaursPairs } from "../combinatorics/index.ts";

export type Alphabet = {
  /** Block substituted for bit 0 (length = period of the base). */
  readonly B0: string;
  /** Block substituted for bit 1. */
  readonly B1: string;
};

/** Root alphabet of the period-2 bulb at c0 = −1: 0→01, 1→10. */
export const PERIOD2_ALPHABET: Alphabet = { B0: "01", B1: "10" };

export function alphabetsEqual(a: Alphabet, b: Alphabet): boolean {
  return a.B0 === b.B0 && a.B1 === b.B1;
}

export function alphabetFromRootPair(B0: string, B1: string): Alphabet {
  if (B0.length < 2 || B0.length !== B1.length) {
    throw new Error("B0 and B1 must be equal-length binary blocks of period >= 2");
  }
  if (!/^[01]+$/.test(B0) || !/^[01]+$/.test(B1)) {
    throw new Error("blocks must be binary");
  }
  if (!isValidRootPair(B0, B1)) {
    throw new Error(`(${B0}, ${B1}) is not a valid Lavaurs characteristic root pair`);
  }
  return { B0, B1 };
}

/** Lavaurs root pair for period n → alphabet (lower angle bits, higher angle bits). */
export function alphabetFromPeriod(n: number, pairIndex = 0): Alphabet {
  const pairs = lavaursPairs(n);
  const pair = pairs[pairIndex];
  if (!pair) throw new Error(`no pair ${pairIndex} at period ${n}`);
  const [lo, hi] = pair;
  const den = (1n << BigInt(n)) - 1n;
  const b0 = ((lo.num * den) / lo.den).toString(2).padStart(n, "0");
  const b1 = ((hi.num * den) / hi.den).toString(2).padStart(n, "0");
  return alphabetFromRootPair(b0, b1);
}

function expandBits(bitStr: string, A: Alphabet): string {
  let out = "";
  for (const ch of bitStr) {
    out += ch === "0" ? A.B0 : A.B1;
  }
  return out;
}

/**
 * Apply tuning substitution to a word.
 * Preperiod and period blocks are expanded; period length becomes period * |B0|.
 */
export function tune(w: Word, A: Alphabet): Word {
  const p = A.B0.length;
  let u = "";
  for (let i = 0; i < w.preperiod; i++) u += bitAt(w, i) === 1 ? "1" : "0";
  let v = "";
  for (let i = 0; i < w.period; i++) {
    v += bitAt(w, w.preperiod + i) === 1 ? "1" : "0";
  }
  const U = expandBits(u, A);
  const V = expandBits(v, A);
  return wordFromBitString(U.length, V.length, U + V);
}

/** Compose alphabets: first apply inner, then outer (associativity of tuning). */
export function composeAlphabets(outer: Alphabet, inner: Alphabet): Alphabet {
  return {
    B0: expandBits(inner.B0, outer),
    B1: expandBits(inner.B1, outer),
  };
}

/**
 * Twin of a model (or already-expanded) dyadic tip under alphabet A:
 * tune the dual writing `.w0(1)` of the model `.w1(0)`.
 */
export function twinOfTuned(
  model: Word,
  A: Alphabet,
): { ray: Word; twin: Word } {
  const r = toRational(model);
  // Model tip as .w1(0)
  const ray = tune(model, A);
  // Dual: if model is dyadic .w1(0), dual is .w0(1) with same rational
  const dual = dualModelWriting(model);
  const twin = tune(dual, A);
  void r;
  return { ray, twin };
}

/**
 * Prefer the non-canonical `.w0(1)` writing of a dyadic for twin derivation.
 */
export function dualModelWriting(model: Word): Word {
  const r = toRational(model);
  let d = r.den;
  while (d % 2n === 0n) d /= 2n;
  if (d !== 1n) {
    throw new Error("dualModelWriting expects a dyadic model tip");
  }
  // Build .w0(1) explicitly from the .w1(0) form
  // Canonical model from fromRational is .w1(0): preperiod bits end with 1, period 0.
  const m = model.preperiod;
  if (model.period !== 1 || bitAt(model, m) !== 0) {
    // Already something else — still produce equal dual via rational rewrite:
    // θ = num/2^a = .bits; construct preperiod = a, last bit 0, period (1)
    let a = 0;
    let den = r.den;
    while (den % 2n === 0n) {
      den /= 2n;
      a++;
    }
    // digits of .w1(0)
    const w1 = fromRational(r.num, r.den);
    const pre = w1.preperiod;
    let bits = 0n;
    for (let i = 0; i < pre - 1; i++) bits = (bits << 1n) | BigInt(bitAt(w1, i));
    bits = (bits << 1n) | 0n;
    bits = (bits << 1n) | 1n;
    return wordFromBitString(pre, 1, bitStringFromPacked(bits, pre + 1));
  }
  let bits = 0n;
  for (let i = 0; i < m - 1; i++) bits = (bits << 1n) | BigInt(bitAt(model, i));
  bits = (bits << 1n) | 0n;
  bits = (bits << 1n) | 1n;
  return wordFromBitString(m, 1, bitStringFromPacked(bits, m + 1));
}

function bitStringFromPacked(bits: bigint, len: number): string {
  let s = "";
  for (let i = 0; i < len; i++) {
    const shift = BigInt(len - 1 - i);
    s += (bits >> shift) & 1n ? "1" : "0";
  }
  return s;
}

/** Empty-string tip 1/2 tuned by A → the two co-landing rays of the copy tip. */
export function emptyStringTwins(A: Alphabet): { lower: Word; higher: Word } {
  const tip = fromRational(1n, 2n); // .1(0)
  const { ray, twin } = twinOfTuned(tip, A);
  if (wordsEqual(ray, twin)) {
    return { lower: ray, higher: twin };
  }
  const cmp = (() => {
    const a = toRational(ray);
    const b = toRational(twin);
    return a.num * b.den < b.num * a.den;
  })();
  return cmp ? { lower: ray, higher: twin } : { lower: twin, higher: ray };
}

/** Flat expanded bit string of a word (u then one period of v). */
export function flatBitString(w: Word): string {
  let s = "";
  for (let i = 0; i < bitLength(w); i++) s += bitAt(w, i) === 1 ? "1" : "0";
  return s;
}

export function tuneBitString(bitStr: string, A: Alphabet): string {
  return expandBits(bitStr, A);
}
