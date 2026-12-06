/**
 * Milestone 3 pure-bigint Φ candidate suite (lives OUTSIDE core/).
 *
 * After Milestone 4 promotion:
 *   - `bitrev-dyadic` delegates directly to `core/time` v2 (`bitrevCellIndex`, `isPrimeBigInt`,
 *     `reverseLowBits`, `bigintSqrt`, `bigintBitLength`).
 *   - `ln-v1` uses the archived `scripts/legacy-v1.mjs` for historical contrast.
 */

import {
  bigintBitLength,
  bigintSqrt,
  bitrevCellIndex as coreBitrevCellIndex,
  isPrimeBigInt,
  nthPrime,
  reverseLowBits,
} from "../core/time/index.ts";
import {
  ZERO_DELTA,
  certifiedLnV1CellIndex,
  normalizeDelta,
} from "./legacy-v1.mjs";

export { bigintSqrt, isPrimeBigInt, reverseLowBits, ZERO_DELTA, normalizeDelta };

/** Parse binary prefix string of length L into bigint cell index. */
export function prefixToIndex(prefix) {
  if (prefix.length === 0) return 0n;
  let out = 0n;
  for (let i = 0; i < prefix.length; i++) {
    out = (out << 1n) | (prefix[i] === "1" ? 1n : 0n);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Cached certified bracket for φ^-1 = (sqrt(5) - 1) / 2 at precision W
// ---------------------------------------------------------------------------

const invPhiCache = new Map();

export function ivInvPhi(W) {
  const hit = invPhiCache.get(W);
  if (hit) return hit;
  const twoW = 1n << BigInt(W);
  const s = bigintSqrt(5n << BigInt(2 * W));
  const numLo = s - twoW;
  const numHi = s + 1n - twoW;
  const lo = numLo >> 1n;
  const hi = (numHi + 1n) >> 1n;
  const iv = { lo, hi, prec: W };
  invPhiCache.set(W, iv);
  return iv;
}

export function weylCellIndex(prime, cellBits, delta = ZERO_DELTA) {
  if (cellBits < 1) throw new Error("cellBits must be >= 1");
  const d = normalizeDelta(delta.num, delta.bits);
  const modMask = (1n << BigInt(cellBits)) - 1n;
  const pBits = bigintBitLength(prime);
  let prec = Math.max(cellBits + d.bits + pBits + 24, 64);

  for (let round = 0; round < 12; round++) {
    const iv = ivInvPhi(prec);
    const prodLo = iv.lo * prime;
    const prodHi = iv.hi * prime;

    const deltaShift = prec - d.bits;
    const deltaScaled =
      deltaShift >= 0 ? d.num << BigInt(deltaShift) : d.num >> BigInt(-deltaShift);

    const rShift = BigInt(prec - cellBits);
    const floorLo = (prodLo + deltaScaled) >> rShift;
    const floorHi = (prodHi + deltaScaled) >> rShift;

    if (floorLo === floorHi) {
      return floorLo & modMask;
    }
    prec *= 2;
  }
  throw new Error(`weylCellIndex failed to separate boundary for prime=${prime}, L=${cellBits}`);
}

// ---------------------------------------------------------------------------
// Bit-reversed dyadic prime map (delegates δ=0 directly to core/time v2!)
// ---------------------------------------------------------------------------

export function bitrevDyadicRational(prime) {
  if (prime === 2n) return { num: 0n, bits: 0 };
  const m = (prime - 1n) >> 1n;
  const b = Math.max(1, bigintBitLength(m));
  return { num: reverseLowBits(m, b), bits: b };
}

export function bitrevCellIndex(prime, cellBits, delta = ZERO_DELTA) {
  if (cellBits < 1) throw new Error("cellBits must be >= 1");
  const d = normalizeDelta(delta.num, delta.bits);
  if (d.bits === 0) {
    if (cellBits >= 2 && cellBits <= 32) {
      return coreBitrevCellIndex(prime, cellBits, { assumePrime: true });
    }
    if (prime === 2n) return 0n;
    return reverseLowBits((prime - 1n) >> 1n, cellBits);
  }
  const { num: rNum, bits: rBits } = bitrevDyadicRational(prime);
  const prec = Math.max(cellBits, rBits, d.bits);
  const a = rNum << BigInt(prec - rBits);
  const b = d.num << BigInt(prec - d.bits);
  const sum = (a + b) & ((1n << BigInt(prec)) - 1n);
  return sum >> BigInt(prec - cellBits);
}

export function bitrevInvertAP(
  targetIndex,
  cellBits,
  startN,
  maxPrimalityTests = 5000,
  delta = ZERO_DELTA,
) {
  const d = normalizeDelta(delta.num, delta.bits);
  const minPrime = nthPrime(startN);
  const step = 1n << BigInt(cellBits + 1);
  const modL = 1n << BigInt(cellBits);

  let rawCandidates;
  if (d.bits === 0) {
    rawCandidates = [targetIndex];
  } else {
    const dTop =
      d.bits <= cellBits
        ? d.num << BigInt(cellBits - d.bits)
        : d.num >> BigInt(d.bits - cellBits);
    const hasLowerDeltaBits = d.bits > cellBits;
    const baseRaw = (targetIndex - dTop + modL) & (modL - 1n);
    rawCandidates = hasLowerDeltaBits
      ? [baseRaw, (baseRaw - 1n + modL) & (modL - 1n)]
      : [baseRaw];
  }

  if (startN === 1n && bitrevCellIndex(2n, cellBits, d) === targetIndex) {
    return {
      prime: 2n,
      n: 1n,
      primalityTests: 1,
      residue: 2n,
      step,
      ordinalLookupCost: 0,
    };
  }

  const startOdd = minPrime < 3n ? 3n : minPrime;
  const cursors = rawCandidates.map((rawIdx) => {
    const residue = (reverseLowBits(rawIdx, cellBits) << 1n) | 1n;
    const rem = startOdd % step;
    const offset = (residue - rem + step) % step;
    return { cur: startOdd + offset, residue };
  });

  let tests = 0;
  while (tests < maxPrimalityTests) {
    let best = cursors[0];
    for (let i = 1; i < cursors.length; i++) {
      if (cursors[i].cur < best.cur) best = cursors[i];
    }
    const p = best.cur;
    best.cur += step;
    tests++;
    if (isPrimeBigInt(p) && bitrevCellIndex(p, cellBits, d) === targetIndex) {
      return {
        prime: p,
        n: null,
        primalityTests: tests,
        residue: best.residue,
        step,
      };
    }
  }
  return null;
}

export function primeOrdinalLookup(prime, hintStartN = 1n) {
  let lo = hintStartN;
  if (nthPrime(lo) > prime) lo = 1n;
  let hi = lo;
  while (nthPrime(hi) < prime) {
    lo = hi;
    hi *= 2n;
  }
  while (lo < hi) {
    const mid = (lo + hi) >> 1n;
    const pm = nthPrime(mid);
    if (pm < prime) lo = mid + 1n;
    else hi = mid;
  }
  return nthPrime(lo) === prime ? lo : null;
}

// ---------------------------------------------------------------------------
// Farey / Stern-Brocot prime map (exploratory)
// ---------------------------------------------------------------------------

export function fareyRational(prime) {
  if (prime <= 2n) return { num: 1n, den: 2n };
  const m = (prime - 1n) >> 1n;
  const bits = bigintBitLength(m);
  let loN = 0n;
  let loD = 1n;
  let hiN = 1n;
  let hiD = 1n;
  for (let i = 0; i < bits - 1; i++) {
    const medN = loN + hiN;
    const medD = loD + hiD;
    const bit = (m >> BigInt(i)) & 1n;
    if (bit === 0n) {
      hiN = medN;
      hiD = medD;
    } else {
      loN = medN;
      loD = medD;
    }
  }
  return { num: loN + hiN, den: loD + hiD };
}

export function fareyCellIndex(prime, cellBits, delta = ZERO_DELTA) {
  if (cellBits < 1) throw new Error("cellBits must be >= 1");
  const d = normalizeDelta(delta.num, delta.bits);
  const { num, den } = fareyRational(prime);
  const scaleL = 1n << BigInt(cellBits);
  if (d.bits === 0) {
    return ((num * scaleL) / den) & (scaleL - 1n);
  }
  const dDen = 1n << BigInt(d.bits);
  const totalNum = num * dDen + d.num * den;
  const totalDen = den * dDen;
  return ((totalNum * scaleL) / totalDen) & (scaleL - 1n);
}

// ---------------------------------------------------------------------------
// Generic linear-scan inversion helper & Candidate descriptors
// ---------------------------------------------------------------------------

function linearInvert(cellFn, targetIndex, cellBits, startN, maxTicks, delta = ZERO_DELTA) {
  const endN = startN + BigInt(maxTicks) - 1n;
  let scanned = 0;
  for (let n = startN; n <= endN; n++) {
    scanned++;
    const p = nthPrime(n);
    if (cellFn(n, p, cellBits, delta) === targetIndex) {
      return { n, prime: p, ticksScanned: scanned };
    }
  }
  return null;
}

function approxFromHighL(cellFn, n, prime, delta) {
  const idx = cellFn(n, prime, 32, delta);
  return Number(idx) / 4294967296;
}

export const PHI_CANDIDATES = [
  {
    id: "ln-v1",
    label: "v1 Baseline (retired): { ln(p_n) / 2π }",
    shortLabel: "ln-v1",
    color: "#ef4444",
    supportsDeltaNatively: true,
    note: "Retired v1 baseline. Crawls around circle (e^{2π} ≈ 535× prime growth per lap).",
    cellIndex(_n, prime, L, delta = ZERO_DELTA) {
      const d = normalizeDelta(delta.num, delta.bits);
      return certifiedLnV1CellIndex(prime, L, d.num, d.bits);
    },
    approxAngle(n, prime, delta = ZERO_DELTA) {
      const d = normalizeDelta(delta.num, delta.bits);
      const idx = certifiedLnV1CellIndex(prime, 32, d.num, d.bits);
      return Number(idx) / 4294967296;
    },
    findNear(targetPrefix, L, startN, maxTicks, delta = ZERO_DELTA) {
      const targetIdx = prefixToIndex(targetPrefix.slice(0, L));
      return linearInvert(
        (_n, p, bits, del) => this.cellIndex(_n, p, bits, del),
        targetIdx,
        L,
        startN,
        maxTicks,
        delta,
      );
    },
  },
  {
    id: "weyl-phi",
    label: "Weyl Golden Rotation: { φ⁻¹ · p_n }",
    shortLabel: "weyl-phi",
    color: "#3b82f6",
    supportsDeltaNatively: true,
    note: "Vinogradov equidistributed on primes. Pure-bigint isqrt(5). O(2^L) linear backward scan.",
    cellIndex(_n, prime, L, delta = ZERO_DELTA) {
      return weylCellIndex(prime, L, delta);
    },
    approxAngle(n, prime, delta = ZERO_DELTA) {
      return approxFromHighL((_n, p, bits, del) => weylCellIndex(p, bits, del), n, prime, delta);
    },
    findNear(targetPrefix, L, startN, maxTicks, delta = ZERO_DELTA) {
      const targetIdx = prefixToIndex(targetPrefix.slice(0, L));
      return linearInvert(
        (_n, p, bits, del) => weylCellIndex(p, bits, del),
        targetIdx,
        L,
        startN,
        maxTicks,
        delta,
      );
    },
  },
  {
    id: "bitrev-dyadic",
    label: "Bit-Reversed Dyadic (core v2): rev((p − 1) / 2)",
    shortLabel: "bitrev-dyadic",
    color: "#10b981",
    supportsDeltaNatively: true,
    note: "Promoted to core/time v2. Zero irrationals. O(ln p) AP-stepped inversion.",
    cellIndex(_n, prime, L, delta = ZERO_DELTA) {
      return bitrevCellIndex(prime, L, delta);
    },
    approxAngle(_n, prime, delta = ZERO_DELTA) {
      return approxFromHighL((_n, p, bits, del) => bitrevCellIndex(p, bits, del), _n, prime, delta);
    },
    findNear(targetPrefix, L, startN, maxTicks, delta = ZERO_DELTA) {
      const targetIdx = prefixToIndex(targetPrefix.slice(0, L));
      return linearInvert(
        (_n, p, bits, del) => bitrevCellIndex(p, bits, del),
        targetIdx,
        L,
        startN,
        maxTicks,
        delta,
      );
    },
    findNearAP(targetPrefix, L, startN, maxTests = 5000, delta = ZERO_DELTA) {
      const targetIdx = prefixToIndex(targetPrefix.slice(0, L));
      return bitrevInvertAP(targetIdx, L, startN, maxTests, delta);
    },
  },
  {
    id: "farey",
    label: "Farey / Stern–Brocot: SB((p_n − 1) / 2)",
    shortLabel: "farey",
    color: "#f59e0b",
    supportsDeltaNatively: false,
    note: "Direct combinatorial tree walk (native at δ = 0; additive δ lifts back to [0, 1)).",
    cellIndex(_n, prime, L, delta = ZERO_DELTA) {
      return fareyCellIndex(prime, L, delta);
    },
    approxAngle(_n, prime, delta = ZERO_DELTA) {
      return approxFromHighL((_n, p, bits, del) => fareyCellIndex(p, bits, del), _n, prime, delta);
    },
    findNear(targetPrefix, L, startN, maxTicks, delta = ZERO_DELTA) {
      const targetIdx = prefixToIndex(targetPrefix.slice(0, L));
      return linearInvert(
        (_n, p, bits, del) => fareyCellIndex(p, bits, del),
        targetIdx,
        L,
        startN,
        maxTicks,
        delta,
      );
    },
  },
];

export function getCandidate(id) {
  const found = PHI_CANDIDATES.find((c) => c.id === id);
  if (!found) throw new Error(`Unknown Φ candidate: ${id}`);
  return found;
}
