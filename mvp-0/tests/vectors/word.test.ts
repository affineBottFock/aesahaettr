import { describe, expect, it } from "vitest";
import {
  compareWords,
  doubleWord,
  dualExpansion,
  fromRational,
  toRational,
  wordsEqual,
} from "../../core/word/index.ts";
import { rationalToString } from "../../core/codec/index.ts";

describe("word", () => {
  it("fromRational / toRational round-trip for dyadics and periodics", () => {
    for (const [n, d] of [
      [1n, 2n],
      [1n, 4n],
      [131n, 512n],
      [1n, 3n],
      [1n, 7n],
      [5n, 12n],
      [7n, 12n],
      [22n, 127n],
    ] as const) {
      const w = fromRational(n, d);
      const r = toRational(w);
      expect(r.num).toBe(n);
      expect(r.den).toBe(d);
    }
  });

  it("doubling map on 131/512", () => {
    let w = fromRational(131n, 512n);
    const seen: string[] = [];
    for (let i = 0; i < 9; i++) {
      seen.push(rationalToString(toRational(w)));
      w = doubleWord(w);
    }
    expect(seen[0]).toBe("131/512");
    expect(seen[8]).toBe("1/2");
    expect(rationalToString(toRational(w))).toBe("0/1");
  });

  it("dual expansion .1(0) ↔ .0(1)", () => {
    const a = fromRational(1n, 2n);
    const d = dualExpansion(a);
    expect(d).not.toBeNull();
    expect(wordsEqual(a, d!)).toBe(true);
    expect(compareWords(a, fromRational(1n, 4n))).toBe(1);
  });
});
