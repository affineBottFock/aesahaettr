import { canonicalJson } from '../storage/cid-codec.ts';
import { computeDagJsonCid as cid } from '../chronoscope/observer.ts';
import { add, emptyBook, packet, readRequest, replayBook, request, review, type Book, type Extract, type Match, type Row } from '../chronoscope/witness.ts';
import type { reconcileNeeds } from '../civic/acquisition.ts';
import { appendInquiry, type SkyBatch } from './sky-ingest.ts';
import { requireMint } from './sky-occurrence.ts';
import { createInquiryNote, INQUIRY_TYPE, type InquiryNote } from './sky-inquiry-record.ts';

function question(batch: SkyBatch, row: Row) {
  const node = batch.nodes.find(n => n.cid === row.record.questionCid);
  const note = node?.record as InquiryNote;
  if (row.record.rootCid !== batch.rootCid || node?.kind !== INQUIRY_TYPE || note.kind !== 'question' || cid(note) !== node.cid)
    throw Error('Load the matching collection and landed question first');
  requireMint(batch, row.record.rootCid);
  requireMint(batch, node.cid);
  return note;
}
/** Explicit bridge: load the selected civic subscription as a JSON star and
 * land a question about it. Never use a civic CID in place of a Sky question. */
export function promoteCivicNeed(batch: SkyBatch, plan: ReturnType<typeof reconcileNeeds>, subscriptionId: string, questionCid: string) {
  const group = plan.rows.find(g => g.subscribers.some(s => s.id === subscriptionId));
  const sub = group?.subscribers.find(s => s.id === subscriptionId);
  if (!group || group.status !== 'pending' || group.need.kind !== 'acquire' || !sub || !plan.queue.includes(group.id))
    throw Error('Select an active outstanding acquisition');
  const star = batch.nodes.find(n => n.cid === sub.id);
  const q = batch.nodes.find(n => n.cid === questionCid);
  const note = q?.record as InquiryNote;
  if (!batch.rootCid || !star || cid(star.record) !== sub.id || cid({ origin:sub.origin, need:group.need }) !== sub.id ||
      !batch.inquiryCids?.includes(questionCid) || q?.kind !== INQUIRY_TYPE || cid(note) !== questionCid ||
      note.kind !== 'question' || !note.subjectCids.includes(sub.id)) throw Error('Land a question on the selected civic subscription first');
  requireMint(batch, batch.rootCid);
  requireMint(batch, questionCid);
  requireMint(batch, sub.id);
  const dispatch = request(group.need.target, batch.rootCid, questionCid, group.need.source);
  if (dispatch.recipe !== group.need.recipe) throw Error('Unsupported civic extraction recipe');
  return packet(dispatch);
}

export function inspectBook(batch: SkyBatch, book: Book, extract: Extract) {
  if (!batch.rootCid) throw Error('Wait for a sealed collection');
  const view = replayBook(book, batch.rootCid, extract);
  for (const row of view.rows.values()) question(batch, row);
  return view;
}

/** Only an explicit local reopen may restore review history. A remote packet
 * carries requests/returns only; validate the whole transfer before merging. */
export function receiveBook(batch: SkyBatch, book: Book, incoming: Book, extract: Extract, reopen = false) {
  if (reopen && book.entries.length) throw Error('Reopen a saved history in an empty witness inbox');
  // A single worker dispatch deliberately omits its ancestors. Validate the
  // exact packet and envelope here; replay below checks ancestry in context.
  const only = incoming.entries?.length === 1 ? incoming.entries[0] : undefined;
  if (!reopen && only?.record.type === 'aesa-witness-request-v1' && only.record.supersedes) {
    const revision = readRequest(only);
    if (canonicalJson(incoming) !== canonicalJson(add(emptyBook(), revision))) throw Error('Invalid request envelope');
    if (!book.entries.some(e => e.id === revision.supersedes)) throw Error('Missing prior request; merge the request history first');
  } else {
    inspectBook(batch, incoming, extract);
  }
  if (reopen) return incoming;
  let next = book;
  for (const entry of incoming.entries) {
    const r = entry.record;
    if (r.type === 'aesa-witness-review-v1') throw Error('Only a local replay can restore reviews; share requests or returns separately');
    next = add(next, r, r.type === 'aesa-witness-return-v1' ? incoming.blocks[r.blockCid] : undefined);
  }
  inspectBook(batch, next, extract);
  return next;
}
/** Export only this chain, in causal order. Never include other questions, blocks or decisions. */
export function requestHistory(rows: ReadonlyMap<string, Row>, id: string) {
  const chain = [];
  let cursor: string | null = id;
  while (cursor) {
    const row: Row | undefined = rows.get(cursor);
    if (!row || chain.length >= rows.size) throw Error('Invalid request history');
    chain.push(row.record);
    cursor = row.record.supersedes;
  }
  return chain.reverse().reduce<Book>((book, record) => add(book, record), emptyBook());
}
export function singleReturn(book: Book, m: Match) {
  return add(emptyBook(), m.record, book.blocks[m.record.blockCid]);
}
export function verificationLabel(m: Match) {
  if (m.record.contribution !== 'observation') return 'Comment only · hash checked, no provision verification';
  return m.record.target.evidenceClass === 'published_provision_text'
    ? 'CLML · provision and edition checked, not publisher identity or legal effect'
    : 'UTF-8 · hash checked only, source and claim unverified';
}
export function waitingForEvidence(row: Row) {
  return row.active && !row.matches.some(m => m.record.contribution === 'observation' && m.verdict !== 'reject');
}
export function witnessReply(batch: SkyBatch, row: Row, m: Match) {
  question(batch, row);
  const { subject, version, evidenceClass } = row.record.target;
  const excerpt = m.extract.slice(0,1400).replace(/[\uD800-\uDBFF]$/, '');
  const lines = [`${m.record.contribution} · ${subject} @ ${version} · ${evidenceClass}`,
    m.extract.length > 1400 ? excerpt + '… [excerpt]' : m.extract,
    `Recorded source: ${m.record.source} · ${m.record.retrievedAt}`,
    `Request ${row.id}\nReturn ${m.id}\nRaw block ${m.record.blockCid}`,
    verificationLabel(m), 'Reviewed contribution only. See separate witness file for replay.'];
  // The question is the subject. Its selected passage/layout is not the external evidence.
  return createInquiryNote({ subjectCids:[row.record.questionCid], kind:'reply', inReplyToCid:row.record.questionCid, authorLabel:'Witness review',
    consultedCids:[], body:lines.join('\n') });
}
export function decide(batch: SkyBatch, book: Book, shown: Row, returnCid: string, verdict: 'accept' | 'reject', extract: Extract) {
  const row = inspectBook(batch, book, extract).rows.get(shown.id);
  if (!row?.active || row.assessmentCid !== shown.assessmentCid) throw Error('Evidence changed; review the current set first');
  const match = row.matches.find(m => m.id === returnCid);
  if (!match || match.reviewedAtAssessment === row.assessmentCid) throw Error('Unknown or already reviewed contribution');
  const updated = add(book, review(row, returnCid, verdict));
  inspectBook(batch, updated, extract);
  const reply = verdict === 'accept' ? witnessReply(batch, row, match) : null;
  return { book:updated, batch:reply ? appendInquiry(batch, reply) : batch, reply };
}
export function saveBook(book: Book) {
  return canonicalJson({ id:cid(book), book });
}
export function readBook(text: string): Book {
  const value = JSON.parse(text);
  if (value?.record?.type === 'aesa-witness-request-v1') return add(emptyBook(), readRequest(value));
  const { id, book } = value;
  if (!book || id !== cid(book) || canonicalJson(value) !== saveBook(book)) throw Error('Witness file commitment mismatch');
  return book;
}
