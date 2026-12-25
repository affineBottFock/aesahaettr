#!/usr/bin/env node
/**
 * Synthetic teaching passages, not publisher XML or acquisition records.
 * Deterministic generator for the tiny offline Chronoscope fixture
 * (`fixtures/chronoscope-uk-mini/`).
 *
 * Emits a self-contained, two-corpus (`uk-ukpga` + `uk-uksi`), three-slice
 * (`ukpga-1998`, `ukpga-2018`, `uksi-2011`) verifiable atlas + caller-pinned
 * `pinned-roots.json` (~45 KB total) so an outside coding agent on a fresh
 * checkout can exercise Chronoscope §0–§3 end-to-end with zero network,
 * zero backend, and zero author account.
 *
 * Usage:
 *   node scripts/build-chronoscope-fixture.mjs
 */

import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

import { emitUkShardedAtlas } from "../civic/atlas-emitter.ts";
import { CivicAtlasSession } from "../civic/atlas-reader.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const mvpRoot = resolve(__dirname, "..");
const outRoot = join(mvpRoot, "fixtures", "chronoscope-uk-mini");
const DETERMINISTIC_TIME = "2026-12-18T00:00:00Z";

function makeLegislationXml(opts) {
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

function addProvFile(inDir, provLines, opts) {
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
      fetchedAt: DETERMINISTIC_TIME,
    }),
  );
}

const tmp = mkdtempSync(join(tmpdir(), "aesa-chron-fixture-"));
try {
  const ukpgaIn = join(tmp, "in-ukpga");
  const uksiIn = join(tmp, "in-uksi");
  mkdirSync(ukpgaIn, { recursive: true });
  mkdirSync(uksiIn, { recursive: true });

  rmSync(join(outRoot, "ukpga"), { recursive: true, force: true });
  rmSync(join(outRoot, "uksi"), { recursive: true, force: true });
  const ukpgaDir = join(outRoot, "ukpga");
  const uksiDir = join(outRoot, "uksi");
  mkdirSync(ukpgaDir, { recursive: true });
  mkdirSync(uksiDir, { recursive: true });

  const ukpgaProv = [];

  // 1. Human Rights Act 1998 (§11 formatting control + §6 omission-marker control)
  addProvFile(ukpgaIn, ukpgaProv, {
    type: "ukpga",
    year: 1998,
    num: 42,
    title: "Human Rights Act 1998",
    variant: "enacted",
    xml: makeLegislationXml({
      typeCode: "ukpga",
      year: 1998,
      num: 42,
      title: "Human Rights Act 1998",
      status: "final",
      bodyXml: `
        <P1group><Title>Acts of public authorities.</Title><P1 id="section-6"><Pnumber>6</Pnumber><P1para><P2 id="section-6-1"><Pnumber>1</Pnumber><P2para><Text>It is unlawful for a public authority to act in a way which is incompatible with a Convention right.</Text></P2para></P2><P2 id="section-6-4"><Pnumber>4</Pnumber><P2para><Text>In subsection (3) “court” includes a tribunal and the House of Lords in its judicial capacity.</Text></P2para></P2></P1para></P1></P1group>
        <P1group><Title>Safeguard for existing human rights.</Title><P1 id="section-11"><Pnumber>11</Pnumber><P1para><Text>A person’s reliance on a Convention right does not restrict—</Text><P3 id="section-11-a"><Pnumber>a</Pnumber><P3para><Text>any other right or freedom conferred on him by or under any law having effect in any part of the United Kingdom; or</Text></P3para></P3><P3 id="section-11-b"><Pnumber>b</Pnumber><P3para><Text>his right to make any claim or bring any proceedings which he could make or bring apart from sections 7 to 9.</Text></P3para></P3></P1para></P1></P1group>`,
    }),
  });
  addProvFile(ukpgaIn, ukpgaProv, {
    type: "ukpga",
    year: 1998,
    num: 42,
    title: "Human Rights Act 1998",
    variant: "revised",
    xml: makeLegislationXml({
      typeCode: "ukpga",
      year: 1998,
      num: 42,
      title: "Human Rights Act 1998",
      status: "revised",
      bodyXml: `
        <P1group><Title>Acts of public authorities</Title><P1 id="section-6"><Pnumber>6</Pnumber><P1para><P2 id="section-6-1"><Pnumber>1</Pnumber><P2para><Text>It is unlawful for a public authority to act in a way which is incompatible with a Convention right.</Text></P2para></P2><P2 id="section-6-4"><Pnumber>4</Pnumber><P2para><Text><CommentaryRef Ref="key-hra-s6-4"/>. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . .</Text></P2para></P2></P1para></P1></P1group>
        <P1group><Title>Safeguard for existing human rights</Title><P1 id="section-11"><Pnumber>11</Pnumber><P1para><Text>A person’s reliance on a Convention right does not restrict—</Text><P3 id="section-11-a"><Pnumber>a</Pnumber><P3para><Text>any other right or freedom conferred on him by or under any law having effect in any part of the United Kingdom; or</Text></P3para></P3><P3 id="section-11-b"><Pnumber>b</Pnumber><P3para><Text>his right to make any claim or bring any proceedings which he could make or bring apart from sections 7 to 9.</Text></P3para></P3></P1para></P1></P1group>`,
      commentariesXml: `<Commentary id="key-hra-s6-4" Type="F"><Para><Text>S. 6(4) repealed (1.10.2009) by Constitutional Reform Act 2005 (c. 4), Sch. 18 Pt. 5</Text></Para></Commentary>`,
    }),
  });

  // 2. Scotland Act 1998 (§57 — reciprocal partner A, shared loss "community law", out-of-shard F-note ukpga/2018/16)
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
      bodyXml: `<P1group><Title>Community law and Convention rights.</Title><P1 id="section-57"><Pnumber>57</Pnumber><P1para><Text>(2) A member of the Scottish Executive has no power to make any subordinate legislation, or to do any other act, so far as the legislation or act is incompatible with any of the Convention rights or with Community law.</Text></P1para></P1></P1group>`,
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

  // 3. Northern Ireland Act 1998 (§24 — reciprocal partner B, shared loss "community law", out-of-shard F-note ukpga/2018/16)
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
      bodyXml: `<P1group><Title>Community law, Convention rights etc.</Title><P1 id="section-24"><Pnumber>24</Pnumber><P1para><Text>(1) A Minister or Northern Ireland department has no power to make, confirm or approve any subordinate legislation, or to do any act, so far as the legislation or act— (a) is incompatible with any of the Convention rights; (b) is incompatible with Community law;</Text></P1para></P1></P1group>`,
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
      bodyXml: `<P1group><Title>Convention rights etc.</Title><P1 id="section-24"><Pnumber>24</Pnumber><P1para><Text><CommentaryRef Ref="key-euwa-s24"/>(1) A Minister or Northern Ireland department has no power to make, confirm or approve any subordinate legislation, or to do any act, so far as the legislation or act— (a) is incompatible with any of the Convention rights; (b) . . . .</Text></P1para></P1></P1group>`,
      commentariesXml: `<Commentary id="key-euwa-s24" Type="F"><Para><Text>S. 24(1)(b) omitted (31.12.2020) by <Citation URI="http://www.legislation.gov.uk/id/ukpga/2018/16">European Union (Withdrawal) Act 2018</Citation>, <CitationSubRef URI="http://www.legislation.gov.uk/id/ukpga/2018/16/schedule/3/paragraph/3/a">Sch. 3 para. 3(a)</CitationSubRef></Text></Para></Commentary>`,
    }),
  });

  // 4. European Union (Withdrawal) Act 2018 (separate slice ukpga-2018 — Sch. 3 omits "or with EU law")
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

  // 5. Treaty of Lisbon (Changes in Terminology) Order 2011 (separate corpus uk-uksi, slice uksi-2011)
  const uksiProv = [];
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
  writeFileSync(join(uksiIn, "provenance.jsonl"), uksiProv.join("\n") + "\n");

  const emittedPga = emitUkShardedAtlas({
    inDir: ukpgaIn,
    outDir: ukpgaDir,
    corpusId: "uk-ukpga",
    types: ["ukpga"],
    deterministicTime: DETERMINISTIC_TIME,
  });
  const emittedSi = emitUkShardedAtlas({
    inDir: uksiIn,
    outDir: uksiDir,
    corpusId: "uk-uksi",
    types: ["uksi"],
    deterministicTime: DETERMINISTIC_TIME,
  });

  writeFileSync(
    join(outRoot, "atlas-catalog.json"),
    JSON.stringify(
      {
        version: 1,
        generatedAt: DETERMINISTIC_TIME,
        corpora: [
          { type: "ukpga", corpusId: "uk-ukpga", manifestPath: "ukpga/atlas-manifest.json" },
          { type: "uksi", corpusId: "uk-uksi", manifestPath: "uksi/atlas-manifest.json" },
        ],
      },
      null,
      2,
    ) + "\n",
  );

  // Extract independently pinned slice roots for Agent C
  const pgaSession = await CivicAtlasSession.fromIndexCarBytes(
    new Uint8Array(readFileSync(emittedPga.indexCarPath)),
    { verifyHashes: true },
  );
  const siSession = await CivicAtlasSession.fromIndexCarBytes(
    new Uint8Array(readFileSync(emittedSi.indexCarPath)),
    { verifyHashes: true },
  );
  const pinnedRoots = {};
  for (const s of [...pgaSession.index.slices, ...siSession.index.slices]) {
    pinnedRoots[s.sliceId] = s.rootSnapshotCid;
  }
  writeFileSync(join(outRoot, "pinned-roots.json"), JSON.stringify(pinnedRoots, null, 2) + "\n");

  console.log(`Built offline Chronoscope fixture at ${outRoot}`);
  console.log("Pinned slice roots:", pinnedRoots);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
