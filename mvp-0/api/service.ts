/**
 * Phase 8D — Machine-Friendly Versioned REST & JSON-RPC 2.0 API (`mvp-0/api/service.ts`).
 *
 * Exposes a clean, headless, scriptable Layer-1 + `core/` v4 API backed by `WitnessDagStore`:
 *   - REST v1 routes:
 *       GET  /v1/health             — node status, core version, store summary
 *       POST /v1/mint               — mint text / raw bytes / Lavaurs center into DAG + cut snapshot
 *       POST /v1/verify             — verify standalone v4 wire bytes (hex/base64) + optional Prüfer lens
 *       GET  /v1/query              — query persisted mints (cursor, limit, max bytes, max depth)
 *       GET  /v1/spectrum           — current wave header + optional peer digest (`pullBodies`)
 *       GET  /v1/snapshots          — paged causal witness snapshots
 *       GET  /v1/export             — paged `aesa-dag-page-v1` (cursor, since); sync reassembles a bundle
 *       GET  /v1/frame              — projection plan for the active frame (no mint text, no author key)
 *       POST /v1/import             — import & verify a full `aesa-dag-bundle-v1` (with causal pinning + equivocation check!)
 *       POST /v1/sync/pull          — pull & causally witness a remote Æsahættr peer's head snapshot over HTTP!
 *       GET  /v1/equivocations      — list any cryptographically proven offline history forks
 *       POST /v1/rpc                — JSON-RPC 2.0 dispatch (`aesa.mint`, `aesa.verify`, `aesa.query`,
 *                                     `aesa.spectrum`, `aesa.export`, `aesa.import`, `aesa.syncPull`, `aesa.summary`)
 *
 * Zero external dependencies. Keeps `core/` 100% pure, frozen, and identity-free.
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { brotliCompressSync, constants as zlibConstants, gzipSync } from "node:zlib";
import {
  type Address,
  addressFromModelWord,
  centerFromLavaurs,
  centerFromRootPair,
  modelLeafFromBytes,
  tunedLeafFromBytes,
} from "../core/address/index.ts";
import { bytesFromWord } from "../core/codec/index.ts";
import {
  type Mint,
  type TimelineBall,
  RELATIVE_MINT_TAG,
  ROOT_TIMELINE,
  createMint,
  deserializeMint,
  deserializeRelativeMint,
  serializeMint,
  serializeRelativeMint,
  verifyMintGroove,
} from "../core/record/index.ts";
import {
  createTimelineBall,
  defaultCellBits,
  findEraNear,
  formatTimelineBall,
  inTimelineBall,
  resolveExactMicro,
} from "../core/time/index.ts";
import { type Alphabet, alphabetFromRootPair } from "../core/tuning/index.ts";
import { toRational, wordFromBitString } from "../core/word/index.ts";
import {
  CAR_V1_CONTENT_TYPE,
  CODEC_DAG_JSON,
  CODEC_RAW,
  CrossProfileIndexer,
  SpectralBroker,
  type EquivocationProof,
  type ImportCarV1Result,
  type IndexLookupParams,
  type MediaManifest,
  type PruferHint,
  type SpectralBeacon,
  type SpectralDigest,
  WitnessDagStore,
  computeCidV1,
  createSignedSpectralBeacon,
  decodeMediaLeafPointer,
  exportCarV1,
  importCarV1,
  isEmptyVisitMint,
  loadMediaContent,
  loadMediaManifest,
  sha256Hex,
  spectralSimilarity,
  verifyWitnessSnapshotSignature,
} from "../storage/index.ts";
import {
  type KrawczykCertificate,
  certifyCenterKrawczyk,
  certifyMisiurewiczKrawczyk,
  landAddress,
  solveCenter,
  solveMisiurewicz,
  verifyKrawczykCertificate,
} from "../numerics/index.ts";
import { clampLimit, clampMaxBytes, pageByCursor } from "../session/bounds.ts";
import { DEFAULT_GATEKEEPER, gatekeeperAllowsEgress } from "../session/gatekeeper.ts";
import {
  type FrameStep,
  type ProjectionLens,
  clampMaxPortals,
  projectFrame,
} from "../session/projection.ts";
import {
  BUILTIN_CUT_PROFILES,
  type CutProfileV1,
  computeCutProfileCid,
  cutPayload,
  materializeMediaCut,
} from "../userland/cut.ts";
import {
  type SealKeyMaterial,
  decodeVaultKey,
  isEncryptedPayload,
  openPayloadText,
  sealPayload,
} from "../userland/crypto.ts";

export const API_VERSION = "v1" as const;

export type ApiBaseSpec = {
  readonly B0: string;
  readonly B1: string;
  readonly label?: string;
};

/** Content-Type for `0x84` anchor-relative binary stream on `#v1` (`GET /v1/export?format=0x84`). */
export const RELATIVE_STREAM_CONTENT_TYPE = "application/vnd.aesa.relative-mint-stream" as const;

export type RelativeMintStreamResult = {
  readonly bytes: Uint8Array;
  readonly headCid: string | null;
  readonly workspace: string;
  readonly anchorBases: readonly ApiBaseSpec[];
  readonly count: number;
  readonly totalInFrame: number;
  readonly nextCursor: string | null;
};

/** Encode an unsigned base-128 LEB128 varint (standard framing length prefix for `0x84` stream). */
function encodeVarUint(n: number): Uint8Array {
  const out: number[] = [];
  let v = n >>> 0;
  while (v >= 0x80) {
    out.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  out.push(v);
  return new Uint8Array(out);
}

/**
 * Decode a length-prefixed `0x84` relative-mint binary stream produced by `exportRelativeStream()`
 * against the known `anchorBases`. Returns full canonical v4 `Mint` objects!
 */
export function decodeRelativeMintStream(
  buf: Uint8Array,
  anchorBases: readonly Alphabet[],
): { readonly mints: readonly Mint[]; readonly frames: readonly Uint8Array[] } {
  const mints: Mint[] = [];
  const frames: Uint8Array[] = [];
  let offset = 0;
  while (offset < buf.length) {
    let frameLen = 0;
    let shift = 0;
    while (true) {
      if (offset >= buf.length) throw new Error("Truncated varuint frame length in 0x84 stream");
      const b = buf[offset++]!;
      frameLen |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) break;
      shift += 7;
      if (shift > 28) throw new Error("Frame length overflow in 0x84 stream");
    }
    if (offset + frameLen > buf.length) {
      throw new Error(`Truncated 0x84 frame: need ${frameLen} bytes, have ${buf.length - offset}`);
    }
    const frame = buf.subarray(offset, offset + frameLen);
    offset += frameLen;
    if (frame.length === 0 || frame[0] !== RELATIVE_MINT_TAG) {
      throw new Error(`Expected RELATIVE_MINT_TAG 0x84, got 0x${(frame[0] ?? 0).toString(16)}`);
    }
    frames.push(frame);
    mints.push(deserializeRelativeMint(frame, anchorBases));
  }
  return { mints, frames };
}

export type ApiMintSummary = {
  readonly cid: string;
  readonly p: string;
  readonly kind: Address["kind"];
  readonly depth: number;
  /** Inline base path (present on single-mint responses; deduplicated via `baseTable`/`baseRef` in `query`). */
  readonly bases?: readonly ApiBaseSpec[];
  /** Index into the parent response's deduplicated `baseTable` when `bases` is hoisted. */
  readonly baseRef?: number;
  /** Decoded UTF-8 leaf payload (`null` on full single-mint summaries if center/undecrypted; omitted in compact `query` when null). */
  readonly decodedUtf8?: string | null;
  /** `true` when leaf payload carries an `AENC` AEAD envelope (omitted in compact `query` when `false`). */
  readonly encrypted?: boolean;
  /** `true` for empty `.1(0)` visit mints (omitted in compact `query` when `false`). */
  readonly isVisit?: boolean;
  /** Layer-1 media manifest CID (omitted in compact `query` when null). */
  readonly mediaManifestCid?: string | null;
  readonly wireBytes: number;
  readonly relativeWireBytes: number;
  /** Raw v4 wire hex (always included on `mint`/`mintCut`; opt-in via `includeWire` on `query`). */
  readonly wireHex?: string;
  readonly matchedDepth: number;
  readonly consistent: boolean;
  readonly label?: string;
  readonly containerLabel?: string;
};

/** Mint summary guaranteed to include full `wireHex`, inline `bases`, and explicit nullable/flag fields (returned by `mint`/`mintCut`). */
export type ApiFullMintSummary = ApiMintSummary & {
  readonly bases: readonly ApiBaseSpec[];
  readonly wireHex: string;
  readonly decodedUtf8: string | null;
  readonly encrypted: boolean;
  readonly isVisit: boolean;
  readonly mediaManifestCid: string | null;
};

export type DagBundleV1 = {
  readonly version: 1;
  readonly format: "aesa-dag-bundle-v1";
  readonly headCid: string | null;
  readonly workspace: string;
  readonly snapshots: Readonly<Record<string, string>>;
  readonly mints: Readonly<Record<string, string>>;
  /** Optional Layer-1 content-addressed media blocks (`MediaManifest` dag-json + `CODEC_RAW` chunks). */
  readonly media?: Readonly<Record<string, string>>;
};

export type DagPageV1 = {
  readonly version: 1;
  readonly format: "aesa-dag-page-v1";
  readonly headCid: string | null;
  readonly workspace: string;
  readonly since: string | null;
  readonly totalBlocks: number;
  readonly cursor: string | null;
  readonly nextCursor: string | null;
  readonly snapshots: Readonly<Record<string, string>>;
  readonly mints: Readonly<Record<string, string>>;
  readonly media?: Readonly<Record<string, string>>;
};

type ExportBlock = {
  readonly kind: "snapshot" | "mint" | "media";
  readonly cid: string;
  readonly b64: string;
};

export type ImportBundleResult = {
  readonly importedSnapshots: number;
  readonly importedMints: number;
  readonly importedMediaBlocks: number;
  readonly headCid: string | null;
  readonly witnessSnapshotCid: string | null;
  readonly missingMintCids: readonly string[];
  readonly missingPrevCids: readonly string[];
  readonly equivocations: readonly EquivocationProof[];
};

export type AesaApiServerOptions = {
  /** Optional Bearer token protecting mutating & private endpoints (GET /v1/health stays public). */
  readonly bearerToken?: string;
  /** Optional CORS `Access-Control-Allow-Origin` header value (e.g. `"*"` or `"https://app.example.com"`). */
  readonly corsOrigin?: string;
  /** Optional callback returning live libp2p mesh status for `GET /v1/p2p/status`. */
  readonly getP2pStatus?: () => unknown;
};

function bytesToHex(b: Uint8Array): string {
  return Buffer.from(b).toString("hex");
}

function spectraEqual(a: SpectralDigest, b: SpectralDigest): boolean {
  return (
    a.version === b.version &&
    a.bins === b.bins &&
    a.mintCount === b.mintCount &&
    a.emptyVisitFraction === b.emptyVisitFraction &&
    a.power.length === b.power.length &&
    a.power.every((value, i) => value === b.power[i]) &&
    a.depthProfile.every((value, i) => value === b.depthProfile[i])
  );
}

function decodeWireBytes(input: { readonly wireHex?: string; readonly wireBase64?: string }): Uint8Array {
  if (input.wireHex) {
    const clean = input.wireHex.trim().replace(/^0x/i, "");
    if (!/^[0-9a-fA-F]+$/.test(clean) || clean.length % 2 !== 0) {
      throw new Error("Invalid wireHex string");
    }
    return new Uint8Array(Buffer.from(clean, "hex"));
  }
  if (input.wireBase64) {
    return new Uint8Array(Buffer.from(input.wireBase64.trim(), "base64"));
  }
  throw new Error("Provide either wireHex or wireBase64");
}

function parseBases(specs?: readonly ApiBaseSpec[]): Alphabet[] {
  if (!specs || specs.length === 0) return [];
  return specs.map((s) => alphabetFromRootPair(s.B0, s.B1));
}

function parseOptionalNonNegInt(raw: string | null, name: string): number | undefined {
  if (raw === null) return undefined;
  if (!/^\d+$/.test(raw.trim())) throw new Error(`Invalid integer parameter "${name}"`);
  return Number(raw.trim());
}

function parseFrameBases(raw: unknown): FrameStep[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new Error("bases must be an array");
  return raw.map((item) => {
    if (!item || typeof item !== "object") throw new Error("Invalid base spec");
    const rec = item as Record<string, unknown>;
    if (typeof rec["B0"] !== "string" || typeof rec["B1"] !== "string") {
      throw new Error("Base spec requires string B0 and B1");
    }
    const alpha = alphabetFromRootPair(rec["B0"], rec["B1"]);
    const label = typeof rec["label"] === "string" && rec["label"].length > 0 ? rec["label"] : undefined;
    return { B0: alpha.B0, B1: alpha.B1, ...(label ? { label } : {}) };
  });
}

function parseTimeline(modulusRaw?: string | number | bigint, residueRaw?: string | number | bigint): TimelineBall {
  if (modulusRaw === undefined || modulusRaw === "" || modulusRaw === null) {
    if (residueRaw !== undefined && residueRaw !== "" && residueRaw !== null) {
      throw new Error("residue requires modulus");
    }
    return ROOT_TIMELINE;
  }
  const q = BigInt(modulusRaw);
  if (q <= 1n) return ROOT_TIMELINE;
  const r = residueRaw === undefined || residueRaw === "" ? 1n : BigInt(residueRaw);
  return createTimelineBall(q, r);
}

function resolveSealKeyMaterial(params?: {
  readonly encryptKey?: string | Uint8Array;
  readonly passphrase?: string;
}): SealKeyMaterial | null {
  if (!params) return null;
  if (params.encryptKey !== undefined && params.encryptKey !== "") {
    return {
      key:
        params.encryptKey instanceof Uint8Array
          ? params.encryptKey
          : decodeVaultKey(params.encryptKey),
    };
  }
  if (params.passphrase !== undefined && params.passphrase !== "") {
    return { passphrase: params.passphrase };
  }
  return null;
}

/** Build a deterministic machine-readable summary for any stored `Mint`. */
export function summarizeStoredMint(
  store: WitnessDagStore,
  cid: string,
  mint: Mint,
  wireBytes: Uint8Array,
  decryptMaterial?: SealKeyMaterial | null,
): ApiFullMintSummary;
export function summarizeStoredMint(
  store: WitnessDagStore,
  cid: string,
  mint: Mint,
  wireBytes: Uint8Array,
  decryptMaterial: SealKeyMaterial | null | undefined,
  opts: {
    readonly includeWire?: boolean;
    readonly includeBases?: boolean;
    readonly omitDefaults?: boolean;
  },
): ApiMintSummary;
export function summarizeStoredMint(
  store: WitnessDagStore,
  cid: string,
  mint: Mint,
  wireBytes: Uint8Array,
  decryptMaterial?: SealKeyMaterial | null,
  opts: {
    readonly includeWire?: boolean;
    readonly includeBases?: boolean;
    readonly omitDefaults?: boolean;
  } = {},
): ApiMintSummary {
  const verify = verifyMintGroove(mint);
  const exact = resolveExactMicro(verify.cell, mint.place);
  const relWire = serializeRelativeMint(mint, mint.place.bases);
  const meta = store.getMintMeta(cid);
  const includeWire = opts.includeWire ?? true;
  const includeBases = opts.includeBases ?? true;
  const omitDefaults = opts.omitDefaults ?? false;

  let decodedUtf8: string | null = null;
  let mediaManifestCid: string | null = null;
  let encrypted = false;
  if (mint.place.kind !== "center") {
    try {
      const raw = bytesFromWord(mint.place.modelWord);
      const ptr = decodeMediaLeafPointer(raw);
      if (ptr) {
        mediaManifestCid = ptr.manifestCid;
      } else if (isEncryptedPayload(raw)) {
        encrypted = true;
        if (decryptMaterial) {
          try {
            decodedUtf8 = openPayloadText(raw, decryptMaterial);
          } catch {
            decodedUtf8 = null;
          }
        }
      } else {
        decodedUtf8 = new TextDecoder().decode(raw);
      }
    } catch {
      decodedUtf8 = null;
    }
  }

  const isVisit = isEmptyVisitMint(mint);

  return {
    cid,
    p: mint.p.toString(),
    kind: mint.place.kind,
    depth: mint.place.bases.length,
    ...(includeBases
      ? {
          bases: mint.place.bases.map((b, i) => ({
            B0: b.B0,
            B1: b.B1,
            ...(meta?.baseLabels?.[i] !== undefined ? { label: meta.baseLabels[i]! } : {}),
          })),
        }
      : {}),
    ...(!omitDefaults || decodedUtf8 !== null ? { decodedUtf8 } : {}),
    ...(!omitDefaults || encrypted ? { encrypted } : {}),
    ...(!omitDefaults || isVisit ? { isVisit } : {}),
    ...(!omitDefaults || mediaManifestCid !== null ? { mediaManifestCid } : {}),
    wireBytes: wireBytes.length,
    relativeWireBytes: relWire.length,
    ...(includeWire ? { wireHex: bytesToHex(wireBytes) } : {}),
    matchedDepth: exact.matchedDepth,
    consistent: verify.consistent,
    ...(meta?.label !== undefined ? { label: meta.label } : {}),
    ...(meta?.containerLabel !== undefined ? { containerLabel: meta.containerLabel } : {}),
  };
}

/**
 * Pure programmatic Layer-1 API facade used identically by:
 *   - HTTP REST + JSON-RPC server (`createAesaApiServer`)
 *   - `aesa` CLI (`cli/aesa.ts`)
 *   - 2-node local HTTP sync tests (`tests/vectors/p2p-sync.test.ts`)
 */
export class AesaNodeApi {
  readonly store: WitnessDagStore;
  readonly indexer: CrossProfileIndexer;
  readonly broker: SpectralBroker;

  constructor(
    store: WitnessDagStore,
    opts: {
      readonly indexer?: CrossProfileIndexer;
      readonly broker?: SpectralBroker;
    } = {},
  ) {
    this.store = store;
    const summary = store.getSummary();
    this.indexer =
      opts.indexer ??
      new CrossProfileIndexer({
        cachePath: CrossProfileIndexer.defaultPathForStore(
          summary.storeDir === ":memory:" ? null : summary.storeDir,
        ),
      });
    this.broker = opts.broker ?? new SpectralBroker();
  }

  health() {
    return {
      ok: true,
      apiVersion: API_VERSION,
      coreVersion: "0.4",
      recordVersion: 4,
      dag: this.store.getSummary(),
    };
  }

  /** Mint a new v4 molecule, persist its lossless bytes to the DAG, and cut a signed `mint-close` snapshot. */
  mint(params: {
    readonly mode?: "text" | "center" | "bytes";
    readonly text?: string;
    readonly bytesBase64?: string;
    readonly centerPeriod?: number;
    readonly centerIndex?: number;
    readonly bases?: readonly ApiBaseSpec[];
    readonly modulus?: string | number | bigint;
    readonly residue?: string | number | bigint;
    readonly pStart?: string | number | bigint;
    readonly searchCellBits?: number;
    readonly note?: string;
    readonly workspace?: string;
    /** Optional `#userLand` AES-256-GCM symmetric key (32 bytes / hex / base64url) to seal leaf bytes. */
    readonly encryptKey?: string | Uint8Array;
    /** Optional `#userLand` passphrase (scrypt + AES-256-GCM) to seal leaf bytes. */
    readonly passphrase?: string;
  }): {
    readonly mint: ApiFullMintSummary;
    readonly snapshotCid: string;
    readonly timeline: string;
  } {
    const mode = params.mode ?? "text";
    const bases = parseBases(params.bases);
    const timeline = parseTimeline(params.modulus, params.residue);
    const pStart = params.pStart !== undefined ? BigInt(params.pStart) : 1009n;
    const minL = defaultCellBits(pStart < 2n ? 2n : pStart);
    const cellBits = Math.max(minL, params.searchCellBits ?? minL);
    const sealMat = resolveSealKeyMaterial(params);

    let place: Address;
    let label: string;
    if (mode === "center") {
      const period = Math.max(1, Math.min(8, Math.trunc(params.centerPeriod ?? 3)));
      const idx = Math.max(0, Math.trunc(params.centerIndex ?? 0));
      const baseCenter = centerFromLavaurs(period, idx);
      place =
        bases.length === 0
          ? baseCenter
          : addressFromModelWord("center", baseCenter.modelWord, bases);
      label = `Center p=${period}#${idx}`;
    } else if (mode === "bytes") {
      const plain = new Uint8Array(Buffer.from(params.bytesBase64 ?? "", "base64"));
      const raw = sealMat ? sealPayload(plain, sealMat) : plain;
      place = bases.length === 0 ? modelLeafFromBytes(raw) : tunedLeafFromBytes(raw, bases);
      label = sealMat ? `🔒 [${raw.length}B]` : `[${raw.length}B]`;
    } else {
      const text = params.text ?? "";
      const plain = new TextEncoder().encode(text);
      const raw = sealMat ? sealPayload(plain, sealMat) : plain;
      place = bases.length === 0 ? modelLeafFromBytes(raw) : tunedLeafFromBytes(raw, bases);
      label = sealMat
        ? `🔒 [${raw.length}B]`
        : text.length === 0
          ? "∅ (visit)"
          : `"${text}"`;
    }

    const era = findEraNear(place, pStart < 2n ? 2n : pStart, { cellBits, timeline });
    if (!era) {
      throw new Error(`No matching prime era found from p=${pStart} on ${formatTimelineBall(timeline)}`);
    }

    const m = createMint({ p: era.cell.p, place });
    const wire = serializeMint(m);
    const containerLabel =
      bases.length === 0
        ? "Root M"
        : (params.bases ?? []).map((b) => b.label ?? `P${b.B0.length}`).join(" → ");

    const stored = this.store.putMint(wire, {
      label,
      containerLabel,
      timelineModulus: timeline.modulus.toString(),
      timelineResidue: timeline.residue.toString(),
      isVisit: isEmptyVisitMint(m),
      baseLabels: (params.bases ?? []).map((b) => b.label),
    });

    const snap = this.store.appendSnapshot({
      trigger: isEmptyVisitMint(m) ? "visit-handoff" : "mint-close",
      mintCIDs: [stored.cid],
      ...(params.workspace !== undefined ? { workspace: params.workspace } : {}),
      note: params.note ?? `API mint ${label}`,
    });
    this.indexer.indexSnapshotFromStore(this.store, snap.cid, snap.snapshot);

    return {
      mint: summarizeStoredMint(this.store, stored.cid, stored.mint, stored.wireBytes),
      snapshotCid: snap.cid,
      timeline: formatTimelineBall(timeline),
    };
  }

  /** List built-in `#userLand` `CutProfile` v1 presets along with their deterministic `cutProfileCid`. */
  cutProfiles() {
    return Object.values(BUILTIN_CUT_PROFILES).map((profile) => ({
      profile,
      profileCid: computeCutProfileCid(profile),
    }));
  }

  /**
   * Cut a payload via `#userLand` `CutProfile` v1, mint every resulting piece with strictly
   * increasing prime ticks `p` on the chosen Prüfer lens `⟨Q, r|`, persist all lossless bytes
   * to the DAG, and append one signed `mint-close` snapshot referencing the batch.
   *
   * Zero silent truncation: all pieces (or the 36-byte Layer-1 `MediaManifest` pointer leaf)
   * are minted and returned.
   */
  mintCut(params: {
    readonly text?: string;
    readonly bytesBase64?: string;
    readonly profile?: CutProfileV1 | string;
    readonly bases?: readonly ApiBaseSpec[];
    readonly modulus?: string | number | bigint;
    readonly residue?: string | number | bigint;
    readonly pStart?: string | number | bigint;
    readonly searchCellBits?: number;
    readonly note?: string;
    readonly workspace?: string;
    readonly mimeType?: string;
    readonly filename?: string;
    /** Optional `#userLand` AES-256-GCM symmetric key (32 bytes / hex / base64url) to seal each piece/media blob. */
    readonly encryptKey?: string | Uint8Array;
    /** Optional `#userLand` passphrase (scrypt + AES-256-GCM) to seal each piece/media blob. */
    readonly passphrase?: string;
  }): {
    readonly profileId: string;
    readonly profileCid: string;
    readonly sourceSha256: string;
    readonly kind: "mints" | "media";
    readonly manifestCid: string | null;
    readonly mints: readonly ApiFullMintSummary[];
    readonly snapshotCid: string;
    readonly timeline: string;
  } {
    const sealMat = resolveSealKeyMaterial(params);
    const payload: string | Uint8Array =
      params.bytesBase64 !== undefined
        ? new Uint8Array(Buffer.from(params.bytesBase64, "base64"))
        : (params.text ?? "");
    const anchorBases = (params.bases ?? []).map((b) => ({
      B0: b.B0,
      B1: b.B1,
      ...(b.label !== undefined ? { label: b.label } : {}),
    }));
    const plan = cutPayload({
      payload,
      ...(params.profile !== undefined ? { profile: params.profile } : {}),
      anchorBases,
    });

    const timeline = parseTimeline(params.modulus, params.residue);
    let cursor = params.pStart !== undefined ? BigInt(params.pStart) : 1009n;
    if (cursor < 2n) cursor = 2n;

    let manifestCid: string | null = null;
    const pieces =
      plan.kind === "media"
        ? (() => {
            const mediaPlan = sealMat
              ? {
                  ...plan,
                  bytes: sealPayload(plan.bytes, sealMat),
                }
              : plan;
            const mat = materializeMediaCut({
              store: this.store,
              plan: mediaPlan,
              ...(params.mimeType !== undefined
                ? { mimeType: sealMat ? "application/vnd.aesa.encrypted+octet-stream" : params.mimeType }
                : sealMat
                  ? { mimeType: "application/vnd.aesa.encrypted+octet-stream" }
                  : {}),
              ...(params.filename !== undefined ? { filename: params.filename } : {}),
            });
            manifestCid = mat.manifestCid;
            return [mat.piece];
          })()
        : sealMat
          ? plan.pieces.map((piece) => {
              const sealedBytes = sealPayload(piece.leafBytes, sealMat);
              const pieceBases = piece.baseSteps.map((s) => alphabetFromRootPair(s.B0, s.B1));
              const address =
                pieceBases.length === 0
                  ? modelLeafFromBytes(sealedBytes)
                  : tunedLeafFromBytes(sealedBytes, pieceBases);
              return {
                ...piece,
                leafBytes: sealedBytes,
                text: null,
                address,
              };
            })
          : plan.pieces;

    const storedMints: ApiFullMintSummary[] = [];
    const mintCIDs: string[] = [];

    const snap = this.store.withIndexBatch(() => {
      for (const piece of pieces) {
        const minL = defaultCellBits(cursor);
        const cellBits = Math.max(minL, params.searchCellBits ?? minL);
        const era = findEraNear(piece.address, cursor, { cellBits, timeline });
        if (!era) {
          throw new Error(
            `No matching prime era found from p=${cursor} on ${formatTimelineBall(timeline)}`,
          );
        }
        const m = createMint({ p: era.cell.p, place: piece.address });
        const wire = serializeMint(m);
        const containerLabel =
          piece.baseSteps.length === 0
            ? "Root M"
            : piece.baseSteps.map((b) => b.label ?? `P${b.B0.length}`).join(" → ");
        const label =
          manifestCid !== null
            ? `${sealMat ? "🔒 " : ""}Media ${params.filename ?? manifestCid.slice(0, 14)}`
            : sealMat
              ? `🔒 [${piece.leafBytes.length}B]`
              : piece.text !== null
                ? piece.text.length === 0
                  ? "∅ (visit)"
                  : `"${piece.text}"`
                : `[${piece.leafBytes.length}B]`;

        const stored = this.store.putMint(wire, {
          label,
          containerLabel,
          timelineModulus: timeline.modulus.toString(),
          timelineResidue: timeline.residue.toString(),
          isVisit: isEmptyVisitMint(m),
          baseLabels: piece.baseSteps.map((b) => b.label),
        });
        mintCIDs.push(stored.cid);
        storedMints.push(summarizeStoredMint(this.store, stored.cid, stored.mint, stored.wireBytes));
        cursor = era.cell.p + 1n;
      }

      return this.store.appendSnapshot({
        trigger: "mint-close",
        mintCIDs,
        ...(params.workspace !== undefined ? { workspace: params.workspace } : {}),
        note:
          params.note ??
          `CutProfile ${plan.profile.id} (${plan.profileCid.slice(0, 14)}…, ${storedMints.length} mints)`,
      });
    });

    // Update disposable cross-profile sidecar index with exact sourceSha256 & cutProfileCid
    const sourceSha256 = sha256Hex(payload);
    const rootBaseKey =
      anchorBases.length === 0 ? "root" : anchorBases.map((b) => `${b.B0}:${b.B1}`).join("/");
    this.indexer.recordCut(
      {
        sourceSha256,
        cutProfileId: plan.profile.id,
        cutProfileCid: plan.profileCid,
        snapshotCid: snap.cid,
        rootBaseKey,
        mintCids: mintCIDs,
        manifestCid,
        createdAt: snap.snapshot.createdAt,
      },
      mintCIDs.map((cid) => ({ cid, mint: this.store.getMint(cid)!.mint })),
    );

    return {
      profileId: plan.profile.id,
      profileCid: plan.profileCid,
      sourceSha256,
      kind: plan.kind,
      manifestCid,
      mints: storedMints,
      snapshotCid: snap.cid,
      timeline: formatTimelineBall(timeline),
    };
  }

  /** Verify standalone raw v4 wire bytes (with optional Prüfer lens check and media-manifest lookup). */
  verify(params: {
    readonly wireHex?: string;
    readonly wireBase64?: string;
    readonly modulus?: string | number | bigint;
    readonly residue?: string | number | bigint;
    readonly decryptKey?: string | Uint8Array;
    readonly passphrase?: string;
  }): {
    readonly valid: boolean;
    readonly cid: string | null;
    readonly consistent: boolean;
    readonly inTimeline: boolean;
    readonly timeline: string;
    readonly p: string | null;
    readonly matchedDepth: number | null;
    readonly decodedUtf8: string | null;
    readonly encrypted: boolean;
    readonly mediaManifestCid: string | null;
    readonly mediaPresentLocally: boolean;
    readonly error?: string;
  } {
    const timeline = parseTimeline(params.modulus, params.residue);
    const decryptMat = resolveSealKeyMaterial({
      ...(params.decryptKey !== undefined ? { encryptKey: params.decryptKey } : {}),
      ...(params.passphrase !== undefined ? { passphrase: params.passphrase } : {}),
    });
    try {
      const wire = decodeWireBytes(params);
      const cid = computeCidV1(wire, CODEC_RAW);
      const mint = deserializeMint(wire);
      const res = verifyMintGroove(mint, { timeline });
      const exact = resolveExactMicro(res.cell, mint.place);
      const inTl = inTimelineBall(mint.p, timeline);

      let decodedUtf8: string | null = null;
      let mediaManifestCid: string | null = null;
      let encrypted = false;
      if (mint.place.kind !== "center") {
        const raw = bytesFromWord(mint.place.modelWord);
        const ptr = decodeMediaLeafPointer(raw);
        if (ptr) {
          mediaManifestCid = ptr.manifestCid;
        } else if (isEncryptedPayload(raw)) {
          encrypted = true;
          if (decryptMat) {
            try {
              decodedUtf8 = openPayloadText(raw, decryptMat);
            } catch {
              decodedUtf8 = null;
            }
          }
        } else {
          decodedUtf8 = new TextDecoder().decode(raw);
        }
      }

      return {
        valid: res.consistent && inTl,
        cid,
        consistent: res.consistent,
        inTimeline: inTl,
        timeline: formatTimelineBall(timeline),
        p: mint.p.toString(),
        matchedDepth: exact.matchedDepth,
        decodedUtf8,
        encrypted,
        mediaManifestCid,
        mediaPresentLocally: mediaManifestCid ? loadMediaManifest(this.store, mediaManifestCid) !== null : false,
      };
    } catch (err) {
      return {
        valid: false,
        cid: null,
        consistent: false,
        inTimeline: false,
        timeline: formatTimelineBall(timeline),
        p: null,
        matchedDepth: null,
        decodedUtf8: null,
        encrypted: false,
        mediaManifestCid: null,
        mediaPresentLocally: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /** Query persisted mints in the active (or specified) workspace by Prüfer lens, depth, kind, or substring. */
  query(params: {
    readonly workspace?: string;
    readonly modulus?: string | number | bigint;
    readonly residue?: string | number | bigint;
    readonly depth?: number;
    readonly maxDepth?: number;
    readonly kind?: Address["kind"];
    readonly textContains?: string;
    readonly includeVisits?: boolean;
    /** Include full `wireHex` on each returned mint (default `false` to keep responses compact). */
    readonly includeWire?: boolean;
    readonly cursor?: string;
    readonly limit?: number;
    readonly maxBytes?: number;
    /** Optional `#userLand` AES-256-GCM symmetric key to decrypt `AENC` leaves on read. */
    readonly decryptKey?: string | Uint8Array;
    /** Optional `#userLand` passphrase to decrypt `AENC` leaves on read. */
    readonly passphrase?: string;
  } = {}): {
    readonly workspace: string;
    readonly timeline: string;
    readonly total: number;
    readonly limit: number;
    /** Present only when more pages follow. */
    readonly nextCursor?: string;
    /** Deduplicated container base paths referenced by `mints[*].baseRef` (omitted when all mints are depth 0). */
    readonly baseTable?: readonly (readonly ApiBaseSpec[])[];
    readonly mints: readonly ApiMintSummary[];
  } {
    const workspace = params.workspace ?? this.store.getActiveWorkspace();
    const headCid = this.store.getHeadCid(workspace);
    const timeline = parseTimeline(params.modulus, params.residue);
    const needle = params.textContains?.toLowerCase();
    const includeWire = params.includeWire === true;
    const decryptMat = resolveSealKeyMaterial({
      ...(params.decryptKey !== undefined ? { encryptKey: params.decryptKey } : {}),
      ...(params.passphrase !== undefined ? { passphrase: params.passphrase } : {}),
    });

    const stored = this.store.collectReachableMints(headCid);
    const candidates: { readonly summary: ApiMintSummary; readonly bases: readonly ApiBaseSpec[] }[] = [];

    for (const rec of stored) {
      if (!inTimelineBall(rec.mint.p, timeline)) continue;
      if (params.depth !== undefined && rec.mint.place.bases.length !== params.depth) continue;
      if (params.maxDepth !== undefined && rec.mint.place.bases.length > params.maxDepth) continue;
      if (params.kind !== undefined && rec.mint.place.kind !== params.kind) continue;
      if (params.includeVisits === false && isEmptyVisitMint(rec.mint)) continue;

      const meta = this.store.getMintMeta(rec.cid);
      const summary = summarizeStoredMint(this.store, rec.cid, rec.mint, rec.wireBytes, decryptMat, {
        includeWire,
        includeBases: false,
        omitDefaults: true,
      });
      if (needle) {
        const hay = `${summary.decodedUtf8 ?? ""} ${summary.label ?? ""} ${summary.containerLabel ?? ""}`.toLowerCase();
        if (!hay.includes(needle)) continue;
      }
      const bases: ApiBaseSpec[] = rec.mint.place.bases.map((b, i) => ({
        B0: b.B0,
        B1: b.B1,
        ...(meta?.baseLabels?.[i] !== undefined ? { label: meta.baseLabels[i]! } : {}),
      }));
      candidates.push({ summary, bases });
    }

    // Sort by ascending prime p (canonical Prüfer replay order), tie-broken deterministically by CID
    candidates.sort((a, b) =>
      BigInt(a.summary.p) < BigInt(b.summary.p)
        ? -1
        : BigInt(a.summary.p) > BigInt(b.summary.p)
          ? 1
          : a.summary.cid < b.summary.cid
            ? -1
            : a.summary.cid > b.summary.cid
              ? 1
              : 0,
    );

    const page = pageByCursor(candidates, {
      cursor: params.cursor,
      limit: clampLimit(params.limit),
      maxBytes: clampMaxBytes(params.maxBytes),
      cursorOf: (entry) => entry.summary.cid,
      byteSize: (entry) => entry.summary.wireBytes,
    });

    // Deduplicate base paths across the returned page so deep-nested batches aren't repeated per mint
    const baseTable: (readonly ApiBaseSpec[])[] = [];
    const baseKeyToIdx = new Map<string, number>();
    const mints: ApiMintSummary[] = page.items.map(({ summary, bases }) => {
      if (bases.length === 0) return summary;
      const key = JSON.stringify(bases);
      let ref = baseKeyToIdx.get(key);
      if (ref === undefined) {
        ref = baseTable.length;
        baseKeyToIdx.set(key, ref);
        baseTable.push(bases);
      }
      return { ...summary, baseRef: ref };
    });

    return {
      workspace,
      timeline: formatTimelineBall(timeline),
      total: page.total,
      limit: page.limit,
      ...(page.nextCursor !== null ? { nextCursor: page.nextCursor } : {}),
      ...(baseTable.length > 0 ? { baseTable } : {}),
      mints,
    };
  }

  /** Inspect this node's latest wave header (`SpectralDigest`) and optionally score similarity against a peer digest. */
  spectrum(compareWith?: SpectralDigest): {
    readonly headCid: string | null;
    readonly spectrum: SpectralDigest | null;
    readonly similarity?: number;
    /** Exact digest match. Cosine similarity is lossy and is not this bit. */
    readonly pullBodies?: boolean;
  } {
    const summary = this.store.getSummary();
    const spec = summary.latestSpectrum;
    const compared = spec && compareWith ? compareWith : undefined;
    return {
      headCid: summary.headCid,
      spectrum: spec,
      ...(spec && compared
        ? {
            similarity: spectralSimilarity(spec, compared),
            pullBodies: !spectraEqual(spec, compared),
          }
        : {}),
    };
  }

  exportBundle(cid?: string, opts: { readonly includeMedia?: boolean } = {}): DagBundleV1 {
    const headCid = cid ?? this.store.getHeadCid();
    const base = this.store.exportBundle(headCid);
    if (opts.includeMedia === false) return base;
    const blocks = this.listExportBlocks(headCid, undefined, true);
    const media: Record<string, string> = {};
    for (const b of blocks) {
      if (b.kind === "media") media[b.cid] = b.b64;
    }
    return Object.keys(media).length > 0 ? { ...base, media } : base;
  }

  /**
   * One page of an export. HTTP and JSON-RPC return this. `exportBundle` stays
   * the in-process full assemble used by the local CLI file writer.
   */
  exportPage(params: {
    readonly cid?: string;
    readonly since?: string;
    readonly cursor?: string;
    readonly limit?: number;
    readonly maxBytes?: number;
    readonly includeMedia?: boolean;
  } = {}): DagPageV1 {
    const headCid = params.cid ?? this.store.getHeadCid();
    const blocks = this.listExportBlocks(headCid, params.since, params.includeMedia !== false);
    const page = pageByCursor(blocks, {
      cursor: params.cursor,
      limit: clampLimit(params.limit),
      maxBytes: clampMaxBytes(params.maxBytes),
      cursorOf: (block) => `${block.kind}:${block.cid}`,
      byteSize: (block) => block.b64.length,
    });
    const snapshots: Record<string, string> = {};
    const mints: Record<string, string> = {};
    const media: Record<string, string> = {};
    for (const block of page.items) {
      if (block.kind === "snapshot") snapshots[block.cid] = block.b64;
      else if (block.kind === "mint") mints[block.cid] = block.b64;
      else media[block.cid] = block.b64;
    }
    return {
      version: 1,
      format: "aesa-dag-page-v1",
      headCid,
      workspace: this.store.getActiveWorkspace(),
      since: params.since ?? null,
      totalBlocks: page.total,
      cursor: params.cursor ?? null,
      nextCursor: page.nextCursor,
      snapshots,
      mints,
      ...(Object.keys(media).length > 0 ? { media } : {}),
    };
  }

  /** Read a verified Layer-1 media manifest and reassembled bytes by `manifestCid`. */
  getMedia(manifestCid: string): { readonly manifest: MediaManifest; readonly bytes: Uint8Array } | null {
    return loadMediaContent(this.store, manifestCid);
  }

  /** Read a verified Layer-1 media manifest metadata block by `manifestCid`. */
  getMediaManifest(manifestCid: string): MediaManifest | null {
    return loadMediaManifest(this.store, manifestCid);
  }

  /**
   * Cut 4 — Optional anchor-relative `0x84` binary stream for one frame (`GET /v1/export?format=0x84`).
   * Uses `serializeRelativeMint` (`RELATIVE_MINT_TAG = 0x84`) directly from `core/record` with
   * LEB128 varuint length prefix per frame: `[varUint(len) | 0x84 relativeMintBytes]...`
   *
   * - Filters to the active `bases` frame (or entire subtree if `includeSubtree: true`),
   *   optionally filtered by Prüfer lens (`modulus`, `residue`) and bounded by `cursor` / `limit` / `maxBytes`.
   * - Every frame stays O(1) wire bytes regardless of anchor nesting depth!
   * - JSON export (`exportPage`) remains the default whenever `format=0x84` is omitted.
   */
  exportRelativeStream(params: {
    readonly workspace?: string;
    readonly cid?: string;
    readonly bases?: readonly ApiBaseSpec[];
    readonly includeSubtree?: boolean;
    readonly modulus?: string | number | bigint;
    readonly residue?: string | number | bigint;
    readonly cursor?: string;
    readonly limit?: number;
    readonly maxBytes?: number;
  } = {}): RelativeMintStreamResult {
    const workspace = params.workspace ?? this.store.getActiveWorkspace();
    const headCid = params.cid ?? this.store.getHeadCid(workspace);
    const anchorAlphabets = parseBases(params.bases);
    const anchorSpecs: ApiBaseSpec[] = anchorAlphabets.map((a, i) => ({
      B0: a.B0,
      B1: a.B1,
      ...(params.bases?.[i]?.label !== undefined ? { label: params.bases[i]!.label! } : {}),
    }));
    const timeline = parseTimeline(params.modulus, params.residue);
    const stored = this.store.collectReachableMints(headCid);

    const matching: Array<{ readonly cid: string; readonly mint: Mint; readonly frame: Uint8Array }> = [];
    for (const rec of stored) {
      if (!inTimelineBall(rec.mint.p, timeline)) continue;
      const mBases = rec.mint.place.bases;
      if (params.includeSubtree) {
        if (mBases.length < anchorAlphabets.length) continue;
        let ok = true;
        for (let i = 0; i < anchorAlphabets.length; i++) {
          if (mBases[i]!.B0 !== anchorAlphabets[i]!.B0 || mBases[i]!.B1 !== anchorAlphabets[i]!.B1) {
            ok = false;
            break;
          }
        }
        if (!ok) continue;
      } else {
        if (mBases.length !== anchorAlphabets.length) continue;
        let ok = true;
        for (let i = 0; i < anchorAlphabets.length; i++) {
          if (mBases[i]!.B0 !== anchorAlphabets[i]!.B0 || mBases[i]!.B1 !== anchorAlphabets[i]!.B1) {
            ok = false;
            break;
          }
        }
        if (!ok) continue;
      }
      const frame = serializeRelativeMint(rec.mint, anchorAlphabets);
      matching.push({ cid: rec.cid, mint: rec.mint, frame });
    }

    // Deterministic canonical Prüfer replay order (ascending prime p, tie-broken by CID)
    matching.sort((a, b) =>
      a.mint.p < b.mint.p ? -1 : a.mint.p > b.mint.p ? 1 : a.cid < b.cid ? -1 : a.cid > b.cid ? 1 : 0,
    );

    const page = pageByCursor(matching, {
      cursor: params.cursor,
      limit: clampLimit(params.limit),
      maxBytes: clampMaxBytes(params.maxBytes),
      cursorOf: (item) => item.cid,
      byteSize: (item) => item.frame.length + 4,
    });

    const parts: Uint8Array[] = [];
    let totalLen = 0;
    for (const item of page.items) {
      const lenPrefix = encodeVarUint(item.frame.length);
      parts.push(lenPrefix, item.frame);
      totalLen += lenPrefix.length + item.frame.length;
    }
    const bytes = new Uint8Array(totalLen);
    let offset = 0;
    for (const part of parts) {
      bytes.set(part, offset);
      offset += part.length;
    }

    return {
      bytes,
      headCid,
      workspace,
      anchorBases: anchorSpecs,
      count: page.items.length,
      totalInFrame: page.total,
      nextCursor: page.nextCursor,
    };
  }

  snapshots(params: {
    readonly workspace?: string;
    readonly cursor?: string;
    readonly limit?: number;
    readonly maxBytes?: number;
  } = {}) {
    const workspace = params.workspace ?? this.store.getActiveWorkspace();
    const all = this.store.listSnapshots(workspace);
    const page = pageByCursor(all, {
      cursor: params.cursor,
      limit: clampLimit(params.limit),
      maxBytes: clampMaxBytes(params.maxBytes),
      cursorOf: (rec) => rec.cid,
      byteSize: (rec) => rec.cid.length + JSON.stringify(rec.snapshot).length,
    });
    return {
      workspace,
      total: page.total,
      limit: page.limit,
      nextCursor: page.nextCursor,
      snapshots: page.items,
    };
  }

  /**
   * Frame summary for the local mediator. Counts and portal keys only.
   * No ray landing, no mint text, no author key.
   */
  frame(params: {
    readonly workspace?: string;
    readonly bases?: readonly ApiBaseSpec[];
    readonly maxPortals?: number;
    readonly modulus?: string | number | bigint;
    readonly residue?: string | number | bigint;
  } = {}) {
    const workspace = params.workspace ?? this.store.getActiveWorkspace();
    const headCid = this.store.getHeadCid(workspace);
    const head = headCid ? this.store.getSnapshot(headCid) : null;
    const activeBases = parseFrameBases(params.bases);
    const hasMod = params.modulus !== undefined && params.modulus !== "";
    const hasRes = params.residue !== undefined && params.residue !== "";
    const timeline = parseTimeline(params.modulus, params.residue);
    const stored = this.store.collectReachableMints(headCid);
    const mints = [];
    for (const rec of stored) {
      if (!inTimelineBall(rec.mint.p, timeline)) continue;
      const labels = this.store.getMintMeta(rec.cid)?.baseLabels;
      mints.push({
        bases: rec.mint.place.bases.map((alphabet, i) => {
          const label = labels?.[i];
          return {
            B0: alphabet.B0,
            B1: alphabet.B1,
            ...(typeof label === "string" && label.length > 0 ? { label } : {}),
          };
        }),
      });
    }
    const lens: ProjectionLens | null =
      hasMod || hasRes
        ? { modulus: timeline.modulus.toString(), residue: timeline.residue.toString() }
        : null;
    return {
      workspace,
      headCid,
      spectrum: head?.snapshot.spectrum ?? null,
      egress: gatekeeperAllowsEgress() ? "open" : DEFAULT_GATEKEEPER,
      plan: projectFrame({
        activeBases,
        mints,
        maxPortals: clampMaxPortals(params.maxPortals),
        lens,
      }),
    };
  }

  private listExportBlocks(
    headCid: string | null,
    since?: string,
    includeMedia = true,
  ): ExportBlock[] {
    if (!headCid) return [];
    const headAnc = this.store.collectAncestorSnapshotCids(headCid);
    if (since && !headAnc.has(since)) {
      throw new Error("since is not an ancestor of head");
    }
    const skip = since ? this.store.collectAncestorSnapshotCids(since) : new Set<string>();
    const orderedIds: string[] = [];
    const seenSnap = new Set<string>();
    for (const rec of this.store.listSnapshots()) {
      if (headAnc.has(rec.cid) && !seenSnap.has(rec.cid)) {
        seenSnap.add(rec.cid);
        orderedIds.push(rec.cid);
      }
    }
    for (const cid of Array.from(headAnc).sort()) {
      if (!seenSnap.has(cid)) {
        seenSnap.add(cid);
        orderedIds.push(cid);
      }
    }
    const skipMints = new Set<string>();
    if (since) {
      for (const cid of skip) {
        const rec = this.store.getSnapshot(cid);
        if (!rec) continue;
        for (const mintCid of rec.snapshot.mintCIDs) skipMints.add(mintCid);
      }
    }
    const blocks: ExportBlock[] = [];
    const seenMints = new Set<string>();
    const seenMedia = new Set<string>();
    for (const cid of orderedIds) {
      if (skip.has(cid)) continue;
      const rec = this.store.getSnapshot(cid);
      if (!rec) continue;
      const raw = this.store.getRawBlock(cid);
      if (raw) {
        blocks.push({ kind: "snapshot", cid, b64: Buffer.from(raw).toString("base64") });
      }
      for (const mintCid of rec.snapshot.mintCIDs) {
        if (seenMints.has(mintCid) || skipMints.has(mintCid)) continue;
        seenMints.add(mintCid);
        const mintRaw = this.store.getRawBlock(mintCid);
        if (mintRaw) {
          blocks.push({ kind: "mint", cid: mintCid, b64: Buffer.from(mintRaw).toString("base64") });
          if (includeMedia) {
            try {
              const mint = deserializeMint(mintRaw);
              if (mint.place.kind !== "center") {
                const ptr = decodeMediaLeafPointer(bytesFromWord(mint.place.modelWord));
                if (ptr && !seenMedia.has(ptr.manifestCid)) {
                  const manifestRaw = this.store.getRawBlock(ptr.manifestCid);
                  const manifest = loadMediaManifest(this.store, ptr.manifestCid);
                  if (manifestRaw && manifest) {
                    seenMedia.add(ptr.manifestCid);
                    blocks.push({
                      kind: "media",
                      cid: ptr.manifestCid,
                      b64: Buffer.from(manifestRaw).toString("base64"),
                    });
                    for (const chunkCid of manifest.chunks) {
                      if (seenMedia.has(chunkCid)) continue;
                      const chunkRaw = this.store.getRawBlock(chunkCid);
                      if (chunkRaw) {
                        seenMedia.add(chunkCid);
                        blocks.push({
                          kind: "media",
                          cid: chunkCid,
                          b64: Buffer.from(chunkRaw).toString("base64"),
                        });
                      }
                    }
                  }
                }
              }
            } catch {
              // ignore non-media leaves
            }
          }
        }
      }
    }
    return blocks;
  }

  /**
   * Import a portable `aesa-dag-bundle-v1` (from file or peer HTTP export):
   *   1. Integrity-checks every raw v4 mint block CID + `verifyMintGroove`.
   *   2. Integrity-checks every optional Layer-1 media block (dag-json manifests + raw chunks).
   *   3. Integrity-checks every `dag-json` snapshot CID + verifies its cryptographic signature.
   *   4. Pins the imported `headCid` into our local causal DAG via a `witness-absorb` snapshot
   *      (unless `pinAsWitness === false` or `headCid` is already our ancestor).
   *   5. Runs `detectEquivocation()` across the merged DAG so any offline history fork by a
   *      remote author is surfaced immediately!
   */
  importBundle(
    bundle: DagBundleV1,
    opts: {
      readonly pinAsWitness?: boolean;
      readonly allowDanglingPin?: boolean;
      readonly note?: string;
      readonly workspace?: string;
    } = {},
  ): ImportBundleResult {
    if (!bundle || bundle.format !== "aesa-dag-bundle-v1" || bundle.version !== 1) {
      throw new Error("Unsupported bundle format (expected aesa-dag-bundle-v1)");
    }

    let importedMints = 0;
    let importedSnapshots = 0;
    let importedMediaBlocks = 0;
    let witnessSnapshotCid: string | null = null;
    const missingMintSet = new Set<string>();
    const missingPrevSet = new Set<string>();

    this.store.withIndexBatch(() => {
      // 1. Import & verify all raw v4 mint blocks first
      for (const [cid, b64] of Object.entries(bundle.mints)) {
        const raw = new Uint8Array(Buffer.from(b64, "base64"));
        const actualCid = computeCidV1(raw, CODEC_RAW);
        if (actualCid !== cid) {
          throw new Error(`Mint block CID mismatch: expected ${cid}, got ${actualCid}`);
        }
        if (!this.store.hasBlock(cid)) {
          this.store.putMint(raw);
          importedMints++;
        }
      }

      // 2. Import & integrity-check optional Layer-1 media blocks (manifests + raw chunks)
      if (bundle.media) {
        for (const [cid, b64] of Object.entries(bundle.media)) {
          const raw = new Uint8Array(Buffer.from(b64, "base64"));
          const rawCid = computeCidV1(raw, CODEC_RAW);
          const dagCid = computeCidV1(raw, CODEC_DAG_JSON);
          if (rawCid !== cid && dagCid !== cid) {
            throw new Error(`Media block CID mismatch: expected ${cid}`);
          }
          if (!this.store.hasBlock(cid)) {
            this.store.putRawBlock(cid, raw);
            importedMediaBlocks++;
          }
        }
      }

      // 3. Import & verify all snapshot blocks (CID + witness signature)
      const snapEntries: Array<{ cid: string; bytes: Uint8Array; parsed: Record<string, unknown> }> = [];
      for (const [cid, b64] of Object.entries(bundle.snapshots)) {
        const raw = new Uint8Array(Buffer.from(b64, "base64"));
        const actualCid = computeCidV1(raw, CODEC_DAG_JSON);
        if (actualCid !== cid) {
          throw new Error(`Snapshot block CID mismatch: expected ${cid}, got ${actualCid}`);
        }
        const parsed = JSON.parse(new TextDecoder().decode(raw)) as Record<string, unknown>;
        const sig = verifyWitnessSnapshotSignature(parsed as never);
        if (sig.signed && !sig.valid) {
          throw new Error(`Invalid witness signature on imported snapshot ${cid}`);
        }
        snapEntries.push({ cid, bytes: raw, parsed });
      }

      // Write snapshots into blockstore and register them in DAG index via absorb/put
      for (const entry of snapEntries) {
        if (!this.store.hasBlock(entry.cid)) {
          this.store.putRawBlock(entry.cid, entry.bytes);
          importedSnapshots++;
        }
        this.registerSnapshotInIndex(entry.cid);
      }

      // Check completeness of imported snapshots against local store
      for (const entry of snapEntries) {
        const mintCIDs = Array.isArray(entry.parsed["mintCIDs"])
          ? (entry.parsed["mintCIDs"] as readonly unknown[])
          : [];
        for (const mCid of mintCIDs) {
          if (typeof mCid === "string" && !this.store.hasBlock(mCid)) {
            missingMintSet.add(mCid);
          }
        }
        const prevCIDs = Array.isArray(entry.parsed["prevCIDs"])
          ? (entry.parsed["prevCIDs"] as readonly unknown[])
          : [];
        for (const pCid of prevCIDs) {
          if (typeof pCid === "string" && !this.store.hasBlock(pCid)) {
            missingPrevSet.add(pCid);
          }
        }
      }

      const pinAsWitness = opts.pinAsWitness !== false;
      const canPin = opts.allowDanglingPin === true || missingMintSet.size === 0;
      if (pinAsWitness && canPin && bundle.headCid && this.store.hasBlock(bundle.headCid)) {
        const localHead = this.store.getHeadCid(opts.workspace);
        const alreadyAncestor =
          localHead !== null && this.store.collectAncestorSnapshotCids(localHead).has(bundle.headCid);
        if (!alreadyAncestor) {
          const snap = this.store.appendSnapshot({
            trigger: "witness-absorb",
            mintCIDs: [],
            extraPrevCIDs: [bundle.headCid],
            ...(opts.workspace !== undefined ? { workspace: opts.workspace } : {}),
            note: opts.note ?? `Witnessed imported bundle head ${bundle.headCid.slice(0, 18)}…`,
          });
          witnessSnapshotCid = snap.cid;
        }
      }
    });

    return {
      importedSnapshots,
      importedMints,
      importedMediaBlocks,
      headCid: bundle.headCid,
      witnessSnapshotCid,
      missingMintCids: Array.from(missingMintSet).sort(),
      missingPrevCids: Array.from(missingPrevSet).sort(),
      equivocations: this.store.detectEquivocation({ acrossWorkspaces: true }),
    };
  }

  private registerSnapshotInIndex(cid: string): void {
    this.store.registerExternalSnapshotCid(cid);
  }

  private async pullExportPages(
    fetchFn: typeof fetch,
    base: string,
    opts: {
      readonly pinnedHeadCid?: string | null;
      readonly since?: string | null;
      readonly headers?: Record<string, string>;
    } = {},
  ): Promise<{ readonly bundle: DagBundleV1; readonly pagesFetched: number }> {
    const snapshots: Record<string, string> = {};
    const mints: Record<string, string> = {};
    const media: Record<string, string> = {};
    let headCid: string | null = opts.pinnedHeadCid ?? null;
    let workspace = "default";
    let cursor: string | null = null;
    let pagesFetched = 0;

    for (let page = 0; page < 10_000; page++) {
      const url = new URL(`${base}/v1/export`);
      if (headCid) url.searchParams.set("cid", headCid);
      if (opts.since) url.searchParams.set("since", opts.since);
      if (cursor) url.searchParams.set("cursor", cursor);
      const expRes = await fetchFn(url, opts.headers ? { headers: opts.headers } : undefined);
      if (!expRes.ok) {
        throw new Error(`Peer export failed with HTTP ${expRes.status}`);
      }
      pagesFetched++;
      const body = (await expRes.json()) as DagBundleV1 | DagPageV1;
      if (body.format === "aesa-dag-bundle-v1") return { bundle: body, pagesFetched };
      if (body.format !== "aesa-dag-page-v1") {
        throw new Error("Unsupported export format");
      }
      Object.assign(snapshots, body.snapshots);
      Object.assign(mints, body.mints);
      if (body.media) Object.assign(media, body.media);
      headCid = body.headCid;
      workspace = body.workspace;
      if (!body.nextCursor) {
        return {
          bundle: {
            version: 1,
            format: "aesa-dag-bundle-v1",
            headCid,
            workspace,
            snapshots,
            mints,
            ...(Object.keys(media).length > 0 ? { media } : {}),
          },
          pagesFetched,
        };
      }
      if (body.nextCursor === cursor) throw new Error("export cursor did not advance");
      cursor = body.nextCursor;
    }
    throw new Error("export page limit exceeded");
  }

  /**
   * Find the newest snapshot CID on `peer` that we ALREADY hold locally, so `syncPullFromPeer`
   * can pass `?since=<commonAncestorCid>` and pull ONLY the delta!
   */
  private async findRemoteCommonAncestor(
    fetchFn: typeof fetch,
    base: string,
    headers?: Record<string, string>,
  ): Promise<string | null> {
    try {
      const res = await fetchFn(
        `${base}/v1/snapshots?limit=256`,
        headers ? { headers } : undefined,
      );
      if (!res.ok) return null;
      const body = (await res.json()) as {
        snapshots?: ReadonlyArray<{ readonly cid?: string }>;
      };
      if (!Array.isArray(body.snapshots)) return null;
      // Snapshots are oldest -> newest; scan backwards for the latest common ancestor we already possess
      for (let i = body.snapshots.length - 1; i >= 0; i--) {
        const cid = body.snapshots[i]?.cid;
        if (typeof cid === "string" && this.store.hasBlock(cid)) {
          return cid;
        }
      }
      return null;
    } catch {
      return null;
    }
  }

  /**
   * Pull a remote Æsahættr peer's wave spectrum & incremental DAG delta over HTTP:
   *   1. Gossip-probes `GET /v1/spectrum` first:
   *      - If peer's `headCid` is already an ancestor of our active head, short-circuits (`skipped: true`, 0 pages)!
   *   2. Negotiates the newest common snapshot CID via `GET /v1/snapshots` and passes `?since=<cid>&cid=<peerHeadCid>`
   *      so only NEW snapshots, NEW mints, and NEW media blocks cross the wire.
   *   3. Verifies every block CID + core groove + witness signature, pins peer head, and reports
   *      spectral resonance + any detected equivocation.
   */
  async syncPullFromPeer(
    peerBaseUrl: string,
    opts: {
      readonly fetchFn?: typeof fetch;
      readonly note?: string;
      readonly bearerToken?: string;
      readonly workspace?: string;
    } = {},
  ): Promise<
    ImportBundleResult & {
      readonly peerUrl: string;
      readonly peerHeadCid: string | null;
      readonly spectralResonance: number | null;
      readonly sinceCid: string | null;
      readonly skipped: boolean;
      readonly pagesFetched: number;
    }
  > {
    const fetchFn = opts.fetchFn ?? fetch;
    const base = peerBaseUrl.replace(/\/+$/, "");
    const headers = opts.bearerToken
      ? { authorization: `Bearer ${opts.bearerToken}` }
      : undefined;

    // 1. Gossip check: compare wave spectrum & peer head before pulling any blocks
    const localHeadBefore = this.store.getHeadCid(opts.workspace);
    const localSpecBefore = this.store.getSummary().latestSpectrum;
    let spectralResonance: number | null = null;
    let peerHeadCid: string | null = null;
    try {
      const specRes = await fetchFn(`${base}/v1/spectrum`, headers ? { headers } : undefined);
      if (specRes.ok) {
        const peerSpecBody = (await specRes.json()) as {
          headCid?: string | null;
          spectrum?: SpectralDigest | null;
        };
        peerHeadCid = peerSpecBody.headCid ?? null;
        if (localSpecBefore && peerSpecBody.spectrum) {
          spectralResonance = spectralSimilarity(localSpecBefore, peerSpecBody.spectrum);
        }
      }
    } catch {
      // non-fatal gossip probe
    }

    // Short-circuit if peer head is already causally witnessed in our DAG
    if (
      peerHeadCid &&
      localHeadBefore &&
      this.store.collectAncestorSnapshotCids(localHeadBefore).has(peerHeadCid)
    ) {
      return {
        importedSnapshots: 0,
        importedMints: 0,
        importedMediaBlocks: 0,
        headCid: peerHeadCid,
        witnessSnapshotCid: null,
        missingMintCids: [],
        missingPrevCids: [],
        equivocations: this.store.detectEquivocation({ acrossWorkspaces: true }),
        peerUrl: base,
        peerHeadCid,
        spectralResonance,
        sinceCid: peerHeadCid,
        skipped: true,
        pagesFetched: 0,
      };
    }

    // 2. Negotiate delta `since` anchor (if we share prior snapshots with the peer)
    const sinceCid =
      localHeadBefore !== null
        ? await this.findRemoteCommonAncestor(fetchFn, base, headers)
        : null;

    let pulled: { readonly bundle: DagBundleV1; readonly pagesFetched: number };
    let effectiveSince = sinceCid;
    try {
      pulled = await this.pullExportPages(fetchFn, base, {
        pinnedHeadCid: peerHeadCid,
        since: effectiveSince,
        ...(headers ? { headers } : {}),
      });
    } catch (err) {
      // Fallback to full pull if `since` was not an ancestor on peer's current head (e.g., peer switched branch)
      if (effectiveSince) {
        effectiveSince = null;
        pulled = await this.pullExportPages(fetchFn, base, {
          pinnedHeadCid: peerHeadCid,
          ...(headers ? { headers } : {}),
        });
      } else {
        throw err;
      }
    }

    const imported = this.importBundle(pulled.bundle, {
      pinAsWitness: true,
      ...(opts.workspace !== undefined ? { workspace: opts.workspace } : {}),
      note: opts.note ?? `Synced peer ${base} (${pulled.bundle.headCid?.slice(0, 16) ?? "empty"})`,
    });

    return {
      ...imported,
      peerUrl: base,
      peerHeadCid: pulled.bundle.headCid,
      spectralResonance,
      sinceCid: effectiveSince,
      skipped: false,
      pagesFetched: pulled.pagesFetched,
    };
  }

  /**
   * Rigorously certify a Mandelbrot landmark (hyperbolic center or Misiurewicz point)
   * using Moore/Rump directed-rounding interval Krawczyk (`numerics/krawczyk.ts`), or
   * independently verify an existing `KrawczykCertificate`.
   */
  certifyLandmark(req: {
    /** Independently verify a provided certificate instead of solving from scratch. */
    readonly certificate?: KrawczykCertificate;
    /** Certify by Lavaurs root pair `B0:B1` (center) or `text` / `bases` (landAddress). */
    readonly center?: { readonly B0: string; readonly B1: string };
    readonly text?: string;
    readonly bases?: readonly ApiBaseSpec[];
    /** Direct solver mode: specify `kind` + `period` (+ `preperiod`) + `guess: { re, im }`. */
    readonly kind?: "center" | "misiurewicz";
    readonly period?: number;
    readonly preperiod?: number;
    readonly guess?: { readonly re: number; readonly im: number };
  }): {
    readonly ok: boolean;
    readonly mode: "verify" | "solve";
    readonly certificate: KrawczykCertificate | null;
    readonly verification: ReturnType<typeof verifyKrawczykCertificate> | null;
    readonly landed?: {
      readonly c: { readonly re: number; readonly im: number };
      readonly root: { readonly re: number; readonly im: number } | null;
      readonly localScale: number;
      readonly summary: string;
    };
  } {
    if (req.certificate) {
      const verification = verifyKrawczykCertificate(req.certificate);
      return {
        ok: verification.ok,
        mode: "verify",
        certificate: req.certificate,
        verification,
      };
    }

    if (req.kind === "center" && req.period !== undefined && req.guess) {
      const solved = solveCenter(req.period, req.guess);
      const cert = solved.krawczyk ?? certifyCenterKrawczyk(solved.c, req.period);
      const verification = cert ? verifyKrawczykCertificate(cert) : null;
      return {
        ok: Boolean(cert && verification?.ok),
        mode: "solve",
        certificate: cert,
        verification,
      };
    }

    if (
      req.kind === "misiurewicz" &&
      req.preperiod !== undefined &&
      req.period !== undefined &&
      req.guess
    ) {
      const solved = solveMisiurewicz(req.preperiod, req.period, req.guess);
      const cert =
        solved.krawczyk ?? certifyMisiurewiczKrawczyk(solved.c, req.preperiod, req.period);
      const verification = cert ? verifyKrawczykCertificate(cert) : null;
      return {
        ok: Boolean(cert && verification?.ok),
        mode: "solve",
        certificate: cert,
        verification,
      };
    }

    let addr: Address;
    if (req.center) {
      const alpha = alphabetFromRootPair(req.center.B0, req.center.B1);
      const lo = toRational(wordFromBitString(0, alpha.B0.length, alpha.B0));
      const hi = toRational(wordFromBitString(0, alpha.B1.length, alpha.B1));
      addr = centerFromRootPair([lo, hi]);
    } else if (req.text !== undefined) {
      const rawBytes = new TextEncoder().encode(req.text);
      const alphabets = (req.bases ?? []).map((b) => alphabetFromRootPair(b.B0, b.B1));
      addr =
        alphabets.length > 0
          ? tunedLeafFromBytes(rawBytes, alphabets)
          : modelLeafFromBytes(rawBytes);
    } else {
      throw new Error(
        "certifyLandmark requires one of: `certificate`, `center: { B0, B1 }`, `text`, or `{ kind, period, guess }`",
      );
    }

    const landed = landAddress(addr);
    const cert = landed.krawczyk;
    const verification = cert ? verifyKrawczykCertificate(cert) : null;
    return {
      ok: Boolean(cert && verification?.ok),
      mode: "solve",
      certificate: cert,
      verification,
      landed: {
        c: landed.c,
        root: landed.root,
        localScale: landed.localScale,
        summary: landed.summary,
      },
    };
  }

  /** Query the disposable cross-profile / groove / Prüfer sidecar index. */
  indexLookup(params: IndexLookupParams = {}) {
    return this.indexer.lookup(this.store, params);
  }

  /** Wipe and rebuild the disposable cross-profile sidecar index from the authoritative DAG. */
  indexRebuild() {
    return this.indexer.rebuildFromStore(this.store);
  }

  /** Export the workspace (or delta since `sinceHeadCid`) as a standard IPLD CAR v1 byte archive. */
  exportCar(
    opts: {
      readonly roots?: readonly string[];
      readonly sinceHeadCid?: string | null;
      readonly includeMedia?: boolean;
    } = {},
  ) {
    return exportCarV1(this.store, opts);
  }

  /** Import and verify a standard IPLD CAR v1 archive into the local DAG + update sidecar index. */
  importCar(
    carBytes: Uint8Array,
    opts: {
      readonly pinCausal?: boolean;
      readonly note?: string;
      readonly workspace?: string;
    } = {},
  ): ImportCarV1Result {
    const res = importCarV1(this.store, carBytes, opts);
    this.indexer.syncFromStore(this.store);
    return res;
  }

  /** Build and cryptographically sign a compact zero-plaintext `SpectralBeacon` for this node. */
  createBeacon(
    opts: {
      readonly workspace?: string;
      readonly endpoints?: readonly string[];
      readonly pruferHints?: readonly PruferHint[];
      readonly ttlSec?: number;
    } = {},
  ): SpectralBeacon {
    const ws = opts.workspace ?? this.store.getActiveWorkspace();
    const headCid = this.store.getHeadCid(ws);
    if (!headCid) {
      throw new Error(`Workspace "${ws}" has no head snapshot yet; mint at least once before creating a beacon.`);
    }
    const snap = this.store.getSnapshot(headCid);
    if (!snap) throw new Error(`Missing head snapshot ${headCid}`);
    return createSignedSpectralBeacon({
      authorKeyPair: this.store.getAuthor(),
      headCid,
      workspace: ws,
      spectrum: snap.snapshot.spectrum,
      ...(opts.endpoints !== undefined ? { endpoints: opts.endpoints } : {}),
      ...(opts.pruferHints !== undefined ? { pruferHints: opts.pruferHints } : {}),
      ...(opts.ttlSec !== undefined ? { ttlSec: opts.ttlSec } : {}),
    });
  }

  /** Ingest a signed `SpectralBeacon` into this node's local zero-trust `SpectralBroker`. */
  brokerAnnounce(beacon: SpectralBeacon) {
    return this.broker.announce(beacon);
  }

  /** List active peers and any beacon-level divergence alerts on this node's `SpectralBroker`. */
  brokerPeers() {
    return {
      peers: this.broker.listPeers(),
      divergenceAlerts: this.broker.listDivergenceAlerts(),
    };
  }

  /** Rank active broker peers by compact DFT wave similarity (+ optional Prüfer CRT filter). */
  brokerMatch(params: {
    readonly spectrum?: SpectralDigest;
    readonly topK?: number;
    readonly minSimilarity?: number;
    readonly excludeAuthorKeyId?: string;
    readonly workspace?: string;
    readonly modulus?: string | number | bigint;
    readonly residue?: string | number | bigint;
    readonly requirePruferCompatible?: boolean;
  } = {}) {
    const querySpectrum = params.spectrum ?? this.spectrum().spectrum;
    if (!querySpectrum) {
      return { matches: [] as ReturnType<SpectralBroker["match"]>, querySpectrum: null };
    }
    const matches = this.broker.match(querySpectrum, {
      ...(params.topK !== undefined ? { topK: params.topK } : {}),
      ...(params.minSimilarity !== undefined ? { minSimilarity: params.minSimilarity } : {}),
      ...(params.excludeAuthorKeyId !== undefined
        ? { excludeAuthorKeyId: params.excludeAuthorKeyId }
        : {}),
      ...(params.workspace !== undefined ? { workspace: params.workspace } : {}),
      ...(params.modulus !== undefined ? { modulus: params.modulus } : {}),
      ...(params.residue !== undefined ? { residue: params.residue } : {}),
      ...(params.requirePruferCompatible !== undefined
        ? { requirePruferCompatible: params.requirePruferCompatible }
        : {}),
    });
    return { matches, querySpectrum };
  }

  /** Push this node's signed `SpectralBeacon` to a remote broker URL (`POST /v1/broker/announce`). */
  async announceToBroker(
    brokerUrl: string,
    opts: {
      readonly endpoints?: readonly string[];
      readonly pruferHints?: readonly PruferHint[];
      readonly ttlSec?: number;
      readonly workspace?: string;
      readonly bearerToken?: string;
      readonly fetchImpl?: typeof fetch;
    } = {},
  ): Promise<{
    readonly brokerUrl: string;
    readonly beacon: SpectralBeacon;
    readonly response: Record<string, unknown>;
  }> {
    const fetchFn = opts.fetchImpl ?? fetch;
    const base = brokerUrl.replace(/\/+$/, "");
    const beacon = this.createBeacon({
      ...(opts.workspace !== undefined ? { workspace: opts.workspace } : {}),
      ...(opts.endpoints !== undefined ? { endpoints: opts.endpoints } : {}),
      ...(opts.pruferHints !== undefined ? { pruferHints: opts.pruferHints } : {}),
      ...(opts.ttlSec !== undefined ? { ttlSec: opts.ttlSec } : {}),
    });
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (opts.bearerToken) headers["authorization"] = `Bearer ${opts.bearerToken}`;

    const res = await fetchFn(`${base}/v1/broker/announce`, {
      method: "POST",
      headers,
      body: JSON.stringify(beacon),
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => "");
      throw new Error(`Broker announce failed (${res.status}): ${txt}`);
    }
    const response = (await res.json()) as Record<string, unknown>;
    return { brokerUrl: base, beacon, response };
  }

  /**
   * Query a remote broker (`POST /v1/broker/match`) for peers resonating with this node's
   * wave header, verify each returned beacon locally, and optionally auto-sync over HTTP.
   */
  async discoverFromBroker(
    brokerUrl: string,
    opts: {
      readonly topK?: number;
      readonly minSimilarity?: number;
      readonly modulus?: string | number | bigint;
      readonly residue?: string | number | bigint;
      readonly requirePruferCompatible?: boolean;
      readonly autoSync?: boolean;
      readonly bearerToken?: string;
      readonly peerBearerToken?: string;
      readonly fetchImpl?: typeof fetch;
    } = {},
  ): Promise<{
    readonly brokerUrl: string;
    readonly matches: ReturnType<SpectralBroker["match"]>;
    readonly synced: Array<{
      readonly endpoint: string;
      readonly authorKeyId: string;
      readonly similarity: number;
      readonly ok: boolean;
      readonly skipped?: boolean;
      readonly importedMints?: number;
      readonly equivocations?: number;
      readonly error?: string;
    }>;
  }> {
    const fetchFn = opts.fetchImpl ?? fetch;
    const base = brokerUrl.replace(/\/+$/, "");
    const mySpectrum = this.spectrum().spectrum;
    if (!mySpectrum) {
      return { brokerUrl: base, matches: [], synced: [] };
    }
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (opts.bearerToken) headers["authorization"] = `Bearer ${opts.bearerToken}`;

    const res = await fetchFn(`${base}/v1/broker/match`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        spectrum: mySpectrum,
        topK: opts.topK ?? 5,
        minSimilarity: opts.minSimilarity ?? 0,
        excludeAuthorKeyId: this.store.getAuthor().keyId,
        ...(opts.modulus !== undefined ? { modulus: String(opts.modulus) } : {}),
        ...(opts.residue !== undefined ? { residue: String(opts.residue) } : {}),
        ...(opts.requirePruferCompatible !== undefined
          ? { requirePruferCompatible: opts.requirePruferCompatible }
          : {}),
      }),
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => "");
      throw new Error(`Broker match failed (${res.status}): ${txt}`);
    }
    const data = (await res.json()) as { matches: ReturnType<SpectralBroker["match"]> };
    const matches = data.matches ?? [];
    const synced: Array<{
      readonly endpoint: string;
      readonly authorKeyId: string;
      readonly similarity: number;
      readonly ok: boolean;
      readonly skipped?: boolean;
      readonly importedMints?: number;
      readonly equivocations?: number;
      readonly error?: string;
    }> = [];

    if (opts.autoSync) {
      for (const m of matches) {
        const httpEndpoint = m.beacon.endpoints.find(
          (ep) => ep.startsWith("http://") || ep.startsWith("https://"),
        );
        if (!httpEndpoint) continue;
        try {
          const pull = await this.syncPullFromPeer(httpEndpoint, {
            ...(opts.peerBearerToken ? { bearerToken: opts.peerBearerToken } : {}),
            ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
          });
          synced.push({
            endpoint: httpEndpoint,
            authorKeyId: m.beacon.authorKeyId,
            similarity: m.similarity,
            ok: true,
            skipped: pull.skipped,
            importedMints: pull.importedMints,
            equivocations: pull.equivocations.length,
          });
        } catch (err) {
          synced.push({
            endpoint: httpEndpoint,
            authorKeyId: m.beacon.authorKeyId,
            similarity: m.similarity,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }

    return { brokerUrl: base, matches, synced };
  }

  /** Dispatch a standard JSON-RPC 2.0 request object. */
  async handleJsonRpc(req: {
    readonly jsonrpc?: string;
    readonly id?: string | number | null;
    readonly method?: string;
    readonly params?: Record<string, unknown>;
  }): Promise<Record<string, unknown>> {
    const id = req.id ?? null;
    if (req.jsonrpc !== "2.0" || typeof req.method !== "string") {
      return { jsonrpc: "2.0", id, error: { code: -32600, message: "Invalid JSON-RPC 2.0 request" } };
    }
    const p = req.params ?? {};
    try {
      let result: unknown;
      switch (req.method) {
        case "aesa.health":
        case "aesa.summary":
          result = this.health();
          break;
        case "aesa.mint":
          result = this.mint(p as Parameters<AesaNodeApi["mint"]>[0]);
          break;
        case "aesa.mintCut":
          result = this.mintCut(p as Parameters<AesaNodeApi["mintCut"]>[0]);
          break;
        case "aesa.cutProfiles":
          result = { profiles: this.cutProfiles() };
          break;
        case "aesa.verify":
          result = this.verify(p as Parameters<AesaNodeApi["verify"]>[0]);
          break;
        case "aesa.certify":
          result = this.certifyLandmark(p as Parameters<AesaNodeApi["certifyLandmark"]>[0]);
          break;
        case "aesa.indexLookup":
          result = this.indexLookup(p as IndexLookupParams);
          break;
        case "aesa.indexRebuild":
          result = this.indexRebuild();
          break;
        case "aesa.brokerAnnounce":
          result = this.brokerAnnounce(p as unknown as SpectralBeacon);
          break;
        case "aesa.brokerPeers":
          result = this.brokerPeers();
          break;
        case "aesa.brokerMatch":
          result = this.brokerMatch(p as Parameters<AesaNodeApi["brokerMatch"]>[0]);
          break;
        case "aesa.query":
          result = this.query(p as Parameters<AesaNodeApi["query"]>[0]);
          break;
        case "aesa.spectrum":
          result = this.spectrum(p["compareWith"] as SpectralDigest | undefined);
          break;
        case "aesa.export":
          result = this.exportPage({
            ...(typeof p["cid"] === "string" ? { cid: p["cid"] } : {}),
            ...(typeof p["since"] === "string" ? { since: p["since"] } : {}),
            ...(typeof p["cursor"] === "string" ? { cursor: p["cursor"] } : {}),
            ...(p["limit"] !== undefined ? { limit: Number(p["limit"]) } : {}),
            ...(p["maxBytes"] !== undefined ? { maxBytes: Number(p["maxBytes"]) } : {}),
          });
          break;
        case "aesa.exportRelative": {
          const stream = this.exportRelativeStream({
            ...(typeof p["workspace"] === "string" ? { workspace: p["workspace"] } : {}),
            ...(typeof p["cid"] === "string" ? { cid: p["cid"] } : {}),
            ...(Array.isArray(p["bases"]) ? { bases: p["bases"] as ApiBaseSpec[] } : {}),
            ...(typeof p["includeSubtree"] === "boolean" ? { includeSubtree: p["includeSubtree"] } : {}),
            ...(p["modulus"] !== undefined ? { modulus: p["modulus"] as string | number } : {}),
            ...(p["residue"] !== undefined ? { residue: p["residue"] as string | number } : {}),
            ...(typeof p["cursor"] === "string" ? { cursor: p["cursor"] } : {}),
            ...(p["limit"] !== undefined ? { limit: Number(p["limit"]) } : {}),
            ...(p["maxBytes"] !== undefined ? { maxBytes: Number(p["maxBytes"]) } : {}),
          });
          result = {
            format: "0x84",
            contentType: RELATIVE_STREAM_CONTENT_TYPE,
            headCid: stream.headCid,
            workspace: stream.workspace,
            anchorBases: stream.anchorBases,
            count: stream.count,
            totalInFrame: stream.totalInFrame,
            nextCursor: stream.nextCursor,
            streamBase64: Buffer.from(stream.bytes).toString("base64"),
            byteLength: stream.bytes.length,
          };
          break;
        }
        case "aesa.frame":
          result = this.frame({
            ...(typeof p["workspace"] === "string" ? { workspace: p["workspace"] } : {}),
            ...(Array.isArray(p["bases"]) ? { bases: p["bases"] as ApiBaseSpec[] } : {}),
            ...(p["maxPortals"] !== undefined ? { maxPortals: Number(p["maxPortals"]) } : {}),
            ...(p["modulus"] !== undefined ? { modulus: p["modulus"] as string | number } : {}),
            ...(p["residue"] !== undefined ? { residue: p["residue"] as string | number } : {}),
          });
          break;
        case "aesa.snapshots":
          result = this.snapshots({
            ...(typeof p["workspace"] === "string" ? { workspace: p["workspace"] } : {}),
            ...(typeof p["cursor"] === "string" ? { cursor: p["cursor"] } : {}),
            ...(p["limit"] !== undefined ? { limit: Number(p["limit"]) } : {}),
            ...(p["maxBytes"] !== undefined ? { maxBytes: Number(p["maxBytes"]) } : {}),
          });
          break;
        case "aesa.import":
          result = this.importBundle(p["bundle"] as DagBundleV1, {
            ...(typeof p["pinAsWitness"] === "boolean" ? { pinAsWitness: p["pinAsWitness"] } : {}),
            ...(typeof p["note"] === "string" ? { note: p["note"] } : {}),
          });
          break;
        case "aesa.media": {
          const manifestCid = String(p["cid"] ?? p["manifestCid"] ?? "").trim();
          if (!manifestCid) throw new Error("cid is required");
          const media = this.getMedia(manifestCid);
          if (!media) throw new Error(`Media not found: ${manifestCid}`);
          result = {
            manifestCid,
            manifest: media.manifest,
            bytesBase64: Buffer.from(media.bytes).toString("base64"),
          };
          break;
        }
        case "aesa.syncPull":
          result = await this.syncPullFromPeer(String(p["peerUrl"] ?? ""), {
            ...(typeof p["note"] === "string" ? { note: p["note"] } : {}),
            ...(typeof p["bearerToken"] === "string" ? { bearerToken: p["bearerToken"] } : {}),
            ...(typeof p["workspace"] === "string" ? { workspace: p["workspace"] } : {}),
          });
          break;
        case "aesa.equivocations":
          result = { equivocations: this.store.detectEquivocation({ acrossWorkspaces: true }) };
          break;
        default:
          return {
            jsonrpc: "2.0",
            id,
            error: { code: -32601, message: `Method not found: ${req.method}` },
          };
      }
      return { jsonrpc: "2.0", id, result };
    } catch (err) {
      return {
        jsonrpc: "2.0",
        id,
        error: {
          code: -32000,
          message: err instanceof Error ? err.message : String(err),
        },
      };
    }
  }
}

const COMPRESS_MIN_BYTES = 256;

function negotiateEncoding(req?: IncomingMessage): "br" | "gzip" | null {
  const raw = req?.headers["accept-encoding"];
  if (!raw) return null;
  const header = (Array.isArray(raw) ? raw.join(",") : raw).toLowerCase();
  // Parse q-values; skip encodings explicitly rejected with q=0
  const quality = (enc: string): number => {
    const m = header.match(new RegExp(`(?:^|[,\\s])${enc}(?:\\s*;\\s*q=([0-9.]+))?(?:[,\\s]|$)`));
    if (!m) return -1;
    return m[1] !== undefined ? Number(m[1]) : 1;
  };
  const qBr = quality("br");
  const qGz = quality("gzip");
  if (qBr > 0 && qBr >= qGz) return "br";
  if (qGz > 0) return "gzip";
  return null;
}

export function sendCompressedJson(
  req: IncomingMessage | undefined,
  res: ServerResponse,
  status: number,
  payload: unknown,
  extraHeaders: Record<string, string> = {},
): void {
  const raw = Buffer.from(JSON.stringify(payload), "utf8");
  const headers: Record<string, string> = {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    vary: "Accept-Encoding",
    ...extraHeaders,
  };
  const enc = raw.length >= COMPRESS_MIN_BYTES ? negotiateEncoding(req) : null;
  if (enc === "br") {
    const body = brotliCompressSync(raw, {
      params: {
        [zlibConstants.BROTLI_PARAM_MODE]: zlibConstants.BROTLI_MODE_TEXT,
        [zlibConstants.BROTLI_PARAM_QUALITY]: 4,
      },
    });
    if (body.length < raw.length) {
      headers["content-encoding"] = "br";
      headers["content-length"] = String(body.length);
      res.writeHead(status, headers);
      res.end(body);
      return;
    }
  } else if (enc === "gzip") {
    const body = gzipSync(raw, { level: 6 });
    if (body.length < raw.length) {
      headers["content-encoding"] = "gzip";
      headers["content-length"] = String(body.length);
      res.writeHead(status, headers);
      res.end(body);
      return;
    }
  }
  headers["content-length"] = String(raw.length);
  res.writeHead(status, headers);
  res.end(raw);
}

async function readRawBody(req: IncomingMessage, maxBytes = 32 * 1024 * 1024): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) throw new Error("request body too large");
    chunks.push(buf);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const raw = await readRawBody(req, 8 * 1024 * 1024);
  const txt = new TextDecoder().decode(raw);
  return txt.trim() ? (JSON.parse(txt) as Record<string, unknown>) : {};
}

/** Create a standalone headless Æsahættr REST v1 + JSON-RPC 2.0 HTTP server. */
export function createAesaApiServer(
  api: AesaNodeApi,
  opts: AesaApiServerOptions = {},
): Server {
  const corsHeaders: Record<string, string> = opts.corsOrigin
    ? {
        "access-control-allow-origin": opts.corsOrigin,
        "access-control-allow-methods": "GET, POST, OPTIONS",
        "access-control-allow-headers": "content-type, authorization, accept",
      }
    : {};

  return createServer(async (req, res) => {
    const sendJson = (
      r: ServerResponse,
      status: number,
      payload: unknown,
      extraHeaders: Record<string, string> = {},
    ): void => sendCompressedJson(req, r, status, payload, extraHeaders);
    try {
      if (req.method === "OPTIONS" && opts.corsOrigin) {
        res.writeHead(204, corsHeaders);
        res.end();
        return;
      }

      const url = new URL(req.url ?? "/", "http://127.0.0.1");

      if (req.method === "GET" && url.pathname === "/v1/health") {
        sendJson(res, 200, api.health(), corsHeaders);
        return;
      }

      if (opts.bearerToken) {
        const auth = String(req.headers.authorization ?? "");
        if (auth !== `Bearer ${opts.bearerToken}`) {
          sendJson(
            res,
            401,
            { error: "Unauthorized (missing or invalid Bearer token)" },
            { "www-authenticate": 'Bearer realm="aesa-v1"', ...corsHeaders },
          );
          return;
        }
      }

      if (req.method === "POST" && url.pathname === "/v1/mint") {
        const body = await readBody(req);
        sendJson(res, 200, api.mint(body as Parameters<AesaNodeApi["mint"]>[0]), corsHeaders);
        return;
      }
      if (req.method === "POST" && url.pathname === "/v1/mint/cut") {
        const body = await readBody(req);
        sendJson(res, 200, api.mintCut(body as Parameters<AesaNodeApi["mintCut"]>[0]), corsHeaders);
        return;
      }
      if (req.method === "GET" && url.pathname === "/v1/cut-profiles") {
        sendJson(res, 200, { profiles: api.cutProfiles() }, corsHeaders);
        return;
      }
      if (req.method === "GET" && url.pathname.startsWith("/v1/media/")) {
        const rest = url.pathname.slice("/v1/media/".length);
        if (rest.endsWith("/manifest")) {
          const cid = decodeURIComponent(rest.slice(0, -"/manifest".length));
          const manifest = api.getMediaManifest(cid);
          if (!manifest) {
            sendJson(res, 404, { error: "media manifest not found" }, corsHeaders);
            return;
          }
          sendJson(res, 200, { manifestCid: cid, manifest }, corsHeaders);
          return;
        }
        const cid = decodeURIComponent(rest);
        const media = api.getMedia(cid);
        if (!media) {
          sendJson(res, 404, { error: "media not found" }, corsHeaders);
          return;
        }
        res.writeHead(200, {
          "content-type": media.manifest.mimeType || "application/octet-stream",
          "content-length": String(media.bytes.length),
          "cache-control": "public, max-age=31536000, immutable",
          "x-aesa-media-cid": cid,
          "x-aesa-media-sha256": media.manifest.sha256Hex,
          ...corsHeaders,
        });
        res.end(Buffer.from(media.bytes));
        return;
      }
      if (req.method === "POST" && url.pathname === "/v1/verify") {
        const body = await readBody(req);
        sendJson(res, 200, api.verify(body as Parameters<AesaNodeApi["verify"]>[0]), corsHeaders);
        return;
      }
      if (req.method === "POST" && url.pathname === "/v1/certify") {
        const body = await readBody(req);
        sendJson(
          res,
          200,
          api.certifyLandmark(body as Parameters<AesaNodeApi["certifyLandmark"]>[0]),
          corsHeaders,
        );
        return;
      }
      if (req.method === "GET" && url.pathname === "/v1/index/lookup") {
        const sourceSha256 = url.searchParams.get("sourceSha256") ?? undefined;
        const profile = url.searchParams.get("profile") ?? undefined;
        const grooveL = parseOptionalNonNegInt(url.searchParams.get("grooveL"), "grooveL");
        const grooveCell = parseOptionalNonNegInt(url.searchParams.get("grooveCell"), "grooveCell");
        const qMod = url.searchParams.get("modulus") ?? undefined;
        const qRes = url.searchParams.get("residue") ?? undefined;
        const qLimit = parseOptionalNonNegInt(url.searchParams.get("limit"), "limit");
        sendJson(
          res,
          200,
          api.indexLookup({
            ...(sourceSha256 ? { sourceSha256 } : {}),
            ...(profile ? { profile } : {}),
            ...(grooveL !== undefined ? { grooveL } : {}),
            ...(grooveCell !== undefined ? { grooveCell } : {}),
            ...(qMod ? { modulus: qMod } : {}),
            ...(qRes ? { residue: qRes } : {}),
            ...(qLimit !== undefined ? { limit: qLimit } : {}),
          }),
          corsHeaders,
        );
        return;
      }
      if (req.method === "POST" && url.pathname === "/v1/index/rebuild") {
        sendJson(res, 200, api.indexRebuild(), corsHeaders);
        return;
      }
      if (req.method === "POST" && url.pathname === "/v1/broker/announce") {
        const body = await readBody(req);
        const out = api.brokerAnnounce(body as unknown as SpectralBeacon);
        sendJson(res, out.accepted ? 200 : 400, out, corsHeaders);
        return;
      }
      if (req.method === "GET" && url.pathname === "/v1/broker/peers") {
        sendJson(res, 200, api.brokerPeers(), corsHeaders);
        return;
      }
      if (req.method === "POST" && url.pathname === "/v1/broker/match") {
        const body = await readBody(req);
        sendJson(
          res,
          200,
          api.brokerMatch(body as Parameters<AesaNodeApi["brokerMatch"]>[0]),
          corsHeaders,
        );
        return;
      }
      if (req.method === "GET" && url.pathname === "/v1/query") {
        const qMod = url.searchParams.get("modulus") ?? undefined;
        const qRes = url.searchParams.get("residue") ?? undefined;
        const qDepth = parseOptionalNonNegInt(url.searchParams.get("depth"), "depth");
        const qMaxDepth = parseOptionalNonNegInt(url.searchParams.get("maxDepth"), "maxDepth");
        const qLimit = parseOptionalNonNegInt(url.searchParams.get("limit"), "limit");
        const qMaxBytes = parseOptionalNonNegInt(url.searchParams.get("maxBytes"), "maxBytes");
        const qKind = url.searchParams.get("kind") as Address["kind"] | null;
        const qText = url.searchParams.get("text") ?? undefined;
        const qWs = url.searchParams.get("workspace") ?? undefined;
        const qIncludeWire =
          url.searchParams.get("includeWire") === "1" ||
          url.searchParams.get("includeWire") === "true";
        sendJson(
          res,
          200,
          api.query({
            ...(qWs ? { workspace: qWs } : {}),
            ...(qMod ? { modulus: qMod } : {}),
            ...(qRes ? { residue: qRes } : {}),
            ...(qDepth !== undefined ? { depth: qDepth } : {}),
            ...(qMaxDepth !== undefined ? { maxDepth: qMaxDepth } : {}),
            ...(qKind ? { kind: qKind } : {}),
            ...(qText ? { textContains: qText } : {}),
            ...(qIncludeWire ? { includeWire: true } : {}),
            ...(url.searchParams.get("cursor")
              ? { cursor: url.searchParams.get("cursor")! }
              : {}),
            ...(qLimit !== undefined ? { limit: qLimit } : {}),
            ...(qMaxBytes !== undefined ? { maxBytes: qMaxBytes } : {}),
          }),
          corsHeaders,
        );
        return;
      }
      if (req.method === "GET" && url.pathname === "/v1/spectrum") {
        const peer = url.searchParams.get("peer");
        const compareWith = peer ? (JSON.parse(peer) as SpectralDigest) : undefined;
        sendJson(res, 200, api.spectrum(compareWith), corsHeaders);
        return;
      }
      if (req.method === "GET" && url.pathname === "/v1/snapshots") {
        const ws = url.searchParams.get("workspace") ?? undefined;
        const qLimit = parseOptionalNonNegInt(url.searchParams.get("limit"), "limit");
        const qMaxBytes = parseOptionalNonNegInt(url.searchParams.get("maxBytes"), "maxBytes");
        sendJson(
          res,
          200,
          api.snapshots({
            ...(ws ? { workspace: ws } : {}),
            ...(url.searchParams.get("cursor")
              ? { cursor: url.searchParams.get("cursor")! }
              : {}),
            ...(qLimit !== undefined ? { limit: qLimit } : {}),
            ...(qMaxBytes !== undefined ? { maxBytes: qMaxBytes } : {}),
          }),
          corsHeaders,
        );
        return;
      }
      if (req.method === "GET" && url.pathname === "/v1/frame") {
        const basesRaw = url.searchParams.get("bases");
        const bases = basesRaw ? (JSON.parse(basesRaw) as ApiBaseSpec[]) : undefined;
        const qMod = url.searchParams.get("modulus");
        const qRes = url.searchParams.get("residue");
        const qMaxPortals = parseOptionalNonNegInt(url.searchParams.get("maxPortals"), "maxPortals");
        sendJson(
          res,
          200,
          api.frame({
            ...(url.searchParams.get("workspace")
              ? { workspace: url.searchParams.get("workspace")! }
              : {}),
            ...(bases !== undefined ? { bases } : {}),
            ...(qMaxPortals !== undefined ? { maxPortals: qMaxPortals } : {}),
            ...(qMod !== null ? { modulus: qMod } : {}),
            ...(qRes !== null ? { residue: qRes } : {}),
          }),
          corsHeaders,
        );
        return;
      }
      if (req.method === "GET" && url.pathname === "/v1/equivocations") {
        sendJson(
          res,
          200,
          { equivocations: api.store.detectEquivocation({ acrossWorkspaces: true }) },
          corsHeaders,
        );
        return;
      }
      if (req.method === "GET" && url.pathname === "/v1/export") {
        const format = (url.searchParams.get("format") ?? "").toLowerCase();
        const accept = String(req.headers.accept ?? "").toLowerCase();
        const wantCar =
          format === "car" ||
          format === "carv1" ||
          (format === "" && accept.includes(CAR_V1_CONTENT_TYPE));
        const wantRelative =
          format === "0x84" ||
          format === "relative" ||
          (format === "" && accept.includes(RELATIVE_STREAM_CONTENT_TYPE));

        const cid = url.searchParams.get("cid") ?? undefined;
        const since = url.searchParams.get("since") ?? undefined;
        const includeMedia = url.searchParams.get("media") !== "0" && url.searchParams.get("media") !== "false";

        if (wantCar) {
          const exported = api.exportCar({
            ...(cid ? { roots: [cid] } : {}),
            ...(since ? { sinceHeadCid: since } : {}),
            includeMedia,
          });
          const headers: Record<string, string> = {
            "content-type": CAR_V1_CONTENT_TYPE,
            "cache-control": "no-store",
            "x-aesa-format": "car-v1",
            "x-aesa-car-blocks": String(exported.blockCount),
            ...corsHeaders,
          };
          if (exported.roots[0]) headers["x-aesa-head-cid"] = exported.roots[0];
          res.writeHead(200, headers);
          res.end(Buffer.from(exported.carBytes));
          return;
        }

        const cursor = url.searchParams.get("cursor") ?? undefined;
        const qLimit = parseOptionalNonNegInt(url.searchParams.get("limit"), "limit");
        const qMaxBytes = parseOptionalNonNegInt(url.searchParams.get("maxBytes"), "maxBytes");

        if (wantRelative) {
          const basesRaw = url.searchParams.get("bases");
          const bases = basesRaw ? (JSON.parse(basesRaw) as ApiBaseSpec[]) : undefined;
          const qMod = url.searchParams.get("modulus");
          const qRes = url.searchParams.get("residue");
          const qWs = url.searchParams.get("workspace") ?? undefined;
          const includeSubtree = url.searchParams.get("subtree") === "1" || url.searchParams.get("subtree") === "true";
          const stream = api.exportRelativeStream({
            ...(qWs ? { workspace: qWs } : {}),
            ...(cid ? { cid } : {}),
            ...(bases !== undefined ? { bases } : {}),
            includeSubtree,
            ...(qMod !== null ? { modulus: qMod } : {}),
            ...(qRes !== null ? { residue: qRes } : {}),
            ...(cursor ? { cursor } : {}),
            ...(qLimit !== undefined ? { limit: qLimit } : {}),
            ...(qMaxBytes !== undefined ? { maxBytes: qMaxBytes } : {}),
          });
          const headers: Record<string, string> = {
            "content-type": RELATIVE_STREAM_CONTENT_TYPE,
            "cache-control": "no-store",
            "x-aesa-format": "0x84",
            "x-aesa-frame-count": String(stream.count),
            "x-aesa-frame-total": String(stream.totalInFrame),
            ...corsHeaders,
          };
          if (stream.headCid) headers["x-aesa-head-cid"] = stream.headCid;
          if (stream.nextCursor) headers["x-aesa-next-cursor"] = stream.nextCursor;
          res.writeHead(200, headers);
          res.end(Buffer.from(stream.bytes));
          return;
        }

        sendJson(
          res,
          200,
          api.exportPage({
            ...(cid ? { cid } : {}),
            ...(since ? { since } : {}),
            ...(cursor ? { cursor } : {}),
            ...(qLimit !== undefined ? { limit: qLimit } : {}),
            ...(qMaxBytes !== undefined ? { maxBytes: qMaxBytes } : {}),
            includeMedia,
          }),
          corsHeaders,
        );
        return;
      }
      if (req.method === "POST" && url.pathname === "/v1/import") {
        const contentType = String(req.headers["content-type"] ?? "").toLowerCase();
        if (contentType.includes(CAR_V1_CONTENT_TYPE) || url.searchParams.get("format") === "car") {
          const carBytes = await readRawBody(req, 32 * 1024 * 1024);
          const pinCausal = url.searchParams.get("pin") !== "0" && url.searchParams.get("pin") !== "false";
          const note = url.searchParams.get("note") ?? undefined;
          sendJson(
            res,
            200,
            api.importCar(carBytes, { pinCausal, ...(note ? { note } : {}) }),
            corsHeaders,
          );
          return;
        }
        const body = await readBody(req);
        const bundle = (body["bundle"] ?? body) as DagBundleV1;
        sendJson(
          res,
          200,
          api.importBundle(bundle, {
            ...(typeof body["pinAsWitness"] === "boolean"
              ? { pinAsWitness: body["pinAsWitness"] }
              : {}),
            ...(typeof body["note"] === "string" ? { note: body["note"] } : {}),
          }),
          corsHeaders,
        );
        return;
      }
      if (req.method === "POST" && url.pathname === "/v1/sync/pull") {
        const body = await readBody(req);
        const peerUrl = String(body["peerUrl"] ?? "").trim();
        if (!peerUrl) throw new Error("peerUrl is required");
        sendJson(
          res,
          200,
          await api.syncPullFromPeer(peerUrl, {
            ...(typeof body["note"] === "string" ? { note: body["note"] } : {}),
            ...(typeof body["bearerToken"] === "string" ? { bearerToken: body["bearerToken"] } : {}),
          }),
          corsHeaders,
        );
        return;
      }
      if (req.method === "GET" && url.pathname === "/v1/p2p/status") {
        sendJson(
          res,
          200,
          opts.getP2pStatus ? opts.getP2pStatus() : { running: false, peerId: null, multiaddrs: [], connectedPeers: [] },
          corsHeaders,
        );
        return;
      }
      if (req.method === "POST" && url.pathname === "/v1/rpc") {
        const body = await readBody(req);
        sendJson(res, 200, await api.handleJsonRpc(body), corsHeaders);
        return;
      }

      sendJson(res, 404, { error: "not found" }, corsHeaders);
    } catch (err) {
      sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) }, corsHeaders);
    }
  });
}
