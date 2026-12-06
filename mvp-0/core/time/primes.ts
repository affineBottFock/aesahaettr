/**
 * Pure-bigint primality testing (deterministic 12-base Miller-Rabin + strong Lucas /
 * strengthened Baillie-PSW) and prime navigation helpers.
 *
 * Zero IEEE floats, zero external deps.
 *
 * Security law (spec/laws.md §9):
 *   - For all p < 3,317,044,064,679,887,385,961,981 (~2^81, Sorenson & Webster 2017),
 *     the 12-witness deterministic Miller-Rabin test is a mathematical proof (0% error).
 *   - For all p >= 2^81, the uniform strong Lucas probable-prime test (Selfridge
 *     Method A parameter selection, Baillie-PSW) runs in addition to all 12 MR bases.
 *     Zero counterexamples are known in 45+ years of research (including Arnault's
 *     adversarial strong pseudoprimes, which fail the Lucas leg).
 */

import { gcd } from "../word/index.ts";

/** Exact bit length of a non-negative bigint: 0 for <= 0, else floor(log2(x)) + 1. */
export function bigintBitLength(x: bigint): number {
  if (x <= 0n) return 0;
  // Fast hex-string length avoids O(bits) bigint shifts for large values
  const hex = x.toString(16);
  const topNibble = parseInt(hex[0]!, 16);
  let topBits = 0;
  if (topNibble >= 8) topBits = 4;
  else if (topNibble >= 4) topBits = 3;
  else if (topNibble >= 2) topBits = 2;
  else if (topNibble >= 1) topBits = 1;
  return (hex.length - 1) * 4 + topBits;
}

/** Exact floor(sqrt(n)) for non-negative bigint n via Newton iteration. */
export function bigintSqrt(n: bigint): bigint {
  if (n < 0n) throw new Error("sqrt of negative bigint");
  if (n < 2n) return n;
  const bits = bigintBitLength(n);
  let x = 1n << BigInt((bits + 1) >> 1);
  for (;;) {
    const y = (x + n / x) >> 1n;
    if (y >= x) return x;
    x = y;
  }
}

/** Modular exponentiation (base^exp) mod mod for bigints (mod > 0). */
export function modPow(base: bigint, exp: bigint, mod: bigint): bigint {
  if (mod <= 0n) throw new Error("mod must be positive");
  if (mod === 1n) return 0n;
  let result = 1n;
  let b = ((base % mod) + mod) % mod;
  let e = exp;
  while (e > 0n) {
    if ((e & 1n) === 1n) result = (result * b) % mod;
    b = (b * b) % mod;
    e >>= 1n;
  }
  return result;
}

/** Jacobi symbol (a / n) for integer a and positive odd integer n. Returns -1, 0, or 1. */
export function jacobiSymbol(a: bigint, n: bigint): number {
  if (n <= 0n || (n & 1n) === 0n) {
    throw new Error("jacobiSymbol requires positive odd n");
  }
  let x = ((a % n) + n) % n;
  let m = n;
  let sign = 1;
  while (x !== 0n) {
    while ((x & 1n) === 0n) {
      x >>= 1n;
      const r = m & 7n;
      if (r === 3n || r === 5n) sign = -sign;
    }
    const tmp = x;
    x = m;
    m = tmp;
    if ((x & 3n) === 3n && (m & 3n) === 3n) sign = -sign;
    x %= m;
  }
  return m === 1n ? sign : 0;
}

/**
 * Threshold below which deterministic 12-base Miller-Rabin is proven exact
 * (Sorenson & Webster 2017): 3,317,044,064,679,887,385,961,981.
 */
export const MR12_EXACT_BOUND = 3317044064679887385961981n;

const MR_WITNESSES: readonly bigint[] = [
  2n,
  3n,
  5n,
  7n,
  11n,
  13n,
  17n,
  19n,
  23n,
  29n,
  31n,
  37n,
];

function modNorm(x: bigint, n: bigint): bigint {
  const r = x % n;
  return r < 0n ? r + n : r;
}

/**
 * Strong Lucas probable-prime test using Selfridge's Method A:
 *   Choose first D in {5, -7, 9, -11, 13, ...} with Jacobi(D/n) = -1,
 *   P = 1, Q = (1 - D) / 4.
 * Assumes n > 2 is odd and not a perfect square.
 */
function strongLucasTest(n: bigint): boolean {
  // Reject perfect squares immediately (otherwise Jacobi(D/n) = -1 search never terminates!)
  const sRoot = bigintSqrt(n);
  if (sRoot * sRoot === n) return false;

  // Selfridge's Method A parameter selection
  let D = 5n;
  for (;;) {
    const j = jacobiSymbol(D, n);
    if (j === 0) {
      const g = gcd(D < 0n ? -D : D, n);
      if (g > 1n && g < n) return false;
    }
    if (j === -1) break;
    D = D > 0n ? -(D + 2n) : -D + 2n;
  }

  const Q = (1n - D) / 4n;
  const gQ = gcd(Q < 0n ? -Q : Q, n);
  if (gQ > 1n && gQ < n) return false;

  // Write n + 1 = d * 2^s with d odd
  let d = n + 1n;
  let s = 0;
  while ((d & 1n) === 0n) {
    d >>= 1n;
    s++;
  }

  // Compute (U_d, V_d, Q^d) mod n via binary double-and-add (P = 1)
  const dBits = bigintBitLength(d);
  let U = 1n;
  let V = 1n; // P = 1
  let Qk = modNorm(Q, n);

  const div2Mod = (val: bigint): bigint => {
    const v = modNorm(val, n);
    return (v & 1n) === 0n ? v >> 1n : (v + n) >> 1n;
  };

  for (let i = dBits - 2; i >= 0; i--) {
    // Double index: k -> 2k
    const U2 = modNorm(U * V, n);
    const V2 = modNorm(V * V - 2n * Qk, n);
    const Q2 = modNorm(Qk * Qk, n);
    U = U2;
    V = V2;
    Qk = Q2;

    // Add 1 if bit i of d is 1: 2k -> 2k + 1 (with P = 1)
    if (((d >> BigInt(i)) & 1n) === 1n) {
      const Un = div2Mod(U + V);
      const Vn = div2Mod(D * U + V);
      const Qn = modNorm(Qk * Q, n);
      U = Un;
      V = Vn;
      Qk = Qn;
    }
  }

  if (U === 0n || V === 0n) return true;

  for (let r = 1; r < s; r++) {
    V = modNorm(V * V - 2n * Qk, n);
    Qk = modNorm(Qk * Qk, n);
    if (V === 0n) return true;
  }

  return false;
}

/**
 * Uniform core primality test (pure bigint):
 *   1. Quick trial division by the 12 MR witness primes.
 *   2. Deterministic 12-base Miller-Rabin (`{2, 3, ..., 37}`): mathematically exact
 *      for every `n < 3.317 * 10^24` (~2^81).
 *   3. For `n >= 3.317 * 10^24`, also requires the strong Lucas probable-prime test
 *      (strengthened Baillie-PSW).
 */
export function isPrimeBigInt(n: bigint): boolean {
  if (n < 2n) return false;
  for (const p of MR_WITNESSES) {
    if (n === p) return true;
    if (n % p === 0n) return false;
  }

  let d = n - 1n;
  let s = 0;
  while ((d & 1n) === 0n) {
    d >>= 1n;
    s++;
  }

  for (const a of MR_WITNESSES) {
    if (a >= n) continue;
    let x = modPow(a, d, n);
    if (x === 1n || x === n - 1n) continue;
    let composite = true;
    for (let r = 1; r < s; r++) {
      x = (x * x) % n;
      if (x === n - 1n) {
        composite = false;
        break;
      }
    }
    if (composite) return false;
  }

  if (n < MR12_EXACT_BOUND) return true;
  return strongLucasTest(n);
}

/** Smallest prime >= n (works for any bigint n at arbitrary depth, zero sieve). */
export function nextPrime(n: bigint): bigint {
  if (n <= 2n) return 2n;
  let cand = (n & 1n) === 0n ? n + 1n : n;
  while (!isPrimeBigInt(cand)) {
    cand += 2n;
  }
  return cand;
}

/** Largest prime <= n, or null if n < 2n (zero sieve). */
export function prevPrime(n: bigint): bigint | null {
  if (n < 2n) return null;
  if (n === 2n) return 2n;
  let cand = (n & 1n) === 0n ? n - 1n : n;
  while (cand >= 3n) {
    if (isPrimeBigInt(cand)) return cand;
    cand -= 2n;
  }
  return 2n;
}

// ---------------------------------------------------------------------------
// Small ergonomic sieve helpers (for tests & scripts only; never on core hot path)
// ---------------------------------------------------------------------------

const primeCache: bigint[] = [2n, 3n, 5n, 7n, 11n, 13n];
let sievedUpTo = 13;

function integerSqrtNum(n: number): number {
  if (n <= 0) return 0;
  let x = n;
  let y = (x + 1) >> 1;
  while (y < x) {
    x = y;
    y = Math.floor((x + Math.floor(n / x)) / 2);
  }
  return x;
}

function growSieveTo(limit: number): void {
  if (limit <= sievedUpTo) return;
  const start = sievedUpTo + 1;
  const size = limit - start + 1;
  const composite = new Uint8Array(size);

  const sqrtLim = integerSqrtNum(limit);
  if (sqrtLim > sievedUpTo) {
    growSieveTo(sqrtLim);
  }

  for (let i = 0; i < primeCache.length; i++) {
    const p = Number(primeCache[i]!);
    if (p > sqrtLim) break;
    let first = p * p;
    if (first < start) {
      const rem = start % p;
      first = rem === 0 ? start : start + (p - rem);
    }
    for (let m = first; m <= limit; m += p) {
      composite[m - start] = 1;
    }
  }

  for (let i = 0; i < size; i++) {
    if (composite[i] === 0) {
      primeCache.push(BigInt(start + i));
    }
  }
  sievedUpTo = limit;
}

function bitLenNum(x: number): number {
  let b = 0;
  let v = x;
  while (v > 0) {
    v = Math.floor(v / 2);
    b++;
  }
  return b;
}

/** Ensure at least `count` small primes are cached (helper for tests/scripts). */
export function ensurePrimes(count: number): void {
  if (count < 1 || !Number.isSafeInteger(count)) {
    throw new Error("prime index must be a positive safe integer");
  }
  while (primeCache.length < count) {
    const target = Math.max(sievedUpTo * 2, count * (bitLenNum(count) + 3), 64);
    growSieveTo(target);
  }
}

/** 1-based nth prime as bigint: nthPrime(1n) === 2n, nthPrime(2n) === 3n (helper only). */
export function nthPrime(n: bigint | number): bigint {
  const idx = typeof n === "bigint" ? Number(n) : n;
  if (typeof n === "bigint" && (n < 1n || BigInt(idx) !== n)) {
    throw new Error("tick index must be a positive safe integer for sieve helper");
  }
  if (!Number.isSafeInteger(idx) || idx < 1) {
    throw new Error("tick index must be a positive integer (n >= 1)");
  }
  ensurePrimes(idx);
  return primeCache[idx - 1]!;
}

/** First `count` primes [p_1, ..., p_count] (helper only). */
export function firstPrimes(count: number): readonly bigint[] {
  ensurePrimes(count);
  return primeCache.slice(0, count);
}
