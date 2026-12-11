/**
 * High-level geometry bridge from `core/` (`Address`, `Word`, `Alphabet`, `GrooveCell`)
 * to derived Mandelbrot coordinates `c ∈ ℂ`, local scale `ρ`, wakes, and lightcone wedges.
 *
 * Strictly one-way dependency: `numerics/` imports `core/`; `core/` NEVER imports `numerics/`.
 */

import { type Address } from "../core/address/index.ts";
import { type Alphabet } from "../core/tuning/index.ts";
import { type GrooveCell } from "../core/time/index.ts";
import { type Word, fromRational, toRational } from "../core/word/index.ts";
import { type Complex, cAbs, cDist, formatComplex, wordToAngle } from "./complex.ts";
import { type RayTraceOptions, type RayTraceResult, traceExternalRay } from "./ray.ts";
import { type KrawczykCertificate, certifyCenterKrawczyk } from "./krawczyk.ts";
import {
  type CenterSolveResult,
  type MisiurewiczSolveResult,
  type RootSolveResult,
  solveCenter,
  solveComponentRoot,
  solveMisiurewicz,
} from "./newton.ts";

export type LandedAddress = {
  readonly address: Address;
  /** Primary landed coordinate `c ∈ ℂ` (center `c_0` for centers, Misiurewicz `c` for leaves). */
  readonly c: Complex;
  /** External ray trace(s) for each co-landing mate in `address.mates`. */
  readonly rays: readonly RayTraceResult[];
  /** Root/bond coordinate for centers (where the two root rays meet), or `null` for leaves. */
  readonly root: Complex | null;
  /** Repelling cycle multiplier `ρ` (leaves only), or `null` for centers. */
  readonly multiplier: Complex | null;
  /** Local scale `|ρ|` for leaves, or estimated component radius `|c_root - c_0|` for centers. */
  readonly localScale: number;
  /** Certified error radius around `c` (rigorous interval Krawczyk when verified). */
  readonly certifiedRadius: number | null;
  /** Rigorous interval-arithmetic Krawczyk certificate (`K(B) ⊂ int(B)`), if verified. */
  readonly krawczyk: KrawczykCertificate | null;
  /** Whether the exact Newton refinement converged (false falls back to ray endpoint). */
  readonly refined: boolean;
  /** Human-readable summary string. */
  readonly summary: string;
};

export type LandOptions = {
  readonly ray?: RayTraceOptions;
  /** Skip Newton refinement and use raw ray landing (default false). */
  readonly rayOnly?: boolean;
};

/**
 * Land a `core/` `Address` (`model-leaf`, `center`, or `tuned-leaf`) onto the complex
 * Mandelbrot plane `c ∈ ℂ`:
 *   - Traces external rays for all co-landing mates (`address.mates`).
 *   - For `center`: refines both the root bond point (`solveComponentRoot`) and the
 *     hyperbolic component center `c_0` (`solveCenter`) with soft ball certification.
 *   - For `model-leaf` / `tuned-leaf`: refines the exact Misiurewicz point (`solveMisiurewicz`,
 *     orbit preperiod `m = word.preperiod + 1`, period `p = word.period`) and computes `ρ`.
 */
export function landAddress(address: Address, opts: LandOptions = {}): LandedAddress {
  const depth = opts.ray?.depth ?? Math.min(72, Math.max(36, (address.word.preperiod + address.word.period) * 2 + 24));
  const rayOpts: RayTraceOptions = {
    depth,
    sharpness: opts.ray?.sharpness ?? 6,
    escapeRadius: opts.ray?.escapeRadius ?? 65536,
    recordPath: opts.ray?.recordPath ?? true,
    ...opts.ray,
  };

  const rays = address.mates.map((m) => traceExternalRay(m, rayOpts));
  const primaryRay = rays[0]!;

  // Special case: period-1 main cardioid
  if (address.kind === "center" && address.word.preperiod === 0 && address.word.period === 1 && address.word.bits === 0n) {
    const c0: Complex = { re: 0, im: 0 };
    const root: Complex = { re: 0.25, im: 0 };
    const krawczyk = certifyCenterKrawczyk(c0, 1);
    return {
      address,
      c: c0,
      rays,
      root,
      multiplier: null,
      localScale: 0.25,
      certifiedRadius: krawczyk?.rigorousRadius ?? 1e-14,
      krawczyk,
      refined: true,
      summary: `center p=1 c0=${formatComplex(c0)} root=${formatComplex(root)}`,
    };
  }

  if (opts.rayOnly) {
    return {
      address,
      c: primaryRay.endpoint,
      rays,
      root: address.kind === "center" ? primaryRay.endpoint : null,
      multiplier: null,
      localScale: 0,
      certifiedRadius: null,
      krawczyk: null,
      refined: false,
      summary: `${address.kind} ray=${formatComplex(primaryRay.endpoint)}`,
    };
  }

  if (address.kind === "center") {
    const period = address.word.period;
    // Average the two co-landing ray endpoints as initial guess for the root point
    const rayGuess: Complex =
      rays.length >= 2
        ? {
            re: 0.5 * (rays[0]!.endpoint.re + rays[1]!.endpoint.re),
            im: 0.5 * (rays[0]!.endpoint.im + rays[1]!.endpoint.im),
          }
        : primaryRay.endpoint;

    const rootRes: RootSolveResult = solveComponentRoot(period, rayGuess);
    const rootPt = rootRes.converged ? rootRes.c : rayGuess;

    // Step inward from the root into the component interior along the ray bisector to seed center Newton.
    // The ray tangent points outward; stepping opposite the incoming ray direction enters the bulb/minibrot!
    const centerGuesses = buildCenterGuesses(rootPt, rays, period);
    let bestCenter: CenterSolveResult | null = null;
    for (const g of centerGuesses) {
      const res = solveCenter(period, g);
      if (res.converged) {
        // Pick the converged period-p center closest to the root point!
        if (!bestCenter || cDist(res.c, rootPt) < cDist(bestCenter.c, rootPt)) {
          bestCenter = res;
        }
      }
    }

    const cPt = bestCenter ? bestCenter.c : rootPt;
    const localScale = bestCenter ? cDist(rootPt, bestCenter.c) : 0;
    return {
      address,
      c: cPt,
      rays,
      root: rootPt,
      multiplier: null,
      localScale,
      certifiedRadius: bestCenter?.certifiedRadius ?? null,
      krawczyk: bestCenter?.krawczyk ?? null,
      refined: bestCenter !== null,
      summary: `center p=${period} c0=${formatComplex(cPt)} root=${formatComplex(rootPt)}`,
    };
  }

  // Leaf (model-leaf or tuned-leaf): Misiurewicz point with critical-orbit preperiod m = w.preperiod + 1
  const m = address.word.preperiod + 1;
  const p = address.word.period;
  const leafGuess: Complex =
    rays.length >= 2
      ? {
          re: 0.5 * (rays[0]!.endpoint.re + rays[1]!.endpoint.re),
          im: 0.5 * (rays[0]!.endpoint.im + rays[1]!.endpoint.im),
        }
      : primaryRay.endpoint;

  // For shallow/moderate total orbit length (m + p <= 48), run exact Newton + interval Krawczyk certification.
  // For very deep tuned leaves (m + p > 48), float64 derivative overflow can happen; try Newton
  // and cleanly fall back to the traced ray endpoint if it doesn't converge.
  let misi: MisiurewiczSolveResult | null = null;
  if (m + p <= 52) {
    const res = solveMisiurewicz(m, p, leafGuess);
    if (res.converged && cDist(res.c, leafGuess) < 0.25) {
      misi = res;
    }
  }

  const cPt = misi ? misi.c : leafGuess;
  return {
    address,
    c: cPt,
    rays,
    root: null,
    multiplier: misi?.multiplier ?? null,
    localScale: misi ? misi.scaleFactor : 0,
    certifiedRadius: misi?.certifiedRadius ?? null,
    krawczyk: misi?.krawczyk ?? null,
    refined: misi !== null,
    summary: `${address.kind} M(${m},${p}) c=${formatComplex(cPt)}${misi ? ` |ρ|=${misi.scaleFactor.toFixed(3)}` : " (ray)"}`,
  };
}

/** Generate inward initial guesses from a component root point to seed center Newton. */
function buildCenterGuesses(
  root: Complex,
  rays: readonly RayTraceResult[],
  period: number,
): Complex[] {
  // Estimate outward bisector from the last segment of the traced rays
  let outRe = 0;
  let outIm = 0;
  for (const ray of rays) {
    if (ray.path.length >= 2) {
      const a = ray.path[ray.path.length - 1]!;
      const b = ray.path[ray.path.length - 2]!;
      const dr = b.re - a.re;
      const di = b.im - a.im;
      const norm = Math.hypot(dr, di);
      if (norm > 1e-15) {
        outRe += dr / norm;
        outIm += di / norm;
      }
    }
  }
  const outNorm = Math.hypot(outRe, outIm);
  // Inward unit vector points opposite the outward ray bisector
  const inRe = outNorm > 1e-9 ? -outRe / outNorm : -1;
  const inIm = outNorm > 1e-9 ? -outIm / outNorm : 0;

  // Scale step sizes by approximate component diameter ~ 1 / (period^2)
  const baseScale = Math.max(1e-4, 0.45 / (period * period));
  const out: Complex[] = [root];
  for (const mult of [0.15, 0.4, 0.8, 1.5, 2.5]) {
    const s = baseScale * mult;
    out.push({ re: root.re + inRe * s, im: root.im + inIm * s });
  }
  // Also try small rotated offsets around inward direction in case the root is an angled cusp
  for (const ang of [-0.5, 0.5, -1.0, 1.0]) {
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    const rx = inRe * ca - inIm * sa;
    const ry = inRe * sa + inIm * ca;
    const s = baseScale * 0.6;
    out.push({ re: root.re + rx * s, im: root.im + ry * s });
  }
  return out;
}

export type LandedGrooveWedge = {
  readonly cell: GrooveCell;
  /** External ray bounding the lower edge `cell.lo` of the lightcone wedge. */
  readonly loRay: RayTraceResult;
  /** External ray bounding the upper edge `cell.hi` of the lightcone wedge. */
  readonly hiRay: RayTraceResult;
  /** External ray landing at the cell's midpoint landmark `cell.seedTip`. */
  readonly seedRay: RayTraceResult;
  /** Float angles `[loAngle, seedAngle, hiAngle]` in [0, 1). */
  readonly angles: readonly [number, number, number];
};

/**
 * Compute the geometric Mandelbrot-plane lightcone wedge for a `core/time` `GrooveCell`
 * (works on both `#0Timeline` and any tuned `#nTimeline` branch!).
 */
export function landGrooveCell(
  cell: GrooveCell,
  rayOpts: RayTraceOptions = {},
): LandedGrooveWedge {
  const opts: RayTraceOptions = {
    depth: rayOpts.depth ?? 34,
    sharpness: rayOpts.sharpness ?? 5,
    escapeRadius: rayOpts.escapeRadius ?? 1024,
    recordPath: true,
    ...rayOpts,
  };
  const loRay = traceExternalRay(cell.lo, opts);
  const hiRay = traceExternalRay(cell.hi, opts);
  const seedRay = traceExternalRay(cell.seedTip, opts);
  return {
    cell,
    loRay,
    hiRay,
    seedRay,
    angles: [wordToAngle(cell.lo), wordToAngle(cell.seedTip), wordToAngle(cell.hi)],
  };
}

export type LandedWake = {
  readonly alphabet: Alphabet;
  readonly period: number;
  readonly root: Complex;
  readonly center: Complex;
  readonly loRay: RayTraceResult;
  readonly hiRay: RayTraceResult;
  /** Estimated visual radius `|root - center|` of the hyperbolic component. */
  readonly radius: number;
};

/**
 * Land a validated `Alphabet` (Lavaurs root pair) onto the Mandelbrot plane:
 * traces both boundary rays of the wake, finds the root bond point, and solves the center `c_0`.
 */
export function landAlphabetWake(
  alphabet: Alphabet,
  rayOpts: RayTraceOptions = {},
): LandedWake {
  const n = alphabet.B0.length;
  const den = (1n << BigInt(n)) - 1n;
  const wLo: Word = fromRational(BigInt("0b" + alphabet.B0), den);
  const wHi: Word = fromRational(BigInt("0b" + alphabet.B1), den);
  const opts: RayTraceOptions = {
    depth: rayOpts.depth ?? 36,
    sharpness: rayOpts.sharpness ?? 5,
    escapeRadius: rayOpts.escapeRadius ?? 1024,
    recordPath: true,
    ...rayOpts,
  };
  const loRay = traceExternalRay(wLo, opts);
  const hiRay = traceExternalRay(wHi, opts);
  const guess: Complex = {
    re: 0.5 * (loRay.endpoint.re + hiRay.endpoint.re),
    im: 0.5 * (loRay.endpoint.im + hiRay.endpoint.im),
  };
  const rootRes = solveComponentRoot(n, guess);
  const root = rootRes.converged ? rootRes.c : guess;
  const guesses = buildCenterGuesses(root, [loRay, hiRay], n);
  let center = root;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const g of guesses) {
    const res = solveCenter(n, g);
    if (res.converged) {
      const d = cDist(res.c, root);
      if (d < bestDist) {
        bestDist = d;
        center = res.c;
      }
    }
  }
  return {
    alphabet,
    period: n,
    root,
    center,
    loRay,
    hiRay,
    radius: cAbs({ re: root.re - center.re, im: root.im - center.im }),
  };
}
