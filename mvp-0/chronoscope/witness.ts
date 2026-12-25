import { canonicalJson, cidV1BytesFromDigest, encodeCidV1String, sha256Sync, decodeCidV1Bytes, CODEC_DAG_JSON } from '../storage/cid-codec.ts';
import { computeDagJsonCid as cid, createObservation, createObserverLedger, observeFixedPremise, registerFixedPremise, recordConclusion } from './observer.ts';

// A question names a missing input, never an expected answer. Only the address
// is shared across subscribers; reviews remain local to each investigator.
export const evidenceClasses = ['published_provision_text', 'operative_instruction', 'editorial_annotation',
  'commencement', 'reconstruction', 'repo_artifact', 'test_observation'] as const;
export type Address = { subject: string; version: string; evidenceClass: typeof evidenceClasses[number] };
export type Request = { type: 'aesa-witness-request-v1'; target: Address; recipe: string;
  rootCid: string; questionCid: string; supersedes: string | null; source: string | null };
export const contributions = ['observation', 'counterexample', 'limitation', 'regression_test'] as const;
export type Return = { type: 'aesa-witness-return-v1'; target: Address; contribution: typeof contributions[number];
  source: string; retrievedAt: string; blockCid: string; interpretation: string };
type Decision = { type: 'aesa-witness-review-v1'; requestCid: string; returnCid: string;
  assessmentCid: string; verdict: 'accept' | 'reject' };
type Entry = Request | Return | Decision;
export type Packet = { id: string; record: Entry };
export type Book = { type: 'aesa-witness-book-v1'; entries: Packet[]; blocks: Record<string, string> };
export type Extract = (target: Address, source: string, raw: string) => string;
export const emptyBook = (): Book => ({ type:'aesa-witness-book-v1', entries:[], blocks:{} });
export const packet = (record: Entry): Packet => ({ id:cid(record), record });
const encoder = new TextEncoder();
export const MAX_BOOK = 8 * 1024 * 1024;
function text(s: string, max = 256) {
  if (typeof s !== 'string' || !s.trim() || s !== s.trim() || s.length > max || /[\u0000-\u001f\u007f-\u009f\uD800-\uDFFF]/u.test(s)) throw Error('Invalid witness field');
  return s;
}
function reference(value: string) {
  if (typeof value !== 'string' || value.length !== 61 || encodeCidV1String(cidV1BytesFromDigest(decodeCidV1Bytes(value).slice(-32), CODEC_DAG_JSON)) !== value) throw Error('Invalid witness reference');
  return value;
}
function address(a: Address): Address {
  if (!evidenceClasses.includes(a.evidenceClass)) throw Error('Unknown evidence class');
  return { subject:text(a.subject), version:text(a.version, 100), evidenceClass:a.evidenceClass };
}
export function recipeFor(a: Address) {
  return a.evidenceClass === 'published_provision_text' ? 'clml-running-text-v1' : 'utf8-block-v1';
}
export function request(target: Address, rootCid: string, questionCid: string, source: string | null = null, supersedes: string | null = null): Request {
  return { type:'aesa-witness-request-v1', target:address(target), rootCid:reference(rootCid), questionCid:reference(questionCid),
    source:source === null ? null : text(source, 1024), supersedes:supersedes === null ? null : reference(supersedes), recipe:recipeFor(target) };
}
/** A dispatch may name an earlier revision without disclosing that revision's contents. */
export function readRequest(input: Packet): Request {
  const r = input.record;
  if (r.type !== 'aesa-witness-request-v1' || canonicalJson(input) !== canonicalJson(packet(request(r.target, r.rootCid, r.questionCid, r.source, r.supersedes))))
    throw Error('Invalid witness request');
  return r;
}
export function rawCid(raw: string) {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 1024 * 1024 || /[\uD800-\uDFFF]/u.test(raw)) throw Error('Expected nonempty UTF-8 evidence');
  const bytes = encoder.encode(raw);
  if (bytes.length > 1024 * 1024) throw Error('Evidence exceeds 1 MiB');
  return encodeCidV1String(cidV1BytesFromDigest(sha256Sync(bytes)));
}
export function returned(target: Address, source: string, retrievedAt: string, raw: string,
    contribution: Return['contribution'] = 'observation', interpretation = ''): Return {
  // Allow ordinary multi-line notes, but not binary controls or malformed Unicode.
  if (!contributions.includes(contribution) || typeof interpretation !== 'string' || interpretation.length > 4096 ||
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\uD800-\uDFFF]/u.test(interpretation)) throw Error('Invalid contribution');
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(text(retrievedAt)) || !Number.isFinite(Date.parse(retrievedAt)) ||
      new Date(retrievedAt).toISOString() !== retrievedAt.replace(/(:\d\d)Z$/, '$1.000Z')) throw Error('Expected a UTC acquisition time');
  return { type:'aesa-witness-return-v1', target:address(target), source:text(source, 1024), retrievedAt,
    blockCid:rawCid(raw), contribution, interpretation };
}
export function add(book: Book, record: Entry, raw?: string): Book {
  const entry = packet(record);
  if (book.entries.some(e => e.id === entry.id)) return book;
  const blocks = record.type === 'aesa-witness-return-v1' && raw !== undefined ? { ...book.blocks, [record.blockCid]:raw } : book.blocks;
  return { ...book, entries:[...book.entries, entry], blocks };
}
export type Match = { id: string; record: Return; extract: string; verdict?: Decision['verdict']; reviewedAtAssessment?: string };
export type Row = { id: string; record: Request; matches: Match[]; active: boolean; assessmentCid: string };
function key(target: Address, source: string | null) { return cid({ target, source }); }
function assessment(matches: Match[]) { return cid(matches.map(m => m.id).sort()); }
export function review(row: Row, returnCid: string, verdict: Decision['verdict']): Decision {
  if (!row.active || !row.matches.some(m => m.id === returnCid) || !['accept','reject'].includes(verdict)) throw Error('Stale or unmatched review');
  return { type:'aesa-witness-review-v1', requestCid:row.id, returnCid, assessmentCid:row.assessmentCid, verdict };
}

/** Rebuild from raw blocks and arrival order, never from imported verdict summaries.
 * An external return cannot approve itself. A saved decision is history, not authority to publish. */
export function replayBook(book: Book, rootCid: string, extract: Extract) {
  if (book?.type !== 'aesa-witness-book-v1' || Object.keys(book).length !== 3 || !Array.isArray(book.entries) || book.entries.length > 128 ||
      !book.blocks || typeof book.blocks !== 'object' || Array.isArray(book.blocks) || encoder.encode(canonicalJson(book)).length > MAX_BOOK) throw Error('Invalid or oversized witness book');
  const rows = new Map<string, Row>(), returns = new Map<string, Match>(), seen = new Set<string>(), used = new Set<string>();
  let ledger = createObserverLedger(rootCid);
  const times = new Map<string, number>();
  function match(row: Row, m: Match) {
    if (cid(row.record.target) !== cid(m.record.target) || (row.record.source !== null && row.record.source !== m.record.source)) return;
    row.matches.push({ ...m });
    row.assessmentCid = assessment(row.matches);
  }
  function verify(entry: Packet, rebuilt: Entry) {
    if (entry.id !== cid(rebuilt) || canonicalJson(entry) !== canonicalJson(packet(rebuilt)) || seen.has(entry.id)) throw Error('Noncanonical or duplicate witness record');
    seen.add(entry.id);
  }
  for (const [index, entry] of book.entries.entries()) {
    const { id, record:r } = entry;
    const at = `arrival:${index + 1}`;
    if (r.type === 'aesa-witness-request-v1') {
      verify(entry, request(r.target, r.rootCid, r.questionCid, r.source, r.supersedes));
      if (r.rootCid !== rootCid) throw Error('Wrong witness collection');
      if (r.supersedes) {
        const prior = rows.get(r.supersedes);
        if (!prior?.active || prior.record.questionCid !== r.questionCid) throw Error('Invalid request revision');
        prior.active = false;
        // Retain its history but stop subscribing the old head to future deliveries.
        ledger = recordConclusion(ledger, { conclusionId:prior.id, corpusId:rootCid, recipeId:prior.record.recipe,
          createdAt:at, status:'superseded', summary:`Replaced by ${id}`, premises:[] }).ledger;
      }
      const row: Row = { id, record:r, matches:[], active:true, assessmentCid:assessment([]) };
      rows.set(id, row);
      for (const m of returns.values()) match(row, m);
      ledger = registerFixedPremise(ledger, { conclusionId:id, subjectKey:key(r.target, r.source), corpusId:rootCid, recipeId:r.recipe, createdAt:at }).ledger;
    } else if (r.type === 'aesa-witness-return-v1') {
      const raw = book.blocks[r.blockCid]!;
      verify(entry, returned(r.target, r.source, r.retrievedAt, raw, r.contribution, r.interpretation));
      used.add(r.blockCid);
      const isEvidence = r.contribution === 'observation';
      const output = isEvidence && recipeFor(r.target) === 'clml-running-text-v1' ? extract(r.target, r.source, raw) : raw;
      if (!output.trim()) throw Error('Empty witness extraction');
      const m = { id, record:r, extract:output };
      returns.set(id, m);
      for (const row of rows.values()) if (row.active) match(row, m);
      // Preserve counterexamples and suggestions for review without filling a missing observation.
      if (isEvidence) for (const source of [null, r.source]) {
        ledger = observeFixedPremise(ledger, createObservation({ subjectKey:key(r.target, source), kind:'section_version', corpusId:rootCid,
          contentCid:r.blockCid, status:'witnessed', observedAt:r.retrievedAt, summary:r.source }), at);
      }
    } else if (r.type === 'aesa-witness-review-v1') {
      const row = rows.get(r.requestCid);
      if (!row) throw Error('Unknown request');
      verify(entry, review(row, r.returnCid, r.verdict));
      const m = row.matches.find(m => m.id === r.returnCid)!;
      if (m.reviewedAtAssessment === row.assessmentCid) throw Error('Already reviewed for this assessment');
      m.verdict = r.verdict;
      m.reviewedAtAssessment = row.assessmentCid;
    } else throw Error('Unknown witness record');
    times.set(id, index + 1);
  }
  if (Object.keys(book.blocks).length !== used.size) throw Error('Unreferenced witness blocks');
  return { ledger, rows, returns, times };
}
