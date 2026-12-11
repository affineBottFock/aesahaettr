import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AesaNodeApi, createAesaApiServer } from "../../api/index.ts";
import { openAesaNode } from "../../index.ts";
import {
  CAR_V1_CONTENT_TYPE,
  WitnessDagStore,
  decodeCarV1,
  exportCarV1,
  importCarV1,
  loadMediaContent,
} from "../../storage/index.ts";
import {
  AesaP2pNode,
  pullCarFromIpfs,
  pushCarToKubo,
} from "../../transport/index.ts";
import { generateVaultKey } from "../../userland/index.ts";

function waitFor(
  predicate: () => boolean,
  timeoutMs = 8000,
  stepMs = 40,
): Promise<void> {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const check = () => {
      if (predicate()) return resolve();
      if (Date.now() - start > timeoutMs) {
        return reject(new Error(`Timed out waiting for condition after ${timeoutMs}ms`));
      }
      setTimeout(check, stepMs);
    };
    check();
  });
}

describe("Track 3 — Standard IPLD CAR v1, IPFS Bridge & Real libp2p GossipSub Mesh", () => {
  it("exports & imports a multi-snapshot + media + AEAD-encrypted Witness DAG via standard CAR v1 with full integrity verification", () => {
    const dirA = mkdtempSync(join(tmpdir(), "aesa-car-a-"));
    const dirB = mkdtempSync(join(tmpdir(), "aesa-car-b-"));
    try {
      const storeA = new WitnessDagStore({ storeDir: dirA, algorithm: "ml-dsa-44" });
      const apiA = new AesaNodeApi(storeA);
      const vaultKey = generateVaultKey();

      // Mint plaintext tokens + encrypted secret + binary media attachment
      apiA.mintCut({ text: "hello car world", profile: "aesa-cut-v1-default", modulus: 3, residue: 1 });
      apiA.mint({ text: "top-secret-car-vault", encryptKey: vaultKey, modulus: 3, residue: 1 });
      const mediaBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
      const mediaCut = apiA.mintCut({
        bytesBase64: Buffer.from(mediaBytes).toString("base64"),
        profile: "aesa-cut-v1-media",
        mimeType: "image/png",
        filename: "sample.png",
        modulus: 3,
        residue: 1,
      });

      const exported = exportCarV1(storeA, { includeMedia: true });
      expect(exported.roots.length).toBe(1);
      expect(exported.blockCount).toBeGreaterThanOrEqual(7); // 3 snaps + mints + manifest + chunk

      // Raw CAR v1 structure + CIDv1 multihash verification
      const decoded = decodeCarV1(exported.carBytes);
      expect(decoded.version).toBe(1);
      expect(decoded.roots).toEqual(exported.roots);
      expect(decoded.blocks.length).toBe(exported.blockCount);

      // Flipping a single byte in the CAR payload must fail multihash integrity check
      const corrupted = new Uint8Array(exported.carBytes);
      corrupted[corrupted.length - 1] = (corrupted[corrupted.length - 1] ?? 0) ^ 0x01;
      expect(() => decodeCarV1(corrupted)).toThrow(/integrity|Truncated|Unsupported/i);

      // Import into fresh Node B
      const storeB = new WitnessDagStore({ storeDir: dirB, algorithm: "ed25519" });
      const apiB = new AesaNodeApi(storeB);
      const imported = importCarV1(storeB, exported.carBytes, { pinCausal: true });
      expect(imported.importedSnapshots).toBe(3);
      expect(imported.importedMediaManifests).toBe(1);
      expect(imported.importedMediaChunks).toBe(1);
      expect(imported.pinnedHeadCid).not.toBeNull();
      expect(imported.equivocations.length).toBe(0);

      // Reconstruct binary media byte-for-byte on Node B
      const loadedMedia = loadMediaContent(storeB, mediaCut.manifestCid!);
      expect(loadedMedia).not.toBeNull();
      expect(Array.from(loadedMedia!.bytes)).toEqual(Array.from(mediaBytes));

      // Decrypt AEAD secret on Node B using vaultKey
      const decrypted = apiB.query({ decryptKey: vaultKey, textContains: "top-secret-car-vault" });
      expect(decrypted.mints.length).toBe(1);
    } finally {
      for (const d of [dirA, dirB]) {
        rmSync(d, { recursive: true, force: true });
        rmSync(`${d}-cache`, { recursive: true, force: true });
      }
    }
  });

  it("serves & accepts application/vnd.ipld.car over HTTP API and bridges Kubo RPC / trustless IPFS Gateway", async () => {
    const dirA = mkdtempSync(join(tmpdir(), "aesa-http-car-a-"));
    const dirB = mkdtempSync(join(tmpdir(), "aesa-http-car-b-"));
    const dirC = mkdtempSync(join(tmpdir(), "aesa-http-car-c-"));

    const apiA = new AesaNodeApi(new WitnessDagStore({ storeDir: dirA }));
    apiA.mintCut({ text: "ipfs gateway bridge payload", profile: "aesa-cut-v1-default" });

    // 1. Test /v1/export?format=car and /v1/import (application/vnd.ipld.car)
    const srvA = createAesaApiServer(apiA);
    const apiB = new AesaNodeApi(new WitnessDagStore({ storeDir: dirB }));
    const srvB = createAesaApiServer(apiB);

    // 2. Mock Kubo RPC + Trustless Gateway storing uploaded CARs by root CID
    const carVault = new Map<string, Uint8Array>();
    const mockIpfs = createServer(async (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (req.method === "POST" && url.pathname === "/api/v0/dag/import") {
        // Parse multipart body lightly to extract uploaded CAR bytes from form-data
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
        const raw = Buffer.concat(chunks);
        const ct = String(req.headers["content-type"] ?? "");
        const bMatch = /boundary=([^\s;]+)/.exec(ct);
        const boundary = bMatch ? `--${bMatch[1]}` : "";
        const headerEnd = raw.indexOf("\r\n\r\n");
        const tailIdx = raw.indexOf(`\r\n${boundary}--`);
        const carBuf = new Uint8Array(raw.subarray(headerEnd + 4, tailIdx));
        const dec = decodeCarV1(carBuf);
        for (const r of dec.roots) carVault.set(r, carBuf);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ Root: { Cid: { "/": dec.roots[0] } } }) + "\n");
        return;
      }
      if (req.method === "GET" && url.pathname.startsWith("/ipfs/")) {
        const cid = decodeURIComponent(url.pathname.slice("/ipfs/".length));
        const car = carVault.get(cid);
        if (!car) {
          res.writeHead(404);
          res.end("not found");
          return;
        }
        res.writeHead(200, { "content-type": CAR_V1_CONTENT_TYPE });
        res.end(Buffer.from(car));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    try {
      const portA = await new Promise<number>((r) => srvA.listen(0, "127.0.0.1", () => r((srvA.address() as AddressInfo).port)));
      const portB = await new Promise<number>((r) => srvB.listen(0, "127.0.0.1", () => r((srvB.address() as AddressInfo).port)));
      const portIpfs = await new Promise<number>((r) => mockIpfs.listen(0, "127.0.0.1", () => r((mockIpfs.address() as AddressInfo).port)));

      // HTTP CAR export -> HTTP CAR import
      const expRes = await fetch(`http://127.0.0.1:${portA}/v1/export?format=car`);
      expect(expRes.status).toBe(200);
      expect(expRes.headers.get("content-type")).toBe(CAR_V1_CONTENT_TYPE);
      const carBytes = new Uint8Array(await expRes.arrayBuffer());

      const impRes = await fetch(`http://127.0.0.1:${portB}/v1/import`, {
        method: "POST",
        headers: { "content-type": CAR_V1_CONTENT_TYPE },
        body: Buffer.from(carBytes),
      });
      expect(impRes.status).toBe(200);
      expect(apiB.query({ textContains: "gateway" }).mints.length).toBeGreaterThan(0);

      // Push CAR to Kubo RPC -> Pull CAR from Trustless IPFS Gateway into Node C
      const pushed = await pushCarToKubo(apiA.store, `http://127.0.0.1:${portIpfs}`);
      expect(pushed.roots.length).toBe(1);

      const storeC = new WitnessDagStore({ storeDir: dirC });
      const pulled = await pullCarFromIpfs(storeC, pushed.roots[0]!, {
        gatewayUrl: `http://127.0.0.1:${portIpfs}`,
      });
      expect(pulled.importedMints).toBeGreaterThan(0);
      expect(pulled.equivocations.length).toBe(0);
    } finally {
      await new Promise<void>((r) => srvA.close(() => r()));
      await new Promise<void>((r) => srvB.close(() => r()));
      await new Promise<void>((r) => mockIpfs.close(() => r()));
      for (const d of [dirA, dirB, dirC]) {
        rmSync(d, { recursive: true, force: true });
        rmSync(`${d}-cache`, { recursive: true, force: true });
      }
    }
  });

  it("discovers resonant peers over real libp2p TCP+Noise+Yamux+GossipSub, auto-syncs CAR v1 over direct stream, and propagates equivocation proofs to a 3rd node", async () => {
    const dirA = mkdtempSync(join(tmpdir(), "aesa-p2p-a-"));
    const dirB = mkdtempSync(join(tmpdir(), "aesa-p2p-b-"));
    const dirC = mkdtempSync(join(tmpdir(), "aesa-p2p-c-"));

    const nodeA = openAesaNode({
      storeDir: dirA,
      algorithm: "ed25519",
      p2p: { listenAddrs: ["/ip4/127.0.0.1/tcp/0"], enableMdns: false, autoSync: false },
    });
    const nodeB = openAesaNode({
      storeDir: dirB,
      algorithm: "ml-dsa-65",
      p2p: { listenAddrs: ["/ip4/127.0.0.1/tcp/0"], enableMdns: false, autoSync: true, minSimilarity: 0 },
    });
    const nodeC = openAesaNode({
      storeDir: dirC,
      algorithm: "ed25519",
      p2p: { listenAddrs: ["/ip4/127.0.0.1/tcp/0"], enableMdns: false, autoSync: false },
    });

    try {
      await nodeA.startP2p();
      await nodeB.startP2p();
      await nodeC.startP2p();

      // Wire mesh: B <-> A and C <-> B
      await nodeB.p2p.dial(nodeA.p2p.getMultiaddrs()[0]!);
      await nodeC.p2p.dial(nodeB.p2p.getMultiaddrs()[0]!);

      // Give GossipSub a short beat to exchange topic subscriptions
      await new Promise((r) => setTimeout(r, 350));

      // Node A mints CutProfile + binary media + AEAD-sealed payload, then broadcasts a SpectralBeacon over GossipSub
      const vaultKey = generateVaultKey();
      nodeA.api.mintCut({
        text: "real libp2p gossipsub car sync payload",
        profile: "aesa-cut-v1-default",
        modulus: 3,
        residue: 1,
      });
      nodeA.api.mint({
        text: "sealed-over-libp2p",
        encryptKey: vaultKey,
        modulus: 3,
        residue: 1,
      });

      const syncedEvents: number[] = [];
      nodeB.p2p.onSync(({ result }) => syncedEvents.push(result.importedMints));

      await nodeA.p2p.publishBeacon();

      // Wait for Node B to receive the beacon via GossipSub, open /aesa/v1/car-sync/1.0.0, and import!
      await waitFor(() => syncedEvents.length >= 1, 8000);

      expect(nodeB.p2p.status().beaconsReceived).toBeGreaterThanOrEqual(1);
      expect(nodeB.p2p.status().carSyncsCompleted).toBeGreaterThanOrEqual(1);
      expect(nodeA.p2p.status().carSyncsServed).toBeGreaterThanOrEqual(1);

      const qPlain = nodeB.api.query({ textContains: "gossipsub" });
      expect(qPlain.mints.length).toBeGreaterThan(0);

      const qSecret = nodeB.api.query({ decryptKey: vaultKey, textContains: "sealed-over-libp2p" });
      expect(qSecret.mints.length).toBe(1);

      // Equivocation propagation test:
      // Author A maliciously creates a conflicting fork using the same keypair on a parallel store
      const dirEvilA = mkdtempSync(join(tmpdir(), "aesa-p2p-evil-a-"));
      try {
        const evilStore = new WitnessDagStore({
          storeDir: dirEvilA,
          author: nodeA.store.getAuthor(), // same Ed25519 key!
        });
        const evilApi = new AesaNodeApi(evilStore);
        evilApi.mint({ text: "conflicting-double-history-branch" });
        const evilP2p = new AesaP2pNode(evilApi, {
          listenAddrs: ["/ip4/127.0.0.1/tcp/0"],
          enableMdns: false,
          autoSync: false,
        });
        await evilP2p.start();
        try {
          await nodeB.p2p.dial(evilP2p.getMultiaddrs()[0]!);
          await new Promise((r) => setTimeout(r, 300));

          const eqObservedOnC: string[] = [];
          nodeC.p2p.onEquivocation((proof) => eqObservedOnC.push(proof.authorKeyId));

          // Evil A broadcasts conflicting beacon -> B pulls CAR -> B detects equivocation -> B gossips proof to C!
          await evilP2p.publishBeacon();

          await waitFor(() => eqObservedOnC.length >= 1, 8000);
          expect(eqObservedOnC[0]).toBe(nodeA.store.getAuthor().keyId);
          expect(nodeB.store.detectEquivocation({ acrossWorkspaces: true }).length).toBeGreaterThan(0);
          expect(nodeC.p2p.status().equivocationsObserved.length).toBeGreaterThan(0);
        } finally {
          await evilP2p.stop();
        }
      } finally {
        rmSync(dirEvilA, { recursive: true, force: true });
        rmSync(`${dirEvilA}-cache`, { recursive: true, force: true });
      }
    } finally {
      await nodeC.p2p.stop();
      await nodeB.p2p.stop();
      await nodeA.p2p.stop();
      for (const d of [dirA, dirB, dirC]) {
        rmSync(d, { recursive: true, force: true });
        rmSync(`${d}-cache`, { recursive: true, force: true });
      }
    }
  }, 20_000);
});
