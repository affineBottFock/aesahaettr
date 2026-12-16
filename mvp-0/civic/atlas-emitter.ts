/**
 * Streaming Sharded Civic Atlas CAR v1 Emitter (`civic/atlas-emitter.ts`).
 *
 * Converts crawled UK legislation (`data/uk/raw/.../*.xml.gz` + `catalog.jsonl` + `provenance.jsonl`)
 * into a standard, offline-verifiable, content-addressed **Sharded IPLD CAR v1 Atlas**:
 *   - `<corpusId>-index.car`       — Root Atlas CAR (< 1.5 MiB for all 3,267 UK Public General Acts):
 *       * Root WitnessSnapshot + Layer-0 Atlas Pointer Mint
 *       * `CivicAtlasIndexBlock` (all Acts + slice descriptors + slice SHA-256s)
 *       * `CivicGraphBlock` (global cross-statute citation & amendment adjacency graph)
 *       * `CivicSearchL0Block` (boot-time title/citation/defined-term index)
 *   - `slices/<sliceId>.car`       — Per-year (or per-decade for sparse historical years) CAR v1 shards:
 *       * Layer-0 groove-verified v4 Act Pointer Mints (`AESA` 36-byte pointer → `CivicActBundleBlock`)
 *       * Layer-0 human-readable Act Anchor Mints (`idPath | title | sha256:...`)
 *       * Per-Section `CivicSectionBlock`s (content-addressed CIDv1 for dedup & surgical receipts)
 *       * Pre-built `CivicSearchL1Block` BM25 inverted index (zero browser re-indexing lag)
 *       * Optional as-enacted bundles & optional raw XML chunks (`--include-raw-xml`)
 *   - `atlas-manifest.json` + `SHA256SUMS`
 *
 * Strictly preserves the frozen Layer-0 `core/` v0.4 boundary (zero modifications to `core/`).
 */

import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { gunzipSync } from "node:zlib";

import {
  type Alphabet,
  type Mint,
  PERIOD2_ALPHABET,
  alphabetFromPeriod,
  createMint,
  defaultCellBits,
  findEraNear,
  serializeMint,
  tunedLeafFromBytes,
  verifyMintGroove,
} from "../core/index.ts";
import { ROOT_TIMELINE, type TimelineBall } from "../core/time/index.ts";
import { decodeCarV1, encodeCarV1 } from "../storage/car.ts";
import { CODEC_RAW, computeCidV1, encodeDagJsonBlock } from "../storage/cid.ts";
import {
  DEFAULT_CHUNK_SIZE,
  encodeMediaLeafPointer,
} from "../storage/media.ts";
import { computeSpectralDigest } from "../storage/spectrum.ts";
import {
  type WitnessSnapshot,
  SNAPSHOT_SCHEMA_VERSION,
} from "../storage/dag.ts";
import { parseClmlXml, type ParsedUkLegislation } from "./clml-parser.ts";
import {
  type AtomFeedEntry,
  type ProvenanceRecord,
  loadProvenanceMap,
} from "./uk-fetcher.ts";
import {
  CIVIC_ATLAS_SCHEMA_VERSION,
  CIVIC_BLOCK_TYPES,
  type CivicActBundleBlock,
  type CivicActIndexEntry,
  type CivicActSectionRef,
  type CivicAtlasCatalog,
  type CivicAtlasCatalogEntry,
  type CivicAtlasHttpManifest,
  type CivicAtlasIndexBlock,
  type CivicGraphBlock,
  type CivicSearchL0Block,
  type CivicSearchL1Block,
  type CivicSectionBlock,
  type CivicSliceDescriptor,
  type CompactGraphEdge,
  buildL1SearchIndex,
  tokenizeLegalText,
} from "./atlas-types.ts";

export const ATLAS_EMITTER_VERSION = "0.2.0";

export type ShardStrategy = "auto" | "year" | "decade";

export const CANONICAL_UK_TYPE_ORDER: readonly string[] = [
  "ukpga", "uksi", "asp", "ssi", "nisr", "wsi",
  "nia", "nisi", "anaw", "asc", "mwa", "mnia",
  "ukcm", "aep", "aosp", "apgb", "apni", "aip",
];

let cachedCanonicalTypeSteps: Map<string, BaseStep> | null = null;

/**
 * Allocate canonical, globally collision-free Lavaurs coordinates for every UK legislation
 * type inside `Root M -> uk -> <type>`, regardless of whether types are emitted together or
 * independently into separate federated sub-corpora!
 */
export function getCanonicalUkTypeStep(typeCode: string): BaseStep {
  if (!cachedCanonicalTypeSteps) {
    cachedCanonicalTypeSteps = new Map<string, BaseStep>();
    const occupied = new Set<string>();
    for (const t of CANONICAL_UK_TYPE_ORDER) {
      cachedCanonicalTypeSteps.set(t, allocateCivicBaseStep(t, occupied));
    }
  }
  const existing = cachedCanonicalTypeSteps.get(typeCode);
  if (existing) return existing;
  // Unknown future type: allocate against the same occupied set
  const occupied = new Set<string>();
  for (const s of cachedCanonicalTypeSteps.values()) occupied.add(`${s.B0}:${s.B1}`);
  const allocated = allocateCivicBaseStep(typeCode, occupied);
  cachedCanonicalTypeSteps.set(typeCode, allocated);
  return allocated;
}

export const UK_TYPE_LABELS: Readonly<Record<string, string>> = {
  ukpga: "UK Public General Acts",
  uksi: "UK Statutory Instruments",
  asp: "Acts of the Scottish Parliament",
  ssi: "Scottish Statutory Instruments",
  nisr: "Northern Ireland Statutory Rules",
  wsi: "Wales Statutory Instruments",
  nia: "Acts of the Northern Ireland Assembly",
  nisi: "Northern Ireland Orders in Council",
  anaw: "Acts of the National Assembly for Wales",
  asc: "Acts of Senedd Cymru",
  mwa: "Measures of the National Assembly for Wales",
  mnia: "Measures of the Northern Ireland Assembly",
  ukcm: "Church of England Measures",
  aep: "Acts of the English Parliament",
  aosp: "Acts of the Old Scottish Parliament",
  apgb: "Acts of the Parliament of Great Britain",
  apni: "Acts of the Parliament of Northern Ireland",
  aip: "Acts of the Old Irish Parliament",
};

export interface EmitAtlasOptions {
  /** Input raw corpus directory created by `fetch:uk` (contains `catalog.jsonl`, `provenance.jsonl`, `raw/`). */
  readonly inDir: string;
  /** Output directory for emitted atlas CARs & manifest (e.g. `data/uk/atlas`). */
  readonly outDir: string;
  /** Legislation types to include (default: `["ukpga"]`). */
  readonly types?: readonly string[];
  /** Corpus identifier used for filenames (default derived from types, e.g. `"uk-ukpga"`). */
  readonly corpusId?: string;
  /** Optional inclusive min year filter. */
  readonly minYear?: number;
  /** Optional inclusive max year filter. */
  readonly maxYear?: number;
  /** Optional explicit year filter. */
  readonly years?: readonly number[];
  /** Sharding mode: `auto` = per-year >= 1988, per-decade < 1988 (default: `auto`). */
  readonly shardBy?: ShardStrategy;
  /**
   * Maximum XML acts per slice CAR (default: 180; 0 = unlimited).
   * Automatically splits dense years (e.g. `uksi-1996` with ~2,000 acts) into bounded
   * sub-shards (`uksi-1996-p01.car`, `uksi-1996-p02.car`, ...) so every single CAR stays fast
   * to fetch and verify in a browser Web Worker!
   */
  readonly maxSliceActs?: number;
  /**
   * Externalize `CivicGraphBlock` into a separate lazy-loaded `<corpusId>-graph.car` (default: false).
   * Cuts boot-time `<corpusId>-index.car` size by ~80-85% for large corpora!
   */
  readonly splitGraphCar?: boolean;
  /** Also chunk & store verbatim raw official XML bytes inside slice CARs (default: false). */
  readonly includeRawXml?: boolean;
  /** Verify every emitted CAR v1 round-trip immediately after writing (default: false). */
  readonly verify?: boolean;
  /** Optional fixed ISO timestamp for deterministic reproducible builds. */
  readonly deterministicTime?: string;
  /** Optional progress callback. */
  readonly onProgress?: (msg: string) => void;
}

export interface EmitAtlasResult {
  readonly corpusId: string;
  readonly outDir: string;
  readonly indexCarPath: string;
  readonly graphCarPath?: string;
  readonly manifestPath: string;
  readonly manifest: CivicAtlasHttpManifest;
  readonly slices: readonly CivicSliceDescriptor[];
  readonly elapsedMs: number;
}

// ---------------------------------------------------------------------------
// Deterministic Extended Lavaurs Catalog (Periods 3..8 + Period 2 = 235 slots)
// ---------------------------------------------------------------------------

interface BaseStep {
  readonly B0: string;
  readonly B1: string;
  readonly label: string;
}

let cachedExtendedCatalog: Array<{ period: number; alpha: Alphabet }> | null = null;

export function getExtendedLavaursCatalog(): readonly { period: number; alpha: Alphabet }[] {
  if (cachedExtendedCatalog) return cachedExtendedCatalog;
  const catalog: Array<{ period: number; alpha: Alphabet }> = [];
  for (let period = 3; period <= 8; period++) {
    for (let idx = 0; idx < 256; idx++) {
      try {
        catalog.push({ period, alpha: alphabetFromPeriod(period, idx) });
      } catch {
        break;
      }
    }
  }
  catalog.push({ period: 2, alpha: PERIOD2_ALPHABET });
  cachedExtendedCatalog = catalog;
  return catalog;
}

/**
 * Allocate a deterministic, collision-free Lavaurs root pair for `label` given already-occupied
 * sibling coordinates at the same nesting level.
 */
export function allocateCivicBaseStep(
  label: string,
  occupiedKeys: Set<string>,
): BaseStep {
  const catalog = getExtendedLavaursCatalog();
  const norm = label.trim().toLowerCase();

  let h = 0x811c9dc5;
  for (let i = 0; i < norm.length; i++) {
    h ^= norm.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }

  let chosen = catalog[h % catalog.length]!;
  for (let off = 0; off < catalog.length; off++) {
    const cand = catalog[(h + off) % catalog.length]!;
    const key = `${cand.alpha.B0}:${cand.alpha.B1}`;
    if (!occupiedKeys.has(key)) {
      chosen = cand;
      occupiedKeys.add(key);
      break;
    }
  }

  return {
    B0: chosen.alpha.B0,
    B1: chosen.alpha.B1,
    label: label.trim() || `P${chosen.period}`,
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function writeAtomic(filePath: string, data: Uint8Array | string): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 8)}`;
  writeFileSync(tmpPath, data);
  renameSync(tmpPath, filePath);
}

function readRawXmlBytes(filePath: string): Uint8Array {
  const buf = readFileSync(filePath);
  if (filePath.endsWith(".gz")) {
    return new Uint8Array(gunzipSync(buf));
  }
  return new Uint8Array(buf);
}

function loadCatalogEntries(catalogPath: string): AtomFeedEntry[] {
  if (!existsSync(catalogPath)) return [];
  const out: AtomFeedEntry[] = [];
  for (const line of readFileSync(catalogPath, "utf8").split("\n")) {
    const t = line.trim();
    if (!t) continue;
    try {
      out.push(JSON.parse(t) as AtomFeedEntry);
    } catch {
      // skip malformed line
    }
  }
  return out;
}

function mintLayer0Leaf(params: {
  readonly leafBytes: Uint8Array;
  readonly baseSteps: readonly BaseStep[];
  readonly pCursor: bigint;
  readonly timeline?: TimelineBall;
}): { readonly cid: string; readonly wire: Uint8Array; readonly mint: Mint; readonly nextP: bigint } {
  const timeline = params.timeline ?? ROOT_TIMELINE;
  const bases: Alphabet[] = params.baseSteps.map((s) => ({ B0: s.B0, B1: s.B1 }));
  const place = tunedLeafFromBytes(params.leafBytes, bases);
  const pStart = params.pCursor < 2n ? 2n : params.pCursor;
  const searchL = Math.max(defaultCellBits(pStart), 6);
  const era = findEraNear(place, pStart, { cellBits: searchL, timeline });
  if (!era) {
    throw new Error(`No matching prime era found starting at p=${pStart}`);
  }
  const mint = createMint({ p: era.cell.p, place });
  const check = verifyMintGroove(mint, { timeline });
  if (!check.consistent) {
    throw new Error(`Groove verification failed at p=${era.cell.p}`);
  }
  const wire = serializeMint(mint);
  const cid = computeCidV1(wire, CODEC_RAW);
  return { cid, wire, mint, nextP: era.cell.p + 1n };
}

function computeSliceId(type: string, year: number, strategy: ShardStrategy): string {
  if (year <= 0) return `${type}-undated`;
  if (strategy === "year") return `${type}-${year}`;
  if (strategy === "decade") {
    const dec = Math.floor(year / 10) * 10;
    return `${type}-${dec}s`;
  }
  // auto: per-year for modern XML-dense era (>= 1988), per-decade for sparse pre-1988 era
  if (year >= 1988) return `${type}-${year}`;
  const dec = Math.floor(year / 10) * 10;
  return `${type}-${dec}s`;
}

function buildActBlocks(params: {
  readonly parsed: ParsedUkLegislation;
  readonly prov: ProvenanceRecord;
  readonly rawXmlBytes: Uint8Array;
  readonly enactedBundleCid: string | null;
  readonly enactedXmlSha256: string | null;
  readonly includeRawXml: boolean;
  readonly addBlock: (cid: string, bytes: Uint8Array) => void;
}): {
  readonly bundleCid: string;
  readonly bundleBytes: Uint8Array;
  readonly bundle: CivicActBundleBlock;
  readonly l1Inputs: Array<{
    readonly canonicalUri: string;
    readonly actIdPath: string;
    readonly actTitle: string;
    readonly year: number;
    readonly sectionNumber: string;
    readonly sectionTitle: string;
    readonly sectionBlockCid: string;
    readonly plainText: string;
  }>;
} {
  const { parsed, prov, rawXmlBytes, enactedBundleCid, enactedXmlSha256, includeRawXml, addBlock } =
    params;

  const sectionRefs: CivicActSectionRef[] = [];
  const l1Inputs: Array<{
    readonly canonicalUri: string;
    readonly actIdPath: string;
    readonly actTitle: string;
    readonly year: number;
    readonly sectionNumber: string;
    readonly sectionTitle: string;
    readonly sectionBlockCid: string;
    readonly plainText: string;
  }> = [];

  for (const sec of parsed.sections) {
    const secBlock: CivicSectionBlock = {
      version: CIVIC_ATLAS_SCHEMA_VERSION,
      type: CIVIC_BLOCK_TYPES.SECTION,
      actIdPath: parsed.idPath,
      canonicalUri: sec.canonicalUri,
      localId: sec.localId,
      kind: sec.kind,
      number: sec.number,
      title: sec.title,
      partTitle: sec.partTitle,
      extent: sec.extent,
      startDate: sec.startDate,
      markdown: sec.markdown,
      commentaryRefs: sec.commentaryRefs,
      terms: sec.terms,
      directCitations: sec.directCitations,
      internalLinks: sec.internalLinks,
    };
    const encodedSec = encodeDagJsonBlock(secBlock);
    addBlock(encodedSec.cid, encodedSec.bytes);

    sectionRefs.push({
      canonicalUri: sec.canonicalUri,
      localId: sec.localId,
      kind: sec.kind,
      number: sec.number,
      title: sec.title,
      partTitle: sec.partTitle,
      extent: sec.extent,
      startDate: sec.startDate,
      sectionBlockCid: encodedSec.cid,
      byteLength: encodedSec.bytes.byteLength,
    });

    l1Inputs.push({
      canonicalUri: sec.canonicalUri,
      actIdPath: parsed.idPath,
      actTitle: parsed.title,
      year: parsed.year,
      sectionNumber: sec.number,
      sectionTitle: sec.title,
      sectionBlockCid: encodedSec.cid,
      plainText: sec.plainText,
    });
  }

  let rawXmlChunks: string[] | undefined;
  if (includeRawXml) {
    rawXmlChunks = [];
    for (let off = 0; off < rawXmlBytes.byteLength; off += DEFAULT_CHUNK_SIZE) {
      const slice = rawXmlBytes.subarray(off, Math.min(rawXmlBytes.byteLength, off + DEFAULT_CHUNK_SIZE));
      const cCid = computeCidV1(slice, CODEC_RAW);
      addBlock(cCid, slice);
      rawXmlChunks.push(cCid);
    }
  }

  const bundle: CivicActBundleBlock = {
    version: CIVIC_ATLAS_SCHEMA_VERSION,
    type: CIVIC_BLOCK_TYPES.ACT_BUNDLE,
    idPath: parsed.idPath,
    title: parsed.title,
    longTitle: parsed.longTitle,
    typeCode: parsed.type,
    year: parsed.year,
    number: parsed.number,
    status: parsed.status,
    extent: parsed.extent,
    enactmentDate: parsed.enactmentDate,
    validDate: parsed.validDate,
    modifiedDate: parsed.modifiedDate,
    isbn: parsed.isbn,
    versions: parsed.versions,
    provenance: {
      sourceUrl: prov.sourceUrl,
      rawXmlSha256: prov.rawXmlSha256 ?? sha256Hex(rawXmlBytes),
      rawXmlBytes: rawXmlBytes.byteLength,
      lastModified: prov.lastModified,
      feedUpdated: prov.feedUpdated,
      fetchedAt: prov.fetchedAt,
      enactedXmlSha256,
    },
    sections: sectionRefs,
    enactedBundleCid,
    commentaries: parsed.commentaries,
    citationEdges: parsed.citationEdges,
    definedTerms: parsed.definedTerms,
    ...(rawXmlChunks !== undefined ? { rawXmlChunks } : {}),
  };

  const encodedBundle = encodeDagJsonBlock(bundle);
  addBlock(encodedBundle.cid, encodedBundle.bytes);

  return {
    bundleCid: encodedBundle.cid,
    bundleBytes: encodedBundle.bytes,
    bundle,
    l1Inputs,
  };
}

// ---------------------------------------------------------------------------
// Main Streaming Sharded CAR Emitter
// ---------------------------------------------------------------------------

export function emitUkShardedAtlas(opts: EmitAtlasOptions): EmitAtlasResult {
  const startedAt = Date.now();
  const types = opts.types && opts.types.length > 0 ? [...opts.types] : ["ukpga"];
  const typeSet = new Set(types);
  const corpusId = opts.corpusId ?? `uk-${types.join("-")}`;
  const shardBy: ShardStrategy = opts.shardBy ?? "auto";
  const maxSliceActs = opts.maxSliceActs === undefined ? 180 : Math.max(0, Math.floor(opts.maxSliceActs));
  const splitGraphCar = opts.splitGraphCar ?? false;
  const includeRawXml = opts.includeRawXml ?? false;
  const verify = opts.verify ?? false;
  const generatedAt = opts.deterministicTime ?? new Date().toISOString();
  const onProgress = opts.onProgress;

  const inDir = opts.inDir;
  const outDir = opts.outDir;
  const slicesDir = join(outDir, "slices");
  mkdirSync(slicesDir, { recursive: true });

  // 1. Load provenance + catalog
  const provMap = loadProvenanceMap(join(inDir, "provenance.jsonl"));
  const catalogEntries = loadCatalogEntries(join(inDir, "catalog.jsonl"));
  const catalogById = new Map<string, AtomFeedEntry>();
  for (const e of catalogEntries) catalogById.set(e.idPath, e);

  // Merge all candidate items from both catalog and provenance (in case crawl is still running!)
  const yearSet = opts.years && opts.years.length > 0 ? new Set(opts.years) : null;

  interface CandidateAct {
    readonly idPath: string;
    readonly slug: string;
    readonly type: string;
    readonly year: number;
    readonly number: string;
    readonly title: string;
    readonly sourceUrl: string;
    readonly revisedProv: ProvenanceRecord | null;
    readonly enactedProv: ProvenanceRecord | null;
  }

  const candidateMap = new Map<string, CandidateAct>();

  // Seed from provenance first (guaranteed fetched state)
  for (const rec of provMap.values()) {
    if (!typeSet.has(rec.type)) continue;
    if (yearSet && !yearSet.has(rec.year)) continue;
    if (opts.minYear !== undefined && rec.year < opts.minYear) continue;
    if (opts.maxYear !== undefined && rec.year > opts.maxYear) continue;

    const existing = candidateMap.get(rec.idPath);
    if (!existing) {
      candidateMap.set(rec.idPath, {
        idPath: rec.idPath,
        slug: rec.slug,
        type: rec.type,
        year: rec.year,
        number: rec.number,
        title: rec.title,
        sourceUrl: rec.sourceUrl,
        revisedProv: rec.variant === "revised" ? rec : null,
        enactedProv: rec.variant === "enacted" ? rec : null,
      });
    } else {
      candidateMap.set(rec.idPath, {
        ...existing,
        revisedProv: rec.variant === "revised" ? rec : existing.revisedProv,
        enactedProv: rec.variant === "enacted" ? rec : existing.enactedProv,
      });
    }
  }

  // Fill in PDF-only / not-yet-fetched catalog items if within the requested range
  for (const e of catalogEntries) {
    if (!typeSet.has(e.type)) continue;
    if (yearSet && !yearSet.has(e.year)) continue;
    if (opts.minYear !== undefined && e.year < opts.minYear) continue;
    if (opts.maxYear !== undefined && e.year > opts.maxYear) continue;
    if (candidateMap.has(e.idPath)) continue;

    // Only include catalog entries that are explicitly PDF-only (skip un-fetched XML items from an in-progress crawl)
    if (!e.hasXmlAdvertised && e.pdfUrl) {
      candidateMap.set(e.idPath, {
        idPath: e.idPath,
        slug: e.slug,
        type: e.type,
        year: e.year,
        number: e.number,
        title: e.title,
        sourceUrl: e.pdfUrl,
        revisedProv: null,
        enactedProv: null,
      });
    }
  }

  const allCandidates = [...candidateMap.values()].sort((a, b) =>
    a.type !== b.type
      ? a.type.localeCompare(b.type)
      : b.year !== a.year
        ? b.year - a.year
        : a.idPath.localeCompare(b.idPath),
  );

  onProgress?.(
    `[atlas] discovered ${allCandidates.length.toLocaleString()} candidates for types=[${types.join(",")}]`,
  );

  // 2. Partition XML-backed acts into bounded shards; keep PDF-only entries for the L0 index
  const rawShardGroups = new Map<string, CandidateAct[]>();
  const globalYearCounts = new Map<string, number>(); // `${type}/${year}` -> total XML acts in that year
  const pdfOnlyCandidates: CandidateAct[] = [];

  for (const cand of allCandidates) {
    const rev = cand.revisedProv;
    const hasLocalXml =
      rev !== null &&
      rev.status === "ok" &&
      rev.localRelPath !== null &&
      existsSync(join(inDir, rev.localRelPath));

    if (hasLocalXml) {
      const baseSliceId = computeSliceId(cand.type, cand.year, shardBy);
      let grp = rawShardGroups.get(baseSliceId);
      if (!grp) {
        grp = [];
        rawShardGroups.set(baseSliceId, grp);
      }
      grp.push(cand);
      const yk = `${cand.type}/${cand.year}`;
      globalYearCounts.set(yk, (globalYearCounts.get(yk) ?? 0) + 1);
    } else if (
      (rev && rev.status === "pdf-only") ||
      (!rev && catalogById.get(cand.idPath)?.pdfUrl)
    ) {
      pdfOnlyCandidates.push(cand);
    }
  }

  // Split any oversized shard (> maxSliceActs) into deterministic sub-shards (`<base>-p01`, `-p02`, ...)
  const shardGroups = new Map<string, CandidateAct[]>();
  for (const [baseSliceId, grp] of rawShardGroups.entries()) {
    grp.sort((a, b) => a.idPath.localeCompare(b.idPath));
    if (maxSliceActs > 0 && grp.length > maxSliceActs) {
      let part = 1;
      for (let off = 0; off < grp.length; off += maxSliceActs) {
        const subId = `${baseSliceId}-p${String(part).padStart(2, "0")}`;
        shardGroups.set(subId, grp.slice(off, off + maxSliceActs));
        part++;
      }
    } else {
      shardGroups.set(baseSliceId, grp);
    }
  }

  // Sort shard IDs descending (newest laws first)
  const sortedSliceIds = [...shardGroups.keys()].sort((a, b) => b.localeCompare(a));

  // 3. Shared deterministic coordinate registry across hierarchy levels
  //    Shared across ALL sub-shards so acts within the same year/bucket never collide!
  const occupiedL1 = new Set<string>();
  const ukStep = allocateCivicBaseStep("uk", occupiedL1);

  function getTypeStep(t: string): BaseStep {
    return getCanonicalUkTypeStep(t);
  }

  const decadeStepMaps = new Map<string, { occupied: Set<string>; steps: Map<string, BaseStep> }>();
  function getDecadeStep(type: string, decadeLabel: string): BaseStep {
    let bucket = decadeStepMaps.get(type);
    if (!bucket) {
      bucket = { occupied: new Set(), steps: new Map() };
      decadeStepMaps.set(type, bucket);
    }
    let s = bucket.steps.get(decadeLabel);
    if (!s) {
      s = allocateCivicBaseStep(decadeLabel, bucket.occupied);
      bucket.steps.set(decadeLabel, s);
    }
    return s;
  }

  const yearStepMaps = new Map<string, { occupied: Set<string>; steps: Map<string, BaseStep> }>();
  function getYearStep(type: string, decadeLabel: string, yearLabel: string): BaseStep {
    const key = `${type}/${decadeLabel}`;
    let bucket = yearStepMaps.get(key);
    if (!bucket) {
      bucket = { occupied: new Set(), steps: new Map() };
      yearStepMaps.set(key, bucket);
    }
    let s = bucket.steps.get(yearLabel);
    if (!s) {
      s = allocateCivicBaseStep(yearLabel, bucket.occupied);
      bucket.steps.set(yearLabel, s);
    }
    return s;
  }

  const actOccupiedByParent = new Map<string, Set<string>>();
  const bucketOccupiedByYear = new Map<string, { occupied: Set<string>; steps: Map<string, BaseStep> }>();

  // Accumulators for the Root Atlas Index CAR
  const sliceDescriptors: CivicSliceDescriptor[] = [];
  const actIndexEntries: CivicActIndexEntry[] = [];
  const outboundGraph: Record<string, CompactGraphEdge[]> = {};
  const inboundCounts: Record<string, number> = {};
  const l0TermTokens = new Map<string, Set<number>>(); // term -> set of actIndexEntries indices

  let totalSections = 0;
  let totalCitationEdges = 0;
  let totalRawXmlBytes = 0;
  let totalSliceCarBytes = 0;
  const sha256Lines: string[] = [];

  // 4. Stream through one shard at a time — emit CAR, free memory immediately!
  for (let si = 0; si < sortedSliceIds.length; si++) {
    const sliceId = sortedSliceIds[si]!;
    const group = shardGroups.get(sliceId)!;
    group.sort((a, b) => a.idPath.localeCompare(b.idPath));

    const shardBlocks: Array<{ cid: string; bytes: Uint8Array }> = [];
    const seenBlockCids = new Set<string>();
    const addBlock = (cid: string, bytes: Uint8Array) => {
      if (seenBlockCids.has(cid)) return;
      seenBlockCids.add(cid);
      shardBlocks.push({ cid, bytes });
    };

    const shardMintCids: string[] = [];
    const shardMints: Mint[] = [];
    const shardL1Inputs: Array<{
      readonly canonicalUri: string;
      readonly actIdPath: string;
      readonly actTitle: string;
      readonly year: number;
      readonly sectionNumber: string;
      readonly sectionTitle: string;
      readonly sectionBlockCid: string;
      readonly plainText: string;
    }> = [];

    const yearSetInSlice = new Set<number>();

    let pCursor = 1009n;
    let sliceSectionCount = 0;
    let sliceActCount = 0;

    for (const cand of group) {
      const revProv = cand.revisedProv!;
      const revAbsPath = join(inDir, revProv.localRelPath!);
      const rawXmlBytes = readRawXmlBytes(revAbsPath);
      const rawXmlText = new TextDecoder().decode(rawXmlBytes);
      const parsed = parseClmlXml(rawXmlText);

      // Optional as-enacted sibling bundle
      let enactedBundleCid: string | null = null;
      let enactedXmlSha256: string | null = null;
      if (
        cand.enactedProv &&
        cand.enactedProv.status === "ok" &&
        cand.enactedProv.localRelPath
      ) {
        const enAbsPath = join(inDir, cand.enactedProv.localRelPath);
        if (existsSync(enAbsPath)) {
          const enBytes = readRawXmlBytes(enAbsPath);
          const enParsed = parseClmlXml(new TextDecoder().decode(enBytes));
          enactedXmlSha256 = cand.enactedProv.rawXmlSha256 ?? sha256Hex(enBytes);
          const enBuilt = buildActBlocks({
            parsed: enParsed,
            prov: cand.enactedProv,
            rawXmlBytes: enBytes,
            enactedBundleCid: null,
            enactedXmlSha256: null,
            includeRawXml: false,
            addBlock,
          });
          enactedBundleCid = enBuilt.bundleCid;
        }
      }

      const built = buildActBlocks({
        parsed,
        prov: revProv,
        rawXmlBytes,
        enactedBundleCid,
        enactedXmlSha256,
        includeRawXml,
        addBlock,
      });

      // Deterministic Mandelbrot base path: Root M -> uk -> <type> -> <decade> -> <year> [-> bucket] -> <slug>
      const decNum = cand.year > 0 ? Math.floor(cand.year / 10) * 10 : 0;
      const decadeLabel = cand.year > 0 ? `${decNum}s` : "undated";
      const yearLabel = cand.year > 0 ? String(cand.year) : "undated";

      const tStep = getTypeStep(cand.type);
      const dStep = getDecadeStep(cand.type, decadeLabel);
      const yStep = getYearStep(cand.type, decadeLabel, yearLabel);

      const baseSteps: BaseStep[] = [ukStep, tStep, dStep, yStep];
      let parentKey = `${cand.type}/${decadeLabel}/${yearLabel}`;

      if ((globalYearCounts.get(`${cand.type}/${cand.year}`) ?? 0) > 200) {
        const numVal = parseInt(cand.number, 10) || 0;
        const bStart = Math.floor(Math.max(0, numVal - 1) / 100) * 100 + 1;
        const bucketLabel = `c${String(bStart).padStart(4, "0")}-${String(bStart + 99).padStart(4, "0")}`;
        let bReg = bucketOccupiedByYear.get(parentKey);
        if (!bReg) {
          bReg = { occupied: new Set(), steps: new Map() };
          bucketOccupiedByYear.set(parentKey, bReg);
        }
        let bStep = bReg.steps.get(bucketLabel);
        if (!bStep) {
          bStep = allocateCivicBaseStep(bucketLabel, bReg.occupied);
          bReg.steps.set(bucketLabel, bStep);
        }
        baseSteps.push(bStep);
        parentKey = `${parentKey}/${bucketLabel}`;
      }

      let actOccupied = actOccupiedByParent.get(parentKey);
      if (!actOccupied) {
        actOccupied = new Set<string>();
        actOccupiedByParent.set(parentKey, actOccupied);
      }
      const actStep = allocateCivicBaseStep(cand.slug, actOccupied);
      baseSteps.push(actStep);

      // Layer-0 Mint #1: 36-byte AESA bundle pointer leaf
      const ptrLeaf = encodeMediaLeafPointer(built.bundleBytes);
      const ptrMint = mintLayer0Leaf({ leafBytes: ptrLeaf, baseSteps, pCursor });
      pCursor = ptrMint.nextP;
      addBlock(ptrMint.cid, ptrMint.wire);
      shardMintCids.push(ptrMint.cid);
      shardMints.push(ptrMint.mint);

      // Layer-0 Mint #2: Human-readable UTF-8 anchor star (works even in bare Layer-0 viewer)
      const anchorText = `${parsed.idPath} | ${parsed.title} | sections:${parsed.sections.length} | sha256:${built.bundle.provenance.rawXmlSha256}`;
      const anchorLeaf = new TextEncoder().encode(anchorText);
      const anchorMint = mintLayer0Leaf({ leafBytes: anchorLeaf, baseSteps, pCursor });
      pCursor = anchorMint.nextP;
      addBlock(anchorMint.cid, anchorMint.wire);
      shardMintCids.push(anchorMint.cid);
      shardMints.push(anchorMint.mint);

      shardL1Inputs.push(...built.l1Inputs);
      yearSetInSlice.add(cand.year);
      sliceSectionCount += parsed.sections.length;
      sliceActCount++;
      totalSections += parsed.sections.length;
      totalRawXmlBytes += rawXmlBytes.byteLength;

      // Record global citation graph edges (deduplicated per act on [target, subRef, commentaryType, srcLocal])
      const compactEdges: CompactGraphEdge[] = [];
      const seenEdges = new Set<string>();
      for (const edge of parsed.citationEdges) {
        const srcLocal = edge.sourceSectionUri
          ? edge.sourceSectionUri.slice(edge.sourceSectionUri.indexOf("#") + 1)
          : null;
        const edgeKey = `${edge.targetIdPath}|${edge.targetSubRef ?? ""}|${edge.commentaryType ?? ""}|${srcLocal ?? ""}`;
        if (seenEdges.has(edgeKey)) continue;
        seenEdges.add(edgeKey);
        compactEdges.push([
          edge.targetIdPath,
          edge.targetSubRef,
          edge.commentaryType,
          srcLocal,
        ]);
        inboundCounts[edge.targetIdPath] = (inboundCounts[edge.targetIdPath] ?? 0) + 1;
      }
      if (compactEdges.length > 0) {
        outboundGraph[parsed.idPath] = compactEdges;
        totalCitationEdges += compactEdges.length;
      }

      // Add Act to L0 index & tokenize for L0 boot-time search
      const docIdx = actIndexEntries.length;
      actIndexEntries.push({
        idPath: parsed.idPath,
        slug: cand.slug,
        type: parsed.type,
        year: parsed.year,
        number: parsed.number,
        title: parsed.title,
        status: parsed.status,
        extent: parsed.extent,
        enactmentDate: parsed.enactmentDate,
        validDate: parsed.validDate,
        sectionCount: parsed.sections.length,
        citationCount: parsed.citationEdges.length,
        sliceId,
        rawXmlSha256: built.bundle.provenance.rawXmlSha256,
        sourceUrl: revProv.sourceUrl,
        actMintCid: ptrMint.cid,
        anchorMintCid: anchorMint.cid,
        bundleCid: built.bundleCid,
        baseCoords: baseSteps.map((s) => `${s.B0}:${s.B1}`),
      });

      const l0Text = `${parsed.title} ${parsed.idPath} ${parsed.year} ${parsed.number} ${parsed.definedTerms.slice(0, 40).join(" ")}`;
      for (const tok of tokenizeLegalText(l0Text)) {
        let set = l0TermTokens.get(tok);
        if (!set) {
          set = new Set<number>();
          l0TermTokens.set(tok, set);
        }
        set.add(docIdx);
      }
    }

    // Build pre-computed L1 BM25 search index block for this slice
    const searchL1: CivicSearchL1Block = buildL1SearchIndex(sliceId, shardL1Inputs);
    const encodedSearchL1 = encodeDagJsonBlock(searchL1);
    addBlock(encodedSearchL1.cid, encodedSearchL1.bytes);

    // Check if an earlier slice CAR exists so we can causally chain `prevCIDs`
    const sliceRelPath = `slices/${sliceId}.car`;
    const sliceAbsPath = join(outDir, sliceRelPath);
    const prevCIDs: string[] = [];
    if (existsSync(sliceAbsPath)) {
      try {
        const prevDecoded = decodeCarV1(new Uint8Array(readFileSync(sliceAbsPath)), {
          verifyHashes: false,
        });
        for (const r of prevDecoded.roots) prevCIDs.push(r);
      } catch {
        // ignore unreadable prior slice
      }
    }

    const sliceSnap: WitnessSnapshot = {
      version: SNAPSHOT_SCHEMA_VERSION,
      trigger: "checkpoint",
      workspace: corpusId,
      createdAt: generatedAt,
      prevCIDs: prevCIDs.sort(),
      mintCIDs: shardMintCids,
      spectrum: computeSpectralDigest(shardMints),
      note: `civic-slice:${sliceId}|acts:${sliceActCount}|sections:${sliceSectionCount}|searchL1:${encodedSearchL1.cid}`,
    };
    const encodedSnap = encodeDagJsonBlock(sliceSnap);
    addBlock(encodedSnap.cid, encodedSnap.bytes);

    const carBytes = encodeCarV1([encodedSnap.cid], shardBlocks);
    writeAtomic(sliceAbsPath, carBytes);

    if (verify) {
      const dec = decodeCarV1(carBytes, { verifyHashes: true });
      if (dec.roots[0] !== encodedSnap.cid) {
        throw new Error(`Slice ${sliceId} round-trip root mismatch`);
      }
    }

    const carSha = sha256Hex(carBytes);
    totalSliceCarBytes += carBytes.byteLength;
    sha256Lines.push(`${carSha}  ${sliceRelPath}`);

    sliceDescriptors.push({
      sliceId,
      filename: sliceRelPath,
      type: group[0]!.type,
      years: [...yearSetInSlice].sort((a, b) => b - a),
      actCount: sliceActCount,
      sectionCount: sliceSectionCount,
      carBytes: carBytes.byteLength,
      carSha256: carSha,
      rootSnapshotCid: encodedSnap.cid,
      searchL1Cid: encodedSearchL1.cid,
    });

    onProgress?.(
      `[atlas] slice ${si + 1}/${sortedSliceIds.length} ${sliceId}: ${sliceActCount} acts, ${sliceSectionCount} sections → ${(carBytes.byteLength / (1024 * 1024)).toFixed(2)} MiB (${shardBlocks.length} blocks)`,
    );
  }

  // 5. Append PDF-only catalog entries into L0 index so nothing is silently omitted
  for (const cand of pdfOnlyCandidates) {
    const docIdx = actIndexEntries.length;
    actIndexEntries.push({
      idPath: cand.idPath,
      slug: cand.slug,
      type: cand.type,
      year: cand.year,
      number: cand.number,
      title: cand.title,
      status: "pdf-only",
      extent: null,
      enactmentDate: null,
      validDate: null,
      sectionCount: 0,
      citationCount: 0,
      sliceId: null,
      rawXmlSha256: null,
      sourceUrl: cand.sourceUrl,
      actMintCid: null,
      anchorMintCid: null,
      bundleCid: null,
      baseCoords: [],
    });
    for (const tok of tokenizeLegalText(`${cand.title} ${cand.idPath} ${cand.year} ${cand.number}`)) {
      let set = l0TermTokens.get(tok);
      if (!set) {
        set = new Set<number>();
        l0TermTokens.set(tok, set);
      }
      set.add(docIdx);
    }
  }

  // 6. Emit Root Atlas CAR (`<corpusId>-index.car`)
  const rootBlocks: Array<{ cid: string; bytes: Uint8Array }> = [];
  const pushRootBlock = (cid: string, bytes: Uint8Array) => {
    rootBlocks.push({ cid, bytes });
  };

  // 6a. Global citation/amendment graph block
  const sortedOutbound: Record<string, CompactGraphEdge[]> = {};
  for (const k of Object.keys(outboundGraph).sort()) {
    sortedOutbound[k] = outboundGraph[k]!;
  }
  const sortedInbound: Record<string, number> = {};
  for (const k of Object.keys(inboundCounts).sort()) {
    sortedInbound[k] = inboundCounts[k]!;
  }
  const graphBlock: CivicGraphBlock = {
    version: CIVIC_ATLAS_SCHEMA_VERSION,
    type: CIVIC_BLOCK_TYPES.GRAPH,
    outbound: sortedOutbound,
    inboundCounts: sortedInbound,
  };
  const encodedGraph = encodeDagJsonBlock(graphBlock);
  let graphCarFilename: string | undefined;
  let graphCarPath: string | undefined;
  let graphCarSha256: string | undefined;
  let graphCarBytesLen: number | undefined;

  if (splitGraphCar) {
    graphCarFilename = `${corpusId}-graph.car`;
    graphCarPath = join(outDir, graphCarFilename);
    const graphCarBytes = encodeCarV1([encodedGraph.cid], [
      { cid: encodedGraph.cid, bytes: encodedGraph.bytes },
    ]);
    writeAtomic(graphCarPath, graphCarBytes);
    if (verify) {
      const decG = decodeCarV1(graphCarBytes, { verifyHashes: true });
      if (decG.roots[0] !== encodedGraph.cid) {
        throw new Error("External graph CAR round-trip verification failed");
      }
    }
    graphCarSha256 = sha256Hex(graphCarBytes);
    graphCarBytesLen = graphCarBytes.byteLength;
    sha256Lines.unshift(`${graphCarSha256}  ${graphCarFilename}`);
  } else {
    pushRootBlock(encodedGraph.cid, encodedGraph.bytes);
  }

  // 6b. Boot-time L0 title/citation/term search block
  const l0Postings: Record<string, number[]> = {};
  for (const tok of [...l0TermTokens.keys()].sort()) {
    l0Postings[tok] = [...l0TermTokens.get(tok)!].sort((a, b) => a - b);
  }
  const searchL0Block: CivicSearchL0Block = {
    version: CIVIC_ATLAS_SCHEMA_VERSION,
    type: CIVIC_BLOCK_TYPES.SEARCH_L0,
    docCount: actIndexEntries.length,
    docIds: actIndexEntries.map((a) => a.idPath),
    postings: l0Postings,
  };
  const encodedSearchL0 = encodeDagJsonBlock(searchL0Block);
  pushRootBlock(encodedSearchL0.cid, encodedSearchL0.bytes);

  // 6c. Root CivicAtlasIndexBlock
  const xmlActCount = actIndexEntries.length - pdfOnlyCandidates.length;
  const indexBlock: CivicAtlasIndexBlock = {
    version: CIVIC_ATLAS_SCHEMA_VERSION,
    type: CIVIC_BLOCK_TYPES.ATLAS_INDEX,
    jurisdiction: "uk",
    corpusId,
    generatedAt,
    emitterVersion: ATLAS_EMITTER_VERSION,
    totals: {
      acts: actIndexEntries.length,
      xmlActs: xmlActCount,
      pdfOnlyActs: pdfOnlyCandidates.length,
      sections: totalSections,
      citationEdges: totalCitationEdges,
      slices: sliceDescriptors.length,
      totalRawXmlBytes,
      totalSliceCarBytes,
    },
    slices: sliceDescriptors,
    acts: actIndexEntries,
    graphBlockCid: encodedGraph.cid,
    searchL0Cid: encodedSearchL0.cid,
  };
  const encodedIndex = encodeDagJsonBlock(indexBlock);
  pushRootBlock(encodedIndex.cid, encodedIndex.bytes);

  // 6d. Layer-0 Atlas Root Pointer Mint (`Root M -> uk -> <corpusId>`)
  const corpusStep = allocateCivicBaseStep(corpusId, new Set<string>());
  const atlasRootMint = mintLayer0Leaf({
    leafBytes: encodeMediaLeafPointer(encodedIndex.bytes),
    baseSteps: [ukStep, corpusStep],
    pCursor: 1009n,
  });
  pushRootBlock(atlasRootMint.cid, atlasRootMint.wire);

  // 6e. Root WitnessSnapshot
  const indexCarFilename = `${corpusId}-index.car`;
  const indexCarPath = join(outDir, indexCarFilename);
  const rootPrevCIDs: string[] = [];
  if (existsSync(indexCarPath)) {
    try {
      const prev = decodeCarV1(new Uint8Array(readFileSync(indexCarPath)), { verifyHashes: false });
      for (const r of prev.roots) rootPrevCIDs.push(r);
    } catch {
      // ignore
    }
  }

  const rootSnap: WitnessSnapshot = {
    version: SNAPSHOT_SCHEMA_VERSION,
    trigger: "checkpoint",
    workspace: corpusId,
    createdAt: generatedAt,
    prevCIDs: rootPrevCIDs.sort(),
    mintCIDs: [atlasRootMint.cid],
    spectrum: computeSpectralDigest([atlasRootMint.mint]),
    note: `civic-atlas:${corpusId}|index:${encodedIndex.cid}|graph:${encodedGraph.cid}|searchL0:${encodedSearchL0.cid}`,
  };
  const encodedRootSnap = encodeDagJsonBlock(rootSnap);
  pushRootBlock(encodedRootSnap.cid, encodedRootSnap.bytes);

  const indexCarBytes = encodeCarV1([encodedRootSnap.cid], rootBlocks);
  writeAtomic(indexCarPath, indexCarBytes);

  if (verify) {
    const dec = decodeCarV1(indexCarBytes, { verifyHashes: true });
    if (dec.roots[0] !== encodedRootSnap.cid) {
      throw new Error("Root atlas CAR round-trip verification failed");
    }
  }

  const indexCarSha256 = sha256Hex(indexCarBytes);
  sha256Lines.unshift(`${indexCarSha256}  ${indexCarFilename}`);

  // 7. Write tiny HTTP bootstrap manifest + SHA256SUMS
  const manifest: CivicAtlasHttpManifest = {
    version: CIVIC_ATLAS_SCHEMA_VERSION,
    corpusId,
    jurisdiction: "uk",
    generatedAt,
    indexCarFilename,
    indexCarSha256,
    indexCarBytes: indexCarBytes.byteLength,
    ...(graphCarFilename !== undefined && graphCarSha256 !== undefined && graphCarBytesLen !== undefined
      ? {
          graphCarFilename,
          graphCarSha256,
          graphCarBytes: graphCarBytesLen,
        }
      : {}),
    rootSnapshotCid: encodedRootSnap.cid,
    indexBlockCid: encodedIndex.cid,
    graphBlockCid: encodedGraph.cid,
    searchL0Cid: encodedSearchL0.cid,
    totals: indexBlock.totals,
  };
  const manifestPath = join(outDir, "atlas-manifest.json");
  const manifestText = JSON.stringify(manifest, null, 2) + "\n";
  writeAtomic(manifestPath, manifestText);
  sha256Lines.unshift(`${sha256Hex(new TextEncoder().encode(manifestText))}  atlas-manifest.json`);

  writeAtomic(join(outDir, "SHA256SUMS"), sha256Lines.join("\n") + "\n");

  const elapsedMs = Date.now() - startedAt;
  onProgress?.(
    `[atlas] DONE in ${(elapsedMs / 1000).toFixed(1)}s | ${xmlActCount} XML acts (+${pdfOnlyCandidates.length} PDF-only), ${totalSections.toLocaleString()} sections, ${totalCitationEdges.toLocaleString()} graph edges | index=${(indexCarBytes.byteLength / 1024).toFixed(1)} KiB${graphCarBytesLen ? `, graph=${(graphCarBytesLen / (1024 * 1024)).toFixed(2)} MiB` : ""}, slices=${(totalSliceCarBytes / (1024 * 1024)).toFixed(2)} MiB (${sliceDescriptors.length} CARs)`,
  );

  return {
    corpusId,
    outDir,
    indexCarPath,
    ...(graphCarPath !== undefined ? { graphCarPath } : {}),
    manifestPath,
    manifest,
    slices: sliceDescriptors,
    elapsedMs,
  };
}

/**
 * Emit a federated multi-corpus UK Legislation Atlas (`atlas-catalog.json` + one sub-directory
 * per legislation type, e.g. `ukpga/`, `uksi/`, `asp/`, ...).
 *
 * Each sub-corpus gets:
 *   - tiny boot `<corpusId>-index.car` (with graph offloaded into lazy `<corpusId>-graph.car`),
 *   - bounded `slices/*.car` (capped at `maxSliceActs`, so dense `uksi` years split cleanly),
 *   - `atlas-manifest.json` + `SHA256SUMS`.
 *
 * All sub-corpora share deterministic, collision-free `[ukStep, typeStep]` Mandelbrot coordinates
 * registered in top-level `atlas-catalog.json` (~4 KiB) so the browser Web Worker boots
 * instantaneously and lazy-loads each type on demand!
 */
export function emitUkFederatedCatalog(opts: {
  readonly inDir: string;
  readonly outDir: string;
  readonly types: readonly string[];
  readonly shardBy?: ShardStrategy;
  readonly maxSliceActs?: number;
  readonly splitGraphCar?: boolean;
  readonly includeRawXml?: boolean;
  readonly verify?: boolean;
  /** Skip sub-corpora whose `atlas-manifest.json` + index CAR already exist on disk. */
  readonly resume?: boolean;
  readonly deterministicTime?: string;
  readonly defaultType?: string;
  readonly onProgress?: (msg: string) => void;
}): {
  readonly catalogPath: string;
  readonly catalog: CivicAtlasCatalog;
  readonly results: readonly EmitAtlasResult[];
  readonly elapsedMs: number;
} {
  const startedAt = Date.now();
  const generatedAt = opts.deterministicTime ?? new Date().toISOString();
  const splitGraphCar = opts.splitGraphCar ?? true;
  const maxSliceActs = opts.maxSliceActs ?? 180;
  const resume = opts.resume ?? false;
  mkdirSync(opts.outDir, { recursive: true });

  // Compute deterministic `[ukStep, typeStep]` coords globally across ALL types in sorted order
  // so every type has a unique, stable Lavaurs coordinate inside `Root M -> uk`.
  const ukStep = allocateCivicBaseStep("uk", new Set<string>());
  const ukCoord = `${ukStep.B0}:${ukStep.B1}`;

  const results: EmitAtlasResult[] = [];
  const entries: CivicAtlasCatalogEntry[] = [];
  let totActs = 0;
  let totXmlActs = 0;
  let totPdfOnly = 0;
  let totSections = 0;
  let totCitations = 0;
  let totSlices = 0;
  let totRawXml = 0;
  let totSliceCar = 0;

  for (const typeCode of opts.types) {
    const subDir = join(opts.outDir, typeCode);
    const corpusId = `uk-${typeCode}`;
    const existingManifestPath = join(subDir, "atlas-manifest.json");
    let manifest: CivicAtlasHttpManifest | null = null;

    if (resume && existsSync(existingManifestPath)) {
      try {
        const parsed = JSON.parse(readFileSync(existingManifestPath, "utf8")) as CivicAtlasHttpManifest;
        const idxExists = parsed.indexCarFilename && existsSync(join(subDir, parsed.indexCarFilename));
        const graphOk = !parsed.graphCarFilename || existsSync(join(subDir, parsed.graphCarFilename));
        if (idxExists && graphOk && parsed.totals && parsed.totals.acts > 0) {
          manifest = parsed;
          opts.onProgress?.(
            `\n[catalog] === Reusing existing sub-corpus ${corpusId} (${parsed.totals.xmlActs.toLocaleString()} XML acts, ${parsed.totals.slices} slices) ===`,
          );
        }
      } catch {
        // Fall through and re-emit cleanly
      }
    }

    if (!manifest) {
      opts.onProgress?.(`\n[catalog] === Emitting sub-corpus ${corpusId} (${UK_TYPE_LABELS[typeCode] ?? typeCode}) ===`);
      const res = emitUkShardedAtlas({
        inDir: opts.inDir,
        outDir: subDir,
        types: [typeCode],
        corpusId,
        shardBy: opts.shardBy ?? "auto",
        maxSliceActs,
        splitGraphCar,
        includeRawXml: opts.includeRawXml ?? false,
        verify: opts.verify ?? false,
        deterministicTime: generatedAt,
        ...(opts.onProgress ? { onProgress: opts.onProgress } : {}),
      });
      results.push(res);
      manifest = res.manifest;
    }

    if (manifest.totals.acts === 0) continue;

    // Canonical globally collision-free typeStep (matches `emitUkShardedAtlas`!)
    const tStep = getCanonicalUkTypeStep(typeCode);
    const typeCoord = `${tStep.B0}:${tStep.B1}`;

    entries.push({
      corpusId,
      type: typeCode,
      label: UK_TYPE_LABELS[typeCode] ?? typeCode,
      manifestPath: `${typeCode}/atlas-manifest.json`,
      ukCoord,
      typeCoord,
      indexCarBytes: manifest.indexCarBytes,
      ...(manifest.graphCarBytes !== undefined ? { graphCarBytes: manifest.graphCarBytes } : {}),
      totals: manifest.totals,
    });

    totActs += manifest.totals.acts;
    totXmlActs += manifest.totals.xmlActs;
    totPdfOnly += manifest.totals.pdfOnlyActs;
    totSections += manifest.totals.sections;
    totCitations += manifest.totals.citationEdges;
    totSlices += manifest.totals.slices;
    totRawXml += manifest.totals.totalRawXmlBytes;
    totSliceCar += manifest.totals.totalSliceCarBytes;
  }

  const defaultType = opts.defaultType ?? (entries.some((e) => e.type === "ukpga") ? "ukpga" : entries[0]?.type ?? "ukpga");
  const catalog: CivicAtlasCatalog = {
    version: CIVIC_ATLAS_SCHEMA_VERSION,
    kind: "aesa-civic-catalog-v1",
    jurisdiction: "uk",
    generatedAt,
    defaultCorpusId: `uk-${defaultType}`,
    totals: {
      acts: totActs,
      xmlActs: totXmlActs,
      pdfOnlyActs: totPdfOnly,
      sections: totSections,
      citationEdges: totCitations,
      slices: totSlices,
      totalRawXmlBytes: totRawXml,
      totalSliceCarBytes: totSliceCar,
    },
    corpora: entries,
  };

  const catalogPath = join(opts.outDir, "atlas-catalog.json");
  writeAtomic(catalogPath, JSON.stringify(catalog, null, 2) + "\n");

  const elapsedMs = Date.now() - startedAt;
  opts.onProgress?.(
    `\n[catalog] ALL DONE in ${(elapsedMs / 1000).toFixed(1)}s | ${entries.length} corpora | ${totXmlActs.toLocaleString()} XML acts (+${totPdfOnly.toLocaleString()} PDF-only) | ${totSections.toLocaleString()} clauses | ${totSlices} slice CARs (${(totSliceCar / (1024 * 1024)).toFixed(1)} MiB)`,
  );

  return { catalogPath, catalog, results, elapsedMs };
}
