/**
 * Historical v1 transcendental dyadic interval arithmetic (`ln(p_n)/(2π)`) and
 * observer `delta` helpers — archived OUTSIDE `core/` for Milestone 3 probe contrast.
 *
 * `core/time` promoted `bitrev-dyadic` as Φ v2 (zero floats, zero irrationals, δ ≡ 0).
 */

import { bigintBitLength } from "../core/time/index.ts";

export const ZERO_DELTA = { num: 0n, bits: 0 };

export function normalizeDelta(num, bits) {
  if (bits < 0 || !Number.isSafeInteger(bits)) {
    throw new Error("delta bits must be a non-negative safe integer");
  }
  if (bits === 0) return { num: 0n, bits: 0 };
  const den = 1n << BigInt(bits);
  let k = num % den;
  if (k < 0n) k += den;
  if (k === 0n) return { num: 0n, bits: 0 };
  let b = bits;
  while ((k & 1n) === 0n) {
    k >>= 1n;
    b--;
  }
  return { num: k, bits: b };
}

function floorDiv(a, b) {
  const q = a / b;
  const r = a % b;
  return r < 0n ? q - 1n : q;
}

function ceilDiv(a, b) {
  const q = a / b;
  const r = a % b;
  return r > 0n ? q + 1n : q;
}

function ivAdd(a, b) {
  return { lo: a.lo + b.lo, hi: a.hi + b.hi, prec: a.prec };
}

function ivSub(a, b) {
  return { lo: a.lo - b.hi, hi: a.hi - b.lo, prec: a.prec };
}

function ivScaleInt(a, k) {
  if (k >= 0n) return { lo: a.lo * k, hi: a.hi * k, prec: a.prec };
  return { lo: a.hi * k, hi: a.lo * k, prec: a.prec };
}

function ivDivPos(a, b) {
  const shift = 1n << BigInt(a.prec);
  return {
    lo: floorDiv(a.lo * shift, b.hi),
    hi: ceilDiv(a.hi * shift, b.lo),
    prec: a.prec,
  };
}

function ivArctanInv(m, prec) {
  const guard = 16;
  const W = prec + guard;
  const one = 1n << BigInt(W);
  const m2 = m * m;
  let mPow = m;
  let lo = 0n;
  let hi = 0n;
  let j = 0n;
  for (;;) {
    const denom = (2n * j + 1n) * mPow;
    const q = one / denom;
    if ((j & 1n) === 0n) {
      lo += q;
      hi += q + 1n;
    } else {
      lo -= q + 1n;
      hi -= q;
    }
    if (q === 0n) {
      if (((j + 1n) & 1n) === 0n) hi += 1n;
      else lo -= 1n;
      break;
    }
    j++;
    mPow *= m2;
  }
  return {
    lo: floorDiv(lo, 1n << BigInt(guard)),
    hi: ceilDiv(hi, 1n << BigInt(guard)),
    prec,
  };
}

const piCache = new Map();
const ln2Cache = new Map();

function ivPi(prec) {
  const hit = piCache.get(prec);
  if (hit) return hit;
  const W = prec + 8;
  const t1 = ivScaleInt(ivArctanInv(5n, W), 16n);
  const t2 = ivScaleInt(ivArctanInv(239n, W), 4n);
  const diff = ivSub(t1, t2);
  const res = {
    lo: floorDiv(diff.lo, 1n << 8n),
    hi: ceilDiv(diff.hi, 1n << 8n),
    prec,
  };
  piCache.set(prec, res);
  return res;
}

function ivLnRatioSmall(p, q, prec) {
  if (p === q) return { lo: 0n, hi: 0n, prec };
  const num = p - q;
  const den = p + q;
  const guard = 16;
  const W = prec + guard;
  const one = 1n << BigInt(W);
  const num2 = num * num;
  const den2 = den * den;
  let lo = 0n;
  let hi = 0n;
  let numPow = num;
  let denPow = den;
  let j = 0n;
  for (;;) {
    const k = 2n * j + 1n;
    const termNum = 2n * one * numPow;
    const termDen = k * denPow;
    const termLo = termNum / termDen;
    const termHi = termNum % termDen === 0n ? termLo : termLo + 1n;
    lo += termLo;
    hi += termHi;
    if (termLo === 0n) {
      hi += 1n;
      break;
    }
    j++;
    numPow *= num2;
    denPow *= den2;
  }
  return {
    lo: floorDiv(lo, 1n << BigInt(guard)),
    hi: ceilDiv(hi, 1n << BigInt(guard)),
    prec,
  };
}

function ivLn2(prec) {
  const hit = ln2Cache.get(prec);
  if (hit) return hit;
  const res = ivLnRatioSmall(2n, 1n, prec);
  ln2Cache.set(prec, res);
  return res;
}

function ivLnBigInt(n, prec) {
  if (n === 1n) return { lo: 0n, hi: 0n, prec };
  const b = bigintBitLength(n);
  const W = prec + 12;
  const ln2 = ivLn2(W);
  const powLo = 1n << BigInt(b - 1);
  const powHi = powLo << 1n;
  let total;
  if (2n * n <= 3n * powLo) {
    total = ivAdd(ivScaleInt(ln2, BigInt(b - 1)), ivLnRatioSmall(n, powLo, W));
  } else {
    total = ivSub(ivScaleInt(ln2, BigInt(b)), ivLnRatioSmall(powHi, n, W));
  }
  return {
    lo: floorDiv(total.lo, 1n << 12n),
    hi: ceilDiv(total.hi, 1n << 12n),
    prec,
  };
}

function ivAlphaLn(n, prec) {
  const W = prec + 12;
  const lnN = ivLnBigInt(n, W);
  const twoPi = ivScaleInt(ivPi(W), 2n);
  const q = ivDivPos(lnN, twoPi);
  return {
    lo: floorDiv(q.lo, 1n << 12n),
    hi: ceilDiv(q.hi, 1n << 12n),
    prec,
  };
}

/** Historical v1 certified top `cellBits` bits of `{ ln(x)/(2π) + delta }`. */
export function certifiedLnV1CellIndex(x, cellBits, deltaNum = 0n, deltaBits = 0) {
  const modMask = (1n << BigInt(cellBits)) - 1n;
  let prec = Math.max(cellBits + deltaBits + 24, 64);
  for (let round = 0; round < 16; round++) {
    const iv = ivAlphaLn(x, prec);
    const deltaShift = prec - deltaBits;
    const deltaScaled =
      deltaShift >= 0 ? deltaNum << BigInt(deltaShift) : deltaNum >> BigInt(-deltaShift);
    const rShift = prec - cellBits;
    const floorLo = (iv.lo + deltaScaled) >> BigInt(rShift);
    const floorHi = (iv.hi + deltaScaled) >> BigInt(rShift);
    if (floorLo === floorHi) return floorLo & modMask;
    prec *= 2;
  }
  throw new Error(`certifiedLnV1CellIndex failed for x=${x}, L=${cellBits}`);
}

/** Historical v1 stepped L(n) = max(1, floor(log2(log2(n + 2)))). */
export function legacyV1DefaultCellBits(n) {
  const log2Val = bigintBitLength(n + 2n) - 1;
  const log2Log2 = bigintBitLength(BigInt(log2Val)) - 1;
  return log2Log2 < 1 ? 1 : log2Log2;
}
