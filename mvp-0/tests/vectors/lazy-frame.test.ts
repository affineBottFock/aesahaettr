import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { modelLeafFromBytes, tunedLeafFromBytes } from "../../core/address/index.ts";
import { createMint, serializeMint } from "../../core/record/index.ts";
import { createTimelineBall, findEraNear } from "../../core/time/index.ts";
import { PERIOD2_ALPHABET, alphabetFromPeriod } from "../../core/tuning/index.ts";
import { WitnessDagStore } from "../../storage/index.ts";
import { loadLazyFrame, loadMintRaysByCid } from "../../view/frame-loader.ts";
import {
  DisposableLandingCache,
  defaultCacheDirForStore,
} from "../../view/landing-cache.ts";

function mintWireAt(
  text: string,
  bases: readonly { readonly B0: string; readonly B1: string }[],
  pStart: bigint,
  timeline = createTimelineBall(1n, 0n),
): { wire: Uint8Array; p: bigint } {
  const bytes = new TextEncoder().encode(text);
  const place =
    bases.length === 0 ? modelLeafFromBytes(bytes) : tunedLeafFromBytes(bytes, bases);
  const era = findEraNear(place, pStart, { cellBits: 5, timeline });
  if (!era) throw new Error(`no era from ${pStart}`);
  const m = createMint({ p: era.cell.p, place });
  return { wire: serializeMint(m), p: era.cell.p };
}

describe("Cut 1 — Lazy frame landing & ProjectionPlan viewer integration", () => {
  it("lands ONLY active frame mints, omits bulk rayPaths, traces selected mint rays on demand, and switches open-chi -> shared-chi-fallback", () => {
    const dir = mkdtempSync(join(tmpdir(), "aesa-lazy-frame-"));
    try {
      const store = new WitnessDagStore({ storeDir: dir });
      const p2 = PERIOD2_ALPHABET;
      const p3 = alphabetFromPeriod(3, 0);

      let cursor = 1009n;
      const rootCids: string[] = [];
      const allCids: string[] = [];

      // 2 root mints
      for (const word of ["rootA", "rootB"]) {
        const { wire, p } = mintWireAt(word, [], cursor);
        const rec = store.putMint(wire, { label: `"${word}"`, baseLabels: [] });
        rootCids.push(rec.cid);
        allCids.push(rec.cid);
        cursor = p + 1n;
      }

      // 3 deep χ nests under Root (χ1, χ1->χ2, χ1->χ2->χ3) — must NOT be ray-landed at Root!
      for (let depth = 1; depth <= 3; depth++) {
        const bases = Array.from({ length: depth }, () => p2);
        const labels = Array.from({ length: depth }, (_, i) => `χ${i + 1}`);
        for (let j = 0; j < 2; j++) {
          const { wire, p } = mintWireAt(`chi-d${depth}-${j}`, bases, cursor);
          const rec = store.putMint(wire, { label: `chi-d${depth}-${j}`, baseLabels: labels });
          allCids.push(rec.cid);
          cursor = p + 1n;
        }
      }

      // 2 mints inside P3 Rabbit
      for (const word of ["rab1", "rab2"]) {
        const { wire, p } = mintWireAt(word, [p3], cursor);
        const rec = store.putMint(wire, { label: word, baseLabels: ["P3 Rabbit"] });
        allCids.push(rec.cid);
        cursor = p + 1n;
      }

      store.appendSnapshot({ trigger: "genesis", mintCIDs: allCids, note: "lazy frame test" });

      // 1. Root frame load: lands ONLY the 2 root mints (NOT the 8 deeper mints!)
      const rootFrame = loadLazyFrame(store, { activeBases: [] });
      expect(rootFrame.totalWorkspaceMints).toBe(10);
      expect(rootFrame.mints.length).toBe(2);
      expect(rootFrame.mints.every((m) => m.baseSpecs.length === 0)).toBe(true);
      // Bulk init omits rayPaths & localRayPaths
      expect(rootFrame.mints.every((m) => m.rayPaths.length === 0 && m.localRayPaths.length === 0)).toBe(true);

      // Plan opens the χ1, χ2, χ3 chain as individual portals + P3 Rabbit = 4 portals under open-chi
      expect(rootFrame.plan.policy).toBe("open-chi");
      expect(rootFrame.portals.length).toBe(4);
      const chiKeys = rootFrame.portals.filter((p) => p.key.includes("#χ")).map((p) => p.key);
      expect(chiKeys).toEqual([
        `${p2.B0}:${p2.B1}#χ1@0`,
        `${p2.B0}:${p2.B1}#χ2@1`,
        `${p2.B0}:${p2.B1}#χ3@2`,
      ]);

      // 2. Forcing maxPortals=2 triggers shared-chi-fallback (collapsing χ chain into one portal key B0:B1)
      const fallbackFrame = loadLazyFrame(store, { activeBases: [], maxPortals: 2 });
      expect(fallbackFrame.plan.policy).toBe("shared-chi-fallback");
      expect(fallbackFrame.portals.length).toBe(2);
      expect(fallbackFrame.portals.some((p) => p.key === `${p2.B0}:${p2.B1}`)).toBe(true);

      // 3. Entering the χ2 portal fetches ONLY χ2's 2 mints and sees χ3 as a child portal
      const chi2Portal = rootFrame.portals.find((p) => p.key.includes("#χ2@1"))!;
      expect(chi2Portal.childSpecs.length).toBe(2);
      const chi2Frame = loadLazyFrame(store, { activeBases: chi2Portal.childSpecs });
      expect(chi2Frame.mints.length).toBe(2);
      expect(chi2Frame.mints.every((m) => m.baseSpecs.length === 2)).toBe(true);
      expect(chi2Frame.portals.length).toBe(1);
      expect(chi2Frame.portals[0]!.key).toBe(`${p2.B0}:${p2.B1}#χ3@2`);

      // 4. On-demand single-mint ray tracing for the selected mint returns populated ray paths
      const rays = loadMintRaysByCid(store, rootCids[0]!);
      expect(rays).not.toBeNull();
      expect(rays!.rayPaths.length).toBeGreaterThan(0);
      expect(rays!.rayPaths[0]!.length).toBeGreaterThan(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reloads a deep multi-hundred-mint workspace at root in well under a second by skipping nested ray landing", () => {
    const dir = mkdtempSync(join(tmpdir(), "aesa-lazy-perf-"));
    try {
      const store = new WitnessDagStore({ storeDir: dir });
      const p2 = PERIOD2_ALPHABET;
      const cids: string[] = [];

      // 1 root mint + 200 deep nested mints across 5 χ depths
      const rootWire = mintWireAt("root-anchor", [], 1009n);
      cids.push(store.putMint(rootWire.wire, { label: "root", baseLabels: [] }).cid);

      let cursor = rootWire.p + 1n;
      for (let i = 0; i < 200; i++) {
        const d = (i % 5) + 1;
        const bases = Array.from({ length: d }, () => p2);
        const labels = Array.from({ length: d }, (_, k) => `χ${k + 1}`);
        const { wire, p } = mintWireAt(`n${i}`, bases, cursor);
        cids.push(store.putMint(wire, { label: `n${i}`, baseLabels: labels }).cid);
        cursor = p + 1n;
      }
      store.appendSnapshot({ trigger: "mint-close", mintCIDs: cids, note: "201 mints" });

      const t0 = performance.now();
      const frame = loadLazyFrame(store, { activeBases: [] });
      const elapsedMs = performance.now() - t0;

      expect(frame.totalWorkspaceMints).toBe(201);
      expect(frame.mints.length).toBe(1);
      expect(frame.plan.policy).toBe("open-chi");
      expect(frame.portals.length).toBe(5);
      // Must be fast (landing 1 root mint instead of 201 deep mints)
      expect(elapsedMs).toBeLessThan(500);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("Cut 2 — Disposable landing cache beside store avoids re-reading blocks or re-tracing rays on restart, and deleting it still boots identically", () => {
    const parent = mkdtempSync(join(tmpdir(), "aesa-cut2-"));
    const storeDir = join(parent, ".aesa-store");
    const cacheDir = defaultCacheDirForStore(storeDir)!;
    try {
      // Cache sits BESIDE storeDir (same parent, never inside storeDir/)
      expect(dirname(cacheDir)).toBe(dirname(storeDir));
      expect(cacheDir.startsWith(`${storeDir}${sep}`)).toBe(false);
      expect(cacheDir).toBe(join(parent, ".aesa-store-cache"));

      const store1 = new WitnessDagStore({ storeDir });
      const p2 = PERIOD2_ALPHABET;
      const cids: string[] = [];

      const r1 = mintWireAt("alpha", [], 1009n);
      const r2 = mintWireAt("beta", [], r1.p + 1n);
      cids.push(store1.putMint(r1.wire, { label: "alpha", baseLabels: [] }).cid);
      cids.push(store1.putMint(r2.wire, { label: "beta", baseLabels: [] }).cid);

      let cursor = r2.p + 1n;
      for (let i = 0; i < 30; i++) {
        const bases = [p2, p2];
        const { wire, p } = mintWireAt(`deep-${i}`, bases, cursor);
        cids.push(store1.putMint(wire, { label: `deep-${i}`, baseLabels: ["χ1", "χ2"] }).cid);
        cursor = p + 1n;
      }
      store1.appendSnapshot({ trigger: "mint-close", mintCIDs: cids, note: "cut2 cache test" });

      // Cold boot populates sibling cache
      const cache1 = new DisposableLandingCache(cacheDir);
      const cold = loadLazyFrame(store1, { activeBases: [], cache: cache1 });
      expect(cold.mints.length).toBe(2);
      expect(cold.totalWorkspaceMints).toBe(32);
      expect(cache1.headIndexMisses).toBe(1);
      expect(cache1.coordsMisses).toBe(2);
      expect(existsSync(cacheDir)).toBe(true);

      // Simulated restart: fresh WitnessDagStore + fresh DisposableLandingCache reading from disk
      const store2 = new WitnessDagStore({ storeDir });
      const collectSpy = vi.spyOn(store2, "collectReachableMints");
      const cache2 = new DisposableLandingCache(cacheDir);
      const warm = loadLazyFrame(store2, { activeBases: [], cache: cache2 });

      // Zero full-DAG scan on warm restart, 100% cache hits for head index & active-frame coords!
      expect(collectSpy).not.toHaveBeenCalled();
      expect(cache2.headIndexHits).toBe(1);
      expect(cache2.coordsHits).toBe(2);
      expect(cache2.coordsMisses).toBe(0);
      expect(warm.mints.map((m) => m.c)).toEqual(cold.mints.map((m) => m.c));
      expect(warm.plan).toEqual(cold.plan);
      expect(warm.totalWorkspaceMints).toBe(32);

      // Delete the entire cache directory -> node still boots cleanly from the witness DAG
      rmSync(cacheDir, { recursive: true, force: true });
      expect(existsSync(cacheDir)).toBe(false);

      const store3 = new WitnessDagStore({ storeDir });
      const cache3 = new DisposableLandingCache(cacheDir);
      const rebuilt = loadLazyFrame(store3, { activeBases: [], cache: cache3 });
      expect(rebuilt.mints.map((m) => m.c)).toEqual(cold.mints.map((m) => m.c));
      expect(rebuilt.plan).toEqual(cold.plan);
      expect(rebuilt.totalWorkspaceMints).toBe(32);
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });

  it("paginates dense active frames cleanly via maxActiveMints + activeOffset without landing everything at once", () => {
    const dir = mkdtempSync(join(tmpdir(), "aesa-page-frame-"));
    try {
      const store = new WitnessDagStore({ storeDir: dir });
      const cids: string[] = [];
      let cursor = 1009n;
      store.withIndexBatch(() => {
        for (let i = 0; i < 15; i++) {
          const { wire, p } = mintWireAt(`m-${i}`, [], cursor);
          cids.push(store.putMint(wire, { label: `m-${i}`, baseLabels: [] }).cid);
          cursor = p + 1n;
        }
        store.appendSnapshot({ trigger: "mint-close", mintCIDs: cids, note: "dense root" });
      });

      // Default offset lands the tail page of size maxActiveMints
      const tailPage = loadLazyFrame(store, { activeBases: [], maxActiveMints: 5 });
      expect(tailPage.totalActiveMints).toBe(15);
      expect(tailPage.activeOffset).toBe(10);
      expect(tailPage.hasMoreActiveMints).toBe(true);
      expect(tailPage.mints.length).toBe(5);
      expect(tailPage.mints[0]!.decodedUtf8).toBe("m-10");
      expect(tailPage.mints[4]!.decodedUtf8).toBe("m-14");

      // Explicit offset=0 lands the oldest page
      const firstPage = loadLazyFrame(store, { activeBases: [], maxActiveMints: 5, activeOffset: 0 });
      expect(firstPage.activeOffset).toBe(0);
      expect(firstPage.hasMoreActiveMints).toBe(true);
      expect(firstPage.mints.map((m) => m.decodedUtf8)).toEqual([
        "m-0",
        "m-1",
        "m-2",
        "m-3",
        "m-4",
      ]);

      // Full window when maxActiveMints >= totalActiveMints
      const full = loadLazyFrame(store, { activeBases: [], maxActiveMints: 50 });
      expect(full.hasMoreActiveMints).toBe(false);
      expect(full.mints.length).toBe(15);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
