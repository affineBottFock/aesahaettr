/**
 * Pure-integer Macro/Micro Lightcone views (promoted from Milestone 3 into core/time).
 *
 * Zero IEEE floats, zero external deps.
 *
 * Inside any coarse Macro `GrooveCell` [cell.lo, cell.hi] of width 2^{-L}
 * (on `#0Timeline` or tuned onto a branch `#nTimeline`), `#userLand` can resolve
 * two complementary micro layers on demand:
 *
 *   1. Exact Micro (`resolveExactMicro`):
 *      Exact integer containment of a factorized `Address` (`bases · modelWord`),
 *      its matched bit-reversed prefix depth `L*(p, modelWord)` (zero wire cost),
 *      whether `cell.bases` matches `target.bases`, and exact flat vs. factorized bit counts.
 *
 *   2. Perceptual Micro (`resolvePerceptualMicro`):
 *      Exact pure-integer Mandelbrot wake catalog (Lavaurs pairs up to `maxPeriod`),
 *      identifying the narrowest home wake containing `cell.seedTip`, all low-period
 *      wakes strictly contained inside `[cell.lo, cell.hi]`, and the midpoint's
 *      kneading sequence + Schleicher internal-address periods.
 */

import {
  type Address,
  basesEqual,
  expandedBitLengthBigInt,
  totalBasePeriodBigInt,
} from "../address/index.ts";
import {
  type AngledStep,
  angledInternalAddress,
  formatAngledAddress,
  internalAddressFromKneading,
  kneadingSequence,
  lavaursPairsThrough,
  wordFromRational,
} from "../combinatorics/index.ts";
import { type Alphabet } from "../tuning/index.ts";
import {
  type Rational,
  type Word,
  bitLength,
  compareWords,
  toRational,
} from "../word/index.ts";
import {
  type GrooveCell,
  MAX_CELL_BITS,
  defaultCellBits,
  matchedPrefixDepth,
} from "./phi.ts";
import { inGroove } from "./nav.ts";

export type PureWakeEntry = {
  readonly id: string;
  readonly period: number;
  readonly pairIndex: number;
  readonly loRat: Rational;
  readonly hiRat: Rational;
  readonly loWord: Word;
  readonly hiWord: Word;
  /** Exact rational wake width `hiRat - loRat`. */
  readonly widthRat: Rational;
  readonly angledAddress: readonly AngledStep[];
  readonly internalAddress: string;
};

function compareRational(a: Rational, b: Rational): number {
  const left = a.num * b.den;
  const right = b.num * a.den;
  return left < right ? -1 : left > right ? 1 : 0;
}

function subRational(hi: Rational, lo: Rational): Rational {
  return {
    num: hi.num * lo.den - lo.num * hi.den,
    den: hi.den * lo.den,
  };
}

const wakeCatalogCache = new Map<number, readonly PureWakeEntry[]>();

/**
 * Pure-integer Lavaurs wake catalog through `maxPeriod` (cached per `maxPeriod`).
 * Uses exact `Rational` / `Word` comparisons only — zero floats.
 */
export function buildPureWakeCatalog(maxPeriod = 7): readonly PureWakeEntry[] {
  if (!Number.isSafeInteger(maxPeriod) || maxPeriod < 2) {
    throw new Error("maxPeriod must be an integer >= 2");
  }
  const hit = wakeCatalogCache.get(maxPeriod);
  if (hit) return hit;

  const byPeriod = lavaursPairsThrough(maxPeriod);
  const wakes: PureWakeEntry[] = [];
  for (let p = 2; p <= maxPeriod; p++) {
    const pairs = byPeriod.get(p) ?? [];
    for (let idx = 0; idx < pairs.length; idx++) {
      const [loRat, hiRat] = pairs[idx]!;
      const loWord = wordFromRational(loRat);
      const hiWord = wordFromRational(hiRat);
      const widthRat = subRational(hiRat, loRat);
      const angledAddress = angledInternalAddress(loRat, p);
      wakes.push({
        id: `p${p}#${idx}`,
        period: p,
        pairIndex: idx,
        loRat,
        hiRat,
        loWord,
        hiWord,
        widthRat,
        angledAddress,
        internalAddress: formatAngledAddress(angledAddress),
      });
    }
  }
  wakeCatalogCache.set(maxPeriod, wakes);
  return wakes;
}

export type PerceptualMicroResult = {
  /** Narrowest wake strictly containing `cell.seedTip`, or `null` if outside all wakes <= maxPeriod. */
  readonly homeWake: PureWakeEntry | null;
  /** Lowest-period (then widest) wake strictly contained inside `[cell.lo, cell.hi]`, or `null`. */
  readonly lowestContainedWake: PureWakeEntry | null;
  /** All wakes up to `maxPeriod` strictly contained in `[cell.lo, cell.hi]`. */
  readonly containedWakes: readonly PureWakeEntry[];
  /** All wakes up to `maxPeriod` strictly containing `cell.seedTip` (narrowest first). */
  readonly containingWakes: readonly PureWakeEntry[];
  /** Count of wakes partially overlapping `[cell.lo, cell.hi]` without containment. */
  readonly overlappingCount: number;
  /** Kneading sequence prefix of `cell.seedTip` of length `kneadingLen`. */
  readonly midpointKneading: string;
  /** Schleicher internal-address period prefix derived from `midpointKneading`. */
  readonly midpointInternalPeriods: readonly number[];
};

export type PerceptualMicroOptions = {
  /** Highest Lavaurs period to include (default 7). */
  readonly maxPeriod?: number;
  /** Length of midpoint kneading prefix (default 12). */
  readonly kneadingLen?: number;
  /** Optional prebuilt catalog (avoids cache lookup if caller shares one). */
  readonly catalog?: readonly PureWakeEntry[];
};

/**
 * Perceptual Micro Lightcone view inside `cell` (100% pure integer, depth-independent):
 * classifies Mandelbrot wakes up to `maxPeriod` and extracts midpoint kneading/Schleicher periods.
 *
 * When `cell.bases` is shallow (`Π period <= 8`), classifies against the global root-M wake
 * catalog using tuned endpoints; for deeper containers, operates directly in the active
 * container's local straightened model frame (`cell.modelLo`, `cell.modelHi`, `cell.modelSeedTip`)
 * so arbitrarily deep nesting (depth 100+) runs in O(1) with zero flat expansion!
 */
export function resolvePerceptualMicro(
  cell: GrooveCell,
  opts: PerceptualMicroOptions = {},
): PerceptualMicroResult {
  const maxPeriod = opts.maxPeriod ?? 7;
  const kneadingLen = opts.kneadingLen ?? 12;
  const catalog = opts.catalog ?? buildPureWakeCatalog(maxPeriod);

  const useGlobalExpanded =
    cell.bases.length === 0 || totalBasePeriodBigInt(cell.bases) <= 8n;
  const lo = useGlobalExpanded ? cell.lo : cell.modelLo;
  const hi = useGlobalExpanded ? cell.hi : cell.modelHi;
  const mid = useGlobalExpanded ? cell.seedTip : cell.modelSeedTip;

  const contained: PureWakeEntry[] = [];
  const containing: PureWakeEntry[] = [];
  let overlappingCount = 0;

  for (const w of catalog) {
    if (compareWords(lo, w.loWord) <= 0 && compareWords(w.hiWord, hi) <= 0) {
      contained.push(w);
    } else if (compareWords(w.loWord, mid) < 0 && compareWords(mid, w.hiWord) < 0) {
      containing.push(w);
    } else if (compareWords(w.loWord, hi) < 0 && compareWords(lo, w.hiWord) < 0) {
      overlappingCount++;
    }
  }

  // Sort contained: lowest period first, then widest rational wake
  contained.sort((a, b) => a.period - b.period || compareRational(b.widthRat, a.widthRat));
  // Sort containing: narrowest wake first (deepest home wake)
  containing.sort((a, b) => compareRational(a.widthRat, b.widthRat) || b.period - a.period);

  const midRat = toRational(mid);
  const midpointKneading = kneadingSequence(midRat, { length: kneadingLen });
  const midpointInternalPeriods = internalAddressFromKneading(midpointKneading);

  return {
    homeWake: containing[0] ?? null,
    lowestContainedWake: contained[0] ?? null,
    containedWakes: contained,
    containingWakes: containing,
    overlappingCount,
    midpointKneading,
    midpointInternalPeriods,
  };
}

export type ExactMicroResult = {
  readonly address: Address;
  /** True iff `target.bases` matches `cell.bases` exactly. */
  readonly sameTimeline: boolean;
  /** True iff `inGroove(cell, target)` holds (exact integer containment). */
  readonly contained: boolean;
  /** Exact matched bit-reversed prefix depth `L*(cell.p, target.modelWord)`. */
  readonly matchedDepth: number;
  /** Surplus precision bits beyond protocol default `L*(p, place) - defaultCellBits(p)`. */
  readonly surplusBitsOverDefault: number;
  /** Factorized model word bit length (`preperiod + period`). */
  readonly modelBits: number;
  /** Expanded flat word bit length (clamped to MAX_SAFE_INTEGER if huge; see `flatBitsBigInt`). */
  readonly flatBits: number;
  /** Exact expanded flat word bit length as `bigint` (computed in O(depth), zero expansion). */
  readonly flatBitsBigInt: bigint;
  /** Number of co-landing mates in the co-landing set. */
  readonly mateCount: number;
};

/**
 * Exact Micro Lightcone view for a specific factorized `Address` inside `cell`:
 * verifies exact containment, container match, and zero-wire-cost matched prefix depth `L*`
 * in O(depth + L) with ZERO flat expansion!
 */
export function resolveExactMicro(
  cell: GrooveCell,
  target: Address,
  maxDepthBits: number = MAX_CELL_BITS,
): ExactMicroResult {
  const sameTimeline = basesEqual(cell.bases, target.bases);
  const contained = sameTimeline && inGroove(cell, target);
  const matchedDepth = matchedPrefixDepth(cell.p, target.modelWord, maxDepthBits, {
    assumePrime: true,
  });
  const surplusBitsOverDefault = matchedDepth - defaultCellBits(cell.p);
  const flatBitsBigInt = expandedBitLengthBigInt(target);
  const flatBits =
    flatBitsBigInt > BigInt(Number.MAX_SAFE_INTEGER)
      ? Number.MAX_SAFE_INTEGER
      : Number(flatBitsBigInt);
  return {
    address: target,
    sameTimeline,
    contained,
    matchedDepth,
    surplusBitsOverDefault,
    modelBits: bitLength(target.modelWord),
    flatBits,
    flatBitsBigInt,
    mateCount: target.modelMates.length,
  };
}
