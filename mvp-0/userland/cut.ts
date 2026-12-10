/**
 * `#userLand` `CutProfile` v1 (`userland/cut.ts`).
 *
 * Strictly outside `core/` v0.4: translates an arbitrary UTF-8 or raw-byte payload
 * into a deterministic, lossless sequence of `(bases, leafBytes)` mint inputs (or a
 * Layer-1 `MediaManifest` pointer intent) ready for `core/`.
 *
 * Standing guarantees:
 *   - Zero silent truncation. Every byte of the payload is accounted for.
 *   - Zero arbitrary text length cliffs (no 32 / 48 / 2400 cutoffs).
 *   - Canonical default profile (`aesa-cut-v1-default`): `token` unit + flat siblings (`none`).
 *   - Every profile is JCS-canonicalized and content-addressed as a `dag-json` CIDv1 (`cutProfileCid`).
 *   - Prime ticks `p` and Prüfer lenses `⟨Q, r|` never enter `CutProfile`.
 */

import { type Address, modelLeafFromBytes, tunedLeafFromBytes } from "../core/address/index.ts";
import { MAX_WIRE_WORD_PREPERIOD } from "../core/codec/index.ts";
import {
  type Alphabet,
  PERIOD2_ALPHABET,
  alphabetFromPeriod,
  alphabetFromRootPair,
} from "../core/tuning/index.ts";
import { canonicalJson, encodeDagJsonBlock } from "../storage/cid.ts";
import { DEFAULT_CHUNK_SIZE, storeMediaPayload } from "../storage/media.ts";
import type { WitnessDagStore } from "../storage/dag.ts";

/** Hard single-leaf byte ceiling derived directly from `core/codec` (`MAX_WIRE_WORD_PREPERIOD = 65536` bits). */
export const MAX_LEAF_BYTES = Math.floor((MAX_WIRE_WORD_PREPERIOD - 1) / 8); // 8191 bytes

export type CutUnit = "token" | "grapheme" | "line" | "atom" | "media";
export type CutNormalization = "none" | "NFC";
export type CutNestingStrategy = "none" | "sibling-batches" | "linear-chi";

export type CutBaseStep = {
  readonly B0: string;
  readonly B1: string;
  readonly label?: string;
};

export type CutProfileV1 = {
  readonly version: 1;
  readonly id: string;
  readonly unit: CutUnit;
  readonly text: {
    readonly normalization: CutNormalization;
    /** Lossless token/line splitting keeps separators attached so concatenation reproduces the exact payload. */
    readonly preserveWhitespace: boolean;
  };
  readonly nesting: {
    readonly strategy: CutNestingStrategy;
    /** Used only when `strategy !== "none"`. Ignored under `"none"`. */
    readonly maxMintsPerBase: number;
    /** Used for `"linear-chi"` (defaults to Period-2 Basilica). */
    readonly linearAlphabet: {
      readonly B0: string;
      readonly B1: string;
      readonly labelPrefix: string;
    };
    /** Branching factor per tree level for `"sibling-batches"` (catalog of distinct Lavaurs pairs). */
    readonly branchFactor: number;
  };
  readonly media: {
    readonly chunkBytes: number;
  };
};

export type CutMintPiece = {
  readonly index: number;
  readonly bases: readonly Alphabet[];
  readonly baseSteps: readonly CutBaseStep[];
  readonly leafBytes: Uint8Array;
  readonly text: string | null;
  readonly address: Address;
};

export type CutPlan =
  | {
      readonly kind: "mints";
      readonly profile: CutProfileV1;
      readonly profileCid: string;
      readonly pieces: readonly CutMintPiece[];
    }
  | {
      readonly kind: "media";
      readonly profile: CutProfileV1;
      readonly profileCid: string;
      readonly bytes: Uint8Array;
      readonly chunkBytes: number;
      readonly anchorBases: readonly Alphabet[];
      readonly anchorBaseSteps: readonly CutBaseStep[];
    };

const LINEAR_P2 = {
  B0: PERIOD2_ALPHABET.B0,
  B1: PERIOD2_ALPHABET.B1,
  labelPrefix: "χ",
} as const;

/** Canonical default: unbound lossless word/token pieces in the active base (`none`). */
export const CUT_PROFILE_DEFAULT: CutProfileV1 = {
  version: 1,
  id: "aesa-cut-v1-default",
  unit: "token",
  text: { normalization: "none", preserveWhitespace: true },
  nesting: {
    strategy: "none",
    maxMintsPerBase: 256,
    linearAlphabet: LINEAR_P2,
    branchFactor: 8,
  },
  media: { chunkBytes: DEFAULT_CHUNK_SIZE },
};

/** Max-resolution grapheme explode, unbound flat siblings in the active base. */
export const CUT_PROFILE_GRAPHEME: CutProfileV1 = {
  version: 1,
  id: "aesa-cut-v1-grapheme",
  unit: "grapheme",
  text: { normalization: "none", preserveWhitespace: true },
  nesting: {
    strategy: "none",
    maxMintsPerBase: 256,
    linearAlphabet: LINEAR_P2,
    branchFactor: 8,
  },
  media: { chunkBytes: DEFAULT_CHUNK_SIZE },
};

/** Grapheme explode with branching Lavaurs sibling portals per batch (avoids depth-64 linear ceiling). */
export const CUT_PROFILE_GRAPHEME_BRANCHING: CutProfileV1 = {
  version: 1,
  id: "aesa-cut-v1-grapheme-branching",
  unit: "grapheme",
  text: { normalization: "none", preserveWhitespace: true },
  nesting: {
    strategy: "sibling-batches",
    maxMintsPerBase: 256,
    linearAlphabet: LINEAR_P2,
    branchFactor: 8,
  },
  media: { chunkBytes: DEFAULT_CHUNK_SIZE },
};

/** Legacy linear-χ grapheme explode (matches mvp-0 Explode checkbox behavior). */
export const CUT_PROFILE_EXPLODE_LEGACY: CutProfileV1 = {
  version: 1,
  id: "aesa-cut-v1-explode",
  unit: "grapheme",
  text: { normalization: "none", preserveWhitespace: true },
  nesting: {
    strategy: "linear-chi",
    maxMintsPerBase: 256,
    linearAlphabet: LINEAR_P2,
    branchFactor: 8,
  },
  media: { chunkBytes: DEFAULT_CHUNK_SIZE },
};

/** Line-level unbound cut in the active base. */
export const CUT_PROFILE_LINE: CutProfileV1 = {
  version: 1,
  id: "aesa-cut-v1-line",
  unit: "line",
  text: { normalization: "none", preserveWhitespace: true },
  nesting: {
    strategy: "none",
    maxMintsPerBase: 256,
    linearAlphabet: LINEAR_P2,
    branchFactor: 8,
  },
  media: { chunkBytes: DEFAULT_CHUNK_SIZE },
};

/** Whole-payload single `.w1` leaf (splits cleanly at wire byte bound if > 8,191 B, never truncates). */
export const CUT_PROFILE_ATOM: CutProfileV1 = {
  version: 1,
  id: "aesa-cut-v1-atom",
  unit: "atom",
  text: { normalization: "none", preserveWhitespace: true },
  nesting: {
    strategy: "none",
    maxMintsPerBase: 256,
    linearAlphabet: LINEAR_P2,
    branchFactor: 8,
  },
  media: { chunkBytes: DEFAULT_CHUNK_SIZE },
};

/** Explicit Layer-1 `MediaManifest` + single 36-byte `"AESA" || sha256` pointer leaf. */
export const CUT_PROFILE_MEDIA: CutProfileV1 = {
  version: 1,
  id: "aesa-cut-v1-media",
  unit: "media",
  text: { normalization: "none", preserveWhitespace: true },
  nesting: {
    strategy: "none",
    maxMintsPerBase: 256,
    linearAlphabet: LINEAR_P2,
    branchFactor: 8,
  },
  media: { chunkBytes: DEFAULT_CHUNK_SIZE },
};

export const BUILTIN_CUT_PROFILES: Readonly<Record<string, CutProfileV1>> = {
  [CUT_PROFILE_DEFAULT.id]: CUT_PROFILE_DEFAULT,
  [CUT_PROFILE_GRAPHEME.id]: CUT_PROFILE_GRAPHEME,
  [CUT_PROFILE_GRAPHEME_BRANCHING.id]: CUT_PROFILE_GRAPHEME_BRANCHING,
  [CUT_PROFILE_EXPLODE_LEGACY.id]: CUT_PROFILE_EXPLODE_LEGACY,
  [CUT_PROFILE_LINE.id]: CUT_PROFILE_LINE,
  [CUT_PROFILE_ATOM.id]: CUT_PROFILE_ATOM,
  [CUT_PROFILE_MEDIA.id]: CUT_PROFILE_MEDIA,
};

export function resolveCutProfile(profileOrId?: CutProfileV1 | string): CutProfileV1 {
  if (!profileOrId) return CUT_PROFILE_DEFAULT;
  if (typeof profileOrId === "string") {
    const hit = BUILTIN_CUT_PROFILES[profileOrId];
    if (!hit) throw new Error(`Unknown CutProfile id "${profileOrId}"`);
    return hit;
  }
  return validateCutProfile(profileOrId);
}

export function validateCutProfile(profile: CutProfileV1): CutProfileV1 {
  if (!profile || profile.version !== 1) {
    throw new Error("CutProfile requires version === 1");
  }
  if (typeof profile.id !== "string" || profile.id.trim().length === 0) {
    throw new Error("CutProfile requires a non-empty string id");
  }
  if (!["token", "grapheme", "line", "atom", "media"].includes(profile.unit)) {
    throw new Error(`Invalid CutProfile unit "${String(profile.unit)}"`);
  }
  if (!["none", "NFC"].includes(profile.text.normalization)) {
    throw new Error(`Invalid CutProfile text.normalization "${String(profile.text.normalization)}"`);
  }
  if (!["none", "sibling-batches", "linear-chi"].includes(profile.nesting.strategy)) {
    throw new Error(`Invalid CutProfile nesting.strategy "${String(profile.nesting.strategy)}"`);
  }
  if (
    !Number.isSafeInteger(profile.nesting.maxMintsPerBase) ||
    profile.nesting.maxMintsPerBase < 1
  ) {
    throw new Error("CutProfile nesting.maxMintsPerBase must be a positive integer");
  }
  if (!Number.isSafeInteger(profile.nesting.branchFactor) || profile.nesting.branchFactor < 2) {
    throw new Error("CutProfile nesting.branchFactor must be an integer >= 2");
  }
  alphabetFromRootPair(profile.nesting.linearAlphabet.B0, profile.nesting.linearAlphabet.B1);
  if (!Number.isSafeInteger(profile.media.chunkBytes) || profile.media.chunkBytes < 1024) {
    throw new Error("CutProfile media.chunkBytes must be an integer >= 1024");
  }
  return profile;
}

/** Canonical JCS JSON representation of a `CutProfileV1`. */
export function canonicalCutProfileJson(profile: CutProfileV1): string {
  return canonicalJson(validateCutProfile(profile));
}

/** Deterministic `dag-json` CIDv1 identifying a `CutProfileV1` (`cutProfileCid`). */
export function computeCutProfileCid(profile: CutProfileV1): string {
  return encodeDagJsonBlock(validateCutProfile(profile)).cid;
}

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder();

/** Split UTF-8 bytes safely into pieces <= `maxBytes` without splitting a multi-byte scalar or dropping bytes. */
function splitBytesToWireLimit(bytes: Uint8Array, maxBytes = MAX_LEAF_BYTES): Uint8Array[] {
  if (bytes.length <= maxBytes) return [bytes];
  const out: Uint8Array[] = [];
  let offset = 0;
  while (offset < bytes.length) {
    let end = Math.min(bytes.length, offset + maxBytes);
    // Avoid splitting inside a UTF-8 continuation sequence (0b10xxxxxx) when possible
    if (end < bytes.length) {
      let backtrack = end;
      while (backtrack > offset && (bytes[backtrack]! & 0xc0) === 0x80) {
        backtrack--;
      }
      if (backtrack > offset) end = backtrack;
    }
    out.push(bytes.slice(offset, end));
    offset = end;
  }
  return out;
}

function splitTextIntoPieces(text: string, profile: CutProfileV1): string[] {
  const normalized = profile.text.normalization === "NFC" ? text.normalize("NFC") : text;
  if (normalized.length === 0) return [""];

  if (profile.unit === "atom") {
    return [normalized];
  }

  if (profile.unit === "grapheme") {
    if (typeof Intl !== "undefined" && "Segmenter" in Intl) {
      const seg = new Intl.Segmenter(undefined, { granularity: "grapheme" });
      return Array.from(seg.segment(normalized), (s) => s.segment);
    }
    return Array.from(normalized);
  }

  if (profile.unit === "line") {
    if (profile.text.preserveWhitespace) {
      // Split keeping line terminators attached so join("") === normalized exactly
      const parts = normalized.match(/[^\r\n]*(?:\r?\n|$)/g) ?? [normalized];
      const cleaned = parts.filter((p) => p.length > 0);
      return cleaned.length > 0 ? cleaned : [normalized];
    }
    const lines = normalized.split(/\r?\n/).filter((l) => l.length > 0);
    return lines.length > 0 ? lines : [normalized];
  }

  // unit === "token": whitespace-delimited tokens, lossless when preserveWhitespace === true
  if (profile.text.preserveWhitespace) {
    // Each token keeps its immediately trailing whitespace (or leading whitespace as first piece)
    const parts = normalized.match(/\S+\s*|\s+/g) ?? [normalized];
    return parts.length > 0 ? parts : [normalized];
  }
  const tokens = normalized.trim().split(/\s+/).filter(Boolean);
  return tokens.length > 0 ? tokens : [normalized];
}

/** Deterministic catalog of distinct certified Lavaurs root pairs for `sibling-batches` branching. */
const siblingAlphabetCache = new Map<number, CutBaseStep[]>();

function getSiblingBranchCatalog(branchFactor: number): readonly CutBaseStep[] {
  const cached = siblingAlphabetCache.get(branchFactor);
  if (cached) return cached;

  const catalog: CutBaseStep[] = [];
  for (let period = 2; catalog.length < branchFactor && period <= 12; period++) {
    let idx = 0;
    while (catalog.length < branchFactor) {
      try {
        const a = alphabetFromPeriod(period, idx);
        catalog.push({ B0: a.B0, B1: a.B1, label: `β${catalog.length + 1}` });
        idx++;
      } catch {
        break;
      }
    }
  }
  if (catalog.length < branchFactor) {
    throw new Error(`Unable to build Lavaurs sibling catalog of size ${branchFactor}`);
  }
  siblingAlphabetCache.set(branchFactor, catalog);
  return catalog;
}

/**
 * Compute deterministic container extension steps for batch index `batchIndex` (0-based):
 *   - `"none"`: `[]` (stay in anchor container)
 *   - `"linear-chi"`: `batchIndex` repeated `linearAlphabet` steps (`χ1, χ2, ...`)
 *   - `"sibling-batches"`: bijective base-`k` tree path over distinct Lavaurs pairs
 *     (`batch 0` stays in anchor; `batch 1..k` at depth +1; `batch k+1..k+k²` at depth +2, ...).
 */
function batchExtensionSteps(batchIndex: number, profile: CutProfileV1): CutBaseStep[] {
  if (batchIndex <= 0 || profile.nesting.strategy === "none") return [];

  if (profile.nesting.strategy === "linear-chi") {
    const a = profile.nesting.linearAlphabet;
    const steps: CutBaseStep[] = [];
    for (let i = 1; i <= batchIndex; i++) {
      steps.push({ B0: a.B0, B1: a.B1, label: `${a.labelPrefix}${i}` });
    }
    return steps;
  }

  // sibling-batches: bijective base-k path (unique portal per batch, logarithmic depth!)
  const k = profile.nesting.branchFactor;
  const catalog = getSiblingBranchCatalog(k);
  const digits: number[] = [];
  let n = batchIndex;
  while (n > 0) {
    n -= 1;
    digits.push(n % k);
    n = Math.floor(n / k);
  }
  digits.reverse();
  return digits.map((d) => catalog[d]!);
}

/**
 * Deterministically cut a UTF-8 string or raw `Uint8Array` payload into exact `(bases, leafBytes, address)`
 * mint pieces (or a `media` ingest plan) under `profile`.
 *
 * Guarantees zero silent truncation:
 *   - Concatenating `pieces.map(p => p.leafBytes)` equals the exact normalized payload bytes
 *     (for `preserveWhitespace: true` text or raw `Uint8Array` input).
 *   - Any single piece exceeding `MAX_LEAF_BYTES` (8,191 B) is split losslessly along wire limits.
 */
export function cutPayload(params: {
  readonly payload: string | Uint8Array;
  readonly profile?: CutProfileV1 | string;
  readonly anchorBases?: readonly CutBaseStep[];
}): CutPlan {
  const profile = resolveCutProfile(params.profile);
  const profileCid = computeCutProfileCid(profile);
  const anchorSteps: CutBaseStep[] = (params.anchorBases ?? []).map((s) => {
    const a = alphabetFromRootPair(s.B0, s.B1);
    return { B0: a.B0, B1: a.B1, ...(s.label ? { label: s.label } : {}) };
  });
  const anchorAlphabets: Alphabet[] = anchorSteps.map((s) => ({ B0: s.B0, B1: s.B1 }));

  if (profile.unit === "media") {
    const rawBytes =
      typeof params.payload === "string"
        ? utf8Encoder.encode(
            profile.text.normalization === "NFC" ? params.payload.normalize("NFC") : params.payload,
          )
        : params.payload;
    return {
      kind: "media",
      profile,
      profileCid,
      bytes: rawBytes,
      chunkBytes: profile.media.chunkBytes,
      anchorBases: anchorAlphabets,
      anchorBaseSteps: anchorSteps,
    };
  }

  const rawLeafChunks: Array<{ bytes: Uint8Array; text: string | null }> = [];

  if (typeof params.payload === "string") {
    const textPieces = splitTextIntoPieces(params.payload, profile);
    for (const tp of textPieces) {
      const encoded = utf8Encoder.encode(tp);
      if (encoded.length <= MAX_LEAF_BYTES) {
        rawLeafChunks.push({ bytes: encoded, text: tp });
      } else {
        for (const sub of splitBytesToWireLimit(encoded)) {
          rawLeafChunks.push({ bytes: sub, text: utf8Decoder.decode(sub) });
        }
      }
    }
  } else {
    // Raw binary payload: atom (split only at 8,191 B wire ceiling) or 1-byte units under grapheme
    if (profile.unit === "grapheme") {
      if (params.payload.length === 0) {
        rawLeafChunks.push({ bytes: new Uint8Array(0), text: null });
      } else {
        for (let i = 0; i < params.payload.length; i++) {
          rawLeafChunks.push({ bytes: params.payload.slice(i, i + 1), text: null });
        }
      }
    } else {
      for (const sub of splitBytesToWireLimit(params.payload)) {
        rawLeafChunks.push({ bytes: sub, text: null });
      }
    }
  }

  const maxPerBase = profile.nesting.maxMintsPerBase;
  const pieces: CutMintPiece[] = rawLeafChunks.map((chunk, index) => {
    const batchIndex =
      profile.nesting.strategy === "none" ? 0 : Math.floor(index / maxPerBase);
    const extSteps = batchExtensionSteps(batchIndex, profile);
    const baseSteps: CutBaseStep[] = [...anchorSteps, ...extSteps];
    const bases: Alphabet[] = baseSteps.map((s) => ({ B0: s.B0, B1: s.B1 }));
    const address =
      bases.length === 0
        ? modelLeafFromBytes(chunk.bytes)
        : tunedLeafFromBytes(chunk.bytes, bases);
    return {
      index,
      bases,
      baseSteps,
      leafBytes: chunk.bytes,
      text: chunk.text,
      address,
    };
  });

  return {
    kind: "mints",
    profile,
    profileCid,
    pieces,
  };
}

/**
 * Materialize a `media` `CutPlan` into a Layer-1 `MediaManifest` + single 36-byte `"AESA" || sha256`
 * pointer leaf ready for `core/` minting.
 */
export function materializeMediaCut(params: {
  readonly store: WitnessDagStore;
  readonly plan: Extract<CutPlan, { readonly kind: "media" }>;
  readonly mimeType?: string;
  readonly filename?: string;
}): {
  readonly manifestCid: string;
  readonly piece: CutMintPiece;
} {
  const stored = storeMediaPayload(params.store, {
    bytes: params.plan.bytes,
    mimeType: params.mimeType ?? "application/octet-stream",
    filename: params.filename ?? "payload.bin",
    chunkSize: params.plan.chunkBytes,
  });
  const address =
    params.plan.anchorBases.length === 0
      ? modelLeafFromBytes(stored.leafBytes)
      : tunedLeafFromBytes(stored.leafBytes, params.plan.anchorBases);
  return {
    manifestCid: stored.manifestCid,
    piece: {
      index: 0,
      bases: params.plan.anchorBases,
      baseSteps: params.plan.anchorBaseSteps,
      leafBytes: stored.leafBytes,
      text: null,
      address,
    },
  };
}
