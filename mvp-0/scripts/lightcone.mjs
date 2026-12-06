/**
 * Macro/Micro Lightcone helpers for Milestone 3 workbench (runs OUTSIDE core/).
 *
 * Formalizes the two-layer split inside any coarse Φ cell [lo, hi]:
 *   - Macro layer: coarse Φ cell of width 2^-L, optionally tuned through `bases` (#nTimeline).
 *   - Micro layer (selectable ad-hoc by #userLand):
 *       1. Exact      — factorized `base · modelWord` placement + containment check
 *       2. Perceptual — lowest-period Mandelbrot wakes (Lavaurs pairs) inside/overlapping the cell
 *                       + kneading-sequence prefix & Schleicher internal address of the midpoint.
 */

import {
  compareWords,
  toRational,
  wordFromBitString,
} from "../core/word/index.ts";
import {
  angledInternalAddress,
  formatAngledAddress,
  internalAddressFromKneading,
  kneadingSequence,
  lavaursPairsThrough,
  wordFromRational,
} from "../core/combinatorics/index.ts";
import {
  PERIOD2_ALPHABET,
  alphabetFromPeriod,
  tune,
} from "../core/tuning/index.ts";
import {
  modelLeafFromByte,
  tunedLeafFromBytes,
} from "../core/address/index.ts";
import { serializeAddress } from "../core/record/index.ts";
import { nthPrime } from "../core/time/index.ts";
import { ZERO_DELTA } from "./legacy-v1.mjs";

/** Named spatial branches (#nTimeline presets) for inspection in the workbench. */
export function buildBranchPresets() {
  const period3Rabbit = alphabetFromPeriod(3, 0); // (1/7, 2/7) -> 001 / 010
  const period3Airplane = alphabetFromPeriod(3, 1); // (3/7, 4/7) -> 011 / 100
  return [
    {
      id: "root",
      label: "#0Timeline (root, untuned)",
      bases: [],
      wakeInterval: [0, 1],
    },
    {
      id: "p2-basilica",
      label: "Period-2 Basilica (c₀ = −1, B0=01 B1=10)",
      bases: [PERIOD2_ALPHABET],
      wakeInterval: [1 / 3, 2 / 3],
    },
    {
      id: "p3-rabbit",
      label: "Period-3 Rabbit (1/7–2/7, B0=001 B1=010)",
      bases: [period3Rabbit],
      wakeInterval: [1 / 7, 2 / 7],
    },
    {
      id: "p3-airplane",
      label: "Period-3 Airplane (3/7–4/7, B0=011 B1=100)",
      bases: [period3Airplane],
      wakeInterval: [3 / 7, 4 / 7],
    },
    {
      id: "nested-p2-p2",
      label: "Nested 2-level (Period-2 inside Period-2)",
      bases: [PERIOD2_ALPHABET, PERIOD2_ALPHABET],
      wakeInterval: [5 / 12, 7 / 12],
    },
  ];
}

function tuneChain(word, bases) {
  let cur = word;
  for (const A of bases) cur = tune(cur, A);
  return cur;
}

/** Float projection of a Word in [0, 1) — visualization ONLY (never used for equality). */
export function wordToApproxFloat(word) {
  const r = toRational(word);
  // Scale numerator/denominator safely when bigints exceed Number.MAX_SAFE_INTEGER
  const maxSafe = 1n << 52n;
  if (r.den <= maxSafe) {
    return Number(r.num) / Number(r.den);
  }
  const scaled = (r.num << 52n) / r.den;
  return Number(scaled) / 4503599627370496;
}

export function rationalToApproxFloat(r) {
  const maxSafe = 1n << 52n;
  if (r.den <= maxSafe) return Number(r.num) / Number(r.den);
  return Number((r.num << 52n) / r.den) / 4503599627370496;
}

/**
 * Construct a Macro Lightcone Cell for any Φ candidate on `#0Timeline` or a tuned `#nTimeline`.
 */
export function buildMacroCell(candidate, n, L, bases = [], delta = ZERO_DELTA) {
  const prime = nthPrime(n);
  const cellIndex = candidate.cellIndex(n, prime, L, delta);
  const modelPrefix = cellIndex.toString(2).padStart(L, "0");

  const modelLo = wordFromBitString(L, 1, modelPrefix + "0");
  const modelHi = wordFromBitString(L, 1, modelPrefix + "1");
  const modelMid = wordFromBitString(L + 1, 1, modelPrefix + "10");

  const lo = bases.length > 0 ? tuneChain(modelLo, bases) : modelLo;
  const hi = bases.length > 0 ? tuneChain(modelHi, bases) : modelHi;
  const seedTip = bases.length > 0 ? tuneChain(modelMid, bases) : modelMid;

  return {
    candidateId: candidate.id,
    n,
    prime,
    L,
    cellIndex,
    modelPrefix,
    bases,
    lo,
    hi,
    seedTip,
    loFloat: wordToApproxFloat(lo),
    hiFloat: wordToApproxFloat(hi),
    midFloat: wordToApproxFloat(seedTip),
    modelLoFloat: Number(cellIndex) / 2 ** L,
    modelHiFloat: (Number(cellIndex) + 1) / 2 ** L,
  };
}

/**
 * Precompute all Mandelbrot wakes (Lavaurs pairs) up to `maxPeriod`, annotated with
 * float endpoints and Schleicher angled internal address for fast lookup/visualization.
 */
export function buildWakeCatalog(maxPeriod = 7) {
  const byPeriod = lavaursPairsThrough(maxPeriod);
  const wakes = [];
  for (let p = 2; p <= maxPeriod; p++) {
    const pairs = byPeriod.get(p) ?? [];
    for (let idx = 0; idx < pairs.length; idx++) {
      const [loR, hiR] = pairs[idx];
      const loW = wordFromRational(loR);
      const hiW = wordFromRational(hiR);
      const angled = formatAngledAddress(angledInternalAddress(loR, p));
      const loF = rationalToApproxFloat(loR);
      const hiF = rationalToApproxFloat(hiR);
      wakes.push({
        id: `p${p}#${idx}`,
        period: p,
        pairIndex: idx,
        loRat: loR,
        hiRat: hiR,
        loWord: loW,
        hiWord: hiW,
        loStr: `${loR.num}/${loR.den}`,
        hiStr: `${hiR.num}/${hiR.den}`,
        loFloat: loF,
        hiFloat: hiF,
        width: hiF - loF,
        internalAddress: angled,
      });
    }
  }
  return wakes;
}

/**
 * Micro Layer A — Perceptual / Stochastic resolution inside a MacroCell:
 *   - Finds the lowest-period wake containing the cell midpoint (the "home wake")
 *   - Lists all low-period wakes contained strictly inside or overlapping [cell.lo, cell.hi]
 *   - Computes the kneading prefix and Schleicher internal-address prefix of the midpoint
 */
export function resolvePerceptualMicro(cell, wakeCatalog, kneadingLen = 12) {
  const lo = cell.lo;
  const hi = cell.hi;
  const mid = cell.seedTip;

  const contained = [];
  const containing = [];
  const overlapping = [];

  for (const w of wakeCatalog) {
    // Contained inside cell: cell.lo <= w.lo && w.hi <= cell.hi
    if (compareWords(lo, w.loWord) <= 0 && compareWords(w.hiWord, hi) <= 0) {
      contained.push(w);
    } else if (compareWords(w.loWord, mid) < 0 && compareWords(mid, w.hiWord) < 0) {
      // Wake strictly contains the cell midpoint (narrowest such wake = home wake)
      containing.push(w);
    } else if (compareWords(w.loWord, hi) < 0 && compareWords(lo, w.hiWord) < 0) {
      overlapping.push(w);
    }
  }

  // Sort contained wakes by lowest period first, then widest
  contained.sort((a, b) => a.period - b.period || b.width - a.width);
  // Sort containing wakes by narrowest (deepest containing wake) first
  containing.sort((a, b) => a.width - b.width);

  const midRat = toRational(mid);
  const kneading = kneadingSequence(midRat, { length: kneadingLen });
  const internalPeriods = internalAddressFromKneading(kneading);

  return {
    homeWake: containing[0] ?? null,
    lowestContainedWake: contained[0] ?? null,
    containedWakes: contained,
    containingWakes: containing,
    overlappingCount: overlapping.length,
    midpointKneading: kneading,
    midpointInternalPeriods: internalPeriods,
  };
}

/**
 * Micro Layer B — Exact factorized addressing inside a MacroCell:
 * Enumerates canonical byte tips (`0x00..0xFF`) that fall inside the cell's model prefix
 * (so on `#0Timeline` they are `modelLeafFromByte`, and on `#nTimeline` they are `tunedLeafFromBytes`),
 * reporting exact wire size of factorized `bases · modelWord` vs flat expanded bits.
 */
export function resolveExactMicro(cell, maxExamples = 8) {
  const prefix = cell.modelPrefix;
  const L = cell.L;
  const examples = [];

  // Every byte b whose 8-bit MSB binary starts with `prefix` (or starts with prefix[0..7] if L>8)
  for (let b = 0; b < 256; b++) {
    const bBits = b.toString(2).padStart(8, "0") + "1"; // terminated .w1
    const matches = L <= 9 ? bBits.startsWith(prefix) : prefix.startsWith(bBits.slice(0, 8));
    if (!matches) continue;
    const addr =
      cell.bases.length > 0
        ? tunedLeafFromBytes(Uint8Array.of(b), cell.bases)
        : modelLeafFromByte(b);
    const wireBytes = serializeAddress(addr).length;
    const flatBits = addr.word.preperiod + addr.word.period;
    const label = b >= 32 && b <= 126 ? `'${String.fromCharCode(b)}' (0x${b.toString(16).padStart(2, "0")})` : `0x${b.toString(16).padStart(2, "0")}`;
    examples.push({
      byte: b,
      label,
      angleFloat: wordToApproxFloat(addr.word),
      mateCount: addr.mates.length,
      wireBytes,
      flatBits,
    });
    if (examples.length >= maxExamples) break;
  }

  // Count total matching 1-byte tips
  let totalMatchingBytes = 0;
  for (let b = 0; b < 256; b++) {
    const bBits = b.toString(2).padStart(8, "0") + "1";
    if (L <= 9 ? bBits.startsWith(prefix) : prefix.startsWith(bBits.slice(0, 8))) {
      totalMatchingBytes++;
    }
  }

  return {
    totalMatchingBytes,
    examples,
  };
}
