import { describe, expect, it } from "vitest";
import {
  ROOT_TIMELINE,
  coarsenTimeline,
  combineWithDyadicGroove,
  createTimelineBall,
  findAllErasNear,
  findEraNear,
  inTimelineBall,
  intersectTimelines,
  isSubTimeline,
  pruferResonanceDepth,
  refineTimeline,
  timelineBallsEqual,
} from "../../core/time/index.ts";
import { modelLeafFromByte } from "../../core/address/index.ts";
import {
  boundaryS2ToComplex,
  complexToBoundaryS2,
  complexToPoincareBall,
  hopfLiftToS3,
  hopfProjectS3ToS2,
  hyperbolicBoostB3,
  hyperbolicDistanceB3,
  mobiusAddB3,
  poincareGeodesicArc,
  quatConjugate,
  quatFromAxisAngle,
  quatMultiply,
  quatRotateVec3,
  sampleHopfFiberR3,
  stereographicS3ToR3,
  temporalPhaseForPrime,
  vec3Norm,
} from "../../numerics/index.ts";

describe("M7 Phase 7A: Prüfer Temporal Topology (Ẑ_odd)", () => {
  it("enforces odd-modulus & coprime unit invariants, hierarchy nesting, and coarsening", () => {
    const alice = createTimelineBall(3n, 1n);
    const forkB = createTimelineBall(3n, 2n);
    expect(isSubTimeline(alice, ROOT_TIMELINE)).toBe(true);
    expect(isSubTimeline(alice, forkB)).toBe(false);

    // Refine Alice by factor 3 -> U(1, 9), U(4, 9), U(7, 9)
    const c0 = refineTimeline(alice, 3n, { branchIndex: 0 });
    const c1 = refineTimeline(alice, 3n, { branchIndex: 1 });
    const c2 = refineTimeline(alice, 3n, { branchIndex: 2 });
    expect(c0).toEqual({ modulus: 9n, residue: 1n });
    expect(c1).toEqual({ modulus: 9n, residue: 4n });
    expect(c2).toEqual({ modulus: 9n, residue: 7n });

    for (const child of [c0, c1, c2]) {
      expect(isSubTimeline(child, alice)).toBe(true);
      expect(isSubTimeline(child, forkB)).toBe(false);
      expect(timelineBallsEqual(coarsenTimeline(child, 3n), alice)).toBe(true);
    }

    // Disjoint same-prime forks return null intersection
    expect(intersectTimelines(alice, forkB)).toBeNull();
    expect(intersectTimelines(c0, c1)).toBeNull();
  });

  it("computes exact CRT intersections for coprime & partially-shared odd moduli, and couples orthogonally with Φ_L", () => {
    const alice = createTimelineBall(3n, 1n);
    const bob = createTimelineBall(5n, 2n);
    const meeting = intersectTimelines(alice, bob);
    expect(meeting).toEqual({ modulus: 15n, residue: 7n });

    // Partially shared modulus: U(1, 15) ∩ U(16, 21) -> gcd=3, 1 ≡ 16 (mod 3), lcm=105
    const a = createTimelineBall(15n, 1n);
    const b = createTimelineBall(21n, 16n);
    const ab = intersectTimelines(a, b)!;
    expect(ab.modulus).toBe(105n);
    expect(ab.residue % 15n).toBe(1n);
    expect(ab.residue % 21n).toBe(16n);

    // Incompatible shared factor -> null
    const badB = createTimelineBall(21n, 2n);
    expect(intersectTimelines(a, badB)).toBeNull();

    // Orthogonal CRT coupling with Z_2 spatial groove (mod 2^{L+1})
    const leaf = modelLeafFromByte(0x41);
    const hits = findAllErasNear(leaf, 10000n, 4, { timeline: meeting!, cellBits: 6 });
    expect(hits.length).toBe(4);
    for (const h of hits) {
      expect(inTimelineBall(h.cell.p, alice)).toBe(true);
      expect(inTimelineBall(h.cell.p, bob)).toBe(true);
      expect(inTimelineBall(h.cell.p, meeting!)).toBe(true);
      expect(h.step).toBe(15n * (1n << 7n));
    }

    // Direct combineWithDyadicGroove verification
    const comb = combineWithDyadicGroove(meeting!, 19n, 5);
    expect(comb.modulus).toBe(15n * 64n);
    expect(comb.residue % 15n).toBe(7n);
    expect(comb.residue % 64n).toBe(19n);

    // Prüfer factorial resonance depth
    expect(pruferResonanceDepth(13n, 13n + 120n)).toBeGreaterThanOrEqual(5); // 5! = 120
    expect(pruferResonanceDepth(13n, 15n)).toBe(2); // 2! = 2 divides 2, 3! = 6 does not

    // Genesis tick p=2 lies in U(2, 5) but NOT in U(1, 3)
    expect(inTimelineBall(2n, bob)).toBe(true);
    expect(inTimelineBall(2n, alice)).toBe(false);
    const zeroLeaf = modelLeafFromByte(0x00);
    const genBob = findEraNear(zeroLeaf, 2n, { timeline: bob, cellBits: 4 })!;
    expect(genBob.cell.p).toBe(2n);
    const genAlice = findEraNear(zeroLeaf, 2n, { timeline: alice, cellBits: 4 })!;
    expect(genAlice.cell.p).toBeGreaterThan(2n);
    expect(genAlice.cell.p % 3n).toBe(1n);
  });
});

describe("M7 Phase 7B & 7D: Poincaré Bulk Ball (H³ / B³), PSL(2, C) Hyperbolic Boosts, Quaternions & Hopf S³", () => {
  it("maps C <-> ∂B³ = S² with exact N/S chiral conjugate symmetry and places interior states strictly inside |p| < 1", () => {
    const c = { re: -0.123, im: 0.745 };
    const cConj = { re: -0.123, im: -0.745 };
    const s = complexToBoundaryS2(c);
    const sConj = complexToBoundaryS2(cConj);

    expect(vec3Norm(s)).toBeCloseTo(1, 10);
    expect(s.z).toBeGreaterThan(0);
    expect(sConj.z).toBeCloseTo(-s.z, 10);
    expect(sConj.x).toBeCloseTo(s.x, 10);
    expect(sConj.y).toBeCloseTo(s.y, 10);

    const back = boundaryS2ToComplex(s)!;
    expect(back.re).toBeCloseTo(c.re, 10);
    expect(back.im).toBeCloseTo(c.im, 10);

    // Deeper renormalization altitude strictly increases Bulk Ball radius r ∈ (0, 1) without ever hitting 1
    const rShallow = vec3Norm(complexToPoincareBall(c, { altitude: 0 }));
    const rDeep = vec3Norm(complexToPoincareBall(c, { altitude: 10 }));
    const rCosmic = vec3Norm(complexToPoincareBall(c, { altitude: 500 }));
    expect(rShallow).toBeGreaterThan(0);
    expect(rDeep).toBeGreaterThan(rShallow);
    expect(rCosmic).toBeGreaterThan(rDeep);
    expect(rCosmic).toBeLessThan(1.0);
  });

  it("hyperbolicBoostB3 is an exact PSL(2, C) isometry preserving B³, origin mapping, and hyperbolic distances", () => {
    const anchor = { x: 0.35, y: -0.22, z: 0.41 };
    const u = { x: -0.4, y: 0.5, z: 0.2 };
    const v = { x: 0.1, y: 0.6, z: -0.35 };

    // Anchor maps to exact origin (0, 0, 0)
    const boostedAnchor = hyperbolicBoostB3(anchor, anchor);
    expect(vec3Norm(boostedAnchor)).toBeLessThan(1e-12);

    // Inverse boost recovers original point
    const uBoosted = hyperbolicBoostB3(u, anchor);
    const vBoosted = hyperbolicBoostB3(v, anchor);
    expect(vec3Norm(uBoosted)).toBeLessThan(1);
    expect(vec3Norm(vBoosted)).toBeLessThan(1);

    const uRecovered = mobiusAddB3(anchor, uBoosted);
    expect(uRecovered.x).toBeCloseTo(u.x, 10);
    expect(uRecovered.y).toBeCloseTo(u.y, 10);
    expect(uRecovered.z).toBeCloseTo(u.z, 10);

    // Exact hyperbolic distance invariance!
    const dBefore = hyperbolicDistanceB3(u, v);
    const dAfter = hyperbolicDistanceB3(uBoosted, vBoosted);
    expect(dAfter).toBeCloseTo(dBefore, 10);

    // Geodesic arc connects u -> v inside B³
    const arc = poincareGeodesicArc(u, v, 16);
    expect(arc.length).toBe(17);
    expect(arc[0]!.x).toBeCloseTo(u.x, 8);
    expect(arc[16]!.x).toBeCloseTo(v.x, 8);
    for (const pt of arc) {
      expect(vec3Norm(pt)).toBeLessThan(1);
    }
  });

  it("quaternions rotate vectors without norm drift and Hopf S³ -> S² lift satisfies exact π(lift(p, ψ)) = p", () => {
    const q1 = quatFromAxisAngle({ x: 0, y: 1, z: 0 }, Math.PI / 3);
    const q2 = quatFromAxisAngle({ x: 1, y: 0, z: 0 }, Math.PI / 5);
    const q = quatMultiply(q1, q2);
    const v = { x: 0.3, y: -0.7, z: 0.5 };
    const rot = quatRotateVec3(q, v);
    expect(vec3Norm(rot)).toBeCloseTo(vec3Norm(v), 12);
    const back = quatRotateVec3(quatConjugate(q), rot);
    expect(back.x).toBeCloseTo(v.x, 12);
    expect(back.y).toBeCloseTo(v.y, 12);
    expect(back.z).toBeCloseTo(v.z, 12);

    // Exact Hopf fibration identity π(hopfLiftToS3(p, ψ)) === p for all phases ψ!
    const basePts = [
      { x: 1, y: 0, z: 0 },
      { x: 0, y: 1, z: 0 },
      { x: 0, y: 0, z: 1 },
      { x: 0, y: 0, z: -1 },
      complexToBoundaryS2({ re: -0.123, im: 0.745 }),
    ];
    for (const base of basePts) {
      for (const phase of [0, 0.7, 2.1, 4.9]) {
        const s3 = hopfLiftToS3(base, phase);
        const s3Norm = Math.hypot(s3.x, s3.y, s3.z, s3.w);
        expect(s3Norm).toBeCloseTo(1, 10);

        const projected = hopfProjectS3ToS2(s3);
        expect(projected.x).toBeCloseTo(base.x, 10);
        expect(projected.y).toBeCloseTo(base.y, 10);
        expect(projected.z).toBeCloseTo(base.z, 10);

        const r3 = stereographicS3ToR3(s3);
        expect(Number.isFinite(r3.x) && Number.isFinite(r3.y) && Number.isFinite(r3.z)).toBe(true);
      }
    }

    const psi = temporalPhaseForPrime(1009n, 15n);
    expect(psi).toBeGreaterThanOrEqual(0);
    expect(psi).toBeLessThan(Math.PI * 2);
    expect(sampleHopfFiberR3(basePts[4]!, 24).length).toBe(25);
  });
});
