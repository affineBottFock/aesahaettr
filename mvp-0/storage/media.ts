/**
 * Layer-1 Content-Addressed Multimedia Payload Indirection (`storage/media.ts`).
 *
 * Content-addressed media indirection (`docs/03-layer1-witness-and-sync.md`) while keeping
 * `core/` 100% frozen, identity-free, and tiny:
 *   - Small UTF-8 payloads remain direct `.w1` leaves (`modelLeafFromBytes(utf8)`).
 *   - Binary files, images, audio, and fetched URL snapshots are split into immutable
 *     content-addressed raw chunks (`CODEC_RAW`, default 256 KiB) with a canonical
 *     `dag-json` `MediaManifest` root block (`CODEC_DAG_JSON`, CIDv1).
 *   - The `.w1` leaf minted in `core/` is a compact **36-byte deterministic pointer**:
 *       `[0x41, 0x45, 0x53, 0x41]` ("AESA") + 32-byte SHA-256 digest of the manifest block!
 *     So ANY observer with the `.w1` mint bytes alone can reconstruct the exact IPLD CIDv1
 *     of the `MediaManifest` (`baguqee...`) with zero out-of-band metadata, fetch/verify
 *     all chunks, and preview the image / audio / URL snapshot!
 */

import { createHash } from "node:crypto";
import {
  CODEC_DAG_JSON,
  CODEC_RAW,
  computeCidV1,
  encodeDagJsonBlock,
  isValidCidV1,
} from "./cid.ts";
import {
  DEFAULT_CHUNK_SIZE,
  MAX_MEDIA_BYTES,
  MEDIA_LEAF_BYTE_LENGTH,
  MEDIA_LEAF_MAGIC,
  type MediaKind,
  type MediaManifest,
  type MediaUrlSnapshotMeta,
  classifyMediaKind,
  dagJsonCidFromSha256,
  decodeMediaLeafPointer,
  fetchSkyDocument,
} from "./media-pointer.ts";
import type { WitnessDagStore } from "./dag.ts";

export {
  DEFAULT_CHUNK_SIZE,
  MAX_MEDIA_BYTES,
  MEDIA_LEAF_BYTE_LENGTH,
  MEDIA_LEAF_MAGIC,
  type MediaKind,
  type MediaManifest,
  type MediaUrlSnapshotMeta,
  classifyMediaKind,
  dagJsonCidFromSha256,
  decodeMediaLeafPointer,
};

export type StoredMediaRecord = {
  /** IPLD CIDv1 (`CODEC_DAG_JSON`) of the `MediaManifest` block. */
  readonly manifestCid: string;
  /** Exact 36-byte pointer payload (`"AESA" || sha256(manifestBytes)`) to mint as `.w1` leaf. */
  readonly leafBytes: Uint8Array;
  readonly manifest: MediaManifest;
};

/** Build the 36-byte `.w1` leaf pointer for a canonical `MediaManifest` block's raw UTF-8 bytes. */
export function encodeMediaLeafPointer(manifestBytes: Uint8Array): Uint8Array {
  const digest = createHash("sha256").update(manifestBytes).digest();
  const out = new Uint8Array(MEDIA_LEAF_BYTE_LENGTH);
  out.set(MEDIA_LEAF_MAGIC, 0);
  out.set(digest, 4);
  return out;
}

/**
 * Chunk arbitrary media bytes into immutable `CODEC_RAW` blocks in `store`, write the
 * canonical `dag-json` `MediaManifest` block, and return its `manifestCid` + 36-byte
 * `.w1` leaf pointer ready for minting in `core/`.
 */
export function storeMediaPayload(
  store: WitnessDagStore,
  params: {
    readonly bytes: Uint8Array;
    readonly mimeType: string;
    readonly filename: string;
    readonly chunkSize?: number;
    readonly urlMeta?: MediaUrlSnapshotMeta;
  },
): StoredMediaRecord {
  if (params.bytes.length > MAX_MEDIA_BYTES) {
    throw new Error(
      `Media payload exceeds maximum size (${params.bytes.length} > ${MAX_MEDIA_BYTES} bytes)`,
    );
  }
  const chunkSize = Math.max(1024, Math.trunc(params.chunkSize ?? DEFAULT_CHUNK_SIZE));
  const chunks: string[] = [];

  if (params.bytes.length === 0) {
    const emptyCid = computeCidV1(new Uint8Array(0), CODEC_RAW);
    store.putRawBlock(emptyCid, new Uint8Array(0));
    chunks.push(emptyCid);
  } else {
    for (let offset = 0; offset < params.bytes.length; offset += chunkSize) {
      const slice = params.bytes.subarray(offset, Math.min(params.bytes.length, offset + chunkSize));
      const cCid = computeCidV1(slice, CODEC_RAW);
      store.putRawBlock(cCid, slice);
      chunks.push(cCid);
    }
  }

  const sha256Hex = createHash("sha256").update(params.bytes).digest("hex");
  const mimeType = (params.mimeType || "application/octet-stream").split(";")[0]!.trim();
  const kind = classifyMediaKind(mimeType, params.urlMeta !== undefined);

  const manifest: MediaManifest = {
    version: 1,
    type: "aesa-media-manifest",
    kind,
    mimeType,
    filename: params.filename || "untitled",
    byteLength: params.bytes.length,
    sha256Hex,
    chunkSize,
    chunks,
    ...(params.urlMeta !== undefined ? { urlMeta: params.urlMeta } : {}),
  };

  const { cid: manifestCid, bytes: manifestBytes } = encodeDagJsonBlock(manifest);
  store.putRawBlock(manifestCid, manifestBytes);

  const leafBytes = encodeMediaLeafPointer(manifestBytes);
  return { manifestCid, leafBytes, manifest };
}

/** Read and integrity-check a `MediaManifest` from `store` by its `dag-json` CIDv1. */
export function loadMediaManifest(
  store: WitnessDagStore,
  manifestCid: string,
): MediaManifest | null {
  if (!isValidCidV1(manifestCid)) return null;
  const raw = store.getRawBlock(manifestCid);
  if (!raw) return null;
  if (computeCidV1(raw, CODEC_DAG_JSON) !== manifestCid) {
    throw new Error(`Corrupted media manifest block for CID ${manifestCid}`);
  }
  const parsed = JSON.parse(new TextDecoder().decode(raw)) as Partial<MediaManifest>;
  if (parsed.type !== "aesa-media-manifest" || parsed.version !== 1 || !Array.isArray(parsed.chunks)) {
    return null;
  }
  return parsed as MediaManifest;
}

/** Reassemble and SHA-256 verify all chunks referenced by a `MediaManifest`. */
export function loadMediaContent(
  store: WitnessDagStore,
  manifestCid: string,
): { readonly manifest: MediaManifest; readonly bytes: Uint8Array } | null {
  const manifest = loadMediaManifest(store, manifestCid);
  if (!manifest) return null;

  const parts: Uint8Array[] = [];
  let total = 0;
  for (const cCid of manifest.chunks) {
    const chunk = store.getRawBlock(cCid);
    if (!chunk) {
      throw new Error(`Missing media chunk block ${cCid} for manifest ${manifestCid}`);
    }
    if (computeCidV1(chunk, CODEC_RAW) !== cCid) {
      throw new Error(`Corrupted media chunk block ${cCid}`);
    }
    parts.push(chunk);
    total += chunk.length;
  }

  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.length;
  }

  const actualSha = createHash("sha256").update(out).digest("hex");
  if (actualSha !== manifest.sha256Hex) {
    throw new Error(`Media payload SHA-256 mismatch for manifest ${manifestCid}`);
  }
  return { manifest, bytes: out };
}

export { extractHtmlSummary } from "./media-pointer.ts";

/**
 * Fetch an external `http(s)://` URL, snapshot its response body into content-addressed
 * Layer-1 chunks + `MediaManifest`, and return the `StoredMediaRecord` ready to mint!
 * Blocks non-HTTP schemes and enforces a strict byte cap & timeout.
 */
export async function fetchAndStoreUrlSnapshot(
  store: WitnessDagStore,
  rawUrl: string,
  opts: { readonly timeoutMs?: number; readonly maxBytes?: number; readonly fetchFn?: typeof fetch } = {},
): Promise<StoredMediaRecord> {
  return storeMediaPayload(store, await fetchSkyDocument(rawUrl, opts));
}
