/**
 * Pure TypeScript view-model / scene builder for the M6 Mandelbrot Spacetime Viewer (`view/`).
 *
 * Bridges `core/` v0.3 (decoupled `TimelineId = bigint`, `RECORD_VERSION = 3`, pure-bigint
 * `findPrimitiveInArc`, Φ v2 `bitrev-dyadic` grooves, pure-integer micro lightcones) and
 * `numerics/` (external ray tracing, Newton + soft ball cert, Green potential G_M(c), Douady–Hubbard
 * `FrameStack` soft-rebase, arbitrary-precision perturbation tiles) into JSON-serializable
 * scene packets for `site/index.html`.
 */

import {
  type Address,
  addressFromModelWord,
  centerFromLavaurs,
  modelLeafFromBytes,
  totalBasePeriodBigInt,
  tunedLeafFromBytes,
} from "../core/address/index.ts";
import { bytesFromWord, rationalToString } from "../core/codec/index.ts";
import {
  type Alphabet,
  PERIOD2_ALPHABET,
  alphabetFromPeriod,
  alphabetFromRootPair,
} from "../core/tuning/index.ts";
import {
  exactPeriod,
  findPrimitiveInArc,
} from "../core/combinatorics/index.ts";
import {
  buildPureWakeCatalog,
  createTimelineBall,
  defaultCellBits,
  findEraNear,
  formatTimelineBall,
  grooveCell,
  inTimelineBall,
  intersectTimelines,
  isPrimeBigInt,
  nextPrime,
  prevPrime,
  resolveExactMicro,
  resolvePerceptualMicro,
} from "../core/time/index.ts";
import {
  type Mint,
  type TimelineBall,
  ROOT_TIMELINE,
  createMint,
  deserializeMint,
  serializeMint,
  serializeRelativeMint,
  verifyMintGroove,
} from "../core/record/index.ts";
import { type Rational, reduceRational, toRational } from "../core/word/index.ts";
import {
  type MediaKind,
  type MediaManifest,
  type MediaUrlSnapshotMeta,
  decodeMediaLeafPointer,
} from "../storage/media-pointer.ts";
import {
  CUT_PROFILE_DEFAULT,
  CUT_PROFILE_EXPLODE_LEGACY,
  type CutProfileV1,
  cutPayloadPure,
} from "../userland/cut-pure.ts";
import type { CachedLandingCoords } from "./landing-cache.ts";

/** Optional display hints from a self-hosting CAR without saved base labels. */
export function inferQuineLabels(records: readonly { mint: Mint }[]) {
  const labels = new Map<string, string>();
  const decoder = new TextDecoder();
  for (const { mint: { place } } of records) {
    if (place.bases.length !== 1 || place.kind !== 'tuned-leaf') continue;
    let text: string;
    try { text = decoder.decode(bytesFromWord(place.modelWord)).trim(); }
    catch { continue; } // A valid address need not carry a byte-aligned text payload.
    const base = place.bases[0]!;
    const root = `${base.B0}:${base.B1}`;
    const heading = text.match(/^#\s+(.+?)\s+[—–-]\s+Self-Hosting/i);
    if (heading?.[1] && !labels.has(root)) labels.set(root, heading[1]);
    const manifest = text.match(/\[\[([^\[\]]+)\]\]\s*·\s*sha256:[0-9a-fA-F]{64}\s*\(\d+B\)\s*·\s*base:([01]+:[01]+)/);
    if (manifest?.[1] && manifest[2]) labels.set(`${root}/${manifest[2]}`, manifest[1].trim());
  }
  return labels;
}

/** Minimal structural cache interface accepted by `landPersistedMint` (browser & Node safe). */
export type LandingCoordsCacheLike = {
  getCoords(key: string): CachedLandingCoords | undefined;
  setCoords(key: string, coords: CachedLandingCoords): void;
  keyFor?(place: Address): string;
};

function defaultAddressKey(place: Address): string {
  const basesStr = place.bases.map((b) => `${b.B0}:${b.B1}`).join("/");
  const wordStr = `${place.modelWord.preperiod}:${place.modelWord.period}:${place.modelWord.bits.toString(16)}`;
  return `numerics-v1|${place.kind}|${basesStr}|${wordStr}`;
}

function uint8ToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
  }
  let bin = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    bin += String.fromCharCode(...bytes.subarray(i, Math.min(bytes.length, i + step)));
  }
  return btoa(bin);
}
import {
  type Complex,
  type Vec3,
  FrameStack,
  boettcherAngle,
  complexToBoundaryS2,
  complexToPoincareBall,
  complexToRiemannSphere,
  decimalToBigFixed,
  floatToBigFixed,
  greenPotential,
  hopfLiftToS3,
  hyperbolicScaleAltitude,
  landAddress,
  landAlphabetWake,
  landGrooveCell,
  renderPerturbationTile,
  stereographicS3ToR3,
  temporalPhaseForPrime,
  traceExternalRay,
  wordToAngle,
} from "../numerics/index.ts";

export type BasePairSpec = {
  readonly B0: string;
  readonly B1: string;
  readonly label?: string;
  /** Optional local model-M center of this base step inside its immediate parent frame (for `#camSphere` portals). */
  readonly localCenter?: Complex;
};

export type TimelinePresetId =
  | "root"
  | "p2"
  | "p3-rabbit"
  | "p3-airplane"
  | "p2-p2"
  | "p2-p3";

export type TimelinePreset = {
  readonly id: TimelinePresetId;
  readonly label: string;
  readonly description: string;
  readonly bases: readonly Alphabet[];
  readonly baseSpecs: readonly BasePairSpec[];
  /** Suggested camera view `[centerRe, centerIm, halfWidth]` when focusing this container. */
  readonly view: readonly [number, number, number];
};

function toBaseSpecs(bases: readonly Alphabet[], prevSpecs?: readonly BasePairSpec[]): BasePairSpec[] {
  if (bases.length === 0) return [];
  const stack = new FrameStack(bases);
  return stack.allFrames.map((frame, i) => ({
    B0: frame.alphabet.B0,
    B1: frame.alphabet.B1,
    ...(prevSpecs?.[i]?.label !== undefined ? { label: prevSpecs[i]!.label } : {}),
    localCenter: frame.localCenter,
  }));
}

export function getTimelinePresets(): readonly TimelinePreset[] {
  const p2 = PERIOD2_ALPHABET;
  const p3Rabbit = alphabetFromPeriod(3, 0);
  const p3Airplane = alphabetFromPeriod(3, 1);
  return [
    {
      id: "root",
      label: "Root M (untuned)",
      description: "Main Mandelbrot set — untuned global container",
      bases: [],
      baseSpecs: [],
      view: [-0.65, 0, 1.9],
    },
    {
      id: "p2",
      label: "P2 Basilica (1/3, 2/3)",
      description: "Period-2 bulb c0 = −1 (tuning 0↦01, 1↦10)",
      bases: [p2],
      baseSpecs: [{ B0: p2.B0, B1: p2.B1, label: "P2 Basilica" }],
      view: [-1.18, 0, 0.72],
    },
    {
      id: "p3-rabbit",
      label: "P3 Rabbit (1/7, 2/7)",
      description: "Period-3 Douady rabbit c0 ≈ −0.123 + 0.745i",
      bases: [p3Rabbit],
      baseSpecs: [{ B0: p3Rabbit.B0, B1: p3Rabbit.B1, label: "P3 Rabbit" }],
      view: [-0.15, 0.78, 0.42],
    },
    {
      id: "p3-airplane",
      label: "P3 Airplane (3/7, 4/7)",
      description: "Period-3 real minibrot c0 ≈ −1.755",
      bases: [p3Airplane],
      baseSpecs: [{ B0: p3Airplane.B0, B1: p3Airplane.B1, label: "P3 Airplane" }],
      view: [-1.76, 0, 0.14],
    },
    {
      id: "p2-p2",
      label: "P2 × P2 (Nested Period-4)",
      description: "Double-tuned Period-2 inside Period-2 (c0 ≈ −1.311)",
      bases: [p2, p2],
      baseSpecs: [
        { B0: p2.B0, B1: p2.B1, label: "P2" },
        { B0: p2.B0, B1: p2.B1, label: "P2" },
      ],
      view: [-1.32, 0, 0.22],
    },
    {
      id: "p2-p3",
      label: "P2 × P3 Rabbit (Nested Period-6)",
      description: "Period-3 rabbit tuned inside Period-2 Basilica",
      bases: [p2, p3Rabbit],
      baseSpecs: [
        { B0: p2.B0, B1: p2.B1, label: "P2" },
        { B0: p3Rabbit.B0, B1: p3Rabbit.B1, label: "P3 Rabbit" },
      ],
      view: [-1.15, 0.26, 0.28],
    },
  ];
}

export function resolvePreset(id: string): TimelinePreset {
  const presets = getTimelinePresets();
  return presets.find((p) => p.id === id) ?? presets[0]!;
}

/**
 * Compact container path for HUD / molecule labels.
 * Collapses trailing explode-nest steps `χ1 → χ2 → … → χN` into `χ1…χN` (or just `χN` when alone).
 */
export function formatContainerLabel(
  baseSpecs: readonly { readonly B0: string; readonly B1: string; readonly label?: string }[],
): string {
  if (baseSpecs.length === 0) return "Root M";
  const labels = baseSpecs.map((s) => s.label || `P${s.B0.length}`);
  let i = labels.length - 1;
  while (i >= 0 && /^χ\d+$/.test(labels[i]!)) i--;
  const head = labels.slice(0, i + 1);
  const nestCount = labels.length - 1 - i;
  if (nestCount === 0) return labels.join(" → ");
  const nestTail = labels[labels.length - 1]!;
  const nest =
    nestCount === 1 ? nestTail : nestCount === 2 ? `χ1 → ${nestTail}` : `χ1…${nestTail}`;
  return head.length === 0 ? nest : `${head.join(" → ")} → ${nest}`;
}

/** Innermost base label — used as the short `@ …` suffix on molecule labels. */
export function tipContainerLabel(
  baseSpecs: readonly { readonly B0: string; readonly B1: string; readonly label?: string }[],
): string {
  if (baseSpecs.length === 0) return "Root M";
  const last = baseSpecs[baseSpecs.length - 1]!;
  return last.label || `P${last.B0.length}`;
}

/** Resolve an explicit base chain (from container breadcrumbs) or fall back to a named preset. */
export function resolveBases(
  presetId?: string,
  baseSpecs?: readonly BasePairSpec[],
): { readonly bases: readonly Alphabet[]; readonly label: string; readonly presetId: TimelinePresetId } {
  if (baseSpecs !== undefined) {
    const bases = baseSpecs.map((s) => alphabetFromRootPair(s.B0, s.B1));
    const label = formatContainerLabel(baseSpecs);
    return { bases, label, presetId: bases.length === 0 ? "root" : (presetId as TimelinePresetId) ?? "root" };
  }
  const preset = resolvePreset(presetId ?? "root");
  return { bases: preset.bases, label: preset.label, presetId: preset.id };
}

export type SerializedWake = {
  readonly id: string;
  readonly label: string;
  readonly period: number;
  readonly B0: string;
  readonly B1: string;
  readonly root: Complex;
  readonly center: Complex;
  readonly radius: number;
  readonly loPath: readonly Complex[];
  readonly hiPath: readonly Complex[];
};

let cachedBaseWakes: readonly SerializedWake[] | null = null;

/** Precompute & cache the primary low-period wakes (P2, P3×3, P4×3) for overlay rendering. */
export function getLandmarkWakes(): readonly SerializedWake[] {
  if (cachedBaseWakes) return cachedBaseWakes;
  const specs: Array<{ id: string; label: string; alphabet: Alphabet }> = [
    { id: "p2", label: "P2 Basilica (1/3,2/3)", alphabet: PERIOD2_ALPHABET },
    { id: "p3-0", label: "P3 Rabbit (1/7,2/7)", alphabet: alphabetFromPeriod(3, 0) },
    { id: "p3-1", label: "P3 Airplane (3/7,4/7)", alphabet: alphabetFromPeriod(3, 1) },
    { id: "p3-2", label: "P3 Rabbit⁻ (5/7,6/7)", alphabet: alphabetFromPeriod(3, 2) },
    { id: "p4-0", label: "P4 Bulb (1/15,2/15)", alphabet: alphabetFromPeriod(4, 0) },
    { id: "p4-2", label: "P4 Basilica² (6/15,9/15)", alphabet: alphabetFromPeriod(4, 2) },
  ];
  cachedBaseWakes = specs.map((s) => {
    const landed = landAlphabetWake(s.alphabet, { depth: 34, sharpness: 5, escapeRadius: 1024 });
    return {
      id: s.id,
      label: s.label,
      period: landed.period,
      B0: s.alphabet.B0,
      B1: s.alphabet.B1,
      root: landed.root,
      center: landed.center,
      radius: landed.radius,
      loPath: trimPathToViewport(landed.loRay.path, 4.5),
      hiPath: trimPathToViewport(landed.hiRay.path, 4.5),
    };
  });
  return cachedBaseWakes;
}

/** Trim outer ray points far outside `|c| > maxR` while keeping one anchor point at the outer rim. */
function trimPathToViewport(path: readonly Complex[], maxR = 5.0): Complex[] {
  if (path.length === 0) return [];
  const out: Complex[] = [];
  for (let i = 0; i < path.length; i++) {
    const pt = path[i]!;
    const r = Math.hypot(pt.re, pt.im);
    if (r <= maxR) {
      if (out.length === 0 && i > 0) {
        const prev = path[i - 1]!;
        const rPrev = Math.hypot(prev.re, prev.im);
        const t = rPrev > r ? (maxR - r) / (rPrev - r) : 0;
        out.push({
          re: pt.re + t * (prev.re - pt.re),
          im: pt.im + t * (prev.im - pt.im),
        });
      }
      out.push(pt);
    }
  }
  if (out.length === 0) out.push(path[path.length - 1]!);
  return out;
}

export type GrooveStatePacket = {
  readonly presetId: TimelinePresetId;
  readonly presetLabel: string;
  readonly baseSpecs: readonly BasePairSpec[];
  readonly p: string;
  readonly prevP: string | null;
  readonly nextP: string;
  readonly cellBits: number;
  readonly defaultCellBits: number;
  readonly cellIndex: string;
  readonly modelPrefix: string;
  /** Coordinate space of `loPath`/`hiPath`/`seedPath`: `"global"` (root M) or `"local"` (soft-rebased baby M). */
  readonly coordSpace: "global" | "local";
  readonly angles: readonly [number, number, number];
  readonly loRational: string;
  readonly hiRational: string;
  readonly seedRational: string;
  readonly loPath: readonly Complex[];
  readonly hiPath: readonly Complex[];
  readonly seedPath: readonly Complex[];
  readonly seedEndpoint: Complex;
  /** Always populated: local straightened-frame rays in the active container's normalized M frame! */
  readonly localLoPath: readonly Complex[];
  readonly localHiPath: readonly Complex[];
  readonly localSeedPath: readonly Complex[];
  readonly localSeedEndpoint: Complex;
  readonly perceptual: {
    readonly homeWake: string | null;
    readonly lowestContainedWake: string | null;
    readonly containedCount: number;
    readonly overlappingCount: number;
    readonly midpointKneading: string;
    readonly midpointInternalPeriods: readonly number[];
  };
};

const sharedCatalog = buildPureWakeCatalog(6);

/**
 * Compute the live Φ v2 macro groove wedge + pure-integer perceptual micro view for prime tick `p`.
 *
 * Depth-independent (Fix #1 + Fix #2):
 *   - Always traces the short model-frame groove rays (`modelLo`, `modelHi`, `modelSeedTip`)
 *     on the normalized straightened copy `M` in O(1) time (never explodes at depth 6, 20, 100+!).
 *   - When the container stack is shallow (`Π period <= 12`), ALSO traces global root-M rays
 *     so shallow containers display exact global overlays when viewing Root M.
 *   - For deep containers (`Π period > 12`), returns soft-rebased paths directly without
 *     ever expanding `cell.lo` / `cell.hi` / `cell.seedTip`!
 */
export function buildGrooveState(params: {
  readonly presetId?: string;
  readonly baseSpecs?: readonly BasePairSpec[];
  readonly p: bigint;
  readonly cellBits?: number;
  readonly coordSpace?: "auto" | "global" | "local";
}): GrooveStatePacket {
  const { bases, label, presetId } = resolveBases(params.presetId, params.baseSpecs);
  const resolvedSpecs = params.baseSpecs ?? resolvePreset(presetId).baseSpecs;
  const p = isPrimeBigInt(params.p) ? params.p : nextPrime(params.p < 2n ? 2n : params.p);
  const defL = defaultCellBits(p);
  const cellBits = params.cellBits ?? defL;

  const cell = grooveCell(p, cellBits, bases, { assumePrime: true });
  const totalBasePeriod = totalBasePeriodBigInt(bases);
  const shallowEnoughForGlobal = bases.length === 0 || totalBasePeriod <= 12n;
  const useLocal =
    params.coordSpace === "local" ||
    (params.coordSpace !== "global" && !shallowEnoughForGlobal);

  const rayOpts = { depth: 34, sharpness: 5, escapeRadius: 1024 };
  const localLoRay = traceExternalRay(cell.modelLo, rayOpts);
  const localHiRay = traceExternalRay(cell.modelHi, rayOpts);
  const localSeedRay = traceExternalRay(cell.modelSeedTip, rayOpts);
  const localLoPath = trimPathToViewport(localLoRay.path, 4.5);
  const localHiPath = trimPathToViewport(localHiRay.path, 4.5);
  const localSeedPath = trimPathToViewport(localSeedRay.path, 4.5);

  let angles: readonly [number, number, number];
  let loRational: string;
  let hiRational: string;
  let seedRational: string;
  let loPath: readonly Complex[];
  let hiPath: readonly Complex[];
  let seedPath: readonly Complex[];
  let seedEndpoint: Complex;

  if (useLocal || !shallowEnoughForGlobal) {
    angles = [
      wordToAngle(cell.modelLo),
      wordToAngle(cell.modelSeedTip),
      wordToAngle(cell.modelHi),
    ];
    loRational = rationalToString(toRational(cell.modelLo));
    hiRational = rationalToString(toRational(cell.modelHi));
    seedRational = rationalToString(toRational(cell.modelSeedTip));
    loPath = localLoPath;
    hiPath = localHiPath;
    seedPath = localSeedPath;
    seedEndpoint = localSeedRay.endpoint;
  } else if (bases.length === 0) {
    angles = [
      wordToAngle(cell.modelLo),
      wordToAngle(cell.modelSeedTip),
      wordToAngle(cell.modelHi),
    ];
    loRational = rationalToString(toRational(cell.modelLo));
    hiRational = rationalToString(toRational(cell.modelHi));
    seedRational = rationalToString(toRational(cell.modelSeedTip));
    loPath = localLoPath;
    hiPath = localHiPath;
    seedPath = localSeedPath;
    seedEndpoint = localSeedRay.endpoint;
  } else {
    const wedge = landGrooveCell(cell, rayOpts);
    angles = wedge.angles;
    loRational = rationalToString(toRational(cell.lo));
    hiRational = rationalToString(toRational(cell.hi));
    seedRational = rationalToString(toRational(cell.seedTip));
    loPath = trimPathToViewport(wedge.loRay.path, 4.5);
    hiPath = trimPathToViewport(wedge.hiRay.path, 4.5);
    seedPath = trimPathToViewport(wedge.seedRay.path, 4.5);
    seedEndpoint = wedge.seedRay.endpoint;
  }

  const perc = resolvePerceptualMicro(cell, { catalog: sharedCatalog, kneadingLen: 12 });

  const prevP = p > 2n ? prevPrime(p - 1n) : null;
  const nextP = nextPrime(p + 1n);

  return {
    presetId,
    presetLabel: label,
    baseSpecs: toBaseSpecs(bases, resolvedSpecs),
    p: p.toString(),
    prevP: prevP !== null ? prevP.toString() : null,
    nextP: nextP.toString(),
    cellBits,
    defaultCellBits: defL,
    cellIndex: cell.cellIndex.toString(),
    modelPrefix: cell.modelPrefix,
    coordSpace: useLocal ? "local" : "global",
    angles,
    loRational,
    hiRational,
    seedRational,
    loPath,
    hiPath,
    seedPath,
    seedEndpoint,
    localLoPath,
    localHiPath,
    localSeedPath,
    localSeedEndpoint: localSeedRay.endpoint,
    perceptual: {
      homeWake: perc.homeWake
        ? `${perc.homeWake.id} (p=${perc.homeWake.period}, ${perc.homeWake.internalAddress})`
        : null,
      lowestContainedWake: perc.lowestContainedWake
        ? `${perc.lowestContainedWake.id} (p=${perc.lowestContainedWake.period}, ${perc.lowestContainedWake.internalAddress})`
        : null,
      containedCount: perc.containedWakes.length,
      overlappingCount: perc.overlappingCount,
      midpointKneading: perc.midpointKneading,
      midpointInternalPeriods: perc.midpointInternalPeriods,
    },
  };
}

export type TimelineLensPreset = {
  readonly id: string;
  readonly label: string;
  readonly modulus: string;
  readonly residue: string;
  readonly color: string;
  readonly description: string;
};

/** Built-in Prüfer polarizer presets demonstrating forks (mod 3) & coprime CRT meetings (mod 15). */
export function getPruferLensPresets(): readonly TimelineLensPreset[] {
  return [
    {
      id: "root",
      label: "#0 All Primes (Q=1)",
      modulus: "1",
      residue: "0",
      color: "#57d1ff",
      description: "Unpolarized root axis U(0, 1) — passes every prime molecule |p, a⟩",
    },
    {
      id: "mod3-1",
      label: "Alice Fork: p≡1 (mod 3)",
      modulus: "3",
      residue: "1",
      color: "#ff9b42",
      description: "3-adic branch U(1, 3) — strictly disjoint from p≡2 (mod 3)",
    },
    {
      id: "mod3-2",
      label: "Fork B: p≡2 (mod 3)",
      modulus: "3",
      residue: "2",
      color: "#ff5c8a",
      description: "3-adic branch U(2, 3) — strictly disjoint from Alice Fork",
    },
    {
      id: "mod5-2",
      label: "Bob Channel: p≡2 (mod 5)",
      modulus: "5",
      residue: "2",
      color: "#80ff80",
      description: "5-adic channel U(2, 5) — coprime to mod 3, intersects Alice infinitely often!",
    },
    {
      id: "mod15-7",
      label: "CRT Meeting: p≡7 (mod 15)",
      modulus: "15",
      residue: "7",
      color: "#d48cff",
      description: "Exact intersection U(1, 3) ∩ U(2, 5) = U(7, 15) — synchronous Alice+Bob ticks",
    },
    {
      id: "mod9-4",
      label: "Alice Sub-branch: p≡4 (mod 9)",
      modulus: "9",
      residue: "4",
      color: "#ffd166",
      description: "Nested child U(4, 9) ⊂ U(1, 3) — 3× time dilation inside Alice Fork",
    },
  ];
}

export type LandedMediaInfo = {
  readonly manifestCid: string;
  readonly kind: MediaKind;
  readonly mimeType: string;
  readonly filename: string;
  readonly byteLength: number;
  readonly sha256Hex: string;
  readonly chunkCount: number;
  readonly contentUrl: string;
  readonly urlMeta?: MediaUrlSnapshotMeta;
};

export type LandedMintPacket = {
  readonly id: string;
  /** Layer-1 IPLD CIDv1 (`CODEC_RAW`) of this mint's exact lossless v4 wire bytes (when persisted). */
  readonly cid?: string;
  /** True when this mint is an empty-payload visit tick (`.1(0)` tip). */
  readonly isVisit?: boolean;
  /** Present when this mint's `.w1` leaf is an `AESA` 36-byte content-addressed media pointer. */
  readonly media?: LandedMediaInfo;
  readonly label: string;
  readonly kind: Address["kind"];
  /** Advisory creation lens label (note: v4 Mint molecule on wire is identity-free!). */
  readonly timelineLabel: string;
  readonly timelineModulus: string;
  readonly timelineResidue: string;
  readonly presetId: TimelinePresetId;
  readonly containerLabel: string;
  readonly baseSpecs: readonly BasePairSpec[];
  readonly p: string;
  readonly primalityTests: number;
  readonly wireBytes: number;
  /** O(1) anchor-relative wire byte size when anchored to this mint's container. */
  readonly relativeWireBytes: number;
  readonly wireHex: string;
  readonly consistent: boolean;
  readonly matchedDepth: number;
  readonly surplusBits: number;
  readonly withinBVRegime: boolean;
  readonly modelBits: number;
  readonly flatBits: number;
  readonly flatBitsExact: string;
  readonly decodedUtf8: string | null;
  /** Global root-M approximate coordinate `c ∈ ℂ`. */
  readonly c: Complex;
  /** Local straightened-frame coordinate `z_local ∈ M` inside this mint's own container! */
  readonly localC: Complex;
  readonly root: Complex | null;
  readonly localScale: number;
  readonly scaleAltitude: number;
  readonly greenPotential: number;
  /** Canonical Poincaré Bulk Ball (`H^3` / Stokes-Bloch `B^3`, `|p| < 1`) coordinate. */
  readonly ballPos: Vec3;
  /** Pure boundary direction `S^2` (`|p| = 1`, chiral N/S poles). */
  readonly boundaryPos: Vec3;
  /** Backward-compatible alias for `ballPos` (replaces outward-lifted Riemann shell). */
  readonly spherePos: Vec3;
  /** Temporal phase `ψ ∈ [0, 2π)` for the Hopf `S^1` fiber over `boundaryPos`. */
  readonly hopfPhase: number;
  /** Stereographic `R^3` projection of the Hopf lift `S^3 -> S^2` at `(boundaryPos, hopfPhase)`. */
  readonly hopfPos: Vec3;
  readonly certifiedRadius: number | null;
  readonly refined: boolean;
  readonly rayPaths: readonly (readonly Complex[])[];
  readonly localRayPaths: readonly (readonly Complex[])[];
  readonly summary: string;
};

/**
 * Mint a real `core/record` v4 identity-free `Mint` molecule `|p, a⟩` using CRT-coupled
 * Prüfer AP-jump `findEraNear(..., { timeline })`, verify with `verifyMintGroove`,
 * serialize to both standalone and O(1) anchor-relative wire bytes, and project onto
 * `ℂ`, the Poincaré Bulk Ball (`H^3`/`B^3`), and the Hopf `S^3` phase fiber.
 */
export function mintAndLandPlace(params: {
  readonly presetId?: string;
  readonly baseSpecs?: readonly BasePairSpec[];
  readonly timeline?: TimelineBall;
  readonly mode: "text" | "center" | "bytes";
  readonly text?: string;
  /** Optional raw bytes payload (e.g., 36-byte `AESA` Layer-1 media pointer). */
  readonly rawBytes?: Uint8Array;
  /** Optional display label override when minting raw bytes / media pointers. */
  readonly labelOverride?: string;
  /** Optional resolved media metadata to attach to the landed viewer packet. */
  readonly media?: LandedMediaInfo;
  readonly centerPeriod?: number;
  readonly centerIndex?: number;
  readonly pStart: bigint;
  readonly searchCellBits?: number;
}): LandedMintPacket {
  const { bases, label: containerLabel, presetId } = resolveBases(params.presetId, params.baseSpecs);
  const resolvedSpecs = params.baseSpecs ?? resolvePreset(presetId).baseSpecs;
  const tipLabel = tipContainerLabel(resolvedSpecs);
  const timeline: TimelineBall = params.timeline ?? ROOT_TIMELINE;
  let place: Address;
  let label: string;

  if (params.mode === "center") {
    const period = Math.max(1, Math.min(8, Math.trunc(params.centerPeriod ?? 3)));
    const idx = Math.max(0, Math.trunc(params.centerIndex ?? 0));
    const baseCenter = centerFromLavaurs(period, idx);
    place =
      bases.length === 0
        ? baseCenter
        : addressFromModelWord("center", baseCenter.modelWord, bases);
    label = `Center p=${period}#${idx}${bases.length ? ` @ ${tipLabel}` : ""}`;
  } else if (params.mode === "bytes") {
    const bytes = params.rawBytes ?? new Uint8Array(0);
    place =
      bases.length === 0
        ? modelLeafFromBytes(bytes)
        : tunedLeafFromBytes(bytes, bases);
    label = params.labelOverride ?? `[${bytes.length}B]`;
    if (bases.length > 0 && !label.includes("@")) label += ` @ ${tipLabel}`;
  } else {
    const rawText = params.text ?? "A";
    const bytes = new TextEncoder().encode(rawText);
    place =
      bases.length === 0
        ? modelLeafFromBytes(bytes)
        : tunedLeafFromBytes(bytes, bases);
    label = rawText.length === 0 ? "∅ (tip)" : `"${rawText}"`;
    if (bases.length > 0) label += ` @ ${tipLabel}`;
  }

  const pStart = params.pStart < 2n ? 2n : params.pStart;
  const minProtocolL = defaultCellBits(pStart);
  const searchL = Math.max(minProtocolL, params.searchCellBits ?? minProtocolL);
  const era = findEraNear(place, pStart, { cellBits: searchL, timeline });
  if (!era) {
    throw new Error(
      `No matching prime era found within search budget from p=${pStart} on ${formatTimelineBall(timeline)}`,
    );
  }

  const mint = createMint({ p: era.cell.p, place });
  const verify = verifyMintGroove(mint, { timeline });
  const wire = serializeMint(mint);
  const relWire = serializeRelativeMint(mint, bases);
  const exact = resolveExactMicro(verify.cell, place);

  const totalBasePeriod = totalBasePeriodBigInt(bases);
  const shallow = bases.length === 0 || totalBasePeriod <= 12n;
  let cPt: Complex;
  let localCPt: Complex;
  let rootPt: Complex | null = null;
  let localScale = 0;
  let certifiedRadius: number | null = null;
  let refined = false;
  let rayPaths: readonly (readonly Complex[])[] = [];
  let localRayPaths: readonly (readonly Complex[])[] = [];
  let summary: string;

  // Always compute local container-frame landing (fast, short modelWord, O(1)!)
  const modelAddr: Address = {
    kind: place.kind === "tuned-leaf" ? "model-leaf" : place.kind,
    bases: [],
    modelWord: place.modelWord,
    modelMates: place.kind === "center" ? place.modelMates : [place.modelWord],
    word: place.modelWord,
    mates: place.kind === "center" ? place.modelMates : [place.modelWord],
  };

  if (bases.length === 0) {
    const landed = landAddress(place, { ray: { depth: 42, sharpness: 5, escapeRadius: 2048 } });
    cPt = landed.c;
    localCPt = landed.c;
    rootPt = landed.root;
    localScale = landed.localScale;
    certifiedRadius = landed.certifiedRadius;
    refined = landed.refined;
    rayPaths = landed.rays.map((r) => trimPathToViewport(r.path, 4.5));
    localRayPaths = rayPaths;
    summary = landed.summary;
  } else if (!shallow) {
    const stack = new FrameStack(bases);
    const rebased = stack.landInActiveFrame(place, { refine: true });
    cPt = rebased.c;
    localCPt = rebased.localC;
    localScale = stack.activeScale();
    refined = rebased.refined;
    const localLanded = landAddress(modelAddr, {
      ray: { depth: 36, sharpness: 5, escapeRadius: 1024, recordPath: true },
    });
    localRayPaths = localLanded.rays.map((r) => trimPathToViewport(r.path, 4.5));
    summary = `${place.kind} (soft-rebased depth=${bases.length}, P=${totalBasePeriod.toString()})`;
  } else {
    const landed = landAddress(place, { ray: { depth: 42, sharpness: 5, escapeRadius: 2048 } });
    const localLanded = landAddress(modelAddr, {
      ray: { depth: 36, sharpness: 5, escapeRadius: 1024, recordPath: true },
    });
    cPt = landed.c;
    localCPt = localLanded.c;
    rootPt = landed.root;
    localScale = landed.localScale;
    certifiedRadius = landed.certifiedRadius;
    refined = landed.refined;
    rayPaths = landed.rays.map((r) => trimPathToViewport(r.path, 4.5));
    localRayPaths = localLanded.rays.map((r) => trimPathToViewport(r.path, 4.5));
    summary = landed.summary;
  }

  const gp = greenPotential(cPt, 256);
  const approxScale =
    localScale > 0
      ? localScale
      : Math.pow(10, -Math.min(280, bases.length * 2.5));
  const scaleAlt = hyperbolicScaleAltitude(approxScale);
  const boundaryPos = complexToBoundaryS2(cPt);
  const ballPos = complexToPoincareBall(cPt, {
    altitude: scaleAlt,
    greenPotential: gp.potential,
  });
  const hopfPhase = temporalPhaseForPrime(era.cell.p, timeline.modulus);
  const hopfPos = stereographicS3ToR3(hopfLiftToS3(boundaryPos, hopfPhase));

  let decodedUtf8: string | null = null;
  if (place.kind !== "center" && params.mode !== "bytes") {
    try {
      const b = bytesFromWord(place.modelWord);
      decodedUtf8 = new TextDecoder().decode(b);
    } catch {
      decodedUtf8 = null;
    }
  }

  const wireHex = Array.from(wire)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

  return {
    id: `m-${era.cell.p.toString()}-${wireHex}`,
    ...(params.media !== undefined ? { media: params.media } : {}),
    label,
    kind: place.kind,
    timelineLabel: formatTimelineBall(timeline),
    timelineModulus: timeline.modulus.toString(),
    timelineResidue: timeline.residue.toString(),
    presetId,
    containerLabel,
    baseSpecs: toBaseSpecs(bases, resolvedSpecs),
    p: era.cell.p.toString(),
    primalityTests: era.primalityTests,
    wireBytes: wire.length,
    relativeWireBytes: relWire.length,
    wireHex,
    consistent: verify.consistent,
    matchedDepth: exact.matchedDepth,
    surplusBits: exact.surplusBitsOverDefault,
    withinBVRegime: verify.withinBVRegime,
    modelBits: exact.modelBits,
    flatBits: exact.flatBits,
    flatBitsExact: exact.flatBitsBigInt.toString(),
    decodedUtf8,
    c: cPt,
    localC: localCPt,
    root: rootPt,
    localScale,
    scaleAltitude: scaleAlt,
    greenPotential: gp.potential,
    ballPos,
    boundaryPos,
    spherePos: ballPos,
    hopfPhase,
    hopfPos,
    certifiedRadius,
    refined,
    rayPaths,
    localRayPaths,
    summary,
  };
}

/** Build viewer-ready `LandedMediaInfo` from a `MediaManifest` + its CIDv1. */
export function toLandedMediaInfo(manifestCid: string, manifest: MediaManifest): LandedMediaInfo {
  return {
    manifestCid,
    kind: manifest.kind,
    mimeType: manifest.mimeType,
    filename: manifest.filename,
    byteLength: manifest.byteLength,
    sha256Hex: manifest.sha256Hex,
    chunkCount: manifest.chunks.length,
    contentUrl: `/api/media/${manifestCid}`,
    ...(manifest.urlMeta !== undefined ? { urlMeta: manifest.urlMeta } : {}),
  };
}

/**
 * Reconstruct a full viewer `LandedMintPacket` from raw persisted Layer-1 `core/record` v4
 * wire bytes (`Uint8Array` or `Mint`), re-verifying its groove law from scratch!
 * Automatically detects `AESA` 36-byte media pointer leaves and attaches `media` info
 * via the optional `resolveMediaManifest` callback.
 */
export function landPersistedMint(
  mintOrWire: Mint | Uint8Array,
  meta: {
    readonly cid?: string;
    readonly label?: string;
    readonly containerLabel?: string;
    readonly presetId?: string;
    readonly timelineModulus?: string;
    readonly timelineResidue?: string;
    readonly isVisit?: boolean;
    readonly baseLabels?: readonly (string | undefined)[];
    readonly resolveMediaManifest?: (manifestCid: string) => MediaManifest | null;
    /** Omit heavy polyline ray arrays during bulk frame init (`false` by default in lazy frame mode). */
    readonly includeRays?: boolean;
    /** Optional disposable sidecar cache (`Address + numericsVersion -> landed coords`). */
    readonly landingCache?: LandingCoordsCacheLike;
  } = {},
): LandedMintPacket {
  const includeRays = meta.includeRays !== false;
  const wire =
    mintOrWire instanceof Uint8Array ? mintOrWire : serializeMint(mintOrWire);
  const mint = deserializeMint(wire);
  const place = mint.place;
  const bases = place.bases;
  const timeline =
    meta.timelineModulus && BigInt(meta.timelineModulus) > 1n
      ? createTimelineBall(BigInt(meta.timelineModulus), BigInt(meta.timelineResidue ?? "1"))
      : ROOT_TIMELINE;

  const verify = verifyMintGroove(mint, { timeline });
  const relWire = serializeRelativeMint(mint, bases);
  const exact = resolveExactMicro(verify.cell, place);

  const prevSpecs: BasePairSpec[] = bases.map((b, i) => ({
    B0: b.B0,
    B1: b.B1,
    ...(meta.baseLabels?.[i] !== undefined ? { label: meta.baseLabels[i]! } : {}),
  }));
  const containerLabel = meta.containerLabel ?? formatContainerLabel(prevSpecs);
  const tipLabel = tipContainerLabel(prevSpecs);

  const totalBasePeriod = totalBasePeriodBigInt(bases);
  const shallow = bases.length === 0 || totalBasePeriod <= 12n;

  let cPt: Complex;
  let localCPt: Complex;
  let rootPt: Complex | null = null;
  let localScale = 0;
  let certifiedRadius: number | null = null;
  let refined = false;
  let rayPaths: readonly (readonly Complex[])[] = [];
  let localRayPaths: readonly (readonly Complex[])[] = [];
  let summary: string;
  let gpPotential: number;

  const cacheKey =
    !includeRays && meta.landingCache
      ? (meta.landingCache.keyFor ? meta.landingCache.keyFor(place) : defaultAddressKey(place))
      : null;
  const cached = cacheKey && meta.landingCache ? meta.landingCache.getCoords(cacheKey) : undefined;

  if (cached) {
    cPt = cached.c;
    localCPt = cached.localC;
    rootPt = cached.root;
    localScale = cached.localScale;
    certifiedRadius = cached.certifiedRadius;
    refined = cached.refined;
    gpPotential = cached.greenPotential;
    summary = cached.summary;
  } else {
    const modelAddr: Address = {
      kind: place.kind === "tuned-leaf" ? "model-leaf" : place.kind,
      bases: [],
      modelWord: place.modelWord,
      modelMates: place.kind === "center" ? place.modelMates : [place.modelWord],
      word: place.modelWord,
      mates: place.kind === "center" ? place.modelMates : [place.modelWord],
    };

    if (bases.length === 0) {
      const landed = landAddress(place, {
        ray: { depth: 42, sharpness: 5, escapeRadius: 2048, recordPath: includeRays },
      });
      cPt = landed.c;
      localCPt = landed.c;
      rootPt = landed.root;
      localScale = landed.localScale;
      certifiedRadius = landed.certifiedRadius;
      refined = landed.refined;
      if (includeRays) {
        rayPaths = landed.rays.map((r) => trimPathToViewport(r.path, 4.5));
        localRayPaths = rayPaths;
      }
      summary = landed.summary;
    } else if (!shallow) {
      const stack = new FrameStack(bases);
      const rebased = stack.landInActiveFrame(place, { refine: true });
      cPt = rebased.c;
      localCPt = rebased.localC;
      localScale = stack.activeScale();
      refined = rebased.refined;
      if (includeRays) {
        const localLanded = landAddress(modelAddr, {
          ray: { depth: 36, sharpness: 5, escapeRadius: 1024, recordPath: true },
        });
        localRayPaths = localLanded.rays.map((r) => trimPathToViewport(r.path, 4.5));
      }
      summary = `${place.kind} (soft-rebased depth=${bases.length}, P=${totalBasePeriod.toString()})`;
    } else {
      const landed = landAddress(place, {
        ray: { depth: 42, sharpness: 5, escapeRadius: 2048, recordPath: includeRays },
      });
      const localLanded = landAddress(modelAddr, {
        ray: { depth: 36, sharpness: 5, escapeRadius: 1024, recordPath: includeRays },
      });
      cPt = landed.c;
      localCPt = localLanded.c;
      rootPt = landed.root;
      localScale = landed.localScale;
      certifiedRadius = landed.certifiedRadius;
      refined = landed.refined;
      if (includeRays) {
        rayPaths = landed.rays.map((r) => trimPathToViewport(r.path, 4.5));
        localRayPaths = localLanded.rays.map((r) => trimPathToViewport(r.path, 4.5));
      }
      summary = landed.summary;
    }

    gpPotential = greenPotential(cPt, 256).potential;
    if (cacheKey && meta.landingCache) {
      meta.landingCache.setCoords(cacheKey, {
        c: cPt,
        localC: localCPt,
        root: rootPt,
        localScale,
        certifiedRadius,
        refined,
        greenPotential: gpPotential,
        summary,
      });
    }
  }

  const approxScale =
    localScale > 0 ? localScale : Math.pow(10, -Math.min(280, bases.length * 2.5));
  const scaleAlt = hyperbolicScaleAltitude(approxScale);
  const boundaryPos = complexToBoundaryS2(cPt);
  const ballPos = complexToPoincareBall(cPt, { altitude: scaleAlt, greenPotential: gpPotential });
  const hopfPhase = temporalPhaseForPrime(mint.p, timeline.modulus);
  const hopfPos = stereographicS3ToR3(hopfLiftToS3(boundaryPos, hopfPhase));

  let decodedUtf8: string | null = null;
  let media: LandedMediaInfo | undefined;
  if (place.kind !== "center") {
    try {
      const rawLeaf = bytesFromWord(place.modelWord);
      const ptr = decodeMediaLeafPointer(rawLeaf);
      if (ptr) {
        const manifest = meta.resolveMediaManifest?.(ptr.manifestCid) ?? null;
        if (manifest) {
          media = toLandedMediaInfo(ptr.manifestCid, manifest);
        } else {
          media = {
            manifestCid: ptr.manifestCid,
            kind: "binary",
            mimeType: "application/octet-stream",
            filename: `${ptr.manifestCid.slice(0, 14)}…`,
            byteLength: 0,
            sha256Hex: ptr.manifestSha256Hex,
            chunkCount: 0,
            contentUrl: `/api/media/${ptr.manifestCid}`,
          };
        }
      } else {
        decodedUtf8 = new TextDecoder().decode(rawLeaf);
      }
    } catch {
      decodedUtf8 = null;
    }
  }

  const isVisit =
    meta.isVisit ??
    (place.kind !== "center" &&
      place.modelWord.preperiod === 1 &&
      place.modelWord.period === 1 &&
      place.modelWord.bits === 0b10n);

  const mediaIcon =
    media?.kind === "image"
      ? "🖼"
      : media?.kind === "audio"
        ? "🎵"
        : media?.kind === "video"
          ? "🎬"
          : media?.kind === "url"
            ? "🔗"
            : "📦";

  const label =
    meta.label ??
    (place.kind === "center"
      ? `Center @ ${tipLabel}`
      : media
        ? `${mediaIcon} ${media.urlMeta?.title ?? media.filename}${bases.length > 0 ? ` @ ${tipLabel}` : ""}`
        : isVisit
          ? `∅ visit @ ${tipLabel}`
          : `"${decodedUtf8 ?? ""}"${bases.length > 0 ? ` @ ${tipLabel}` : ""}`);

  const wireHex = Array.from(wire)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

  return {
    id: `m-${mint.p.toString()}-${wireHex}`,
    ...(meta.cid !== undefined ? { cid: meta.cid } : {}),
    ...(media !== undefined ? { media } : {}),
    isVisit,
    label,
    kind: place.kind,
    timelineLabel: formatTimelineBall(timeline),
    timelineModulus: timeline.modulus.toString(),
    timelineResidue: timeline.residue.toString(),
    presetId: (meta.presetId as TimelinePresetId) ?? "root",
    containerLabel,
    baseSpecs: toBaseSpecs(bases, prevSpecs),
    p: mint.p.toString(),
    primalityTests: 0,
    wireBytes: wire.length,
    relativeWireBytes: relWire.length,
    wireHex,
    consistent: verify.consistent,
    matchedDepth: exact.matchedDepth,
    surplusBits: exact.surplusBitsOverDefault,
    withinBVRegime: verify.withinBVRegime,
    modelBits: exact.modelBits,
    flatBits: exact.flatBits,
    flatBitsExact: exact.flatBitsBigInt.toString(),
    decodedUtf8,
    c: cPt,
    localC: localCPt,
    root: rootPt,
    localScale,
    scaleAltitude: scaleAlt,
    greenPotential: gpPotential,
    ballPos,
    boundaryPos,
    spherePos: ballPos,
    hopfPhase,
    hopfPos,
    certifiedRadius,
    refined,
    rayPaths,
    localRayPaths,
    summary,
  };
}

/**
 * Trace external rays (`rayPaths` & `localRayPaths`) on demand for a single persisted mint.
 * Used when the inspector selects a mint that was loaded via lazy bulk init (which omits rays).
 */
export function traceMintRays(mintOrWire: Mint | Uint8Array): {
  readonly rayPaths: readonly (readonly Complex[])[];
  readonly localRayPaths: readonly (readonly Complex[])[];
} {
  const wire =
    mintOrWire instanceof Uint8Array ? mintOrWire : serializeMint(mintOrWire);
  const mint = deserializeMint(wire);
  const place = mint.place;
  const bases = place.bases;
  const totalBasePeriod = totalBasePeriodBigInt(bases);
  const shallow = bases.length === 0 || totalBasePeriod <= 12n;

  const modelAddr: Address = {
    kind: place.kind === "tuned-leaf" ? "model-leaf" : place.kind,
    bases: [],
    modelWord: place.modelWord,
    modelMates: place.kind === "center" ? place.modelMates : [place.modelWord],
    word: place.modelWord,
    mates: place.kind === "center" ? place.modelMates : [place.modelWord],
  };

  if (bases.length === 0) {
    const landed = landAddress(place, {
      ray: { depth: 42, sharpness: 5, escapeRadius: 2048, recordPath: true },
    });
    const rays = landed.rays.map((r) => trimPathToViewport(r.path, 4.5));
    return { rayPaths: rays, localRayPaths: rays };
  }
  if (!shallow) {
    const localLanded = landAddress(modelAddr, {
      ray: { depth: 36, sharpness: 5, escapeRadius: 1024, recordPath: true },
    });
    return {
      rayPaths: [],
      localRayPaths: localLanded.rays.map((r) => trimPathToViewport(r.path, 4.5)),
    };
  }
  const landed = landAddress(place, {
    ray: { depth: 42, sharpness: 5, escapeRadius: 2048, recordPath: true },
  });
  const localLanded = landAddress(modelAddr, {
    ray: { depth: 36, sharpness: 5, escapeRadius: 1024, recordPath: true },
  });
  return {
    rayPaths: landed.rays.map((r) => trimPathToViewport(r.path, 4.5)),
    localRayPaths: localLanded.rays.map((r) => trimPathToViewport(r.path, 4.5)),
  };
}

const portalLocalCenterCache = new Map<string, Complex>();

/** Resolve & cache the local straightened-frame center `c0` for a single Lavaurs step `(B0, B1)`. */
export function resolveStepLocalCenter(step: {
  readonly B0: string;
  readonly B1: string;
}): Complex {
  const key = `${step.B0}:${step.B1}`;
  const cached = portalLocalCenterCache.get(key);
  if (cached) return cached;
  const wk = getLandmarkWakes().find((w) => w.B0 === step.B0 && w.B1 === step.B1);
  if (wk) {
    portalLocalCenterCache.set(key, wk.center);
    return wk.center;
  }
  const alpha = alphabetFromRootPair(step.B0, step.B1);
  const landed = landAlphabetWake(alpha, { depth: 30, sharpness: 4, escapeRadius: 1024 });
  portalLocalCenterCache.set(key, landed.center);
  return landed.center;
}

/**
 * Default exploded char-molecules per container when using `linear-chi` or `sibling-batches`.
 * Keeps every grapheme as its own `.w1` leaf — never truncates the payload.
 */
export const EXPLODE_CHARS_PER_BASE = 256 as const;

/**
 * Mint a sequence as consecutive strictly-increasing prime-tick v4 molecules under a
 * Prüfer `TimelineBall` lens `⟨Q, r|`, driven by `#userLand` `CutProfile` v1.
 *
 * Zero silent truncation: every byte of `text` is minted.
 * - Explicit `profile`: uses any `CutProfileV1` or built-in profile id (`aesa-cut-v1-default`,
 *   `aesa-cut-v1-grapheme`, `aesa-cut-v1-grapheme-branching`, `aesa-cut-v1-explode`,
 *   `aesa-cut-v1-line`, `aesa-cut-v1-atom`).
 * - Legacy `chunkMode` compatibility:
 *   - `"chars"`: grapheme explode with `linear-chi` every `charsPerBase` (default 256).
 *   - `"words"`: canonical unbound `token` cut (`aesa-cut-v1-default`, zero 48-chunk cutoff).
 *   - `"auto"`: `aesa-cut-v1-default` (or `chars` when `charsPerBase` is explicitly provided).
 */
export function mintSequenceAndLand(params: {
  readonly text: string;
  readonly profile?: CutProfileV1 | string;
  readonly chunkMode?: "auto" | "chars" | "words";
  readonly timeline?: TimelineBall;
  readonly presetId?: string;
  readonly baseSpecs?: readonly BasePairSpec[];
  readonly pStart: bigint;
  readonly searchCellBits?: number;
  /** Override `maxMintsPerBase` for `chars` / nesting strategies (tests / tuning). */
  readonly charsPerBase?: number;
}): LandedMintPacket[] {
  const anchorSpecs: BasePairSpec[] =
    params.baseSpecs !== undefined
      ? [...params.baseSpecs]
      : params.presetId !== undefined
        ? [...resolvePreset(params.presetId).baseSpecs]
        : [];

  let resolvedProfile: CutProfileV1 | string;
  if (params.profile !== undefined) {
    resolvedProfile = params.profile;
  } else {
    const mode = params.chunkMode ?? "auto";
    if (mode === "chars") {
      const charsPerBase = Math.max(1, Math.trunc(params.charsPerBase ?? EXPLODE_CHARS_PER_BASE));
      resolvedProfile = {
        ...CUT_PROFILE_EXPLODE_LEGACY,
        nesting: {
          ...CUT_PROFILE_EXPLODE_LEGACY.nesting,
          maxMintsPerBase: charsPerBase,
        },
      };
    } else if (mode === "words") {
      resolvedProfile = CUT_PROFILE_DEFAULT;
    } else {
      // "auto": default CutProfile v1 (`token` + flat siblings, zero cutoffs)
      resolvedProfile = CUT_PROFILE_DEFAULT;
    }
  }

  const plan = cutPayloadPure({
    payload: params.text,
    profile: resolvedProfile,
    anchorBases: anchorSpecs.map((s) => ({
      B0: s.B0,
      B1: s.B1,
      ...(s.label !== undefined ? { label: s.label } : {}),
    })),
  });
  if (plan.kind !== "mints") {
    throw new Error(
      `mintSequenceAndLand expects a minting CutProfile, received media profile "${plan.profile.id}"`,
    );
  }

  const out: LandedMintPacket[] = [];
  let cursor = params.pStart < 2n ? 2n : params.pStart;
  for (const piece of plan.pieces) {
    const pieceSpecs = toBaseSpecs(
      piece.bases,
      piece.baseSteps.map((s) => ({
        B0: s.B0,
        B1: s.B1,
        ...(s.label !== undefined ? { label: s.label } : {}),
      })),
    );
    const landed = mintAndLandPlace({
      baseSpecs: pieceSpecs,
      ...(params.timeline !== undefined ? { timeline: params.timeline } : {}),
      mode: "text",
      text: piece.text ?? new TextDecoder().decode(piece.leafBytes),
      pStart: cursor,
      ...(params.searchCellBits !== undefined ? { searchCellBits: params.searchCellBits } : {}),
    });
    out.push(landed);
    cursor = BigInt(landed.p) + 1n;
  }
  return out;
}

export type LocalMinibrotHit = {
  readonly found: boolean;
  readonly estimatedAngle: number | null;
  readonly period: number;
  readonly B0: string;
  readonly B1: string;
  readonly loRational: string;
  readonly hiRational: string;
  readonly center: Complex;
  readonly root: Complex;
  readonly radius: number;
  readonly loPath: readonly Complex[];
  readonly hiPath: readonly Complex[];
  readonly label: string;
};

/**
 * F2 "Find Local Minibrot Here":
 * Given a viewport crosshair `(centerRe, centerIm)` and viewport `halfW`, estimates the
 * exterior angle arc near the viewport, locates a certified primitive Lavaurs root pair
 * `(B0, B1)` via pure-bigint `findPrimitiveInArc`, and lands it onto `ℂ` so the user can
 * click "Enter Container" and mint arbitrary payloads locally inside their current view!
 */
export function findLocalMinibrotAtViewport(params: {
  readonly centerRe: number;
  readonly centerIm: number;
  readonly halfW: number;
}): LocalMinibrotHit | null {
  const { centerRe, centerIm, halfW } = params;

  // Sample exterior points on a small ring around the viewport center to bracket external angles
  const angles: number[] = [];
  const radii = [halfW * 0.25, halfW * 0.65, halfW * 1.15];
  for (const r of radii) {
    for (let k = 0; k < 12; k++) {
      const phi = (2 * Math.PI * k) / 12;
      const pt = { re: centerRe + r * Math.cos(phi), im: centerIm + r * Math.sin(phi) };
      const ang = boettcherAngle(pt, 256);
      if (ang !== null && Number.isFinite(ang)) angles.push(ang);
    }
    if (angles.length >= 4) break;
  }

  // Fallback: if deep inside an interior bulb, step radially outward until exterior
  if (angles.length === 0) {
    const dirAng = Math.atan2(centerIm, centerRe + 0.5);
    for (let step = 1; step <= 12; step++) {
      const r = Math.max(halfW, 0.05) * step * 1.5;
      const ang = boettcherAngle(
        { re: centerRe + r * Math.cos(dirAng), im: centerIm + r * Math.sin(dirAng) },
        256,
      );
      if (ang !== null) {
        angles.push(ang);
        break;
      }
    }
  }

  if (angles.length === 0) return null;

  // Compute circular mean angle & arc spread
  let sx = 0;
  let sy = 0;
  for (const a of angles) {
    sx += Math.cos(2 * Math.PI * a);
    sy += Math.sin(2 * Math.PI * a);
  }
  let mean = Math.atan2(sy, sx) / (2 * Math.PI);
  mean = ((mean % 1) + 1) % 1;

  // Build exact rational search arc around `mean` scaled to viewport width
  const DEN = 65536n;
  const span = Math.min(0.18, Math.max(0.004, Math.min(halfW * 0.22, 0.12)));
  const loFloat = Math.max(1 / 65536, mean - span);
  const hiFloat = Math.min(1 - 1 / 65536, mean + span);
  const lo: Rational = reduceRational(BigInt(Math.floor(loFloat * Number(DEN))), DEN);
  const hi: Rational = reduceRational(BigInt(Math.ceil(hiFloat * Number(DEN))), DEN);

  const pair = findPrimitiveInArc(lo, hi, { maxPeriod: 20, primitiveOnly: true });
  if (!pair) return null;

  const [a, b] = pair;
  const period = exactPeriod(a.num, a.den);
  const denP = (1n << BigInt(period)) - 1n;
  const B0 = ((a.num * denP) / a.den).toString(2).padStart(period, "0");
  const B1 = ((b.num * denP) / b.den).toString(2).padStart(period, "0");
  const alpha = alphabetFromRootPair(B0, B1);
  const landed = landAlphabetWake(alpha, { depth: Math.min(54, period * 3 + 22), sharpness: 5 });

  return {
    found: true,
    estimatedAngle: mean,
    period,
    B0,
    B1,
    loRational: rationalToString(a),
    hiRational: rationalToString(b),
    center: landed.center,
    root: landed.root,
    radius: landed.radius,
    loPath: trimPathToViewport(landed.loRay.path, 4.5),
    hiPath: trimPathToViewport(landed.hiRay.path, 4.5),
    label: `Primitive P${period} (${rationalToString(a)}, ${rationalToString(b)})`,
  };
}

/**
 * Deterministically pick a fresh, unoccupied primitive Lavaurs minibrot for a new custom
 * container label (e.g. `"Hiragana"`, `"Mandarin"`).
 *
 * Uses FNV-1a hashing of the label to spread distinct labels across period 3..8 primitive
 * components while skipping any `(B0, B1)` key already in `occupiedStepKeys`, so creating
 * a new named base never silently collides with or renames an already-populated container.
 */
export function allocateNamedBaseMinibrot(params: {
  readonly label: string;
  readonly occupiedStepKeys?: readonly string[];
}): LocalMinibrotHit {
  const occupied = new Set(params.occupiedStepKeys ?? []);
  const norm = params.label.trim().toLowerCase();

  // Build deterministic catalog of distinct primitive/hyperbolic Lavaurs components (periods 3..7)
  const catalog: Array<{ period: number; pairIndex: number; alpha: Alphabet }> = [];
  for (let period = 3; period <= 7; period++) {
    for (let idx = 0; idx < 64; idx++) {
      try {
        const alpha = alphabetFromPeriod(period, idx);
        catalog.push({ period, pairIndex: idx, alpha });
      } catch {
        break;
      }
    }
  }
  // Always ensure Period-2 Basilica is available as ultimate fallback
  catalog.push({ period: 2, pairIndex: 0, alpha: PERIOD2_ALPHABET });

  // FNV-1a 32-bit hash of the normalized label -> starting probe index
  let h = 0x811c9dc5;
  for (let i = 0; i < norm.length; i++) {
    h ^= norm.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }

  let chosen = catalog[h % catalog.length]!;
  for (let off = 0; off < catalog.length; off++) {
    const cand = catalog[(h + off) % catalog.length]!;
    const key = `${cand.alpha.B0}:${cand.alpha.B1}`;
    if (!occupied.has(key)) {
      chosen = cand;
      break;
    }
  }

  const { period, alpha } = chosen;
  const landed = landAlphabetWake(alpha, { depth: Math.min(48, period * 3 + 20), sharpness: 5 });
  const den = (1n << BigInt(period)) - 1n;
  const loRat = reduceRational(BigInt(`0b${alpha.B0}`), den);
  const hiRat = reduceRational(BigInt(`0b${alpha.B1}`), den);
  return {
    found: true,
    estimatedAngle: Number(loRat.num) / Number(loRat.den),
    period,
    B0: alpha.B0,
    B1: alpha.B1,
    loRational: rationalToString(loRat),
    hiRational: rationalToString(hiRat),
    center: landed.center,
    root: landed.root,
    radius: landed.radius,
    loPath: trimPathToViewport(landed.loRay.path, 4.5),
    hiPath: trimPathToViewport(landed.hiRay.path, 4.5),
    label: params.label.trim() || `Primitive P${period}`,
  };
}

/**
 * Compute a container `FrameStack` summary (center, root, scale, `log10Scale`, exact
 * `totalPeriod`, and both global & local soft-rebased suggested views) in O(depth) time
 * with ZERO flat alphabet composition or BigInt blowup!
 */
export function describeContainerStack(baseSpecs: readonly BasePairSpec[]): {
  readonly depth: number;
  readonly period: number;
  readonly totalPeriod: string;
  readonly label: string;
  readonly center: Complex;
  readonly root: Complex | null;
  readonly localCenter: Complex;
  readonly enrichedSpecs: readonly BasePairSpec[];
  readonly scale: number;
  readonly log10Scale: number;
  readonly fitsInGlobalF64: boolean;
  readonly localView: readonly [number, number, number];
  readonly suggestedView: readonly [number, number, number];
} {
  if (baseSpecs.length === 0) {
    return {
      depth: 0,
      period: 1,
      totalPeriod: "1",
      label: "Root M",
      center: { re: 0, im: 0 },
      root: { re: 0.25, im: 0 },
      localCenter: { re: 0, im: 0 },
      enrichedSpecs: [],
      scale: 0.25,
      log10Scale: Math.log10(0.25),
      fitsInGlobalF64: true,
      localView: [-0.65, 0, 1.9],
      suggestedView: [-0.65, 0, 1.9],
    };
  }
  const bases = baseSpecs.map((s) => alphabetFromRootPair(s.B0, s.B1));
  const stack = new FrameStack(bases);
  const active = stack.active!;
  const halfW = active.fitsInGlobalF64 ? Math.max(1e-13, active.scale * 5.2) : 1.9;
  const enrichedSpecs: BasePairSpec[] = stack.allFrames.map((f, i) => ({
    B0: f.alphabet.B0,
    B1: f.alphabet.B1,
    ...(baseSpecs[i]?.label !== undefined ? { label: baseSpecs[i]!.label } : {}),
    localCenter: f.localCenter,
  }));
  return {
    depth: stack.depth,
    period: active.period,
    totalPeriod: active.totalPeriodBigInt.toString(),
    label: formatContainerLabel(baseSpecs),
    center: active.center,
    root: active.root,
    localCenter: active.localCenter,
    enrichedSpecs,
    scale: active.scale,
    log10Scale: active.log10Scale,
    fitsInGlobalF64: active.fitsInGlobalF64,
    // Soft-rebased local view always resets to the full 53-bit f64 budget of the baby copy!
    localView: [-0.65, 0, 1.9],
    suggestedView: active.fitsInGlobalF64
      ? [active.center.re, active.center.im, halfW]
      : [-0.65, 0, 1.9],
  };
}

/**
 * Render a perturbation tile on demand for deep zooms (past f64 precision wall or toggled on).
 * Returns compact base64-encoded Float32 smooth escape buffer for fast canvas coloring.
 */
export function buildPerturbationTilePacket(params: {
  readonly centerRe: string | number;
  readonly centerIm: string | number;
  readonly halfW: number;
  readonly width: number;
  readonly height: number;
  readonly maxIter: number;
}): {
  readonly width: number;
  readonly height: number;
  readonly refLength: number;
  readonly totalRebases: number;
  readonly fracBits: number;
  readonly smoothBase64: string;
} {
  const width = Math.max(32, Math.min(640, Math.trunc(params.width)));
  const height = Math.max(32, Math.min(480, Math.trunc(params.height)));
  const maxIter = Math.max(64, Math.min(6000, Math.trunc(params.maxIter)));
  const fracBits = params.halfW < 1e-24 ? 192 : 128;

  const re =
    typeof params.centerRe === "string"
      ? decimalToBigFixed(params.centerRe, fracBits)
      : floatToBigFixed(params.centerRe, fracBits);
  const im =
    typeof params.centerIm === "string"
      ? decimalToBigFixed(params.centerIm, fracBits)
      : floatToBigFixed(params.centerIm, fracBits);

  const tile = renderPerturbationTile({
    cRef: { re, im, fracBits },
    halfW: params.halfW,
    width,
    height,
    maxIter,
  });

  const bytes = new Uint8Array(tile.smooth.buffer, tile.smooth.byteOffset, tile.smooth.byteLength);
  const smoothBase64 = uint8ToBase64(bytes);
  return {
    width,
    height,
    refLength: tile.refLength,
    totalRebases: tile.totalRebases,
    fracBits,
    smoothBase64,
  };
}

/** Generate the default M7 showcase stream across `#0`, Alice Fork `U(1,3)`, Bob `U(2,5)`, and CRT Meeting `U(7,15)`. */
export function buildInitialShowcase(): {
  readonly serverVersion: string;
  readonly presets: readonly TimelinePreset[];
  readonly lensPresets: readonly TimelineLensPreset[];
  readonly wakes: readonly SerializedWake[];
  readonly groove: GrooveStatePacket;
  readonly mints: readonly LandedMintPacket[];
} {
  const presets = getTimelinePresets();
  const lensPresets = getPruferLensPresets();
  const wakes = getLandmarkWakes();

  const alice = createTimelineBall(3n, 1n);
  const bob = createTimelineBall(5n, 2n);
  const meeting = intersectTimelines(alice, bob)!; // U(7, 15)

  const mints: LandedMintPacket[] = []
/*
  // default mints for testing
  const mints: LandedMintPacket[] = [
    mintAndLandPlace({ presetId: "root", timeline: ROOT_TIMELINE, mode: "text", text: "", pStart: 1009n, searchCellBits: 6 }),
    mintAndLandPlace({ presetId: "root", timeline: ROOT_TIMELINE, mode: "text", text: "A", pStart: 1009n, searchCellBits: 7 }),
    mintAndLandPlace({ presetId: "root", timeline: ROOT_TIMELINE, mode: "text", text: "π", pStart: 1009n, searchCellBits: 7 }),
    mintAndLandPlace({ presetId: "root", timeline: ROOT_TIMELINE, mode: "center", centerPeriod: 2, centerIndex: 0, pStart: 1009n }),
    mintAndLandPlace({ presetId: "root", timeline: ROOT_TIMELINE, mode: "center", centerPeriod: 3, centerIndex: 0, pStart: 1009n }),
    mintAndLandPlace({ presetId: "root", timeline: ROOT_TIMELINE, mode: "center", centerPeriod: 3, centerIndex: 1, pStart: 1009n }),
    // Alice Fork U(1, 3) hopping across P2 -> P3 Rabbit -> P3 Airplane
    mintAndLandPlace({ presetId: "p2", timeline: alice, mode: "text", text: "E", pStart: 2003n, searchCellBits: 6 }),
    mintAndLandPlace({ presetId: "p3-rabbit", timeline: alice, mode: "text", text: "V", pStart: 2400n, searchCellBits: 6 }),
    // Synchronous CRT meeting molecule in U(7, 15) = U(1, 3) ∩ U(2, 5): passes BOTH Alice & Bob polarizers!
    mintAndLandPlace({ presetId: "p3-airplane", timeline: meeting, mode: "text", text: "D", pStart: 2900n, searchCellBits: 6 }),
    // Bob-only molecule in U(2, 5) (p ≡ 2 mod 5, p ≢ 1 mod 3 when p ≡ 2 mod 15)
    mintAndLandPlace({ presetId: "p2", timeline: bob, mode: "text", text: "B", pStart: 3500n, searchCellBits: 6 }),
    // Nested depth-2 molecule inside P2 -> P2 (demonstrates multi-level collapsible portals in #camSphere!)
    mintAndLandPlace({ presetId: "p2-p2", timeline: alice, mode: "text", text: "Ω", pStart: 4200n, searchCellBits: 6 }),
  ];
*/
  const anchorP = mints[1] ? BigInt(mints[1].p) : mints[0] ? BigInt(mints[0].p) : 1009n;
  const groove = buildGrooveState({ presetId: "root", p: anchorP, cellBits: 5 });
  return { serverVersion: "m8-v4", presets, lensPresets, wakes, groove, mints };
}
