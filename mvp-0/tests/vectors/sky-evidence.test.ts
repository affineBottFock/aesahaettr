import { describe, expect, it } from 'vitest';
import { SkyArchives } from '../../view/sky-archive.ts';
import { appendInquiry, exportInquiryCar, ingestSkyBatch, inquiryMessage, mergeInquiryMessage, type SkyBatch } from '../../view/sky-ingest.ts';
import { attachReading, createInquiryNote, discussionCid, parseAddress, portableAddress, resolveEvidence, textReference,
  type InquiryNote } from '../../view/sky-inquiry-record.ts';
import { approveDraft, prepareJob, replayApproval, reviewDraft } from '../../view/sky-job.ts';

const texts = ['private-A: red red', 'private-B: blue', 'private-C: green'];
const refs = texts.map(textReference), ids = refs.map(discussionCid);
const graph = (b: SkyBatch) => ({ nodes: new Map(b.nodes.map(n => [n.cid, n])) });
const io = { putBlock() {}, async fetchUrl(): Promise<never> { throw Error('offline'); } };
async function setup() {
  const blocks = new Map<string, Uint8Array>();
  const files = refs.map((r, i) => ({ name: `${i}.json`, bytes: new TextEncoder().encode(JSON.stringify(r)) }));
  const base = await ingestSkyBatch({ urls: [], files }, { ...io, putBlock(id, b) { blocks.set(id, b); } });
  const archive = new SkyArchives(); archive.remember(base);
  const car = archive.export(base.rootCid!, id => blocks.get(id) ?? null);
  texts.forEach((t, i) => attachReading(graph(base), ids[i]!, t));
  const q = createInquiryNote({ kind: 'question', body: 'Which labels?', subjectCids: [ids[0]!], authorLabel: 'Host', consultedCids: [] });
  const batch = appendInquiry(base, q);
  const selections = [0, 0, 1, 2].map((i, j) => ({ sourceCid: ids[i]!, startUtf16: [11, 15, 10, 11][j]!,
    endUtf16: j === 0 ? 14 : texts[i]!.length }));
  const prepare = (slots = selections) => prepareJob(batch, batch.rootCid!, q.cid, slots, 'fixture');
  const job = prepare();
  const result = { jobId: job.packet.jobId, draft: { status: 'answer' as const, answer: 'Two reds and blue.',
    citations: ['red', 'red', 'blue'].map((quote, i) => ({ slot: i + 1, quote })) } };
  return { base, batch, car, q, job, result, prepare, selections };
}

describe('Public evidence and private slot history', () => {
  it('lets a fresh reader follow two occurrences and another source without a job receipt', async () => {
    const { batch, car, job, result } = await setup();
    const approved = approveDraft(batch, job, result);
    const bytes = await exportInquiryCar(approved.batch, car);
    expect(new TextDecoder().decode(bytes)).not.toMatch(/private-|green|requestCid/);
    const reopened = await ingestSkyBatch({ urls: [], files: [{ name: 'copy.car', bytes }] }, io);
    expect(reopened.failures).toEqual([]);
    const g = graph(reopened), reply = g.nodes.get(approved.receipt.replyCid)!.record as InquiryNote;
    expect(reply.consultedCids).toEqual(ids.slice(0, 2).sort());
    expect(reply.evidence!.map(a => parseAddress(a).reference)).toEqual([refs[0], refs[0], refs[1]]);
    const follow = () => resolveEvidence(g, reply);
    expect(follow().map(t => t.state)).toEqual(['missing-text', 'missing-text', 'missing-text']);
    attachReading(g, ids[0]!, texts[0]!);
    expect(follow().map(t => [t.state, t.target.passage?.startUtf16, t.text])).toEqual([
      ['passage', 11, 'red'], ['passage', 15, 'red'], ['missing-text', 11, undefined],
    ]);
    attachReading(g, ids[1]!, texts[1]!);
    expect(follow()[2]?.text).toBe('blue');
    expect(() => replayApproval(reopened, approved.receipt)).toThrow(); // unused private slot still needed for replay
    attachReading(g, ids[2]!, texts[2]!);
    expect(replayApproval(reopened, approved.receipt)).toEqual(job);
    g.nodes.delete(ids[0]!);
    expect(follow().map(t => t.state)).toEqual(['missing-record', 'missing-record', 'passage']);
  });
  it('never guesses which repeated literal was meant or publishes unused selections', async () => {
    const { batch, prepare, selections, result, job } = await setup();
    const short = prepare(selections.slice(0, 3));
    expect(short.packet.jobId).not.toBe(job.packet.jobId);
    expect(reviewDraft(batch, short, { ...result, jobId: short.packet.jobId })).toEqual(reviewDraft(batch, job, result));
    const both = prepare([{ ...selections[0]!, endUtf16: 18 }]);
    const reply = reviewDraft(batch, both, { jobId: both.packet.jobId, draft: { ...result.draft, citations: [{ slot: 1, quote: 'red' }] } });
    expect(resolveEvidence(graph(batch), reply.record)[0]?.text).toBe('red red');
    const old = approveDraft(batch, job, result, 1);
    expect(old.receipt.replyCid).not.toBe(reviewDraft(batch, job, result).cid);
    expect(replayApproval(old.batch, old.receipt)).toEqual(job);
  });
  it('validates consultation, canonical addresses and bounds on merge and late attachment', async () => {
    const { batch, q, base, car } = await setup();
    const address = portableAddress({ cid: ids[0]! });
    const make = (evidence: string[], consultedCids = [ids[0]!]) => createInquiryNote({ ...q.record, evidence, consultedCids });
    expect(() => make([address], [])).toThrow(/consulted/);
    expect(() => make([address + ':01:2'])).toThrow();
    expect(() => make(Array(129).fill(address))).toThrow();
    expect(resolveEvidence(graph(base), make([address]).record)[0]?.state).toBe('record');
    const bad = make([address + ':11:99']);
    expect(() => mergeInquiryMessage(batch, { rootCid: batch.rootCid!, notes: [bad] })).toThrow();
    const detached = await ingestSkyBatch({ urls: [], files: [{ name: 'base.car', bytes: car }] }, io);
    expect(() => mergeInquiryMessage(detached, { rootCid: detached.rootCid!, notes: [bad] })).toThrow();
    const t = 'a\r\nb𝄞', r = textReference(t), id = discussionCid(r);
    const local = await ingestSkyBatch({ urls: [], files: [{ name: 'r.json', bytes: new TextEncoder().encode(JSON.stringify(r)) }] }, io);
    expect(() => mergeInquiryMessage(local, inquiryMessage(batch))).toThrow(/collection/);
    for (const end of [2, 5]) {
      const note = make([`aesa:1:${id}:0:${end}`], [id]);
      const merged = mergeInquiryMessage(local, { rootCid: local.rootCid!, notes: [note] });
      expect(() => attachReading(graph(merged), id, t)).toThrow();
      expect(resolveEvidence(graph(merged), note.record)[0]?.state).toBe('missing-text');
    }
  });
});
