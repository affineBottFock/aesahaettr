import { describe, expect, it } from "vitest";
import {
  addressesEqual,
  encodeAsciiAtPeriod2,
  formatAddressBits,
  modelLeafFromByte,
  prefixChainView,
} from "../../core/address/index.ts";
import { toRational } from "../../core/word/index.ts";
import { rationalToString } from "../../core/codec/index.ts";
import { emptyStringTwins, PERIOD2_ALPHABET } from "../../core/tuning/index.ts";
import { tunedLeafFromBytes } from "../../core/address/index.ts";

describe("address", () => {
  it("model leaf 'A' equality and prefix view", () => {
    const a = modelLeafFromByte(0x41);
    const b = modelLeafFromByte(0x41);
    expect(addressesEqual(a, b)).toBe(true);
    expect(rationalToString(toRational(a.word))).toBe("131/512");
    const chain = prefixChainView(a).map((w) => rationalToString(toRational(w)));
    expect(chain[0]).toBe("1/2");
    expect(chain[chain.length - 1]).toBe("131/512");
  });

  it("tuned 'A' at period-2 has flat bits and twin mate", () => {
    const addr = encodeAsciiAtPeriod2(0x41);
    expect(formatAddressBits(addr)).toBe("01100101010101101001");
    expect(addr.mates.length).toBe(2);
  });

  it("empty tuned tip mates are {5/12, 7/12}", () => {
    const { lower, higher } = emptyStringTwins(PERIOD2_ALPHABET);
    const addr = tunedLeafFromBytes(new Uint8Array(0), [PERIOD2_ALPHABET]);
    // empty bytes → tip 1/2 tuned
    const set = new Set(addr.mates.map((w) => rationalToString(toRational(w))));
    expect(set).toEqual(
      new Set([
        rationalToString(toRational(lower)),
        rationalToString(toRational(higher)),
      ]),
    );
  });
});
