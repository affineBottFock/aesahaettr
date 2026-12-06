/**
 * Douady–Hubbard Straightening Frames & Soft-Rebase Stack (`FrameStack`).
 *
 * Mirrors the factorized address tuning chain `bases = [A_1, ..., A_k]` as a stack of
 * parent-relative similarity / straightening frames `(localCenter, localRoot, localAffineScale, ...)`
 * WITHOUT ever flattening `composeAlphabets` back to root M!
 *
 * Why parent-relative (zero exponential string/BigInt blowup):
 *   Each container step `A_i` has a small local period `n_i = |A_i.B0|` (typically 2..20)
 *   on the straightened model copy `M`. Its local geometry (`localCenter`, `localRoot`,
 *   `localAffineScale = (localRoot - localCenter) / 0.25`) is O(1) to compute and cache,
 *   completely independent of stack depth!
 *
 *   - Global approximate coordinate `c_global` is maintained incrementally by multiplying
 *     `parent.affineScale * localAffineScale` while scale remains representable in `f64`
 *     (`scale >= 1e-300`), and tracked cleanly via `log10Scale` (exact even at depth 1000+
 *     where true scale is `10^-2000`!).
 *   - Exact root-M landing is only used for shallow containers (`totalPeriod <= 18`).
 *   - Deep containers stay O(1) per frame push and never allocate flat tuned strings or
 *     million-bit `BigInt`s!
 */

import { type Address, totalBasePeriodBigInt } from "../core/address/index.ts";
import { type Alphabet, composeAlphabets } from "../core/tuning/index.ts";
import {
  type Complex,
  C_ZERO,
  cAbs,
  cAdd,
  cArg,
  cDiv,
  cMul,
  cScale,
  cSub,
} from "./complex.ts";
import { type LandedAddress, landAddress, landAlphabetWake } from "./land.ts";
import { solveCenter, solveMisiurewicz } from "./newton.ts";

export type StraighteningFrame = {
  /** The single-level Lavaurs alphabet pushed at this stack level (never flattened!). */
  readonly alphabet: Alphabet;
  /** Exact total period `Π period(A_i)` as `bigint` (exact at arbitrary depth). */
  readonly totalPeriodBigInt: bigint;
  /** Total period clamped to `Number.MAX_SAFE_INTEGER` (for legacy callers / shallow checks). */
  readonly period: number;
  /** Local hyperbolic center `c_0` of this single step `alphabet` on the parent's model M. */
  readonly localCenter: Complex;
  /** Local root/cusp point of this single step `alphabet` on the parent's model M. */
  readonly localRoot: Complex;
  /** Local affine factor `(localRoot - localCenter) / 0.25` relative to parent model M. */
  readonly localAffineScale: Complex;
  /** Local visual scale `|localRoot - localCenter|` on the parent's model M. */
  readonly localScale: number;
  /** Global complex coordinate of the baby copy's hyperbolic center `c_0` (f64 approximation). */
  readonly center: Complex;
  /** Global complex coordinate of the baby copy's root/cusp point (f64 approximation). */
  readonly root: Complex;
  /** Global complex affine factor `λ` mapping active local model `z` to global `c`. */
  readonly affineScale: Complex;
  /** Real global visual scale `|root - center|` (may underflow to 0 at extreme depth; see `log10Scale`). */
  readonly scale: number;
  /** Exact cumulative `log10(scale)` (never underflows, even at depth 1000+!). */
  readonly log10Scale: number;
  /** Rotation angle `arg(affineScale)` in radians. */
  readonly rotation: number;
  /** True iff global `f64` coordinate space still resolves this frame (`scale >= 1e-13`). */
  readonly fitsInGlobalF64: boolean;
  /**
   * Optional composed alphabet from root M down to this frame — ONLY populated for
   * shallow stacks (`totalPeriodBigInt <= 18n`). Always `null` for deep stacks so
   * `composeAlphabets` can never cause exponential string/BigInt blowup!
   */
  readonly composedAlphabet: Alphabet | null;
};

type LocalWakeMetrics = {
  readonly center: Complex;
  readonly root: Complex;
  readonly affineScale: Complex;
  readonly scale: number;
};

const localWakeCache = new Map<string, LocalWakeMetrics>();

function getLocalWakeMetrics(alphabet: Alphabet): LocalWakeMetrics {
  const key = `${alphabet.B0}:${alphabet.B1}`;
  const hit = localWakeCache.get(key);
  if (hit) return hit;

  const n = alphabet.B0.length;
  const wake = landAlphabetWake(alphabet, {
    depth: Math.min(54, Math.max(32, n * 3 + 16)),
    sharpness: 5,
    escapeRadius: 1024,
  });
  const diff = cSub(wake.root, wake.center);
  const rawScale = cAbs(diff);
  // Guard against degenerate zero diff on extreme periods
  const safeDiff = rawScale > 1e-15 ? diff : { re: 0.25 / (n * n), im: 0 };
  const metrics: LocalWakeMetrics = {
    center: wake.center,
    root: wake.root,
    affineScale: cScale(safeDiff, 4), // (root - center) / 0.25
    scale: cAbs(safeDiff),
  };
  localWakeCache.set(key, metrics);
  return metrics;
}

/**
 * Compute a `StraighteningFrame` for a single container alphabet relative to its `parent`
 * in O(1) time without flattening `composeAlphabets`!
 */
export function computeStraighteningFrame(
  alphabet: Alphabet,
  parent: StraighteningFrame | null = null,
): StraighteningFrame {
  const stepPeriod = BigInt(alphabet.B0.length);
  const totalPeriodBigInt = parent ? parent.totalPeriodBigInt * stepPeriod : stepPeriod;
  const period =
    totalPeriodBigInt > BigInt(Number.MAX_SAFE_INTEGER)
      ? Number.MAX_SAFE_INTEGER
      : Number(totalPeriodBigInt);

  const local = getLocalWakeMetrics(alphabet);
  const localLog10 = Math.log10(Math.max(1e-300, local.scale / 0.25));
  const parentLog10 = parent ? parent.log10Scale : Math.log10(0.25);

  // Shallow containers (totalPeriod <= 18): optionally compose & land exact global wake for
  // crisp alignment in root-M global overlay mode.
  if (totalPeriodBigInt <= 18n && (!parent || parent.composedAlphabet !== null)) {
    const composed =
      parent && parent.composedAlphabet
        ? composeAlphabets(parent.composedAlphabet, alphabet)
        : alphabet;
    const wake = landAlphabetWake(composed, {
      depth: Math.min(60, Math.max(36, period * 3 + 18)),
      sharpness: 5,
      escapeRadius: 1024,
    });
    const diff = cSub(wake.root, wake.center);
    const scale = cAbs(diff);
    const affineScale = cScale(diff, 4);
    return {
      alphabet,
      totalPeriodBigInt,
      period,
      localCenter: local.center,
      localRoot: local.root,
      localAffineScale: local.affineScale,
      localScale: local.scale,
      center: wake.center,
      root: wake.root,
      affineScale,
      scale,
      log10Scale: Math.log10(Math.max(1e-300, scale)),
      rotation: cArg(diff),
      fitsInGlobalF64: scale >= 1e-13,
      composedAlphabet: composed,
    };
  }

  // Deep nested containers (arbitrary depth: 6, 20, 100, 1000+):
  // Pure parent-relative composition — ZERO `composeAlphabets`, ZERO flat BigInt!
  const guessCenter = parent
    ? cAdd(parent.center, cMul(parent.affineScale, local.center))
    : local.center;
  const guessRoot = parent
    ? cAdd(parent.center, cMul(parent.affineScale, local.root))
    : local.root;
  const affineScale = parent ? cMul(parent.affineScale, local.affineScale) : local.affineScale;

  let center = guessCenter;
  if (totalPeriodBigInt <= 48n && parent && parent.fitsInGlobalF64) {
    const solved = solveCenter(period, guessCenter);
    if (solved.converged && cAbs(cSub(solved.c, guessCenter)) < Math.max(1e-12, cAbs(affineScale))) {
      center = solved.c;
    }
  }

  const composedScale = cAbs(affineScale) * 0.25;
  const log10Scale = parentLog10 + localLog10;

  return {
    alphabet,
    totalPeriodBigInt,
    period,
    localCenter: local.center,
    localRoot: local.root,
    localAffineScale: local.affineScale,
    localScale: local.scale,
    center,
    root: guessRoot,
    affineScale,
    scale: composedScale,
    log10Scale,
    rotation: cArg(affineScale),
    fitsInGlobalF64: log10Scale >= -13,
    composedAlphabet: null,
  };
}

/**
 * Soft-Rebase Stack mirroring a factorized `bases = [A_1, ..., A_k]` path.
 * When empty, the active frame is root Mandelbrot `M` (`center = 0`, `affineScale = 1`).
 */
export class FrameStack {
  private readonly frames: StraighteningFrame[] = [];

  constructor(initialBases: readonly Alphabet[] = []) {
    for (const alpha of initialBases) {
      this.pushFrame(alpha);
    }
  }

  get depth(): number {
    return this.frames.length;
  }

  get bases(): readonly Alphabet[] {
    return this.frames.map((f) => f.alphabet);
  }

  get active(): StraighteningFrame | null {
    return this.frames.length > 0 ? this.frames[this.frames.length - 1]! : null;
  }

  get allFrames(): readonly StraighteningFrame[] {
    return this.frames;
  }

  get totalPeriodBigInt(): bigint {
    return this.active?.totalPeriodBigInt ?? 1n;
  }

  pushFrame(alphabet: Alphabet): StraighteningFrame {
    const frame = computeStraighteningFrame(alphabet, this.active);
    this.frames.push(frame);
    return frame;
  }

  popFrame(): StraighteningFrame | undefined {
    return this.frames.pop();
  }

  clear(): void {
    this.frames.length = 0;
  }

  /** Map a coordinate `zLocal` in the active baby M's model frame to global `c ∈ ℂ`. */
  localToGlobal(zLocal: Complex): Complex {
    const f = this.active;
    if (!f) return zLocal;
    return cAdd(f.center, cMul(f.affineScale, zLocal));
  }

  /** Map a global coordinate `cGlobal ∈ ℂ` into the active baby M's normalized model frame. */
  globalToLocal(cGlobal: Complex): Complex {
    const f = this.active;
    if (!f || !f.fitsInGlobalF64) return cGlobal;
    return cDiv(cSub(cGlobal, f.center), f.affineScale);
  }

  /** Current container center (or `0` at root M). */
  activeCenter(): Complex {
    return this.active?.center ?? C_ZERO;
  }

  /** Current container scale (`0.25` at root M, `|root - center|` inside a baby copy). */
  activeScale(): number {
    return this.active?.scale ?? 0.25;
  }

  /**
   * Fast O(1) soft-rebased landing of an `Address` inside the active frame:
   *   1. Lands `address.modelWord` on root M (short period/preperiod — instant, depth-independent!).
   *   2. Maps the local coordinate into the active baby copy via `localToGlobal`.
   *   3. Optionally refines with exact Newton (`solveMisiurewicz` / `solveCenter`) ONLY
   *      when the total expanded orbit length fits safely in `f64` (`<= 48` — checked
   *      via `totalBasePeriodBigInt` WITHOUT ever expanding `address.word`!).
   */
  landInActiveFrame(
    address: Address,
    opts: { readonly refine?: boolean } = {},
  ): {
    readonly c: Complex;
    readonly localC: Complex;
    readonly refined: boolean;
    readonly localLanded: LandedAddress;
  } {
    // Land the short model word directly on root M (depth-independent cost!)
    const modelAddr: Address = {
      kind: address.kind === "tuned-leaf" ? "model-leaf" : address.kind,
      bases: [],
      modelWord: address.modelWord,
      modelMates: address.kind === "center" ? address.modelMates : [address.modelWord],
      word: address.modelWord,
      mates: address.kind === "center" ? address.modelMates : [address.modelWord],
    };
    const localLanded = landAddress(modelAddr, {
      ray: { depth: 34, sharpness: 5, recordPath: false },
    });
    const localC = localLanded.c;
    const estimate = this.localToGlobal(localC);

    if (!this.active || opts.refine === false || !this.active.fitsInGlobalF64) {
      return {
        c: estimate,
        localC,
        refined: !this.active ? localLanded.refined : false,
        localLanded,
      };
    }

    // Check total orbit length via BigInt product BEFORE touching `address.word` so deep
    // addresses NEVER trigger lazy flat expansion!
    const totalP = totalBasePeriodBigInt(address.bases);
    const expandedPre = BigInt(address.modelWord.preperiod) * totalP;
    const expandedPer = BigInt(address.modelWord.period) * totalP;

    if (address.kind === "center" && expandedPer <= 44n) {
      const res = solveCenter(Number(expandedPer), estimate);
      if (res.converged && cAbs(cSub(res.c, estimate)) < this.active.scale * 4) {
        return { c: res.c, localC, refined: true, localLanded };
      }
    } else if (address.kind !== "center" && expandedPre + 1n + expandedPer <= 48n) {
      const res = solveMisiurewicz(Number(expandedPre + 1n), Number(expandedPer), estimate);
      if (res.converged && cAbs(cSub(res.c, estimate)) < this.active.scale * 4) {
        return { c: res.c, localC, refined: true, localLanded };
      }
    }

    return { c: estimate, localC, refined: false, localLanded };
  }
}
