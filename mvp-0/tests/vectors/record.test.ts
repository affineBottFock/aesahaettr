import { describe, expect, it } from "vitest";
import {
  ADDRESS_VERSION,
  RECORD_VERSION,
  RELATIVE_MINT_TAG,
  ROOT_TIMELINE,
  applyBaseDelta,
  computeBaseDelta,
  createInvite,
  createMint,
  deserializeAddress,
  deserializeInvite,
  deserializeMint,
  deserializeRelativeMint,
  mintsEqual,
  replayTimeline,
  resolveInvite,
  serializeAddress,
  serializeInvite,
  serializeMint,
  serializeRelativeMint,
  verifyMintGroove,
} from "../../core/record/index.ts";
import {
  addressesEqual,
  centerFromLavaurs,
  modelLeafFromByte,
  tunedLeafFromBytes,
} from "../../core/address/index.ts";
import {
  PERIOD2_ALPHABET,
  alphabetFromPeriod,
  alphabetFromRootPair,
} from "../../core/tuning/index.ts";
import { bytesFromWord, serializeWord, wordFromBytes } from "../../core/codec/index.ts";
import {
  createTimelineBall,
  defaultCellBits,
  findEraNear,
  inTimelineBall,
  intersectTimelines,
  timelineBallsEqual,
} from "../../core/time/index.ts";
import {
  exactPeriod,
  findPrimitiveInArc,
  isValidRootPair,
  tipLadderPair,
} from "../../core/combinatorics/index.ts";

describe("record v4: factorized address wire codec (area-codes)", () => {
  it("round-trips model leaf, center, and deeply tuned leaf (ADDRESS_VERSION = 1, RECORD_VERSION = 4)", () => {
    expect(ADDRESS_VERSION).toBe(1);
    expect(RECORD_VERSION).toBe(4);

    const leaf = modelLeafFromByte(0x41);
    expect(addressesEqual(deserializeAddress(serializeAddress(leaf)), leaf)).toBe(true);

    const center = centerFromLavaurs(3, 0);
    expect(addressesEqual(deserializeAddress(serializeAddress(center)), center)).toBe(true);

    const bases = [PERIOD2_ALPHABET, alphabetFromPeriod(3, 0), alphabetFromPeriod(5, 0)];
    const deep = tunedLeafFromBytes(Uint8Array.of(0x41, 0x42), bases);
    const wire = serializeAddress(deep);
    const decoded = deserializeAddress(wire);
    expect(addressesEqual(decoded, deep)).toBe(true);
    expect(decoded.bases.length).toBe(3);

    const flatWire = serializeWord(deep.word);
    expect(wire.length).toBeLessThan(flatWire.length);
  });
});

describe("record v4: identity-free Mint molecules |p, a⟩, Prüfer TimelineBall Invite, & O(1) Relative Deltas", () => {
  it("Mint molecule carries zero timeline/owner tag, verifies groove + Prüfer polarizer, and round-trips", () => {
    const bases = [PERIOD2_ALPHABET, alphabetFromPeriod(3, 0)];
    const place = tunedLeafFromBytes(Uint8Array.of(0x41), bases);
    const aliceLens = createTimelineBall(3n, 1n);

    // CRT-coupled AP-jump at tighter L_search = 9 (protocol default at p ~ 10^6 is L = 5)
    const era = findEraNear(place, 1000000n, { cellBits: 9, timeline: aliceLens });
    expect(era).not.toBeNull();
    expect(defaultCellBits(era!.cell.p)).toBe(5);
    expect(inTimelineBall(era!.cell.p, aliceLens)).toBe(true);

    // Identity-free Mint molecule `|p, a⟩`: no timeline tag on the molecule!
    const mint = createMint({ p: era!.cell.p, place });
    expect("timeline" in mint).toBe(false);

    const check = verifyMintGroove(mint, { timeline: aliceLens });
    expect(check.consistent).toBe(true);
    expect(check.inTimeline).toBe(true);
    expect(check.cell.cellBits).toBe(5);
    expect(check.matchedDepth).toBeGreaterThanOrEqual(9);
    expect(check.withinBVRegime).toBe(true);

    // Opposite 3-adic fork polarizer rejects this molecule
    const forkB = createTimelineBall(3n, 2n);
    const wrongFork = verifyMintGroove(mint, { timeline: forkB });
    expect(wrongFork.inTimeline).toBe(false);
    expect(wrongFork.consistent).toBe(false);

    const wire = serializeMint(mint);
    const decoded = deserializeMint(wire);
    expect(mintsEqual(decoded, mint)).toBe(true);
    expect(verifyMintGroove(decoded, { timeline: aliceLens }).consistent).toBe(true);

    // Wire compression: v4 Mint drops timeline tag completely -> even smaller than v3!
    const addrWire = serializeAddress(place);
    expect(wire.length).toBeLessThan(addrWire.length + 8);
  });

  it("Prüfer polarizer replays an unordered multi-container stream & separates disjoint forks (zero prev, zero tag)", () => {
    const aliceFork = createTimelineBall(3n, 1n);
    const forkB = createTimelineBall(3n, 2n);
    const p2 = PERIOD2_ALPHABET;
    const p3Rabbit = alphabetFromPeriod(3, 0);
    const p3Airplane = alphabetFromPeriod(3, 1);

    // Explode "abcdefagbhc" across root M, P2, P3 Rabbit, and P3 Airplane on Alice's Prüfer fork U(1, 3)
    const sequence = "abcdefagbhc";
    const containers = [[], [p2], [p3Rabbit], [p3Airplane]];

    const mints = [];
    let cursorP = 1000n;
    for (let i = 0; i < sequence.length; i++) {
      const ch = sequence.charCodeAt(i);
      const bases = containers[i % containers.length]!;
      const place = bases.length === 0 ? modelLeafFromByte(ch) : tunedLeafFromBytes(Uint8Array.of(ch), bases);
      const era = findEraNear(place, cursorP, { timeline: aliceFork });
      expect(era).not.toBeNull();
      const mint = createMint({ p: era!.cell.p, place });
      mints.push(mint);
      cursorP = era!.cell.p + 1n;
    }

    // Add noise molecule on strictly disjoint fork U(2, 3)
    const noisePlace = modelLeafFromByte(0x58); // 'X'
    const noiseEra = findEraNear(noisePlace, 1200n, { timeline: forkB })!;
    const noiseMint = createMint({ p: noiseEra.cell.p, place: noisePlace });

    // Shuffle delivery order (simulating unordered gossip!) and round-trip wire bytes
    const shuffledWire = [...mints, noiseMint]
      .reverse()
      .map((m) => deserializeMint(serializeMint(m)));

    const replayedAlice = replayTimeline(shuffledWire, aliceFork);
    expect(replayedAlice.length).toBe(sequence.length);

    const recovered = replayedAlice
      .map((e) => String.fromCharCode(bytesFromWord(e.mint.place.modelWord)[0]!))
      .join("");
    expect(recovered).toBe(sequence);

    // Disjoint fork B sees ONLY the noise molecule!
    const replayedB = replayTimeline(shuffledWire, forkB);
    expect(replayedB.length).toBe(1);
    expect(bytesFromWord(replayedB[0]!.mint.place.modelWord)[0]).toBe(0x58);
  });

  it("Alice invites Bob with a Prüfer lens from cosmic depth (p > 10^25); Bob resolves from 0 & meets via CRT", () => {
    const bases = [PERIOD2_ALPHABET, alphabetFromPeriod(3, 0), PERIOD2_ALPHABET];
    const galaxy = tunedLeafFromBytes(Uint8Array.of(0x5a, 0xc3), bases);
    const aliceLens = createTimelineBall(3n, 1n);
    const bobLens = createTimelineBall(5n, 2n);
    const meetingLens = intersectTimelines(aliceLens, bobLens)!; // U(7, 15)

    const era = findEraNear(galaxy, 10n ** 25n, { timeline: aliceLens });
    expect(era).not.toBeNull();

    const invite = createInvite({ timeline: aliceLens, p: era!.cell.p, place: galaxy });
    const wire = serializeInvite(invite);

    const received = deserializeInvite(wire);
    const resolved = resolveInvite(received);

    expect(resolved.inGroove).toBe(true);
    expect(resolved.inTimeline).toBe(true);
    expect(resolved.withinBVRegime).toBe(true);
    expect(resolved.matchedDepth).toBeGreaterThanOrEqual(defaultCellBits(received.p));
    expect(addressesEqual(resolved.address, galaxy)).toBe(true);
    expect(timelineBallsEqual(received.timeline, aliceLens)).toBe(true);

    // Bob mints a synchronous CRT meeting molecule visible to BOTH Alice's and Bob's polarizers!
    const meetingEra = findEraNear(resolved.address, received.p + 1n, { timeline: meetingLens });
    expect(meetingEra).not.toBeNull();
    const meetingMint = createMint({ p: meetingEra!.cell.p, place: resolved.address });
    expect(verifyMintGroove(meetingMint, { timeline: aliceLens }).consistent).toBe(true);
    expect(verifyMintGroove(meetingMint, { timeline: bobLens }).consistent).toBe(true);
  });

  it("root #0Timeline mint supports Genesis tick p = 2 and zero-tag wire header", () => {
    const place = modelLeafFromByte(0x00);
    const mint = createMint({ p: 2n, place });
    const wire = serializeMint(mint);
    expect(wire[0]).toBe(4); // RECORD_VERSION
    expect(wire[1]).toBe(2); // p = 2n directly after version byte (zero timeline byte!)
    const res = verifyMintGroove(mint, { timeline: ROOT_TIMELINE });
    expect(res.consistent).toBe(true);
    expect(res.matchedDepth).toBeGreaterThanOrEqual(8);
  });

  it("anchor-relative Mint framing achieves O(1) constant wire bytes at nesting depth 64", () => {
    const p2 = PERIOD2_ALPHABET;
    const p3 = alphabetFromPeriod(3, 1);
    const anchorBases = Array.from({ length: 64 }, (_, i) => (i % 2 === 0 ? p2 : p3));

    const placeSame = tunedLeafFromBytes(Uint8Array.of(0x41), anchorBases);
    const era = findEraNear(placeSame, 1000003n)!;
    const mintSame = createMint({ p: era.cell.p, place: placeSame });

    const fullWire = serializeMint(mintSame);
    const relWire = serializeRelativeMint(mintSame, anchorBases);
    expect(relWire[0]).toBe(RELATIVE_MINT_TAG);
    // Standalone v4 wire is O(d) (~400+ bytes at depth 64), while relative frame is O(1) (~20 bytes)!
    expect(fullWire.length).toBeGreaterThan(350);
    expect(relWire.length).toBeLessThan(28);

    const decodedSame = deserializeRelativeMint(relWire, anchorBases);
    expect(mintsEqual(decodedSame, mintSame)).toBe(true);

    // Sibling hop (pop 1, push 1) also round-trips cleanly in O(1) bytes!
    const siblingBases = [...anchorBases.slice(0, -1), alphabetFromPeriod(3, 0)];
    const delta = computeBaseDelta(anchorBases, siblingBases);
    expect(delta.popCount).toBe(1);
    expect(delta.pushBases.length).toBe(1);
    expect(applyBaseDelta(anchorBases, delta).length).toBe(64);

    const placeSib = tunedLeafFromBytes(Uint8Array.of(0x42), siblingBases);
    const sibEra = findEraNear(placeSib, era.cell.p + 1n)!;
    const mintSib = createMint({ p: sibEra.cell.p, place: placeSib });
    const relSibWire = serializeRelativeMint(mintSib, anchorBases);
    expect(relSibWire.length).toBeLessThan(35);
    expect(mintsEqual(deserializeRelativeMint(relSibWire, anchorBases), mintSib)).toBe(true);
  });
});

describe("record v4: core anti-spoofing security invariants", () => {
  it("Vector #1: rejects composite ticks and ticks < 2 on create, verify, and wire decode", () => {
    const place = modelLeafFromByte(0x41);
    const validEra = findEraNear(place, 1000n);
    expect(validEra).not.toBeNull();

    expect(() => createMint({ p: 1n, place })).toThrow();
    expect(() => createMint({ p: 0n, place })).toThrow();
    expect(() => createMint({ p: 561n, place })).toThrow();
    expect(() => createInvite({ p: 1729n, place })).toThrow();

    // Tampered wire bytes: replace prime tick p in a valid serialized v4 Mint with composite 9
    // Layout: [version=4 (1B), varUint(p), addressBody...]
    const goodMint = createMint({ p: validEra!.cell.p, place });
    const wire = serializeMint(goodMint);
    const pStart = 1;
    let pEnd = pStart;
    while ((wire[pEnd]! & 0x80) !== 0) pEnd++;
    pEnd++;
    const forged = new Uint8Array(pStart + 1 + (wire.length - pEnd));
    forged.set(wire.subarray(0, pStart), 0);
    forged[pStart] = 9; // composite!
    forged.set(wire.subarray(pEnd), pStart + 1);

    expect(() => deserializeMint(forged)).toThrow(/prime/);
  });

  it("Vector #2: rejects invalid Prüfer lenses (even Q, non-coprime r, mismatched Invite tick)", () => {
    const place = modelLeafFromByte(0x41);
    const era = findEraNear(place, 1000n, { timeline: createTimelineBall(3n, 1n) })!;

    expect(() => createTimelineBall(2n, 1n)).toThrow(/odd/);
    expect(() => createTimelineBall(0n, 0n)).toThrow(/>= 1/);
    expect(() => createTimelineBall(9n, 3n)).toThrow(/coprime/);

    // Invite whose prime p lies in U(1, 3) cannot claim lens U(2, 3)
    expect(() =>
      createInvite({ timeline: createTimelineBall(3n, 2n), p: era.cell.p, place }),
    ).toThrow(/does not lie in Prüfer timeline/);

    // Wire Invite with non-canonical varUint modulus
    const badInviteWire = Uint8Array.from([
      RECORD_VERSION,
      0x81, 0x00, // non-canonical varUint for Q=1
      0x02,
      0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0x80,
    ]);
    expect(() => deserializeInvite(badInviteWire)).toThrow(/non-canonical varUint/);
  });

  it("Vector #3: rejects fake non-Lavaurs Alphabets in alphabetFromRootPair and wire decode", () => {
    expect(() => alphabetFromRootPair("000", "111")).toThrow(/Lavaurs/);
    expect(() => alphabetFromRootPair("001", "110")).toThrow(/Lavaurs/);
    expect(() => alphabetFromRootPair("0101", "1010")).toThrow(/Lavaurs/);
    expect(() => alphabetFromRootPair("10", "01")).toThrow(/Lavaurs/);

    const forgedAddr = Uint8Array.from([
      1, // ADDRESS_VERSION
      2, // tuned-leaf
      0, 0, 0, 1, // 1 base
      0, 0, 0, 3, // period = 3
      0x00, // B0 = "000"
      0xe0, // B1 = "111"
      0, 0, 0, 1, // preperiod = 1
      0, 0, 0, 1, // period = 1
      0x80, // bits = "10"
    ]);
    expect(() => deserializeAddress(forgedAddr)).toThrow(/Lavaurs/);
  });

  it("Vector #4: protocol-pinned L(p) has zero wire field and rejects legacy v2/v3 version bytes", () => {
    const place = modelLeafFromByte(0x41);
    const era = findEraNear(place, 1000n, { cellBits: 4 });
    expect(era).not.toBeNull();
    const mint = createMint({ p: era!.cell.p, place });
    expect("cellBits" in mint).toBe(false);
    const wire = serializeMint(mint);
    const badVer2 = Uint8Array.from(wire);
    badVer2[0] = 2;
    expect(() => deserializeMint(badVer2)).toThrow(/unsupported mint version/);
    const badVer3 = Uint8Array.from(wire);
    badVer3[0] = 3;
    expect(() => deserializeMint(badVer3)).toThrow(/unsupported mint version/);
  });
});

describe("M6 Phase 6A: pure-bigint local primitive minibrot finder (F2)", () => {
  it("findPrimitiveInArc locates certified primitive minibrots in wide and narrow arcs (upper & lower half-plane)", () => {
    const arcs: Array<[bigint, bigint, bigint, bigint]> = [
      [1n, 8n, 1n, 2n],
      [1n, 2n, 7n, 8n],
      [24n, 100n, 26n, 100n],
      [130n, 512n, 132n, 512n],
      [380n, 512n, 382n, 512n],
    ];

    for (const [nLo, dLo, nHi, dHi] of arcs) {
      const lo = { num: nLo, den: dLo };
      const hi = { num: nHi, den: dHi };
      const pair = findPrimitiveInArc(lo, hi, { maxPeriod: 28 });
      expect(pair, `arc (${nLo}/${dLo}, ${nHi}/${dHi})`).not.toBeNull();

      const [a, b] = pair!;
      expect(a.num * lo.den > lo.num * a.den).toBe(true);
      expect(b.num * hi.den < hi.num * b.den).toBe(true);

      const p = exactPeriod(a.num, a.den);
      const denP = (1n << BigInt(p)) - 1n;
      const b0 = ((a.num * denP) / a.den).toString(2).padStart(p, "0");
      const b1 = ((b.num * denP) / b.den).toString(2).padStart(p, "0");
      expect(isValidRootPair(b0, b1)).toBe(true);
      const alpha = alphabetFromRootPair(b0, b1);

      const localAscii = tunedLeafFromBytes(new TextEncoder().encode("A"), [alpha]);
      const localEmoji = tunedLeafFromBytes(new TextEncoder().encode("π"), [alpha]);
      expect(localAscii.bases.length).toBe(1);
      expect(localEmoji.bases.length).toBe(1);
    }
  });

  it("tipLadderPair approaches arbitrary terminated dyadic tips with certified root pairs", () => {
    const tips = [
      wordFromBytes(Uint8Array.of(0x41)),
      wordFromBytes(Uint8Array.of(0x00)),
      wordFromBytes(Uint8Array.of(0xff)),
    ];

    for (const tip of tips) {
      const pair = tipLadderPair(tip, 2);
      expect(pair).not.toBeNull();
      const [a, b] = pair!;
      const p = exactPeriod(a.num, a.den);
      const denP = (1n << BigInt(p)) - 1n;
      const b0 = ((a.num * denP) / a.den).toString(2).padStart(p, "0");
      const b1 = ((b.num * denP) / b.den).toString(2).padStart(p, "0");
      expect(isValidRootPair(b0, b1)).toBe(true);
    }
  });
});
