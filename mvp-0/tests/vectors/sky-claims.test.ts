import { readFile } from 'node:fs/promises';
import { describe, expect, it, vi } from 'vitest';
import { SkyArchives } from '../../view/sky-archive.ts';
import { appendInquiry, exportInquiryCar, ingestSkyBatch, readInquiryUpdate } from '../../view/sky-ingest.ts';
import { createInquiryNote, parseAddress, resolveEvidence, type InquiryNote } from '../../view/sky-inquiry-record.ts';
import { replayApproval } from '../../view/sky-job.ts';
import { claimArchive, definitions, locate, policy, reviewClaims, type Edition } from '../../scripts/sky-claims.ts';
import { fixtureFiles, localProbe, surveyLines } from '../../scripts/sky-probes.ts';
import { measurementKey, reviewJobs } from '../../scripts/sky-review.ts';

const read = (path: string) => readFile(new URL(path, import.meta.url), 'utf8');
const verdict = () => 'Fixture verdict, scoped to these two extracts.';
async function scene() {
  const docs = [{ name: 'README.md', text: await read('../../README.md') },
    { name: 'CHRONOSCOPE.md', text: await read('../../../CHRONOSCOPE.md') }];
  const [readme, guide] = docs as [Edition, Edition];
  const wording = { ...guide, text: guide.text.replace('92 KB offline fixture', 'offline fixture (logical bytes)') };
  const shift = { ...readme, text: 'An unrelated paragraph. 🦉\r\n' + readme.text };
  const files = [...docs, wording, shift, { name: 'review.txt', text: policy }]
    .map(({ name, text }) => ({ name, bytes: Buffer.from(text) }));
  const blocks = new Map<string, Uint8Array>();
  const ingest = async (input: { name: string; bytes: Uint8Array }[]) => {
    const batch = await ingestSkyBatch({ urls: [], files: input, extractLinks: false }, {
      putBlock: (id, bytes) => { blocks.set(id, bytes); }, async fetchUrl() { throw Error('Offline'); } });
    expect(batch.failures).toEqual([]);
    return batch;
  };
  const batch = await ingest(files);
  const store = new SkyArchives();
  store.remember(batch);
  const base = store.export(batch.rootCid!, id => blocks.get(id)!);
  const encode = (b: typeof batch) => exportInquiryCar(b, base);
  const reopen = (bytes: Uint8Array) => ingest([{ name: 'review.car', bytes }]);
  const probes = new Map(await Promise.all(surveyLines.map(async ([id]) => {
    const probe = await localProbe(id);
    return [id, { ...probe, run: vi.fn(probe.run) }] as const;
  })));
  return { docs, readme, guide, wording, shift, batch, probes, encode, reopen };
}

describe('Selective release review', () => {
  it('keeps a cold reseal byte-identical and carries history into an unforeseen revision', async () => {
    const { docs, readme, wording, shift, probes, reopen } = await scene();
    const { batch, base } = await claimArchive(docs);
    const initial = await reviewClaims(batch, docs, probes, verdict);
    const saved = await exportInquiryCar(initial.batch, base);
    const cold = await reopen(saved);
    const repeat = await claimArchive([...docs].reverse(), cold);
    expect(repeat.batch.rootCid).toBe(batch.rootCid);
    expect(await exportInquiryCar(repeat.batch, repeat.base)).toEqual(saved);
    const edited = await claimArchive([readme, wording], cold);
    const both = await claimArchive([shift, wording], edited.batch);
    const reversed = await claimArchive([shift, wording], (await claimArchive([shift, docs[1]!], cold)).batch);
    expect(both.batch.rootCid).toBe(reversed.batch.rootCid);
    expect(both.batch.rootCid).not.toBe(batch.rootCid);
    expect(await readInquiryUpdate(saved, both.batch.rootCid!)).toBeNull();
    const result = await reviewClaims(both.batch, [shift, wording], probes, verdict);
    expect(result.work.reviews).toEqual(['guide.fixture']);
    expect(result.work.probes).toEqual([]);
    for (const id of cold.inquiryCids!) expect(result.batch.inquiryCids).toContain(id);
    const latest = await reopen(await exportInquiryCar(result.batch, both.base));
    expect((await reviewClaims(latest, [shift, wording], probes, verdict)).work.reviews).toEqual([]);
  });

  it('shares the real fixture report and wakes only the affected claims across reopened branches', async () => {
    const { batch, docs, readme, guide, wording, shift, probes, encode, reopen } = await scene();
    const review = vi.fn(verdict);
    const initial = await reviewClaims(batch, docs, probes, review);
    const saved = await encode(initial.batch);
    const cold = await reopen(saved);
    expect(review).toHaveBeenCalledTimes(5);
    for (const probe of probes.values()) expect(probe.run).toHaveBeenCalledTimes(1);
    for (const receipt of initial.receipts) replayApproval(cold, receipt);
    const slots = initial.receipts.map(r => r.job.slots[1]!.sourceCid);
    expect(new Set(slots).size).toBe(4);
    expect(slots[1]).toBe(slots[4]);
    expect(initial.work.reports['guide.fixture']).toMatch(/44736 bytes total/);
    expect(initial.work.reports['readme.core']).toMatch(/13 regular/);
    expect(initial.work.reports['readme.wasm']).toMatch(/0 declared imports/);
    expect(initial.work.reports['readme.distinction']).toMatch(/256 reported states, 9 matching/);
    const unchanged = await reviewClaims(cold, docs, probes, review);
    expect(await encode(unchanged.batch)).toEqual(saved);
    expect(reviewJobs(cold)).toEqual([]);
    const edited = await reviewClaims(cold, [readme, wording], probes, review);
    expect(edited.work.reviews).toEqual(['guide.fixture']);
    expect(edited.receipts[0]!.job.slots[1]!.sourceCid).toBe(slots[1]);
    const moved = await reviewClaims(cold, [shift, guide], probes, review);
    expect(moved.work.reviews).toEqual([]);
    for (const probe of probes.values()) expect(probe.run).toHaveBeenCalledTimes(1);
    const movedBatch = await reopen(await encode(moved.batch));
    const nodes = new Map(movedBatch.nodes.map(n => [n.cid, n]));
    const links = movedBatch.nodes.filter(n => (n.record as InquiryNote).authorLabel === 'Re-anchored claim');
    expect(links).toHaveLength(4);
    for (const n of links) {
      const [now, prior, check] = resolveEvidence({ nodes }, n.record as InquiryNote);
      const old = initial.receipts.find(r => r.replyCid === prior!.target.cid)!;
      expect(old.job.slots[1]!.sourceCid).toBe(check!.target.cid);
      expect(now!.target.cid).not.toBe(old.job.slots[0]!.sourceCid);
      expect(now!.target.passage!.startUtf16).toBe(old.job.slots[0]!.startUtf16 + shift.text.length - readme.text.length);
      expect(now!.text).toBe(old.draft.citations[0]!.quote);
    }
    const files = await fixtureFiles();
    const catalog = [...files.keys()].find(n => n.endsWith('atlas-catalog.json'))!;
    const replacement = Buffer.from(files.get(catalog)!);
    replacement[0] = replacement[0]! ^ 1; // same length and report; different bytes
    files.set(catalog, replacement);
    expect((await localProbe('distinction', files)).key).toBe(probes.get('distinction')!.key);
    const probe = await localProbe('fixture', files);
    const run = vi.fn(probe.run);
    const updated = new Map(probes).set('fixture', { ...probe, run });
    const changed = await reviewClaims(cold, docs, updated, review);
    expect(run).toHaveBeenCalledTimes(1);
    expect(changed.work.reports).toEqual(initial.work.reports);
    expect(changed.work.reviews).toEqual(['readme.fixture', 'guide.fixture']);
    expect(review).toHaveBeenCalledTimes(8);
    const merge = async (left: typeof batch, right: typeof batch) => {
      const apply = await readInquiryUpdate(await encode(right), left.rootCid!);
      return apply!(left);
    };
    const both = await merge(movedBatch, edited.batch);
    expect(await encode(await merge(edited.batch, movedBatch))).toEqual(await encode(both));
    expect(await merge(both, movedBatch)).toBe(both);
    const final = await reopen(await encode(await merge(both, changed.batch)));
    for (const receipt of [...initial.receipts, ...edited.receipts, ...changed.receipts]) replayApproval(final, receipt);
    expect((await reviewClaims(final, [shift, wording], probes, review)).work.reviews).toEqual([]);
    expect(reviewJobs(final)).toEqual([]);
  }, 20000);

  it('distinguishes shared inputs, changed implementations and live snapshots from synthetic copies', async () => {
    const files = await fixtureFiles();
    const a = await localProbe('fixture', files), b = await localProbe('distinction', files);
    const slice = [...files.keys()].find(name => name.includes('/slices/'))!;
    files.set(slice, Buffer.concat([files.get(slice)!, Buffer.of(0)]));
    const updated = await localProbe('distinction', files);
    expect(updated.key).not.toBe(b.key);
    expect((await localProbe('fixture', files)).key).not.toBe(a.key);
    await expect(a.run()).rejects.toThrow(/snapshot changed/);
    await expect(updated.run()).rejects.toThrow(/different fixture/);
    expect(measurementKey('fixture', 'revised', a.inputDigest)).not.toBe(a.key);
    expect(measurementKey('other', a.probeDigest, a.inputDigest)).not.toBe(a.key);
  });

  it('rejects missing or repeated anchors before probing, and never guesses between competing results', async () => {
    const { batch, docs, probes } = await scene();
    const def = definitions[1]!;
    const line = locate(def, docs[0]!.text).literal;
    expect(() => locate(def, `${line}\n${line}`)).toThrow(/found 2/);
    expect(() => locate(def, 'missing')).toThrow(/found 0/);
    await expect(reviewClaims(batch, docs, probes, verdict, [def, def])).rejects.toThrow(/Duplicate/);
    await expect(reviewClaims(batch, [...docs, docs[0]!], probes, verdict)).rejects.toThrow(/Ambiguous/);
    await expect(reviewClaims({ ...batch, landings: {} }, docs, probes, verdict, [def])).rejects.toThrow(/mint/);
    await expect(claimArchive(docs, { ...batch, landings: {} })).rejects.toThrow(/mint/);
    for (const probe of probes.values()) expect(probe.run).not.toHaveBeenCalled();
    const first = await reviewClaims(batch, docs, probes, verdict, [def]);
    const [receipt] = first.receipts;
    const report = first.batch.nodes.find(n => n.cid === receipt!.job.slots[1]!.sourceCid)!.record as InquiryNote;
    const fork = appendInquiry(first.batch, createInquiryNote({ ...report, body: 'Different result.' }));
    await expect(reviewClaims(fork, docs, probes, verdict, [def])).rejects.toThrow(/Competing reports/);
    const reply = first.batch.nodes.find(n => n.cid === receipt!.replyCid)!.record as InquiryNote;
    const rival = appendInquiry(first.batch, createInquiryNote({ ...reply, body: reply.body.replace(verdict(), 'Different verdict.') }));
    await expect(reviewClaims(rival, docs, probes, verdict, [def])).rejects.toThrow(/Competing verdicts/);
    const incomplete = appendInquiry(first.batch, createInquiryNote({ ...reply, evidence: reply.evidence!.slice(0, 1) }));
    await expect(reviewClaims(incomplete, docs, probes, verdict, [def])).rejects.toThrow(/Incomplete verdict/);
    const wrong = new Map(probes).set('fixture', probes.get('wasm')!);
    await expect(reviewClaims(batch, docs, wrong, verdict, [def])).rejects.toThrow(/Wrong probe/);
    const invalid = appendInquiry(first.batch, createInquiryNote({ ...reply, body: 'Partial text without the cited extracts.' }));
    await expect(reviewClaims(invalid, docs, probes, verdict, [def])).rejects.toThrow(/Incomplete verdict/);
    const address = parseAddress(first.work.anchors[def.id]!);
    expect(address.passage).toEqual(reply.passage);
  });
});
