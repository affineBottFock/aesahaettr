/** 11C: local factual inspection followed by independent 11B deliberation. */
import { canonicalJson } from "../storage/cid-codec.ts";
import {
  DEFAULT_TOOTHPICK_WORLD, assessFacts, compareObservers, computeDagJsonCid,
  createDeliberationLedger, createWorldEvidence, recordDeliberation,
  type DisagreementRecordV1, type FactualAssessment, type GoalProfileV1,
  type ResourceWorldSpec, type Truth, type WorldEvidenceInput, type WorldEvidenceV1,
} from "./deliberation.ts";

// The mill knows the conditional effects of its runs locally. The survey
// connecting those effects to the settlement and the forecast are one hop away.
const depth = { feasible: 0, reserveSafeFull: 0, reserveSafeReduced: 0, coupled: 1, futureInflowRange: 1 } as const;
export type Premise = keyof typeof depth;
const keys = Object.keys(depth) as Premise[];
type Readings = Partial<Pick<WorldEvidenceInput, Premise>>;
export type InspectionQuestion = "fullHarmsReserve" | "reducedHarmsReserve";
export interface InspectionPlan {
  readonly question: InspectionQuestion;
  readonly radius: 0 | 1;
  /** Previously selected receipts, opened to construct the baseline view. */
  readonly initial: readonly Premise[];
  /** Additional local reads allowed after the baseline. */
  readonly budget: number;
}

interface Receipt {
  readonly key: Premise;
  readonly value: Truth | NonNullable<WorldEvidenceInput["futureInflowRange"]>;
  readonly source: string;
  readonly receiptCid: string;
}

export interface LocalArchive {
  readonly archiveCid: string;
  readonly world: ResourceWorldSpec;
  readonly index: Readonly<Partial<Record<Premise, string>>>;
  readonly open: (key: Premise) => Receipt;
}

function archiveId({ world, index }: Pick<LocalArchive, "world" | "index">): string {
  return computeDagJsonCid({ type: "aesa-inspection-archive-v1", world, index });
}

/** Ingestion is separate from inspection. Omission means absent; an explicit
 * Unknown is a real receipt that may be opened without settling a question. */
export function sealLocalArchive(
  readings: Readings,
  sources: Partial<Record<Premise, string>> = {},
  world: ResourceWorldSpec = DEFAULT_TOOTHPICK_WORLD,
): LocalArchive {
  const snapshot = Object.freeze({ ...world });
  const receipts = new Map<Premise, Receipt>();
  for (const key of keys) {
    const raw = readings[key];
    if (raw === undefined) continue;
    const value = typeof raw === "object" ? Object.freeze({ min: raw.min, max: raw.max }) : raw;
    if (key === "futureInflowRange") {
      if (typeof value !== "object" || !Number.isFinite(value.min) || !Number.isFinite(value.max) || value.min > value.max) {
        throw new RangeError("Invalid archived inflow interval");
      }
    } else if (value !== "unknown" && value !== "refuted" && value !== "established") {
      throw new TypeError(`Invalid reading for ${key}`);
    }
    const body = { key, value, source: sources[key] ?? key };
    receipts.set(key, Object.freeze({ ...body, receiptCid: computeDagJsonCid(body) }));
  }
  const index = Object.freeze(Object.fromEntries(Array.from(receipts, ([key, r]) => [key, r.receiptCid])));
  return Object.freeze({
    archiveCid: archiveId({ world: snapshot, index }), world: snapshot, index,
    open(key: Premise) {
      const receipt = receipts.get(key);
      if (!receipt) throw new Error(`No local receipt for ${key}`);
      return receipt;
    },
  });
}

export interface InspectionStep {
  readonly opened: readonly Premise[];
  readonly evidence: WorldEvidenceV1;
  readonly facts: FactualAssessment;
  readonly pending: readonly Premise[];
  readonly next: Premise | null;
  readonly status: "read" | "settled" | "budget_exhausted" | "out_of_scope" | "absent" | "inconclusive";
}

export interface InspectionTraceV1 {
  readonly type: "aesa-inspection-trace-v1";
  readonly archiveCid: string;
  /** Public commitments plus only the receipts actually opened. The sorted
   * 11B evidence.sources alone cannot bind a receipt to its premise. */
  readonly index: LocalArchive["index"];
  readonly receipts: readonly Receipt[];
  readonly plan: InspectionPlan;
  readonly steps: readonly InspectionStep[];
  readonly additionalReads: number;
  readonly traceCid: string;
}

/** Only the public index and the inspected view participate in choosing a read.
 * The question is harm, not permission: the caller need not care about it. */
function pendingFor(question: InspectionQuestion, evidence: WorldEvidenceV1, facts: FactualAssessment): Premise[] {
  if (facts[question] !== "unknown") return [];
  const safe = question === "fullHarmsReserve" ? "reserveSafeFull" : "reserveSafeReduced";
  const missing: Premise[] = [];
  if (evidence[safe] === "unknown") missing.push(safe);
  if (evidence.coupled === "unknown") missing.push("coupled");
  if (evidence[safe] === "unknown") missing.push("futureInflowRange");
  return missing;
}

export function inspectLocally(archive: LocalArchive, request: InspectionPlan): InspectionTraceV1 {
  const { question, radius, budget } = request;
  if ((question !== "fullHarmsReserve" && question !== "reducedHarmsReserve") ||
      (radius !== 0 && radius !== 1) || !Number.isSafeInteger(budget) || budget < 0) {
    throw new RangeError("Invalid inspection question, radius or budget");
  }
  if (archiveId(archive) !== archive.archiveCid) throw new Error("Invalid archive manifest");
  const initial = keys.filter(key => request.initial.includes(key));
  if (initial.length !== request.initial.length || initial.some(key => depth[key] > radius || !archive.index[key])) {
    throw new Error("Initial receipts must be distinct, local and within scope");
  }
  const plan = { question, radius, budget, initial };
  const steps: InspectionStep[] = [];
  const opened = new Map<Premise, Receipt>();
  const read = (key: Premise) => {
    const receipt = archive.open(key);
    const { receiptCid, ...body } = receipt;
    if (body.key !== key || receiptCid !== archive.index[key] || computeDagJsonCid(body) !== receiptCid) {
      throw new Error(`Receipt does not match archive entry: ${key}`);
    }
    opened.set(key, receipt);
  };
  initial.forEach(read);
  for (;;) {
    // Do not spread archived evidence here: 11B derives safety at construction.
    const readings: Readings = Object.fromEntries(Array.from(opened, ([key, receipt]) => [key, receipt.value]));
    const evidence = createWorldEvidence({
      feasible: "unknown", coupled: "unknown", reserveSafeFull: "unknown", reserveSafeReduced: "unknown",
      ...readings, sources: Array.from(opened.values(), r => r.receiptCid),
    }, archive.world);
    const facts = assessFacts(evidence);
    const pending = pendingFor(question, evidence, facts);
    const unread = pending.filter(key => !opened.has(key) && archive.index[key]);
    const next = unread.find(key => depth[key] <= radius) ?? null;
    const status = !pending.length ? "settled"
      : next ? (steps.length < budget ? "read" : "budget_exhausted")
      : unread.length ? "out_of_scope"
      : pending.some(key => opened.has(key)) ? "inconclusive" : "absent";
    steps.push({ opened: [...opened.keys()], evidence, facts, pending, next, status });
    if (status !== "read" || !next) break;
    read(next);
  }
  const body = {
    type: "aesa-inspection-trace-v1" as const, archiveCid: archive.archiveCid,
    index: { ...archive.index }, receipts: [...opened.values()],
    plan, steps, additionalReads: opened.size - initial.length,
  };
  return { ...body, traceCid: computeDagJsonCid(body) };
}

/** Replay from the sealed archive, not from purported intermediate verdicts. */
export function verifyInspection(archive: LocalArchive, trace: InspectionTraceV1): boolean {
  if (archive.archiveCid !== trace.archiveCid) return false;
  try {
    return canonicalJson(inspectLocally(archive, trace.plan)) === canonicalJson(trace);
  } catch {
    return false;
  }
}

/** One 11B revision per view. Replaying the same trace under another obligation
 * needs no archive access. For an externally supplied trace verify it first. */
export function deliberateInspection(trace: InspectionTraceV1, profile: GoalProfileV1, createdAt: string) {
  const { traceCid, ...body } = trace;
  if (computeDagJsonCid(body) !== traceCid || !trace.steps.length) throw new Error("Invalid inspection trace");
  if (profile.explorationRadius !== trace.plan.radius) throw new Error("Profile and inspection radius differ");
  let ledger = createDeliberationLedger(profile.observerId, trace.steps[0]!.evidence.world);
  for (const step of trace.steps) {
    const result = recordDeliberation(ledger, step.evidence, profile, createdAt);
    if (canonicalJson(result.decision.facts) !== canonicalJson(step.facts)) throw new Error("Inspection facts do not replay");
    ledger = result.ledger;
  }
  const link = {
    type: "aesa-inspection-decisions-v1" as const, traceCid, profileCid: profile.profileCid,
    decisionCids: ledger.decisions.map(d => d.decisionCid),
  };
  return { ...link, ledger, linkCid: computeDagJsonCid(link) };
}

/** Check a supplied history with an independently chosen archive and profile.
 * This verifies reproducibility, not who ran it or whether its timestamp is true. */
export function verifyInspectionHistory(
  archive: LocalArchive, trace: InspectionTraceV1, profile: GoalProfileV1,
  history: ReturnType<typeof deliberateInspection>,
): boolean {
  if (!verifyInspection(archive, trace)) return false;
  try {
    const createdAt = history.ledger.decisions[0]?.createdAt;
    if (typeof createdAt !== "string") return false;
    return canonicalJson(deliberateInspection(trace, profile, createdAt)) === canonicalJson(history);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Trace-Level First-Divergence Analysis (Possession -> Inspection ->
// Acknowledgement -> Care)
// ---------------------------------------------------------------------------

export type DivergenceStage =
  | "none"
  | "possession"
  | "inspection"
  | "acknowledgement"
  | "care";

export interface InspectedAccount {
  readonly trace: InspectionTraceV1;
  readonly profile: GoalProfileV1;
  readonly history: ReturnType<typeof deliberateInspection>;
  /** Optional sealed archive for full receipt-level verification and possession check. */
  readonly archive?: LocalArchive;
}

export interface InspectionComparisonV1 {
  readonly version: 1;
  readonly type: "aesa-inspection-comparison-v1";
  readonly observerAId: string;
  readonly observerBId: string;
  readonly archiveACid: string;
  readonly archiveBCid: string;
  readonly traceACid: string;
  readonly traceBCid: string;
  readonly linkACid: string;
  readonly linkBCid: string;
  /** First observed divergence, skipping unrelated unopened differences when a later stage differs. */
  readonly firstDivergenceStage: DivergenceStage;
  /** All differing stages, including possession differences unrelated to the decision. */
  readonly divergingStages: readonly Exclude<DivergenceStage, "none">[];
  readonly sameArchive: boolean;
  readonly sameInspectedReceipts: boolean;
  readonly sameAcknowledgedFacts: boolean;
  readonly sameObligations: boolean;
  readonly sameRecommendation: boolean;
  /** True when identical recommendations conceal a divergence at possession, inspection, acknowledgement, or care. */
  readonly concealedDifference: boolean;
  /** Keys opened by only one observer in their final inspected view. */
  readonly openedOnlyByA: readonly Premise[];
  readonly openedOnlyByB: readonly Premise[];
  /** Keys opened by both observers whose witnessed receipt CIDs differ. */
  readonly differingReceiptKeys: readonly Premise[];
  /** First step index (0-based) where the two traces' opened/status/facts differ, or null if identical. */
  readonly firstDifferingStep: number | null;
  /** Underlying 11B content-addressed disagreement record comparing the final decisions. */
  readonly disagreement: DisagreementRecordV1;
  readonly summary: string;
  readonly comparisonCid: string;
}

function verifyAccountIntegrity(account: InspectedAccount, label: string): void {
  const { trace, profile, history, archive } = account;
  // Without an independent archive we can still check the claimed manifest,
  // every opened receipt and the search path, not the origin of the archive.
  const source = archive ?? {
    archiveCid: trace.archiveCid,
    world: history.ledger.world,
    index: trace.index,
    open(key: Premise) {
      const receipt = trace.receipts.find(r => r.key === key);
      if (!receipt) throw new Error(`Missing opened receipt: ${key}`);
      return receipt;
    },
  };
  if (!verifyInspectionHistory(source, trace, profile, history)) {
    throw new Error(`Account ${label} failed ${archive ? "archive-backed" : "trace-only"} history verification`);
  }
}

/**
 * Compare two inspected accounts and determine the earliest stage in
 *   Possession -> Inspection -> Acknowledgement -> Care
 * where they diverge — including when both observers produce the exact same
 * final recommendation (ignorance, indifference, and disagreement producing
 * identical observable behaviour).
 */
export function compareInspectionHistories(
  accountA: InspectedAccount,
  accountB: InspectedAccount,
): InspectionComparisonV1 {
  verifyAccountIntegrity(accountA, "A");
  verifyAccountIntegrity(accountB, "B");

  const finalStepA = accountA.trace.steps.at(-1)!;
  const finalStepB = accountB.trace.steps.at(-1)!;
  const finalDecA = accountA.history.ledger.decisions.at(-1)!;
  const finalDecB = accountB.history.ledger.decisions.at(-1)!;

  const disagreement = compareObservers(
    { decision: finalDecA, evidence: finalStepA.evidence, profile: accountA.profile },
    { decision: finalDecB, evidence: finalStepB.evidence, profile: accountB.profile },
  );

  const openedSetA = new Set(finalStepA.opened);
  const openedSetB = new Set(finalStepB.opened);
  const openedOnlyByA = keys.filter(k => openedSetA.has(k) && !openedSetB.has(k));
  const openedOnlyByB = keys.filter(k => openedSetB.has(k) && !openedSetA.has(k));

  const { trace: a } = accountA;
  const { trace: b } = accountB;
  const differingReceiptKeys = keys.filter(k =>
    openedSetA.has(k) && openedSetB.has(k) && a.index[k] !== b.index[k],
  );
  const sameArchive = a.archiveCid === b.archiveCid;
  const sameInspectedReceipts =
    openedOnlyByA.length === 0 && openedOnlyByB.length === 0 && differingReceiptKeys.length === 0;
  const sameAcknowledgedFacts = finalStepA.facts.factsCid === finalStepB.facts.factsCid;
  const sameObligations =
    accountA.profile.protectReserve === accountB.profile.protectReserve &&
    accountA.profile.preferProduction === accountB.profile.preferProduction &&
    accountA.profile.allowReduced === accountB.profile.allowReduced;
  const sameRecommendation = finalDecA.recommended === finalDecB.recommended;

  // Locate first step where the two inspection traces differ
  let firstDifferingStep: number | null = null;
  const maxSteps = Math.max(accountA.trace.steps.length, accountB.trace.steps.length);
  for (let i = 0; i < maxSteps; i++) {
    const sa = accountA.trace.steps[i];
    const sb = accountB.trace.steps[i];
    if (!sa || !sb || canonicalJson(sa) !== canonicalJson(sb)) {
      firstDifferingStep = i;
      break;
    }
  }

  // Compare what the observers did separately from what the receipts said.
  // Equal numbers of reads can still conceal different next keys or stop reasons.
  const process = ({ plan, steps }: InspectionTraceV1) => canonicalJson({
    plan, path: steps.map(({ opened, next, status }) => ({ opened, next, status })),
  });
  const sameInspectionProcess = process(a) === process(b);

  // Classify diverging stages cleanly:
  //   - possession: archives differ
  //   - inspection: inspection plan/steps or opened key sets differ
  //   - acknowledgement: acknowledged factual assessments differ (factsCid differs)
  //   - care: obligations / priorities / action-set policy differ
  const divergingStages: Exclude<DivergenceStage, "none">[] = [];
  if (!sameArchive) divergingStages.push("possession");
  if (!sameInspectionProcess) divergingStages.push("inspection");
  if (!sameAcknowledgedFacts) divergingStages.push("acknowledgement");
  if (!sameObligations) divergingStages.push("care");

  // A shared search that reaches different steps on different archives has
  // already encountered a possession difference (including a missing key).
  // Ignore unrelated unopened differences when reporting a later divergence.
  const possessionSurfaced = differingReceiptKeys.length > 0 ||
    openedOnlyByA.some(k => !b.index[k]) || openedOnlyByB.some(k => !a.index[k]) ||
    (canonicalJson(a.plan) === canonicalJson(b.plan) && firstDifferingStep !== null);
  const firstDivergenceStage: DivergenceStage = !sameArchive && possessionSurfaced
    ? "possession"
    : divergingStages.find(stage => stage !== "possession") ?? divergingStages[0] ?? "none";

  // Only flag a concealed difference when the two accounts actually differ in
  // inspected receipts, inspection process, acknowledged facts, or care — not
  // solely in unopened archive receipts that neither observer ever looked at.
  const substantiveDivergence =
    !sameInspectedReceipts || !sameInspectionProcess || !sameAcknowledgedFacts || !sameObligations;
  const concealedDifference = sameRecommendation && substantiveDivergence;

  const summary =
    firstDivergenceStage === "none"
      ? `Accounts are identical across possession, inspection, acknowledgement, and care (${finalDecA.recommended}).`
      : concealedDifference
        ? `Both recommend ${finalDecA.recommended}, concealing divergence first at ${firstDivergenceStage} (stages: [${divergingStages.join(", ")}]).`
        : sameRecommendation
          ? `Accounts agree on ${finalDecA.recommended} with identical inspected receipts, facts, and obligations (archives differ only in unopened receipts).`
          : `Recommendations diverge (${finalDecA.recommended} vs ${finalDecB.recommended}); first divergence at ${firstDivergenceStage} (stages: [${divergingStages.join(", ")}]).`;

  const body = {
    version: 1 as const,
    type: "aesa-inspection-comparison-v1" as const,
    observerAId: accountA.profile.observerId,
    observerBId: accountB.profile.observerId,
    archiveACid: accountA.trace.archiveCid,
    archiveBCid: accountB.trace.archiveCid,
    traceACid: accountA.trace.traceCid,
    traceBCid: accountB.trace.traceCid,
    linkACid: accountA.history.linkCid,
    linkBCid: accountB.history.linkCid,
    firstDivergenceStage,
    divergingStages,
    sameArchive,
    sameInspectedReceipts,
    sameAcknowledgedFacts,
    sameObligations,
    sameRecommendation,
    concealedDifference,
    openedOnlyByA,
    openedOnlyByB,
    differingReceiptKeys,
    firstDifferingStep,
    disagreement,
    summary,
  };
  return { ...body, comparisonCid: computeDagJsonCid(body) };
}
