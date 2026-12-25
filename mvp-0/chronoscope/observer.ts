/**
 * Chronoscope §4 — Observer-Owned Premise Ledger & Selective Re-Evaluation
 * (`chronoscope/observer.ts`).
 *
 * ZERO `node:*` imports — browser and Node safe.
 *
 * Design principles (from Action Plan 10 · §4):
 *   - No watcher service, global score, or new primitive in `core/`.
 *   - Each consumer (observer) owns its own append-only premise -> dependent
 *     conclusions ledger (plain JSON file or in-memory state).
 *   - Every incoming observation is content-addressed (`observationCid`) and
 *     classified deterministically against the observer's current premise set:
 *       1. `"duplicate"`      — identical observationCid (or identical subject + contentCid) already recorded -> zero work prompted.
 *       2. `"unrelated"`      — subject is not a premise of any recorded conclusion -> zero work prompted.
 *       3. `"relevant"`       — subject matches an active premise with a new contentCid (non-contradictory update or newly supplied previously-missing premise) -> prompts ONLY the affected dependents!
 *       4. `"contradictory"`  — subject matches an active premise AND asserts a conflicting fact/verdict (e.g., witness refutation, failing test/CLI check, or conflicting root/content for the same version tag) -> prompts ONLY the affected dependents and records an explicit conflict/supersession note!
 *   - **Historical conclusions are ALWAYS preserved**: re-evaluation appends a
 *     new versioned conclusion revision referencing `supersedesConclusionCid`
 *     rather than mutating or deleting prior conclusions.
 */

import {
  CODEC_DAG_JSON,
  canonicalJson,
  cidV1BytesFromDigest,
  encodeCidV1String,
  sha256Sync,
} from "../storage/cid-codec.ts";

export const OBSERVER_LEDGER_TYPE = "aesa-chronoscope-observer-ledger-v1" as const;
export const OBSERVER_OBSERVATION_TYPE = "aesa-chronoscope-observation-v1" as const;
export const OBSERVER_CONCLUSION_TYPE = "aesa-chronoscope-conclusion-v1" as const;
export const OBSERVER_EVENT_TYPE = "aesa-chronoscope-eval-event-v1" as const;

export type ObservationClassification =
  | "duplicate"
  | "unrelated"
  | "relevant"
  | "contradictory";

export type PremiseKind =
  | "section_version"
  | "missing_premise"
  | "slice_root"
  | "repo_artifact"
  | "cli_observation"
  | "test_observation";

export interface PremiseRef {
  /** Stable logical key (e.g. `ukpga/1998/46#section-57@enacted` or `repo:cap:0a-graph`). */
  readonly subjectKey: string;
  readonly kind: PremiseKind;
  /** Content CID currently witnessed for this premise, or `null` when explicitly missing/unwitnessed. */
  readonly contentCid: string | null;
  /** Optional corpus/domain tag (e.g. `"uk-ukpga"`, `"repo-aesa"`). */
  readonly corpusId?: string;
  /** Optional semantic status asserted by the premise (e.g. `"verified"`, `"missing"`, `"pass"`, `"fail"`). */
  readonly status?: string;
}

export interface ObserverObservationV1 {
  readonly version: 1;
  readonly type: typeof OBSERVER_OBSERVATION_TYPE;
  readonly subjectKey: string;
  readonly kind: PremiseKind;
  readonly corpusId: string;
  /** Content CID of the observed artifact/bytes/report (or `null` for an explicit absence). */
  readonly contentCid: string | null;
  /** Semantic verdict/status of this observation (e.g. `"witnessed"`, `"pass"`, `"fail"`, `"refuted"`). */
  readonly status: "witnessed" | "pass" | "fail" | "refuted" | "missing";
  /** Optional explicit conflict target (e.g. claiming to refute or contradict a specific prior observation/content CID). */
  readonly contradictsCid?: string;
  /** Human/machine summary of what was observed. */
  readonly summary: string;
  readonly observedAt: string;
  readonly observationCid: string;
}

export interface ObserverConclusionV1 {
  readonly version: 1;
  readonly type: typeof OBSERVER_CONCLUSION_TYPE;
  /** Stable logical ID shared across historical revisions of the same conclusion (e.g. `conc:scotland57-ni24`). */
  readonly conclusionId: string;
  /** Monotonic revision number within `conclusionId` (1, 2, ...). */
  readonly revision: number;
  /** Previous revision's `conclusionCid` if this revision supersedes an earlier one (history preserved!). */
  readonly supersedesConclusionCid: string | null;
  readonly corpusId: string;
  readonly recipeId: string;
  readonly premises: readonly PremiseRef[];
  readonly status:
    | "mapped"
    | "verified"
    | "incomplete"
    | "needs_reevaluation"
    | "contradicted"
    | "superseded";
  readonly summary: string;
  readonly payload?: unknown;
  readonly createdAt: string;
  readonly conclusionCid: string;
}

export interface EvaluationEventV1 {
  readonly version: 1;
  readonly type: typeof OBSERVER_EVENT_TYPE;
  readonly observationCid: string;
  readonly subjectKey: string;
  readonly classification: ObservationClassification;
  /** Exact `conclusionId`s prompted for re-evaluation (empty for `duplicate` and `unrelated`). */
  readonly promptedConclusionIds: readonly string[];
  /** Unrelated or unaffected `conclusionId`s explicitly skipped (avoids wasted recomputation). */
  readonly skippedConclusionIds: readonly string[];
  readonly reason: string;
  readonly recordedAt: string;
  readonly eventCid: string;
}

export interface ObserverLedgerStateV1 {
  readonly version: 1;
  readonly type: typeof OBSERVER_LEDGER_TYPE;
  readonly observerId: string;
  /** Append-only log of ALL observations seen by this observer (never deleted). */
  readonly observations: readonly ObserverObservationV1[];
  /** Append-only log of ALL conclusion revisions (historical conclusions preserved forever!). */
  readonly conclusions: readonly ObserverConclusionV1[];
  /** Current head `conclusionCid` per `conclusionId`. */
  readonly headByConclusionId: Readonly<Record<string, string>>;
  /** Inverted index: `subjectKey -> conclusionId[]` (consumer's own premise -> dependent lookup). */
  readonly dependentsBySubject: Readonly<Record<string, readonly string[]>>;
  /** Append-only log of every classification & selective prompt decision. */
  readonly events: readonly EvaluationEventV1[];
}

export function computeDagJsonCid(value: unknown): string {
  const bytes = new TextEncoder().encode(canonicalJson(value));
  return encodeCidV1String(cidV1BytesFromDigest(sha256Sync(bytes), CODEC_DAG_JSON));
}

export function createObserverLedger(observerId: string): ObserverLedgerStateV1 {
  return {
    version: 1,
    type: OBSERVER_LEDGER_TYPE,
    observerId,
    observations: [],
    conclusions: [],
    headByConclusionId: {},
    dependentsBySubject: {},
    events: [],
  };
}

export function createObservation(params: {
  readonly subjectKey: string;
  readonly kind: PremiseKind;
  readonly corpusId: string;
  readonly contentCid: string | null;
  readonly status: ObserverObservationV1["status"];
  readonly summary: string;
  readonly observedAt: string;
  readonly contradictsCid?: string;
}): ObserverObservationV1 {
  const unsigned = {
    version: 1 as const,
    type: OBSERVER_OBSERVATION_TYPE,
    subjectKey: params.subjectKey,
    kind: params.kind,
    corpusId: params.corpusId,
    contentCid: params.contentCid,
    status: params.status,
    ...(params.contradictsCid ? { contradictsCid: params.contradictsCid } : {}),
    summary: params.summary,
    observedAt: params.observedAt,
  };
  return {
    ...unsigned,
    observationCid: computeDagJsonCid(unsigned),
  };
}

/**
 * Record a new conclusion (or a new revision of an existing conclusion) in the
 * observer's ledger. Historical revisions are NEVER deleted or mutated; the
 * previous head remains intact in `ledger.conclusions` and is linked via
 * `supersedesConclusionCid`.
 */
export function recordConclusion(
  ledger: ObserverLedgerStateV1,
  params: {
    readonly conclusionId: string;
    readonly corpusId: string;
    readonly recipeId: string;
    readonly premises: readonly PremiseRef[];
    readonly status: ObserverConclusionV1["status"];
    readonly summary: string;
    readonly payload?: unknown;
    readonly createdAt: string;
  },
): { readonly ledger: ObserverLedgerStateV1; readonly conclusion: ObserverConclusionV1 } {
  const prevHeadCid = ledger.headByConclusionId[params.conclusionId] ?? null;
  const prevHead = prevHeadCid
    ? ledger.conclusions.find((c) => c.conclusionCid === prevHeadCid) ?? null
    : null;

  const unsigned = {
    version: 1 as const,
    type: OBSERVER_CONCLUSION_TYPE,
    conclusionId: params.conclusionId,
    revision: prevHead ? prevHead.revision + 1 : 1,
    supersedesConclusionCid: prevHeadCid,
    corpusId: params.corpusId,
    recipeId: params.recipeId,
    premises: [...params.premises].sort((a, b) =>
      a.subjectKey < b.subjectKey ? -1 : a.subjectKey > b.subjectKey ? 1 : 0,
    ),
    status: params.status,
    summary: params.summary,
    ...(params.payload !== undefined ? { payload: params.payload } : {}),
    createdAt: params.createdAt,
  };
  const conclusion: ObserverConclusionV1 = {
    ...unsigned,
    conclusionCid: computeDagJsonCid(unsigned),
  };

  // Rebuild premise -> dependent lookup from active heads (keeping all historical conclusions untouched)
  const nextHeads: Record<string, string> = {
    ...ledger.headByConclusionId,
    [params.conclusionId]: conclusion.conclusionCid,
  };
  const nextConclusions = [...ledger.conclusions, conclusion];
  const depMap = new Map<string, Set<string>>();
  for (const [cidKey, headCid] of Object.entries(nextHeads)) {
    const head = nextConclusions.find((c) => c.conclusionCid === headCid);
    if (!head) continue;
    for (const p of head.premises) {
      let s = depMap.get(p.subjectKey);
      if (!s) {
        s = new Set();
        depMap.set(p.subjectKey, s);
      }
      s.add(cidKey);
    }
  }
  const dependentsBySubject: Record<string, readonly string[]> = {};
  for (const [k, v] of [...depMap.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    dependentsBySubject[k] = [...v].sort();
  }

  return {
    ledger: {
      ...ledger,
      conclusions: nextConclusions,
      headByConclusionId: nextHeads,
      dependentsBySubject,
    },
    conclusion,
  };
}

/**
 * Ingest an observation into the observer's ledger, classify it deterministically
 * (`duplicate`, `unrelated`, `relevant`, or `contradictory`), and determine the
 * exact minimal set of dependent conclusions that need re-evaluation.
 *
 * Historical conclusions are preserved untouched; if callers wish to record a
 * re-evaluated conclusion, they call `recordConclusion(...)` with the new revision
 * (or pass an optional `reevaluate` callback to run only on prompted dependents).
 */
export function ingestObservation(
  ledger: ObserverLedgerStateV1,
  observation: ObserverObservationV1,
  opts: {
    readonly recordedAt?: string;
    readonly reevaluate?: (
      conclusion: ObserverConclusionV1,
      observation: ObserverObservationV1,
      classification: "relevant" | "contradictory",
    ) => {
      readonly status: ObserverConclusionV1["status"];
      readonly summary: string;
      readonly premises?: readonly PremiseRef[];
      readonly payload?: unknown;
    } | null;
  } = {},
): {
  readonly ledger: ObserverLedgerStateV1;
  readonly event: EvaluationEventV1;
  readonly newConclusions: readonly ObserverConclusionV1[];
} {
  const recordedAt = opts.recordedAt ?? observation.observedAt;
  const allActiveIds = Object.keys(ledger.headByConclusionId).sort();

  // 1. Exact re-delivery check: an observation with the exact same `observationCid`
  //    has already been ingested (idempotent re-delivery). Note that a *new*
  //    observation returning a subject to an earlier contentCid (e.g. a Git revert
  //    A -> B -> A) has a distinct `observationCid` and MUST be compared against
  //    each dependent's current active head rather than suppressed by history.
  const isExactCidRedelivery = ledger.observations.some(
    (o) => o.observationCid === observation.observationCid,
  );

  // Also check if every dependent already has this exact premise (contentCid + status) recorded on its current head
  const rawDependents = ledger.dependentsBySubject[observation.subjectKey] ?? [];
  const activeHeads = new Map<string, ObserverConclusionV1>();
  for (const id of allActiveIds) {
    const hCid = ledger.headByConclusionId[id]!;
    const h = ledger.conclusions.find((c) => c.conclusionCid === hCid);
    if (h) activeHeads.set(id, h);
  }

  let classification: ObservationClassification;
  let promptedConclusionIds: string[] = [];
  let reason: string;

  if (isExactCidRedelivery) {
    classification = "duplicate";
    promptedConclusionIds = [];
    reason = `Exact observation ${observation.observationCid} for "${observation.subjectKey}" was already recorded; zero re-evaluation prompted.`;
  } else if (rawDependents.length === 0) {
    classification = "unrelated";
    promptedConclusionIds = [];
    reason = `Subject "${observation.subjectKey}" is not a premise of any active conclusion; zero re-evaluation prompted.`;
  } else {
    // Compare incoming observation against each dependent's recorded premise for this subjectKey
    const changedDependents: string[] = [];
    let hasContradiction = false;
    const contradictionNotes: string[] = [];

    for (const depId of rawDependents) {
      const head = activeHeads.get(depId);
      if (!head) continue;
      const prem = head.premises.find((p) => p.subjectKey === observation.subjectKey);
      if (!prem) continue;

      const sameContent = prem.contentCid === observation.contentCid;
      const sameStatus = (prem.status ?? "witnessed") === observation.status;

      // Explicit contradiction signals:
      //  a) observation explicitly marks status "refuted" or "fail" against a passing/witnessed premise,
      //  b) observation explicitly cites `contradictsCid` matching the premise's contentCid,
      //  c) slice_root or fixed-version premise changed contentCid when prior premise was already witnessed (conflicting root/witness for the same immutable key!)
      const explicitRefutation =
        observation.status === "refuted" ||
        (observation.status === "fail" && prem.status === "pass") ||
        (observation.contradictsCid !== undefined &&
          prem.contentCid !== null &&
          observation.contradictsCid === prem.contentCid);

      const conflictingWitnessedRoot =
        (prem.kind === "slice_root" || prem.kind === "section_version") &&
        observation.contentCid !== null &&
        (prem.status === "conflict" || (prem.contentCid !== null && prem.contentCid !== observation.contentCid));

      if (explicitRefutation || conflictingWitnessedRoot) {
        if (!sameContent || !sameStatus || observation.contradictsCid === prem.contentCid) {
          hasContradiction = true;
          changedDependents.push(depId);
          contradictionNotes.push(
            `${depId}: premise "${prem.subjectKey}" had (${prem.contentCid ?? "null"}, ${prem.status ?? "witnessed"}) vs incoming (${observation.contentCid ?? "null"}, ${observation.status})`,
          );
        }
      } else if (!sameContent || !sameStatus) {
        changedDependents.push(depId);
      }
    }

    if (changedDependents.length === 0) {
      classification = "duplicate";
      promptedConclusionIds = [];
      reason = `All dependent conclusions for "${observation.subjectKey}" already match (${observation.contentCid ?? "null"}, ${observation.status}); zero re-evaluation prompted.`;
    } else if (hasContradiction) {
      classification = "contradictory";
      promptedConclusionIds = changedDependents.sort();
      reason = `Contradictory observation on "${observation.subjectKey}" conflicts with active premise(s): ${contradictionNotes.join("; ")}. Prompting ${promptedConclusionIds.length} affected dependent(s) while preserving historical conclusions.`;
    } else {
      classification = "relevant";
      promptedConclusionIds = changedDependents.sort();
      reason = `Relevant new observation on "${observation.subjectKey}" updates ${promptedConclusionIds.length} dependent conclusion(s) while skipping ${allActiveIds.length - promptedConclusionIds.length} unaffected conclusion(s).`;
    }
  }

  const promptedSet = new Set(promptedConclusionIds);
  const skippedConclusionIds = allActiveIds.filter((id) => !promptedSet.has(id));

  const unsignedEvent = {
    version: 1 as const,
    type: OBSERVER_EVENT_TYPE,
    observationCid: observation.observationCid,
    subjectKey: observation.subjectKey,
    classification,
    promptedConclusionIds,
    skippedConclusionIds,
    reason,
    recordedAt,
  };
  const event: EvaluationEventV1 = {
    ...unsignedEvent,
    eventCid: computeDagJsonCid(unsignedEvent),
  };

  // Append observation (unless exact CID already present) and event
  const nextObservations = ledger.observations.some(
    (o) => o.observationCid === observation.observationCid,
  )
    ? ledger.observations
    : [...ledger.observations, observation];

  let nextLedger: ObserverLedgerStateV1 = {
    ...ledger,
    observations: nextObservations,
    events: [...ledger.events, event],
  };

  // Optionally run selective re-evaluation ONLY on prompted dependents
  const newConclusions: ObserverConclusionV1[] = [];
  if (
    opts.reevaluate &&
    (classification === "relevant" || classification === "contradictory")
  ) {
    for (const depId of promptedConclusionIds) {
      const head = activeHeads.get(depId);
      if (!head) continue;
      const updated = opts.reevaluate(head, observation, classification);
      if (!updated) continue;
      const nextPremises =
        updated.premises ??
        head.premises.map((p) =>
          p.subjectKey === observation.subjectKey
            ? {
                ...p,
                contentCid: observation.contentCid,
                status: observation.status,
              }
            : p,
        );
      const rec = recordConclusion(nextLedger, {
        conclusionId: head.conclusionId,
        corpusId: head.corpusId,
        recipeId: head.recipeId,
        premises: nextPremises,
        status: updated.status,
        summary: updated.summary,
        ...(updated.payload !== undefined ? { payload: updated.payload } : {}),
        createdAt: recordedAt,
      });
      nextLedger = rec.ledger;
      newConclusions.push(rec.conclusion);
    }
  }

  return { ledger: nextLedger, event, newConclusions };
}

/** An immutable evidence address is not a live feed. Keep all distinct blocks,
 * even if two workers delivered them in opposite orders. Never infer truth or
 * select a winner by timestamp. Only use with already checked observations. */
function fixedAssessment(subjectKey: string, observations: readonly ObserverObservationV1[]) {
  const blocks = new Set<string>();
  for (const o of observations) {
    if (o.subjectKey === subjectKey && o.status === 'witnessed' && o.contentCid) blocks.add(o.contentCid);
  }
  const contentCids = [...blocks].sort();
  const conflict = contentCids.length > 1;
  const status: ObserverConclusionV1['status'] = conflict ? 'contradicted' : blocks.size ? 'needs_reevaluation' : 'incomplete';
  const summary = conflict ? 'Conflicting blocks; review all versions.' : blocks.size ? 'Evidence available for review.' : 'Awaiting evidence.';
  const premises: PremiseRef[] = [{ subjectKey, kind: 'section_version',
    contentCid: blocks.size === 1 ? contentCids[0]! : null,
    status: conflict ? 'conflict' : blocks.size ? 'witnessed' : 'missing' }];
  return { status, summary, premises, payload: { contentCids } };
}

/** The registration half of the join. Do not re-deliver old events to wake a new subscriber. */
export function registerFixedPremise(ledger: ObserverLedgerStateV1, input: {
  conclusionId: string; subjectKey: string; corpusId: string; recipeId: string; createdAt: string;
}) {
  const { subjectKey, ...metadata } = input;
  const head = ledger.conclusions.find(c => c.conclusionCid === ledger.headByConclusionId[input.conclusionId]);
  if (head) {
    if (head.premises[0]?.subjectKey !== subjectKey || head.corpusId !== input.corpusId || head.recipeId !== input.recipeId)
      throw new Error('Cannot retarget a fixed premise');
    return { ledger, conclusion: head };
  }
  return recordConclusion(ledger, { ...metadata, ...fixedAssessment(subjectKey, ledger.observations) });
}

/** The delivery half, for a ledger of fixed premises. An identical block with
 * new acquisition metadata is provenance, not a reason to rerun a conclusion. */
export function observeFixedPremise(ledger: ObserverLedgerStateV1, observation: ObserverObservationV1, recordedAt: string) {
  if (!observation.contentCid || observation.status !== 'witnessed' || observation.contradictsCid)
    throw new Error('Expected a checked fixed-address block');
  const prior = ledger.observations.some(o => o.subjectKey === observation.subjectKey && o.contentCid === observation.contentCid);
  if (prior) return ledger;
  const assessment = fixedAssessment(observation.subjectKey, [...ledger.observations, observation]);
  return ingestObservation(ledger, observation, { recordedAt, reevaluate: () => assessment }).ledger;
}

/**
 * Return the full immutable history of a `conclusionId` (from revision 1 to head).
 */
export function getConclusionHistory(
  ledger: ObserverLedgerStateV1,
  conclusionId: string,
): readonly ObserverConclusionV1[] {
  return ledger.conclusions
    .filter((c) => c.conclusionId === conclusionId)
    .sort((a, b) => a.revision - b.revision);
}
