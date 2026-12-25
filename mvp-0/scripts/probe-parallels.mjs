#!/usr/bin/env node
/**
 * Bounded Reciprocal-Delta Association Probe (`scripts/probe-parallels.mjs`).
 *
 * Implements Action Plan 10 · §2 (`reciprocal-delta-v1`) as a standalone, deterministic,
 * zero-LLM, bounded JSONL probe over a single loaded shard.
 *
 * Examples:
 *   node scripts/probe-parallels.mjs --slice ukpga-1998 --jsonl
 *   node scripts/probe-parallels.mjs --slice ukpga-1998 --budget-candidates 100 --out /tmp/1998.jsonl
 *   node scripts/probe-parallels.mjs --slice ukpga-1998 --inquiries-out /tmp/1998-inquiries.jsonl --summary-only
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { CivicAtlasSession } from "../civic/atlas-reader.ts";
import {
  RECIPROCAL_DELTA_POLICY_V1,
  runReciprocalDeltaV1,
} from "../civic/reciprocal-delta.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, "..", "..");

function printHelp() {
  console.log(`
Æsahættr Chronoscope — Bounded Reciprocal-Delta Association Probe (${RECIPROCAL_DELTA_POLICY_V1})

Usage:
  node scripts/probe-parallels.mjs --slice <sliceId> [options]

Options:
  --atlas <dir>                  Corpus directory; defaults to data/uk/atlas or its catalog default
  --slice <sliceId>              Target shard ID (required, e.g. ukpga-1998)
  --policy <id>                  Probe policy ID (default: ${RECIPROCAL_DELTA_POLICY_V1})
  --budget-candidates <n>        Max candidate pair records emitted (default: unlimited)
  --budget-bytes <n>             Max serialized output bytes emitted (default: unlimited)
  --budget-depth <n>             Max declared inquiry depth (default: 1; never auto-executes)
  --jsonl                        Emit NDJSON records (run summary, pairs, inquiries) to stdout
  --summary-only                 Print only the run summary (JSON if --jsonl, else human text)
  --out <file.jsonl>             Write all JSONL records (summary + pairs + inquiries) to file
  --inquiries-out <file.jsonl>   Write only generated inquiry records (JSONL) to file
  -h, --help                     Show this help
`);
}

const rawArgs = process.argv.slice(2);
if (rawArgs.length === 0 || rawArgs.includes("-h") || rawArgs.includes("--help")) {
  printHelp();
  process.exit(0);
}

let parsed;
try {
  parsed = parseArgs({
    args: rawArgs,
    options: {
      atlas: { type: "string" },
      slice: { type: "string" },
      policy: { type: "string" },
      "budget-candidates": { type: "string" },
      "budget-bytes": { type: "string" },
      "budget-depth": { type: "string" },
      jsonl: { type: "boolean" },
      "summary-only": { type: "boolean" },
      out: { type: "string" },
      "inquiries-out": { type: "string" },
    },
    allowPositionals: false,
  });
} catch (err) {
  console.error(JSON.stringify({ error: { code: "invalid_argument", message: err.message } }));
  process.exit(1);
}

const { values } = parsed;
const jsonlMode = Boolean(values.jsonl);

function fail(code, message) {
  console.error(jsonlMode ? JSON.stringify({ error: { code, message } }) : message);
  process.exit(1);
}

const sliceId = values.slice;
if (!sliceId) fail("invalid_argument", "Expected --slice <sliceId> (e.g. --slice ukpga-1998)");

const policy = values.policy ?? RECIPROCAL_DELTA_POLICY_V1;
if (policy !== RECIPROCAL_DELTA_POLICY_V1) {
  fail("invalid_argument", `Unknown policy "${policy}" (supported: ${RECIPROCAL_DELTA_POLICY_V1})`);
}

function parseOptionalPositiveInt(raw, flagName) {
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < 1) {
    fail("invalid_argument", `Expected a positive integer for --${flagName}`);
  }
  return n;
}

const maxCandidates = parseOptionalPositiveInt(values["budget-candidates"], "budget-candidates");
const maxBytes = parseOptionalPositiveInt(values["budget-bytes"], "budget-bytes");
const maxDepth = parseOptionalPositiveInt(values["budget-depth"], "budget-depth");

let atlasDir = resolve(values.atlas ?? join(repoRoot, "data", "uk", "atlas"));
const catalogPath = join(atlasDir, "atlas-catalog.json");
if (!existsSync(join(atlasDir, "atlas-manifest.json")) && existsSync(catalogPath)) {
  const catalog = JSON.parse(readFileSync(catalogPath, "utf8"));
  const entry = catalog.corpora.find((c) => c.corpusId === catalog.defaultCorpusId);
  if (!entry) fail("atlas_unavailable", "Missing default corpus in catalog");
  atlasDir = dirname(join(atlasDir, entry.manifestPath));
}

let manifest;
try {
  manifest = JSON.parse(readFileSync(join(atlasDir, "atlas-manifest.json"), "utf8"));
} catch (err) {
  fail("atlas_unavailable", `Cannot read atlas manifest: ${err.message}`);
}

const session = await CivicAtlasSession.fromIndexCarBytes(
  readFileSync(join(atlasDir, manifest.indexCarFilename)),
  { verifyHashes: true },
).catch((err) => fail("atlas_unavailable", err.message));

const sliceDesc = session.getSliceDescriptor(sliceId);
if (!sliceDesc) fail("not_found", `Unknown slice "${sliceId}" in ${session.index.corpusId}`);

await session
  .loadSliceCarBytes(sliceId, readFileSync(join(atlasDir, sliceDesc.filename)), { verifyHashes: true })
  .catch((err) => fail("slice_unavailable", err.message));

const result = runReciprocalDeltaV1(session, sliceId, {
  ...(maxCandidates !== undefined ? { maxCandidates } : {}),
  ...(maxBytes !== undefined ? { maxBytes } : {}),
  ...(maxDepth !== undefined ? { maxDepth } : {}),
});

const allRecords = [result.summary, ...result.pairs, ...result.inquiries];

if (values.out) {
  writeFileSync(resolve(values.out), allRecords.map((r) => JSON.stringify(r)).join("\n") + "\n");
}
if (values["inquiries-out"]) {
  writeFileSync(
    resolve(values["inquiries-out"]),
    result.inquiries.map((r) => JSON.stringify(r)).join("\n") + (result.inquiries.length ? "\n" : ""),
  );
}

if (jsonlMode) {
  if (values["summary-only"]) {
    console.log(JSON.stringify(result.summary));
  } else {
    for (const rec of allRecords) console.log(JSON.stringify(rec));
  }
} else {
  const c = result.summary.counts;
  console.log(
    `Probe ${result.summary.policyId} on ${result.summary.corpusId}/${result.summary.sliceId} (${result.summary.elapsedMs}ms, stop=${result.summary.stopReason})`,
  );
  console.log(
    `  queries=${c.eligibleQueries} -> mutual=${c.mutualPairs} (excludedCited=${c.excludedByDirectCitation}, uncited=${c.uncitedMutualPairs}) -> bothEnacted=${c.withBothEnacted} -> sharedDelta=${c.withSharedDelta} -> sharedFNote=${c.withSharedFNoteTarget}`,
  );
  for (const group of result.summary.ambiguousReferences) {
    console.log(`  ! ambiguous ${group.variant} ${group.canonicalUri}: ${group.sectionBlockCids.length} references; no automatic selection`);
  }
  const droppedNote =
    c.droppedPairsByBudget > 0 || c.droppedInquiriesByBudget > 0
      ? ` (dropped by budget: ${c.droppedPairsByBudget} pairs, ${c.droppedInquiriesByBudget} inquiries)`
      : "";
  console.log(`  emitted: ${c.emittedPairs} pairs, ${c.emittedInquiries} inquiries${droppedNote}`);
  if (!values["summary-only"]) {
    for (const p of result.pairs.filter((x) => x.hasSharedDelta)) {
      const fTag = p.hasSharedFNoteTarget
        ? ` [shared F-note: ${p.postSelectionCorroboration.sharedTargetIdPaths.join(", ")}]`
        : " [no shared F-note]";
      console.log(`  * ${p.a.canonicalUri} <-> ${p.b.canonicalUri}${fTag}`);
      if (p.sharedLosses.length) console.log(`      - losses: ${p.sharedLosses.slice(0, 8).join(", ")}`);
      if (p.sharedGains.length) console.log(`      + gains:  ${p.sharedGains.slice(0, 8).join(", ")}`);
    }
  }
}
