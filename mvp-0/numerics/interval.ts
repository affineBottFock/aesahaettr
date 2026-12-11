/**
 * Directed-rounding IEEE-754 real & complex interval arithmetic (`numerics/interval.ts`).
 *
 * Implements rigorous outward-rounded arithmetic in pure TypeScript with zero external
 * dependencies using exact IEEE-754 binary64 bit stepping (`nextDown` / `nextUp`):
 *   - Every elementary real operation `[a, b] op [c, d]` wraps its IEEE-754 round-to-nearest
 *     bounds with `nextDown(lo)` and `nextUp(hi)` so the exact mathematical result is
 *     provably enclosed inside `[lo, hi]` (barring overflow to `±Infinity`).
 *   - Complex rectangular boxes `CInterval = { re: Interval, im: Interval }` lift all
 *     arithmetic and exact Mandelbrot critical-orbit polynomial jets `f_c^k(0)` and
 *     derivatives `d/dc f_c^k(0)` to rigorous interval enclosures.
 *
 * Strictly outside `core/` — derived numeric certification never participates in
 * Layer-0 address equality.
 */

import type { Complex } from "./complex.ts";

/** Closed real interval `[lo, hi]` with `lo <= hi`. */
export type Interval = {
  readonly lo: number;
  readonly hi: number;
};

/** Closed complex rectangular box `re + i·im`. */
export type CInterval = {
  readonly re: Interval;
  readonly im: Interval;
};

// Shared 8-byte scratch buffer for exact IEEE-754 binary64 <-> int64 bit reinterpretation.
// Single-threaded JS execution guarantees zero data races on this scratch buffer.
const _f64Buf = new ArrayBuffer(8);
const _f64View = new Float64Array(_f64Buf);
const _u64View = new BigUint64Array(_f64Buf);

const SIGN_MASK = 0x8000_0000_0000_0000n;
const NEG_MIN_SUBNORMAL_BITS = 0x8000_0000_0000_0001n;
const POS_MIN_SUBNORMAL_BITS = 0x0000_0000_0000_0001n;

/**
 * Return the smallest representable IEEE-754 binary64 number strictly greater than `x`
 * (or `+Infinity` if `x === +Infinity`, `NaN` if `Number.isNaN(x)`).
 */
export function nextUp(x: number): number {
  if (Number.isNaN(x) || x === Number.POSITIVE_INFINITY) return x;
  if (x === Number.NEGATIVE_INFINITY) return -Number.MAX_VALUE;
  if (x === 0) {
    _u64View[0] = POS_MIN_SUBNORMAL_BITS;
    return _f64View[0]!;
  }
  _f64View[0] = x;
  const bits = _u64View[0]!;
  if (x > 0) {
    _u64View[0] = bits + 1n;
  } else {
    // Negative finite number: decrementing magnitude moves toward +Infinity
    const mag = bits & ~SIGN_MASK;
    _u64View[0] = mag === 1n ? 0n : bits - 1n;
  }
  return _f64View[0]!;
}

/**
 * Return the largest representable IEEE-754 binary64 number strictly less than `x`
 * (or `-Infinity` if `x === -Infinity`, `NaN` if `Number.isNaN(x)`).
 */
export function nextDown(x: number): number {
  if (Number.isNaN(x) || x === Number.NEGATIVE_INFINITY) return x;
  if (x === Number.POSITIVE_INFINITY) return Number.MAX_VALUE;
  if (x === 0) {
    _u64View[0] = NEG_MIN_SUBNORMAL_BITS;
    return _f64View[0]!;
  }
  _f64View[0] = x;
  const bits = _u64View[0]!;
  if (x > 0) {
    const mag = bits & ~SIGN_MASK;
    _u64View[0] = mag === 1n ? 0n : bits - 1n;
  } else {
    // Negative finite number: incrementing magnitude moves toward -Infinity
    _u64View[0] = bits + 1n;
  }
  return _f64View[0]!;
}

/** Construct a degenerate (exact point) interval `[x, x]`. */
export function iPoint(x: number): Interval {
  return { lo: x, hi: x };
}

/** Construct a closed real interval `[lo, hi]` (validating finite ordered bounds). */
export function iMake(lo: number, hi: number): Interval {
  if (Number.isNaN(lo) || Number.isNaN(hi) || lo > hi) {
    return { lo: Number.NEGATIVE_INFINITY, hi: Number.POSITIVE_INFINITY };
  }
  return { lo, hi };
}

export function iIsFinite(a: Interval): boolean {
  return Number.isFinite(a.lo) && Number.isFinite(a.hi) && a.lo <= a.hi;
}

/** Outward-rounded real interval addition `[a.lo + b.lo, a.hi + b.hi]`. */
export function iAdd(a: Interval, b: Interval): Interval {
  return {
    lo: nextDown(a.lo + b.lo),
    hi: nextUp(a.hi + b.hi),
  };
}

/** Outward-rounded real interval subtraction `[a.lo - b.hi, a.hi - b.lo]`. */
export function iSub(a: Interval, b: Interval): Interval {
  return {
    lo: nextDown(a.lo - b.hi),
    hi: nextUp(a.hi - b.lo),
  };
}

/** Exact real interval negation (bit-flip only, zero rounding error). */
export function iNeg(a: Interval): Interval {
  return { lo: -a.hi, hi: -a.lo };
}

/** Outward-rounded real interval multiplication. */
export function iMul(a: Interval, b: Interval): Interval {
  const p1 = a.lo * b.lo;
  const p2 = a.lo * b.hi;
  const p3 = a.hi * b.lo;
  const p4 = a.hi * b.hi;
  const lo = Math.min(p1, p2, p3, p4);
  const hi = Math.max(p1, p2, p3, p4);
  if (Number.isNaN(lo) || Number.isNaN(hi)) {
    return { lo: Number.NEGATIVE_INFINITY, hi: Number.POSITIVE_INFINITY };
  }
  return { lo: nextDown(lo), hi: nextUp(hi) };
}

/** Tight outward-rounded squaring `a^2` (exploiting `x^2 >= 0` when `0 ∈ a`). */
export function iSqr(a: Interval): Interval {
  if (a.lo >= 0) {
    return { lo: nextDown(a.lo * a.lo), hi: nextUp(a.hi * a.hi) };
  }
  if (a.hi <= 0) {
    return { lo: nextDown(a.hi * a.hi), hi: nextUp(a.lo * a.lo) };
  }
  const m = Math.max(-a.lo, a.hi);
  return { lo: 0, hi: nextUp(m * m) };
}

/** Outward-rounded multiplication by an exact scalar `k` (exact for powers of 2 like `2`). */
export function iScale(a: Interval, k: number): Interval {
  if (k === 0) return { lo: 0, hi: 0 };
  if (k === 1) return a;
  if (k === -1) return iNeg(a);
  if (k === 2) {
    // Multiplying finite normal numbers by 2 is exact except at overflow; still guard outward
    const lo = a.lo * 2;
    const hi = a.hi * 2;
    return {
      lo: Number.isFinite(lo) ? lo : Number.NEGATIVE_INFINITY,
      hi: Number.isFinite(hi) ? hi : Number.POSITIVE_INFINITY,
    };
  }
  if (k > 0) {
    return { lo: nextDown(a.lo * k), hi: nextUp(a.hi * k) };
  }
  return { lo: nextDown(a.hi * k), hi: nextUp(a.lo * k) };
}

/** Outward-rounded real interval division (returns `[-∞, +∞]` if `0 ∈ b`). */
export function iDiv(a: Interval, b: Interval): Interval {
  if (b.lo <= 0 && b.hi >= 0) {
    return { lo: Number.NEGATIVE_INFINITY, hi: Number.POSITIVE_INFINITY };
  }
  const q1 = a.lo / b.lo;
  const q2 = a.lo / b.hi;
  const q3 = a.hi / b.lo;
  const q4 = a.hi / b.hi;
  const lo = Math.min(q1, q2, q3, q4);
  const hi = Math.max(q1, q2, q3, q4);
  if (Number.isNaN(lo) || Number.isNaN(hi)) {
    return { lo: Number.NEGATIVE_INFINITY, hi: Number.POSITIVE_INFINITY };
  }
  return { lo: nextDown(lo), hi: nextUp(hi) };
}

/** Exact maximum magnitude `max(|a.lo|, |a.hi|)`. */
export function iMag(a: Interval): number {
  return Math.max(Math.abs(a.lo), Math.abs(a.hi));
}

/** Exact minimum magnitude `min_{x ∈ a} |x|` (`0` if `0 ∈ a`). */
export function iMig(a: Interval): number {
  if (a.lo <= 0 && a.hi >= 0) return 0;
  return Math.min(Math.abs(a.lo), Math.abs(a.hi));
}

/** Upper bound on interval width `a.hi - a.lo`. */
export function iWidth(a: Interval): number {
  return nextUp(a.hi - a.lo);
}

/** Approximate midpoint `(a.lo + a.hi) / 2` (overflow-safe). */
export function iMid(a: Interval): number {
  return a.lo + (a.hi - a.lo) * 0.5;
}

/** Interval hull `[min(a.lo, b.lo), max(a.hi, b.hi)]`. */
export function iHull(a: Interval, b: Interval): Interval {
  return { lo: Math.min(a.lo, b.lo), hi: Math.max(a.hi, b.hi) };
}

/** Interval intersection `a ∩ b` (returns `null` if disjoint). */
export function iIntersect(a: Interval, b: Interval): Interval | null {
  const lo = Math.max(a.lo, b.lo);
  const hi = Math.min(a.hi, b.hi);
  return lo <= hi ? { lo, hi } : null;
}

/** Strict topological interior inclusion: `inner ⊂ int(outer)`. */
export function iStrictlyInside(inner: Interval, outer: Interval): boolean {
  return (
    iIsFinite(inner) &&
    iIsFinite(outer) &&
    inner.lo > outer.lo &&
    inner.hi < outer.hi
  );
}

/** Non-strict inclusion: `inner ⊆ outer`. */
export function iSubset(inner: Interval, outer: Interval): boolean {
  return (
    iIsFinite(inner) &&
    iIsFinite(outer) &&
    inner.lo >= outer.lo &&
    inner.hi <= outer.hi
  );
}

// ---------------------------------------------------------------------------
// Complex Rectangular Intervals (`CInterval`)
// ---------------------------------------------------------------------------

export function ciPoint(z: Complex): CInterval {
  return { re: iPoint(z.re), im: iPoint(z.im) };
}

/** Construct a centered square box `[c.re - r, c.re + r] + i [c.im - r, c.im + r]` outward-rounded. */
export function ciBox(center: Complex, radius: number): CInterval {
  const r = Math.abs(radius);
  return {
    re: { lo: nextDown(center.re - r), hi: nextUp(center.re + r) },
    im: { lo: nextDown(center.im - r), hi: nextUp(center.im + r) },
  };
}

export function ciIsFinite(z: CInterval): boolean {
  return iIsFinite(z.re) && iIsFinite(z.im);
}

export function ciAdd(a: CInterval, b: CInterval): CInterval {
  return { re: iAdd(a.re, b.re), im: iAdd(a.im, b.im) };
}

export function ciSub(a: CInterval, b: CInterval): CInterval {
  return { re: iSub(a.re, b.re), im: iSub(a.im, b.im) };
}

export function ciNeg(a: CInterval): CInterval {
  return { re: iNeg(a.re), im: iNeg(a.im) };
}

/** Outward-rounded complex interval multiplication `(a_r b_r - a_i b_i) + i (a_r b_i + a_i b_r)`. */
export function ciMul(a: CInterval, b: CInterval): CInterval {
  return {
    re: iSub(iMul(a.re, b.re), iMul(a.im, b.im)),
    im: iAdd(iMul(a.re, b.im), iMul(a.im, b.re)),
  };
}

/** Tight outward-rounded complex squaring `(x^2 - y^2) + i (2 x y)`. */
export function ciSqr(z: CInterval): CInterval {
  return {
    re: iSub(iSqr(z.re), iSqr(z.im)),
    im: iScale(iMul(z.re, z.im), 2),
  };
}

export function ciScale(z: CInterval, k: number): CInterval {
  return { re: iScale(z.re, k), im: iScale(z.im, k) };
}

export function ciMid(z: CInterval): Complex {
  return { re: iMid(z.re), im: iMid(z.im) };
}

/**
 * Rigorous upper bound on `max_{z ∈ box} |z|_∞ = max(|re|, |im|)` and Euclidean radius
 * `max_{z ∈ box} |z|_2 <= sqrt(max|re|^2 + max|im|^2)`.
 */
export function ciInfNorm(z: CInterval): number {
  return Math.max(iMag(z.re), iMag(z.im));
}

/**
 * Rigorous upper bound on the operator norm `||M||_∞` of multiplication by any complex number
 * `w ∈ W` acting on `ℝ^2` equipped with the `L_∞` norm (box norm):
 *   for `w = u + iv` and `(x, y) ∈ [-1, 1]^2`:
 *     `|ux - vy| <= |u| + |v|` and `|vx + uy| <= |u| + |v|`.
 * Thus `sup_{w ∈ W} ||w||_{∞ -> ∞} <= nextUp(iMag(W.re) + iMag(W.im))`.
 */
export function ciBoxOperatorNorm(w: CInterval): number {
  return nextUp(iMag(w.re) + iMag(w.im));
}

/** Rigorous upper bound on the Euclidean half-diagonal radius of box `z` around its midpoint. */
export function ciRadius(z: CInterval): number {
  const rx = nextUp(iWidth(z.re) * 0.5);
  const ry = nextUp(iWidth(z.im) * 0.5);
  const s = nextUp(nextUp(rx * rx) + nextUp(ry * ry));
  return nextUp(Math.sqrt(s));
}

/** Strict interior inclusion `inner ⊂ int(outer)` in `ℂ ≅ ℝ^2`. */
export function ciStrictlyInside(inner: CInterval, outer: CInterval): boolean {
  return iStrictlyInside(inner.re, outer.re) && iStrictlyInside(inner.im, outer.im);
}

/** Box intersection `a ∩ b` (returns `null` if disjoint). */
export function ciIntersect(a: CInterval, b: CInterval): CInterval | null {
  const re = iIntersect(a.re, b.re);
  const im = iIntersect(a.im, b.im);
  return re && im ? { re, im } : null;
}

// ---------------------------------------------------------------------------
// Rigorous Mandelbrot Critical-Orbit Interval Jets
// ---------------------------------------------------------------------------

export type ComplexIntervalJet = {
  readonly f: CInterval;
  readonly df: CInterval;
};

const CI_ZERO: CInterval = { re: { lo: 0, hi: 0 }, im: { lo: 0, hi: 0 } };
const CI_ONE: CInterval = { re: { lo: 1, hi: 1 }, im: { lo: 0, hi: 0 } };

/**
 * Rigorously enclose `F(c) = f_c^period(0)` and `F'(c) = d/dc f_c^period(0)` for all `c ∈ cBox`.
 * Uses exact recurrence:
 *   `z_0 = 0,  z_{k+1} = z_k^2 + c`
 *   `d_0 = 0,  d_{k+1} = 2 z_k d_k + 1`
 */
export function evalCenterIntervalJet(cBox: CInterval, period: number): ComplexIntervalJet {
  if (!Number.isSafeInteger(period) || period < 1) {
    throw new Error("period must be an integer >= 1");
  }
  let z: CInterval = CI_ZERO;
  let d: CInterval = CI_ZERO;
  for (let k = 1; k <= period; k++) {
    // Compute d_{k} = 2 z_{k-1} d_{k-1} + 1 before updating z
    const nd = k === 1 ? CI_ONE : ciAdd(ciScale(ciMul(z, d), 2), CI_ONE);
    const nz = k === 1 ? cBox : ciAdd(ciSqr(z), cBox);
    z = nz;
    d = nd;
  }
  return { f: z, df: d };
}

/**
 * Rigorously enclose the primitive Misiurewicz equation and its derivative on `cBox`:
 *   - For `preperiod >= 2`: primitive sum form `G(c) = z_{m+p-1}(c) + z_{m-1}(c)`
 *     (eliminates all lower-preperiod roots algebraically).
 *   - For `preperiod === 1`: `G(c) = z_{1+p}(c) - z_1(c)`.
 */
export function evalMisiIntervalJet(
  cBox: CInterval,
  preperiod: number,
  period: number,
): ComplexIntervalJet {
  if (!Number.isSafeInteger(preperiod) || preperiod < 1) {
    throw new Error("preperiod must be an integer >= 1");
  }
  if (!Number.isSafeInteger(period) || period < 1) {
    throw new Error("period must be an integer >= 1");
  }

  const useSumForm = preperiod >= 2;
  const idxA = useSumForm ? preperiod - 1 : preperiod;
  const idxB = idxA + period;

  let z: CInterval = CI_ZERO;
  let d: CInterval = CI_ZERO;
  let zA: CInterval = CI_ZERO;
  let dA: CInterval = CI_ZERO;

  for (let k = 1; k <= idxB; k++) {
    const nd = k === 1 ? CI_ONE : ciAdd(ciScale(ciMul(z, d), 2), CI_ONE);
    const nz = k === 1 ? cBox : ciAdd(ciSqr(z), cBox);
    z = nz;
    d = nd;
    if (k === idxA) {
      zA = z;
      dA = d;
    }
  }

  if (useSumForm) {
    return {
      f: ciAdd(z, zA),
      df: ciAdd(d, dA),
    };
  }
  return {
    f: ciSub(z, zA),
    df: ciSub(d, dA),
  };
}
