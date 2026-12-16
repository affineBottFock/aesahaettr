#!/usr/bin/env node
/**
 * UK Legislation (`legislation.gov.uk`) Resumable Corpus Fetcher CLI (`scripts/fetch-uk.mjs`).
 *
 * Strictly obeys legislation.gov.uk Fair Use Policy (User-Agent + polite rate limiter).
 * Safe to Ctrl-C and resume at any time — skips already-verified files whose `updated` timestamp
 * hasn't changed, and archives prior snapshots automatically if any document mutates.
 *
 * Examples:
 *   # Quick pilot (2024-2026 UK Public General Acts, ~90 Acts, ~1 minute)
 *   npm run fetch:uk -- --types ukpga --from 2024 --to 2026
 *
 *   # ALL UK Public General Acts (1801-2026, ~3,267 XML Acts, ~300 MB gzipped on disk)
 *   npm run fetch:uk -- --types ukpga
 *
 *   # ALL UK Primary legislation (Westminster + Scotland + Wales + NI + historical)
 *   npm run fetch:uk -- --preset primary
 *
 *   # Primary + Statutory Instruments (modern era, 1990-2026)
 *   npm run fetch:uk -- --preset primary+si --from 1990
 *
 *   # Everything UK (primary + secondary + local/private — overnight run)
 *   npm run fetch:uk -- --preset all-uk --rps 4 --concurrency 4
 */

import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { TYPE_PRESETS, runUkCorpusFetch } from "../civic/uk-fetcher.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, "..", "..");

function printHelp() {
  console.log(`
UK Legislation Resumable Corpus Fetcher (legislation.gov.uk · Open Government Licence v3.0)

Usage:
  node --experimental-strip-types scripts/fetch-uk.mjs [options]

Options:
  --preset <name>       Type preset: ${Object.keys(TYPE_PRESETS).join(" | ")} (default: ukpga)
  --types <a,b,c>       Comma-separated legislation types (overrides --preset), e.g. ukpga,uksi,asp
  --from <year>         Minimum year (inclusive), e.g. 1990
  --to <year>           Maximum year (inclusive), e.g. 2026
  --years <y1,y2,...>   Explicit comma-separated years (overrides --from/--to)
  --limit <n>           Stop after N documents (useful for quick smoke tests)
  --out <dir>           Output directory (default: <repo>/data/uk)
  --rps <num>           Max requests/sec (default: 4.0; fair-use cap is 10.0 req/s)
  --concurrency <n>     Parallel HTTP workers 1..8 (default: 3)
  --with-enacted        Also fetch /enacted/data.xml alongside revised /data.xml
  --uncompressed        Store raw .xml instead of .xml.gz (uses ~5x more disk)
  --catalog-only        Only crawl Atom feeds & build catalog.jsonl (no XML downloads)
  --force               Re-download even if cached & feedUpdated unchanged
  -h, --help            Show this help
`);
}

function parseArgs(argv) {
  let preset = "ukpga";
  let typesOverride = null;
  let minYear;
  let maxYear;
  let years;
  let limit = 0;
  let outDir = resolve(repoRoot, "data", "uk");
  let rps = 4.0;
  let concurrency = 3;
  let withEnacted = false;
  let gzip = true;
  let catalogOnly = false;
  let force = false;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") {
      printHelp();
      process.exit(0);
    } else if (a === "--preset") {
      preset = argv[++i] ?? preset;
    } else if (a === "--types") {
      typesOverride = (argv[++i] ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (a === "--from") {
      minYear = parseInt(argv[++i] ?? "", 10);
    } else if (a === "--to") {
      maxYear = parseInt(argv[++i] ?? "", 10);
    } else if (a === "--years") {
      years = (argv[++i] ?? "")
        .split(",")
        .map((s) => parseInt(s.trim(), 10))
        .filter((n) => Number.isFinite(n));
    } else if (a === "--limit") {
      limit = parseInt(argv[++i] ?? "0", 10);
    } else if (a === "--out") {
      outDir = resolve(argv[++i] ?? outDir);
    } else if (a === "--rps") {
      rps = parseFloat(argv[++i] ?? "4.0");
    } else if (a === "--concurrency") {
      concurrency = parseInt(argv[++i] ?? "3", 10);
    } else if (a === "--with-enacted") {
      withEnacted = true;
    } else if (a === "--uncompressed") {
      gzip = false;
    } else if (a === "--catalog-only") {
      catalogOnly = true;
    } else if (a === "--force") {
      force = true;
    } else {
      console.error(`Unknown option: ${a}`);
      process.exit(1);
    }
  }

  let types;
  if (typesOverride && typesOverride.length > 0) {
    types = typesOverride;
  } else if (preset in TYPE_PRESETS) {
    types = TYPE_PRESETS[preset];
  } else {
    console.error(`Unknown preset "${preset}". Valid: ${Object.keys(TYPE_PRESETS).join(", ")}`);
    process.exit(1);
  }

  return {
    outDir,
    types,
    minYear: Number.isFinite(minYear) ? minYear : undefined,
    maxYear: Number.isFinite(maxYear) ? maxYear : undefined,
    years: years && years.length > 0 ? years : undefined,
    limit: Number.isFinite(limit) && limit > 0 ? limit : 0,
    rps: Number.isFinite(rps) && rps > 0 ? rps : 4.0,
    concurrency: Number.isFinite(concurrency) && concurrency > 0 ? concurrency : 3,
    withEnacted,
    gzip,
    catalogOnly,
    force,
  };
}

const opts = parseArgs(process.argv.slice(2));
console.log(
  `[uk-fetch] types=[${opts.types.join(",")}] out=${opts.outDir} rps=${opts.rps} concurrency=${opts.concurrency} gzip=${opts.gzip}${opts.withEnacted ? " +enacted" : ""}`,
);

const summary = await runUkCorpusFetch({
  ...opts,
  onProgress: (msg) => console.log(msg),
});

const rawMb = (summary.rawXmlBytesTotal / (1024 * 1024)).toFixed(2);
const diskMb = (summary.storedBytesTotal / (1024 * 1024)).toFixed(2);
const sec = (summary.elapsedMs / 1000).toFixed(1);
console.log(
  `\n[uk-fetch] DONE in ${sec}s | catalog=${summary.catalogEntries} ok=${summary.downloadedOk} cached=${summary.skippedCached} pdfOnly=${summary.pdfOnly} notFound=${summary.notFound} errors=${summary.errors} changes=${summary.versionChanges} | rawXml=${rawMb} MB disk=${diskMb} MB`,
);
