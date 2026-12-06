/**
 * Arbitrary-precision `bigint` fixed-point reference orbit + fast `f64` perturbation kernel
 * with automatic Pauldelbrot / Rebasing glitch detection (`docs/02-geometry-and-camsphere.md`).
 *
 * Breaks the IEEE-754 `f64` ~1e-15 zoom wall with ZERO external dependencies:
 *   1. Compute a single high-precision reference orbit `Z_n` at `c_ref = (re, im)` using
 *      exact `bigint` fixed-point arithmetic with `fracBits` fractional bits (e.g. 96..256 bits).
 *   2. For every pixel `c = c_ref + δc`, iterate ONLY the `f64` delta:
 *        `δ_{n+1} = 2 Z_n δ_n + δ_n^2 + δc`
 *   3. Rebasing (Zhuoran 2021): whenever `|Z_n + δ_n| < |δ_n|` (the perturbed orbit passed
 *      closer to the critical point `0` than to `Z_n`), rebase the reference index back to
 *      `refIdx = 0` and set `δ ← Z_n + δ_n`! This single 3-line rule eliminates virtually all
 *      perturbation glitches automatically without needing secondary glitch passes.
 *
 * Strictly outside `core/` (never participates in address equality).
 */

export type BigFixedComplex = {
  /** Signed fixed-point real part representing `re / 2^fracBits`. */
  readonly re: bigint;
  /** Signed fixed-point imaginary part representing `im / 2^fracBits`. */
  readonly im: bigint;
  /** Number of fractional binary bits. */
  readonly fracBits: number;
};

/**
 * Parse a decimal string (e.g. `"-1.768778833000000000123456"`) into exact `bigint` fixed-point
 * with `fracBits` fractional binary bits (zero `f64` intermediate precision loss!).
 */
export function decimalToBigFixed(str: string, fracBits: number): bigint {
  const s = str.trim();
  if (!/^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(s)) {
    throw new Error(`invalid decimal number: ${str}`);
  }
  const neg = s.startsWith("-");
  const body = s.startsWith("-") || s.startsWith("+") ? s.slice(1) : s;
  const [mantissaPart, expPart] = body.split(/[eE]/);
  const exp10 = expPart ? parseInt(expPart, 10) : 0;
  const dotIdx = mantissaPart!.indexOf(".");
  let digits: string;
  let fracDigits = 0;
  if (dotIdx >= 0) {
    digits = mantissaPart!.slice(0, dotIdx) + mantissaPart!.slice(dotIdx + 1);
    fracDigits = mantissaPart!.length - dotIdx - 1;
  } else {
    digits = mantissaPart!;
  }
  const netExp10 = exp10 - fracDigits;
  const intVal = BigInt(digits || "0");
  const scale2 = 1n << BigInt(fracBits);

  let fixed: bigint;
  if (netExp10 >= 0) {
    fixed = intVal * 10n ** BigInt(netExp10) * scale2;
  } else {
    const denom = 10n ** BigInt(-netExp10);
    // Round to nearest
    fixed = (intVal * scale2 + denom / 2n) / denom;
  }
  return neg ? -fixed : fixed;
}

/** Convert an `f64` number into `bigint` fixed-point with `fracBits` fractional bits. */
export function floatToBigFixed(x: number, fracBits: number): bigint {
  if (!Number.isFinite(x)) throw new Error(`non-finite float: ${x}`);
  if (x === 0) return 0n;
  // Exact IEEE-754 mantissa extraction via string or scaling by 2^52
  const neg = x < 0;
  const ax = Math.abs(x);
  // Extract exact binary exponent via Math.log2
  const exp = Math.floor(Math.log2(ax));
  const shift = 52 - exp;
  // Multiply ax by 2^shift -> exact integer <= 2^53
  const scaled = Math.round(ax * Math.pow(2, shift));
  const m = BigInt(scaled);
  const bitShift = fracBits - shift;
  const fixed = bitShift >= 0 ? m << BigInt(bitShift) : m >> BigInt(-bitShift);
  return neg ? -fixed : fixed;
}

/** Convert a `bigint` fixed-point value back to `f64` (preserving full 53-bit IEEE-754 mantissa). */
export function bigFixedToFloat(val: bigint, fracBits: number): number {
  if (val === 0n) return 0;
  const neg = val < 0n;
  const av = neg ? -val : val;
  // Find highest bit so we keep the top 53 bits cleanly
  const bitLen = av.toString(2).length;
  const KEEP = 53;
  let result: number;
  if (bitLen <= KEEP) {
    result = Number(av) * Math.pow(2, -fracBits);
  } else {
    const drop = bitLen - KEEP;
    const top = Number(av >> BigInt(drop));
    result = top * Math.pow(2, drop - fracBits);
  }
  return neg ? -result : result;
}

/** Format a `bigint` fixed-point number as a decimal string to `decimalDigits` places. */
export function bigFixedToDecimal(val: bigint, fracBits: number, decimalDigits = 24): string {
  const neg = val < 0n;
  const av = neg ? -val : val;
  const scale10 = 10n ** BigInt(decimalDigits);
  const scaled = (av * scale10) >> BigInt(fracBits);
  const intPart = scaled / scale10;
  const fracPart = (scaled % scale10).toString().padStart(decimalDigits, "0");
  return `${neg ? "-" : ""}${intPart.toString()}.${fracPart}`;
}

export type ReferenceOrbit = {
  /** High-precision reference point `c_ref`. */
  readonly cRef: BigFixedComplex;
  /** Length of valid orbit stored (`Z_0 .. Z_{length-1}`). */
  readonly length: number;
  /** Float64 real parts of `Z_k` (`Z_0 = 0`). */
  readonly zRe: Float64Array;
  /** Float64 imaginary parts of `Z_k` (`Z_0 = 0`). */
  readonly zIm: Float64Array;
  /** True iff the reference orbit itself escaped before `maxIter`. */
  readonly escaped: boolean;
  /** Max iteration budget used. */
  readonly maxIter: number;
};

/**
 * Compute an exact arbitrary-precision reference orbit `Z_{k+1} = Z_k^2 + c_ref`
 * using pure-`bigint` fixed-point arithmetic, storing the `f64` projection `Z_k`
 * for fast perturbation iteration across an entire viewport tile.
 */
export function computeReferenceOrbit(
  cRef: BigFixedComplex,
  maxIter: number,
  bailout = 256,
): ReferenceOrbit {
  const fracBits = cRef.fracBits;
  const shift = BigInt(fracBits);
  const bail2 = bailout * bailout;

  const zRe = new Float64Array(maxIter + 1);
  const zIm = new Float64Array(maxIter + 1);

  let zr = 0n;
  let zi = 0n;
  let length = 1; // Z_0 = 0
  let escaped = false;

  for (let k = 1; k <= maxIter; k++) {
    // Fixed-point complex square: (zr + i zi)^2 = (zr^2 - zi^2)/2^F + i (2 zr zi)/2^F
    const zr2 = (zr * zr) >> shift;
    const zi2 = (zi * zi) >> shift;
    const zri = (zr * zi) >> (shift - 1n);

    zr = zr2 - zi2 + cRef.re;
    zi = zri + cRef.im;

    const fr = bigFixedToFloat(zr, fracBits);
    const fi = bigFixedToFloat(zi, fracBits);
    zRe[k] = fr;
    zIm[k] = fi;
    length = k + 1;

    if (fr * fr + fi * fi > bail2) {
      escaped = true;
      break;
    }
  }

  return { cRef, length, zRe, zIm, escaped, maxIter };
}

export type PerturbationEscapeResult = {
  readonly escaped: boolean;
  readonly iter: number;
  readonly smooth: number;
  /** Number of automatic Zhuoran rebases performed during this pixel's orbit. */
  readonly rebases: number;
};

/**
 * Evaluate Mandelbrot escape at `c = c_ref + (dcRe + i dcIm)` using `f64` perturbation
 * against a high-precision `ReferenceOrbit` with automatic Zhuoran rebasing.
 *
 * Works accurately at arbitrary zoom depths (e.g. `1e-20`, `1e-40`) as long as `dcRe, dcIm`
 * fit in IEEE-754 `f64` exponent range (`> 1e-300`)!
 */
export function perturbationEscape(
  ref: ReferenceOrbit,
  dcRe: number,
  dcIm: number,
  maxIter = ref.maxIter,
  bailout = 256,
): PerturbationEscapeResult {
  const zRe = ref.zRe;
  const zIm = ref.zIm;
  const refLimit = ref.length - 1;
  const bail2 = bailout * bailout;

  let dr = 0;
  let di = 0;
  let refIdx = 0;
  let rebases = 0;

  for (let n = 1; n <= maxIter; n++) {
    const Zr = zRe[refIdx]!;
    const Zi = zIm[refIdx]!;

    // δ_{n+1} = 2 Z_ref δ + δ^2 + δc
    const twoZr = 2 * Zr;
    const twoZi = 2 * Zi;
    const ndr = twoZr * dr - twoZi * di + (dr * dr - di * di) + dcRe;
    const ndi = twoZr * di + twoZi * dr + 2 * dr * di + dcIm;
    dr = ndr;
    di = ndi;
    refIdx++;

    // Full perturbed orbit value z_n = Z_{refIdx} + δ_n
    const Znr = zRe[refIdx]!;
    const Zni = zIm[refIdx]!;
    const zr = Znr + dr;
    const zi = Zni + di;
    const zMag2 = zr * zr + zi * zi;

    if (zMag2 > bail2) {
      const mag = Math.sqrt(zMag2);
      const logZn = Math.log(mag);
      const smooth = n + 1 - Math.log(logZn / Math.LN2) / Math.LN2;
      return { escaped: true, iter: n, smooth, rebases };
    }

    // Zhuoran rebasing condition:
    // If |z_n| < |δ_n| OR the reference orbit reached its end/bailout, rebase refIdx -> 0!
    const dMag2 = dr * dr + di * di;
    if (zMag2 < dMag2 || refIdx >= refLimit) {
      dr = zr;
      di = zi;
      refIdx = 0;
      rebases++;
    }
  }

  return { escaped: false, iter: maxIter, smooth: maxIter, rebases };
}

/**
 * Render an entire Mandelbrot tile (`width × height`) using arbitrary-precision perturbation
 * centered at `cRef` (`BigFixedComplex`) with real half-width `halfW` (`f64`).
 * Returns a `Float32Array` of smooth escape values (`-1` for interior points in M).
 */
export function renderPerturbationTile(params: {
  readonly cRef: BigFixedComplex;
  readonly halfW: number;
  readonly width: number;
  readonly height: number;
  readonly maxIter: number;
}): {
  readonly smooth: Float32Array;
  readonly refLength: number;
  readonly totalRebases: number;
} {
  const { cRef, halfW, width, height, maxIter } = params;
  const ref = computeReferenceOrbit(cRef, maxIter, 256);
  const halfH = (halfW * height) / width;
  const smooth = new Float32Array(width * height);
  let totalRebases = 0;

  for (let py = 0; py < height; py++) {
    const dcIm = halfH - ((py + 0.5) / height) * 2 * halfH;
    const rowOff = py * width;
    for (let px = 0; px < width; px++) {
      const dcRe = -halfW + ((px + 0.5) / width) * 2 * halfW;
      const res = perturbationEscape(ref, dcRe, dcIm, maxIter, 256);
      smooth[rowOff + px] = res.escaped ? res.smooth : -1;
      totalRebases += res.rebases;
    }
  }

  return { smooth, refLength: ref.length, totalRebases };
}
