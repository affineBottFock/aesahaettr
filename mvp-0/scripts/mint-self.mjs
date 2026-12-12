#!/usr/bin/env node
/**
 * Self-Hosting Quine Builder (`scripts/mint-self.mjs`).
 *
 * Mints the entire frozen pure-integer Layer-0 kernel (`core/` TypeScript modules) plus
 * `aesa-verifier.wasm.sha256` under ONE single root minibrot (`aesahaettr`) into a
 * self-verifying IPLD CAR v1 archive (`site/aesa-core.car`), then immediately round-trip
 * verifies by importing `site/aesa-core.car` into a brand-new empty WitnessDagStore,
 * recomposing every source file from raw v4 wire bytes in ascending prime `p` order, and
 * asserting SHA-256 equality for every single file!
 *
 * Usage:
 *   npm run mint:self
 *   node --experimental-strip-types scripts/mint-self.mjs --extract /tmp/extracted-core
 */

import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

import { ROOT_TIMELINE } from "../core/time/index.ts";
import { WitnessDagStore, exportCarV1, importCarV1 } from "../storage/index.ts";
import { mintSourceTreeQuine, recomposeQuineFromWires } from "../userland/self-quine.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const mvpRoot = resolve(__dirname, "..");
const repoRoot = resolve(mvpRoot, "..");
const siteDir = join(repoRoot, "site");
const coreDir = join(mvpRoot, "core");

function sha256Hex(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function hexToBytes(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function collectCoreFiles(dir, baseDir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...collectCoreFiles(full, baseDir));
    } else if (name.endsWith(".ts")) {
      const relPath = `core/${relative(baseDir, full).replace(/\\/g, "/")}`;
      const raw = readFileSync(full);
      out.push({
        relPath,
        content: raw.toString("utf8"),
        sha256Hex: sha256Hex(raw),
        byteLength: raw.byteLength,
      });
    }
  }
  return out;
}

const args = process.argv.slice(2);
const extractIdx = args.indexOf("--extract");
const extractDir = extractIdx >= 0 ? args[extractIdx + 1] : null;
const rootLabel = "aesahaettr";

const files = collectCoreFiles(coreDir, coreDir);
const wasmShaPath = join(siteDir, "aesa-verifier.wasm.sha256");
if (existsSync(wasmShaPath)) {
  const raw = readFileSync(wasmShaPath);
  files.push({
    relPath: "site/aesa-verifier.wasm.sha256",
    content: raw.toString("utf8"),
    sha256Hex: sha256Hex(raw),
    byteLength: raw.byteLength,
  });
}

const t0 = performance.now();
const quine = mintSourceTreeQuine({
  files,
  rootLabel,
  timeline: ROOT_TIMELINE,
  pStart: 1009n,
  searchCellBits: 6,
});
const mintMs = (performance.now() - t0).toFixed(0);

mkdirSync(siteDir, { recursive: true });
const tmpBuildDir = join(tmpdir(), `aesa-quine-build-${process.pid}-${Date.now()}`);
const tmpVerifyDir = join(tmpdir(), `aesa-quine-verify-${process.pid}-${Date.now()}`);

try {
  // 1. Persist all molecules into an IPLD Witness DAG and export CAR v1
  const store = new WitnessDagStore({ storeDir: tmpBuildDir });
  store.switchWorkspace("commons");
  const mintCIDs = [];
  for (const pkt of quine.allMints) {
    const stored = store.putMint(pkt.wire, {
      label: pkt.label,
      containerLabel: pkt.containerLabel,
      timelineModulus: pkt.timelineModulus,
      timelineResidue: pkt.timelineResidue,
      baseLabels: [...pkt.baseLabels],
    });
    mintCIDs.push(stored.cid);
  }
  const snap = store.appendSnapshot({
    trigger: "checkpoint",
    mintCIDs,
    note: `Æsahættr Self-Hosting Core Quine (${files.length} files, ${quine.allMints.length} molecules under [${rootLabel}])`,
  });

  const car = exportCarV1(store, { roots: [snap.cid], includeMedia: false });
  const outPath = join(siteDir, "aesa-core.car");
  writeFileSync(outPath, car.carBytes);

  // 2. Round-trip verification: import CAR into a brand-new empty store (ZERO out-of-band metadata!)
  //    and recompose every file strictly from raw v4 wire bytes!
  const freshStore = new WitnessDagStore({ storeDir: tmpVerifyDir });
  freshStore.switchWorkspace("commons");
  const imported = importCarV1(freshStore, car.carBytes, { workspace: "commons", pinCausal: true });

  const wireRecords = freshStore.collectReachableMints().map((rec) => ({
    wire: rec.wireBytes,
  }));
  const recomposed = recomposeQuineFromWires({ records: wireRecords, rootLabel });

  if (recomposed.size !== files.length) {
    throw new Error(
      `Quine file count mismatch: recomposed ${recomposed.size} vs expected ${files.length}`,
    );
  }

  for (const orig of files) {
    const rec = recomposed.get(orig.relPath);
    if (!rec) {
      throw new Error(`Missing recomposed file: ${orig.relPath}`);
    }
    const actualSha = sha256Hex(Buffer.from(rec.content, "utf8"));
    if (actualSha !== orig.sha256Hex) {
      throw new Error(
        `SHA-256 mismatch for ${orig.relPath}: expected ${orig.sha256Hex}, got ${actualSha}`,
      );
    }
    if (extractDir) {
      const dest = join(resolve(extractDir), orig.relPath);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, rec.content, "utf8");
    }
  }

  const totalSourceBytes = files.reduce((acc, f) => acc + f.byteLength, 0);
  console.log(
    `[mint:self] ✓ Minted & SHA-256 round-trip verified ${files.length} files (${(totalSourceBytes / 1024).toFixed(1)} KiB source)`,
  );
  console.log(
    `[mint:self] ✓ Root base [${rootLabel}] -> ${quine.allMints.length} v4 molecules (${quine.manifestMints.length} manifest + ${quine.allMints.length - quine.manifestMints.length} code chunks) in ${mintMs} ms`,
  );
  console.log(
    `[mint:self] ✓ Exported site/aesa-core.car (${(car.carBytes.byteLength / 1024).toFixed(1)} KiB, head=${snap.cid.slice(0, 18)}…, +${imported.importedMints} verified on re-import)`,
  );
  if (extractDir) {
    console.log(`[mint:self] ✓ Extracted byte-identical source tree -> ${resolve(extractDir)}`);
  }
} finally {
  rmSync(tmpBuildDir, { recursive: true, force: true });
  rmSync(tmpVerifyDir, { recursive: true, force: true });
}
