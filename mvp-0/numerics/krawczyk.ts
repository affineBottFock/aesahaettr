/**
 * True Moore/Rump Interval-Arithmetic Krawczyk Root Certification (`numerics/krawczyk.ts`).
 *
 * Given a holomorphic function `F: ℂ -> ℂ` (specifically hyperbolic center polynomials
 * `F(c) = f_c^p(0)` or primitive Misiurewicz polynomials `G(c) = z_{m+p-1}(c) + z_{m-1}(c)`),
 * an approximate root `c0`, a preconditioner `Y ≈ F'(c0)^{-1}`, and a closed rectangular box
 * `B ⊂ ℂ` containing `c0`, the interval Krawczyk operator is:
 *
 *   K(B) = c0 - Y · F([c0]) + (1 - Y · F'(B)) · (B - c0)
 *
 * where all evaluations use outward-rounded IEEE-754 interval arithmetic (`numerics/interval.ts`).
 *
 * **Theorem (Moore 1977 / Rump 1983):**
 * If `K(B) ⊂ int(B)` (strict inclusion in both real and imaginary coordinates), then:
 *   1. `F` has a **unique** zero `c* ∈ K(B) ⊂ B` (existence by Brouwer fixed-point theorem;
 *      uniqueness because `1 - Y · F'(B)` is a contraction on `B`, hence `Y` and every
 *      `F'(z)` for `z ∈ B` are nonsingular).
 *   2. `c*` is a simple root (`F'(c*) ≠ 0`).
 *
 * Furthermore, for centers of exact period `p`, we also prove non-divisibility (that `B`
 * contains no proper sub-period root `f_c^d(0) = 0` for `d | p, d < p`) by certifying
 * `0 ∉ f_B^d(0)` in outward-rounded interval arithmetic!
 *
 * Every `KrawczykCertificate` is independently re-verifiable via `verifyKrawczykCertificate()`
 * without trusting the producer. Strictly outside `core/` (never participates in equality).
 */

import { type Complex, cAbs, cDiv, cIsFinite } from "./complex.ts";
import {
  type CInterval,
  type ComplexIntervalJet,
  ciAdd,
  ciBox,
  ciBoxOperatorNorm,
  ciIntersect,
  ciIsFinite,
  ciMid,
  ciMul,
  ciPoint,
  ciRadius,
  ciStrictlyInside,
  ciSub,
  evalCenterIntervalJet,
  evalMisiIntervalJet,
  nextUp,
} from "./interval.ts";

export type KrawczykKind = "center" | "misiurewicz";

export type KrawczykCertificate = {
  readonly method: "interval-krawczyk-v1";
  readonly kind: KrawczykKind;
  readonly period: number;
  readonly preperiod?: number;
  /** Candidate closed complex box `B` over which `K(B) ⊂ int(B)` was proven. */
  readonly box: CInterval;
  /** Tighter proven root enclosure `K(B) ⊂ int(B)` (guaranteed `c* ∈ krawczykBox`). */
  readonly krawczykBox: CInterval;
  /** Point `c0 ∈ B` used for the Krawczyk expansion. */
  readonly expansionPoint: Complex;
  /** Midpoint of `krawczykBox`. */
  readonly midpoint: Complex;
  /** Rigorous upper bound on `max_{z ∈ krawczykBox} |z - midpoint|_2`. */
  readonly rigorousRadius: number;
  /** Rigorous upper bound on the box contraction norm `||1 - Y · F'(B)||_∞ < 1`. */
  readonly contractionBound: number;
  /** For `center`: true iff `0 ∉ f_B^d(0)` was also rigorously proven for all proper `d | period`. */
  readonly exactPeriodProven?: boolean;
  /** True iff `K(B) ⊂ int(B)` and `contractionBound < 1` (and exact period for centers). */
  readonly verified: boolean;
};

const CI_ONE: CInterval = { re: { lo: 1, hi: 1 }, im: { lo: 0, hi: 0 } };

/**
 * Evaluate the rigorous interval Krawczyk operator `K(B)` at expansion point `c0 ∈ B`
 * using preconditioner `Y ≈ F'(c0)^{-1}` (computed in `f64`, embedded as exact point interval).
 */
export function evaluateKrawczykStep(
  box: CInterval,
  c0: Complex,
  evalJet: (zBox: CInterval) => ComplexIntervalJet,
): {
  readonly krawczykBox: CInterval;
  readonly contractionBound: number;
  readonly inside: boolean;
} | null {
  if (!ciIsFinite(box) || !cIsFinite(c0)) return null;
  if (c0.re < box.re.lo || c0.re > box.re.hi || c0.im < box.im.lo || c0.im > box.im.hi) {
    return null;
  }

  const c0Box = ciPoint(c0);
  const jet0 = evalJet(c0Box);
  if (!ciIsFinite(jet0.f) || !ciIsFinite(jet0.df)) return null;

  // Approximate inverse Y ≈ F'(c0)^{-1} (any nonsingular complex number is sound;
  // accuracy only affects tightness of 1 - Y · F'(B), never soundness!)
  const dfMid = ciMid(jet0.df);
  if (!cIsFinite(dfMid) || cAbs(dfMid) < 1e-300) return null;
  const Y = cDiv({ re: 1, im: 0 }, dfMid);
  if (!cIsFinite(Y)) return null;
  const yBox = ciPoint(Y);

  // Evaluate F'(B) over the entire box B in directed-rounding interval arithmetic
  const jetB = evalJet(box);
  if (!ciIsFinite(jetB.df)) return null;

  // M = 1 - Y · F'(B)
  const M = ciSub(CI_ONE, ciMul(yBox, jetB.df));
  if (!ciIsFinite(M)) return null;

  // Newton term: c0 - Y · F([c0])
  const newtonCenter = ciSub(c0Box, ciMul(yBox, jet0.f));
  // Remainder: M · (B - c0)
  const deltaB = ciSub(box, c0Box);
  const krawczykBox = ciAdd(newtonCenter, ciMul(M, deltaB));
  if (!ciIsFinite(krawczykBox)) return null;

  const contractionBound = ciBoxOperatorNorm(M);
  const inside = ciStrictlyInside(krawczykBox, box);
  return { krawczykBox, contractionBound, inside };
}

/**
 * Prove rigorously that `0 ∉ f_B^d(0)` for every proper divisor `d | period` (`1 <= d < period`),
 * guaranteeing that the unique root in `B` has **exact** period `period` (not a sub-period).
 */
export function proveExactPeriodOnBox(box: CInterval, period: number): boolean {
  if (period === 1) return true;
  for (let d = 1; d < period; d++) {
    if (period % d !== 0) continue;
    const sub = evalCenterIntervalJet(box, d).f;
    if (!ciIsFinite(sub)) return false;
    const zeroInRe = sub.re.lo <= 0 && sub.re.hi >= 0;
    const zeroInIm = sub.im.lo <= 0 && sub.im.hi >= 0;
    if (zeroInRe && zeroInIm) return false;
  }
  return true;
}

/**
 * Core adaptive Krawczyk certifier for an arbitrary interval-evaluated holomorphic function.
 * Tries a geometric ladder of tight candidate radii around `c0`, and when `K(B) ⊂ int(B)`
 * succeeds, performs up to 2 interval Krawczyk refinement iterations to tighten the proven
 * enclosure box `K(B)` down to near IEEE-754 machine precision.
 */
function certifyHolomorphicKrawczyk(
  c0: Complex,
  kind: KrawczykKind,
  period: number,
  preperiod: number | undefined,
  evalJet: (zBox: CInterval) => ComplexIntervalJet,
): KrawczykCertificate | null {
  if (!cIsFinite(c0)) return null;

  // Quick point estimate for Newton step size η ≈ |F(c0) / F'(c0)|
  const jet0 = evalJet(ciPoint(c0));
  if (!ciIsFinite(jet0.f) || !ciIsFinite(jet0.df)) return null;
  const dfMid = ciMid(jet0.df);
  const fMid = ciMid(jet0.f);
  const absDf = cAbs(dfMid);
  if (!Number.isFinite(absDf) || absDf < 1e-300) return null;

  const eta = cAbs(fMid) / absDf;
  const fWidth = Math.max(jet0.f.re.hi - jet0.f.re.lo, jet0.f.im.hi - jet0.f.im.lo);
  const roundoffFloor = Math.max(
    fWidth / absDf,
    1e-15 * Math.max(1, cAbs(c0)),
  );
  const baseR = Math.max(eta, roundoffFloor);
  if (!Number.isFinite(baseR) || baseR > 1e-1) return null;

  // Ladder of candidate half-widths around c0 (tight first, then broader to absorb roundoff)
  const factors = [2, 4, 8, 16, 64, 256, 1024, 1e-12, 1e-10, 1e-8, 1e-6];
  let accepted: {
    box: CInterval;
    krawczykBox: CInterval;
    expansionPoint: Complex;
    contractionBound: number;
  } | null = null;

  for (let i = 0; i < factors.length; i++) {
    const f = factors[i]!;
    const r = i < 7 ? baseR * f : Math.max(baseR * 2, f);
    if (!Number.isFinite(r) || r <= 0 || r > 0.25) continue;
    const box = ciBox(c0, r);
    const step = evaluateKrawczykStep(box, c0, evalJet);
    if (!step) continue;
    if (step.inside && step.contractionBound < 1) {
      if (kind === "center" && !proveExactPeriodOnBox(box, period)) {
        continue;
      }
      accepted = {
        box,
        krawczykBox: step.krawczykBox,
        expansionPoint: c0,
        contractionBound: step.contractionBound,
      };
      break;
    }
  }

  if (!accepted) return null;

  // Optional 2-step Krawczyk tightening: shrink `B` around the new midpoint while keeping
  // strict `K(B_tight) ⊂ int(B_tight)` verified!
  for (let iter = 0; iter < 2; iter++) {
    const mid = ciMid(accepted.krawczykBox);
    const tightHalf = Math.max(
      nextUp((accepted.krawczykBox.re.hi - accepted.krawczykBox.re.lo) * 0.55),
      nextUp((accepted.krawczykBox.im.hi - accepted.krawczykBox.im.lo) * 0.55),
      1e-15 * Math.max(1, cAbs(mid)),
    );
    const candBox = ciBox(mid, tightHalf);
    const step = evaluateKrawczykStep(candBox, mid, evalJet);
    if (
      step &&
      step.inside &&
      step.contractionBound < 1 &&
      (kind !== "center" || proveExactPeriodOnBox(candBox, period))
    ) {
      const narrowed = ciIntersect(step.krawczykBox, accepted.krawczykBox);
      if (narrowed && ciRadius(step.krawczykBox) < ciRadius(accepted.krawczykBox)) {
        accepted = {
          box: candBox,
          krawczykBox: step.krawczykBox,
          expansionPoint: mid,
          contractionBound: step.contractionBound,
        };
      }
    }
  }

  const midpoint = ciMid(accepted.krawczykBox);
  const rigorousRadius = ciRadius(accepted.krawczykBox);

  return {
    method: "interval-krawczyk-v1",
    kind,
    period,
    ...(preperiod !== undefined ? { preperiod } : {}),
    box: accepted.box,
    krawczykBox: accepted.krawczykBox,
    expansionPoint: accepted.expansionPoint,
    midpoint,
    rigorousRadius,
    contractionBound: accepted.contractionBound,
    ...(kind === "center" ? { exactPeriodProven: true } : {}),
    verified: true,
  };
}

/**
 * Rigorously certify a period-`period` hyperbolic component center `c*` near `c0`
 * (proving existence, uniqueness, simplicity, and exact period inside `cert.krawczykBox`).
 */
export function certifyCenterKrawczyk(
  c0: Complex,
  period: number,
): KrawczykCertificate | null {
  if (!Number.isSafeInteger(period) || period < 1) {
    throw new Error("period must be an integer >= 1");
  }
  return certifyHolomorphicKrawczyk(c0, "center", period, undefined, (zBox) =>
    evalCenterIntervalJet(zBox, period),
  );
}

/**
 * Rigorously certify a Misiurewicz point `c*` of critical-orbit preperiod `preperiod >= 1`
 * and period `period >= 1` near `c0` (proving existence, uniqueness, and simplicity inside
 * `cert.krawczykBox`).
 */
export function certifyMisiurewiczKrawczyk(
  c0: Complex,
  preperiod: number,
  period: number,
): KrawczykCertificate | null {
  if (!Number.isSafeInteger(preperiod) || preperiod < 1) {
    throw new Error("preperiod must be an integer >= 1");
  }
  if (!Number.isSafeInteger(period) || period < 1) {
    throw new Error("period must be an integer >= 1");
  }
  return certifyHolomorphicKrawczyk(c0, "misiurewicz", period, preperiod, (zBox) =>
    evalMisiIntervalJet(zBox, preperiod, period),
  );
}

/**
 * Independently verify a serialized or received `KrawczykCertificate` from scratch.
 * Re-evaluates `K(cert.box)` at `cert.expansionPoint` using outward-rounded interval
 * arithmetic and checks:
 *   1. `K(box) ⊂ int(box)`
 *   2. `contractionBound < 1`
 *   3. `K(box) ⊆ cert.krawczykBox` (claimed enclosure actually covers recomputed `K(box)`)
 *   4. For centers: `0 ∉ f_box^d(0)` for all proper divisors `d | period`.
 */
export function verifyKrawczykCertificate(cert: KrawczykCertificate): {
  readonly ok: boolean;
  readonly reason?: string;
  readonly recomputedRadius?: number;
  readonly recomputedContraction?: number;
} {
  if (cert.method !== "interval-krawczyk-v1") {
    return { ok: false, reason: `Unsupported certificate method: ${String(cert.method)}` };
  }
  if (!Number.isSafeInteger(cert.period) || cert.period < 1) {
    return { ok: false, reason: "Invalid period" };
  }
  if (cert.kind === "misiurewicz") {
    if (cert.preperiod === undefined || !Number.isSafeInteger(cert.preperiod) || cert.preperiod < 1) {
      return { ok: false, reason: "Missing or invalid preperiod for misiurewicz certificate" };
    }
  } else if (cert.kind !== "center") {
    return { ok: false, reason: `Invalid kind: ${String(cert.kind)}` };
  }

  if (!ciIsFinite(cert.box) || !ciIsFinite(cert.krawczykBox) || !cIsFinite(cert.expansionPoint)) {
    return { ok: false, reason: "Non-finite box or expansionPoint" };
  }

  const evalJet =
    cert.kind === "center"
      ? (zBox: CInterval) => evalCenterIntervalJet(zBox, cert.period)
      : (zBox: CInterval) => evalMisiIntervalJet(zBox, cert.preperiod!, cert.period);

  const step = evaluateKrawczykStep(cert.box, cert.expansionPoint, evalJet);
  if (!step) {
    return { ok: false, reason: "Failed to evaluate interval Krawczyk operator on cert.box" };
  }
  if (!step.inside) {
    return {
      ok: false,
      reason: "K(B) is not strictly contained in int(B)",
      recomputedContraction: step.contractionBound,
    };
  }
  if (!(step.contractionBound < 1)) {
    return {
      ok: false,
      reason: `Contraction bound >= 1 (${step.contractionBound})`,
      recomputedContraction: step.contractionBound,
    };
  }

  // Claimed krawczykBox must enclose the independently recomputed K(B)
  const covers =
    cert.krawczykBox.re.lo <= step.krawczykBox.re.lo &&
    cert.krawczykBox.re.hi >= step.krawczykBox.re.hi &&
    cert.krawczykBox.im.lo <= step.krawczykBox.im.lo &&
    cert.krawczykBox.im.hi >= step.krawczykBox.im.hi;
  if (!covers) {
    return {
      ok: false,
      reason: "Claimed krawczykBox does not enclose independently recomputed K(B)",
      recomputedContraction: step.contractionBound,
    };
  }

  if (cert.kind === "center" && !proveExactPeriodOnBox(cert.box, cert.period)) {
    return {
      ok: false,
      reason: "Could not prove non-divisibility by proper sub-periods on cert.box",
      recomputedContraction: step.contractionBound,
    };
  }

  const recomputedRadius = ciRadius(step.krawczykBox);
  if (!(cert.rigorousRadius >= recomputedRadius * (1 - 1e-12))) {
    return {
      ok: false,
      reason: `Claimed rigorousRadius (${cert.rigorousRadius}) smaller than recomputed bound (${recomputedRadius})`,
      recomputedRadius,
      recomputedContraction: step.contractionBound,
    };
  }

  return {
    ok: true,
    recomputedRadius,
    recomputedContraction: step.contractionBound,
  };
}
