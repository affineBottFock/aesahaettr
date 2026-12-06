import { describe, expect, it } from "vitest";
import {
  addressesEqual,
  expandedBitLengthBigInt,
  totalBasePeriodBigInt,
  tunedLeafFromBytes,
} from "../../core/address/index.ts";
import { quarterTipLadderPair } from "../../core/combinatorics/index.ts";
import {
  PERIOD2_ALPHABET,
  alphabetFromPeriod,
  alphabetFromRootPair,
} from "../../core/tuning/index.ts";
import {
  createTimelineBall,
  findEraNear,
  grooveCell,
  inGroove,
  resolveExactMicro,
  resolvePerceptualMicro,
} from "../../core/time/index.ts";
import {
  createMint,
  deserializeMint,
  mintsEqual,
  serializeMint,
  verifyMintGroove,
} from "../../core/record/index.ts";
import { FrameStack } from "../../numerics/index.ts";
import {
  buildGrooveState,
  describeContainerStack,
  mintAndLandPlace,
} from "../../view/scene.ts";

function ladderAlphabet(period: number) {
  const [a, b] = quarterTipLadderPair(period - 2);
  const den = (1n << BigInt(period)) - 1n;
  const B0 = ((a.num * den) / a.den).toString(2).padStart(period, "0");
  const B1 = ((b.num * den) / b.den).toString(2).padStart(period, "0");
  return alphabetFromRootPair(B0, B1);
}

describe("Fix #1 & #2: deep container nesting without flat BigInt/string blowup", () => {
  it("reproduces the exact depth-6 OOM chain (P2 -> P3 -> P7 -> P13 -> P9 -> P9, P = 44,226) in milliseconds", () => {
    const t0 = performance.now();
    const bases = [
      PERIOD2_ALPHABET,
      alphabetFromPeriod(3, 1), // P3 Airplane
      ladderAlphabet(7),
      ladderAlphabet(13),
      ladderAlphabet(9),
      ladderAlphabet(9),
    ];
    expect(totalBasePeriodBigInt(bases)).toBe(44226n);

    const payload = new TextEncoder().encode("π!");
    const addr = tunedLeafFromBytes(payload, bases);
    expect(expandedBitLengthBigInt(addr)).toBe(BigInt(addr.modelWord.preperiod + addr.modelWord.period) * 44226n);

    const era = findEraNear(addr, 1009n, { cellBits: 8 });
    expect(era).not.toBeNull();
    expect(inGroove(era!.cell, addr)).toBe(true);

    const mint = createMint({ p: era!.cell.p, place: addr });
    const verify = verifyMintGroove(mint);
    expect(verify.consistent).toBe(true);

    const wire = serializeMint(mint);
    const decoded = deserializeMint(wire);
    expect(mintsEqual(decoded, mint)).toBe(true);
    expect(addressesEqual(decoded.place, addr)).toBe(true);

    // Full view/ pipeline (frame + groove + mint) at depth 6
    const baseSpecs = bases.map((b, i) => ({ B0: b.B0, B1: b.B1, label: `L${i}` }));
    const frame = describeContainerStack(baseSpecs);
    expect(frame.depth).toBe(6);
    expect(frame.totalPeriod).toBe("44226");
    expect(frame.localView).toEqual([-0.65, 0, 1.9]);

    const groove = buildGrooveState({ baseSpecs, p: era!.cell.p, cellBits: 5 });
    expect(groove.coordSpace).toBe("local");
    expect(groove.localLoPath.length).toBeGreaterThan(2);

    const landed = mintAndLandPlace({
      baseSpecs,
      timeline: createTimelineBall(3n, 1n),
      mode: "text",
      text: "π",
      pStart: 1009n,
      searchCellBits: 7,
    });
    expect(landed.consistent).toBe(true);
    expect(Number.isFinite(landed.localC.re)).toBe(true);
    expect(Number.isFinite(landed.localC.im)).toBe(true);

    const elapsedMs = performance.now() - t0;
    // Previously crashed with V8 BigInt OOM after ~5 minutes! Must now complete in well under 2 seconds.
    expect(elapsedMs).toBeLessThan(2000);
  });

  it("handles extreme nesting depth = 64 (total period > 2^64) in core/, numerics/, and view/ with O(d) cost", () => {
    const t0 = performance.now();
    const p2 = PERIOD2_ALPHABET;
    const p3 = alphabetFromPeriod(3, 1);
    const p5 = ladderAlphabet(5);
    const pattern = [p2, p3, p5];
    const bases = Array.from({ length: 64 }, (_, i) => pattern[i % pattern.length]!);

    // Total period is 2^22 * 3^21 * 5^21 > 10^31 (impossible to ever flatten!)
    const totalP = totalBasePeriodBigInt(bases);
    expect(totalP > 10n ** 30n).toBe(true);

    const addr = tunedLeafFromBytes(new TextEncoder().encode("aesa"), bases);
    const era = findEraNear(addr, 10n ** 20n, { cellBits: 12 });
    expect(era).not.toBeNull();
    expect(inGroove(era!.cell, addr)).toBe(true);

    const mint = createMint({ p: era!.cell.p, place: addr });
    const verify = verifyMintGroove(mint);
    expect(verify.consistent).toBe(true);

    const exact = resolveExactMicro(verify.cell, addr);
    expect(exact.sameTimeline).toBe(true);
    expect(exact.contained).toBe(true);
    expect(exact.flatBitsBigInt).toBe(BigInt(exact.modelBits) * totalP);

    const perc = resolvePerceptualMicro(grooveCell(era!.cell.p, 6, bases));
    expect(perc.midpointKneading.length).toBe(12);

    const wire = serializeMint(mint);
    // Wire stays tiny: ~128 bytes for 64 nested containers + 5-byte payload!
    expect(wire.length).toBeLessThan(700);
    const decoded = deserializeMint(wire);
    expect(mintsEqual(decoded, mint)).toBe(true);

    // Numerics FrameStack tracks log10Scale smoothly even when f64 scale underflows to 0!
    const stack = new FrameStack(bases);
    expect(stack.depth).toBe(64);
    expect(stack.totalPeriodBigInt).toBe(totalP);
    expect(stack.active!.composedAlphabet).toBeNull();
    expect(stack.active!.fitsInGlobalF64).toBe(false);
    expect(Number.isFinite(stack.active!.log10Scale)).toBe(true);
    expect(stack.active!.log10Scale).toBeLessThan(-50);

    const rebased = stack.landInActiveFrame(addr, { refine: true });
    expect(Number.isFinite(rebased.localC.re)).toBe(true);
    expect(Number.isFinite(rebased.localC.im)).toBe(true);

    const elapsedMs = performance.now() - t0;
    expect(elapsedMs).toBeLessThan(1500);
  });

  it("addressesEqual still detects cross-base equivalence ([P2, P2] vs [P4_basilica2]) lazily", () => {
    const p2 = PERIOD2_ALPHABET;
    const p4Basilica2 = alphabetFromPeriod(4, 2); // (6/15, 9/15) = ("0110", "1001") = compose(P2, P2)!
    const a = tunedLeafFromBytes(Uint8Array.of(0x41), [p2, p2]);
    const b = tunedLeafFromBytes(Uint8Array.of(0x41), [p4Basilica2]);
    const c = tunedLeafFromBytes(Uint8Array.of(0x42), [p4Basilica2]);
    expect(addressesEqual(a, b)).toBe(true);
    expect(addressesEqual(a, c)).toBe(false);
  });
});
