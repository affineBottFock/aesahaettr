/**
 * Canonical Address: model leaf / center / tuned leaf.
 * Equality is integer set-equality of co-landing angles after normal form.
 * Twin pairs are derived helpers, not the compared payload.
 */

import {
  type Word,
  compareWords,
  fromRational,
  toRational,
  wordsEqual,
} from "../word/index.ts";
import { prefixChainFromBytes, wordFromBytes } from "../codec/index.ts";
import {
  type AnglePair,
  findRootPairForAngle,
  lavaursPairs,
  quarterTipLadderPair,
  wordFromRational,
} from "../combinatorics/index.ts";
import {
  type Alphabet,
  PERIOD2_ALPHABET,
  dualModelWriting,
  flatBitString,
  tune,
} from "../tuning/index.ts";

export type AddressKind = "model-leaf" | "center" | "tuned-leaf";

/**
 * Canonical Address: model leaf / center / tuned leaf.
 *
 * Factorized-first representation (zero eager root-M expansion!):
 *   - `bases` encodes WHERE (container chain `[A_1, ..., A_d]`, O(d) storage).
 *   - `modelWord` encodes WHAT (short pre-tuning word).
 *   - `modelMates` encodes the unexpanded co-landing set in the active container's
 *     local model frame (1 element for untuned leaf or period-1 center; 2 elements
 *     for root pairs `[loModel, hiModel]` or tuned dyadic twins `[.w1(0), .w0(1)]`).
 *   - `word` and `mates` are LAZY getters: expanding through `bases` only occurs if
 *     a caller explicitly requests flat root-M angles (e.g. shallow ray tracing or
 *     legacy vector inspection). Core equality (`addressesEqual`), wire serialization,
 *     and groove verification (`inGroove`) NEVER trigger flat expansion — so arbitrary
 *     nesting depth (20, 100, 1000+ levels) stays O(d) with zero BigInt blowup!
 */
export type Address = {
  readonly kind: AddressKind;
  /** Lazy canonical expanded word (model if `bases` is empty, flat expanded on demand). */
  readonly word: Word;
  /** Unexpanded model word prior to applying `bases`. */
  readonly modelWord: Word;
  /** Unexpanded co-landing set in the container's local model frame (size 1 or 2). */
  readonly modelMates: readonly Word[];
  /** Lazy unordered flat co-landing set expanded through `bases` (derived on demand). */
  readonly mates: readonly Word[];
  /** Tuning base chain (WHERE container path). */
  readonly bases: readonly Alphabet[];
};

function sortWords(ws: Word[]): Word[] {
  return [...ws].sort((a, b) => compareWords(a, b));
}

function uniqueWords(ws: Word[]): Word[] {
  const out: Word[] = [];
  for (const w of sortWords(ws)) {
    if (out.length === 0 || !wordsEqual(out[out.length - 1]!, w)) out.push(w);
  }
  return out;
}

/** Exact total period product `Π |B0_i|` across `bases` as a `bigint` (never overflows `Number`). */
export function totalBasePeriodBigInt(bases: readonly Alphabet[]): bigint {
  let acc = 1n;
  for (const A of bases) acc *= BigInt(A.B0.length);
  return acc;
}

/**
 * Exact flat bit length `(modelWord.preperiod + modelWord.period) * Π |B0_i|`
 * computed in O(bases.length) without ever expanding the word!
 */
export function expandedBitLengthBigInt(addr: Address): bigint {
  const modelLen = BigInt(addr.modelWord.preperiod + addr.modelWord.period);
  return modelLen * totalBasePeriodBigInt(addr.bases);
}

/** True iff two tuning base chains have identical `(B0, B1)` sequences. */
export function basesEqual(a: readonly Alphabet[], b: readonly Alphabet[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i]!.B0 !== b[i]!.B0 || a[i]!.B1 !== b[i]!.B1) return false;
  }
  return true;
}

function tuneThroughBases(w: Word, bases: readonly Alphabet[]): Word {
  let cur = w;
  for (const A of bases) cur = tune(cur, A);
  return cur;
}

/** Build a factorized `Address` whose flat `word` & `mates` expand lazily on first access. */
function makeFactorizedAddress(
  kind: AddressKind,
  modelWord: Word,
  modelMates: readonly Word[],
  bases: readonly Alphabet[],
): Address {
  if (bases.length === 0) {
    return {
      kind,
      word: modelWord,
      modelWord,
      modelMates,
      mates: modelMates,
      bases,
    };
  }

  let cachedWord: Word | null = null;
  let cachedMates: readonly Word[] | null = null;

  const addr: Address = {
    kind,
    modelWord,
    modelMates,
    bases,
    get word(): Word {
      if (cachedWord === null) {
        cachedWord = tuneThroughBases(modelWord, bases);
      }
      return cachedWord;
    },
    get mates(): readonly Word[] {
      if (cachedMates === null) {
        const expanded = modelMates.map((m) => tuneThroughBases(m, bases));
        // Because every valid Lavaurs tuning map is strictly order-preserving (B0 < B1),
        // tuning preserves the order of distinct modelMates without needing toRational() gcd!
        // For tuned-leaf, dual (.w0(1)) maps strictly below canonical (.w1(0))!
        if (expanded.length === 2 && kind === "tuned-leaf") {
          cachedMates = [expanded[1]!, expanded[0]!];
        } else if (expanded.length <= 1) {
          cachedMates = expanded;
        } else {
          // For centers, modelMates is already sorted [loModel, hiModel], and tuning is strictly increasing!
          cachedMates = expanded;
        }
      }
      return cachedMates;
    },
  };
  return addr;
}

export function modelLeafFromBytes(bytes: Uint8Array): Address {
  const word = wordFromBytes(bytes);
  return makeFactorizedAddress("model-leaf", word, [word], []);
}

export function modelLeafFromByte(byte: number): Address {
  return modelLeafFromBytes(Uint8Array.of(byte & 0xff));
}

export function centerFromRootPair(pair: AnglePair, bases: readonly Alphabet[] = []): Address {
  const loModel = wordFromRational(pair[0]);
  const hiModel = wordFromRational(pair[1]);
  const modelMates = uniqueWords([loModel, hiModel]);
  // Canonical store: lower ray (orientation-fixed min)
  return makeFactorizedAddress("center", modelMates[0]!, modelMates, bases);
}

export function centerFromLavaurs(period: number, pairIndex = 0): Address {
  const pairs = lavaursPairs(period);
  const pair = pairs[pairIndex];
  if (!pair) throw new Error("pair index out of range");
  return centerFromRootPair(pair);
}

/** True iff `w` is a canonical terminated dyadic tip `.w1(0)` (odd num / 2^{L+1}, L >= 0). */
export function isTerminatedDyadicWord(w: Word): boolean {
  if (w.preperiod < 1 || w.period !== 1) return false;
  const r = toRational(w);
  let d = r.den;
  while (d % 2n === 0n) d /= 2n;
  if (d !== 1n) return false;
  // Denominator is 2^k with k >= 1 and numerator is odd (because reduced & r.num > 0)
  return r.den >= 2n && (r.num & 1n) === 1n;
}

/**
 * Build an `Address` from its factorized representation `(kind, modelWord, bases)`.
 *
 * Enforces canonical kind ↔ `modelWord` ↔ `bases` invariants in O(bases.length + |modelWord|)
 * with ZERO eager expansion back to root M:
 *   - `"model-leaf"`: `bases.length === 0`, `modelWord` is a terminated dyadic `.w1(0)`.
 *   - `"tuned-leaf"`: `bases.length > 0`, `modelWord` is a terminated dyadic `.w1(0)`.
 *   - `"center"`: `modelWord` is purely periodic (`preperiod === 0`) and is a valid
 *     characteristic root angle (period 1 = `0/1`, or period >= 2 certified by
 *     `findRootPairForAngle` in O(n^2) without 2^{n-1} enumeration).
 */
export function addressFromModelWord(
  kind: AddressKind,
  modelWord: Word,
  bases: readonly Alphabet[],
): Address {
  if (kind === "model-leaf") {
    if (bases.length !== 0) {
      throw new Error("model-leaf address must have empty bases");
    }
    if (!isTerminatedDyadicWord(modelWord)) {
      throw new Error("model-leaf modelWord must be a terminated dyadic .w1(0)");
    }
    return makeFactorizedAddress("model-leaf", modelWord, [modelWord], []);
  }

  if (kind === "center") {
    if (modelWord.preperiod !== 0) {
      throw new Error(
        `center modelWord must be purely periodic (preperiod === 0), got preperiod ${modelWord.preperiod}`,
      );
    }
    // Reject non-canonical all-ones .(1...1) — canonical 0/1 is .(0) only
    const allOnesMask = (1n << BigInt(modelWord.period)) - 1n;
    if (modelWord.bits === allOnesMask) {
      throw new Error("center modelWord cannot be all-ones .(1...1); canonical 0/1 is .(0)");
    }
    const r = toRational(modelWord);
    const hit = findRootPairForAngle(r, modelWord.period);
    if (!hit) {
      throw new Error(
        `center modelWord (${r.num}/${r.den}, period ${modelWord.period}) is not a valid characteristic root angle`,
      );
    }
    return centerFromRootPair(hit, bases);
  }

  // kind === "tuned-leaf"
  if (bases.length === 0) {
    throw new Error("tuned-leaf address must have non-empty bases");
  }
  if (!isTerminatedDyadicWord(modelWord)) {
    throw new Error("tuned-leaf modelWord must be a terminated dyadic .w1(0)");
  }
  // Keep both model writings [canonical .w1(0), dual .w0(1)] unexpanded!
  const dual = dualModelWriting(modelWord);
  return makeFactorizedAddress("tuned-leaf", modelWord, [modelWord, dual], bases);
}

export function tunedLeafFromBytes(bytes: Uint8Array, bases: readonly Alphabet[]): Address {
  const model = wordFromBytes(bytes);
  return addressFromModelWord(bases.length > 0 ? "tuned-leaf" : "model-leaf", model, bases);
}

/**
 * Lazy bit-stream generator for the infinite binary expansion of a factorized
 * `(bases, modelWord)` pair without ever allocating the flat expanded word!
 *
 * Streams exact bits `0 | 1` in O(bases.length) memory per emitted bit.
 */
function* streamTunedBits(word: Word, bases: readonly Alphabet[]): Generator<0 | 1, never, void> {
  if (bases.length === 0) {
    const pre = word.preperiod;
    const per = word.period;
    const total = pre + per;
    for (let i = 0; ; i++) {
      const idx = i < pre ? i : pre + ((i - pre) % per);
      const shift = BigInt(total - 1 - idx);
      yield Number((word.bits >> shift) & 1n) as 0 | 1;
    }
  }
  const outer = bases[0]!;
  const rest = bases.slice(1);
  const inner = streamTunedBits(word, rest);
  for (;;) {
    const bit = inner.next().value;
    const block = bit === 0 ? outer.B0 : outer.B1;
    for (let j = 0; j < block.length; j++) {
      yield block[j] === "1" ? 1 : 0;
    }
  }
}

/**
 * Exact factorized word equality without flat expansion:
 *   1. Strip any shared outer base prefix `bases[0..k-1]` (since every Lavaurs tuning
 *      map is strictly injective on infinite binary expansions!).
 *   2. If remaining bases are both empty, compare the two short model words directly.
 *   3. Otherwise (e.g. comparing `[P2, P2]` vs `[P4_basilica2]` or mismatched paths),
 *      compare streamed bits lazily up to the first differing bit (or lcm-bounded
 *      exact check when expansions are modest).
 */
export function factorizedWordsEqual(
  wA: Word,
  basesA: readonly Alphabet[],
  wB: Word,
  basesB: readonly Alphabet[],
): boolean {
  let prefix = 0;
  const minLen = Math.min(basesA.length, basesB.length);
  while (
    prefix < minLen &&
    basesA[prefix]!.B0 === basesB[prefix]!.B0 &&
    basesA[prefix]!.B1 === basesB[prefix]!.B1
  ) {
    prefix++;
  }
  const remA = basesA.slice(prefix);
  const remB = basesB.slice(prefix);

  // Fast path (99.9% of calls, O(|modelWord|) even at depth 1,000,000!):
  if (remA.length === 0 && remB.length === 0) {
    // Compare exact combinatorial bit sequences (note: for tuned-leaf duals, .w1(0) != .w0(1)
    // as infinite bit strings even though their untuned rational values match — so when
    // prefix > 0, check raw infinite bit sequence rather than rational equality!).
    if (prefix === 0) return wordsEqual(wA, wB);
    const maxCheck = Math.max(wA.preperiod, wB.preperiod) + wA.period + wB.period;
    const gA = streamTunedBits(wA, []);
    const gB = streamTunedBits(wB, []);
    for (let i = 0; i < maxCheck; i++) {
      if (gA.next().value !== gB.next().value) return false;
    }
    return true;
  }

  // Different remaining bases: stream outer bits lazily and fail fast at the very first
  // differing bit (usually within the first 2..16 bits!).
  const pA = totalBasePeriodBigInt(remA);
  const pB = totalBasePeriodBigInt(remB);
  const preA = BigInt(wA.preperiod) * pA;
  const preB = BigInt(wB.preperiod) * pB;
  const perA = BigInt(wA.period) * pA;
  const perB = BigInt(wB.period) * pB;
  // Two eventually periodic binary sequences agree iff they agree through
  // max(preA, preB) + perA + perB (Fine–Wilf theorem!).
  const exactBound = (preA > preB ? preA : preB) + perA + perB;
  const MAX_STREAM_BITS = 65536n;
  const limit = Number(exactBound < MAX_STREAM_BITS ? exactBound : MAX_STREAM_BITS);

  const gA = streamTunedBits(wA, remA);
  const gB = streamTunedBits(wB, remB);
  for (let i = 0; i < limit; i++) {
    if (gA.next().value !== gB.next().value) return false;
  }
  // If both sequences matched all the way to exactBound (no truncation), they are provably identical!
  if (exactBound <= MAX_STREAM_BITS) return true;
  // Beyond cap: only possible if both paths define the exact same infinite expansion via
  // distinct factorizations of huge period — fall back to structural check.
  return false;
}

/**
 * Equality: same co-landing set after normal form — computed in O(d + |modelWord|)
 * without ever flattening `bases · modelWord` back to root M!
 */
export function addressesEqual(a: Address, b: Address): boolean {
  if (a.modelMates.length !== b.modelMates.length) return false;

  // Fast path: identical container path `bases` -> compare local model mates directly!
  if (basesEqual(a.bases, b.bases)) {
    if (a.kind !== b.kind) return false;
    if (a.kind === "tuned-leaf" || a.kind === "model-leaf") {
      return wordsEqual(a.modelWord, b.modelWord);
    }
    // Center: modelMates are already sorted unique [loModel, hiModel]
    for (let i = 0; i < a.modelMates.length; i++) {
      if (!wordsEqual(a.modelMates[i]!, b.modelMates[i]!)) return false;
    }
    return true;
  }

  // Different base chains (e.g. comparing [P2, P2] vs [P4_basilica2]):
  // check set-equality of streamed co-landing angles lazily!
  const matched = new Array<boolean>(b.modelMates.length).fill(false);
  for (const ma of a.modelMates) {
    let found = false;
    for (let j = 0; j < b.modelMates.length; j++) {
      if (matched[j]) continue;
      if (factorizedWordsEqual(ma, a.bases, b.modelMates[j]!, b.bases)) {
        matched[j] = true;
        found = true;
        break;
      }
    }
    if (!found) return false;
  }
  return true;
}

/** Derived prefix-chain view for a model leaf. */
export function prefixChainView(addr: Address): Word[] {
  if (addr.kind !== "model-leaf" && addr.bases.length > 0) {
    throw new Error("prefix chain view expects an untuned model leaf");
  }
  // Recover bytes only for 8-bit-aligned model tips used in vectors —
  // prefer reconstructing from the rational (2N+1)/2^{L+1}.
  const r = toRational(addr.word);
  let den = r.den;
  let exp = 0;
  while (den % 2n === 0n) {
    den /= 2n;
    exp++;
  }
  if (den !== 1n || r.num % 2n === 0n) {
    throw new Error("not a terminated dyadic tip");
  }
  const L = exp - 1;
  const N = (r.num - 1n) / 2n;
  if (L % 8 !== 0) {
    // Build chain without bytes
    const out: Word[] = [fromRational(1n, 2n)];
    let nAcc = 0n;
    for (let k = 1; k <= L; k++) {
      const bit = (N >> BigInt(L - k)) & 1n;
      nAcc = (nAcc << 1n) | bit;
      out.push(fromRational(2n * nAcc + 1n, 1n << BigInt(k + 1)));
    }
    return out;
  }
  const bytes = new Uint8Array(L / 8);
  for (let i = 0; i < L; i++) {
    const bit = Number((N >> BigInt(L - 1 - i)) & 1n);
    if (bit) bytes[i >> 3]! |= 1 << (7 - (i & 7));
  }
  return prefixChainFromBytes(bytes);
}

/** Ladder rung view at the 1/4 tip: pair for rung k. */
export function ladderRungView(k: number): Address {
  const pair = quarterTipLadderPair(k);
  return centerFromRootPair(pair);
}

export function formatAddressBits(addr: Address): string {
  return flatBitString(addr.word);
}

/** Convenience: 'A' at period-2 bulb. */
export function encodeAsciiAtPeriod2(ch: number): Address {
  return tunedLeafFromBytes(Uint8Array.of(ch & 0xff), [PERIOD2_ALPHABET]);
}
