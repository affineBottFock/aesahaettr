#!/usr/bin/env node
/**
 * Zero-dependency Archive.org S3-compatible uploader for the Aesahaettr UK Law Atlas.
 *
 * Streams every file in `data/uk/atlas/` to `https://s3.us.archive.org/<itemId>/<relPath>`
 * preserving the exact directory hierarchy (`atlas-catalog.json`, `ukpga/atlas-manifest.json`,
 * `ukpga/slices/*.car`, etc.), using native `node:https` with exact `Content-Length` (never
 * chunked transfer-encoding, which Archive.org's Apache S3 front-end rejects with HTTP 500).
 *
 * Features:
 *   - automatic skip of already-uploaded files (via Archive.org item metadata check),
 *   - bounded parallel uploads (default concurrency 3),
 *   - automatic retry with exponential backoff,
 *   - `x-archive-queue-derive: 0` so Archive.org doesn't waste CPU deriving `.car` files,
 *   - uploads `atlas-catalog.json` strictly LAST so live visitors never see a partial catalog.
 *
 * Get your S3 keys from your logged-in Archive.org account at:
 *   https://archive.org/account/s3.php
 *
 * Usage:
 *   export IA_ACCESS_KEY="..." IA_SECRET_KEY="..."
 *   node scripts/upload-archive-org.mjs \
 *     --dir ../data/uk/atlas \
 *     --item aesa-uk-law-atlas-v1 \
 *     --concurrency 3
 */

import { createReadStream, readdirSync, statSync } from "node:fs";
import { request as httpsRequest } from "node:https";
import { join, relative, resolve } from "node:path";

function walkFiles(rootDir) {
  const results = [];
  function visit(dir) {
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const entry of entries) {
      if (entry.name.startsWith(".") || entry.name.endsWith(".tmp")) continue;
      const abs = join(dir, entry.name);
      if (entry.isDirectory()) visit(abs);
      else if (entry.isFile()) {
        const st = statSync(abs);
        const rel = relative(rootDir, abs).replaceAll("\\", "/");
        results.push({ abs, rel, size: st.size });
      }
    }
  }
  visit(rootDir);
  return results;
}

function parseArgs(argv) {
  let dir = resolve("..", "data", "uk", "atlas");
  let item = "aesa-uk-law-atlas-v1";
  let concurrency = 3;
  let dryRun = false;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dir") dir = resolve(argv[++i] ?? dir);
    else if (a === "--item") item = argv[++i] ?? item;
    else if (a === "--concurrency") concurrency = Math.max(1, Math.min(8, parseInt(argv[++i] ?? "3", 10)));
    else if (a === "--dry-run") dryRun = true;
    else if (a === "-h" || a === "--help") {
      console.log(`
Archive.org S3 Uploader for Aesahaettr UK Law Atlas

Environment variables required:
  IA_ACCESS_KEY   Your Archive.org S3 access key (from https://archive.org/account/s3.php)
  IA_SECRET_KEY   Your Archive.org S3 secret key

Options:
  --dir <path>         Atlas directory to upload (default: ../data/uk/atlas)
  --item <identifier>  Archive.org item identifier (default: aesa-uk-law-atlas-v1)
  --concurrency <n>    Parallel uploads 1..8 (default: 3)
  --dry-run            List files that would be uploaded without sending bytes
`);
      process.exit(0);
    }
  }
  return { dir, item, concurrency, dryRun };
}

async function fetchExistingRemoteFiles(item) {
  try {
    const res = await fetch(`https://archive.org/metadata/${encodeURIComponent(item)}`);
    if (!res.ok) return new Map();
    const json = await res.json();
    const map = new Map();
    if (Array.isArray(json.files)) {
      for (const f of json.files) {
        if (typeof f.name === "string") {
          map.set(f.name, {
            size: typeof f.size === "string" ? parseInt(f.size, 10) : Number(f.size ?? -1),
            md5: typeof f.md5 === "string" ? f.md5 : null,
          });
        }
      }
    }
    return map;
  } catch {
    return new Map();
  }
}

function putFileOnce({ path, fileAbs, headers }) {
  return new Promise((resolvePromise, rejectPromise) => {
    const req = httpsRequest(
      {
        hostname: "s3.us.archive.org",
        port: 443,
        path,
        method: "PUT",
        headers,
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const body = Buffer.concat(chunks).toString("utf8");
          resolvePromise({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body,
          });
        });
      },
    );

    req.on("error", rejectPromise);

    const stream = createReadStream(fileAbs);
    stream.on("error", (err) => {
      req.destroy(err);
      rejectPromise(err);
    });
    stream.pipe(req);
  });
}

async function putFileWithRetry({
  item,
  file,
  accessKey,
  secretKey,
  isFirst,
  totalItemBytes,
  retries = 5,
}) {
  const path = `/${encodeURIComponent(item)}/${file.rel
    .split("/")
    .map(encodeURIComponent)
    .join("/")}`;

  // All IAS3 headers MUST be strictly 7-bit ASCII (non-ASCII causes Apache 500!)
  const headers = {
    Authorization: `LOW ${accessKey}:${secretKey}`,
    "Content-Length": String(file.size),
    "Content-Type": file.rel.endsWith(".json")
      ? "application/json; charset=utf-8"
      : file.rel.endsWith(".torrent")
        ? "application/x-bittorrent"
        : file.rel.endsWith(".car")
          ? "application/octet-stream"
          : "text/plain; charset=utf-8",
    "x-archive-auto-make-bucket": "1",
    "x-archive-queue-derive": "0",
    "x-archive-ignore-preexisting-bucket": "1",
    "x-archive-size-hint": String(isFirst ? totalItemBytes : file.size),
  };

  if (isFirst) {
    headers["x-archive-meta-mediatype"] = "data";
    headers["x-archive-meta-title"] = "Aesahaettr UK Legislation Sharded Civic Atlas v1 (CAR v1)";
    headers["x-archive-meta-creator"] = "Aesahaettr (source: The National Archives / legislation.gov.uk)";
    headers["x-archive-meta-description"] =
      "Federated, cryptographically verified IPFS CAR v1 + Layer-0 Mandelbrot Mint archive of all 18 UK legislation corpora (116,318 acts, 840,311 sections, 2.78M citation edges). Contains Crown copyright material licensed under the Open Government Licence v3.0.";
    headers["x-archive-meta-licenseurl"] =
      "https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/";
    headers["x-archive-meta-subject"] = "uk legislation;law;civic data;ipld;car;mandelbrot;aesahaettr";
  }

  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await putFileOnce({ path, fileAbs: file.abs, headers });
      if (res.status >= 200 && res.status < 300) return;
      const snippet = res.body.replace(/\s+/g, " ").trim().slice(0, 300);
      if (res.status >= 400 && res.status < 500 && res.status !== 429 && res.status !== 408) {
        throw new Error(`HTTP ${res.status} for ${file.rel}: ${snippet}`);
      }
      throw new Error(`Retryable HTTP ${res.status} for ${file.rel}: ${snippet}`);
    } catch (err) {
      if (attempt === retries) throw err;
      const delayMs = Math.min(30_000, 1500 * Math.pow(2, attempt - 1));
      console.warn(
        `[upload] retry ${attempt}/${retries} for ${file.rel} in ${(delayMs / 1000).toFixed(1)}s (${err instanceof Error ? err.message : String(err)})`,
      );
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const accessKey = process.env.IA_ACCESS_KEY?.trim() ?? "";
  const secretKey = process.env.IA_SECRET_KEY?.trim() ?? "";

  if (!opts.dryRun && (!accessKey || !secretKey)) {
    console.error("Missing IA_ACCESS_KEY / IA_SECRET_KEY environment variables.");
    console.error("Export them first: export IA_ACCESS_KEY=... IA_SECRET_KEY=...");
    console.error("Get your Archive.org S3 keys at: https://archive.org/account/s3.php");
    process.exit(1);
  }

  const allFiles = walkFiles(opts.dir);
  let totalItemBytes = 0;
  for (const f of allFiles) totalItemBytes += f.size;

  // Upload `atlas-catalog.json` LAST so live visitors never see a half-uploaded catalog!
  allFiles.sort((a, b) => {
    if (a.rel === "atlas-catalog.json") return 1;
    if (b.rel === "atlas-catalog.json") return -1;
    return a.rel.localeCompare(b.rel);
  });

  console.log(`[upload] Checking existing files in Archive.org item "${opts.item}"...`);
  const existing = await fetchExistingRemoteFiles(opts.item);

  const todo = [];
  let skippedBytes = 0;
  let todoBytes = 0;
  for (const f of allFiles) {
    const rem = existing.get(f.rel);
    if (rem && rem.size === f.size) {
      skippedBytes += f.size;
      continue;
    }
    todo.push(f);
    todoBytes += f.size;
  }

  console.log(
    `[upload] Found ${allFiles.length} local files | skipping ${allFiles.length - todo.length} already uploaded (${(skippedBytes / (1024 * 1024)).toFixed(1)} MiB) | uploading ${todo.length} files (${(todoBytes / (1024 * 1024 * 1024)).toFixed(2)} GiB)`,
  );

  if (opts.dryRun) {
    for (const f of todo.slice(0, 20)) console.log(`  [dry-run] ${f.rel} (${(f.size / (1024 * 1024)).toFixed(2)} MiB)`);
    if (todo.length > 20) console.log(`  ... and ${todo.length - 20} more files`);
    return;
  }

  if (todo.length === 0) {
    console.log(`[upload] Item https://archive.org/details/${opts.item} is already 100% up to date!`);
    return;
  }

  // Upload first file serially to ensure bucket creation + item metadata are set cleanly
  const first = todo.shift();
  const startedAt = Date.now();
  let uploadedCount = 0;
  let uploadedBytes = 0;

  // Pull out `atlas-catalog.json` if present so it's uploaded strictly LAST after all workers finish
  const catalogIdx = todo.findIndex((f) => f.rel === "atlas-catalog.json");
  const catalogFile = catalogIdx >= 0 ? todo.splice(catalogIdx, 1)[0] : null;
  const totalCount = (first ? 1 : 0) + todo.length + (catalogFile ? 1 : 0);

  if (first) {
    await putFileWithRetry({
      item: opts.item,
      file: first,
      accessKey,
      secretKey,
      isFirst: existing.size === 0,
      totalItemBytes,
    });
    uploadedCount++;
    uploadedBytes += first.size;
    console.log(`[upload] ${uploadedCount}/${totalCount} ${first.rel} (${(first.size / (1024 * 1024)).toFixed(2)} MiB)`);
  }

  let cursor = 0;
  async function worker() {
    while (true) {
      const idx = cursor++;
      if (idx >= todo.length) return;
      const f = todo[idx];
      await putFileWithRetry({
        item: opts.item,
        file: f,
        accessKey,
        secretKey,
        isFirst: false,
        totalItemBytes,
      });
      uploadedCount++;
      uploadedBytes += f.size;
      const elapsedS = Math.max(0.1, (Date.now() - startedAt) / 1000);
      const mbps = uploadedBytes / (1024 * 1024) / elapsedS;
      const pct = ((uploadedBytes / Math.max(1, todoBytes)) * 100).toFixed(1);
      console.log(
        `[upload] ${uploadedCount}/${totalCount} (${pct}%, ${mbps.toFixed(2)} MiB/s) ${f.rel} (${(f.size / (1024 * 1024)).toFixed(2)} MiB)`,
      );
    }
  }

  await Promise.all(Array.from({ length: opts.concurrency }, () => worker()));

  if (catalogFile) {
    await putFileWithRetry({
      item: opts.item,
      file: catalogFile,
      accessKey,
      secretKey,
      isFirst: false,
      totalItemBytes,
    });
    uploadedCount++;
    uploadedBytes += catalogFile.size;
    console.log(`[upload] ${uploadedCount}/${totalCount} (100.0%) ${catalogFile.rel} [FINAL CATALOG COMMIT]`);
  }

  console.log(`\n[upload] DONE! Live catalog URL:`);
  console.log(`  https://archive.org/download/${opts.item}/atlas-catalog.json`);
  console.log(`  https://archive.org/details/${opts.item}`);
}

main().catch((err) => {
  console.error("[upload] FATAL:", err);
  process.exit(1);
});
