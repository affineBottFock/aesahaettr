/**
 * Half-dimension binding Φ v2 (`bitrev-dyadic`) and tuned branch `#nTimeline` grooves.
 *
 * Pure integer / pure dyadic — zero IEEE floats, zero irrationals, zero `δ`.
 *
 * Φ v2 laws (spec/laws.md §9–§12):
 *   - Tick is a prime bigint `p >= 2` directly (verified by `isPrimeBigInt(p)`).
 *   - Genesis tick `p = 2` maps to `cellIndex = 0n` (all-zero prefix `"0".repeat(L)`).
 *   - Odd prime `p >= 3`: top-`L`-bit cell index is the bit-reversal of the lowest `L`
 *     bits of `m = (p - 1) >> 1`:
 *       Φ_L(p) = rev_L((p - 1) / 2) in [0, 2^L - 1].
 *   - Strictly prefix-nested across L: Φ_{L2}(p) ⊂ Φ_{L1}(p) whenever L2 > L1.
 *   - Protocol-pinned default cell width (0 bytes on wire):
 *       defaultCellBits(p) = clamp(bitLength(p) >> 2, 4, 12)
 *     which stays inside the Bombieri-Vinogradov equidistribution regime (2^{L+1} << sqrt(p)).
 *   - On any spatial branch (`bases.length > 0`), the branch `#nTimeline` groove is
 *       tune(Φ_L(p), bases)
 *     where every Alphabet in `bases` is a validated Lavaurs characteristic root pair.
 */

import {
  type Word,
  bitAt,
  compareWords,
  toRational,
  wordFromBitString,
} from "../word/index.ts";
import { type Alphabet, tune } from "../tuning/index.ts";
import { bigintBitLength, isPrimeBigInt } from "./primes.ts";

/** Current binding Φ convention version (see spec/conventions.md). */
export const PHI_VERSION = 2 as const;

/** Lower safety bound for in-memory custom `cellBits` (prevents trivial L=0/1 inflation). */
export const MIN_CELL_BITS = 2 as const;

/** Upper bound for in-memory custom `cellBits`. */
export const MAX_CELL_BITS = 32 as const;

/** Protocol-pinned Bombieri-Vinogradov schedule bounds for `defaultCellBits(p)`. */
export const DEFAULT_MIN_CELL_BITS = 4 as const;
export const DEFAULT_MAX_CELL_BITS = 12 as const;

export function assertValidCellBits(cellBits: number): void {
  if (!Number.isSafeInteger(cellBits) || cellBits < MIN_CELL_BITS || cellBits > MAX_CELL_BITS) {
    throw new Error(
      `cellBits must be an integer in [${MIN_CELL_BITS}, ${MAX_CELL_BITS}], got ${cellBits}`,
    );
  }
}

export function assertPrimeTick(p: bigint): void {
  if (!isPrimeBigInt(p)) {
    throw new Error(`tick p=${p} must be a prime integer >= 2`);
  }
}

/**
 * Protocol-pinned Bombieri-Vinogradov default cell width schedule (v2):
 *   L_default(p) = clamp(floor(bitLength(p) / 4), 4, 12).
 * Pure deterministic function of `p` alone — 0 bytes on the wire.
 */
export function defaultCellBits(p: bigint): number {
  if (p < 2n) throw new Error("tick p must be >= 2");
  const raw = bigintBitLength(p) >> 2;
  if (raw < DEFAULT_MIN_CELL_BITS) return DEFAULT_MIN_CELL_BITS;
  if (raw > DEFAULT_MAX_CELL_BITS) return DEFAULT_MAX_CELL_BITS;
  return raw;
}

/**
 * Advisory check: true iff `Q * 2^{L+1} <= sqrt(p)` (i.e. `Q^2 * 2^{2(L+1)} <= p`),
 * indicating that the CRT-coupled AP modulus `q = Q * 2^{L+1}` lies inside the
 * Bombieri-Vinogradov equidistribution regime.
 */
export function isWithinBVRegime(
  p: bigint,
  cellBits: number,
  timelineModulus: bigint = 1n,
): boolean {
  if (p < 2n || timelineModulus < 1n) return false;
  const q = timelineModulus << BigInt(cellBits + 1);
  return q * q <= p;
}

/** Reverse the lowest `bits` bits of non-negative bigint `val`. */
export function reverseLowBits(val: bigint, bits: number): bigint {
  let out = 0n;
  let v = val;
  for (let i = 0; i < bits; i++) {
    out = (out << 1n) | (v & 1n);
    v >>= 1n;
  }
  return out;
}

/**
 * Compute Φ_L(p) = top-L-bit cell index in [0, 2^L - 1] for prime tick p >= 2.
 *   - p = 2 (Genesis tick) -> 0n
 *   - odd prime p >= 3     -> reverseLowBits((p - 1n) >> 1n, cellBits)
 *
 * Set `opts.assumePrime = true` only for internal callers that already verified `isPrimeBigInt(p)`.
 */
export function bitrevCellIndex(
  p: bigint,
  cellBits: number,
  opts: { readonly assumePrime?: boolean } = {},
): bigint {
  assertValidCellBits(cellBits);
  if (!opts.assumePrime) assertPrimeTick(p);
  if (p === 2n) return 0n;
  return reverseLowBits((p - 1n) >> 1n, cellBits);
}

/**
 * A macro groove cell produced by Φ_L(p), optionally tuned into a branch `#nTimeline`.
 *
 * On `#0Timeline` (`bases = []`):
 *   - Model interval is [cellIndex / 2^cellBits, (cellIndex + 1) / 2^cellBits)
 *   - `lo` = .modelPrefix(0), `hi` = .modelPrefix(1)
 *   - `seedTip` = .modelPrefix 1 (0) (midpoint landmark)
 *
 * On a branch `#nTimeline` (`bases.length > 0`):
 *   - `lo` = tune(.modelPrefix(0), bases)
 *   - `hi` = tune(.modelPrefix(1), bases)
 *   - `seedTip` = tune(.modelPrefix 1 (0), bases)
 */
export type GrooveCell = {
  /** Prime tick p >= 2 on `#0Timeline` (and dilated onto `bases`). */
  readonly p: bigint;
  /** Coarse cell width L (bits). */
  readonly cellBits: number;
  /** Top-L-bit cell index Φ_L(p) in [0, 2^L - 1]. */
  readonly cellIndex: bigint;
  /** Model dyadic prefix string of length `cellBits` (MSB-first). */
  readonly modelPrefix: string;
  /** Tuning base chain (`[]` = #0Timeline; non-empty = spatial container). */
  readonly bases: readonly Alphabet[];
  /** Unexpanded lower bound `.modelPrefix(0)` in the active container's model frame. */
  readonly modelLo: Word;
  /** Unexpanded upper bound `.modelPrefix(1)` in the active container's model frame. */
  readonly modelHi: Word;
  /** Unexpanded midpoint landmark `.modelPrefix 1 (0)` in the active container's model frame. */
  readonly modelSeedTip: Word;
  /** Lazy lower bound of the cell (tuned through `bases` on demand only). */
  readonly lo: Word;
  /** Lazy upper bound of the cell (tuned through `bases` on demand only). */
  readonly hi: Word;
  /** Lazy midpoint landmark `.modelPrefix 1 (0)` (tuned through `bases` on demand only). */
  readonly seedTip: Word;
};

function tuneChain(w: Word, bases: readonly Alphabet[]): Word {
  let cur = w;
  for (const A of bases) cur = tune(cur, A);
  return cur;
}

/**
 * Evaluate Φ_L(p) in O(L) with ZERO eager expansion across `bases`.
 *
 * The unexpanded model bounds (`modelLo`, `modelHi`, `modelSeedTip`) are always computed
 * immediately; flat root-M `lo`, `hi`, `seedTip` expand lazily only if explicitly accessed.
 */
export function grooveCell(
  p: bigint,
  cellBits: number = defaultCellBits(p),
  bases: readonly Alphabet[] = [],
  opts: { readonly assumePrime?: boolean } = {},
): GrooveCell {
  const cellIndex = bitrevCellIndex(p, cellBits, opts);
  const modelPrefix = cellIndex.toString(2).padStart(cellBits, "0");

  // Exact combinatorial endpoints of the model dyadic cell [k/2^L, (k+1)/2^L]:
  //   lower = .modelPrefix (0)
  //   upper = .modelPrefix (1)   (stays strictly inside the wake after tuning!)
  //   mid   = .modelPrefix 1 (0) (canonical terminated tip at cell midpoint)
  const modelLo = wordFromBitString(cellBits, 1, modelPrefix + "0");
  const modelHi = wordFromBitString(cellBits, 1, modelPrefix + "1");
  const modelMid = wordFromBitString(cellBits + 1, 1, modelPrefix + "10");

  if (bases.length === 0) {
    return {
      p,
      cellBits,
      cellIndex,
      modelPrefix,
      bases,
      modelLo,
      modelHi,
      modelSeedTip: modelMid,
      lo: modelLo,
      hi: modelHi,
      seedTip: modelMid,
    };
  }

  let cachedLo: Word | null = null;
  let cachedHi: Word | null = null;
  let cachedSeed: Word | null = null;

  return {
    p,
    cellBits,
    cellIndex,
    modelPrefix,
    bases,
    modelLo,
    modelHi,
    modelSeedTip: modelMid,
    get lo(): Word {
      if (cachedLo === null) cachedLo = tuneChain(modelLo, bases);
      return cachedLo;
    },
    get hi(): Word {
      if (cachedHi === null) cachedHi = tuneChain(modelHi, bases);
      return cachedHi;
    },
    get seedTip(): Word {
      if (cachedSeed === null) cachedSeed = tuneChain(modelMid, bases);
      return cachedSeed;
    },
  };
}

/**
 * Pure O(L) model-frame containment check (zero tuning expansion!):
 * checks whether unexpanded `modelWord` lies in `[cellIndex / 2^L, (cellIndex + 1) / 2^L)`
 * (or closed `[cellIndex / 2^L, (cellIndex + 1) / 2^L]` when `closedUpper` is true, matching
 * tuned `.modelPrefix(1)` upper endpoint monotonicity).
 */
export function modelWordInGrooveCell(
  cell: GrooveCell,
  modelWord: Word,
  closedUpper = cell.bases.length > 0,
): boolean {
  const r = toRational(modelWord);
  const den = 1n << BigInt(cell.cellBits);
  const left = cell.cellIndex * r.den;
  const mid = r.num * den;
  const right = (cell.cellIndex + 1n) * r.den;
  return closedUpper ? left <= mid && mid <= right : left <= mid && mid < right;
}

/**
 * Check whether an angle `w` lies inside the interval of `cell`.
 *
 * On `#0Timeline`: half-open `[k / 2^L, (k + 1) / 2^L)` (exact rational comparison).
 * On a tuned container: closed `[cell.lo, cell.hi]` (note: `inGroove(cell, address)` uses
 * `modelWordInGrooveCell` directly in O(L) without ever triggering flat expansion!).
 */
export function wordInGrooveCell(cell: GrooveCell, w: Word): boolean {
  if (cell.bases.length === 0) {
    return modelWordInGrooveCell(cell, w, false);
  }
  return compareWords(cell.lo, w) <= 0 && compareWords(w, cell.hi) <= 0;
}

/** Extract the first `L` binary digits of a canonical Word (repeating period as needed). */
export function wordPrefixBits(w: Word, L: number): string {
  if (L < 0) throw new Error("L must be >= 0");
  let out = "";
  for (let i = 0; i < L; i++) {
    const idx = i < w.preperiod ? i : w.preperiod + ((i - w.preperiod) % w.period);
    out += bitAt(w, idx) === 1 ? "1" : "0";
  }
  return out;
}

/** Parse an L-bit binary string into its bigint cell index. */
export function prefixBitsToIndex(prefix: string): bigint {
  let out = 0n;
  for (let i = 0; i < prefix.length; i++) {
    out = (out << 1n) | (prefix[i] === "1" ? 1n : 0n);
  }
  return out;
}

/**
 * Compute the exact longest matched prefix depth `L*(p, modelWord)` (up to `maxBits`)
 * between the infinite bit-reversed stream of `p` (`p = 2` -> `000...`, odd `p >= 3` ->
 * bit-reversed `(p - 1) >> 1` followed by zeros) and `modelWord`'s binary digits.
 *
 * Because `bitrev-dyadic` is strictly prefix-nested, an observer can inspect `L*`
 * at observation time with ZERO extra wire bytes: core groove validity holds iff
 * `matchedPrefixDepth(p, place.modelWord) >= defaultCellBits(p)` (for canonical tips).
 */
export function matchedPrefixDepth(
  p: bigint,
  modelWord: Word,
  maxBits: number = MAX_CELL_BITS,
  opts: { readonly assumePrime?: boolean } = {},
): number {
  if (!opts.assumePrime) assertPrimeTick(p);
  if (!Number.isSafeInteger(maxBits) || maxBits < 0) {
    throw new Error("maxBits must be a non-negative integer");
  }
  const m = p === 2n ? 0n : (p - 1n) >> 1n;
  let depth = 0;
  for (let i = 0; i < maxBits; i++) {
    const pBit = Number((m >> BigInt(i)) & 1n);
    const wIdx =
      i < modelWord.preperiod
        ? i
        : modelWord.preperiod + ((i - modelWord.preperiod) % modelWord.period);
    const wBit = bitAt(modelWord, wIdx);
    if (pBit !== wBit) break;
    depth++;
  }
  return depth;
}
