/**
 * Compact Layer-1 Wave Header / Spectral Digest (`storage/spectrum.ts`).
 *
 * Compact spectral gossip headers for Layer-1 snapshots (`docs/03-layer1-witness-and-sync.md`):
 *   - Exact lossless `core/record` v4 bytes live in content-addressed blocks (the *particle*).
 *   - Each Layer-1 witness snapshot also carries a fixed-size canonical harmonic fingerprint
 *     (the *wave*) computed from the 1D dyadic angle histogram of its mints' `modelWord`
 *     (and optional container-depth distribution) over `[0, 1)`.
 *   - Power spectrum magnitudes `|X[k]|` (bins `k = 0..bins/2`) are shift-invariant, cheap
 *     to exchange in peer gossip headers, and allow O(1) cosine similarity checks between
 *     two `#attentionSphere` skies before pulling full IPLD blocks!
 */

import type { Mint } from "../core/record/index.ts";
import { toRational } from "../core/word/index.ts";

export const DEFAULT_SPECTRUM_BINS = 32 as const;
export const DEFAULT_SPECTRUM_HARMONICS = 12 as const;

export type SpectralDigest = {
  readonly version: 1;
  /** Number of uniform angle bins over `[0, 1)` used to build the signal. */
  readonly bins: number;
  /** Total mints included in this snapshot's wave impression. */
  readonly mintCount: number;
  /** Fraction of mints that are empty-payload visits (`.1(0)` tip) — visit-mass signal. */
  readonly emptyVisitFraction: number;
  /** Quantized normalized power spectrum `|X[k]|` for `k = 0..harmonics-1` (`[0, 1]` rounded to 4 dp). */
  readonly power: readonly number[];
  /** Quantized per-depth histogram `[d=0, d=1, d=2, d>=3]` normalized to sum to 1. */
  readonly depthProfile: readonly [number, number, number, number];
};

/** Approximate a pure-`bigint` `Word` rational `num / den ∈ [0, 1)` as a float for histogram binning. */
function wordAngleFloat(word: Mint["place"]["modelWord"]): number {
  const r = toRational(word);
  if (r.den === 0n) return 0.5;
  // Scale to 2^30 precision in pure bigint before converting to number (safe for arbitrary word length!)
  const scaled = Number((r.num << 30n) / r.den);
  const f = scaled / 1073741824;
  return Number.isFinite(f) ? Math.max(0, Math.min(0.999999999, f)) : 0.5;
}

/** Check whether a mint is an empty-payload visit tip (`modelWord` = `.1(0)` = 1/2). */
export function isEmptyVisitMint(mint: Mint): boolean {
  if (mint.place.kind === "center") return false;
  const w = mint.place.modelWord;
  return w.preperiod === 1 && w.period === 1 && w.bits === 0b10n;
}

/**
 * Compute a deterministic, fixed-size `SpectralDigest` for a collection of `core/` v4 mints.
 * Uses an exact real DFT over the `bins`-point circular angle density on `[0, 1)`.
 */
export function computeSpectralDigest(
  mints: readonly Mint[],
  opts: { readonly bins?: number; readonly harmonics?: number } = {},
): SpectralDigest {
  const bins = opts.bins ?? DEFAULT_SPECTRUM_BINS;
  const harmonics = Math.min(opts.harmonics ?? DEFAULT_SPECTRUM_HARMONICS, Math.floor(bins / 2) + 1);

  const hist = new Float64Array(bins);
  const depthCounts: [number, number, number, number] = [0, 0, 0, 0];
  let emptyCount = 0;

  for (const m of mints) {
    const angle = wordAngleFloat(m.place.modelWord);
    const idx = Math.min(bins - 1, Math.floor(angle * bins));
    hist[idx] = (hist[idx] ?? 0) + 1;

    const d = m.place.bases.length;
    if (d === 0) depthCounts[0]++;
    else if (d === 1) depthCounts[1]++;
    else if (d === 2) depthCounts[2]++;
    else depthCounts[3]++;

    if (isEmptyVisitMint(m)) emptyCount++;
  }

  const total = mints.length;
  const power: number[] = [];

  if (total === 0) {
    for (let k = 0; k < harmonics; k++) power.push(0);
    return {
      version: 1,
      bins,
      mintCount: 0,
      emptyVisitFraction: 0,
      power,
      depthProfile: [0, 0, 0, 0],
    };
  }

  // Normalize density so power magnitudes are scale-comparable across snapshot sizes
  for (let i = 0; i < bins; i++) hist[i] = (hist[i] ?? 0) / total;

  // Real DFT for k = 0..harmonics-1
  const twoPiOverN = (2 * Math.PI) / bins;
  for (let k = 0; k < harmonics; k++) {
    let re = 0;
    let im = 0;
    for (let n = 0; n < bins; n++) {
      const val = hist[n]!;
      if (val === 0) continue;
      const phi = twoPiOverN * k * n;
      re += val * Math.cos(phi);
      im -= val * Math.sin(phi);
    }
    const mag = Math.hypot(re, im);
    power.push(Math.round(mag * 10000) / 10000);
  }

  const round4 = (x: number): number => Math.round(x * 10000) / 10000;
  return {
    version: 1,
    bins,
    mintCount: total,
    emptyVisitFraction: round4(emptyCount / total),
    power,
    depthProfile: [
      round4(depthCounts[0] / total),
      round4(depthCounts[1] / total),
      round4(depthCounts[2] / total),
      round4(depthCounts[3] / total),
    ],
  };
}

/**
 * Cosine similarity in `[0, 1]` between two `SpectralDigest` wave headers.
 * Identical or shifted sets score near `1.0`; structurally disjoint skies score lower.
 */
export function spectralSimilarity(a: SpectralDigest, b: SpectralDigest): number {
  const len = Math.min(a.power.length, b.power.length);
  if (len === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < len; i++) {
    const va = a.power[i]!;
    const vb = b.power[i]!;
    dot += va * vb;
    na += va * va;
    nb += vb * vb;
  }
  for (let i = 0; i < 4; i++) {
    const da = a.depthProfile[i]! * 0.5;
    const db = b.depthProfile[i]! * 0.5;
    dot += da * db;
    na += da * da;
    nb += db * db;
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom > 1e-12 ? Math.max(0, Math.min(1, dot / denom)) : 0;
}
