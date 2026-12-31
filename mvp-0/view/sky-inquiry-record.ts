import { computeDagJsonCid } from '../chronoscope/deliberation.ts';
import { canonicalJson, CODEC_DAG_JSON, cidV1BytesFromDigest, decodeCidV1Bytes, encodeCidV1String } from '../storage/cid-codec.ts';
import type { Constellation, ConstellationNode } from './constellation.ts';
import { describeObservation, referenceCid, type CheckObservation, type CheckReference } from './collection-observation.ts';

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
  /** Ordered portable citations, not the private list of passages supplied to a worker. */
  evidence?: string[];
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

function passageRange(range: NonNullable<InquiryNote['passage']>, subjects?: string[]) {
  const { startUtf16, endUtf16 } = range ?? {};
  if ((subjects && subjects.length !== 1) || !Number.isSafeInteger(startUtf16) || !Number.isSafeInteger(endUtf16) ||
      startUtf16 < 0 || endUtf16 <= startUtf16) throw new Error('Expected a nonempty passage on one document or note');
  return { startUtf16, endUtf16 };
}

// Adapters supply a stable edition key, never a route, title or picker path.
// Only the commitments and positions travel; the reading stays in this tab.
export const READER_REFERENCE = 'aesa-reader-reference-v1' as const;
export type ReaderReference = {
  type: typeof READER_REFERENCE; documentCid: string;
  section?: { index: number; locatorCid: string; textCid: string; length: number };
};
export type DiscussionReference = CheckReference | ReaderReference;

export function readerReference(edition: string, row?: { index: number; id: string; cid?: string; text: string }): ReaderReference {
  if (typeof edition !== 'string' || !edition) throw Error('Missing reader identity.');
  const documentCid = computeDagJsonCid({ edition });
  if (!row) return { type: READER_REFERENCE, documentCid };
  const { index, id, cid: block, text } = row;
  if (typeof id !== 'string' || !id || typeof text !== 'string') throw Error('Missing section identity or text.');
  return { type: READER_REFERENCE, documentCid, section: { index, locatorCid: computeDagJsonCid({ id, block }),
    textCid: computeDagJsonCid(text), length: text.length } };
}

// A standalone text has one section and no external edition or filename dependency.
export function textReference(text: string): ReaderReference {
  if (typeof text !== 'string' || !text.trim()) throw Error('Choose nonempty text.');
  const textCid = computeDagJsonCid(text);
  return { type: READER_REFERENCE, documentCid: computeDagJsonCid({ textCid }),
    section: { index: 0, locatorCid: computeDagJsonCid({ id: 'body' }), textCid, length: text.length } };
}

export function discussionCid(ref: DiscussionReference) {
  if (ref.type !== READER_REFERENCE) return referenceCid(ref);
  const expected: ReaderReference = { type: READER_REFERENCE, documentCid: cid(ref.documentCid) };
  if (ref.section !== undefined) {
    const { index, locatorCid, textCid, length } = ref.section;
    if (!Number.isSafeInteger(index) || index < 0 || !Number.isSafeInteger(length) || length < 0) {
      throw Error('Invalid section position or length.');
    }
    expected.section = { index, locatorCid: cid(locatorCid), textCid: cid(textCid), length };
  }
  if (canonicalJson(ref) !== canonicalJson(expected)) throw Error('Unexpected reader reference fields.');
  return computeDagJsonCid(expected);
}

/** A record address may carry a self-checking locator, never a note or source body. */
export type PortableTarget = { cid: string; reference?: DiscussionReference; passage?: InquiryNote['passage'] };
export function portableAddress(target: PortableTarget) {
  const id = cid(target.cid);
  const { reference, passage } = target;
  if (reference && discussionCid(reference) !== id) throw Error('Reference does not match the record address.');
  if (passage) {
    passageRange(passage, [id]);
    if (reference && (reference.type !== READER_REFERENCE || !reference.section || passage.endUtf16 > reference.section.length)) {
      throw Error('Invalid passage for this reference.');
    }
  }
  const locator = reference ? ':' + canonicalJson(reference) : '';
  return `aesa:1:${id}${passage ? `:${passage.startUtf16}:${passage.endUtf16}` : ''}${locator}`;
}

export function parseAddress(input: string): PortableTarget {
  const match = input.length <= 1024 && /^aesa:1:([a-z2-7]{61})(?::(\d+):(\d+))?(?::(\{.*\}))?$/.exec(input);
  if (!match) throw Error('Invalid Æsa reference.');
  const [, id, start, end, locator] = match;
  const target = { cid: id!, ...(locator ? { reference: JSON.parse(locator) } : {}),
    ...(start ? { passage: { startUtf16: Number(start), endUtf16: Number(end) } } : {}) };
  if (portableAddress(target) !== input) throw Error('Noncanonical Æsa reference.');
  return target;
}

// Check the original source before projecting a range into a reader or textarea.
export function verifySelection(text: string, passage: NonNullable<InquiryNote['passage']>) {
  passageRange(passage);
  checkRange(text, passage);
  if ([passage.startUtf16, passage.endUtf16].some(i => text.slice(i - 1, i + 1) === '\r\n')) {
    throw Error('Selection splits a line ending.');
  }
}

// Keep local text out of record, metadata, raw JSON, tab messages and exports.
const readings = new WeakMap<ConstellationNode, string>();
export function attachReading(graph: Pick<Constellation, 'nodes'>, subject: string, text: string) {
  const node = graph.nodes.get(subject);
  const ref = node?.record as ReaderReference;
  if (node?.kind !== READER_REFERENCE || !ref.section || discussionCid(ref) !== subject ||
      ref.section.length !== text.length || ref.section.textCid !== computeDagJsonCid(text)) {
    throw Error('This text does not match the section reference.');
  }
  // A detached CAR could not check for a selector splitting a surrogate pair.
  for (const n of graph.nodes.values()) {
    const note = n.record as InquiryNote;
    if (n.kind !== INQUIRY_TYPE) continue;
    if (note.passage && note.subjectCids[0] === subject) checkRange(text, note.passage);
    for (const address of note.evidence ?? []) {
      const target = parseAddress(address);
      if (target.cid === subject && target.passage) verifySelection(text, target.passage);
    }
  }
  readings.set(node, text);
}

export function documentText(node: ConstellationNode) {
  if (node.kind === READER_REFERENCE) return readings.get(node);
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
  if (source.kind === READER_REFERENCE && text === undefined) {
    const section = (source.record as ReaderReference).section;
    if (!section || end > section.length) throw Error('Invalid passage for this section');
    return; // Range is plausible, but there is no local text to quote yet.
  }
  if (text === undefined) throw new Error('Invalid passage for this text');
  checkRange(text, note.passage);
  return text.slice(start, end);
}

function checkRange(text: string, { startUtf16, endUtf16 }: NonNullable<InquiryNote['passage']>) {
  const splitsPair = (i: number) => /[\uD800-\uDBFF]/.test(text.charAt(i - 1)) && /[\uDC00-\uDFFF]/.test(text.charAt(i));
  if (endUtf16 > text.length || splitsPair(startUtf16) || splitsPair(endUtf16)) throw new Error('Invalid passage for this text');
}

/** Resolve each address independently. A loaded reference is not a local copy of its text. */
export function resolveEvidence(graph: Pick<Constellation, 'nodes'>, note: InquiryNote) {
  return (note.evidence ?? []).map(address => {
    const target = parseAddress(address), source = graph.nodes.get(target.cid);
    if (!source) return { address, target, state: 'missing-record' as const };
    if (!target.passage) return { address, target, state: 'record' as const };
    const text = documentText(source);
    if (text === undefined) {
      const section = source.kind === READER_REFERENCE && (source.record as ReaderReference).section;
      if (!section || target.passage.endUtf16 > section.length) throw Error('Invalid evidence passage.');
      return { address, target, state: 'missing-text' as const };
    }
    verifySelection(text, target.passage);
    return { address, target, state: 'passage' as const, text: text.slice(target.passage.startUtf16, target.passage.endUtf16) };
  });
}

// A reader without the source can still answer the note, not reselect unseen text.
export function replyTarget(graph: Pick<Constellation, 'nodes'>, parent: ConstellationNode) {
  const note = parent.record as InquiryNote;
  return { inReplyToCid: parent.cid, subjectCids: note.subjectCids,
    ...(note.passage && resolvePassage(graph, note) !== undefined ? { passage: note.passage } : {}),
    ...(note.compositionCid ? { compositionCid: note.compositionCid } : {}) };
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
  const consultedCids = ids(input.consultedCids, 128);
  const evidence = input.evidence;
  if (evidence !== undefined) {
    if (!Array.isArray(evidence) || !evidence.length || evidence.length > 128) throw Error('Expected 1–128 evidence addresses.');
    for (const address of evidence) {
      if (typeof address !== 'string' || !consultedCids.includes(parseAddress(address).cid)) {
        throw Error('Evidence must name a consulted record.');
      }
    }
  }
  const record: InquiryNote = { type: INQUIRY_TYPE, kind: input.kind, subjectCids,
    ...(input.observation !== undefined ? { observation: input.observation } : {}),
    ...(input.passage !== undefined ? { passage: passageRange(input.passage, subjectCids) } : {}),
    ...(input.compositionCid !== undefined ? { compositionCid: cid(input.compositionCid) } : {}),
    consultedCids, ...(evidence ? { evidence: [...evidence] } : {}),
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
