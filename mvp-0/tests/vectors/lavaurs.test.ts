import { describe, expect, it } from "vitest";
import {
  ladderPairIsLavaurs,
  lavaursPairs,
  lavaursPairsThrough,
  nu,
  quarterTipLadderPair,
  rationalsEqual,
} from "../../core/combinatorics/index.ts";

describe("Lavaurs / Corollary 3.3", () => {
  it(
    "pair count at period n equals ν(n) for n = 1..12",
    () => {
      const all = lavaursPairsThrough(12);
      for (let n = 1; n <= 12; n++) {
        expect(all.get(n)!.length, `n=${n}`).toBe(nu(n));
      }
    },
    60_000,
  );

  it("period-3 pairs are (1/7,2/7), (3/7,4/7), (5/7,6/7)", () => {
    const pairs = lavaursPairs(3);
    expect(pairs.length).toBe(3);
    const asStr = pairs.map(
      ([a, b]) => `${a.num}/${a.den},${b.num}/${b.den}`,
    );
    expect(asStr).toEqual(["1/7,2/7", "3/7,4/7", "5/7,6/7"]);
  });

  it("1/4-tip minibrot ladder .(00 1^k)/(01 0^k) for k=1..8", () => {
    for (let k = 1; k <= 8; k++) {
      expect(ladderPairIsLavaurs(k), `k=${k}`).toBe(true);
      const [a, b] = quarterTipLadderPair(k);
      // spot-check known small k
      if (k === 1) {
        expect(rationalsEqual(a, { num: 1n, den: 7n })).toBe(true);
        expect(rationalsEqual(b, { num: 2n, den: 7n })).toBe(true);
      }
      if (k === 2) {
        expect(rationalsEqual(a, { num: 3n, den: 15n })).toBe(true);
        expect(rationalsEqual(b, { num: 4n, den: 15n })).toBe(true);
      }
    }
  });
});
