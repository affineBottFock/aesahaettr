import { describe, expect, it } from "vitest";
import {
  FrameStack,
  bigFixedToDecimal,
  bigFixedToFloat,
  boettcherAngle,
  cDist,
  complexToRiemannSphere,
  computeReferenceOrbit,
  decimalToBigFixed,
  floatToBigFixed,
  greenPotential,
  hyperbolicScaleAltitude,
  landAddress,
  mandelbrotEscape,
  perturbationEscape,
  renderPerturbationTile,
  riemannSphereToComplex,
  traceExternalRay,
} from "../../numerics/index.ts";
import { fromRational } from "../../core/word/index.ts";
import { PERIOD2_ALPHABET, alphabetFromPeriod } from "../../core/tuning/index.ts";
import { tunedLeafFromBytes } from "../../core/address/index.ts";

describe("M6 Phase 6B: Green's function potential G_M(c) & Riemann #camSphere (F3)", () => {
  it("G_M(c) is 0 inside M and decreases monotonically to 0+ along traced external rays", () => {
    // Main cardioid and period-2 bulb have G_M = 0
    expect(greenPotential({ re: 0, im: 0 }).inSet).toBe(true);
    expect(greenPotential({ re: 0, im: 0 }).potential).toBe(0);
    expect(greenPotential({ re: -1, im: 0 }).inSet).toBe(true);
    expect(greenPotential({ re: -1, im: 0 }).potential).toBe(0);

    // Along ray θ = 1/4 descending onto M, G_M(c) must be positive and strictly decreasing!
    const ray = traceExternalRay(fromRational(1n, 4n), {
      depth: 22,
      sharpness: 4,
      escapeRadius: 256,
      recordPath: true,
    });
    const samples = [
      ray.path[2]!,
      ray.path[Math.floor(ray.path.length * 0.4)]!,
      ray.path[Math.floor(ray.path.length * 0.75)]!,
      ray.path[ray.path.length - 1]!,
    ].map((pt) => greenPotential(pt, 512));

    for (const s of samples) {
      expect(s.inSet).toBe(false);
      expect(s.potential).toBeGreaterThan(0);
    }
    expect(samples[0]!.potential).toBeGreaterThan(samples[1]!.potential);
    expect(samples[1]!.potential).toBeGreaterThan(samples[2]!.potential);
    expect(samples[2]!.potential).toBeGreaterThan(samples[3]!.potential);
    // Near landing, potential is tiny
    expect(samples[3]!.potential).toBeLessThan(1e-3);
  });

  it("stereographic projection C <-> S^2 round-trips accurately and lifts points radially", () => {
    const pts = [
      { re: 0, im: 0 },
      { re: -1.754877666, im: 0 },
      { re: -0.122561, im: 0.744861 },
      { re: 0.25, im: -0.5 },
    ];
    for (const pt of pts) {
      const s = complexToRiemannSphere(pt);
      // Unit sphere
      expect(Math.hypot(s.x, s.y, s.z)).toBeCloseTo(1, 10);
      const back = riemannSphereToComplex(s);
      expect(back).not.toBeNull();
      expect(cDist(back!, pt)).toBeLessThan(1e-12);

      // Lifted point has radius 1 + lift and still projects back to the same c
      const lifted = complexToRiemannSphere(pt, { altitudeLift: 0.25 });
      expect(Math.hypot(lifted.x, lifted.y, lifted.z)).toBeCloseTo(1.25, 10);
      expect(cDist(riemannSphereToComplex(lifted)!, pt)).toBeLessThan(1e-12);
    }
    expect(hyperbolicScaleAltitude(0.25)).toBe(0);
    expect(hyperbolicScaleAltitude(0.025)).toBeGreaterThan(2);
  });

  it("boettcherAngle recovers external ray angles for exterior points", () => {
    // Far exterior point on ray θ = 1/4 sits near +i*R -> angle ≈ 0.25
    const aQuarter = boettcherAngle({ re: 0, im: 10 });
    expect(aQuarter).not.toBeNull();
    expect(Math.abs(aQuarter! - 0.25)).toBeLessThan(0.02);

    // Far negative real axis sits on ray θ = 1/2 -> angle ≈ 0.5
    const aHalf = boettcherAngle({ re: -10, im: 1e-6 });
    expect(aHalf).not.toBeNull();
    expect(Math.abs(aHalf! - 0.5)).toBeLessThan(0.02);

    // Interior point returns null
    expect(boettcherAngle({ re: 0, im: 0 })).toBeNull();
  });
});

describe("M6 Phase 6B: Douady-Hubbard Soft-Rebase FrameStack (F4)", () => {
  it("pushes P3 Airplane and P2 x P3 frames and matches global landing coordinates", () => {
    const airplane = alphabetFromPeriod(3, 1); // ("011", "100") — real-axis period-3 minibrot
    const stack = new FrameStack([airplane]);
    expect(stack.depth).toBe(1);
    expect(stack.active!.period).toBe(3);
    // Period-3 airplane center is c_0 ≈ -1.7548776662
    expect(Math.abs(stack.active!.center.re - -1.754877666)).toBeLessThan(1e-4);
    expect(Math.abs(stack.active!.center.im)).toBeLessThan(1e-4);

    // Round-trip local <-> global coordinates
    const zLocal = { re: -0.5, im: 0.25 };
    const g = stack.localToGlobal(zLocal);
    const back = stack.globalToLocal(g);
    expect(cDist(back, zLocal)).toBeLessThan(1e-12);

    // Soft-rebased placement of a tuned leaf inside P3 Airplane matches direct global landing
    const leaf = tunedLeafFromBytes(Uint8Array.of(0x41), [airplane]);
    const rebased = stack.landInActiveFrame(leaf, { refine: true });
    const direct = landAddress(leaf);
    // Both land inside the P3 Airplane neighborhood (radius ~0.04)
    expect(cDist(rebased.c, direct.c)).toBeLessThan(0.05);

    // Nested P2 x P3 frame
    const p3Rabbit = alphabetFromPeriod(3, 0);
    const nested = new FrameStack([PERIOD2_ALPHABET, p3Rabbit]);
    expect(nested.depth).toBe(2);
    expect(nested.active!.period).toBe(6);
    expect(nested.active!.scale).toBeGreaterThan(0);
    expect(nested.active!.scale).toBeLessThan(0.1);
  });
});

describe("M6 Phase 6B: Arbitrary-precision bigint perturbation kernel (F4)", () => {
  it("bigFixed conversions preserve precision far beyond IEEE-754 f64", () => {
    const fracBits = 128;
    const dec = "-1.754877666246692760049508";
    const bf = decimalToBigFixed(dec, fracBits);
    const back = bigFixedToDecimal(bf, fracBits, 24);
    expect(back.slice(0, 24)).toBe(dec.slice(0, 24));
    expect(Math.abs(bigFixedToFloat(bf, fracBits) - -1.7548776662466928)).toBeLessThan(1e-15);
  });

  it("perturbationEscape matches direct mandelbrotEscape at f64 scales", () => {
    const fracBits = 96;
    // Reference point inside P3 Airplane center c_0 = -1.7548776662466927
    const cRefRe = -1.7548776662466927;
    const cRefIm = 0;
    const ref = computeReferenceOrbit(
      {
        re: floatToBigFixed(cRefRe, fracBits),
        im: floatToBigFixed(cRefIm, fracBits),
        fracBits,
      },
      256,
    );
    expect(ref.escaped).toBe(false);

    // Test a grid of offsets around the airplane minibrot
    const offsets: Array<[number, number]> = [
      [0, 0],
      [0.01, 0],
      [0.03, 0.015],
      [-0.02, 0.02],
      [0.05, -0.03],
    ];
    for (const [dRe, dIm] of offsets) {
      const direct = mandelbrotEscape({ re: cRefRe + dRe, im: cRefIm + dIm }, 256, 256);
      const pert = perturbationEscape(ref, dRe, dIm, 256, 256);
      expect(pert.escaped).toBe(direct.escaped);
      if (direct.escaped) {
        expect(Math.abs(pert.iter - direct.iter)).toBeLessThanOrEqual(1);
        expect(Math.abs(pert.smooth - direct.smooth)).toBeLessThan(0.1);
      }
    }
  });

  it("resolves crisp interior + exterior structure at 1e-18 deep zoom (beyond f64 ~1e-15 wall!)", () => {
    // At the hyperbolic Misiurewicz tip c = -2 (exact boundary tip of the antenna, multiplier |ρ| = 4!),
    // escape time scales ONLY logarithmically: ~ log_4(1 / δ) ≈ 30 iterations at δ = 1e-18!
    // Meanwhile plain f64 satisfies (-2 + 1e-18 === -2) identically (100% collapsed flat block).
    // Perturbation with 128-bit fixed-point reference resolves both the interior filament (c > -2,
    // stays bounded along the real axis!) and the escaping exterior (c < -2 or Im != 0)!
    const fracBits = 128;
    const cRef = {
      re: decimalToBigFixed("-2", fracBits),
      im: 0n,
      fracBits,
    };

    // Confirm f64 itself has completely collapsed at 1e-18 around -2!
    expect(-2 + 1e-18 === -2).toBe(true);

    const tile = renderPerturbationTile({
      cRef,
      halfW: 1e-18,
      width: 17,
      height: 17,
      maxIter: 256,
    });

    // Center row (Im = 0) right half (dcRe > 0 -> c ∈ (-2, -2 + 1e-18)) stays in M (smooth === -1),
    // while left half (dcRe < 0 -> c < -2) escapes cleanly in ~30-40 iterations!
    const midRow = 8 * 17;
    expect(tile.smooth[midRow + 0]!).toBeGreaterThan(0); // c = -2 - 1e-18 escapes
    expect(tile.smooth[midRow + 16]!).toBe(-1); // c = -2 + 1e-18 stays in M!

    let minVal = Number.POSITIVE_INFINITY;
    let maxVal = Number.NEGATIVE_INFINITY;
    let hasInterior = false;
    let hasExterior = false;
    for (let i = 0; i < tile.smooth.length; i++) {
      const v = tile.smooth[i]!;
      if (v < 0) hasInterior = true;
      else {
        hasExterior = true;
        if (v < minVal) minVal = v;
        if (v > maxVal) maxVal = v;
      }
    }
    expect(hasInterior).toBe(true);
    expect(hasExterior).toBe(true);
    expect(maxVal).toBeGreaterThan(minVal);
  });
});
