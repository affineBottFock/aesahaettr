#!/usr/bin/env node
/**
 * Pure-Node BitTorrent v1 `.torrent` generator with HTTP WebSeed (BEP 19) support.
 *
 * Packages any directory (e.g. `data/uk/atlas`) into a deterministic `.torrent` file
 * that points directly to Archive.org (or any HTTP mirror) via `url-list` so BitTorrent
 * clients can pull pieces simultaneously from Archive.org's CDN and P2P peers!
 *
 * Zero external dependencies — implements strict BEP 3 Bencode + BEP 19 `url-list`.
 *
 * Usage:
 *   node scripts/make-webseed-torrent.mjs \
 *     --dir ../data/uk/atlas \
 *     --out ../data/uk/aesa-uk-law-atlas-v1.torrent \
 *     --name aesa-uk-law-atlas-v1 \
 *     --webseed https://archive.org/download/
 */

import { createHash } from "node:crypto";
import { closeSync, openSync, readdirSync, readSync, statSync, writeFileSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";

// ---------------------------------------------------------------------------
// Strict BEP 3 Bencode Encoder
// ---------------------------------------------------------------------------

function bencode(val) {
  if (typeof val === "number" || typeof val === "bigint") {
    return Buffer.from(`i${val}e`, "ascii");
  }
  if (Buffer.isBuffer(val) || val instanceof Uint8Array) {
    const buf = Buffer.isBuffer(val) ? val : Buffer.from(val);
    return Buffer.concat([Buffer.from(`${buf.length}:`, "ascii"), buf]);
  }
  if (typeof val === "string") {
    const buf = Buffer.from(val, "utf8");
    return Buffer.concat([Buffer.from(`${buf.length}:`, "ascii"), buf]);
  }
  if (Array.isArray(val)) {
    return Buffer.concat([Buffer.from("l", "ascii"), ...val.map(bencode), Buffer.from("e", "ascii")]);
  }
  if (val && typeof val === "object") {
    // BEP 3: dictionary keys MUST be sorted in raw UTF-8 byte order
    const keys = Object.keys(val).sort((a, b) => Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8")));
    const parts = [Buffer.from("d", "ascii")];
    for (const k of keys) {
      if (val[k] === undefined) continue;
      parts.push(bencode(k), bencode(val[k]));
    }
    parts.push(Buffer.from("e", "ascii"));
    return Buffer.concat(parts);
  }
  throw new Error(`Unsupported bencode type: ${typeof val}`);
}

// ---------------------------------------------------------------------------
// Recursive File Walker (deterministic UTF-8 lexicographic order)
// ---------------------------------------------------------------------------

function walkFiles(rootDir) {
  const results = [];
  function visit(dir) {
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      Buffer.compare(Buffer.from(a.name, "utf8"), Buffer.from(b.name, "utf8")),
    );
    for (const entry of entries) {
      if (entry.name.startsWith(".") || entry.name.endsWith(".tmp")) continue;
      const abs = join(dir, entry.name);
      if (entry.isDirectory()) {
        visit(abs);
      } else if (entry.isFile()) {
        const st = statSync(abs);
        const relParts = relative(rootDir, abs).split(/[/\\]+/);
        results.push({ abs, relParts, size: st.size });
      }
    }
  }
  visit(rootDir);
  return results;
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

const DEFAULT_TRACKERS = [
  "udp://tracker.opentrackr.org:1337/announce",
  "udp://open.stealth.si:80/announce",
  "udp://tracker.torrent.eu.org:451/announce",
  "https://tracker.bt4g.com:443/announce",
];

function parseArgs(argv) {
  let dir = "";
  let out = "";
  let name = "";
  let pieceLength = 4 * 1024 * 1024; // 4 MiB default (ideal for ~5-10 GiB multi-file dataset)
  const webseeds = [];
  const trackers = [];
  let comment = "Æsahaettr UK Legislation Sharded Civic Atlas (CAR v1 + Layer-0 Mandelbrot Mints, Open Government Licence v3.0)";

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dir") dir = resolve(argv[++i] ?? "");
    else if (a === "--out") out = resolve(argv[++i] ?? "");
    else if (a === "--name") name = argv[++i] ?? "";
    else if (a === "--piece-mb") pieceLength = Math.max(1, parseInt(argv[++i] ?? "4", 10)) * 1024 * 1024;
    else if (a === "--webseed") webseeds.push(argv[++i] ?? "");
    else if (a === "--tracker") trackers.push(argv[++i] ?? "");
    else if (a === "--comment") comment = argv[++i] ?? comment;
    else if (a === "-h" || a === "--help") {
      console.log(`
Usage:
  node scripts/make-webseed-torrent.mjs --dir <folder> --out <file.torrent> [options]

Options:
  --dir <folder>      Source directory to package
  --out <file>        Output .torrent file path
  --name <name>       Torrent top-level directory name (must match Archive.org item ID for BEP 19 WebSeed!)
  --piece-mb <n>      Piece size in MiB (default: 4)
  --webseed <url>     HTTP WebSeed base URL (repeatable; for Archive.org multi-file use https://archive.org/download/)
  --tracker <url>     Announce tracker URL (repeatable; defaults to public open trackers)
  --comment <text>    Torrent comment string
`);
      process.exit(0);
    }
  }

  if (!dir || !out) {
    console.error("Error: --dir and --out are required.");
    process.exit(1);
  }
  if (!name) name = basename(dir);
  return {
    dir,
    out,
    name,
    pieceLength,
    webseeds: webseeds.filter(Boolean),
    trackers: trackers.length > 0 ? trackers : DEFAULT_TRACKERS,
    comment,
  };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const files = walkFiles(opts.dir);
  if (files.length === 0) {
    console.error(`No files found under ${opts.dir}`);
    process.exit(1);
  }

  let totalBytes = 0;
  for (const f of files) totalBytes += f.size;
  const totalPieces = Math.ceil(totalBytes / opts.pieceLength);
  console.log(
    `[torrent] Packaging ${files.length.toLocaleString()} files (${(totalBytes / (1024 * 1024 * 1024)).toFixed(2)} GiB) into ${totalPieces.toLocaleString()} pieces (${opts.pieceLength / (1024 * 1024)} MiB each)...`,
  );

  // Stream across all files sequentially, hashing exact `pieceLength` chunks
  const pieceHashes = Buffer.alloc(totalPieces * 20);
  const ioBuf = Buffer.allocUnsafe(1024 * 1024); // 1 MiB read buffer
  let pieceIdx = 0;
  let currentPieceBytes = 0;
  let sha1 = createHash("sha1");

  for (const f of files) {
    if (f.size === 0) continue;
    const fd = openSync(f.abs, "r");
    try {
      let pos = 0;
      while (pos < f.size) {
        const toRead = Math.min(ioBuf.length, f.size - pos);
        const n = readSync(fd, ioBuf, 0, toRead, pos);
        if (n <= 0) break;
        pos += n;

        let off = 0;
        while (off < n) {
          const room = opts.pieceLength - currentPieceBytes;
          const take = Math.min(room, n - off);
          sha1.update(ioBuf.subarray(off, off + take));
          currentPieceBytes += take;
          off += take;

          if (currentPieceBytes === opts.pieceLength) {
            sha1.digest().copy(pieceHashes, pieceIdx * 20);
            pieceIdx++;
            currentPieceBytes = 0;
            sha1 = createHash("sha1");
          }
        }
      }
    } finally {
      closeSync(fd);
    }
  }
  if (currentPieceBytes > 0) {
    sha1.digest().copy(pieceHashes, pieceIdx * 20);
    pieceIdx++;
  }

  const info = {
    name: opts.name,
    "piece length": opts.pieceLength,
    pieces: pieceHashes.subarray(0, pieceIdx * 20),
    files: files.map((f) => ({
      length: f.size,
      path: f.relParts,
    })),
  };

  const infoEncoded = bencode(info);
  const infoHash = createHash("sha1").update(infoEncoded).digest("hex");

  const torrent = {
    announce: opts.trackers[0],
    "announce-list": opts.trackers.map((t) => [t]),
    comment: opts.comment,
    "created by": "aesahaettr/make-webseed-torrent.mjs",
    "creation date": Math.floor(Date.now() / 1000),
    info,
    ...(opts.webseeds.length === 1
      ? { "url-list": opts.webseeds[0] }
      : opts.webseeds.length > 1
        ? { "url-list": opts.webseeds }
        : {}),
  };

  const outBytes = bencode(torrent);
  writeFileSync(opts.out, outBytes);

  const magnetParams = [
    `xt=urn:btih:${infoHash}`,
    `dn=${encodeURIComponent(opts.name)}`,
    ...opts.trackers.map((t) => `tr=${encodeURIComponent(t)}`),
    ...opts.webseeds.map((w) => `ws=${encodeURIComponent(w)}`),
  ];
  const magnetUri = `magnet:?${magnetParams.join("&")}`;

  console.log(`[torrent] Written    : ${opts.out} (${(outBytes.length / 1024).toFixed(1)} KiB)`);
  console.log(`[torrent] InfoHash   : ${infoHash}`);
  console.log(`[torrent] Magnet URI :\n${magnetUri}`);
}

main();
