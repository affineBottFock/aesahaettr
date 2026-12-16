#!/usr/bin/env node
/**
 * UK Legislation Sharded Civic Atlas CAR v1 Emitter CLI (`scripts/emit-uk-atlas.mjs`).
 *
 * Reads crawled UK legislation (`data/uk/raw/...`, `provenance.jsonl`, `catalog.jsonl`)
 * and emits either:
 *   - Single-corpus Sharded Atlas (`<corpusId>-index.car` + optional `<corpusId>-graph.car`
 *     + `slices/*.car` + `atlas-manifest.json` + `SHA256SUMS`), OR
 *   - Federated Multi-Corpus Catalog (`--federated`, e.g. `--types all --federated --split-graph`):
 *     top-level `atlas-catalog.json` (~4 KiB) + one sub-directory per legislation type so the
 *     browser Web Worker boots instantly and lazy-loads each corpus, graph, and slice CAR on demand!
 *
 * Examples:
 *   # Full 18-type federated UK Law Atlas (primary + SI) ready for Archive.org / static hosting:
 *   npm run emit:uk -- --types all --federated --split-graph --max-slice-acts 180 --verify
 *
 *   # Single type (e.g. ukpga) with split graph CAR:
 *   npm run emit:uk -- --types ukpga --split-graph --max-slice-acts 180 --verify
 *
 *   # Fast pilot (2024-2026 ukpga):
 *   npm run emit:uk -- --types ukpga --from 2024 --to 2026 --verify
 */

import { readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  CANONICAL_UK_TYPE_ORDER,
  emitUkFederatedCatalog,
  emitUkShardedAtlas,
} from "../civic/atlas-emitter.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, "..", "..");

function printHelp() {
  console.log(`
UK Legislation Sharded Civic Atlas CAR v1 Emitter

Usage:
  node --experimental-strip-types scripts/emit-uk-atlas.mjs [options]

Options:
  --in <dir>                Raw corpus dir from fetch:uk (default: <repo>/data/uk)
  --out <dir>               Atlas output dir (default: <repo>/data/uk/atlas)
  --types <a,b|all>         Comma-separated legislation types, or "all" (default: ukpga)
  --federated               Emit federated atlas-catalog.json + per-type subdirectories
  --corpus-id <id>          Corpus identifier for single-corpus mode (default: uk-<types>)
  --from <year>             Inclusive minimum year (single-corpus mode)
  --to <year>               Inclusive maximum year (single-corpus mode)
  --years <y1,y2,...>       Explicit comma-separated years (single-corpus mode)
  --shard-by <mode>         auto | year | decade (default: auto)
  --max-slice-acts <n>      Max XML acts per slice CAR before splitting into -p01/-p02 (default: 180; 0=unlimited)
  --split-graph             Offload CivicGraphBlock into lazy <corpusId>-graph.car (default: on for --federated)
  --inline-graph            Keep CivicGraphBlock embedded inside <corpusId>-index.car
  --include-raw-xml         Also chunk & embed raw official XML inside slice CARs
  --resume                  In --federated mode, reuse sub-corpora already completed on disk
  --verify                  Round-trip decode & CID-verify every emitted CAR v1
  -h, --help                Show this help
`);
}

function discoverFetchedTypes(inDir) {
  const rawDir = join(inDir, "raw");
  const present = new Set(
    readdirSync(rawDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name),
  );
  const ordered = CANONICAL_UK_TYPE_ORDER.filter((t) => present.has(t));
  for (const t of [...present].sort()) {
    if (!ordered.includes(t)) ordered.push(t);
  }
  return ordered;
}

function parseArgs(argv) {
  let inDir = resolve(repoRoot, "data", "uk");
  let outDir = resolve(repoRoot, "data", "uk", "atlas");
  let typesArg = "ukpga";
  let federated = false;
  let corpusId;
  let minYear;
  let maxYear;
  let years;
  let shardBy = "auto";
  let maxSliceActs = 180;
  let splitGraphCar;
  let includeRawXml = false;
  let resume = false;
  let verify = false;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") {
      printHelp();
      process.exit(0);
    } else if (a === "--in") {
      inDir = resolve(argv[++i] ?? inDir);
    } else if (a === "--out") {
      outDir = resolve(argv[++i] ?? outDir);
    } else if (a === "--types") {
      typesArg = argv[++i] ?? "ukpga";
    } else if (a === "--federated") {
      federated = true;
    } else if (a === "--corpus-id") {
      corpusId = argv[++i];
    } else if (a === "--from") {
      minYear = parseInt(argv[++i] ?? "", 10);
    } else if (a === "--to") {
      maxYear = parseInt(argv[++i] ?? "", 10);
    } else if (a === "--years") {
      years = (argv[++i] ?? "")
        .split(",")
        .map((s) => parseInt(s.trim(), 10))
        .filter((n) => Number.isFinite(n));
    } else if (a === "--shard-by") {
      const v = argv[++i];
      if (v === "auto" || v === "year" || v === "decade") shardBy = v;
      else {
        console.error(`Invalid --shard-by "${v}" (expected auto|year|decade)`);
        process.exit(1);
      }
    } else if (a === "--max-slice-acts") {
      const v = parseInt(argv[++i] ?? "", 10);
      if (!Number.isFinite(v) || v < 0) {
        console.error("--max-slice-acts must be a non-negative integer");
        process.exit(1);
      }
      maxSliceActs = v;
    } else if (a === "--split-graph") {
      splitGraphCar = true;
    } else if (a === "--inline-graph") {
      splitGraphCar = false;
    } else if (a === "--include-raw-xml") {
      includeRawXml = true;
    } else if (a === "--resume") {
      resume = true;
    } else if (a === "--verify") {
      verify = true;
    } else {
      console.error(`Unknown option: ${a}`);
      process.exit(1);
    }
  }

  const types =
    typesArg.trim().toLowerCase() === "all"
      ? discoverFetchedTypes(inDir)
      : typesArg
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);

  return {
    inDir,
    outDir,
    types,
    federated,
    ...(corpusId ? { corpusId } : {}),
    ...(Number.isFinite(minYear) ? { minYear } : {}),
    ...(Number.isFinite(maxYear) ? { maxYear } : {}),
    ...(years && years.length > 0 ? { years } : {}),
    shardBy,
    maxSliceActs,
    splitGraphCar: splitGraphCar !== undefined ? splitGraphCar : federated,
    includeRawXml,
    resume,
    verify,
  };
}

const opts = parseArgs(process.argv.slice(2));
console.log(
  `[emit-uk] mode=${opts.federated ? "FEDERATED" : "single"} in=${opts.inDir} out=${opts.outDir} types=[${opts.types.join(",")}] shardBy=${opts.shardBy} maxSliceActs=${opts.maxSliceActs} splitGraph=${opts.splitGraphCar}${opts.includeRawXml ? " +rawXml" : ""}${opts.resume ? " +resume" : ""}${opts.verify ? " +verify" : ""}`,
);

if (opts.federated) {
  const res = emitUkFederatedCatalog({
    inDir: opts.inDir,
    outDir: opts.outDir,
    types: opts.types,
    shardBy: opts.shardBy,
    maxSliceActs: opts.maxSliceActs,
    splitGraphCar: opts.splitGraphCar,
    includeRawXml: opts.includeRawXml,
    resume: opts.resume,
    verify: opts.verify,
    onProgress: (msg) => console.log(msg),
  });
  console.log(`\n[emit-uk] Federated Catalog : ${res.catalogPath}`);
  console.log(`[emit-uk] Corpora Emitted   : ${res.catalog.corpora.length}`);
  console.log(`[emit-uk] Total XML Acts    : ${res.catalog.totals.xmlActs.toLocaleString()}`);
  console.log(`[emit-uk] Total Clauses     : ${res.catalog.totals.sections.toLocaleString()}`);
  console.log(`[emit-uk] Total Slice CARs  : ${res.catalog.totals.slices.toLocaleString()}`);
} else {
  const res = emitUkShardedAtlas({
    ...opts,
    onProgress: (msg) => console.log(msg),
  });
  console.log(`\n[emit-uk] Root Index CAR : ${res.indexCarPath}`);
  if (res.graphCarPath) console.log(`[emit-uk] Graph CAR      : ${res.graphCarPath}`);
  console.log(`[emit-uk] Manifest JSON  : ${res.manifestPath}`);
  console.log(`[emit-uk] Root Snap CID  : ${res.manifest.rootSnapshotCid}`);
}
