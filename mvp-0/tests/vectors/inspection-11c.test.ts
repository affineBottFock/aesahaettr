import { describe, expect, it, vi } from "vitest";
import { isBendInstalled, loadBendModule } from "../../bend/bridge.ts";
import { computeDagJsonCid, createGoalProfile, type Truth } from "../../chronoscope/deliberation.ts";
import {
  compareInspectionHistories, deliberateInspection, inspectLocally, sealLocalArchive,
  verifyInspection, verifyInspectionHistory,
  type InspectionPlan, type Premise,
} from "../../chronoscope/inspection.ts";

const now = "2026-12-23T00:00:00Z";
const local = { feasible: "established", reserveSafeFull: "refuted", reserveSafeReduced: "established" } as const;
const plan: InspectionPlan = {
  question: "fullHarmsReserve", radius: 1, budget: 1,
  initial: ["feasible", "reserveSafeFull", "reserveSafeReduced"],
};
const profile = (protectReserve: boolean, explorationRadius: 0 | 1 = 1) => createGoalProfile({
  observerId: "mill", preferProduction: true, allowReduced: true, protectReserve, explorationRadius,
});

function survey(coupled: Truth) {
  const archive = sealLocalArchive({ ...local, coupled }, { coupled: "hydrology:survey" });
  return { ...archive, open: vi.fn(archive.open) };
}

describe("11C — acknowledgement and care", () => {
  it("one local read, two policies, identical acknowledgement, different permissions", () => {
    const archive = survey("established");
    const trace = inspectLocally(archive, plan);
    expect(trace.archiveCid).toBe(archive.archiveCid);
    expect(trace.additionalReads).toBe(1);
    expect(trace.steps.map(s => s.next)).toEqual(["coupled", null]);
    expect(trace.steps.map(s => s.status)).toEqual(["read", "settled"]);
    const before = deliberateInspection(trace, profile(false), now);
    const after = deliberateInspection(trace, profile(true), now);
    expect(archive.open.mock.calls.flat()).toEqual([...plan.initial, "coupled"]);
    expect(before.traceCid).toBe(after.traceCid);
    expect(before.linkCid).not.toBe(after.linkCid);
    expect(before.ledger.evidenceHistory).toEqual(after.ledger.evidenceHistory);
    expect(before.ledger.decisions.map(d => d.facts)).toEqual(after.ledger.decisions.map(d => d.facts));
    expect(after.ledger.decisions.map(d => d.facts.fullHarmsReserve)).toEqual(["unknown", "established"]);
    expect(before.ledger.decisions.map(d => d.evaluations[0]?.admissibility)).toEqual(["authorized", "authorized"]);
    expect(after.ledger.decisions.map(d => d.evaluations[0]?.admissibility)).toEqual(["needs_evidence", "inadmissible"]);
    expect(before.ledger.decisions.map(d => d.recommended)).toEqual(["full_run", "full_run"]);
    expect(after.ledger.decisions.map(d => d.recommended)).toEqual(["reduced_run", "reduced_run"]);
    expect(after.ledger.decisions[1]?.supersedesDecisionCid).toBe(after.decisionCids[0]);
    expect(after.ledger.decisions[0]?.evidenceCid).not.toBe(after.ledger.decisions[1]?.evidenceCid);
    expect(after.ledger.profileHistory[0]).toEqual(after.ledger.profileHistory[1]);
    expect(verifyInspection(archive, JSON.parse(JSON.stringify(trace)))).toBe(true);
    expect(verifyInspection(archive, { ...trace, additionalReads: 0 })).toBe(false);
    expect(verifyInspection(survey("refuted"), trace)).toBe(false);
    expect(() => deliberateInspection({ ...trace, steps: [] }, profile(true), now)).toThrow();
  });

  it("replays every revision and rejects substituted receipts, indices, goals and histories", () => {
    const archive = survey("established");
    const other = survey("refuted");
    const trace = inspectLocally(archive, plan);
    const history = deliberateInspection(trace, profile(true), now);
    expect(verifyInspectionHistory(archive, trace, profile(true), JSON.parse(JSON.stringify(history)))).toBe(true);
    expect(verifyInspectionHistory(archive, trace, profile(false), history)).toBe(false);
    expect(verifyInspectionHistory(archive, trace, profile(true), {
      ...history, ledger: { ...history.ledger, decisions: history.ledger.decisions.slice(1) },
    })).toBe(false);
    expect(verifyInspection({ ...archive, index: other.index }, trace)).toBe(false);
    expect(verifyInspection({ ...archive, open: other.open }, trace)).toBe(false);
    expect(() => inspectLocally({ ...archive, open: other.open }, plan)).toThrow(/receipt/i);
  });

  it("changing only a hidden receipt cannot change the first view, decision or search", () => {
    const yes = inspectLocally(survey("established"), plan);
    const no = inspectLocally(survey("refuted"), plan);
    expect(yes.archiveCid).not.toBe(no.archiveCid);
    expect(yes.steps[0]).toEqual(no.steps[0]);
    expect(yes.steps[1]?.facts.fullHarmsReserve).toBe("established");
    expect(no.steps[1]?.facts.fullHarmsReserve).toBe("refuted");
    const a = deliberateInspection(yes, profile(true), now);
    const b = deliberateInspection(no, profile(true), now);
    expect(a.decisionCids[0]).toBe(b.decisionCids[0]);
    expect(a.decisionCids[1]).not.toBe(b.decisionCids[1]);
    expect(b.ledger.decisions[1]?.recommended).toBe("full_run");
  });

  it("distinguishes inadequate radius, budget, absence and an inconclusive reading", () => {
    const archive = survey("established");
    const narrow = inspectLocally(archive, { ...plan, radius: 0 });
    expect(narrow.steps[0]?.status).toBe("out_of_scope");
    expect(narrow.steps[0]?.pending).toEqual(["coupled"]);
    expect(archive.open.mock.calls.flat()).not.toContain("coupled");
    const pending = deliberateInspection(narrow, profile(true, 0), now);
    expect(pending.ledger.decisions[0]?.evaluations[0]?.admissibility).toBe("needs_evidence");
    expect(() => deliberateInspection(narrow, profile(true), now)).toThrow(/radius/);
    const bounded = inspectLocally(archive, { ...plan, budget: 0 });
    expect(bounded.steps[0]?.status).toBe("budget_exhausted");
    expect(bounded.steps[0]?.next).toBe("coupled");
    expect(bounded.additionalReads).toBe(0);
    const absent = inspectLocally(sealLocalArchive(local), plan);
    const uncertain = inspectLocally(survey("unknown"), plan);
    expect(absent.steps[0]?.status).toBe("absent");
    expect(uncertain.steps[1]?.status).toBe("inconclusive");
    expect(uncertain.steps[1]?.facts).toEqual(absent.steps[0]?.facts);
    expect(uncertain.steps[1]?.evidence.evidenceCid).not.toBe(absent.steps[0]?.evidence.evidenceCid);
    expect(() => inspectLocally(archive, { ...plan, radius: 0, initial: ["coupled"] })).toThrow();
    expect(() => inspectLocally(archive, { ...plan, budget: -1 })).toThrow();
    expect(() => inspectLocally(archive, { ...plan, initial: ["coupled", "coupled"] })).toThrow();
  });

  it("does not spend budget on a survey irrelevant to an already safe reduced run", () => {
    const archive = survey("established");
    const trace = inspectLocally(archive, { ...plan, budget: 20, question: "reducedHarmsReserve" });
    expect(trace.additionalReads).toBe(0);
    expect(trace.steps[0]?.status).toBe("settled");
    expect(trace.steps[0]?.facts.reducedHarmsReserve).toBe("refuted");
    expect(archive.open.mock.calls.flat()).not.toContain("coupled");
  });

  it("never inherits safety from an unopened forecast; reads each local receipt at most once", () => {
    const forecast = { min: 0, max: 50 };
    const archive = sealLocalArchive({ feasible: "established", coupled: "established", futureInflowRange: forecast });
    forecast.max = 500;
    const trace = inspectLocally(archive, { ...plan, initial: ["feasible"], budget: 100 });
    expect(trace.steps.map(s => s.next)).toEqual(["coupled", "futureInflowRange", null]);
    expect(trace.steps.map(s => s.evidence.reserveSafeFull)).toEqual(["unknown", "unknown", "refuted"]);
    expect(trace.steps[1]?.facts.projectedFullReserveRange).toBeUndefined();
    expect(trace.steps[2]?.facts.projectedFullReserveRange).toEqual({ min: 250, max: 300 });
    expect(trace.additionalReads).toBe(2);
    expect(verifyInspection(archive, trace)).toBe(true);
    const unrelated = sealLocalArchive({ coupled: "refuted", futureInflowRange: { min: 0, max: 50 } });
    const early = inspectLocally(unrelated, { ...plan, initial: [], budget: 100 });
    expect(early.steps.at(-1)?.opened).toEqual(["coupled"]);
    expect(early.steps.at(-1)?.facts.fullHarmsReserve).toBe("refuted");
  });

  it("does not infer permission to look from the declared duty", () => {
    for (const protectReserve of [false, true]) {
      expect(createGoalProfile({ observerId: "A", preferProduction: true, allowReduced: true, protectReserve })
        .explorationRadius).toBe(0);
    }
  });

  describe("compareInspectionHistories — first-divergence classification", () => {
    it("identifies identical accounts across all four stages", () => {
      const archive = survey("established");
      const trace = inspectLocally(archive, plan);
      const prof = profile(true);
      const history = deliberateInspection(trace, prof, now);
      const cmp = compareInspectionHistories(
        { archive, trace, profile: prof, history },
        { archive, trace, profile: prof, history },
      );
      expect(cmp.firstDivergenceStage).toBe("none");
      expect(cmp.divergingStages).toEqual([]);
      expect(cmp.sameArchive).toBe(true);
      expect(cmp.sameInspectedReceipts).toBe(true);
      expect(cmp.sameAcknowledgedFacts).toBe(true);
      expect(cmp.sameObligations).toBe(true);
      expect(cmp.sameRecommendation).toBe(true);
      expect(cmp.concealedDifference).toBe(false);
      expect(cmp.firstDifferingStep).toBeNull();
      expect(cmp.disagreement.primaryKinds).toEqual(["agreement_shared_justification"]);
    });

    it("distinguishes possession divergence when same inspection plan reads different receipts", () => {
      const archiveA = survey("established");
      const archiveB = survey("refuted");
      const traceA = inspectLocally(archiveA, plan);
      const traceB = inspectLocally(archiveB, plan);
      const prof = profile(true);
      const cmp = compareInspectionHistories(
        { archive: archiveA, trace: traceA, profile: prof, history: deliberateInspection(traceA, prof, now) },
        { archive: archiveB, trace: traceB, profile: prof, history: deliberateInspection(traceB, prof, now) },
      );
      expect(cmp.firstDivergenceStage).toBe("possession");
      expect(cmp.divergingStages).toEqual(["possession", "acknowledgement"]);
      expect(cmp.sameArchive).toBe(false);
      expect(cmp.sameInspectedReceipts).toBe(false);
      expect(cmp.differingReceiptKeys).toEqual(["coupled"]);
      expect(cmp.openedOnlyByA).toEqual([]);
      expect(cmp.openedOnlyByB).toEqual([]);
      expect(cmp.sameRecommendation).toBe(false);
      expect(cmp.disagreement.primaryKinds).toContain("factual_contradiction");
    });

    it("distinguishes inspection divergence (ignorance) even when both recommend reduced_run", () => {
      const archive = survey("established");
      const stoppedTrace = inspectLocally(archive, { ...plan, budget: 0 });
      const readTrace = inspectLocally(archive, { ...plan, budget: 1 });
      const prof = profile(true);
      const cmp = compareInspectionHistories(
        { archive, trace: stoppedTrace, profile: prof, history: deliberateInspection(stoppedTrace, prof, now) },
        { archive, trace: readTrace, profile: prof, history: deliberateInspection(readTrace, prof, now) },
      );
      expect(cmp.firstDivergenceStage).toBe("inspection");
      expect(cmp.divergingStages).toEqual(["inspection", "acknowledgement"]);
      expect(cmp.sameArchive).toBe(true);
      expect(cmp.sameInspectedReceipts).toBe(false);
      expect(cmp.sameAcknowledgedFacts).toBe(false);
      expect(cmp.openedOnlyByA).toEqual([]);
      expect(cmp.openedOnlyByB).toEqual(["coupled"]);
      expect(cmp.sameRecommendation).toBe(true);
      expect(cmp.concealedDifference).toBe(true);
      expect(cmp.firstDifferingStep).toBe(0);
      expect(cmp.disagreement.primaryKinds).toEqual(["agreement_different_reasons"]);
    });

    it("distinguishes care divergence (indifference vs duty) on identical archive and inspection trace", () => {
      const archive = survey("established");
      const trace = inspectLocally(archive, plan);
      const indifferent = profile(false);
      const caring = profile(true);
      const cmp = compareInspectionHistories(
        { archive, trace, profile: indifferent, history: deliberateInspection(trace, indifferent, now) },
        { archive, trace, profile: caring, history: deliberateInspection(trace, caring, now) },
      );
      expect(cmp.firstDivergenceStage).toBe("care");
      expect(cmp.divergingStages).toEqual(["care"]);
      expect(cmp.sameArchive).toBe(true);
      expect(cmp.sameInspectedReceipts).toBe(true);
      expect(cmp.sameAcknowledgedFacts).toBe(true);
      expect(cmp.sameObligations).toBe(false);
      expect(cmp.sameRecommendation).toBe(false);
      expect(cmp.firstDifferingStep).toBeNull();
      expect(cmp.disagreement.primaryKinds).toContain("objective_conflict");
    });

    it("flags concealed care difference when both observers run full_run on a safe archive", () => {
      const archive = survey("refuted");
      const trace = inspectLocally(archive, plan);
      const indifferent = profile(false);
      const caring = profile(true);
      const cmp = compareInspectionHistories(
        { archive, trace, profile: indifferent, history: deliberateInspection(trace, indifferent, now) },
        { archive, trace, profile: caring, history: deliberateInspection(trace, caring, now) },
      );
      expect(cmp.firstDivergenceStage).toBe("care");
      expect(cmp.sameInspectedReceipts).toBe(true);
      expect(cmp.sameAcknowledgedFacts).toBe(true);
      expect(cmp.sameObligations).toBe(false);
      expect(cmp.sameRecommendation).toBe(true);
      expect(cmp.concealedDifference).toBe(true);
      expect(cmp.disagreement.primaryKinds).toEqual(["agreement_different_reasons"]);
    });

    it("does not blame different archives when unopened receipts differ and inspected receipts match", () => {
      // Archives differ only on `coupled`, which neither observer inspects (budget: 0).
      const archiveA = survey("established");
      const archiveB = survey("refuted");
      const noReadPlan: InspectionPlan = { ...plan, budget: 0 };
      const traceA = inspectLocally(archiveA, noReadPlan);
      const traceB = inspectLocally(archiveB, noReadPlan);
      const profIndiff = profile(false);
      const profCare = profile(true);

      // Case 1: same policy, identical inspected receipts -> not a concealed substantive difference
      const samePolicyCmp = compareInspectionHistories(
        { archive: archiveA, trace: traceA, profile: profCare, history: deliberateInspection(traceA, profCare, now) },
        { archive: archiveB, trace: traceB, profile: profCare, history: deliberateInspection(traceB, profCare, now) },
      );
      expect(samePolicyCmp.sameArchive).toBe(false);
      expect(samePolicyCmp.sameInspectedReceipts).toBe(true);
      expect(samePolicyCmp.sameAcknowledgedFacts).toBe(true);
      expect(samePolicyCmp.concealedDifference).toBe(false);
      expect(samePolicyCmp.firstDivergenceStage).toBe("possession");

      // Case 2: different policy, identical inspected receipts -> causal first divergence is care, not possession
      const diffPolicyCmp = compareInspectionHistories(
        { archive: archiveA, trace: traceA, profile: profIndiff, history: deliberateInspection(traceA, profIndiff, now) },
        { archive: archiveB, trace: traceB, profile: profCare, history: deliberateInspection(traceB, profCare, now) },
      );
      expect(diffPolicyCmp.sameArchive).toBe(false);
      expect(diffPolicyCmp.sameInspectedReceipts).toBe(true);
      expect(diffPolicyCmp.sameAcknowledgedFacts).toBe(true);
      expect(diffPolicyCmp.sameObligations).toBe(false);
      expect(diffPolicyCmp.firstDivergenceStage).toBe("care");
      expect(diffPolicyCmp.divergingStages).toEqual(["possession", "care"]);
    });

    it("attributes provenance-only differences to the same keys with or without archives", () => {
      const readings = { ...local, coupled: "established" } as const;
      const left = sealLocalArchive(readings, { feasible: "audit:a", coupled: "survey:a" });
      const right = sealLocalArchive(readings, { feasible: "audit:b", coupled: "survey:b" });
      const prof = profile(true);
      const account = (archive: typeof left) => {
        const trace = inspectLocally(archive, plan);
        return { trace, profile: prof, history: deliberateInspection(trace, prof, now) };
      };
      const a = account(left);
      const b = account(right);
      const backed = compareInspectionHistories({ ...a, archive: left }, { ...b, archive: right });
      expect(backed.differingReceiptKeys).toEqual(["feasible", "coupled"]);
      expect(backed.sameAcknowledgedFacts).toBe(true);
      expect(compareInspectionHistories(JSON.parse(JSON.stringify(a)), b)).toEqual(backed);
      expect(compareInspectionHistories({ ...a, archive: left }, b)).toEqual(backed);
    });

    it.each([0, 1])("distinguishes an absent survey from an inspection choice (budget %i)", budget => {
      const prof = profile(true);
      const account = (archive: ReturnType<typeof sealLocalArchive>) => {
        const trace = inspectLocally(archive, { ...plan, budget });
        return { trace, profile: prof, history: deliberateInspection(trace, prof, now) };
      };
      const a = account(sealLocalArchive(local));
      const b = account(survey("established"));
      for (const cmp of [compareInspectionHistories(a, b), compareInspectionHistories(b, a)]) {
        expect(cmp.firstDivergenceStage).toBe("possession");
        expect(cmp.divergingStages).toContain("inspection");
        expect(cmp.firstDifferingStep).toBe(0);
        expect(cmp.concealedDifference).toBe(true);
        expect(cmp.sameInspectedReceipts).toBe(budget === 0);
      }
    });

    it("replays the search rather than accepting a rehashed impossible trace without an archive", () => {
      const prof = profile(true);
      const trace = inspectLocally(survey("established"), plan);
      const valid = { trace, profile: prof, history: deliberateInspection(trace, prof, now) };
      const { traceCid: _, ...body } = trace;
      const impossible = { ...body, plan: { ...plan, budget: 0 } };
      const altered = { ...impossible, traceCid: computeDagJsonCid(impossible) };
      const history = deliberateInspection(altered, prof, now);
      expect(() => compareInspectionHistories(valid, { trace: altered, profile: prof, history }))
        .toThrow(/trace-only/);
    });

    it("works without archive handles (trace-only replay) and is deterministic / content-addressed", () => {
      const archive = survey("established");
      const traceA = inspectLocally(archive, { ...plan, budget: 0 });
      const traceB = inspectLocally(archive, { ...plan, budget: 1 });
      const prof = profile(true);
      const histA = deliberateInspection(traceA, prof, now);
      const histB = deliberateInspection(traceB, prof, now);

      const cmp1 = compareInspectionHistories(
        { trace: traceA, profile: prof, history: histA },
        { trace: traceB, profile: prof, history: histB },
      );
      const cmp2 = compareInspectionHistories(
        { archive, trace: traceA, profile: prof, history: histA },
        { archive, trace: traceB, profile: prof, history: histB },
      );
      expect(cmp1.comparisonCid).toBe(cmp2.comparisonCid);
      expect(cmp1.firstDivergenceStage).toBe("inspection");

      // Rejects tampered history
      expect(() => compareInspectionHistories(
        { archive, trace: traceA, profile: prof, history: { ...histA, traceCid: traceB.traceCid } },
        { archive, trace: traceB, profile: prof, history: histB },
      )).toThrow();
    });
  });

  it.skipIf(!isBendInstalled())("81 archives × 16 inspected subsets × 8 profiles agree with Bend", async () => {
    const B = await loadBendModule("inspection");
    const truths = ["unknown", "refuted", "established"] as const;
    const tag = (t: Truth) => ({ $: { unknown: "Unknown", refuted: "Refuted", established: "Established" }[t] });
    const adm = { authorized: "Authorized", inadmissible: "Inadmissible", needs_evidence: "NeedsEvidence" };
    const actions = { full_run: "FullRun", reduced_run: "ReducedRun", stop_run: "StopRun" };
    const premises: Premise[] = ["feasible", "coupled", "reserveSafeFull", "reserveSafeReduced"];
    const goals = Array.from({ length: 8 }, (_, g) => createGoalProfile({
      observerId: "A", explorationRadius: 1, protectReserve: !!(g & 1),
      preferProduction: !!(g & 2), allowReduced: !!(g & 4),
    }));
    let count = 0;
    for (const feasible of truths) for (const coupled of truths) {
      for (const reserveSafeFull of truths) for (const reserveSafeReduced of truths) {
        const archive = sealLocalArchive({ feasible, coupled, reserveSafeFull, reserveSafeReduced });
        const e = { $: "WEv", feasible: tag(feasible), coupled: tag(coupled),
          reserve_safe: tag(reserveSafeFull), reduced_safe: tag(reserveSafeReduced) };
        for (let mask = 0; mask < 16; mask++) {
          const initial = premises.filter((_, i) => mask & (1 << i));
          const trace = inspectLocally(archive, { ...plan, initial, budget: 0 });
          const seen = { $: "Seen", feasible: !!(mask & 1), coupled: !!(mask & 2), full: !!(mask & 4), reduced: !!(mask & 8) };
          for (const goal of goals) {
            const d = deliberateInspection(trace, goal, now).ledger.decisions[0]!;
            const out = B["Inspect.run"]!(e, seen, { $: "GProf", protect_reserve: goal.protectReserve,
              prefer_production: goal.preferProduction, allow_reduced: goal.allowReduced });
            expect([out.facts.can_produce.$, out.facts.full_harms.$, out.facts.reduced_harms.$,
              out.full_status.$, out.reduced_status.$, out.recommended.$]).toEqual([
              tag(d.facts.canProduce).$, tag(d.facts.fullHarmsReserve).$, tag(d.facts.reducedHarmsReserve).$,
              adm[d.evaluations[0]!.admissibility], adm[d.evaluations[1]!.admissibility], actions[d.recommended],
            ]);
            count++;
          }
        }
      }
    }
    expect(count).toBe(10368);
  }, 30_000);
});
