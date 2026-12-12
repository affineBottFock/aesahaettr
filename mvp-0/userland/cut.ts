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

import { modelLeafFromBytes, tunedLeafFromBytes } from "../core/address/index.ts";
import { encodeDagJsonBlock } from "../storage/cid.ts";
import { storeMediaPayload } from "../storage/media.ts";
import type { WitnessDagStore } from "../storage/dag.ts";
import {
  type CutBaseStep,
  type CutMintPiece,
  type CutPlan,
  type CutProfileV1,
  cutPayloadPure,
  validateCutProfile,
} from "./cut-pure.ts";

export {
  BUILTIN_CUT_PROFILES,
  CUT_PROFILE_ATOM,
  CUT_PROFILE_DEFAULT,
  CUT_PROFILE_EXPLODE_LEGACY,
  CUT_PROFILE_GRAPHEME,
  CUT_PROFILE_GRAPHEME_BRANCHING,
  CUT_PROFILE_LINE,
  CUT_PROFILE_MEDIA,
  MAX_LEAF_BYTES,
  type CutBaseStep,
  type CutMintPiece,
  type CutNestingStrategy,
  type CutNormalization,
  type CutPlan,
  type CutProfileV1,
  type CutUnit,
  canonicalCutProfileJson,
  cutPayloadPure,
  resolveCutProfile,
  validateCutProfile,
} from "./cut-pure.ts";

/** Deterministic `dag-json` CIDv1 identifying a `CutProfileV1` (`cutProfileCid`). */
export function computeCutProfileCid(profile: CutProfileV1): string {
  return encodeDagJsonBlock(validateCutProfile(profile)).cid;
}

/**
 * Deterministically cut a UTF-8 string or raw `Uint8Array` payload into exact `(bases, leafBytes, address)`
 * mint pieces (or a `media` ingest plan) under `profile`.
 */
export function cutPayload(params: {
  readonly payload: string | Uint8Array;
  readonly profile?: CutProfileV1 | string;
  readonly anchorBases?: readonly CutBaseStep[];
}): CutPlan {
  return cutPayloadPure({
    ...params,
    computeProfileCid: computeCutProfileCid,
  });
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
