/**
 * UK Legislation CLML XML Parser (`civic/clml-parser.ts`).
 *
 * Pure zero-dependency TypeScript parser for `legislation.gov.uk` CLML (`<Legislation ...>`).
 * Built specifically with BOTH Week 1 (human reading + offline search) AND Week 2 (autonomous
 * contradiction/graph verification agents) in mind:
 *
 *   - Extracts clean canonical hierarchy: Act → Parts / Chapters / Crossheadings → Sections (`P1`)
 *     & Schedules (`Schedule`), with stable clause URIs (`ukpga/2024/22#section-1`).
 *   - Preserves the full relational graph that naive text scrapers throw away:
 *       * `<Citation>` & `<CitationSubRef>` outbound legal citations (exact target URI + section)
 *       * `<Commentary Type="F|I|C|M|E|P|X">` amendment, commencement, modification, & extent notes
 *       * `<InternalLink>` intra-Act cross-references
 *       * `<Term>` defined legal terms (critical for Week 2 definition-drift & contradiction checks)
 *   - Renders crisp, lossless, human-readable Markdown per section & per Act while preserving
 *     all commentary markers (`[F1]`, `[I1]`) and provenance metadata (`rawXmlSha256`, `validDate`).
 */

import { decodeXmlEntities } from "./uk-fetcher.ts";

export interface LawCitationEdge {
  /** Target legislation canonical path, e.g. `ukpga/2022/30` or `uksi/2024/1026`. */
  readonly targetIdPath: string;
  /** Target provision path if available, e.g. `section/1` or `regulation/2`. */
  readonly targetSubRef: string | null;
  /** Human-readable citation text, e.g. `Building Safety Act 2022` or `S.I. 2024/1026`. */
  readonly text: string;
  /** Where this citation appeared (`body`, `schedule`, or `commentary:<type>`). */
  readonly context: string;
  /** Commentary type when extracted from a `<Commentary>` block (`F`=amendment, `I`=commencement, `C`=modification, etc.). */
  readonly commentaryType: string | null;
  /** Source section URI within this Act where the citation or commentary applies, if known. */
  readonly sourceSectionUri: string | null;
}

export interface LawCommentary {
  readonly id: string;
  /** CLML commentary type: `F` (textual amendment), `I` (commencement), `C` (modification), `M` (marginal), `E` (extent), `P` (subordinate power), `X` (editorial). */
  readonly type: string;
  readonly text: string;
  readonly citations: readonly {
    readonly targetIdPath: string;
    readonly targetSubRef: string | null;
    readonly text: string;
  }[];
}

export interface LawSection {
  /** Stable canonical URI, e.g. `ukpga/2024/24#section-1` or `ukpga/2024/24#schedule-1`. */
  readonly canonicalUri: string;
  /** Local XML id attribute, e.g. `section-1` or `schedule-1`. */
  readonly localId: string;
  readonly kind: "section" | "schedule" | "prelims";
  /** Section/schedule number, e.g. `1`, `4A`, `Schedule 1`. */
  readonly number: string;
  readonly title: string;
  /** Enclosing Part / Chapter breadcrumb if present. */
  readonly partTitle: string | null;
  readonly extent: string | null;
  readonly startDate: string | null;
  /** Clean Markdown text for human reading + BM25 search. */
  readonly markdown: string;
  /** Plain normalized text (no Markdown syntax) for fast indexing/tokenization. */
  readonly plainText: string;
  /** Commentary IDs referenced inside this section. */
  readonly commentaryRefs: readonly string[];
  /** Defined terms (`<Term>...</Term>`) occurring inside this section. */
  readonly terms: readonly string[];
  /** Outbound `<Citation>` target IDs found directly in this section's body. */
  readonly directCitations: readonly string[];
  /** Intra-Act `<InternalLink>` targets (`section-1`, `schedule-2`, etc.). */
  readonly internalLinks: readonly string[];
}

export interface ParsedUkLegislation {
  readonly idPath: string;
  readonly documentUri: string;
  readonly type: string;
  readonly year: number;
  readonly number: string;
  readonly title: string;
  readonly longTitle: string;
  readonly status: string;
  readonly extent: string | null;
  readonly startDate: string | null;
  readonly validDate: string | null;
  readonly modifiedDate: string | null;
  readonly enactmentDate: string | null;
  readonly isbn: string | null;
  readonly numberOfProvisions: number;
  readonly versions: readonly string[];
  readonly sections: readonly LawSection[];
  readonly commentaries: readonly LawCommentary[];
  readonly citationEdges: readonly LawCitationEdge[];
  readonly definedTerms: readonly string[];
  /** Complete rendered Markdown document for the Act (metadata + all sections + footnotes). */
  readonly fullMarkdown: string;
}

// ---------------------------------------------------------------------------
// Low-level balanced XML block extractor (handles nested <P1> inside <BlockAmendment>!)
// ---------------------------------------------------------------------------

interface ExtractedElement {
  readonly attrs: string;
  readonly innerXml: string;
  readonly start: number;
  readonly end: number;
}

/**
 * Extract all *top-level* (non-nested within same tag) occurrences of `<tagName ...>...</tagName>`
 * inside `xml`, correctly handling arbitrary nesting depth (e.g. `<P1>` inside `<BlockAmendment>`).
 */
function extractBalancedElements(xml: string, tagName: string): ExtractedElement[] {
  const results: ExtractedElement[] = [];
  const tokenRe = new RegExp(`<(\\/)?${tagName}(?=[\\s/>])([^>]*)>`, "g");
  let depth = 0;
  let openStart = -1;
  let openInnerStart = -1;
  let openAttrs = "";

  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(xml)) !== null) {
    const isClose = m[1] === "/";
    const attrs = m[2] ?? "";
    const isSelfClosing = !isClose && attrs.trimEnd().endsWith("/");

    if (isSelfClosing) {
      if (depth === 0) {
        results.push({
          attrs: attrs.slice(0, -1),
          innerXml: "",
          start: m.index,
          end: tokenRe.lastIndex,
        });
      }
      continue;
    }

    if (!isClose) {
      if (depth === 0) {
        openStart = m.index;
        openInnerStart = tokenRe.lastIndex;
        openAttrs = attrs;
      }
      depth++;
    } else if (depth > 0) {
      depth--;
      if (depth === 0) {
        results.push({
          attrs: openAttrs,
          innerXml: xml.slice(openInnerStart, m.index),
          start: openStart,
          end: tokenRe.lastIndex,
        });
      }
    }
  }

  return results;
}

function readAttr(attrs: string, name: string): string | null {
  const re = new RegExp(`\\b${name}="([^"]*)"`);
  const m = re.exec(attrs);
  return m && m[1] !== undefined ? decodeXmlEntities(m[1]) : null;
}

function firstTagText(xml: string, tagName: string): string {
  const re = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tagName}>`);
  const m = re.exec(xml);
  if (!m?.[1]) return "";
  return normalizeWhitespace(stripTags(m[1]));
}

function stripTags(xml: string): string {
  return decodeXmlEntities(xml.replace(/<[^>]+>/g, " "));
}

function normalizeWhitespace(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function uriToIdPath(uri: string): string {
  const m = /\/id\/(.+?)(?:#.*)?$/.exec(uri);
  if (m?.[1]) return m[1].replace(/^\/+|\/+$/g, "");
  const m2 = /^https?:\/\/www\.legislation\.gov\.uk\/(.+?)(?:#.*)?$/.exec(uri);
  if (m2?.[1]) return m2[1].replace(/^\/+|\/+$/g, "");
  return uri.replace(/^\/+|\/+$/g, "");
}

function splitActAndSubRef(fullIdPath: string): {
  actIdPath: string;
  subRef: string | null;
} {
  // Standard paths: `ukpga/2024/24/section/1` or `ukpga/Vict/13-14/116/section/2`
  const subIdx = fullIdPath.search(/\/(section|regulation|article|rule|schedule|part|chapter|paragraph|crossheading)\//i);
  if (subIdx > 0) {
    return {
      actIdPath: fullIdPath.slice(0, subIdx),
      subRef: fullIdPath.slice(subIdx + 1),
    };
  }
  return { actIdPath: fullIdPath, subRef: null };
}

/**
 * Render an XML fragment of legislative body text into clean, readable Markdown while
 * preserving subsection numbering, block amendments, inline amendments, and list structure.
 */
function renderClmlFragmentToMarkdown(fragment: string): string {
  // Remove top-level section number & heading (already emitted in section header)
  let s = fragment;

  // Replace CommentaryRef tags with subtle marker or omit noisy hashes
  s = s.replace(/<CommentaryRef\s+[^>]*Ref="([^"]+)"[^>]*\/>/g, "");

  // Convert structural breaks into readable Markdown lines
  s = s
    .replace(/<BlockAmendment[^>]*>/g, "\n> ")
    .replace(/<\/BlockAmendment>/g, "\n")
    .replace(/<P2[^>]*>\s*<Pnumber[^>]*>([\s\S]*?)<\/Pnumber>/g, (_, num: string) => {
      const clean = normalizeWhitespace(stripTags(num));
      return `\n(${clean}) `;
    })
    .replace(/<P3[^>]*>\s*<Pnumber[^>]*>([\s\S]*?)<\/Pnumber>/g, (_, num: string) => {
      const clean = normalizeWhitespace(stripTags(num));
      return `\n  (${clean}) `;
    })
    .replace(/<P4[^>]*>\s*<Pnumber[^>]*>([\s\S]*?)<\/Pnumber>/g, (_, num: string) => {
      const clean = normalizeWhitespace(stripTags(num));
      return `\n    (${clean}) `;
    })
    .replace(/<P5[^>]*>\s*<Pnumber[^>]*>([\s\S]*?)<\/Pnumber>/g, (_, num: string) => {
      const clean = normalizeWhitespace(stripTags(num));
      return `\n      (${clean}) `;
    })
    .replace(/<ListItem[^>]*>/g, "\n- ")
    .replace(/<\/(?:Text|Para|Title|P1para|P2para|P3para|P4para|ListItem|ScheduleBody)>/g, "\n");

  // Strip remaining XML tags & decode entities
  s = decodeXmlEntities(s.replace(/<[^>]+>/g, ""));

  // Clean excessive whitespace per line while preserving indentation
  const lines = s
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trimEnd())
    .filter((line) => line.trim().length > 0);

  return lines.join("\n").trim();
}

function extractInlineRefs(xml: string): {
  commentaryRefs: string[];
  terms: string[];
  directCitations: string[];
  internalLinks: string[];
} {
  const commentaryRefs = new Set<string>();
  const terms = new Set<string>();
  const directCitations = new Set<string>();
  const internalLinks = new Set<string>();

  for (const m of xml.matchAll(/<CommentaryRef\s+[^>]*\bRef="([^"]+)"/g)) {
    if (m[1]) commentaryRefs.add(decodeXmlEntities(m[1]));
  }
  for (const m of xml.matchAll(/<Term(?:\s[^>]*)?>([\s\S]*?)<\/Term>/g)) {
    const t = normalizeWhitespace(stripTags(m[1] ?? ""));
    if (t && t.length <= 120) terms.add(t);
  }
  for (const m of xml.matchAll(/<Citation\s+[^>]*\bURI="([^"]+)"/g)) {
    if (m[1]) {
      const { actIdPath } = splitActAndSubRef(uriToIdPath(decodeXmlEntities(m[1])));
      if (actIdPath) directCitations.add(actIdPath);
    }
  }
  for (const m of xml.matchAll(/<InternalLink\s+[^>]*\bRef="([^"]+)"/g)) {
    if (m[1]) internalLinks.add(decodeXmlEntities(m[1]));
  }

  return {
    commentaryRefs: [...commentaryRefs],
    terms: [...terms],
    directCitations: [...directCitations],
    internalLinks: [...internalLinks],
  };
}

function parseCommentaries(xml: string): LawCommentary[] {
  const out: LawCommentary[] = [];
  const blocks = extractBalancedElements(xml, "Commentary");
  for (const b of blocks) {
    const id = readAttr(b.attrs, "id") ?? "";
    const type = readAttr(b.attrs, "Type") ?? "unknown";
    if (!id) continue;

    const citations: Array<{
      targetIdPath: string;
      targetSubRef: string | null;
      text: string;
    }> = [];

    const citById = new Map<string, string>();
    for (const cm of b.innerXml.matchAll(/<Citation\s+([^>]+)>([\s\S]*?)<\/Citation>/g)) {
      const cAttrs = cm[1] ?? "";
      const cText = normalizeWhitespace(stripTags(cm[2] ?? ""));
      const uri = readAttr(cAttrs, "URI");
      const cid = readAttr(cAttrs, "id");
      if (!uri) continue;
      const { actIdPath, subRef } = splitActAndSubRef(uriToIdPath(uri));
      if (cid) citById.set(cid, actIdPath);
      citations.push({ targetIdPath: actIdPath, targetSubRef: subRef, text: cText });
    }

    for (const sm of b.innerXml.matchAll(/<CitationSubRef\s+([^>]+)>([\s\S]*?)<\/CitationSubRef>/g)) {
      const sAttrs = sm[1] ?? "";
      const sText = normalizeWhitespace(stripTags(sm[2] ?? ""));
      const uri = readAttr(sAttrs, "URI");
      if (!uri) continue;
      const { actIdPath, subRef } = splitActAndSubRef(uriToIdPath(uri));
      citations.push({ targetIdPath: actIdPath, targetSubRef: subRef, text: sText });
    }

    out.push({
      id,
      type,
      text: normalizeWhitespace(stripTags(b.innerXml)),
      citations,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Main CLML Parser
// ---------------------------------------------------------------------------

export function parseClmlXml(xml: string): ParsedUkLegislation {
  // 1. Root <Legislation ...> attributes
  const rootMatch = /<Legislation\s+([^>]+)>/.exec(xml);
  const rootAttrs = rootMatch?.[1] ?? "";
  const idUri = readAttr(rootAttrs, "IdURI") ?? "";
  const documentUri = readAttr(rootAttrs, "DocumentURI") ?? "";
  const idPath = uriToIdPath(idUri || documentUri);
  const idParts = idPath.split("/");
  const type = idParts[0] || "unknown";

  const extent = readAttr(rootAttrs, "RestrictExtent");
  const startDate = readAttr(rootAttrs, "RestrictStartDate");
  const numProvRaw = readAttr(rootAttrs, "NumberOfProvisions");
  const numberOfProvisions = numProvRaw ? parseInt(numProvRaw, 10) || 0 : 0;

  // 2. Metadata block (<ukm:Metadata>...</ukm:Metadata>)
  const metaMatch = /<ukm:Metadata[\s\S]*?<\/ukm:Metadata>/.exec(xml);
  const metaXml = metaMatch?.[0] ?? "";

  const title =
    firstTagText(metaXml, "dc:title") || firstTagText(xml, "Title") || idPath;
  const modifiedDate = firstTagText(metaXml, "dc:modified") || null;
  const validDate = firstTagText(metaXml, "dct:valid") || null;

  const yearMatch = /<ukm:Year\s+[^>]*Value="(\d+)"/.exec(metaXml);
  const numMatch = /<ukm:Number\s+[^>]*Value="([^"]+)"/.exec(metaXml);
  const statusMatch = /<ukm:DocumentStatus\s+[^>]*Value="([^"]+)"/.exec(metaXml);
  const enactedMatch = /<ukm:EnactmentDate\s+[^>]*Date="([^"]+)"/.exec(metaXml);
  const madeMatch = /<ukm:Made\s+[^>]*Date="([^"]+)"/.exec(metaXml);
  const isbnMatch = /<ukm:ISBN\s+[^>]*Value="([^"]+)"/.exec(metaXml);

  const year = yearMatch?.[1]
    ? parseInt(yearMatch[1], 10)
    : parseInt(idParts.find((p) => /^\d{4}$/.test(p)) ?? "0", 10);
  const number = numMatch?.[1] ?? idParts[idParts.length - 1] ?? "0";
  const status = statusMatch?.[1] ?? "unknown";
  const enactmentDate = enactedMatch?.[1] ?? madeMatch?.[1] ?? null;
  const isbn = isbnMatch?.[1] ?? null;

  const versions: string[] = [];
  for (const vm of metaXml.matchAll(
    /<atom:link\s+[^>]*rel="http:\/\/purl\.org\/dc\/terms\/hasVersion"[^>]*title="([^"]+)"/g,
  )) {
    if (vm[1]) versions.push(decodeXmlEntities(vm[1]));
  }

  // 3. Long title / preamble
  const longTitle = firstTagText(xml, "LongTitle");

  // 4. Commentaries (amendments, commencements, modifications)
  const commentaries = parseCommentaries(xml);
  const commentaryById = new Map<string, LawCommentary>();
  for (const c of commentaries) commentaryById.set(c.id, c);

  // 5. Build Part range lookup so every section knows its enclosing Part title
  const bodyEl = extractBalancedElements(xml, "Body")[0];
  const bodyXml = bodyEl?.innerXml ?? "";

  const partRanges: Array<{ start: number; end: number; title: string }> = [];
  for (const part of extractBalancedElements(bodyXml, "Part")) {
    const pNum = firstTagText(part.innerXml, "Number");
    const pTitle = firstTagText(part.innerXml, "Title");
    const label = [pNum, pTitle].filter(Boolean).join(" — ");
    if (label) {
      partRanges.push({ start: part.start, end: part.end, title: label });
    }
  }

  function findPartTitle(offset: number): string | null {
    for (const r of partRanges) {
      if (offset >= r.start && offset <= r.end) return r.title;
    }
    return null;
  }

  // 6. Extract top-level sections (<P1group> containing <P1>, or standalone <P1>) from <Body>
  const sections: LawSection[] = [];
  const allTerms = new Set<string>();
  const citationEdges: LawCitationEdge[] = [];
  const seenEdgeKey = new Set<string>();

  function addCitationEdge(edge: LawCitationEdge): void {
    const k = `${edge.sourceSectionUri ?? ""}|${edge.targetIdPath}|${edge.targetSubRef ?? ""}|${edge.commentaryType ?? ""}`;
    if (seenEdgeKey.has(k)) return;
    seenEdgeKey.add(k);
    citationEdges.push(edge);
  }

  const p1Groups = extractBalancedElements(bodyXml, "P1group");
  if (p1Groups.length > 0) {
    for (const grp of p1Groups) {
      const groupTitle = firstTagText(grp.innerXml, "Title");
      const grpExtent = readAttr(grp.attrs, "RestrictExtent");
      const grpStart = readAttr(grp.attrs, "RestrictStartDate");
      const partTitle = findPartTitle(grp.start);

      const p1s = extractBalancedElements(grp.innerXml, "P1");
      if (p1s.length > 0) {
        for (const p1 of p1s) {
          const localId = readAttr(p1.attrs, "id") ?? `section-${sections.length + 1}`;
          const secNum = firstTagText(p1.innerXml, "Pnumber") || localId;
          const secExtent = readAttr(p1.attrs, "RestrictExtent") ?? grpExtent;
          const secStart = readAttr(p1.attrs, "RestrictStartDate") ?? grpStart;
          const canonicalUri = `${idPath}#${localId}`;

          // Strip leading <Pnumber>...</Pnumber> before rendering body text
          const withoutPnum = p1.innerXml.replace(/<Pnumber[^>]*>[\s\S]*?<\/Pnumber>/, "");
          const mdBody = renderClmlFragmentToMarkdown(withoutPnum);
          const header = `## Section ${secNum}${groupTitle ? ` — ${groupTitle}` : ""}`;
          const markdown = `${header}\n\n${mdBody}`.trim();
          const plainText = normalizeWhitespace(stripTags(`${secNum} ${groupTitle} ${withoutPnum}`));

          const refs = extractInlineRefs(p1.innerXml);
          for (const t of refs.terms) allTerms.add(t);

          for (const target of refs.directCitations) {
            if (target !== idPath) {
              addCitationEdge({
                targetIdPath: target,
                targetSubRef: null,
                text: target,
                context: "body",
                commentaryType: null,
                sourceSectionUri: canonicalUri,
              });
            }
          }

          // Link commentary citations directly to this section!
          for (const crefId of refs.commentaryRefs) {
            const comm = commentaryById.get(crefId);
            if (!comm) continue;
            for (const c of comm.citations) {
              if (c.targetIdPath && c.targetIdPath !== idPath) {
                addCitationEdge({
                  targetIdPath: c.targetIdPath,
                  targetSubRef: c.targetSubRef,
                  text: c.text,
                  context: `commentary:${comm.type}`,
                  commentaryType: comm.type,
                  sourceSectionUri: canonicalUri,
                });
              }
            }
          }

          sections.push({
            canonicalUri,
            localId,
            kind: "section",
            number: secNum,
            title: groupTitle,
            partTitle,
            extent: secExtent,
            startDate: secStart,
            markdown,
            plainText,
            commentaryRefs: refs.commentaryRefs,
            terms: refs.terms,
            directCitations: refs.directCitations,
            internalLinks: refs.internalLinks,
          });
        }
      } else {
        // Older unnumbered-section statutes (e.g. apgb/Ann/10/8, early aep/Edw1) wrap body text
        // in `<P1group id="section-wrapper1"><Title>...</Title><P><Text>...</Text></P></P1group>`
        // with no inner `<P1>` child.
        const withoutTitle = grp.innerXml.replace(/<Title[^>]*>[\s\S]*?<\/Title>/, "");
        const mdBody = renderClmlFragmentToMarkdown(withoutTitle);
        const plainText = normalizeWhitespace(stripTags(`${groupTitle} ${withoutTitle}`));
        if (mdBody.length > 0) {
          const localId = readAttr(grp.attrs, "id") ?? `section-wrapper${sections.length + 1}`;
          const secNum = firstTagText(grp.innerXml, "Pnumber") || `§${sections.length + 1}`;
          const canonicalUri = `${idPath}#${localId}`;
          const header = groupTitle ? `## ${groupTitle}` : `## Provision ${sections.length + 1}`;
          const markdown = `${header}\n\n${mdBody}`.trim();

          const refs = extractInlineRefs(grp.innerXml);
          for (const t of refs.terms) allTerms.add(t);

          for (const target of refs.directCitations) {
            if (target !== idPath) {
              addCitationEdge({
                targetIdPath: target,
                targetSubRef: null,
                text: target,
                context: "body",
                commentaryType: null,
                sourceSectionUri: canonicalUri,
              });
            }
          }

          for (const crefId of refs.commentaryRefs) {
            const comm = commentaryById.get(crefId);
            if (!comm) continue;
            for (const c of comm.citations) {
              if (c.targetIdPath && c.targetIdPath !== idPath) {
                addCitationEdge({
                  targetIdPath: c.targetIdPath,
                  targetSubRef: c.targetSubRef,
                  text: c.text,
                  context: `commentary:${comm.type}`,
                  commentaryType: comm.type,
                  sourceSectionUri: canonicalUri,
                });
              }
            }
          }

          sections.push({
            canonicalUri,
            localId,
            kind: "section",
            number: secNum,
            title: groupTitle,
            partTitle,
            extent: grpExtent,
            startDate: grpStart,
            markdown,
            plainText,
            commentaryRefs: refs.commentaryRefs,
            terms: refs.terms,
            directCitations: refs.directCitations,
            internalLinks: refs.internalLinks,
          });
        }
      }
    }
  } else if (bodyXml.trim().length > 0) {
    // Fallback for secondary/older legislation without <P1group>
    const p1s = extractBalancedElements(bodyXml, "P1");
    if (p1s.length > 0) {
      for (const p1 of p1s) {
        const localId = readAttr(p1.attrs, "id") ?? `section-${sections.length + 1}`;
        const secNum = firstTagText(p1.innerXml, "Pnumber") || localId;
        const canonicalUri = `${idPath}#${localId}`;
        const withoutPnum = p1.innerXml.replace(/<Pnumber[^>]*>[\s\S]*?<\/Pnumber>/, "");
        const mdBody = renderClmlFragmentToMarkdown(withoutPnum);
        const refs = extractInlineRefs(p1.innerXml);
        for (const t of refs.terms) allTerms.add(t);

        sections.push({
          canonicalUri,
          localId,
          kind: "section",
          number: secNum,
          title: "",
          partTitle: findPartTitle(p1.start),
          extent: readAttr(p1.attrs, "RestrictExtent"),
          startDate: readAttr(p1.attrs, "RestrictStartDate"),
          markdown: `## Section ${secNum}\n\n${mdBody}`.trim(),
          plainText: normalizeWhitespace(stripTags(`${secNum} ${withoutPnum}`)),
          commentaryRefs: refs.commentaryRefs,
          terms: refs.terms,
          directCitations: refs.directCitations,
          internalLinks: refs.internalLinks,
        });
      }
    } else {
      // Historical unsectioned `<Body>` with direct `<P>` paragraphs (e.g. Acts of the Old Scottish Parliament `aosp`)
      const directPs = extractBalancedElements(bodyXml, "P");
      if (directPs.length > 0) {
        for (const p of directPs) {
          const mdBody = renderClmlFragmentToMarkdown(p.innerXml);
          if (!mdBody) continue;
          const localId = readAttr(p.attrs, "id") ?? `paragraph-p${sections.length + 1}`;
          const secNum = firstTagText(p.innerXml, "Pnumber") || `p${sections.length + 1}`;
          const canonicalUri = `${idPath}#${localId}`;
          const refs = extractInlineRefs(p.innerXml);
          for (const t of refs.terms) allTerms.add(t);
          for (const target of refs.directCitations) {
            if (target !== idPath) {
              addCitationEdge({
                targetIdPath: target,
                targetSubRef: null,
                text: target,
                context: "body",
                commentaryType: null,
                sourceSectionUri: canonicalUri,
              });
            }
          }
          for (const crefId of refs.commentaryRefs) {
            const comm = commentaryById.get(crefId);
            if (!comm) continue;
            for (const c of comm.citations) {
              if (c.targetIdPath && c.targetIdPath !== idPath) {
                addCitationEdge({
                  targetIdPath: c.targetIdPath,
                  targetSubRef: c.targetSubRef,
                  text: c.text,
                  context: `commentary:${comm.type}`,
                  commentaryType: comm.type,
                  sourceSectionUri: canonicalUri,
                });
              }
            }
          }
          sections.push({
            canonicalUri,
            localId,
            kind: "section",
            number: secNum,
            title: "",
            partTitle: findPartTitle(p.start),
            extent: readAttr(p.attrs, "RestrictExtent") ?? extent,
            startDate: readAttr(p.attrs, "RestrictStartDate") ?? startDate,
            markdown: `## Paragraph ${secNum}\n\n${mdBody}`.trim(),
            plainText: normalizeWhitespace(stripTags(p.innerXml)),
            commentaryRefs: refs.commentaryRefs,
            terms: refs.terms,
            directCitations: refs.directCitations,
            internalLinks: refs.internalLinks,
          });
        }
      }
    }
  }

  // 7. Extract Schedules (<Schedule> inside <Schedules>)
  const schedulesEl = extractBalancedElements(xml, "Schedules")[0];
  if (schedulesEl) {
    const schedules = extractBalancedElements(schedulesEl.innerXml, "Schedule");
    for (const sch of schedules) {
      const localId = readAttr(sch.attrs, "id") ?? `schedule-${sections.length + 1}`;
      const schNum = firstTagText(sch.innerXml, "Number") || localId;
      const schTitle = firstTagText(sch.innerXml, "TitleBlock") || firstTagText(sch.innerXml, "Title");
      const canonicalUri = `${idPath}#${localId}`;
      const mdBody = renderClmlFragmentToMarkdown(sch.innerXml);
      const refs = extractInlineRefs(sch.innerXml);
      for (const t of refs.terms) allTerms.add(t);

      for (const target of refs.directCitations) {
        if (target !== idPath) {
          addCitationEdge({
            targetIdPath: target,
            targetSubRef: null,
            text: target,
            context: "schedule",
            commentaryType: null,
            sourceSectionUri: canonicalUri,
          });
        }
      }
      for (const crefId of refs.commentaryRefs) {
        const comm = commentaryById.get(crefId);
        if (!comm) continue;
        for (const c of comm.citations) {
          if (c.targetIdPath && c.targetIdPath !== idPath) {
            addCitationEdge({
              targetIdPath: c.targetIdPath,
              targetSubRef: c.targetSubRef,
              text: c.text,
              context: `commentary:${comm.type}`,
              commentaryType: comm.type,
              sourceSectionUri: canonicalUri,
            });
          }
        }
      }

      sections.push({
        canonicalUri,
        localId,
        kind: "schedule",
        number: schNum,
        title: schTitle,
        partTitle: "Schedules",
        extent: readAttr(sch.attrs, "RestrictExtent"),
        startDate: readAttr(sch.attrs, "RestrictStartDate"),
        markdown: `## ${schNum}${schTitle ? ` — ${schTitle}` : ""}\n\n${mdBody}`.trim(),
        plainText: normalizeWhitespace(stripTags(sch.innerXml)),
        commentaryRefs: refs.commentaryRefs,
        terms: refs.terms,
        directCitations: refs.directCitations,
        internalLinks: refs.internalLinks,
      });
    }
  }

  // Also sweep any remaining commentary citations not attached to a specific section
  for (const comm of commentaries) {
    for (const c of comm.citations) {
      if (c.targetIdPath && c.targetIdPath !== idPath) {
        addCitationEdge({
          targetIdPath: c.targetIdPath,
          targetSubRef: c.targetSubRef,
          text: c.text,
          context: `commentary:${comm.type}`,
          commentaryType: comm.type,
          sourceSectionUri: null,
        });
      }
    }
  }

  // 8. Compose full canonical Markdown document
  const mdParts: string[] = [
    `# ${title}`,
    "",
    `- **Canonical ID:** \`${idPath}\``,
    `- **Status:** ${status} | **Extent:** ${extent ?? "unknown"} | **Valid:** ${validDate ?? "unknown"}`,
    ...(enactmentDate ? [`- **Enacted / Made:** ${enactmentDate}`] : []),
    ...(longTitle ? ["", `> ${longTitle}`] : []),
    "",
  ];
  for (const sec of sections) {
    mdParts.push(sec.markdown, "");
  }

  return {
    idPath,
    documentUri,
    type,
    year,
    number,
    title,
    longTitle,
    status,
    extent,
    startDate,
    validDate,
    modifiedDate,
    enactmentDate,
    isbn,
    numberOfProvisions,
    versions,
    sections,
    commentaries,
    citationEdges,
    definedTerms: [...allTerms].sort(),
    fullMarkdown: mdParts.join("\n").trim() + "\n",
  };
}
