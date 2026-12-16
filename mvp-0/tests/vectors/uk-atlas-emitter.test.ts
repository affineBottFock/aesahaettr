import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";

import {
  allocateCivicBaseStep,
  emitUkShardedAtlas,
  getExtendedLavaursCatalog,
} from "../../civic/atlas-emitter.ts";
import {
  CIVIC_BLOCK_TYPES,
  type CivicActBundleBlock,
  type CivicAtlasIndexBlock,
  type CivicGraphBlock,
  type CivicSearchL0Block,
  type CivicSearchL1Block,
  type CivicSectionBlock,
  queryL1SearchIndex,
} from "../../civic/atlas-types.ts";
import { bytesFromWord } from "../../core/codec/index.ts";
import { deserializeMint, verifyMintGroove } from "../../core/record/index.ts";
import { ROOT_TIMELINE } from "../../core/time/index.ts";
import { decodeCarV1, importCarV1 } from "../../storage/car.ts";
import { WitnessDagStore } from "../../storage/dag.ts";
import { decodeMediaLeafPointer } from "../../storage/media-pointer.ts";

function makeSampleActXml(year: number, num: number, title: string, clauseText: string): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<Legislation xmlns="http://www.legislation.gov.uk/namespaces/legislation"
  DocumentURI="http://www.legislation.gov.uk/ukpga/${year}/${num}"
  IdURI="http://www.legislation.gov.uk/id/ukpga/${year}/${num}"
  NumberOfProvisions="1"
  RestrictExtent="E+W+S+N.I."
  RestrictStartDate="${year}-10-15">
  <ukm:Metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dct="http://purl.org/dc/terms/" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:ukm="http://www.legislation.gov.uk/namespaces/metadata">
    <dc:title>${title}</dc:title>
    <dc:modified>${year}-10-16</dc:modified>
    <dct:valid>${year}-10-15</dct:valid>
    <ukm:PrimaryMetadata>
      <ukm:DocumentClassification><ukm:DocumentStatus Value="revised"/></ukm:DocumentClassification>
      <ukm:Year Value="${year}"/><ukm:Number Value="${num}"/>
      <ukm:EnactmentDate Date="${year}-09-10"/>
    </ukm:PrimaryMetadata>
  </ukm:Metadata>
  <Primary>
    <PrimaryPrelims>
      <Title>${title}</Title>
      <LongTitle>An Act regarding ${title}.</LongTitle>
    </PrimaryPrelims>
    <Body>
      <P1group RestrictExtent="E+W+S+N.I." RestrictStartDate="${year}-10-15">
        <Title>Core statutory obligation</Title>
        <P1 id="section-1">
          <Pnumber><CommentaryRef Ref="key-c1"/>1</Pnumber>
          <P1para>
            <P2 id="section-1-1">
              <Pnumber>1</Pnumber>
              <P2para>
                <Text>${clauseText} Refer to <Citation URI="http://www.legislation.gov.uk/id/ukpga/1998/42">Human Rights Act 1998</Citation>. “<Term>transparency</Term>” means public verifiability.</Text>
              </P2para>
            </P2>
          </P1para>
        </P1>
      </P1group>
    </Body>
  </Primary>
  <Commentaries>
    <Commentary id="key-c1" Type="I">
      <Para><Text>S. 1 brought into force by <Citation URI="http://www.legislation.gov.uk/id/uksi/${year}/999">S.I. ${year}/999</Citation>, <CitationSubRef URI="http://www.legislation.gov.uk/id/uksi/${year}/999/regulation/2">reg. 2</CitationSubRef></Text></Para>
    </Commentary>
  </Commentaries>
</Legislation>`;
}

describe("civic/atlas-emitter sharded CAR v1 pipeline", () => {
  it("provides >= 200 collision-free Lavaurs slots per nesting level", () => {
    const catalog = getExtendedLavaursCatalog();
    expect(catalog.length).toBeGreaterThanOrEqual(200);
    const occupied = new Set<string>();
    const coords = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const step = allocateCivicBaseStep(`ukpga_1813_${i}`, occupied);
      coords.add(`${step.B0}:${step.B1}`);
    }
    expect(coords.size).toBe(200);
  });

  it("emits verifiable root + slice CAR v1s, resolves AESA pointers -> sections, and queries L1 BM25", () => {
    const tmp = mkdtempSync(join(tmpdir(), "aesa-uk-atlas-"));
    try {
      const inDir = join(tmp, "in");
      const outDir = join(tmp, "atlas");
      mkdirSync(join(inDir, "raw", "ukpga", "2024"), { recursive: true });
      mkdirSync(join(inDir, "raw", "ukpga", "2023"), { recursive: true });

      const xml24 = Buffer.from(
        makeSampleActXml(
          2024,
          24,
          "Budget Responsibility Act 2024",
          "The Treasury must publish every fiscally significant forecast prior to announcement.",
        ),
        "utf8",
      );
      const xml23 = Buffer.from(
        makeSampleActXml(
          2023,
          50,
          "Online Safety Act 2023",
          "Regulated user-to-user services must assess illegal content risks.",
        ),
        "utf8",
      );

      const rel24 = "raw/ukpga/2024/ukpga_2024_24.xml.gz";
      const rel23 = "raw/ukpga/2023/ukpga_2023_50.xml.gz";
      writeFileSync(join(inDir, rel24), gzipSync(xml24));
      writeFileSync(join(inDir, rel23), gzipSync(xml23));

      const sha24 = createHash("sha256").update(xml24).digest("hex");
      const sha23 = createHash("sha256").update(xml23).digest("hex");

      const provLines = [
        JSON.stringify({
          idPath: "ukpga/2024/24",
          slug: "ukpga_2024_24",
          type: "ukpga",
          year: 2024,
          number: "24",
          title: "Budget Responsibility Act 2024",
          variant: "revised",
          status: "ok",
          sourceUrl: "https://www.legislation.gov.uk/ukpga/2024/24/data.xml",
          localRelPath: rel24,
          rawXmlSha256: sha24,
          rawXmlBytes: xml24.byteLength,
          storedBytes: 100,
          httpStatus: 200,
          lastModified: "Thu, 26 Nov 2026 17:05:01 GMT",
          etag: null,
          feedUpdated: "2024-10-16T14:02:23Z",
          fetchedAt: "2026-12-13T21:00:00Z",
        }),
        JSON.stringify({
          idPath: "ukpga/2023/50",
          slug: "ukpga_2023_50",
          type: "ukpga",
          year: 2023,
          number: "50",
          title: "Online Safety Act 2023",
          variant: "revised",
          status: "ok",
          sourceUrl: "https://www.legislation.gov.uk/ukpga/2023/50/data.xml",
          localRelPath: rel23,
          rawXmlSha256: sha23,
          rawXmlBytes: xml23.byteLength,
          storedBytes: 100,
          httpStatus: 200,
          lastModified: null,
          etag: null,
          feedUpdated: "2024-05-01T00:00:00Z",
          fetchedAt: "2026-12-13T21:00:00Z",
        }),
        JSON.stringify({
          idPath: "ukpga/Vict/13-14/116",
          slug: "ukpga_Vict_13-14_116",
          type: "ukpga",
          year: 1850,
          number: "116",
          title: "Portland Harbour Act 1850",
          variant: "revised",
          status: "pdf-only",
          sourceUrl: "https://www.legislation.gov.uk/ukpga/Vict/13-14/116/pdfs/ukpga_18500116_en.pdf",
          localRelPath: null,
          rawXmlSha256: null,
          rawXmlBytes: 0,
          storedBytes: 0,
          httpStatus: 0,
          lastModified: null,
          etag: null,
          feedUpdated: "2025-03-20T17:30:06Z",
          fetchedAt: "2026-12-13T21:00:00Z",
        }),
      ];
      writeFileSync(join(inDir, "provenance.jsonl"), provLines.join("\n") + "\n");

      const result = emitUkShardedAtlas({
        inDir,
        outDir,
        types: ["ukpga"],
        verify: true,
        deterministicTime: "2026-12-13T22:00:00Z",
      });

      expect(result.slices).toHaveLength(2);
      expect(result.manifest.totals.xmlActs).toBe(2);
      expect(result.manifest.totals.pdfOnlyActs).toBe(1);
      expect(result.manifest.totals.acts).toBe(3);

      // Decode & verify root index CAR v1 into a fresh WitnessDagStore!
      const store = new WitnessDagStore({ storeDir: join(tmp, "store") });
      const indexCarBytes = new Uint8Array(readFileSync(result.indexCarPath));
      const rootImp = importCarV1(store, indexCarBytes, { pinCausal: false });
      expect(rootImp.importedSnapshots).toBe(1);
      expect(rootImp.importedMints).toBe(1);

      const indexBlock = JSON.parse(
        new TextDecoder().decode(store.getRawBlock(result.manifest.indexBlockCid)!),
      ) as CivicAtlasIndexBlock;
      expect(indexBlock.type).toBe(CIVIC_BLOCK_TYPES.ATLAS_INDEX);
      expect(indexBlock.acts).toHaveLength(3);

      const graphBlock = JSON.parse(
        new TextDecoder().decode(store.getRawBlock(indexBlock.graphBlockCid)!),
      ) as CivicGraphBlock;
      expect(graphBlock.inboundCounts["ukpga/1998/42"]).toBe(2);

      const searchL0 = JSON.parse(
        new TextDecoder().decode(store.getRawBlock(indexBlock.searchL0Cid)!),
      ) as CivicSearchL0Block;
      expect(searchL0.postings["budget"]).toBeDefined();
      expect(searchL0.postings["portland"]).toBeDefined();

      // Import the 2024 slice CAR into the same store and resolve Layer-0 AESA pointer -> Act -> Section!
      const slice24 = result.slices.find((s) => s.sliceId === "ukpga-2024")!;
      const slice24Bytes = new Uint8Array(readFileSync(join(outDir, slice24.filename)));
      const decodedSlice = decodeCarV1(slice24Bytes, { verifyHashes: true });
      expect(decodedSlice.roots).toEqual([slice24.rootSnapshotCid]);

      const sliceImp = importCarV1(store, slice24Bytes, { pinCausal: false });
      expect(sliceImp.importedMints).toBe(2); // pointer mint + anchor mint

      const act24Entry = indexBlock.acts.find((a) => a.idPath === "ukpga/2024/24")!;
      expect(act24Entry.actMintCid).toBeTruthy();
      expect(act24Entry.bundleCid).toBeTruthy();

      // Verify Layer-0 Mint groove & 36-byte AESA pointer resolution
      const mintWire = store.getRawBlock(act24Entry.actMintCid!)!;
      const mint = deserializeMint(mintWire);
      expect(verifyMintGroove(mint, { timeline: ROOT_TIMELINE }).consistent).toBe(true);
      expect(mint.place.kind).not.toBe("center");
      if (mint.place.kind !== "center") {
        const ptr = decodeMediaLeafPointer(bytesFromWord(mint.place.modelWord));
        expect(ptr?.manifestCid).toBe(act24Entry.bundleCid);
      }

      // Resolve Act Bundle -> Section Block
      const bundle = JSON.parse(
        new TextDecoder().decode(store.getRawBlock(act24Entry.bundleCid!)!),
      ) as CivicActBundleBlock;
      expect(bundle.provenance.rawXmlSha256).toBe(sha24);
      expect(bundle.sections).toHaveLength(1);
      const secBlock = JSON.parse(
        new TextDecoder().decode(store.getRawBlock(bundle.sections[0]!.sectionBlockCid)!),
      ) as CivicSectionBlock;
      expect(secBlock.canonicalUri).toBe("ukpga/2024/24#section-1");
      expect(secBlock.markdown).toContain("fiscally significant forecast");

      // Query pre-built L1 BM25 search index directly from the slice CAR!
      const searchL1 = JSON.parse(
        new TextDecoder().decode(store.getRawBlock(slice24.searchL1Cid)!),
      ) as CivicSearchL1Block;
      const hits = queryL1SearchIndex(searchL1, "fiscally significant treasury");
      expect(hits).toHaveLength(1);
      expect(hits[0]!.doc.canonicalUri).toBe("ukpga/2024/24#section-1");
      expect(hits[0]!.score).toBeGreaterThan(0);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
