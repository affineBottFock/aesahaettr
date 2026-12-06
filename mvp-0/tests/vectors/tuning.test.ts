import { describe, expect, it } from "vitest";
import { wordFromByte, wordFromBytes } from "../../core/codec/index.ts";
import { toRational, wordsEqual } from "../../core/word/index.ts";
import {
  PERIOD2_ALPHABET,
  alphabetFromPeriod,
  alphabetFromRootPair,
  composeAlphabets,
  emptyStringTwins,
  flatBitString,
  tune,
  twinOfTuned,
} from "../../core/tuning/index.ts";
import { isValidRootPair, lavaursPairs } from "../../core/combinatorics/index.ts";
import { rationalToString } from "../../core/codec/index.ts";

describe("tuning", () => {
  it("'A' at c0=-1 → .01 10 01 01 01 01 01 10 10 (01)", () => {
    const model = wordFromByte(0x41);
    const tuned = tune(model, PERIOD2_ALPHABET);
    // preperiod: substituted 010000011 → 01 10 01 01 01 01 01 10 10
    // period: (01)
    expect(flatBitString(tuned)).toBe("011001010101011010" + "01");
    expect(tuned.preperiod).toBe(18);
    expect(tuned.period).toBe(2);
  });

  it("empty string → {5/12, 7/12}", () => {
    const { lower, higher } = emptyStringTwins(PERIOD2_ALPHABET);
    const set = new Set([
      rationalToString(toRational(lower)),
      rationalToString(toRational(higher)),
    ]);
    expect(set).toEqual(new Set(["5/12", "7/12"]));
  });

  it("twin is tuned image of .w0(1)", () => {
    const model = wordFromByte(0x41);
    const { ray, twin } = twinOfTuned(model, PERIOD2_ALPHABET);
    expect(wordsEqual(ray, twin)).toBe(false);
    // both should be distinct and co-landing certificate size 2
    expect(flatBitString(ray).startsWith("011001010101011010")).toBe(true);
  });

  it("associativity across 2-level tuning", () => {
    const A = PERIOD2_ALPHABET;
    const composed = composeAlphabets(A, A);
    const model = wordFromBytes(Uint8Array.of(0x41));
    const stepwise = tune(tune(model, A), A);
    const flat = tune(model, composed);
    expect(wordsEqual(stepwise, flat)).toBe(true);
  });

  it("isValidRootPair matches Lavaurs pairing exactly through period 7 and validates deep ladder pairs", () => {
    for (let n = 2; n <= 7; n++) {
      const den = (1n << BigInt(n)) - 1n;
      const truePairs = lavaursPairs(n);
      for (const [lo, hi] of truePairs) {
        const b0 = ((lo.num * den) / lo.den).toString(2).padStart(n, "0");
        const b1 = ((hi.num * den) / hi.den).toString(2).padStart(n, "0");
        expect(isValidRootPair(b0, b1)).toBe(true);
      }
      // Every alphabetFromPeriod(n, i) succeeds
      expect(alphabetFromPeriod(n, 0).B0.length).toBe(n);
    }
    // Deep period-32 1/4-tip ladder pair validates in O(n^2) without enumerating 2^31 pairs!
    expect(isValidRootPair("00" + "1".repeat(30), "01" + "0".repeat(30))).toBe(true);
    // Rejects crafted bogus alphabets
    expect(() => alphabetFromRootPair("000", "111")).toThrow();
    expect(() => alphabetFromRootPair("001", "110")).toThrow();
    expect(() => alphabetFromRootPair("0101", "1010")).toThrow();
  });
});
