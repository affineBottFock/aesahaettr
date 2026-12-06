/**
 * Canonical 3D Geometry for Milestone 7 (`numerics/poincare.ts`):
 *   - **Poincaré Bulk Ball (`H^3` / Stokes-Bloch `B^3`)**: canonical observer-independent
 *     embedding of `#objPOV` replacing the outward-lifted Riemann shell.
 *       - Boundary `∂B^3 = S^2`: pure infinite-resolution complex states (`C ∪ {∞}`),
 *         N/S poles = chiral conjugates (`i ↔ -i`, left/right circular polarization).
 *       - Interior radius `r = tanh(altitude / 2) ∈ [0, 1)`: simultaneously hyperbolic
 *         renormalization depth (`H^3`) and Stokes/Bloch purity (`r = 0` root/anchor,
 *         `r -> 1` deep horizon — infinite depth fits inside unit radius 1!).
 *   - **Exact `PSL(2, C)` / Möbius Gyrovector Boost (`hyperbolicBoostB3`)**:
 *     exact hyperbolic isometry of `B^3` mapping any anchor point `a ∈ B^3` to the origin
 *     `(0, 0, 0)` while preserving `B^3` and its boundary `S^2` (soft-rebasing IS a
 *     hyperbolic boost!).
 *   - **Hyperbolic Geodesic Arcs (`poincareGeodesicArc`)**: orthogonal circular arcs
 *     dipping into the bulk connecting co-landing ray pairs or worldline hops.
 *   - **Quaternions (`Quaternion`)**: gimbal-lock-free rotation for inside-out `#camSphere`.
 *   - **Hopf Fibration (`S^3 -> S^2`, `hopfLiftToS3` + `stereographicS3ToR3`)**:
 *     lifts every spatial point on `S^2` by its temporal Prüfer/`Φ` phase angle `ψ ∈ [0, 2π)`
 *     into `S^3 ⊂ R^4` and projects stereographically into `R^3` (Villarceau fibers / GodMode).
 */

import type { Complex } from "./complex.ts";
import type { Vec3 } from "./potential.ts";

export type Vec4 = {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly w: number;
};

export type Quaternion = {
  readonly w: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
};

export function vec3Add(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

export function vec3Sub(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

export function vec3Scale(a: Vec3, s: number): Vec3 {
  return { x: a.x * s, y: a.y * s, z: a.z * s };
}

export function vec3Dot(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

export function vec3Norm2(a: Vec3): number {
  return a.x * a.x + a.y * a.y + a.z * a.z;
}

export function vec3Norm(a: Vec3): number {
  return Math.hypot(a.x, a.y, a.z);
}

export function vec3Normalize(a: Vec3): Vec3 {
  const n = Math.hypot(a.x, a.y, a.z);
  if (n < 1e-15) return { x: 0, y: 0, z: 1 };
  return { x: a.x / n, y: a.y / n, z: a.z / n };
}

/**
 * Stereographic map `C -> ∂B^3 = S^2` aligned with Poincaré polarization & Mandelbrot chirality:
 *   - Real axis `im = 0` maps to the equatorial meridian (`z = 0`),
 *   - Upper half-plane (`im > 0`, top-M) maps to Northern hemisphere (`z > 0`),
 *   - Lower half-plane (`im < 0`, bottom-M) maps to Southern hemisphere (`z < 0`),
 *   - Conjugate pair `(c, c̄)` maps to exact N/S chiral mirrors `(sx, sy, +sz)` / `(sx, sy, -sz)`,
 *   - `center` maps to `(-1, 0, 0)`, `∞` maps to `(+1, 0, 0)`.
 */
export function complexToBoundaryS2(
  cVal: Complex,
  opts: {
    readonly center?: Complex;
    readonly radius?: number;
  } = {},
): Vec3 {
  const cx = opts.center?.re ?? -0.5;
  const cy = opts.center?.im ?? 0;
  const rad = opts.radius ?? 1.5;

  const u = (cVal.re - cx) / rad;
  const v = (cVal.im - cy) / rad;
  const r2 = u * u + v * v;
  const denom = r2 + 1;

  // Map standard stereographic (2u/d, 2v/d, (r2-1)/d) so that:
  //   z-axis = imaginary chirality (2v/d): im > 0 -> North (+z), im < 0 -> South (-z)
  //   x-axis = real radial axis ((r2-1)/d): center -> -x, infinity -> +x
  //   y-axis = real horizontal axis (2u/d)
  const sx = (r2 - 1) / denom;
  const sy = (2 * u) / denom;
  const sz = (2 * v) / denom;
  return { x: sx, y: sy, z: sz };
}

/**
 * Inverse map from boundary direction `S^2` back to `c ∈ C`.
 * Returns `null` at `(+1, 0, 0)` (`∞`).
 */
export function boundaryS2ToComplex(
  p: Vec3,
  opts: {
    readonly center?: Complex;
    readonly radius?: number;
  } = {},
): Complex | null {
  const norm = vec3Norm(p);
  if (norm < 1e-12) return null;
  const sx = p.x / norm;
  const sy = p.y / norm;
  const sz = p.z / norm;
  if (1 - sx < 1e-12) return null;

  const cx = opts.center?.re ?? -0.5;
  const cy = opts.center?.im ?? 0;
  const rad = opts.radius ?? 1.5;

  const u = sy / (1 - sx);
  const v = sz / (1 - sx);
  return { re: cx + u * rad, im: cy + v * rad };
}

/**
 * Canonical Poincaré Bulk Ball (`H^3` / Stokes-Bloch `B^3`) projection:
 *   - Direction `ŝ ∈ S^2` from `complexToBoundaryS2(c)` (chiral N/S poles, real equator).
 *   - Hyperbolic radius `r = tanh((baseAltitude + depthAltitude) / 2) ∈ [0, 1)`:
 *       - `altitude = 0` -> `r = 0` (maximally coarse / anchor origin),
 *       - `altitude -> ∞` -> `r -> 1^-` (pure infinite-resolution boundary `∂B^3 = S^2`).
 *   - Optional `greenPotential > 0` pulls exterior points slightly inward from the boundary
 *     (or lifts rays smoothly along the radial bulk coordinate without ever exceeding `r = 1`).
 */
export function complexToPoincareBall(
  cVal: Complex,
  opts: {
    readonly center?: Complex;
    readonly radius?: number;
    /** Hyperbolic scale altitude `>= 0` (e.g. `hyperbolicScaleAltitude(scale)` or `depth * k`). */
    readonly altitude?: number;
    /** Optional minimum hyperbolic radius offset so root-M points sit visibly off the origin (default 0.72). */
    readonly baseRadius?: number;
    /** Optional Green potential `G_M(c) >= 0`; exterior rays arc slightly inward from the shell. */
    readonly greenPotential?: number;
  } = {},
): Vec3 {
  const dir = complexToBoundaryS2(cVal, opts);
  const alt = Math.max(0, opts.altitude ?? 0);
  const baseR = Math.max(0, Math.min(0.98, opts.baseRadius ?? 0.72));
  const baseAlt = 2 * Math.atanh(baseR);
  const gp = Math.max(0, opts.greenPotential ?? 0);
  // Exterior rays (gp > 0) dip smoothly into the bulk away from ∂B^3 so geodesics arch inward!
  const effAlt = Math.max(0.04, baseAlt + alt * 0.35 - gp * 0.9);
  const r = Math.min(0.9995, Math.tanh(effAlt / 2));
  return vec3Scale(dir, r);
}

/**
 * Exact Möbius addition `a ⊕ b` in the 3D Poincaré Ball `B^3` (Einstein–Ungar gyrovector
 * group operation — exact `PSL(2, C)` hyperbolic isometry of `H^3`!).
 *
 * Properties:
 *   - `(-a) ⊕ a = (0, 0, 0)` (maps `a` to the center of the ball!).
 *   - Preserves the open ball `|x| < 1` AND maps the boundary `S^2` conformally onto `S^2`!
 *   - Preserves hyperbolic distance `d_H(x, y) = 2 atanh(|(-x) ⊕ y|)` identically!
 */
export function mobiusAddB3(a: Vec3, b: Vec3): Vec3 {
  const a2 = vec3Norm2(a);
  const b2 = vec3Norm2(b);
  const ab = vec3Dot(a, b);
  const denom = 1 + 2 * ab + a2 * b2;
  if (Math.abs(denom) < 1e-15) {
    return vec3Normalize(vec3Add(a, b));
  }
  const ca = 1 + 2 * ab + b2;
  const cb = 1 - a2;
  return {
    x: (ca * a.x + cb * b.x) / denom,
    y: (ca * a.y + cb * b.y) / denom,
    z: (ca * a.z + cb * b.z) / denom,
  };
}

/**
 * Exact hyperbolic boost `M_anchor^{-1}(p) = (-anchor) ⊕ p` in `H^3`:
 * moves `anchor ∈ B^3` to the observer origin `(0, 0, 0)` while keeping every other point
 * strictly inside `B^3` (and preserving exact hyperbolic distances & conformal angles).
 */
export function hyperbolicBoostB3(point: Vec3, anchor: Vec3): Vec3 {
  const negAnchor: Vec3 = { x: -anchor.x, y: -anchor.y, z: -anchor.z };
  return mobiusAddB3(negAnchor, point);
}

/** Exact hyperbolic distance `d_H(u, v)` between two points in the Poincaré ball `B^3`. */
export function hyperbolicDistanceB3(u: Vec3, v: Vec3): number {
  const diff = hyperbolicBoostB3(v, u);
  const n = Math.min(1 - 1e-15, vec3Norm(diff));
  return 2 * Math.atanh(n);
}

/**
 * Sample the exact hyperbolic geodesic curve in `B^3` between `u` and `v` (`|u|, |v| < 1`):
 * boosts `u` to the origin (where geodesics are straight radial segments!), interpolates
 * uniformly in hyperbolic arc length, and boosts back via `u ⊕ (...)`.
 */
export function poincareGeodesicArc(u: Vec3, v: Vec3, steps = 20): Vec3[] {
  const clampedSteps = Math.max(2, Math.trunc(steps));
  // Clamp endpoints slightly inside the unit ball for exact finite geodesics
  const clampIn = (p: Vec3): Vec3 => {
    const n = vec3Norm(p);
    return n >= 0.999 ? vec3Scale(p, 0.999 / n) : p;
  };
  const uc = clampIn(u);
  const vc = clampIn(v);

  const w = hyperbolicBoostB3(vc, uc);
  const wNorm = vec3Norm(w);
  if (wNorm < 1e-12) return [uc, vc];

  const dir = vec3Scale(w, 1 / wNorm);
  const totalHyp = Math.atanh(Math.min(1 - 1e-12, wNorm));
  const pts: Vec3[] = [];
  for (let i = 0; i <= clampedSteps; i++) {
    const t = i / clampedSteps;
    const r = Math.tanh(t * totalHyp);
    const localPt = vec3Scale(dir, r);
    pts.push(mobiusAddB3(uc, localPt));
  }
  return pts;
}

// ---------------------------------------------------------------------------
// Quaternions (for gimbal-lock-free `#camSphere` rotation)
// ---------------------------------------------------------------------------

export function quatIdentity(): Quaternion {
  return { w: 1, x: 0, y: 0, z: 0 };
}

export function quatNormalize(q: Quaternion): Quaternion {
  const n = Math.hypot(q.w, q.x, q.y, q.z);
  if (n < 1e-15) return quatIdentity();
  return { w: q.w / n, x: q.x / n, y: q.y / n, z: q.z / n };
}

export function quatFromAxisAngle(axis: Vec3, angleRad: number): Quaternion {
  const a = vec3Normalize(axis);
  const half = angleRad * 0.5;
  const s = Math.sin(half);
  return quatNormalize({ w: Math.cos(half), x: a.x * s, y: a.y * s, z: a.z * s });
}

export function quatMultiply(a: Quaternion, b: Quaternion): Quaternion {
  return quatNormalize({
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
  });
}

export function quatConjugate(q: Quaternion): Quaternion {
  return { w: q.w, x: -q.x, y: -q.y, z: -q.z };
}

/** Rotate 3D vector `v` by unit quaternion `q` (`q * v * q^{-1}`). */
export function quatRotateVec3(q: Quaternion, v: Vec3): Vec3 {
  const u: Vec3 = { x: q.x, y: q.y, z: q.z };
  // t = 2 * (u × v)
  const tx = 2 * (u.y * v.z - u.z * v.y);
  const ty = 2 * (u.z * v.x - u.x * v.z);
  const tz = 2 * (u.x * v.y - u.y * v.x);
  // v' = v + q.w * t + (u × t)
  return {
    x: v.x + q.w * tx + (u.y * tz - u.z * ty),
    y: v.y + q.w * ty + (u.z * tx - u.x * tz),
    z: v.z + q.w * tz + (u.x * ty - u.y * tx),
  };
}

// ---------------------------------------------------------------------------
// Hopf Fibration `S^3 -> S^2` (Phase 7D: Temporal Phase Fiber / GodMode)
// ---------------------------------------------------------------------------

/**
 * Exact Hopf lift from a base point `p = (x, y, z) ∈ S^2` and temporal phase `psi ∈ [0, 2π)`
 * to a unit quaternion / point `(z1, z2) = (x4, y4, z4, w4) ∈ S^3 ⊂ R^4`.
 *
 * Satisfies the exact Hopf projection `π(z1, z2) = (2 Re(z1 z̄2), 2 Im(z1 z̄2), |z1|^2 - |z2|^2) = (x, y, z)`
 * for every `psi`! As `psi` sweeps `[0, 2π)`, the lifted point traces a linked Villarceau circle in `S^3`.
 */
export function hopfLiftToS3(s2Point: Vec3, phaseRad: number): Vec4 {
  const p = vec3Normalize(s2Point);
  // Polar angle θ ∈ [0, π] from North pole (+z): cos(θ) = p.z
  // Azimuth φ = atan2(p.y, p.x)
  const cosHalf = Math.sqrt(Math.max(0, (1 + p.z) * 0.5));
  const sinHalf = Math.sqrt(Math.max(0, (1 - p.z) * 0.5));
  const phi = Math.atan2(p.y, p.x);

  // z1 = cos(θ/2) * exp(i * (psi + phi/2))
  // z2 = sin(θ/2) * exp(i * (psi - phi/2))
  const a1 = phaseRad + phi * 0.5;
  const a2 = phaseRad - phi * 0.5;

  return {
    x: cosHalf * Math.cos(a1),
    y: cosHalf * Math.sin(a1),
    z: sinHalf * Math.cos(a2),
    w: sinHalf * Math.sin(a2),
  };
}

/** Exact inverse Hopf projection `π: S^3 -> S^2` (useful for verifying lift exactness). */
export function hopfProjectS3ToS2(q: Vec4): Vec3 {
  // z1 = x + i y, z2 = z + i w
  // z1 * conj(z2) = (x*z + y*w) + i (y*z - x*w)
  return {
    x: 2 * (q.x * q.z + q.y * q.w),
    y: 2 * (q.y * q.z - q.x * q.w),
    z: q.x * q.x + q.y * q.y - q.z * q.z - q.w * q.w,
  };
}

/**
 * Stereographic projection `S^3 \ {(0, 0, 0, 1)} -> R^3` (compressed smoothly via `atan`
 * radius damping option so extreme pole fibers stay visually legible in `view/`).
 */
export function stereographicS3ToR3(q: Vec4, opts: { readonly compress?: boolean } = {}): Vec3 {
  const denom = Math.max(0.12, 1 - q.w);
  let x = q.x / denom;
  let y = q.y / denom;
  let z = q.z / denom;
  if (opts.compress ?? true) {
    const r = Math.hypot(x, y, z);
    if (r > 1e-12) {
      const scaled = (2 / Math.PI) * Math.atan(r * 0.55) * 1.45;
      const factor = scaled / r;
      x *= factor;
      y *= factor;
      z *= factor;
    }
  }
  return { x, y, z };
}

/**
 * Compute a deterministic temporal phase angle `ψ ∈ [0, 2π)` from a prime tick `p`
 * and optional Prüfer modulus `Q` (for Hopf fiber `S^1` visualization):
 * blends the `Z_2` groove bit-reversed phase and the odd Prüfer residue mod `Q`
 * (or log-prime golden-angle winding on `#0Timeline`) so distinct primes spread cleanly
 * around the Hopf circle fiber.
 */
export function temporalPhaseForPrime(p: bigint, modulus: bigint = 1n): number {
  const TAU = Math.PI * 2;
  if (modulus > 1n) {
    const r = Number(((p % modulus) + modulus) % modulus);
    const qNum = Number(modulus <= 1000000n ? modulus : 1000000n);
    const logWind = (Math.log(Math.max(2, Number(p <= 10n ** 15n ? p : p % (10n ** 15n)))) * 0.6180339887498949) % 1;
    return (((r / Math.max(1, qNum)) + logWind * 0.25) % 1) * TAU;
  }
  // On #0Timeline: bit-reversed low 12 bits of (p - 1)/2 gives the exact Z_2 dyadic phase
  const m = p <= 2n ? 0n : (p - 1n) >> 1n;
  let rev = 0;
  for (let i = 0; i < 12; i++) {
    rev = (rev << 1) | Number((m >> BigInt(i)) & 1n);
  }
  return (rev / 4096) * TAU;
}

/** Sample the full Hopf `S^1` fiber circle in `R^3` over a base point `s2Point ∈ S^2`. */
export function sampleHopfFiberR3(s2Point: Vec3, steps = 48): Vec3[] {
  const n = Math.max(8, Math.trunc(steps));
  const out: Vec3[] = [];
  for (let i = 0; i <= n; i++) {
    const psi = (i / n) * Math.PI * 2;
    out.push(stereographicS3ToR3(hopfLiftToS3(s2Point, psi)));
  }
  return out;
}
