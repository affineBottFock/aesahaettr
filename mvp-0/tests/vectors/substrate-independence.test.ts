/**
 * Regression suite for Substrate Completeness & Observer Independence
 * (Stage 1 & Stage 2 blast-radius hardening — zero changes to frozen `core/`).
 */

import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { modelLeafFromBytes } from "../../core/address/index.ts";
import { bytesFromWord } from "../../core/codec/index.ts";
import { createMint } from "../../core/record/index.ts";
import { ROOT_TIMELINE, findEraNear } from "../../core/time/index.ts";
import { generateAuthorKeyPair } from "../../userland/envelope.ts";
import { generateVaultKey, openPayload, sealPayload } from "../../userland/crypto.ts";
import {
  CODEC_DAG_JSON,
  CODEC_RAW,
  WitnessDagStore,
  buildSignedSnapshot,
  computeCidV1,
  computeSpectralDigest,
  encodeCarV1,
  exportCarV1,
  importCarV1,
  storeMediaPayload,
} from "../../storage/index.ts";
import { SpectralBroker, createSignedSpectralBeacon } from "../../storage/broker.ts";
import { AesaNodeApi } from "../../api/service.ts";
import {
  BlindWitnessRelay,
  DEFAULT_RELAY_TIERS,
  createLocalPaymentRails,
  issueRelayBearerPass,
} from "../../relay/index.ts";

function makeLegalMint(payloadText: string, afterPrime = 100n) {
  const place = modelLeafFromBytes(new TextEncoder().encode(payloadText));
  const hit = findEraNear(place, afterPrime, { timeline: ROOT_TIMELINE });
  if (!hit) throw new Error("expected era");
  return createMint({ p: hit.cell.p, place });
}

describe("Substrate Completeness & Observer Independence (Hardening)", () => {
  it("recovers snapshots and mints automatically from immutable blocks/*.bin if heads.json is deleted or corrupted", () => {
    const dir = mkdtempSync(join(tmpdir(), "aesa-heads-recover-"));
    try {
      const store1 = new WitnessDagStore({ storeDir: dir });
      const m1 = store1.putMint(makeLegalMint("survives heads wipe 1", 200n));
      const m2 = store1.putMint(makeLegalMint("survives heads wipe 2", m1.mint.p + 1n));
      const snap = store1.appendSnapshot({ trigger: "mint-close", mintCIDs: [m1.cid, m2.cid] });

      // 1. Delete heads.json completely
      unlinkSync(join(dir, "heads.json"));
      const reopenedAfterDelete = new WitnessDagStore({ storeDir: dir });
      expect(reopenedAfterDelete.getHeadCid()).toBe(snap.cid);
      expect(reopenedAfterDelete.listSnapshots().map((s) => s.cid)).toContain(snap.cid);
      expect(reopenedAfterDelete.collectReachableMints().map((m) => m.cid).sort()).toEqual(
        [m1.cid, m2.cid].sort(),
      );

      // 2. Corrupt heads.json with broken JSON
      writeFileSync(join(dir, "heads.json"), "{corrupted-json!!!", "utf8");
      const reopenedAfterCorrupt = new WitnessDagStore({ storeDir: dir });
      expect(reopenedAfterCorrupt.getHeadCid()).toBe(snap.cid);
      expect(reopenedAfterCorrupt.collectReachableMints()).toHaveLength(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("recovers each workspace's own tip even when another workspace references it", () => {
    const dir = mkdtempSync(join(tmpdir(), "aesa-workspace-recovery-"));
    try {
      const store = new WitnessDagStore({ storeDir: dir });
      store.appendSnapshot({ trigger: "genesis", mintCIDs: [] });
      const mint = store.putMint(makeLegalMint("second local snapshot"));
      const tip = store.appendSnapshot({ trigger: "mint-close", mintCIDs: [mint.cid] });
      const notes = store.appendSnapshot({
        workspace: "notes", trigger: "checkpoint", mintCIDs: [], extraPrevCIDs: [tip.cid],
      });
      unlinkSync(join(dir, "heads.json"));
      const reopened = new WitnessDagStore({ storeDir: dir });
      expect(reopened.getHeadCid("default")).toBe(tip.cid);
      expect(reopened.getHeadCid("notes")).toBe(notes.cid);
      expect(reopened.collectReachableMints().map(m => m.cid)).toEqual([mint.cid]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps a read-only archive discoverable without adopting its head after index recovery", () => {
    const src = new WitnessDagStore();
    const mint = src.putMint(makeLegalMint("borrowed snapshot"));
    const root = src.appendSnapshot({ trigger: "genesis", mintCIDs: [mint.cid] });
    const reader = new WitnessDagStore();
    importCarV1(reader, exportCarV1(src, { roots: [root.cid] }).carBytes, { pinCausal: false });
    expect(reader.getHeadCid()).toBeNull();
    reader.rebuildIndexFromBlocks();
    expect(reader.listSnapshots().map(s => s.cid)).toEqual([root.cid]);
    expect(reader.collectReachableMints(root.cid).map(m => m.cid)).toEqual([mint.cid]);
    expect(reader.getHeadCid()).toBeNull();
  });

  it("retains a local selection on explicit rebuild but does not invent one after index loss", () => {
    const dir = mkdtempSync(join(tmpdir(), "aesa-archive-recovery-"));
    try {
      const src = new WitnessDagStore();
      const root = src.appendSnapshot({ trigger: "genesis", mintCIDs: [] });
      const reader = new WitnessDagStore({ storeDir: dir });
      importCarV1(reader, exportCarV1(src, { roots: [root.cid] }).carBytes, { pinCausal: false });
      const notes = reader.appendSnapshot({ workspace: "notes", trigger: "checkpoint", mintCIDs: [], sign: false });
      reader.rebuildIndexFromBlocks();
      expect(reader.getHeadCid("notes")).toBe(notes.cid);
      unlinkSync(join(dir, "heads.json"));
      const reopened = new WitnessDagStore({ storeDir: dir });
      expect(reopened.listSnapshots().map(s => s.cid).sort()).toEqual([root.cid, notes.cid].sort());
      expect(reopened.getHeadCid()).toBeNull();
      expect(reopened.getHeadCid("notes")).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("lists both local branches without selecting a winner when the workspace choice was lost", () => {
    const dir = mkdtempSync(join(tmpdir(), "aesa-branch-recovery-"));
    try {
      const author = generateAuthorKeyPair(undefined, "ed25519");
      const first = new WitnessDagStore({ storeDir: dir, author });
      const second = new WitnessDagStore({ author });
      const left = first.appendSnapshot({ trigger: "genesis", mintCIDs: [], note: "left" });
      const right = second.appendSnapshot({ trigger: "genesis", mintCIDs: [], note: "right" });
      first.putRawBlock(right.cid, second.getRawBlock(right.cid)!);
      first.rebuildIndexFromBlocks();
      expect(first.getHeadCid()).toBe(left.cid);
      unlinkSync(join(dir, "heads.json"));
      const reopened = new WitnessDagStore({ storeDir: dir, author });
      expect(reopened.listSnapshots().map(s => s.cid).sort()).toEqual([left.cid, right.cid].sort());
      expect(reopened.getHeadCid()).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reports only the first observable gap, then refines the diagnosis as blocks return", () => {
    const source = new WitnessDagStore();
    const mint = source.putMint(makeLegalMint("a forgotten document"));
    const parent = source.appendSnapshot({ trigger: "genesis", mintCIDs: [mint.cid] });
    const root = source.appendSnapshot({ trigger: "checkpoint", mintCIDs: [] });
    const reader = new WitnessDagStore();
    const inspect = () => reader.collectReachableMintsWithDiagnostics(root.cid);
    expect(inspect()).toMatchObject({ complete: false, missingSnapshotCids: [root.cid], missingMintCids: [] });
    reader.putRawBlock(root.cid, source.getRawBlock(root.cid)!);
    expect(inspect()).toMatchObject({ complete: false, missingSnapshotCids: [parent.cid], missingMintCids: [] });
    reader.putRawBlock(parent.cid, source.getRawBlock(parent.cid)!);
    expect(inspect()).toMatchObject({ complete: false, missingSnapshotCids: [], missingMintCids: [mint.cid] });
    reader.putRawBlock(mint.cid, mint.wireBytes);
    expect(inspect()).toMatchObject({ complete: true, missingSnapshotCids: [], missingMintCids: [], mints: [{ cid: mint.cid }] });
  });

  it("refuses to causally pin dangling CAR snapshots into the observer's head by default and reports exact missing CIDs", () => {
    const dirA = mkdtempSync(join(tmpdir(), "aesa-dangling-pin-"));
    try {
      const storeA = new WitnessDagStore({ storeDir: dirA });
      const mA = storeA.putMint(makeLegalMint("observer A baseline", 300n));
      const headA = storeA.appendSnapshot({ trigger: "genesis", mintCIDs: [mA.cid] });

      const keyB = generateAuthorKeyPair(undefined, "ed25519");
      const missingPrev = computeCidV1(new TextEncoder().encode("missing-prev"), CODEC_DAG_JSON);
      const missingMint = computeCidV1(new TextEncoder().encode("missing-mint"), CODEC_RAW);
      const danglingSnap = buildSignedSnapshot(
        {
          version: 1,
          trigger: "mint-close",
          workspace: "default",
          createdAt: "2026-12-20T09:00:00Z",
          prevCIDs: [missingPrev],
          mintCIDs: [missingMint],
          spectrum: computeSpectralDigest([]),
          note: "B dangling snapshot",
        },
        keyB,
      );
      const danglingCar = encodeCarV1([danglingSnap.cid], [{ cid: danglingSnap.cid, bytes: danglingSnap.bytes }]);

      // Default import does NOT poison A's head and surfaces exact missing CIDs
      const res = importCarV1(storeA, danglingCar);
      expect(res.pinnedHeadCid).toBeNull();
      expect(storeA.getHeadCid()).toBe(headA.cid);
      expect(res.missingMintCids).toEqual([missingMint]);
      expect(res.missingPrevCids).toEqual([missingPrev]);

      // Strict mode throws immediately on dangling mints
      expect(() => importCarV1(storeA, danglingCar, { requireCompleteMints: true })).toThrow(
        /dangling snapshot/i,
      );
    } finally {
      rmSync(dirA, { recursive: true, force: true });
    }
  });

  it("collectReachableMintsWithDiagnostics explicitly flags deleted mint blocks instead of silently returning a partial set", () => {
    const dir = mkdtempSync(join(tmpdir(), "aesa-missing-diag-"));
    try {
      const store = new WitnessDagStore({ storeDir: dir });
      const m1 = store.putMint(makeLegalMint("block one", 400n));
      const m2 = store.putMint(makeLegalMint("block two", m1.mint.p + 1n));
      const snap = store.appendSnapshot({ trigger: "genesis", mintCIDs: [m1.cid, m2.cid] });

      // Delete one mint block from disk and reopen
      unlinkSync(join(dir, "blocks", `${m1.cid}.bin`));
      const reopened = new WitnessDagStore({ storeDir: dir });
      const diag = reopened.collectReachableMintsWithDiagnostics(snap.cid);
      expect(diag.complete).toBe(false);
      expect(diag.mints.map((m) => m.cid)).toEqual([m2.cid]);
      expect(diag.missingMintCids).toEqual([m1.cid]);
      expect(diag.missingSnapshotCids).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("SpectralBroker demotes equivocating peers in match() and evicts them before clean peers under maxPeers pressure", () => {
    const nowMs = Date.parse("2026-12-20T10:00:00Z");
    const spectrum = computeSpectralDigest([makeLegalMint("shared resonance", 500n)]);
    const broker = new SpectralBroker({ maxPeers: 16 });

    const keyA = generateAuthorKeyPair(undefined, "ed25519");
    const keyB = generateAuthorKeyPair(undefined, "ed25519");

    const headA = computeCidV1(new TextEncoder().encode("head-a"), CODEC_DAG_JSON);
    const headB1 = computeCidV1(new TextEncoder().encode("head-b1"), CODEC_DAG_JSON);
    const headB2 = computeCidV1(new TextEncoder().encode("head-b2"), CODEC_DAG_JSON);

    // A announces first (oldest timestamp), B announces newer and equivocates
    broker.announce(
      createSignedSpectralBeacon({
        authorKeyPair: keyA,
        headCid: headA,
        workspace: "default",
        spectrum,
        announcedAt: new Date(nowMs - 60_000).toISOString(),
      }),
      nowMs,
    );
    broker.announce(
      createSignedSpectralBeacon({
        authorKeyPair: keyB,
        headCid: headB1,
        workspace: "default",
        spectrum,
        announcedAt: new Date(nowMs - 10_000).toISOString(),
      }),
      nowMs,
    );
    const eq = broker.announce(
      createSignedSpectralBeacon({
        authorKeyPair: keyB,
        headCid: headB2,
        workspace: "default",
        spectrum,
        announcedAt: new Date(nowMs - 10_000).toISOString(),
      }),
      nowMs,
    );
    expect(eq.divergenceAlert).not.toBeNull();

    // Clean A ranks ahead of equivocating B despite older timestamp
    const ranked = broker.match(spectrum, { nowMs });
    expect(ranked[0]?.beacon.authorKeyId).toBe(keyA.keyId);
    expect(ranked[1]?.beacon.authorKeyId).toBe(keyB.keyId);

    // excludeDivergent filters B out completely
    const cleanOnly = broker.match(spectrum, { nowMs, excludeDivergent: true });
    expect(cleanOnly.map((m) => m.beacon.authorKeyId)).toEqual([keyA.keyId]);

    // Fill the remaining 14 slots + 1 overflow peer -> equivocating B must be evicted, NOT older clean A
    const extraKeys: string[] = [];
    for (let i = 0; i < 15; i++) {
      const k = generateAuthorKeyPair(undefined, "ed25519");
      extraKeys.push(k.keyId);
      const h = computeCidV1(new TextEncoder().encode(`head-extra-${i}`), CODEC_DAG_JSON);
      broker.announce(
        createSignedSpectralBeacon({
          authorKeyPair: k,
          headCid: h,
          workspace: "default",
          spectrum,
          announcedAt: new Date(nowMs - 5_000 + i * 10).toISOString(),
        }),
        nowMs,
      );
    }
    const remainingKeys = broker.listPeers(nowMs).map((p) => p.authorKeyId);
    expect(remainingKeys).toHaveLength(16);
    expect(remainingKeys).toContain(keyA.keyId);
    expect(remainingKeys).not.toContain(keyB.keyId);
  });

  it("complete CAR export/import still pins causally by default when all referenced blocks are present", () => {
    const src = new WitnessDagStore({ storeDir: null });
    const m = src.putMint(makeLegalMint("complete car mint", 600n));
    const s = src.appendSnapshot({ trigger: "genesis", mintCIDs: [m.cid] });
    const car = exportCarV1(src, { roots: [s.cid] }).carBytes;

    const dst = new WitnessDagStore({ storeDir: null });
    const res = importCarV1(dst, car);
    expect(res.pinnedHeadCid).not.toBeNull();
    expect(res.missingMintCids).toEqual([]);
    expect(res.missingPrevCids).toEqual([]);
    expect(dst.collectReachableMints().map((x) => x.cid)).toEqual([m.cid]);
  });

  it("AesaNodeApi.importBundle refuses to pin dangling snapshots with missing mints by default", () => {
    const keyB = generateAuthorKeyPair(undefined, "ed25519");
    const missingMintCid = computeCidV1(new TextEncoder().encode("bundle-missing-mint"), CODEC_RAW);
    const dangling = buildSignedSnapshot(
      {
        version: 1,
        trigger: "mint-close",
        workspace: "default",
        createdAt: "2026-12-20T10:05:00Z",
        prevCIDs: [],
        mintCIDs: [missingMintCid],
        spectrum: computeSpectralDigest([]),
        note: "dangling bundle",
      },
      keyB,
    );
    const dst = new WitnessDagStore({ storeDir: null });
    const api = new AesaNodeApi(dst);
    const imported = api.importBundle({
      version: 1,
      format: "aesa-dag-bundle-v1",
      headCid: dangling.cid,
      workspace: "default",
      snapshots: { [dangling.cid]: Buffer.from(dangling.bytes).toString("base64") },
      mints: {},
    });
    expect(imported.importedSnapshots).toBe(1);
    expect(imported.missingMintCids).toEqual([missingMintCid]);
    expect(imported.witnessSnapshotCid).toBeNull();
    expect(dst.getHeadCid()).toBeNull();
  });

  it("BlindWitnessRelay enforces blind media encryption on BOTH /v1/car and /v1/import and isolates multi-tenant vaults", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "aesa-relay-hardening-"));
    const rootSecret = new Uint8Array(32).fill(0x55);
    const { l402, xmr402 } = createLocalPaymentRails();
    const relay = new BlindWitnessRelay({
      rootDir: join(tmp, "relay"),
      rootSecret,
      rails: [l402, xmr402],
      requireEncryptedPayloads: true,
      publicReads: false,
      tiers: {
        ...DEFAULT_RELAY_TIERS,
        "pass-10mb": {
          ...DEFAULT_RELAY_TIERS["pass-10mb"],
          quotaBytes: 24 * 1024,
        },
      },
    });
    const server = relay.createServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const passFor = (vaultId: string, proofId: string, tierId: "pass-10mb" | "pass-100mb" = "pass-10mb") => {
      const tier =
        tierId === "pass-10mb"
          ? { ...DEFAULT_RELAY_TIERS["pass-10mb"], quotaBytes: 24 * 1024 }
          : DEFAULT_RELAY_TIERS["pass-100mb"];
      return `Bearer ${issueRelayBearerPass(rootSecret, {
        ok: true,
        rail: "l402",
        grantId: `g-${vaultId}-${proofId}`,
        vaultId,
        tier,
        quotaBytes: tier.quotaBytes,
        expiresAtMs: Date.now() + 3600_000,
        paymentProofId: proofId,
      })}`;
    };

    try {
      const authA = passFor("vault-alpha", "proof-a", "pass-100mb");
      const authB = passFor("vault-bravo", "proof-b", "pass-10mb");

      // 1. A pushes valid AENC encrypted media payload + pointer mint
      const keyA = generateVaultKey();
      const storeA = new WitnessDagStore({ storeDir: null });
      const sealedMediaA = sealPayload(new TextEncoder().encode("AENC encrypted legal PDF"), { key: keyA });
      const storedA = storeMediaPayload(storeA, {
        bytes: sealedMediaA,
        mimeType: "application/vnd.aesa.aenc",
        filename: "brief.aenc",
      });
      const placeA = modelLeafFromBytes(storedA.leafBytes);
      const hitA = findEraNear(placeA, 200n, { timeline: ROOT_TIMELINE })!;
      const mintA = storeA.putMint(createMint({ p: hitA.cell.p, place: placeA }));
      const snapA = storeA.appendSnapshot({ trigger: "mint-close", mintCIDs: [mintA.cid] });
      const carA = exportCarV1(storeA, { roots: [snapA.cid], includeMedia: true }).carBytes;

      const pushA = await fetch(`${baseUrl}/v/vault-alpha/v1/car`, {
        method: "POST",
        headers: { "content-type": "application/vnd.ipld.car", authorization: authA },
        body: carA,
      });
      expect(pushA.status).toBe(200);

      // 2. B tries to sneak plaintext media via POST /v1/car -> MUST be 422
      const plainStore = new WitnessDagStore({ storeDir: null });
      const plainMedia = storeMediaPayload(plainStore, {
        bytes: new TextEncoder().encode("PLAINTEXT MEDIA LEAK"),
        mimeType: "text/plain",
        filename: "leak.txt",
      });
      const placeP = modelLeafFromBytes(plainMedia.leafBytes);
      const hitP = findEraNear(placeP, 300n, { timeline: ROOT_TIMELINE })!;
      const mintP = plainStore.putMint(createMint({ p: hitP.cell.p, place: placeP }));
      const snapP = plainStore.appendSnapshot({ trigger: "mint-close", mintCIDs: [mintP.cid] });
      const plainCar = exportCarV1(plainStore, { roots: [snapP.cid], includeMedia: true }).carBytes;

      const leakCarRes = await fetch(`${baseUrl}/v/vault-bravo/v1/car`, {
        method: "POST",
        headers: { "content-type": "application/vnd.ipld.car", authorization: authB },
        body: plainCar,
      });
      expect(leakCarRes.status).toBe(422);

      // 3. B tries to sneak plaintext media via POST /v1/import (`body.media`) -> MUST be 422
      const leakBundleRes = await fetch(`${baseUrl}/v/vault-bravo/v1/import`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: authB },
        body: JSON.stringify({
          version: 1,
          format: "aesa-dag-bundle-v1",
          headCid: snapP.cid,
          workspace: "default",
          snapshots: { [snapP.cid]: Buffer.from(plainStore.getRawBlock(snapP.cid)!).toString("base64") },
          mints: { [mintP.cid]: Buffer.from(plainStore.getRawBlock(mintP.cid)!).toString("base64") },
          media: {
            [plainMedia.manifestCid]: Buffer.from(plainStore.getRawBlock(plainMedia.manifestCid)!).toString("base64"),
            [plainMedia.manifest.chunks[0]!]: Buffer.from(
              plainStore.getRawBlock(plainMedia.manifest.chunks[0]!)!,
            ).toString("base64"),
          },
        }),
      });
      expect(leakBundleRes.status).toBe(422);

      // 4. Cross-vault read/write & payment proof replay must be rejected with 402
      expect((await fetch(`${baseUrl}/v/vault-alpha/v1/car`, { headers: { authorization: authB } })).status).toBe(402);
      expect(
        (
          await fetch(`${baseUrl}/v/vault-charlie/quota`, {
            headers: { authorization: passFor("vault-charlie", "proof-a", "pass-10mb") },
          })
        ).status,
      ).toBe(402);

      // 5. Cold Observer C pulls vault-alpha cleanly and decrypts A's media intact
      const pullC = await fetch(`${baseUrl}/v/vault-alpha/v1/car`, { headers: { authorization: authA } });
      expect(pullC.status).toBe(200);
      const storeC = new WitnessDagStore({ storeDir: null });
      importCarV1(storeC, new Uint8Array(await pullC.arrayBuffer()));
      const cMints = storeC.collectReachableMints();
      expect(cMints).toHaveLength(1);
      const chunkC = storeC.getRawBlock(storedA.manifest.chunks[0]!)!;
      expect(new TextDecoder().decode(openPayload(chunkC, { key: keyA }))).toBe("AENC encrypted legal PDF");
      // Also confirm raw leaf bytes are indeed the 36-byte AESA pointer
      expect(bytesFromWord(cMints[0]!.mint.place.modelWord).slice(0, 4)).toEqual(
        new Uint8Array([0x41, 0x45, 0x53, 0x41]),
      );
    } finally {
      server.close();
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
