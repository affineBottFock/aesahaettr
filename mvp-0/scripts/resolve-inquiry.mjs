#!/usr/bin/env node
/**
 * Chronoscope §3 — Inquiry Resolver (Agent B) & Offline Evidence Replayer (Agent C)
 * (`scripts/resolve-inquiry.mjs`).
 *
 * Demonstrates the complete 3-process machine-to-machine loop:
 *   Agent A (`probe-parallels.mjs`) -> emits `aesa-civic-inquiry-v1` JSONL from one shard
 *   Agent B (`resolve-inquiry.mjs resolve`) -> resolves inquiry across local shards, exports
 *                                              a deduplicated multi-provision CAR + recipe
 *   Agent C (`resolve-inquiry.mjs replay`)  -> verifies & replays the CAR + recipe offline
 *                                              against caller-pinned roots (ZERO atlas access!)
 *
 * Examples:
 *   node scripts/resolve-inquiry.mjs resolve --inquiry /tmp/inq.json --out-car /tmp/ev.car --out-recipe /tmp/ev.recipe.json
 *   node scripts/resolve-inquiry.mjs replay --car /tmp/ev.car --recipe /tmp/ev.recipe.json --roots /tmp/roots.json --json
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { CivicAtlasSession, decodeCarV1BrowserSafe } from "../civic/atlas-reader.ts";
import {
  resolveInquiryWithLocalShards,
  verifyAndReplayEvidencePackageOffline,
} from "../civic/evidence-package.ts";
import { CIVIC_INQUIRY_TYPE } from "../civic/reciprocal-delta.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, "..", "..");

function printHelp() {
  console.log(`
Æsahættr Chronoscope — Inquiry Resolver (Agent B) & Offline Replayer (Agent C)

Usage:
  node scripts/resolve-inquiry.mjs resolve --inquiry <file.json|jsonl> [options]
  node scripts/resolve-inquiry.mjs replay --car <evidence.car> --recipe <recipe.json> --roots <roots.json> [options]

Commands:
  resolve                        Agent B: answer an inquiry from local shards & emit deduplicated CAR + recipe
  replay                         Agent C: verify & replay a CAR + recipe offline (NO atlas required)

Resolve Options:
  --atlas <dir>                  Federated catalog dir (default: data/uk/atlas) or single-corpus dir
  --inquiry <file>               JSON or JSONL file containing aesa-civic-inquiry-v1
  --subject-uri <uri>            When --inquiry is JSONL, select inquiry matching sectionA or sectionB URI
  --inquiry-cid <cid>            When --inquiry is JSONL, select inquiry matching exact inquiryCid
  --allow-scope-mismatch         Emit a scope_mismatch package instead of failing when local shards differ from inquiry roots/CIDs
  --have-car <file.car>          Optional CAR of blocks receiver already holds (computes delta transfer CAR)
  --out-car <file.car>           Write full deduplicated evidence CAR
  --out-delta-car <file.car>     Write missing-blocks-only delta CAR (when --have-car is supplied)
  --out-recipe <file.json>       Write EvidencePackageRecipeV1 JSON
  --out-roots <file.json>        Optional helper: write sliceRoots map (Agent C pins roots independently!)
  --json                         Structured JSON output

Replay Options:
  --car <file.car>               Deduplicated or delta evidence CAR
  --local-car <file.car>         Optional CAR of blocks Agent C already holds locally
  --recipe <file.json>           EvidencePackageRecipeV1 JSON
  --roots <file.json>            Caller-pinned JSON map { "<sliceId>": "<rootSnapshotCid>" }
  --dated-manifest <file>        Optional four-date paired CLML supplement (requires --inquiry and installed xmldom)
  --manifest-sha256 <hex>        Required independent pin for --dated-manifest; missing readings exit 2
  --inquiry <file>               Original inquiry (JSON/JSONL) for binding; required for scoped omission leads
  --subject-uri <uri>            When --inquiry is JSONL, select inquiry matching sectionA or sectionB URI
  --inquiry-cid <cid>            When --inquiry is JSONL, select inquiry matching exact inquiryCid
  --json                         Structured JSON output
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

if (cmd !== "resolve" && cmd !== "replay") {
  fail("invalid_argument", `Unknown subcommand "${cmd}" (expected resolve or replay)`);
}

let parsed;
try {
  parsed = parseArgs({
    args: rawArgs.slice(1),
    options: {
      atlas: { type: "string" },
      inquiry: { type: "string" },
      "subject-uri": { type: "string" },
      "inquiry-cid": { type: "string" },
      "allow-scope-mismatch": { type: "boolean" },
      "have-car": { type: "string" },
      "out-car": { type: "string" },
      "out-delta-car": { type: "string" },
      "out-recipe": { type: "string" },
      "out-roots": { type: "string" },
      car: { type: "string" },
      "local-car": { type: "string" },
      recipe: { type: "string" },
      roots: { type: "string" },
      "dated-manifest": { type: "string" },
      "manifest-sha256": { type: "string" },
      json: { type: "boolean" },
    },
    allowPositionals: false,
  });
} catch (err) {
  fail("invalid_argument", err.message);
}

const { values } = parsed;
if (values['dated-manifest'] !== undefined || values['manifest-sha256'] !== undefined) {
  if (cmd !== 'replay' || !values.inquiry || !values['dated-manifest'] || !/^[a-f0-9]{64}$/.test(values['manifest-sha256']))
    fail('invalid_argument', 'Use replay with --inquiry, --dated-manifest and --manifest-sha256 together');
}

function loadInquiryFromFile(filePath, opts) {
  const raw = readFileSync(resolve(filePath), "utf8").trim();
  const candidates = [];
  if (raw.startsWith("{")) {
    try {
      const one = JSON.parse(raw);
      candidates.push(one);
    } catch {
      for (const line of raw.split("\n")) {
        if (line.trim()) candidates.push(JSON.parse(line));
      }
    }
  } else {
    for (const line of raw.split("\n")) {
      if (line.trim()) candidates.push(JSON.parse(line));
    }
  }
  const inquiries = candidates.filter((c) => c?.type === CIVIC_INQUIRY_TYPE);
  if (inquiries.length === 0) {
    fail("invalid_argument", `No ${CIVIC_INQUIRY_TYPE} records found in ${filePath}`);
  }
  if (opts.inquiryCid) {
    const match = inquiries.find((i) => i.inquiryCid === opts.inquiryCid);
    if (!match) fail("not_found", `No inquiry with inquiryCid=${opts.inquiryCid}`);
    return match;
  }
  if (opts.subjectUri) {
    const match = inquiries.find(
      (i) =>
        i.inputs?.sectionA?.canonicalUri === opts.subjectUri ||
        i.inputs?.sectionB?.canonicalUri === opts.subjectUri,
    );
    if (!match) fail("not_found", `No inquiry matching subject URI ${opts.subjectUri}`);
    return match;
  }
  return inquiries[0];
}

function createFederatedShardLoader(atlasRootDir) {
  const root = resolve(atlasRootDir);
  const corpusDirsByType = new Map();
  const catalogPath = join(root, "atlas-catalog.json");
  if (existsSync(catalogPath)) {
    const catalog = JSON.parse(readFileSync(catalogPath, "utf8"));
    for (const entry of catalog.corpora) {
      corpusDirsByType.set(entry.type, dirname(join(root, entry.manifestPath)));
    }
  } else if (existsSync(join(root, "atlas-manifest.json"))) {
    const man = JSON.parse(readFileSync(join(root, "atlas-manifest.json"), "utf8"));
    const typeCode = String(man.corpusId).replace(/^uk-/, "");
    corpusDirsByType.set(typeCode, root);
  } else {
    fail("atlas_unavailable", `No atlas-catalog.json or atlas-manifest.json at ${root}`);
  }

  const sessionsByType = new Map();

  async function openCorpusType(typeCode) {
    const existing = sessionsByType.get(typeCode);
    if (existing) return existing;
    const dir = corpusDirsByType.get(typeCode);
    if (!dir) return null;
    const manifest = JSON.parse(readFileSync(join(dir, "atlas-manifest.json"), "utf8"));
    const session = await CivicAtlasSession.fromIndexCarBytes(
      readFileSync(join(dir, manifest.indexCarFilename)),
      { verifyHashes: true },
    );
    const entry = { dir, session };
    sessionsByType.set(typeCode, entry);
    return entry;
  }

  return {
    async resolveActSession(actIdPath) {
      const typeCode = actIdPath.split("/")[0];
      const opened = await openCorpusType(typeCode);
      if (!opened) return null;
      const act = opened.session.getActEntry(actIdPath);
      if (!act?.sliceId) return null;
      if (!opened.session.isSliceLoaded(act.sliceId)) {
        const desc = opened.session.getSliceDescriptor(act.sliceId);
        if (!desc) return null;
        await opened.session.loadSliceCarBytes(
          act.sliceId,
          readFileSync(join(opened.dir, desc.filename)),
          { verifyHashes: true },
        );
      }
      return opened.session;
    },

    async searchCandidateInstruments(query, limit = 5) {
      const out = [];
      for (const typeCode of corpusDirsByType.keys()) {
        const opened = await openCorpusType(typeCode);
        if (!opened) continue;
        for (const h of opened.session.searchActs(query, { xmlOnly: true, limit })) {
          out.push({
            idPath: h.act.idPath,
            title: h.act.title,
            corpusId: opened.session.index.corpusId,
          });
        }
      }
      return out.slice(0, limit);
    },
  };
}

if (cmd === "resolve") {
  if (!values.inquiry) fail("invalid_argument", "Expected --inquiry <file>");
  const inquiry = loadInquiryFromFile(values.inquiry, {
    subjectUri: values["subject-uri"],
    inquiryCid: values["inquiry-cid"],
  });

  let haveCids;
  if (values["have-car"]) {
    const decodedHave = await decodeCarV1BrowserSafe(readFileSync(resolve(values["have-car"])), {
      verifyHashes: true,
    });
    haveCids = new Set(decodedHave.blocks.map((b) => b.cid));
  }

  const atlasRoot = values.atlas ?? join(repoRoot, "data", "uk", "atlas");
  const loader = createFederatedShardLoader(atlasRoot);
  const t0 = performance.now();
  let resolved;
  try {
    resolved = await resolveInquiryWithLocalShards({
      inquiry,
      loader,
      ...(haveCids ? { haveCids } : {}),
      ...(values["allow-scope-mismatch"] ? { allowScopeMismatch: true } : {}),
    });
  } catch (err) {
    fail("inquiry_resolution_failed", err instanceof Error ? err.message : String(err));
  }
  const { recipe, carBytes, deltaCarBytes } = resolved;
  const resolveMs = Math.round((performance.now() - t0) * 100) / 100;

  if (values["out-car"]) writeFileSync(resolve(values["out-car"]), carBytes);
  if (values["out-delta-car"]) writeFileSync(resolve(values["out-delta-car"]), deltaCarBytes);
  if (values["out-recipe"]) writeFileSync(resolve(values["out-recipe"]), JSON.stringify(recipe, null, 2) + "\n");
  if (values["out-roots"]) writeFileSync(resolve(values["out-roots"]), JSON.stringify(recipe.sliceRoots, null, 2) + "\n");

  if (jsonMode) {
    console.log(JSON.stringify({ resolveMs, recipe }, null, 2));
  } else {
    const s = recipe.transferStats;
    const verb =
      recipe.inquiryOutcome === "abstained_unanswered"
        ? "Abstained on inquiry"
        : recipe.inquiryOutcome === "scope_mismatch"
          ? "Scope mismatch on inquiry"
          : "Resolved inquiry";
    console.log(`${verb} ${recipe.inquiryCid} -> package ${recipe.packageCid} [${recipe.inquiryOutcome}] (${resolveMs}ms)`);
    console.log(`  outcome: ${recipe.inquiryOutcomeReason}`);
    console.log(`  provisions: ${recipe.provisions.length} across ${Object.keys(recipe.sliceRoots).length} slice(s)`);
    console.log(`  exact text findings: ${recipe.exactTextFindings.length} | discrepancies: ${recipe.discrepancies.length} | candidate explanations: ${recipe.candidateExplanations.length} | missing premises: ${recipe.missingPremises.length}`);
    console.log(
      `  transfer: dedup=${s.deduplicatedCarBytes.toLocaleString()} B (${s.totalUniqueBlocks} blocks) vs naive=${s.naiveSeparateReceiptBytes.toLocaleString()} B (${s.naiveSeparateReceiptBlocks} blocks) -> saved ${s.bytesSavedByDeduplication.toLocaleString()} B`,
    );
    if (s.exceedsInquiryMaxBytes) {
      console.log(
        `  ! budget note: deduplicated CAR (${s.deduplicatedCarBytes.toLocaleString()} B) exceeds inquiry.limits.maxBytes (${s.inquiryMaxBytes.toLocaleString()} B)`,
      );
    }
    if (s.receiverAlreadyHeldCids.length > 0) {
      console.log(
        `  delta transfer (receiver already held ${s.receiverAlreadyHeldCids.length} blocks): ${s.deltaCarBytes.toLocaleString()} B`,
      );
    }
    for (const d of recipe.discrepancies) {
      console.log(`  ! discrepancy (${d.amendingUri}): ${d.detail}`);
    }
    for (const ex of recipe.candidateExplanations) {
      console.log(`  ~ candidate (${ex.status}): ${ex.instrumentIdPath} — ${ex.instrumentTitle} [${ex.citedProvisions.map((p) => p.canonicalUri).join(", ")}]`);
    }
  }
} else {
  // Agent C: strictly offline verification & replay — NEVER opens an atlas!
  if (!values.car || !values.recipe || !values.roots) {
    fail("invalid_argument", "Expected replay --car <file.car> --recipe <file.json> --roots <roots.json>");
  }
  const carBytes = readFileSync(resolve(values.car));
  const recipe = JSON.parse(readFileSync(resolve(values.recipe), "utf8"));
  const expectedSliceRoots = JSON.parse(readFileSync(resolve(values.roots), "utf8"));
  const expectedInquiry = values.inquiry
    ? loadInquiryFromFile(values.inquiry, {
        subjectUri: values["subject-uri"],
        inquiryCid: values["inquiry-cid"],
      })
    : undefined;

  let localBlocks;
  if (values["local-car"]) {
    const decodedLocal = await decodeCarV1BrowserSafe(readFileSync(resolve(values["local-car"])), {
      verifyHashes: true,
    });
    localBlocks = new Map(
      decodedLocal.blocks.map((b) => [b.cid, { codec: b.codec, bytes: b.bytes }]),
    );
  }

  let report;
  try {
    report = await verifyAndReplayEvidencePackageOffline({
      carBytes,
      recipe,
      expectedSliceRoots,
      ...(expectedInquiry ? { expectedInquiry } : {}),
      ...(localBlocks ? { localBlocks } : {}),
    });
  } catch (err) {
    fail("invalid_evidence_package", err instanceof Error ? err.message : String(err));
  }

  if (values['dated-manifest']) {
    try {
      const { datedReadings } = await import('./dated-readings.mjs');
      report.datedReadings = datedReadings(report, values['dated-manifest'], values['manifest-sha256']);
      if (!report.datedReadings.complete) process.exitCode = 2;
    } catch (error) { fail('invalid_dated_evidence', error.message); }
  }
  if (jsonMode) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`Offline replay of package ${report.packageCid} [${report.inquiryOutcome}] (${report.metrics.replayElapsedMs}ms, ZERO atlas access)`);
    console.log(`  outcome: ${report.inquiryOutcomeReason}`);
    if (report.inquiryBinding.checked) {
      console.log(
        `  inquiry binding: ${report.inquiryBinding.matched ? "MATCHED" : `MISMATCH (${report.inquiryBinding.mismatches.length})`}`,
      );
    }
    console.log(
      `  verified provisions: ${report.verifiedProvisions.filter((p) => p.verified).length}/${report.verifiedProvisions.length} | quotes: ${report.exactTextChecks.filter((c) => c.verifiedInBlock).length}/${report.exactTextChecks.length} (${report.exactTextChecksStatus}) | discrepancies reproduced: ${report.discrepancyChecks.filter((d) => d.reproducedInBlock).length}/${report.discrepancyChecks.length} (${report.discrepancyChecksStatus})`,
    );
    console.log(
      `  inferred candidate sequences (unwitnessed): ${report.inferredSequenceCount} | missing premises: ${report.missingPremises.length}`,
    );
    if (report.verifiedScopedLead) console.log('  Verified omission instructions only; the full delta remains unexplained.');
    for (const check of [...report.discrepancyChecks, ...(report.verifiedScopedLead ? [report.verifiedScopedLead] : [])]) {
      for (const op of check.operations) console.log(`  ${check.amendingUri} ${op.paragraph} -> ${op.target}: ${op.operation}${op.operand ? ` “${op.operand}”` : ''}`);
    }
    if (report.datedReadings) {
      console.log('  Separate publisher readings by date (not continuous history or time of legal effect):');
      for (const row of report.datedReadings.rows) console.log(`  ${row.subject} @ ${row.version}: ${row.text ?? row.reason}`);
    }
    console.log(
      `  CAR read: ${report.metrics.carBytesRead.toLocaleString()} B (${report.metrics.uniqueBlocksVerified} blocks), saved ${report.metrics.bytesSavedVsNaiveReceipts.toLocaleString()} B vs naive separate receipts`,
    );
  }
  if (
    !report.allProvisionsVerified ||
    !report.allExactQuotesVerified ||
    !report.allDiscrepanciesReproduced ||
    !report.inquiryBinding.matched
  ) {
    process.exit(1);
  }
}
