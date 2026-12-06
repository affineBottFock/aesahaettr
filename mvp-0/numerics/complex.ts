/**
 * Complex arithmetic and quadratic Mandelbrot iteration helpers (IEEE 754 f64).
 *
 * Strictly outside `core/` — derived geometry never participates in address equality
 * (spec/laws.md §6).
 */

import { type Rational, type Word, toRational } from "../core/word/index.ts";

export type Complex = {
  readonly re: number;
  readonly im: number;
};

export const C_ZERO: Complex = { re: 0, im: 0 };
export const C_ONE: Complex = { re: 1, im: 0 };

export function c(re: number, im = 0): Complex {
  return { re, im };
}

export function cAdd(a: Complex, b: Complex): Complex {
  return { re: a.re + b.re, im: a.im + b.im };
}

export function cSub(a: Complex, b: Complex): Complex {
  return { re: a.re - b.re, im: a.im - b.im };
}

export function cMul(a: Complex, b: Complex): Complex {
  return {
    re: a.re * b.re - a.im * b.im,
    im: a.re * b.im + a.im * b.re,
  };
}

export function cScale(a: Complex, s: number): Complex {
  return { re: a.re * s, im: a.im * s };
}

export function cDiv(a: Complex, b: Complex): Complex {
  const d = b.re * b.re + b.im * b.im;
  if (d === 0) return { re: Number.NaN, im: Number.NaN };
  return {
    re: (a.re * b.re + a.im * b.im) / d,
    im: (a.im * b.re - a.re * b.im) / d,
  };
}

export function cAbs2(a: Complex): number {
  return a.re * a.re + a.im * a.im;
}

export function cAbs(a: Complex): number {
  return Math.hypot(a.re, a.im);
}

export function cDist(a: Complex, b: Complex): number {
  return Math.hypot(a.re - b.re, a.im - b.im);
}

export function cArg(a: Complex): number {
  return Math.atan2(a.im, a.re);
}

export function cPolar(r: number, thetaRad: number): Complex {
  return { re: r * Math.cos(thetaRad), im: r * Math.sin(thetaRad) };
}

export function cSqrt(a: Complex): Complex {
  const r = Math.hypot(a.re, a.im);
  const re = Math.sqrt(Math.max(0, 0.5 * (r + a.re)));
  const im = Math.sqrt(Math.max(0, 0.5 * (r - a.re)));
  return { re, im: a.im < 0 ? -im : im };
}

export function cIsFinite(a: Complex): boolean {
  return Number.isFinite(a.re) && Number.isFinite(a.im);
}

export function formatComplex(z: Complex, digits = 6): string {
  const sgn = z.im >= 0 ? "+" : "−";
  return `${z.re.toFixed(digits)} ${sgn} ${Math.abs(z.im).toFixed(digits)}i`;
}

/**
 * Convert an exact `Rational` in [0, 1) to IEEE 754 float in [0, 1),
 * safely scaling large `bigint` numerators/denominators without Infinity/NaN.
 */
export function rationalToFloat(r: Rational): number {
  if (r.num === 0n) return 0;
  // Use 53+ bits of precision via integer shift so arbitrarily deep tuned words work
  const PREC = 60n;
  const scaled = (r.num << PREC) / r.den;
  return Number(scaled) / Number(1n << PREC);
}

/** Convert a `Word` to its IEEE 754 external angle in [0, 1). */
export function wordToAngle(w: Word): number {
  return rationalToFloat(toRational(w));
}

/**
 * Evaluate `z_n = f_c^n(0)` and its parameter derivative `dz_n/dc` for `f_c(z) = z^2 + c`.
 * Convention: `z_0 = 0`, `z_1 = c`, `z_{k+1} = z_k^2 + c`.
 */
export function iterateCritical(
  cVal: Complex,
  steps: number,
): { readonly z: Complex; readonly dzdc: Complex; readonly escapedAt: number } {
  let zr = 0;
  let zi = 0;
  let dr = 0;
  let di = 0;
  for (let k = 1; k <= steps; k++) {
    // d(z^2 + c)/dc = 2*z*dz/dc + 1
    const ndr = 2 * (zr * dr - zi * di) + 1;
    const ndi = 2 * (zr * di + zi * dr);
    const nzr = zr * zr - zi * zi + cVal.re;
    const nzi = 2 * zr * zi + cVal.im;
    zr = nzr;
    zi = nzi;
    dr = ndr;
    di = ndi;
    if (!Number.isFinite(zr) || !Number.isFinite(zi) || zr * zr + zi * zi > 1e150) {
      return { z: { re: zr, im: zi }, dzdc: { re: dr, im: di }, escapedAt: k };
    }
  }
  return { z: { re: zr, im: zi }, dzdc: { re: dr, im: di }, escapedAt: -1 };
}

/**
 * Compute smooth Mandelbrot escape count & distance estimate at `cVal`.
 * Returns `escaped = false` if orbit stays bounded through `maxIter`.
 */
export function mandelbrotEscape(
  cVal: Complex,
  maxIter = 256,
  bailout = 256,
): {
  readonly escaped: boolean;
  readonly iter: number;
  readonly smooth: number;
  readonly distEstimate: number;
} {
  // Fast main cardioid & period-2 bulb interior check
  const x = cVal.re;
  const y = cVal.im;
  const y2 = y * y;
  const q = (x - 0.25) * (x - 0.25) + y2;
  if (q * (q + (x - 0.25)) <= 0.25 * y2 || (x + 1) * (x + 1) + y2 <= 0.0625) {
    return { escaped: false, iter: maxIter, smooth: maxIter, distEstimate: 0 };
  }

  let zr = 0;
  let zi = 0;
  let dr = 0;
  let di = 0;
  const bail2 = bailout * bailout;

  for (let k = 1; k <= maxIter; k++) {
    const ndr = 2 * (zr * dr - zi * di) + 1;
    const ndi = 2 * (zr * di + zi * dr);
    const nzr = zr * zr - zi * zi + x;
    const nzi = 2 * zr * zi + y;
    zr = nzr;
    zi = nzi;
    dr = ndr;
    di = ndi;
    const mag2 = zr * zr + zi * zi;
    if (mag2 > bail2) {
      const mag = Math.sqrt(mag2);
      const dmag = Math.hypot(dr, di);
      const logZn = Math.log(mag);
      const smooth = k + 1 - Math.log(logZn / Math.LN2) / Math.LN2;
      const distEstimate = dmag > 0 ? (2 * mag * logZn) / dmag : 0;
      return { escaped: true, iter: k, smooth, distEstimate };
    }
  }
  return { escaped: false, iter: maxIter, smooth: maxIter, distEstimate: 0 };
}
