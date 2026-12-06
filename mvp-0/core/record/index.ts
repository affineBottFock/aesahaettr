/**
 * Record layer (v0.4): Identity-free `Mint` molecules `|p, a⟩`, Prüfer `TimelineBall`
 * handshake `Invite`s `(⟨Q, r|, |p, a⟩)`, anchor-relative `O(1)` spatial delta framing,
 * and factorized `base · word` wire codec.
 *
 * Milestone 7 architectural convergence (RECORD_VERSION = 4; see `spec/laws.md` §12):
 *   - **Identity-free `Mint` molecule:** `|p, a⟩ = { version: 4, p, place }` — ZERO opaque
 *     `timeline` tag, ZERO author/owner identity on wire molecules.
 *   - **Prüfer temporal topology (`Ẑ_odd`):** observers hold a `TimelineBall` polarizer
 *     `⟨Q, r|` (`p ≡ r (mod Q)`, odd `Q >= 1n`), orthogonal to spatial `Φ_L` (`Z_2`) by CRT.
 *     One molecule `|p, a⟩` naturally participates in every Prüfer lens containing `p`
 *     (superposition + coprime CRT meetings!).
 *   - **Anchor-relative spatial deltas (`serializeRelativeMint`):** inside an active
 *     `#attentionSphere` anchored at container `anchorBases`, a mint encodes only
 *     `{ popCount, pushBases }` — O(1) wire bytes even at nesting depth 10^6!
 *   - **Handshake `Invite`:** carries `{ version: 4, timeline: TimelineBall, p, place }`
 *     so Bob receives Alice's frequency lens `⟨Q, r|` and anchor `place` once.
 *
 * Security invariants enforced locally in core (spec/laws.md §12):
 *   1. Prime tick `p`: verified by uniform 12-base MR + strong Lucas (Baillie-PSW).
 *   2. Valid Prüfer `TimelineBall` on `Invite`: odd `Q >= 1n`, `0 <= r < Q`, `gcd(r, Q) = 1`.
 *   3. Valid Lavaurs root pairs on all `place.bases` (`isValidRootPair(B0, B1)`).
 *   4. Protocol-pinned `L(p)` (0 bytes on wire): `defaultCellBits(p)`.
 *   5. Strict `AddressKind` <-> `modelWord` <-> `bases` invariants and wire DoS bounds.
 *
 * No `prev`, no DAG links, no cryptographic hashes, no `delta`, no owner IDs in `core/`.
 */

import {
  type Address,
  type AddressKind,
  addressFromModelWord,
  addressesEqual,
} from "../address/index.ts";
import { type Alphabet, alphabetFromRootPair, alphabetsEqual } from "../tuning/index.ts";
import { isValidRootPair } from "../combinatorics/index.ts";
import {
  type Word,
  bitAt,
  bitLength,
  wordFromBitString,
} from "../word/index.ts";
import {
  type GrooveCell,
  type TimelineBall,
  ROOT_TIMELINE,
  assertPrimeTick,
  assertValidTimelineBall,
  createTimelineBall,
  defaultCellBits,
  grooveCell,
  inGroove,
  inTimelineBall,
  isWithinBVRegime,
  matchedPrefixDepth,
  timelineBallsEqual,
} from "../time/index.ts";

/** Standalone factorized address wire format version (unchanged from M2). */
export const ADDRESS_VERSION = 1 as const;

/** Wire format version for Milestone 7 (v4: identity-free Mint molecules + Prüfer Invite lens + relative delta framing). */
export const RECORD_VERSION = 4 as const;

/** Wire tag for anchor-relative session mint frame (`O(1)` bytes at arbitrary depth). */
export const RELATIVE_MINT_TAG = 0x84 as const;

/** Default wire DoS safety bounds (configurable via `WireDecodeLimits`). */
export const MAX_WIRE_TIMELINE_DEPTH = 64 as const;
export const MAX_WIRE_ALPHABET_PERIOD = 512 as const;
export const MAX_WIRE_PREPERIOD = 65536 as const;
export const MAX_WIRE_PERIOD = 512 as const;
export const MAX_WIRE_VARUINT_BYTES = 64 as const; // up to ~448-bit prime ticks / Prüfer moduli

export type WireDecodeLimits = {
  readonly maxTimelineDepth?: number;
  readonly maxAlphabetPeriod?: number;
  readonly maxPreperiod?: number;
  readonly maxPeriod?: number;
  readonly maxVarUintBytes?: number;
};

type ResolvedLimits = {
  readonly maxTimelineDepth: number;
  readonly maxAlphabetPeriod: number;
  readonly maxPreperiod: number;
  readonly maxPeriod: number;
  readonly maxVarUintBytes: number;
};

function resolveLimits(limits: WireDecodeLimits = {}): ResolvedLimits {
  return {
    maxTimelineDepth: limits.maxTimelineDepth ?? MAX_WIRE_TIMELINE_DEPTH,
    maxAlphabetPeriod: limits.maxAlphabetPeriod ?? MAX_WIRE_ALPHABET_PERIOD,
    maxPreperiod: limits.maxPreperiod ?? MAX_WIRE_PREPERIOD,
    maxPeriod: limits.maxPeriod ?? MAX_WIRE_PERIOD,
    maxVarUintBytes: limits.maxVarUintBytes ?? MAX_WIRE_VARUINT_BYTES,
  };
}

export { ROOT_TIMELINE, type TimelineBall };

export function timelinesEqual(a: TimelineBall, b: TimelineBall): boolean {
  return timelineBallsEqual(a, b);
}

function assertValidBases(bases: readonly Alphabet[]): void {
  for (let i = 0; i < bases.length; i++) {
    const A = bases[i]!;
    if (!isValidRootPair(A.B0, A.B1)) {
      throw new Error(
        `base alphabet at index ${i} (${A.B0}, ${A.B1}) is not a valid Lavaurs root pair`,
      );
    }
  }
}

/**
 * Canonical Mint molecule (v4): `|p, a⟩ = { version: 4, p, place }`.
 * Identity-free: no `timeline` tag, no owner/author ID, no `prev`, no hash, no `delta`, no `cellBits`.
 */
export type Mint = {
  readonly version: typeof RECORD_VERSION;
  /** Prime tick p >= 2 on `#0Timeline` (membership in any Prüfer lens `⟨Q, r|` is `p % Q === r`). */
  readonly p: bigint;
  /** Factorized combinatorial place (`bases · modelWord`). */
  readonly place: Address;
};

/**
 * Cross-observer Handshake Invite (v4, Alice -> Bob): `{ version: 4, timeline, p, place }`.
 * Delivers Alice's Prüfer lens `⟨Q, r|` together with a landing molecule `|p, a⟩` (`p ∈ U(r, Q)`).
 */
export type Invite = {
  readonly version: typeof RECORD_VERSION;
  /** Prüfer temporal lens `U(r, Q) ⊂ Ẑ_odd` (`ROOT_TIMELINE` = `{1n, 0n}`). */
  readonly timeline: TimelineBall;
  /** Prime tick p >= 2 satisfying `p ≡ timeline.residue (mod timeline.modulus)`. */
  readonly p: bigint;
  /** Factorized combinatorial place (`bases · modelWord`). */
  readonly place: Address;
};

export type VerifyMintResult = {
  readonly cell: GrooveCell;
  /** True iff `place` lies inside `tune(Φ_{L(p)}(p), place.bases)` (and optional Prüfer lens if provided). */
  readonly consistent: boolean;
  /** True iff `mint.p` passes the provided Prüfer polarizer `⟨Q, r|` (always true for `ROOT_TIMELINE`). */
  readonly inTimeline: boolean;
  /** Exact matched prefix depth `L*(p, place.modelWord)` computed with 0 wire bytes. */
  readonly matchedDepth: number;
  /** Advisory: true iff `Q * 2^{L+1} <= sqrt(p)` (Bombieri-Vinogradov regime). */
  readonly withinBVRegime: boolean;
};

export type ResolvedInvite = {
  readonly timeline: TimelineBall;
  readonly cell: GrooveCell;
  readonly address: Address;
  /** True iff `address` lies inside `tune(Φ_{L(p)}(p), address.bases)` AND `p ∈ timeline`. */
  readonly inGroove: boolean;
  /** True iff `invite.p ≡ invite.timeline.residue (mod invite.timeline.modulus)`. */
  readonly inTimeline: boolean;
  /** Exact matched prefix depth `L*(p, address.modelWord)` computed with 0 wire bytes. */
  readonly matchedDepth: number;
  /** Advisory: true iff `Q * 2^{L+1} <= sqrt(p)`. */
  readonly withinBVRegime: boolean;
};

export function createMint(params: {
  readonly p: bigint;
  readonly place: Address;
}): Mint {
  assertPrimeTick(params.p);
  assertValidBases(params.place.bases);
  return {
    version: RECORD_VERSION,
    p: params.p,
    place: params.place,
  };
}

/**
 * Local groove-consistency verification for a v4 Mint molecule `|p, a⟩`:
 *   1. Enforces `isPrimeBigInt(mint.p)` and valid Lavaurs alphabets on `mint.place.bases`.
 *   2. Recomputes `cell = grooveCell(mint.p, defaultCellBits(mint.p), mint.place.bases)`.
 *   3. Optionally applies a Prüfer polarizer `timeline` (`inTimelineBall(mint.p, timeline)`).
 *
 * Note: proves mathematical groove consistency — NOT cryptographic authorship (spec/laws.md §13).
 */
export function verifyMintGroove(
  mint: Mint,
  opts: { readonly timeline?: TimelineBall } = {},
): VerifyMintResult {
  if (mint.version !== RECORD_VERSION) {
    throw new Error(`unsupported mint version ${String(mint.version)}`);
  }
  assertPrimeTick(mint.p);
  assertValidBases(mint.place.bases);
  const timeline = opts.timeline ?? ROOT_TIMELINE;
  assertValidTimelineBall(timeline);

  const cellBits = defaultCellBits(mint.p);
  const cell = grooveCell(mint.p, cellBits, mint.place.bases, { assumePrime: true });
  const inTimeline = inTimelineBall(mint.p, timeline);
  const consistent = inTimeline && inGroove(cell, mint.place);
  const matchedDepth = matchedPrefixDepth(mint.p, mint.place.modelWord, undefined, {
    assumePrime: true,
  });
  return {
    cell,
    consistent,
    inTimeline,
    matchedDepth,
    withinBVRegime: isWithinBVRegime(mint.p, cellBits, timeline.modulus),
  };
}

export function mintsEqual(a: Mint, b: Mint): boolean {
  return (
    a.version === b.version &&
    a.p === b.p &&
    addressesEqual(a.place, b.place)
  );
}

export function createInvite(params: {
  readonly timeline?: TimelineBall;
  readonly p: bigint;
  readonly place: Address;
}): Invite {
  assertPrimeTick(params.p);
  const timeline = params.timeline ?? ROOT_TIMELINE;
  assertValidTimelineBall(timeline);
  if (!inTimelineBall(params.p, timeline)) {
    throw new Error(
      `invite prime tick p=${params.p} does not lie in Prüfer timeline p ≡ ${timeline.residue} (mod ${timeline.modulus})`,
    );
  }
  assertValidBases(params.place.bases);
  return {
    version: RECORD_VERSION,
    timeline,
    p: params.p,
    place: params.place,
  };
}

/**
 * Bob resolves Alice's v4 Invite directly from his own 0 (zero lineage walk, zero `prev`, zero `delta`):
 * enforces all core invariants (primality, valid Prüfer lens, `p ∈ U(r, Q)`, valid Lavaurs bases),
 * recomputes `tune(Φ_{L(p)}(p), invite.place.bases)`, and returns the macro cell, place, and Prüfer lens.
 */
export function resolveInvite(invite: Invite): ResolvedInvite {
  if (invite.version !== RECORD_VERSION) {
    throw new Error(`unsupported invite version ${String(invite.version)}`);
  }
  assertPrimeTick(invite.p);
  assertValidTimelineBall(invite.timeline);
  assertValidBases(invite.place.bases);

  const cellBits = defaultCellBits(invite.p);
  const cell = grooveCell(invite.p, cellBits, invite.place.bases, { assumePrime: true });
  const inTimeline = inTimelineBall(invite.p, invite.timeline);
  const matchedDepth = matchedPrefixDepth(invite.p, invite.place.modelWord, undefined, {
    assumePrime: true,
  });
  return {
    timeline: invite.timeline,
    cell,
    address: invite.place,
    inGroove: inTimeline && inGroove(cell, invite.place),
    inTimeline,
    matchedDepth,
    withinBVRegime: isWithinBVRegime(invite.p, cellBits, invite.timeline.modulus),
  };
}

export type ReplayedMintEntry = {
  readonly mint: Mint;
  readonly verification: VerifyMintResult;
};

/**
 * Prüfer polarizer replay `Π_{Q, r}` over a bag of identity-free Mint molecules (zero `prev`):
 * selects all mints whose prime tick satisfies `p ≡ r (mod Q)`, verifies each mint's spatial
 * groove locally, optionally drops inconsistent mints (default: `onlyConsistent = true`),
 * and returns entries sorted ascending by prime tick `p`.
 */
export function replayTimeline(
  mints: readonly Mint[],
  timeline: TimelineBall = ROOT_TIMELINE,
  opts: { readonly onlyConsistent?: boolean } = {},
): ReplayedMintEntry[] {
  assertValidTimelineBall(timeline);
  const onlyConsistent = opts.onlyConsistent ?? true;
  const entries: ReplayedMintEntry[] = [];
  for (const mint of mints) {
    if (!inTimelineBall(mint.p, timeline)) continue;
    const verification = verifyMintGroove(mint, { timeline });
    if (onlyConsistent && !verification.consistent) continue;
    entries.push({ mint, verification });
  }
  entries.sort((a, b) => (a.mint.p < b.mint.p ? -1 : a.mint.p > b.mint.p ? 1 : 0));
  return entries;
}

// ---------------------------------------------------------------------------
// Anchor-Relative Spatial Base Deltas (O(1) wire bytes at arbitrary depth d!)
// ---------------------------------------------------------------------------

/**
 * Minimal path edit turning `anchorBases` into `targetBases`:
 *   1. Pop `popCount` trailing containers off `anchorBases` (to their longest common ancestor).
 *   2. Push `pushBases` onto the result.
 *
 * When minting inside an active container (`popCount = 0, pushBases = []`), the spatial
 * base delta costs just 2 bytes regardless of whether `anchorBases.length` is 1 or 1,000,000!
 */
export type BaseDelta = {
  readonly popCount: number;
  readonly pushBases: readonly Alphabet[];
};

export function computeBaseDelta(
  anchorBases: readonly Alphabet[],
  targetBases: readonly Alphabet[],
): BaseDelta {
  let shared = 0;
  const minLen = Math.min(anchorBases.length, targetBases.length);
  while (shared < minLen && alphabetsEqual(anchorBases[shared]!, targetBases[shared]!)) {
    shared++;
  }
  return {
    popCount: anchorBases.length - shared,
    pushBases: targetBases.slice(shared),
  };
}

export function applyBaseDelta(
  anchorBases: readonly Alphabet[],
  delta: BaseDelta,
): Alphabet[] {
  if (!Number.isSafeInteger(delta.popCount) || delta.popCount < 0 || delta.popCount > anchorBases.length) {
    throw new Error(
      `invalid BaseDelta popCount=${delta.popCount} for anchor depth ${anchorBases.length}`,
    );
  }
  assertValidBases(delta.pushBases);
  const prefix = anchorBases.slice(0, anchorBases.length - delta.popCount);
  return [...prefix, ...delta.pushBases];
}

// ---------------------------------------------------------------------------
// Binary wire codec (ADDRESS_VERSION = 1, RECORD_VERSION = 4 — spec/conventions.md)
// ---------------------------------------------------------------------------

class ByteWriter {
  private chunks: number[] = [];

  u8(v: number): void {
    this.chunks.push(v & 0xff);
  }

  u32(v: number): void {
    const x = v >>> 0;
    this.chunks.push((x >>> 24) & 0xff, (x >>> 16) & 0xff, (x >>> 8) & 0xff, x & 0xff);
  }

  /** Unsigned LEB128 varint for arbitrary non-negative bigint. */
  varUint(v: bigint): void {
    if (v < 0n) throw new Error("varUint requires non-negative bigint");
    let x = v;
    do {
      let byte = Number(x & 0x7fn);
      x >>= 7n;
      if (x !== 0n) byte |= 0x80;
      this.chunks.push(byte);
    } while (x !== 0n);
  }

  bytes(arr: Uint8Array): void {
    for (let i = 0; i < arr.length; i++) this.chunks.push(arr[i]!);
  }

  bitString(s: string): void {
    const byteLen = Math.ceil(s.length / 8);
    const buf = new Uint8Array(byteLen);
    for (let i = 0; i < s.length; i++) {
      if (s[i] === "1") {
        buf[i >> 3]! |= 1 << (7 - (i & 7));
      }
    }
    this.bytes(buf);
  }

  toUint8Array(): Uint8Array {
    return Uint8Array.from(this.chunks);
  }
}

class ByteReader {
  private pos = 0;
  private readonly buf: Uint8Array;

  constructor(buf: Uint8Array) {
    this.buf = buf;
  }

  get remaining(): number {
    return this.buf.length - this.pos;
  }

  u8(): number {
    if (this.pos >= this.buf.length) throw new Error("unexpected EOF reading u8");
    return this.buf[this.pos++]!;
  }

  u32(): number {
    if (this.pos + 4 > this.buf.length) throw new Error("unexpected EOF reading u32");
    const v =
      ((this.buf[this.pos]! << 24) |
        (this.buf[this.pos + 1]! << 16) |
        (this.buf[this.pos + 2]! << 8) |
        this.buf[this.pos + 3]!) >>>
      0;
    this.pos += 4;
    return v;
  }

  varUint(maxBytes: number): bigint {
    let result = 0n;
    let shift = 0n;
    let count = 0;
    for (;;) {
      if (count >= maxBytes) {
        throw new Error(`varUint exceeds max byte limit ${maxBytes}`);
      }
      const b = this.u8();
      count++;
      // Canonical LEB128: multi-byte varint must not end with a redundant 0x00 byte
      if (count > 1 && b === 0) {
        throw new Error("non-canonical varUint encoding (redundant trailing zero byte)");
      }
      result |= BigInt(b & 0x7f) << shift;
      if ((b & 0x80) === 0) return result;
      shift += 7n;
    }
  }

  readBytes(len: number): Uint8Array {
    if (len < 0 || this.pos + len > this.buf.length) {
      throw new Error("unexpected EOF reading bytes");
    }
    const slice = this.buf.subarray(this.pos, this.pos + len);
    this.pos += len;
    return slice;
  }

  readBitString(bitLen: number): string {
    const byteLen = Math.ceil(bitLen / 8);
    const bytes = this.readBytes(byteLen);
    const unusedBits = byteLen * 8 - bitLen;
    if (unusedBits > 0) {
      const mask = (1 << unusedBits) - 1;
      if ((bytes[byteLen - 1]! & mask) !== 0) {
        throw new Error("non-zero padding bits in wire bitstring");
      }
    }
    let out = "";
    for (let i = 0; i < bitLen; i++) {
      const bit = (bytes[i >> 3]! >> (7 - (i & 7))) & 1;
      out += bit ? "1" : "0";
    }
    return out;
  }
}

function writeRawWord(w: ByteWriter, word: Word): void {
  const len = bitLength(word);
  w.u32(word.preperiod);
  w.u32(word.period);
  let s = "";
  for (let i = 0; i < len; i++) s += bitAt(word, i) === 1 ? "1" : "0";
  w.bitString(s);
}

function readRawWord(r: ByteReader, lim: ResolvedLimits): Word {
  const preperiod = r.u32();
  const period = r.u32();
  if (period < 1) throw new Error("wire word period must be >= 1");
  if (preperiod > lim.maxPreperiod) {
    throw new Error(`wire word preperiod ${preperiod} exceeds limit ${lim.maxPreperiod}`);
  }
  if (period > lim.maxPeriod) {
    throw new Error(`wire word period ${period} exceeds limit ${lim.maxPeriod}`);
  }
  const bits = r.readBitString(preperiod + period);
  return wordFromBitString(preperiod, period, bits);
}

function writeBasePath(w: ByteWriter, bases: readonly Alphabet[]): void {
  w.u32(bases.length);
  for (const A of bases) {
    w.u32(A.B0.length);
    w.bitString(A.B0);
    w.bitString(A.B1);
  }
}

function readBasePath(r: ByteReader, lim: ResolvedLimits): Alphabet[] {
  const count = r.u32();
  if (count > lim.maxTimelineDepth) {
    throw new Error(`wire timeline depth ${count} exceeds limit ${lim.maxTimelineDepth}`);
  }
  const out: Alphabet[] = [];
  for (let i = 0; i < count; i++) {
    const period = r.u32();
    if (period < 2 || period > lim.maxAlphabetPeriod) {
      throw new Error(
        `wire alphabet period ${period} out of bounds [2, ${lim.maxAlphabetPeriod}]`,
      );
    }
    const b0 = r.readBitString(period);
    const b1 = r.readBitString(period);
    // alphabetFromRootPair enforces isValidRootPair(b0, b1) at the wire boundary!
    out.push(alphabetFromRootPair(b0, b1));
  }
  return out;
}

function writeTimelineBall(w: ByteWriter, ball: TimelineBall): void {
  assertValidTimelineBall(ball);
  // Compact wire shortcut: Q = 1n (#0Timeline) writes single byte 0x01 (no residue byte needed)
  w.varUint(ball.modulus);
  if (ball.modulus > 1n) {
    w.varUint(ball.residue);
  }
}

function readTimelineBall(r: ByteReader, lim: ResolvedLimits): TimelineBall {
  const modulus = r.varUint(lim.maxVarUintBytes);
  if (modulus === 1n) return ROOT_TIMELINE;
  const residue = r.varUint(lim.maxVarUintBytes);
  if (residue >= modulus) {
    throw new Error(`wire TimelineBall residue ${residue} >= modulus ${modulus}`);
  }
  return createTimelineBall(modulus, residue);
}

const KIND_TO_BYTE: Record<AddressKind, number> = {
  "model-leaf": 0,
  center: 1,
  "tuned-leaf": 2,
};

const BYTE_TO_KIND: Record<number, AddressKind> = {
  0: "model-leaf",
  1: "center",
  2: "tuned-leaf",
};

function writeFactorizedAddressBody(w: ByteWriter, addr: Address): void {
  w.u8(KIND_TO_BYTE[addr.kind]);
  writeBasePath(w, addr.bases);
  writeRawWord(w, addr.modelWord);
}

function readFactorizedAddressBody(r: ByteReader, lim: ResolvedLimits): Address {
  const kb = r.u8();
  const kind = BYTE_TO_KIND[kb];
  if (!kind) throw new Error(`unknown AddressKind byte ${kb}`);
  const bases = readBasePath(r, lim);
  const modelWord = readRawWord(r, lim);
  return addressFromModelWord(kind, modelWord, bases);
}

/**
 * Factorized address wire serialization (`ADDRESS_VERSION = 1`):
 * stores `bases · modelWord` instead of the flat expanded word.
 */
export function serializeAddress(addr: Address): Uint8Array {
  assertValidBases(addr.bases);
  const w = new ByteWriter();
  w.u8(ADDRESS_VERSION);
  writeFactorizedAddressBody(w, addr);
  return w.toUint8Array();
}

export function deserializeAddress(
  buf: Uint8Array,
  limits: WireDecodeLimits = {},
): Address {
  const lim = resolveLimits(limits);
  const r = new ByteReader(buf);
  const v = r.u8();
  if (v !== ADDRESS_VERSION) throw new Error(`unsupported address version ${v}`);
  const addr = readFactorizedAddressBody(r, lim);
  if (r.remaining !== 0) throw new Error("trailing bytes in factorized address");
  return addr;
}

/**
 * Serialize a standalone v4 Mint molecule `|p, a⟩`:
 *   `[version:u8 (4) | varUint(p) | FactorizedAddressBody(place)]`
 * Zero timeline tag, zero owner identity.
 */
export function serializeMint(mint: Mint): Uint8Array {
  if (mint.version !== RECORD_VERSION) {
    throw new Error(`unsupported mint version ${String(mint.version)}`);
  }
  assertPrimeTick(mint.p);
  assertValidBases(mint.place.bases);

  const w = new ByteWriter();
  w.u8(mint.version);
  w.varUint(mint.p);
  writeFactorizedAddressBody(w, mint.place);
  return w.toUint8Array();
}

export function deserializeMint(
  buf: Uint8Array,
  limits: WireDecodeLimits = {},
): Mint {
  const lim = resolveLimits(limits);
  const r = new ByteReader(buf);
  const v = r.u8();
  if (v !== RECORD_VERSION) throw new Error(`unsupported mint version ${v}`);
  const p = r.varUint(lim.maxVarUintBytes);
  const place = readFactorizedAddressBody(r, lim);
  if (r.remaining !== 0) throw new Error("trailing bytes in mint");
  return createMint({ p, place });
}

/**
 * Anchor-relative Mint wire serialization (`O(1)` bytes at arbitrary depth `d`!):
 *   `[tag:u8 (0x84) | varUint(p) | kind:u8 | varUint(popCount) | pushBases | modelWord]`
 *
 * Inside an active `#attentionSphere` anchored at `anchorBases`, staying in the same container
 * encodes `popCount = 0, pushBases.length = 0` — constant wire size independent of depth!
 */
export function serializeRelativeMint(
  mint: Mint,
  anchorBases: readonly Alphabet[],
): Uint8Array {
  if (mint.version !== RECORD_VERSION) {
    throw new Error(`unsupported mint version ${String(mint.version)}`);
  }
  assertPrimeTick(mint.p);
  assertValidBases(mint.place.bases);
  const delta = computeBaseDelta(anchorBases, mint.place.bases);

  const w = new ByteWriter();
  w.u8(RELATIVE_MINT_TAG);
  w.varUint(mint.p);
  w.u8(KIND_TO_BYTE[mint.place.kind]);
  w.varUint(BigInt(delta.popCount));
  w.varUint(BigInt(delta.pushBases.length));
  for (const A of delta.pushBases) {
    w.varUint(BigInt(A.B0.length));
    w.bitString(A.B0);
    w.bitString(A.B1);
  }
  writeRawWord(w, mint.place.modelWord);
  return w.toUint8Array();
}

/**
 * Decode an anchor-relative Mint frame against the session's `anchorBases`.
 * Returns the full canonical v4 `Mint` (with reconstructed `bases`, never flattened).
 */
export function deserializeRelativeMint(
  buf: Uint8Array,
  anchorBases: readonly Alphabet[],
  limits: WireDecodeLimits = {},
): Mint {
  const lim = resolveLimits(limits);
  const r = new ByteReader(buf);
  const tag = r.u8();
  if (tag !== RELATIVE_MINT_TAG) {
    throw new Error(`unsupported relative mint tag 0x${tag.toString(16)}`);
  }
  const p = r.varUint(lim.maxVarUintBytes);
  const kb = r.u8();
  const kind = BYTE_TO_KIND[kb];
  if (!kind) throw new Error(`unknown AddressKind byte ${kb}`);
  const popCountBig = r.varUint(lim.maxVarUintBytes);
  if (popCountBig > BigInt(anchorBases.length)) {
    throw new Error(
      `relative mint popCount ${popCountBig} exceeds anchor depth ${anchorBases.length}`,
    );
  }
  const pushCountBig = r.varUint(lim.maxVarUintBytes);
  if (pushCountBig > BigInt(lim.maxTimelineDepth)) {
    throw new Error(
      `relative mint pushCount ${pushCountBig} exceeds limit ${lim.maxTimelineDepth}`,
    );
  }
  const pushCount = Number(pushCountBig);
  const pushBases: Alphabet[] = [];
  for (let i = 0; i < pushCount; i++) {
    const periodBig = r.varUint(lim.maxVarUintBytes);
    const period = Number(periodBig);
    if (period < 2 || period > lim.maxAlphabetPeriod) {
      throw new Error(
        `relative mint alphabet period ${period} out of bounds [2, ${lim.maxAlphabetPeriod}]`,
      );
    }
    const b0 = r.readBitString(period);
    const b1 = r.readBitString(period);
    pushBases.push(alphabetFromRootPair(b0, b1));
  }
  const modelWord = readRawWord(r, lim);
  if (r.remaining !== 0) throw new Error("trailing bytes in relative mint");

  const fullBases = applyBaseDelta(anchorBases, {
    popCount: Number(popCountBig),
    pushBases,
  });
  const place = addressFromModelWord(kind, modelWord, fullBases);
  return createMint({ p, place });
}

/**
 * Serialize a v4 handshake Invite `(⟨Q, r|, |p, a⟩)`:
 *   `[version:u8 (4) | TimelineBall(Q, r?) | varUint(p) | FactorizedAddressBody(place)]`
 */
export function serializeInvite(invite: Invite): Uint8Array {
  if (invite.version !== RECORD_VERSION) {
    throw new Error(`unsupported invite version ${String(invite.version)}`);
  }
  assertPrimeTick(invite.p);
  assertValidTimelineBall(invite.timeline);
  if (!inTimelineBall(invite.p, invite.timeline)) {
    throw new Error(`invite p=${invite.p} not in timeline U(${invite.timeline.residue}, ${invite.timeline.modulus})`);
  }
  assertValidBases(invite.place.bases);

  const w = new ByteWriter();
  w.u8(invite.version);
  writeTimelineBall(w, invite.timeline);
  w.varUint(invite.p);
  writeFactorizedAddressBody(w, invite.place);
  return w.toUint8Array();
}

export function deserializeInvite(
  buf: Uint8Array,
  limits: WireDecodeLimits = {},
): Invite {
  const lim = resolveLimits(limits);
  const r = new ByteReader(buf);
  const v = r.u8();
  if (v !== RECORD_VERSION) throw new Error(`unsupported invite version ${v}`);
  const timeline = readTimelineBall(r, lim);
  const p = r.varUint(lim.maxVarUintBytes);
  const place = readFactorizedAddressBody(r, lim);
  if (r.remaining !== 0) throw new Error("trailing bytes in invite");
  return createInvite({ timeline, p, place });
}
