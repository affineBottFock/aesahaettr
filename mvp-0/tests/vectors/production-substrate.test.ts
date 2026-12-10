/**
 * Production storage hardening, true incremental delta sync, media replication,
 * Bearer auth / CORS guardrails, and CLI parity (`cut`, `frame`, `export --format 0x84`).
 */

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  AesaNodeApi,
  createAesaApiServer,
  decodeRelativeMintStream,
} from "../../api/index.ts";
import { modelLeafFromBytes } from "../../core/address/index.ts";
import { createMint, serializeMint } from "../../core/record/index.ts";
import { findEraNear } from "../../core/time/index.ts";
import { alphabetFromRootPair } from "../../core/tuning/index.ts";
import { openAesaNode } from "../../index.ts";
import { WitnessDagStore, loadMediaContent } from "../../storage/index.ts";

describe("Production substrate: storage batching, incremental delta sync, media replication & server guardrails", () => {
  it("batches hundreds of putMint writes into a single atomic heads.json flush and reloads cleanly", () => {
    const dir = mkdtempSync(join(tmpdir(), "aesa-batch-"));
    try {
      const store = new WitnessDagStore({ storeDir: dir });
      const t0 = performance.now();
      const snap = store.withIndexBatch(() => {
        const cids: string[] = [];
        let cursor = 1009n;
        for (let i = 0; i < 150; i++) {
          const place = modelLeafFromBytes(new TextEncoder().encode(`tok-${i}`));
          const era = findEraNear(place, cursor, { cellBits: 6 })!;
          const m = createMint({ p: era.cell.p, place });
          cids.push(store.putMint(serializeMint(m), { label: `tok-${i}` }).cid);
          cursor = era.cell.p + 1n;
        }
        return store.appendSnapshot({ trigger: "mint-close", mintCIDs: cids, note: "batch-150" });
      });
      const elapsedMs = performance.now() - t0;

      expect(snap.snapshot.mintCIDs).toHaveLength(150);
      expect(elapsedMs).toBeLessThan(1500);

      // Reopen from disk — atomic heads.json + atomic blocks are intact
      const reopened = new WitnessDagStore({ storeDir: dir });
      expect(reopened.collectReachableMints()).toHaveLength(150);
      expect(reopened.getSummary().totalMints).toBe(150);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("performs true incremental delta sync (since + short-circuit skip) AND replicates media manifests/chunks over /v1", async () => {
    const dirA = mkdtempSync(join(tmpdir(), "aesa-inc-a-"));
    const dirB = mkdtempSync(join(tmpdir(), "aesa-inc-b-"));
    const token = "secret-sync-token-42";

    const storeA = new WitnessDagStore({ storeDir: dirA });
    const storeB = new WitnessDagStore({ storeDir: dirB });
    const apiA = new AesaNodeApi(storeA);
    const apiB = new AesaNodeApi(storeB);

    const srvA = createAesaApiServer(apiA, { bearerToken: token, corsOrigin: "*" });
    await new Promise<void>((r) => srvA.listen(0, "127.0.0.1", r));
    const urlA = `http://127.0.0.1:${(srvA.address() as AddressInfo).port}`;

    try {
      // 1. Guardrails: /v1/health stays public, /v1/query requires Bearer token, CORS headers present
      const healthRes = await fetch(`${urlA}/v1/health`);
      expect(healthRes.status).toBe(200);
      expect(healthRes.headers.get("access-control-allow-origin")).toBe("*");

      const unauthRes = await fetch(`${urlA}/v1/query`);
      expect(unauthRes.status).toBe(401);

      const authRes = await fetch(`${urlA}/v1/query`, {
        headers: { authorization: `Bearer ${token}` },
      });
      expect(authRes.status).toBe(200);

      // 2. Node A mints a text molecule AND a binary media pointer leaf (via CutProfile media)
      apiA.mint({ text: "initial-msg", pStart: "1009" });
      const payload = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
      const mediaMint = apiA.mintCut({
        profile: "aesa-cut-v1-media",
        bytesBase64: Buffer.from(payload).toString("base64"),
        filename: "sample.png",
        mimeType: "image/png",
        pStart: "2003",
      });
      expect(mediaMint.manifestCid).toBeTruthy();

      // 3. Verify GET /v1/media/:cid serves verified raw bytes on Node A
      const mediaResp = await fetch(`${urlA}/v1/media/${mediaMint.manifestCid}`, {
        headers: { authorization: `Bearer ${token}` },
      });
      expect(mediaResp.status).toBe(200);
      expect(mediaResp.headers.get("content-type")).toBe("image/png");
      expect(new Uint8Array(await mediaResp.arrayBuffer())).toEqual(payload);

      // 4. First sync: Node B pulls from Node A -> receives mints AND media manifest + chunk blocks!
      const sync1 = await apiB.syncPullFromPeer(urlA, { bearerToken: token });
      expect(sync1.skipped).toBe(false);
      expect(sync1.sinceCid).toBeNull();
      expect(sync1.importedMints).toBe(2);
      expect(sync1.importedMediaBlocks).toBeGreaterThanOrEqual(2); // manifest + 1 chunk

      // Node B can now verify & load the full binary media locally with zero dangling pointers!
      const replicatedMedia = loadMediaContent(storeB, mediaMint.manifestCid!);
      expect(replicatedMedia).not.toBeNull();
      expect(replicatedMedia!.bytes).toEqual(payload);
      expect(replicatedMedia!.manifest.filename).toBe("sample.png");

      // 5. Repeat sync with NO new commits on A -> short-circuits with 0 export pages!
      const sync2 = await apiB.syncPullFromPeer(urlA, { bearerToken: token });
      expect(sync2.skipped).toBe(true);
      expect(sync2.pagesFetched).toBe(0);
      expect(sync2.importedMints).toBe(0);
      expect(sync2.importedSnapshots).toBe(0);

      // 6. Node A mints ONE new message -> Node B syncs with `?since=<commonAncestor>` pulling ONLY the delta!
      const snapBefore = storeA.getHeadCid()!;
      apiA.mint({ text: "delta-only-msg", pStart: "4001" });

      const seenUrls: string[] = [];
      const sync3 = await apiB.syncPullFromPeer(urlA, {
        bearerToken: token,
        fetchFn: async (input, init) => {
          const u = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
          seenUrls.push(u);
          return fetch(input, init);
        },
      });

      expect(sync3.skipped).toBe(false);
      expect(sync3.sinceCid).toBe(snapBefore);
      expect(sync3.importedMints).toBe(1);
      expect(sync3.importedSnapshots).toBe(1);
      const exportUrl = seenUrls.find((u) => u.includes("/v1/export"));
      expect(exportUrl).toContain(`since=${snapBefore}`);

      const qB = apiB.query();
      expect(qB.total).toBe(3);
      expect(qB.mints.some((m) => m.decodedUtf8 === "delta-only-msg")).toBe(true);
    } finally {
      await new Promise<void>((r) => srvA.close(() => r()));
      rmSync(dirA, { recursive: true, force: true });
      rmSync(dirB, { recursive: true, force: true });
    }
  });

  it("supports `aesa cut`, `aesa frame`, and `aesa export --format 0x84` via CLI", () => {
    const dir = mkdtempSync(join(tmpdir(), "aesa-cli-cut-"));
    const streamOut = join(dir, "frame.0x84");
    const cliPath = join(process.cwd(), "cli", "aesa.ts");
    const runCli = (args: string[]) =>
      JSON.parse(
        execFileSync("node", ["--experimental-strip-types", cliPath, ...args], {
          encoding: "utf8",
        }),
      );

    try {
      const cutRes = runCli([
        "cut",
        "hello brave world",
        "--profile",
        "aesa-cut-v1-default",
        "--base",
        "01:10:P2",
        "--store",
        dir,
      ]);
      expect(cutRes.profileId).toBe("aesa-cut-v1-default");
      expect(cutRes.mints.length).toBe(3);

      const frameRes = runCli(["frame", "--store", dir]);
      expect(frameRes.plan.portals).toHaveLength(1);
      expect(frameRes.plan.portals[0].descendantCount).toBe(3);

      const expRes = runCli([
        "export",
        "--format",
        "0x84",
        "--base",
        "01:10:P2",
        "--out",
        streamOut,
        "--store",
        dir,
      ]);
      expect(expRes.format).toBe("0x84");
      expect(expRes.count).toBe(3);

      const raw = new Uint8Array(readFileSync(streamOut));
      const decoded = decodeRelativeMintStream(raw, [alphabetFromRootPair("01", "10")]);
      expect(decoded.mints).toHaveLength(3);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("embeds cleanly via `openAesaNode()` SDK entry point", async () => {
    const nodeA = openAesaNode();
    const nodeB = openAesaNode();
    nodeA.api.mintCut({ text: "embedded sdk test" });

    const listener = await nodeA.listen({ bearerToken: "sdk-tok" });
    try {
      const synced = await nodeB.api.syncPullFromPeer(listener.url, { bearerToken: "sdk-tok" });
      expect(synced.importedMints).toBe(3);
      expect(nodeB.api.query().total).toBe(3);
    } finally {
      await listener.close();
    }
  });
});
