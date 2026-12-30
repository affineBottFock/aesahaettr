/**
 * Headless Civic Atlas Reader, Query, Graph & Surgical Receipt Engine (`civic/atlas-reader.ts`).
 *
 * ZERO `node:*` imports — runs identically inside:
 *   - Browser Web Workers (`view/browser-worker.ts`, Phase 2/3 Civic UI),
 *   - Node CLI / local MCP / Week 2 Autonomous Legal Verification Agents (`scripts/query-uk.mjs`).
 *
 * Responsibilities:
 *   1. Open & verify a Root Atlas CAR (`<corpusId>-index.car`) from bytes (or lazily hydrate slices).
 *   2. Instant L0 Search across ALL Acts (titles, canonical IDs, years, defined terms, status/extent filters).
 *   3. Instant L1 BM25 Full-Text Search across hydrated slice CARs (with exact snippets + section citations).
 *   4. Bidirectional Citation & Amendment Graph Traversal (`getActGraph(idPath)` -> outbound + inbound edges).
 *   5. Surgical Offline Proof Receipt Export (`exportSectionReceiptCar()`):
 *        Slice snapshot → Act pointer mint → revised bundle → [enacted bundle] → section.
 *        Size depends on the Act bundles; no slice search index or other Acts are needed.
 */

import { bytesFromWord } from "../core/codec/index.ts";
import { deserializeMint, verifyMintGroove } from "../core/record/index.ts";
import { ROOT_TIMELINE } from "../core/time/index.ts";
import {
  CODEC_DAG_JSON,
  CODEC_RAW,
  computeCidV1Async,
  decodeCidV1Bytes,
  decodeUvarint,
  encodeCidV1String,
  encodeUvarint,
  parseCidV1At,
} from "../storage/cid-codec.ts";
import { decodeMediaLeafPointer } from "../storage/media-pointer.ts";
import {
  compareSectionObservationsRaw,
  observeSectionFromLookup,
  type RawSectionComparison,
  type SectionObservation,
} from "./compare.ts";
import { resolveActVersion, resolveSection, type CivicVariant } from "./versions.ts";
import {
  CIVIC_BLOCK_TYPES,
  type CivicActBundleBlock,
  type CivicActIndexEntry,
  type CivicAtlasIndexBlock,
  type CivicGraphBlock,
  type CivicSearchL0Block,
  type CivicSearchL1Block,
  type CivicSearchL1DocMeta,
  type CivicSectionBlock,
  type CivicSliceDescriptor,
  type CompactGraphEdge,
  prepareL1Probe,
  queryL1SearchIndex,
  tokenizeLegalText,
} from "./atlas-types.ts";

// ---------------------------------------------------------------------------
// Browser-safe CAR v1 minimal decoder & encoder (mirrors storage/car.ts)
// ---------------------------------------------------------------------------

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

function cborHead(major: number, arg: number): Uint8Array {
  const m = (major & 0x07) << 5;
  if (arg < 24) return new Uint8Array([m | arg]);
  if (arg <= 0xff) return new Uint8Array([m | 24, arg]);
  if (arg <= 0xffff) return new Uint8Array([m | 25, (arg >>> 8) & 0xff, arg & 0xff]);
  return new Uint8Array([
    m | 26,
    (arg >>> 24) & 0xff,
    (arg >>> 16) & 0xff,
    (arg >>> 8) & 0xff,
    arg & 0xff,
  ]);
}

function cborText(str: string): Uint8Array {
  const utf8 = new TextEncoder().encode(str);
  return concatUint8([cborHead(3, utf8.length), utf8]);
}

function cborCidTag42(cidBytes: Uint8Array): Uint8Array {
  const payload = new Uint8Array(1 + cidBytes.length);
  payload[0] = 0x00;
  payload.set(cidBytes, 1);
  return concatUint8([cborHead(6, 42), cborHead(2, payload.length), payload]);
}

function encodeCarV1Minimal(
  roots: readonly string[],
  blocks: readonly { readonly cid: string; readonly bytes: Uint8Array }[],
): Uint8Array {
  const encodedRoots = roots.map((cid) => cborCidTag42(decodeCidV1Bytes(cid)));
  const headerBytes = concatUint8([
    cborHead(5, 2),
    cborText("roots"),
    cborHead(4, encodedRoots.length),
    ...encodedRoots,
    cborText("version"),
    cborHead(0, 1),
  ]);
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

function decodeCborHead(
  buf: Uint8Array,
  offset: number,
): { readonly major: number; readonly arg: number; readonly nextOffset: number } {
  if (offset >= buf.length) throw new RangeError("Truncated CBOR header");
  const initial = buf[offset]!;
  const major = initial >>> 5;
  const ai = initial & 0x1f;
  if (ai < 24) return { major, arg: ai, nextOffset: offset + 1 };
  if (ai === 24) return { major, arg: buf[offset + 1]!, nextOffset: offset + 2 };
  if (ai === 25) {
    return {
      major,
      arg: (buf[offset + 1]! << 8) | buf[offset + 2]!,
      nextOffset: offset + 3,
    };
  }
  if (ai === 26) {
    const arg =
      ((buf[offset + 1]! << 24) >>> 0) +
      (buf[offset + 2]! << 16) +
      (buf[offset + 3]! << 8) +
      buf[offset + 4]!;
    return { major, arg, nextOffset: offset + 5 };
  }
  throw new Error(`Unsupported CBOR additional info: ${ai}`);
}

function decodeCarV1HeaderMinimal(headerBytes: Uint8Array): { roots: string[] } {
  const mapHead = decodeCborHead(headerBytes, 0);
  if (mapHead.major !== 5) throw new Error("CAR v1 header must be CBOR map");
  let off = mapHead.nextOffset;
  const roots: string[] = [];
  for (let i = 0; i < mapHead.arg; i++) {
    const keyHead = decodeCborHead(headerBytes, off);
    const key = new TextDecoder().decode(headerBytes.subarray(keyHead.nextOffset, keyHead.nextOffset + keyHead.arg));
    off = keyHead.nextOffset + keyHead.arg;
    if (key === "roots") {
      const arrHead = decodeCborHead(headerBytes, off);
      off = arrHead.nextOffset;
      for (let j = 0; j < arrHead.arg; j++) {
        const tagHead = decodeCborHead(headerBytes, off);
        off = tagHead.nextOffset;
        const bHead = decodeCborHead(headerBytes, off);
        const bStart = bHead.nextOffset;
        const bEnd = bStart + bHead.arg;
        const rawCid = headerBytes.subarray(bStart + 1, bEnd);
        roots.push(encodeCidV1String(rawCid));
        off = bEnd;
      }
    } else {
      const valHead = decodeCborHead(headerBytes, off);
      off = valHead.nextOffset;
      if (valHead.major === 2 || valHead.major === 3) off += valHead.arg;
    }
  }
  return { roots };
}

export async function decodeCarV1BrowserSafe(
  carBytes: Uint8Array,
  opts: { readonly verifyHashes?: boolean } = {},
): Promise<{
  readonly roots: readonly string[];
  readonly blocks: readonly { readonly cid: string; readonly codec: number; readonly bytes: Uint8Array }[];
}> {
  const verifyHashes = opts.verifyHashes ?? true;
  const hdrLen = decodeUvarint(carBytes, 0);
  const hdrStart = hdrLen.bytesRead;
  const hdrEnd = hdrStart + hdrLen.value;
  const { roots } = decodeCarV1HeaderMinimal(carBytes.subarray(hdrStart, hdrEnd));

  const blocks: Array<{ cid: string; codec: number; bytes: Uint8Array }> = [];
  let offset = hdrEnd;
  while (offset < carBytes.length) {
    const secLen = decodeUvarint(carBytes, offset);
    offset += secLen.bytesRead;
    const secEnd = offset + secLen.value;
    const cidInfo = parseCidV1At(carBytes, offset);
    const dataStart = offset + cidInfo.bytesRead;
    const blockBytes = carBytes.slice(dataStart, secEnd);
    offset = secEnd;

    if (verifyHashes) {
      if (cidInfo.codec !== CODEC_RAW && cidInfo.codec !== CODEC_DAG_JSON) {
        throw new Error(`Unsupported CAR codec 0x${cidInfo.codec.toString(16)}`);
      }
      const recomputed = await computeCidV1Async(blockBytes, cidInfo.codec);
      if (recomputed !== cidInfo.cidString) {
        throw new Error(`CAR v1 hash mismatch for ${cidInfo.cidString}`);
      }
    }
    blocks.push({ cid: cidInfo.cidString, codec: cidInfo.codec, bytes: blockBytes });
  }
  return { roots, blocks };
}

// ---------------------------------------------------------------------------
// Search & Graph Result Types
// ---------------------------------------------------------------------------

export interface L0ActSearchHit {
  readonly act: CivicActIndexEntry;
  readonly score: number;
  readonly matchedTerms: readonly string[];
}

export interface L1SectionSearchHit {
  readonly sliceId: string;
  readonly doc: CivicSearchL1DocMeta;
  readonly score: number;
  readonly snippet: string;
}

export interface ActGraphView {
  readonly actIdPath: string;
  readonly outbound: readonly {
    readonly targetIdPath: string;
    readonly targetSubRef: string | null;
    readonly commentaryType: string | null;
    readonly sourceSectionLocalId: string | null;
    readonly targetTitle: string | null;
  }[];
  readonly inbound: readonly {
    readonly sourceIdPath: string;
    readonly sourceTitle: string | null;
    readonly targetSubRef: string | null;
    readonly commentaryType: string | null;
    readonly sourceSectionLocalId: string | null;
  }[];
}

export interface ActSearchFilter {
  readonly yearMin?: number;
  readonly yearMax?: number;
  readonly type?: string;
  readonly status?: string;
  readonly xmlOnly?: boolean;
  readonly limit?: number;
}

/** Both viewer transports use this path for typeahead. No corpus/slice loader
 * is supplied, even when the query names an unmounted type explicitly. */
export function searchMountedAtlas(
  corpora: Iterable<{ type: string; session: CivicAtlasSession }>,
  params: Record<string, unknown>,
) {
  const raw = String(params['q'] ?? '').trim();
  const type = String(params['type'] || raw.match(/\btype:([a-z]+)\b/i)?.[1] ||
    raw.match(/^([a-z]{2,6})\//i)?.[1] || '').toLowerCase();
  const range = raw.match(/\byear:(\d{4})(?:\.\.(\d{4}))?\b/i);
  const q = raw.replace(/\b(?:type:[a-z]+|year:\d{4}(?:\.\.\d{4})?)\b/gi, ' ').trim();
  const min = Number(params['yearMin'] || range?.[1] || 0);
  const max = Number(params['yearMax'] || range?.[2] || range?.[1] || 9999);
  const yearMin = Math.min(min, max), yearMax = Math.max(min, max);
  const limit = Math.max(1, Math.min(50, Number(params['limit']) || 35));
  const acts: L0ActSearchHit[] = [], sections: L1SectionSearchHit[] = [];
  const searchedCorpora: string[] = [], searchedSlices: string[] = [], failedCorpora: string[] = [];
  const hasTerms = tokenizeLegalText(q).length > 0;
  for (const corpus of corpora) {
    if (type && type !== corpus.type) continue;
    const { session } = corpus;
    try {
      if (params['mode'] !== 'fulltext') {
        // An input made entirely of stop words isn't a request to browse all titles.
        if (!q || hasTerms) acts.push(...session.searchActs(q, {
          limit, yearMin, yearMax, xmlOnly: Boolean(params['xmlOnly']),
        }));
        searchedCorpora.push(corpus.type);
      }
      if (params['mode'] !== 'acts' && hasTerms) {
        const sliceIds = session.getLoadedSliceIds().filter(id => session.hasSearchIndex(id) &&
          session.getSliceDescriptor(id)?.years.some(y => y >= yearMin && y <= yearMax));
        if (!sliceIds.length) continue;
        sections.push(...session.searchSections(q, { sliceIds, yearMin, yearMax, limit }));
        searchedSlices.push(...sliceIds);
      }
    } catch {
      failedCorpora.push(corpus.type);
    }
  }
  return { acts, sections, searchedCorpora, searchedSlices, failedCorpora };
}

// ---------------------------------------------------------------------------
// Headless CivicAtlasSession
// ---------------------------------------------------------------------------

export class CivicAtlasSession {
  readonly index: CivicAtlasIndexBlock;
  graph: CivicGraphBlock;
  readonly searchL0: CivicSearchL0Block;
  readonly rootSnapshotCid: string;
  private graphLoadedFlag: boolean;

  private readonly blocks = new Map<string, Uint8Array>();
  private readonly actById = new Map<string, CivicActIndexEntry>();
  private readonly sliceById = new Map<string, CivicSliceDescriptor>();
  private readonly loadedSlices = new Set<string>();
  private readonly sliceL1Index = new Map<string, CivicSearchL1Block>();
  private readonly inboundIndex = new Map<
    string,
    Array<{ sourceIdPath: string; edge: CompactGraphEdge }>
  >();

  private constructor(params: {
    rootSnapshotCid: string;
    index: CivicAtlasIndexBlock;
    graph: CivicGraphBlock | null;
    searchL0: CivicSearchL0Block;
    rootBlocks: readonly { cid: string; bytes: Uint8Array }[];
  }) {
    this.rootSnapshotCid = params.rootSnapshotCid;
    this.index = params.index;
    this.searchL0 = params.searchL0;
    this.graphLoadedFlag = params.graph !== null;
    this.graph = params.graph ?? {
      version: 1,
      type: CIVIC_BLOCK_TYPES.GRAPH,
      outbound: {},
      inboundCounts: {},
    };

    for (const blk of params.rootBlocks) {
      this.blocks.set(blk.cid, blk.bytes);
    }
    for (const act of this.index.acts) {
      this.actById.set(act.idPath, act);
    }
    for (const s of this.index.slices) {
      this.sliceById.set(s.sliceId, s);
    }

    if (params.graph) {
      this.rebuildInboundIndex();
    }
  }

  private rebuildInboundIndex(): void {
    this.inboundIndex.clear();
    for (const [sourceId, edges] of Object.entries(this.graph.outbound)) {
      for (const edge of edges) {
        const target = edge[0];
        let arr = this.inboundIndex.get(target);
        if (!arr) {
          arr = [];
          this.inboundIndex.set(target, arr);
        }
        arr.push({ sourceIdPath: sourceId, edge });
      }
    }
  }

  /**
   * Boot a `CivicAtlasSession` from verified `<corpusId>-index.car` bytes.
   * Supports both embedded graph blocks and lazy external `<corpusId>-graph.car`!
   */
  static async fromIndexCarBytes(
    indexCarBytes: Uint8Array,
    opts: { readonly verifyHashes?: boolean } = {},
  ): Promise<CivicAtlasSession> {
    const decoded = await decodeCarV1BrowserSafe(indexCarBytes, {
      verifyHashes: opts.verifyHashes ?? true,
    });
    const rootSnapCid = decoded.roots[0];
    if (!rootSnapCid) throw new Error("Index CAR has no root snapshot CID");

    let indexBlock: CivicAtlasIndexBlock | null = null;
    const byCid = new Map<string, Uint8Array>();
    for (const blk of decoded.blocks) {
      byCid.set(blk.cid, blk.bytes);
      if (blk.codec === CODEC_DAG_JSON) {
        try {
          const obj = JSON.parse(new TextDecoder().decode(blk.bytes)) as Record<string, unknown>;
          if (obj["type"] === CIVIC_BLOCK_TYPES.ATLAS_INDEX) {
            indexBlock = obj as unknown as CivicAtlasIndexBlock;
          }
        } catch {
          // ignore
        }
      }
    }
    if (!indexBlock) {
      throw new Error("Index CAR missing aesa-civic-atlas-index-v1 block");
    }

    const l0Raw = byCid.get(indexBlock.searchL0Cid);
    if (!l0Raw) {
      throw new Error("Index CAR missing L0 search block");
    }
    const graphRaw = byCid.get(indexBlock.graphBlockCid);

    return new CivicAtlasSession({
      rootSnapshotCid: rootSnapCid,
      index: indexBlock,
      graph: graphRaw ? (JSON.parse(new TextDecoder().decode(graphRaw)) as CivicGraphBlock) : null,
      searchL0: JSON.parse(new TextDecoder().decode(l0Raw)) as CivicSearchL0Block,
      rootBlocks: decoded.blocks,
    });
  }

  /** Separate slice state for a worker, sharing only the verified corpus index.
   * Never copy a hydrated slice into an independent cache entry. */
  forkIndex(): CivicAtlasSession {
    if (this.loadedSlices.size) throw Error('Fork from an index-only session');
    return new CivicAtlasSession({ rootSnapshotCid:this.rootSnapshotCid, index:this.index,
      searchL0:this.searchL0, graph:this.graphLoadedFlag ? this.graph : null,
      rootBlocks:Array.from(this.blocks, ([cid, bytes]) => ({ cid, bytes })) });
  }

  isGraphLoaded(): boolean {
    return this.graphLoadedFlag;
  }

  /**
   * Lazily hydrate & CID-verify an external `<corpusId>-graph.car` into this session.
   */
  async loadGraphCarBytes(
    graphCarBytes: Uint8Array,
    opts: { readonly verifyHashes?: boolean } = {},
  ): Promise<{ readonly edgeSources: number }> {
    const decoded = await decodeCarV1BrowserSafe(graphCarBytes, {
      verifyHashes: opts.verifyHashes ?? true,
    });
    const match = decoded.blocks.find((b) => b.cid === this.index.graphBlockCid);
    if (!match) {
      throw new Error(
        `Graph CAR missing expected graphBlockCid ${this.index.graphBlockCid}`,
      );
    }
    this.blocks.set(match.cid, match.bytes);
    this.graph = JSON.parse(new TextDecoder().decode(match.bytes)) as CivicGraphBlock;
    this.graphLoadedFlag = true;
    this.rebuildInboundIndex();
    return { edgeSources: Object.keys(this.graph.outbound).length };
  }

  /**
   * Hydrate & verify a slice CAR into this session (caches all section blocks + L1 BM25 index).
   */
  async loadSliceCarBytes(
    sliceId: string,
    sliceCarBytes: Uint8Array,
    opts: { readonly verifyHashes?: boolean; readonly verifyGrooves?: boolean } = {},
  ): Promise<{ readonly sliceId: string; readonly blocksLoaded: number; readonly sectionCount: number }> {
    const desc = this.sliceById.get(sliceId);
    if (!desc) throw new Error(`Unknown sliceId "${sliceId}" in atlas`);

    const decoded = await decodeCarV1BrowserSafe(sliceCarBytes, {
      verifyHashes: opts.verifyHashes ?? true,
    });
    if (decoded.roots[0] !== desc.rootSnapshotCid) {
      throw new Error(
        `Slice "${sliceId}" root mismatch: expected ${desc.rootSnapshotCid}, got ${decoded.roots[0] ?? "none"}`,
      );
    }

    const verifyGrooves = opts.verifyGrooves ?? false;
    for (const blk of decoded.blocks) {
      if (verifyGrooves && blk.codec === CODEC_RAW) {
        try {
          const m = deserializeMint(blk.bytes);
          if (!verifyMintGroove(m, { timeline: ROOT_TIMELINE }).consistent) {
            throw new Error(`Invalid Layer-0 groove on mint ${blk.cid}`);
          }
        } catch (err) {
          if (err instanceof Error && err.message.includes("Invalid Layer-0 groove")) throw err;
        }
      }
      this.blocks.set(blk.cid, blk.bytes);
    }

    const l1Raw = this.blocks.get(desc.searchL1Cid);
    if (l1Raw) {
      const l1 = JSON.parse(new TextDecoder().decode(l1Raw)) as CivicSearchL1Block;
      this.sliceL1Index.set(sliceId, l1);
    }
    this.loadedSlices.add(sliceId);

    return {
      sliceId,
      blocksLoaded: decoded.blocks.length,
      sectionCount: desc.sectionCount,
    };
  }

  isSliceLoaded(sliceId: string): boolean {
    return this.loadedSlices.has(sliceId);
  }

  getLoadedSliceIds(): string[] {
    return [...this.loadedSlices].sort();
  }

  getSliceDescriptor(sliceId: string): CivicSliceDescriptor | null {
    return this.sliceById.get(sliceId) ?? null;
  }

  getActEntry(idPath: string): CivicActIndexEntry | null {
    return this.actById.get(idPath) ?? null;
  }

  getBlock(cid: string): Uint8Array | null {
    return this.blocks.get(cid) ?? null;
  }

  getActVersion(idPath: string, variant: CivicVariant = "revised") {
    const act = this.actById.get(idPath);
    if (!act?.bundleCid || !act.sliceId || !this.isSliceLoaded(act.sliceId)) return null;
    const resolved = resolveActVersion((cid) => this.getBlock(cid), idPath, act.bundleCid, variant);
    return resolved && { act, ...resolved };
  }

  getActBundle(idPath: string, variant: CivicVariant = "revised"): CivicActBundleBlock | null {
    return this.getActVersion(idPath, variant)?.bundle ?? null;
  }

  prepareSliceProbe(sliceId: string) {
    const l1 = this.sliceL1Index.get(sliceId);
    if (!l1) throw Error('Missing L1 search index');
    return prepareL1Probe(l1);
  }

  hasSearchIndex(sliceId: string): boolean {
    return this.sliceL1Index.has(sliceId);
  }

  getSectionBlock(sectionBlockCid: string): CivicSectionBlock | null {
    const raw = this.blocks.get(sectionBlockCid);
    if (!raw) return null;
    return JSON.parse(new TextDecoder().decode(raw)) as CivicSectionBlock;
  }

  /**
   * Resolve a canonical clause URI (`ukpga/2024/22#section-48`) directly to its verified section block.
   */
  getSectionByCanonicalUri(canonicalUri: string, variant: CivicVariant = "revised") {
    const hashIdx = canonicalUri.indexOf("#");
    if (hashIdx <= 0) return null;
    const version = this.getActVersion(canonicalUri.slice(0, hashIdx), variant);
    if (!version) return null;
    const result = resolveSection((cid) => this.getBlock(cid), version.bundle, canonicalUri);
    return result && { ...version, ...result };
  }

  /**
   * Observe one section variant honestly: never returns an empty diff or silent deletion
   * when an Act, slice, variant bundle, or section block is unavailable or withheld.
   */
  observeSection(
    canonicalUri: string,
    variant: CivicVariant = "revised",
    opts: { readonly withheld?: boolean } = {},
  ): { readonly observation: SectionObservation; readonly bundle: CivicActBundleBlock | null } {
    const hashIdx = canonicalUri.indexOf("#");
    const actIdPath = hashIdx > 0 ? canonicalUri.slice(0, hashIdx) : canonicalUri;
    const corpusId = this.index.corpusId;
    const act = this.actById.get(actIdPath);
    if (!act) {
      return {
        observation: {
          status: "missing",
          variant,
          canonicalUri,
          actIdPath,
          corpusId,
          rootSnapshotCid: null,
          bundleCid: null,
          expectedSectionBlockCid: null,
          reason: opts.withheld ? "withheld" : "act_not_found",
          detail: opts.withheld
            ? `The ${variant} observation for ${canonicalUri} was explicitly withheld by caller scope.`
            : `No Act ${actIdPath} in ${corpusId}.`,
        },
        bundle: null,
      };
    }
    if (!act.sliceId || !act.bundleCid) {
      return {
        observation: {
          status: "missing",
          variant,
          canonicalUri,
          actIdPath,
          corpusId,
          rootSnapshotCid: null,
          bundleCid: null,
          expectedSectionBlockCid: null,
          reason: opts.withheld ? "withheld" : "act_not_xml",
          detail: opts.withheld
            ? `The ${variant} observation for ${canonicalUri} was explicitly withheld by caller scope.`
            : `Act ${actIdPath} has no XML bundle in ${corpusId}.`,
        },
        bundle: null,
      };
    }
    const sliceDesc = this.sliceById.get(act.sliceId);
    const rootSnapshotCid = sliceDesc?.rootSnapshotCid ?? null;
    if (opts.withheld) {
      return {
        observation: {
          status: "missing",
          variant,
          canonicalUri,
          actIdPath,
          corpusId,
          rootSnapshotCid,
          bundleCid: null,
          expectedSectionBlockCid: null,
          reason: "withheld",
          detail: `The ${variant} observation for ${canonicalUri} was explicitly withheld by caller scope.`,
        },
        bundle: null,
      };
    }
    if (!this.isSliceLoaded(act.sliceId)) {
      return {
        observation: {
          status: "missing",
          variant,
          canonicalUri,
          actIdPath,
          corpusId,
          rootSnapshotCid,
          bundleCid: variant === "revised" ? act.bundleCid : null,
          expectedSectionBlockCid: null,
          reason: "slice_not_loaded",
          detail: `Slice ${act.sliceId} is not loaded in this session.`,
        },
        bundle: null,
      };
    }
    return observeSectionFromLookup({
      lookup: (cid) => this.getBlock(cid),
      revisedBundleCid: act.bundleCid,
      canonicalUri,
      variant,
      corpusId,
      rootSnapshotCid,
    });
  }

  /**
   * Compare two variants of a canonical clause (default: `enacted` -> `revised`, single hop).
   * Preserves raw projections and emits explicit missing-input questions when either side is absent.
   */
  compareSectionVersions(
    canonicalUri: string,
    opts: {
      readonly from?: CivicVariant;
      readonly to?: CivicVariant;
      readonly withholdFrom?: boolean;
      readonly withholdTo?: boolean;
    } = {},
  ): RawSectionComparison {
    const fromVariant = opts.from ?? "enacted";
    const toVariant = opts.to ?? "revised";
    const fromObs = this.observeSection(canonicalUri, fromVariant, {
      withheld: opts.withholdFrom === true,
    });
    const toObs = this.observeSection(canonicalUri, toVariant, {
      withheld: opts.withholdTo === true,
    });
    return compareSectionObservationsRaw({
      from: fromObs.observation,
      to: toObs.observation,
      fromBundle: fromObs.bundle,
      toBundle: toObs.bundle,
    });
  }

  /**
   * Instant L0 Search across ALL Acts in the atlas (supports inline filters like `year:2020..2026`, `year:2024`).
   */
  searchActs(rawQuery: string, filter: ActSearchFilter = {}): L0ActSearchHit[] {
    const limit = filter.limit ?? 30;
    let yearMin = filter.yearMin;
    let yearMax = filter.yearMax;

    // Extract inline query operators (`year:2024`, `year:2020..2026`)
    const cleaned = rawQuery.replace(/\byear:(\d{4})(?:\.\.(\d{4}))?\b/gi, (_, a: string, b?: string) => {
      const y1 = parseInt(a, 10);
      const y2 = b ? parseInt(b, 10) : y1;
      yearMin = Math.min(y1, y2);
      yearMax = Math.max(y1, y2);
      return " ";
    });

    const tokens = tokenizeLegalText(cleaned);
    const scores = new Map<number, { score: number; matched: Set<string> }>();

    if (tokens.length === 0) {
      // Browse mode filtered by year/type/status
      const out: L0ActSearchHit[] = [];
      for (const act of this.index.acts) {
        if (yearMin !== undefined && act.year < yearMin) continue;
        if (yearMax !== undefined && act.year > yearMax) continue;
        if (filter.type && act.type !== filter.type) continue;
        if (filter.status && act.status !== filter.status) continue;
        if (filter.xmlOnly && act.bundleCid === null) continue;
        out.push({ act, score: act.year, matchedTerms: [] });
        if (out.length >= limit) break;
      }
      return out;
    }

    const postingKeys = Object.keys(this.searchL0.postings);

    for (const tok of tokens) {
      // Exact match
      const exact = this.searchL0.postings[tok];
      if (exact) {
        const idf = Math.log(1 + this.searchL0.docCount / (1 + exact.length));
        for (const docIdx of exact) {
          let st = scores.get(docIdx);
          if (!st) {
            st = { score: 0, matched: new Set() };
            scores.set(docIdx, st);
          }
          st.score += idf * 2.0;
          st.matched.add(tok);
        }
      } else if (tok.length >= 3) {
        // Prefix fallback for instant typeahead UX
        for (const k of postingKeys) {
          if (!k.startsWith(tok)) continue;
          const list = this.searchL0.postings[k]!;
          const idf = Math.log(1 + this.searchL0.docCount / (1 + list.length));
          for (const docIdx of list) {
            let st = scores.get(docIdx);
            if (!st) {
              st = { score: 0, matched: new Set() };
              scores.set(docIdx, st);
            }
            st.score += idf * 0.9;
            st.matched.add(k);
          }
        }
      }
    }

    const results: L0ActSearchHit[] = [];
    for (const [docIdx, st] of scores) {
      const act = this.index.acts[docIdx];
      if (!act) continue;
      if (yearMin !== undefined && act.year < yearMin) continue;
      if (yearMax !== undefined && act.year > yearMax) continue;
      if (filter.type && act.type !== filter.type) continue;
      if (filter.status && act.status !== filter.status) continue;
      if (filter.xmlOnly && act.bundleCid === null) continue;

      // Boost exact title/idPath hits & XML-backed acts over PDF-only shells
      let boost = st.matched.size === tokens.length ? 1.5 : 1.0;
      if (act.bundleCid !== null) boost *= 1.15;
      if (act.title.toLowerCase().includes(cleaned.trim().toLowerCase())) boost *= 1.8;

      results.push({
        act,
        score: Math.round(st.score * boost * 1000) / 1000,
        matchedTerms: [...st.matched],
      });
    }

    return results
      .sort((a, b) => (b.score !== a.score ? b.score - a.score : b.act.year - a.act.year))
      .slice(0, limit);
  }

  /**
   * Full-text BM25 search across all hydrated slice CARs (or a specific subset of `sliceIds`).
   */
  searchSections(
    query: string,
    opts: { readonly sliceIds?: readonly string[]; readonly limit?: number; readonly yearMin?: number; readonly yearMax?: number } = {},
  ): L1SectionSearchHit[] {
    const limit = opts.limit ?? 25;
    const targetSlices = opts.sliceIds ?? [...this.sliceL1Index.keys()];
    const queryTerms = tokenizeLegalText(query);
    const merged: L1SectionSearchHit[] = [];

    for (const sid of targetSlices) {
      const l1 = this.sliceL1Index.get(sid);
      if (!l1) continue;
      // Mixed-year shards must be filtered before truncating to the top hits.
      const inRange = (year: number) => year >= (opts.yearMin ?? 0) && year <= (opts.yearMax ?? 9999);
      const mixed = this.sliceById.get(sid)?.years.some(y => !inRange(y));
      const hits = queryL1SearchIndex(l1, query, mixed ? l1.docCount : limit);
      let count = 0;
      for (const h of hits) {
        if (!inRange(h.doc.year)) continue;
        if (++count > limit) break;
        const sec = this.getSectionBlock(h.doc.sectionBlockCid);
        const snippet = sec ? extractHighlightSnippet(sec.markdown, queryTerms, 220) : "";
        merged.push({
          sliceId: sid,
          doc: h.doc,
          score: h.score,
          snippet,
        });
      }
    }

    return merged.sort((a, b) => b.score - a.score).slice(0, limit);
  }

  /**
   * Bidirectional citation & amendment graph neighborhood for any Act (zero slice fetch required!).
   */
  getActGraph(actIdPath: string): ActGraphView {
    const outEdges = this.graph.outbound[actIdPath] ?? [];
    const inEdges = this.inboundIndex.get(actIdPath) ?? [];

    return {
      actIdPath,
      outbound: outEdges.map(([targetIdPath, targetSubRef, commentaryType, sourceSectionLocalId]) => ({
        targetIdPath,
        targetSubRef,
        commentaryType,
        sourceSectionLocalId,
        targetTitle: this.actById.get(targetIdPath)?.title ?? null,
      })),
      inbound: inEdges.map(({ sourceIdPath, edge }) => ({
        sourceIdPath,
        sourceTitle: this.actById.get(sourceIdPath)?.title ?? null,
        targetSubRef: edge[1],
        commentaryType: edge[2],
        sourceSectionLocalId: edge[3],
      })),
    };
  }

  /**
   * Export one clause, retaining the revised bundle as the bridge to an enacted sibling.
   * The expected root for independent verification is the slice, not the atlas index.
   */
  exportSectionReceiptCar(canonicalUri: string, variant: CivicVariant = "revised"): {
    readonly canonicalUri: string;
    readonly variant: CivicVariant;
    readonly rootSnapshotCid: string;
    readonly actMintCid: string;
    readonly bundleCid: string;
    readonly sectionBlockCid: string;
    readonly blockCount: number;
    readonly carBytes: Uint8Array;
  } {
    const resolved = this.getSectionByCanonicalUri(canonicalUri, variant);
    if (!resolved) {
      throw new Error(`Clause "${canonicalUri}" is not loaded in this session`);
    }
    const { act, sectionBlockCid } = resolved;
    if (!act.sliceId || !act.actMintCid || !act.bundleCid) {
      throw new Error(`Act "${act.idPath}" has no verifiable Layer-0/Layer-1 bundle`);
    }
    const sliceDesc = this.sliceById.get(act.sliceId);
    if (!sliceDesc) throw new Error(`Missing slice descriptor "${act.sliceId}"`);

    const snapBytes = this.blocks.get(sliceDesc.rootSnapshotCid);
    const mintBytes = this.blocks.get(act.actMintCid);
    const bundleBytes = this.blocks.get(act.bundleCid);
    const secBytes = this.blocks.get(sectionBlockCid);
    if (!snapBytes || !mintBytes || !bundleBytes || !secBytes) {
      throw new Error(`Incomplete blocks in memory for "${canonicalUri}"`);
    }

    // Verify Layer-0 Mint -> 36-byte AESA pointer -> ActBundle link before signing off on receipt
    const mint = deserializeMint(mintBytes);
    if (!verifyMintGroove(mint, { timeline: ROOT_TIMELINE }).consistent) {
      throw new Error(`Layer-0 groove verification failed for ${act.actMintCid}`);
    }
    if (mint.place.kind === "center" ||
        decodeMediaLeafPointer(bytesFromWord(mint.place.modelWord))?.manifestCid !== act.bundleCid) {
      throw new Error(`AESA pointer mismatch for ${act.idPath}`);
    }

    const receiptBlocks: Array<{ cid: string; bytes: Uint8Array }> = [
      { cid: sliceDesc.rootSnapshotCid, bytes: snapBytes },
      { cid: act.actMintCid, bytes: mintBytes },
      { cid: act.bundleCid, bytes: bundleBytes },
      { cid: sectionBlockCid, bytes: secBytes },
    ];
    if (variant === "enacted") {
      receiptBlocks.push({ cid: resolved.bundleCid, bytes: this.blocks.get(resolved.bundleCid)! });
    }
    if (act.anchorMintCid) {
      const anchorBytes = this.blocks.get(act.anchorMintCid);
      if (anchorBytes) receiptBlocks.push({ cid: act.anchorMintCid, bytes: anchorBytes });
    }

    const carBytes = encodeCarV1Minimal([sliceDesc.rootSnapshotCid], receiptBlocks);
    return {
      canonicalUri,
      variant,
      rootSnapshotCid: sliceDesc.rootSnapshotCid,
      actMintCid: act.actMintCid,
      bundleCid: resolved.bundleCid,
      sectionBlockCid,
      blockCount: receiptBlocks.length,
      carBytes,
    };
  }
}

function extractHighlightSnippet(markdown: string, queryTerms: readonly string[], maxLen: number): string {
  const clean = markdown.replace(/^#+\s*/gm, "").replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  const lower = clean.toLowerCase();
  let bestPos = -1;
  for (const term of queryTerms) {
    const idx = lower.indexOf(term);
    if (idx >= 0 && (bestPos < 0 || idx < bestPos)) {
      bestPos = idx;
    }
  }
  if (bestPos < 0) return clean.slice(0, maxLen) + "…";
  const start = Math.max(0, bestPos - Math.floor(maxLen * 0.35));
  const end = Math.min(clean.length, start + maxLen);
  return `${start > 0 ? "…" : ""}${clean.slice(start, end).trim()}${end < clean.length ? "…" : ""}`;
}
