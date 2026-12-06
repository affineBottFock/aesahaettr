import { describe, expect, it } from "vitest";
import {
  cAbs,
  cDist,
  cSub,
  computeMisiurewiczMultiplier,
  iterateCritical,
  landAddress,
  landAlphabetWake,
  landGrooveCell,
  solveCenter,
  solveComponentRoot,
  solveMisiurewicz,
  traceExternalRay,
} from "../../numerics/index.ts";
import {
  centerFromLavaurs,
  modelLeafFromByte,
  modelLeafFromBytes,
  tunedLeafFromBytes,
} from "../../core/address/index.ts";
import { PERIOD2_ALPHABET, alphabetFromPeriod } from "../../core/tuning/index.ts";
import { findEraNear, grooveCell } from "../../core/time/index.ts";
import { fromRational } from "../../core/word/index.ts";

describe("M5 numerics: external ray tracing (θ -> c ∈ ℂ)", () => {
  it("lands classic dyadic and periodic external rays at their exact Mandelbrot coordinates", () => {
    // θ = 0 -> main cardioid cusp c = +0.25 (parabolic cusp approaches at O(1/k^2))
    const r0 = traceExternalRay({ num: 0n, den: 1n }, { depth: 36 });
    expect(r0.converged).toBe(true);
    expect(cDist(r0.endpoint, { re: 0.25, im: 0 })).toBeLessThan(1e-2);

    // θ = 1/2 -> real tip c = -2
    const rHalf = traceExternalRay({ num: 1n, den: 2n }, { depth: 36 });
    expect(rHalf.converged).toBe(true);
    expect(cDist(rHalf.endpoint, { re: -2, im: 0 })).toBeLessThan(1e-5);

    // θ = 1/3 and 2/3 -> period-2 parabolic root bond c = -0.75 (conjugate pair approaching vertically at O(1/k))
    const r13 = traceExternalRay({ num: 1n, den: 3n }, { depth: 60 });
    const r23 = traceExternalRay({ num: 2n, den: 3n }, { depth: 60 });
    expect(r13.endpoint.re).toBeCloseTo(-0.75, 2);
    expect(r23.endpoint.re).toBeCloseTo(-0.75, 2);
    expect(r13.endpoint.im).toBeGreaterThan(0);
    expect(r23.endpoint.im).toBeLessThan(0);
    // Midpoint of the conjugate pair is within 2e-3 of exact root -0.75
    const mid13 = {
      re: 0.5 * (r13.endpoint.re + r23.endpoint.re),
      im: 0.5 * (r13.endpoint.im + r23.endpoint.im),
    };
    expect(cDist(mid13, { re: -0.75, im: 0 })).toBeLessThan(2e-3);

    // θ = 1/6 -> Misiurewicz point c = i
    const r16 = traceExternalRay({ num: 1n, den: 6n }, { depth: 40 });
    expect(r16.converged).toBe(true);
    expect(cDist(r16.endpoint, { re: 0, im: 1 })).toBeLessThan(1e-4);

    // θ = 1/4 -> Misiurewicz tip c ≈ -0.22815549 + 1.11514251i
    const r14 = traceExternalRay({ num: 1n, den: 4n }, { depth: 40 });
    expect(cDist(r14.endpoint, { re: -0.22815549, im: 1.11514251 })).toBeLessThan(1e-4);
  });
});

describe("M5 numerics: Newton solvers & soft ball certification", () => {
  it("solves & certifies exact hyperbolic centers (period 1, 2, 3-rabbit, 3-airplane)", () => {
    // Period 2 bulb: c = -1
    const c2 = solveCenter(2, { re: -0.9, im: 0.05 });
    expect(c2.converged).toBe(true);
    expect(cDist(c2.c, { re: -1, im: 0 })).toBeLessThan(1e-12);
    expect(c2.certifiedRadius).not.toBeNull();
    expect(c2.certifiedRadius!).toBeLessThan(1e-10);

    // Period 3 rabbit: c ≈ -0.1225611668766536 + 0.7448617666197442i
    const c3r = solveCenter(3, { re: -0.12, im: 0.75 });
    expect(c3r.converged).toBe(true);
    expect(cDist(c3r.c, { re: -0.1225611668766536, im: 0.7448617666197442 })).toBeLessThan(1e-12);
    expect(c3r.certifiedRadius).not.toBeNull();

    // Period 3 airplane (real minibrot): c ≈ -1.7548776662466927
    const c3a = solveCenter(3, { re: -1.75, im: 0 });
    expect(c3a.converged).toBe(true);
    expect(cDist(c3a.c, { re: -1.7548776662466927, im: 0 })).toBeLessThan(1e-12);
    expect(c3a.certifiedRadius).not.toBeNull();

    // Period-2 root bond: c = -0.75
    const r2 = solveComponentRoot(2, { re: -0.74, im: 0.02 });
    expect(r2.converged).toBe(true);
    expect(cDist(r2.c, { re: -0.75, im: 0 })).toBeLessThan(1e-10);
  });

  it("solves & certifies exact Misiurewicz points and repelling multipliers ρ", () => {
    // M(2, 1): tip c = -2, multiplier ρ = 1 + √(1 - 4(-2)) = 4
    const tip = solveMisiurewicz(2, 1, { re: -1.99, im: 0.01 });
    expect(tip.converged).toBe(true);
    expect(cDist(tip.c, { re: -2, im: 0 })).toBeLessThan(1e-12);
    expect(tip.certifiedRadius).not.toBeNull();
    expect(cDist(tip.multiplier, { re: 4, im: 0 })).toBeLessThan(1e-11);
    expect(tip.scaleFactor).toBeCloseTo(4, 10);

    // M(2, 2): dendrite c = i, cycle {-1+i, -i}, multiplier ρ = 2(-1+i)*2(-i) = 4(1+i) -> |ρ| = 4√2
    const dendrite = solveMisiurewicz(2, 2, { re: 0.02, im: 0.99 });
    expect(dendrite.converged).toBe(true);
    expect(cDist(dendrite.c, { re: 0, im: 1 })).toBeLessThan(1e-12);
    expect(dendrite.certifiedRadius).not.toBeNull();
    const rhoI = computeMisiurewiczMultiplier({ re: 0, im: 1 }, 2, 2);
    expect(cDist(rhoI, { re: 4, im: 4 })).toBeLessThan(1e-10);

    // M(3, 1): 1/4 tip c ≈ -0.2281554936539618 + 1.1151425080399373i
    const qTip = solveMisiurewicz(3, 1, { re: -0.23, im: 1.11 });
    expect(qTip.converged).toBe(true);
    expect(cDist(qTip.c, { re: -0.2281554936539618, im: 1.1151425080399373 })).toBeLessThan(1e-12);
    expect(qTip.certifiedRadius).not.toBeNull();
    expect(qTip.scaleFactor).toBeGreaterThan(2);
  });
});

describe("M5 numerics: end-to-end landing of core/ Addresses, Wakes, and GrooveCells", () => {
  it("lands core centers (period 2 bulb, period 3 rabbit, period 3 airplane) accurately", () => {
    const p2 = landAddress(centerFromLavaurs(2, 0));
    expect(p2.refined).toBe(true);
    expect(cDist(p2.c, { re: -1, im: 0 })).toBeLessThan(1e-11);
    expect(cDist(p2.root!, { re: -0.75, im: 0 })).toBeLessThan(1e-8);
    expect(p2.certifiedRadius).not.toBeNull();

    // Period-3 pairs: (1/7,2/7) = upper rabbit, (3/7,4/7) = real airplane, (5/7,6/7) = lower rabbit
    const rabbit = landAddress(centerFromLavaurs(3, 0));
    expect(rabbit.refined).toBe(true);
    expect(cDist(rabbit.c, { re: -0.1225611668766536, im: 0.7448617666197442 })).toBeLessThan(1e-10);

    const airplane = landAddress(centerFromLavaurs(3, 1));
    expect(airplane.refined).toBe(true);
    expect(cDist(airplane.c, { re: -1.7548776662466927, im: 0 })).toBeLessThan(1e-10);
  });

  it("lands model leaves ('A' = 131/512, empty = 1/2) and tuned leaves (empty at Period-2 = {5/12, 7/12})", () => {
    // Empty model leaf -> angle 1/2 -> c = -2
    const empty = landAddress(modelLeafFromBytes(new Uint8Array(0)));
    expect(empty.refined).toBe(true);
    expect(cDist(empty.c, { re: -2, im: 0 })).toBeLessThan(1e-11);

    // Model leaf 'A' (131/512, preperiod=9, period=1) -> M(10, 1) on ∂M
    const leafA = landAddress(modelLeafFromByte(0x41));
    expect(leafA.refined).toBe(true);
    expect(leafA.certifiedRadius).not.toBeNull();
    // Exact M(10, 1) fixed-point residual: f_c^{11}(0) = f_c^{10}(0) to machine precision
    const z10 = iterateCritical(leafA.c, 10).z;
    const z11 = iterateCritical(leafA.c, 11).z;
    expect(cAbs(cSub(z11, z10))).toBeLessThan(1e-11);
    // And ray endpoint matches refined Misiurewicz point closely
    expect(cDist(leafA.rays[0]!.endpoint, leafA.c)).toBeLessThan(5e-3);

    // Empty leaf tuned into Period-2 Basilica: co-landing twin rays {5/12, 7/12}
    // Both rays land on the SAME real Misiurewicz point c ≈ -1.5436890126920764!
    const tunedEmpty = landAddress(tunedLeafFromBytes(new Uint8Array(0), [PERIOD2_ALPHABET]));
    expect(tunedEmpty.rays.length).toBe(2);
    expect(tunedEmpty.refined).toBe(true);
    expect(cDist(tunedEmpty.c, { re: -1.5436890126920764, im: 0 })).toBeLessThan(1e-10);
    // Both twin external rays converge to the same landing point!
    expect(cDist(tunedEmpty.rays[0]!.endpoint, tunedEmpty.rays[1]!.endpoint)).toBeLessThan(1e-2);
    expect(cDist(tunedEmpty.rays[0]!.endpoint, tunedEmpty.c)).toBeLessThan(1e-2);
  });

  it("lands GrooveCells on #0Timeline and tuned #nTimeline + Alphabet wakes", () => {
    const place = modelLeafFromByte(0x41);
    const era = findEraNear(place, 1000n, { cellBits: 5 });
    expect(era).not.toBeNull();

    const wedge = landGrooveCell(era!.cell);
    expect(wedge.loRay.converged).toBe(true);
    expect(wedge.hiRay.converged).toBe(true);
    expect(wedge.seedRay.converged).toBe(true);
    expect(wedge.angles[0]).toBeLessThan(wedge.angles[1]);
    expect(wedge.angles[1]).toBeLessThan(wedge.angles[2]);

    // Tuned groove cell inside Period-2 Basilica
    const branchCell = grooveCell(era!.cell.p, 5, [PERIOD2_ALPHABET]);
    const branchWedge = landGrooveCell(branchCell);
    expect(branchWedge.loRay.converged).toBe(true);
    expect(branchWedge.hiRay.converged).toBe(true);
    // Both bounds must lie inside the Period-2 wake (1/3, 2/3)
    expect(branchWedge.angles[0]).toBeGreaterThan(1 / 3);
    expect(branchWedge.angles[2]).toBeLessThan(2 / 3);

    // Land Period-3 rabbit Alphabet wake
    const wake3 = landAlphabetWake(alphabetFromPeriod(3, 0));
    expect(cDist(wake3.center, { re: -0.1225611668766536, im: 0.7448617666197442 })).toBeLessThan(1e-9);
    expect(wake3.radius).toBeGreaterThan(0.05);
    expect(wake3.radius).toBeLessThan(0.3);

    // Unused import check helper
    expect(fromRational(1n, 2n).preperiod).toBe(1);
  });
});
