import { describe, expect, it } from "vitest";
import {
  DEFAULT_MAX_CELL_BITS,
  DEFAULT_MIN_CELL_BITS,
  MAX_CELL_BITS,
  MIN_CELL_BITS,
  MR12_EXACT_BOUND,
  PHI_VERSION,
  bigintBitLength,
  bigintSqrt,
  bitrevCellIndex,
  buildPureWakeCatalog,
  defaultCellBits,
  findAllErasNear,
  findEraNear,
  firstPrimes,
  grooveCell,
  inGroove,
  isPrimeBigInt,
  isWithinBVRegime,
  matchedPrefixDepth,
  nextPrime,
  nthPrime,
  prevPrime,
  resolveExactMicro,
  resolvePerceptualMicro,
  wordInGrooveCell,
} from "../../core/time/index.ts";
import {
  modelLeafFromByte,
  tunedLeafFromBytes,
} from "../../core/address/index.ts";
import {
  PERIOD2_ALPHABET,
  alphabetFromPeriod,
  tune,
} from "../../core/tuning/index.ts";
import { toRational, wordsEqual } from "../../core/word/index.ts";

describe("time v2: pure-bigint primality (12-base MR + strong Lucas / Baillie-PSW)", () => {
  it("matches small primes, composites, and helper prime table", () => {
    expect(firstPrimes(10)).toEqual([2n, 3n, 5n, 7n, 11n, 13n, 17n, 19n, 23n, 29n]);
    expect(nthPrime(1n)).toBe(2n);
    expect(nthPrime(100n)).toBe(541n);
    expect(nthPrime(1000n)).toBe(7919n);

    expect(isPrimeBigInt(-7n)).toBe(false);
    expect(isPrimeBigInt(0n)).toBe(false);
    expect(isPrimeBigInt(1n)).toBe(false);
    expect(isPrimeBigInt(2n)).toBe(true);
    expect(isPrimeBigInt(3n)).toBe(true);
    expect(isPrimeBigInt(4n)).toBe(false);
    expect(isPrimeBigInt(7919n)).toBe(true);
    expect(isPrimeBigInt(7921n)).toBe(false); // 89^2
  });

  it("rejects Carmichael numbers and strong pseudoprimes", () => {
    const carmichaels = [561n, 1105n, 1729n, 2465n, 2821n, 6601n, 8911n, 41041n];
    for (const c of carmichaels) {
      expect(isPrimeBigInt(c), `Carmichael ${c}`).toBe(false);
    }
    // Classic strong pseudoprime to bases {2, 3, 5, 7, 11}: 2152302898747 = 6763 * 10627 * 29947
    expect(isPrimeBigInt(2152302898747n)).toBe(false);
    // Smallest strong pseudoprime to first 11 prime bases: 3825123056546413051
    expect(isPrimeBigInt(3825123056546413051n)).toBe(false);
    // Perfect square above MR12_EXACT_BOUND (exercises strongLucasTest square guard)
    const bigPrime = nextPrime(10n ** 15n);
    expect(bigPrime * bigPrime > MR12_EXACT_BOUND).toBe(true);
    expect(isPrimeBigInt(bigPrime * bigPrime)).toBe(false);
  });

  it("validates 100+ bit primes and composites above 2^81 (Baillie-PSW path)", () => {
    // Known Mersenne primes M89 = 2^89 - 1, M107 = 2^107 - 1, M127 = 2^127 - 1
    const m89 = (1n << 89n) - 1n;
    const m107 = (1n << 107n) - 1n;
    const m127 = (1n << 127n) - 1n;
    expect(m89 > MR12_EXACT_BOUND).toBe(true);
    expect(isPrimeBigInt(m89)).toBe(true);
    expect(isPrimeBigInt(m107)).toBe(true);
    expect(isPrimeBigInt(m127)).toBe(true);

    // Known composite Mersenne numbers M67, M97, M101 and semiprime m89 * m107
    expect(isPrimeBigInt((1n << 97n) - 1n)).toBe(false);
    expect(isPrimeBigInt((1n << 101n) - 1n)).toBe(false);
    expect(isPrimeBigInt(m89 * m107)).toBe(false);

    // nextPrime / prevPrime at cosmic depth 10^30 (zero sieve!)
    const p1 = nextPrime(10n ** 30n);
    expect(p1 >= 10n ** 30n).toBe(true);
    expect(isPrimeBigInt(p1)).toBe(true);
    expect(prevPrime(p1)).toBe(p1);
    const p0 = prevPrime(p1 - 1n);
    expect(p0).not.toBeNull();
    expect(p0! < p1).toBe(true);
    expect(isPrimeBigInt(p0!)).toBe(true);
  });

  it("bigintBitLength and bigintSqrt are exact", () => {
    expect(bigintBitLength(0n)).toBe(0);
    expect(bigintBitLength(1n)).toBe(1);
    expect(bigintBitLength(2n)).toBe(2);
    expect(bigintBitLength(255n)).toBe(8);
    expect(bigintBitLength(256n)).toBe(9);
    for (const v of [0n, 1n, 2n, 3n, 4n, 99n, 100n, (1n << 140n) + 99991n]) {
      const s = bigintSqrt(v);
      expect(s * s <= v).toBe(true);
      expect((s + 1n) * (s + 1n) > v).toBe(true);
    }
  });
});

describe("time v2: Φ = bitrev-dyadic, BV defaultCellBits(p), and prefix nesting", () => {
  it("computes exact bitrevCellIndex vectors including Genesis tick p = 2", () => {
    expect(PHI_VERSION).toBe(2);
    // p = 2 (Genesis tick) -> 0 at every L
    expect(bitrevCellIndex(2n, 4)).toBe(0n);
    expect(bitrevCellIndex(2n, 12)).toBe(0n);

    // Odd primes: m = (p - 1)/2, reverse lowest 4 bits
    // p=3  -> m=1  (0001) -> rev4 = 1000 = 8
    // p=5  -> m=2  (0010) -> rev4 = 0100 = 4
    // p=7  -> m=3  (0011) -> rev4 = 1100 = 12
    // p=11 -> m=5  (0101) -> rev4 = 1010 = 10
    // p=13 -> m=6  (0110) -> rev4 = 0110 = 6
    // p=17 -> m=8  (1000) -> rev4 = 0001 = 1
    // p=19 -> m=9  (1001) -> rev4 = 1001 = 9
    expect(bitrevCellIndex(3n, 4)).toBe(8n);
    expect(bitrevCellIndex(5n, 4)).toBe(4n);
    expect(bitrevCellIndex(7n, 4)).toBe(12n);
    expect(bitrevCellIndex(11n, 4)).toBe(10n);
    expect(bitrevCellIndex(13n, 4)).toBe(6n);
    expect(bitrevCellIndex(17n, 4)).toBe(1n);
    expect(bitrevCellIndex(19n, 4)).toBe(9n);

    // Rejects composite ticks and out-of-range cellBits
    expect(() => bitrevCellIndex(9n, 4)).toThrow();
    expect(() => bitrevCellIndex(1n, 4)).toThrow();
    expect(() => bitrevCellIndex(17n, MIN_CELL_BITS - 1)).toThrow();
    expect(() => bitrevCellIndex(17n, MAX_CELL_BITS + 1)).toThrow();
  });

  it("defaultCellBits follows Bombieri-Vinogradov schedule clamp(bitLength(p) >> 2, 4, 12)", () => {
    expect(defaultCellBits(2n)).toBe(DEFAULT_MIN_CELL_BITS); // 4
    expect(defaultCellBits(65521n)).toBe(4); // 16-bit -> 4
    expect(defaultCellBits(nextPrime(1n << 24n))).toBe(6); // 25-bit -> 6
    expect(defaultCellBits(nextPrime(1n << 32n))).toBe(8); // 33-bit -> 8
    expect(defaultCellBits(nextPrime(1n << 48n))).toBe(DEFAULT_MAX_CELL_BITS); // 49-bit -> 12
    expect(defaultCellBits((1n << 127n) - 1n)).toBe(DEFAULT_MAX_CELL_BITS); // clamped at 12

    // At 32+ bits, defaultCellBits is strictly inside BV regime (2^{L+1} <= sqrt(p))
    const p32 = nextPrime(1n << 32n);
    expect(isWithinBVRegime(p32, defaultCellBits(p32))).toBe(true);
  });

  it("strictly nests cells across L1 < L2 and computes zero-wire matchedPrefixDepth", () => {
    const p = (1n << 127n) - 1n; // cosmic 127-bit prime
    const c4 = grooveCell(p, 4);
    const c8 = grooveCell(p, 8);
    const c12 = grooveCell(p, 12);
    expect(c8.modelPrefix.startsWith(c4.modelPrefix)).toBe(true);
    expect(c12.modelPrefix.startsWith(c8.modelPrefix)).toBe(true);
    expect(wordInGrooveCell(c4, c12.seedTip)).toBe(true);
    expect(wordInGrooveCell(c8, c12.seedTip)).toBe(true);
    expect(matchedPrefixDepth(p, c12.seedTip)).toBeGreaterThanOrEqual(12);
  });

  it("seedTip lies inside its grooveCell on both #0Timeline and tuned #nTimeline", () => {
    const p = 1000003n;
    const rootCell = grooveCell(p, 6);
    expect(wordInGrooveCell(rootCell, rootCell.seedTip)).toBe(true);
    expect(toRational(rootCell.seedTip).den).toBe(1n << 7n);

    const bases = [PERIOD2_ALPHABET, alphabetFromPeriod(3, 0)];
    const branchCell = grooveCell(p, 6, bases);
    expect(wordInGrooveCell(branchCell, branchCell.seedTip)).toBe(true);

    const manualTuned = tune(tune(rootCell.seedTip, bases[0]!), bases[1]!);
    expect(wordsEqual(branchCell.seedTip, manualTuned)).toBe(true);
  });
});

describe("time v2: O(ln p) AP-jump navigation & pure-integer macro/micro lightcone", () => {
  it("findEraNear works forward and backward on #0Timeline and tuned #nTimeline", () => {
    const addrRoot = modelLeafFromByte(0x41); // 'A' = .01000001 1(0)
    const hitRoot = findEraNear(addrRoot, 10000n, { cellBits: 8 });
    expect(hitRoot).not.toBeNull();
    expect(isPrimeBigInt(hitRoot!.cell.p)).toBe(true);
    expect(hitRoot!.cell.p >= 10000n).toBe(true);
    expect(inGroove(hitRoot!.cell, addrRoot)).toBe(true);

    // Same byte inside period-2 + period-3 rabbit branch hits the EXACT same prime tick p!
    const bases = [PERIOD2_ALPHABET, alphabetFromPeriod(3, 0)];
    const addrBranch = tunedLeafFromBytes(Uint8Array.of(0x41), bases);
    const hitBranch = findEraNear(addrBranch, 10000n, { cellBits: 8 });
    expect(hitBranch).not.toBeNull();
    expect(hitBranch!.cell.p).toBe(hitRoot!.cell.p);
    expect(inGroove(hitBranch!.cell, addrBranch)).toBe(true);

    // Backward search from pStart finds a smaller prime <= pStart landing in the same prefix
    const hitBack = findEraNear(addrBranch, hitBranch!.cell.p - 1n, {
      cellBits: 8,
      direction: "backward",
    });
    expect(hitBack).not.toBeNull();
    expect(hitBack!.cell.p < hitBranch!.cell.p).toBe(true);
    expect(inGroove(hitBack!.cell, addrBranch)).toBe(true);
  });

  it("AP-jump inverts at cosmic depth pStart = 10^30 in ~50 primality tests (zero sieve!)", () => {
    const target = tunedLeafFromBytes(Uint8Array.of(0xde, 0xad), [PERIOD2_ALPHABET]);
    const pStart = 10n ** 30n;
    const hit = findEraNear(target, pStart, { cellBits: 12 });
    expect(hit).not.toBeNull();
    expect(hit!.cell.p >= pStart).toBe(true);
    expect(isPrimeBigInt(hit!.cell.p)).toBe(true);
    expect(inGroove(hit!.cell, target)).toBe(true);
    expect(hit!.primalityTests).toBeLessThan(500);
    // Tighter search L = 12 automatically passes defaultCellBits(p) = 12
    expect(matchedPrefixDepth(hit!.cell.p, target.modelWord)).toBeGreaterThanOrEqual(12);

    // findAllErasNear returns 3 strictly increasing primes
    const three = findAllErasNear(target, pStart, 3, { cellBits: 12 });
    expect(three.length).toBe(3);
    expect(three[0]!.cell.p < three[1]!.cell.p).toBe(true);
    expect(three[1]!.cell.p < three[2]!.cell.p).toBe(true);
  });

  it("handles Genesis tick p = 2 when target prefix is all zeros", () => {
    const zeroPrefixLeaf = modelLeafFromByte(0x00); // .00000000 1(0)
    const hit = findEraNear(zeroPrefixLeaf, 2n, { cellBits: 4 });
    expect(hit).not.toBeNull();
    expect(hit!.cell.p).toBe(2n);
    expect(inGroove(hit!.cell, zeroPrefixLeaf)).toBe(true);
  });

  it("pure-integer resolvePerceptualMicro and resolveExactMicro work on root and nested branches", () => {
    const catalog = buildPureWakeCatalog(6);
    expect(catalog.length).toBeGreaterThan(20);

    const bases = [PERIOD2_ALPHABET];
    const target = tunedLeafFromBytes(Uint8Array.of(0x41), bases);
    const hit = findEraNear(target, 100000n, { cellBits: 8 });
    expect(hit).not.toBeNull();

    const exact = resolveExactMicro(hit!.cell, target);
    expect(exact.sameTimeline).toBe(true);
    expect(exact.contained).toBe(true);
    expect(exact.matchedDepth).toBeGreaterThanOrEqual(8);
    expect(exact.surplusBitsOverDefault).toBeGreaterThanOrEqual(8 - defaultCellBits(hit!.cell.p));
    expect(exact.modelBits).toBeLessThan(exact.flatBits);
    expect(exact.mateCount).toBe(2);

    const perc = resolvePerceptualMicro(hit!.cell, { catalog, kneadingLen: 10 });
    expect(perc.midpointKneading.length).toBe(10);
    expect(perc.midpointInternalPeriods[0]).toBe(1);
    // Inside Period-2 Basilica, the home wake must be at least period 2 (1/3..2/3)
    expect(perc.homeWake).not.toBeNull();
    expect(perc.homeWake!.period).toBeGreaterThanOrEqual(2);
  });
});
