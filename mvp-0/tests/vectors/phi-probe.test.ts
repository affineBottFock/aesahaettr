import { describe, expect, it } from "vitest";
import {
  bitrevCellIndex as coreBitrevCellIndex,
  grooveCell,
  nthPrime,
} from "../../core/time/index.ts";
import {
  PHI_CANDIDATES,
  ZERO_DELTA,
  bigintSqrt,
  bitrevCellIndex,
  bitrevInvertAP,
  getCandidate,
  isPrimeBigInt,
  normalizeDelta,
  primeOrdinalLookup,
  weylCellIndex,
} from "../../scripts/phi-candidates.mjs";
import {
  buildBranchPresets,
  buildMacroCell,
  buildWakeCatalog,
  resolveExactMicro,
  resolvePerceptualMicro,
} from "../../scripts/lightcone.mjs";

describe("Milestone 3 probe candidates & lightcone invariants", () => {
  it("bigintSqrt is exact on small and large inputs", () => {
    for (const v of [0n, 1n, 2n, 3n, 4n, 15n, 16n, 17n, 1000000n, (1n << 120n) + 12345n]) {
      const s = bigintSqrt(v);
      expect(s * s <= v).toBe(true);
      expect((s + 1n) * (s + 1n) > v).toBe(true);
    }
  });

  it("bitrev-dyadic candidate matches promoted core/time v2 grooveCell bit-for-bit", () => {
    const bitrev = getCandidate("bitrev-dyadic");
    for (const n of [1n, 2n, 10n, 42n, 100n]) {
      const p = nthPrime(n);
      for (const L of [2, 4, 6, 8]) {
        const expected = grooveCell(p, L).cellIndex;
        expect(bitrev.cellIndex(n, p, L, ZERO_DELTA)).toBe(expected);
        expect(coreBitrevCellIndex(p, L)).toBe(expected);
      }
    }
  });

  it("weyl-phi matches high-precision golden-ratio fractional part", () => {
    // φ^-1 = 0.6180339887498948482045868343656...
    const invPhi = (Math.sqrt(5) - 1) / 2;
    for (const n of [1n, 2n, 5n, 25n, 100n, 500n]) {
      const p = nthPrime(n);
      const exactFrac = (invPhi * Number(p)) % 1;
      const expectedL6 = BigInt(Math.floor(exactFrac * 64));
      expect(weylCellIndex(p, 6, ZERO_DELTA)).toBe(expectedL6);
    }
  });

  it("bitrev-dyadic AP-stepped inversion always returns a prime landing in the exact target prefix", () => {
    const deltas = [ZERO_DELTA, normalizeDelta(5n, 4), normalizeDelta(13n, 6)];
    for (const d of deltas) {
      for (const L of [4, 6, 8]) {
        const numBins = 1 << L;
        for (let k = 0; k < 8; k++) {
          const targetIdx = BigInt(Math.floor((k * numBins) / 8));
          const res = bitrevInvertAP(targetIdx, L, 100n, 2000, d);
          expect(res).not.toBeNull();
          expect(isPrimeBigInt(res!.prime)).toBe(true);
          expect(res!.prime >= nthPrime(100n)).toBe(true);
          expect(bitrevCellIndex(res!.prime, L, d)).toBe(targetIdx);
        }
      }
    }
    const p1000 = nthPrime(1000n);
    expect(primeOrdinalLookup(p1000, 1n)).toBe(1000n);
  });

  it("macro/micro lightcone resolves both exact and perceptual layers on root and tuned branches", () => {
    const wakes = buildWakeCatalog(6);
    const branches = buildBranchPresets();
    const bitrev = getCandidate("bitrev-dyadic");

    for (const br of branches) {
      const cell = buildMacroCell(bitrev, 42n, 4, br.bases, ZERO_DELTA);
      expect(cell.loFloat).toBeLessThan(cell.hiFloat);
      expect(cell.midFloat).toBeGreaterThan(cell.loFloat);
      expect(cell.midFloat).toBeLessThan(cell.hiFloat);

      const perc = resolvePerceptualMicro(cell, wakes, 10);
      expect(perc.midpointKneading.length).toBe(10);
      expect(perc.midpointInternalPeriods[0]).toBe(1);

      const exact = resolveExactMicro(cell, 8);
      expect(exact.totalMatchingBytes).toBe(16); // 256 / 2^4 = 16 matching 1-byte tips
      expect(exact.examples.length).toBe(8);
      for (const ex of exact.examples) {
        expect(ex.angleFloat).toBeGreaterThanOrEqual(cell.loFloat - 1e-12);
        expect(ex.angleFloat).toBeLessThanOrEqual(cell.hiFloat + 1e-12);
      }
    }
  });

  it("all 4 candidates evaluate cleanly across n = 1..50 at δ = 0", () => {
    expect(PHI_CANDIDATES.length).toBe(4);
    for (const c of PHI_CANDIDATES) {
      for (let n = 1n; n <= 50n; n++) {
        const p = nthPrime(n);
        const idx = c.cellIndex(n, p, 4, ZERO_DELTA);
        expect(idx >= 0n && idx < 16n).toBe(true);
      }
    }
  });
});
