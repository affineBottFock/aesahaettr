import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";

import { emitUkShardedAtlas } from "../../civic/atlas-emitter.ts";
import { CivicAtlasSession } from "../../civic/atlas-reader.ts";
import {
  COMPARISON_NORMALIZED_TYPE,
  COMPARISON_RAW_TYPE,
  NORMALIZED_READING_RECIPE_V1,
  buildSectionPairWitnessReport,
  compareSectionObservationsRaw,
  deriveNormalizedComparisonV1,
  normalizeSectionMarkdownV1,
  observeSectionFromLookup,
  replayRawSectionComparison,
} from "../../civic/compare.ts";

const cli = fileURLToPath(new URL("../../scripts/query-uk.mjs", import.meta.url));

function runCli(args: string[], status = 0) {
  const result = spawnSync(process.execPath, [cli, ...args, "--json"], { encoding: "utf8" });
  expect(result.status, result.stderr || result.stdout).toBe(status);
  if (status !== 0) expect(result.stdout).toBe("");
  return JSON.parse(status === 0 ? result.stdout : result.stderr);
}

function makeControlXml(opts: {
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

describe("civic/compare two-input raw comparison & versioned normalized reading (Chronoscope §1)", () => {
  const fixture = it.extend<{
    atlas: { tmp: string; outDir: string; session: CivicAtlasSession; sliceRootCid: string };
  }>({
    atlas: async ({}, use) => {
      const tmp = mkdtempSync(join(tmpdir(), "aesa-uk-compare-"));
      try {
        const inDir = join(tmp, "in");
        const outDir = join(tmp, "atlas");
        mkdirSync(join(inDir, "raw", "ukpga", "1998"), { recursive: true });

        // Act 1998/42: models HRA s.11 (formatting-only), HRA s.6 (omission marker), and s.57 (substantive loss)
        const enacted42 = Buffer.from(
          makeControlXml({
            year: 1998,
            num: 42,
            title: "Rights Control Act 1998",
            status: "final",
            sectionsXml: `
              <P1group><Title>Safeguard for existing human rights</Title>
                <P1 id="section-11"><Pnumber>11</Pnumber><P1para>
                  <Text>A person's reliance on a Convention right does not restrict—</Text>
                  <P3 id="section-11-a"><Pnumber>a</Pnumber><P3para><Text>any other right conferred by law; or</Text></P3para></P3>
                  <P3 id="section-11-b"><Pnumber>b</Pnumber><P3para><Text>his right to bring proceedings.</Text></P3para></P3>
                </P1para></P1>
              </P1group>
              <P1group><Title>Acts of public authorities</Title>
                <P1 id="section-6"><Pnumber>6</Pnumber><P1para>
                  <P2 id="section-6-1"><Pnumber>1</Pnumber><P2para><Text>It is unlawful for a public authority to act incompatibly.</Text></P2para></P2>
                  <P2 id="section-6-4"><Pnumber>4</Pnumber><P2para><Text>In subsection (3) Parliament does not include the House of Lords in its judicial capacity.</Text></P2para></P2>
                </P1para></P1>
              </P1group>
              <P1group><Title>Community law and Convention rights</Title>
                <P1 id="section-57"><Pnumber>57</Pnumber><P1para>
                  <P2 id="section-57-2"><Pnumber>2</Pnumber><P2para><Text>A member has no power so far as the act is incompatible with Convention rights or with Community law.</Text></P2para></P2>
                </P1para></P1>
              </P1group>`,
          }),
          "utf8",
        );

        const revised42 = Buffer.from(
          makeControlXml({
            year: 1998,
            num: 42,
            title: "Rights Control Act 1998",
            status: "revised",
            sectionsXml: `
              <P1group><Title>Safeguard for existing human rights.</Title>
                <P1 id="section-11"><Pnumber>11</Pnumber><P1para>
                  <Text>A person's reliance on a Convention right does not restrict—</Text>
                  <P3 id="section-11-a"><Pnumber>a</Pnumber><P3para><Text>any other right conferred by law; or</Text></P3para></P3>
                  <P3 id="section-11-b"><Pnumber>b</Pnumber><P3para><Text>his right to bring proceedings.</Text></P3para></P3>
                </P1para></P1>
              </P1group>
              <P1group><Title>Acts of public authorities.</Title>
                <P1 id="section-6"><Pnumber>6</Pnumber><P1para>
                  <P2 id="section-6-1"><Pnumber>1</Pnumber><P2para><Text>It is unlawful for a public authority to act incompatibly.</Text></P2para></P2>
                  <P2 id="section-6-4"><Pnumber>4</Pnumber><P2para><Text><CommentaryRef Ref="key-omit6"/>. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . .</Text></P2para></P2>
                </P1para></P1>
              </P1group>
              <P1group><Title>Convention rights.</Title>
                <P1 id="section-57"><Pnumber>57</Pnumber><P1para>
                  <P2 id="section-57-2"><Pnumber>2</Pnumber><P2para><Text><CommentaryRef Ref="key-eu57"/>A member has no power so far as the act is incompatible with Convention rights ....</Text></P2para></P2>
                </P1para></P1>
              </P1group>
              <P1group><Title>Inserted later section</Title>
                <P1 id="section-58"><Pnumber>58</Pnumber><P1para><Text>Added after enactment.</Text></P1para></P1>
              </P1group>`,
            commentariesXml: `
              <Commentary id="key-omit6" Type="F"><Para><Text>S. 6(4) repealed by <Citation URI="http://www.legislation.gov.uk/id/ukpga/2005/4">Constitutional Reform Act 2005</Citation></Text></Para></Commentary>
              <Commentary id="key-eu57" Type="F"><Para><Text>Words in s. 57(2) omitted (31.12.2020) by <Citation URI="http://www.legislation.gov.uk/id/ukpga/2018/16">European Union (Withdrawal) Act 2018</Citation></Text></Para></Commentary>`,
          }),
          "utf8",
        );

        // Act 1998/99: revised-only (no enacted bundle) to verify version_unavailable never fabricates deletion
        const revised99 = Buffer.from(
          makeControlXml({
            year: 1998,
            num: 99,
            title: "Revised Only Act 1998",
            status: "revised",
            sectionsXml: `
              <P1group><Title>Lone provision</Title>
                <P1 id="section-1"><Pnumber>1</Pnumber><P1para><Text>Only the revised state exists locally.</Text></P1para></P1>
              </P1group>`,
          }),
          "utf8",
        );

        writeFileSync(join(inDir, "raw/ukpga/1998/ukpga_1998_42_enacted.xml.gz"), gzipSync(enacted42));
        writeFileSync(join(inDir, "raw/ukpga/1998/ukpga_1998_42.xml.gz"), gzipSync(revised42));
        writeFileSync(join(inDir, "raw/ukpga/1998/ukpga_1998_99.xml.gz"), gzipSync(revised99));

        writeFileSync(
          join(inDir, "provenance.jsonl"),
          [
            {
              idPath: "ukpga/1998/42",
              slug: "ukpga_1998_42",
              type: "ukpga",
              year: 1998,
              number: "42",
              title: "Rights Control Act 1998",
              variant: "enacted",
              status: "ok",
              sourceUrl: "https://www.legislation.gov.uk/ukpga/1998/42/enacted/data.xml",
              localRelPath: "raw/ukpga/1998/ukpga_1998_42_enacted.xml.gz",
              rawXmlSha256: createHash("sha256").update(enacted42).digest("hex"),
              rawXmlBytes: enacted42.byteLength,
              storedBytes: 100,
              httpStatus: 200,
              lastModified: null,
              etag: null,
              feedUpdated: "1998-11-09T00:00:00Z",
              fetchedAt: "2026-12-12T00:00:00Z",
            },
            {
              idPath: "ukpga/1998/42",
              slug: "ukpga_1998_42",
              type: "ukpga",
              year: 1998,
              number: "42",
              title: "Rights Control Act 1998",
              variant: "revised",
              status: "ok",
              sourceUrl: "https://www.legislation.gov.uk/ukpga/1998/42/data.xml",
              localRelPath: "raw/ukpga/1998/ukpga_1998_42.xml.gz",
              rawXmlSha256: createHash("sha256").update(revised42).digest("hex"),
              rawXmlBytes: revised42.byteLength,
              storedBytes: 100,
              httpStatus: 200,
              lastModified: null,
              etag: null,
              feedUpdated: "2024-01-01T00:00:00Z",
              fetchedAt: "2026-12-13T00:00:00Z",
            },
            {
              idPath: "ukpga/1998/99",
              slug: "ukpga_1998_99",
              type: "ukpga",
              year: 1998,
              number: "99",
              title: "Revised Only Act 1998",
              variant: "revised",
              status: "ok",
              sourceUrl: "https://www.legislation.gov.uk/ukpga/1998/99/data.xml",
              localRelPath: "raw/ukpga/1998/ukpga_1998_99.xml.gz",
              rawXmlSha256: createHash("sha256").update(revised99).digest("hex"),
              rawXmlBytes: revised99.byteLength,
              storedBytes: 100,
              httpStatus: 200,
              lastModified: null,
              etag: null,
              feedUpdated: "2024-01-01T00:00:00Z",
              fetchedAt: "2026-12-13T00:00:00Z",
            },
          ]
            .map((r) => JSON.stringify(r))
            .join("\n") + "\n",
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
        const slice98 = session.getSliceDescriptor("ukpga-1998")!;
        await session.loadSliceCarBytes(
          "ukpga-1998",
          new Uint8Array(readFileSync(join(outDir, slice98.filename))),
          { verifyHashes: true, verifyGrooves: true },
        );

        await use({ tmp, outDir, session, sliceRootCid: slice98.rootSnapshotCid });
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    },
  });

  fixture("distinguishes HRA s.11 formatting control from HRA s.6(4) omission marker and Scotland s.57 substantive loss", ({ atlas }) => {
    const { session } = atlas;

    // 1. Formatting-only control (mirrors HRA 1998 s.11): heading period differs in raw, disappears under reading-norm-v1
    const raw11 = session.compareSectionVersions("ukpga/1998/42#section-11");
    expect(raw11.type).toBe(COMPARISON_RAW_TYPE);
    expect(raw11.status).toBe("comparable");
    expect(raw11.hops).toBe(1);
    expect(raw11.rawDiff?.identical).toBe(false);
    expect(raw11.rawDiff?.heading.equal).toBe(false);
    expect(raw11.bundleCoverage?.unmatchedLocalIdsTo).toEqual(["section-58"]);
    expect(raw11.bundleCoverage?.unmatchedLocalIdsFrom).toEqual([]);

    const norm11 = deriveNormalizedComparisonV1(raw11);
    expect(norm11.type).toBe(COMPARISON_NORMALIZED_TYPE);
    expect(norm11.recipeId).toBe(NORMALIZED_READING_RECIPE_V1);
    expect(norm11.sourceRawComparisonCid).toBe(raw11.artifactCid);
    expect(norm11.normalizedDiff?.identical).toBe(true);
    expect(norm11.normalizedDiff?.formattingOnlyChange).toBe(true);
    expect(buildSectionPairWitnessReport(raw11, norm11).contrast.classification).toBe(
      "formatting_only_under_norm_v1",
    );

    // 2. Omission marker control (mirrors HRA 1998 s.6(4)): `. . . .` is NOT formatting
    const raw6 = session.compareSectionVersions("ukpga/1998/42#section-6");
    expect(raw6.status).toBe("comparable");
    expect(raw6.rawDiff?.omittedMarkersFrom).toBe(0);
    expect(raw6.rawDiff?.omittedMarkersTo).toBe(1);
    expect(raw6.commentary?.onlyInToRefs).toEqual(["key-omit6"]);
    expect(raw6.commentary?.toMatched[0]?.type).toBe("F");

    const norm6 = deriveNormalizedComparisonV1(raw6);
    expect(norm6.normalizedDiff?.identical).toBe(false);
    expect(norm6.normalizedDiff?.formattingOnlyChange).toBe(false);
    expect(norm6.normalizedDiff?.omissionMarkersChanged).toBe(true);
    expect(norm6.normalizedDiff?.wordsAdded).toContain("__omitted__");
    expect(norm6.normalizedDiff?.bigramsRemoved).toContain("house of");
    expect(buildSectionPairWitnessReport(raw6, norm6).contrast.classification).toBe("substantive_change");

    // 3. Substantive phrase loss (mirrors Scotland s.57): "community law" removed + commentary linked
    const raw57 = session.compareSectionVersions("ukpga/1998/42#section-57");
    const norm57 = deriveNormalizedComparisonV1(raw57);
    expect(norm57.normalizedDiff?.bigramsRemoved).toContain("community law");
    expect(raw57.commentary?.toMatched[0]?.citations[0]?.targetIdPath).toBe("ukpga/2018/16");
  });

  fixture("withholding or missing enacted block removes the deletion conclusion and yields an answerable question", ({ atlas }) => {
    const { session, sliceRootCid } = atlas;

    // Case A: explicitly withhold enacted input on section-57 -> "community law disappeared" MUST disappear
    const withheld = session.compareSectionVersions("ukpga/1998/42#section-57", { withholdFrom: true });
    expect(withheld.status).toBe("incomplete");
    expect(withheld.rawDiff).toBeNull();
    expect(withheld.commentary).toBeNull();
    expect(withheld.from.status).toBe("missing");
    if (withheld.from.status === "missing") {
      expect(withheld.from.reason).toBe("withheld");
      expect(withheld.from.rootSnapshotCid).toBe(sliceRootCid);
    }
    expect(withheld.unresolvedQuestions).toHaveLength(1);
    expect(withheld.unresolvedQuestions[0]?.side).toBe("from");
    expect(withheld.unresolvedQuestions[0]?.variant).toBe("enacted");

    const normWithheld = deriveNormalizedComparisonV1(withheld);
    expect(normWithheld.status).toBe("incomplete");
    expect(normWithheld.normalizedDiff).toBeNull();
    expect(normWithheld.unresolvedQuestions).toEqual(withheld.unresolvedQuestions);
    expect(buildSectionPairWitnessReport(withheld, normWithheld).contrast.classification).toBe(
      "incomplete_evidence",
    );

    // Case B: missing enacted section block in lookup -> names expectedSectionBlockCid precisely
    const act42 = session.getActEntry("ukpga/1998/42")!;
    const enacted57 = session.getSectionByCanonicalUri("ukpga/1998/42#section-57", "enacted")!;
    const lookupWithoutEnactedSection = (cid: string) =>
      cid === enacted57.sectionBlockCid ? null : session.getBlock(cid);
    const missingBlockObs = observeSectionFromLookup({
      lookup: lookupWithoutEnactedSection,
      revisedBundleCid: act42.bundleCid!,
      canonicalUri: "ukpga/1998/42#section-57",
      variant: "enacted",
      corpusId: session.index.corpusId,
      rootSnapshotCid: sliceRootCid,
    });
    expect(missingBlockObs.observation.status).toBe("missing");
    if (missingBlockObs.observation.status === "missing") {
      expect(missingBlockObs.observation.reason).toBe("block_missing");
      expect(missingBlockObs.observation.expectedSectionBlockCid).toBe(enacted57.sectionBlockCid);
    }

    // Case C: revised-only Act has no enacted bundle -> version_unavailable, never inferred deletion
    const noEnacted = session.compareSectionVersions("ukpga/1998/99#section-1");
    expect(noEnacted.status).toBe("incomplete");
    expect(noEnacted.rawDiff).toBeNull();
    expect(noEnacted.from.status).toBe("missing");
    if (noEnacted.from.status === "missing") {
      expect(noEnacted.from.reason).toBe("version_unavailable");
    }

    // Case D: section-58 exists in revised but not enacted -> section_not_found on enacted, never silent insertion without stating missing side
    const insertedOnly = session.compareSectionVersions("ukpga/1998/42#section-58");
    expect(insertedOnly.status).toBe("incomplete");
    expect(insertedOnly.rawDiff).toBeNull();
    expect(insertedOnly.from.status).toBe("missing");
    if (insertedOnly.from.status === "missing") {
      expect(insertedOnly.from.reason).toBe("section_not_found");
    }
  });

  fixture("replays original comparison in a clean CLI process and preserves old witness when a new observation arrives", ({ atlas }) => {
    const { outDir, tmp } = atlas;
    const rawFile = join(tmp, "s57-raw.json");

    // Step 1: Capture baseline raw comparison via real CLI
    const rawCli = runCli(["compare", "ukpga/1998/42#section-57", "--atlas", outDir, "--out", rawFile]);
    expect(rawCli.type).toBe(COMPARISON_RAW_TYPE);
    expect(rawCli.status).toBe("comparable");
    const originalArtifactCid = rawCli.artifactCid;

    // Step 2: Replay in a clean CLI process WITHOUT passing --atlas, deriving separate normalized reading
    const replayedReport = runCli(["compare", "--replay", rawFile, "--normalize"]);
    expect(replayedReport.raw.artifactCid).toBe(originalArtifactCid);
    expect(replayedReport.normalized.sourceRawComparisonCid).toBe(originalArtifactCid);
    expect(replayedReport.normalized.recipeId).toBe(NORMALIZED_READING_RECIPE_V1);
    expect(replayedReport.normalized.normalizedDiff.bigramsRemoved).toContain("community law");
    expect(replayedReport.contrast.classification).toBe("substantive_change");

    // Step 3: Tampering with saved raw comparison causes replay_mismatch
    const tamperedFile = join(tmp, "s57-tampered.json");
    const tampered = structuredClone(rawCli);
    tampered.from.markdown = tampered.from.markdown + " tampered";
    writeFileSync(tamperedFile, JSON.stringify(tampered));
    expect(runCli(["compare", "--replay", tamperedFile], 1).error.code).toBe("replay_mismatch");

    // Step 4: New witness observation (different fetchedAt metadata) yields a NEW raw comparison CID
    // without rewriting the old raw or normalized artifacts
    const reWitnessedTo = {
      ...rawCli.to,
      provenance: { ...rawCli.to.provenance, fetchedAt: "2026-12-18T00:00:00Z" },
    };
    const newWitnessRaw = compareSectionObservationsRaw({
      from: rawCli.from,
      to: reWitnessedTo,
      bundleCoverageOverride: rawCli.bundleCoverage,
    });
    expect(newWitnessRaw.artifactCid).not.toBe(originalArtifactCid);
    expect(replayRawSectionComparison(rawCli).cidMatches).toBe(true);
    expect(replayRawSectionComparison(newWitnessRaw).cidMatches).toBe(true);

    // Step 5: CLI --withhold-from control returns incomplete_evidence and zero phrase-disappeared claims
    const withheldCli = runCli([
      "compare",
      "ukpga/1998/42#section-57",
      "--atlas",
      outDir,
      "--withhold-from",
      "--normalize",
    ]);
    expect(withheldCli.raw.status).toBe("incomplete");
    expect(withheldCli.normalized.normalizedDiff).toBeNull();
    expect(withheldCli.contrast.classification).toBe("incomplete_evidence");
  });

  it("normalizes CLML enacted newline-after-label formatting while preserving spaced-dot omissions", () => {
    const enacted = [
      "## Section 11 — Safeguard for existing human rights",
      "",
      "A person’s reliance on a Convention right does not restrict—",
      " (a)",
      "any other right; or",
      " (b)",
      "his right to make any claim.",
    ].join("\n");
    const revised = [
      "## Section 11 — Safeguard for existing human rights.",
      "",
      "A person’s reliance on a Convention right does not restrict—",
      " (a) any other right; or",
      " (b) his right to make any claim.",
    ].join("\n");

    const nEnacted = normalizeSectionMarkdownV1(enacted);
    const nRevised = normalizeSectionMarkdownV1(revised);
    expect(nEnacted.headingText).toBe(nRevised.headingText);
    expect(nEnacted.normalizedBody).toBe(nRevised.normalizedBody);

    const omitted = "## Section 6 — Acts.\n\n(4) . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . .";
    const nOmitted = normalizeSectionMarkdownV1(omitted);
    expect(nOmitted.omissionMarkerCount).toBe(1);
    expect(nOmitted.normalizedBody).toContain("[OMITTED]");
    expect(nOmitted.words).toContain("__omitted__");
  });
});
