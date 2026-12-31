import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AesaNodeApi, createAesaApiServer } from "../../api/index.ts";
import {
  CrossProfileIndexer,
  SpectralBroker,
  WitnessDagStore,
  createSignedSpectralBeacon,
  sha256Hex,
  verifySpectralBeacon,
} from "../../storage/index.ts";

function startServer(api: AesaNodeApi): Promise<{ url: string; close: () => Promise<void> }> {
  return new Promise((resolvePromise, reject) => {
    const server = createAesaApiServer(api);
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address() as AddressInfo;
      resolvePromise({
        url: `http://127.0.0.1:${addr.port}`,
        close: () =>
          new Promise<void>((res, rej) => server.close((err) => (err ? rej(err) : res()))),
      });
    });
  });
}

describe("Track 2 — Cross-Profile Indexer & Zero-Trust Spectral Broker", () => {
  it("links cuts of the same payload across token, grapheme, line, and media profiles and survives cold sidecar delete + rebuild", () => {
    const dir = mkdtempSync(join(tmpdir(), "aesa-indexer-"));
    const cacheDir = `${dir}-cache`;
    try {
      const store = new WitnessDagStore({ storeDir: dir });
      const api = new AesaNodeApi(store);
      const doc = "alpha beta\ngamma delta";
      const expectedDigest = sha256Hex(doc);

      // Cut the exact same document under 4 distinct CutProfiles + distinct Prüfer lenses
      const c1 = api.mintCut({ text: doc, profile: "aesa-cut-v1-default", modulus: 3, residue: 1 });
      const c2 = api.mintCut({ text: doc, profile: "aesa-cut-v1-grapheme", modulus: 3, residue: 2 });
      const c3 = api.mintCut({ text: doc, profile: "aesa-cut-v1-line", modulus: 5, residue: 2 });
      const c4 = api.mintCut({
        text: doc,
        profile: "aesa-cut-v1-media",
        mimeType: "text/plain",
        filename: "doc.txt",
        modulus: 5,
        residue: 3,
      });

      expect(c1.sourceSha256).toBe(expectedDigest);
      expect(c2.sourceSha256).toBe(expectedDigest);
      expect(c3.sourceSha256).toBe(expectedDigest);
      expect(c4.sourceSha256).toBe(expectedDigest);

      // Lookup by sourceSha256 returns all 4 profile cuts!
      const allCuts = api.indexLookup({ sourceSha256: expectedDigest });
      expect(allCuts.cuts.length).toBe(4);
      const profileIds = new Set(allCuts.cuts.map((c) => c.cutProfileId));
      expect(profileIds.has("aesa-cut-v1-default")).toBe(true);
      expect(profileIds.has("aesa-cut-v1-grapheme")).toBe(true);
      expect(profileIds.has("aesa-cut-v1-line")).toBe(true);
      expect(profileIds.has("aesa-cut-v1-media")).toBe(true);

      // Filter by Prüfer lens ⟨3, 1| via indexed buckets
      const lens31 = api.indexLookup({ modulus: 3, residue: 1 });
      expect(lens31.mintCids.length).toBeGreaterThanOrEqual(c1.mints.length);
      for (const cid of lens31.mintCids) {
        const rec = store.getMint(cid)!;
        expect(rec.mint.p % 3n).toBe(1n);
      }

      // Delete the disposable sidecar cache completely and rebuild from the authoritative DAG!
      rmSync(cacheDir, { recursive: true, force: true });
      const freshIndexer = new CrossProfileIndexer({
        cachePath: CrossProfileIndexer.defaultPathForStore(dir),
      });
      const stats = freshIndexer.rebuildFromStore(store);
      expect(stats.indexedSnapshots).toBe(4);
      expect(stats.uniqueSources).toBe(1);

      const rebuilt = freshIndexer.lookup(store, { sourceSha256: expectedDigest });
      expect(rebuilt.cuts.length).toBe(4);
      expect(rebuilt.cuts.some((c) => c.manifestCid === c4.manifestCid)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(cacheDir, { recursive: true, force: true });
    }
  });

  it("verifies Ed25519 and ML-DSA-65/87 beacons, rejects forgeries, flags concurrent divergence, and ranks by wave resonance + Prüfer compatibility", () => {
    const dirA = mkdtempSync(join(tmpdir(), "aesa-broker-a-"));
    const dirB = mkdtempSync(join(tmpdir(), "aesa-broker-b-"));
    const dirC = mkdtempSync(join(tmpdir(), "aesa-broker-c-"));
    try {
      const storeA = new WitnessDagStore({ storeDir: dirA });
      const storeB = new WitnessDagStore({ storeDir: dirB, algorithm: "ml-dsa-65" });
      const storeC = new WitnessDagStore({ storeDir: dirC, algorithm: "ed25519" });
      const apiA = new AesaNodeApi(storeA);
      const apiB = new AesaNodeApi(storeB);
      const apiC = new AesaNodeApi(storeC);

      // Node A & Node B mint very similar constellations (both on compatible lenses mod 3 & mod 5 -> CRT!)
      const sharedText = "quantum harmonic resonance across mandelbrot boundary rays";
      apiA.mintCut({ text: sharedText, profile: "aesa-cut-v1-default", modulus: 3, residue: 1 });
      apiB.mintCut({ text: sharedText, profile: "aesa-cut-v1-default", modulus: 5, residue: 2 });

      // Node C mints deeply nested inside P2 + P3 with very different depth profile and disjoint lens ⟨3, 2|
      apiC.mint({
        text: "\u0000\u0001\u0002",
        bases: [
          { B0: "01", B1: "10", label: "P2" },
          { B0: "011", B1: "100", label: "P3" },
          { B0: "01", B1: "10", label: "P2b" },
        ],
        modulus: 3,
        residue: 2,
      });

      const broker = new SpectralBroker();
      const beaconB = apiB.createBeacon({
        endpoints: ["http://127.0.0.1:4192"],
        pruferHints: [{ modulus: "5", residue: "2" }],
      });
      const beaconC = apiC.createBeacon({
        endpoints: ["http://127.0.0.1:4193"],
        pruferHints: [{ modulus: "3", residue: "2" }],
      });

      const beaconA = apiA.createBeacon({});
      expect(beaconA.algorithm).toBe("ml-dsa-87");
      expect(verifySpectralBeacon(beaconA).valid).toBe(true);
      expect(verifySpectralBeacon(beaconB).valid).toBe(true);
      expect(verifySpectralBeacon(beaconC).valid).toBe(true);

      // Tampering with headCid or spectrum invalidates signature and broker rejects it
      const forged = { ...beaconB, workspace: "evil-hijack" };
      expect(verifySpectralBeacon(forged).valid).toBe(false);
      expect(broker.announce(forged).accepted).toBe(false);

      expect(broker.announce(beaconB).accepted).toBe(true);
      expect(broker.announce(beaconC).accepted).toBe(true);

      // Match against Node A's wave header: Node B must rank #1 over Node C
      const querySpec = apiA.spectrum().spectrum!;
      const ranked = broker.match(querySpec, {
        topK: 5,
        excludeAuthorKeyId: storeA.getAuthor().keyId,
        modulus: 3,
        residue: 1,
      });
      expect(ranked.length).toBe(2);
      expect(ranked[0]!.beacon.authorKeyId).toBe(storeB.getAuthor().keyId);
      expect(ranked[0]!.similarity).toBeGreaterThan(ranked[1]!.similarity);
      expect(ranked[0]!.pruferCompatible).toBe(true); // gcd(3, 5) = 1 => CRT compatible!
      expect(ranked[1]!.pruferCompatible).toBe(false); // 1 !== 2 (mod 3) => strictly disjoint fork!

      // Strict Prüfer compatibility filter drops disjoint fork Node C
      const compatibleOnly = broker.match(querySpec, {
        modulus: 3,
        residue: 1,
        requirePruferCompatible: true,
      });
      expect(compatibleOnly.length).toBe(1);
      expect(compatibleOnly[0]!.beacon.authorKeyId).toBe(storeB.getAuthor().keyId);

      // Concurrent conflicting headCid from same author triggers a divergence alert
      const snapB2 = apiB.mint({ text: "extra-branch", modulus: 5, residue: 2 });
      const conflictingBeacon = createSignedSpectralBeacon({
        authorKeyPair: storeB.getAuthor(),
        headCid: snapB2.snapshotCid,
        workspace: storeB.getActiveWorkspace(),
        spectrum: apiB.spectrum().spectrum!,
        announcedAt: beaconB.announcedAt, // same timestamp, different headCid!
      });
      const divRes = broker.announce(conflictingBeacon);
      expect(divRes.accepted).toBe(true);
      expect(divRes.divergenceAlert).not.toBeNull();
      expect(divRes.divergenceAlert!.previousHeadCid).toBe(beaconB.headCid);
      expect(divRes.divergenceAlert!.newHeadCid).toBe(snapB2.snapshotCid);
    } finally {
      for (const d of [dirA, dirB, dirC]) {
        rmSync(d, { recursive: true, force: true });
        rmSync(`${d}-cache`, { recursive: true, force: true });
      }
    }
  });

  it("supports end-to-end HTTP announce -> broker discover -> auto-sync delta pull across live nodes", async () => {
    const dirBroker = mkdtempSync(join(tmpdir(), "aesa-live-broker-"));
    const dirPeerA = mkdtempSync(join(tmpdir(), "aesa-live-peer-a-"));
    const dirPeerB = mkdtempSync(join(tmpdir(), "aesa-live-peer-b-"));
    let srvBroker: { url: string; close: () => Promise<void> } | null = null;
    let srvPeerA: { url: string; close: () => Promise<void> } | null = null;

    try {
      const apiBroker = new AesaNodeApi(new WitnessDagStore({ storeDir: dirBroker }));
      const apiPeerA = new AesaNodeApi(new WitnessDagStore({ storeDir: dirPeerA, algorithm: "ml-dsa-44" }));
      const apiPeerB = new AesaNodeApi(new WitnessDagStore({ storeDir: dirPeerB, algorithm: "ed25519" }));

      srvBroker = await startServer(apiBroker);
      srvPeerA = await startServer(apiPeerA);

      // Peer A mints content and announces its signed beacon to the broker
      apiPeerA.mintCut({
        text: "celestial wave rendezvous payload",
        profile: "aesa-cut-v1-default",
        modulus: 3,
        residue: 1,
      });
      const announced = await apiPeerA.announceToBroker(srvBroker.url, {
        endpoints: [srvPeerA.url],
        pruferHints: [{ modulus: "3", residue: "1" }],
      });
      expect((announced.response as { accepted: boolean }).accepted).toBe(true);

      // Peer B mints a resonant seed and runs discover + autoSync against the broker
      apiPeerB.mintCut({
        text: "celestial wave rendezvous seed",
        profile: "aesa-cut-v1-default",
        modulus: 5,
        residue: 2,
      });
      const disc = await apiPeerB.discoverFromBroker(srvBroker.url, {
        topK: 3,
        minSimilarity: 0.3,
        modulus: 5,
        residue: 2,
        requirePruferCompatible: true,
        autoSync: true,
      });

      expect(disc.matches.length).toBe(1);
      expect(disc.synced.length).toBe(1);
      expect(disc.synced[0]!.ok).toBe(true);
      expect(disc.synced[0]!.importedMints).toBeGreaterThan(0);

      // Peer B now holds Peer A's causally pinned mints locally!
      const queried = apiPeerB.query({ textContains: "payload" });
      expect(queried.mints.length).toBeGreaterThan(0);
    } finally {
      if (srvPeerA) await srvPeerA.close();
      if (srvBroker) await srvBroker.close();
      for (const d of [dirBroker, dirPeerA, dirPeerB]) {
        rmSync(d, { recursive: true, force: true });
        rmSync(`${d}-cache`, { recursive: true, force: true });
      }
    }
  });
});
