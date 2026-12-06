/**
 * Exact binary words `.u(v)` for rational external angles in [0, 1).
 * bigint only — no floats.
 */

export type Word = {
  /** Length of the preperiodic block `u`. */
  readonly preperiod: number;
  /** Length of the periodic block `v` (≥ 1). */
  readonly period: number;
  /**
   * Packed bits of `u||v`, length `preperiod + period`.
   * Bit `(len-1)` (highest) is the first angle digit.
   */
  readonly bits: bigint;
};

export type Rational = {
  readonly num: bigint;
  readonly den: bigint;
};

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

export function gcd(a: bigint, b: bigint): bigint {
  a = a < 0n ? -a : a;
  b = b < 0n ? -b : b;
  while (b !== 0n) {
    const t = a % b;
    a = b;
    b = t;
  }
  return a;
}

export function reduceRational(num: bigint, den: bigint): Rational {
  assert(den > 0n, "denominator must be positive");
  num %= den;
  if (num < 0n) num += den;
  const g = gcd(num, den);
  return { num: num / g, den: den / g };
}

export function bitLength(w: Word): number {
  return w.preperiod + w.period;
}

/** Extract bit i (0 = first / MSB of the word). */
export function bitAt(w: Word, i: number): 0 | 1 {
  const len = bitLength(w);
  assert(i >= 0 && i < len, "bit index out of range");
  const shift = BigInt(len - 1 - i);
  return Number((w.bits >> shift) & 1n) as 0 | 1;
}

export function bitsToString(w: Word): string {
  const len = bitLength(w);
  let s = "";
  for (let i = 0; i < len; i++) s += bitAt(w, i) === 1 ? "1" : "0";
  return s;
}

/** Raw combinatorial word (no rational rewrite). Used by tuning substitution. */
export function wordFromBitString(
  preperiod: number,
  period: number,
  bitStr: string,
): Word {
  assert(period >= 1, "period ≥ 1");
  assert(preperiod >= 0, "preperiod ≥ 0");
  assert(bitStr.length === preperiod + period, "bit string length mismatch");
  assert(/^[01]*$/.test(bitStr), "bits must be 0/1");
  const bits = bitStr.length === 0 ? 0n : BigInt("0b" + bitStr);
  return { preperiod, period, bits };
}

/** θ as reduced fraction in [0, 1). */
export function toRational(w: Word): Rational {
  const m = w.preperiod;
  const n = w.period;
  const len = m + n;
  if (n === 0) throw new Error("period ≥ 1");

  // value = u / 2^m + v / (2^m (2^n - 1))
  // where u is the integer from the first m bits, v from the next n bits.
  const all = w.bits;
  const vMask = (1n << BigInt(n)) - 1n;
  const v = all & vMask;
  const u = m > 0 ? all >> BigInt(n) : 0n;

  const twoM = 1n << BigInt(m);
  const twoN = 1n << BigInt(n);
  const denPeriod = twoN - 1n;

  // θ = (u * (2^n - 1) + v) / (2^m * (2^n - 1))
  const num = u * denPeriod + v;
  const den = twoM * denPeriod;
  return reduceRational(num, den);
}

/** Default safety bound on multiplicative order search (prevents DoS on huge denominators). */
export const DEFAULT_MAX_PERIOD = 4096 as const;

/**
 * Pure-`bigint` multiplicative order of 2 modulo an odd positive integer `oddMod`,
 * bounded by `maxPeriod` so untrusted/huge denominators can never stall or overflow `Number`.
 */
export function orderOf2ModBigInt(
  oddMod: bigint,
  maxPeriod: number = DEFAULT_MAX_PERIOD,
): number {
  assert(oddMod % 2n === 1n && oddMod > 0n, "odd modulus required");
  assert(
    Number.isSafeInteger(maxPeriod) && maxPeriod >= 1,
    "maxPeriod must be a positive safe integer",
  );
  if (oddMod === 1n) return 1;
  let x = 1n;
  for (let k = 1; k <= maxPeriod; k++) {
    x = (x * 2n) % oddMod;
    if (x === 1n) return k;
  }
  throw new Error(`order of 2 mod ${oddMod} exceeds maxPeriod ${maxPeriod}`);
}

/**
 * Binary expansion of p/den in lowest terms.
 * Dyadics use the `.w1(0)` writing (finite 1 then infinite 0s), not `.w0(1)`.
 */
export function fromRational(
  num: bigint,
  den: bigint,
  maxPeriod: number = DEFAULT_MAX_PERIOD,
): Word {
  const r = reduceRational(num, den);
  if (r.num === 0n) {
    // 0 = .(0)
    return { preperiod: 0, period: 1, bits: 0n };
  }

  // Factor den = 2^a * odd
  let a = 0;
  let odd = r.den;
  while (odd % 2n === 0n) {
    odd /= 2n;
    a++;
  }

  if (odd === 1n) {
    // Pure dyadic: write .bits with trailing 1 then period (0), preferring .w1(0).
    // Example: 1/2 = 1/2^1 → .1(0); 1/4 = 1/2^2 → .01(0); 3/4 = 3/2^2 → .11(0)
    // 3/8 = 011 → .011(0); 131/512 → nine bits ending in 1.
    const n = r.num;
    const digits: number[] = [];
    for (let i = 0; i < a; i++) {
      const bit = Number((n >> BigInt(a - 1 - i)) & 1n);
      digits.push(bit);
    }
    while (digits.length > 1 && digits[digits.length - 1] === 0) {
      digits.pop();
    }
    if (digits[digits.length - 1] !== 1) {
      throw new Error("internal: dyadic should end with 1 when num odd");
    }
    let bits = 0n;
    for (const d of digits) bits = (bits << 1n) | BigInt(d);
    // append the repeating 0 as period bit
    bits = bits << 1n; // period bit 0
    return { preperiod: digits.length, period: 1, bits };
  }

  // period = multiplicative order of 2 mod odd (pure bigint, bounded)
  const period = orderOf2ModBigInt(odd, maxPeriod);
  const preperiod = a;
  const digits: number[] = [];
  let x = r.num;
  const q = r.den;
  for (let i = 0; i < preperiod + period; i++) {
    x *= 2n;
    if (x >= q) {
      digits.push(1);
      x -= q;
    } else {
      digits.push(0);
    }
  }
  let bits = 0n;
  for (const d of digits) bits = (bits << 1n) | BigInt(d);
  return { preperiod, period, bits };
}

/**
 * Reduce to canonical form: strip a pure-periodic shift so the representation
 * of a given rational is unique, with dyadics as `.w1(0)`.
 */
export function normalizeWord(
  w: Word,
  maxPeriod: number = DEFAULT_MAX_PERIOD,
): Word {
  const r = toRationalRaw(w);
  return fromRational(r.num, r.den, maxPeriod);
}

function toRationalRaw(w: Word): Rational {
  const m = w.preperiod;
  const n = w.period;
  assert(n >= 1, "period ≥ 1");
  const vMask = (1n << BigInt(n)) - 1n;
  const v = w.bits & vMask;
  const u = m > 0 ? w.bits >> BigInt(n) : 0n;
  const denPeriod = (1n << BigInt(n)) - 1n;
  const num = u * denPeriod + v;
  const den = (1n << BigInt(m)) * denPeriod;
  return reduceRational(num, den);
}

/** Exact doubling map θ ↦ 2θ mod 1. */
export function doubleWord(w: Word): Word {
  const r = toRational(w);
  return fromRational((2n * r.num) % r.den, r.den);
}

export function compareWords(a: Word, b: Word): -1 | 0 | 1 {
  const ra = toRational(a);
  const rb = toRational(b);
  const left = ra.num * rb.den;
  const right = rb.num * ra.den;
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

export function wordsEqual(a: Word, b: Word): boolean {
  return compareWords(a, b) === 0;
}

/**
 * Dual dyadic writing: `.w1(0) ↔ .w0(1)`.
 * For non-dyadics (period block not all 0 or all 1), returns null.
 */
export function dualExpansion(w: Word): Word | null {
  const r = toRational(w);
  // Dyadic iff den is a power of 2
  let d = r.den;
  while (d % 2n === 0n) d /= 2n;
  if (d !== 1n) return null;

  // If canonical is .w1(0), dual is .w0(1) with same value.
  // Build .w0(1): take the preperiod bits of .u1(0) without the final 1,
  // append 0, period all 1s of length 1 — more generally:
  // .b0 b1 … b_{k-2} 1 (0)  ↔  .b0 b1 … b_{k-2} 0 (1)
  const m = w.preperiod;
  const n = w.period;
  const periodAll0 = n === 1 && bitAt(w, m) === 0;
  const periodAll1 = n === 1 && bitAt(w, m) === 1;

  if (periodAll0 && m >= 1 && bitAt(w, m - 1) === 1) {
    // .w1(0) → .w0(1)
    let bits = 0n;
    for (let i = 0; i < m - 1; i++) {
      bits = (bits << 1n) | BigInt(bitAt(w, i));
    }
    bits = (bits << 1n) | 0n; // the flipped terminator position
    bits = (bits << 1n) | 1n; // period (1)
    return normalizeWord({ preperiod: m, period: 1, bits });
  }

  if (periodAll1 && m >= 1 && bitAt(w, m - 1) === 0) {
    // .w0(1) → .w1(0)
    let bits = 0n;
    for (let i = 0; i < m - 1; i++) {
      bits = (bits << 1n) | BigInt(bitAt(w, i));
    }
    bits = (bits << 1n) | 1n;
    bits = (bits << 1n) | 0n;
    return normalizeWord({ preperiod: m, period: 1, bits });
  }

  // 0 = .(0) dual .(1) which is also 0? Skip — 1 = .(1) is not dyadic tip style.
  if (r.num === 0n) {
    return { preperiod: 0, period: 1, bits: 1n }; // .(1) = 1 ≡ 0 mod 1, same point
  }
  return null;
}

/** Lexicographic / numeric less-than on angles. */
export function wordLess(a: Word, b: Word): boolean {
  return compareWords(a, b) < 0;
}
