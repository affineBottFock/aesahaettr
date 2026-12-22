import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  PERIOD2_ALPHABET,
  ROOT_TIMELINE,
  addressFromModelWord,
  alphabetFromPeriod,
  bitrevCellIndex,
  createInvite,
  createMint,
  createTimelineBall,
  defaultCellBits,
  findEraNear,
  nextPrime,
  resolveInvite,
  serializeInvite,
  serializeMint,
  verifyMintGroove,
  wordFromBitString,
  wordFromBytes,
} from "../../core/index.ts";
import { AesaWasmVerifier, WASM_ROOT_TIMELINE } from "../../bend/wasm-verifier.ts";

const BUILD_WASM_PATH = resolve(process.cwd(), "bend/.build/aesa-verifier.wasm");
const DIST_WASM_PATH = resolve(process.cwd(), "bend/wasm/aesa-verifier.wasm");
const WASM_PATH = existsSync(BUILD_WASM_PATH) ? BUILD_WASM_PATH : DIST_WASM_PATH;
const HAS_WASM = existsSync(WASM_PATH);

describe.skipIf(!HAS_WASM)("Standalone zero-import aesa-verifier.wasm (Bend 2 -> wasm32)", () => {
  const wasmBytes = HAS_WASM ? readFileSync(WASM_PATH) : new Uint8Array(0);

  it("has ZERO external WebAssembly imports (100% freestanding, offline, zero-host)", () => {
    const info = AesaWasmVerifier.inspectModule(wasmBytes);
    expect(info.imports).toEqual([]);
    const exportNames = info.exports.map((e) => e.name);
    expect(exportNames).toContain("memory");
    expect(exportNames).toContain("wasm_in_ptr");
    expect(exportNames).toContain("wasm_out_ptr");
    expect(exportNames).toContain("wasm_verify_mint");
    expect(exportNames).toContain("wasm_verify_invite");
    expect(exportNames).toContain("wasm_verify_batch");
    expect(exportNames).toContain("wasm_last_error");
  });

  it("verifies small, nested, forged-Lavaurs, out-of-timeline, cosmic > 2^81, composite, and truncated wires with 100% parity against TS", () => {
    const verifier = AesaWasmVerifier.fromBytesSync(wasmBytes);
    const p3 = alphabetFromPeriod(3, 0);
    const basilica = PERIOD2_ALPHABET;
    const timeline = createTimelineBall(15n, 7n); // p ≡ 7 (mod 15)

    // 1. Valid #0Timeline mint
    const place0 = addressFromModelWord(
      "model-leaf",
      wordFromBytes(new TextEncoder().encode("AESA-WASM-V4")),
      [],
    );
    const era0 = findEraNear(place0, 1000000n);
    expect(era0).not.toBeNull();
    const mint0 = createMint({ p: era0!.cell.p, place: place0 });
    const wire0 = serializeMint(mint0);
    const ts0 = verifyMintGroove(mint0);
    const w0 = verifier.verifyMintWire(wire0, WASM_ROOT_TIMELINE);
    expect(w0.ok).toBe(true);
    if (w0.ok) {
      expect(w0.p).toBe(mint0.p);
      expect(w0.cellBits).toBe(ts0.cell.cellBits);
      expect(w0.cellIndex).toBe(ts0.cell.cellIndex);
      expect(w0.isPrime).toBe(true);
      expect(w0.basesValid).toBe(true);
      expect(w0.inGroove).toBe(true);
      expect(w0.inTimeline).toBe(true);
      expect(w0.consistent).toBe(ts0.consistent);
      expect(w0.matchedPrefixDepth).toBe(ts0.matchedDepth);
      expect(w0.withinBVRegime).toBe(ts0.withinBVRegime);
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
    const wNested = verifier.verifyMintWire(wireNested, { Q: timeline.modulus, r: timeline.residue });
    expect(wNested.ok).toBe(true);
    if (wNested.ok) {
      expect(wNested.p).toBe(mintNested.p);
      expect(wNested.isPrime).toBe(true);
      expect(wNested.basesValid).toBe(true);
      expect(wNested.inGroove).toBe(true);
      expect(wNested.inTimeline).toBe(true);
      expect(wNested.consistent).toBe(true);
      expect(wNested.matchedPrefixDepth).toBe(tsNested.matchedDepth);
      expect(wNested.withinBVRegime).toBe(tsNested.withinBVRegime);
    }

    // Same mint checked against a disjoint timeline ball ⟨15, 11| MUST fail inTimeline!
    const wWrongTL = verifier.verifyMintWire(wireNested, { Q: 15n, r: 11n });
    expect(wWrongTL.ok).toBe(true);
    if (wWrongTL.ok && wNested.ok) {
      // Q is unchanged, so even the BV advisory should agree here.
      expect(wWrongTL).toEqual({ ...wNested, inTimeline: false, consistent: false });
      const root = verifier.verifyMintWire(wireNested, WASM_ROOT_TIMELINE);
      const { withinBVRegime: _advisory, ...rest } = wNested;
      expect(root).toMatchObject(rest);
    }

    // 3. Forged Lavaurs root pair directly mutated in wire bytes -> basesValid = false!
    const forgedBaseWire = Uint8Array.from(wireNested);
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
    const wForgedBase = verifier.verifyMintWire(forgedBaseWire, { Q: timeline.modulus, r: timeline.residue });
    expect(wForgedBase.ok).toBe(true);
    if (wForgedBase.ok) {
      expect(wForgedBase.isPrime).toBe(true);
      expect(wForgedBase.basesValid).toBe(false);
      expect(wForgedBase.consistent).toBe(false);
    }

    // 4. Cosmic > 2^81 prime mint (exercises full Baillie-PSW Strong Lucas inside WASM!)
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
    const wCosmic = verifier.verifyMintWire(wireCosmic, WASM_ROOT_TIMELINE);
    expect(wCosmic.ok).toBe(true);
    if (wCosmic.ok) {
      expect(wCosmic.p).toBe(pCosmic);
      expect(wCosmic.isPrime).toBe(true);
      expect(wCosmic.basesValid).toBe(true);
      expect(wCosmic.inGroove).toBe(true);
      expect(wCosmic.consistent).toBe(true);
      expect(wCosmic.matchedPrefixDepth).toBe(tsCosmic.matchedDepth);
    }

    // 5. Carmichael composite spoof (p = 561 = 3 * 11 * 17)
    const baseWire = serializeMint(createMint({ p: 563n, place: place0 }));
    const compositeWire = Uint8Array.from(baseWire);
    compositeWire[1] = 0xb1; // p = 561
    const wComp = verifier.verifyMintWire(compositeWire, WASM_ROOT_TIMELINE);
    expect(wComp.ok).toBe(true);
    if (wComp.ok) {
      expect(wComp.p).toBe(561n);
      expect(wComp.isPrime).toBe(false);
      expect(wComp.consistent).toBe(false);
    }

    // 6. Corrupted / bad version wire -> clean VErr decode error
    const badVer = Uint8Array.from(wire0);
    badVer[0] = 3;
    const wErr = verifier.verifyMintWire(badVer, WASM_ROOT_TIMELINE);
    expect(wErr.ok).toBe(false);
    if (!wErr.ok) {
      expect(wErr.errorCode).toBeGreaterThan(0);
    }
  });

  it("verifies v4 handshake invites end-to-end inside WASM", () => {
    const verifier = AesaWasmVerifier.fromBytesSync(wasmBytes);
    const timeline = createTimelineBall(15n, 7n);
    const nestedPlace = addressFromModelWord(
      "tuned-leaf",
      wordFromBytes(new TextEncoder().encode("wasm-invite")),
      [PERIOD2_ALPHABET, alphabetFromPeriod(3, 0)],
    );
    const era = findEraNear(nestedPlace, 10000000n, { timeline });
    expect(era).not.toBeNull();
    const invite = createInvite({ timeline, p: era!.cell.p, place: nestedPlace });
    const inviteWire = serializeInvite(invite);
    const tsInvite = resolveInvite(invite);

    const wInvite = verifier.verifyInviteWire(inviteWire);
    expect(wInvite.ok).toBe(true);
    if (wInvite.ok) {
      expect(wInvite.p).toBe(invite.p);
      expect(wInvite.isPrime).toBe(true);
      expect(wInvite.basesValid).toBe(true);
      expect(wInvite.inGroove).toBe(true);
      expect(wInvite.inTimeline).toBe(tsInvite.inTimeline);
      expect(wInvite.consistent).toBe(tsInvite.inGroove);
      expect(wInvite.matchedPrefixDepth).toBe(tsInvite.matchedDepth);
    }
  });

  it("verifies a 1,024-molecule mixed batch inside WASM and benchmarks throughput", () => {
    const verifier = AesaWasmVerifier.fromBytesSync(wasmBytes);
    const wires: Uint8Array[] = [];
    let expectedValid = 0;
    let expectedInvalid = 0;
    let expectedDecodeErr = 0;

    // Pre-generate 16 distinct valid grooves and replicate/mutate across 1,024 molecules
    const baseValidWires: Uint8Array[] = [];
    for (let k = 0; k < 16; k++) {
      const place = addressFromModelWord(
        "model-leaf",
        wordFromBytes(new Uint8Array([0x10 + k, 0xaa, 0x55, k * 7])),
        [],
      );
      const era = findEraNear(place, 1000000n + BigInt(k) * 100000n);
      expect(era).not.toBeNull();
      baseValidWires.push(serializeMint(createMint({ p: era!.cell.p, place })));
    }

    for (let i = 0; i < 1024; i++) {
      if (i % 64 === 63) {
        wires.push(new Uint8Array([3, 1, 2])); // bad magic -> decodeErr
        expectedDecodeErr++;
        continue;
      }
      const w = Uint8Array.from(baseValidWires[i % baseValidWires.length]!);
      if (i % 16 === 7) {
        // Flip prime bit -> composite -> invalid
        w[1] = w[1]! ^ 0x01;
        expectedInvalid++;
      } else {
        expectedValid++;
      }
      wires.push(w);
    }

    const t0 = performance.now();
    const stats = verifier.verifyBatchWire(wires, { Q: ROOT_TIMELINE.modulus, r: ROOT_TIMELINE.residue });
    const dt = performance.now() - t0;

    expect(stats.total).toBe(1024);
    expect(stats.valid).toBe(expectedValid);
    expect(stats.invalid).toBe(expectedInvalid);
    expect(stats.decodeErr).toBe(expectedDecodeErr);
    expect(verifier.lastError).toBe(0);
    console.log(
      `[WASM batch] 1,024 molecules verified in ${dt.toFixed(1)} ms (${((1024 / dt) * 1000).toFixed(0)} mol/s, linearMem=${(verifier.memoryBytes / (1024 * 1024)).toFixed(1)} MiB)`,
    );
  }, 60000);
});
