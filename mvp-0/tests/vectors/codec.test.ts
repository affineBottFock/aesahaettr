import { describe, expect, it } from "vitest";
import {
  angleFromBitInteger,
  deserializeWord,
  generationTips,
  prefixChainFromBytes,
  rationalToString,
  serializeWord,
  wordFromByte,
  wordFromBytes,
} from "../../core/codec/index.ts";
import { toRational, wordsEqual } from "../../core/word/index.ts";

describe("codec: terminated dyadic", () => {
  it("'A' (0x41) → 131/512", () => {
    const w = wordFromByte(0x41);
    const r = toRational(w);
    expect(rationalToString(r)).toBe("131/512");
  });

  it("general formula (2N+1)/2^(L+1) for any length", () => {
    // N=0,L=1 → 1/4
    expect(rationalToString(angleFromBitInteger(0n, 1))).toBe("1/4");
    // N=1,L=2 → 3/8
    expect(rationalToString(angleFromBitInteger(1n, 2))).toBe("3/8");
  });

  it("prefix chain for 'A'", () => {
    const chain = prefixChainFromBytes(Uint8Array.of(0x41));
    const expected = [
      "1/2",
      "1/4",
      "3/8",
      "5/16",
      "9/32",
      "17/64",
      "33/128",
      "65/256",
      "131/512",
    ];
    expect(chain.map((w) => rationalToString(toRational(w)))).toEqual(expected);
  });

  it("exactly 256 generation-9 tips, bijective", () => {
    const tips = generationTips(9);
    expect(tips.length).toBe(256);
    const keys = new Set(tips.map((w) => rationalToString(toRational(w))));
    expect(keys.size).toBe(256);
    // every tip is odd numerator over 512
    for (const w of tips) {
      const r = toRational(w);
      expect(r.den).toBe(512n);
      expect(r.num % 2n).toBe(1n);
    }
  });

  it("wire serialize round-trip", () => {
    const w = wordFromBytes(Uint8Array.of(0x41));
    const buf = serializeWord(w);
    const w2 = deserializeWord(buf);
    expect(wordsEqual(w, w2)).toBe(true);
  });
});
