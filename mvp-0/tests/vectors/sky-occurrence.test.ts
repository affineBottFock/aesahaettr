import { describe, expect, it, vi } from 'vitest';
import { deserializeMint, serializeMint, verifyMintGroove } from '../../core/record/index.ts';
import { PERIOD2_ALPHABET } from '../../core/tuning/index.ts';
import { computeCidV1, encodeDagJsonBlock } from '../../storage/cid.ts';
import { landRecord } from '../../view/composition.ts';
import { appendInquiry, exportInquiryCar, ingestSkyBatch, inquiryMessage, mergeInquiryMessage } from '../../view/sky-ingest.ts';
import { createInquiryNote, portableAddress, resolveEvidence } from '../../view/sky-inquiry-record.ts';
import { prepareJob, replayJob, reviewDraft } from '../../view/sky-job.ts';
import { mintRecordWire, readMintMap, readOccurrence } from '../../view/sky-occurrence.ts';

function scene() {
  const text = 'Estimate: 32,738. Reported: 32,738 bytes.';
  const doc = encodeDagJsonBlock({ type: 'aesa-sky-document-v1', filename: 'report.txt', contentType: 'text/plain', text });
  const startUtf16 = text.lastIndexOf('32,738');
  const passage = { startUtf16, endUtf16: startUtf16 + 6 };
  const question = createInquiryNote({ kind: 'question', authorLabel: 'Alice', body: 'Check the reported size.',
    subjectCids: [doc.cid], consultedCids: [doc.cid], passage, evidence: [portableAddress({ cid: doc.cid, passage })] });
  const source = mintRecordWire(doc.cid);
  const tuned = mintRecordWire(question.cid, [PERIOD2_ALPHABET]);
  const root = computeCidV1(tuned);
  const store = new Map([[question.cid, encodeDagJsonBlock(question.record).bytes], [doc.cid, doc.bytes]]);
  const lookup = vi.fn((id: string) => store.get(id));
  const slot = { sourceCid: doc.cid, ...passage };
  return { doc, question, source, tuned, root, store, lookup, slot };
}

describe('Sky reads start from v4 occurrences', () => {
  it('rebuilds the same graph after losing it, with no implicit reads or extra witnesses', () => {
    const { doc, question, source, tuned, root, lookup, slot, store } = scene();
    const other = mintRecordWire(question.cid);
    expect(Buffer.from(other).toString('hex')).toBe(landRecord(question.cid).wireHex);
    expect(Buffer.from(tuned).toString('hex')).toBe(landRecord(question.cid, 'p2').wireHex);
    expect(readOccurrence(tuned, root).cid).toBe(question.cid);
    const a = readMintMap(root, [other, source, tuned, tuned], lookup);
    expect(a.occurrences.size).toBe(3);
    expect(a.graph.nodes.size).toBe(2);
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(a.graph.edges).toContainEqual({ from: question.cid, to: doc.cid, kind: 'subject' });
    const job = prepareJob(a.reading, question.cid, question.cid, [slot], 'fixture');
    expect(job.receipt.rootOccurrence).toBe(root);
    expect(job.extracts).toEqual([{ slot: 1, text: '32,738' }]);
    a.graph.nodes.clear(); a.graph.edges.length = 0;
    const b = readMintMap(root, [tuned, source, other], lookup);
    expect(b.graph.id).toBe(a.graph.id);
    expect(replayJob(b.reading, job.receipt, job.packet.jobId)).toEqual(job);
    const reply = reviewDraft(b.reading, job, { jobId: job.packet.jobId, draft: { status: 'answer',
      answer: 'Disputed.', citations: [{ slot: 1, quote: '32,738' }] } });
    store.set(reply.cid, encodeDagJsonBlock(reply.record).bytes);
    expect(readMintMap(root, [source, tuned], lookup).graph.nodes.has(reply.cid)).toBe(false);
    const returned = readMintMap(root, [mintRecordWire(reply.cid), source, tuned], lookup);
    expect(returned.graph.nodes.size).toBe(3);
    expect(resolveEvidence(returned.graph, reply.record)[0]).toMatchObject({ text: '32,738',
      target: { cid: doc.cid, passage: { startUtf16: slot.startUtf16 } } });
  });

  it('does not turn a different base, prime or referent into the pinned occurrence', () => {
    const { source, question, tuned, root, lookup, slot } = scene();
    const first = readMintMap(root, [source, tuned], lookup);
    const job = prepareJob(first.reading, question.cid, question.cid, [slot], 'fixture');
    for (const alternative of [mintRecordWire(question.cid), mintRecordWire(question.cid, [PERIOD2_ALPHABET], 5003n)]) {
      expect(readOccurrence(alternative).cid).toBe(question.cid);
      expect(() => readOccurrence(alternative, root)).toThrow(/occurrence/);
      expect(() => readMintMap(root, [alternative, source], lookup)).toThrow(/root/);
      const other = readMintMap(computeCidV1(alternative), [alternative, source], lookup);
      expect(other.graph.id).toBe(first.graph.id);
      expect(() => replayJob(other.reading, job.receipt, job.packet.jobId)).toThrow(/receipt/);
    }
    first.reading.landings[question.cid] = readOccurrence(source);
    expect(() => replayJob(first.reading, job.receipt, job.packet.jobId)).toThrow(/mint/);
    const mint = deserializeMint(tuned);
    const wrong = [1009n, 1013n, 1019n].map(p => ({ ...mint, p })).find(m => !verifyMintGroove(m).consistent)!;
    expect(() => readOccurrence(serializeMint(wrong))).toThrow(/mint/);
    expect(() => readOccurrence(tuned.slice(0, -1))).toThrow();
  });

  it('separates an absent mint from a missing payload and rechecks the bytes on repair', () => {
    const { doc, source, question, tuned, root, lookup, store, slot } = scene();
    const absent = readMintMap(root, [tuned], lookup);
    expect(lookup).not.toHaveBeenCalledWith(doc.cid);
    expect(absent.graph.unresolved.some(e => e.to === doc.cid)).toBe(true);
    store.delete(doc.cid);
    const partial = readMintMap(root, [tuned, source], lookup);
    expect(partial.missing).toEqual([doc.cid]);
    expect(partial.occurrences.has(computeCidV1(source))).toBe(true);
    expect(resolveEvidence(partial.graph, question.record)[0]?.state).toBe('missing-record');
    expect(() => prepareJob(partial.reading, question.cid, question.cid, [slot], 'fixture')).toThrow(/source/);
    store.set(doc.cid, store.get(question.cid)!);
    expect(() => readMintMap(root, [source, tuned], lookup)).toThrow(/CID mismatch/);
    store.set(doc.cid, doc.bytes);
    expect(readMintMap(root, [source, tuned], lookup).missing).toEqual([]);
    store.delete(question.cid);
    expect(readMintMap(root, [source, tuned], lookup).reading.rootCid).toBeNull();
  });

  it('blocks stripped and substituted landings even on a duplicate or a local export', async () => {
    const { doc, question } = scene();
    const base = await ingestSkyBatch({ urls: [], files: [{ name: 'doc.json', bytes: doc.bytes }] },
      { putBlock() {}, async fetchUrl() { throw Error('offline'); } });
    const batch = appendInquiry(base, question);
    const packet = inquiryMessage(batch);
    const changed = { ...batch, nodes: batch.nodes.map(n => n.cid === question.cid
      ? { ...n, record: { ...question.record, body: 'Different question' } } : n) };
    expect(() => inquiryMessage(changed)).toThrow(/mint/);
    for (const landings of [{}, { ...batch.landings, [question.cid]: batch.landings[doc.cid]! }]) {
      const broken = { ...batch, landings };
      expect(() => inquiryMessage(broken)).toThrow(/mint/);
      expect(() => mergeInquiryMessage(broken, packet)).toThrow(/mint/);
      expect(() => appendInquiry(broken, question)).toThrow(/mint/);
      await expect(exportInquiryCar(broken, new Uint8Array())).rejects.toThrow(/mint/);
    }
  });
});
