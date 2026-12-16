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

import { CivicAtlasSession } from "../civic/atlas-reader.ts";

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
  graph <actIdPath>              Show outbound & inbound statutory citations/amendments
  receipt <canonicalUri>         Export tiny verifiable single-clause .car proof receipt

Options:
  --atlas <dir>                  Atlas directory (default: <repo>/data/uk/atlas)
  --year <yyyy>                  Restrict fulltext search to a specific year's slice
  --slices <s1,s2>               Restrict fulltext search to explicit slice IDs
  --limit <n>                    Max results (default: 15)
  --out <file.car>               Output path for 'receipt' command
  --json                         Emit machine-readable JSON (agent-ready)
`);
}

const args = process.argv.slice(2);
if (args.length === 0 || args.includes("-h") || args.includes("--help")) {
  printHelp();
  process.exit(0);
}

const cmd = args[0];
let atlasDir = resolve(repoRoot, "data", "uk", "atlas");
let yearFilter = null;
let slicesFilter = null;
let limit = 15;
let outFile = null;
let jsonMode = false;
const positional = [];

for (let i = 1; i < args.length; i++) {
  const a = args[i];
  if (a === "--atlas") atlasDir = resolve(args[++i] ?? atlasDir);
  else if (a === "--year") yearFilter = parseInt(args[++i] ?? "", 10);
  else if (a === "--slices") slicesFilter = (args[++i] ?? "").split(",").filter(Boolean);
  else if (a === "--limit") limit = parseInt(args[++i] ?? "15", 10);
  else if (a === "--out") outFile = resolve(args[++i] ?? "receipt.car");
  else if (a === "--json") jsonMode = true;
  else positional.push(a);
}

const manifestPath = join(atlasDir, "atlas-manifest.json");
if (!existsSync(manifestPath)) {
  console.error(`Atlas manifest not found at ${manifestPath}. Run 'npm run emit:uk' first.`);
  process.exit(1);
}

const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const indexBytes = new Uint8Array(readFileSync(join(atlasDir, manifest.indexCarFilename)));
const tBoot = performance.now();
const session = await CivicAtlasSession.fromIndexCarBytes(indexBytes, { verifyHashes: true });
const bootMs = (performance.now() - tBoot).toFixed(1);

async function ensureSlice(sliceId) {
  if (session.isSliceLoaded(sliceId)) return;
  const desc = session.getSliceDescriptor(sliceId);
  if (!desc) throw new Error(`Unknown slice ${sliceId}`);
  const bytes = new Uint8Array(readFileSync(join(atlasDir, desc.filename)));
  await session.loadSliceCarBytes(sliceId, bytes, { verifyHashes: true });
}

if (cmd === "stats") {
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
} else if (cmd === "search") {
  const q = positional.join(" ");
  const t0 = performance.now();
  const hits = session.searchActs(q, { limit });
  const ms = (performance.now() - t0).toFixed(2);
  if (jsonMode) console.log(JSON.stringify(hits, null, 2));
  else {
    console.log(`L0 search "${q}" → ${hits.length} hits in ${ms}ms (boot ${bootMs}ms):`);
    for (const h of hits) {
      const tag = h.act.bundleCid ? `${h.act.sectionCount}s · ${h.act.sliceId}` : "pdf-only";
      console.log(`  [${h.score}] ${h.act.idPath} (${h.act.year}) — ${h.act.title} [${tag}]`);
    }
  }
} else if (cmd === "fulltext") {
  const q = positional.join(" ");
  let targetSlices = slicesFilter;
  if (!targetSlices && Number.isFinite(yearFilter)) {
    targetSlices = session.index.slices
      .filter((s) => s.years.includes(yearFilter))
      .map((s) => s.sliceId);
  }
  if (!targetSlices || targetSlices.length === 0) {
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
  for (const sid of targetSlices) await ensureSlice(sid);
  const t0 = performance.now();
  const hits = session.searchSections(q, { sliceIds: targetSlices, limit });
  const ms = (performance.now() - t0).toFixed(2);
  if (jsonMode) console.log(JSON.stringify(hits, null, 2));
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
} else if (cmd === "section") {
  const uri = positional[0];
  if (!uri || !uri.includes("#")) {
    console.error("Expected canonical URI like ukpga/2024/22#section-48");
    process.exit(1);
  }
  const actId = uri.slice(0, uri.indexOf("#"));
  const act = session.getActEntry(actId);
  if (!act?.sliceId) {
    console.error(`Act "${actId}" not found or has no XML slice.`);
    process.exit(1);
  }
  await ensureSlice(act.sliceId);
  const res = session.getSectionByCanonicalUri(uri);
  if (!res) {
    console.error(`Section "${uri}" not found inside ${actId}.`);
    process.exit(1);
  }
  if (jsonMode) console.log(JSON.stringify(res, null, 2));
  else {
    console.log(`# ${res.act.title} (${res.section.canonicalUri})`);
    console.log(`CID: ${res.sectionBlockCid} | Raw XML SHA-256: ${res.bundle.provenance.rawXmlSha256}\n`);
    console.log(res.section.markdown);
  }
} else if (cmd === "graph") {
  const actId = positional[0];
  if (!actId) {
    console.error("Expected actIdPath like ukpga/1998/42");
    process.exit(1);
  }
  const g = session.getActGraph(actId);
  if (jsonMode) console.log(JSON.stringify(g, null, 2));
  else {
    const act = session.getActEntry(actId);
    console.log(`Graph for ${actId}${act ? ` — ${act.title}` : ""}:`);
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
} else if (cmd === "receipt") {
  const uri = positional[0];
  if (!uri || !uri.includes("#")) {
    console.error("Expected canonical URI like ukpga/2024/22#section-48");
    process.exit(1);
  }
  const actId = uri.slice(0, uri.indexOf("#"));
  const act = session.getActEntry(actId);
  if (!act?.sliceId) {
    console.error(`Act "${actId}" not found or has no XML slice.`);
    process.exit(1);
  }
  await ensureSlice(act.sliceId);
  const receipt = session.exportSectionReceiptCar(uri);
  const dest = outFile ?? resolve(process.cwd(), `${uri.replace(/[^a-zA-Z0-9_-]+/g, "_")}.receipt.car`);
  writeFileSync(dest, receipt.carBytes);
  console.log(`Exported verified surgical receipt CAR → ${dest}`);
  console.log(`  Clause URI       : ${receipt.canonicalUri}`);
  console.log(`  Root Snapshot CID: ${receipt.rootSnapshotCid}`);
  console.log(`  Layer-0 Mint CID : ${receipt.actMintCid}`);
  console.log(`  Section Block CID: ${receipt.sectionBlockCid}`);
  console.log(`  Size             : ${receipt.carBytes.byteLength.toLocaleString()} bytes (${receipt.blockCount} blocks)`);
} else {
  console.error(`Unknown command: ${cmd}`);
  printHelp();
  process.exit(1);
}
