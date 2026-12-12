/**
 * Deterministic IPLD-compatible CIDv1 helpers (strictly Layer 1, outside `core/`).
 *
 * Encodes genuine standard CIDv1 strings (`b` + lowercase RFC 4648 base32 without padding):
 *   `<version=0x01><codec><multihash-sha2-256=0x12><length=0x20><32-byte digest>`
 *
 * Supported multicodecs:
 *   - `0x55` (`raw`)      — immutable raw `core/record` v4 wire mint blobs & media chunks
 *   - `0x0129` (`dag-json`) — canonical JSON witness snapshots & workspace manifests
 *
 * Zero external dependencies — drop-in compatible with IPFS / Helia / Kubo CAR stores.
 */

import { createHash } from "node:crypto";
import {
  CODEC_DAG_JSON,
  CODEC_RAW,
  type CidCodec,
  canonicalJson,
  cidV1BytesFromDigest,
  encodeCidV1String,
} from "./cid-codec.ts";

export {
  CODEC_DAG_JSON,
  CODEC_RAW,
  type CidCodec,
  base32Decode,
  base32Encode,
  canonicalJson,
  cidV1BytesFromDigest,
  computeCidV1Async,
  decodeCidV1Bytes,
  decodeUvarint,
  encodeCidV1String,
  encodeDagJsonBlockAsync,
  encodeUvarint,
  isValidCidV1,
  parseCidV1At,
  sha256Async,
  sha256Sync,
} from "./cid-codec.ts";

/** Compute raw binary CIDv1 bytes `<version=1><codec><0x12><0x20><sha256>`. */
export function computeCidV1Bytes(bytes: Uint8Array, codec: CidCodec = CODEC_RAW): Uint8Array {
  const digest = createHash("sha256").update(bytes).digest();
  return cidV1BytesFromDigest(digest, codec);
}

/** Compute a deterministic IPLD CIDv1 (`base32` multibase `b...`) over raw bytes. */
export function computeCidV1(bytes: Uint8Array, codec: CidCodec = CODEC_RAW): string {
  return encodeCidV1String(computeCidV1Bytes(bytes, codec));
}

/** Compute a canonical `dag-json` CIDv1 and its exact UTF-8 canonical bytes. */
export function encodeDagJsonBlock(value: unknown): {
  readonly cid: string;
  readonly bytes: Uint8Array;
} {
  const text = canonicalJson(value);
  const bytes = new TextEncoder().encode(text);
  const cid = computeCidV1(bytes, CODEC_DAG_JSON);
  return { cid, bytes };
}
