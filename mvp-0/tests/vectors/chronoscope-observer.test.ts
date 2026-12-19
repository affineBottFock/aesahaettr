/**
 * Chronoscope §4 Vector Tests (`tests/vectors/chronoscope-observer.test.ts`):
 *
 * Verifies:
 *   1. Observer-owned premise -> dependent lookup (`chronoscope/observer.ts`):
 *      - Unrelated observation -> `"unrelated"`, 0 dependents prompted.
 *      - Duplicate observation -> `"duplicate"`, 0 dependents prompted.
 *      - Relevant new observation (e.g. previously-missing intermediate UK witness
 *        supplied for Scotland §57 / NI §24, or a repo module updated) -> `"relevant"`,
 *        prompts ONLY affected dependents and skips all unaffected conclusions.
 *      - Contradictory observation (conflicting slice root or explicit refutation /
 *        failing regression test) -> `"contradictory"`, prompts ONLY affected
 *        dependents and preserves every historical conclusion revision via
 *        `supersedesConclusionCid`.
 *   2. Corpus Two (`chronoscope/repo-corpus.ts`) on THIS repository:
 *      - Connects documented capability (`0a` .. `4`), implementation module,
 *        CLI script, and regression test with deterministic raw CIDs and
 *        automatically extracted static import/CLI links.
 *      - Starting with `cap:0a-graph`: verified non-empty chain, zero missing targets.
 *      - `chronoscope-repo.mjs` CLI works end-to-end (`graph`, `search`,
 *        `seed-ledger`, `observe`, `diff-scan`) and demonstrates selective
 *        invalidation when a single file (e.g. `<pkgDir>/civic/reciprocal-delta.ts`)
 *        changes while leaving all other 6 capabilities untouched.
 */

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  createObservation,
  createObserverLedger,
  getConclusionHistory,
  ingestObservation,
  recordConclusion,
} from "../../chronoscope/observer.ts";
import {
  DEFAULT_CHRONOSCOPE_CAPABILITIES,
  REPO_CORPUS_ID,
  RepoCorpusAdapter,
  detectRepoPackageDir,
} from "../../chronoscope/repo-corpus.ts";

const repoRoot = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const pkgDir = detectRepoPackageDir(repoRoot);
const repoCli = fileURLToPath(new URL("../../scripts/chronoscope-repo.mjs", import.meta.url));

describe("Chronoscope §4: Observer-owned selective re-evaluation & Repo Corpus (Corpus Two)", () => {
  it("classifies unrelated, duplicate, relevant, and contradictory observations while preserving historical conclusions", () => {
    let ledger = createObserverLedger("consumer-c");

    // Conclusion 1: Scotland §57 <-> NI §24 inquiry with an explicitly missing intermediate witness
    const c1 = recordConclusion(ledger, {
      conclusionId: "conc:devolution-eu-law",
      corpusId: "uk-ukpga",
      recipeId: "civic-inquiry-resolve-v1",
      premises: [
        {
          subjectKey: "uk:slice:ukpga-1998",
          kind: "slice_root",
          corpusId: "uk-ukpga",
          contentCid: "baguqeera_root_1998_v1",
          status: "witnessed",
        },
        {
          subjectKey: "uk:intermediate:ukpga/1998/46#section-57@2011-04-22",
          kind: "missing_premise",
          corpusId: "uk-ukpga",
          contentCid: null,
          status: "missing",
        },
      ],
      status: "incomplete",
      summary: "Intermediate 2011 snapshot unwitnessed; uksi/2011/1043 kept as candidate explanation.",
      createdAt: "2026-12-18T10:00:00Z",
    });
    ledger = c1.ledger;

    // Conclusion 2: Unrelated HRA §11 formatting-only control
    const c2 = recordConclusion(ledger, {
      conclusionId: "conc:hra-s11-formatting",
      corpusId: "uk-ukpga",
      recipeId: "civic-reading-norm-v1",
      premises: [
        {
          subjectKey: "uk:section:ukpga/1998/42#section-11@revised",
          kind: "section_version",
          corpusId: "uk-ukpga",
          contentCid: "baguqeera_hra11_rev_v1",
          status: "witnessed",
        },
      ],
      status: "verified",
      summary: "HRA §11 enacted -> revised differs only in formatting under civic-reading-norm-v1.",
      createdAt: "2026-12-18T10:00:00Z",
    });
    ledger = c2.ledger;

    // 1. UNRELATED observation -> 0 prompted, 2 skipped
    const obsUnrelated = createObservation({
      subjectKey: "uk:section:ukpga/1999/1#section-1@revised",
      kind: "section_version",
      corpusId: "uk-ukpga",
      contentCid: "baguqeera_1999_sec1",
      status: "witnessed",
      summary: "Unrelated 1999 section observed.",
      observedAt: "2026-12-18T10:05:00Z",
    });
    const rUnrel = ingestObservation(ledger, obsUnrelated);
    ledger = rUnrel.ledger;
    expect(rUnrel.event.classification).toBe("unrelated");
    expect(rUnrel.event.promptedConclusionIds).toEqual([]);
    expect(rUnrel.event.skippedConclusionIds).toEqual([
      "conc:devolution-eu-law",
      "conc:hra-s11-formatting",
    ]);

    // 2. DUPLICATE observation matching an already-held premise -> 0 prompted
    const obsDup = createObservation({
      subjectKey: "uk:section:ukpga/1998/42#section-11@revised",
      kind: "section_version",
      corpusId: "uk-ukpga",
      contentCid: "baguqeera_hra11_rev_v1",
      status: "witnessed",
      summary: "Re-observing the exact same HRA §11 revised block CID.",
      observedAt: "2026-12-18T10:10:00Z",
    });
    const rDup = ingestObservation(ledger, obsDup);
    ledger = rDup.ledger;
    expect(rDup.event.classification).toBe("duplicate");
    expect(rDup.event.promptedConclusionIds).toEqual([]);

    // 3. RELEVANT observation: previously-missing 2011 intermediate witness arrives!
    //    Prompts ONLY conc:devolution-eu-law, skips conc:hra-s11-formatting!
    const obsRelevant = createObservation({
      subjectKey: "uk:intermediate:ukpga/1998/46#section-57@2011-04-22",
      kind: "missing_premise",
      corpusId: "uk-ukpga",
      contentCid: "baguqeera_scot57_2011_witness",
      status: "witnessed",
      summary: "Point-in-time 2011-04-22 witness for Scotland §57 supplied.",
      observedAt: "2026-12-18T10:15:00Z",
    });
    const rRel = ingestObservation(ledger, obsRelevant, {
      reevaluate: (head, obs) => ({
        status: "verified",
        summary: `Re-evaluated with witnessed intermediate block ${obs.contentCid}.`,
      }),
    });
    ledger = rRel.ledger;
    expect(rRel.event.classification).toBe("relevant");
    expect(rRel.event.promptedConclusionIds).toEqual(["conc:devolution-eu-law"]);
    expect(rRel.event.skippedConclusionIds).toEqual(["conc:hra-s11-formatting"]);
    expect(rRel.newConclusions.length).toBe(1);
    expect(rRel.newConclusions[0]!.revision).toBe(2);
    expect(rRel.newConclusions[0]!.supersedesConclusionCid).toBe(c1.conclusion.conclusionCid);

    // Replaying the exact same relevant observation a second time is now a DUPLICATE!
    const rRelDup = ingestObservation(ledger, obsRelevant);
    ledger = rRelDup.ledger;
    expect(rRelDup.event.classification).toBe("duplicate");
    expect(rRelDup.event.promptedConclusionIds).toEqual([]);

    // 4. CONTRADICTORY observation: conflicting root for ukpga-1998!
    //    Prompts ONLY conc:devolution-eu-law, preserves rev 1 and rev 2 intact!
    const obsContra = createObservation({
      subjectKey: "uk:slice:ukpga-1998",
      kind: "slice_root",
      corpusId: "uk-ukpga",
      contentCid: "baguqeera_root_1998_CONFLICTING",
      status: "refuted",
      contradictsCid: "baguqeera_root_1998_v1",
      summary: "Conflicting root snapshot reported for ukpga-1998.",
      observedAt: "2026-12-18T10:20:00Z",
    });
    const rContra = ingestObservation(ledger, obsContra, {
      reevaluate: (_head, obs) => ({
        status: "contradicted",
        summary: `Contradicted by conflicting slice root ${obs.contentCid}.`,
      }),
    });
    ledger = rContra.ledger;
    expect(rContra.event.classification).toBe("contradictory");
    expect(rContra.event.promptedConclusionIds).toEqual(["conc:devolution-eu-law"]);
    expect(rContra.event.skippedConclusionIds).toEqual(["conc:hra-s11-formatting"]);

    // Verify historical conclusions are preserved end-to-end (rev 1 -> rev 2 -> rev 3)
    const history = getConclusionHistory(ledger, "conc:devolution-eu-law");
    expect(history.map((h) => [h.revision, h.status])).toEqual([
      [1, "incomplete"],
      [2, "verified"],
      [3, "contradicted"],
    ]);
    expect(history[1]!.supersedesConclusionCid).toBe(history[0]!.conclusionCid);
    expect(history[2]!.supersedesConclusionCid).toBe(history[1]!.conclusionCid);

    // Unaffected conclusion still has only rev 1!
    expect(getConclusionHistory(ledger, "conc:hra-s11-formatting").length).toBe(1);
  });

  it("handles revert sequence A -> B -> B -> A without suppressing return to A (Audit #2)", () => {
    let ledger = createObserverLedger("revert-observer");
    const subjectKey = `repo:file:${pkgDir}/civic/compare.ts`;

    // Dependent 1 tracks compare.ts at cidA and will move A -> B -> A
    ledger = recordConclusion(ledger, {
      conclusionId: "conc:moves-with-compare",
      corpusId: REPO_CORPUS_ID,
      recipeId: "repo-capability-chain-v1",
      premises: [{ subjectKey, kind: "repo_artifact", contentCid: "cidA", status: "witnessed" }],
      status: "mapped",
      summary: "Dependent 1 seeded at cidA",
      createdAt: "2026-12-19T00:00:00Z",
    }).ledger;

    // Dependent 2 ALSO tracks compare.ts at cidA, but intentionally declines to advance to cidB
    ledger = recordConclusion(ledger, {
      conclusionId: "conc:pinned-at-A",
      corpusId: REPO_CORPUS_ID,
      recipeId: "repo-capability-chain-v1",
      premises: [{ subjectKey, kind: "repo_artifact", contentCid: "cidA", status: "witnessed" }],
      status: "mapped",
      summary: "Dependent 2 pinned at cidA",
      createdAt: "2026-12-19T00:00:00Z",
    }).ledger;

    const obsA1 = createObservation({
      subjectKey,
      kind: "repo_artifact",
      corpusId: REPO_CORPUS_ID,
      contentCid: "cidA",
      status: "witnessed",
      summary: "Baseline observation of A",
      observedAt: "2026-12-19T00:01:00Z",
    });
    const r1 = ingestObservation(ledger, obsA1);
    ledger = r1.ledger;
    expect(r1.event.classification).toBe("duplicate");
    expect(r1.event.promptedConclusionIds).toEqual([]);

    const obsB1 = createObservation({
      subjectKey,
      kind: "repo_artifact",
      corpusId: REPO_CORPUS_ID,
      contentCid: "cidB",
      status: "witnessed",
      summary: "Edit moves file to B",
      observedAt: "2026-12-19T00:02:00Z",
    });
    const r2 = ingestObservation(ledger, obsB1, {
      reevaluate: (head, obs) =>
        head.conclusionId === "conc:moves-with-compare"
          ? { status: "needs_reevaluation", summary: `Moved to ${obs.contentCid}` }
          : null,
    });
    ledger = r2.ledger;
    expect(r2.event.classification).toBe("relevant");
    expect(r2.event.promptedConclusionIds).toEqual(["conc:moves-with-compare", "conc:pinned-at-A"]);

    // Second observation of B with distinct timestamp: conc:moves-with-compare is already at B,
    // conc:pinned-at-A is still at A so only pinned-at-A differs (if both were at B -> duplicate).
    // Now test exact duplicate on a single-dependent revert flow first by advancing pinned-at-A only on A:
    const obsB2SameCid = obsB1;
    const r2Redeliv = ingestObservation(ledger, obsB2SameCid);
    ledger = r2Redeliv.ledger;
    expect(r2Redeliv.event.classification).toBe("duplicate");
    expect(r2Redeliv.event.promptedConclusionIds).toEqual([]);

    // Now revert back to A with a NEW observation timestamp: MUST prompt conc:moves-with-compare (on B)
    // and leave conc:pinned-at-A (already on A) completely alone!
    const obsA2Revert = createObservation({
      subjectKey,
      kind: "repo_artifact",
      corpusId: REPO_CORPUS_ID,
      contentCid: "cidA",
      status: "witnessed",
      summary: "Git revert back to A",
      observedAt: "2026-12-19T00:03:00Z",
    });
    const r3 = ingestObservation(ledger, obsA2Revert, {
      reevaluate: (_head, obs) => ({
        status: "needs_reevaluation",
        summary: `Reverted back to ${obs.contentCid}`,
      }),
    });
    ledger = r3.ledger;
    expect(r3.event.classification).toBe("relevant");
    expect(r3.event.promptedConclusionIds).toEqual(["conc:moves-with-compare"]);
    expect(r3.event.skippedConclusionIds).toEqual(["conc:pinned-at-A"]);

    // History preserves A -> B -> A
    const hist1 = getConclusionHistory(ledger, "conc:moves-with-compare");
    expect(hist1.map((h) => h.premises[0]!.contentCid)).toEqual(["cidA", "cidB", "cidA"]);
    expect(getConclusionHistory(ledger, "conc:pinned-at-A")).toHaveLength(1);

    // Re-delivering the exact revert observation does nothing
    const r3Redeliv = ingestObservation(ledger, obsA2Revert);
    expect(r3Redeliv.event.classification).toBe("duplicate");
    expect(r3Redeliv.event.promptedConclusionIds).toEqual([]);

    // And a fresh observation of A now that all dependents are at A is also duplicate
    const obsA3 = createObservation({
      subjectKey,
      kind: "repo_artifact",
      corpusId: REPO_CORPUS_ID,
      contentCid: "cidA",
      status: "witnessed",
      summary: "Steady-state scan at A",
      observedAt: "2026-12-19T00:04:00Z",
    });
    const r4 = ingestObservation(ledger, obsA3);
    expect(r4.event.classification).toBe("duplicate");
    expect(r4.event.promptedConclusionIds).toEqual([]);
  });

  it("scans THIS repository as Corpus Two connecting doc -> implementation -> CLI -> regression test (starting with 0a)", () => {
    const adapter = RepoCorpusAdapter.scanRepository(repoRoot);
    expect(adapter.corpusId).toBe(REPO_CORPUS_ID);
    expect(adapter.snapshotCid.startsWith("baguqeera")).toBe(true);

    // Check 0a · Graph capability chain specifically
    const g0a = adapter.graph("cap:0a-graph");
    expect(g0a.node).not.toBeNull();
    expect(g0a.node!.status).toBe("witnessed");
    expect(g0a.missingTargets).toEqual([]);
    expect(g0a.outbound.map((e) => e.relation).sort()).toEqual([
      "implemented_by",
      "observed_via_cli",
      "verified_by_test",
    ]);

    // Check static import/CLI edges automatically extracted from source files
    const gTest = adapter.graph(`file:${pkgDir}/tests/vectors/uk-evidence-package.test.ts`);
    expect(gTest.outbound.some((e) => e.relation === "exercises_cli" && e.toId.includes("resolve-inquiry.mjs"))).toBe(true);
    expect(gTest.outbound.some((e) => e.relation === "tests_module" && e.toId.includes("evidence-package.ts"))).toBe(true);

    // Every default Chronoscope capability has zero missing targets
    for (const cap of DEFAULT_CHRONOSCOPE_CAPABILITIES) {
      const rep = adapter.graph(cap.id);
      expect(rep.node?.status, `capability ${cap.id} doc anchor`).toBe("witnessed");
      expect(rep.missingTargets, `capability ${cap.id} missing targets`).toEqual([]);
    }

    // Deterministic search works with honest coverage counts
    const s = adapter.search("reciprocal delta", 5);
    expect(s.searchedNodes).toBe(s.totalNodes);
    expect(s.hits.length).toBeGreaterThan(0);
    expect(s.hits[0]!.id).toContain("reciprocal-delta");
  });

  it("CLI chronoscope-repo.mjs runs graph, seed-ledger, selective observe, and diff-scan", () => {
    const tmp = mkdtempSync(join(tmpdir(), "aesa-repo-obs-"));
    try {
      const ledgerPath = join(tmp, "observer-ledger.json");

      // 1. graph cap:0a-graph --json
      const pGraph = spawnSync(
        process.execPath,
        [repoCli, "graph", "cap:0a-graph", "--repo", repoRoot, "--json"],
        { encoding: "utf8" },
      );
      expect(pGraph.status).toBe(0);
      const graphJson = JSON.parse(pGraph.stdout);
      expect(graphJson.node.id).toBe("cap:0a-graph");
      expect(graphJson.missingTargets).toEqual([]);

      // 2. seed-ledger (honestly marked "mapped", not "verified", until execution is recorded)
      const pSeed = spawnSync(
        process.execPath,
        [repoCli, "seed-ledger", "--repo", repoRoot, "--ledger", ledgerPath, "--json"],
        { encoding: "utf8" },
      );
      expect(pSeed.status).toBe(0);
      const seedJson = JSON.parse(pSeed.stdout);
      expect(seedJson.conclusions).toBe(DEFAULT_CHRONOSCOPE_CAPABILITIES.length);

      // 3. diff-scan immediately on unchanged repo -> 0 prompted (all duplicates!)
      const pDiffClean = spawnSync(
        process.execPath,
        [repoCli, "diff-scan", "--repo", repoRoot, "--ledger", ledgerPath, "--json"],
        { encoding: "utf8" },
      );
      expect(pDiffClean.status).toBe(0);
      const diffClean = JSON.parse(pDiffClean.stdout);
      expect(diffClean.promptedConclusionIds).toEqual([]);

      // 4. Observe a relevant change to ONLY <pkgDir>/civic/reciprocal-delta.ts -> prompts ONLY cap:2-reciprocal-delta!
      const pObs = spawnSync(
        process.execPath,
        [
          repoCli,
          "observe",
          "--repo",
          repoRoot,
          "--ledger",
          ledgerPath,
          "--subject",
          `repo:file:${pkgDir}/civic/reciprocal-delta.ts`,
          "--cid",
          "bafkrei_simulated_new_probe_impl",
          "--status",
          "witnessed",
          "--summary",
          "Simulated update to reciprocal-delta.ts",
          "--json",
        ],
        { encoding: "utf8" },
      );
      expect(pObs.status).toBe(0);
      const obsJson = JSON.parse(pObs.stdout);
      expect(obsJson.event.classification).toBe("relevant");
      expect(obsJson.event.promptedConclusionIds).toEqual(["cap:2-reciprocal-delta"]);
      expect(obsJson.event.skippedConclusionIds.length).toBe(
        DEFAULT_CHRONOSCOPE_CAPABILITIES.length - 1,
      );

      // 5. Historical rev.1 conclusion for cap:2-reciprocal-delta is preserved in the ledger file ("mapped" -> "needs_reevaluation")
      const savedLedger = JSON.parse(readFileSync(ledgerPath, "utf8"));
      const hist = getConclusionHistory(savedLedger, "cap:2-reciprocal-delta");
      expect(hist.length).toBe(2);
      expect(hist[0]!.status).toBe("mapped");
      expect(hist[1]!.status).toBe("needs_reevaluation");
      expect(hist[1]!.supersedesConclusionCid).toBe(hist[0]!.conclusionCid);

      // 6. diff-scan against original tree now reverts reciprocal-delta.ts back to its original CID -> prompts ONLY cap:2-reciprocal-delta!
      const pDiffRevert = spawnSync(
        process.execPath,
        [repoCli, "diff-scan", "--repo", repoRoot, "--ledger", ledgerPath, "--json"],
        { encoding: "utf8" },
      );
      expect(pDiffRevert.status).toBe(0);
      const diffRevert = JSON.parse(pDiffRevert.stdout);
      expect(diffRevert.promptedConclusionIds).toEqual(["cap:2-reciprocal-delta"]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
