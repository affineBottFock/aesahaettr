import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";

import {
  CANONICAL_UK_TYPE_ORDER,
  emitUkFederatedCatalog,
  emitUkShardedAtlas,
  getCanonicalUkTypeStep,
} from "../../civic/atlas-emitter.ts";
import { CivicAtlasSession, decodeCarV1BrowserSafe } from "../../civic/atlas-reader.ts";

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
  it("boots from index CAR, searches L0 + L1 BM25, traverses inbound/outbound graph, and exports verified surgical receipt CAR", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "aesa-uk-reader-"));
    try {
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

      // L0 search + year range operator
      const l0 = session.searchActs("transparency year:2020..2026");
      expect(l0).toHaveLength(1);
      expect(l0[0]!.act.idPath).toBe("ukpga/2024/99");

      // Bidirectional graph without loading any slices!
      const graph98 = session.getActGraph("ukpga/1998/42");
      expect(graph98.inbound).toHaveLength(1);
      expect(graph98.inbound[0]!.sourceIdPath).toBe("ukpga/2024/99");
      expect(graph98.outbound[0]!.targetIdPath).toBe("ukpga/1688/2");

      // Load 2024 slice & run L1 BM25 search
      const slice24 = session.getSliceDescriptor("ukpga-2024")!;
      await session.loadSliceCarBytes(
        "ukpga-2024",
        new Uint8Array(readFileSync(join(outDir, slice24.filename))),
        { verifyHashes: true, verifyGrooves: true },
      );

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
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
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
      expect(session.getActGraph("uksi/2024/1").inbound.length).toBeGreaterThanOrEqual(2);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
