/**
 * Browser-safe media pointer decoder & types (`storage/media-pointer.ts`).
 *
 * Pure TypeScript, zero `node:*` imports — safe to import from browser Web Workers
 * as well as Node.js (`storage/media.ts`, `view/scene.ts`).
 */

/** 4-byte magic prefix for content-addressed Layer-1 media pointer leaves (`"AESA"`). */
export const MEDIA_LEAF_MAGIC = Uint8Array.of(0x41, 0x45, 0x53, 0x41);
export const MEDIA_LEAF_BYTE_LENGTH = 36 as const;
export const DEFAULT_CHUNK_SIZE = 256 * 1024; // 256 KiB
export const MAX_MEDIA_BYTES = 16 * 1024 * 1024; // 16 MiB safety cap for interactive UI

export type MediaKind = "image" | "audio" | "video" | "url" | "text" | "binary";

export type MediaUrlSnapshotMeta = {
  readonly url: string;
  readonly finalUrl: string;
  readonly title: string;
  readonly description?: string;
  readonly excerpt: string;
  readonly fetchedAt: string;
  readonly httpStatus: number;
};

/** Immutable canonical `dag-json` manifest stored as a Layer-1 IPLD block (`CODEC_DAG_JSON`). */
export type MediaManifest = {
  readonly version: 1;
  readonly type: "aesa-media-manifest";
  readonly kind: MediaKind;
  readonly mimeType: string;
  readonly filename: string;
  readonly byteLength: number;
  readonly sha256Hex: string;
  readonly chunkSize: number;
  /** Ordered CIDv1 (`CODEC_RAW`) list of immutable payload chunks. */
  readonly chunks: readonly string[];
  /** Present when ingested via URL snapshot flow. */
  readonly urlMeta?: MediaUrlSnapshotMeta;
};

const BASE32_ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";

function base32Encode(bytes: Uint8Array): string {
  let out = "";
  let bits = 0;
  let value = 0;
  for (let i = 0; i < bytes.length; i++) {
    value = (value << 8) | bytes[i]!;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31]!;
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(value << (5 - bits)) & 31]!;
  }
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, "0");
  }
  return out;
}

/** Reconstruct the exact `dag-json` CIDv1 from a raw 32-byte SHA-256 digest of a manifest block. */
export function dagJsonCidFromSha256(digest32: Uint8Array): string {
  if (digest32.length !== 32) {
    throw new Error(`Expected 32-byte sha256 digest, got ${digest32.length}`);
  }
  // CIDv1 (0x01) + dag-json uvarint (0xa9 0x02) + sha2-256 (0x12) + len (0x20)
  const full = new Uint8Array(5 + 32);
  full[0] = 0x01;
  full[1] = 0xa9;
  full[2] = 0x02;
  full[3] = 0x12;
  full[4] = 0x20;
  full.set(digest32, 5);
  return "b" + base32Encode(full);
}

/**
 * Inspect raw bytes decoded from a `core/` `.w1` leaf (`bytesFromWord(place.modelWord)`).
 * If it is an `AESA` 36-byte media pointer, returns the exact `manifestCid` (`dag-json` CIDv1);
 * otherwise returns `null` (normal direct UTF-8 leaf).
 */
export function decodeMediaLeafPointer(leafBytes: Uint8Array): {
  readonly manifestCid: string;
  readonly manifestSha256Hex: string;
} | null {
  if (leafBytes.length !== MEDIA_LEAF_BYTE_LENGTH) return null;
  for (let i = 0; i < MEDIA_LEAF_MAGIC.length; i++) {
    if (leafBytes[i] !== MEDIA_LEAF_MAGIC[i]) return null;
  }
  const digest = leafBytes.subarray(4, 36);
  return {
    manifestCid: dagJsonCidFromSha256(digest),
    manifestSha256Hex: bytesToHex(digest),
  };
}

/** Classify a MIME type into a high-level `MediaKind` for Inspector rendering. */
export function classifyMediaKind(mimeType: string, isUrl = false): MediaKind {
  if (isUrl) return "url";
  const m = mimeType.toLowerCase().split(";")[0]!.trim();
  if (m.startsWith("image/")) return "image";
  if (m.startsWith("audio/")) return "audio";
  if (m.startsWith("video/")) return "video";
  if (m.startsWith("text/") || m === "application/json" || m === "application/xml") return "text";
  return "binary";
}
