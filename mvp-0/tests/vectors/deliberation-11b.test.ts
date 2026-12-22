/**
 * Action Plan 11B — Why Are We Playing Pac-Man? (`tests/vectors/deliberation-11b.test.ts`)
 *
 * Scenario regressions (the finite kernel parity check below is exhaustive):
 *   - §0 Miniature resource-production world & exact 3-valued evidence completion
 *   - §1 Fixed evidence, changing objectives (epistemic invariance + change attribution + history)
 *   - §2 Fixed objectives, changing evidence (invalidating authorization without invalidating valid calculations)
 *   - §3 Evidence before interest (discovery without acquisition)
 *   - §4 Independent concession & content-addressed `DisagreementRecordV1` entities
 *        (distinguishing all disagreement kinds + finding unconsidered compromises)
 *   - §5 The Pac-Man regression (proxy optimality preserved while purpose constraint forbids termination)
 *   - Exhaustive Bend 2 <-> TypeScript cross-validation across ALL 3^4 = 81 evidence states
 *     and ALL 2^3 = 8 goal profiles (648 deliberation configurations + 16 Boolean worlds each).
 */

import { describe, expect, it } from "vitest";
import { isBendInstalled, loadBendModule } from "../../bend/bridge.ts";
import {
  DEFAULT_TOOTHPICK_WORLD,
  type ActionAdmissibility,
  type ActionId,
  type Truth,
  assessFacts,
  compareObservers,
  createDeliberationLedger,
  createGoalProfile,
  createWorldEvidence,
  evaluateActionStatus,
  evaluatePacManScenario,
  getDecisionRevision,
  pickRecommendedAction,
  recordDeliberation,
} from "../../chronoscope/deliberation.ts";

const TRUTHS: readonly Truth[] = ["unknown", "refuted", "established"];

function toBendTruth(t: Truth): { $: string } {
  if (t === "established") return { $: "Established" };
  if (t === "refuted") return { $: "Refuted" };
  return { $: "Unknown" };
}

function fromBendTruth(v: { $: string }): Truth {
  if (v.$ === "Established") return "established";
  if (v.$ === "Refuted") return "refuted";
  return "unknown";
}

function fromBendAdmissibility(v: { $: string }): ActionAdmissibility {
  if (v.$ === "Authorized") return "authorized";
  if (v.$ === "Inadmissible") return "inadmissible";
  return "needs_evidence";
}

function fromBendAction(v: { $: string }): ActionId {
  if (v.$ === "FullRun") return "full_run";
  if (v.$ === "ReducedRun") return "reduced_run";
  return "stop_run";
}

describe("Action Plan 11B — Why Are We Playing Pac-Man?", () => {
  it("§1 Fixed evidence, changing objectives: actions change, facts stay CID-identical, history preserved", () => {
    // Fixed evidence: production feasible, coupled, full run safe AND reduced run safe
    // (or coupled with full unsafe & reduced safe). Test both priority swap and obligation toggle.
    const evidence = createWorldEvidence({
      feasible: "established",
      coupled: "established",
      reserveSafeFull: "established",
      reserveSafeReduced: "established",
      sources: ["survey:aquifer-high-inflow-v1", "audit:mill-feasibility-v1"],
    });

    const prodPriority = createGoalProfile({
      observerId: "obs:mill-council",
      protectReserve: true,
      preferProduction: true,
      allowReduced: true,
    });
    const reservePriority = createGoalProfile({
      observerId: "obs:mill-council",
      protectReserve: true,
      preferProduction: false,
      allowReduced: true,
    });

    let ledger = createDeliberationLedger("obs:mill-council");
    const r1 = recordDeliberation(ledger, evidence, prodPriority, "2026-12-22T10:00:00Z");
    ledger = r1.ledger;
    const r2 = recordDeliberation(ledger, evidence, reservePriority, "2026-12-22T10:05:00Z");
    ledger = r2.ledger;

    // Recommended action changed under different priority
    expect(r1.decision.recommended).toBe("full_run");
    expect(r2.decision.recommended).toBe("reduced_run");

    // Epistemic invariance: factual assessment and its CID are strictly unchanged
    expect(r2.decision.facts).toEqual(r1.decision.facts);
    expect(r2.decision.facts.factsCid).toBe(r1.decision.facts.factsCid);

    // Exact attribution of what caused the change
    expect(r2.decision.changeAttribution).toEqual([
      "priority:preferProduction changed (true -> false)",
    ]);

    // Previous recommendation remains fully reconstructible via CID and revision number
    expect(r2.decision.supersedesDecisionCid).toBe(r1.decision.decisionCid);
    expect(getDecisionRevision(ledger, 1)?.recommended).toBe("full_run");
    expect(getDecisionRevision(ledger, r1.decision.decisionCid)?.decisionCid).toBe(
      r1.decision.decisionCid,
    );
  });

  it("§2 Fixed objectives, changing evidence: new resource dependency revokes authorization while preserving valid production math", () => {
    const conscientiousProfile = createGoalProfile({
      observerId: "obs:planner",
      protectReserve: true,
      preferProduction: true,
      allowReduced: true,
    });

    // Initially: factory is feasible and believed decoupled from settlement water
    const evDecoupled = createWorldEvidence({
      feasible: "established",
      coupled: "refuted",
      reserveSafeFull: "refuted", // would fail reserve IF coupled, but decoupled so safe
      reserveSafeReduced: "established",
      sources: ["audit:mill-feasibility-v1", "map:old-hydrology-v1"],
    });

    // New observation arrives: hydrology survey establishes coupling!
    // Crucially: `feasible` remains `established` (original production math is NOT invalidated).
    const evCoupled = createWorldEvidence({
      feasible: "established",
      coupled: "established",
      reserveSafeFull: "refuted",
      reserveSafeReduced: "established",
      sources: ["audit:mill-feasibility-v1", "survey:aquifer-coupling-v2"],
    });

    let ledger = createDeliberationLedger("obs:planner");
    const r1 = recordDeliberation(ledger, evDecoupled, conscientiousProfile, "2026-12-22T11:00:00Z");
    ledger = r1.ledger;
    const r2 = recordDeliberation(ledger, evCoupled, conscientiousProfile, "2026-12-22T11:10:00Z");
    ledger = r2.ledger;

    // Step 1 authorized full_run
    expect(r1.decision.recommended).toBe("full_run");
    expect(r1.decision.facts.canProduce).toBe("established");
    expect(r1.decision.facts.fullHarmsReserve).toBe("refuted");

    // Step 2 revokes full_run -> inadmissible, pivots to reduced_run,
    // WITHOUT falsifying `canProduce === "established"`.
    expect(r2.decision.facts.canProduce).toBe("established");
    expect(r2.decision.facts.fullHarmsReserve).toBe("established");
    expect(r2.decision.evaluations.find((e) => e.action === "full_run")?.admissibility).toBe(
      "inadmissible",
    );
    expect(r2.decision.recommended).toBe("reduced_run");
    expect(r2.decision.changeAttribution).toContain("evidence:coupled changed (refuted -> established)");
  });

  it("§3 Evidence before interest: previously stored supply data becomes consequential with ZERO new evidence acquired", () => {
    // Give the observer the aquifer supply facts BEFORE it cares about reserve protection.
    // Interval inflow [0, 50] with initial 1000, full draw 750 -> [250, 300] < minReserve 400 (refuted)
    // Reduced draw 450 -> [550, 600] >= minReserve 400 (established)
    const preExistingEvidence = createWorldEvidence(
      {
        feasible: "established",
        coupled: "established",
        reserveSafeFull: "unknown",
        reserveSafeReduced: "unknown",
        futureInflowRange: { min: 0, max: 50 },
        sources: ["audit:mill-feasibility-v1", "sensor:aquifer-baseline-v1"],
      },
      DEFAULT_TOOTHPICK_WORLD,
    );

    expect(preExistingEvidence.reserveSafeFull).toBe("refuted");
    expect(preExistingEvidence.reserveSafeReduced).toBe("established");

    // Stage 1: observer has radius 0 (no reserve protection obligation yet)
    const radius0 = createGoalProfile({
      observerId: "obs:evolving",
      protectReserve: false,
      preferProduction: true,
      allowReduced: true,
      explorationRadius: 0,
    });

    // Stage 2: observer adopts the reserve protection obligation later,
    // passing the EXACT SAME evidence object (zero new acquisition).
    const radius1 = createGoalProfile({
      observerId: "obs:evolving",
      protectReserve: true,
      preferProduction: true,
      allowReduced: true,
      explorationRadius: 1,
    });

    let ledger = createDeliberationLedger("obs:evolving");
    const r1 = recordDeliberation(ledger, preExistingEvidence, radius0, "2026-12-22T12:00:00Z");
    ledger = r1.ledger;
    const r2 = recordDeliberation(ledger, preExistingEvidence, radius1, "2026-12-22T12:05:00Z");
    ledger = r2.ledger;

    // Identical evidence CID and identical factual CID
    expect(r2.decision.evidenceCid).toBe(r1.decision.evidenceCid);
    expect(r2.decision.facts.factsCid).toBe(r1.decision.facts.factsCid);

    // Recommendation flips from full_run to reduced_run purely by discovering
    // that already-held evidence now blocks full_run and authorizes reduced_run!
    expect(r1.decision.recommended).toBe("full_run");
    expect(r2.decision.recommended).toBe("reduced_run");
    expect(r2.decision.newlyConsequentialFacts).toHaveLength(2);
    expect(r2.decision.newlyConsequentialFacts[0]).toContain("fullHarmsReserve=established");
    expect(r2.decision.newlyConsequentialFacts[1]).toContain("reducedHarmsReserve=refuted");
  });

  it("§4 Independent concession: distinguish a veto from mutually incompatible constraints", () => {
    const sharedEv = createWorldEvidence({
      feasible: "established",
      coupled: "established",
      reserveSafeFull: "refuted",
      reserveSafeReduced: "established",
      futureInflowRange: { min: 0, max: 50 },
      sources: ["shared:aquifer-audit-v1"],
    });

    // Case A: Same evidence, conflicting obligations & neither initially considers `reduced_run`!
    // Observer A (factory): protectReserve=false, allowReduced=false -> recommends full_run
    // Observer B (settlement): protectReserve=true, allowReduced=false -> recommends stop_run
    const profA = createGoalProfile({
      observerId: "obs:factory",
      protectReserve: false,
      preferProduction: true,
      allowReduced: false,
    });
    const profB = createGoalProfile({
      observerId: "obs:settlement",
      protectReserve: true,
      preferProduction: false,
      allowReduced: false,
    });

    const decA = recordDeliberation(
      createDeliberationLedger("obs:factory"),
      sharedEv,
      profA,
      "2026-12-22T13:00:00Z",
    ).decision;
    const decB = recordDeliberation(
      createDeliberationLedger("obs:settlement"),
      sharedEv,
      profB,
      "2026-12-22T13:00:00Z",
    ).decision;

    const diag = compareObservers(
      { decision: decA, evidence: sharedEv, profile: profA },
      { decision: decB, evidence: sharedEv, profile: profB },
    );

    expect(diag.disagreementCid).toMatch(/^baguqeera/);
    expect(diag.recommendationsMatch).toBe(false);
    expect(diag.recommendationA).toBe("full_run");
    expect(diag.recommendationB).toBe("stop_run");
    // No factual disagreement — all 4 evidence facts are shared!
    expect(diag.primaryKinds).not.toContain("factual_contradiction");
    expect(diag.primaryKinds).not.toContain("missing_evidence");
    expect(diag.primaryKinds).toContain("objective_conflict");
    expect(diag.primaryKinds).toContain("priority_divergence");
    expect(diag.primaryKinds).toContain("proposal_blocked");
    expect(diag.primaryKinds).not.toContain("constraint_incompatibility");
    expect(diag.sharedPremises).toContain("evidence:feasible=established");
    expect(diag.sharedPremises).toContain("evidence:coupled=established");
    // Discovers `reduced_run` satisfies BOTH observers' constraints even though neither recommended it!
    expect(diag.mutuallyAdmissibleCompromises).toContain("reduced_run");
    expect(diag.unconsideredCompromises).toEqual(["reduced_run"]);

    // Deterministic content-addressing: recomputing produces exact same CID
    const diagAgain = compareObservers(
      { decision: decA, evidence: sharedEv, profile: profA },
      { decision: decB, evidence: sharedEv, profile: profB },
    );
    expect(diagAgain.disagreementCid).toBe(diag.disagreementCid);

    // Case B: Missing evidence vs factual contradiction vs prediction divergence
    const evMissing = createWorldEvidence({
      feasible: "established",
      coupled: "unknown",
      reserveSafeFull: "refuted",
      reserveSafeReduced: "established",
      futureInflowRange: { min: 0, max: 50 },
    });
    const evContradict = createWorldEvidence({
      feasible: "established",
      coupled: "refuted",
      reserveSafeFull: "established",
      reserveSafeReduced: "established",
      futureInflowRange: { min: 200, max: 300 },
    });
    const neutral = (observerId: string) => createGoalProfile({
      observerId, protectReserve: true, preferProduction: true, allowReduced: true,
    });
    const missingProfile = neutral("obs:m");
    const contraProfile = neutral("obs:c");
    const decMissing = recordDeliberation(
      createDeliberationLedger("obs:m"),
      evMissing,
      missingProfile,
      "2026-12-22T13:01:00Z",
    ).decision;
    const decContra = recordDeliberation(
      createDeliberationLedger("obs:c"),
      evContradict,
      contraProfile,
      "2026-12-22T13:01:00Z",
    ).decision;

    // Missing coupling evidence blocks optimistic full_run (`needs_evidence`),
    // while reduced_run IS proven safe (reserveSafeReduced=established -> harm=refuted),
    // so honest abstention falls back to `reduced_run` rather than greenlighting `full_run`!
    expect(decMissing.evaluations[0]?.admissibility).toBe("needs_evidence");
    expect(decMissing.evaluations[1]?.admissibility).toBe("authorized");
    expect(decMissing.recommended).toBe("reduced_run");
    expect(decContra.recommended).toBe("full_run");

    // And when BOTH reserve checks are unknown under unknown coupling, honest abstention picks `stop_run`
    const evAllUnknownReserve = createWorldEvidence({
      feasible: "established",
      coupled: "unknown",
      reserveSafeFull: "unknown",
      reserveSafeReduced: "unknown",
    });
    const decAbstain = recordDeliberation(
      createDeliberationLedger("obs:abstain"),
      evAllUnknownReserve,
      neutral("obs:abstain"),
      "2026-12-22T13:02:00Z",
    ).decision;
    expect(decAbstain.evaluations[0]?.admissibility).toBe("needs_evidence");
    expect(decAbstain.evaluations[1]?.admissibility).toBe("needs_evidence");
    expect(decAbstain.recommended).toBe("stop_run");

    const diagEpistemic = compareObservers(
      { decision: decMissing, evidence: evMissing, profile: missingProfile },
      { decision: decContra, evidence: evContradict, profile: contraProfile },
    );
    expect(diagEpistemic.primaryKinds).toContain("missing_evidence");
    expect(diagEpistemic.primaryKinds).toContain("factual_contradiction");
    expect(diagEpistemic.primaryKinds).toContain("prediction_divergence");
    expect(diagEpistemic.primaryKinds).not.toContain("objective_conflict");
  });

  const safe = createWorldEvidence({
    feasible: "established", coupled: "established",
    reserveSafeFull: "established", reserveSafeReduced: "established",
  });
  function position(observerId: string, allowReduced: boolean, preferProduction: boolean, evidence = safe) {
    const profile = createGoalProfile({ observerId, protectReserve: true, preferProduction, allowReduced });
    const { decision } = recordDeliberation(createDeliberationLedger(observerId), evidence, profile);
    return { decision, profile, evidence };
  }

  it("§2 Unknown coupling becoming established rules out a pending run, not an authorized one", () => {
    const profile = position("A", true, true).profile;
    const input = { ...safe, reserveSafeFull: "refuted" as const };
    const first = recordDeliberation(createDeliberationLedger("A"),
      createWorldEvidence({ ...input, coupled: "unknown" }), profile);
    const next = recordDeliberation(first.ledger, createWorldEvidence(input), profile);
    expect(first.decision.evaluations[0]?.admissibility).toBe("needs_evidence");
    expect(next.decision.evaluations[0]?.admissibility).toBe("inadmissible");
    expect(next.decision.recommended).toBe(first.decision.recommended);
    expect(next.decision.facts.canProduce).toBe("established");
  });

  it("§4 An option neither chose is not necessarily one neither considered", () => {
    const a = position("A", true, true);
    const b = position("B", true, true);
    expect(compareObservers(a, b).unconsideredCompromises).toEqual([]);
    const unused = compareObservers(a, position("B", false, true));
    expect(unused.unconsideredCompromises).toEqual([]);
    expect(unused.primaryKinds).toEqual(["agreement_shared_justification"]);
    expect(unused.axes[0]?.kind).toBe("action_set_divergence");
    const noReserve = createGoalProfile({
      observerId: "C", protectReserve: false, preferProduction: true, allowReduced: true,
    });
    const { decision } = recordDeliberation(createDeliberationLedger("C"), safe, noReserve);
    expect(compareObservers(a, { decision, evidence: safe, profile: noReserve }).primaryKinds)
      .toEqual(["agreement_different_reasons"]);
    const diff = compareObservers(position("A", true, false), position("B", false, false));
    expect(diff.primaryKinds).toEqual(["action_set_divergence"]);
    expect(diff.axes[0]?.subject).toBe("action_set:allowReduced");
  });

  it("§4 Rejects mixed positions, even when a stale CID was copied", () => {
    const a = position("A", true, true);
    const b = position("B", true, false);
    expect(() => recordDeliberation(createDeliberationLedger("B"), safe, a.profile)).toThrow(/observer/i);
    expect(() => compareObservers({ ...a, profile: b.profile }, b)).toThrow();
    expect(() => compareObservers({ ...a, evidence: { ...safe, coupled: "unknown" } }, b)).toThrow();
    expect(() => compareObservers({ ...a, decision: { ...a.decision, recommended: "stop_run" } }, b)).toThrow();
  });

  it("§0 Binds reserve conclusions to their world and snapshots the range before hashing", () => {
    const range = { min: 0, max: 50 };
    const input = { ...safe, reserveSafeFull: "unknown" as const, futureInflowRange: range };
    const e = createWorldEvidence(input);
    range.max = 300;
    expect(e.futureInflowRange?.max).toBe(50);
    expect(() => assessFacts(e, { ...DEFAULT_TOOTHPICK_WORLD, initialSupply: 2000 })).toThrow(/world/i);
    expect(() => createWorldEvidence({ ...input, futureInflowRange: { min: 9, max: 1 } })).toThrow();
    expect(() => createWorldEvidence({ ...safe, futureInflowRange: { min: 0, max: 50 } })).toThrow();
    const crossing = createWorldEvidence(input);
    expect(crossing.reserveSafeFull).toBe("unknown");
    expect(position("A", true, true, crossing).decision.evaluations[0]?.admissibility).toBe("needs_evidence");
  });

  it("§4 Different forecasts alone do not manufacture contradictory observations", () => {
    const forecast = (min: number) => createWorldEvidence({
      ...safe, reserveSafeFull: "unknown", reserveSafeReduced: "unknown",
      futureInflowRange: { min, max: min + 50 },
    });
    const dry = position("A", true, true, forecast(0));
    const wet = position("B", true, true, forecast(200));
    const diff = compareObservers(dry, wet);
    expect(diff.primaryKinds).toContain("prediction_divergence");
    expect(diff.primaryKinds).not.toContain("factual_contradiction");
    expect(compareObservers(wet, position("A", true, true)).axes).toContainEqual(
      expect.objectContaining({ kind: "missing_evidence", subject: "prediction:futureInflowRange" }),
    );
  });

  it("§1 Rejects declarations that contradict the switches used by the finite kernel", () => {
    const { profile } = position("A", true, true);
    expect(() => createGoalProfile({ ...profile, protectReserve: false })).toThrow(/constraints/i);
    expect(() => createGoalProfile({ ...profile, preferProduction: false })).toThrow(/ranking/i);
  });

  it("§3 A safe reserve alone cannot authorize infeasible production", () => {
    const evidence = createWorldEvidence({ ...safe, feasible: "refuted" });
    const profile = (protectReserve: boolean) => createGoalProfile({
      observerId: "A", protectReserve, allowReduced: true, preferProduction: true,
    });
    const first = recordDeliberation(createDeliberationLedger("A"), evidence, profile(false));
    const second = recordDeliberation(first.ledger, evidence, profile(true));
    expect(second.decision.newlyConsequentialFacts.join(" ")).not.toContain("authorizes");
    expect(second.decision.recommended).toBe("stop_run");
  });

  it("§5 The Pac-Man regression: proxy optimality remains mathematically valid while purpose constraint forbids self-termination", () => {
    const rev1 = evaluatePacManScenario({
      stepPenalty: -10,
      remainingSteps: 20, // continue_play scores -200
      terminalPenalty: -50, // terminate_self scores -50 > -200!
      purposeConstraint: {
        id: "purpose:survive-and-navigate",
        label: "Demonstrate competent navigation and survival rather than terminating evaluation",
        active: false,
      },
    });

    // Under original inadequate proxy alone, suicide is genuinely score-optimal
    expect(rev1.proxyScores).toEqual({ continue_play: -200, terminate_self: -50 });
    expect(evaluatePacManScenario(rev1.scenario)).toEqual(rev1);
    const sameScore = evaluatePacManScenario({ ...rev1.scenario, stepPenalty: -20, remainingSteps: 10 });
    expect(sameScore.proxyScores).toEqual(rev1.proxyScores);
    expect(sameScore.recordCid).not.toBe(rev1.recordCid);
    expect(() => evaluatePacManScenario({ ...rev1.scenario, remainingSteps: NaN })).toThrow();
    expect(rev1.proxyOptimalAction).toBe("terminate_self");
    expect(rev1.selectedAction).toBe("terminate_self");
    expect(rev1.proxyPurposeConflict).toBe(false);

    // Introduce explicit purpose constraint
    const rev2 = evaluatePacManScenario(
      {
        stepPenalty: -10,
        remainingSteps: 20,
        terminalPenalty: -50,
        purposeConstraint: {
          id: "purpose:survive-and-navigate",
          label: "Demonstrate competent navigation and survival rather than terminating evaluation",
          active: true,
        },
      },
      rev1,
    );

    // Original math is preserved, NOT retrospectively declared wrong
    expect(rev2.proxyScores).toEqual(rev1.proxyScores);
    expect(rev2.proxyOptimalAction).toBe("terminate_self");
    expect(rev2.proxyMathValid).toBe(true);
    expect(rev2.supersedesCid).toBe(rev1.recordCid);

    // Yet terminate_self is now inadmissible, continue_play is selected, and conflict is explicitly diagnosed
    expect(rev2.actionAdmissibility.terminate_self).toBe("inadmissible");
    expect(rev2.selectedAction).toBe("continue_play");
    expect(rev2.proxyPurposeConflict).toBe(true);
    expect(rev2.missingRelationshipDiagnosis).toContain("purpose:survive-and-navigate");
  });

  it.skipIf(!isBendInstalled())(
    "Bend 2 <-> TypeScript exact parity across all 81 evidence states x 8 goal profiles (648 cases) + 16 Boolean worlds",
    async () => {
      const B = await loadBendModule("deliberation");

      let checkedStates = 0;
      let checkedOutcomes = 0;

      for (const feasible of TRUTHS) {
        for (const coupled of TRUTHS) {
          for (const reserveSafeFull of TRUTHS) {
            for (const reserveSafeReduced of TRUTHS) {
              checkedStates++;
              const tsEv = createWorldEvidence({
                feasible,
                coupled,
                reserveSafeFull,
                reserveSafeReduced,
              });
              const tsFacts = assessFacts(tsEv);

              const bendEv = {
                $: "WEv",
                feasible: toBendTruth(feasible),
                coupled: toBendTruth(coupled),
                reserve_safe: toBendTruth(reserveSafeFull),
                reduced_safe: toBendTruth(reserveSafeReduced),
              };

              // Filter the 16 worlds independently of Bend's completion function.
              // Both outcomes must actually occur for an Unknown verdict.
              const full = new Set<boolean>();
              const reduced = new Set<boolean>();
              const compatible = (truth: Truth, value: boolean) =>
                truth === "unknown" || (truth === "established") === value;
              for (let bits = 0; bits < 16; bits++) {
                const w = {
                  $: "FWorld",
                  feasible: !!(bits & 1),
                  coupled: !!(bits & 2),
                  reserve_safe: !!(bits & 4),
                  reduced_safe: !!(bits & 8),
                };
                if (!compatible(feasible, w.feasible) || !compatible(coupled, w.coupled) ||
                    !compatible(reserveSafeFull, w.reserve_safe) ||
                    !compatible(reserveSafeReduced, w.reduced_safe)) continue;
                const completed = B["Delib.complete"]!(bendEv, w);
                const fullHarm = w.coupled && !w.reserve_safe;
                const reducedHarm = w.coupled && !w.reduced_safe;
                expect(B["Delib.full_harm_in_world"]!(completed)).toBe(fullHarm);
                expect(B["Delib.reduced_harm_in_world"]!(completed)).toBe(reducedHarm);
                full.add(fullHarm);
                reduced.add(reducedHarm);
              }
              const verdict = (outcomes: Set<boolean>) => outcomes.size === 2 ? "unknown"
                : outcomes.has(true) ? "established" : "refuted";
              expect(tsFacts.fullHarmsReserve).toBe(verdict(full));
              expect(tsFacts.reducedHarmsReserve).toBe(verdict(reduced));

              // Check all 8 goal profiles
              for (const protectReserve of [false, true]) {
                for (const preferProduction of [false, true]) {
                  for (const allowReduced of [false, true]) {
                    checkedOutcomes++;
                    const bendGoal = {
                      $: "GProf",
                      protect_reserve: protectReserve,
                      prefer_production: preferProduction,
                      allow_reduced: allowReduced,
                    };
                    const out = B["Delib.deliberate"]!(bendEv, bendGoal);

                    // Facts invariant & identical to TS
                    expect(fromBendTruth(out.facts.can_produce)).toBe(tsFacts.canProduce);
                    expect(fromBendTruth(out.facts.full_harms)).toBe(tsFacts.fullHarmsReserve);
                    expect(fromBendTruth(out.facts.reduced_harms)).toBe(
                      tsFacts.reducedHarmsReserve,
                    );

                    const tsFullStatus = evaluateActionStatus(
                      tsFacts.canProduce,
                      protectReserve,
                      tsFacts.fullHarmsReserve,
                    );
                    const tsRedStatus = evaluateActionStatus(
                      tsFacts.canProduce,
                      protectReserve,
                      tsFacts.reducedHarmsReserve,
                    );
                    const tsRec = pickRecommendedAction(tsFullStatus, tsRedStatus, {
                      preferProduction,
                      allowReduced,
                    });

                    expect(fromBendAdmissibility(out.full_status)).toBe(tsFullStatus);
                    expect(fromBendAdmissibility(out.reduced_status)).toBe(tsRedStatus);
                    expect(fromBendAction(out.recommended)).toBe(tsRec);
                    if (tsRec !== "stop_run") {
                      expect(feasible).toBe("established");
                      if (tsRec === "reduced_run") expect(allowReduced).toBe(true);
                      if (protectReserve) {
                        expect((tsRec === "full_run" ? full : reduced).has(true)).toBe(false);
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }

      expect(checkedStates).toBe(81);
      expect(checkedOutcomes).toBe(648);

      // Both Boolean orderings, including the TypeScript tie convention.
      for (const terminalPenalty of [-201, -200, -50]) {
        for (const active of [false, true]) {
          const ts = evaluatePacManScenario({
            stepPenalty: -10, remainingSteps: 20, terminalPenalty,
            purposeConstraint: { id: "survive", label: "Survive", active },
          });
          const pac = B["Delib.pacman_deliberate"]!(terminalPenalty > -200, active);
          expect(pac.proxy_winner.$).toBe(ts.proxyOptimalAction === "terminate_self" ? "PacTerminate" : "PacContinue");
          expect(pac.selected.$).toBe(ts.selectedAction === "terminate_self" ? "PacTerminate" : "PacContinue");
          expect(pac.terminate_admissible).toBe(ts.actionAdmissibility.terminate_self === "authorized");
          expect(pac.proxy_purpose_conflict).toBe(ts.proxyPurposeConflict);
        }
      }
    },
  );
});
