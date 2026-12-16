import { describe, expect, it } from "vitest";
import { parseClmlXml } from "../../civic/clml-parser.ts";

const SAMPLE_CLML = `<?xml version="1.0" encoding="utf-8"?>
<Legislation xmlns="http://www.legislation.gov.uk/namespaces/legislation"
  DocumentURI="http://www.legislation.gov.uk/ukpga/2024/24"
  IdURI="http://www.legislation.gov.uk/id/ukpga/2024/24"
  NumberOfProvisions="2"
  RestrictExtent="E+W+S+N.I."
  RestrictStartDate="2024-10-15">
  <ukm:Metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dct="http://purl.org/dc/terms/" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:ukm="http://www.legislation.gov.uk/namespaces/metadata">
    <dc:title>Budget Responsibility Act 2024</dc:title>
    <dc:modified>2024-10-16</dc:modified>
    <dct:valid>2024-10-15</dct:valid>
    <atom:link rel="http://purl.org/dc/terms/hasVersion" href="http://www.legislation.gov.uk/ukpga/2024/24/enacted" title="enacted"/>
    <atom:link rel="http://purl.org/dc/terms/hasVersion" href="http://www.legislation.gov.uk/ukpga/2024/24/2024-10-15" title="2024-10-15"/>
    <ukm:PrimaryMetadata>
      <ukm:DocumentClassification>
        <ukm:DocumentStatus Value="revised"/>
      </ukm:DocumentClassification>
      <ukm:Year Value="2024"/>
      <ukm:Number Value="24"/>
      <ukm:EnactmentDate Date="2024-09-10"/>
      <ukm:ISBN Value="9780105702672"/>
    </ukm:PrimaryMetadata>
  </ukm:Metadata>
  <Primary>
    <PrimaryPrelims>
      <Title>Budget Responsibility Act 2024</Title>
      <LongTitle>An Act to impose duties on the Treasury.</LongTitle>
    </PrimaryPrelims>
    <Body>
      <Part id="part-1">
        <Number>Part 1</Number>
        <Title>Fiscal Duties</Title>
        <P1group RestrictExtent="E+W+S+N.I." RestrictStartDate="2024-10-15">
          <Title>Announcement of fiscally significant measures</Title>
          <P1 id="section-1">
            <Pnumber><CommentaryRef Ref="key-comm1"/>1</Pnumber>
            <P1para>
              <P2 id="section-1-1">
                <Pnumber>1</Pnumber>
                <P2para>
                  <Text>Part 1 of the <Citation URI="http://www.legislation.gov.uk/id/ukpga/2011/4">Budget Responsibility and National Audit Act 2011</Citation> is amended.</Text>
                </P2para>
              </P2>
              <P2 id="section-1-2">
                <Pnumber>2</Pnumber>
                <P2para>
                  <Text>“<Term>Specified</Term>” means specified in the Charter. See <InternalLink Ref="section-2">section 2</InternalLink>.</Text>
                  <BlockAmendment>
                    <P1>
                      <Pnumber>4A</Pnumber>
                      <P1para><Text>Nested inserted section 4A must NOT become a duplicate top-level P1.</Text></P1para>
                    </P1>
                  </BlockAmendment>
                </P2para>
              </P2>
            </P1para>
          </P1>
        </P1group>
      </Part>
    </Body>
  </Primary>
  <Commentaries>
    <Commentary id="key-comm1" Type="I">
      <Para><Text>S. 1 in force at 15.10.2024 by <Citation URI="http://www.legislation.gov.uk/id/uksi/2024/1026">S.I. 2024/1026</Citation>, <CitationSubRef URI="http://www.legislation.gov.uk/id/uksi/2024/1026/regulation/2">reg. 2</CitationSubRef></Text></Para>
    </Commentary>
  </Commentaries>
</Legislation>`;

describe("civic/clml-parser", () => {
  it("parses hierarchy, ignores nested BlockAmendment P1s, and preserves citation + term graphs", () => {
    const doc = parseClmlXml(SAMPLE_CLML);
    expect(doc.idPath).toBe("ukpga/2024/24");
    expect(doc.title).toBe("Budget Responsibility Act 2024");
    expect(doc.year).toBe(2024);
    expect(doc.number).toBe("24");
    expect(doc.status).toBe("revised");
    expect(doc.enactmentDate).toBe("2024-09-10");
    expect(doc.versions).toEqual(["enacted", "2024-10-15"]);

    // Must extract ONLY the top-level section-1, not the nested <P1>4A</P1> inside <BlockAmendment>
    expect(doc.sections).toHaveLength(1);
    const s1 = doc.sections[0]!;
    expect(s1.canonicalUri).toBe("ukpga/2024/24#section-1");
    expect(s1.number).toBe("1");
    expect(s1.title).toBe("Announcement of fiscally significant measures");
    expect(s1.partTitle).toBe("Part 1 — Fiscal Duties");
    expect(s1.terms).toEqual(["Specified"]);
    expect(s1.directCitations).toEqual(["ukpga/2011/4"]);
    expect(s1.internalLinks).toEqual(["section-2"]);
    expect(s1.markdown).toContain("Nested inserted section 4A");

    // Must preserve both body citation (ukpga/2011/4) and commencement SI citation (uksi/2024/1026 reg 2)
    expect(doc.citationEdges.some((e) => e.targetIdPath === "ukpga/2011/4")).toBe(true);
    expect(
      doc.citationEdges.some(
        (e) =>
          e.targetIdPath === "uksi/2024/1026" &&
          e.targetSubRef === "regulation/2" &&
          e.commentaryType === "I" &&
          e.sourceSectionUri === "ukpga/2024/24#section-1",
      ),
    ).toBe(true);
  });
});
