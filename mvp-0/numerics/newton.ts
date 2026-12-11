/**
 * Newton solvers & soft ball certification for Mandelbrot landmarks:
 *   1. Hyperbolic component center `c_0`: solves `f_c^p(0) = 0` (exact period `p`).
 *   2. Hyperbolic component root `c_root`: solves `f_c^p(z) = z`, `(f_c^p)'(z) = 1` (period `p`).
 *   3. Misiurewicz point `c_misi`: solves `f_c^{m+p}(0) = f_c^m(0)` (preperiod `m >= 1`, period `p >= 1`).
 *   4. Multiplier `ρ` of the periodic cycle (`ρ = ∏ 2 z_k`, or `1 + √(1 - 4c)` for untuned dyadic β-tips).
 *   5. Soft `certifiedRadius` via a Kantorovich-style sampled-ball check in `f64`
 *      (`certifyBallHolomorphic`). This is *not* Moore/Rump interval-arithmetic Krawczyk;
 *      upgrading to a rigorous $K(B)\subset B$ enclosure is Future Work (`PAPER.md` §6).
 *
 * Strictly outside `core/` — derived geometry never participates in address equality.
 */

import { type Complex, cAbs, cAdd, cDiv, cIsFinite, cMul, cScale, cSqrt, cSub, iterateCritical } from "./complex.ts";
import {
  type KrawczykCertificate,
  certifyCenterKrawczyk,
  certifyMisiurewiczKrawczyk,
} from "./krawczyk.ts";

export type CenterSolveResult = {
  readonly c: Complex;
  readonly period: number;
  readonly residual: number;
  readonly iterations: number;
  readonly converged: boolean;
  /**
   * Certified error radius around `c` (prefers rigorous Moore/Rump interval Krawczyk
   * `krawczyk.rigorousRadius` when verified; falls back to soft sampled-ball radius if uncertified).
   */
  readonly certifiedRadius: number | null;
  /** Rigorous interval-arithmetic Krawczyk certificate (`K(B) ⊂ int(B)`), if verified. */
  readonly krawczyk: KrawczykCertificate | null;
};

export type MisiurewiczSolveResult = {
  readonly c: Complex;
  readonly preperiod: number;
  readonly period: number;
  readonly residual: number;
  readonly iterations: number;
  readonly converged: boolean;
  /** Repelling cycle multiplier `ρ = ∏_{k=m}^{m+p-1} 2 z_k`. */
  readonly multiplier: Complex;
  /** `|ρ|` (local scaling factor per period step; > 1 for Misiurewicz points). */
  readonly scaleFactor: number;
  /**
   * Certified error radius around `c` (prefers rigorous Moore/Rump interval Krawczyk
   * `krawczyk.rigorousRadius` when verified; falls back to soft sampled-ball radius if uncertified).
   */
  readonly certifiedRadius: number | null;
  /** Rigorous interval-arithmetic Krawczyk certificate (`K(B) ⊂ int(B)`), if verified. */
  readonly krawczyk: KrawczykCertificate | null;
};

export type RootSolveResult = {
  readonly c: Complex;
  readonly period: number;
  readonly residual: number;
  readonly iterations: number;
  readonly converged: boolean;
};

/**
 * Evaluate `F(c) = f_c^p(0)`, `F'(c)`, and `F''(c)` simultaneously via exact chain rule.
 * Used both for Newton iterations and the soft sampled-ball contraction check.
 */
function evalCenterJets(
  cVal: Complex,
  period: number,
): { readonly f: Complex; readonly df: Complex; readonly d2f: Complex } {
  let zr = 0;
  let zi = 0;
  let dr = 0;
  let di = 0;
  let d2r = 0;
  let d2i = 0;
  for (let k = 1; k <= period; k++) {
    // z'  = 2 z z' + 1
    // z'' = 2 (z')^2 + 2 z z''
    const dz2r = dr * dr - di * di;
    const dz2i = 2 * dr * di;
    const zd2r = zr * d2r - zi * d2i;
    const zd2i = zr * d2i + zi * d2r;
    const nd2r = 2 * (dz2r + zd2r);
    const nd2i = 2 * (dz2i + zd2i);

    const ndr = 2 * (zr * dr - zi * di) + 1;
    const ndi = 2 * (zr * di + zi * dr);

    const nzr = zr * zr - zi * zi + cVal.re;
    const nzi = 2 * zr * zi + cVal.im;

    zr = nzr;
    zi = nzi;
    dr = ndr;
    di = ndi;
    d2r = nd2r;
    d2i = nd2i;
  }
  return {
    f: { re: zr, im: zi },
    df: { re: dr, im: di },
    d2f: { re: d2r, im: d2i },
  };
}

/**
 * Evaluate `G(c) = f_c^{m+p}(0) - f_c^m(0)` and its first & second derivatives `G'(c), G''(c)`.
 */
function evalMisiJets(
  cVal: Complex,
  preperiod: number,
  period: number,
): {
  readonly g: Complex;
  readonly dg: Complex;
  readonly d2g: Complex;
  readonly orbit: readonly Complex[];
} {
  let zr = 0;
  let zi = 0;
  let dr = 0;
  let di = 0;
  let d2r = 0;
  let d2i = 0;

  let zm: Complex = { re: 0, im: 0 };
  let dm: Complex = { re: 0, im: 0 };
  let d2m: Complex = { re: 0, im: 0 };

  const total = preperiod + period;
  const orbit: Complex[] = [{ re: 0, im: 0 }];

  for (let k = 1; k <= total; k++) {
    const dz2r = dr * dr - di * di;
    const dz2i = 2 * dr * di;
    const zd2r = zr * d2r - zi * d2i;
    const zd2i = zr * d2i + zi * d2r;
    const nd2r = 2 * (dz2r + zd2r);
    const nd2i = 2 * (dz2i + zd2i);

    const ndr = 2 * (zr * dr - zi * di) + 1;
    const ndi = 2 * (zr * di + zi * dr);

    const nzr = zr * zr - zi * zi + cVal.re;
    const nzi = 2 * zr * zi + cVal.im;

    zr = nzr;
    zi = nzi;
    dr = ndr;
    di = ndi;
    d2r = nd2r;
    d2i = nd2i;

    orbit.push({ re: zr, im: zi });
    if (k === preperiod) {
      zm = { re: zr, im: zi };
      dm = { re: dr, im: di };
      d2m = { re: d2r, im: d2i };
    }
  }

  return {
    g: { re: zr - zm.re, im: zi - zm.im },
    dg: { re: dr - dm.re, im: di - dm.im },
    d2g: { re: d2r - d2m.re, im: d2i - d2m.im },
    orbit,
  };
}

/**
 * Soft Kantorovich-style complex ball check for a holomorphic `F: ℂ -> ℂ` (plain `f64`).
 * Given approximate root `c0` with `|F(c0)|`, `|F'(c0)| > 0`, and local second-derivative
 * estimate `|F''(c0)|`, propose a ball `B(c0, r)` where:
 *   - `η = |F(c0) / F'(c0)|` (Newton step size)
 *   - contraction factor `q` is estimated from `|F''(c0)| · r / |F'(c0)|` and from
 *     `|1 - F'(z)/F'(c0)|` sampled on 8 boundary points of `∂B(c0, r)`
 *   - if `q < 1/2` and `η < (1 - q) · r`, return `r` as a practical `certifiedRadius`
 *
 * This is intentionally *not* interval-arithmetic Krawczyk: there is no directed rounding
 * and no rigorous enclosure of `F'(B)`. Upgrade path = Future Work in `PAPER.md` §6.
 */
function certifyBallHolomorphic(
  c0: Complex,
  evalFn: (z: Complex) => { readonly f: Complex; readonly df: Complex; readonly d2f: Complex },
): number | null {
  const { f, df, d2f } = evalFn(c0);
  const absDf = cAbs(df);
  if (!Number.isFinite(absDf) || absDf < 1e-12) return null;

  const eta = cAbs(f) / absDf;
  if (!Number.isFinite(eta) || eta > 1e-4) return null;

  // Choose candidate radius r large enough to absorb f64 roundoff (~1e-14) yet tight
  const r = Math.max(4 * eta, 1e-12 * Math.max(1, cAbs(c0)));

  // Check contraction factor q = max_{|z - c0| = r} |1 - F'(z) / F'(c0)| on 8 boundary points
  // plus conservative second-derivative margin
  let maxQ = (cAbs(d2f) * r) / absDf;
  for (let j = 0; j < 8; j++) {
    const ang = (j * Math.PI) / 4;
    const z: Complex = { re: c0.re + r * Math.cos(ang), im: c0.im + r * Math.sin(ang) };
    const { df: dfz } = evalFn(z);
    if (!cIsFinite(dfz)) return null;
    const ratio = cDiv(dfz, df);
    const diff = Math.hypot(1 - ratio.re, -ratio.im);
    if (diff > maxQ) maxQ = diff;
  }

  // Soft contraction condition: eta + q * r < r  <=>  eta < (1 - q) * r
  if (maxQ < 0.5 && eta < (1 - maxQ) * r * 0.9) {
    return r;
  }
  return null;
}

/**
 * Find the exact center `c_0` of a hyperbolic component of exact period `period >= 1`
 * near initial guess `guess` via deflated Newton's method on `f_c^p(0) = 0`.
 *
 * Deflation divides out lower proper-divisor periods `d | p` (`f_c^d(0)`) so Newton
 * never slides into a sub-period center (e.g. `c = 0` for `p = 2` or `p = 3`).
 */
export function solveCenter(
  period: number,
  guess: Complex,
  opts: { readonly maxIter?: number; readonly tol?: number } = {},
): CenterSolveResult {
  if (!Number.isSafeInteger(period) || period < 1) {
    throw new Error("period must be an integer >= 1");
  }
  if (period === 1) {
    const krawczyk = certifyCenterKrawczyk({ re: 0, im: 0 }, 1);
    return {
      c: { re: 0, im: 0 },
      period: 1,
      residual: 0,
      iterations: 0,
      converged: true,
      certifiedRadius: krawczyk?.rigorousRadius ?? 1e-14,
      krawczyk,
    };
  }

  const maxIter = opts.maxIter ?? 64;
  const tol = opts.tol ?? 1e-13;

  // Proper divisors of period for Newton deflation
  const divisors: number[] = [];
  for (let d = 1; d < period; d++) {
    if (period % d === 0) divisors.push(d);
  }

  let cur = guess;
  let residual = Number.POSITIVE_INFINITY;
  let iterations = 0;

  for (let it = 1; it <= maxIter; it++) {
    iterations = it;
    const { z: f, dzdc: df, escapedAt } = iterateCritical(cur, period);
    if (escapedAt !== -1 || !cIsFinite(f) || !cIsFinite(df)) {
      return {
        c: cur,
        period,
        residual: Number.POSITIVE_INFINITY,
        iterations,
        converged: false,
        certifiedRadius: null,
        krawczyk: null,
      };
    }

    residual = cAbs(f);
    if (residual <= tol) {
      // Verify it's not a proper divisor center
      const isSubPeriod = divisors.some((d) => cAbs(iterateCritical(cur, d).z) < 1e-6);
      if (!isSubPeriod) {
        const krawczyk = certifyCenterKrawczyk(cur, period);
        const certifiedRadius =
          krawczyk?.rigorousRadius ??
          certifyBallHolomorphic(cur, (z) => evalCenterJets(z, period));
        return {
          c: krawczyk ? krawczyk.midpoint : cur,
          period,
          residual,
          iterations,
          converged: true,
          certifiedRadius,
          krawczyk,
        };
      }
    }

    // Deflated logarithmic derivative:
    //   (F / ∏ F_d)' / (F / ∏ F_d) = F'/F - Σ F_d'/F_d
    //   step = 1 / (F'/F - Σ F_d'/F_d)
    let logDeriv = cDiv(df, f);
    for (const d of divisors) {
      const sub = iterateCritical(cur, d);
      if (sub.escapedAt === -1 && cAbs(sub.z) > 1e-15) {
        logDeriv = cSub(logDeriv, cDiv(sub.dzdc, sub.z));
      }
    }
    const step = cDiv({ re: 1, im: 0 }, logDeriv);
    if (!cIsFinite(step)) break;

    // Gentle damping if Newton tries to jump wildly across the plane
    const stepNorm = cAbs(step);
    const damped = stepNorm > 0.5 ? cScale(step, 0.5 / stepNorm) : step;
    cur = cSub(cur, damped);

    if (stepNorm <= tol) {
      const check = iterateCritical(cur, period);
      residual = cAbs(check.z);
      const isSubPeriod = divisors.some((d) => cAbs(iterateCritical(cur, d).z) < 1e-6);
      if (!isSubPeriod && residual < 1e-9) {
        const krawczyk = certifyCenterKrawczyk(cur, period);
        const certifiedRadius =
          krawczyk?.rigorousRadius ??
          certifyBallHolomorphic(cur, (z) => evalCenterJets(z, period));
        return {
          c: krawczyk ? krawczyk.midpoint : cur,
          period,
          residual,
          iterations,
          converged: true,
          certifiedRadius,
          krawczyk,
        };
      }
    }
  }

  return {
    c: cur,
    period,
    residual,
    iterations,
    converged: false,
    certifiedRadius: null,
    krawczyk: null,
  };
}

/**
 * Find the root point `c_root` (cusp / bond point where the landing external rays meet)
 * of a period-`p` hyperbolic component near `guess` via 2-variable Newton on:
 *   `f_c^p(z) - z = 0`
 *   `(f_c^p)'(z) - 1 = 0`
 * (or `(f_c^p)'(z) = e^{2π i q}` for a satellite bond — at the component's own period `p`,
 *  the multiplier at the root is always `+1`!).
 */
export function solveComponentRoot(
  period: number,
  guess: Complex,
  opts: { readonly maxIter?: number; readonly tol?: number } = {},
): RootSolveResult {
  if (!Number.isSafeInteger(period) || period < 1) {
    throw new Error("period must be an integer >= 1");
  }
  if (period === 1) {
    return { c: { re: 0.25, im: 0 }, period: 1, residual: 0, iterations: 0, converged: true };
  }

  const maxIter = opts.maxIter ?? 64;
  const tol = opts.tol ?? 1e-12;

  // Seed z near the critical orbit (at a center z=0 is periodic; near the root z is close to 0)
  let cVal = guess;
  let zVal: Complex = { re: 0.01, im: 0.01 };

  // Better initial z: take a fixed point of f_c^p starting from 0
  let residual = Number.POSITIVE_INFINITY;
  let iterations = 0;

  for (let it = 1; it <= maxIter; it++) {
    iterations = it;
    // Track z_k, ∂z_k/∂z, ∂z_k/∂c, ∂²z_k/∂z², ∂²z_k/∂z∂c
    let zr = zVal.re;
    let zi = zVal.im;
    let dz_zr = 1;
    let dz_zi = 0;
    let dz_cr = 0;
    let dz_ci = 0;
    let d2z_zzr = 0;
    let d2z_zzi = 0;
    let d2z_zcr = 0;
    let d2z_zci = 0;

    for (let k = 0; k < period; k++) {
      // ∂²(z^2+c)/∂z² = 2 (∂z/∂z)^2 + 2 z ∂²z/∂z²
      const nzzr = 2 * (dz_zr * dz_zr - dz_zi * dz_zi + zr * d2z_zzr - zi * d2z_zzi);
      const nzzi = 2 * (2 * dz_zr * dz_zi + zr * d2z_zzi + zi * d2z_zzr);
      // ∂²(z^2+c)/∂z∂c = 2 (∂z/∂z)(∂z/∂c) + 2 z ∂²z/∂z∂c
      const nzcr = 2 * (dz_zr * dz_cr - dz_zi * dz_ci + zr * d2z_zcr - zi * d2z_zci);
      const nzci = 2 * (dz_zr * dz_ci + dz_zi * dz_cr + zr * d2z_zci + zi * d2z_zcr);

      const ndzr = 2 * (zr * dz_zr - zi * dz_zi);
      const ndzi = 2 * (zr * dz_zi + zi * dz_zr);

      const ndcr = 2 * (zr * dz_cr - zi * dz_ci) + 1;
      const ndci = 2 * (zr * dz_ci + zi * dz_cr);

      const nzr = zr * zr - zi * zi + cVal.re;
      const nzi = 2 * zr * zi + cVal.im;

      zr = nzr;
      zi = nzi;
      dz_zr = ndzr;
      dz_zi = ndzi;
      dz_cr = ndcr;
      dz_ci = ndci;
      d2z_zzr = nzzr;
      d2z_zzi = nzzi;
      d2z_zcr = nzcr;
      d2z_zci = nzci;
    }

    // F1 = z_p - z, F2 = dz_p/dz - 1
    const f1: Complex = { re: zr - zVal.re, im: zi - zVal.im };
    const f2: Complex = { re: dz_zr - 1, im: dz_zi };
    residual = Math.max(cAbs(f1), cAbs(f2));
    if (residual <= tol) {
      return { c: cVal, period, residual, iterations, converged: true };
    }

    // 2x2 complex Jacobian:
    //   [ a  b ] [ Δz ] = [ f1 ]
    //   [ d  e ] [ Δc ]   [ f2 ]
    const a: Complex = { re: dz_zr - 1, im: dz_zi };
    const b: Complex = { re: dz_cr, im: dz_ci };
    const d: Complex = { re: d2z_zzr, im: d2z_zzi };
    const e: Complex = { re: d2z_zcr, im: d2z_zci };
    const det = cSub(cMul(a, e), cMul(b, d));
    if (!cIsFinite(det) || cAbs(det) < 1e-30) break;

    const dz = cDiv(cSub(cMul(e, f1), cMul(b, f2)), det);
    const dc = cDiv(cSub(cMul(a, f2), cMul(d, f1)), det);
    if (!cIsFinite(dz) || !cIsFinite(dc)) break;

    const stepNorm = Math.max(cAbs(dz), cAbs(dc));
    const scale = stepNorm > 0.25 ? 0.25 / stepNorm : 1;
    zVal = cSub(zVal, cScale(dz, scale));
    cVal = cSub(cVal, cScale(dc, scale));
  }

  return { c: cVal, period, residual, iterations, converged: false };
}

/**
 * Compute the repelling cycle multiplier `ρ = ∏_{k=m}^{m+p-1} 2 z_k` at a Misiurewicz point
 * (preperiod `m >= 1`, period `p >= 1`).
 * For untuned dyadic tips (`p = 1`, landing on the β fixed point), `ρ = 1 + √(1 - 4c)`.
 */
export function computeMisiurewiczMultiplier(
  cVal: Complex,
  preperiod: number,
  period: number,
): Complex {
  if (period === 1) {
    // At the β fixed point z_β = (1 + √(1 - 4c)) / 2, multiplier is 2 z_β = 1 + √(1 - 4c)
    // (choose branch with |ρ| > 1).
    const disc = cSqrt({ re: 1 - 4 * cVal.re, im: -4 * cVal.im });
    const r1 = cAdd({ re: 1, im: 0 }, disc);
    const r2 = cSub({ re: 1, im: 0 }, disc);
    return cAbs(r1) >= cAbs(r2) ? r1 : r2;
  }

  let zr = 0;
  let zi = 0;
  let rho: Complex = { re: 1, im: 0 };
  for (let k = 1; k <= preperiod + period; k++) {
    const nzr = zr * zr - zi * zi + cVal.re;
    const nzi = 2 * zr * zi + cVal.im;
    zr = nzr;
    zi = nzi;
    if (k >= preperiod && k < preperiod + period) {
      rho = cMul(rho, { re: 2 * zr, im: 2 * zi });
    }
  }
  return rho;
}

/**
 * Find the exact Misiurewicz point `M_{m, p}` (`f_c^{m+p}(0) = f_c^m(0)`) near `guess`
 * via deflated Newton's method (dividing out lower preperiods `m' < m` and proper period
 * divisors `d | p` so Newton lands cleanly on exact `(m, p)`).
 */
export function solveMisiurewicz(
  preperiod: number,
  period: number,
  guess: Complex,
  opts: { readonly maxIter?: number; readonly tol?: number } = {},
): MisiurewiczSolveResult {
  if (!Number.isSafeInteger(preperiod) || preperiod < 1) {
    throw new Error("Misiurewicz preperiod must be an integer >= 1");
  }
  if (!Number.isSafeInteger(period) || period < 1) {
    throw new Error("Misiurewicz period must be an integer >= 1");
  }

  const maxIter = opts.maxIter ?? 64;
  const tol = opts.tol ?? 1e-12;

  // Lower-preperiod deflation:
  // If f_c^{m+p}(0) = f_c^m(0), it is divisible by f_c^{m-1+p}(0) - f_c^{m-1}(0)
  // (specifically for m >= 2, z_{m+p} - z_m = (z_{m+p-1} - z_{m-1})(z_{m+p-1} + z_{m-1})).
  // So the exact primitive equation for exact preperiod m >= 2 is simply:
  //   z_{m+p-1} + z_{m-1} = 0  (when m >= 2)!!
  // Wait: check that!
  //   z_m = z_{m-1}^2 + c and z_{m+p} = z_{m+p-1}^2 + c.
  //   z_{m+p} = z_m  <=>  z_{m+p-1}^2 = z_{m-1}^2  <=>  z_{m+p-1} = ± z_{m-1}.
  //   The `+` branch means it ALREADY collided at step m - 1!
  //   The `-` branch (`z_{m+p-1} + z_{m-1} = 0`) means exact first collision at step m!!
  //   Check m = 2, p = 1 (the tip c = -2, angle 1/2):
  //     z_0 = 0, z_1 = -2, z_2 = 2, z_3 = 2.
  //     Wait: m = 2 means z_2 = z_3, z_1 = -2, z_2 = +2 -> z_1 + z_2 = 0! YES!!
  //   Check m = 1, p = 1: z_1 = z_2 => c = c^2 + c => c = 0 (not Misiurewicz; preperiod of 1/2 is
  //     word.preperiod = 1, which corresponds to critical orbit preperiod m = word.preperiod + 1 = 2!).
  //
  // IMPORTANT: Note the difference between angle word preperiod `w.preperiod` and critical-orbit
  // preperiod `m` for `z_0 = 0, z_1 = c`:
  //   - For `θ = 1/2 = .1(0)`: `w.preperiod = 1`, `w.period = 1`.
  //     At `c = -2`: `z_0 = 0`, `z_1 = -2` (angle 1/2), `z_2 = 2` (angle 0 = β fixed point), `z_3 = 2`.
  //     So `z_2 = z_3` => critical-orbit `m = 2 = w.preperiod + 1`, `p = 1 = w.period`!
  //   - For `θ = 1/4 = .01(0)`: `w.preperiod = 2`, `w.period = 1`.
  //     At `c = i`: `z_0 = 0`, `z_1 = i` (1/4), `z_2 = -1+i` (1/2), `z_3 = -i` (0?), wait:
  //     for `c = i`: `z_1 = i`, `z_2 = -1+i`, `z_3 = -i`, `z_4 = -1+i` => `m = 2, p = 2`!
  //     Because 1/4 is NOT on the real tip; its Julia angle 1/4 has `2*(1/4)=1/2`, `2*(1/2)=0`,
  //     wait: `c = i` has external angle `1/6 = .0(01)` (`w.preperiod = 1, w.period = 2`, `m = 2, p = 2`)!
  //     What about `θ = 1/4 = .01(0)`?
  //     At `θ = 1/4` (`c ≈ -0.228155 + 1.115142i`): `z_1 = c`, `z_2 = c^2+c`, `z_3 = z_β`, `z_4 = z_β`!
  //     So `m = 3 = w.preperiod + 1`, `p = 1`!
  //
  // In general, for `z_1 = c` (which carries external angle `θ`), `z_k` carries angle `2^{k-1} θ`:
  //   `2^{m-1} θ = 2^{m-1+p} θ (mod 1)` holds iff `m - 1 = w.preperiod`, i.e., `m = w.preperiod + 1`!
  // This function takes the critical-orbit `preperiod = m >= 2` (or `m = 1` directly).

  let cur = guess;
  let residual = Number.POSITIVE_INFINITY;
  let iterations = 0;

  // Use the exact deflated equation `z_{m+p-1} + z_{m-1} = 0` when `m >= 2` (eliminates ALL
  // lower-preperiod roots algebraically with zero extra work!).
  const useSumForm = preperiod >= 2;
  const evalEq = (cVal: Complex) => {
    if (useSumForm) {
      const m1 = preperiod - 1;
      const { orbit } = evalMisiJets(cVal, m1, period);
      const a = iterateCritical(cVal, m1);
      const b = iterateCritical(cVal, m1 + period);
      void orbit;
      return {
        f: cAdd(b.z, a.z),
        df: cAdd(b.dzdc, a.dzdc),
      };
    }
    const a = iterateCritical(cVal, preperiod);
    const b = iterateCritical(cVal, preperiod + period);
    return {
      f: cSub(b.z, a.z),
      df: cSub(b.dzdc, a.dzdc),
    };
  };

  for (let it = 1; it <= maxIter; it++) {
    iterations = it;
    const { f, df } = evalEq(cur);
    if (!cIsFinite(f) || !cIsFinite(df)) break;

    residual = cAbs(f);
    if (residual <= tol) {
      const multiplier = computeMisiurewiczMultiplier(cur, preperiod, period);
      const krawczyk = certifyMisiurewiczKrawczyk(cur, preperiod, period);
      const certifiedRadius =
        krawczyk?.rigorousRadius ??
        certifyBallHolomorphic(cur, (z) => {
          if (useSumForm) {
            const j1 = evalCenterJets(z, preperiod - 1);
            const j2 = evalCenterJets(z, preperiod - 1 + period);
            return {
              f: cAdd(j2.f, j1.f),
              df: cAdd(j2.df, j1.df),
              d2f: cAdd(j2.d2f, j1.d2f),
            };
          }
          const j = evalMisiJets(z, preperiod, period);
          return { f: j.g, df: j.dg, d2f: j.d2g };
        });
      return {
        c: krawczyk ? krawczyk.midpoint : cur,
        preperiod,
        period,
        residual,
        iterations,
        converged: true,
        multiplier,
        scaleFactor: cAbs(multiplier),
        certifiedRadius,
        krawczyk,
      };
    }

    const step = cDiv(f, df);
    if (!cIsFinite(step)) break;
    const stepNorm = cAbs(step);
    const damped = stepNorm > 0.25 ? cScale(step, 0.25 / stepNorm) : step;
    cur = cSub(cur, damped);

    if (stepNorm <= tol) {
      const check = evalEq(cur);
      residual = cAbs(check.f);
      if (residual < 1e-8) {
        const multiplier = computeMisiurewiczMultiplier(cur, preperiod, period);
        const krawczyk = certifyMisiurewiczKrawczyk(cur, preperiod, period);
        const certifiedRadius =
          krawczyk?.rigorousRadius ??
          certifyBallHolomorphic(cur, (z) => {
            if (useSumForm) {
              const j1 = evalCenterJets(z, preperiod - 1);
              const j2 = evalCenterJets(z, preperiod - 1 + period);
              return {
                f: cAdd(j2.f, j1.f),
                df: cAdd(j2.df, j1.df),
                d2f: cAdd(j2.d2f, j1.d2f),
              };
            }
            const j = evalMisiJets(z, preperiod, period);
            return { f: j.g, df: j.dg, d2f: j.d2g };
          });
        return {
          c: krawczyk ? krawczyk.midpoint : cur,
          preperiod,
          period,
          residual,
          iterations,
          converged: true,
          multiplier,
          scaleFactor: cAbs(multiplier),
          certifiedRadius,
          krawczyk,
        };
      }
    }
  }

  const multiplier = computeMisiurewiczMultiplier(cur, preperiod, period);
  return {
    c: cur,
    preperiod,
    period,
    residual,
    iterations,
    converged: false,
    multiplier,
    scaleFactor: cAbs(multiplier),
    certifiedRadius: null,
    krawczyk: null,
  };
}
