import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { computeDagJsonCid as cid, getConclusionHistory } from '../../chronoscope/observer.ts';
import { add, emptyBook, packet, rawCid, replayBook, request, returned, type Address, type Book } from '../../chronoscope/witness.ts';
import { decide, inspectBook, readBook, receiveBook, requestHistory, saveBook, singleReturn, waitingForEvidence, witnessReply } from '../../view/sky-witness.ts';
import { appendInquiry, ingestSkyBatch } from '../../view/sky-ingest.ts';
import { createInquiryNote } from '../../view/sky-inquiry-record.ts';

const root = cid('collection'), q = cid('question');
const a: Address = { subject:'repo:observer', version:'v1', evidenceClass:'test_observation' };
const b = { ...a, subject:'repo:other' };
const at = '2026-12-25T01:00:00Z';
const noXml = (): never => { throw Error('Missing verified XML'); };
const ask = (book: Book, target: Address, question = q) => add(book, request(target, root, question));
const offer = (book: Book, target: Address, raw = 'pass', source = 'runner') => add(book, returned(target, source, at, raw), raw);
const replay = (book: Book) => replayBook(book, root, noXml);
const idA = packet(request(a, root, q)).id;
function* permutations(order: string): Generator<string> {
  if (!order) yield '';
  for (const c of order) for (const rest of permutations(order.replace(c,''))) yield c + rest;
}
async function session() {
  const base = await ingestSkyBatch({ urls:[], files:[{ name:'input.txt', bytes:new TextEncoder().encode('source') }] },
    { putBlock() {}, async fetchUrl(): Promise<never> { throw Error('offline'); } });
  const question = createInquiryNote({ kind:'question', subjectCids:[base.nodes[0]!.cid], authorLabel:'Private reviewer', body:'What changed?', consultedCids:[] });
  const batch = appendInquiry(base, question);
  const req = request(a, batch.rootCid!, question.cid);
  const book = offer(add(emptyBook(), req), a);
  const row = inspectBook(batch, book, noXml).rows.get(cid(req))!;
  return { batch, book, row, match:row.matches[0]! };
}

describe('12E.5 outstanding premises and independent evidence', () => {
  it('requires a real collection and question occurrence even for a valid witness book', async () => {
    const { batch, book, row, match } = await session();
    for (const id of [batch.rootCid!, row.record.questionCid]) {
      const landings = { ...batch.landings }; delete landings[id];
      expect(() => inspectBook({ ...batch, landings }, book, noXml)).toThrow(/mint/);
      expect(() => witnessReply({ ...batch, landings }, row, match)).toThrow(/mint/);
    }
  });
  it('converges for all 24 schedules, including redelivery and evidence before subscription', () => {
    let count = 0;
    for (const order of permutations('ABab')) {
      let book = emptyBook();
      for (const op of order) {
        const target = op.toUpperCase() === 'A' ? a : b;
        book = op === op.toLowerCase() ? offer(book, target) : ask(book, target);
      }
      expect(offer(offer(book, a), b)).toBe(book);
      const { ledger, rows } = replay(book);
      expect(rows.size).toBe(2);
      for (const row of rows.values()) {
        const history = getConclusionHistory(ledger, row.id);
        expect(row.matches.map(m => m.record.target)).toEqual([row.record.target]);
        expect(history.at(-1)?.status).toBe('needs_reevaluation');
        expect(history.at(-1)?.premises[0]?.contentCid).toBe(rawCid('pass'));
        expect(history.length).toBe(order.indexOf(row.id === idA ? 'A' : 'B') < order.indexOf(row.id === idA ? 'a' : 'b') ? 2 : 1);
      }
      count++;
    }
    expect(count).toBe(24);
  });
  it('targets all and only matching subscribers, respecting source, class, version and prior revisions', () => {
    const q2 = cid('other'), watched = request(a, root, q2, 'trusted');
    let book = add(ask(emptyBook(), a), watched);
    book = offer(offer(book, { ...a, version:'v2' }), { ...a, evidenceClass:'reconstruction' });
    book = offer(book, a, 'failed', 'other');
    expect(replay(book).rows.get(cid(watched))!.matches).toHaveLength(0);
    book = offer(book, a, 'failed', 'trusted');
    const view = replay(book);
    expect(view.rows.get(idA)!.matches).toHaveLength(2);
    expect(getConclusionHistory(view.ledger, idA)).toHaveLength(2);
    expect(getConclusionHistory(view.ledger, cid(watched))).toHaveLength(2);
    const replacement = request(b, root, q, null, idA);
    book = offer(add(book, replacement), a, 'old late delivery');
    const later = replay(book);
    expect(later.rows.get(idA)?.active).toBe(false);
    expect(getConclusionHistory(later.ledger, idA).at(-1)?.status).toBe('superseded');
    expect(later.rows.get(cid(replacement))?.matches).toHaveLength(0);
    expect(() => replay(add(book, request(a, root, q, null, idA)))).toThrow(/revision/);
  });
  it('keeps incompatible blocks, including a third arrival, without timestamp tie breaking', () => {
    for (const order of permutations('Qxyz')) {
      let book = emptyBook();
      for (const op of order) book = op === 'Q' ? ask(book,a) : offer(book,a,op);
      const { ledger, rows } = replay(book);
      const head = getConclusionHistory(ledger,idA).at(-1)!;
      expect(head.status).toBe('contradicted');
      expect(head.premises[0]?.contentCid).toBeNull();
      expect(head.payload).toEqual({ contentCids:['x','y','z'].map(rawCid).sort() });
      expect(rows.get(idA)?.matches).toHaveLength(3);
      if (order.startsWith('Q')) expect(ledger.events.filter(e => e.promptedConclusionIds.includes(idA)).map(e => e.classification))
        .toEqual(['relevant', 'contradictory', 'contradictory']);
    }
  });
  it('treats counterexamples, limitations and proposed tests as reviewable, not observed facts', () => {
    let book = ask(emptyBook(),a);
    for (const kind of ['counterexample','limitation','regression_test'] as const)
      book = add(book, returned(a,'worker',at,'arbitrary bytes',kind,'opinion'), 'arbitrary bytes');
    const { rows, ledger } = replay(book);
    expect(rows.get(idA)?.matches).toHaveLength(3);
    expect(ledger.observations).toHaveLength(0);
    expect(ledger.conclusions[0]?.status).toBe('incomplete');
    const xml = { ...a, evidenceClass:'published_provision_text' as const };
    expect(() => replay(offer(emptyBook(), xml, 'a plausible phrase'))).toThrow(/XML/);
  });
  it('rejects altered records, unknown fields, orphaned blocks and broken bindings', () => {
    const book = offer(ask(emptyBook(), a), a);
    expect(() => replay({ ...book, blocks:{ [rawCid('pass')]:'wrong' } })).toThrow();
    expect(() => replay({ ...book, blocks:{ ...book.blocks, extra:'secret' } })).toThrow(/Unreferenced/);
    expect(() => replayBook(book, cid('wrong'), noXml)).toThrow(/collection/);
    expect(() => replay({ ...book, entries:book.entries.map(e => ({ ...e, hidden:'other' })) })).toThrow();
    expect(() => readBook(saveBook(book).replace('pass','fail'))).toThrow(/commitment/);
    expect(() => rawCid('\ud800')).toThrow();
    expect(() => rawCid('x'.repeat(1024 * 1024 + 1))).toThrow();
    expect(() => returned(a, 'worker', '2026-02-31T00:00:00Z', 'test')).toThrow();
  });
  it('accepts a standalone CLI return to a revised request without exposing the collection or opening a locator', () => {
    const r = request(a, root, q, 'repo:package', idA);
    const send = (source: string) => spawnSync(process.execPath,
      ['scripts/sky-return.mjs','package.json',source,at,'counterexample','Review this separately'],
      { input:JSON.stringify(packet(r)), encoding:'utf8' });
    const result = send('repo:package');
    expect(result.status).toBe(0);
    const book = readBook(result.stdout);
    expect(result.stdout).not.toContain(q);
    expect(result.stdout).not.toContain(root);
    expect(replay(book).returns.values().next().value?.record).toMatchObject({ target:a, contribution:'counterexample', interpretation:'Review this separately' });
    expect(send('wrong').status).not.toBe(0);
    expect(readBook(JSON.stringify(packet(r))).entries[0]?.id).toBe(cid(r));
  });
  it('merges a dispatch against its predecessor or a private-data-free chain against an empty inbox', async () => {
    const { batch, book, row, match } = await session();
    const peer = offer(book, a, 'pass', 'other');
    const revision = request(a, batch.rootCid!, row.record.questionCid, 'runner', row.id);
    const dispatch = readBook(JSON.stringify(packet(revision)));
    const local = add(peer, revision);
    const reviewed = add(decide(batch, peer, inspectBook(batch, peer, noXml).rows.get(row.id)!, match.id, 'accept', noXml).book, revision);
    const rows = inspectBook(batch, reviewed, noXml).rows;
    const history = readBook(saveBook(requestHistory(rows, cid(revision))));
    expect(history.blocks).toEqual({});
    expect(history.entries.map(e => e.id)).toEqual([row.id, cid(revision)]);
    const fresh = receiveBook(batch, emptyBook(), history, noXml);
    for (const merged of [receiveBook(batch, peer, dispatch, noXml), receiveBook(batch, peer, local, noXml),
      receiveBook(batch, fresh, peer, noXml)]) {
      const active = inspectBook(batch, merged, noXml).rows.get(cid(revision))!;
      expect(active.matches.map(m => m.id)).toEqual([match.id]);
      expect(witnessReply(batch, active, active.matches[0]!).cid).toBe(witnessReply(batch, rows.get(active.id)!, match).cid);
      expect(receiveBook(batch, merged, dispatch, noXml)).toBe(merged);
      expect(receiveBook(batch, merged, history, noXml)).toBe(merged);
    }
    expect(() => receiveBook(batch, emptyBook(), dispatch, noXml)).toThrow(/prior/);
    expect(() => receiveBook(batch, peer, { ...dispatch, blocks:{ extra:'unused' } }, noXml)).toThrow(/envelope/);
    expect(() => receiveBook(batch, peer, reviewed, noXml)).toThrow(/local replay/);
    expect(() => receiveBook(batch, local, add(emptyBook(), request(b, batch.rootCid!, row.record.questionCid, null, row.id)), noXml)).toThrow(/revision/);
    expect(() => receiveBook(batch, peer, add(emptyBook(), request(a, batch.rootCid!, q, null, row.id)), noXml)).toThrow(/revision/);
  });
  it('keeps acquisitions reviewable, rejected work visible, and revisions bound to a changed assessment', async () => {
    const { batch, book, row, match } = await session();
    const rejected = decide(batch, book, row, match.id, 'reject', noXml);
    const read = (b: Book) => inspectBook(batch, b, noXml).rows.get(row.id)!;
    expect(waitingForEvidence(read(rejected.book))).toBe(true);
    const another = add(rejected.book, returned(a, 'runner', '2026-12-25T02:00:00Z', 'pass'), 'pass');
    expect(read(another).matches.map(m => m.verdict)).toEqual(['reject', undefined]);
    expect(inspectBook(batch, another, noXml).ledger.events.length).toBe(inspectBook(batch, book, noXml).ledger.events.length);
    const changed = offer(rejected.book, a, 'different');
    const revised = decide(batch, changed, read(changed), match.id, 'accept', noXml);
    expect(read(revised.book).matches[0]?.verdict).toBe('accept');
    expect(revised.book.entries.filter(e => e.record.type === 'aesa-witness-review-v1')).toHaveLength(2);
    expect(() => decide(batch, revised.book, read(changed), match.id, 'reject', noXml)).toThrow(/already/);
    expect(decide(revised.batch, changed, read(changed), match.id, 'accept', noXml).batch).toBe(revised.batch);
  });
  it('anchors a witness to its question, never the selected passage or composition', async () => {
    const { batch } = await session();
    for (const anchor of [{ subjectCids:[batch.nodes[0]!.cid], passage:{ startUtf16:0, endUtf16:1 } },
      { subjectCids:[], compositionCid:cid('layout') }]) {
      const question = createInquiryNote({ ...anchor, kind:'question', consultedCids:[], authorLabel:'reader', body:'Check?' });
      const sky = appendInquiry(batch, question);
      const book = offer(add(emptyBook(), request(a, sky.rootCid!, question.cid)), a);
      const row = [...inspectBook(sky, book, noXml).rows.values()][0]!;
      const reply = decide(sky, book, row, row.matches[0]!.id, 'accept', noXml).reply!.record;
      expect(reply.subjectCids).toEqual([question.cid]);
      expect(reply.passage).toBeUndefined();
      expect(reply.compositionCid).toBeUndefined();
      expect(reply.body).toContain('hash checked only');
    }
    for (const bad of ['\u0000', '\ud800', '\udfff']) expect(() => returned(a, 'worker', at, 'x', 'observation', bad)).toThrow();
    expect(returned(a, 'worker', at, 'x', 'observation', 'one\ntwo')).toBeDefined();
  });
  it('replays decisions without conferring publication authority on a remote packet', async () => {
    const { batch, book, row, match } = await session();
    const saved = saveBook(singleReturn(book, match));
    expect(saved).not.toContain('Private reviewer');
    expect(saved).not.toContain(row.id);
    const first = receiveBook(batch, emptyBook(), readBook(saved), noXml);
    expect(receiveBook(batch, first, readBook(saved), noXml)).toBe(first);
    const accepted = decide(batch, book, row, match.id, 'accept', noXml);
    expect(accepted.batch.nodes).toHaveLength(batch.nodes.length + 1);
    expect(accepted.reply?.record.consultedCids).toEqual([]);
    expect(accepted.reply?.record.body).toContain(match.record.blockCid);
    const fromDisk = readBook(saveBook(accepted.book));
    expect(() => receiveBook(batch, emptyBook(), fromDisk, noXml)).toThrow(/local replay/);
    const history = receiveBook(batch, emptyBook(), fromDisk, noXml, true);
    expect(inspectBook(batch, history, noXml).rows.get(row.id)?.matches[0]?.verdict).toBe('accept');
    expect(() => decide(batch, history, row, match.id, 'accept', noXml)).toThrow(/already/);
    expect(decide(batch, book, row, match.id, 'reject', noXml).batch).toBe(batch);
    expect(() => decide(batch, offer(book, a, 'new block'), row, match.id, 'accept', noXml)).toThrow(/changed/);
    expect(() => inspectBook({ ...batch, nodes:[] }, history, noXml)).toThrow(/question/);
  });
});
