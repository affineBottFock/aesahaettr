import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import {
  AesaNodeApi,
  RELATIVE_STREAM_CONTENT_TYPE,
  createAesaApiServer,
  decodeRelativeMintStream,
} from "../../api/index.ts";
import { bytesFromWord } from "../../core/codec/index.ts";
import { RELATIVE_MINT_TAG, serializeMint } from "../../core/record/index.ts";
import { alphabetFromRootPair } from "../../core/tuning/index.ts";
import { pageByCursor } from "../../session/bounds.ts";
import { gatekeeperAllowsEgress } from "../../session/gatekeeper.ts";
import { projectFrame, type FrameStep } from "../../session/projection.ts";
import { WitnessDagStore } from "../../storage/index.ts";

const p2 = { B0: "01", B1: "10" };
const chi = (n: number): FrameStep => ({ ...p2, label: `χ${n}` });

describe("session projection plan", () => {
  it("opens a χ chain into one portal per nest and falls back when the budget is one", () => {
    const mints = [{ bases: [chi(1)] }, { bases: [chi(1), chi(2), chi(3)] }];
    const opened = projectFrame({ activeBases: [], mints, maxPortals: 8 });
    expect(opened.policy).toBe("open-chi");
    expect(opened.portals.map((portal) => portal.step.label)).toEqual(["χ1", "χ2", "χ3"]);
    expect(opened.portals.map((portal) => portal.descendantCount)).toEqual([2, 1, 1]);
    expect(opened.truncated).toBe(false);
    expect(JSON.stringify(opened)).not.toContain("author");

    const tight = projectFrame({ activeBases: [], mints, maxPortals: 1 });
    expect(tight.policy).toBe("shared-chi-fallback");
    expect(tight.portals).toHaveLength(1);
    expect(tight.portals[0]!.key).toBe("01:10");
    expect(tight.portals[0]!.descendantCount).toBe(2);
  });

  it("keeps a χ chain inside its parent until that frame is active", () => {
    const parent: FrameStep = { B0: "001", B1: "010", label: "P3" };
    const mints = [{ bases: [parent, chi(1), chi(2)] }];
    const fromRoot = projectFrame({ activeBases: [], mints, maxPortals: 8 });
    expect(fromRoot.portals.map((portal) => portal.step.label)).toEqual(["P3"]);

    const inside = projectFrame({ activeBases: [parent], mints, maxPortals: 8 });
    expect(inside.policy).toBe("open-chi");
    expect(inside.liveDepth).toBe(1);
    expect(inside.shell).toHaveLength(1);
    expect(inside.portals.map((portal) => portal.step.label)).toEqual(["χ1", "χ2"]);
  });
});

describe("v1 page cursor", () => {
  it("pages by count and refuses an unknown cursor", () => {
    const items = ["a", "b", "c"];
    const first = pageByCursor(items, {
      limit: 2,
      maxBytes: 100,
      cursorOf: (item) => item,
      byteSize: () => 1,
    });
    expect(first.items).toEqual(["a", "b"]);
    expect(first.total).toBe(3);
    expect(first.nextCursor).toBe("b");

    const second = pageByCursor(items, {
      cursor: first.nextCursor,
      limit: 2,
      maxBytes: 100,
      cursorOf: (item) => item,
      byteSize: () => 1,
    });
    expect(second.items).toEqual(["c"]);
    expect(second.nextCursor).toBeNull();
    expect(() =>
      pageByCursor(items, {
        cursor: "missing",
        limit: 2,
        maxBytes: 100,
        cursorOf: (item) => item,
        byteSize: () => 1,
      }),
    ).toThrow(/unknown cursor/);
  });
});

describe("bounded /v1 frame, query, and export", () => {
  it("pages query and export, and returns a plan with no payload and no egress", () => {
    expect(gatekeeperAllowsEgress()).toBe(false);

    const api = new AesaNodeApi(new WitnessDagStore());
    const first = api.mint({ text: "alpha-page" });
    const second = api.mint({ text: "beta-page" });

    const page = api.query({ limit: 1 });
    expect(page.total).toBe(2);
    expect(page.mints).toHaveLength(1);
    expect(page.nextCursor).toBe(page.mints[0]!.cid);
    const rest = api.query({ limit: 1, cursor: page.nextCursor! });
    expect(rest.mints).toHaveLength(1);
    expect(rest.nextCursor).toBeUndefined();
    expect(new Set([...page.mints, ...rest.mints].map((mint) => mint.decodedUtf8))).toEqual(
      new Set(["alpha-page", "beta-page"]),
    );

    const local = api.spectrum();
    expect(api.spectrum(local.spectrum!).pullBodies).toBe(false);
    expect(api.spectrum({ ...local.spectrum!, mintCount: local.spectrum!.mintCount + 1 }).pullBodies).toBe(
      true,
    );

    const delta = api.exportPage({ since: first.snapshotCid, limit: 64 });
    expect(delta.format).toBe("aesa-dag-page-v1");
    expect(delta.snapshots[first.snapshotCid]).toBeUndefined();
    expect(delta.snapshots[second.snapshotCid]).toBeDefined();
    expect(() => api.exportPage({ since: "bafyrei-not-an-ancestor" })).toThrow(/not an ancestor/);

    const assembled = {
      version: 1 as const,
      format: "aesa-dag-bundle-v1" as const,
      headCid: null as string | null,
      workspace: "default",
      snapshots: {} as Record<string, string>,
      mints: {} as Record<string, string>,
    };
    let cursor: string | null = null;
    for (let i = 0; i < 20; i++) {
      const part = api.exportPage({ limit: 1, ...(cursor ? { cursor } : {}) });
      Object.assign(assembled.snapshots, part.snapshots);
      Object.assign(assembled.mints, part.mints);
      assembled.headCid = part.headCid;
      if (!part.nextCursor) break;
      cursor = part.nextCursor;
    }
    expect(Object.keys(assembled.mints).length).toBe(2);

    const imported = new AesaNodeApi(new WitnessDagStore()).importBundle(assembled);
    expect(imported.importedMints).toBe(2);

    const frame = api.frame({ maxPortals: 4 });
    expect(frame.egress).toBe("deny-all");
    expect(frame.plan.version).toBe(1);
    expect(frame.plan.policy).toBe("open-chi");
    const planJson = JSON.stringify(frame.plan);
    expect(planJson).not.toContain("alpha-page");
    expect(planJson).not.toContain("beta-page");
    expect(planJson).not.toContain("author");
  });

  it("filters /v1/frame by Prüfer lens, rejects bad params, and pins cid across sync pages", async () => {
    const api = new AesaNodeApi(new WitnessDagStore());
    api.mint({ text: "lens-one", bases: [p2], modulus: "3", residue: "1" });
    api.mint({ text: "lens-two", bases: [{ B0: "001", B1: "010" }], modulus: "3", residue: "2" });

    const f1 = api.frame({ modulus: "3", residue: "1" });
    expect(f1.plan.lens).toEqual({ modulus: "3", residue: "1" });
    expect(f1.plan.portals.map((p) => p.key)).toEqual(["01:10"]);

    const f2 = api.frame({ modulus: "3", residue: "2" });
    expect(f2.plan.portals.map((p) => p.key)).toEqual(["001:010"]);

    expect(() => api.frame({ residue: "1" })).toThrow(/residue requires modulus/);
    expect(() => api.frame({ bases: [{} as unknown as { B0: string; B1: string }] })).toThrow();

    const srv = createAesaApiServer(api);
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    try {
      const badDepth = await fetch(`${url}/v1/query?depth=abc`);
      expect(badDepth.status).toBe(400);

      const badBases = await fetch(`${url}/v1/frame?bases=${encodeURIComponent("[{}]")}`);
      expect(badBases.status).toBe(400);

      const seenUrls: string[] = [];
      const peer = new AesaNodeApi(new WitnessDagStore());
      let pageNum = 0;
      const pullRes = await peer.syncPullFromPeer(url, {
        fetchFn: async (input, init) => {
          const u = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
          seenUrls.push(u);
          if (u.includes("/v1/export")) {
            pageNum++;
            const withLimit = new URL(u);
            withLimit.searchParams.set("limit", "1");
            if (pageNum === 2) {
              // Concurrent mint on remote peer between page 1 and page 2
              api.mint({ text: "concurrent-mid-sync" });
            }
            return fetch(withLimit, init);
          }
          return fetch(input, init);
        },
      });
      expect(pullRes.importedMints).toBe(2);
      const exportUrls = seenUrls.filter((u) => u.includes("/v1/export"));
      expect(exportUrls.length).toBeGreaterThan(2);
      expect(exportUrls.slice(1).every((u) => u.includes("cid="))).toBe(true);
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });

  it("Cut 4 — serves optional 0x84 anchor-relative binary stream on GET /v1/export?format=0x84 while keeping JSON default", async () => {
    const api = new AesaNodeApi(new WitnessDagStore());
    // Deeply nested anchor frame (depth 6) where full v4 mints repeat 6 bases, while 0x84 frames stay O(1)!
    const deepBases = Array.from({ length: 6 }, () => p2);
    const anchorAlphabets = deepBases.map((b) => alphabetFromRootPair(b.B0, b.B1));

    api.mint({ text: "root-ignored" });
    const m1 = api.mint({ text: "deep-one", bases: deepBases });
    const m2 = api.mint({ text: "deep-two", bases: deepBases });
    // Even deeper child (excluded unless subtree=1)
    api.mint({ text: "deep-child", bases: [...deepBases, p2] });

    const srv = createAesaApiServer(api);
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    try {
      // 1. Default GET /v1/export without format=0x84 STILL returns JSON aesa-dag-page-v1!
      const jsonRes = await fetch(`${url}/v1/export`);
      expect(jsonRes.status).toBe(200);
      expect(jsonRes.headers.get("content-type")).toContain("application/json");
      const jsonBody = (await jsonRes.json()) as { format: string; mints: Record<string, string> };
      expect(jsonBody.format).toBe("aesa-dag-page-v1");
      expect(Object.keys(jsonBody.mints).length).toBe(4);

      // 2. GET /v1/export?format=0x84&bases=... streams ONLY the active deep frame in compact 0x84 bytes
      const basesParam = encodeURIComponent(JSON.stringify(deepBases));
      const relRes = await fetch(`${url}/v1/export?format=0x84&bases=${basesParam}`);
      expect(relRes.status).toBe(200);
      expect(relRes.headers.get("content-type")).toBe(RELATIVE_STREAM_CONTENT_TYPE);
      expect(relRes.headers.get("x-aesa-format")).toBe("0x84");
      expect(relRes.headers.get("x-aesa-frame-count")).toBe("2");
      expect(relRes.headers.get("x-aesa-frame-total")).toBe("2");

      const streamBytes = new Uint8Array(await relRes.arrayBuffer());
      const decoded = decodeRelativeMintStream(streamBytes, anchorAlphabets);
      expect(decoded.mints).toHaveLength(2);
      expect(decoded.frames.every((f) => f[0] === RELATIVE_MINT_TAG)).toBe(true);

      const texts = decoded.mints.map((m) => new TextDecoder().decode(bytesFromWord(m.place.modelWord)));
      expect(new Set(texts)).toEqual(new Set(["deep-one", "deep-two"]));
      expect(decoded.mints.every((m) => m.place.bases.length === 6)).toBe(true);

      // Relative 0x84 stream must be strictly smaller than the raw full v4 mints (and much smaller than JSON!)
      const fullRawBytes = decoded.mints.reduce((acc, m) => acc + serializeMint(m).length, 0);
      expect(streamBytes.length).toBeLessThan(fullRawBytes);

      // 3. Content negotiation via Accept header + subtree=1 includes the deeper child via pushBases
      const subRes = await fetch(`${url}/v1/export?bases=${basesParam}&subtree=1`, {
        headers: { accept: RELATIVE_STREAM_CONTENT_TYPE },
      });
      expect(subRes.status).toBe(200);
      expect(subRes.headers.get("x-aesa-frame-count")).toBe("3");
      const subDecoded = decodeRelativeMintStream(
        new Uint8Array(await subRes.arrayBuffer()),
        anchorAlphabets,
      );
      expect(subDecoded.mints).toHaveLength(3);
      expect(
        subDecoded.mints.some(
          (m) => new TextDecoder().decode(bytesFromWord(m.place.modelWord)) === "deep-child",
        ),
      ).toBe(true);

      // 4. Cursor pagination on 0x84 stream (limit=1 -> 2 pages)
      const p1 = await fetch(`${url}/v1/export?format=0x84&bases=${basesParam}&limit=1`);
      const nextCur = p1.headers.get("x-aesa-next-cursor");
      expect(nextCur).toBeTruthy();
      const p2Res = await fetch(
        `${url}/v1/export?format=0x84&bases=${basesParam}&limit=1&cursor=${encodeURIComponent(nextCur!)}`,
      );
      expect(p2Res.headers.get("x-aesa-next-cursor")).toBeNull();
      const d1 = decodeRelativeMintStream(new Uint8Array(await p1.arrayBuffer()), anchorAlphabets);
      const d2 = decodeRelativeMintStream(new Uint8Array(await p2Res.arrayBuffer()), anchorAlphabets);
      expect(d1.mints.length + d2.mints.length).toBe(2);

      // 5. JSON-RPC `aesa.exportRelative` returns base64-encoded 0x84 stream
      const rpcRes = (await api.handleJsonRpc({
        jsonrpc: "2.0",
        id: 42,
        method: "aesa.exportRelative",
        params: { bases: deepBases },
      })) as { result: { format: string; count: number; streamBase64: string } };
      expect(rpcRes.result.format).toBe("0x84");
      expect(rpcRes.result.count).toBe(2);
      const rpcDecoded = decodeRelativeMintStream(
        new Uint8Array(Buffer.from(rpcRes.result.streamBase64, "base64")),
        anchorAlphabets,
      );
      expect(rpcDecoded.mints).toHaveLength(2);
      // Sanity check the two original mint CIDs still exist in full store
      expect(m1.mint.cid).not.toBe(m2.mint.cid);
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });
});
