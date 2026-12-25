/**
 * Bounded reciprocal-delta association probe (`civic/reciprocal-delta.ts`).
 *
 * ZERO `node:*` imports — pure deterministic algorithm over an already-hydrated
 * `CivicAtlasSession` slice, producing replayable candidate associations and
 * bounded unresolved inquiries (Action Plan 10 · §2).
 *
 * Frozen baseline specification (`reciprocal-delta-v1`):
 *   1. Eligible revised sections in the target slice: Markdown length in [200, 4096]
 *      JS string units (UTF-16 code units).
 *   2. Query the slice L1 BM25 index with the section's raw Markdown (top 10).
 *   3. Select the first hit belonging to a different Act (`doc.actIdPath !== actIdPath`).
 *   4. Keep only reciprocal (mutual) pairs: A selects B AND B selects A.
 *   5. Exclude pairs where either Act bundle records a section-level citation edge
 *      from that section to the other Act (`edge.targetIdPath === otherAct` and
 *      `edge.sourceSectionUri === canonicalUri`).
 *   6. Match available enacted counterparts by `localId` within the same shard
 *      (single hop via `enactedBundleCid`, never guessing or recursing).
 *   7. Strip the first Markdown heading (`/^#+\s+.*\n?/`), extract lowercase ASCII
 *      words (`/[a-z]+/g`), form adjacent word bigrams, and compare gains with gains
 *      and losses with losses between enacted -> revised on both sides.
 *   8. Inspect referenced textual-amendment (`F`) commentary target instruments ONLY
 *      AFTER pair and delta selection, to measure corroboration without leaking
 *      annotations into candidate generation.
 *   9. Emit bounded, non-executing `CivicInquiryV1` questions when a shared delta
 *      points to an out-of-shard amending instrument or lacks local explanatory
 *      evidence. A question never grants execution authority.
 */

import {
  CODEC_DAG_JSON,
  canonicalJson,
  cidV1BytesFromDigest,
  encodeCidV1String,
  sha256Sync,
} from "../storage/cid-codec.ts";
import type { CivicAtlasSession } from "./atlas-reader.ts";
import type { CivicActBundleBlock, CivicSectionBlock } from "./atlas-types.ts";
import type { LawCommentary } from "./clml-parser.ts";

export const RECIPROCAL_DELTA_POLICY_V1 = "reciprocal-delta-v1" as const;
export const RECIPROCAL_DELTA_RUN_TYPE = "aesa-civic-probe-run-v1" as const;
export const RECIPROCAL_DELTA_PAIR_TYPE = "aesa-civic-reciprocal-pair-v1" as const;
export const CIVIC_INQUIRY_TYPE = "aesa-civic-inquiry-v1" as const;

export interface ReciprocalDeltaBudget {
  readonly maxCandidates?: number;
  readonly maxBytes?: number;
  readonly maxDepth?: number;
  readonly minMarkdownLen?: number;
  readonly maxMarkdownLen?: number;
  readonly topK?: number;
}

export interface ReciprocalDeltaSectionRef {
  readonly canonicalUri: string;
  readonly actIdPath: string;
  readonly localId: string;
  readonly actTitle: string;
  readonly sectionTitle: string;
  readonly revisedBundleCid: string;
  readonly revisedSectionBlockCid: string;
  readonly enactedBundleCid: string | null;
  readonly enactedSectionBlockCid: string | null;
  readonly bm25ScoreToPeer: number;
}

export interface PostSelectionFNoteCorroboration {
  readonly aTargetIdPaths: readonly string[];
  readonly bTargetIdPaths: readonly string[];
  readonly sharedTargetIdPaths: readonly string[];
  readonly aFNotes: readonly {
    readonly id: string;
    readonly text: string;
    readonly targets: readonly { readonly targetIdPath: string; readonly targetSubRef: string | null }[];
  }[];
  readonly bFNotes: readonly {
    readonly id: string;
    readonly text: string;
    readonly targets: readonly { readonly targetIdPath: string; readonly targetSubRef: string | null }[];
  }[];
}

export interface ReciprocalDeltaPairRecord {
  readonly version: 1;
  readonly type: typeof RECIPROCAL_DELTA_PAIR_TYPE;
  readonly policyId: typeof RECIPROCAL_DELTA_POLICY_V1;
  readonly corpusId: string;
  readonly sliceId: string;
  readonly rootSnapshotCid: string;
  readonly a: ReciprocalDeltaSectionRef;
  readonly b: ReciprocalDeltaSectionRef;
  readonly bothEnactedAvailable: boolean;
  readonly sharedGains: readonly string[];
  readonly sharedLosses: readonly string[];
  readonly hasSharedDelta: boolean;
  readonly postSelectionCorroboration: PostSelectionFNoteCorroboration;
  readonly hasSharedFNoteTarget: boolean;
  readonly artifactCid: string;
}

export type InquiryStopReason =
  | "out_of_shard_instrument"
  | "no_shared_f_note_target"
  | "missing_enacted_counterpart"
  | "budget_candidates_reached"
  | "budget_bytes_reached";

export interface CivicInquiryV1 {
  readonly version: 1;
  readonly type: typeof CIVIC_INQUIRY_TYPE;
  readonly policyId: typeof RECIPROCAL_DELTA_POLICY_V1;
  readonly authority: "none";
  readonly questionKind:
    | "inspect_shared_amending_instrument"
    | "find_common_cause_for_shared_delta"
    | "supply_missing_enacted_counterpart";
  readonly inputs: {
    readonly corpusId: string;
    readonly sliceId: string;
    readonly rootSnapshotCid: string;
    readonly pairArtifactCid: string;
    readonly sectionA: {
      readonly canonicalUri: string;
      readonly revisedSectionBlockCid: string;
      readonly enactedSectionBlockCid: string | null;
    };
    readonly sectionB: {
      readonly canonicalUri: string;
      readonly revisedSectionBlockCid: string;
      readonly enactedSectionBlockCid: string | null;
    };
    readonly sharedGains: readonly string[];
    readonly sharedLosses: readonly string[];
  };
  readonly requestedEvidence: {
    readonly candidateInstruments: readonly {
      readonly targetIdPath: string;
      readonly targetSubRefs: readonly string[];
      readonly inLocalSlice: boolean;
    }[];
    readonly requiredCheck: string;
  };
  readonly acceptance: {
    readonly predicate: string;
    readonly allowAbstention: true;
    readonly requiresIndependentRootCheck: true;
  };
  readonly limits: {
    readonly maxCandidates: number;
    readonly maxBytes: number;
    readonly maxDepth: number;
  };
  readonly stopReason: InquiryStopReason;
  readonly prompt: string;
  readonly inquiryCid: string;
}

export interface ReciprocalDeltaRunSummary {
  readonly version: 1;
  readonly type: typeof RECIPROCAL_DELTA_RUN_TYPE;
  readonly policyId: typeof RECIPROCAL_DELTA_POLICY_V1;
  readonly corpusId: string;
  readonly sliceId: string;
  readonly rootSnapshotCid: string;
  readonly limits: {
    readonly maxCandidates: number;
    readonly maxBytes: number;
    readonly maxDepth: number;
    readonly minMarkdownLen: number;
    readonly maxMarkdownLen: number;
    readonly topK: number;
  };
  /** V1 pairs have URI-only endpoints. Do not choose between competing references. */
  readonly ambiguousReferences: readonly {
    readonly variant: "revised" | "enacted";
    readonly canonicalUri: string;
    readonly sectionBlockCids: readonly string[];
  }[];
  readonly counts: {
    readonly xmlActs: number;
    readonly actsWithoutEnacted: number;
    readonly nonSection: number;
    readonly ambiguousSections: number;
    readonly invalidSectionAddress: number;
    readonly missingSectionBlock: number;
    readonly tooShort: number;
    readonly tooLong: number;
    readonly eligibleWithoutEnacted: number;
    readonly noExternalHit: number;
    readonly externalNotMutual: number;
    readonly pairsWithoutBothEnacted: number;
    readonly sharedDeltaLocalOnly: number;
    readonly indexedSectionsInSlice: number;
    readonly eligibleQueries: number;
    readonly mutualPairs: number;
    readonly excludedByDirectCitation: number;
    readonly uncitedMutualPairs: number;
    readonly withBothEnacted: number;
    readonly withSharedDelta: number;
    readonly withSharedFNoteTarget: number;
    readonly emittedPairs: number;
    readonly emittedInquiries: number;
    readonly droppedPairsByBudget: number;
    readonly droppedInquiriesByBudget: number;
  };
  readonly truncated: boolean;
  readonly stopReason: "completed" | "budget_candidates_reached" | "budget_bytes_reached";
  readonly elapsedMs: number;
}

export interface ReciprocalDeltaProbeResult {
  readonly summary: ReciprocalDeltaRunSummary;
  readonly pairs: readonly ReciprocalDeltaPairRecord[];
  readonly inquiries: readonly CivicInquiryV1[];
}

function computeDagJsonCidSync(value: unknown): string {
  const bytes = new TextEncoder().encode(canonicalJson(value));
  const digest = sha256Sync(bytes);
  return encodeCidV1String(cidV1BytesFromDigest(digest, CODEC_DAG_JSON));
}

function stripFirstHeading(markdown: string): string {
  const trimmed = markdown.replace(/\r\n/g, "\n");
  return trimmed.replace(/^\s*#+\s+[^\n]*(?:\n|$)/, "");
}

/**
 * Frozen `reciprocal-delta-v1` bigram extractor:
 * Remove the first Markdown heading, extract lowercase ASCII words (`[a-z]+`),
 * and return the unique set of adjacent word bigrams.
 */
export function extractHeadinglessAsciiBigramsV1(markdown: string): Set<string> {
  const body = stripFirstHeading(markdown).toLowerCase();
  const words = body.match(/[a-z]+/g);
  const out = new Set<string>();
  if (!words || words.length < 2) return out;
  for (let i = 0; i + 1 < words.length; i++) {
    out.add(`${words[i]} ${words[i + 1]}`);
  }
  return out;
}

function computeBigramDelta(
  enactedMarkdown: string,
  revisedMarkdown: string,
): { readonly gains: Set<string>; readonly losses: Set<string> } {
  const before = extractHeadinglessAsciiBigramsV1(enactedMarkdown);
  const after = extractHeadinglessAsciiBigramsV1(revisedMarkdown);
  const gains = new Set<string>();
  const losses = new Set<string>();
  for (const bg of after) {
    if (!before.has(bg)) gains.add(bg);
  }
  for (const bg of before) {
    if (!after.has(bg)) losses.add(bg);
  }
  return { gains, losses };
}

function intersectSorted(a: Set<string>, b: Set<string>): string[] {
  const out: string[] = [];
  for (const item of a) {
    if (b.has(item)) out.push(item);
  }
  return out.sort();
}

function hasRecordedSectionCitationToAct(
  bundle: CivicActBundleBlock,
  sectionCanonicalUri: string,
  section: CivicSectionBlock,
  otherActIdPath: string,
): boolean {
  if (section.directCitations.includes(otherActIdPath)) return true;
  for (const edge of bundle.citationEdges) {
    if (edge.targetIdPath === otherActIdPath && edge.sourceSectionUri === sectionCanonicalUri) {
      return true;
    }
  }
  return false;
}

function extractPostSelectionFNotes(
  bundle: CivicActBundleBlock,
  section: CivicSectionBlock,
): {
  readonly targets: Set<string>;
  readonly notes: {
    readonly id: string;
    readonly text: string;
    readonly targets: readonly { readonly targetIdPath: string; readonly targetSubRef: string | null }[];
  }[];
  readonly subRefsByTarget: Map<string, Set<string>>;
} {
  const refSet = new Set(section.commentaryRefs);
  const targets = new Set<string>();
  const subRefsByTarget = new Map<string, Set<string>>();
  const notes: {
    readonly id: string;
    readonly text: string;
    readonly targets: readonly { readonly targetIdPath: string; readonly targetSubRef: string | null }[];
  }[] = [];

  for (const comm of bundle.commentaries as readonly LawCommentary[]) {
    if (comm.type !== "F" || !refSet.has(comm.id)) continue;
    const noteTargets: { readonly targetIdPath: string; readonly targetSubRef: string | null }[] = [];
    for (const c of comm.citations) {
      if (!c.targetIdPath) continue;
      targets.add(c.targetIdPath);
      noteTargets.push({ targetIdPath: c.targetIdPath, targetSubRef: c.targetSubRef });
      let subs = subRefsByTarget.get(c.targetIdPath);
      if (!subs) {
        subs = new Set<string>();
        subRefsByTarget.set(c.targetIdPath, subs);
      }
      if (c.targetSubRef) subs.add(c.targetSubRef);
    }
    notes.push({ id: comm.id, text: comm.text, targets: noteTargets });
  }
  return { targets, notes, subRefsByTarget };
}

export type ProbeDisposition = 'nonSection' | 'ambiguousSections' | 'invalidSectionAddress' | 'missingSectionBlock'
  | 'tooShort' | 'tooLong' | 'noExternalHit' | 'externalNotMutual' | 'directCitation' | 'missingEdition' | 'noSharedDelta' | 'sharedDelta';
export type ProbeObservation = { disposition: ProbeDisposition; canonicalUri: string; sectionBlockCid: string;
  year: number; peer: string | null };

/**
 * Execute the frozen `reciprocal-delta-v1` probe on one already-loaded shard of `session`.
 */
export function runReciprocalDeltaV1(
  session: CivicAtlasSession,
  sliceId: string,
  budget: ReciprocalDeltaBudget = {},
  observe?: (row: ProbeObservation) => void,
): ReciprocalDeltaProbeResult {
  const t0 = performance.now();
  const sliceDesc = session.getSliceDescriptor(sliceId);
  if (!sliceDesc) {
    throw new Error(`Unknown slice "${sliceId}" in corpus "${session.index.corpusId}"`);
  }
  if (!session.isSliceLoaded(sliceId)) {
    throw new Error(`Slice "${sliceId}" is not loaded in this session`);
  }
  if (!session.hasSearchIndex(sliceId)) {
    throw new Error(`Slice "${sliceId}" has no L1 search index`);
  }

  const minMarkdownLen = budget.minMarkdownLen ?? 200;
  const maxMarkdownLen = budget.maxMarkdownLen ?? 4096;
  const topK = budget.topK ?? 10;
  const maxCandidates = budget.maxCandidates ?? Number.MAX_SAFE_INTEGER;
  const maxBytes = budget.maxBytes ?? Number.MAX_SAFE_INTEGER;
  const maxDepth = budget.maxDepth ?? 1;

  // Gather all Acts belonging to this slice and cache their bundles + sections in memory.
  const sliceActs = session.index.acts.filter((a) => a.sliceId === sliceId && a.bundleCid !== null);
  const localActSet = new Set(sliceActs.map((a) => a.idPath));
  const revisedBundleByAct = new Map<string, { cid: string; bundle: CivicActBundleBlock }>();
  const enactedBundleByAct = new Map<string, { cid: string; bundle: CivicActBundleBlock }>();
  const enactedSectionByActAndLocal = new Map<
    string,
    Map<string, { cid: string; section: CivicSectionBlock }>
  >();

  interface EligibleSection {
    readonly canonicalUri: string;
    readonly actIdPath: string;
    readonly localId: string;
    readonly actTitle: string;
    readonly revisedBundleCid: string;
    readonly revisedSectionBlockCid: string;
    readonly section: CivicSectionBlock;
  }

  const ambiguousReferences: ReciprocalDeltaRunSummary["ambiguousReferences"][number][] = [];
  // Count before kind/length filters and before loading any section. Even an
  // ineligible sibling makes a URI-only endpoint unsafe for receipt replay.
  function uniqueRefs(bundle: CivicActBundleBlock, variant: "enacted" | "revised") {
    const groups = new Map<string, string[]>();
    for (const ref of bundle.sections) {
      const key = variant === "enacted" ? `${bundle.idPath}#${ref.localId}` : ref.canonicalUri;
      const group = groups.get(key) ?? [];
      group.push(ref.sectionBlockCid);
      groups.set(key, group);
    }
    for (const [canonicalUri, cids] of groups) {
      if (cids.length > 1) ambiguousReferences.push({ variant, canonicalUri, sectionBlockCids: cids.sort() });
    }
    return bundle.sections.filter(ref => ref.canonicalUri === `${bundle.idPath}#${ref.localId}` &&
      groups.get(ref.canonicalUri)?.length === 1);
  }
  const eligible: EligibleSection[] = [];
  const eligibleByUri = new Map<string, EligibleSection>();
  let indexedSectionsInSlice = 0, eligibleWithoutEnacted = 0, sharedDeltaLocalOnly = 0;
  const excluded = { nonSection:0, ambiguousSections:0, invalidSectionAddress:0, missingSectionBlock:0, tooShort:0, tooLong:0 };

  for (const act of sliceActs) {
    const revVer = session.getActVersion(act.idPath, "revised");
    if (!revVer) continue;
    revisedBundleByAct.set(act.idPath, { cid: revVer.bundleCid, bundle: revVer.bundle });

    const enVer = session.getActVersion(act.idPath, "enacted");
    if (enVer) {
      enactedBundleByAct.set(act.idPath, { cid: enVer.bundleCid, bundle: enVer.bundle });
      const byLocal = new Map<string, { cid: string; section: CivicSectionBlock }>();
      for (const sRef of uniqueRefs(enVer.bundle, "enacted")) {
        const sBlk = session.getSectionBlock(sRef.sectionBlockCid);
        if (sBlk) byLocal.set(sRef.localId, { cid: sRef.sectionBlockCid, section: sBlk });
      }
      enactedSectionByActAndLocal.set(act.idPath, byLocal);
    }

    indexedSectionsInSlice += revVer.bundle.sections.length;
    const unique = new Set(uniqueRefs(revVer.bundle, "revised"));
    for (const sRef of revVer.bundle.sections) {
      const skip = (disposition: keyof typeof excluded) => {
        excluded[disposition]++;
        observe?.({ disposition, canonicalUri:sRef.canonicalUri, sectionBlockCid:sRef.sectionBlockCid, year:act.year, peer:null });
      };
      if (sRef.kind !== "section") { skip('nonSection'); continue; }
      if (!unique.has(sRef)) {
        skip(sRef.canonicalUri === `${act.idPath}#${sRef.localId}` ? 'ambiguousSections' : 'invalidSectionAddress');
        continue;
      }
      const sBlk = session.getSectionBlock(sRef.sectionBlockCid);
      if (!sBlk) { skip('missingSectionBlock'); continue; }
      const len = sBlk.markdown.length;
      if (len < minMarkdownLen) { skip('tooShort'); continue; }
      if (len > maxMarkdownLen) { skip('tooLong'); continue; }
      if (!enactedSectionByActAndLocal.get(act.idPath)?.has(sRef.localId)) eligibleWithoutEnacted++;
      const item: EligibleSection = {
        canonicalUri: sRef.canonicalUri,
        actIdPath: act.idPath,
        localId: sRef.localId,
        actTitle: revVer.bundle.title,
        revisedBundleCid: revVer.bundleCid,
        revisedSectionBlockCid: sRef.sectionBlockCid,
        section: sBlk,
      };
      eligible.push(item);
      eligibleByUri.set(item.canonicalUri, item);
    }
  }

  // Deterministic ordering by canonicalUri before querying
  eligible.sort((a, b) => (a.canonicalUri < b.canonicalUri ? -1 : a.canonicalUri > b.canonicalUri ? 1 : 0));

  // Step 1: Query slice L1 BM25 for each eligible section and record first external-Act match in topK.
  const bestExternal = new Map<string, { targetUri: string; score: number }>();
  const search = session.prepareSliceProbe(sliceId);
  for (const item of eligible) {
    const hits = search(item.section.markdown, topK);
    for (const h of hits) {
      if (h.doc.actIdPath !== item.actIdPath) {
        bestExternal.set(item.canonicalUri, { targetUri: h.doc.canonicalUri, score: h.score });
        break;
      }
    }
  }

  // Step 2: Reciprocal (mutual) external-Act pairs, deduplicated as canonical ordered pairs (aUri < bUri).
  const mutualCandidates: Array<{
    readonly a: EligibleSection;
    readonly b: EligibleSection;
    readonly scoreAtoB: number;
    readonly scoreBtoA: number;
  }> = [];

  function record(a: EligibleSection, disposition: ProbeDisposition) {
    observe?.({ disposition, canonicalUri:a.canonicalUri, sectionBlockCid:a.revisedSectionBlockCid,
      year:session.getActEntry(a.actIdPath)!.year, peer:bestExternal.get(a.canonicalUri)?.targetUri ?? null });
  }
  for (const a of eligible) {
    const hitA = bestExternal.get(a.canonicalUri);
    if (!hitA) { record(a, 'noExternalHit'); continue; }
    const hitB = bestExternal.get(hitA.targetUri);
    if (!hitB || hitB.targetUri !== a.canonicalUri) { record(a, 'externalNotMutual'); continue; }
    if (!(a.canonicalUri < hitA.targetUri)) continue;
    const b = eligibleByUri.get(hitA.targetUri);
    if (!b) continue;
    mutualCandidates.push({ a, b, scoreAtoB: hitA.score, scoreBtoA: hitB.score });
  }

  // Step 3: Exclude pairs with a recorded section-level citation to the other Act in either direction.
  let excludedByDirectCitation = 0;
  let uncitedMutualPairs = 0;
  let withBothEnacted = 0;
  let withSharedDelta = 0;
  let withSharedFNoteTarget = 0;

  const pairs: ReciprocalDeltaPairRecord[] = [];
  const inquiries: CivicInquiryV1[] = [];
  let emittedBytes = 0;
  let droppedPairsByBudget = 0;
  let droppedInquiriesByBudget = 0;
  let truncated = false;
  let runStopReason: ReciprocalDeltaRunSummary["stopReason"] = "completed";
  const encoder = new TextEncoder();

  for (const cand of mutualCandidates) {
    const aBundle = revisedBundleByAct.get(cand.a.actIdPath)!.bundle;
    const bBundle = revisedBundleByAct.get(cand.b.actIdPath)!.bundle;

    const cited =
      hasRecordedSectionCitationToAct(aBundle, cand.a.canonicalUri, cand.a.section, cand.b.actIdPath) ||
      hasRecordedSectionCitationToAct(bBundle, cand.b.canonicalUri, cand.b.section, cand.a.actIdPath);
    if (cited) {
      record(cand.a, 'directCitation');
      record(cand.b, 'directCitation');
      excludedByDirectCitation++;
      continue;
    }
    uncitedMutualPairs++;

    const enA = enactedSectionByActAndLocal.get(cand.a.actIdPath)?.get(cand.a.localId) ?? null;
    const enB = enactedSectionByActAndLocal.get(cand.b.actIdPath)?.get(cand.b.localId) ?? null;
    const enBundleA = enactedBundleByAct.get(cand.a.actIdPath) ?? null;
    const enBundleB = enactedBundleByAct.get(cand.b.actIdPath) ?? null;
    const bothEnactedAvailable = enA !== null && enB !== null;

    let sharedGains: string[] = [];
    let sharedLosses: string[] = [];
    if (bothEnactedAvailable) {
      withBothEnacted++;
      const dA = computeBigramDelta(enA.section.markdown, cand.a.section.markdown);
      const dB = computeBigramDelta(enB.section.markdown, cand.b.section.markdown);
      sharedGains = intersectSorted(dA.gains, dB.gains);
      sharedLosses = intersectSorted(dA.losses, dB.losses);
    }
    const hasSharedDelta = sharedGains.length > 0 || sharedLosses.length > 0;
    if (hasSharedDelta) withSharedDelta++;
    const disposition = !bothEnactedAvailable ? 'missingEdition' : hasSharedDelta ? 'sharedDelta' : 'noSharedDelta';
    record(cand.a, disposition);
    record(cand.b, disposition);

    // Step 4: Inspect F-note targets strictly AFTER selection.
    const fA = extractPostSelectionFNotes(aBundle, cand.a.section);
    const fB = extractPostSelectionFNotes(bBundle, cand.b.section);
    const sharedTargetIdPaths = intersectSorted(fA.targets, fB.targets);
    const hasSharedFNoteTarget = hasSharedDelta && sharedTargetIdPaths.length > 0;
    if (hasSharedFNoteTarget) {
      withSharedFNoteTarget++;
      if (sharedTargetIdPaths.every(id => localActSet.has(id))) sharedDeltaLocalOnly++;
    }

    if (pairs.length >= maxCandidates) {
      truncated = true;
      droppedPairsByBudget++;
      runStopReason = "budget_candidates_reached";
      continue;
    }

    const unsignedPair = {
      version: 1 as const,
      type: RECIPROCAL_DELTA_PAIR_TYPE,
      policyId: RECIPROCAL_DELTA_POLICY_V1,
      corpusId: session.index.corpusId,
      sliceId,
      rootSnapshotCid: sliceDesc.rootSnapshotCid,
      a: {
        canonicalUri: cand.a.canonicalUri,
        actIdPath: cand.a.actIdPath,
        localId: cand.a.localId,
        actTitle: cand.a.actTitle,
        sectionTitle: cand.a.section.title,
        revisedBundleCid: cand.a.revisedBundleCid,
        revisedSectionBlockCid: cand.a.revisedSectionBlockCid,
        enactedBundleCid: enBundleA?.cid ?? null,
        enactedSectionBlockCid: enA?.cid ?? null,
        bm25ScoreToPeer: cand.scoreAtoB,
      },
      b: {
        canonicalUri: cand.b.canonicalUri,
        actIdPath: cand.b.actIdPath,
        localId: cand.b.localId,
        actTitle: cand.b.actTitle,
        sectionTitle: cand.b.section.title,
        revisedBundleCid: cand.b.revisedBundleCid,
        revisedSectionBlockCid: cand.b.revisedSectionBlockCid,
        enactedBundleCid: enBundleB?.cid ?? null,
        enactedSectionBlockCid: enB?.cid ?? null,
        bm25ScoreToPeer: cand.scoreBtoA,
      },
      bothEnactedAvailable,
      sharedGains,
      sharedLosses,
      hasSharedDelta,
      postSelectionCorroboration: {
        aTargetIdPaths: [...fA.targets].sort(),
        bTargetIdPaths: [...fB.targets].sort(),
        sharedTargetIdPaths,
        aFNotes: fA.notes,
        bFNotes: fB.notes,
      },
      hasSharedFNoteTarget,
    };
    const pairRecord: ReciprocalDeltaPairRecord = {
      ...unsignedPair,
      artifactCid: computeDagJsonCidSync(unsignedPair),
    };

    const pairByteLen = encoder.encode(JSON.stringify(pairRecord)).byteLength;
    if (emittedBytes + pairByteLen > maxBytes) {
      truncated = true;
      droppedPairsByBudget++;
      runStopReason = "budget_bytes_reached";
      continue;
    }
    emittedBytes += pairByteLen;
    pairs.push(pairRecord);

    // Step 5: Generate bounded, non-executing inquiries from discrepancies / missing local evidence.
    if (hasSharedDelta) {
      const candidateInstruments = sharedTargetIdPaths.map((targetIdPath) => {
        const subs = new Set<string>([
          ...(fA.subRefsByTarget.get(targetIdPath) ?? []),
          ...(fB.subRefsByTarget.get(targetIdPath) ?? []),
        ]);
        return {
          targetIdPath,
          targetSubRefs: [...subs].sort(),
          inLocalSlice: localActSet.has(targetIdPath),
        };
      });

      const outOfShardInstruments = candidateInstruments.filter((c) => !c.inLocalSlice);

      if (outOfShardInstruments.length > 0) {
        const unsignedInquiry = {
          version: 1 as const,
          type: CIVIC_INQUIRY_TYPE,
          policyId: RECIPROCAL_DELTA_POLICY_V1,
          authority: "none" as const,
          questionKind: "inspect_shared_amending_instrument" as const,
          inputs: {
            corpusId: session.index.corpusId,
            sliceId,
            rootSnapshotCid: sliceDesc.rootSnapshotCid,
            pairArtifactCid: pairRecord.artifactCid,
            sectionA: {
              canonicalUri: pairRecord.a.canonicalUri,
              revisedSectionBlockCid: pairRecord.a.revisedSectionBlockCid,
              enactedSectionBlockCid: pairRecord.a.enactedSectionBlockCid,
            },
            sectionB: {
              canonicalUri: pairRecord.b.canonicalUri,
              revisedSectionBlockCid: pairRecord.b.revisedSectionBlockCid,
              enactedSectionBlockCid: pairRecord.b.enactedSectionBlockCid,
            },
            sharedGains,
            sharedLosses,
          },
          requestedEvidence: {
            candidateInstruments: outOfShardInstruments,
            requiredCheck:
              "Resolve cited provisions of the candidate amending instrument(s) in their respective shards, verify whether they explicitly address both sections, and report any textual discrepancy between the instrument's wording and the enacted/revised bigram delta without inferring unobserved intermediate versions.",
          },
          acceptance: {
            predicate:
              "Verified receipt/block citation of amending instrument provisions plus literal match or explicit terminology discrepancy against sharedLosses/sharedGains.",
            allowAbstention: true as const,
            requiresIndependentRootCheck: true as const,
          },
          limits: {
            maxCandidates: Math.min(maxCandidates, 50),
            maxBytes: Math.min(maxBytes, 4 * 1024 * 1024),
            maxDepth,
          },
          stopReason: "out_of_shard_instrument" as const,
          prompt: `Shared delta between ${pairRecord.a.canonicalUri} and ${pairRecord.b.canonicalUri} (losses=[${sharedLosses.slice(0, 6).join(", ")}], gains=[${sharedGains.slice(0, 6).join(", ")}]) references out-of-shard instrument(s) [${outOfShardInstruments.map((i) => i.targetIdPath).join(", ")}]. Inspect those instruments and check whether they explain the exact wording change or expose an intermediate terminology gap.`,
        };
        const inquiry: CivicInquiryV1 = {
          ...unsignedInquiry,
          inquiryCid: computeDagJsonCidSync(unsignedInquiry),
        };
        const inqBytes = encoder.encode(JSON.stringify(inquiry)).byteLength;
        if (emittedBytes + inqBytes <= maxBytes) {
          emittedBytes += inqBytes;
          inquiries.push(inquiry);
        } else {
          truncated = true;
          droppedInquiriesByBudget++;
          runStopReason = "budget_bytes_reached";
        }
      } else if (sharedTargetIdPaths.length === 0) {
        const unsignedInquiry = {
          version: 1 as const,
          type: CIVIC_INQUIRY_TYPE,
          policyId: RECIPROCAL_DELTA_POLICY_V1,
          authority: "none" as const,
          questionKind: "find_common_cause_for_shared_delta" as const,
          inputs: {
            corpusId: session.index.corpusId,
            sliceId,
            rootSnapshotCid: sliceDesc.rootSnapshotCid,
            pairArtifactCid: pairRecord.artifactCid,
            sectionA: {
              canonicalUri: pairRecord.a.canonicalUri,
              revisedSectionBlockCid: pairRecord.a.revisedSectionBlockCid,
              enactedSectionBlockCid: pairRecord.a.enactedSectionBlockCid,
            },
            sectionB: {
              canonicalUri: pairRecord.b.canonicalUri,
              revisedSectionBlockCid: pairRecord.b.revisedSectionBlockCid,
              enactedSectionBlockCid: pairRecord.b.enactedSectionBlockCid,
            },
            sharedGains,
            sharedLosses,
          },
          requestedEvidence: {
            candidateInstruments: [
              ...[...fA.targets].map((t) => ({
                targetIdPath: t,
                targetSubRefs: [...(fA.subRefsByTarget.get(t) ?? [])].sort(),
                inLocalSlice: localActSet.has(t),
              })),
              ...[...fB.targets]
                .filter((t) => !fA.targets.has(t))
                .map((t) => ({
                  targetIdPath: t,
                  targetSubRefs: [...(fB.subRefsByTarget.get(t) ?? [])].sort(),
                  inLocalSlice: localActSet.has(t),
                })),
            ].sort((x, y) => (x.targetIdPath < y.targetIdPath ? -1 : x.targetIdPath > y.targetIdPath ? 1 : 0)),
            requiredCheck:
              "Check whether an external amending instrument, commencement order, or independent parallel amendment explains the shared textual delta, or falsify it as coincidental/boilerplate.",
          },
          acceptance: {
            predicate:
              "Either verified amending instrument(s) covering both sections or an explicit falsification/abstention recording missing evidence.",
            allowAbstention: true as const,
            requiresIndependentRootCheck: true as const,
          },
          limits: {
            maxCandidates: Math.min(maxCandidates, 50),
            maxBytes: Math.min(maxBytes, 4 * 1024 * 1024),
            maxDepth,
          },
          stopReason: "no_shared_f_note_target" as const,
          prompt: `Shared delta between ${pairRecord.a.canonicalUri} and ${pairRecord.b.canonicalUri} (losses=[${sharedLosses.slice(0, 6).join(", ")}], gains=[${sharedGains.slice(0, 6).join(", ")}]) has no shared F-note target in ${sliceId}. Determine whether a common cause exists outside this shard or whether the match is coincidental.`,
        };
        const inquiry: CivicInquiryV1 = {
          ...unsignedInquiry,
          inquiryCid: computeDagJsonCidSync(unsignedInquiry),
        };
        const inqBytes = encoder.encode(JSON.stringify(inquiry)).byteLength;
        if (emittedBytes + inqBytes <= maxBytes) {
          emittedBytes += inqBytes;
          inquiries.push(inquiry);
        } else {
          truncated = true;
          droppedInquiriesByBudget++;
          runStopReason = "budget_bytes_reached";
        }
      }
    }
  }

  const elapsedMs = Math.round((performance.now() - t0) * 100) / 100;
  const summary: ReciprocalDeltaRunSummary = {
    version: 1,
    type: RECIPROCAL_DELTA_RUN_TYPE,
    policyId: RECIPROCAL_DELTA_POLICY_V1,
    corpusId: session.index.corpusId,
    sliceId,
    rootSnapshotCid: sliceDesc.rootSnapshotCid,
    limits: {
      maxCandidates: Number.isFinite(maxCandidates) ? maxCandidates : -1,
      maxBytes: Number.isFinite(maxBytes) ? maxBytes : -1,
      maxDepth,
      minMarkdownLen,
      maxMarkdownLen,
      topK,
    },
    ambiguousReferences: ambiguousReferences.sort((a, b) =>
      a.canonicalUri < b.canonicalUri ? -1 : a.canonicalUri > b.canonicalUri ? 1 :
      a.variant < b.variant ? -1 : a.variant > b.variant ? 1 : 0),
    counts: {
      xmlActs: sliceActs.length,
      actsWithoutEnacted: sliceActs.length - enactedBundleByAct.size,
      ...excluded,
      eligibleWithoutEnacted,
      noExternalHit: eligible.length - bestExternal.size,
      externalNotMutual: bestExternal.size - 2 * mutualCandidates.length,
      pairsWithoutBothEnacted: uncitedMutualPairs - withBothEnacted,
      sharedDeltaLocalOnly,
      indexedSectionsInSlice,
      eligibleQueries: eligible.length,
      mutualPairs: mutualCandidates.length,
      excludedByDirectCitation,
      uncitedMutualPairs,
      withBothEnacted,
      withSharedDelta,
      withSharedFNoteTarget,
      emittedPairs: pairs.length,
      emittedInquiries: inquiries.length,
      droppedPairsByBudget,
      droppedInquiriesByBudget,
    },
    truncated,
    stopReason: runStopReason,
    elapsedMs,
  };

  return { summary, pairs, inquiries };
}
