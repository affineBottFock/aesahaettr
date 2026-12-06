import { describe, expect, it } from "vitest";
import {
  DEFAULT_MAX_PERIOD,
  fromRational,
  orderOf2ModBigInt,
  toRational,
  wordFromBitString,
  wordsEqual,
} from "../../core/word/index.ts";
import {
  bitsFromWord,
  bytesFromWord,
  deserializeWord,
  prefixChainFromWord,
  rationalToString,
  serializeWord,
  wordFromBytes,
} from "../../core/codec/index.ts";
import {
  exactPeriod,
  findRootPairForAngle,
  isValidRootPair,
  lavaursPairs,
  quarterTipLadderPair,
} from "../../core/combinatorics/index.ts";
import {
  addressFromModelWord,
  addressesEqual,
  centerFromLavaurs,
  ladderRungView,
} from "../../core/address/index.ts";
import {
  RECORD_VERSION,
  deserializeAddress,
  deserializeMint,
  serializeAddress,
  serializeMint,
} from "../../core/record/index.ts";
import { PERIOD2_ALPHABET } from "../../core/tuning/index.ts";

describe("M4.5 core polish: pure-bigint orderOf2 & O(n^2) deep center partner lookup", () => {
  it("orderOf2ModBigInt and exactPeriod work past Number.MAX_SAFE_INTEGER and enforce maxPeriod", () => {
    // 2^60 - 1 > Number.MAX_SAFE_INTEGER (~9e15), order of 2 mod (2^60 - 1) is 60
    const m60 = (1n << 60n) - 1n;
    expect(m60 > BigInt(Number.MAX_SAFE_INTEGER)).toBe(true);
    expect(orderOf2ModBigInt(m60)).toBe(60);
    expect(exactPeriod(1n, m60)).toBe(60);

    // Enforces explicit maxPeriod cap so huge-order moduli cannot hang
    expect(() => orderOf2ModBigInt(m60, 59)).toThrow(/exceeds maxPeriod/);
    expect(() => fromRational(1n, m60, 32)).toThrow(/exceeds maxPeriod/);
    expect(DEFAULT_MAX_PERIOD).toBeGreaterThanOrEqual(1024);
  });

  it("findRootPairForAngle matches every Lavaurs pair for periods 2..9 exactly", () => {
    for (let n = 2; n <= 9; n++) {
      const pairs = lavaursPairs(n);
      for (const [lo, hi] of pairs) {
        const hitLo = findRootPairForAngle(lo, n);
        const hitHi = findRootPairForAngle(hi, n);
        expect(hitLo, `lo ${lo.num}/${lo.den}`).not.toBeNull();
        expect(hitHi, `hi ${hi.num}/${hi.den}`).not.toBeNull();
        expect(hitLo![0].num).toBe(lo.num);
        expect(hitLo![0].den).toBe(lo.den);
        expect(hitLo![1].num).toBe(hi.num);
        expect(hitLo![1].den).toBe(hi.den);
        expect(hitHi![0].num).toBe(lo.num);
        expect(hitHi![1].num).toBe(hi.num);
      }
    }
  });

  it("deserializes deep period-32 and period-52 1/4-tip ladder centers in milliseconds (no 2^n Lavaurs)", () => {
    for (const k of [15, 30, 50]) {
      const n = k + 2;
      const center = ladderRungView(k);
      expect(center.kind).toBe("center");
      expect(center.mates.length).toBe(2);
      expect(center.modelWord.period).toBe(n);

      const wire = serializeAddress(center);
      const decoded = deserializeAddress(wire);
      expect(addressesEqual(decoded, center)).toBe(true);
      expect(decoded.mates.length).toBe(2);

      // Also works for deep center tuned inside Period-2 bulb
      const pair = quarterTipLadderPair(k);
      const tunedCenter = addressFromModelWord(
        "center",
        fromRational(pair[0].num, pair[0].den),
        [PERIOD2_ALPHABET],
      );
      const wireTuned = serializeAddress(tunedCenter);
      const decodedTuned = deserializeAddress(wireTuned);
      expect(addressesEqual(decodedTuned, tunedCenter)).toBe(true);
      expect(decodedTuned.mates.length).toBe(2);
    }
  });

  it("period-1 main cardioid center 0/1 round-trips cleanly", () => {
    const main = centerFromLavaurs(1, 0);
    const decoded = deserializeAddress(serializeAddress(main));
    expect(addressesEqual(decoded, main)).toBe(true);
  });
});

describe("M4.5 core polish: AddressKind invariants & wire DoS / canonical guards", () => {
  it("enforces kind <-> modelWord <-> bases invariants on addressFromModelWord and wire decode", () => {
    const dyadic = wordFromBytes(Uint8Array.of(0x41)); // .010000011(0)
    const periodic = fromRational(1n, 3n); // .(01)
    const nonDyadicPreperiodic = fromRational(1n, 6n); // .0(01)
    const nonRootPeriodic = fromRational(1n, 15n); // .(0001) — verify if root or pick non-primitive

    // model-leaf must have empty bases and terminated dyadic .w1(0)
    expect(() => addressFromModelWord("model-leaf", dyadic, [PERIOD2_ALPHABET])).toThrow(
      /empty bases/,
    );
    expect(() => addressFromModelWord("model-leaf", periodic, [])).toThrow(/terminated dyadic/);
    expect(() => addressFromModelWord("model-leaf", nonDyadicPreperiodic, [])).toThrow(
      /terminated dyadic/,
    );

    // tuned-leaf must have non-empty bases and terminated dyadic .w1(0)
    expect(() => addressFromModelWord("tuned-leaf", dyadic, [])).toThrow(/non-empty bases/);
    expect(() => addressFromModelWord("tuned-leaf", periodic, [PERIOD2_ALPHABET])).toThrow(
      /terminated dyadic/,
    );

    // center must be purely periodic (preperiod === 0) and a valid characteristic root angle
    expect(() => addressFromModelWord("center", dyadic, [])).toThrow(/purely periodic/);
    expect(() => addressFromModelWord("center", nonDyadicPreperiodic, [])).toThrow(
      /purely periodic/,
    );
    // Non-primitive period-4 word .(0101) has preperiod=0, period=4, not primitive
    const nonPrim = wordFromBitString(0, 4, "0101");
    expect(() => addressFromModelWord("center", nonPrim, [])).toThrow(/characteristic root/);
    // All-ones .(1) is not a valid canonical root angle
    const allOnes = wordFromBitString(0, 1, "1");
    expect(() => addressFromModelWord("center", allOnes, [])).toThrow(/all-ones/);

    // Verify 1/15 IS a valid root angle (period 4 pair 1/15, 2/15) so positive case succeeds
    expect(isValidRootPair("0001", "0010")).toBe(true);
    const validCenter = addressFromModelWord("center", nonRootPeriodic, []);
    expect(validCenter.mates.length).toBe(2);

    // Wire-level forged center declaring preperiodic modelWord must be rejected
    const forgedCenter = Uint8Array.from([
      1, // ADDRESS_VERSION
      1, // kind = center
      0, 0, 0, 0, // bases.count = 0
      0, 0, 0, 1, // preperiod = 1 (INVALID for center!)
      0, 0, 0, 1, // period = 1
      0x80, // bits = "10"
    ]);
    expect(() => deserializeAddress(forgedCenter)).toThrow(/purely periodic/);
  });

  it("enforces DoS size bounds, canonical varint, and zero-padding on wire decode", () => {
    // 1. deserializeWord rejects trailing bytes, non-zero padding, and oversized lengths
    const w = wordFromBytes(Uint8Array.of(0x41));
    const goodWordWire = serializeWord(w);
    expect(wordsEqual(deserializeWord(goodWordWire), w)).toBe(true);

    // Trailing byte
    const withTrailing = new Uint8Array(goodWordWire.length + 1);
    withTrailing.set(goodWordWire);
    expect(() => deserializeWord(withTrailing)).toThrow(/trailing bytes/);

    // Non-zero padding bit (word len = 10 bits -> 6 unused bits in last byte)
    const badPadWord = Uint8Array.from(goodWordWire);
    badPadWord[badPadWord.length - 1]! |= 0x01;
    expect(() => deserializeWord(badPadWord)).toThrow(/non-zero padding/);

    // Absurd preperiod (DoS u32 = 0xffffffff)
    const dosWord = Uint8Array.from([0, 0xff, 0xff, 0xff, 0xff, 0, 0, 0, 1, 0x00]);
    expect(() => deserializeWord(dosWord)).toThrow(/exceeds limit/);

    // 2. deserializeAddress rejects absurd timeline depth, alphabet period, and non-zero padding
    const dosTimeline = Uint8Array.from([
      1, // ADDRESS_VERSION
      2, // tuned-leaf
      0x00, 0x01, 0x00, 0x00, // 65536 bases!
    ]);
    expect(() => deserializeAddress(dosTimeline)).toThrow(/timeline depth/);

    const dosAlphaPeriod = Uint8Array.from([
      1, // ADDRESS_VERSION
      2, // tuned-leaf
      0, 0, 0, 1, // 1 base
      0, 0, 0xff, 0xff, // period = 65535
    ]);
    expect(() => deserializeAddress(dosAlphaPeriod)).toThrow(/alphabet period/);

    // Non-zero padding bit inside FactorizedAddress modelWord
    const validAddrWire = serializeAddress(centerFromLavaurs(3, 0));
    const badPadAddr = Uint8Array.from(validAddrWire);
    badPadAddr[badPadAddr.length - 1]! |= 0x01;
    expect(() => deserializeAddress(badPadAddr)).toThrow(/non-zero padding/);

    // 3. deserializeMint rejects non-canonical LEB128 varUint (e.g. 0x82 0x00 for p=2) and huge varUint
    const nonCanonicalMint = Uint8Array.from([
      RECORD_VERSION,
      0x82, 0x00, // non-canonical varUint for p=2
      0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0x80,
    ]);
    expect(() => deserializeMint(nonCanonicalMint)).toThrow(/non-canonical varUint/);

    // Huge varUint (> maxVarUintBytes)
    const hugeVarint = new Uint8Array(1 + 70);
    hugeVarint[0] = RECORD_VERSION;
    hugeVarint.fill(0x81, 1, 70);
    hugeVarint[70] = 0x01;
    expect(() => deserializeMint(hugeVarint)).toThrow(/varUint exceeds/);

    // Configurable tighter limit works
    const mint = {
      version: RECORD_VERSION,
      p: 2n,
      place: addressFromModelWord("model-leaf", wordFromBytes(Uint8Array.of(0x00)), []),
    } as const;
    const mintWire = serializeMint(mint);
    expect(() => deserializeMint(mintWire, { maxPreperiod: 4 })).toThrow(/exceeds limit/);
  });
});

describe("M4.5 core polish: bytesFromWord & bitsFromWord codec inverses", () => {
  it("round-trips empty, ASCII, UTF-8, and arbitrary binary payloads", () => {
    const samples = [
      new Uint8Array(0),
      Uint8Array.of(0x00),
      Uint8Array.of(0x41),
      Uint8Array.of(0xff, 0x00, 0xaa, 0x55),
      new TextEncoder().encode("Æsahættr — Mandelbrot!"),
    ];
    for (const bytes of samples) {
      const w = wordFromBytes(bytes);
      const back = bytesFromWord(w);
      expect(back).toEqual(bytes);
      const { L } = bitsFromWord(w);
      expect(L).toBe(bytes.length * 8);
    }
  });

  it("bitsFromWord and prefixChainFromWord work on non-byte-aligned dyadic tips, while bytesFromWord rejects them", () => {
    // 3/8 = .011(0) -> data bits "01" (L=2, N=1)
    const tip = fromRational(3n, 8n);
    const decoded = bitsFromWord(tip);
    expect(decoded).toEqual({ N: 1n, L: 2, bitStr: "01" });
    expect(() => bytesFromWord(tip)).toThrow(/byte-aligned/);

    const chain = prefixChainFromWord(tip).map((w) => rationalToString(toRational(w)));
    expect(chain).toEqual(["1/2", "1/4", "3/8"]);

    // Non-dyadic rejected
    expect(() => bitsFromWord(fromRational(1n, 3n))).toThrow(/terminated dyadic/);
  });
});
