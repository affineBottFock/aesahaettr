import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";

import { emitUkShardedAtlas } from "../../civic/atlas-emitter.ts";
import { CivicAtlasSession } from "../../civic/atlas-reader.ts";
import { buildL1SearchIndex, prepareL1Probe, queryL1SearchIndex } from "../../civic/atlas-types.ts";
import {
  CIVIC_INQUIRY_TYPE,
  RECIPROCAL_DELTA_PAIR_TYPE,
  RECIPROCAL_DELTA_POLICY_V1,
  RECIPROCAL_DELTA_RUN_TYPE,
  extractHeadinglessAsciiBigramsV1,
  runReciprocalDeltaV1,
} from "../../civic/reciprocal-delta.ts";

const probeCli = fileURLToPath(new URL("../../scripts/probe-parallels.mjs", import.meta.url));

function makeActXml(opts: {
  readonly year: number;
  readonly num: number;
  readonly title: string;
  readonly status: "revised" | "final";
  readonly sectionsXml: string;
  readonly commentariesXml?: string;
}): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<Legislation xmlns="http://www.legislation.gov.uk/namespaces/legislation"
  DocumentURI="http://www.legislation.gov.uk/ukpga/${opts.year}/${opts.num}"
  IdURI="http://www.legislation.gov.uk/id/ukpga/${opts.year}/${opts.num}"
  NumberOfProvisions="3" RestrictExtent="E+W+S+N.I." RestrictStartDate="${opts.year}-01-01">
  <ukm:Metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dct="http://purl.org/dc/terms/" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:ukm="http://www.legislation.gov.uk/namespaces/metadata">
    <dc:title>${opts.title}</dc:title>
    <ukm:PrimaryMetadata>
      <ukm:DocumentClassification><ukm:DocumentStatus Value="${opts.status}"/></ukm:DocumentClassification>
      <ukm:Year Value="${opts.year}"/><ukm:Number Value="${opts.num}"/>
    </ukm:PrimaryMetadata>
  </ukm:Metadata>
  <Primary><Body>${opts.sectionsXml}</Body></Primary>
  ${opts.commentariesXml ? `<Commentaries>${opts.commentariesXml}</Commentaries>` : ""}
</Legislation>`;
}

describe("civic/reciprocal-delta bounded JSONL probe & inquiry generator (Chronoscope §2)", () => {
  it('keeps prepared single-slice scores and tie order identical to the frozen BM25 query', () => {
    const index = buildL1SearchIndex('test', Array.from({ length:56 }, (_, i) => ({
      canonicalUri:`test#section-${i}`, actIdPath:'test', actTitle:'Equality', year:1998,
      sectionNumber:'1', sectionTitle:'Title', sectionBlockCid:`block-${i}`,
      plainText:['alpha beta', 'beta gamma', 'gamma delta', 'delta alpha'][i % 4]! + ' word'.repeat(i % 3),
    })));
    const search = prepareL1Probe(index);
    for (const query of ['gamma alpha', 'delta gamma gamma beta', '', 'absent', 'title alpha', 'alpha beta gamma delta', 'gamma alpha']) {
      for (const limit of [1, 3, 10, 56, 0]) expect(search(query, limit)).toEqual(queryL1SearchIndex(index, query, limit));
    }
  });

  const fixture = it.extend<{
    atlas: { tmp: string; outDir: string; session: CivicAtlasSession };
  }>({
    atlas: async ({}, use) => {
      const tmp = mkdtempSync(join(tmpdir(), "aesa-uk-probe-"));
      try {
        const inDir = join(tmp, "in");
        const outDir = join(tmp, "atlas");
        mkdirSync(join(inDir, "raw", "ukpga", "1998"), { recursive: true });

        // Pair 1 (parallel uncited, shared loss "community law", shared out-of-shard F-note ukpga/2018/16):
        //   ukpga/1998/46#section-57 <-> ukpga/1998/47#section-24
        // Pair 2 (parallel uncited, shared delta "judicial committee" -> "supreme court", NO shared F-note):
        //   ukpga/1998/46#section-33 <-> ukpga/1998/47#section-11
        // Pair 3 (directly cited pair — MUST be excluded):
        //   ukpga/1998/46#section-90 <-> ukpga/1998/47#section-90
        const body46s57En =
          "A member of the Scottish Executive has no power to make any subordinate legislation, or to do any other act, so far as the legislation or act is incompatible with any of the Convention rights or with Community law in matters devolved to Scotland.";
        const body46s57Rev =
          "A member of the Scottish Government has no power to make any subordinate legislation, or to do any other act, so far as the legislation or act is incompatible with any of the Convention rights .... in matters devolved to Scotland.";

        const body47s24En =
          "A Minister or Northern Ireland department has no power to make, confirm or approve any subordinate legislation, or to do any other act, so far as the legislation or act is incompatible with any of the Convention rights or with Community law in matters devolved to Northern Ireland.";
        const body47s24Rev =
          "A Minister or Northern Ireland department has no power to make, confirm or approve any subordinate legislation, or to do any other act, so far as the legislation or act is incompatible with any of the Convention rights .... in matters devolved to Northern Ireland.";

        const body46s33En =
          "The Advocate General, the Lord Advocate or the Attorney General may refer the question of whether a Bill or any provision of a Bill would be within the legislative competence of the Parliament to the Judicial Committee for decision before Royal Assent.";
        const body46s33Rev =
          "The Advocate General, the Lord Advocate or the Attorney General may refer the question of whether a Bill or any provision of a Bill would be within the legislative competence of the Parliament to the Supreme Court for decision before Royal Assent.";

        const body47s11En =
          "The Attorney General for Northern Ireland may refer the question of whether a provision of a Bill would be within the legislative competence of the Assembly to the Judicial Committee for decision before Royal Assent is sought.";
        const body47s11Rev =
          "The Attorney General for Northern Ireland may refer the question of whether a provision of a Bill would be within the legislative competence of the Assembly to the Supreme Court for decision before Royal Assent is sought.";

        const bodyCited =
          "Special transitional lighthouse telemetry reporting obligations concerning coastal buoy calibration intervals and maritime meteorological telemetry logs apply equally across harbour authorities.";

        const xml46En = Buffer.from(
          makeActXml({
            year: 1998,
            num: 46,
            title: "Scotland Control Act 1998",
            status: "final",
            sectionsXml: `
              <P1group><Title>Community law and Convention rights</Title><P1 id="section-57"><Pnumber>57</Pnumber><P1para><Text>${body46s57En}</Text></P1para></P1></P1group>
              <P1group><Title>Scrutiny of Bills</Title><P1 id="section-33"><Pnumber>33</Pnumber><P1para><Text>${body46s33En}</Text></P1para></P1></P1group>
              <P1group><Title>Harbour telemetry</Title><P1 id="section-90"><Pnumber>90</Pnumber><P1para><Text>${bodyCited} Old coastal beacon schedule applies.</Text></P1para></P1></P1group>`,
          }),
          "utf8",
        );

        const xml46Rev = Buffer.from(
          makeActXml({
            year: 1998,
            num: 46,
            title: "Scotland Control Act 1998",
            status: "revised",
            sectionsXml: `
              <P1group><Title>Convention rights</Title><P1 id="section-57"><Pnumber>57</Pnumber><P1para><Text><CommentaryRef Ref="key-eu-s57"/>${body46s57Rev}</Text></P1para></P1></P1group>
              <P1group><Title>Scrutiny of Bills</Title><P1 id="section-33"><Pnumber>33</Pnumber><P1para><Text>${body46s33Rev}</Text></P1para></P1></P1group>
              <P1group><Title>Harbour telemetry</Title><P1 id="section-90"><Pnumber>90</Pnumber><P1para><Text>${bodyCited} See <Citation URI="http://www.legislation.gov.uk/id/ukpga/1998/47">NI Control Act</Citation>.</Text></P1para></P1></P1group>`,
            commentariesXml: `
              <Commentary id="key-eu-s57" Type="F"><Para><Text>Words in s. 57 omitted (31.12.2020) by <Citation URI="http://www.legislation.gov.uk/id/ukpga/2018/16">European Union (Withdrawal) Act 2018</Citation>, <CitationSubRef URI="http://www.legislation.gov.uk/id/ukpga/2018/16/schedule/3/paragraph/1">Sch. 3 para. 1</CitationSubRef></Text></Para></Commentary>`,
          }),
          "utf8",
        );

        const xml47En = Buffer.from(
          makeActXml({
            year: 1998,
            num: 47,
            title: "Northern Ireland Control Act 1998",
            status: "final",
            sectionsXml: `
              <P1group><Title>Community law, Convention rights etc</Title><P1 id="section-24"><Pnumber>24</Pnumber><P1para><Text>${body47s24En}</Text></P1para></P1></P1group>
              <P1group><Title>Scrutiny by court</Title><P1 id="section-11"><Pnumber>11</Pnumber><P1para><Text>${body47s11En}</Text></P1para></P1></P1group>
              <P1group><Title>Harbour telemetry</Title><P1 id="section-90"><Pnumber>90</Pnumber><P1para><Text>${bodyCited} Old coastal beacon schedule applies.</Text></P1para></P1></P1group>`,
          }),
          "utf8",
        );

        const xml47Rev = Buffer.from(
          makeActXml({
            year: 1998,
            num: 47,
            title: "Northern Ireland Control Act 1998",
            status: "revised",
            sectionsXml: `
              <P1group><Title>Convention rights etc</Title><P1 id="section-24"><Pnumber>24</Pnumber><P1para><Text><CommentaryRef Ref="key-eu-s24"/>${body47s24Rev}</Text></P1para></P1></P1group>
              <P1group><Title>Scrutiny by court</Title><P1 id="section-11"><Pnumber>11</Pnumber><P1para><Text>${body47s11Rev}</Text></P1para></P1></P1group>
              <P1group><Title>Harbour telemetry</Title><P1 id="section-90"><Pnumber>90</Pnumber><P1para><Text>${bodyCited} Modern digital beacon schedule applies.</Text></P1para></P1></P1group>`,
            commentariesXml: `
              <Commentary id="key-eu-s24" Type="F"><Para><Text>Words in s. 24 omitted (31.12.2020) by <Citation URI="http://www.legislation.gov.uk/id/ukpga/2018/16">European Union (Withdrawal) Act 2018</Citation>, <CitationSubRef URI="http://www.legislation.gov.uk/id/ukpga/2018/16/schedule/3/paragraph/3">Sch. 3 para. 3</CitationSubRef></Text></Para></Commentary>`,
          }),
          "utf8",
        );

        const files = [
          { path: "raw/ukpga/1998/46_en.xml.gz", buf: xml46En, num: "46", title: "Scotland Control Act 1998", variant: "enacted" },
          { path: "raw/ukpga/1998/46.xml.gz", buf: xml46Rev, num: "46", title: "Scotland Control Act 1998", variant: "revised" },
          { path: "raw/ukpga/1998/47_en.xml.gz", buf: xml47En, num: "47", title: "Northern Ireland Control Act 1998", variant: "enacted" },
          { path: "raw/ukpga/1998/47.xml.gz", buf: xml47Rev, num: "47", title: "Northern Ireland Control Act 1998", variant: "revised" },
        ] as const;

        const provLines: string[] = [];
        for (const f of files) {
          writeFileSync(join(inDir, f.path), gzipSync(f.buf));
          provLines.push(
            JSON.stringify({
              idPath: `ukpga/1998/${f.num}`,
              slug: `ukpga_1998_${f.num}`,
              type: "ukpga",
              year: 1998,
              number: f.num,
              title: f.title,
              variant: f.variant,
              status: "ok",
              sourceUrl: `https://www.legislation.gov.uk/ukpga/1998/${f.num}/${f.variant === "enacted" ? "enacted/" : ""}data.xml`,
              localRelPath: f.path,
              rawXmlSha256: createHash("sha256").update(f.buf).digest("hex"),
              rawXmlBytes: f.buf.byteLength,
              storedBytes: 100,
              httpStatus: 200,
              lastModified: null,
              etag: null,
              feedUpdated: "2024-01-01T00:00:00Z",
              fetchedAt: "2026-12-13T23:00:00Z",
            }),
          );
        }
        writeFileSync(join(inDir, "provenance.jsonl"), provLines.join("\n") + "\n");

        const emitted = emitUkShardedAtlas({
          inDir,
          outDir,
          types: ["ukpga"],
          deterministicTime: "2026-12-13T23:00:00Z",
        });

        const session = await CivicAtlasSession.fromIndexCarBytes(
          new Uint8Array(readFileSync(emitted.indexCarPath)),
        );
        const slice98 = session.getSliceDescriptor("ukpga-1998")!;
        await session.loadSliceCarBytes(
          "ukpga-1998",
          new Uint8Array(readFileSync(join(outDir, slice98.filename))),
          { verifyHashes: true },
        );

        await use({ tmp, outDir, session });
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    },
  });

  fixture("does not let insertion order choose either edition of an ambiguous address", ({ atlas }) => {
    const { session } = atlas;
    const baseline = runReciprocalDeltaV1(session, "ukpga-1998");
    const subject = baseline.pairs.find(p => p.hasSharedFNoteTarget)!.a;
    const original = session.getActVersion.bind(session);
    for (const edition of ["revised", "enacted"] as const) {
      const version = original(subject.actIdPath, edition)!;
      const ref = version.bundle.sections.find(s => s.canonicalUri === subject.canonicalUri)!;
      const other = { ...ref, sectionBlockCid: "missing-ineligible-sibling" };
      const spy = vi.spyOn(session, "getActVersion");
      const run = (reverse: boolean) => {
        const sections = version.bundle.sections.flatMap(s => s === ref ? (reverse ? [other, ref] : [ref, other]) : [s]);
        spy.mockImplementation((id, v) => id === subject.actIdPath && v === edition
          ? { ...version, bundle: { ...version.bundle, sections } } : original(id, v));
        const { summary, pairs, inquiries } = runReciprocalDeltaV1(session, "ukpga-1998");
        return { counts: summary.counts, ambiguous: summary.ambiguousReferences, pairs, inquiries };
      };
      try {
        const first = run(false);
        expect(run(true)).toEqual(first);
        expect(first.ambiguous).toEqual([{ variant:edition, canonicalUri:subject.canonicalUri,
          sectionBlockCids:[ref.sectionBlockCid, other.sectionBlockCid].sort() }]);
        expect(first.counts.eligibleQueries).toBe(edition === "revised" ? 5 : 6);
        expect(first.inquiries.some(i => [i.inputs.sectionA, i.inputs.sectionB].some(s => s.canonicalUri === subject.canonicalUri))).toBe(false);
      } finally { spy.mockRestore(); }
    }
    const both = vi.spyOn(session, "getActVersion").mockImplementation((id, variant) => {
      const version = original(id, variant);
      if (!version || id !== subject.actIdPath) return version;
      const sections = version.bundle.sections.flatMap(ref => ref.canonicalUri === subject.canonicalUri
        ? [ref, { ...ref, sectionBlockCid:"missing-sibling" }] : [ref]);
      return { ...version, bundle:{ ...version.bundle, sections } };
    });
    try {
      const { summary } = runReciprocalDeltaV1(session, "ukpga-1998");
      expect(summary.ambiguousReferences.map(r => r.variant)).toEqual(["enacted", "revised"]);
    } finally { both.mockRestore(); }
  });

  fixture("discovers uncited reciprocal parallel deltas, excludes cited pairs, and generates non-executing inquiries", ({ atlas }) => {
    const { session } = atlas;
    const res = runReciprocalDeltaV1(session, "ukpga-1998");

    const rows: string[] = [];
    const sampled = runReciprocalDeltaV1(session, 'ukpga-1998', {}, row => rows.push(row.disposition));
    expect(rows.sort()).toEqual(['directCitation', 'directCitation', ...Array(4).fill('sharedDelta')]);
    expect(sampled.inquiries).toEqual(res.inquiries);
    expect(sampled.pairs).toEqual(res.pairs);
    expect(runReciprocalDeltaV1(session, 'ukpga-1998', { minMarkdownLen:1000 }).summary.counts.tooShort).toBe(6);
    expect(runReciprocalDeltaV1(session, 'ukpga-1998', { maxMarkdownLen:150 }).summary.counts.tooLong).toBe(6);
    expect(res.summary.policyId).toBe(RECIPROCAL_DELTA_POLICY_V1);
    expect(res.summary.counts.eligibleQueries).toBe(6);
    expect(res.summary.counts.mutualPairs).toBe(3);
    expect(res.summary.counts.excludedByDirectCitation).toBe(1);
    expect(res.summary.counts.uncitedMutualPairs).toBe(2);
    expect(res.summary.counts.withBothEnacted).toBe(2);
    expect(res.summary.counts.withSharedDelta).toBe(2);
    expect(res.summary.counts.withSharedFNoteTarget).toBe(1);
    expect(res.summary.stopReason).toBe("completed");

    // Verify Discovery A analog: s.57 <-> s.24 lost "community law" & points out-of-shard to ukpga/2018/16
    const pairA = res.pairs.find((p) => p.a.canonicalUri === "ukpga/1998/46#section-57")!;
    expect(pairA.b.canonicalUri).toBe("ukpga/1998/47#section-24");
    expect(pairA.sharedLosses).toContain("community law");
    expect(pairA.hasSharedFNoteTarget).toBe(true);
    expect(pairA.postSelectionCorroboration.sharedTargetIdPaths).toEqual(["ukpga/2018/16"]);

    // Verify Discovery B analog: s.33 <-> s.11 swapped "judicial committee" -> "supreme court" with no shared F-note
    const pairB = res.pairs.find((p) => p.a.canonicalUri === "ukpga/1998/46#section-33")!;
    expect(pairB.b.canonicalUri).toBe("ukpga/1998/47#section-11");
    expect(pairB.sharedLosses).toContain("judicial committee");
    expect(pairB.sharedGains).toContain("supreme court");
    expect(pairB.hasSharedFNoteTarget).toBe(false);

    // Verify generated inquiries: one out-of-shard instrument check, one missing common cause check
    expect(res.inquiries).toHaveLength(2);
    for (const inq of res.inquiries) {
      expect(inq.type).toBe(CIVIC_INQUIRY_TYPE);
      expect(inq.authority).toBe("none");
      expect(inq.acceptance.allowAbstention).toBe(true);
      expect(inq.acceptance.requiresIndependentRootCheck).toBe(true);
    }
    const inqA = res.inquiries.find((i) => i.inputs.sectionA.canonicalUri === "ukpga/1998/46#section-57")!;
    expect(inqA.questionKind).toBe("inspect_shared_amending_instrument");
    expect(inqA.stopReason).toBe("out_of_shard_instrument");
    expect(inqA.requestedEvidence.candidateInstruments[0]?.targetIdPath).toBe("ukpga/2018/16");
    expect(inqA.requestedEvidence.candidateInstruments[0]?.inLocalSlice).toBe(false);

    const inqB = res.inquiries.find((i) => i.inputs.sectionA.canonicalUri === "ukpga/1998/46#section-33")!;
    expect(inqB.questionKind).toBe("find_common_cause_for_shared_delta");
    expect(inqB.stopReason).toBe("no_shared_f_note_target");

    // Re-running is strictly deterministic (identical artifact & inquiry CIDs)
    const res2 = runReciprocalDeltaV1(session, "ukpga-1998");
    expect(res2.pairs.map((p) => p.artifactCid)).toEqual(res.pairs.map((p) => p.artifactCid));
    expect(res2.inquiries.map((i) => i.inquiryCid)).toEqual(res.inquiries.map((i) => i.inquiryCid));
  });

  fixture("respects --budget-candidates and emits clean JSONL via scripts/probe-parallels.mjs", ({ atlas }) => {
    const { outDir, tmp } = atlas;
    const inqOut = join(tmp, "inquiries.jsonl");
    const run = spawnSync(
      process.execPath,
      [
        probeCli,
        "--atlas",
        outDir,
        "--slice",
        "ukpga-1998",
        "--budget-candidates",
        "1",
        "--inquiries-out",
        inqOut,
        "--jsonl",
      ],
      { encoding: "utf8" },
    );
    expect(run.status, run.stderr).toBe(0);
    const records = run.stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));

    expect(records[0].type).toBe(RECIPROCAL_DELTA_RUN_TYPE);
    expect(records[0].truncated).toBe(true);
    expect(records[0].stopReason).toBe("budget_candidates_reached");
    expect(records[0].counts.emittedPairs).toBe(1);

    const pairRecs = records.filter((r) => r.type === RECIPROCAL_DELTA_PAIR_TYPE);
    expect(pairRecs).toHaveLength(1);

    const savedInquiries = readFileSync(inqOut, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(savedInquiries).toHaveLength(1);
    expect(savedInquiries[0].type).toBe(CIVIC_INQUIRY_TYPE);
    expect(savedInquiries[0].authority).toBe("none");
  });

  it("extractHeadinglessAsciiBigramsV1 removes only the first heading and keeps lowercase ASCII bigrams", () => {
    const bigrams = extractHeadinglessAsciiBigramsV1(
      "## Section 57 — Community law\n\nIncompatible with Community law and Convention rights.",
    );
    expect(bigrams.has("section community")).toBe(false);
    expect(bigrams.has("community law")).toBe(true);
    expect(bigrams.has("convention rights")).toBe(true);
  });

  fixture("reports droppedInquiriesByBudget and budget_bytes_reached when maxBytes drops an inquiry (Audit #3)", ({ atlas }) => {
    const { session } = atlas;
    // Measure bytes of one pair so we set a tight budget that fits the pair(s) or drops at least one inquiry
    const full = runReciprocalDeltaV1(session, "ukpga-1998");
    expect(full.pairs.length).toBeGreaterThanOrEqual(1);
    expect(full.inquiries.length).toBeGreaterThanOrEqual(1);

    const firstPairBytes = new TextEncoder().encode(JSON.stringify(full.pairs[0])).byteLength;
    const tight = runReciprocalDeltaV1(session, "ukpga-1998", {
      maxBytes: firstPairBytes + 64,
    });
    expect(tight.summary.truncated).toBe(true);
    expect(tight.summary.stopReason).toBe("budget_bytes_reached");
    expect(tight.summary.counts.emittedPairs).toBe(1);
    expect(tight.summary.counts.emittedInquiries).toBe(0);
    expect(tight.summary.counts.droppedInquiriesByBudget).toBeGreaterThanOrEqual(1);
  });
});
