/**
 * Chronoscope §4 — Shared Corpus Adapter Contract (`chronoscope/adapter.ts`).
 *
 * ZERO `node:*` imports — browser and Node safe.
 *
 * Minimal generalization extracted ONLY from what both Corpus 1 (UK legislation)
 * and Corpus 2 (this repository: capability doc -> implementation -> CLI -> test)
 * actually share. No global ontology, no protocol-wide schema, no changes to `core/`.
 */

import type { PremiseRef } from "./observer.ts";

export type CorpusNodeKind =
  | "act"
  | "section"
  | "doc_capability"
  | "implementation"
  | "cli_command"
  | "regression_test";

export interface CorpusNodeV1 {
  readonly id: string;
  readonly corpusId: string;
  readonly kind: CorpusNodeKind;
  readonly title: string;
  /** Content CID of the witnessed file/block bytes, or `null` if missing/unwitnessed. */
  readonly contentCid: string | null;
  readonly status: "witnessed" | "missing" | "ambiguous";
  readonly path?: string;
  readonly metadata?: Readonly<Record<string, string | number | boolean | null>>;
}

export interface CorpusEdgeV1 {
  readonly fromId: string;
  readonly toId: string;
  readonly relation: string;
  /** Exact verifiable evidence string (line/citation/symbol) supporting this link. */
  readonly evidence: string;
}

export interface CorpusGraphReportV1 {
  readonly corpusId: string;
  readonly snapshotCid: string;
  readonly focusId: string;
  readonly node: CorpusNodeV1 | null;
  readonly outbound: readonly CorpusEdgeV1[];
  readonly inbound: readonly CorpusEdgeV1[];
  readonly missingTargets: readonly string[];
}

export interface CorpusSearchHitV1 {
  readonly id: string;
  readonly kind: CorpusNodeKind;
  readonly title: string;
  readonly score: number;
  readonly contentCid: string | null;
}

export interface CorpusSearchResultV1 {
  readonly corpusId: string;
  readonly snapshotCid: string;
  readonly searchedNodes: number;
  readonly totalNodes: number;
  readonly hits: readonly CorpusSearchHitV1[];
}

export interface CorpusAdapterV1 {
  readonly corpusId: string;
  readonly snapshotCid: string;
  getNode(id: string): CorpusNodeV1 | null;
  graph(id: string): CorpusGraphReportV1;
  search(query: string, limit?: number): CorpusSearchResultV1;
  toPremiseRef(id: string): PremiseRef;
}
