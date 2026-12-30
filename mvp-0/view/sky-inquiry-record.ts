import { computeDagJsonCid } from '../chronoscope/deliberation.ts';
import { canonicalJson, CODEC_DAG_JSON, cidV1BytesFromDigest, decodeCidV1Bytes, encodeCidV1String } from '../storage/cid-codec.ts';
import type { Constellation, ConstellationNode } from './constellation.ts';
import { describeObservation, type CheckObservation } from './collection-observation.ts';

export const INQUIRY_TYPE = 'aesa-sky-inquiry-v1' as const;
export interface InquiryNote {
  type: typeof INQUIRY_TYPE;
  kind: 'question' | 'check' | 'reply';
  observation?: CheckObservation;
  subjectCids: string[];
  /** Half-open range in one immutable document text or inquiry body, never its preview. */
  passage?: { startUtf16: number; endUtf16: number };
  compositionCid?: string;
  consultedCids: string[];
  inReplyToCid?: string;
  authorLabel: string;
  body: string;
}

function cid(value: string) {
  if (typeof value !== 'string' || value.length !== 61 ||
      encodeCidV1String(cidV1BytesFromDigest(decodeCidV1Bytes(value).slice(-32), CODEC_DAG_JSON)) !== value) {
    throw new Error('Expected a record CID');
  }
  return value;
}
function ids(values: string[], max: number) {
  if (!Array.isArray(values) || values.length > max) throw new Error(`Expected at most ${max} record references`);
  return [...new Set(values.map(cid))].sort();
}
function text(value: string, max: number) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Error(`Expected 1–${max} characters`);
  return value.trim();
}

function passageRange(range: NonNullable<InquiryNote['passage']>, subjects: string[]) {
  const { startUtf16, endUtf16 } = range ?? {};
  if (subjects.length !== 1 || !Number.isSafeInteger(startUtf16) || !Number.isSafeInteger(endUtf16) ||
      startUtf16 < 0 || endUtf16 <= startUtf16) throw new Error('Expected a nonempty passage on one document or note');
  return { startUtf16, endUtf16 };
}

export function documentText(node: ConstellationNode) {
  if (node.kind === INQUIRY_TYPE) return (node.record as InquiryNote).body;
  const text = (node.record as { text?: unknown } | null)?.text;
  return node.kind === 'aesa-sky-document-v1' && typeof text === 'string' ? text : undefined;
}

/** A textarea normalizes CRLF to LF. Map its offsets back to the committed text. */
export function passageFromSelection(text: string, start: number, end: number) {
  let startUtf16 = start, endUtf16 = end;
  for (let i = text.indexOf('\r\n'); i >= 0 && i < endUtf16; i = text.indexOf('\r\n', i + 2)) {
    if (i < startUtf16) startUtf16++;
    endUtf16++;
  }
  return { startUtf16, endUtf16 };
}

/** A detached note is still portable. Never guess a replacement by title or quotation. */
export function resolvePassage(graph: Pick<Constellation, 'nodes'>, note: InquiryNote) {
  if (!note.passage) return;
  const { startUtf16: start, endUtf16: end } = passageRange(note.passage, note.subjectCids);
  const source = graph.nodes.get(note.subjectCids[0]!);
  if (!source) return;
  const text = documentText(source);
  const splitsPair = (s: string, i: number) => /[\uD800-\uDBFF]/.test(s.charAt(i - 1)) && /[\uDC00-\uDFFF]/.test(s.charAt(i));
  if (text === undefined || end > text.length || splitsPair(text, start) || splitsPair(text, end)) {
    throw new Error('Invalid passage for this text');
  }
  return text.slice(start, end);
}

/** The author declares a reading list. This is neither a signature nor proof of reading. */
export function createInquiryNote(input: Omit<InquiryNote, 'type'>) {
  if (!input || !['question', 'check', 'reply'].includes(input.kind) ||
      (input.kind === 'reply') !== (input.inReplyToCid !== undefined)) throw new Error('Only replies require a parent');
  const subjectCids = ids(input.subjectCids, 2);
  if (!!subjectCids.length === (input.compositionCid !== undefined)) throw new Error('Choose records or a composition, not both');
  if (input.observation !== undefined) {
    const { subject, body } = describeObservation(input.observation);
    if (input.kind !== 'check' || subjectCids.length !== 1 || subjectCids[0] !== subject || input.passage !== undefined ||
        input.consultedCids.length || input.body !== body) throw Error('Check does not match its reference or report.');
  }
  const record: InquiryNote = { type: INQUIRY_TYPE, kind: input.kind, subjectCids,
    ...(input.observation !== undefined ? { observation: input.observation } : {}),
    ...(input.passage !== undefined ? { passage: passageRange(input.passage, subjectCids) } : {}),
    ...(input.compositionCid !== undefined ? { compositionCid: cid(input.compositionCid) } : {}),
    consultedCids: ids(input.consultedCids, 128),
    ...(input.inReplyToCid !== undefined ? { inReplyToCid: cid(input.inReplyToCid) } : {}),
    authorLabel: text(input.authorLabel, 80), body: text(input.body, 4096) };
  if (record.compositionCid && record.consultedCids.includes(record.compositionCid)) throw new Error('Layout is not a record input');
  return { cid: computeDagJsonCid(record), record };
}

export function createCheckNote(observation: CheckObservation, authorLabel: string) {
  const { subject, body } = describeObservation(observation);
  return createInquiryNote({ kind: 'check', subjectCids: [subject], consultedCids: [], authorLabel, body, observation });
}

export function inquiryNode(id: string, value: unknown): ConstellationNode {
  const { cid, record } = createInquiryNote(value as InquiryNote);
  if (cid !== id || canonicalJson(value) !== canonicalJson(record)) throw new Error('Invalid or noncanonical inquiry');
  return { cid, kind: INQUIRY_TYPE, label: `${record.kind} · ${record.authorLabel}: ${record.body.slice(0, 80)}`,
    inputs: [...new Set([...record.consultedCids, ...(record.inReplyToCid ? [record.inReplyToCid] : [])])].sort(),
    subjects: record.subjectCids, record, meta: { excerpt: record.body.slice(0, 480) } };
}

/** Display dependencies before their readers, not a timeline. A citation is not a reply. */
export function conversationTurns(nodes: readonly ConstellationNode[]) {
  const notes = new Map<string, InquiryNote>();
  for (const node of nodes) if (node.kind === INQUIRY_TYPE) notes.set(node.cid, node.record as InquiryNote);
  const seen = new Set<string>();
  const turns: { cid: string; note: InquiryNote; links: { kind: string; cid: string }[] }[] = [];
  function visit(id: string) {
    const note = notes.get(id);
    if (!note || seen.has(id)) return;
    seen.add(id);
    const links = [];
    if (note.inReplyToCid) links.push({ kind: 'Reply to', cid: note.inReplyToCid });
    else for (const cid of note.subjectCids) if (notes.has(cid)) links.push({ kind: 'About', cid });
    for (const cid of note.consultedCids) if (notes.has(cid)) links.push({ kind: 'Consulted', cid });
    for (const link of links) visit(link.cid);
    turns.push({ cid: id, note, links });
  }
  for (const id of [...notes.keys()].sort()) visit(id);
  return turns;
}

// Follow declared consultation only. A thread parent is context, not a read;
// neither its subject nor its author's sources are independent confirmations.
export function classifySupport(graph: Pick<Constellation, 'nodes'>, left: string, right: string) {
  function support(id: string) {
    const node = graph.nodes.get(id);
    const note = node?.record as InquiryNote;
    if (node?.kind !== INQUIRY_TYPE || note.kind !== 'reply') throw new Error('Select two replies');
    const direct = new Set<string>(), sources = new Set<string>(), missing = new Set<string>();
    const seen = new Set(note.consultedCids);
    for (const ref of seen) {
      const target = graph.nodes.get(ref);
      if (!target) missing.add(ref);
      else if (target.kind === INQUIRY_TYPE) {
        for (const next of (target.record as InquiryNote).consultedCids) seen.add(next);
      } else {
        sources.add(ref);
        if (note.consultedCids.includes(ref)) direct.add(ref);
      }
    }
    return { direct, sources, missing, seen };
  }
  const a = support(left), b = support(right);
  const direct = [...a.direct].filter(id => b.direct.has(id)).sort();
  const shared = [...a.sources].filter(id => b.sources.has(id)).sort();
  const missing = [...new Set([...a.missing, ...b.missing])].sort();
  const echo = a.seen.has(right) || b.seen.has(left) || [...a.seen].some(id => b.seen.has(id) && graph.nodes.get(id)?.kind === INQUIRY_TYPE);
  const kind = direct.length ? 'independent_primary_overlap' : shared.length || echo ? 'transitive_echo_only'
    : missing.length ? 'incomplete' : 'disjoint_sources';
  return { kind, direct, shared, missing };
}
