import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { readStanding, standingCase, standingDocuments, supplyStanding } from '../../scripts/sky-standing.ts';
import { appendInquiry, ingestSkyBatch } from '../../view/sky-ingest.ts';
import { createInquiryNote, parseAddress } from '../../view/sky-inquiry-record.ts';

const script = 'scripts/sky-meeting.mjs';
const car = (...flags: string[]) => execFileSync(process.execPath, [script, '--standing', '--car', ...flags], { timeout: 20000 });
const inspect = (input: Buffer) => JSON.parse(execFileSync(process.execPath, [script, 'inspect-standing'],
  { input, encoding: 'utf8', timeout: 10000 }));

async function setup() {
  const files = standingDocuments.map((text, i) => ({ name: `${i}.txt`, bytes: Buffer.from(text) }));
  const base = await ingestSkyBatch({ urls: [], files, extractLinks: false }, {
    putBlock() {}, async fetchUrl() { throw Error('Offline only'); },
  });
  const scene = standingCase(base);
  const branch = (address: string, prior?: string) => {
    const receipt = scene.receipt(address, prior);
    return { receipt, close: scene.close(receipt.cid) };
  };
  const first = branch(scene.offers[0]), second = branch(scene.offers[1]);
  const s = { ...scene, first, second, reverse: branch(scene.offers[0], second.receipt.cid) };
  const committed = [s.issued, s.accepted, s.checkpoint].reduce(appendInquiry, base);
  return { s, committed };
}

describe('Standing questions on one released record', () => {
  it('commits before either history, then prompts different readers on identical observations', async () => {
    const { s, committed } = await setup();
    expect(s.checkpoint.record.consultedCids).toEqual(expect.arrayContaining([s.issued.cid, s.accepted.cid]));
    expect(s.first.receipt.record.inReplyToCid).toBeUndefined();
    expect(s.first.receipt.record.consultedCids).toEqual([s.register, s.checkpoint.cid].sort());
    expect(() => readStanding({ ...committed, inquiryCids: [s.checkpoint.cid] }, 'issued')).toThrow(/commitments/);
    const open = [s.issue, s.first.receipt].reduce(appendInquiry, committed);
    const partial = readStanding(open, 'accepted');
    expect(partial).toMatchObject({ status: 'incomplete', summary: 'Need acceptance-close', address: null });
    const closed = appendInquiry(open, s.first.close);
    const a = readStanding(closed, 'issued'), b = readStanding(closed, 'accepted');
    expect(a.trace.map(t => t.observation)).toEqual(b.trace.map(t => t.observation));
    expect(a.trace.map(t => t.prompted)).toEqual([['issued'], [], []]);
    expect(b.trace.map(t => t.prompted)).toEqual([[], ['accepted'], ['accepted']]);
    expect(a.head).toBe(readStanding(appendInquiry(committed, s.issue), 'issued').head);
    expect(b.trace[0]!.head).toBe(b.initial);
    expect(b.trace[1]!.head).toBe(partial.head);
    expect(b.head).not.toBe(partial.head);
    expect(a.summary).toBe('60 EUR');
    expect(b.summary).toBe(a.summary);
    expect([a, b].map(r => parseAddress(String(r.address)).passage?.startUtf16)).toEqual([15, 0]);
    expect(appendInquiry(closed, s.first.close)).toBe(closed);
    expect(readStanding({ ...closed, nodes: [...closed.nodes].reverse(), inquiryCids: [...closed.inquiryCids!].reverse() }, 'accepted')).toEqual(b);
  });

  it('follows a longer receipt chain without the issue closure or any producer scenario flag', async () => {
    const { s, committed } = await setup();
    let batch = committed;
    let prior: string | undefined;
    for (const index of [0, 1, 1, 0, 1] as const) {
      const receipt = s.receipt(s.offers[index], prior);
      batch = appendInquiry(batch, receipt);
      prior = receipt.cid;
      expect(readStanding(batch, 'accepted').status).toBe('incomplete');
    }
    const closed = appendInquiry(batch, s.close(prior!));
    expect(readStanding(closed, 'issued').status).toBe('incomplete');
    expect(readStanding(closed, 'accepted')).toMatchObject({ status: 'verified', address: s.offers[1] });
    const gap = { ...closed, inquiryCids: closed.inquiryCids!.filter(id => id !== s.first.receipt.cid) };
    expect(readStanding(gap, 'accepted').status).not.toBe('verified');
  });

  it('ignores an unmatched closure and isolates inconsistent evidence from the issue reader', async () => {
    const { s, committed } = await setup();
    const open = [s.issue, s.second.receipt].reduce(appendInquiry, committed);
    const wrongCut = createInquiryNote({ ...s.second.close.record, body: s.second.close.record.body.replace('2027', '2026') });
    expect(readStanding(appendInquiry(open, wrongCut), 'accepted')).toEqual(readStanding(open, 'accepted'));
    for (const notes of [[s.first.receipt, s.second.close], [s.reverse.receipt, s.second.close],
      [s.reverse.receipt, s.second.close, s.reverse.close]]) {
      const conflicted = notes.reduce(appendInquiry, open);
      expect(readStanding(conflicted, 'accepted')).toMatchObject({ status: 'contradicted', address: null });
      expect(readStanding(conflicted, 'issued').head).toBe(readStanding(open, 'issued').head);
    }
  });

  it('reopens the same prefix in separate processes; closure and a later receipt lead to different citations', () => {
    const prefix = car('--accept-second', '--through=receipt');
    expect(prefix.equals(car('--accept-reverse', '--through=receipt'))).toBe(true);
    const open = inspect(prefix);
    expect(open.accepted).toMatchObject({ landed: null, status: 'incomplete', summary: 'Need acceptance-close' });
    expect(prefix.toString()).not.toContain(open.accepted.draft.record.body);
    const one = inspect(car('--release-readings', '--accept-second'));
    const two = inspect(car('--release-readings', '--accept-reverse'));
    expect(one.issued).toEqual(expect.objectContaining({ head: two.issued.head, landed: two.issued.landed }));
    expect(one.accepted.address).toBe(one.issued.address);
    expect(two.accepted.address).not.toBe(two.issued.address);
    expect(two.accepted.trace.slice(0, 2)).toEqual(open.accepted.trace);
    expect(two.accepted.trace[2]).toMatchObject({ status: 'incomplete', summary: 'Need acceptance-close' });
    for (const result of [one, two]) for (const reader of [result.issued, result.accepted]) {
      expect(reader).toMatchObject({ draft: null, landed: expect.any(String), status: 'verified', summary: '60 EUR' });
    }
  }, 40000);
});

describe('Circulation without a list of turns', () => {
  it('requires an exact landed need, ignores stale requests and never invents a missing holding', async () => {
    const { s, committed } = await setup();
    const holdings = [s.first.close, s.first.receipt, s.issue, s.first.receipt];
    const need = readStanding(committed, 'accepted').draft!;
    expect(supplyStanding(committed, holdings)).toEqual([]);
    const lookalike = createInquiryNote({ ...need.record, inReplyToCid: s.issued.cid });
    expect(supplyStanding(appendInquiry(committed, lookalike), holdings)).toEqual([]);
    const requested = appendInquiry(committed, need);
    expect(supplyStanding(requested, holdings)).toEqual([{ trigger: need.cid, note: s.first.receipt }]);
    const received = appendInquiry(requested, s.first.receipt);
    // The old request already said “acceptance-close”, but didn't cite this receipt.
    expect(supplyStanding(received, holdings)).toEqual([]);
    const narrowed = readStanding(received, 'accepted').draft!;
    const waiting = appendInquiry(received, narrowed);
    expect(supplyStanding(waiting, [s.second.close, s.issue])).toEqual([]);
    expect(supplyStanding(waiting, holdings)).toEqual([{ trigger: narrowed.cid, note: s.first.close }]);
    expect(supplyStanding(appendInquiry(waiting, s.first.close), holdings)).toEqual([]);
  });

  it('stops on silence, not on success, and a late holding restarts only the open question', async () => {
    const run = (...flags: string[]) => execFileSync(process.execPath, [script, '--circulate', ...flags], { timeout: 30000 });
    const held = JSON.parse(run().toString());
    expect(held).toMatchObject({ stop: 'held', rounds: [], fresh: { accepted: { landed: null } } });
    const release = ['--release-readings'];
    const open = JSON.parse(run(...release, '--withhold-close').toString());
    const full = JSON.parse(run(...release).toString());
    expect(open.stop).toBe('quiet');
    expect(full.stop).toBe('quiet');
    expect(open.rounds).toHaveLength(3);
    expect(full.rounds).toHaveLength(5);
    expect(full.rounds.slice(0, 3)).toEqual(open.rounds);
    const published = full.rounds.flat().map((r: { cid: string }) => r.cid);
    expect(new Set(published).size).toBe(published.length);
    expect(open.fresh.accepted).toMatchObject({ status: 'incomplete', missing: ['acceptance-close'], draft: null });
    expect(full.rounds[3]).toMatchObject([{ actor: 'register', trigger: open.fresh.accepted.landed }]);
    expect(full.fresh.accepted).toMatchObject({ status: 'verified', summary: '$60', draft: null });
    expect(full.fresh.issued.landed).toBe(open.fresh.issued.landed);
    expect(full.fresh.issued.address).not.toBe(full.fresh.accepted.address);

    const bytes = run(...release, '--withhold-close', '--car');
    expect(inspect(bytes)).toEqual(open.fresh);
    const batch = await ingestSkyBatch({ urls: [], files: [{ name: 'quiet.car', bytes }] }, {
      putBlock() {}, async fetchUrl() { throw Error('Offline only'); },
    });
    const scene = standingCase(batch);
    const receipt = scene.receipt(scene.offers[0]);
    const close = scene.close(receipt.cid);
    expect(bytes.includes(close.cid)).toBe(false);
    expect(bytes.includes(close.record.body)).toBe(false);
    expect(supplyStanding(batch, [scene.issue, receipt])).toEqual([]);
    const [late] = supplyStanding(batch, [close]);
    expect(late!.trigger).toBe(open.fresh.accepted.landed);
    const resumed = appendInquiry(batch, late!.note);
    expect(readStanding(resumed, 'issued').draft).toBeNull();
    const answer = readStanding(resumed, 'accepted').draft!;
    expect(answer.cid).toBe(full.fresh.accepted.landed);
    const settled = appendInquiry(resumed, answer);
    expect(readStanding(settled, 'accepted')).toEqual(full.fresh.accepted);
    expect(supplyStanding(settled, [scene.issue, receipt, close])).toEqual([]);
  }, 60000);
});
