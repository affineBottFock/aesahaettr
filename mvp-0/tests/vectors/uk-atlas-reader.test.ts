import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import { BrowserWitnessDagStore } from '../../view/browser-store.ts';
import { buildCivicActYearSpecs } from '../../view/civic-sky.ts';
import { mintAndLandPlace } from '../../view/scene.ts';
import { ROOT_TIMELINE } from '../../core/time/index.ts';

import {
  CANONICAL_UK_TYPE_ORDER,
  emitUkFederatedCatalog,
  emitUkShardedAtlas,
  getCanonicalUkTypeStep,
} from "../../civic/atlas-emitter.ts";
import { CivicAtlasSession, decodeCarV1BrowserSafe } from "../../civic/atlas-reader.ts";
import { verifySectionReceiptCar } from "../../civic/receipt.ts";
import { encodeCarV1 } from "../../storage/car.ts";

const cli = fileURLToPath(new URL("../../scripts/query-uk.mjs", import.meta.url));

function query(atlas: string, args: string[], status = 0) {
  const result = spawnSync(process.execPath, [cli, ...args, "--atlas", atlas, "--json"], { encoding: "utf8" });
  expect(result.status, result.stderr || result.stdout).toBe(status);
  if (status !== 0) expect(result.stdout).toBe("");
  return JSON.parse(status === 0 ? result.stdout : result.stderr);
}

function makeXml(year: number, num: number, title: string, body: string, cites = "ukpga/1998/42"): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<Legislation xmlns="http://www.legislation.gov.uk/namespaces/legislation"
  DocumentURI="http://www.legislation.gov.uk/ukpga/${year}/${num}"
  IdURI="http://www.legislation.gov.uk/id/ukpga/${year}/${num}"
  NumberOfProvisions="1" RestrictExtent="E+W+S+N.I." RestrictStartDate="${year}-01-01">
  <ukm:Metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dct="http://purl.org/dc/terms/" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:ukm="http://www.legislation.gov.uk/namespaces/metadata">
    <dc:title>${title}</dc:title>
    <ukm:PrimaryMetadata>
      <ukm:DocumentClassification><ukm:DocumentStatus Value="revised"/></ukm:DocumentClassification>
      <ukm:Year Value="${year}"/><ukm:Number Value="${num}"/>
    </ukm:PrimaryMetadata>
  </ukm:Metadata>
  <Primary><Body>
    <P1group><Title>Duty of transparency</Title>
      <P1 id="section-1"><Pnumber>1</Pnumber><P1para><P2 id="section-1-1"><Pnumber>1</Pnumber><P2para>
        <Text>${body} Subject to <Citation URI="http://www.legislation.gov.uk/id/${cites}">Cited Act</Citation>.</Text>
      </P2para></P2></P1para></P1>
    </P1group>
  </Body></Primary>
</Legislation>`;
}

describe("civic/atlas-reader headless query, graph & surgical receipt CAR", () => {
  describe("single-corpus observations", () => {
    const fixture = it.extend<{ atlas: { tmp: string; outDir: string; session: CivicAtlasSession } }>({
      atlas: async ({}, use) => {
        const tmp = mkdtempSync(join(tmpdir(), "aesa-uk-reader-"));
        try {
          await use(await emitFixture(tmp));
        } finally {
          rmSync(tmp, { recursive: true, force: true });
        }
      },
    });

    async function emitFixture(tmp: string) {
      const inDir = join(tmp, "in");
      const outDir = join(tmp, "atlas");
      mkdirSync(join(inDir, "raw", "ukpga", "2024"), { recursive: true });
      mkdirSync(join(inDir, "raw", "ukpga", "1998"), { recursive: true });

      const xml98 = Buffer.from(
        makeXml(1998, 42, "Human Rights Act 1998", "Public authorities must act compatibly with Convention rights.", "ukpga/1688/2"),
        "utf8",
      );
      const xml24 = Buffer.from(
        makeXml(2024, 99, "Civic Audit Transparency Act 2024", "Every municipal council must publish verifiable cryptographic audit receipts.", "ukpga/1998/42"),
        "utf8",
      );

      const xmlEnacted = Buffer.from(
        makeXml(2024, 99, "Civic Audit Transparency Act 2024", "Every council must publish a report.")
          .replace('Value="revised"', 'Value="final"'),
      );
      writeFileSync(join(inDir, "raw/ukpga/2024/enacted.xml.gz"), gzipSync(xmlEnacted));
      writeFileSync(join(inDir, "raw/ukpga/1998/ukpga_1998_42.xml.gz"), gzipSync(xml98));
      writeFileSync(join(inDir, "raw/ukpga/2024/ukpga_2024_99.xml.gz"), gzipSync(xml24));

      writeFileSync(
        join(inDir, "provenance.jsonl"),
        [
          JSON.stringify({
            idPath: "ukpga/1998/42",
            slug: "ukpga_1998_42",
            type: "ukpga",
            year: 1998,
            number: "42",
            title: "Human Rights Act 1998",
            variant: "revised",
            status: "ok",
            sourceUrl: "https://www.legislation.gov.uk/ukpga/1998/42/data.xml",
            localRelPath: "raw/ukpga/1998/ukpga_1998_42.xml.gz",
            rawXmlSha256: createHash("sha256").update(xml98).digest("hex"),
            rawXmlBytes: xml98.byteLength,
            storedBytes: 100,
            httpStatus: 200,
            lastModified: null,
            etag: null,
            feedUpdated: "2024-01-01T00:00:00Z",
            fetchedAt: "2026-12-13T23:00:00Z",
          }),
          JSON.stringify({
            idPath: "ukpga/2024/99",
            slug: "ukpga_2024_99", type: "ukpga", year: 2024, number: "99",
            title: "Civic Audit Transparency Act 2024", variant: "enacted", status: "ok",
            sourceUrl: "https://www.legislation.gov.uk/ukpga/2024/99/enacted/data.xml",
            localRelPath: "raw/ukpga/2024/enacted.xml.gz",
            rawXmlSha256: createHash("sha256").update(xmlEnacted).digest("hex"),
            rawXmlBytes: xmlEnacted.byteLength, storedBytes: 100, httpStatus: 200,
            lastModified: null, etag: null, feedUpdated: "2024-06-01T00:00:00Z",
            fetchedAt: "2026-12-12T23:00:00Z",
          }),
          JSON.stringify({
            idPath: "ukpga/2024/99",
            slug: "ukpga_2024_99",
            type: "ukpga",
            year: 2024,
            number: "99",
            title: "Civic Audit Transparency Act 2024",
            variant: "revised",
            status: "ok",
            sourceUrl: "https://www.legislation.gov.uk/ukpga/2024/99/data.xml",
            localRelPath: "raw/ukpga/2024/ukpga_2024_99.xml.gz",
            rawXmlSha256: createHash("sha256").update(xml24).digest("hex"),
            rawXmlBytes: xml24.byteLength,
            storedBytes: 100,
            httpStatus: 200,
            lastModified: null,
            etag: null,
            feedUpdated: "2024-06-01T00:00:00Z",
            fetchedAt: "2026-12-13T23:00:00Z",
          }),
        ].join("\n") + "\n",
      );

      const emitted = emitUkShardedAtlas({
        inDir,
        outDir,
        types: ["ukpga"],
        deterministicTime: "2026-12-13T23:00:00Z",
      });

      const session = await CivicAtlasSession.fromIndexCarBytes(
        new Uint8Array(readFileSync(emitted.indexCarPath)),
      );

      return { tmp, outDir, session };
    }

    fixture('keeps the mounted UK sky through worker navigation, swarm imports, pull and pin', async ({ atlas }) => {
      // Drive the actual worker message handler with a disposable in-memory DAG and local fixture CARs.
      const { session, outDir } = atlas;
      const act = session.getActEntry('ukpga/2024/99')!;
      const baseSpecs = buildCivicActYearSpecs(act);
      const peer = new BrowserWitnessDagStore();
      await peer.init();
      const packet = (text: string) => mintAndLandPlace({ presetId: 'root', timeline: ROOT_TIMELINE,
        mode: 'text', text, pStart: 1009n, searchCellBits: 6 });
      const { cid } = await peer.putMintWire(Buffer.from(packet('peer').wireHex, 'hex'));
      await peer.commitSnapshot({ mintCids: [cid], reason: 'mint-close' });
      const requests: string[] = [];
      const fetchFixture = async (url: string) => {
        requests.push(url);
        if (url === 'catalog.json') return Response.json({
          kind: 'aesa-civic-catalog-v1', defaultCorpusId: 'uk-ukpga', corpora: [
            { corpusId: 'uk-ukpga', type: 'ukpga', manifestPath: 'atlas-manifest.json' },
            { corpusId: 'uk-uksi', type: 'uksi', manifestPath: 'unmounted.json' },
          ],
        });
        return new Response(url === 'peer.car' ? Buffer.from(peer.exportCarV1()) : readFileSync(join(outDir, url)));
      };
      const messages = vi.fn();
      const listeners = vi.fn();
      vi.stubGlobal('fetch', fetchFixture);
      vi.stubGlobal('addEventListener', listeners);
      vi.stubGlobal('postMessage', messages);
      try {
        await import('../../view/browser-worker.ts');
        const handle = listeners.mock.calls.find(([event]) => event === 'message')![1];
        let id = 0;
        async function rpc(method: string, params = {}) {
          await handle({ data: { id: ++id, method, params } });
          const reply = messages.mock.calls.find(([msg]) => msg.id === id)![0];
          expect(reply.ok, reply.error).toBe(true);
          return reply.data;
        }
        await rpc('init', { genesisUrl: null });
        await rpc('civic-load-atlas', { manifestUrl: 'atlas-manifest.json' });
        for (let depth = 0; depth < baseSpecs.length; depth++) {
          const frame = await rpc('frame', { baseSpecs: baseSpecs.slice(0, depth) });
          expect(frame.portals).toContainEqual(expect.objectContaining({ step: expect.objectContaining({ label: baseSpecs[depth]!.label }) }));
        }
        const find = (q: string, params = {}) => rpc('civic-search-mounted', { q, ...params });
        const rights = await find('Human Rights Act 1998');
        expect(rights.acts[0].act.idPath).toBe('ukpga/1998/42');
        expect(rights).toMatchObject({ sections: [], searchedSlices: [] });
        expect(await find('receipts')).toMatchObject({ sections: [], searchedSlices: [] });
        expect(await find('the')).toMatchObject({ acts: [] });
        expect(requests).toHaveLength(2); // manifest and index, no slices
        const imported = await rpc('dag-import-car', { bytes: peer.exportCarV1(), baseSpecs: [] });
        expect(imported.imported.importedMints).toBe(1);
        expect(imported.frame.portals[0].step.label).toBe('uk');
        expect(imported.frame.totalWorkspaceMints).toBe(3);
        const year = await rpc('frame', { baseSpecs });
        expect(year.mints[0].civicIdPath).toBe(act.idPath);
        expect(year.civicEdges.length).toBeGreaterThan(0);
        expect(await find('receipts')).toMatchObject({
          sections: [{ doc: { canonicalUri: 'ukpga/2024/99#section-1' } }], searchedSlices: ['ukpga-2024'],
        });
        expect(await find('receipts', { yearMin: 1998, yearMax: 1998 })).toMatchObject({ sections: [], searchedSlices: [] });
        expect(await find('audit year:1998')).toMatchObject({ acts: [], sections: [] });
        expect(await find('audit', { mode: 'acts' })).toMatchObject({ sections: [], searchedSlices: [] });
        expect(requests.slice(2)).toEqual([`/${session.getSliceDescriptor(act.sliceId!)!.filename}`]);
        const wires = await rpc('import-wires', { wiresHex: [packet('swarm').wireHex], baseSpecs });
        expect(wires.imported.importedMints).toBe(1);
        expect(wires.frame).toEqual(await rpc('frame', { baseSpecs }));
        expect(wires.frame.civicEdges).toEqual(year.civicEdges);
        const pull = await rpc('dag-sync-pull', { peerUrl: 'peer.car', baseSpecs });
        expect(pull.frame.mints).toEqual(year.mints);
        expect(requests).toHaveLength(4); // no extra shard read
        const shared = await rpc('import-wire', { wireHex: packet('shared').wireHex });
        expect(shared.frame.portals[0].step.label).toBe('uk');
        const pinned = await rpc('civic-pin-act', { idPath: act.idPath });
        expect(pinned.frame.mints).toHaveLength(2);
        for (const mint of pinned.frame.mints) expect(mint.civicIdPath).toBe(act.idPath);
        expect(pinned.frame).toEqual(await rpc('frame', { baseSpecs: pinned.baseSpecs }));
        await rpc('civic-load-atlas', { manifestUrl: 'catalog.json' });
        const before = requests.length;
        expect(await find('type:uksi audit')).toMatchObject({ acts: [], sections: [], searchedCorpora: [] });
        expect(await find('uksi/2024/12')).toMatchObject({ acts: [], sections: [], searchedCorpora: [] });
        expect(await rpc('civic-status')).toMatchObject({ loadedCorpora: ['ukpga'], loadedSlices: [] });
        expect(requests).toHaveLength(before);
      } finally { vi.unstubAllGlobals(); }
    });

    fixture("searches L0 and resolves embedded and external Act references", ({ atlas }) => {
      const { session, outDir } = atlas;
      // L0 search + year range operator
      const l0 = session.searchActs("transparency year:2020..2026");
      expect(l0).toHaveLength(1);
      expect(l0[0]!.act.idPath).toBe("ukpga/2024/99");

      // Bidirectional graph without loading any slices!
      const graph98 = session.getActGraph("ukpga/1998/42");
      expect(graph98.inbound).toHaveLength(1);
      expect(graph98.inbound[0]!.sourceIdPath).toBe("ukpga/2024/99");
      expect(graph98.outbound[0]!.targetIdPath).toBe("ukpga/1688/2");
      expect(query(outDir, ["graph", "ukpga/1998/42"])).toMatchObject({
        ...graph98, coverage: { graph: "embedded", corpusId: session.index.corpusId },
      });
      // A cited external Act is a valid reverse lookup even without a local Act entry.
      expect(query(outDir, ["graph", "ukpga/1688/2"]).inbound).toHaveLength(1);
      expect(query(outDir, ["graph", "ukpga/9999/1"], 1).error.code).toBe("not_found");

    });

    async function load2024(session: CivicAtlasSession, outDir: string) {
      const slice24 = session.getSliceDescriptor("ukpga-2024")!;
      await session.loadSliceCarBytes(
        "ukpga-2024",
        new Uint8Array(readFileSync(join(outDir, slice24.filename))),
        { verifyHashes: true, verifyGrooves: true },
      );

      return slice24;
    }

    fixture("resolves both variants and verifies receipt inclusion without the atlas", async ({ atlas }) => {
      const { session, outDir, tmp } = atlas;
      const slice24 = await load2024(session, outDir);
      const l1 = session.searchSections("cryptographic audit receipts");
      expect(l1).toHaveLength(1);
      expect(l1[0]!.doc.canonicalUri).toBe("ukpga/2024/99#section-1");
      expect(l1[0]!.snippet).toContain("cryptographic audit receipts");

      // Export surgical single-clause receipt CAR and verify its integrity independently
      const receipt = session.exportSectionReceiptCar("ukpga/2024/99#section-1");
      expect(receipt.blockCount).toBe(5);
      expect(receipt.carBytes.byteLength).toBeLessThan(8192);
      const decodedReceipt = await decodeCarV1BrowserSafe(receipt.carBytes, { verifyHashes: true });
      expect(decodedReceipt.roots).toEqual([receipt.rootSnapshotCid]);
      expect(decodedReceipt.blocks).toHaveLength(5);
      const uri = receipt.canonicalUri;
      const rootSnapshotCid = slice24.rootSnapshotCid;
      const expected = { canonicalUri: uri, rootSnapshotCid, variant: "revised" } as const;
      expect(verifySectionReceiptCar(receipt.carBytes, expected).section.markdown).toContain("cryptographic");
      const enacted = session.getSectionByCanonicalUri(uri, "enacted")!;
      expect(enacted.bundleCid).toBe(session.getActBundle("ukpga/2024/99")!.enactedBundleCid);
      expect(enacted.section.markdown).toContain("publish a report");
      expect(enacted.sectionBlockCid).not.toBe(receipt.sectionBlockCid);
      expect(query(outDir, ["section", uri, "--variant", "enacted"])).toMatchObject({
        variant: "enacted", rootSnapshotCid, bundleCid: enacted.bundleCid,
        bundle: { provenance: { fetchedAt: "2026-12-12T23:00:00Z" } },
      });
      expect(query(outDir, ["section", "ukpga/1998/42#section-1", "--variant", "enacted"], 1).error.code)
        .toBe("version_unavailable");
      expect(query(outDir, ["section", "ukpga/2024/99#section-9", "--variant", "enacted"], 1).error.code)
        .toBe("not_found");

      const file = join(tmp, "enacted.car");
      const exported = query(outDir, ["receipt", uri, "--variant", "enacted", "--out", file]);
      expect(exported.blockCount).toBe(6);
      const verify = ["verify", file, uri, "--root", rootSnapshotCid, "--variant", "enacted"];
      expect(query(join(tmp, "no-atlas"), verify)).toMatchObject({
        inclusionVerified: true, sectionBlockCid: enacted.sectionBlockCid, bundleCid: enacted.bundleCid,
      });
      expect(query(outDir, ["verify", file, uri], 1).error.code).toBe("invalid_argument");
    });

    fixture("rejects wrong roots, wrong subjects, missing links, substitution and changed bytes", async ({ atlas }) => {
      const { session, outDir } = atlas;
      const { rootSnapshotCid } = await load2024(session, outDir);
      const canonicalUri = "ukpga/2024/99#section-1";
      const expected = { canonicalUri, rootSnapshotCid, variant: "revised" } as const;
      const receipt = session.exportSectionReceiptCar(canonicalUri);
      const decodedReceipt = await decodeCarV1BrowserSafe(receipt.carBytes);
      const enacted = session.getSectionByCanonicalUri(canonicalUri, "enacted")!;
      expect(() => verifySectionReceiptCar(receipt.carBytes, { ...expected, rootSnapshotCid: session.rootSnapshotCid }))
        .toThrow(/root mismatch/);
      expect(() => verifySectionReceiptCar(receipt.carBytes, { ...expected, canonicalUri: "ukpga/2024/99#section-2" }))
        .toThrow(/No revised section/);
      const withoutMint = decodedReceipt.blocks.filter((b) => b.cid !== receipt.actMintCid);
      expect(() => verifySectionReceiptCar(encodeCarV1([rootSnapshotCid], withoutMint), expected)).toThrow(/pointer/);
      const swapped = decodedReceipt.blocks.map((b) => b.cid === receipt.sectionBlockCid
        ? { cid: enacted.sectionBlockCid, bytes: session.getBlock(enacted.sectionBlockCid)! } : b);
      expect(() => verifySectionReceiptCar(encodeCarV1([rootSnapshotCid], swapped), expected)).toThrow(/Missing linked/);
      const modified = receipt.carBytes.slice();
      modified[modified.length - 1] = modified[modified.length - 1]! ^ 1;
      expect(() => verifySectionReceiptCar(modified, expected)).toThrow(/integrity/);

    });

    fixture("reports search coverage and never widens an explicit scope", async ({ atlas }) => {
      const { session, outDir } = atlas;
      const slice24 = await load2024(session, outDir);
      const receipt = session.exportSectionReceiptCar("ukpga/2024/99#section-1");
      expect(query(outDir, ["search", "transparency"])).toMatchObject({
        coverage: { surface: "L0", indexedActs: 2 }, hits: [{ act: { idPath: "ukpga/2024/99" } }],
      });
      expect(query(outDir, ["fulltext", "cryptographic", "--year", "1998"])).toMatchObject({
        coverage: { surface: "L1", searchedSlices: ["ukpga-1998"], allSlicesSearched: false }, hits: [],
      });
      expect(query(outDir, ["fulltext", "cryptographic", "--year", "1901"], 1).error.code).toBe("no_coverage");
      expect(query(outDir, ["fulltext", "cryptographic", "--year", "1998x"], 1).error.code).toBe("invalid_argument");
      expect(query(outDir, ["fulltext", "cryptographic", "--slices", "ukpga-2024,ukpga-2024"]).hits).toHaveLength(1);
      // A surgical receipt has the right root but does not contain the L1 search block.
      writeFileSync(join(outDir, slice24.filename), receipt.carBytes);
      expect(query(outDir, ["fulltext", "cryptographic", "--year", "2024"], 1).error.code).toBe("index_unavailable");
    });
  });

  it("supports splitGraphCar lazy graph hydration, maxSliceActs sub-sharding, and federated multi-type catalogs with collision-free type coords", async () => {
    // All 18 canonical UK legislation types must have strictly distinct Lavaurs coords
    const typeCoordSet = new Set<string>();
    for (const t of CANONICAL_UK_TYPE_ORDER) {
      const s = getCanonicalUkTypeStep(t);
      typeCoordSet.add(`${s.B0}:${s.B1}`);
    }
    expect(typeCoordSet.size).toBe(CANONICAL_UK_TYPE_ORDER.length);

    const tmp = mkdtempSync(join(tmpdir(), "aesa-uk-fed-"));
    try {
      const inDir = join(tmp, "in");
      const outDir = join(tmp, "atlas");
      mkdirSync(join(inDir, "raw", "uksi", "2024"), { recursive: true });
      mkdirSync(join(inDir, "raw", "ssi", "2024"), { recursive: true });

      const provLines: string[] = [];
      for (let n = 1; n <= 3; n++) {
        const xml = Buffer.from(
          makeXml(2024, n, `UK Order ${n} 2024`, `Order ${n} regulates maritime beacons.`, "uksi/2024/1")
            .replaceAll("/ukpga/", "/uksi/"),
          "utf8",
        );
        const rel = `raw/uksi/2024/uksi_2024_${n}.xml.gz`;
        writeFileSync(join(inDir, rel), gzipSync(xml));
        provLines.push(
          JSON.stringify({
            idPath: `uksi/2024/${n}`,
            slug: `uksi_2024_${n}`,
            type: "uksi",
            year: 2024,
            number: String(n),
            title: `UK Order ${n} 2024`,
            variant: "revised",
            status: "ok",
            sourceUrl: `https://www.legislation.gov.uk/uksi/2024/${n}/data.xml`,
            localRelPath: rel,
            rawXmlSha256: createHash("sha256").update(xml).digest("hex"),
            rawXmlBytes: xml.byteLength,
            storedBytes: 100,
            httpStatus: 200,
            lastModified: null,
            etag: null,
            feedUpdated: "2024-06-01T00:00:00Z",
            fetchedAt: "2026-12-15T00:00:00Z",
          }),
        );
      }

      const ssiXml = Buffer.from(
        makeXml(2024, 1, "Scottish Order 1 2024", "Regulates Highland ferries.", "uksi/2024/1")
          .replaceAll("/ukpga/", "/ssi/"),
        "utf8",
      );
      writeFileSync(join(inDir, "raw/ssi/2024/ssi_2024_1.xml.gz"), gzipSync(ssiXml));
      provLines.push(
        JSON.stringify({
          idPath: "ssi/2024/1",
          slug: "ssi_2024_1",
          type: "ssi",
          year: 2024,
          number: "1",
          title: "Scottish Order 1 2024",
          variant: "revised",
          status: "ok",
          sourceUrl: "https://www.legislation.gov.uk/ssi/2024/1/data.xml",
          localRelPath: "raw/ssi/2024/ssi_2024_1.xml.gz",
          rawXmlSha256: createHash("sha256").update(ssiXml).digest("hex"),
          rawXmlBytes: ssiXml.byteLength,
          storedBytes: 100,
          httpStatus: 200,
          lastModified: null,
          etag: null,
          feedUpdated: "2024-06-01T00:00:00Z",
          fetchedAt: "2026-12-15T00:00:00Z",
        }),
      );
      writeFileSync(join(inDir, "provenance.jsonl"), provLines.join("\n") + "\n");

      const fed = emitUkFederatedCatalog({
        inDir,
        outDir,
        types: ["uksi", "ssi"],
        maxSliceActs: 2,
        splitGraphCar: true,
        verify: true,
        deterministicTime: "2026-12-15T00:00:00Z",
      });

      expect(fed.catalog.kind).toBe("aesa-civic-catalog-v1");
      expect(fed.catalog.corpora).toHaveLength(2);
      // uksi and ssi must have distinct typeCoord even though naive hash collided!
      expect(fed.catalog.corpora[0]!.typeCoord).not.toBe(fed.catalog.corpora[1]!.typeCoord);

      const uksiRes = fed.results.find((r) => r.corpusId === "uk-uksi")!;
      // 3 acts with maxSliceActs=2 => 2 sub-shards (`uksi-2024-p01`, `uksi-2024-p02`)
      expect(uksiRes.slices.map((s) => s.sliceId).sort()).toEqual(["uksi-2024-p01", "uksi-2024-p02"]);
      expect(uksiRes.manifest.graphCarFilename).toBe("uk-uksi-graph.car");

      // Boot session from index CAR WITHOUT graph block — should boot cleanly with isGraphLoaded() === false
      const session = await CivicAtlasSession.fromIndexCarBytes(
        new Uint8Array(readFileSync(uksiRes.indexCarPath)),
      );
      expect(session.isGraphLoaded()).toBe(false);
      expect(session.searchActs("maritime")).toHaveLength(0);
      expect(session.searchActs("UK Order")).toHaveLength(3);

      // Hydrate external graph CAR lazily & verify bidirectional edges appear!
      await session.loadGraphCarBytes(
        new Uint8Array(readFileSync(uksiRes.graphCarPath!)),
        { verifyHashes: true },
      );
      expect(session.isGraphLoaded()).toBe(true);
      const graph = session.getActGraph("uksi/2024/1");
      expect(graph.inbound.length).toBeGreaterThanOrEqual(2);
      const dir = join(outDir, "uksi");
      const args = ["graph", "uksi/2024/1"];
      const coldGraph = query(dir, args);
      // Both paths use getActGraph(). Pin the two non-self citations from the fixture independently.
      expect(coldGraph.inbound.map((edge: { sourceIdPath: string }) => edge.sourceIdPath).sort()).toEqual([
        "uksi/2024/2", "uksi/2024/3",
      ]);
      expect(coldGraph).toMatchObject({
        ...graph, coverage: { graph: "external", graphBlockCid: session.index.graphBlockCid },
      });
      // A valid but unrelated CAR must not be mistaken for an empty graph.
      writeFileSync(uksiRes.graphCarPath!, readFileSync(uksiRes.indexCarPath));
      expect(query(dir, args, 1).error.code).toBe("invalid_graph");
      rmSync(uksiRes.graphCarPath!);
      expect(query(dir, args, 1).error.code).toBe("graph_unavailable");
      expect(query(dir, ["stats"]).corpusId).toBe("uk-uksi");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
