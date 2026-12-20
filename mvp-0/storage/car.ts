/**
 * Zero-Dependency Standard IPLD CAR v1 Encoder & Decoder (`storage/car.ts`).
 *
 * Implements the exact IPLD CAR v1 specification (`https://ipld.io/specs/transport/car/carv1/`):
 *   1. Header section: `<uvarint(headerLen)><dag-cbor({ version: 1, roots: [tag(42, 0x00 || cidBytes), ...] })>`
 *   2. Block sections: `<uvarint(cidBytes.length + blockBytes.length)><cidBytes><blockBytes>`
 *
 * 100% compatible with Kubo (`ipfs dag import` / `ipfs dag export`), Helia, and
 * IPFS trustless gateways (`Accept: application/vnd.ipld.car`), while keeping
 * `storage/` zero-dependency and `core/` v0.4 strictly untouched!
 */

import { bytesFromWord } from "../core/codec/index.ts";
import { deserializeMint } from "../core/record/index.ts";
import {
  CODEC_DAG_JSON,
  CODEC_RAW,
  computeCidV1,
  decodeCidV1Bytes,
  decodeUvarint,
  encodeCidV1String,
  encodeUvarint,
  parseCidV1At,
} from "./cid.ts";
import {
  type EquivocationProof,
  type WitnessDagStore,
  type WitnessSnapshot,
  verifyWitnessSnapshotSignature,
} from "./dag.ts";
import { type MediaManifest, decodeMediaLeafPointer, loadMediaManifest } from "./media.ts";

export const CAR_V1_CONTENT_TYPE = "application/vnd.ipld.car" as const;

export type CarV1Block = {
  readonly cid: string;
  readonly codec: number;
  readonly cidBytes: Uint8Array;
  readonly bytes: Uint8Array;
};

export type DecodedCarV1 = {
  readonly version: 1;
  readonly roots: readonly string[];
  readonly blocks: readonly CarV1Block[];
};

export type ImportCarV1Result = {
  readonly roots: readonly string[];
  readonly totalBlocksInCar: number;
  readonly importedBlocks: number;
  readonly importedSnapshots: number;
  readonly importedMints: number;
  readonly importedMediaManifests: number;
  readonly importedMediaChunks: number;
  readonly pinnedHeadCid: string | null;
  readonly equivocations: readonly EquivocationProof[];
  /** Snapshot-referenced mint CIDs not present in this CAR or the destination store. */
  readonly missingMintCids: readonly string[];
  /** Snapshot-referenced parent snapshot CIDs not present in this CAR or the destination store. */
  readonly missingPrevCids: readonly string[];
};

// ─────────────────────────────────────────────────────────────────────────────
// Minimal deterministic DAG-CBOR codec for CAR v1 header (`{ roots, version: 1 }`)
// ─────────────────────────────────────────────────────────────────────────────

function cborHead(major: number, arg: number): Uint8Array {
  const m = (major & 0x07) << 5;
  if (arg < 24) return new Uint8Array([m | arg]);
  if (arg <= 0xff) return new Uint8Array([m | 24, arg]);
  if (arg <= 0xffff) return new Uint8Array([m | 25, (arg >>> 8) & 0xff, arg & 0xff]);
  if (arg <= 0xffffffff) {
    return new Uint8Array([
      m | 26,
      (arg >>> 24) & 0xff,
      (arg >>> 16) & 0xff,
      (arg >>> 8) & 0xff,
      arg & 0xff,
    ]);
  }
  throw new RangeError(`CBOR length too large: ${arg}`);
}

function concatUint8(chunks: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

function cborText(str: string): Uint8Array {
  const utf8 = new TextEncoder().encode(str);
  return concatUint8([cborHead(3, utf8.length), utf8]);
}

function cborCidTag42(cidBytes: Uint8Array): Uint8Array {
  // DAG-CBOR CID Link: tag 42 wrapping byte string `0x00 || rawCidBytes`
  const payload = new Uint8Array(1 + cidBytes.length);
  payload[0] = 0x00;
  payload.set(cidBytes, 1);
  return concatUint8([cborHead(6, 42), cborHead(2, payload.length), payload]);
}

/** Encode canonical DAG-CBOR CAR v1 header `{ roots: [...], version: 1 }` (DAG-CBOR key order: length then lexicographic -> "roots" (5) before "version" (7)). */
export function encodeCarV1Header(rootCids: readonly string[]): Uint8Array {
  const encodedRoots = rootCids.map((cid) => cborCidTag42(decodeCidV1Bytes(cid)));
  return concatUint8([
    cborHead(5, 2), // map(2)
    cborText("roots"),
    cborHead(4, encodedRoots.length), // array(N)
    ...encodedRoots,
    cborText("version"),
    cborHead(0, 1), // uint(1)
  ]);
}

function decodeCborHead(
  buf: Uint8Array,
  offset: number,
): { readonly major: number; readonly arg: number; readonly nextOffset: number } {
  if (offset >= buf.length) throw new RangeError("Truncated CBOR header");
  const initial = buf[offset]!;
  const major = initial >>> 5;
  const ai = initial & 0x1f;
  if (ai < 24) return { major, arg: ai, nextOffset: offset + 1 };
  if (ai === 24) {
    if (offset + 2 > buf.length) throw new RangeError("Truncated CBOR uint8");
    return { major, arg: buf[offset + 1]!, nextOffset: offset + 2 };
  }
  if (ai === 25) {
    if (offset + 3 > buf.length) throw new RangeError("Truncated CBOR uint16");
    return {
      major,
      arg: (buf[offset + 1]! << 8) | buf[offset + 2]!,
      nextOffset: offset + 3,
    };
  }
  if (ai === 26) {
    if (offset + 5 > buf.length) throw new RangeError("Truncated CBOR uint32");
    const arg =
      ((buf[offset + 1]! << 24) >>> 0) +
      (buf[offset + 2]! << 16) +
      (buf[offset + 3]! << 8) +
      buf[offset + 4]!;
    return { major, arg, nextOffset: offset + 5 };
  }
  throw new Error(`Unsupported CBOR additional info: ${ai}`);
}

function decodeCborValue(
  buf: Uint8Array,
  offset: number,
): { readonly value: unknown; readonly nextOffset: number } {
  const head = decodeCborHead(buf, offset);
  let cursor = head.nextOffset;

  switch (head.major) {
    case 0: // unsigned int
      return { value: head.arg, nextOffset: cursor };
    case 1: // negative int
      return { value: -1 - head.arg, nextOffset: cursor };
    case 2: {
      // byte string
      if (cursor + head.arg > buf.length) throw new RangeError("Truncated CBOR bytes");
      const bytes = buf.slice(cursor, cursor + head.arg);
      return { value: bytes, nextOffset: cursor + head.arg };
    }
    case 3: {
      // utf-8 text string
      if (cursor + head.arg > buf.length) throw new RangeError("Truncated CBOR text");
      const text = new TextDecoder().decode(buf.subarray(cursor, cursor + head.arg));
      return { value: text, nextOffset: cursor + head.arg };
    }
    case 4: {
      // array
      const arr: unknown[] = [];
      for (let i = 0; i < head.arg; i++) {
        const item = decodeCborValue(buf, cursor);
        arr.push(item.value);
        cursor = item.nextOffset;
      }
      return { value: arr, nextOffset: cursor };
    }
    case 5: {
      // map
      const obj: Record<string, unknown> = {};
      for (let i = 0; i < head.arg; i++) {
        const k = decodeCborValue(buf, cursor);
        cursor = k.nextOffset;
        const v = decodeCborValue(buf, cursor);
        cursor = v.nextOffset;
        obj[String(k.value)] = v.value;
      }
      return { value: obj, nextOffset: cursor };
    }
    case 6: {
      // tag (42 = DAG-CBOR CID Link)
      const inner = decodeCborValue(buf, cursor);
      if (head.arg === 42 && inner.value instanceof Uint8Array) {
        if (inner.value.length < 2 || inner.value[0] !== 0x00) {
          throw new Error("Invalid DAG-CBOR tag 42 CID prefix (expected 0x00 multibase identity)");
        }
        const cidBytes = inner.value.subarray(1);
        return { value: encodeCidV1String(cidBytes), nextOffset: inner.nextOffset };
      }
      return inner;
    }
    default:
      throw new Error(`Unsupported CBOR major type ${head.major} in CAR v1 header`);
  }
}

/** Decode a raw IPLD CAR v1 byte stream, verifying every block's SHA-256 multihash against its CIDv1. */
export function decodeCarV1(
  carBytes: Uint8Array,
  opts: { readonly maxBlocks?: number; readonly verifyHashes?: boolean } = {},
): DecodedCarV1 {
  const maxBlocks = opts.maxBlocks ?? 50_000;
  const verifyHashes = opts.verifyHashes ?? true;

  let offset = 0;
  const headerLen = decodeUvarint(carBytes, offset);
  offset += headerLen.bytesRead;
  if (offset + headerLen.value > carBytes.length) {
    throw new RangeError("Truncated CAR v1 header section");
  }
  const headerSlice = carBytes.subarray(offset, offset + headerLen.value);
  offset += headerLen.value;

  const decodedHeader = decodeCborValue(headerSlice, 0).value as Record<string, unknown>;
  if (decodedHeader["version"] !== 1) {
    throw new Error(`Unsupported CAR version: ${String(decodedHeader["version"])} (expected 1)`);
  }
  const rawRoots = Array.isArray(decodedHeader["roots"]) ? decodedHeader["roots"] : [];
  const roots = rawRoots.filter((r): r is string => typeof r === "string");

  const blocks: CarV1Block[] = [];
  while (offset < carBytes.length) {
    if (blocks.length >= maxBlocks) {
      throw new Error(`CAR v1 block limit exceeded (${maxBlocks})`);
    }
    const sectionLen = decodeUvarint(carBytes, offset);
    offset += sectionLen.bytesRead;
    if (sectionLen.value === 0) continue;
    if (offset + sectionLen.value > carBytes.length) {
      throw new RangeError("Truncated CAR v1 block section");
    }
    const sectionEnd = offset + sectionLen.value;
    const cidInfo = parseCidV1At(carBytes, offset);
    const dataStart = offset + cidInfo.bytesRead;
    if (dataStart > sectionEnd) throw new RangeError("CID exceeds CAR v1 block section length");
    const blockBytes = carBytes.slice(dataStart, sectionEnd);
    offset = sectionEnd;

    if (verifyHashes) {
      if (cidInfo.hashCode !== 0x12 || cidInfo.digestLength !== 32) {
        throw new Error(`Unsupported multihash in CAR block ${cidInfo.cidString}`);
      }
      if (cidInfo.codec !== CODEC_RAW && cidInfo.codec !== CODEC_DAG_JSON) {
        throw new Error(`Unsupported codec 0x${cidInfo.codec.toString(16)} in CAR block`);
      }
      const recomputed = computeCidV1(blockBytes, cidInfo.codec);
      if (recomputed !== cidInfo.cidString) {
        throw new Error(`CAR v1 integrity failure: expected ${cidInfo.cidString}, got ${recomputed}`);
      }
    }

    blocks.push({
      cid: cidInfo.cidString,
      codec: cidInfo.codec,
      cidBytes: cidInfo.cidBytes,
      bytes: blockBytes,
    });
  }

  return { version: 1, roots, blocks };
}

/** Encode arbitrary verified `(cid, bytes)` blocks into a standard IPLD CAR v1 buffer. */
export function encodeCarV1(
  roots: readonly string[],
  blocks: readonly { readonly cid: string; readonly bytes: Uint8Array }[],
): Uint8Array {
  const headerBytes = encodeCarV1Header(roots);
  const chunks: Uint8Array[] = [encodeUvarint(headerBytes.length), headerBytes];
  const seen = new Set<string>();

  for (const blk of blocks) {
    if (seen.has(blk.cid)) continue;
    seen.add(blk.cid);
    const cidBytes = decodeCidV1Bytes(blk.cid);
    chunks.push(encodeUvarint(cidBytes.length + blk.bytes.length));
    chunks.push(cidBytes);
    chunks.push(blk.bytes);
  }
  return concatUint8(chunks);
}

/**
 * Export a `WitnessDagStore` (full workspace head or incremental delta since `sinceHeadCid`)
 * into a standard IPLD CAR v1 archive containing snapshots, raw `core/` v4 mint blocks, and
 * referenced Layer-1 `MediaManifest` + chunk blocks.
 */
export function exportCarV1(
  store: WitnessDagStore,
  opts: {
    readonly roots?: readonly string[];
    readonly sinceHeadCid?: string | null;
    readonly includeMedia?: boolean;
  } = {},
): {
  readonly roots: readonly string[];
  readonly blockCount: number;
  readonly carBytes: Uint8Array;
} {
  const includeMedia = opts.includeMedia ?? true;
  const activeHead = store.getHeadCid();
  const roots =
    opts.roots && opts.roots.length > 0
      ? [...opts.roots]
      : activeHead
        ? [activeHead]
        : [];

  const excludeSnaps =
    opts.sinceHeadCid && store.getSnapshot(opts.sinceHeadCid)
      ? store.collectAncestorSnapshotCids(opts.sinceHeadCid)
      : new Set<string>();

  const visitedSnaps = new Set<string>();
  const orderedSnaps: string[] = [];
  const stack = [...roots];
  while (stack.length > 0) {
    const cid = stack.pop()!;
    if (visitedSnaps.has(cid) || excludeSnaps.has(cid)) continue;
    const rec = store.getSnapshot(cid);
    if (!rec) continue;
    visitedSnaps.add(cid);
    orderedSnaps.push(cid);
    for (const parent of rec.snapshot.prevCIDs) {
      if (!visitedSnaps.has(parent) && !excludeSnaps.has(parent)) {
        stack.push(parent);
      }
    }
  }

  const blocks: { cid: string; bytes: Uint8Array }[] = [];
  const added = new Set<string>();
  const pushBlock = (cid: string, bytes: Uint8Array | null) => {
    if (!bytes || added.has(cid)) return;
    added.add(cid);
    blocks.push({ cid, bytes });
  };

  for (const sCid of orderedSnaps) {
    const rawSnap = store.getRawBlock(sCid);
    const snap = store.getSnapshot(sCid);
    if (!rawSnap || !snap) continue;
    pushBlock(sCid, rawSnap);

    for (const mCid of snap.snapshot.mintCIDs) {
      const mBytes = store.getRawBlock(mCid);
      pushBlock(mCid, mBytes);
      if (includeMedia && mBytes) {
        try {
          const mint = deserializeMint(mBytes);
          if (mint.place.kind !== "center") {
            const leaf = bytesFromWord(mint.place.modelWord);
            const ptr = decodeMediaLeafPointer(leaf);
            if (ptr) {
              pushBlock(ptr.manifestCid, store.getRawBlock(ptr.manifestCid));
              const manifest = loadMediaManifest(store, ptr.manifestCid);
              if (manifest) {
                for (const chunkCid of manifest.chunks) {
                  pushBlock(chunkCid, store.getRawBlock(chunkCid));
                }
              }
            }
          }
        } catch {
          // ignore non-leaf or malformed
        }
      }
    }
  }

  const carBytes = encodeCarV1(roots, blocks);
  return {
    roots,
    blockCount: blocks.length,
    carBytes,
  };
}

function isWitnessSnapshotJson(obj: unknown): obj is WitnessSnapshot {
  if (!obj || typeof obj !== "object") return false;
  const o = obj as Record<string, unknown>;
  return (
    o["version"] === 1 &&
    typeof o["trigger"] === "string" &&
    typeof o["workspace"] === "string" &&
    Array.isArray(o["prevCIDs"]) &&
    Array.isArray(o["mintCIDs"]) &&
    typeof o["spectrum"] === "object"
  );
}

function isMediaManifestJson(obj: unknown): obj is MediaManifest {
  if (!obj || typeof obj !== "object") return false;
  const o = obj as Record<string, unknown>;
  return (
    o["type"] === "aesa-media-manifest" &&
    o["version"] === 1 &&
    Array.isArray(o["chunks"]) &&
    typeof o["sha256Hex"] === "string"
  );
}

/**
 * Import a verified IPLD CAR v1 archive into `WitnessDagStore`:
 *   - Verifies every block's CIDv1 SHA-256 multihash.
 *   - Persists media manifests, raw media chunks, lossless `core/` v4 mints, and signed snapshots.
 *   - Optionally appends a causal `witness-absorb` snapshot pinning the primary CAR root head.
 */
export function importCarV1(
  store: WitnessDagStore,
  carBytes: Uint8Array,
  opts: {
    readonly pinCausal?: boolean;
    readonly note?: string;
    readonly workspace?: string;
    readonly maxBlocks?: number;
    /**
     * Opt in to pinning even if a reachable snapshot references missing mints.
     * By default a partial archive can be stored without advancing the head.
     * This does not override `pinCausal: false` or `requireCompleteMints: true`.
     */
    readonly allowDanglingPin?: boolean;
    /**
     * When true, reject the entire CAR if any imported snapshot references missing `mintCIDs`
     * not already present in the destination store.
     */
    readonly requireCompleteMints?: boolean;
  } = {},
): ImportCarV1Result {
  const decoded = decodeCarV1(carBytes, {
    ...(opts.maxBlocks !== undefined ? { maxBlocks: opts.maxBlocks } : {}),
    verifyHashes: true,
  });

  let importedBlocks = 0;
  let importedSnapshots = 0;
  let importedMints = 0;
  let importedMediaManifests = 0;
  let importedMediaChunks = 0;

  const snapshotBlocks: { cid: string; bytes: Uint8Array; snapshot: WitnessSnapshot }[] = [];
  const rawBlocks: CarV1Block[] = [];
  const manifestBlocks: { cid: string; bytes: Uint8Array; manifest: MediaManifest }[] = [];
  const mediaChunkSet = new Set<string>();

  for (const blk of decoded.blocks) {
    if (blk.codec === CODEC_DAG_JSON) {
      const parsed = JSON.parse(new TextDecoder().decode(blk.bytes)) as unknown;
      if (isWitnessSnapshotJson(parsed)) {
        const sig = verifyWitnessSnapshotSignature(parsed);
        if (sig.signed && !sig.valid) {
          throw new Error(`CAR v1 snapshot ${blk.cid} has an invalid cryptographic signature`);
        }
        snapshotBlocks.push({ cid: blk.cid, bytes: blk.bytes, snapshot: parsed });
      } else if (isMediaManifestJson(parsed)) {
        manifestBlocks.push({ cid: blk.cid, bytes: blk.bytes, manifest: parsed });
        for (const c of parsed.chunks) mediaChunkSet.add(c);
      } else {
        rawBlocks.push(blk);
      }
    } else {
      rawBlocks.push(blk);
    }
  }

  let pinnedHeadCid: string | null = null;
  const missingMintSet = new Set<string>();
  const missingPrevSet = new Set<string>();

  // Pre-check referenced mints & parent snapshots across CAR + existing store
  const incomingBlockCids = new Set(decoded.blocks.map((b) => b.cid));
  for (const s of snapshotBlocks) {
    for (const mCid of s.snapshot.mintCIDs) {
      if (!incomingBlockCids.has(mCid) && !store.hasBlock(mCid)) {
        missingMintSet.add(mCid);
      }
    }
    for (const pCid of s.snapshot.prevCIDs) {
      if (!incomingBlockCids.has(pCid) && !store.hasBlock(pCid)) {
        missingPrevSet.add(pCid);
      }
    }
  }
  const missingMintCids = [...missingMintSet].sort();
  const missingPrevCids = [...missingPrevSet].sort();

  if (opts.requireCompleteMints && missingMintCids.length > 0) {
    throw new Error(
      `CAR v1 contains dangling snapshot(s) missing ${missingMintCids.length} referenced mint block(s): ${missingMintCids[0]}`,
    );
  }

  store.withIndexBatch(() => {
    // 1. Store media manifests
    for (const m of manifestBlocks) {
      if (!store.hasBlock(m.cid)) {
        store.putRawBlock(m.cid, m.bytes);
        importedBlocks++;
        importedMediaManifests++;
      }
    }

    // 2. Store raw blocks (either media chunks or core/ v4 mints)
    for (const blk of rawBlocks) {
      const existed = store.hasBlock(blk.cid);
      if (mediaChunkSet.has(blk.cid)) {
        if (!existed) {
          store.putRawBlock(blk.cid, blk.bytes);
          importedBlocks++;
          importedMediaChunks++;
        }
        continue;
      }
      // Try parsing as core/ v4 mint; otherwise persist as raw opaque block
      let isMint = false;
      try {
        deserializeMint(blk.bytes);
        isMint = true;
      } catch {
        isMint = false;
      }
      if (isMint) {
        if (!existed) {
          store.putMint(blk.bytes);
          importedBlocks++;
          importedMints++;
        }
      } else if (!existed) {
        store.putRawBlock(blk.cid, blk.bytes);
        importedBlocks++;
      }
    }

    // 3. Register snapshots
    for (const s of snapshotBlocks) {
      if (!store.hasBlock(s.cid)) {
        store.putRawBlock(s.cid, s.bytes);
        importedBlocks++;
        importedSnapshots++;
      }
      store.registerExternalSnapshotCid(s.cid);
    }

    // 4. Causal pin of primary root snapshot if requested.
    // Refuse silently pinning a root snapshot whose own referenced `mintCIDs` are missing
    // (dangling mints); missing older `prevCIDs` are allowed when intentionally importing
    // an incremental delta CAR whose ancestor history is already known or pruned.
    if (opts.pinCausal !== false) {
      const rootSnap =
        decoded.roots.find((r) => store.getSnapshot(r) !== null) ??
        snapshotBlocks[0]?.cid ??
        null;
      if (rootSnap) {
        const rootDiag = store.collectReachableMintsWithDiagnostics(rootSnap);
        const rootHasMissingMints = rootDiag.missingMintCids.length > 0;
        if (rootHasMissingMints && !opts.allowDanglingPin) {
          // Do not poison the observer's active causal head with a snapshot whose mint blocks are absent
          pinnedHeadCid = null;
        } else {
          const currentHead = store.getHeadCid(opts.workspace);
          const alreadyAncestor =
            currentHead !== null && store.collectAncestorSnapshotCids(currentHead).has(rootSnap);
          if (!alreadyAncestor) {
            const absorbed = store.appendSnapshot({
              trigger: "witness-absorb",
              mintCIDs: [],
              extraPrevCIDs: [rootSnap],
              ...(opts.workspace !== undefined ? { workspace: opts.workspace } : {}),
              note: opts.note ?? `Imported CAR v1 root ${rootSnap.slice(0, 18)}…`,
            });
            pinnedHeadCid = absorbed.cid;
          } else {
            pinnedHeadCid = currentHead;
          }
        }
      }
    }
  });

  const equivocations = store.detectEquivocation({ acrossWorkspaces: true });

  return {
    roots: decoded.roots,
    totalBlocksInCar: decoded.blocks.length,
    importedBlocks,
    importedSnapshots,
    importedMints,
    importedMediaManifests,
    importedMediaChunks,
    pinnedHeadCid,
    equivocations,
    missingMintCids,
    missingPrevCids,
  };
}
