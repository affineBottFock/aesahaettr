/**
 * Honest two-input comparison & separate versioned normalized reading (`civic/compare.ts`).
 *
 * ZERO `node:*` imports — safe in both Node CLI and Browser Web Workers.
 *
 * Design rules (Action Plan 10 · §1):
 *   1. Preserve exact before/after inputs with CIDs, provenance, and observation scope.
 *   2. Never infer deletion or equality from missing/withheld coverage: emit an explicit
 *      missing-input status and an answerable discrepancy question instead.
 *   3. Single enacted hop only — never recurse across intermediate histories.
 *   4. Baseline raw comparison first; normalized reading is a separate, versioned derived
 *      object (`reading-norm-v1`) carrying its source CIDs and recipe ID, never mutating
 *      the original observation.
 *   5. Normalization collapses formatting noise (heading trailing period, newline after
 *      subsection/paragraph markers) while explicitly preserving statutory omission markers
 *      (`. . . .` / `...`) as substantive content, not formatting.
 */

import {
  CODEC_DAG_JSON,
  canonicalJson,
  cidV1BytesFromDigest,
  encodeCidV1String,
  sha256Sync,
} from "../storage/cid-codec.ts";
import type { CivicActBundleBlock, CivicSectionBlock } from "./atlas-types.ts";
import type { LawCommentary } from "./clml-parser.ts";
import { resolveActVersion, resolveSection, type CivicVariant } from "./versions.ts";

export const COMPARISON_RAW_TYPE = "aesa-civic-compare-raw-v1" as const;
export const COMPARISON_NORMALIZED_TYPE = "aesa-civic-compare-normalized-v1" as const;
export const NORMALIZED_READING_RECIPE_V1 = "civic-reading-norm-v1" as const;

export type CompareSideMissingReason =
  | "act_not_found"
  | "act_not_xml"
  | "slice_not_loaded"
  | "version_unavailable"
  | "section_not_found"
  | "ambiguous_section_id"
  | "block_missing"
  | "withheld";

export interface SectionObservationProvenance {
  readonly sourceUrl: string;
  readonly rawXmlSha256: string;
  readonly fetchedAt: string;
  readonly feedUpdated: string;
  readonly lastModified: string | null;
  readonly enactedXmlSha256: string | null;
}

export interface PresentSectionObservation {
  readonly status: "present";
  readonly variant: CivicVariant;
  readonly canonicalUri: string;
  readonly actIdPath: string;
  readonly corpusId: string | null;
  readonly rootSnapshotCid: string | null;
  readonly bundleCid: string;
  readonly sectionBlockCid: string;
  readonly localId: string;
  readonly title: string;
  readonly number: string;
  readonly statusLabel: string;
  readonly validDate: string | null;
  readonly modifiedDate: string | null;
  readonly enactmentDate: string | null;
  readonly provenance: SectionObservationProvenance;
  readonly markdown: string;
  readonly commentaryRefs: readonly string[];
  readonly commentaries: readonly LawCommentary[];
  readonly unmatchedCommentaryRefs: readonly string[];
  readonly ambiguousCommentaryRefs: readonly string[];
  readonly directCitations: readonly string[];
}

export interface MissingSectionObservation {
  readonly status: "missing";
  readonly variant: CivicVariant;
  readonly canonicalUri: string;
  readonly actIdPath: string;
  readonly corpusId: string | null;
  readonly rootSnapshotCid: string | null;
  readonly bundleCid: string | null;
  readonly expectedSectionBlockCid: string | null;
  readonly reason: CompareSideMissingReason;
  readonly detail: string;
  readonly matchingSectionBlockCids?: readonly string[];
}

export type SectionObservation = PresentSectionObservation | MissingSectionObservation;

export interface MissingInputQuestion {
  readonly kind: "missing_input";
  readonly side: "from" | "to";
  readonly variant: CivicVariant;
  readonly canonicalUri: string;
  readonly reason: CompareSideMissingReason;
  readonly rootSnapshotCid: string | null;
  readonly bundleCid: string | null;
  readonly expectedSectionBlockCid: string | null;
  readonly prompt: string;
}

export interface HeadingComparison {
  readonly from: string | null;
  readonly to: string | null;
  readonly equal: boolean;
}

export interface LineDiffOp {
  readonly op: "equal" | "remove" | "add";
  readonly text: string;
}

export interface RawTextDiff {
  readonly identical: boolean;
  readonly firstDiffByteOffset: number | null;
  readonly fromByteLength: number;
  readonly toByteLength: number;
  readonly heading: HeadingComparison;
  readonly lines: readonly LineDiffOp[];
  readonly addedLineCount: number;
  readonly removedLineCount: number;
  readonly omittedMarkersFrom: number;
  readonly omittedMarkersTo: number;
}

export interface CommentaryComparison {
  readonly fromRefs: readonly string[];
  readonly toRefs: readonly string[];
  readonly sharedRefs: readonly string[];
  readonly onlyInFromRefs: readonly string[];
  readonly onlyInToRefs: readonly string[];
  readonly fromMatched: readonly LawCommentary[];
  readonly toMatched: readonly LawCommentary[];
  readonly unmatchedRefs: {
    readonly from: readonly string[];
    readonly to: readonly string[];
  };
  readonly ambiguousRefs: {
    readonly from: readonly string[];
    readonly to: readonly string[];
  };
}

export interface SectionBundleCoverageSummary {
  readonly fromSectionCount: number | null;
  readonly toSectionCount: number | null;
  readonly unmatchedLocalIdsFrom: readonly string[];
  readonly unmatchedLocalIdsTo: readonly string[];
  readonly ambiguousLocalIdsFrom: readonly string[];
  readonly ambiguousLocalIdsTo: readonly string[];
}

export interface RawSectionComparison {
  readonly version: 1;
  readonly type: typeof COMPARISON_RAW_TYPE;
  readonly canonicalUri: string;
  readonly hops: 1;
  readonly status: "comparable" | "incomplete";
  readonly from: SectionObservation;
  readonly to: SectionObservation;
  readonly rawDiff: RawTextDiff | null;
  readonly commentary: CommentaryComparison | null;
  readonly bundleCoverage: SectionBundleCoverageSummary | null;
  readonly unresolvedQuestions: readonly MissingInputQuestion[];
  readonly artifactCid: string;
}

export interface NormalizedReadingSummary {
  readonly normalizedBody: string;
  readonly headingText: string | null;
  readonly omissionMarkerCount: number;
  readonly words: readonly string[];
  readonly bigrams: readonly string[];
}

export interface NormalizedDiffDelta {
  readonly identical: boolean;
  readonly formattingOnlyChange: boolean;
  readonly headingEqualNormalized: boolean;
  readonly omissionMarkerCountFrom: number;
  readonly omissionMarkerCountTo: number;
  readonly omissionMarkersChanged: boolean;
  readonly wordsAdded: readonly string[];
  readonly wordsRemoved: readonly string[];
  readonly bigramsAdded: readonly string[];
  readonly bigramsRemoved: readonly string[];
  readonly lines: readonly LineDiffOp[];
}

export interface NormalizedSectionComparison {
  readonly version: 1;
  readonly type: typeof COMPARISON_NORMALIZED_TYPE;
  readonly recipeId: typeof NORMALIZED_READING_RECIPE_V1;
  readonly canonicalUri: string;
  readonly status: "comparable" | "incomplete";
  readonly sourceRawComparisonCid: string;
  readonly sourceCids: {
    readonly fromRootSnapshotCid: string | null;
    readonly toRootSnapshotCid: string | null;
    readonly fromBundleCid: string | null;
    readonly toBundleCid: string | null;
    readonly fromSectionBlockCid: string | null;
    readonly toSectionBlockCid: string | null;
  };
  readonly from: NormalizedReadingSummary | null;
  readonly to: NormalizedReadingSummary | null;
  readonly normalizedDiff: NormalizedDiffDelta | null;
  readonly unresolvedQuestions: readonly MissingInputQuestion[];
  readonly artifactCid: string;
}

export interface SectionPairWitnessReport {
  readonly canonicalUri: string;
  readonly raw: RawSectionComparison;
  readonly normalized: NormalizedSectionComparison;
  readonly contrast: {
    readonly status: "comparable" | "incomplete";
    readonly rawIdentical: boolean | null;
    readonly normalizedIdentical: boolean | null;
    readonly classification:
      | "incomplete_evidence"
      | "identical_raw"
      | "formatting_only_under_norm_v1"
      | "substantive_change";
  };
}

export type BlockLookup = (cid: string) => Uint8Array | null;

function computeDagJsonCidSync(value: unknown): string {
  const bytes = new TextEncoder().encode(canonicalJson(value));
  const digest = sha256Sync(bytes);
  return encodeCidV1String(cidV1BytesFromDigest(digest, CODEC_DAG_JSON));
}

function firstDiffByteOffset(a: string, b: string): number | null {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  const minLen = Math.min(ab.length, bb.length);
  for (let i = 0; i < minLen; i++) {
    if (ab[i] !== bb[i]) return i;
  }
  return ab.length === bb.length ? null : minLen;
}

function extractHeading(markdown: string): {
  readonly headingLine: string | null;
  readonly body: string;
} {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  let idx = 0;
  while (idx < lines.length && lines[idx]!.trim() === "") idx++;
  const first = lines[idx];
  if (first !== undefined && /^#+\s+/.test(first.trim())) {
    return {
      headingLine: first.trim(),
      body: lines.slice(idx + 1).join("\n").trim(),
    };
  }
  return {
    headingLine: null,
    body: markdown.replace(/\r\n/g, "\n").trim(),
  };
}

/**
 * Count statutory omission markers in CLML-emitted Markdown.
 * UK legislation uses sequences of spaced dots (`. . . . . . . .`) or ellipses (`...` / `…`)
 * to denote repealed/omitted subsections or phrases. These are substantive, never formatting.
 */
const OMISSION_MARKER_RE = /(?:\.\s+){3,}\.|\.{3,}|…/g;

export function countOmissionMarkers(text: string): number {
  const matches = text.match(OMISSION_MARKER_RE);
  return matches ? matches.length : 0;
}

/**
 * Deterministic line diff using Myers/LCS DP for bounded section lengths, with a
 * clean prefix/suffix fallback for very large schedules so memory stays bounded.
 */
function diffLines(fromText: string, toText: string): readonly LineDiffOp[] {
  const a = fromText.length === 0 ? [] : fromText.replace(/\r\n/g, "\n").split("\n");
  const b = toText.length === 0 ? [] : toText.replace(/\r\n/g, "\n").split("\n");

  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;

  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }

  const out: LineDiffOp[] = [];
  for (let i = 0; i < start; i++) out.push({ op: "equal", text: a[i]! });

  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);

  if (midA.length * midB.length <= 40_000) {
    const m = midA.length;
    const n = midB.length;
    const dp = new Int32Array((m + 1) * (n + 1));
    for (let i = m - 1; i >= 0; i--) {
      const row = i * (n + 1);
      const nextRow = (i + 1) * (n + 1);
      for (let j = n - 1; j >= 0; j--) {
        if (midA[i] === midB[j]) {
          dp[row + j] = dp[nextRow + j + 1]! + 1;
        } else {
          const down = dp[nextRow + j]!;
          const right = dp[row + j + 1]!;
          dp[row + j] = down >= right ? down : right;
        }
      }
    }
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midA[i] === midB[j]) {
        out.push({ op: "equal", text: midA[i]! });
        i++;
        j++;
      } else if (dp[(i + 1) * (n + 1) + j]! >= dp[i * (n + 1) + j + 1]!) {
        out.push({ op: "remove", text: midA[i]! });
        i++;
      } else {
        out.push({ op: "add", text: midB[j]! });
        j++;
      }
    }
    while (i < m) out.push({ op: "remove", text: midA[i++]! });
    while (j < n) out.push({ op: "add", text: midB[j++]! });
  } else {
    for (const line of midA) out.push({ op: "remove", text: line });
    for (const line of midB) out.push({ op: "add", text: line });
  }

  for (let i = endA; i < a.length; i++) out.push({ op: "equal", text: a[i]! });
  return out;
}

function resolveCommentariesForSection(
  bundle: CivicActBundleBlock,
  refs: readonly string[],
): {
  readonly matched: readonly LawCommentary[];
  readonly unmatched: readonly string[];
  readonly ambiguous: readonly string[];
} {
  const byId = new Map<string, LawCommentary[]>();
  for (const c of bundle.commentaries) {
    let arr = byId.get(c.id);
    if (!arr) {
      arr = [];
      byId.set(c.id, arr);
    }
    arr.push(c);
  }
  const uniqueRefs = [...new Set(refs)].sort();
  const matched: LawCommentary[] = [];
  const unmatched: string[] = [];
  const ambiguous: string[] = [];
  for (const id of uniqueRefs) {
    const entries = byId.get(id);
    if (!entries || entries.length === 0) {
      unmatched.push(id);
    } else if (entries.length > 1) {
      ambiguous.push(id);
      matched.push(...entries);
    } else {
      matched.push(entries[0]!);
    }
  }
  return { matched, unmatched, ambiguous };
}

function summarizeBundleSectionCoverage(
  fromBundle: CivicActBundleBlock,
  toBundle: CivicActBundleBlock,
): SectionBundleCoverageSummary {
  const fromCounts = new Map<string, number>();
  const toCounts = new Map<string, number>();
  for (const s of fromBundle.sections) {
    fromCounts.set(s.localId, (fromCounts.get(s.localId) ?? 0) + 1);
  }
  for (const s of toBundle.sections) {
    toCounts.set(s.localId, (toCounts.get(s.localId) ?? 0) + 1);
  }

  const unmatchedLocalIdsFrom: string[] = [];
  const unmatchedLocalIdsTo: string[] = [];
  const ambiguousLocalIdsFrom: string[] = [];
  const ambiguousLocalIdsTo: string[] = [];

  for (const [id, count] of fromCounts) {
    if (count > 1) ambiguousLocalIdsFrom.push(id);
    if (!toCounts.has(id)) unmatchedLocalIdsFrom.push(id);
  }
  for (const [id, count] of toCounts) {
    if (count > 1) ambiguousLocalIdsTo.push(id);
    if (!fromCounts.has(id)) unmatchedLocalIdsTo.push(id);
  }

  return {
    fromSectionCount: fromBundle.sections.length,
    toSectionCount: toBundle.sections.length,
    unmatchedLocalIdsFrom: unmatchedLocalIdsFrom.sort(),
    unmatchedLocalIdsTo: unmatchedLocalIdsTo.sort(),
    ambiguousLocalIdsFrom: ambiguousLocalIdsFrom.sort(),
    ambiguousLocalIdsTo: ambiguousLocalIdsTo.sort(),
  };
}

/**
 * Construct a `PresentSectionObservation` from an already verified/resolved bundle + section.
 */
export function buildPresentSectionObservation(params: {
  readonly variant: CivicVariant;
  readonly corpusId: string | null;
  readonly rootSnapshotCid: string | null;
  readonly bundleCid: string;
  readonly bundle: CivicActBundleBlock;
  readonly sectionBlockCid: string;
  readonly section: CivicSectionBlock;
}): PresentSectionObservation {
  const { variant, corpusId, rootSnapshotCid, bundleCid, bundle, sectionBlockCid, section } = params;
  const comm = resolveCommentariesForSection(bundle, section.commentaryRefs);
  return {
    status: "present",
    variant,
    canonicalUri: section.canonicalUri,
    actIdPath: bundle.idPath,
    corpusId,
    rootSnapshotCid,
    bundleCid,
    sectionBlockCid,
    localId: section.localId,
    title: section.title,
    number: section.number,
    statusLabel: bundle.status,
    validDate: bundle.validDate,
    modifiedDate: bundle.modifiedDate,
    enactmentDate: bundle.enactmentDate,
    provenance: {
      sourceUrl: bundle.provenance.sourceUrl,
      rawXmlSha256: bundle.provenance.rawXmlSha256,
      fetchedAt: bundle.provenance.fetchedAt,
      feedUpdated: bundle.provenance.feedUpdated,
      lastModified: bundle.provenance.lastModified,
      enactedXmlSha256: bundle.provenance.enactedXmlSha256,
    },
    markdown: section.markdown,
    commentaryRefs: [...new Set(section.commentaryRefs)].sort(),
    commentaries: comm.matched,
    unmatchedCommentaryRefs: comm.unmatched,
    ambiguousCommentaryRefs: comm.ambiguous,
    directCitations: [...section.directCitations],
  };
}

/**
 * Resolve one section variant from a block lookup without throwing on ordinary missing/withheld
 * coverage so callers receive an honest `MissingSectionObservation` instead of fabricated silence.
 */
export function observeSectionFromLookup(params: {
  readonly lookup: BlockLookup;
  readonly revisedBundleCid: string;
  readonly canonicalUri: string;
  readonly variant: CivicVariant;
  readonly corpusId: string | null;
  readonly rootSnapshotCid: string | null;
  readonly withheld?: boolean;
}): {
  readonly observation: SectionObservation;
  readonly bundle: CivicActBundleBlock | null;
} {
  const { lookup, revisedBundleCid, canonicalUri, variant, corpusId, rootSnapshotCid, withheld } = params;
  const actIdPath = canonicalUri.split("#")[0] ?? canonicalUri;

  if (withheld) {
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

  let version: { variant: CivicVariant; bundleCid: string; bundle: CivicActBundleBlock } | null;
  try {
    version = resolveActVersion(lookup, actIdPath, revisedBundleCid, variant);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      observation: {
        status: "missing",
        variant,
        canonicalUri,
        actIdPath,
        corpusId,
        rootSnapshotCid,
        bundleCid: variant === "revised" ? revisedBundleCid : null,
        expectedSectionBlockCid: null,
        reason: "block_missing",
        detail: msg,
      },
      bundle: null,
    };
  }

  if (!version) {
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
        reason: "version_unavailable",
        detail: `No ${variant} bundle is linked from revised bundle ${revisedBundleCid} for ${actIdPath}.`,
      },
      bundle: null,
    };
  }

  const matchingRefs = version.bundle.sections.filter((s) => s.canonicalUri === canonicalUri);
  if (matchingRefs.length > 1) {
    return {
      observation: {
        status: "missing",
        variant,
        canonicalUri,
        actIdPath,
        corpusId,
        rootSnapshotCid,
        bundleCid: version.bundleCid,
        expectedSectionBlockCid: null,
        reason: "ambiguous_section_id",
        detail: `Ambiguous ${variant} section references for ${canonicalUri} (${matchingRefs.length} entries).`,
        matchingSectionBlockCids: matchingRefs.map((r) => r.sectionBlockCid),
      },
      bundle: version.bundle,
    };
  }
  if (matchingRefs.length === 0) {
    return {
      observation: {
        status: "missing",
        variant,
        canonicalUri,
        actIdPath,
        corpusId,
        rootSnapshotCid,
        bundleCid: version.bundleCid,
        expectedSectionBlockCid: null,
        reason: "section_not_found",
        detail: `Bundle ${version.bundleCid} (${variant}) has no entry for ${canonicalUri}.`,
      },
      bundle: version.bundle,
    };
  }

  const targetRef = matchingRefs[0]!;
  try {
    const resolved = resolveSection(lookup, version.bundle, canonicalUri);
    if (!resolved) {
      return {
        observation: {
          status: "missing",
          variant,
          canonicalUri,
          actIdPath,
          corpusId,
          rootSnapshotCid,
          bundleCid: version.bundleCid,
          expectedSectionBlockCid: targetRef.sectionBlockCid,
          reason: "section_not_found",
          detail: `Section ${canonicalUri} was not found in ${variant} bundle ${version.bundleCid}.`,
        },
        bundle: version.bundle,
      };
    }
    return {
      observation: buildPresentSectionObservation({
        variant,
        corpusId,
        rootSnapshotCid,
        bundleCid: version.bundleCid,
        bundle: version.bundle,
        sectionBlockCid: resolved.sectionBlockCid,
        section: resolved.section,
      }),
      bundle: version.bundle,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      observation: {
        status: "missing",
        variant,
        canonicalUri,
        actIdPath,
        corpusId,
        rootSnapshotCid,
        bundleCid: version.bundleCid,
        expectedSectionBlockCid: targetRef.sectionBlockCid,
        reason: "block_missing",
        detail: msg,
      },
      bundle: version.bundle,
    };
  }
}

function makeMissingQuestion(
  side: "from" | "to",
  obs: MissingSectionObservation,
): MissingInputQuestion {
  const blockHint = obs.expectedSectionBlockCid
    ? ` (expected section block ${obs.expectedSectionBlockCid})`
    : obs.bundleCid
      ? ` (bundle ${obs.bundleCid})`
      : "";
  const rootHint = obs.rootSnapshotCid ? ` under snapshot ${obs.rootSnapshotCid}` : "";
  return {
    kind: "missing_input",
    side,
    variant: obs.variant,
    canonicalUri: obs.canonicalUri,
    reason: obs.reason,
    rootSnapshotCid: obs.rootSnapshotCid,
    bundleCid: obs.bundleCid,
    expectedSectionBlockCid: obs.expectedSectionBlockCid,
    prompt: `Supply the ${obs.variant} observation for ${obs.canonicalUri}${blockHint}${rootHint} before comparing; reason=${obs.reason}.`,
  };
}

/**
 * Recompute and verify the deterministic `artifactCid` of a saved `RawSectionComparison`
 * in a clean process from its preserved inputs (`from`, `to`, `bundleCoverage`).
 */
export function replayRawSectionComparison(
  saved: RawSectionComparison,
): { readonly replayed: RawSectionComparison; readonly cidMatches: boolean } {
  const recomputed = compareSectionObservationsRaw({
    from: saved.from,
    to: saved.to,
    bundleCoverageOverride: saved.bundleCoverage,
  });
  return {
    replayed: recomputed,
    cidMatches: recomputed.artifactCid === saved.artifactCid,
  };
}

/**
 * Compare two observed section states (raw baseline).
 *
 * If either side is missing or withheld, `status` is `"incomplete"`, `rawDiff` is `null`,
 * and `unresolvedQuestions` names the exact missing input(s). Never fabricates a deletion.
 */
export function compareSectionObservationsRaw(params: {
  readonly from: SectionObservation;
  readonly to: SectionObservation;
  readonly fromBundle?: CivicActBundleBlock | null;
  readonly toBundle?: CivicActBundleBlock | null;
  readonly bundleCoverageOverride?: SectionBundleCoverageSummary | null;
}): RawSectionComparison {
  const { from, to, fromBundle, toBundle, bundleCoverageOverride } = params;
  const canonicalUri = from.canonicalUri || to.canonicalUri;
  const unresolvedQuestions: MissingInputQuestion[] = [];
  if (from.status === "missing") unresolvedQuestions.push(makeMissingQuestion("from", from));
  if (to.status === "missing") unresolvedQuestions.push(makeMissingQuestion("to", to));

  const bundleCoverage =
    bundleCoverageOverride !== undefined
      ? bundleCoverageOverride
      : fromBundle && toBundle
        ? summarizeBundleSectionCoverage(fromBundle, toBundle)
        : null;

  if (from.status !== "present" || to.status !== "present") {
    const unsigned = {
      version: 1 as const,
      type: COMPARISON_RAW_TYPE,
      canonicalUri,
      hops: 1 as const,
      status: "incomplete" as const,
      from,
      to,
      rawDiff: null,
      commentary: null,
      bundleCoverage,
      unresolvedQuestions,
    };
    return { ...unsigned, artifactCid: computeDagJsonCidSync(unsigned) };
  }

  const fromEnc = new TextEncoder().encode(from.markdown);
  const toEnc = new TextEncoder().encode(to.markdown);
  const fromParts = extractHeading(from.markdown);
  const toParts = extractHeading(to.markdown);
  const lines = diffLines(from.markdown, to.markdown);
  let addedLineCount = 0;
  let removedLineCount = 0;
  for (const l of lines) {
    if (l.op === "add") addedLineCount++;
    else if (l.op === "remove") removedLineCount++;
  }

  const rawDiff: RawTextDiff = {
    identical: from.markdown === to.markdown,
    firstDiffByteOffset: firstDiffByteOffset(from.markdown, to.markdown),
    fromByteLength: fromEnc.byteLength,
    toByteLength: toEnc.byteLength,
    heading: {
      from: fromParts.headingLine,
      to: toParts.headingLine,
      equal: fromParts.headingLine === toParts.headingLine,
    },
    lines,
    addedLineCount,
    removedLineCount,
    omittedMarkersFrom: countOmissionMarkers(from.markdown),
    omittedMarkersTo: countOmissionMarkers(to.markdown),
  };

  const fromRefSet = new Set(from.commentaryRefs);
  const toRefSet = new Set(to.commentaryRefs);
  const sharedRefs = from.commentaryRefs.filter((r) => toRefSet.has(r));
  const onlyInFromRefs = from.commentaryRefs.filter((r) => !toRefSet.has(r));
  const onlyInToRefs = to.commentaryRefs.filter((r) => !fromRefSet.has(r));

  const commentary: CommentaryComparison = {
    fromRefs: from.commentaryRefs,
    toRefs: to.commentaryRefs,
    sharedRefs,
    onlyInFromRefs,
    onlyInToRefs,
    fromMatched: from.commentaries,
    toMatched: to.commentaries,
    unmatchedRefs: {
      from: from.unmatchedCommentaryRefs,
      to: to.unmatchedCommentaryRefs,
    },
    ambiguousRefs: {
      from: from.ambiguousCommentaryRefs,
      to: to.ambiguousCommentaryRefs,
    },
  };

  const unsigned = {
    version: 1 as const,
    type: COMPARISON_RAW_TYPE,
    canonicalUri,
    hops: 1 as const,
    status: "comparable" as const,
    from,
    to,
    rawDiff,
    commentary,
    bundleCoverage,
    unresolvedQuestions,
  };
  return { ...unsigned, artifactCid: computeDagJsonCidSync(unsigned) };
}

// ---------------------------------------------------------------------------
// Separate, versioned normalized reading (`civic-reading-norm-v1`)
// ---------------------------------------------------------------------------

/**
 * Normalize one emitted Markdown heading for `civic-reading-norm-v1`:
 * strips leading `#` markers, collapses internal whitespace, and strips trailing `.` punctuation.
 * Preserves omission markers (`...` / `. . . .`) inside headings!
 */
function normalizeHeadingV1(headingLine: string | null): string | null {
  if (headingLine === null) return null;
  const cleaned = headingLine
    .replace(/^#+\s*/, "")
    .replace(OMISSION_MARKER_RE, " __OMISSION__ ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\.+$/, "")
    .trim();
  return cleaned.replace(/\s*__OMISSION__\s*/g, " ... ").replace(/\s+/g, " ").trim();
}

/**
 * Normalize a section body for `civic-reading-norm-v1`:
 *   - Drops the generated first Markdown heading (evaluated separately).
 *   - Normalizes `\r\n` -> `\n` and trailing spaces.
 *   - Preserves statutory omission markers (`. . . .` / `...` / `…`) as canonical `[OMITTED]` tokens
 *     so repealed/omitted subsections (e.g. HRA 1998 §6(4)) are NEVER treated as whitespace/punctuation!
 *   - Joins structural line breaks immediately after subsection/paragraph labels like `(1)\nText` or `(a)\nText`
 *     into `(1) Text` / `(a) Text` (the primary enacted-vs-revised XML formatter difference in CLML).
 *   - Collapses runs of spaces/tabs within each line.
 */
export function normalizeSectionMarkdownV1(markdown: string): NormalizedReadingSummary {
  const { headingLine, body } = extractHeading(markdown);
  const headingText = normalizeHeadingV1(headingLine);
  const omissionMarkerCount = countOmissionMarkers(body);

  // Replace omission markers before whitespace/punctuation normalization so they remain explicit tokens.
  const withCanonicalOmissions = body
    .replace(/\r\n/g, "\n")
    .replace(OMISSION_MARKER_RE, " [OMITTED] ");

  // Join enacted-style broken label lines: "(1)\nText" or " (a)\nText" -> "(1) Text" / "(a) Text"
  const joinedLabels = withCanonicalOmissions.replace(
    /(^|\n)[ \t]*(\([0-9a-zA-Z]+\))[ \t]*\n[ \t]*(?=\S)/g,
    "$1$2 ",
  );

  const normalizedLines = joinedLabels
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .filter((line) => line.length > 0);

  const normalizedBody = normalizedLines.join("\n");

  // Lowercase ASCII words (keeping `[omitted]` as an explicit word token `omitted_marker` so
  // omitted subsections surface in word/bigram deltas, never silently disappearing).
  const wordSource = normalizedBody
    .replace(/\[OMITTED\]/g, " __omitted__ ")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  const words = wordSource.match(/[a-z0-9_]+/g) ?? [];

  const bigrams: string[] = [];
  for (let i = 0; i + 1 < words.length; i++) {
    bigrams.push(`${words[i]} ${words[i + 1]}`);
  }

  return {
    normalizedBody,
    headingText,
    omissionMarkerCount,
    words,
    bigrams,
  };
}

function multisetDiff(fromItems: readonly string[], toItems: readonly string[]): {
  readonly added: readonly string[];
  readonly removed: readonly string[];
} {
  const fromCounts = new Map<string, number>();
  const toCounts = new Map<string, number>();
  for (const w of fromItems) fromCounts.set(w, (fromCounts.get(w) ?? 0) + 1);
  for (const w of toItems) toCounts.set(w, (toCounts.get(w) ?? 0) + 1);

  const added: string[] = [];
  const removed: string[] = [];
  for (const [k, count] of toCounts) {
    if (count > (fromCounts.get(k) ?? 0)) added.push(k);
  }
  for (const [k, count] of fromCounts) {
    if (count > (toCounts.get(k) ?? 0)) removed.push(k);
  }
  return { added: added.sort(), removed: removed.sort() };
}

/**
 * Derive a separate, versioned normalized comparison (`civic-reading-norm-v1`) from an
 * existing `RawSectionComparison`, referencing its exact source CIDs without rewriting it.
 *
 * If the raw comparison is `"incomplete"` (missing/withheld input), no normalized delta is
 * produced and the missing-input questions carry forward verbatim.
 */
export function deriveNormalizedComparisonV1(
  raw: RawSectionComparison,
): NormalizedSectionComparison {
  const sourceCids = {
    fromRootSnapshotCid: raw.from.rootSnapshotCid,
    toRootSnapshotCid: raw.to.rootSnapshotCid,
    fromBundleCid: raw.from.bundleCid,
    toBundleCid: raw.to.bundleCid,
    fromSectionBlockCid: raw.from.status === "present" ? raw.from.sectionBlockCid : null,
    toSectionBlockCid: raw.to.status === "present" ? raw.to.sectionBlockCid : null,
  };

  if (raw.status !== "comparable" || raw.from.status !== "present" || raw.to.status !== "present") {
    const unsigned = {
      version: 1 as const,
      type: COMPARISON_NORMALIZED_TYPE,
      recipeId: NORMALIZED_READING_RECIPE_V1,
      canonicalUri: raw.canonicalUri,
      status: "incomplete" as const,
      sourceRawComparisonCid: raw.artifactCid,
      sourceCids,
      from: null,
      to: null,
      normalizedDiff: null,
      unresolvedQuestions: raw.unresolvedQuestions,
    };
    return { ...unsigned, artifactCid: computeDagJsonCidSync(unsigned) };
  }

  const fromNorm = normalizeSectionMarkdownV1(raw.from.markdown);
  const toNorm = normalizeSectionMarkdownV1(raw.to.markdown);
  const headingEqualNormalized = fromNorm.headingText === toNorm.headingText;
  const bodyEqualNormalized = fromNorm.normalizedBody === toNorm.normalizedBody;
  const omissionMarkersChanged = fromNorm.omissionMarkerCount !== toNorm.omissionMarkerCount;
  const identical = headingEqualNormalized && bodyEqualNormalized && !omissionMarkersChanged;

  const wordDelta = multisetDiff(fromNorm.words, toNorm.words);
  const bigramDelta = multisetDiff(fromNorm.bigrams, toNorm.bigrams);
  const lines = diffLines(fromNorm.normalizedBody, toNorm.normalizedBody);

  const normalizedDiff: NormalizedDiffDelta = {
    identical,
    formattingOnlyChange: !raw.rawDiff!.identical && identical,
    headingEqualNormalized,
    omissionMarkerCountFrom: fromNorm.omissionMarkerCount,
    omissionMarkerCountTo: toNorm.omissionMarkerCount,
    omissionMarkersChanged,
    wordsAdded: wordDelta.added,
    wordsRemoved: wordDelta.removed,
    bigramsAdded: bigramDelta.added,
    bigramsRemoved: bigramDelta.removed,
    lines,
  };

  const unsigned = {
    version: 1 as const,
    type: COMPARISON_NORMALIZED_TYPE,
    recipeId: NORMALIZED_READING_RECIPE_V1,
    canonicalUri: raw.canonicalUri,
    status: "comparable" as const,
    sourceRawComparisonCid: raw.artifactCid,
    sourceCids,
    from: fromNorm,
    to: toNorm,
    normalizedDiff,
    unresolvedQuestions: [],
  };
  return { ...unsigned, artifactCid: computeDagJsonCidSync(unsigned) };
}

/**
 * Contrast the baseline raw comparison and the derived normalized reading side-by-side.
 */
export function buildSectionPairWitnessReport(
  raw: RawSectionComparison,
  normalized: NormalizedSectionComparison = deriveNormalizedComparisonV1(raw),
): SectionPairWitnessReport {
  if (raw.status !== "comparable" || normalized.status !== "comparable" || !raw.rawDiff || !normalized.normalizedDiff) {
    return {
      canonicalUri: raw.canonicalUri,
      raw,
      normalized,
      contrast: {
        status: "incomplete",
        rawIdentical: null,
        normalizedIdentical: null,
        classification: "incomplete_evidence",
      },
    };
  }

  const rawIdentical = raw.rawDiff.identical;
  const normalizedIdentical = normalized.normalizedDiff.identical;
  const classification = rawIdentical
    ? "identical_raw"
    : normalizedIdentical
      ? "formatting_only_under_norm_v1"
      : "substantive_change";

  return {
    canonicalUri: raw.canonicalUri,
    raw,
    normalized,
    contrast: {
      status: "comparable",
      rawIdentical,
      normalizedIdentical,
      classification,
    },
  };
}
