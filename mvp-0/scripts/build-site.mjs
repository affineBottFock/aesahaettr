#!/usr/bin/env node
/**
 * Build static browser-native `#camSphere` site bundle into `../site/`.
 *
 * Produces:
 *   - `site/aesa-worker.js`       (bundled browser Web Worker: frozen `core/` v0.4 + `numerics/`
 *                                  + `userland/cut-pure.ts` + `session/projection.ts` + IndexedDB
 *                                  IPLD Witness DAG & CAR v1 codec, zero `node:*` imports)
 *   - `site/viewer/{app,backend,lorentz,render2d,render3d,state,ui,wasm-client}.js` + `styles.css`
 *   - `site/genesis.car`          (curated, Ed25519-signed IPLD CAR v1 initial sky)
 *   - `site/aesa-verifier.wasm`   (synced from `bend/wasm/aesa-verifier.wasm` + `.sha256`)
 *
 * Run via: `npm run build:site`
 */

import { mkdirSync, copyFileSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";

import { createTimelineBall, intersectTimelines, ROOT_TIMELINE } from "../core/time/index.ts";
import { WitnessDagStore, exportCarV1 } from "../storage/index.ts";
import { mintAndLandPlace } from "../view/scene.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const mvpRoot = resolve(__dirname, "..");
const repoRoot = resolve(mvpRoot, "..");
// Allow an isolated build without replacing a previously published genesis CAR.
const siteDir = process.env.AESA_SITE_OUT ? resolve(process.env.AESA_SITE_OUT) : join(repoRoot, "site");
const siteViewerDir = join(siteDir, "viewer");

mkdirSync(siteDir, { recursive: true });
mkdirSync(siteViewerDir, { recursive: true });

// 1. Bundle `view/browser-worker.ts` -> `site/aesa-worker.js` using local rolldown (zero node:* imports!)
const rolldownBin = join(mvpRoot, "node_modules", ".bin", "rolldown");
const workerOut = join(siteDir, "aesa-worker.js");
execFileSync(
  rolldownBin,
  [
    join(mvpRoot, "view", "browser-worker.ts"),
    "--format",
    "esm",
    "--platform",
    "browser",
    "--minify",
    "--file",
    workerOut,
  ],
  { cwd: mvpRoot, stdio: "inherit" },
);

// Guardrail: verify zero `node:` imports leaked into the browser worker bundle
const workerCode = readFileSync(workerOut, "utf8");
if (/from\s*["']node:|require\(\s*["']node:/.test(workerCode)) {
  throw new Error("FATAL: node:* import leaked into site/aesa-worker.js!");
}
console.log(
  `[build:site] bundled site/aesa-worker.js (${(workerCode.length / 1024).toFixed(1)} KiB, 0 node:* imports)`,
);

// 1b. Bundle `view/swarm-client.ts` -> `site/aesa-swarm.js` (zero-server WebRTC + Nostr P2P swarm)
const swarmOut = join(siteDir, "aesa-swarm.js");
execFileSync(
  rolldownBin,
  [
    join(mvpRoot, "view", "swarm-client.ts"),
    "--format",
    "esm",
    "--platform",
    "browser",
    "--minify",
    "--file",
    swarmOut,
  ],
  { cwd: mvpRoot, stdio: "inherit" },
);
const swarmCode = readFileSync(swarmOut, "utf8");
if (/from\s*["']node:|require\(\s*["']node:/.test(swarmCode)) {
  throw new Error("FATAL: node:* import leaked into site/aesa-swarm.js!");
}
console.log(
  `[build:site] bundled site/aesa-swarm.js (${(swarmCode.length / 1024).toFixed(1)} KiB, 0 node:* imports)`,
);

// 2. Copy shared browser ES modules & CSS from `view/` into `site/viewer/`
const viewerAssets = [
  "styles.css",
  "backend.js",
  "lorentz.js",
  "state.js",
  "render2d.js",
  "render3d.js",
  "sky-camera.js",
  "wasm-client.js",
  "pointer-utils.js",
  "swarm-ui.js",
  "structured-reader.js",
  "civic-document.js",
  "civic-search.js",
  "civic-ui.js",
  "ui.js",
  "app.js",
];
for (const file of viewerAssets) {
  copyFileSync(join(mvpRoot, "view", file), join(siteViewerDir, file));
}
console.log(`[build:site] synced ${viewerAssets.length} viewer assets -> site/viewer/`);

// 3. Sync prebuilt zero-import WASM verifier if available
const wasmSrc = join(mvpRoot, "bend", "wasm", "aesa-verifier.wasm");
if (existsSync(wasmSrc)) {
  copyFileSync(wasmSrc, join(siteDir, "aesa-verifier.wasm"));
}

// 4. Generate curated Genesis Sky (`site/genesis.car`) — real core/record v4 molecules across
//    Root M, P2 Basilica, P3 Rabbit, P3 Airplane, P2 -> P2 nested depth-2, and Prüfer lenses!
function hexToBytes(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

const tmpStoreDir = join(tmpdir(), `aesa-genesis-build-${process.pid}-${Date.now()}`);
if (process.argv.includes('--keep-genesis') && existsSync(join(siteDir, 'genesis.car'))) {
  console.log('[build:site] preserved existing genesis.car');
} else try {
  const store = new WitnessDagStore({ storeDir: tmpStoreDir });
  store.switchWorkspace("sky");

  const alice = createTimelineBall(3n, 1n); // U(1, 3)
  const bob = createTimelineBall(5n, 2n); // U(2, 5)
  const meeting = intersectTimelines(alice, bob); // U(7, 15) = U(1,3) ∩ U(2,5)

  const showcase = [
    // Root M landmarks & genesis molecules
    mintAndLandPlace({ presetId: "root", timeline: ROOT_TIMELINE, mode: "text", text: "Æsahættr", pStart: 1009n, searchCellBits: 7 }),
    mintAndLandPlace({ presetId: "root", timeline: ROOT_TIMELINE, mode: "text", text: "Subtle Knife", pStart: 1201n, searchCellBits: 7 }),
    mintAndLandPlace({ presetId: "root", timeline: ROOT_TIMELINE, mode: "text", text: "π", pStart: 1511n, searchCellBits: 7 }),
    mintAndLandPlace({ presetId: "root", timeline: ROOT_TIMELINE, mode: "text", text: "core v0.4", pStart: 1801n, searchCellBits: 7 }),
    mintAndLandPlace({ presetId: "root", timeline: ROOT_TIMELINE, mode: "center", centerPeriod: 2, centerIndex: 0, pStart: 1901n }),
    mintAndLandPlace({ presetId: "root", timeline: ROOT_TIMELINE, mode: "center", centerPeriod: 3, centerIndex: 0, pStart: 1973n }),
    mintAndLandPlace({ presetId: "root", timeline: ROOT_TIMELINE, mode: "center", centerPeriod: 3, centerIndex: 1, pStart: 2011n }),
    // Alice timeline U(1, 3) across P2 Basilica & P3 Rabbit
    mintAndLandPlace({ presetId: "p2", timeline: alice, mode: "text", text: "Basilica", pStart: 2113n, searchCellBits: 6 }),
    mintAndLandPlace({ presetId: "p2", timeline: alice, mode: "text", text: "Lorentz H³", pStart: 2311n, searchCellBits: 6 }),
    mintAndLandPlace({ presetId: "p3-rabbit", timeline: alice, mode: "text", text: "Douady Rabbit", pStart: 2617n, searchCellBits: 6 }),
    // Synchronous CRT Meeting in U(7, 15): visible under BOTH Alice ⟨3,1| and Bob ⟨5,2| polarizers!
    mintAndLandPlace({ presetId: "p3-airplane", timeline: meeting, mode: "text", text: "CRT Meeting", pStart: 2917n, searchCellBits: 6 }),
    // Bob timeline U(2, 5)
    mintAndLandPlace({ presetId: "p2", timeline: bob, mode: "text", text: "Prüfer Ẑ_odd", pStart: 3517n, searchCellBits: 6 }),
    // Depth-2 nested portal inside P2 -> P2 (demonstrates multi-level hyperbolic descent!)
    mintAndLandPlace({ presetId: "p2-p2", timeline: alice, mode: "text", text: "Ω", pStart: 4219n, searchCellBits: 6 }),
  ];

  const mintCIDs = [];
  for (const pkt of showcase) {
    const stored = store.putMint(hexToBytes(pkt.wireHex), {
      label: pkt.label,
      containerLabel: pkt.containerLabel,
      presetId: pkt.presetId,
      timelineModulus: pkt.timelineModulus,
      timelineResidue: pkt.timelineResidue,
      baseLabels: pkt.baseSpecs.map((b) => b.label),
    });
    mintCIDs.push(stored.cid);
  }
  const snap = store.appendSnapshot({
    trigger: "genesis",
    mintCIDs,
    note: "Æsahættr Genesis Sky (core v0.4 · Layer-1 IPLD CAR v1)",
  });

  const car = exportCarV1(store, { roots: [snap.cid], includeMedia: false });
  const carPath = join(siteDir, "genesis.car");
  writeFileSync(carPath, car.carBytes);
  console.log(
    `[build:site] generated site/genesis.car (${car.carBytes.byteLength} bytes, ${showcase.length} molecules, head=${snap.cid.slice(0, 18)}…)`,
  );
} finally {
  rmSync(tmpStoreDir, { recursive: true, force: true });
}

await import('./build-chronoscope.mjs');
await import('./build-theatre.mjs');
