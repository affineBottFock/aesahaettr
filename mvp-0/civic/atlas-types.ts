/**
 * Browser-safe Shared Schemas & Tokenizer for Sharded Civic Atlases (`civic/atlas-types.ts`).
 *
 * ZERO `node:*` imports — safe to import from both Node CLI emitters (`civic/atlas-emitter.ts`)
 * and Browser Web Workers (`view/browser-worker.ts`, Phase 2/3 search & reader).
 */

import type { LawCitationEdge, LawCommentary } from "./clml-parser.ts";

export const CIVIC_ATLAS_SCHEMA_VERSION = 1 as const;

export const CIVIC_BLOCK_TYPES = {
  ATLAS_INDEX: "aesa-civic-atlas-index-v1",
  ACT_BUNDLE: "aesa-civic-act-v1",
  SECTION: "aesa-civic-section-v1",
  GRAPH: "aesa-civic-graph-v1",
  SEARCH_L0: "aesa-civic-search-l0-v1",
  SEARCH_L1: "aesa-civic-search-l1-v1",
} as const;

export interface CivicSliceDescriptor {
  readonly sliceId: string;
  readonly filename: string;
  readonly type: string;
  readonly years: readonly number[];
  readonly actCount: number;
  readonly sectionCount: number;
  readonly carBytes: number;
  readonly carSha256: string;
  readonly rootSnapshotCid: string;
  readonly searchL1Cid: string;
}

export interface CivicActIndexEntry {
  readonly idPath: string;
  readonly slug: string;
  readonly type: string;
  readonly year: number;
  readonly number: string;
  readonly title: string;
  readonly status: string;
  readonly extent: string | null;
  readonly enactmentDate: string | null;
  readonly validDate: string | null;
  readonly sectionCount: number;
  readonly citationCount: number;
  readonly sliceId: string | null;
  readonly rawXmlSha256: string | null;
  readonly sourceUrl: string;
  /** Layer-0 v4 Mint CID for the Act's AESA bundle pointer leaf (null for pdf-only). */
  readonly actMintCid: string | null;
  /** Layer-0 v4 Mint CID for the Act's human-readable UTF-8 anchor star (null for pdf-only). */
  readonly anchorMintCid: string | null;
  /** Layer-1 `aesa-civic-act-v1` CIDv1 (`CODEC_DAG_JSON`, null for pdf-only). */
  readonly bundleCid: string | null;
  /** Deterministic Mandelbrot base step coordinates (`B0:B1` per level) for spatial jump. */
  readonly baseCoords: readonly string[];
}

export interface CivicAtlasIndexBlock {
  readonly version: typeof CIVIC_ATLAS_SCHEMA_VERSION;
  readonly type: typeof CIVIC_BLOCK_TYPES.ATLAS_INDEX;
  readonly jurisdiction: "uk";
  readonly corpusId: string;
  readonly generatedAt: string;
  readonly emitterVersion: string;
  readonly totals: {
    readonly acts: number;
    readonly xmlActs: number;
    readonly pdfOnlyActs: number;
    readonly sections: number;
    readonly citationEdges: number;
    readonly slices: number;
    readonly totalRawXmlBytes: number;
    readonly totalSliceCarBytes: number;
  };
  readonly slices: readonly CivicSliceDescriptor[];
  readonly acts: readonly CivicActIndexEntry[];
  readonly graphBlockCid: string;
  readonly searchL0Cid: string;
}

export interface CivicActSectionRef {
  readonly canonicalUri: string;
  readonly localId: string;
  readonly kind: "section" | "schedule" | "prelims";
  readonly number: string;
  readonly title: string;
  readonly partTitle: string | null;
  readonly extent: string | null;
  readonly startDate: string | null;
  readonly sectionBlockCid: string;
  readonly byteLength: number;
}

export interface CivicActBundleBlock {
  readonly version: typeof CIVIC_ATLAS_SCHEMA_VERSION;
  readonly type: typeof CIVIC_BLOCK_TYPES.ACT_BUNDLE;
  readonly idPath: string;
  readonly title: string;
  readonly longTitle: string;
  readonly typeCode: string;
  readonly year: number;
  readonly number: string;
  readonly status: string;
  readonly extent: string | null;
  readonly enactmentDate: string | null;
  readonly validDate: string | null;
  readonly modifiedDate: string | null;
  readonly isbn: string | null;
  readonly versions: readonly string[];
  readonly provenance: {
    readonly sourceUrl: string;
    readonly rawXmlSha256: string;
    readonly rawXmlBytes: number;
    readonly lastModified: string | null;
    readonly feedUpdated: string;
    readonly fetchedAt: string;
    readonly enactedXmlSha256: string | null;
  };
  readonly sections: readonly CivicActSectionRef[];
  readonly enactedBundleCid: string | null;
  readonly commentaries: readonly LawCommentary[];
  readonly citationEdges: readonly LawCitationEdge[];
  readonly definedTerms: readonly string[];
  readonly rawXmlChunks?: readonly string[];
}

export interface CivicSectionBlock {
  readonly version: typeof CIVIC_ATLAS_SCHEMA_VERSION;
  readonly type: typeof CIVIC_BLOCK_TYPES.SECTION;
  readonly actIdPath: string;
  readonly canonicalUri: string;
  readonly localId: string;
  readonly kind: "section" | "schedule" | "prelims";
  readonly number: string;
  readonly title: string;
  readonly partTitle: string | null;
  readonly extent: string | null;
  readonly startDate: string | null;
  readonly markdown: string;
  readonly commentaryRefs: readonly string[];
  readonly terms: readonly string[];
  readonly directCitations: readonly string[];
  readonly internalLinks: readonly string[];
}

/**
 * Compact tuple for global statutory dependency graph:
 * `[targetIdPath, targetSubRef, commentaryType, sourceSectionLocalId]`
 */
export type CompactGraphEdge = readonly [
  string,
  string | null,
  string | null,
  string | null,
];

export interface CivicGraphBlock {
  readonly version: typeof CIVIC_ATLAS_SCHEMA_VERSION;
  readonly type: typeof CIVIC_BLOCK_TYPES.GRAPH;
  readonly outbound: Readonly<Record<string, readonly CompactGraphEdge[]>>;
  readonly inboundCounts: Readonly<Record<string, number>>;
}

/**
 * Boot-time L0 search block (`aesa-civic-search-l0-v1`):
 * Compact title/citation/defined-term inverted index across ALL Acts in the atlas.
 */
export interface CivicSearchL0Block {
  readonly version: typeof CIVIC_ATLAS_SCHEMA_VERSION;
  readonly type: typeof CIVIC_BLOCK_TYPES.SEARCH_L0;
  readonly docCount: number;
  /** Parallel array of Act `idPath`s indexed by integer `docIdx` (matches `index.acts` order). */
  readonly docIds: readonly string[];
  /** Token → sorted array of `docIdx` matching title/idPath/year/defined-terms. */
  readonly postings: Readonly<Record<string, readonly number[]>>;
}

/**
 * Slice-level L1 full-text BM25 inverted index block (`aesa-civic-search-l1-v1`):
 * Pre-computed inside every slice CAR so Worker full-text search needs zero re-indexing.
 */
export interface CivicSearchL1DocMeta {
  readonly canonicalUri: string;
  readonly actIdPath: string;
  readonly actTitle: string;
  readonly year: number;
  readonly sectionNumber: string;
  readonly sectionTitle: string;
  readonly sectionBlockCid: string;
  readonly tokenCount: number;
}

/** Posting tuple: `[docIdx, termFreq, inTitleFlag (1 | 0)]`. */
export type CivicL1Posting = readonly [number, number, 0 | 1];

export interface CivicSearchL1Block {
  readonly version: typeof CIVIC_ATLAS_SCHEMA_VERSION;
  readonly type: typeof CIVIC_BLOCK_TYPES.SEARCH_L1;
  readonly sliceId: string;
  readonly docCount: number;
  readonly avgDocLen: number;
  readonly docs: readonly CivicSearchL1DocMeta[];
  readonly postings: Readonly<Record<string, readonly CivicL1Posting[]>>;
}

/** Fast HTTP bootstrap pointer written next to `<corpusId>-index.car`. */
export interface CivicAtlasHttpManifest {
  readonly version: typeof CIVIC_ATLAS_SCHEMA_VERSION;
  readonly corpusId: string;
  readonly jurisdiction: "uk";
  readonly generatedAt: string;
  readonly indexCarFilename: string;
  readonly indexCarSha256: string;
  readonly indexCarBytes: number;
  /** Optional lazy-loaded external graph CAR (keeps boot index CAR tiny for massive corpora). */
  readonly graphCarFilename?: string;
  readonly graphCarSha256?: string;
  readonly graphCarBytes?: number;
  readonly rootSnapshotCid: string;
  readonly indexBlockCid: string;
  readonly graphBlockCid: string;
  readonly searchL0Cid: string;
  readonly totals: CivicAtlasIndexBlock["totals"];
}

/**
 * Federated Multi-Corpus Catalog (`atlas-catalog.json`):
 * Ultra-tiny (~3-5 KiB) top-level boot manifest that federates multiple per-type sharded
 * Civic Atlases (`ukpga`, `uksi`, `asp`, `ssi`, `nisr`, `wsi`, ...) so the browser Web Worker
 * can project the ENTIRE jurisdiction (`uk` -> 18 types) immediately in `#camSphere` and
 * lazy-fetch each sub-corpus's index CAR + graph CAR + slice CARs only when entered or queried!
 */
export interface CivicAtlasCatalogEntry {
  readonly corpusId: string;
  readonly type: string;
  readonly label: string;
  /** Relative path to the sub-corpus `atlas-manifest.json` (e.g. `ukpga/atlas-manifest.json`). */
  readonly manifestPath: string;
  /** Deterministic Mandelbrot `B0:B1` coordinates for `[ukStep, typeStep]`. */
  readonly ukCoord: string;
  readonly typeCoord: string;
  readonly indexCarBytes: number;
  readonly graphCarBytes?: number;
  readonly totals: CivicAtlasIndexBlock["totals"];
}

export interface CivicAtlasCatalog {
  readonly version: typeof CIVIC_ATLAS_SCHEMA_VERSION;
  readonly kind: "aesa-civic-catalog-v1";
  readonly jurisdiction: "uk";
  readonly generatedAt: string;
  readonly defaultCorpusId: string;
  readonly totals: CivicAtlasIndexBlock["totals"];
  readonly corpora: readonly CivicAtlasCatalogEntry[];
}

// ---------------------------------------------------------------------------
// Deterministic Legal Text Tokenizer (shared between Node emitter & Browser Worker)
// ---------------------------------------------------------------------------

const LEGAL_STOPWORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "been", "being", "by", "for", "from",
  "had", "has", "have", "he", "her", "his", "if", "in", "into", "is", "it", "its",
  "may", "no", "not", "of", "on", "or", "other", "s", "shall", "she", "so", "such",
  "that", "the", "their", "them", "there", "these", "they", "this", "those", "to",
  "under", "was", "we", "were", "which", "who", "will", "with", "would",
]);

/**
 * Tokenize legal text deterministically into lowercase ASCII-folded search terms.
 * Preserves numeric citations (`2024`, `4a`, `12b`) and drops ultra-common English stopwords.
 */
export function tokenizeLegalText(
  text: string,
  opts: { readonly keepStopwords?: boolean; readonly maxTermLen?: number } = {},
): string[] {
  const keepStopwords = opts.keepStopwords ?? false;
  const maxTermLen = opts.maxTermLen ?? 40;
  const normalized = text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

  const rawTokens = normalized.match(/[a-z0-9]+/g);
  if (!rawTokens) return [];

  const out: string[] = [];
  for (const tok of rawTokens) {
    if (tok.length === 0 || tok.length > maxTermLen) continue;
    // Skip single-letter non-numeric noise except legal letters often paired with digits
    if (tok.length === 1 && !/^[0-9]$/.test(tok)) continue;
    if (!keepStopwords && LEGAL_STOPWORDS.has(tok)) continue;
    out.push(tok);
  }
  return out;
}

/**
 * Build a compact BM25 inverted index (`CivicSearchL1Block`) for a slice's sections.
 */
export function buildL1SearchIndex(
  sliceId: string,
  items: readonly {
    readonly canonicalUri: string;
    readonly actIdPath: string;
    readonly actTitle: string;
    readonly year: number;
    readonly sectionNumber: string;
    readonly sectionTitle: string;
    readonly sectionBlockCid: string;
    readonly plainText: string;
  }[],
): CivicSearchL1Block {
  const docs: CivicSearchL1DocMeta[] = [];
  const postingsMap = new Map<string, CivicL1Posting[]>();
  let totalTokens = 0;

  for (let docIdx = 0; docIdx < items.length; docIdx++) {
    const item = items[docIdx]!;
    const titleTokens = new Set(
      tokenizeLegalText(`${item.actTitle} ${item.sectionTitle} ${item.sectionNumber} ${item.actIdPath}`),
    );
    const bodyTokens = tokenizeLegalText(item.plainText);
    const tokenCount = bodyTokens.length + titleTokens.size;
    totalTokens += tokenCount;

    docs.push({
      canonicalUri: item.canonicalUri,
      actIdPath: item.actIdPath,
      actTitle: item.actTitle,
      year: item.year,
      sectionNumber: item.sectionNumber,
      sectionTitle: item.sectionTitle,
      sectionBlockCid: item.sectionBlockCid,
      tokenCount,
    });

    const tfMap = new Map<string, number>();
    for (const t of bodyTokens) {
      tfMap.set(t, (tfMap.get(t) ?? 0) + 1);
    }
    for (const t of titleTokens) {
      if (!tfMap.has(t)) tfMap.set(t, 1);
    }

    for (const [term, tf] of tfMap) {
      const inTitle: 0 | 1 = titleTokens.has(term) ? 1 : 0;
      let arr = postingsMap.get(term);
      if (!arr) {
        arr = [];
        postingsMap.set(term, arr);
      }
      arr.push([docIdx, tf, inTitle]);
    }
  }

  // Deterministic sorted keys for canonical IPLD dag-json
  const postings: Record<string, CivicL1Posting[]> = {};
  const sortedTerms = [...postingsMap.keys()].sort();
  for (const term of sortedTerms) {
    postings[term] = postingsMap.get(term)!;
  }

  return {
    version: CIVIC_ATLAS_SCHEMA_VERSION,
    type: CIVIC_BLOCK_TYPES.SEARCH_L1,
    sliceId,
    docCount: docs.length,
    avgDocLen: docs.length > 0 ? Math.round((totalTokens / docs.length) * 100) / 100 : 0,
    docs,
    postings,
  };
}

function postingScore(length: number, avgdl: number, tf: number, idf: number, inTitle: number) {
  const k1 = 1.2, b = 0.75;
  const denom = tf + k1 * (1 - b + b * (length / avgdl));
  return idf * ((tf * (k1 + 1)) / denom) * (inTitle ? 1.65 : 1.0);
}

/** Repeated single-slice queries, without decoding snippets. Cache individual
 * BM25 contributions, not term totals: repeated tokens must still add in order.
 * The first posting encountered wins an exact tie, just as in the stable sort. */
export function prepareL1Probe(index: CivicSearchL1Block) {
  const n = index.docCount, avgdl = Math.max(1, index.avgDocLen);
  const postings = new Map<string, Float64Array>();
  const scores = new Float64Array(n), seen = new Uint32Array(n);
  return (query: string, limit: number) => {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) return queryL1SearchIndex(index, query, limit);
    let count = 0;
    for (const term of tokenizeLegalText(query)) {
      let values = postings.get(term);
      if (!values) {
        const list = index.postings[term];
        if (!list?.length) continue;
        const idf = Math.log(1 + (n - list.length + 0.5) / (list.length + 0.5));
        values = new Float64Array(2 * list.length);
        let pos = 0;
        for (const [id, tf, inTitle] of list) {
          if (!index.docs[id] || tf <= 0) throw Error('Invalid L1 posting');
          values[pos++] = id;
          values[pos++] = postingScore(index.docs[id]!.tokenCount, avgdl, tf, idf, inTitle);
        }
        postings.set(term, values);
      }
      for (let i = 0; i < values.length; i += 2) {
        const id = values[i]!;
        if (!scores[id]) seen[count++] = id;
        scores[id] = scores[id]! + values[i + 1]!;
      }
    }
    const top: { id:number; score:number }[] = [];
    for (let i = 0; i < count; i++) {
      const id = seen[i]!, score = scores[id]!;
      scores[id] = 0;
      if (top.length === limit && score <= top[limit - 1]!.score) continue;
      let j = top.length;
      while (j && score > top[j - 1]!.score) j--;
      top.splice(j, 0, { id, score });
      if (top.length > limit) top.pop();
    }
    return top.map(({ id, score }) => ({ doc:index.docs[id]!, score:Math.round(score * 1000) / 1000 }));
  };
}

/**
 * Query a `CivicSearchL1Block` with standard Okapi BM25 + title boost (zero deps, runs in < 5ms).
 */
export function queryL1SearchIndex(
  index: CivicSearchL1Block,
  query: string,
  limit = 20,
): Array<{ readonly doc: CivicSearchL1DocMeta; readonly score: number }> {
  const terms = tokenizeLegalText(query);
  if (terms.length === 0 || index.docCount === 0) return [];

  const N = index.docCount;
  const avgdl = Math.max(1, index.avgDocLen);
  const scores = new Map<number, number>();

  for (const term of terms) {
    const list = index.postings[term];
    if (!list || list.length === 0) continue;
    const df = list.length;
    const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
    for (const [docIdx, tf, inTitle] of list) {
      const doc = index.docs[docIdx];
      if (!doc) continue;
      const bm25 = postingScore(doc.tokenCount, avgdl, tf, idf, inTitle);
      scores.set(docIdx, (scores.get(docIdx) ?? 0) + bm25);
    }
  }

  return [...scores.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([docIdx, score]) => ({
      doc: index.docs[docIdx]!,
      score: Math.round(score * 1000) / 1000,
    }));
}
