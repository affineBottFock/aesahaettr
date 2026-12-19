#!/usr/bin/env node
/**
 * Chronoscope §4 — Corpus Two (Repository) & Observer-Owned Premise Ledger CLI
 * (`scripts/chronoscope-repo.mjs`).
 *
 * Subcommands:
 *   graph <nodeId> [--json]
 *     Inspect a capability or file node (e.g. `cap:0a-graph`, `file:mvp-0/civic/compare.ts`),
 *     its outbound/inbound links (doc -> implementation -> CLI -> regression test), and
 *     any missing targets.
 *
 *   search <query> [--limit <N>] [--json]
 *     Search the repository corpus snapshot deterministically with coverage metadata.
 *
 *   seed-ledger --ledger <file.json> [--observer <id>] [--json]
 *     Seed a consumer-owned observer ledger with active conclusions for every
 *     Chronoscope capability (`cap:0a-graph` .. `cap:4-observer-ledger`) and their
 *     exact content-addressed file premises.
 *
 *   observe --ledger <file.json> --subject <subjectKey> [--file <relPath>] [--cid <cid>]
 *           [--status witnessed|pass|fail|refuted|missing] [--contradicts <cid>]
 *           [--summary <text>] [--json]
 *     Ingest a new observation into the consumer's ledger. Classifies it as
 *     `duplicate`, `unrelated`, `relevant`, or `contradictory`, prompts ONLY affected
 *     dependents, and preserves every historical conclusion revision.
 *
 *   diff-scan --ledger <file.json> [--json]
 *     Re-scan the repository right now and feed every changed/unchanged file premise
 *     into the observer ledger — showing which capabilities are prompted vs skipped!
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import {
  createObservation,
  createObserverLedger,
  ingestObservation,
  recordConclusion,
} from "../chronoscope/observer.ts";
import {
  REPO_CORPUS_ID,
  RepoCorpusAdapter,
} from "../chronoscope/repo-corpus.ts";
import {
  CODEC_RAW,
  cidV1BytesFromDigest,
  encodeCidV1String,
  sha256Sync,
} from "../storage/cid-codec.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const defaultRepoRoot = resolve(__dirname, "..", "..");

function printHelp() {
  console.log(`
Æsahættr Chronoscope §4 — Repo Corpus (Corpus Two) & Observer-Owned Re-Evaluation CLI

Usage:
  node scripts/chronoscope-repo.mjs graph <nodeId> [--repo <dir>] [--strict] [--json]
  node scripts/chronoscope-repo.mjs search <query> [--repo <dir>] [--limit <N>] [--json]
  node scripts/chronoscope-repo.mjs seed-ledger --ledger <file.json> [--observer <id>] [--repo <dir>] [--strict] [--json]
  node scripts/chronoscope-repo.mjs observe --ledger <file.json> --subject <key> [--file <relPath> | --cid <cid>] [--status <st>] [--contradicts <cid>] [--summary <text>] [--json]
  node scripts/chronoscope-repo.mjs diff-scan --ledger <file.json> [--repo <dir>] [--json]
`);
}

const rawArgs = process.argv.slice(2);
if (rawArgs.length === 0 || rawArgs.includes("-h") || rawArgs.includes("--help")) {
  printHelp();
  process.exit(0);
}

const cmd = rawArgs[0];
const jsonMode = rawArgs.includes("--json");

function fail(code, message) {
  console.error(jsonMode ? JSON.stringify({ error: { code, message } }) : message);
  process.exit(1);
}

let parsed;
try {
  parsed = parseArgs({
    args: rawArgs.slice(1),
    options: {
      repo: { type: "string" },
      limit: { type: "string" },
      ledger: { type: "string" },
      observer: { type: "string" },
      subject: { type: "string" },
      file: { type: "string" },
      cid: { type: "string" },
      status: { type: "string" },
      contradicts: { type: "string" },
      summary: { type: "string" },
      kind: { type: "string" },
      corpus: { type: "string" },
      strict: { type: "boolean" },
      json: { type: "boolean" },
    },
    allowPositionals: true,
  });
} catch (err) {
  fail("invalid_argument", err.message);
}

const { values, positionals } = parsed;
const repoRoot = resolve(values.repo ?? defaultRepoRoot);

if (cmd === "graph") {
  const focusId = positionals[0];
  if (!focusId) fail("invalid_argument", "Expected graph <nodeId> (e.g. cap:0a-graph)");
  const adapter = RepoCorpusAdapter.scanRepository(repoRoot);
  const report = adapter.graph(focusId);
  if (!report.node) {
    fail("not_found", `Unknown node "${focusId}" in ${REPO_CORPUS_ID} (snapshot ${adapter.snapshotCid})`);
  }
  if (jsonMode) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`${report.node.id} [${report.node.kind}, ${report.node.status}]`);
    console.log(`  title: ${report.node.title}`);
    console.log(`  contentCid: ${report.node.contentCid ?? "MISSING"}`);
    console.log(`  snapshotCid: ${report.snapshotCid}`);
    console.log(`  outbound (${report.outbound.length}):`);
    for (const e of report.outbound) {
      console.log(`    -> [${e.relation}] ${e.toId} (${e.evidence})`);
    }
    console.log(`  inbound (${report.inbound.length}):`);
    for (const e of report.inbound) {
      console.log(`    <- [${e.relation}] ${e.fromId} (${e.evidence})`);
    }
    if (report.missingTargets.length > 0) {
      console.log(`  MISSING targets: ${report.missingTargets.join(", ")}`);
    }
  }
  if (values.strict && (report.node.status !== "witnessed" || report.missingTargets.length > 0)) {
    process.exit(1);
  }
} else if (cmd === "search") {
  const query = positionals.join(" ").trim();
  if (!query) fail("invalid_argument", "Expected search <query>");
  const limit = values.limit ? Number(values.limit) : 10;
  const adapter = RepoCorpusAdapter.scanRepository(repoRoot);
  const res = adapter.search(query, limit);
  if (jsonMode) {
    console.log(JSON.stringify(res, null, 2));
  } else {
    console.log(
      `Search "${query}" on ${res.corpusId} (${res.searchedNodes}/${res.totalNodes} nodes, snapshot=${res.snapshotCid}):`,
    );
    for (const h of res.hits) {
      console.log(`  [${h.score}] ${h.id} (${h.kind}) — ${h.title}`);
    }
  }
} else if (cmd === "seed-ledger") {
  if (!values.ledger) fail("invalid_argument", "Expected --ledger <file.json>");
  const adapter = RepoCorpusAdapter.scanRepository(repoRoot);
  const now = new Date().toISOString();
  let ledger = createObserverLedger(values.observer ?? "local-repo-observer");
  const incompleteIds = [];
  for (const cap of adapter.listNodes("doc_capability")) {
    const premises = adapter.capabilityPremises(cap.id);
    const hasMissing = premises.some((p) => p.contentCid === null);
    if (hasMissing) incompleteIds.push(cap.id);
    const rec = recordConclusion(ledger, {
      conclusionId: cap.id,
      corpusId: REPO_CORPUS_ID,
      recipeId: "repo-capability-chain-v1",
      premises,
      status: hasMissing ? "incomplete" : "mapped",
      summary: `${cap.title} (${premises.length} premises mapped, snapshot ${adapter.snapshotCid}; not yet execution-verified)`,
      payload: { snapshotCid: adapter.snapshotCid, verificationBasis: "file_presence_only" },
      createdAt: now,
    });
    ledger = rec.ledger;
  }
  writeFileSync(resolve(values.ledger), JSON.stringify(ledger, null, 2) + "\n");
  if (jsonMode) {
    console.log(
      JSON.stringify(
        {
          ledgerPath: resolve(values.ledger),
          observerId: ledger.observerId,
          conclusions: ledger.conclusions.length,
          incompleteConclusions: incompleteIds,
          trackedSubjects: Object.keys(ledger.dependentsBySubject).length,
          snapshotCid: adapter.snapshotCid,
        },
        null,
        2,
      ),
    );
  } else {
    console.log(
      `Seeded observer ledger "${ledger.observerId}" with ${ledger.conclusions.length} capability conclusions (${Object.keys(ledger.dependentsBySubject).length} tracked premises, ${incompleteIds.length} incomplete) -> ${resolve(values.ledger)}`,
    );
  }
  if (values.strict && incompleteIds.length > 0) {
    process.exit(1);
  }
} else if (cmd === "observe") {
  if (!values.ledger || !values.subject) {
    fail("invalid_argument", "Expected observe --ledger <file.json> --subject <subjectKey>");
  }
  const ledgerPath = resolve(values.ledger);
  if (!existsSync(ledgerPath)) fail("not_found", `Ledger not found: ${ledgerPath}`);
  const ledger = JSON.parse(readFileSync(ledgerPath, "utf8"));

  let contentCid = values.cid ?? null;
  if (values.file) {
    const absFile = resolve(repoRoot, values.file);
    if (!existsSync(absFile)) fail("not_found", `File not found: ${absFile}`);
    const bytes = new Uint8Array(readFileSync(absFile));
    contentCid = encodeCidV1String(cidV1BytesFromDigest(sha256Sync(bytes), CODEC_RAW));
  }

  const obs = createObservation({
    subjectKey: values.subject,
    kind: values.kind ?? "repo_artifact",
    corpusId: values.corpus ?? REPO_CORPUS_ID,
    contentCid,
    status: values.status ?? "witnessed",
    ...(values.contradicts ? { contradictsCid: values.contradicts } : {}),
    summary: values.summary ?? `Observation on ${values.subject}`,
    observedAt: new Date().toISOString(),
  });

  const result = ingestObservation(ledger, obs, {
    reevaluate: (head, incoming, cls) => ({
      status: cls === "contradictory" ? "contradicted" : "needs_reevaluation",
      summary: `${head.conclusionId} rev.${head.revision + 1}: ${cls} observation on ${incoming.subjectKey} (${incoming.summary})`,
      payload: { triggeredByObservationCid: incoming.observationCid, classification: cls },
    }),
  });

  writeFileSync(ledgerPath, JSON.stringify(result.ledger, null, 2) + "\n");
  if (jsonMode) {
    console.log(
      JSON.stringify(
        {
          observation: obs,
          event: result.event,
          newConclusions: result.newConclusions,
          totalHistoricalConclusions: result.ledger.conclusions.length,
        },
        null,
        2,
      ),
    );
  } else {
    console.log(
      `Observation ${obs.observationCid} on "${obs.subjectKey}" -> [${result.event.classification}]`,
    );
    console.log(`  prompted (${result.event.promptedConclusionIds.length}): ${result.event.promptedConclusionIds.join(", ") || "none"}`);
    console.log(`  skipped  (${result.event.skippedConclusionIds.length}): ${result.event.skippedConclusionIds.join(", ") || "none"}`);
    console.log(`  reason: ${result.event.reason}`);
  }
} else if (cmd === "diff-scan") {
  if (!values.ledger) fail("invalid_argument", "Expected diff-scan --ledger <file.json>");
  const ledgerPath = resolve(values.ledger);
  if (!existsSync(ledgerPath)) fail("not_found", `Ledger not found: ${ledgerPath}`);
  let ledger = JSON.parse(readFileSync(ledgerPath, "utf8"));
  const adapter = RepoCorpusAdapter.scanRepository(repoRoot);
  const now = new Date().toISOString();
  const events = [];

  for (const node of adapter.listNodes()) {
    const prem = adapter.toPremiseRef(node.id);
    const obs = createObservation({
      subjectKey: prem.subjectKey,
      kind: prem.kind,
      corpusId: REPO_CORPUS_ID,
      contentCid: prem.contentCid,
      status: prem.contentCid ? "witnessed" : "missing",
      summary: `Repo diff-scan of ${node.id} (snapshot ${adapter.snapshotCid})`,
      observedAt: now,
    });
    const res = ingestObservation(ledger, obs, {
      reevaluate: (head, incoming, cls) => ({
        status: cls === "contradictory" ? "contradicted" : "needs_reevaluation",
        summary: `${head.conclusionId} rev.${head.revision + 1}: ${cls} repo update on ${incoming.subjectKey}`,
        payload: { snapshotCid: adapter.snapshotCid, triggeredByObservationCid: incoming.observationCid },
      }),
    });
    ledger = res.ledger;
    if (res.event.classification !== "duplicate") events.push(res.event);
  }

  writeFileSync(ledgerPath, JSON.stringify(ledger, null, 2) + "\n");
  const prompted = [...new Set(events.flatMap((e) => e.promptedConclusionIds))].sort();
  if (jsonMode) {
    console.log(
      JSON.stringify(
        {
          snapshotCid: adapter.snapshotCid,
          nonDuplicateEvents: events,
          promptedConclusionIds: prompted,
        },
        null,
        2,
      ),
    );
  } else {
    console.log(
      `Repo diff-scan (snapshot ${adapter.snapshotCid}): ${events.length} non-duplicate event(s), prompted=[${prompted.join(", ") || "none"}]`,
    );
  }
} else {
  fail("invalid_argument", `Unknown subcommand "${cmd}"`);
}
