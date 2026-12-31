import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CODEC_DAG_JSON,
  CODEC_RAW,
  WitnessDagStore,
  buildSignedSnapshot,
  computeCidV1,
  computeSpectralDigest,
  isEmptyVisitMint,
  isValidCidV1,
  spectralSimilarity,
  verifyWitnessSnapshotSignature,
} from "../../storage/index.ts";
import {
  SUPPORTED_SIGNATURE_ALGORITHMS,
  computeAuthorKeyId,
  generateAuthorKeyPair,
  isSignatureAlgorithmSupported,
  signMint,
  verifySignedMint,
} from "../../userland/index.ts";
import { PERIOD2_ALPHABET, alphabetFromPeriod } from "../../core/tuning/index.ts";
import { modelLeafFromBytes, tunedLeafFromBytes } from "../../core/address/index.ts";
import { findEraNear } from "../../core/time/index.ts";
import { createMint, serializeMint } from "../../core/record/index.ts";

function makeMint(text: string, pStart = 1009n, bases = [] as readonly typeof PERIOD2_ALPHABET[]) {
  const bytes = new TextEncoder().encode(text);
  const place = bases.length === 0 ? modelLeafFromBytes(bytes) : tunedLeafFromBytes(bytes, bases);
  const era = findEraNear(place, pStart, { cellBits: 6 })!;
  return createMint({ p: era.cell.p, place });
}

describe("M8 Phase 8B — Layer-1 Append-Only IPLD Witness DAG, Wave Digests & PQ Envelopes", () => {
  it("defaults to ML-DSA-87 and checks the snapshot key type independently of the short ID", () => {
    const store = new WitnessDagStore();
    const author = store.getAuthor();
    expect(author.algorithm).toBe("ml-dsa-87");
    expect(computeAuthorKeyId(author.publicKeyDer)).toBe(author.keyId);
    const { snapshot } = store.appendSnapshot({ trigger: "genesis", mintCIDs: [] });
    expect(verifyWitnessSnapshotSignature(snapshot)).toMatchObject({ signed: true, valid: true });
    const witnessSig = {
      ...snapshot.witnessSig!, algorithm: "ml-dsa-65" as const,
      authorKeyId: computeAuthorKeyId(author.publicKeyDer, "ml-dsa-65"),
    };
    expect(verifyWitnessSnapshotSignature({ ...snapshot, witnessSig }).valid).toBe(false);
  });

  it.each(["ed25519", "ml-dsa-87"] as const)("reopens %s unchanged and refuses mismatched identity files", (algorithm) => {
    const storeDir = mkdtempSync(join(tmpdir(), "aesa-identity-"));
    try {
      const first = new WitnessDagStore({ storeDir, algorithm });
      const file = join(storeDir, "identity.json");
      const original = readFileSync(file, "utf8");
      if (process.platform !== "win32") expect(statSync(file).mode & 0o077).toBe(0);
      const next = new WitnessDagStore({ storeDir });
      expect(next.getAuthor().keyId).toBe(first.getAuthor().keyId);
      expect(readFileSync(file, "utf8")).toBe(original);
      const other = generateAuthorKeyPair(undefined, algorithm);
      const mismatch = { ...JSON.parse(original), publicKeyBase64: Buffer.from(other.publicKeyDer).toString("base64") };
      writeFileSync(file, JSON.stringify(mismatch));
      expect(() => new WitnessDagStore({ storeDir })).toThrow(/mismatch/);
    } finally {
      rmSync(storeDir, { recursive: true, force: true });
    }
  });

  it("supports all native signature suites with zero changes to core/ v4 bytes", () => {
    const m = makeMint("PQ-aesa", 2003n, [PERIOD2_ALPHABET]);
    const rawCore = serializeMint(m);

    for (const alg of SUPPORTED_SIGNATURE_ALGORITHMS) {
      if (!isSignatureAlgorithmSupported(alg)) continue;
      const author = generateAuthorKeyPair(27n, alg);
      expect(author.algorithm).toBe(alg);
      expect(author.keyId.startsWith(`${alg}:`)).toBe(true);

      const era = findEraNear(m.place, 3000n, { timeline: author.defaultTimeline })!;
      const mAuth = createMint({ p: era.cell.p, place: m.place });
      const env = signMint(mAuth, author);
      expect(env.algorithm).toBe(alg);

      const res = verifySignedMint(env, { timeline: author.defaultTimeline });
      expect(res.signatureValid).toBe(true);
      expect(res.grooveConsistent).toBe(true);
      expect(res.inAuthorTimeline).toBe(true);

      // Tampering a single signature byte invalidates verification
      const badSig = new Uint8Array(env.signature);
      badSig[0]! ^= 0xff;
      expect(verifySignedMint({ ...env, signature: badSig }, { timeline: author.defaultTimeline }).signatureValid).toBe(
        false,
      );
    }

    // Core v4 raw bytes produce deterministic IPLD raw CIDv1
    const cid1 = computeCidV1(rawCore, CODEC_RAW);
    const cid2 = computeCidV1(rawCore, CODEC_RAW);
    expect(cid1).toBe(cid2);
    expect(isValidCidV1(cid1)).toBe(true);
  });

  it("persists lossless v4 mints to disk across reloads, switches workspaces without deletion, and records empty visits", () => {
    const dir = mkdtempSync(join(tmpdir(), "aesa-dag-test-"));
    try {
      const store1 = new WitnessDagStore({ storeDir: dir, algorithm: "ml-dsa-65" });
      const m1 = makeMint("hello", 1009n);
      const m2 = makeMint("world", 1500n, [PERIOD2_ALPHABET]);
      const visit = makeMint("", 2100n, [PERIOD2_ALPHABET]);
      expect(isEmptyVisitMint(visit)).toBe(true);
      expect(isEmptyVisitMint(m1)).toBe(false);

      const r1 = store1.putMint(m1, { label: '"hello"' });
      const r2 = store1.putMint(m2, { label: '"world" @ P2' });
      const rv = store1.putMint(visit, { label: "∅ visit @ P2", isVisit: true });

      const s1 = store1.appendSnapshot({
        trigger: "mint-close",
        mintCIDs: [r1.cid, r2.cid],
        note: "initial two mints",
      });
      const s2 = store1.appendSnapshot({
        trigger: "visit-handoff",
        mintCIDs: [rv.cid],
        note: "visited P2",
      });

      expect(s2.snapshot.prevCIDs).toEqual([s1.cid]);
      expect(s2.snapshot.spectrum.mintCount).toBe(3);
      expect(s2.snapshot.spectrum.emptyVisitFraction).toBeCloseTo(1 / 3, 3);
      expect(verifyWitnessSnapshotSignature(s2.snapshot).valid).toBe(true);
      expect(s2.snapshot.witnessSig?.algorithm).toBe("ml-dsa-65");

      // Switch to a clean workspace — does NOT delete any stored CIDs!
      store1.switchWorkspace("clean-branch");
      expect(store1.collectReachableMints().length).toBe(0);
      expect(store1.hasBlock(r1.cid)).toBe(true);
      expect(store1.hasBlock(s2.cid)).toBe(true);

      // Reload brand-new WitnessDagStore from same disk directory
      const store2 = new WitnessDagStore({ storeDir: dir });
      expect(store2.getActiveWorkspace()).toBe("clean-branch");
      expect(store2.getAuthor().keyId).toBe(store1.getAuthor().keyId);

      // Switch back to default workspace and verify exact v4 byte round-trip
      store2.switchWorkspace("default");
      const reloaded = store2.collectReachableMints();
      expect(reloaded.map((r) => r.cid)).toEqual([r1.cid, r2.cid, rv.cid]);
      expect(reloaded[0]!.mint.p).toBe(m1.p);
      expect(reloaded[1]!.mint.p).toBe(m2.p);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("supports peer witness-absorb pinning and detects cryptographically provable offline equivocation", () => {
    const aliceStore = new WitnessDagStore({ storeDir: null, algorithm: "ed25519" });
    const bobStore = new WitnessDagStore({ storeDir: null, algorithm: "ml-dsa-44" });

    // Alice mints Genesis -> S1 (honest)
    const mA1 = makeMint("A1", 1009n);
    const rA1 = aliceStore.putMint(mA1);
    const snapA1 = aliceStore.appendSnapshot({
      trigger: "mint-close",
      mintCIDs: [rA1.cid],
      note: "Alice honest tip",
    });

    // Bob observes & absorbs Alice's S1 (cost of observation = causal pinning in Bob's prevCIDs!)
    const snapA1Bytes = aliceStore.getRawBlock(snapA1.cid)!;
    const absorb = bobStore.absorbPeerSnapshot({
      snapshotBytes: snapA1Bytes,
      mintBlocks: { [rA1.cid]: rA1.wireBytes },
    });
    expect(absorb.peerCid).toBe(snapA1.cid);
    expect(absorb.peerSigValid).toBe(true);
    expect(absorb.localAbsorbSnapshot.snapshot.prevCIDs).toContain(snapA1.cid);
    expect(bobStore.detectEquivocation()).toHaveLength(0);

    // Now Alice goes offline and maliciously signs an ALTERNATIVE conflicting tip S1'
    // that does NOT descend from snapA1 (forging/rewriting her own history!)
    const mEvil = makeMint("EVIL-REWRITE", 1200n);
    const rEvil = aliceStore.putMint(mEvil);
    const forgedBody = {
      version: 1 as const,
      trigger: "mint-close" as const,
      workspace: "default",
      createdAt: new Date(Date.now() + 1000).toISOString(),
      prevCIDs: [], // <-- dropped snapA1!
      mintCIDs: [rEvil.cid],
      spectrum: computeSpectralDigest([mEvil]),
      note: "Alice offline history rewrite",
    };
    const { cid: evilCid, bytes: evilBytes } = buildSignedSnapshot(
      forgedBody,
      aliceStore.getAuthor(),
    );
    expect(computeCidV1(evilBytes, CODEC_DAG_JSON)).toBe(evilCid);

    // When Bob later receives Alice's conflicting branch, Bob's DAG immediately proves equivocation!
    bobStore.absorbPeerSnapshot({
      snapshotBytes: evilBytes,
      mintBlocks: { [rEvil.cid]: rEvil.wireBytes },
    });
    const proofs = bobStore.detectEquivocation();
    expect(proofs).toHaveLength(1);
    expect(proofs[0]!.authorKeyId).toBe(aliceStore.getAuthor().keyId);
    expect(new Set([proofs[0]!.headA, proofs[0]!.headB])).toEqual(new Set([snapA1.cid, evilCid]));
  });

  it("produces high spectral wave similarity for overlapping skies and lower similarity for disjoint skies", () => {
    const p3 = alphabetFromPeriod(3, 0);
    const baseSet = [
      makeMint("alpha", 1009n),
      makeMint("beta", 1200n),
      makeMint("gamma", 1400n),
      makeMint("delta", 1600n, [PERIOD2_ALPHABET]),
    ];
    const slightEdit = [...baseSet, makeMint("epsilon", 1800n)];
    const disjointDeep = [
      makeMint("zzz-1", 3000n, [PERIOD2_ALPHABET, p3]),
      makeMint("zzz-2", 3400n, [PERIOD2_ALPHABET, p3]),
      makeMint("zzz-3", 3800n, [PERIOD2_ALPHABET, p3]),
    ];

    const dBase = computeSpectralDigest(baseSet);
    const dEdit = computeSpectralDigest(slightEdit);
    const dDisjoint = computeSpectralDigest(disjointDeep);

    const simSelf = spectralSimilarity(dBase, dBase);
    const simNear = spectralSimilarity(dBase, dEdit);
    const simFar = spectralSimilarity(dBase, dDisjoint);

    expect(simSelf).toBeCloseTo(1, 6);
    expect(simNear).toBeGreaterThan(0.88);
    expect(simNear).toBeGreaterThan(simFar);
  });

  it("hot-reloads heads.json when a second process writes to the same storeDir (serve + CLI cut)", () => {
    const dir = mkdtempSync(join(tmpdir(), "aesa-dag-hotreload-"));
    try {
      // Simulate `aesa serve --store dir` opening the store while empty
      const serverStore = new WitnessDagStore({ storeDir: dir });
      expect(serverStore.getHeadCid()).toBeNull();
      expect(serverStore.collectReachableMints()).toHaveLength(0);

      // Simulate `aesa cut --store dir` running in a separate CLI process against the same dir
      const cliStore = new WitnessDagStore({ storeDir: dir });
      const r1 = cliStore.putMint(makeMint("hot-reload-hello", 1009n, [PERIOD2_ALPHABET]), {
        label: '"hot-reload-hello"',
      });
      const snap = cliStore.appendSnapshot({
        trigger: "mint-close",
        mintCIDs: [r1.cid],
        note: "CLI write while server is running",
      });

      // Server process must observe the updated head, mints, metadata, and bundle immediately
      expect(serverStore.getHeadCid()).toBe(snap.cid);
      expect(serverStore.collectReachableMints()).toHaveLength(1);
      expect(serverStore.getMintMeta(r1.cid)?.label).toBe('"hot-reload-hello"');
      const bundle = serverStore.exportBundle();
      expect(bundle.headCid).toBe(snap.cid);
      expect(Object.keys(bundle.mints)).toContain(r1.cid);
      expect(serverStore.getSummary().totalMints).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
