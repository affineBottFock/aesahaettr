/** Deliberately narrow reading of the enacted Withdrawal Act Schedule 3.
 * This is a recogniser for two paragraph forms, not a general amendment parser.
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
