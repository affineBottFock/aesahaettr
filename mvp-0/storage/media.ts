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
import type { WitnessDagStore } from "./dag.ts";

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

export type StoredMediaRecord = {
  /** IPLD CIDv1 (`CODEC_DAG_JSON`) of the `MediaManifest` block. */
  readonly manifestCid: string;
  /** Exact 36-byte pointer payload (`"AESA" || sha256(manifestBytes)`) to mint as `.w1` leaf. */
  readonly leafBytes: Uint8Array;
  readonly manifest: MediaManifest;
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

/** Build the 36-byte `.w1` leaf pointer for a canonical `MediaManifest` block's raw UTF-8 bytes. */
export function encodeMediaLeafPointer(manifestBytes: Uint8Array): Uint8Array {
  const digest = createHash("sha256").update(manifestBytes).digest();
  const out = new Uint8Array(MEDIA_LEAF_BYTE_LENGTH);
  out.set(MEDIA_LEAF_MAGIC, 0);
  out.set(digest, 4);
  return out;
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
    manifestSha256Hex: Buffer.from(digest).toString("hex"),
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

/** Extract clean title, meta description, and plain-text excerpt from raw HTML bytes. */
export function extractHtmlSummary(html: string, fallbackUrl: string): {
  readonly title: string;
  readonly description?: string;
  readonly excerpt: string;
} {
  const decodeEntities = (s: string): string =>
    s
      .replace(/&amp;/gi, "&")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'")
      .replace(/&nbsp;/gi, " ");

  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch
    ? decodeEntities(titleMatch[1]!.replace(/\s+/g, " ").trim()).slice(0, 140)
    : fallbackUrl;

  const descMatch =
    html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i) ??
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+name=["']description["']/i) ??
    html.match(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)["']/i);
  const description = descMatch ? decodeEntities(descMatch[1]!.trim()).slice(0, 260) : undefined;

  const stripped = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const excerpt = decodeEntities(stripped).slice(0, 480);

  return {
    title: title || fallbackUrl,
    ...(description ? { description } : {}),
    excerpt,
  };
}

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
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error(`Invalid URL: ${rawUrl}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Only http:// and https:// URLs are supported (got ${parsed.protocol})`);
  }

  const maxBytes = Math.min(MAX_MEDIA_BYTES, opts.maxBytes ?? 4 * 1024 * 1024);
  const timeoutMs = opts.timeoutMs ?? 12_000;
  const fetchFn = opts.fetchFn ?? fetch;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetchFn(parsed.toString(), {
      redirect: "follow",
      signal: controller.signal,
      headers: {
        "user-agent": "Aesahaettr-Ingest/1.0 (+https://aesahaettr.com)",
        accept: "text/html,application/xhtml+xml,text/plain,image/*,audio/*,application/json;q=0.9,*/*;q=0.5",
      },
    });
    if (!resp.ok) {
      throw new Error(`URL fetch failed with HTTP ${resp.status} ${resp.statusText}`);
    }

    const mimeType = (resp.headers.get("content-type") ?? "application/octet-stream")
      .split(";")[0]!
      .trim();

    // Stream with hard byte bound
    const buf = new Uint8Array(await resp.arrayBuffer());
    if (buf.length > maxBytes) {
      throw new Error(`Fetched URL body exceeds ${maxBytes} byte cap (got ${buf.length})`);
    }

    const finalUrl = resp.url || parsed.toString();
    const isHtml = mimeType === "text/html" || mimeType === "application/xhtml+xml";
    const isText = isHtml || mimeType.startsWith("text/") || mimeType === "application/json";

    let title = finalUrl;
    let description: string | undefined;
    let excerpt = "";

    if (isHtml) {
      const summary = extractHtmlSummary(new TextDecoder("utf-8", { fatal: false }).decode(buf), finalUrl);
      title = summary.title;
      description = summary.description;
      excerpt = summary.excerpt;
    } else if (isText) {
      const txt = new TextDecoder("utf-8", { fatal: false }).decode(buf).trim();
      title = parsed.pathname.split("/").filter(Boolean).pop() || parsed.hostname;
      excerpt = txt.slice(0, 480);
    } else {
      title = parsed.pathname.split("/").filter(Boolean).pop() || parsed.hostname;
      excerpt = `${mimeType} (${buf.length} bytes)`;
    }

    const filename =
      parsed.pathname.split("/").filter(Boolean).pop() ||
      `${parsed.hostname.replace(/[^a-zA-Z0-9.-]/g, "_")}${isHtml ? ".html" : ""}`;

    const urlMeta: MediaUrlSnapshotMeta = {
      url: parsed.toString(),
      finalUrl,
      title,
      ...(description ? { description } : {}),
      excerpt,
      fetchedAt: new Date().toISOString(),
      httpStatus: resp.status,
    };

    return storeMediaPayload(store, {
      bytes: buf,
      mimeType,
      filename,
      urlMeta,
    });
  } finally {
    clearTimeout(timer);
  }
}
