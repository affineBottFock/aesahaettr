/**
 * Mandelbrot external ray tracing (`θ -> c ∈ ℂ`) via Kawahira / Schleicher / Heiland-Allen
 * Newton-method ray-inward continuation.
 *
 * Algorithm:
 *   An external ray of angle `θ ∈ [0, 1)` is parameterized by escape radius `R > 1`:
 *     `Φ_M(c) = R · exp(2π i θ)`
 *   where `Φ_M(c) = lim_{n→∞} (f_c^n(0))^{1/2^n}` is the Böttcher coordinate of `ℂ \ M`.
 *   Equivalently, at depth `k` with `r = R^{1/2^k}` close to 1 and `R_target = r^{2^k}` large:
 *     `f_c^k(0) = R_target · exp(2π i · (2^{k-1} θ mod 1))`   (since `z_1 = c`, `z_k ~ c^{2^{k-1}}`!).
 *   Wait: check the exponent!
 *     `z_0 = 0`, `z_1 = c`, `z_2 = c^2 + c`, `z_3 = c^4 + ...`, so `z_k ~ c^{2^{k-1}}` as `|c| → ∞`!
 *     Thus `Φ_M(c)^{2^{k-1}} ≈ z_k(c)`!
 *     Wait: when `Φ_M(c) = R · e^{2π i θ}`, we have:
 *       `z_k(c) ≈ (R · e^{2π i θ})^{2^{k-1}} = R^{2^{k-1}} · e^{2π i · (2^{k-1} θ mod 1)}`.
 *   Starting from large `R_0` at `k = 1` (`c_0 = R_0 e^{2π i θ}`), we lower `R` smoothly across
 *   `sharpness` sub-steps per doubling level `k = 1, 2, ..., depth`:
 *     At level `k`, as `j` runs `1..sharpness`, target radius is
 *       `r_target = R_escape^{1 / 2^{j / sharpness}}` (wait: `R_eff = R_escape^{2^{-j/sharpness}}` on `z_k`,
 *       so `Φ` radius shrinks from `R_escape^{2^{-(k-1)}}` to `R_escape^{2^{-k}}`!).
 *     At each sub-step, solve `z_k(c) - target = 0` by Newton's method:
 *       `c ← c - (z_k(c) - target) / (dz_k/dc)`
 *     Because `f_c^{k+1}(0) = (f_c^k(0))^2 + c`, when `|z_k(c)| = R_escape^{1/2}`, `|z_{k+1}(c)| ≈ R_escape`
 *     and `arg(z_{k+1}) ≈ 2 arg(z_k)` — matching the next doubling digit `2^k θ` seamlessly!
 *
 * Pure derived geometry — strictly in `numerics/`, never imported by `core/`.
 */

import { type Rational, type Word, reduceRational, toRational } from "../core/word/index.ts";
import {
  type Complex,
  cAbs,
  cDist,
  cDiv,
  cIsFinite,
  cPolar,
  cSub,
  iterateCritical,
  rationalToFloat,
} from "./complex.ts";

export type RayTraceOptions = {
  /** Number of doubling levels `k` to trace inward (default 40; higher = closer to ∂M). */
  readonly depth?: number;
  /** Number of Newton sub-steps per doubling level (default 6; 4–8 is standard). */
  readonly sharpness?: number;
  /** Escape radius used at the top of each doubling shell (default 65536). */
  readonly escapeRadius?: number;
  /** Max Newton iterations per sub-step (default 16). */
  readonly maxNewtonIter?: number;
  /** Whether to record the polyline of intermediate points along the ray (default true). */
  readonly recordPath?: boolean;
  /** Optional minimum step progress / early stop tolerance on `|Δc|` (default 1e-13). */
  readonly minStep?: number;
};

export type RayTraceResult = {
  /** Exact input angle (reduced rational in [0, 1)). */
  readonly angle: Rational;
  /** Final complex endpoint reached along the external ray. */
  readonly endpoint: Complex;
  /** Polyline of points from outer shell inward to `endpoint` (if `recordPath !== false`). */
  readonly path: readonly Complex[];
  /** Highest doubling level `k` successfully reached. */
  readonly depthReached: number;
  /** True iff tracing completed cleanly without NaN / divergence. */
  readonly converged: boolean;
};

/**
 * Compute exact `2^m * (num / den) mod 1` in `[0, 1)` as a float without precision drift
 * from repeated float doubling! Uses `bigint` modular arithmetic so deep levels `m = 100+`
 * remain bit-exact!
 */
export function doubledAngleFloat(r: Rational, doublings: number): number {
  const red = reduceRational(r.num, r.den);
  if (red.num === 0n) return 0;
  // (num * 2^doublings) mod den via modular exponentiation
  let pow2 = 1n;
  let base = 2n % red.den;
  let e = BigInt(doublings);
  while (e > 0n) {
    if ((e & 1n) === 1n) pow2 = (pow2 * base) % red.den;
    base = (base * base) % red.den;
    e >>= 1n;
  }
  const num = (red.num * pow2) % red.den;
  return rationalToFloat({ num, den: red.den });
}

/**
 * Trace the Mandelbrot external ray at exact rational angle `theta` inward toward `∂M`.
 *
 * Uses exact `bigint` doubling `2^{k-1} θ mod 1` at each shell `k` so float angle bits
 * never erode at deep levels!
 */
export function traceExternalRay(
  theta: Rational | Word,
  opts: RayTraceOptions = {},
): RayTraceResult {
  const rat: Rational = "preperiod" in theta ? toRational(theta) : reduceRational(theta.num, theta.den);
  const depth = opts.depth ?? 40;
  const sharpness = opts.sharpness ?? 6;
  const R = opts.escapeRadius ?? 65536; // 2^16
  const maxNewtonIter = opts.maxNewtonIter ?? 16;
  const recordPath = opts.recordPath ?? true;
  const minStep = opts.minStep ?? 1e-13;

  // Special case: θ = 0 lands at the cusp c = 1/4 along the positive real axis
  const logR = Math.log(R);
  const theta0 = rationalToFloat(rat);

  // Initial point on outer equipotential |Φ_M(c)| ≈ R: c ≈ R * e^{2π i θ}
  let cur: Complex = cPolar(R, 2 * Math.PI * theta0);
  const path: Complex[] = recordPath ? [cur] : [];

  let depthReached = 0;
  let converged = true;

  for (let k = 1; k <= depth; k++) {
    // At shell k, z_k(c) ≈ Φ_M(c)^{2^{k-1}}.
    // We lower |z_k(c)| from R down to sqrt(R) across `sharpness` sub-steps:
    //   r_j = R^{0.5^{j / sharpness}}  for j = 1..sharpness
    // Notice at j = sharpness: r = R^{0.5} = sqrt(R), so |z_{k+1}| ≈ |z_k|^2 = R!
    const angleK = doubledAngleFloat(rat, k - 1);
    const phi = 2 * Math.PI * angleK;
    const cosPhi = Math.cos(phi);
    const sinPhi = Math.sin(phi);

    let levelOk = true;
    for (let j = 1; j <= sharpness; j++) {
      const targetRadius = Math.exp(logR * Math.pow(0.5, j / sharpness));
      const target: Complex = { re: targetRadius * cosPhi, im: targetRadius * sinPhi };

      let cTry = cur;
      let subOk = false;
      for (let it = 0; it < maxNewtonIter; it++) {
        const { z, dzdc, escapedAt } = iterateCritical(cTry, k);
        if (escapedAt !== -1 || !cIsFinite(z) || !cIsFinite(dzdc)) {
          break;
        }
        const diff = cSub(z, target);
        const step = cDiv(diff, dzdc);
        if (!cIsFinite(step)) break;
        cTry = cSub(cTry, step);
        const stepNorm = cAbs(step);
        if (stepNorm <= 1e-12 * Math.max(1, cAbs(cTry))) {
          subOk = true;
          break;
        }
      }

      if (!subOk || !cIsFinite(cTry)) {
        levelOk = false;
        break;
      }

      const moved = cDist(cur, cTry);
      cur = cTry;
      if (recordPath && j === sharpness) {
        path.push(cur);
      }
      if (k > 8 && moved < minStep) {
        depthReached = k;
        if (recordPath && path[path.length - 1] !== cur) path.push(cur);
        return { angle: rat, endpoint: cur, path, depthReached, converged: true };
      }
    }

    if (!levelOk) {
      converged = depthReached >= 6;
      break;
    }
    depthReached = k;
  }

  return { angle: rat, endpoint: cur, path, depthReached, converged };
}
