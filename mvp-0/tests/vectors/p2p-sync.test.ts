import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AesaNodeApi, createAesaApiServer } from "../../api/index.ts";
import {
  WitnessDagStore,
  buildSignedSnapshot,
  computeSpectralDigest,
} from "../../storage/index.ts";
import { modelLeafFromBytes } from "../../core/address/index.ts";
import { findEraNear } from "../../core/time/index.ts";
import { createMint } from "../../core/record/index.ts";

describe("M8 Phase 8D — Versioned REST/JSON-RPC API, `aesa` CLI & 2-Node Local Witness Sync", () => {
  it("runs mutual 2-node HTTP witness sync (Node A ↔ Node B), verifies JSON-RPC, and detects offline equivocation end-to-end", async () => {
    const dirA = mkdtempSync(join(tmpdir(), "aesa-peer-a-"));
    const dirB = mkdtempSync(join(tmpdir(), "aesa-peer-b-"));

    const storeA = new WitnessDagStore({ storeDir: dirA, algorithm: "ed25519" });
    const storeB = new WitnessDagStore({ storeDir: dirB, algorithm: "ml-dsa-44" });
    const apiA = new AesaNodeApi(storeA);
    const apiB = new AesaNodeApi(storeB);

    const srvA = createAesaApiServer(apiA);
    const srvB = createAesaApiServer(apiB);

    await new Promise<void>((r) => srvA.listen(0, "127.0.0.1", r));
    await new Promise<void>((r) => srvB.listen(0, "127.0.0.1", r));
    const urlA = `http://127.0.0.1:${(srvA.address() as AddressInfo).port}`;
    const urlB = `http://127.0.0.1:${(srvB.address() as AddressInfo).port}`;

    try {
      // 1. Node A mints via REST v1 on Alice's Prüfer lens ⟨3, 1|
      const mintAResp = await fetch(`${urlA}/v1/mint`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          text: "hello-from-A",
          modulus: "3",
          residue: "1",
          pStart: "2003",
          bases: [{ B0: "01", B1: "10", label: "P2" }],
        }),
      });
      expect(mintAResp.status).toBe(200);
      const mintAData = (await mintAResp.json()) as {
        mint: { cid: string; wireHex: string; p: string };
        snapshotCid: string;
      };
      expect(BigInt(mintAData.mint.p) % 3n).toBe(1n);

      // 2. Node B verifies Node A's raw wireHex via JSON-RPC 2.0
      const rpcResp = await fetch(`${urlB}/v1/rpc`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 42,
          method: "aesa.verify",
          params: { wireHex: mintAData.mint.wireHex, modulus: "3", residue: "1" },
        }),
      });
      const rpcJson = (await rpcResp.json()) as {
        id: number;
        result: { valid: boolean; decodedUtf8: string; inTimeline: boolean };
      };
      expect(rpcJson.id).toBe(42);
      expect(rpcJson.result.valid).toBe(true);
      expect(rpcJson.result.inTimeline).toBe(true);
      expect(rpcJson.result.decodedUtf8).toBe("hello-from-A");

      // 3. Node B mints its own molecule on Bob's Prüfer lens ⟨5, 2|
      await fetch(`${urlB}/v1/mint`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: "hello-from-B", modulus: "5", residue: "2", pStart: "3001" }),
      });

      // 4. Node B pulls & causally witnesses Node A over HTTP (/v1/sync/pull)
      const pullBResp = await fetch(`${urlB}/v1/sync/pull`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ peerUrl: urlA }),
      });
      const pullB = (await pullBResp.json()) as {
        importedMints: number;
        witnessSnapshotCid: string | null;
        spectralResonance: number | null;
        equivocations: unknown[];
      };
      expect(pullB.importedMints).toBe(1);
      expect(pullB.witnessSnapshotCid).not.toBeNull();
      expect(pullB.spectralResonance).not.toBeNull();
      expect(pullB.equivocations).toHaveLength(0);

      // 5. Node A pulls back from Node B -> mutual witnessing complete!
      const pullAResp = await fetch(`${urlA}/v1/sync/pull`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ peerUrl: urlB }),
      });
      const pullA = (await pullAResp.json()) as {
        importedMints: number;
        equivocations: unknown[];
      };
      expect(pullA.importedMints).toBe(1);
      expect(pullA.equivocations).toHaveLength(0);

      // Query Node B for all mints -> sees BOTH A and B!
      const queryB = (await (await fetch(`${urlB}/v1/query`)).json()) as {
        total: number;
        mints: Array<{ decodedUtf8: string }>;
      };
      expect(queryB.total).toBe(2);
      expect(queryB.mints.map((m) => m.decodedUtf8).sort()).toEqual([
        "hello-from-A",
        "hello-from-B",
      ]);

      // 6. Offline equivocation test: Author A secretly signs a conflicting history tip (dropping mintAData.snapshotCid)
      const evilPlace = modelLeafFromBytes(new TextEncoder().encode("evil-rewrite"));
      const evilEra = findEraNear(evilPlace, 4001n, { cellBits: 6 })!;
      const evilMint = createMint({ p: evilEra.cell.p, place: evilPlace });
      const evilRec = storeA.putMint(evilMint);
      const { cid: evilCid, bytes: evilBytes } = buildSignedSnapshot(
        {
          version: 1,
          trigger: "mint-close",
          workspace: "default",
          createdAt: new Date(Date.now() + 2000).toISOString(),
          prevCIDs: [], // <--- forged fork dropping mintAData.snapshotCid!
          mintCIDs: [evilRec.cid],
          spectrum: computeSpectralDigest([evilMint]),
          note: "conflicting rewrite by A",
        },
        storeA.getAuthor(),
      );

      // Import the conflicting bundle into Node B -> Node B immediately proves A equivocated!
      const evilBundle = {
        version: 1 as const,
        format: "aesa-dag-bundle-v1" as const,
        headCid: evilCid,
        workspace: "default",
        snapshots: { [evilCid]: Buffer.from(evilBytes).toString("base64") },
        mints: { [evilRec.cid]: Buffer.from(evilRec.wireBytes).toString("base64") },
      };
      const importRes = (await (
        await fetch(`${urlB}/v1/import`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(evilBundle),
        })
      ).json()) as { equivocations: Array<{ authorKeyId: string }> };

      expect(importRes.equivocations).toHaveLength(1);
      expect(importRes.equivocations[0]!.authorKeyId).toBe(storeA.getAuthor().keyId);
    } finally {
      srvA.close();
      srvB.close();
      rmSync(dirA, { recursive: true, force: true });
      rmSync(dirB, { recursive: true, force: true });
    }
  });

  it("executes headless `aesa` CLI commands (mint -> verify -> query -> export -> import)", () => {
    const dir1 = mkdtempSync(join(tmpdir(), "aesa-cli-1-"));
    const dir2 = mkdtempSync(join(tmpdir(), "aesa-cli-2-"));
    const bundleFile = join(dir1, "export.json");
    const cliPath = join(process.cwd(), "cli", "aesa.ts");

    const runCli = (args: string[]) => {
      const out = execFileSync("node", ["--experimental-strip-types", cliPath, ...args], {
        encoding: "utf8",
      });
      return JSON.parse(out);
    };

    try {
      const minted = runCli([
        "mint",
        "cli-molecule",
        "--p",
        "1009",
        "--modulus",
        "3",
        "--residue",
        "1",
        "--base",
        "01:10:P2",
        "--store",
        dir1,
      ]);
      expect(minted.mint.decodedUtf8).toBe("cli-molecule");
      expect(minted.mint.consistent).toBe(true);

      const verified = runCli([
        "verify",
        minted.mint.wireHex,
        "--modulus",
        "3",
        "--residue",
        "1",
        "--store",
        dir1,
      ]);
      expect(verified.valid).toBe(true);
      expect(verified.decodedUtf8).toBe("cli-molecule");

      const exported = runCli(["export", "--out", bundleFile, "--store", dir1]);
      expect(exported.mints).toBe(1);

      const imported = runCli(["import", bundleFile, "--store", dir2]);
      expect(imported.importedMints).toBe(1);
      expect(imported.equivocations).toHaveLength(0);

      const queried = runCli(["query", "--modulus", "3", "--residue", "1", "--store", dir2]);
      expect(queried.total).toBe(1);
      expect(queried.mints[0].decodedUtf8).toBe("cli-molecule");
    } finally {
      rmSync(dir1, { recursive: true, force: true });
      rmSync(dir2, { recursive: true, force: true });
    }
  });
});
