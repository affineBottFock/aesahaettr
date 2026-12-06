/**
 * Local groove consistency check & O(ln p) AP-jump temporal navigation.
 *
 * Reminder (spec/laws.md §13):
 *   `inGroove` verifies mathematical groove consistency — NOT cryptographic authorship.
 *
 * AP-jump inversion (bitrev-dyadic):
 *   To land in model prefix `r` of width `L`, odd primes `p >= 3` must satisfy:
 *     rev_L((p - 1) / 2) = r  <=>  p ≡ 2 * rev_L(r) + 1  (mod 2^{L+1}).
 *   Stepping candidates by +/- 2^{L+1} and checking `isPrimeBigInt(p)` finds a prime
 *   in ~0.5 * ln(p) primality tests, completely independent of 2^L, at ANY cosmic depth
 *   (e.g. p ~ 10^30+) with zero prime sieve.
 */

import { type Address, basesEqual } from "../address/index.ts";
import { type Word } from "../word/index.ts";
import { type Alphabet } from "../tuning/index.ts";
import { isPrimeBigInt } from "./primes.ts";
import {
  type TimelineBall,
  ROOT_TIMELINE,
  assertValidTimelineBall,
  combineWithDyadicGroove,
  inTimelineBall,
} from "./prufer.ts";
import {
  type GrooveCell,
  assertValidCellBits,
  defaultCellBits,
  grooveCell,
  modelWordInGrooveCell,
  prefixBitsToIndex,
  reverseLowBits,
  wordInGrooveCell,
  wordPrefixBits,
} from "./phi.ts";

/**
 * True iff at least one co-landing ray of `address` lies inside `cell`.
 *
 * Fast-path monotonicity theorem (O(L), zero flat expansion at arbitrary nesting depth!):
 * Every valid Lavaurs tuning substitution `T_A` (`0 ↦ B0`, `1 ↦ B1`, `B0 < B1`) is
 * strictly order-preserving on binary expansions. Therefore, when `cell.bases` and
 * `address.bases` match,
 *   `T_bases(modelLo) <= T_bases(w) <= T_bases(modelHi)  <=>  modelLo <= w <= modelHi`
 * holds identically for every unexpanded mate `w` in `address.modelMates`!
 */
export function inGroove(cell: GrooveCell, address: Address): boolean {
  if (basesEqual(cell.bases, address.bases)) {
    const closedUpper = cell.bases.length > 0;
    if (modelWordInGrooveCell(cell, address.modelWord, closedUpper)) return true;
    for (const m of address.modelMates) {
      if (modelWordInGrooveCell(cell, m, closedUpper)) return true;
    }
    return false;
  }
  // Cross-base comparison (rare: cell and address belong to different containers)
  if (wordInGrooveCell(cell, address.word)) return true;
  for (const m of address.mates) {
    if (wordInGrooveCell(cell, m)) return true;
  }
  return false;
}

export type EraSearchDirection = "forward" | "backward";

export type EraSearchOptions = {
  /**
   * Spatial container tuning chain.
   * Defaults to `target.bases` when `target` is an `Address`, or `[]` when `target` is a `Word`.
   */
  readonly bases?: readonly Alphabet[];
  /**
   * Optional Prüfer temporal lens `U(r, Q) ⊂ Ẑ_odd` (default `ROOT_TIMELINE = {1n, 0n}`).
   * Coupled orthogonally with `Φ_L` via CRT (`step = Q * 2^{L+1}`), so every returned
   * prime tick satisfies BOTH `p ≡ r (mod Q)` and `Φ_L(p) = targetPrefix`.
   */
  readonly timeline?: TimelineBall;
  /**
   * Target cell width `L`. Defaults to `defaultCellBits(pStart)`.
   * Note: because `bitrev-dyadic` is strictly prefix-nested, any `#userLand` search at
   * tighter `L_search >= defaultCellBits(p)` automatically passes protocol verification
   * at `defaultCellBits(p)` with zero wire metadata.
   */
  readonly cellBits?: number;
  /** Maximum number of primality tests along the arithmetic progression (default 5000). */
  readonly maxTests?: number;
  /** Search direction from `pStart`: `"forward"` (p >= pStart, default) or `"backward"` (p <= pStart). */
  readonly direction?: EraSearchDirection;
};

export type EraSearchResult = {
  /** Exact groove cell at the discovered prime tick `p` (at width `cellBits`). */
  readonly cell: GrooveCell;
  /** Number of primality tests performed along the AP before hitting `cell.p`. */
  readonly primalityTests: number;
  /** Combined CRT residue `a (mod Q * 2^{L+1})`, or `2n` for Genesis tick `p = 2`. */
  readonly residue: bigint;
  /** Combined CRT arithmetic progression modulus `step = Q * 2^{L+1}`. */
  readonly step: bigint;
  /** Prüfer timeline lens satisfied by `cell.p`. */
  readonly timeline: TimelineBall;
};

function isAddress(target: Word | Address): target is Address {
  return "mates" in target;
}

function resolveTargetModelAndBases(
  target: Word | Address,
  basesOpt?: readonly Alphabet[],
): { readonly modelWord: Word; readonly bases: readonly Alphabet[] } {
  if (isAddress(target)) {
    const bases = basesOpt ?? target.bases;
    return { modelWord: target.modelWord, bases };
  }
  return { modelWord: target, bases: basesOpt ?? [] };
}

/**
 * AP-jump temporal navigation: find the nearest prime tick `p` (forward `p >= pStart`
 * or backward `p <= pStart`) whose `bitrev-dyadic` groove cell of width `L` contains `target`.
 *
 * Works at arbitrary cosmic depth (`pStart ~ 10^30+`) with zero prime sieve.
 * Supports untuned `Word`, untuned `Address`, and tuned `Address` (automatically using
 * `target.modelWord` and `target.bases`).
 */
export function findEraNear(
  target: Word | Address,
  pStart: bigint,
  opts: EraSearchOptions = {},
): EraSearchResult | null {
  if (pStart < 2n) {
    throw new Error("pStart must be >= 2");
  }
  const direction: EraSearchDirection = opts.direction ?? "forward";
  const maxTests = opts.maxTests ?? 5000;
  if (!Number.isSafeInteger(maxTests) || maxTests < 1) {
    throw new Error("maxTests must be a positive integer");
  }

  const timeline: TimelineBall = opts.timeline ?? ROOT_TIMELINE;
  assertValidTimelineBall(timeline);

  const cellBits = opts.cellBits ?? defaultCellBits(pStart);
  assertValidCellBits(cellBits);

  const { modelWord, bases } = resolveTargetModelAndBases(target, opts.bases);
  const targetPrefix = wordPrefixBits(modelWord, cellBits);
  const targetIndex = prefixBitsToIndex(targetPrefix);

  const dyadicResidue = (reverseLowBits(targetIndex, cellBits) << 1n) | 1n;
  const { residue, modulus: step } = combineWithDyadicGroove(
    timeline,
    dyadicResidue,
    cellBits,
  );

  let tests = 0;

  // Forward Genesis tick check: p = 2 maps to cellIndex = 0n and must satisfy timeline ball
  if (
    direction === "forward" &&
    pStart <= 2n &&
    targetIndex === 0n &&
    inTimelineBall(2n, timeline)
  ) {
    tests++;
    const cell = grooveCell(2n, cellBits, bases, { assumePrime: true });
    return { cell, primalityTests: tests, residue: 2n, step, timeline };
  }

  if (direction === "forward") {
    const startOdd = pStart < 3n ? 3n : pStart;
    const rem = startOdd % step;
    const offset = (residue - rem + step) % step;
    let cand = startOdd + offset;
    if (cand < 3n) cand += step;

    while (tests < maxTests) {
      tests++;
      if (isPrimeBigInt(cand)) {
        const cell = grooveCell(cand, cellBits, bases, { assumePrime: true });
        return { cell, primalityTests: tests, residue, step, timeline };
      }
      cand += step;
    }
    return null;
  }

  // Backward search: p <= pStart
  const rem = pStart % step;
  const offset = (rem - residue + step) % step;
  let cand = pStart - offset;

  while (cand >= 3n && tests < maxTests) {
    tests++;
    if (isPrimeBigInt(cand)) {
      const cell = grooveCell(cand, cellBits, bases, { assumePrime: true });
      return { cell, primalityTests: tests, residue, step, timeline };
    }
    cand -= step;
  }

  // Backward Genesis tick check: if we reached down to 2 and targetIndex === 0n
  if (
    targetIndex === 0n &&
    pStart >= 2n &&
    tests < maxTests &&
    inTimelineBall(2n, timeline)
  ) {
    tests++;
    const cell = grooveCell(2n, cellBits, bases, { assumePrime: true });
    return { cell, primalityTests: tests, residue: 2n, step, timeline };
  }

  return null;
}

/**
 * Collect up to `count` consecutive matching prime ticks starting from `pStart`
 * (forward or backward) via AP-jump.
 */
export function findAllErasNear(
  target: Word | Address,
  pStart: bigint,
  count: number,
  opts: EraSearchOptions = {},
): EraSearchResult[] {
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new Error("count must be a non-negative integer");
  }
  const direction: EraSearchDirection = opts.direction ?? "forward";
  const results: EraSearchResult[] = [];
  let cursor = pStart;

  for (let i = 0; i < count; i++) {
    if (cursor < 2n) break;
    const hit = findEraNear(target, cursor, opts);
    if (!hit) break;
    results.push(hit);
    if (direction === "forward") {
      cursor = hit.cell.p + 1n;
    } else {
      if (hit.cell.p <= 2n) break;
      cursor = hit.cell.p - 1n;
    }
  }

  return results;
}
