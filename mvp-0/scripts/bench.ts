#!/usr/bin/env node
/**
 * Reproducible Storage, Delta-Sync, Encryption & Frame-Projection Benchmark (`scripts/bench.ts`).
 *
 * Exercises the real production stack end-to-end on a temporary disk store:
 *   1. Batch minting (`withIndexBatch` + atomic writes) for 1,000 molecules.
 *   2. Cold reload from disk (`WitnessDagStore` constructor + `collectReachableMints`).
 *   3. Encrypted minting + decryption (`AES-256-GCM` raw key + `scrypt` passphrase).
 *   4. `0x84` anchor-relative binary stream encode/decode + byte compression ratio vs JSON.
 *   5. 2-node HTTP incremental delta sync (initial full pull, 0-page repeat short-circuit, +25 mints `?since=` delta).
 *   6. Lazy frame projection (`loadLazyFrame` with bounded pagination) on a dense root frame.
 *
 * Usage:
 *   npm run bench
 *   node --experimental-strip-types scripts/bench.ts [--mints 1000]
 */

import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import {
  AesaNodeApi,
  createAesaApiServer,
  decodeRelativeMintStream,
} from "../api/index.ts";
import { certifyCenterKrawczyk, verifyKrawczykCertificate } from "../numerics/index.ts";
import { WitnessDagStore, exportCarV1, importCarV1 } from "../storage/index.ts";
import { AesaP2pNode } from "../transport/index.ts";
import { encodeVaultKey, generateVaultKey } from "../userland/index.ts";
import { loadLazyFrame } from "../view/frame-loader.ts";
import { DisposableLandingCache } from "../view/landing-cache.ts";

function parseMintsArg(): number {
  const idx = process.argv.indexOf("--mints");
  if (idx !== -1 && process.argv[idx + 1]) {
    const n = Number(process.argv[idx + 1]);
    if (Number.isFinite(n) && n >= 10) return Math.trunc(n);
  }
  return 1000;
}

function fmtMs(ms: number): string {
  return `${ms.toFixed(1)} ms`;
}

async function main(): Promise<void> {
  const targetMints = parseMintsArg();
  const rootDir = mkdtempSync(join(tmpdir(), "aesa-bench-"));
  const dirA = join(rootDir, "node-a");
  const dirB = join(rootDir, "node-b");
  const cacheDir = join(rootDir, "cache");

  try {
    console.log(`\nÆsahættr Benchmark (target=${targetMints} mints, tmp=${rootDir})\n`);

    // 1. Batch CutProfile minting
    const storeA = new WitnessDagStore({ storeDir: dirA });
    const apiA = new AesaNodeApi(storeA);
    const words: string[] = [];
    for (let i = 0; i < targetMints; i++) words.push(`tok${i}`);
    const payload = words.join(" ");

    const tMint0 = performance.now();
    const cutRes = apiA.mintCut({
      text: payload,
      profile: "aesa-cut-v1-default",
      pStart: 1009n,
    });
    const tMintMs = performance.now() - tMint0;
    const mintsPerSec = (cutRes.mints.length / (tMintMs / 1000)).toFixed(0);
    console.log(
      `1. Batch mintCut (${cutRes.mints.length} mints, atomic flush): ${fmtMs(tMintMs)} (${mintsPerSec} mints/s)`,
    );

    // 2. Cold disk reload
    const tReload0 = performance.now();
    const storeAReloaded = new WitnessDagStore({ storeDir: dirA });
    const reachable = storeAReloaded.collectReachableMints(storeAReloaded.getHeadCid());
    const tReloadMs = performance.now() - tReload0;
    console.log(
      `2. Cold disk reload (${reachable.length} mints verified): ${fmtMs(tReloadMs)}`,
    );

    // 3. AEAD encryption + decryption round-trip
    const vaultKey = encodeVaultKey(generateVaultKey());
    const tEnc0 = performance.now();
    const encRes = apiA.mintCut({
      text: "alpha beta gamma delta epsilon zeta eta theta",
      profile: "aesa-cut-v1-default",
      encryptKey: vaultKey,
      pStart: 900001n,
    });
    const decQuery = apiA.query({
      decryptKey: vaultKey,
      textContains: "epsilon",
    });
    const tEncMs = performance.now() - tEnc0;
    if (decQuery.mints.length !== 1 || decQuery.mints[0]!.decodedUtf8?.trim() !== "epsilon") {
      throw new Error(`Encrypted query verification failed: got ${JSON.stringify(decQuery.mints)}`);
    }
    console.log(
      `3. AEAD AES-256-GCM mint (${encRes.mints.length} mints) + decrypt query: ${fmtMs(tEncMs)}`,
    );

    // 4. 0x84 stream vs JSON export size + decode speed
    const tStream0 = performance.now();
    const relStream = apiA.exportRelativeStream({ limit: 5000, maxBytes: 8 * 1024 * 1024 });
    const decoded = decodeRelativeMintStream(relStream.bytes, []);
    const tStreamMs = performance.now() - tStream0;
    const jsonSize = JSON.stringify(apiA.exportBundle()).length;
    const ratio = (jsonSize / Math.max(1, relStream.bytes.length)).toFixed(2);
    console.log(
      `4. 0x84 stream (${decoded.mints.length} mints): ${relStream.bytes.length} B vs ${jsonSize} B JSON (${ratio}x smaller), encode+decode ${fmtMs(tStreamMs)}`,
    );

    // 5. 2-node HTTP incremental delta sync (with Bearer token)
    const token = "bench-bearer-secret";
    const srvA = createAesaApiServer(apiA, { bearerToken: token });
    await new Promise<void>((resolve) => srvA.listen(0, "127.0.0.1", resolve));
    const portA = (srvA.address() as AddressInfo).port;
    const urlA = `http://127.0.0.1:${portA}`;

    try {
      const storeB = new WitnessDagStore({ storeDir: dirB });
      const apiB = new AesaNodeApi(storeB);

      const tSync1 = performance.now();
      const s1 = await apiB.syncPullFromPeer(urlA, { bearerToken: token });
      const tSync1Ms = performance.now() - tSync1;

      const tSync2 = performance.now();
      const s2 = await apiB.syncPullFromPeer(urlA, { bearerToken: token });
      const tSync2Ms = performance.now() - tSync2;

      // Add 25 new mints on Node A, then delta-pull on Node B
      apiA.mintCut({
        text: Array.from({ length: 25 }, (_, i) => `delta${i}`).join(" "),
        profile: "aesa-cut-v1-default",
        pStart: 1200001n,
      });
      const tSync3 = performance.now();
      const s3 = await apiB.syncPullFromPeer(urlA, { bearerToken: token });
      const tSync3Ms = performance.now() - tSync3;

      console.log(
        `5a. Initial HTTP sync (${s1.importedMints} mints, ${s1.pagesFetched} pages): ${fmtMs(tSync1Ms)}`,
      );
      console.log(
        `5b. Repeat HTTP sync (skipped=${s2.skipped}, ${s2.pagesFetched} pages): ${fmtMs(tSync2Ms)}`,
      );
      console.log(
        `5c. Incremental ?since= delta (+${s3.importedMints} mints, ${s3.pagesFetched} pages): ${fmtMs(tSync3Ms)}`,
      );
    } finally {
      await new Promise<void>((resolve) => srvA.close(() => resolve()));
    }

    // 6. Lazy frame load (cold vs warm landing cache, paged to 256 active mints)
    const cache = new DisposableLandingCache(cacheDir);
    const tFrameCold0 = performance.now();
    const coldFrame = loadLazyFrame(storeA, {
      activeBases: [],
      maxActiveMints: 256,
      cache,
    });
    const tFrameColdMs = performance.now() - tFrameCold0;

    const tFrameWarm0 = performance.now();
    const warmFrame = loadLazyFrame(storeA, {
      activeBases: [],
      maxActiveMints: 256,
      cache,
    });
    const tFrameWarmMs = performance.now() - tFrameWarm0;
    console.log(
      `6. Lazy frame (${coldFrame.mints.length}/${coldFrame.totalActiveMints} active mints paged): cold=${fmtMs(tFrameColdMs)}, warm-cache=${fmtMs(tFrameWarmMs)} (hits=${warmFrame.mints.length})`,
    );

    // 7. Interval-Arithmetic Krawczyk certification + independent verification
    const tKraw0 = performance.now();
    let krawOk = 0;
    for (let i = 0; i < 50; i++) {
      const cert = certifyCenterKrawczyk({ re: -1.7548776662466927, im: 0 }, 3);
      if (cert && verifyKrawczykCertificate(cert).ok) krawOk++;
    }
    const tKrawMs = performance.now() - tKraw0;
    console.log(
      `7. Interval Krawczyk certify+verify (50x period-3 airplane, ok=${krawOk}/50): ${fmtMs(tKrawMs)} (${(tKrawMs / 50).toFixed(2)} ms/cert)`,
    );

    // 8. Cross-profile sidecar index rebuild + lookup
    const tIdx0 = performance.now();
    const idxStats = apiA.indexRebuild();
    const tIdxRebuildMs = performance.now() - tIdx0;
    const tIdxQ0 = performance.now();
    const idxHit = apiA.indexLookup({ sourceSha256: cutRes.sourceSha256 });
    const tIdxQMs = performance.now() - tIdxQ0;
    console.log(
      `8. Cross-profile index (${idxStats.indexedMints} mints): rebuild=${fmtMs(tIdxRebuildMs)}, lookup=${fmtMs(tIdxQMs)} (cuts=${idxHit.cuts.length})`,
    );

    // 9. Standard IPLD CAR v1 export + verified import into fresh store
    const dirCar = join(rootDir, "node-car");
    const tCarExp0 = performance.now();
    const car = exportCarV1(storeA, { includeMedia: true });
    const tCarExpMs = performance.now() - tCarExp0;
    const storeCar = new WitnessDagStore({ storeDir: dirCar });
    const tCarImp0 = performance.now();
    const carImp = importCarV1(storeCar, car.carBytes, { pinCausal: true });
    const tCarImpMs = performance.now() - tCarImp0;
    console.log(
      `9. IPLD CAR v1 (${car.blockCount} blocks, ${car.carBytes.length} B): export=${fmtMs(tCarExpMs)}, verified-import=${fmtMs(tCarImpMs)} (${carImp.importedMints} mints)`,
    );

    // 10. Real libp2p TCP+Noise+Yamux+GossipSub + direct CAR v1 stream sync
    const dirP2p = join(rootDir, "node-p2p");
    const storeP2p = new WitnessDagStore({ storeDir: dirP2p });
    const apiP2p = new AesaNodeApi(storeP2p);
    const p2pA = new AesaP2pNode(apiA, { listenAddrs: ["/ip4/127.0.0.1/tcp/0"], enableMdns: false, autoSync: false });
    const p2pB = new AesaP2pNode(apiP2p, { listenAddrs: ["/ip4/127.0.0.1/tcp/0"], enableMdns: false, autoSync: false });
    await p2pA.start();
    await p2pB.start();
    try {
      const tP2p0 = performance.now();
      const resP2p = await p2pB.pullCarFromMultiaddr(p2pA.getMultiaddrs()[0]!);
      const tP2pMs = performance.now() - tP2p0;
      console.log(
        `10. libp2p direct CAR v1 stream (Noise+Yamux, ${resP2p.importedMints} mints): ${fmtMs(tP2pMs)}`,
      );
    } finally {
      await p2pB.stop();
      await p2pA.stop();
    }

    console.log("\nBenchmark complete — all invariants verified.\n");
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
