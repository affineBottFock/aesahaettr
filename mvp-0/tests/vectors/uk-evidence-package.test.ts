/**
 * Chronoscope §3 Vector Tests (`tests/vectors/uk-evidence-package.test.ts`):
 *
 * Legacy synthetic regression: the flattened NI wording here is deliberately
 * retained, not a published edition or the corrected public teaching fixture.
 * Uses the real `emitUkShardedAtlas` emitter to build a self-contained federated
 * two-corpus (`ukpga` + `uksi`), three-slice (`ukpga-1998`, `ukpga-2018`, `uksi-2011`)
 * UK atlas and tests the complete 3-agent Chronoscope §3 loop (both programmatic API
 * and spawned 3-process CLI execution):
 *   1. Agent A runs `reciprocal-delta-v1` on `ukpga-1998` and emits an out-of-shard
 *      inquiry pointing at `ukpga/2018/16`.
 *   2. Agent B resolves the inquiry across `ukpga-1998`, `ukpga-2018`, and `uksi-2011`,
 *      detects the `"EU law"` vs `"Community law"` terminology discrepancy, discovers
 *      `uksi/2011/1043` as a plausible unwitnessed intermediate explanation (preserving
 *      explicit missing premises and allowing a coexisting alternative explanation),
 *      and exports ONE deduplicated CAR.
 *   3. Deduplicated CAR saves bytes & blocks vs naive separate single-clause receipts,
 *      and delta transfer (`haveCids`) omits blocks Agent C already holds.
 *   4. Agent C verifies & replays the CAR + recipe in a clean offline process with
 *      ZERO atlas access against caller-pinned roots — reproducing every exact quote
 *      and discrepancy, while rejecting mismatched roots and tampered recipes.
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";

import { emitUkShardedAtlas } from "../../civic/atlas-emitter.ts";
import { CivicAtlasSession, decodeCarV1BrowserSafe } from "../../civic/atlas-reader.ts";
import {
  buildDeduplicatedEvidenceCar,
  resolveInquiryWithLocalShards,
  verifyAndReplayEvidencePackageOffline,
  type ShardLoader,
} from "../../civic/evidence-package.ts";
import { runReciprocalDeltaV1 } from "../../civic/reciprocal-delta.ts";
import { caseNeeds, reconcileNeeds } from "../../civic/acquisition.ts";
import { targetedOmissions, partThreeOmissions, scheduleUri } from "../../civic/targeted-omissions.ts";
import { computeDagJsonCid } from "../../chronoscope/observer.ts";

const probeCli = fileURLToPath(new URL("../../scripts/probe-parallels.mjs", import.meta.url));
const resolveCli = fileURLToPath(new URL("../../scripts/resolve-inquiry.mjs", import.meta.url));

function makeLegislationXml(opts: {
  readonly typeCode: "ukpga" | "uksi";
  readonly year: number;
  readonly num: number;
  readonly title: string;
  readonly status: "revised" | "final";
  readonly bodyXml: string;
  readonly schedulesXml?: string;
  readonly commentariesXml?: string;
}): string {
  const isSecondary = opts.typeCode === "uksi";
  const metaTag = isSecondary ? "ukm:SecondaryMetadata" : "ukm:PrimaryMetadata";
  const bodyWrap = isSecondary
    ? `<Secondary><Body>${opts.bodyXml}</Body>${opts.schedulesXml ? `<Schedules>${opts.schedulesXml}</Schedules>` : ""}</Secondary>`
    : `<Primary><Body>${opts.bodyXml}</Body>${opts.schedulesXml ? `<Schedules>${opts.schedulesXml}</Schedules>` : ""}</Primary>`;

  return `<?xml version="1.0" encoding="utf-8"?>
<Legislation xmlns="http://www.legislation.gov.uk/namespaces/legislation"
  DocumentURI="http://www.legislation.gov.uk/${opts.typeCode}/${opts.year}/${opts.num}"
  IdURI="http://www.legislation.gov.uk/id/${opts.typeCode}/${opts.year}/${opts.num}"
  NumberOfProvisions="4" RestrictExtent="E+W+S+N.I." RestrictStartDate="${opts.year}-01-01">
  <ukm:Metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dct="http://purl.org/dc/terms/" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:ukm="http://www.legislation.gov.uk/namespaces/metadata">
    <dc:title>${opts.title}</dc:title>
    <${metaTag}>
      <ukm:DocumentClassification><ukm:DocumentStatus Value="${opts.status}"/></ukm:DocumentClassification>
      <ukm:Year Value="${opts.year}"/><ukm:Number Value="${opts.num}"/>
    </${metaTag}>
  </ukm:Metadata>
  ${bodyWrap}
  ${opts.commentariesXml ? `<Commentaries>${opts.commentariesXml}</Commentaries>` : ""}
</Legislation>`;
}

function addProvFile(
  inDir: string,
  provLines: string[],
  opts: {
    readonly type: "ukpga" | "uksi";
    readonly year: number;
    readonly num: number;
    readonly title: string;
    readonly variant: "revised" | "enacted";
    readonly xml: string;
  },
) {
  const relDir = `raw/${opts.type}/${opts.year}`;
  mkdirSync(join(inDir, relDir), { recursive: true });
  const suffix = opts.variant === "enacted" ? "_en.xml.gz" : ".xml.gz";
  const localRelPath = `${relDir}/${opts.num}${suffix}`;
  const buf = Buffer.from(opts.xml, "utf8");
  const gz = gzipSync(buf);
  writeFileSync(join(inDir, localRelPath), gz);
  provLines.push(
    JSON.stringify({
      idPath: `${opts.type}/${opts.year}/${opts.num}`,
      slug: `${opts.type}_${opts.year}_${opts.num}`,
      type: opts.type,
      year: opts.year,
      number: String(opts.num),
      title: opts.title,
      variant: opts.variant,
      status: "ok",
      sourceUrl: `https://www.legislation.gov.uk/${opts.type}/${opts.year}/${opts.num}/${opts.variant === "enacted" ? "enacted/" : ""}data.xml`,
      localRelPath,
      rawXmlSha256: createHash("sha256").update(buf).digest("hex"),
      rawXmlBytes: buf.byteLength,
      storedBytes: gz.byteLength,
      httpStatus: 200,
      lastModified: null,
      etag: null,
      feedUpdated: "2024-01-01T00:00:00Z",
      fetchedAt: "2026-12-18T00:00:00Z",
    }),
  );
}

describe("Chronoscope §3: Agent B multi-shard inquiry resolution & Agent C offline replay", () => {
  const fixture = it.extend<{
    fed: {
      tmp: string;
      atlasRoot: string;
      ukpgaDir: string;
      uksiDir: string;
      ukpgaSession: CivicAtlasSession;
      uksiSession: CivicAtlasSession;
      loader: ShardLoader;
    };
  }>({
    fed: async ({}, use) => {
      const tmp = mkdtempSync(join(tmpdir(), "aesa-chron3-"));
      try {
        const ukpgaIn = join(tmp, "in-ukpga");
        const uksiIn = join(tmp, "in-uksi");
        const atlasRoot = join(tmp, "atlas");
        const ukpgaDir = join(atlasRoot, "ukpga");
        const uksiDir = join(atlasRoot, "uksi");
        mkdirSync(ukpgaIn, { recursive: true });
        mkdirSync(uksiIn, { recursive: true });
        mkdirSync(ukpgaDir, { recursive: true });
        mkdirSync(uksiDir, { recursive: true });

        const ukpgaProv: string[] = [];
        // --- ukpga/1998/46 (Scotland Act 1998) ---
        addProvFile(ukpgaIn, ukpgaProv, {
          type: "ukpga",
          year: 1998,
          num: 46,
          title: "Scotland Act 1998",
          variant: "enacted",
          xml: makeLegislationXml({
            typeCode: "ukpga",
            year: 1998,
            num: 46,
            title: "Scotland Act 1998",
            status: "final",
            bodyXml: `<P1group><Title>Community law and Convention rights</Title><P1 id="section-57"><Pnumber>57</Pnumber><P1para><Text>(2) A member of the Scottish Executive has no power to make any subordinate legislation, or to do any other act, so far as the legislation or act is incompatible with any of the Convention rights or with Community law.</Text></P1para></P1></P1group>`,
          }),
        });
        addProvFile(ukpgaIn, ukpgaProv, {
          type: "ukpga",
          year: 1998,
          num: 46,
          title: "Scotland Act 1998",
          variant: "revised",
          xml: makeLegislationXml({
            typeCode: "ukpga",
            year: 1998,
            num: 46,
            title: "Scotland Act 1998",
            status: "revised",
            bodyXml: `<P1group><Title>Convention rights</Title><P1 id="section-57"><Pnumber>57</Pnumber><P1para><Text><CommentaryRef Ref="key-euwa-s57"/>(2) A member of the Scottish Government has no power to make any subordinate legislation, or to do any other act, so far as the legislation or act is incompatible with any of the Convention rights . . . .</Text></P1para></P1></P1group>`,
            commentariesXml: `
              <Commentary id="key-euwa-s57" Type="F"><Para><Text>Words in s. 57(2) omitted (31.12.2020) by <Citation URI="http://www.legislation.gov.uk/id/ukpga/2018/16">European Union (Withdrawal) Act 2018</Citation>, <CitationSubRef URI="http://www.legislation.gov.uk/id/ukpga/2018/16/schedule/3/paragraph/1/a">Sch. 3 para. 1(a)</CitationSubRef></Text></Para></Commentary>
              <Commentary id="key-lisbon-act" Type="F"><Para><Text>Words in Act substituted (22.4.2011) by <Citation URI="http://www.legislation.gov.uk/id/uksi/2011/1043">The Treaty of Lisbon (Changes in Terminology) Order 2011</Citation>, <CitationSubRef URI="http://www.legislation.gov.uk/id/uksi/2011/1043/article/2">art. 2</CitationSubRef>, <CitationSubRef URI="http://www.legislation.gov.uk/id/uksi/2011/1043/article/3">art. 3</CitationSubRef>, <CitationSubRef URI="http://www.legislation.gov.uk/id/uksi/2011/1043/article/6">art. 6</CitationSubRef></Text></Para></Commentary>`,
          }),
        });

        // --- ukpga/1998/47 (Northern Ireland Act 1998) ---
        addProvFile(ukpgaIn, ukpgaProv, {
          type: "ukpga",
          year: 1998,
          num: 47,
          title: "Northern Ireland Act 1998",
          variant: "enacted",
          xml: makeLegislationXml({
            typeCode: "ukpga",
            year: 1998,
            num: 47,
            title: "Northern Ireland Act 1998",
            status: "final",
            bodyXml: `<P1group><Title>Community law, Convention rights etc.</Title><P1 id="section-24"><Pnumber>24</Pnumber><P1para><Text>(1) A Minister or Northern Ireland department has no power to make, confirm or approve any subordinate legislation, or to do any act, so far as the legislation or act is incompatible with any of the Convention rights or with Community law.</Text></P1para></P1></P1group>`,
          }),
        });
        addProvFile(ukpgaIn, ukpgaProv, {
          type: "ukpga",
          year: 1998,
          num: 47,
          title: "Northern Ireland Act 1998",
          variant: "revised",
          xml: makeLegislationXml({
            typeCode: "ukpga",
            year: 1998,
            num: 47,
            title: "Northern Ireland Act 1998",
            status: "revised",
            bodyXml: `<P1group><Title>Convention rights etc.</Title><P1 id="section-24"><Pnumber>24</Pnumber><P1para><Text><CommentaryRef Ref="key-euwa-s24"/>(1) A Minister or Northern Ireland department has no power to make, confirm or approve any subordinate legislation, or to do any act, so far as the legislation or act is incompatible with any of the Convention rights . . . .</Text></P1para></P1></P1group>`,
            commentariesXml: `
              <Commentary id="key-euwa-s24" Type="F"><Para><Text>S. 24(1)(b) omitted (31.12.2020) by <Citation URI="http://www.legislation.gov.uk/id/ukpga/2018/16">European Union (Withdrawal) Act 2018</Citation>, <CitationSubRef URI="http://www.legislation.gov.uk/id/ukpga/2018/16/schedule/3/paragraph/3/a">Sch. 3 para. 3(a)</CitationSubRef></Text></Para></Commentary>`,
          }),
        });

        // --- ukpga/2018/16 (European Union (Withdrawal) Act 2018) in slice ukpga-2018 ---
        addProvFile(ukpgaIn, ukpgaProv, {
          type: "ukpga",
          year: 2018,
          num: 16,
          title: "European Union (Withdrawal) Act 2018",
          variant: "enacted",
          xml: makeLegislationXml({
            typeCode: "ukpga",
            year: 2018,
            num: 16,
            title: "European Union (Withdrawal) Act 2018",
            status: "final",
            bodyXml: `<P1group><Title>Short title</Title><P1 id="section-25"><Pnumber>25</Pnumber><P1para><Text>This Act may be cited as the European Union (Withdrawal) Act 2018.</Text></P1para></P1></P1group>`,
            schedulesXml: `<Schedule id="schedule-3"><Number>SCHEDULE 3</Number><TitleBlock><Title>Further amendments of devolution legislation</Title></TitleBlock><ScheduleBody><P1 id="schedule-3-paragraph-1"><Pnumber>1</Pnumber><P1para><Text>In section 57 of the Scotland Act 1998 (EU law and Convention rights)— (a) in subsection (2) omit “or with EU law”.</Text></P1para></P1><P1 id="schedule-3-paragraph-3"><Pnumber>3</Pnumber><P1para><Text>In section 24 of the Northern Ireland Act 1998 (EU law, Convention rights etc.)— (a) omit subsection (1)(b) (incompatibly with EU law).</Text></P1para></P1></ScheduleBody></Schedule>`,
          }),
        });
        addProvFile(ukpgaIn, ukpgaProv, {
          type: "ukpga",
          year: 2018,
          num: 16,
          title: "European Union (Withdrawal) Act 2018",
          variant: "revised",
          xml: makeLegislationXml({
            typeCode: "ukpga",
            year: 2018,
            num: 16,
            title: "European Union (Withdrawal) Act 2018",
            status: "revised",
            bodyXml: `<P1group><Title>Short title</Title><P1 id="section-25"><Pnumber>25</Pnumber><P1para><Text>This Act may be cited as the European Union (Withdrawal) Act 2018.</Text></P1para></P1></P1group>`,
            schedulesXml: `<Schedule id="schedule-3"><Number>SCHEDULE 3</Number><TitleBlock><Title>Further amendments of devolution legislation</Title></TitleBlock><ScheduleBody><P1 id="schedule-3-paragraph-1"><Pnumber>1</Pnumber><P1para><Text>Revised text of Schedule 3.</Text></P1para></P1></ScheduleBody></Schedule>`,
          }),
        });
        writeFileSync(join(ukpgaIn, "provenance.jsonl"), ukpgaProv.join("\n") + "\n");

        // --- uksi/2011/1043 + coexisting alternative uksi/2012/1809 in corpus uk-uksi ---
        const uksiProv: string[] = [];
        addProvFile(uksiIn, uksiProv, {
          type: "uksi",
          year: 2011,
          num: 1043,
          title: "The Treaty of Lisbon (Changes in Terminology) Order 2011",
          variant: "revised",
          xml: makeLegislationXml({
            typeCode: "uksi",
            year: 2011,
            num: 1043,
            title: "The Treaty of Lisbon (Changes in Terminology) Order 2011",
            status: "revised",
            bodyXml: `
              <P1group><Title>Commencement</Title><P1 id="article-2"><Pnumber>2</Pnumber><P1para><Text>This Order comes into force on 22nd April 2011.</Text></P1para></P1></P1group>
              <P1group><Title>Application</Title><P1 id="article-3"><Pnumber>3</Pnumber><P1para><Text>(1) The amendments made by this Part apply to provisions contained in an Act of Parliament. (2) The amendments made by this Part do not apply to excluded instruments.</Text></P1para></P1></P1group>
              <P1group><Title>“Community”</Title><P1 id="article-6"><Pnumber>6</Pnumber><P1para><Text>(2) In the following terms for “Community” substitute “EU”— (a) Community law.</Text></P1para></P1></P1group>`,
          }),
        });
        addProvFile(uksiIn, uksiProv, {
          type: "uksi",
          year: 2012,
          num: 1809,
          title: "The Treaty of Lisbon (Changes in Terminology or Numbering) Order 2012",
          variant: "revised",
          xml: makeLegislationXml({
            typeCode: "uksi",
            year: 2012,
            num: 1809,
            title: "The Treaty of Lisbon (Changes in Terminology or Numbering) Order 2012",
            status: "revised",
            bodyXml: `
              <P1group><Title>Commencement</Title><P1 id="article-2"><Pnumber>2</Pnumber><P1para><Text>Alternative supplementary terminology order.</Text></P1para></P1></P1group>`,
          }),
        });
        writeFileSync(join(uksiIn, "provenance.jsonl"), uksiProv.join("\n") + "\n");

        const emittedPga = emitUkShardedAtlas({
          inDir: ukpgaIn,
          outDir: ukpgaDir,
          corpusId: "uk-ukpga",
          types: ["ukpga"],
          deterministicTime: "2026-12-18T00:00:00Z",
        });
        const emittedSi = emitUkShardedAtlas({
          inDir: uksiIn,
          outDir: uksiDir,
          corpusId: "uk-uksi",
          types: ["uksi"],
          deterministicTime: "2026-12-18T00:00:00Z",
        });

        writeFileSync(
          join(atlasRoot, "atlas-catalog.json"),
          JSON.stringify(
            {
              version: 1,
              corpora: [
                { type: "ukpga", corpusId: "uk-ukpga", manifestPath: "ukpga/atlas-manifest.json" },
                { type: "uksi", corpusId: "uk-uksi", manifestPath: "uksi/atlas-manifest.json" },
              ],
            },
            null,
            2,
          ),
        );

        const ukpgaSession = await CivicAtlasSession.fromIndexCarBytes(
          new Uint8Array(readFileSync(emittedPga.indexCarPath)),
          { verifyHashes: true },
        );
        for (const s of ukpgaSession.index.slices) {
          await ukpgaSession.loadSliceCarBytes(
            s.sliceId,
            new Uint8Array(readFileSync(join(ukpgaDir, s.filename))),
            { verifyHashes: true },
          );
        }

        const uksiSession = await CivicAtlasSession.fromIndexCarBytes(
          new Uint8Array(readFileSync(emittedSi.indexCarPath)),
          { verifyHashes: true },
        );
        for (const s of uksiSession.index.slices) {
          await uksiSession.loadSliceCarBytes(
            s.sliceId,
            new Uint8Array(readFileSync(join(uksiDir, s.filename))),
            { verifyHashes: true },
          );
        }

        const loader: ShardLoader = {
          async resolveActSession(actIdPath) {
            if (actIdPath.startsWith("ukpga/")) return ukpgaSession;
            if (actIdPath.startsWith("uksi/")) return uksiSession;
            return null;
          },
          async searchCandidateInstruments(query, limit = 5) {
            return uksiSession.searchActs(query, { xmlOnly: true, limit }).map((h) => ({
              idPath: h.act.idPath,
              title: h.act.title,
              corpusId: "uk-uksi",
            }));
          },
        };

        await use({ tmp, atlasRoot, ukpgaDir, uksiDir, ukpgaSession, uksiSession, loader });
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    },
  });

  fixture(
    "completes Agent A -> Agent B -> Agent C offline loop with deduplication, delta transfer, and coexisting explanations",
    async ({ fed }) => {
      // Agent A: single-shard probe on ukpga-1998
      const probe = runReciprocalDeltaV1(fed.ukpgaSession, "ukpga-1998");
      expect(probe.inquiries.length).toBe(1);
      const inquiry = probe.inquiries[0]!;
      expect(inquiry.stopReason).toBe("out_of_shard_instrument");
      expect(inquiry.inputs.sharedLosses).toContain("community law");

      // Agent B: resolves across 3 slices + adds a coexisting alternative explanation
      const { recipe, carBytes } = await resolveInquiryWithLocalShards({
        inquiry,
        loader: fed.loader,
        extraCandidateExplanations: [
          {
            instrumentIdPath: "uksi/2012/1809",
            provisionLocalIds: ["article-2"],
            note: "coexisting_alternative_order",
          },
        ],
      });

      // Discrepancy detected: Withdrawal Act 2018 Sch. 3 omits "or with EU law", not "community law"
      expect(recipe.discrepancies.length).toBe(1);
      expect(recipe.discrepancies[0]!.amendingUri).toBe("ukpga/2018/16#schedule-3");
      expect(recipe.discrepancies[0]!.missingFromAmendingText).toContain("community law");
      expect(recipe.discrepancies[0]!.observedSubstitutePhrases).toContain("or with EU law");

      // Multiple coexisting candidate explanations allowed; intermediate versions explicitly unwitnessed
      expect(recipe.candidateExplanations.length).toBe(2);
      expect(
        recipe.candidateExplanations.every(
          (e) => e.status === "plausible_unwitnessed_intermediate" && e.coexistsWithAlternatives,
        ),
      ).toBe(true);
      expect(recipe.missingPremises.length).toBeGreaterThanOrEqual(1);

      // Deduplication strictly saves bytes & blocks vs naive separate single-clause receipts
      expect(recipe.transferStats.totalUniqueBlocks).toBeLessThan(
        recipe.transferStats.naiveSeparateReceiptBlocks,
      );
      expect(recipe.transferStats.deduplicatedCarBytes).toBeLessThan(
        recipe.transferStats.naiveSeparateReceiptBytes,
      );
      expect(recipe.transferStats.bytesSavedByDeduplication).toBeGreaterThan(0);

      // Agent C: offline verification with ZERO atlas access against caller-pinned roots
      const report = await verifyAndReplayEvidencePackageOffline({
        carBytes,
        recipe,
        expectedSliceRoots: recipe.sliceRoots,
      });
      expect(report.allProvisionsVerified).toBe(true);
      expect(report.allExactQuotesVerified).toBe(true);
      expect(report.allDiscrepanciesReproduced).toBe(true);
      expect(report.inferredSequenceCount).toBe(2);
      expect(report.missingPremises.length).toBeGreaterThanOrEqual(1);
      expect(report.metrics.bytesSavedVsNaiveReceipts).toBeGreaterThan(0);

      // Delta transfer: Agent C already holds Scotland s.57 blocks from a prior receipt
      const priorReceipt = fed.ukpgaSession.exportSectionReceiptCar(
        "ukpga/1998/46#section-57",
        "enacted",
      );
      const priorDecoded = await decodeCarV1BrowserSafe(priorReceipt.carBytes, {
        verifyHashes: true,
      });
      const haveCids = new Set(priorDecoded.blocks.map((b) => b.cid));
      const deltaBuilt = await resolveInquiryWithLocalShards({
        inquiry,
        loader: fed.loader,
        haveCids,
      });
      expect(deltaBuilt.deltaCarBytes.byteLength).toBeLessThan(deltaBuilt.carBytes.byteLength);
      expect(deltaBuilt.recipe.transferStats.receiverAlreadyHeldCids.length).toBeGreaterThanOrEqual(
        4,
      );

      // Agent C replays delta CAR + its own local blocks -> 100% verified
      const localBlocks = new Map(
        priorDecoded.blocks.map((b) => [b.cid, { codec: b.codec, bytes: b.bytes }]),
      );
      const deltaReport = await verifyAndReplayEvidencePackageOffline({
        carBytes: deltaBuilt.deltaCarBytes,
        recipe: deltaBuilt.recipe,
        expectedSliceRoots: deltaBuilt.recipe.sliceRoots,
        localBlocks,
      });
      expect(deltaReport.allProvisionsVerified).toBe(true);
      expect(deltaReport.allExactQuotesVerified).toBe(true);
      expect(deltaReport.allDiscrepanciesReproduced).toBe(true);
    },
  );

  it("does not borrow an instruction from another paragraph, edition, instrument or commentary", () => {
    const one = "1\nIn section 57 of the Scotland Act 1998 (EU law)—\n (a)\nin subsection (2) omit “or with EU law”, and\n (b)\nafter subsection (3) insert—";
    const three = "3In section 24 of the Northern Ireland Act 1998 (EU law)— (a) omit subsection (1)(b).";
    const md = `${one}\n${three}`;
    expect(targetedOmissions(scheduleUri, "enacted", md)).toHaveLength(2);
    expect(targetedOmissions(scheduleUri, "revised", md)).toEqual([]);
    expect(targetedOmissions("ukpga/2018/16#schedule-8", "enacted", md)).toEqual([]);
    for (const invalid of [one, three, `${md}\n${three}`, md.replace("(2)", "(4)"), md.replace("(1)(b)", "(1)(c)"),
      md.replace("Scotland Act", "Unrelated Act"), md.replace("3In", "13In"), md.replace("(a)", "(b)"),
      md.replace("omit “", "insert “"), md.replace("omit “", "see commentary\n (b) omit “"),
      md.replace("omit subsection (1)(b)", "omit “or with EU law”")]) {
      expect(targetedOmissions(scheduleUri, "enacted", invalid)).toEqual([]);
    }
  });

  const partThree = `Part 3
Scotland Act 1998
6
The Scotland Act 1998 is amended as follows.
16
Section 82 is amended as follows.
17
(1)
Section 106 (power to adapt functions) is amended as follows.
(2)
In subsection (5), for “an obligation under EU law” substitute “a retained EU obligation”.
(3)
Omit subsection (7).
18
In section 119, omit subsection (4).
Northern Ireland Act 1998
50
The Northern Ireland Act 1998 is amended as follows.
51
the European Union (Withdrawal) Act 2018
.
55
In the heading of section 24 omit “EU law,”.
56
(1)
Section 27 (quotas for purposes of international etc. obligations) is amended as follows.
(2)
In subsection (1)(a), for “an obligation under EU law” substitute “a retained EU obligation”.
(3)
In subsection (2), for “obligation under EU law” substitute “retained EU obligation”.
(4)
In subsection (4), omit “or an obligation under EU law”.
(5)
After that subsection insert—
>
(4A)
Inserted text.
57`;

  it("requires the enclosing Act, section, paragraph and omission limb in Part 3", () => {
    const read = (md: string) => partThreeOmissions(scheduleUri, "enacted", md);
    expect(read(partThree)).toMatchObject([
      { paragraph:"schedule/3/paragraph/17/3", target:"ukpga/1998/46#section-106-7", operation:"omit_provision", operand:null },
      { paragraph:"schedule/3/paragraph/56/4", target:"ukpga/1998/47#section-27-4", operation:"omit_words", operand:"or an obligation under EU law" },
    ]);
    expect(partThreeOmissions(scheduleUri, "revised", partThree)).toEqual([]);
    expect(partThreeOmissions("ukpga/2018/16#schedule-8", "enacted", partThree)).toEqual([]);
    for (const [before, after] of [
      ["Scotland Act 1998\n6", "Northern Ireland Act 1998\n6"], ["The Scotland Act", "The Wales Act"],
      ["\n17\n", "\nAnother Act 1998\n17\n"], ["\n17\n", "\n>\nquoted text\n17\n"],
      ["Section 27", "Section 106"], ["(3)\nOmit", "(2)\nOmit"], ["(4)\nIn", "(3)\nIn"],
      ["Omit subsection (7).", "In subsection (5), for “EU” substitute “retained EU”."],
      ["(4), omit", "(2), omit"], ["(4), omit", "(4), insert"], ["\n56\n", "\n56\n56\n"],
      ["(4)\nIn", "(4)\n>\nIn"], ["(3)\nOmit", "(3)\n18\nOmit"],
    ] as const) expect(read(partThree.replace(before, after)), before).toEqual([]);
  });

  fixture("replays only the cited Part 3 lead, including from held blocks, never a substitution", async ({ fed }) => {
    const lines: string[] = [];
    for (const [year, num, title, section] of [[1998, 46, "Scotland Act 1998", 106],
      [1998, 47, "Northern Ireland Act 1998", 27], [2018, 16, "Withdrawal Act", 25]] as const) {
      for (const variant of ["enacted", "revised"] as const) {
        const noun = variant === "enacted" ? "obligation under Community law" : "assimilated obligation";
        const body = `A Minister shall make provision for the achievement of an ${noun} as specified in the order ` +
          "by the time specified in the order, where the quantity relates to the United Kingdom or an area including part of the United Kingdom.";
        const ref = num === 46 ? "17/3" : "56/4";
        addProvFile(fed.tmp, lines, { type:"ukpga", year, num, title, variant, xml:makeLegislationXml({
          typeCode:"ukpga", year, num, title, status:variant === "enacted" ? "final" : "revised",
          bodyXml:`<P1group><Title>Quotas</Title><P1 id="section-${section}"><Pnumber>${section}</Pnumber><P1para><Text><CommentaryRef Ref="omission"/>${body}</Text></P1para></P1></P1group>`,
          commentariesXml:`<Commentary id="omission" Type="F"><Para><Text>Omitted by <Citation URI="http://www.legislation.gov.uk/id/ukpga/2018/16">Withdrawal Act</Citation>, <CitationSubRef URI="http://www.legislation.gov.uk/id/ukpga/2018/16/schedule/3/paragraph/${ref}">Sch. 3</CitationSubRef></Text></Para></Commentary>`,
          schedulesXml:year === 2018 ? `<Schedule id="schedule-3"><Number>3</Number><ScheduleBody>\n${partThree}\n</ScheduleBody></Schedule>` : "",
        }) });
      }
    }
    writeFileSync(join(fed.tmp, "provenance.jsonl"), lines.join("\n") + "\n");
    const outDir = join(fed.tmp, "scoped");
    const emitted = emitUkShardedAtlas({ inDir:fed.tmp, outDir, corpusId:"uk-ukpga", types:["ukpga"], deterministicTime:"2026-12-18T00:00:00Z" });
    const session = await CivicAtlasSession.fromIndexCarBytes(readFileSync(emitted.indexCarPath), { verifyHashes:true });
    for (const s of session.index.slices) await session.loadSliceCarBytes(s.sliceId, readFileSync(join(outDir, s.filename)), { verifyHashes:true });
    const loader = { ...fed.loader, resolveActSession:async () => session };
    const inquiry = runReciprocalDeltaV1(session, "ukpga-1998").inquiries[0]!;
    const prior = session.exportSectionReceiptCar(scheduleUri, "enacted");
    const held = await decodeCarV1BrowserSafe(prior.carBytes, { verifyHashes:true });
    const localBlocks = new Map(held.blocks.map(b => [b.cid, { codec:b.codec, bytes:b.bytes }]));
    const { recipe, deltaCarBytes } = await resolveInquiryWithLocalShards({ inquiry, loader, haveCids:new Set(localBlocks.keys()) });
    const expectedSliceRoots = Object.fromEntries(session.index.slices.map(s => [s.sliceId, s.rootSnapshotCid]));
    const params = { carBytes:deltaCarBytes, recipe, expectedInquiry:inquiry, expectedSliceRoots, localBlocks };
    const report = await verifyAndReplayEvidencePackageOffline(params);
    expect(report).toMatchObject({ inquiryOutcome:"supported_lead", discrepancyChecksStatus:"not_applicable", inferredSequenceCount:0,
      verifiedScopedLead:{ operations:partThreeOmissions(scheduleUri, "enacted", partThree) } });
    expect(report.missingPremises).toHaveLength(1);
    const needs = await caseNeeds(params);
    expect(needs.localSubstitutions.map(s => [s.paragraph, s.target, s.after])).toEqual([
      ['schedule/3/paragraph/17/2', 'ukpga/1998/46#section-106-5', 'a retained EU obligation'],
      ['schedule/3/paragraph/56/2', 'ukpga/1998/47#section-27-1-a', 'a retained EU obligation'],
      ['schedule/3/paragraph/56/3', 'ukpga/1998/47#section-27-2', 'retained EU obligation'],
    ]);
    const plan = reconcileNeeds([needs], []);
    expect(plan.queue).toEqual([]);
    expect(plan.discovery).toHaveLength(5);
    for (const row of plan.rows) expect(row.need).toMatchObject({ kind:'discover_edition', version:null, source:null });
    await expect(verifyAndReplayEvidencePackageOffline({ carBytes:deltaCarBytes, recipe, expectedSliceRoots, localBlocks })).rejects.toThrow(/original inquiry/);
    const { packageCid, ...body } = recipe;
    const lead = body.scopedLead!;
    const [a, b] = lead.operations;
    for (const operations of [[], [a!, { ...b!, target:a!.target }], [{ ...a!, paragraph:"schedule/3/paragraph/17/2" }, b!]]) {
      const changed = { ...body, scopedLead:{ ...lead, operations } };
      await expect(verifyAndReplayEvidencePackageOffline({ ...params, recipe:{ ...changed, packageCid:computeDagJsonCid(changed) } })).rejects.toThrow(/did not reproduce/);
    }
    const { inquiryCid, ...original } = inquiry;
    const changed = { ...original, requestedEvidence:{ ...original.requestedEvidence,
      candidateInstruments:original.requestedEvidence.candidateInstruments.map(c => ({ ...c, targetSubRefs:["schedule/3/paragraph/17/2", b!.paragraph] })) } };
    const other = { ...changed, inquiryCid:computeDagJsonCid(changed) };
    expect((await resolveInquiryWithLocalShards({ inquiry:other, loader })).recipe.inquiryOutcome).toBe("abstained_unanswered");
    await expect(verifyAndReplayEvidencePackageOffline({ ...params, expectedInquiry:other })).rejects.toThrow(/did not reproduce/);
    const block = localBlocks.get(lead.amendingSectionBlockCid)!;
    localBlocks.set(lead.amendingSectionBlockCid, { ...block, bytes:Buffer.concat([block.bytes, Buffer.from(" ")]) });
    await expect(verifyAndReplayEvidencePackageOffline(params)).rejects.toThrow(/did not reproduce/);
  });

  fixture('keeps an unnumbered schedule under its parent and constrains missing lookups to original addresses', async ({ fed }) => {
    const { inquiryCid, ...original } = runReciprocalDeltaV1(fed.ukpgaSession, 'ukpga-1998').inquiries[0]!;
    const instrument = 'ssi/2020/278';
    const question = { ...original, requestedEvidence:{ ...original.requestedEvidence, candidateInstruments:[
      { targetIdPath:instrument, targetSubRefs:['regulation/2'], inLocalSlice:false },
      { targetIdPath:instrument + '/schedule', targetSubRefs:[], inLocalSlice:false },
    ] } };
    const inquiry = { ...question, inquiryCid:computeDagJsonCid(question) };
    const { recipe, carBytes } = await resolveInquiryWithLocalShards({ inquiry, loader:fed.loader });
    const expectedSliceRoots = Object.fromEntries(fed.ukpgaSession.index.slices.map(s => [s.sliceId, s.rootSnapshotCid]));
    const input = { expectedInquiry:inquiry, expectedSliceRoots, recipe, carBytes };
    const lookup = { instrument, subRefs:['regulation/2', 'schedule'] };
    expect(recipe.missingPremises.map(m => m.lookup)).toEqual([lookup]);
    const plan = reconcileNeeds([await caseNeeds(input)], []);
    expect(plan.queue).toHaveLength(0);
    expect(plan.discovery).toHaveLength(1);
    expect(plan.rows[0]?.need).toMatchObject({ kind:'discover_instrument', subject:instrument, version:null });
    const { packageCid, ...body } = recipe;
    const altered = { ...body, missingPremises:body.missingPremises.map(m => ({ ...m, lookup:{ ...lookup, subRefs:['schedule/1'] } })) };
    await expect(caseNeeds({ ...input, recipe:{ ...altered, packageCid:computeDagJsonCid(altered) } })).rejects.toThrow(/Unbound/);
  });

  fixture("rejects re-addressed operations even after the sender recomputes the package CID", async ({ fed }) => {
    const inquiry = runReciprocalDeltaV1(fed.ukpgaSession, "ukpga-1998").inquiries[0]!;
    const { recipe, carBytes } = await resolveInquiryWithLocalShards({ inquiry, loader: fed.loader });
    const { packageCid: _cid, ...body } = recipe;
    const d = body.discrepancies[0]!;
    const [scot, ni] = d.operations!;
    expect(scot).toMatchObject({ target: "ukpga/1998/46#section-57-2", operation: "omit_words", operand: "or with EU law" });
    expect(ni).toMatchObject({ target: "ukpga/1998/47#section-24-1-b", operation: "omit_provision", operand: null });
    if (scot?.operation !== "omit_words" || ni?.operation !== "omit_provision") throw Error("Unexpected operation pair");
    for (const discrepancies of [[], [{ ...d, operations: [] }],
      [{ ...d, operations: [{ ...scot!, target: ni!.target }, { ...ni!, target: scot!.target }] }],
      [{ ...d, operations: [{ ...scot!, operand: "Community law" }, ni!] }],
      [{ ...d, amendingVariant: "revised" as const }], [{ ...d, amendingUri: "ukpga/2018/16#schedule-8" }]]) {
      const changed = { ...body, discrepancies };
      const replay = await verifyAndReplayEvidencePackageOffline({ carBytes, expectedInquiry: inquiry,
        expectedSliceRoots: recipe.sliceRoots, recipe: { ...changed, packageCid: computeDagJsonCid(changed) } });
      expect(replay.allProvisionsVerified).toBe(true);
      expect(replay.allDiscrepanciesReproduced).toBe(false);
      expect(replay.inquiryOutcome).toBe("abstained_unanswered");
    }
  });

  fixture(
    "Agent C rejects forged/mismatched caller roots and tampered recipes",
    async ({ fed }) => {
      const probe = runReciprocalDeltaV1(fed.ukpgaSession, "ukpga-1998");
      const { recipe, carBytes } = await resolveInquiryWithLocalShards({
        inquiry: probe.inquiries[0]!,
        loader: fed.loader,
      });

      const wrongRoots = {
        ...recipe.sliceRoots,
        "ukpga-2018": "baguqeeraaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      };
      const badRootReport = await verifyAndReplayEvidencePackageOffline({
        carBytes,
        recipe,
        expectedSliceRoots: wrongRoots,
      });
      expect(badRootReport.allProvisionsVerified).toBe(false);
      const failedProv = badRootReport.verifiedProvisions.find(
        (p) => p.canonicalUri === "ukpga/2018/16#schedule-3",
      );
      expect(failedProv?.verified).toBe(false);
      expect(failedProv?.error).toContain("Expected root mismatch");

      // Tampered recipe fails packageCid check immediately
      await expect(
        verifyAndReplayEvidencePackageOffline({
          carBytes,
          recipe: { ...recipe, missingPremises: [] },
          expectedSliceRoots: recipe.sliceRoots,
        }),
      ).rejects.toThrow(/packageCid mismatch/);
    },
  );

  fixture(
    "buildDeduplicatedEvidenceCar deduplicates shared Act bundles across multiple provisions in one Act",
    async ({ fed }) => {
      const built = buildDeduplicatedEvidenceCar([
        {
          session: fed.uksiSession,
          role: "candidate_explanation",
          canonicalUri: "uksi/2011/1043#article-2",
          variant: "revised",
        },
        {
          session: fed.uksiSession,
          role: "candidate_explanation",
          canonicalUri: "uksi/2011/1043#article-3",
          variant: "revised",
        },
        {
          session: fed.uksiSession,
          role: "candidate_explanation",
          canonicalUri: "uksi/2011/1043#article-6",
          variant: "revised",
        },
      ]);
      // 1 snapshot + 1 mint + 1 bundle + 3 section blocks = 6 unique blocks (vs 15 naive receipt blocks)
      expect(built.uniqueBlockCount).toBe(6);
      expect(built.naiveSeparateReceiptBlocks).toBeGreaterThan(built.uniqueBlockCount);
      expect(built.carBytes.byteLength).toBeLessThan(built.naiveSeparateReceiptBytes);
    },
  );

  fixture(
    "CLI loop: probe, resolve, replay and independently pinned dated supplements",
    { timeout: 20_000 },
    async ({ fed }) => {
      const inqPath = join(fed.tmp, "agent-a-inquiries.jsonl");
      const carPath = join(fed.tmp, "agent-b-evidence.car");
      const recipePath = join(fed.tmp, "agent-b-recipe.json");
      const rootsPath = join(fed.tmp, "agent-c-pinned-roots.json");

      // Process 1: Agent A
      const p1 = spawnSync(
        process.execPath,
        [probeCli, "--atlas", fed.ukpgaDir, "--slice", "ukpga-1998", "--inquiries-out", inqPath, "--summary-only"],
        { encoding: "utf8" },
      );
      expect(p1.status).toBe(0);

      // Process 2: Agent B
      const p2 = spawnSync(
        process.execPath,
        [
          resolveCli,
          "resolve",
          "--atlas",
          fed.atlasRoot,
          "--inquiry",
          inqPath,
          "--out-car",
          carPath,
          "--out-recipe",
          recipePath,
          "--out-roots",
          rootsPath,
          "--json",
        ],
        { encoding: "utf8" },
      );
      expect(p2.status).toBe(0);

      // Process 3: Agent C (clean process, ZERO --atlas argument! Also passes --inquiry for binding check)
      const p3 = spawnSync(
        process.execPath,
        [
          resolveCli,
          "replay",
          "--car",
          carPath,
          "--recipe",
          recipePath,
          "--roots",
          rootsPath,
          "--inquiry",
          inqPath,
          "--json",
        ],
        { encoding: "utf8" },
      );
      expect(p3.status).toBe(0);
      const report = JSON.parse(p3.stdout);
      expect(report.allProvisionsVerified).toBe(true);
      expect(report.allExactQuotesVerified).toBe(true);
      expect(report.allDiscrepanciesReproduced).toBe(true);
      expect(report.inquiryBinding.checked).toBe(true);
      expect(report.inquiryBinding.matched).toBe(true);
      expect(report.inquiryOutcome).toBe("discrepancy_found");
      expect(report.exactTextChecksStatus).toBe("verified");
      expect(report.discrepancyChecksStatus).toBe("verified");
      expect(report.metrics.bytesSavedVsNaiveReceipts).toBeGreaterThan(0);

      // A supplement must not fill an absent date from an instruction or an F-note.
      const sourceDir = join(fed.tmp, "sources");
      mkdirSync(sourceDir);
      const manifest = join(fed.tmp, "manifest.json");
      const rawPath = join(sourceDir, "s.xml");
      const host = "http://www.legislation.gov.uk";
      const uri = `${host}/ukpga/1998/46/section/57`;
      const version = "2011-04-22";
      const raw = `<Legislation xmlns="${host}/namespaces/legislation" IdURI="${host}/id/ukpga/1998/46">
        <dc:identifier xmlns:dc="http://purl.org/dc/elements/1.1/">${uri}/${version}</dc:identifier>
        <Body><P1 id="section-57" DocumentURI="${uri}/${version}"><P2 id="section-57-2" DocumentURI="${uri}/2/${version}">
        <Text>Unexpected <Substitution>reading</Substitution><Footnote>EU law</Footnote></Text></P2></P1></Body></Legislation>`;
      const hash = (s: string) => createHash("sha256").update(s).digest("hex");
      const record = { path:"sources/s.xml", sourceUrl:`${uri.replace("http:","https:")}/${version}/data.xml`,
        retrievedAt:"2026-12-25T01:00:00Z", byteCount:Buffer.byteLength(raw), sha256:hash(raw), mediaType:"application/xml",
        evidenceClasses:["published_provision_text"], xmlIds:["section-57-2"] };
      function supplement(s = record, pin?: string) {
        const body = JSON.stringify({ sources:[s] });
        writeFileSync(manifest, body);
        return spawnSync(process.execPath, [resolveCli, "replay", "--car", carPath, "--recipe", recipePath, "--roots", rootsPath,
          "--inquiry", inqPath, "--dated-manifest", manifest, "--manifest-sha256", pin ?? hash(body), "--json"], { encoding:"utf8" });
      }
      expect(supplement().status).toBe(2);
      writeFileSync(rawPath, raw);
      const observed = supplement();
      expect(observed.status, observed.stderr).toBe(2);
      const result = JSON.parse(observed.stdout);
      expect(result.missingPremises).toEqual(report.missingPremises);
      expect(result.datedReadings.rows).toHaveLength(8);
      expect(result.datedReadings.rows[1]).toMatchObject({ version, status:"observed", text:"Unexpected reading", sha256:hash(raw) });
      expect(result.datedReadings.rows[5].status).toBe("pending");
      expect(supplement(record, "0".repeat(64)).status).toBe(1);
      expect(supplement({ ...record, evidenceClasses:["editorial_annotation"] }).status).toBe(1);
      writeFileSync(rawPath, "or with EU law");
      expect(supplement().status).toBe(1);
      expect(supplement({ ...record, byteCount:14, sha256:hash("or with EU law") }).status).toBe(1);
      rmSync(rawPath);
      const outside = mkdtempSync(join(tmpdir(), "aesa-outside-"));
      try {
        writeFileSync(join(outside, "s.xml"), raw);
        symlinkSync(join(outside, "s.xml"), rawPath);
        expect(supplement().stderr).toContain("Source outside witness directory");
      } finally { rmSync(outside, { recursive:true, force:true }); }
    },
  );

  fixture(
    "rejects crossed-edition inquiry-to-evidence mismatch in both Agent B and Agent C (Audit #1)",
    async ({ fed }) => {
      const probe = runReciprocalDeltaV1(fed.ukpgaSession, "ukpga-1998");
      const originalInquiry = probe.inquiries[0]!;

      // Build a validly hashed inquiry from a DIFFERENT edition (different rootSnapshotCid & section CIDs)
      const { inquiryCid: _oldCid, ...unsignedOrig } = originalInquiry;
      const crossedUnsigned = {
        ...unsignedOrig,
        inputs: {
          ...unsignedOrig.inputs,
          rootSnapshotCid: "baguqeera_different_edition_root_snapshot_cid_000000000000000",
          sectionA: {
            ...unsignedOrig.inputs.sectionA,
            enactedSectionBlockCid: "baguqeera_different_edition_sec_a_enacted_000000000000000000",
            revisedSectionBlockCid: "baguqeera_different_edition_sec_a_revised_000000000000000000",
          },
        },
      };
      const crossedInquiry = {
        ...crossedUnsigned,
        inquiryCid: computeDagJsonCid(crossedUnsigned),
      };

      // 1. Agent B strict default MUST reject resolving the crossed-edition inquiry against fed.loader
      await expect(
        resolveInquiryWithLocalShards({
          inquiry: crossedInquiry,
          loader: fed.loader,
        }),
      ).rejects.toThrow(/Inquiry scope mismatch/);

      // 2. Even if B explicitly opts into allowScopeMismatch, recipe marks scope_mismatch AND Agent C rejects it when given crossedInquiry!
      const mismatchPkg = await resolveInquiryWithLocalShards({
        inquiry: crossedInquiry,
        loader: fed.loader,
        allowScopeMismatch: true,
      });
      expect(mismatchPkg.recipe.inquiryOutcome).toBe("scope_mismatch");
      expect(mismatchPkg.recipe.scopeMismatches.length).toBeGreaterThanOrEqual(3);

      const cReport = await verifyAndReplayEvidencePackageOffline({
        carBytes: mismatchPkg.carBytes,
        recipe: mismatchPkg.recipe,
        expectedSliceRoots: mismatchPkg.recipe.sliceRoots,
        expectedInquiry: crossedInquiry,
      });
      expect(cReport.allProvisionsVerified).toBe(true); // inclusion in B's edition is valid
      expect(cReport.inquiryBinding.checked).toBe(true);
      expect(cReport.inquiryBinding.matched).toBe(false); // but it does NOT answer A's inquiry!
      expect(cReport.inquiryOutcome).toBe("scope_mismatch");

      // 3. Handing a genuinely valid package from originalInquiry to C alongside crossedInquiry also fails binding!
      const validPkg = await resolveInquiryWithLocalShards({
        inquiry: originalInquiry,
        loader: fed.loader,
      });
      const cCrossReport = await verifyAndReplayEvidencePackageOffline({
        carBytes: validPkg.carBytes,
        recipe: validPkg.recipe,
        expectedSliceRoots: validPkg.recipe.sliceRoots,
        expectedInquiry: crossedInquiry,
      });
      expect(cCrossReport.inquiryBinding.checked).toBe(true);
      expect(cCrossReport.inquiryBinding.matched).toBe(false);
      expect(cCrossReport.inquiryOutcome).toBe("scope_mismatch");
    },
  );

  fixture(
    "marks empty negative-control inquiries as abstained_unanswered and not_applicable checks (Audit #3)",
    async ({ fed }) => {
      const probe = runReciprocalDeltaV1(fed.ukpgaSession, "ukpga-1998");
      const base = probe.inquiries[0]!;
      const { inquiryCid: _old, ...unsignedBase } = base;
      // Construct an unresolved no_shared_f_note_target inquiry with short/unmatched bigrams -> 0 text findings, 0 discrepancies
      const negUnsigned = {
        ...unsignedBase,
        questionKind: "find_common_cause_for_shared_delta" as const,
        stopReason: "no_shared_f_note_target" as const,
        inputs: {
          ...unsignedBase.inputs,
          sharedGains: ["a the"],
          sharedLosses: ["xy zq"],
        },
        requestedEvidence: {
          candidateInstruments: [],
          requiredCheck: "Check whether a common cause exists or abstain.",
        },
      };
      const negInquiry = {
        ...negUnsigned,
        inquiryCid: computeDagJsonCid(negUnsigned),
      };

      const { recipe, carBytes } = await resolveInquiryWithLocalShards({
        inquiry: negInquiry,
        loader: fed.loader,
      });
      expect(recipe.inquiryOutcome).toBe("abstained_unanswered");
      expect(recipe.exactTextFindings).toHaveLength(0);
      expect(recipe.discrepancies).toHaveLength(0);

      const report = await verifyAndReplayEvidencePackageOffline({
        carBytes,
        recipe,
        expectedSliceRoots: recipe.sliceRoots,
        expectedInquiry: negInquiry,
      });
      expect(report.allProvisionsVerified).toBe(true);
      expect(report.inquiryBinding.matched).toBe(true);
      expect(report.inquiryOutcome).toBe("abstained_unanswered");
      expect(report.exactTextChecksStatus).toBe("not_applicable");
      expect(report.discrepancyChecksStatus).toBe("not_applicable");
    },
  );

  it("committed offline fixture + demo-chronoscope-offline.sh succeed from a fresh checkout", { timeout: 20_000 }, () => {
    const demoScript = fileURLToPath(
      new URL("../../scripts/demo-chronoscope-offline.sh", import.meta.url),
    );
    const res = spawnSync("bash", [demoScript], { encoding: "utf8" });
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).toContain("formatting_only_under_norm_v1");
    expect(res.stdout).toContain("4 __omitted__");
    expect(res.stdout).toContain("incomplete_evidence");
    expect(res.stdout).toContain("inquiry binding: MATCHED");
    expect(res.stdout).toContain("verified provisions: 8/8 | quotes: 7/7 (verified) | discrepancies reproduced: 1/1 (verified)");
    expect(res.stdout).toContain("cap:0a-graph [doc_capability, witnessed]");
    expect(res.stdout).toContain("-> [relevant]");
    expect(res.stdout).toContain("-> [duplicate]");
    expect(res.stdout).toContain("-> [unrelated]");
    expect(res.stdout).toContain("-> [contradictory]");
    expect(res.stdout).toContain("OK: offline Chronoscope §1-§4 demo passed end-to-end.");
  });
});
