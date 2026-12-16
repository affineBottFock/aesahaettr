import { describe, expect, it } from "vitest";
import {
  decodeXmlEntities,
  parseAtomFeedEntries,
  parseNextFeedUrl,
  parseYearFacets,
} from "../../civic/uk-fetcher.ts";

const SAMPLE_FEED = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:leg="http://www.legislation.gov.uk/namespaces/legislation" xmlns:ukm="http://www.legislation.gov.uk/namespaces/metadata">
  <leg:facets>
    <leg:facetYears>
      <leg:facetYear year="2024" href="http://www.legislation.gov.uk/ukpga/2024/data.feed?results-count=5" total="25" value="25"/>
      <leg:facetYear year="1850" href="http://www.legislation.gov.uk/ukpga/1850/data.feed?results-count=5" total="116"/>
    </leg:facetYears>
  </leg:facets>
  <link rel="first" type="application/atom+xml" href="http://www.legislation.gov.uk/ukpga/2024/data.feed?results-count=5"/>
  <link rel="next" type="application/atom+xml" href="http://www.legislation.gov.uk/ukpga/2024/data.feed?results-count=5&amp;page=2"/>
  <entry>
    <id>http://www.legislation.gov.uk/id/ukpga/2024/24</id>
    <title>Budget Responsibility &amp; Audit Act 2024</title>
    <link rel="alternate" type="application/xml" href="http://www.legislation.gov.uk/ukpga/2024/24/2024-10-15/data.xml" title="XML"/>
    <link rel="alternate" type="application/pdf" href="http://www.legislation.gov.uk/ukpga/2024/24/2024-10-15/data.pdf" title="PDF"/>
    <updated>2024-10-16T14:02:23Z</updated>
    <published>2024-09-10T16:19:53Z</published>
    <ukm:Year Value="2024"/><ukm:Number Value="24"/><ukm:ISBN Value="9780105702672"/><ukm:CreationDate Date="2024-09-10"/>
    <summary>An Act to impose duties on the Treasury.</summary>
  </entry>
  <entry>
    <id>http://www.legislation.gov.uk/id/ukpga/Vict/13-14/116</id>
    <title>Portland Harbour Act 1850</title>
    <link rel="alternate" type="application/pdf" href="http://www.legislation.gov.uk/ukpga/Vict/13-14/116/pdfs/ukpga_18500116_en.pdf" title="PDF"/>
    <updated>2025-03-20T17:30:06Z</updated>
    <published>1850-08-15T00:00:00Z</published>
    <ukm:Year Value="1850"/><ukm:Number Value="116"/><ukm:AlternativeNumber Category="Regnal" Value="13_and_14_Vict"/>
    <summary/>
  </entry>
</feed>`;

describe("civic/uk-fetcher Atom & facet parsing", () => {
  it("decodes named and numeric XML entities", () => {
    expect(decodeXmlEntities("A &amp; B &lt;3&gt; &#x2014; &#8220;ok&#8221;")).toBe(
      "A & B <3> — “ok”",
    );
  });

  it("extracts year facets sorted descending with https normalization", () => {
    const facets = parseYearFacets(SAMPLE_FEED);
    expect(facets).toHaveLength(2);
    expect(facets[0]!.year).toBe(2024);
    expect(facets[0]!.total).toBe(25);
    expect(facets[0]!.href).toMatch(/^https:\/\//);
    expect(facets[1]!.year).toBe(1850);
  });

  it("extracts rel=next pagination URL with decoded ampersands", () => {
    expect(parseNextFeedUrl(SAMPLE_FEED)).toBe(
      "https://www.legislation.gov.uk/ukpga/2024/data.feed?results-count=5&page=2",
    );
  });

  it("parses modern XML and historical regnal PDF-only entries cleanly", () => {
    const entries = parseAtomFeedEntries(SAMPLE_FEED, "ukpga");
    expect(entries).toHaveLength(2);

    const modern = entries[0]!;
    expect(modern.idPath).toBe("ukpga/2024/24");
    expect(modern.slug).toBe("ukpga_2024_24");
    expect(modern.title).toBe("Budget Responsibility & Audit Act 2024");
    expect(modern.hasXmlAdvertised).toBe(true);
    expect(modern.xmlUrl).toBe("https://www.legislation.gov.uk/ukpga/2024/24/2024-10-15/data.xml");
    expect(modern.isbn).toBe("9780105702672");

    const regnal = entries[1]!;
    expect(regnal.idPath).toBe("ukpga/Vict/13-14/116");
    expect(regnal.slug).toBe("ukpga_Vict_13-14_116");
    expect(regnal.year).toBe(1850);
    expect(regnal.regnal).toBe("13_and_14_Vict");
    expect(regnal.hasXmlAdvertised).toBe(false);
    expect(regnal.xmlUrl).toBeNull();
    expect(regnal.pdfUrl).toMatch(/\.pdf$/);
  });
});
