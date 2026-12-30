import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { directoryLookup, selectedLookup } from '../../view/collection-check.ts';
import { hashSelection, SLICE_BYTES } from '../../view/collection-hash.ts';
import { parseManifest } from '../../view/collection-manifest.ts';
import { manifestCollection } from '../../view/manifest-sky.ts';
import { compareObservations, observeCheck, referenceCid } from '../../view/collection-observation.ts';
import { createCheckNote, createInquiryNote, inquiryNode } from '../../view/sky-inquiry-record.ts';
import { appendInquiry, exportInquiryCar, ingestSkyBatch, inquiryMessage, mergeInquiryMessage, readInquiryUpdate, referenceBatch } from '../../view/sky-ingest.ts';
import { compareSkyRecords } from '../../view/sky-inspect.ts';

const signal = () => new AbortController().signal;
const local = (name: string, data: string, lastModified = 5) => new File([data], name, { lastModified });
const a = local('A', 'abc'), b = local('B', 'defghi');
async function target(name: string) {
  const pieces = ['abcd', 'efgh', 'i'].map(body => createHash('sha1').update(body).digest());
  const ref = new File(['d4:infod5:filesld6:lengthi3e4:pathl1:Aeed6:lengthi6e4:pathl3:dir1:Beee',
    '4:name1:X12:piece lengthi4e6:pieces60:', ...pieces, 'ee'], 'two.torrent');
  const source = manifestCollection(await parseManifest(ref), []);
  return (await source.search(name)[0]!.ref.load()).checkLocal!();
}

async function whole(data: Uint8Array) {
  const hex = createHash('sha256').update(data).digest('hex');
  const source = manifestCollection(await parseManifest(local('SHA256SUMS', `${hex}  item`)), []);
  const t = (await source.search('item')[0]!.ref.load()).checkLocal!();
  const file = new File([Uint8Array.from(data)], 'item');
  return { file, plan: await t.prepare(t.fromFiles([file]), signal()) };
}

describe('observable checks', () => {
  const time = '2026-12-30T22:00:00.000Z';
  it('keeps contrary reads, a reference question and a reply distinct across tabs and offline replay', async () => {
    const t = await target('dir/B'), other = await target('A');
    const { batch, base } = await referenceBatch(t.reference);
    const second = await referenceBatch((await target('dir/B')).reference);
    expect(second.batch.rootCid).toBe(batch.rootCid);
    const subject = referenceCid(t.reference);
    const read = async (files: File[]) => {
      const plan = await t.prepare(t.fromFiles(files), signal());
      return observeCheck(t.reference, await hashSelection(plan.job, vi.fn()), plan.blocked, time);
    };
    const partial = await read([b]);
    expect(partial.outcomes).toBe('?++');
    const first = createCheckNote(partial, 'One');
    const changed = await read([a, local('B', 'defghX')]);
    const next = createCheckNote(changed, 'Two');
    const question = createInquiryNote({ kind: 'question', subjectCids: [subject], consultedCids: [], authorLabel: 'One', body: 'Edition?' });
    const reply = createInquiryNote({ kind: 'reply', subjectCids: [subject], inReplyToCid: first.cid, consultedCids: [],
      authorLabel: 'Two', body: 'Try the last byte.' });
    const one = appendInquiry(appendInquiry(batch, first), question);
    const two = appendInquiry(second.batch, next);
    const merged = appendInquiry(mergeInquiryMessage(one, inquiryMessage(two)), reply);
    expect(merged.edges).toContainEqual({ kind: 'subject', from: first.cid, to: subject });
    expect(merged.edges).toContainEqual({ kind: 'causal', from: reply.cid, to: first.cid });
    expect(merged.unresolved).toEqual([]);
    const nodes = new Map(merged.nodes.map(n => [n.cid, n]));
    expect(compareSkyRecords({ ...merged, nodes }, nodes.get(first.cid)!, nodes.get(next.cid)!)).toMatchObject({
      kind: 'checks', result: { agree: 1, onlyA: 0, onlyB: 1, neither: 0, conflicts: [2] },
    });
    expect(compareObservations(partial, { ...changed, reference: other.reference })).toBeNull();
    const bytes = await exportInquiryCar(merged, base);
    expect(new TextDecoder().decode(bytes)).not.toMatch(/two\.torrent|dir\/B|defgh|lastModified|gaps|peakSlice/);
    const apply = await readInquiryUpdate(bytes, batch.rootCid!);
    expect(apply!(two).inquiryCids).toEqual(merged.inquiryCids);
    expect(apply!(merged)).toBe(merged);
    expect(await readInquiryUpdate(bytes, (await referenceBatch(other.reference)).batch.rootCid!)).toBeNull();
    const replay = await ingestSkyBatch({ urls: [], files: [{ name: 'saved.car', bytes }] }, {
      putBlock: vi.fn(), fetchUrl: async () => { throw Error('No network'); },
    });
    expect(replay.failures).toEqual([]);
    expect(replay.inquiryCids).toEqual(merged.inquiryCids);
    expect(replay.edges).toEqual(merged.edges);
  });

  it('binds the report to its subject, checks the partition and admits only explicit path-free ranges', async () => {
    const t = await target('dir/B');
    const plan = await t.prepare(t.fromFiles([local('B', 'defgh')]), signal());
    expect(plan.gaps).toEqual([[0, 0, 3], [1, 5, 1]]);
    const result = await hashSelection(plan.job, vi.fn());
    const observation = observeCheck(t.reference, result, plan.blocked, time);
    expect(observation).not.toHaveProperty('gaps');
    expect(() => observeCheck(t.reference, result, [0, 1], time)).toThrow();
    expect(() => observeCheck(t.reference, result, [0], time)).toThrow();
    const note = createCheckNote({ ...observation, gaps: plan.gaps }, 'One');
    expect(inquiryNode(note.cid, note.record).record).toEqual(note.record);
    expect(() => createInquiryNote({ ...note.record, body: 'Everything matched.' })).toThrow();
    expect(() => createInquiryNote({ ...note.record, subjectCids: [note.cid] })).toThrow();
    expect(() => createInquiryNote({ ...note.record, kind: 'reply', inReplyToCid: note.cid })).toThrow();
    for (const edit of [{ outcomes: '???' }, { outcomes: '++x' }, { outcomes: '++' }, { checkedAt: 'now' },
      { bytesRead: -1 }, { gaps: [[0, 0, 0]] }, { filename: 'private' }]) {
      expect(() => createCheckNote({ ...observation, ...edit } as typeof observation, 'One')).toThrow();
    }
  });

  it('distinguishes duplicate checksum rows and versions even for zero-byte matches', async () => {
    const row = createHash('sha256').update('').digest('hex');
    const open = async (text: string, name: string) => manifestCollection(await parseManifest(local(name, text)), []);
    const text = `${row}  alpha\n${row}  beta`;
    const source = await open(text, 'SHA256SUMS');
    const ref = source.referenceAt(1)!.reference!;
    expect(referenceCid((await open(text, 'renamed.sha256')).referenceAt(1)!.reference!)).toBe(referenceCid(ref));
    expect(referenceCid((await open(text + '\n', 'SHA256SUMS')).referenceAt(1)!.reference!)).not.toBe(referenceCid(ref));
    expect(referenceCid(source.referenceAt(0)!.reference!)).not.toBe(referenceCid(ref));
    const t = (await source.referenceAt(1)!.load()).checkLocal!();
    const plan = await t.prepare(t.fromFiles([local('beta', '')]), signal());
    const result = observeCheck(ref, await hashSelection(plan.job, vi.fn()), [], time);
    expect(createCheckNote(result, 'One').record.body).toContain('Whole-file SHA-256 match');
    expect(compareObservations(result, { ...result, outcomes: '-' })?.conflicts).toEqual([1]);
  });
});

describe('approved local checks', () => {
  it('previews without a payload read, checks only the dependency byte and never guesses a bad file', async () => {
    const t = await target('A');
    for (const [body, match] of [['defghi', true], ['defghX', true], ['Xefghi', false]] as const) {
      const neighbor = local('B', body), unrelated = local('extra', 'ignore');
      const read = vi.spyOn(neighbor, 'slice'), other = vi.spyOn(unrelated, 'slice');
      const p = await t.prepare(t.fromFiles([a, neighbor, unrelated]), signal());
      expect(read).not.toHaveBeenCalled();
      expect(p.ranges).toEqual([{ id: 'A', offset: 0, length: 3 }, { id: 'dir/B', offset: 0, length: 1 }]);
      expect(p.job.files.size).toBe(2);
      expect(await hashSelection(p.job, vi.fn())).toEqual({ matched: match ? [0] : [], mismatched: match ? [] : [0], bytesRead: 4, peakSlice: 3 });
      expect(read.mock.calls).toEqual([[0, 1]]);
      expect(other).not.toHaveBeenCalled();
    }
  });

  it('skips incomplete pieces but preserves the original ordinals of checks that can run', async () => {
    const t = await target('dir/B');
    const p = await t.prepare(t.fromFiles([b]), signal());
    expect(p.blocked).toEqual([0]);
    expect(p.ranges).toEqual([{ id: 'dir/B', offset: 1, length: 5 }]);
    expect(await hashSelection(p.job, vi.fn())).toMatchObject({ matched: [1, 2], mismatched: [], bytesRead: 5 });
    const short = await t.prepare(t.fromFiles([local('B', 'defgh')]), signal());
    expect(short.blocked).toEqual([0, 2]);
    expect(short.missing).toEqual([{ id: 'A', offset: 0, length: 3 }, { id: 'dir/B', offset: 5, length: 1 }]);
    const one = await target('A');
    const absent = await one.prepare(one.fromFiles([a]), signal());
    expect(absent.missing).toEqual([{ id: 'dir/B', offset: 0, length: 1 }]);
    expect(absent.ranges).toEqual([]);
    expect(short.issues.get('dir/B')).toMatch(/short/);
    expect((await hashSelection(short.job, vi.fn())).matched).toEqual([1]);
    const oversized = await t.prepare(t.fromFiles([local('B', 'defghi!')]), signal());
    expect(oversized.bytes).toBe(0);
    expect(oversized.issues.get('dir/B')).toMatch(/larger/);
    expect(oversized.missing).toEqual([{ id: 'A', offset: 0, length: 3 }]);
    const partial = await t.prepare(t.fromFiles([local('B.!ut', 'defghi')]), signal());
    expect(partial.job.units).toHaveLength(0);
    expect(partial.issues.get('dir/B')).toMatch(/missing/);
  });

  it('checks the selected directory again before and after reading, then allows a fresh selection', async () => {
    let current = b;
    const leaf = vi.fn(async (name: string) => ({ name, getFile: async () => current }));
    const sub = vi.fn(async (name: string) => ({ name, getFileHandle: leaf, getDirectoryHandle: vi.fn() }));
    const lookup = directoryLookup({ name: 'root', getDirectoryHandle: sub,
      getFileHandle: async name => ({ name, getFile: async () => a }) });
    const t = await target('A');
    const p = await t.prepare(lookup, signal());
    expect(sub.mock.calls).toEqual([['dir']]);
    expect(leaf.mock.calls).toEqual([['B']]);
    await p.assertCurrent();
    expect((await hashSelection(p.job, vi.fn())).matched).toEqual([0]);
    current = local('B', 'xefghi', 6);
    await expect(p.assertCurrent()).rejects.toThrow('Changed');
    const again = await t.prepare(lookup, signal());
    expect((await hashSelection(again.job, vi.fn())).mismatched).toEqual([0]);
    current = local('B', 'x', 6);
    await expect(again.assertCurrent()).rejects.toThrow('Changed');
  });

  it('reports denied or ambiguous paths as unchecked, not mismatched', async () => {
    const t = await target('A');
    const denied = await t.prepare(async id => {
      if (id === 'A') return a;
      throw new DOMException('Denied', 'NotAllowedError');
    }, signal());
    expect(denied.issues.get('dir/B')).toBe('permission denied');
    expect(denied.missing).toEqual([]);
    expect(denied.job.files.size).toBe(0);
    expect((await t.prepare(t.fromFiles([a, b, b]), signal())).issues.get('dir/B')).toMatch(/ambiguous/);
    await expect(selectedLookup([{ id: 'x/B' }, { id: 'y/B' }], [b])('x/B')).rejects.toThrow('Ambiguous');
    const different = directoryLookup({ name: 'root', getDirectoryHandle: vi.fn(),
      getFileHandle: async () => ({ name: 'a', getFile: async () => a }) });
    await expect(different('A')).rejects.toThrow('differs');
  });

  it('checks whole-file SHA-256, including empty inputs, with bounded slices independent of total bytes', async () => {
    for (const n of [0, 1, SLICE_BYTES + 1, SLICE_BYTES * 17 + 15]) {
      const { plan, file } = await whole(new Uint8Array(n).fill(23));
      const slices = vi.spyOn(file, 'slice');
      expect(plan.bytes).toBe(n);
      expect(await hashSelection(plan.job, vi.fn())).toEqual({ bytesRead: n, peakSlice: Math.min(n, SLICE_BYTES), matched: [0], mismatched: [] });
      expect(slices).toHaveBeenCalledTimes(Math.ceil(n / SLICE_BYTES));
    }
  });

  it('discards short or interrupted reads and does not start a second slice after cancellation', async () => {
    const { plan, file } = await whole(new Uint8Array(SLICE_BYTES * 2));
    const slices = vi.spyOn(file, 'slice');
    const cancel = new AbortController();
    await expect(hashSelection(plan.job, () => cancel.abort(), cancel.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(slices).toHaveBeenCalledTimes(1);
    slices.mockReturnValueOnce(new Blob([]));
    await expect(hashSelection(plan.job, vi.fn())).rejects.toThrow('Short read');
    slices.mockImplementationOnce(() => { throw Error('denied'); });
    await expect(hashSelection(plan.job, vi.fn())).rejects.toThrow('Cannot read');
    const t = await target('A');
    await expect(t.prepare(t.fromFiles([a, b]), cancel.signal)).rejects.toMatchObject({ name: 'AbortError' });
  });
});
