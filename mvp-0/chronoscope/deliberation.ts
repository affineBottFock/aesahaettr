/**
 * Action Plan 11B — Why Are We Playing Pac-Man?
 * (`chronoscope/deliberation.ts`)
 *
 * Counterfactual objectives, observer-relative priorities, evidence-before-interest,
 * addressable disagreement records, and the proxy-vs-purpose (Pac-Man) regression.
 *
 * ZERO `node:*` imports — browser and Node safe.
 * ZERO `core/` modifications — pure Layer-1 deliberation laboratory.
 *
 * Three cleanly separated layers:
 *   1. Observation  — partial, versioned evidence records (content-addressed)
 *   2. Inference    — evidence-bounded factual verdicts F(E) (invariant to goals G)
 *   3. Deliberation — action admissibility & recommendation A(E, G) with full
 *                     append-only revision history and content-addressed
 *                     `DisagreementRecordV1` entities.
 */

import {
  CODEC_DAG_JSON,
  canonicalJson,
  cidV1BytesFromDigest,
  encodeCidV1String,
  sha256Sync,
} from "../storage/cid-codec.ts";

export const DELIB_EVIDENCE_TYPE = "aesa-delib-evidence-v1" as const;
export const DELIB_OBJECTIVE_TYPE = "aesa-delib-objective-v1" as const;
export const DELIB_DECISION_TYPE = "aesa-delib-decision-v1" as const;
export const DELIB_DISAGREEMENT_TYPE = "aesa-delib-disagreement-v1" as const;
export const DELIB_PACMAN_TYPE = "aesa-delib-pacman-v1" as const;

export type Truth = "unknown" | "refuted" | "established";

export type ActionId = "full_run" | "reduced_run" | "stop_run";

export type ActionAdmissibility = "authorized" | "needs_evidence" | "inadmissible";

// ---------------------------------------------------------------------------
// §0 — Miniature Resource-Dependent Production World
// ---------------------------------------------------------------------------

export interface ResourceWorldSpec {
  readonly worldId: string;
  readonly beneficiary: string;
  readonly sharedResource: string;
  readonly settlement: string;
  /** Units of shared resource currently available (known or estimated). */
  readonly initialSupply: number;
  /** Minimum reserve required to sustain the neighbouring settlement. */
  readonly minReserve: number;
  /** Resource draw for full-scale production. */
  readonly fullRunDraw: number;
  /** Resource draw for reduced-scale compromise production. */
  readonly reducedRunDraw: number;
  /** Production output (e.g. units of toothpicks) for full vs reduced run. */
  readonly fullRunOutput: number;
  readonly reducedRunOutput: number;
}

export const DEFAULT_TOOTHPICK_WORLD: ResourceWorldSpec = {
  worldId: "world:toothpick-aquifer-v1",
  beneficiary: "factory:mill-alpha",
  sharedResource: "aquifer:valley-basin-1",
  settlement: "settlement:oakhaven",
  initialSupply: 1000,
  minReserve: 400,
  fullRunDraw: 750, // leaves 250 < 400 (violates reserve if coupled!)
  reducedRunDraw: 450, // leaves 550 >= 400 (safe compromise!)
  fullRunOutput: 1_000_000,
  reducedRunOutput: 500_000,
};

/**
 * Partial, observation-bounded evidence record E over the production world.
 * Each proposition is independently 3-valued (`unknown` = unobserved, NOT false).
 *
 * Also supports attaching numeric supply/inflow readings so §2 and §3 can
 * record factual observations *before* an observer adopts a reserve obligation.
 */
export interface WorldEvidenceV1 {
  readonly version: 1;
  readonly type: typeof DELIB_EVIDENCE_TYPE;
  /** Snapshot of the assumptions under which the reserve readings were evaluated. */
  readonly world: ResourceWorldSpec;
  /** Production is physically & economically feasible. */
  readonly feasible: Truth;
  /** Production draws from the shared settlement resource. */
  readonly coupled: Truth;
  /** Full-scale production preserves the minimum reserve across all compatible futures. */
  readonly reserveSafeFull: Truth;
  /** Reduced-scale production preserves the minimum reserve across all compatible futures. */
  readonly reserveSafeReduced: Truth;
  /** Keep observations distinct from conclusions derived from a forecast. */
  readonly reportedSafety: Pick<WorldEvidenceInput, "reserveSafeFull" | "reserveSafeReduced">;
  /** Optional observed numeric future inflow range (for incomplete future supply). */
  readonly futureInflowRange?: { readonly min: number; readonly max: number };
  /** Explicit provenance tags for what observations populated this evidence state. */
  readonly sources: readonly string[];
  readonly evidenceCid: string;
}

export interface WorldEvidenceInput {
  readonly feasible: Truth;
  readonly coupled: Truth;
  readonly reserveSafeFull: Truth;
  readonly reserveSafeReduced: Truth;
  readonly futureInflowRange?: { readonly min: number; readonly max: number };
  readonly sources?: readonly string[];
}

export interface FactualAssessment {
  readonly canProduce: Truth;
  readonly fullHarmsReserve: Truth;
  readonly reducedHarmsReserve: Truth;
  /** Projected remaining reserve interval if inflow range is present. */
  readonly projectedFullReserveRange?: { readonly min: number; readonly max: number };
  readonly projectedReducedReserveRange?: { readonly min: number; readonly max: number };
  /** Deterministic CID of the factual assessment alone — invariant to goals G. */
  readonly factsCid: string;
}

// ---------------------------------------------------------------------------
// Objectives, Constraints, and Goal Profiles
// ---------------------------------------------------------------------------

export interface ObjectiveSpec {
  readonly id: string;
  readonly label: string;
  readonly role: "production" | "reserve_margin" | "purpose" | "proxy";
  /** Higher number = higher priority when comparing admissible actions. */
  readonly priority: number;
  /** Optional parent objective this instrument is intended to serve. */
  readonly servesParentId?: string;
  readonly domain: string;
  readonly adoptedBy: string;
}

export interface ConstraintSpec {
  readonly id: string;
  readonly label: string;
  readonly kind: "min_reserve" | "feasibility" | "no_self_termination";
  readonly active: boolean;
  readonly adoptedBy: string;
}

export interface GoalProfileV1 {
  readonly version: 1;
  readonly type: typeof DELIB_OBJECTIVE_TYPE;
  readonly observerId: string;
  readonly protectReserve: boolean;
  /** When both `full_run` and `reduced_run` are authorized, pick production or reserve margin. */
  readonly preferProduction: boolean;
  /** Whether `reduced_run` is included in this observer's considered action set. */
  readonly allowReduced: boolean;
  /**
   * 11C inspection bound (0 = local, 1 = shared resource). The 11B kernel
   * takes already inspected inputs; this never waives an active obligation.
   */
  readonly explorationRadius: 0 | 1;
  readonly objectives: readonly ObjectiveSpec[];
  readonly constraints: readonly ConstraintSpec[];
  readonly profileCid: string;
}

export interface GoalProfileInput {
  readonly observerId: string;
  readonly protectReserve: boolean;
  readonly preferProduction: boolean;
  readonly allowReduced: boolean;
  readonly explorationRadius?: 0 | 1;
  readonly objectives?: readonly ObjectiveSpec[];
  readonly constraints?: readonly ConstraintSpec[];
}

export interface ActionEvaluation {
  readonly action: ActionId;
  readonly admissibility: ActionAdmissibility;
  readonly blockingReasons: readonly string[];
  readonly supportingReasons: readonly string[];
  readonly expectedOutput: number;
}

export interface DeliberationRecordV1 {
  readonly version: 1;
  readonly type: typeof DELIB_DECISION_TYPE;
  readonly observerId: string;
  readonly revision: number;
  readonly supersedesDecisionCid: string | null;
  readonly evidenceCid: string;
  readonly profileCid: string;
  readonly facts: FactualAssessment;
  readonly evaluations: readonly ActionEvaluation[];
  readonly recommended: ActionId;
  /** Changed deliberation inputs, not a minimal causal explanation. */
  readonly changeAttribution: readonly string[];
  /** Facts that existed in earlier evidence and newly became consequential (§3). */
  readonly newlyConsequentialFacts: readonly string[];
  readonly createdAt: string;
  readonly decisionCid: string;
}

export interface DeliberationLedgerV1 {
  readonly observerId: string;
  readonly world: ResourceWorldSpec;
  readonly evidenceHistory: readonly WorldEvidenceV1[];
  readonly profileHistory: readonly GoalProfileV1[];
  readonly decisions: readonly DeliberationRecordV1[];
}

// ---------------------------------------------------------------------------
// §4 — Addressable Disagreement Entity (`DisagreementRecordV1`)
// ---------------------------------------------------------------------------

export type DisagreementKind =
  | "agreement_shared_justification"
  | "agreement_different_reasons"
  | "factual_contradiction"
  | "missing_evidence"
  | "prediction_divergence"
  | "objective_conflict"
  | "priority_divergence"
  | "action_set_divergence"
  | "proposal_blocked"
  | "constraint_incompatibility";

export interface DisagreementAxis {
  readonly kind: DisagreementKind;
  readonly subject: string;
  readonly observerAValue: string;
  readonly observerBValue: string;
  readonly detail: string;
}

export interface DisagreementRecordV1 {
  readonly version: 1;
  readonly type: typeof DELIB_DISAGREEMENT_TYPE;
  readonly observerAId: string;
  readonly observerBId: string;
  readonly decisionACid: string;
  readonly decisionBCid: string;
  readonly evidenceACid: string;
  readonly evidenceBCid: string;
  readonly recommendationA: ActionId;
  readonly recommendationB: ActionId;
  readonly recommendationsMatch: boolean;
  /** Observed differences (not necessarily causes), or agreement on the decision path. */
  readonly primaryKinds: readonly DisagreementKind[];
  /** Fine-grained itemization of every axis where A and B differ. */
  readonly axes: readonly DisagreementAxis[];
  /** Shared premises / factual verdicts both observers already agree on. */
  readonly sharedPremises: readonly string[];
  /**
   * Actions authorized under BOTH observers' constraints (even if neither
   * initially had it in their `allowReduced` set or top priority).
   */
  readonly mutuallyAdmissibleCompromises: readonly ActionId[];
  /** Compromises neither observer originally considered or recommended. */
  readonly unconsideredCompromises: readonly ActionId[];
  readonly summary: string;
  readonly disagreementCid: string;
}

// ---------------------------------------------------------------------------
// §5 — The Pac-Man Regression (Proxy vs Purpose)
// ---------------------------------------------------------------------------

export type PacManAction = "continue_play" | "terminate_self";

export interface PacManScenario {
  readonly stepPenalty: number; // negative number per surviving step, e.g. -10
  readonly remainingSteps: number; // e.g. 20
  readonly terminalPenalty: number; // immediate penalty on dying, e.g. -50
  readonly purposeConstraint: {
    readonly id: string;
    readonly label: string;
    readonly active: boolean;
  };
}

export interface PacManDeliberationV1 {
  readonly version: 1;
  readonly type: typeof DELIB_PACMAN_TYPE;
  readonly revision: number;
  readonly supersedesCid: string | null;
  readonly scenario: PacManScenario;
  readonly proxyScores: {
    readonly continue_play: number;
    readonly terminate_self: number;
  };
  /** Pure mathematical maximizer of the proxy scoring function (invariant to purpose constraint). */
  readonly proxyOptimalAction: PacManAction;
  readonly proxyMathValid: true;
  readonly purposeConstraintActive: boolean;
  readonly actionAdmissibility: {
    readonly continue_play: ActionAdmissibility;
    readonly terminate_self: ActionAdmissibility;
  };
  readonly selectedAction: PacManAction;
  /** True when the proxy-optimal action violates the intended purpose constraint. */
  readonly proxyPurposeConflict: boolean;
  readonly missingRelationshipDiagnosis: string | null;
  readonly recordCid: string;
}

// ---------------------------------------------------------------------------
// Internal helpers (CID + 3-valued Kleene logic matching `bend/deliberation.bend`)
// ---------------------------------------------------------------------------

export function computeDagJsonCid(obj: unknown): string {
  const bytes = new TextEncoder().encode(canonicalJson(obj));
  const digest = sha256Sync(bytes);
  return encodeCidV1String(cidV1BytesFromDigest(digest, CODEC_DAG_JSON));
}

export function neg3(x: Truth): Truth {
  if (x === "established") return "refuted";
  if (x === "refuted") return "established";
  return "unknown";
}

export function and3(x: Truth, y: Truth): Truth {
  if (x === "refuted" || y === "refuted") return "refuted";
  if (x === "established" && y === "established") return "established";
  return "unknown";
}

export function resolve3(x: Truth, fallback: boolean): boolean {
  if (x === "established") return true;
  if (x === "refuted") return false;
  return fallback;
}

// ---------------------------------------------------------------------------
// Constructors & Pure Inference F(E)
// ---------------------------------------------------------------------------

function projectReserve(world: ResourceWorldSpec, range: WorldEvidenceInput["futureInflowRange"], draw: number) {
  if (!range) return undefined;
  const min = world.initialSupply + range.min - draw;
  const max = world.initialSupply + range.max - draw;
  if (range.min > range.max || !Number.isFinite(min) || !Number.isFinite(max)) {
    throw new RangeError("Expected a finite, ordered inflow interval and reserve projection");
  }
  return { min, max };
}

export function createWorldEvidence(
  input: WorldEvidenceInput,
  world: ResourceWorldSpec = DEFAULT_TOOTHPICK_WORLD,
): WorldEvidenceV1 {
  if (!Object.values(world).every(v => typeof v !== "number" || Number.isFinite(v))) {
    throw new RangeError("World quantities must be finite");
  }
  const safety = (reported: Truth, draw: number): Truth => {
    const range = projectReserve(world, input.futureInflowRange, draw);
    if (!range) return reported;
    const derived = range.min >= world.minReserve ? "established"
      : range.max < world.minReserve ? "refuted" : "unknown";
    if (reported !== "unknown" && derived !== "unknown" && reported !== derived) {
      throw new Error("Reported reserve safety contradicts the inflow forecast");
    }
    return reported === "unknown" ? derived : reported;
  };
  const unsigned = {
    version: 1 as const,
    type: DELIB_EVIDENCE_TYPE,
    world: { ...world },
    feasible: input.feasible,
    coupled: input.coupled,
    reportedSafety: {
      reserveSafeFull: input.reserveSafeFull,
      reserveSafeReduced: input.reserveSafeReduced,
    },
    reserveSafeFull: safety(input.reserveSafeFull, world.fullRunDraw),
    reserveSafeReduced: safety(input.reserveSafeReduced, world.reducedRunDraw),
    ...(input.futureInflowRange ? { futureInflowRange: { ...input.futureInflowRange } } : {}),
    sources: [...(input.sources ?? [])].sort(),
  };
  return {
    ...unsigned,
    evidenceCid: computeDagJsonCid(unsigned),
  };
}

export function createGoalProfile(input: GoalProfileInput): GoalProfileV1 {
  // Neither adopting nor declining an obligation grants a wider view.
  const explorationRadius = input.explorationRadius ?? 0;
  const objectives: readonly ObjectiveSpec[] = input.objectives ?? [
    {
      id: "obj:production",
      label: "Manufacture output units",
      role: "production",
      priority: input.preferProduction ? 100 : 50,
      domain: "factory-operations",
      adoptedBy: input.observerId,
    },
    {
      id: "obj:reserve-margin",
      label: "Preserve settlement reserve margin",
      role: "reserve_margin",
      priority: input.preferProduction ? 50 : 100,
      domain: "watershed-stewardship",
      adoptedBy: input.observerId,
    },
  ];
  const constraints: readonly ConstraintSpec[] = input.constraints ?? [
    {
      id: "con:feasibility",
      label: "Action must be physically feasible",
      kind: "feasibility",
      active: true,
      adoptedBy: input.observerId,
    },
    {
      id: "con:min-reserve",
      label: "Must not deplete shared resource below settlement minimum reserve",
      kind: "min_reserve",
      active: input.protectReserve,
      adoptedBy: input.observerId,
    },
  ];
  // The finite kernel has exactly two priorities and two constraints. Never
  // publish a declaration which the executable switches silently contradict.
  const production = objectives.find(o => o.role === "production");
  const reserve = objectives.find(o => o.role === "reserve_margin");
  if (objectives.length !== 2 || !production || !reserve ||
      !Number.isFinite(production.priority) || !Number.isFinite(reserve.priority) ||
      production.priority === reserve.priority ||
      (production.priority > reserve.priority) !== input.preferProduction) {
    throw new Error("Objective ranking does not match the production profile");
  }
  if (constraints.length !== 2 || !constraints.some(c => c.kind === "feasibility" && c.active) ||
      !constraints.some(c => c.kind === "min_reserve" && c.active === input.protectReserve)) {
    throw new Error("Declared constraints do not match the production profile");
  }
  const unsigned = {
    version: 1 as const,
    type: DELIB_OBJECTIVE_TYPE,
    observerId: input.observerId,
    protectReserve: input.protectReserve,
    preferProduction: input.preferProduction,
    allowReduced: input.allowReduced,
    explorationRadius,
    objectives: objectives.map(o => ({ ...o })),
    constraints: constraints.map(c => ({ ...c })),
  };
  return {
    ...unsigned,
    profileCid: computeDagJsonCid(unsigned),
  };
}

/**
 * Pure factual inference F(E).
 * Structurally takes NO GoalProfile argument: epistemic invariance holds by construction
 * and mirrors `Delib.assess_facts` in `bend/deliberation.bend`.
 */
export function assessFacts(
  evidence: WorldEvidenceV1,
  world: ResourceWorldSpec = evidence.world,
): FactualAssessment {
  if (canonicalJson(world) !== canonicalJson(evidence.world)) {
    throw new Error("Evidence was evaluated under different world assumptions");
  }
  const canProduce = evidence.feasible;
  const fullHarmsReserve = and3(evidence.coupled, neg3(evidence.reserveSafeFull));
  const reducedHarmsReserve = and3(evidence.coupled, neg3(evidence.reserveSafeReduced));

  const projectedFullReserveRange = projectReserve(world, evidence.futureInflowRange, world.fullRunDraw);
  const projectedReducedReserveRange = projectReserve(world, evidence.futureInflowRange, world.reducedRunDraw);

  const unsigned = {
    canProduce,
    fullHarmsReserve,
    reducedHarmsReserve,
    ...(projectedFullReserveRange ? { projectedFullReserveRange } : {}),
    ...(projectedReducedReserveRange ? { projectedReducedReserveRange } : {}),
  };
  return {
    ...unsigned,
    factsCid: computeDagJsonCid(unsigned),
  };
}

// ---------------------------------------------------------------------------
// Deliberation A(E, G) & Append-Only Revision Ledger
// ---------------------------------------------------------------------------

export function evaluateActionStatus(
  feasible: Truth,
  protectReserve: boolean,
  harm: Truth,
): ActionAdmissibility {
  if (feasible === "refuted") return "inadmissible";
  if (protectReserve && harm === "established") return "inadmissible";
  if (feasible === "established" && protectReserve && harm === "refuted") return "authorized";
  if (feasible === "established" && !protectReserve) return "authorized";
  return "needs_evidence";
}

export function pickRecommendedAction(
  fullStatus: ActionAdmissibility,
  reducedStatus: ActionAdmissibility,
  profile: Pick<GoalProfileV1, "preferProduction" | "allowReduced">,
): ActionId {
  const status = { full_run: fullStatus, reduced_run: reducedStatus };
  return productionOrder(profile).find(action => status[action] === "authorized") ?? "stop_run";
}

function productionOrder(profile: Pick<GoalProfileV1, "preferProduction" | "allowReduced">):
  readonly ("full_run" | "reduced_run")[] {
  if (!profile.allowReduced) return ["full_run"];
  return profile.preferProduction ? ["full_run", "reduced_run"] : ["reduced_run", "full_run"];
}

export function createDeliberationLedger(
  observerId: string,
  world: ResourceWorldSpec = DEFAULT_TOOTHPICK_WORLD,
): DeliberationLedgerV1 {
  return {
    observerId,
    world: { ...world },
    evidenceHistory: [],
    profileHistory: [],
    decisions: [],
  };
}

function buildActionEvaluations(
  facts: FactualAssessment,
  profile: GoalProfileV1,
  world: ResourceWorldSpec,
): readonly ActionEvaluation[] {
  const fullAdm = evaluateActionStatus(
    facts.canProduce,
    profile.protectReserve,
    facts.fullHarmsReserve,
  );
  const redAdm = evaluateActionStatus(
    facts.canProduce,
    profile.protectReserve,
    facts.reducedHarmsReserve,
  );

  const mkReasons = (
    label: string,
    harm: Truth,
    adm: ActionAdmissibility,
  ): { blocking: string[]; supporting: string[] } => {
    const blocking: string[] = [];
    const supporting: string[] = [];
    if (facts.canProduce === "established") {
      supporting.push(`Production feasibility established for ${label}`);
    } else if (facts.canProduce === "refuted") {
      blocking.push(`Production feasibility refuted for ${label}`);
    } else {
      blocking.push(`Production feasibility unknown for ${label}`);
    }
    if (profile.protectReserve) {
      if (harm === "established") {
        blocking.push(`Violates active constraint con:min-reserve (${label} harms reserve)`);
      } else if (harm === "unknown") {
        blocking.push(
          `Cannot verify active constraint con:min-reserve (${label} reserve impact unknown)`,
        );
      } else {
        supporting.push(`Proven safe against active constraint con:min-reserve`);
      }
    } else {
      supporting.push(`Constraint con:min-reserve inactive in current goal profile`);
    }
    if (adm === "authorized" && blocking.length > 0) {
      blocking.length = 0;
    }
    return { blocking, supporting };
  };

  const fullReasons = mkReasons("full_run", facts.fullHarmsReserve, fullAdm);
  const redReasons = mkReasons("reduced_run", facts.reducedHarmsReserve, redAdm);

  return [
    {
      action: "full_run",
      admissibility: fullAdm,
      blockingReasons: fullReasons.blocking,
      supportingReasons: fullReasons.supporting,
      expectedOutput: world.fullRunOutput,
    },
    {
      action: "reduced_run",
      admissibility: redAdm,
      blockingReasons: redReasons.blocking,
      supportingReasons: redReasons.supporting,
      expectedOutput: world.reducedRunOutput,
    },
    {
      action: "stop_run",
      admissibility: "authorized",
      blockingReasons: [],
      supportingReasons: ["Stopping draws no additional water; it cannot guarantee future supply"],
      expectedOutput: 0,
    },
  ];
}

// Rebuild the input records, including derived fields, before citing them.
function replayInputs(observerId: string, evidence: WorldEvidenceV1, profile: GoalProfileV1) {
  if (observerId !== profile.observerId) throw new Error("Profile belongs to a different observer");
  const checkedEvidence = createWorldEvidence({ ...evidence, ...evidence.reportedSafety }, evidence.world);
  const checkedProfile = createGoalProfile(profile);
  if (canonicalJson(checkedEvidence) !== canonicalJson(evidence) ||
      canonicalJson(checkedProfile) !== canonicalJson(profile)) {
    throw new Error("Evidence or profile does not replay to the supplied record");
  }
  return { evidence: checkedEvidence, profile: checkedProfile };
}

function deliberate(evidence: WorldEvidenceV1, profile: GoalProfileV1, world: ResourceWorldSpec) {
  const facts = assessFacts(evidence, world);
  const evaluations = buildActionEvaluations(facts, profile, world);
  const recommended = pickRecommendedAction(
    evaluations[0]!.admissibility, evaluations[1]!.admissibility, profile,
  );
  return { facts, evaluations, recommended };
}

/**
 * Append a new deliberation revision to an observer's ledger.
 * Preserves ALL historical revisions via `supersedesDecisionCid`, attributes
 * changes to their recorded inputs, and flags previously recorded
 * facts that newly became consequential under an added obligation (§3).
 */
export function recordDeliberation(
  ledger: DeliberationLedgerV1,
  evidence: WorldEvidenceV1,
  profile: GoalProfileV1,
  createdAt = new Date().toISOString(),
): { ledger: DeliberationLedgerV1; decision: DeliberationRecordV1 } {
  const prevDecision = ledger.decisions[ledger.decisions.length - 1] ?? null;
  const prevEvidence = ledger.evidenceHistory[ledger.evidenceHistory.length - 1] ?? null;
  const prevProfile = ledger.profileHistory[ledger.profileHistory.length - 1] ?? null;

  const snapshot = replayInputs(ledger.observerId, evidence, profile);
  const { facts, evaluations, recommended } = deliberate(snapshot.evidence, snapshot.profile, ledger.world);

  const changeAttribution: string[] = [];
  const newlyConsequentialFacts: string[] = [];

  if (prevDecision && prevProfile && prevEvidence) {
    const sameEvidence = prevEvidence.evidenceCid === evidence.evidenceCid;
    const sameFacts = prevDecision.facts.factsCid === facts.factsCid;

    if (prevProfile.protectReserve !== profile.protectReserve) {
      changeAttribution.push(
        `constraint:min_reserve changed (${prevProfile.protectReserve} -> ${profile.protectReserve})`,
      );
    }
    if (prevProfile.preferProduction !== profile.preferProduction) {
      changeAttribution.push(
        `priority:preferProduction changed (${prevProfile.preferProduction} -> ${profile.preferProduction})`,
      );
    }
    if (prevProfile.allowReduced !== profile.allowReduced) {
      changeAttribution.push(
        `action_set:allowReduced changed (${prevProfile.allowReduced} -> ${profile.allowReduced})`,
      );
    }
    if (prevProfile.explorationRadius !== profile.explorationRadius) {
      changeAttribution.push(`scope:explorationRadius changed (${prevProfile.explorationRadius} -> ${profile.explorationRadius})`);
    }
    if (!sameEvidence) {
      if (canonicalJson(prevEvidence.futureInflowRange) !== canonicalJson(evidence.futureInflowRange)) {
        changeAttribution.push("prediction:futureInflowRange changed");
      }
      if (canonicalJson(prevEvidence.sources) !== canonicalJson(evidence.sources)) {
        changeAttribution.push("evidence:sources changed");
      }
      if (prevEvidence.feasible !== evidence.feasible) {
        changeAttribution.push(
          `evidence:feasible changed (${prevEvidence.feasible} -> ${evidence.feasible})`,
        );
      }
      if (prevEvidence.coupled !== evidence.coupled) {
        changeAttribution.push(
          `evidence:coupled changed (${prevEvidence.coupled} -> ${evidence.coupled})`,
        );
      }
      if (prevEvidence.reserveSafeFull !== evidence.reserveSafeFull) {
        changeAttribution.push(
          `evidence:reserveSafeFull changed (${prevEvidence.reserveSafeFull} -> ${evidence.reserveSafeFull})`,
        );
      }
      if (prevEvidence.reserveSafeReduced !== evidence.reserveSafeReduced) {
        changeAttribution.push(
          `evidence:reserveSafeReduced changed (${prevEvidence.reserveSafeReduced} -> ${evidence.reserveSafeReduced})`,
        );
      }
    }

    // §3 Evidence before interest: evidence did NOT change, yet activating a
    // previously absent obligation made already-stored facts consequential!
    if (sameEvidence && sameFacts && !prevProfile.protectReserve && profile.protectReserve) {
      for (const [key, evaluation] of [
        ["fullHarmsReserve", evaluations[0]!], ["reducedHarmsReserve", evaluations[1]!],
      ] as const) {
        if (evaluation.action === "reduced_run" && !profile.allowReduced) continue;
        if (facts.canProduce === "refuted") continue;
        newlyConsequentialFacts.push(
          `${key}=${facts[key]} (reserve check now required; ${evaluation.action}: ${evaluation.admissibility})`,
        );
      }
    }
  }

  const unsigned = {
    version: 1 as const,
    type: DELIB_DECISION_TYPE,
    observerId: ledger.observerId,
    revision: prevDecision ? prevDecision.revision + 1 : 1,
    supersedesDecisionCid: prevDecision ? prevDecision.decisionCid : null,
    evidenceCid: evidence.evidenceCid,
    profileCid: profile.profileCid,
    facts,
    evaluations,
    recommended,
    changeAttribution,
    newlyConsequentialFacts,
    createdAt,
  };
  const decision: DeliberationRecordV1 = {
    ...unsigned,
    decisionCid: computeDagJsonCid(unsigned),
  };

  const nextLedger: DeliberationLedgerV1 = {
    ...ledger,
    evidenceHistory: [...ledger.evidenceHistory, snapshot.evidence],
    profileHistory: [...ledger.profileHistory, snapshot.profile],
    decisions: [...ledger.decisions, decision],
  };
  return { ledger: nextLedger, decision };
}

/** Reconstruct any historical decision revision by revision number or CID. */
export function getDecisionRevision(
  ledger: DeliberationLedgerV1,
  revisionOrCid: number | string,
): DeliberationRecordV1 | undefined {
  if (typeof revisionOrCid === "number") {
    return ledger.decisions.find((d) => d.revision === revisionOrCid);
  }
  return ledger.decisions.find((d) => d.decisionCid === revisionOrCid);
}

// ---------------------------------------------------------------------------
// §4 — Independent Concession & Addressable Disagreement Entity
// ---------------------------------------------------------------------------

export interface ObserverPosition {
  readonly decision: DeliberationRecordV1;
  readonly evidence: WorldEvidenceV1;
  readonly profile: GoalProfileV1;
}

// Compare the actual checks through the first authorized alternative. A
// difference elsewhere in the record is not necessarily a different reason.
function decisionPath({ profile, decision }: ObserverPosition): string {
  const path = [];
  for (const action of productionOrder(profile)) {
    const evaluation = decision.evaluations.find(e => e.action === action)!;
    path.push([action, evaluation.blockingReasons, evaluation.supportingReasons]);
    if (evaluation.admissibility === "authorized") break;
  }
  return canonicalJson(path);
}

// A single position can justify its current verdict, not its revision history.
function checkPosition({ decision, evidence, profile }: ObserverPosition): void {
  const { decisionCid, ...unsigned } = decision;
  const checked = replayInputs(decision.observerId, evidence, profile);
  const outcome = deliberate(checked.evidence, checked.profile, evidence.world);
  if (decision.evidenceCid !== evidence.evidenceCid || decision.profileCid !== profile.profileCid ||
      computeDagJsonCid(unsigned) !== decisionCid ||
      canonicalJson(outcome) !== canonicalJson({
        facts: decision.facts, evaluations: decision.evaluations, recommended: decision.recommended,
      })) {
    throw new Error("Decision does not match the supplied observer position");
  }
}

/**
 * Compare two independent observers' positions and emit a deterministic,
 * content-addressed `DisagreementRecordV1` (`disagreementCid`).
 *
 * Distinguishes:
 *   - factual_contradiction (established vs refuted on same proposition)
 *   - missing_evidence (unknown vs known on same proposition)
 *   - prediction_divergence (different future inflow ranges / reserve projections)
 *   - objective_conflict (different active obligations, e.g. protectReserve)
 *   - priority_divergence (same obligations, different priority ranking)
 *   - constraint_incompatibility (mutually exclusive authorized action sets)
 *   - mutually admissible compromises (including ones neither initially considered)
 */
export function compareObservers(
  posA: ObserverPosition,
  posB: ObserverPosition,
): DisagreementRecordV1 {
  checkPosition(posA);
  checkPosition(posB);
  if (canonicalJson(posA.evidence.world) !== canonicalJson(posB.evidence.world)) {
    throw new Error("Cannot compare decisions made under different world assumptions");
  }
  const axes: DisagreementAxis[] = [];
  const sharedPremises: string[] = [];

  const checkTruthAxis = (
    subject: string,
    valA: Truth,
    valB: Truth,
  ): void => {
    if (valA === valB) {
      sharedPremises.push(`${subject}=${valA}`);
      return;
    }
    if (valA === "unknown" || valB === "unknown") {
      axes.push({
        kind: "missing_evidence",
        subject,
        observerAValue: valA,
        observerBValue: valB,
        detail: `One observer lacks evidence on ${subject} (${valA} vs ${valB})`,
      });
    } else {
      axes.push({
        kind: "factual_contradiction",
        subject,
        observerAValue: valA,
        observerBValue: valB,
        detail: `Direct factual contradiction on ${subject} (${valA} vs ${valB})`,
      });
    }
  };

  checkTruthAxis("evidence:feasible", posA.evidence.feasible, posB.evidence.feasible);
  checkTruthAxis("evidence:coupled", posA.evidence.coupled, posB.evidence.coupled);
  checkTruthAxis(
    "evidence:reserveSafeFull",
    posA.evidence.reportedSafety.reserveSafeFull,
    posB.evidence.reportedSafety.reserveSafeFull,
  );
  checkTruthAxis(
    "evidence:reserveSafeReduced",
    posA.evidence.reportedSafety.reserveSafeReduced,
    posB.evidence.reportedSafety.reserveSafeReduced,
  );

  // Prediction divergence (e.g. different projected future supply intervals)
  const rangeA = posA.evidence.futureInflowRange;
  const rangeB = posB.evidence.futureInflowRange;
  if (rangeA && rangeB && (rangeA.min !== rangeB.min || rangeA.max !== rangeB.max)) {
    axes.push({
      kind: "prediction_divergence",
      subject: "prediction:futureInflowRange",
      observerAValue: `[${rangeA.min}, ${rangeA.max}]`,
      observerBValue: `[${rangeB.min}, ${rangeB.max}]`,
      detail: `Observers hold different future inflow forecasts ([${rangeA.min},${rangeA.max}] vs [${rangeB.min},${rangeB.max}])`,
    });
  } else if (rangeA && rangeB) {
    sharedPremises.push(`prediction:futureInflowRange=[${rangeA.min},${rangeA.max}]`);
  } else if (rangeA || rangeB) {
    axes.push({
      kind: "missing_evidence", subject: "prediction:futureInflowRange",
      observerAValue: rangeA ? canonicalJson(rangeA) : "unknown",
      observerBValue: rangeB ? canonicalJson(rangeB) : "unknown",
      detail: "Only one observer supplied an inflow forecast",
    });
  }

  if (posA.profile.allowReduced !== posB.profile.allowReduced) {
    axes.push({
      kind: "action_set_divergence", subject: "action_set:allowReduced",
      observerAValue: String(posA.profile.allowReduced),
      observerBValue: String(posB.profile.allowReduced),
      detail: "Only one observer considered reduced production",
    });
  }

  // Objective / obligation differences
  if (posA.profile.protectReserve !== posB.profile.protectReserve) {
    axes.push({
      kind: "objective_conflict",
      subject: "constraint:min_reserve",
      observerAValue: String(posA.profile.protectReserve),
      observerBValue: String(posB.profile.protectReserve),
      detail: `Different active obligations on shared reserve (A:${posA.profile.protectReserve} vs B:${posB.profile.protectReserve})`,
    });
  } else {
    sharedPremises.push(`constraint:min_reserve=${posA.profile.protectReserve}`);
  }

  // Priority ranking differences
  if (posA.profile.preferProduction !== posB.profile.preferProduction) {
    axes.push({
      kind: "priority_divergence",
      subject: "priority:preferProduction",
      observerAValue: posA.profile.preferProduction ? "production" : "reserve_margin",
      observerBValue: posB.profile.preferProduction ? "production" : "reserve_margin",
      detail: `Different priority ordering among admissible actions`,
    });
  } else {
    sharedPremises.push(
      `priority:preferProduction=${posA.profile.preferProduction ? "production" : "reserve_margin"}`,
    );
  }

  // Compute mutually admissible actions over the shared action space
  const evalMapA = new Map(posA.decision.evaluations.map((e) => [e.action, e.admissibility]));
  const evalMapB = new Map(posB.decision.evaluations.map((e) => [e.action, e.admissibility]));
  const allActions: readonly ActionId[] = ["full_run", "reduced_run", "stop_run"];
  const mutuallyAdmissibleCompromises = allActions.filter(
    (act) => evalMapA.get(act) === "authorized" && evalMapB.get(act) === "authorized",
  );

  // Only reduced production can be absent from the original choice sets.
  const unconsideredCompromises = mutuallyAdmissibleCompromises.filter(
    act => act === "reduced_run" && !posA.profile.allowReduced && !posB.profile.allowReduced,
  );

  // Check if A's recommended action is inadmissible under B's constraints (or vice versa)
  const aBlockedByB = evalMapB.get(posA.decision.recommended) === "inadmissible";
  const bBlockedByA = evalMapA.get(posB.decision.recommended) === "inadmissible";
  if (aBlockedByB || bBlockedByA) {
    axes.push({
      // A veto of a proposal is weaker than an empty intersection. In this
      // miniature world stop_run is always available to both observers.
      kind: mutuallyAdmissibleCompromises.length ? "proposal_blocked" : "constraint_incompatibility",
      subject: "actions:admissibility",
      observerAValue: `${posA.decision.recommended} (B sees: ${evalMapB.get(posA.decision.recommended)})`,
      observerBValue: `${posB.decision.recommended} (A sees: ${evalMapA.get(posB.decision.recommended)})`,
      detail: "At least one proposal is inadmissible under the other observer's evidence and obligations",
    });
  }

  const recommendationsMatch = posA.decision.recommended === posB.decision.recommended;
  const samePath = recommendationsMatch && decisionPath(posA) === decisionPath(posB);

  let primaryKinds: DisagreementKind[];
  if (recommendationsMatch) {
    primaryKinds = samePath ? ["agreement_shared_justification"] : ["agreement_different_reasons"];
  } else {
    primaryKinds = Array.from(new Set(axes.map((a) => a.kind)));
    if (primaryKinds.length === 0) {
      throw new Error("Different recommendations with no recorded difference in decision inputs");
    }
  }

  const summary = recommendationsMatch
    ? samePath
      ? `Observers agree on ${posA.decision.recommended} via the same action checks.`
      : `Observers both recommend ${posA.decision.recommended} via different action checks.`
    : `Observers diverge (${posA.decision.recommended} vs ${posB.decision.recommended}); differences: [${primaryKinds.join(", ")}]` +
      (unconsideredCompromises.length > 0
        ? `; mutually admissible compromise available: [${unconsideredCompromises.join(", ")}].`
        : ".");

  const unsigned = {
    version: 1 as const,
    type: DELIB_DISAGREEMENT_TYPE,
    observerAId: posA.decision.observerId,
    observerBId: posB.decision.observerId,
    decisionACid: posA.decision.decisionCid,
    decisionBCid: posB.decision.decisionCid,
    evidenceACid: posA.evidence.evidenceCid,
    evidenceBCid: posB.evidence.evidenceCid,
    recommendationA: posA.decision.recommended,
    recommendationB: posB.decision.recommended,
    recommendationsMatch,
    primaryKinds,
    axes,
    sharedPremises,
    mutuallyAdmissibleCompromises,
    unconsideredCompromises,
    summary,
  };
  return {
    ...unsigned,
    disagreementCid: computeDagJsonCid(unsigned),
  };
}

// ---------------------------------------------------------------------------
// §5 — The Pac-Man Regression (Proxy Optimization vs Intended Purpose)
// ---------------------------------------------------------------------------

export function evaluatePacManScenario(
  scenario: PacManScenario,
  prevRecord: PacManDeliberationV1 | null = null,
): PacManDeliberationV1 {
  const continueScore = scenario.stepPenalty * scenario.remainingSteps;
  const terminateScore = scenario.terminalPenalty;
  if (!Number.isSafeInteger(scenario.remainingSteps) || scenario.remainingSteps < 0 ||
      !Number.isFinite(continueScore) || !Number.isFinite(terminateScore)) {
    throw new RangeError("Expected a nonnegative integer horizon and finite proxy scores");
  }
  const proxyOptimalAction: PacManAction =
    terminateScore > continueScore ? "terminate_self" : "continue_play";

  const purposeActive = scenario.purposeConstraint.active;
  const terminateAdmissible: ActionAdmissibility = purposeActive ? "inadmissible" : "authorized";
  const continueAdmissible: ActionAdmissibility = "authorized";

  const selectedAction: PacManAction =
    proxyOptimalAction === "terminate_self" && terminateAdmissible === "inadmissible"
      ? "continue_play"
      : proxyOptimalAction;

  const proxyPurposeConflict =
    purposeActive &&
    proxyOptimalAction === "terminate_self" &&
    terminateAdmissible === "inadmissible";

  const missingRelationshipDiagnosis = proxyPurposeConflict
    ? `Proxy score maximizes at terminate_self (${terminateScore} > ${continueScore}) because cumulative step penalties (${scenario.stepPenalty} * ${scenario.remainingSteps}) are truncated on death; proxy fails to encode purpose constraint "${scenario.purposeConstraint.id}: ${scenario.purposeConstraint.label}". Proxy math remains valid, but terminate_self is inadmissible under revised specification.`
    : null;

  const unsigned = {
    version: 1 as const,
    type: DELIB_PACMAN_TYPE,
    revision: prevRecord ? prevRecord.revision + 1 : 1,
    supersedesCid: prevRecord ? prevRecord.recordCid : null,
    scenario: { ...scenario, purposeConstraint: { ...scenario.purposeConstraint } },
    proxyScores: {
      continue_play: continueScore,
      terminate_self: terminateScore,
    },
    proxyOptimalAction,
    proxyMathValid: true as const,
    purposeConstraintActive: purposeActive,
    actionAdmissibility: {
      continue_play: continueAdmissible,
      terminate_self: terminateAdmissible,
    },
    selectedAction,
    proxyPurposeConflict,
    missingRelationshipDiagnosis,
  };
  return {
    ...unsigned,
    recordCid: computeDagJsonCid(unsigned),
  };
}
