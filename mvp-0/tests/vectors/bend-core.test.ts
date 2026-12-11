import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import {
  PERIOD2_ALPHABET,
  ROOT_TIMELINE,
  addressFromModelWord,
  alphabetFromPeriod,
  bitrevCellIndex,
  composeAlphabets,
  createInvite,
  createMint,
  createTimelineBall,
  defaultCellBits,
  findEraNear,
  flatBitString,
  intersectTimelines,
  isPrimeBigInt,
  isSubTimeline,
  isValidRootPair,
  isWithinBVRegime,
  lavaursPairs,
  nextPrime,
  resolveInvite,
  serializeInvite,
  serializeMint,
  serializeRelativeMint,
  tune,
  verifyMintGroove,
  wordFromBitString,
  wordFromBytes,
} from "../../core/index.ts";
import {
  fromBendBigNat,
  fromBendBits,
  isBendInstalled,
  isPrimeInBend,
  isValidRootPairInBend,
  loadBendModule,
  strongLucasInBend,
  toBendAlphabet,
  toBendBigNat,
  toBendExtWord,
  toBendTimelineBall,
  verifyBatchWireInBend,
  verifyInviteWireInBend,
  verifyMintWireInBend,
  verifyRelativeMintWireInBend,
} from "../../bend/bridge.ts";

const HAS_BEND = isBendInstalled();
const BEND_DIR = resolve(process.cwd(), "bend");

describe.skipIf(!HAS_BEND)("Bend 2 verified core/ v0.4 cross-validation", () => {
  it("passes `bend --check-only` (ALL PROOFS CHECK) on every Bend module", () => {
    const modules = [
      "bignat.bend",
      "phi.bend",
      "prufer.bend",
      "word.bend",
      "lucas.bend",
      "primes.bend",
      "lavaurs.bend",
      "codec.bend",
      "verify_mint.bend",
      "verify_batch_native.bend",
      "verify_wasm_entry.bend",
    ];
    for (const file of modules) {
      const out = execFileSync("bend", [resolve(BEND_DIR, file), "--check-only"], {
        encoding: "utf8",
      });
      expect(out).toContain("ALL PROOFS CHECK");
    }
  }, 30000);

  it("matches core/time/primes.ts full Baillie-PSW (12-base MR + Selfridge Strong Lucas) across small, Carmichael, 64-bit, 81-bit+, and 128-bit cosmic primes", async () => {
    const samples: bigint[] = [
      0n,
      1n,
      2n,
      3n,
      4n,
      5n,
      9n,
      15n,
      25n, // perfect square
      37n,
      41n,
      561n, // smallest Carmichael number
      1105n, // Carmichael
      1729n, // Hardy-Ramanujan Carmichael
      341550071728321n, // famous 7-base MR pseudoprime (10670053 * 32010157)
      1000000007n,
      1000000009n,
      18446744073709551557n, // largest 64-bit prime (2^64 - 59)
      18446744073709551559n, // composite neighbor
      // Above Sorenson-Webster 2^81 bound -> triggers Strong Lucas Baillie-PSW!
      3317044064679887385961981n, // exact threshold (composite: divisible by 3? No, 10^24 scale)
      3317044064679887385962007n, // prime > 2^81 (exercises Strong Lucas!)
      100000000000000000000000007n, // cosmic ~10^26 prime (exercises Strong Lucas!)
      100000000000000000000000003n, // cosmic ~10^26 composite
      // 100-bit & 128-bit primes & perfect squares (exercises Strong Lucas!)
      (1n << 89n) - 1n, // Mersenne prime M_89!
      (1n << 107n) - 1n, // Mersenne prime M_107!
      (1n << 127n) - 1n, // Mersenne prime M_127!
      ((1n << 64n) - 59n) * ((1n << 64n) - 59n), // 128-bit perfect square of a prime
      ((1n << 64n) - 59n) * ((1n << 64n) - 83n), // 128-bit semiprime
    ];

    for (const n of samples) {
      const expected = isPrimeBigInt(n);
      const actual = await isPrimeInBend(n);
      expect(actual, `Baillie-PSW primality mismatch for n=${n}`).toBe(expected);
    }

    // Direct Strong Lucas test verification on primes, squares, and known composites
    expect(await strongLucasInBend(1000000007n)).toBe(true);
    expect(await strongLucasInBend((1n << 89n) - 1n)).toBe(true);
    expect(await strongLucasInBend(49n)).toBe(false); // perfect square
    expect(await strongLucasInBend(561n)).toBe(false); // Carmichael
    expect(await strongLucasInBend(341550071728321n)).toBe(false);
    // Known Lucas pseudoprime 323 = 17 * 19 is NOT a *strong* Lucas pseudoprime (and MR catches it too)
    expect(await strongLucasInBend(323n)).toBe(false);
  });

  it("matches core/combinatorics/index.ts Lavaurs isValidRootPair across ALL period 2..6 root pairs plus adversarial non-pairs", async () => {
    // 1. Every genuine Lavaurs root pair for periods 2..6 MUST return true in both TS and Bend!
    let validCount = 0;
    for (let period = 2; period <= 6; period++) {
      const pairs = lavaursPairs(period);
      const den = (1n << BigInt(period)) - 1n;
      for (const [lo, hi] of pairs) {
        const b0 = ((lo.num * den) / lo.den).toString(2).padStart(period, "0");
        const b1 = ((hi.num * den) / hi.den).toString(2).padStart(period, "0");
        expect(isValidRootPair(b0, b1)).toBe(true);
        expect(await isValidRootPairInBend(b0, b1), `valid Lavaurs pair (${b0}, ${b1}) failed in Bend`).toBe(true);
        validCount++;
      }
    }
    expect(validCount).toBe(1 + 3 + 6 + 15 + 27); // exact Mandelbrot hyperbolic component counts ν(2..6) = 52!

    // 2. Adversarial / forged pairs MUST return false in both TS and Bend!
    const invalidPairs: readonly (readonly [string, string])[] = [
      ["0", "1"], // period 1 too short
      ["01", "010"], // unequal lengths
      ["00", "11"], // all-0 / all-1 non-primitive
      ["01", "01"], // equal angles
      ["10", "01"], // reversed (a > b)
      ["0101", "1010"], // non-primitive repetition of period 2
      ["001", "011"], // bogus cross-wake period 3 (1/7, 3/7)
      ["001", "110"], // arc > 1/2
      ["0001", "0100"], // wrong kneading at period 4
      ["0001", "0011"], // crossing / non-Lavaurs at period 4
      ["0010", "0101"], // non-characteristic orbit chord
      ["00100", "01000"], // period 5 non-root
      ["00001", "00011"], // period 5 crossing
    ];

    for (const [b0, b1] of invalidPairs) {
      const ts = isValidRootPair(b0, b1);
      const bend = await isValidRootPairInBend(b0, b1);
      expect(ts, `expected TS invalid for (${b0}, ${b1})`).toBe(false);
      expect(bend, `expected Bend invalid for (${b0}, ${b1})`).toBe(false);
    }
  });

  it("matches core/time/phi.ts Φ_L(p), defaultCellBits(p), and BV regime exactly", async () => {
    const B = await loadBendModule("phi");
    const defaultCellBitsBend = B["Phi.default_cell_bits"]!;
    const bitrevCellIndexBend = B["Phi.bitrev_cell_index"]!;
    const isWithinBVBend = B["Phi.is_within_bv_regime"]!;
    const primes = [
      2n,
      3n,
      5n,
      1009n,
      104729n,
      1000000007n,
      18446744073709551557n,
      100000000000000000000000007n,
    ];
    for (const p of primes) {
      const tsL = defaultCellBits(p);
      expect(defaultCellBitsBend(toBendBigNat(p))).toBe(tsL);
      for (const L of [4, 8, tsL, 12, 16]) {
        const tsIdx = bitrevCellIndex(p, L, { assumePrime: true });
        const bIdx = fromBendBigNat(bitrevCellIndexBend(toBendBigNat(p), L));
        expect(bIdx).toBe(tsIdx);
        expect(Boolean(isWithinBVBend(toBendBigNat(p), L, toBendBigNat(15n)))).toBe(
          isWithinBVRegime(p, L, 15n),
        );
      }
    }
  });

  it("matches core/time/prufer.ts polarizer, sub-timeline, and CRT intersection exactly", async () => {
    const B = await loadBendModule("prufer");
    const isValidBallBend = B["Prufer.is_valid_ball"]!;
    const isSubTimelineBend = B["Prufer.is_sub_timeline"]!;
    const intersectBend = B["Prufer.intersect"]!;
    const balls = [
      ROOT_TIMELINE,
      createTimelineBall(3n, 1n),
      createTimelineBall(3n, 2n),
      createTimelineBall(5n, 2n),
      createTimelineBall(7n, 3n),
      createTimelineBall(15n, 7n),
      createTimelineBall(105n, 52n),
    ];

    for (const a of balls) {
      const ba = toBendTimelineBall(a.modulus, a.residue);
      expect(Boolean(isValidBallBend(ba))).toBe(true);
      for (const b of balls) {
        const bb = toBendTimelineBall(b.modulus, b.residue);
        expect(Boolean(isSubTimelineBend(ba, bb))).toBe(isSubTimeline(a, b));
        const tsInt = intersectTimelines(a, b);
        const bInt = intersectBend(ba, bb);
        if (tsInt === null) {
          expect(bInt.$).toBe("None");
        } else {
          expect(bInt.$).toBe("Some");
          expect(fromBendBigNat(bInt.value.modulus)).toBe(tsInt.modulus);
          expect(fromBendBigNat(bInt.value.residue)).toBe(tsInt.residue);
        }
      }
    }
  });

  it("matches core/tuning/index.ts Lavaurs tuning and alphabet composition", async () => {
    const B = await loadBendModule("word");
    const tuneBend = B["Tune.tune"]!;
    const composeBend = B["Tune.compose"]!;
    const p3 = alphabetFromPeriod(3, 0);
    const wTs = wordFromBitString(4, 1, "10110");
    const wB = toBendExtWord("1011", "0");
    const a2B = toBendAlphabet(PERIOD2_ALPHABET.B0, PERIOD2_ALPHABET.B1);
    const a3B = toBendAlphabet(p3.B0, p3.B1);

    const tsNested = tune(tune(wTs, p3), PERIOD2_ALPHABET);
    const tsComposed = tune(wTs, composeAlphabets(PERIOD2_ALPHABET, p3));
    const bNested = tuneBend(tuneBend(wB, a3B), a2B);
    const bComposed = tuneBend(wB, composeBend(a2B, a3B));

    const bStr1 = fromBendBits(bNested.pre) + fromBendBits(bNested.per);
    const bStr2 = fromBendBits(bComposed.pre) + fromBendBits(bComposed.per);
    expect(bStr1).toBe(flatBitString(tsNested));
    expect(bStr2).toBe(flatBitString(tsComposed));
    expect(bStr1).toBe(bStr2);
  });

  it("verifies real v4 Mint, Invite, RelativeMint, forged-Lavaurs spoofs, and parallel Batch wire streams end-to-end", async () => {
    const p3 = alphabetFromPeriod(3, 0);
    const basilica = PERIOD2_ALPHABET;
    const timeline = createTimelineBall(15n, 7n); // p ≡ 7 (mod 15)

    // 1. Valid #0Timeline mint on real bytes payload
    const place0 = addressFromModelWord(
      "model-leaf",
      wordFromBytes(new TextEncoder().encode("AESA-BEND-V4")),
      [],
    );
    const era0 = findEraNear(place0, 1000000n);
    expect(era0).not.toBeNull();
    const mint0 = createMint({ p: era0!.cell.p, place: place0 });
    const wire0 = serializeMint(mint0);
    const ts0 = verifyMintGroove(mint0);
    const b0 = await verifyMintWireInBend(wire0);

    expect(b0.ok).toBe(true);
    if (b0.ok) {
      expect(b0.p).toBe(mint0.p);
      expect(b0.cellBits).toBe(ts0.cell.cellBits);
      expect(b0.cellIndex).toBe(ts0.cell.cellIndex);
      expect(b0.isPrime).toBe(true);
      expect(b0.basesValid).toBe(true);
      expect(b0.inGroove).toBe(true);
      expect(b0.inTimeline).toBe(true);
      expect(b0.consistent).toBe(ts0.consistent);
      expect(b0.matchedDepth).toBe(ts0.matchedDepth);
      expect(b0.withinBVRegime).toBe(ts0.withinBVRegime);
    }

    // 2. Valid nested tuned mint (depth 2: basilica -> period-3) under Prüfer polarizer ⟨15, 7|
    const nestedPlace = addressFromModelWord(
      "tuned-leaf",
      wordFromBytes(new TextEncoder().encode("nested")),
      [basilica, p3],
    );
    const eraNested = findEraNear(nestedPlace, 10000000n, { timeline });
    expect(eraNested).not.toBeNull();
    const mintNested = createMint({ p: eraNested!.cell.p, place: nestedPlace });
    const wireNested = serializeMint(mintNested);
    const tsNested = verifyMintGroove(mintNested, { timeline });
    const bNested = await verifyMintWireInBend(wireNested, timeline);

    expect(bNested.ok).toBe(true);
    if (bNested.ok) {
      expect(bNested.p).toBe(mintNested.p);
      expect(bNested.isPrime).toBe(true);
      expect(bNested.basesValid).toBe(true);
      expect(bNested.inGroove).toBe(true);
      expect(bNested.inTimeline).toBe(true);
      expect(bNested.consistent).toBe(true);
      expect(bNested.matchedDepth).toBe(tsNested.matchedDepth);
      expect(bNested.withinBVRegime).toBe(tsNested.withinBVRegime);
    }

    // 2b. Forged Lavaurs root pair directly mutated in wire bytes -> basesValid = false, consistent = false!
    // In wireNested, the first base is basilica (B0="01"=0x40, B1="10"=0x80).
    // Mutating B1 from 0x80 ("10") to 0x40 ("01") creates bogus equal pair (01, 01)!
    const forgedBaseWire = Uint8Array.from(wireNested);
    // Find the basilica period=2 header [0,0,0,2, 0x40, 0x80]
    let foundIdx = -1;
    for (let i = 0; i < forgedBaseWire.length - 5; i++) {
      if (
        forgedBaseWire[i] === 0 &&
        forgedBaseWire[i + 1] === 0 &&
        forgedBaseWire[i + 2] === 0 &&
        forgedBaseWire[i + 3] === 2 &&
        forgedBaseWire[i + 4] === 0x40 &&
        forgedBaseWire[i + 5] === 0x80
      ) {
        foundIdx = i + 5;
        break;
      }
    }
    expect(foundIdx).toBeGreaterThan(0);
    forgedBaseWire[foundIdx] = 0x40;
    const bForgedBase = await verifyMintWireInBend(forgedBaseWire, timeline);
    expect(bForgedBase.ok).toBe(true);
    if (bForgedBase.ok) {
      expect(bForgedBase.isPrime).toBe(true);
      expect(bForgedBase.basesValid).toBe(false);
      expect(bForgedBase.consistent).toBe(false);
    }

    // 3. Handshake Invite (`serializeInvite`) verified directly in Bend!
    const invite = createInvite({ timeline, p: mintNested.p, place: nestedPlace });
    const inviteWire = serializeInvite(invite);
    const tsInvite = resolveInvite(invite);
    const bInvite = await verifyInviteWireInBend(inviteWire);
    expect(bInvite.ok).toBe(true);
    if (bInvite.ok) {
      expect(bInvite.p).toBe(invite.p);
      expect(bInvite.isPrime).toBe(true);
      expect(bInvite.basesValid).toBe(true);
      expect(bInvite.inGroove).toBe(true);
      expect(bInvite.inTimeline).toBe(tsInvite.inTimeline);
      expect(bInvite.consistent).toBe(tsInvite.inGroove);
      expect(bInvite.matchedDepth).toBe(tsInvite.matchedDepth);
    }

    // 4. Anchor-Relative Mint (`serializeRelativeMint`) verified in Bend with O(1) delta!
    const relWireSameContainer = serializeRelativeMint(mintNested, [basilica, p3]);
    expect(relWireSameContainer.length).toBeLessThan(wireNested.length);
    const bRelSame = await verifyRelativeMintWireInBend(relWireSameContainer, [basilica, p3], timeline);
    expect(bRelSame.ok).toBe(true);
    if (bRelSame.ok) {
      expect(bRelSame.p).toBe(mintNested.p);
      expect(bRelSame.basesValid).toBe(true);
      expect(bRelSame.consistent).toBe(true);
    }

    // Also test pop + push delta (anchor = [basilica, alphabetFromPeriod(3, 1)] -> pop 1, push p3)
    const p3Alt = alphabetFromPeriod(3, 1);
    const relWirePopPush = serializeRelativeMint(mintNested, [basilica, p3Alt]);
    const bRelPopPush = await verifyRelativeMintWireInBend(relWirePopPush, [basilica, p3Alt], timeline);
    expect(bRelPopPush.ok).toBe(true);
    if (bRelPopPush.ok) {
      expect(bRelPopPush.basesValid).toBe(true);
      expect(bRelPopPush.consistent).toBe(true);
    }

    // 5. Cosmic > 2^81 prime mint (exercises full Baillie-PSW Strong Lucas inside wire verification!)
    const pCosmic = nextPrime(100000000000000000000000000n);
    const LCosmic = defaultCellBits(pCosmic);
    const idxCosmic = bitrevCellIndex(pCosmic, LCosmic, { assumePrime: true });
    const prefixCosmic = idxCosmic.toString(2).padStart(LCosmic, "0");
    const placeCosmic = addressFromModelWord(
      "model-leaf",
      wordFromBitString(LCosmic + 1, 1, `${prefixCosmic}10`),
      [],
    );
    const mintCosmic = createMint({ p: pCosmic, place: placeCosmic });
    const wireCosmic = serializeMint(mintCosmic);
    const tsCosmic = verifyMintGroove(mintCosmic);
    const bCosmic = await verifyMintWireInBend(wireCosmic);
    expect(bCosmic.ok).toBe(true);
    if (bCosmic.ok) {
      expect(bCosmic.p).toBe(pCosmic);
      expect(bCosmic.isPrime).toBe(true);
      expect(bCosmic.basesValid).toBe(true);
      expect(bCosmic.consistent).toBe(true);
      expect(bCosmic.matchedDepth).toBe(tsCosmic.matchedDepth);
    }

    // 6. Wrong-groove spoof & composite-tick spoof & malformed wire
    const wrongPrefix = prefixCosmic[0] === "0" ? "1" + prefixCosmic.slice(1) : "0" + prefixCosmic.slice(1);
    const wrongPlace = addressFromModelWord(
      "model-leaf",
      wordFromBitString(LCosmic + 1, 1, `${wrongPrefix}10`),
      [],
    );
    const spoofWire = serializeMint(createMint({ p: pCosmic, place: wrongPlace }));

    const baseWire = serializeMint(createMint({ p: 563n, place: place0 }));
    const compositeWire = Uint8Array.from(baseWire);
    compositeWire[1] = 0xb1; // p = 561 (Carmichael number!)

    const badVer = Uint8Array.from(wire0);
    badVer[0] = 3;

    // 7. Fork-Join Parallel Batch Verifier over mixed stream:
    //    3 valid (#0, nested, cosmic), 3 invalid (forged Lavaurs base, wrong groove, Carmichael composite), 1 decode error (bad version)
    const batchStats = await verifyBatchWireInBend([
      wire0,
      wireNested,
      wireCosmic,
      forgedBaseWire,
      spoofWire,
      compositeWire,
      badVer,
    ]);
    expect(batchStats).toEqual({
      total: 7,
      valid: 3,
      invalid: 3,
      decodeErr: 1,
    });
  });
});
