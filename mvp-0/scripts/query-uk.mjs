#!/usr/bin/env node
/**
 * Headless UK Legislation Atlas Query, Graph & Surgical Receipt CLI (`scripts/query-uk.mjs`).
 *
 * Uses the exact same browser-safe `CivicAtlasSession` (`civic/atlas-reader.ts`) that will power
 * both the Phase 2/3 Browser UI and Week 2 autonomous verification agents!
 *
 * Examples:
 *   npm run query:uk -- search "online safety"
 *   npm run query:uk -- fulltext "peppercorn rent" --year 2024
 *   npm run query:uk -- section "ukpga/2024/22#section-48"
 *   npm run query:uk -- graph "ukpga/1998/42"
 *   npm run query:uk -- receipt "ukpga/2024/22#section-48" --out /tmp/receipt.car
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { CivicAtlasSession } from "../civic/atlas-reader.ts";
import {
  COMPARISON_RAW_TYPE,
  buildSectionPairWitnessReport,
  deriveNormalizedComparisonV1,
  replayRawSectionComparison,
} from "../civic/compare.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, "..", "..");

function printHelp() {
  console.log(`
UK Legislation Atlas Headless Query & Receipt CLI

Usage:
  npm run query:uk -- <command> <arg> [options]

Commands:
  stats                          Print verified atlas totals & shard summary
  search <query>                 Instant L0 search across all Acts (supports year:2020..2026)
  fulltext <query>               L1 BM25 full-text search across sections (loads matching slices)
  section <canonicalUri>         Print verified section text (e.g. ukpga/2024/22#section-48)
  compare <canonicalUri>         Compare two variants (default: enacted -> revised; never infers deletion)
  graph <actIdPath>              Query the selected corpus graph (loads external graph if needed)
  receipt <canonicalUri>         Export a single-clause CAR receipt
  verify <file.car> <uri>        Check inclusion offline with --root <expected slice snapshot CID>

Options:
  --atlas <dir>                  Corpus directory; defaults to data/uk/atlas or its catalog default
  --variant revised|enacted      Section, receipt & verify (default: revised)
  --from enacted|revised         Compare starting variant (default: enacted)
  --to enacted|revised           Compare ending variant (default: revised)
  --normalize                    Compare: derive separate reading-norm-v1 comparison alongside raw baseline
  --withhold-from                Compare: withhold the --from observation to test incomplete-evidence handling
  --withhold-to                  Compare: withhold the --to observation to test incomplete-evidence handling
  --replay <raw-compare.json>    Compare: replay & derive normalized reading offline from a saved raw comparison
  --out <file>                   Output path for 'receipt' (.car) or 'compare' (.json)
  --year <yyyy>                  Restrict fulltext search to a specific year's slice
  --slices <s1,s2>               Restrict fulltext search to explicit slice IDs
  --limit <n>                    Max results (default: 15)
  --json                         Structured JSON output; errors go to stderr with exit 1
`);
}

const args = process.argv.slice(2);
if (args.length === 0 || args.includes("-h") || args.includes("--help")) {
  printHelp();
  process.exit(0);
}

const cmd = args[0];
const jsonMode = args.includes("--json");
const options = { json: { type: "boolean" }, atlas: { type: "string" } };
const stringFlags = {
  stats: [], search: ["limit"], fulltext: ["limit", "year", "slices"], graph: ["limit"],
  section: ["variant"], receipt: ["variant", "out"], verify: ["variant", "root"],
  compare: ["from", "to", "out", "replay"],
};
const boolFlags = {
  compare: ["normalize", "withhold-from", "withhold-to"],
};
if (!Object.hasOwn(stringFlags, cmd)) fail("invalid_argument", `Unknown command: ${cmd}`);
for (const flag of stringFlags[cmd]) options[flag] = { type: "string" };
for (const flag of boolFlags[cmd] ?? []) options[flag] = { type: "boolean" };
const { values, positionals: positional } = parseOptions();
const variant = values.variant ?? "revised";
const limit = Number(values.limit ?? 15);
if (!["revised", "enacted"].includes(variant)) fail("invalid_argument", "Expected --variant revised or enacted");
if (values.from !== undefined && !["revised", "enacted"].includes(values.from)) {
  fail("invalid_argument", "Expected --from revised or enacted");
}
if (values.to !== undefined && !["revised", "enacted"].includes(values.to)) {
  fail("invalid_argument", "Expected --to revised or enacted");
}
if (!Number.isSafeInteger(limit) || limit < 1) fail("invalid_argument", "Expected a positive integer --limit");

function parseOptions() {
  try {
    return parseArgs({ args: args.slice(1), options, allowPositionals: true });
  } catch (err) {
    fail("invalid_argument", err.message);
  }
}

function fail(code, message) {
  console.error(jsonMode ? JSON.stringify({ error: { code, message } }) : message);
  process.exit(1);
}

// Verification deliberately runs without catalog or index access.
async function verifyReceipt() {
  const [file, canonicalUri] = positional;
  if (!file || !canonicalUri || !values.root) fail("invalid_argument", "Expected verify <file.car> <uri> --root <slice CID>");
  const { verifySectionReceiptCar } = await import("../civic/receipt.ts");
  try {
    const result = verifySectionReceiptCar(readFileSync(file), { rootSnapshotCid: values.root, canonicalUri, variant });
    console.log(jsonMode ? JSON.stringify(result) : `Verified inclusion: ${canonicalUri} (${variant}) in ${values.root}`);
  } catch (err) {
    fail("invalid_receipt", err.message);
  }
}

async function openAtlas() {
  let atlasDir = resolve(values.atlas ?? join(repoRoot, "data", "uk", "atlas"));
  const catalogPath = join(atlasDir, "atlas-catalog.json");
  if (!existsSync(join(atlasDir, "atlas-manifest.json")) && existsSync(catalogPath)) {
    const catalog = JSON.parse(readFileSync(catalogPath, "utf8"));
    const entry = catalog.corpora.find((c) => c.corpusId === catalog.defaultCorpusId);
    if (!entry) fail("atlas_unavailable", "Missing default corpus in catalog");
    atlasDir = dirname(join(atlasDir, entry.manifestPath));
  }
  const manifest = JSON.parse(readFileSync(join(atlasDir, "atlas-manifest.json"), "utf8"));
  const indexBytes = readFileSync(join(atlasDir, manifest.indexCarFilename));
  const tBoot = performance.now();
  const session = await CivicAtlasSession.fromIndexCarBytes(indexBytes, { verifyHashes: true });
  const bootMs = (performance.now() - tBoot).toFixed(1);
  const scope = { corpusId: session.index.corpusId, indexRootSnapshotCid: session.rootSnapshotCid };
  return { atlasDir, manifest, session, bootMs, scope };
}

if (cmd === "verify") {
  await verifyReceipt();
} else if (cmd === "compare" && values.replay) {
  replayComparison();
} else {
  const atlas = await openAtlas().catch((err) => fail("atlas_unavailable", err.message));
  await runQuery(atlas).catch((err) => fail("query_failed", err.message));
}

async function ensureGraph({ session, manifest, atlasDir }) {
  if (session.isGraphLoaded()) return "embedded";
  if (!manifest.graphCarFilename) fail("graph_unavailable", "Index has no graph and manifest names no graph CAR");
  const path = join(atlasDir, manifest.graphCarFilename);
  let bytes;
  try {
    bytes = readFileSync(path);
  } catch (err) {
    fail("graph_unavailable", `Cannot read graph CAR: ${err.message}`);
  }
  try {
    await session.loadGraphCarBytes(bytes, { verifyHashes: true });
  } catch (err) {
    fail("invalid_graph", `Cannot load graph CAR: ${err.message}`);
  }
  return "external";
}

async function ensureSlice({ session, atlasDir }, sliceId) {
  if (session.isSliceLoaded(sliceId)) return;
  const desc = session.getSliceDescriptor(sliceId);
  if (!desc) fail("not_found", `Unknown slice ${sliceId}`);
  try {
    await session.loadSliceCarBytes(sliceId, readFileSync(join(atlasDir, desc.filename)), { verifyHashes: true });
  } catch (err) {
    fail("slice_unavailable", `Cannot load ${sliceId}: ${err.message}`);
  }
}

async function runQuery(atlas) {
  switch (cmd) {
    case "stats": return stats(atlas);
    case "search": return search(atlas);
    case "fulltext": return fulltext(atlas);
    case "receipt":
    case "section": return section(atlas);
    case "compare": return compareSection(atlas);
    case "graph": return graphQuery(atlas);
  }
}

function stats({ session, bootMs }) {
  const out = {
    corpusId: session.index.corpusId,
    generatedAt: session.index.generatedAt,
    bootVerifiedMs: Number(bootMs),
    totals: session.index.totals,
    slices: session.index.slices.length,
  };
  if (jsonMode) console.log(JSON.stringify(out, null, 2));
  else {
    console.log(`Atlas: ${out.corpusId} (boot+CID-verified in ${bootMs}ms)`);
    console.log(
      `  Acts: ${out.totals.xmlActs.toLocaleString()} XML (+${out.totals.pdfOnlyActs.toLocaleString()} PDF-only) | Sections: ${out.totals.sections.toLocaleString()} | Graph edges: ${out.totals.citationEdges.toLocaleString()}`,
    );
    console.log(
      `  Shards: ${out.slices} CARs (${(out.totals.totalSliceCarBytes / (1024 * 1024)).toFixed(1)} MiB raw) | Raw XML archived: ${(out.totals.totalRawXmlBytes / (1024 * 1024)).toFixed(1)} MiB`,
    );
  }
}

function search({ session, scope, bootMs }) {
  const q = positional.join(" ");
  const t0 = performance.now();
  const hits = session.searchActs(q, { limit });
  const ms = (performance.now() - t0).toFixed(2);
  const coverage = { ...scope, surface: "L0", indexedActs: session.searchL0.docCount, limit };
  if (jsonMode) console.log(JSON.stringify({ coverage, hits }, null, 2));
  else {
    console.log(`L0 search "${q}" → ${hits.length} hits in ${ms}ms (boot ${bootMs}ms):`);
    for (const h of hits) {
      const tag = h.act.bundleCid ? `${h.act.sectionCount}s · ${h.act.sliceId}` : "pdf-only";
      console.log(`  [${h.score}] ${h.act.idPath} (${h.act.year}) — ${h.act.title} [${tag}]`);
    }
  }
}

async function fulltext(atlas) {
  const { session, scope } = atlas;
  const q = positional.join(" ");
  let targetSlices;
  if (values.year !== undefined && values.slices !== undefined) fail("invalid_argument", "Choose --year or --slices");
  if (values.year !== undefined) {
    if (!/^\d{4}$/.test(values.year)) fail("invalid_argument", "Expected --year YYYY");
    targetSlices = session.index.slices.filter((s) => s.years.includes(Number(values.year))).map((s) => s.sliceId);
    if (!targetSlices.length) fail("no_coverage", `No indexed slices for ${values.year} in ${scope.corpusId}`);
  } else if (values.slices !== undefined) {
    targetSlices = [...new Set(values.slices.split(",").map((s) => s.trim()))];
    if (targetSlices.includes("")) fail("invalid_argument", "Expected nonempty slice IDs");
  } else {
    // Smart default: pick top 6 slices containing L0 hits, or latest 5 slices
    const l0Hits = session.searchActs(q, { xmlOnly: true, limit: 30 });
    const sliceSet = new Set();
    for (const h of l0Hits) {
      if (h.act.sliceId) sliceSet.add(h.act.sliceId);
      if (sliceSet.size >= 6) break;
    }
    targetSlices =
      sliceSet.size > 0
        ? [...sliceSet]
        : session.index.slices.slice(0, 5).map((s) => s.sliceId);
  }
  if (!targetSlices.length) fail("no_coverage", `No full-text slices for ${scope.corpusId}`);
  for (const sid of targetSlices) {
    await ensureSlice(atlas, sid);
    if (!session.hasSearchIndex(sid)) fail("index_unavailable", `Missing L1 index for ${sid}`);
  }
  const t0 = performance.now();
  const hits = session.searchSections(q, { sliceIds: targetSlices, limit });
  const ms = (performance.now() - t0).toFixed(2);
  const coverage = {
    ...scope, surface: "L1", selection: values.year ? "year" : values.slices ? "slices" : "heuristic",
    searchedSlices: targetSlices, totalSlices: session.index.slices.length,
    allSlicesSearched: targetSlices.length === session.index.slices.length,
    pdfOnlyActsExcluded: session.index.totals.pdfOnlyActs, limit,
  };
  if (jsonMode) console.log(JSON.stringify({ coverage, hits }, null, 2));
  else {
    console.log(
      `L1 BM25 "${q}" across [${targetSlices.join(", ")}] → ${hits.length} hits in ${ms}ms:`,
    );
    for (const h of hits) {
      console.log(
        `  [${h.score}] ${h.doc.canonicalUri} — ${h.doc.actTitle} §${h.doc.sectionNumber}: ${h.doc.sectionTitle}`,
      );
      if (h.snippet) console.log(`      ${h.snippet}`);
    }
  }
}

async function section(atlas) {
  const { session, scope } = atlas;
  const uri = positional[0];
  if (!uri || !/^[^#]+#[^#]+$/.test(uri)) fail("invalid_argument", "Expected URI like ukpga/2024/22#section-48");
  const actId = uri.split("#")[0];
  const act = session.getActEntry(actId);
  if (!act) fail("not_found", `No Act ${actId} in ${scope.corpusId}`);
  if (!act.sliceId) fail("not_applicable", `No XML for ${actId}`);
  await ensureSlice(atlas, act.sliceId);
  const res = session.getSectionByCanonicalUri(uri, variant);
  if (!res) {
    if (!session.getActBundle(actId, variant)) fail("version_unavailable", `No ${variant} bundle for ${actId}`);
    fail("not_found", `No ${variant} section ${uri}`);
  }
  const rootSnapshotCid = session.getSliceDescriptor(act.sliceId).rootSnapshotCid;
  if (cmd === "receipt") {
    const { carBytes, ...receipt } = session.exportSectionReceiptCar(uri, variant);
    const suffix = variant === "enacted" ? ".enacted" : "";
    const dest = resolve(values.out ?? `${uri.replace(/[^a-zA-Z0-9_-]+/g, "_")}${suffix}.receipt.car`);
    writeFileSync(dest, carBytes);
    if (jsonMode) console.log(JSON.stringify({ ...receipt, path: dest, byteLength: carBytes.length }));
    else console.log(`Exported ${variant} receipt for ${uri} → ${dest}\nSlice root: ${rootSnapshotCid}\nSection: ${receipt.sectionBlockCid}\n${carBytes.length} bytes (${receipt.blockCount} blocks)`);
  } else if (jsonMode) console.log(JSON.stringify({ ...scope, rootSnapshotCid, ...res }, null, 2));
  else {
    console.log(`# ${res.bundle.title} (${uri}, ${variant})`);
    console.log(`CID: ${res.sectionBlockCid} | Raw XML SHA-256: ${res.bundle.provenance.rawXmlSha256}`);
    console.log(`Fetched: ${res.bundle.provenance.fetchedAt} | Source: ${res.bundle.provenance.sourceUrl}\n`);
    console.log(res.section.markdown);
  }
}

async function graphQuery(atlas) {
  const { session, scope } = atlas;
  const actId = positional[0];
  if (!actId) fail("invalid_argument", "Expected actIdPath like ukpga/1998/42");
  const graph = await ensureGraph(atlas);
  const act = session.getActEntry(actId);
  const g = session.getActGraph(actId);
  // External targets need not have a local index entry, but can still have inbound edges.
  if (!act && !g.inbound.length && !g.outbound.length) {
    fail("not_found", `No Act or graph reference for ${actId} in ${scope.corpusId}`);
  }
  const coverage = { ...scope, graph, graphBlockCid: session.index.graphBlockCid, indexedAct: !!act };
  if (jsonMode) console.log(JSON.stringify({ ...g, coverage }, null, 2));
  else {
    console.log(`Graph for ${actId}${act ? ` — ${act.title}` : ""} (${scope.corpusId}, ${graph}):`);
    console.log(`  Outbound citations/amendments: ${g.outbound.length}`);
    for (const e of g.outbound.slice(0, limit)) {
      console.log(
        `    -> ${e.targetIdPath}${e.targetSubRef ? `#${e.targetSubRef}` : ""} (${e.commentaryType ?? "body"}) ${e.targetTitle ?? ""}`,
      );
    }
    console.log(`  Inbound cited/amended by: ${g.inbound.length}`);
    for (const e of g.inbound.slice(0, limit)) {
      console.log(
        `    <- ${e.sourceIdPath}${e.sourceSectionLocalId ? `#${e.sourceSectionLocalId}` : ""} (${e.commentaryType ?? "body"}) ${e.sourceTitle ?? ""}`,
      );
    }
  }
}

function formatCompareText(payload) {
  const isReport = payload && typeof payload === "object" && "raw" in payload && "normalized" in payload;
  const raw = isReport ? payload.raw : payload;
  const norm = isReport ? payload.normalized : null;
  const lines = [];
  lines.push(`Compare ${raw.canonicalUri} (${raw.from.variant} -> ${raw.to.variant}) [${raw.status}]`);
  lines.push(`  raw artifact: ${raw.artifactCid}`);
  lines.push(`  from (${raw.from.variant}): ${raw.from.status === "present" ? raw.from.sectionBlockCid : `MISSING (${raw.from.reason})`}`);
  lines.push(`  to   (${raw.to.variant}): ${raw.to.status === "present" ? raw.to.sectionBlockCid : `MISSING (${raw.to.reason})`}`);
  if (raw.status === "incomplete") {
    for (const q of raw.unresolvedQuestions) {
      lines.push(`  ? [${q.side}/${q.reason}] ${q.prompt}`);
    }
  } else if (raw.rawDiff) {
    lines.push(
      `  raw: identical=${raw.rawDiff.identical}, firstDiffByte=${raw.rawDiff.firstDiffByteOffset ?? "none"}, +${raw.rawDiff.addedLineCount}/-${raw.rawDiff.removedLineCount} lines, omissions=${raw.rawDiff.omittedMarkersFrom}->${raw.rawDiff.omittedMarkersTo}`,
    );
    if (raw.commentary) {
      lines.push(
        `  commentaries: from=${raw.commentary.fromRefs.length}, to=${raw.commentary.toRefs.length}, shared=${raw.commentary.sharedRefs.length}`,
      );
    }
  }
  if (norm) {
    lines.push(`  normalized (${norm.recipeId}): ${norm.artifactCid} [${payload.contrast.classification}]`);
    if (norm.normalizedDiff) {
      const d = norm.normalizedDiff;
      lines.push(
        `    identical=${d.identical}, formattingOnly=${d.formattingOnlyChange}, omissions=${d.omissionMarkerCountFrom}->${d.omissionMarkerCountTo}`,
      );
      if (d.bigramsRemoved.length) lines.push(`    - bigrams: ${d.bigramsRemoved.slice(0, 12).join(", ")}`);
      if (d.bigramsAdded.length) lines.push(`    + bigrams: ${d.bigramsAdded.slice(0, 12).join(", ")}`);
    }
  }
  return lines.join("\n");
}

function emitComparePayload(payload) {
  const serialized = JSON.stringify(payload, null, 2);
  if (values.out) {
    writeFileSync(resolve(values.out), serialized + "\n");
  }
  if (jsonMode) console.log(serialized);
  else console.log(formatCompareText(payload));
}

function replayComparison() {
  let saved;
  try {
    saved = JSON.parse(readFileSync(resolve(values.replay), "utf8"));
  } catch (err) {
    fail("invalid_argument", `Cannot read saved comparison JSON: ${err.message}`);
  }
  const candidate = saved?.type === COMPARISON_RAW_TYPE ? saved : saved?.raw;
  if (!candidate || candidate.type !== COMPARISON_RAW_TYPE || !candidate.from || !candidate.to) {
    fail("invalid_argument", `Expected a ${COMPARISON_RAW_TYPE} JSON object`);
  }
  // Recompute deterministically from preserved inputs in a clean process and verify artifactCid!
  const { replayed, cidMatches } = replayRawSectionComparison(candidate);
  if (candidate.artifactCid && !cidMatches) {
    fail(
      "replay_mismatch",
      `Replayed raw comparison CID ${replayed.artifactCid} does not match saved ${candidate.artifactCid}`,
    );
  }
  if (values.normalize) {
    const normalized = deriveNormalizedComparisonV1(replayed);
    emitComparePayload(buildSectionPairWitnessReport(replayed, normalized));
  } else {
    emitComparePayload(replayed);
  }
}

async function compareSection(atlas) {
  const { session } = atlas;
  const uri = positional[0];
  if (!uri || !/^[^#]+#[^#]+$/.test(uri)) {
    fail("invalid_argument", "Expected URI like ukpga/1998/46#section-57");
  }
  const fromVariant = values.from ?? "enacted";
  const toVariant = values.to ?? "revised";
  const actId = uri.split("#")[0];
  const act = session.getActEntry(actId);
  if (act?.sliceId) {
    await ensureSlice(atlas, act.sliceId);
  }
  const raw = session.compareSectionVersions(uri, {
    from: fromVariant,
    to: toVariant,
    withholdFrom: Boolean(values["withhold-from"]),
    withholdTo: Boolean(values["withhold-to"]),
  });
  if (values.normalize) {
    const normalized = deriveNormalizedComparisonV1(raw);
    emitComparePayload(buildSectionPairWitnessReport(raw, normalized));
  } else {
    emitComparePayload(raw);
  }
}
