/** Deliberately narrow reading of the enacted Withdrawal Act Schedule 3.
 * Recognise specific paragraph forms, not amendments in general.
 * The compact fixture runs paragraph numbers into their text; the atlas uses LF.
 */
export const scheduleUri = "ukpga/2018/16#schedule-3";
export const scotland = "ukpga/1998/46#section-57";
export const northernIreland = "ukpga/1998/47#section-24";

export type TargetedOmission = {
  readonly paragraph: string;
  readonly subject: string;
  readonly target: string;
  readonly instruction: string;
} & (
  | { readonly operation: "omit_words"; readonly operand: string }
  | { readonly operation: "omit_provision"; readonly operand: null }
);

// In Part 3 the Act is declared once for a run of paragraphs. Require the
// declaration and heading together. A section introduction binds only the
// numbered limbs in its own paragraph, never a nearby substitution or quotation.
export interface AdjacentSubstitution {
  readonly paragraph: string;
  readonly target: string;
  readonly instruction: string;
  readonly before: string;
  readonly after: string;
}

export function partThreeReading(uri: string, variant: string, markdown: string): {
  omissions: readonly TargetedOmission[];
  substitutions: readonly AdjacentSubstitution[];
} | null {
  if (uri !== scheduleUri || variant !== "enacted") return null;
  const lines = markdown.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const part = lines.indexOf("Part 3");
  if (part < 0 || lines.lastIndexOf("Part 3") !== part) return null;
  const substitutions: AdjacentSubstitution[] = [];

  function instruction(act: string, declaration: string, number: string, section: string, limb: number, subject: string) {
    const start = lines.indexOf(number, part);
    if (start < 0 || lines.lastIndexOf(number) !== start) return null;
    // A quoted insertion in paragraph 25 contains a second bare "6". Do
    // not locate a declaration by its number alone or search past a new Act.
    const scope = lines.lastIndexOf(act, start);
    if (scope <= part || lines.indexOf(act, part) !== scope || lines[scope - 1]?.startsWith(">") ||
        lines[scope + 1] !== declaration || lines[scope + 2] !== `The ${act} is amended as follows.`) return null;
    // Paragraph 51 also contains a lower-case continuation ending in an Act
    // title. Unlike a heading, it is not followed by a paragraph number.
    for (let i = scope + 3; i < start; i++) {
      const line = lines[i]!;
      if (/^Part |^The .* Act .* is amended as follows\.$/.test(line)) return null;
      if (/ Act \d{4}$/.test(line) && (/^[A-Z]/.test(line) || /^\d+$/.test(lines[i + 1]!))) return null;
    }
    // The renderer marks only the beginning of a block quotation. Require
    // an unquoted preceding paragraph before accepting a bare number.
    const previous = lines.lastIndexOf(String(Number(number) - 1), start);
    if (previous <= scope + 2 || lines.slice(previous - 1, start).some(line => line.startsWith(">")) ||
        lines[start + 1] !== "(1)" || lines[start + 2] !== section) return null;
    const end = lines.indexOf(String(Number(number) + 1), start + 3);
    if (end < 0) return null;
    // Each preceding limb is a single substitution. Check its boundaries,
    // but never use its wording as evidence for the cited omission.
    let pos = start + 3;
    for (let n = 2; n < limb; n++, pos += 2) {
      const text = lines[pos + 1]!;
      const match = /^In subsection \((\d+)\)(?:\(([a-z])\))?, for “([^“”]+)” substitute “([^“”]+)”\.$/.exec(text);
      if (lines[pos] !== `(${n})` || !match) return null;
      substitutions.push({ paragraph: `schedule/3/paragraph/${number}/${n}`, instruction: text,
        target: `${subject}-${match[1]}${match[2] ? `-${match[2]}` : ""}`, before: match[3]!, after: match[4]! });
    }
    if (pos + 1 >= end || lines[pos] !== `(${limb})`) return null;
    if (pos + 2 !== end) {
      // Paragraph 56 ends with a separate insertion. Its block may contain
      // another numbering system; it is not part of this instruction.
      if (lines[pos + 2] !== `(${limb + 1})` || lines[pos + 3] !== "After that subsection insert—" ||
          lines[pos + 4] !== ">") return null;
    }
    return lines[pos + 1];
  }
  if (lines.indexOf("17", part) >= lines.indexOf("56", part)) return null;
  const scot = "ukpga/1998/46#section-106", ni = "ukpga/1998/47#section-27";
  const provision = instruction("Scotland Act 1998", "6", "17", "Section 106 (power to adapt functions) is amended as follows.", 3, scot);
  const words = instruction("Northern Ireland Act 1998", "50", "56", "Section 27 (quotas for purposes of international etc. obligations) is amended as follows.", 4, ni);
  if (provision !== "Omit subsection (7)." || words !== "In subsection (4), omit “or an obligation under EU law”.") return null;
  return { substitutions, omissions: [
    { paragraph: "schedule/3/paragraph/17/3", subject: scot, target: `${scot}-7`,
      operation: "omit_provision", operand: null, instruction: provision },
    { paragraph: "schedule/3/paragraph/56/4", subject: ni, target: `${ni}-4`,
      operation: "omit_words", operand: "or an obligation under EU law", instruction: words },
  ] };
}

export function partThreeOmissions(uri: string, variant: string, markdown: string): readonly TargetedOmission[] {
  return partThreeReading(uri, variant, markdown)?.omissions ?? [];
}

// Read only the leading (a) limb. Never cross a subsequent limb, inserted
// quotation, or numbered paragraph to find an operand that would fit.
function limb(markdown: string, number: string, intro: string): string | null {
  const starts = [...markdown.matchAll(new RegExp(`^[ \\t]*${number}(?=\\s|In section\\b)`, "gm"))];
  if (starts.length !== 1) return null;
  const rest = markdown.slice(starts[0]!.index!).trimStart().slice(number.length);
  const boundary = rest.search(/\(b\)(?=\s+(?:after|in|omit|insert|substitute)\b)|\n\s*(?:\d+\s*(?:\n|In\b)|>|[A-Z][^\n]+ Act \d{4}\s*\n)/);
  const text = (boundary < 0 ? rest : rest.slice(0, boundary)).replace(/\s+/g, " ").trim();
  if (!text.startsWith(intro)) return null;
  const match = /^ \([^()]*\)— ?\(a\) (.+)$/.exec(text.slice(intro.length));
  return match?.[1] ?? null;
}

export function targetedOmissions(uri: string, variant: string, markdown: string): readonly TargetedOmission[] {
  if (uri !== scheduleUri || variant !== "enacted") return [];
  const words = limb(markdown, "1", "In section 57 of the Scotland Act 1998");
  const provision = limb(markdown, "3", "In section 24 of the Northern Ireland Act 1998");
  if (!words || !provision) return [];
  const operand = /^in subsection \(2\)(?: \([^()]*\))? omit “([^“”]+)”(?:, and|\.)$/.exec(words)?.[1];
  if (!operand || !/^omit subsection \(1\)\(b\)(?: \([^()]*\))?(?:, and|\.)$/.test(provision)) return [];
  return [
    { paragraph: "schedule/3/paragraph/1/a", subject: scotland, target: `${scotland}-2`,
      operation: "omit_words", operand, instruction: words },
    { paragraph: "schedule/3/paragraph/3/a", subject: northernIreland, target: `${northernIreland}-1-b`,
      operation: "omit_provision", operand: null, instruction: provision },
  ];
}
