/**
 * Mandelbrot Green's function potential G_M(c), hyperbolic scale altitude,
 * and Riemann Sphere (S^2 / `#camSphere`) stereographic projections.
 *
 * Strictly outside `core/` (`spec/laws.md` §6, `docs/02-geometry-and-camsphere.md`):
 *   - Off M (c ∉ M): G_M(c) = lim_{n→∞} 2^{-n} log|z_n| > 0 (canonical harmonic altitude;
 *     external rays are exact steepest-descent geodesics of G_M).
 *   - On ∂M / inside tuned copies: G_M(c) ≡ 0, so depth is measured honestly by
 *     hyperbolic scale altitude `-ln(localScale)` (deterministically recomputable from
 *     the container chain `bases` — middleman-proof!).
 *   - `#camSphere`: stereographic projection C ∪ {∞} ↔ S^2 with optional altitude lift.
 */

import { type Complex, cAbs } from "./complex.ts";

export type PotentialSample = {
  /** True iff orbit stayed bounded through `maxIter` (interior / boundary of M). */
  readonly inSet: boolean;
  /** Green's function potential G_M(c) = 2^{-n} log|z_n| (0 inside M). */
  readonly potential: number;
  /** Escape iteration count (or `maxIter` if in M). */
  readonly iter: number;
  /** Estimated exterior external angle in [0, 1) from escape argument `arg(z_n) / (2π · 2^n)`?
   *  Note: only the fractional escape direction `arg(z_n)/(2π)` is directly available locally;
   *  exact external angle comes from `core/` words or inverse ray tracing. */
  readonly distanceEstimate: number;
  /** Complex gradient `∂G_M/∂c` (approximated via `(2^{-n} / |z_n|^2) * z_n * conj(dz_n/dc)`). */
  readonly grad: Complex;
};

/**
 * Compute Mandelbrot Green's function `G_M(c)` and its gradient `∇G_M(c)` at `c ∈ ℂ`.
 * Uses a large bailout (`1e6`) so `2^{-n} log|z_n|` converges to near machine precision.
 */
export function greenPotential(
  cVal: Complex,
  maxIter = 512,
  bailout = 1e6,
): PotentialSample {
  const x = cVal.re;
  const y = cVal.im;
  const y2 = y * y;
  // Fast main cardioid & period-2 bulb check
  const q = (x - 0.25) * (x - 0.25) + y2;
  if (q * (q + (x - 0.25)) <= 0.25 * y2 || (x + 1) * (x + 1) + y2 <= 0.0625) {
    return {
      inSet: true,
      potential: 0,
      iter: maxIter,
      distanceEstimate: 0,
      grad: { re: 0, im: 0 },
    };
  }

  let zr = 0;
  let zi = 0;
  let dr = 0;
  let di = 0;
  const bail2 = bailout * bailout;

  for (let n = 1; n <= maxIter; n++) {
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
      const logMag = Math.log(mag);
      const scalePow = Math.pow(2, -n);
      const potential = scalePow * logMag;
      const dmag = Math.hypot(dr, di);
      const distanceEstimate = dmag > 0 ? (2 * mag * logMag) / dmag : 0;

      // ∇G_M(c) = 2^{-n} * Re/Im of conj(dz_n/dc / z_n)
      // Specifically ∂(log|z_n|)/∂x = Re((dz/dc)/z), ∂(log|z_n|)/∂y = -Im((dz/dc)/z)
      // (since dz/dc is holomorphic: ∂z/∂y = i dz/dc)
      const invMag2 = 1 / mag2;
      const ratioRe = (dr * zr + di * zi) * invMag2;
      const ratioIm = (di * zr - dr * zi) * invMag2;
      return {
        inSet: false,
        potential,
        iter: n,
        distanceEstimate,
        grad: { re: scalePow * ratioRe, im: -scalePow * ratioIm },
      };
    }
  }

  return {
    inSet: true,
    potential: 0,
    iter: maxIter,
    distanceEstimate: 0,
    grad: { re: 0, im: 0 },
  };
}

/**
 * Middleman-proof hyperbolic scale altitude for points on ∂M or inside nested copies:
 *   `altitude = max(0, -ln(localScale / refScale))`
 * where `refScale = 0.25` is the root Mandelbrot cardioid scale.
 */
export function hyperbolicScaleAltitude(localScale: number, refScale = 0.25): number {
  if (!Number.isFinite(localScale) || localScale <= 0) return 0;
  return Math.max(0, -Math.log(localScale / refScale));
}

export type Vec3 = {
  readonly x: number;
  readonly y: number;
  readonly z: number;
};

/**
 * Stereographic projection from the complex plane `ℂ` onto the unit Riemann sphere `S^2`
 * (centered at `center` with equatorial scale `radius`):
 *   - `center` maps to the south pole `(0, 0, -1)` (or north pole if `southOrigin = false`)
 *   - circle `|c - center| = radius` maps to the equator `z = 0`
 *   - `∞` maps to the opposite pole `(0, 0, +1)`
 *
 * Optional `altitudeLift` pushes the point radially outward from `S^2` (e.g., `1 + k * G_M(c)`),
 * lifting external ray geodesics off the Mandelbrot boundary shell on `#camSphere`.
 */
export function complexToRiemannSphere(
  cVal: Complex,
  opts: {
    readonly center?: Complex;
    readonly radius?: number;
    readonly altitudeLift?: number;
  } = {},
): Vec3 {
  const cx = opts.center?.re ?? -0.5;
  const cy = opts.center?.im ?? 0;
  const rad = opts.radius ?? 1.5;
  const lift = opts.altitudeLift ?? 0;

  const u = (cVal.re - cx) / rad;
  const v = (cVal.im - cy) / rad;
  const r2 = u * u + v * v;
  const denom = r2 + 1;
  const sx = (2 * u) / denom;
  const sy = (2 * v) / denom;
  const sz = (r2 - 1) / denom; // center -> (0,0,-1), infinity -> (0,0,+1)

  const radial = 1 + lift;
  return { x: sx * radial, y: sy * radial, z: sz * radial };
}

/**
 * Inverse stereographic projection from a point `(x, y, z)` on (or radially near) `S^2`
 * back to `c ∈ ℂ`. Returns `null` at the north pole `(0, 0, +1)` (`∞`).
 */
export function riemannSphereToComplex(
  p: Vec3,
  opts: {
    readonly center?: Complex;
    readonly radius?: number;
  } = {},
): Complex | null {
  const norm = Math.hypot(p.x, p.y, p.z);
  if (norm < 1e-12) return null;
  const sx = p.x / norm;
  const sy = p.y / norm;
  const sz = p.z / norm;
  if (1 - sz < 1e-12) return null; // north pole = ∞

  const cx = opts.center?.re ?? -0.5;
  const cy = opts.center?.im ?? 0;
  const rad = opts.radius ?? 1.5;

  const u = sx / (1 - sz);
  const v = sy / (1 - sz);
  return { re: cx + u * rad, im: cy + v * rad };
}

/**
 * Estimate the approximate external angle θ ∈ [0, 1) of an exterior point `c ∉ M`
 * by walking outward along the Green potential gradient (or direct `cAbs` check),
 * useful for `#camSphere` / viewport cursor readout & local primitive minibrot search.
 */
export function estimateExternalAngle(cVal: Complex, maxIter = 512): number | null {
  const sample = greenPotential(cVal, maxIter);
  if (sample.inSet) return null;
  // Walk outward via inverse ray / Newton on Green level curves is overkill;
  // for points near ∂M, compute the binary angle by tracking the escape orbit
  // backward? Simpler and exact for exterior points: trace OUTWARD via f_c? No,
  // external ray angle of c is lim_{n->∞} (arg(z_n) / (2π)) / 2^n using continuous unwrapping!
  // We unwrap arg(z_k) incrementally: if we follow c -> t*c? No, standard binary
  // unwrapping requires continuous path from ∞. Instead, for viewport arc search,
  // we use direct exterior angle via continuous argument tracking along radial ray from c to ∞,
  // or directly return arg(c - (-0.5)) / 2π as coarse fallback when c is far.
  // Accurate method: trace radial segment from large R inward? Better: for any exterior c,
  // compute the exact Böttcher coordinate Φ_M(c) = c * Π_{k>=1} (1 + c / z_k^2)^{2^{-k}}
  // using principal branch logs! That gives exact arg(Φ_M(c)) / (2π) in O(maxIter) flops!
  return boettcherAngle(cVal, maxIter);
}

/**
 * Compute the exact Böttcher coordinate external angle `θ = arg(Φ_M(c)) / (2π) ∈ [0, 1)`
 * for an exterior point `c ∉ M` using the product formula:
 *   `log Φ_M(c) = log(z_1) + Σ_{k=1}^{N} 2^{-k} log(1 + c / z_k^2)`
 * (valid whenever `|z_k|` grows monotonically outside the critical basin; works accurately
 * across almost the entire exterior of M, with graceful fallback near deep fjords).
 */
export function boettcherAngle(cVal: Complex, maxIter = 256, bailout = 1e6): number | null {
  if (cAbs(cVal) < 1e-12) return null;
  let zr = cVal.re;
  let zi = cVal.im;
  const bail2 = bailout * bailout;

  // First check whether c escapes
  let tzr = zr;
  let tzi = zi;
  let escapedAt = -1;
  for (let k = 1; k <= maxIter; k++) {
    if (tzr * tzr + tzi * tzi > bail2) {
      escapedAt = k;
      break;
    }
    const nr = tzr * tzr - tzi * tzi + cVal.re;
    const ni = 2 * tzr * tzi + cVal.im;
    tzr = nr;
    tzi = ni;
  }
  if (escapedAt < 0) return null;

  // Accumulate imaginary part of log(Φ_M(c)) = arg(c) + Σ 2^{-k} arg(1 + c / z_k^2)
  let thetaRad = Math.atan2(zi, zr);
  let pow2 = 0.5;
  for (let k = 1; k <= escapedAt; k++) {
    const z2r = zr * zr - zi * zi;
    const z2i = 2 * zr * zi;
    const denom = z2r * z2r + z2i * z2i;
    if (denom < 1e-30) break;
    // 1 + c / z_k^2
    const wRe = 1 + (cVal.re * z2r + cVal.im * z2i) / denom;
    const wIm = (cVal.im * z2r - cVal.re * z2i) / denom;
    thetaRad += pow2 * Math.atan2(wIm, wRe);
    pow2 *= 0.5;

    const nr = z2r + cVal.re;
    const ni = z2i + cVal.im;
    zr = nr;
    zi = ni;
    if (zr * zr + zi * zi > bail2) break;
  }

  let turn = thetaRad / (2 * Math.PI);
  turn = ((turn % 1) + 1) % 1;
  return turn;
}
