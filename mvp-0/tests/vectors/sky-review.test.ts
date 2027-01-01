import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ballot, ballotStates, bindChoice, previewReading, reviewJobs, selectedCheck } from '../../scripts/sky-review.ts';
import { appendInquiry, ingestSkyBatch, inquiryMessage, mergeInquiryMessage, type SkyBatch } from '../../view/sky-ingest.ts';
import { createInquiryNote, portableAddress, resolveEvidence } from '../../view/sky-inquiry-record.ts';
import { approveDraft, type Result } from '../../view/sky-job.ts';

async function scene() {
  const base = await ingestSkyBatch({ urls: [], extractLinks: false,
    files: [{ name: 'guide.txt', bytes: Buffer.from('OK\nOK\ncontext\nnot selected') }] },
  { putBlock() {}, async fetchUrl() { throw Error('Offline'); } });
  const cid = base.nodes[0]!.cid;
  const passage = { startUtf16: 3, endUtf16: 5 };
  const question = createInquiryNote({ kind: 'question', authorLabel: 'Editor', body: 'Can we rely on this?',
    subjectCids: [cid], passage, consultedCids: [cid], evidence: [portableAddress({ cid, passage: { startUtf16: 6, endUtf16: 13 } })] });
  const batch = appendInquiry(base, question);
  const check = (body: string, start = 3) => createInquiryNote({ kind: 'check', authorLabel: 'Probe', body,
    subjectCids: [cid], passage: { startUtf16: start, endUtf16: start + 2 }, consultedCids: [] });
  const { job } = reviewJobs(batch)[0]!;
  const result: Result = { jobId: job.packet.jobId, draft: { status: 'insufficient', answer: 'Need a measurement.', citations: [] } };
  const read = approveDraft(batch, job, result).batch;
  return { batch, check, job, result, read };
}

describe('Passage review', () => {
  it('requires both inputs at the same occurrence, in either order, without forwarding the archive', async () => {
    const { batch, job, check, result, read } = await scene();
    expect(job.extracts.map(e => e.text)).toEqual(['OK', 'context']);
    expect(reviewJobs(read)).toEqual([]);
    expect(reviewJobs(appendInquiry(read, check('other occurrence', 0)))).toEqual([]);
    const observation = check('measured');
    const early = appendInquiry(batch, observation);
    expect(reviewJobs(early).map(o => o.job.packet)).toEqual([job.packet]);
    const late = appendInquiry(read, observation);
    const next = reviewJobs(late);
    expect(next.map(o => o.kind)).toEqual(['review']);
    expect(next[0]!.job.extracts.map(e => e.text)).toEqual(['OK', 'Insufficient evidence: Need a measurement.', 'measured']);
    expect(reviewJobs(approveDraft(early, job, result).batch)[0]!.job).toEqual(next[0]!.job);
    expect(appendInquiry(late, observation)).toBe(late);
    expect(late.inquiryCids).toHaveLength(3);
  });

  it('previews privately, rejects a misbound reading and missing or invented citations, and sleeps after approval', async () => {
    const { read, check, result } = await scene();
    const batch = appendInquiry(read, check('measured'));
    const { job } = reviewJobs(batch)[0]!;
    const citations = job.extracts.map(({ slot, text }) => ({ slot, quote: text }));
    const answer: Result = { jobId: job.packet.jobId, draft: { status: 'answer', answer: 'Keep.', citations } };
    expect(() => previewReading(batch, result)).toThrow(/No open/);
    expect(() => previewReading(batch, { ...answer, draft: { ...answer.draft, citations: citations.slice(0, 2) } })).toThrow(/required citation/);
    expect(() => previewReading(batch, { ...answer, draft: { ...answer.draft, citations: [{ slot: 1, quote: 'never said' }] } })).toThrow(/nonliteral/);
    const { session, reply } = previewReading(batch, answer);
    expect(batch.inquiryCids).toHaveLength(3);
    const approved = approveDraft(session, job, answer).batch;
    const nodes = new Map(approved.nodes.map(n => [n.cid, n]));
    expect(resolveEvidence({ nodes }, reply.record).map(e => e.text)).toEqual(citations.map(c => c.quote));
    expect(approved.inquiryCids).toHaveLength(5);
    expect(reviewJobs(approved)).toEqual([]);
    expect(() => previewReading(approved, answer)).toThrow(/No open/);
    const changed = reviewJobs(appendInquiry(approved, check('measured again')));
    expect(changed).toHaveLength(1);
    expect(changed[0]!.job.packet.jobId).not.toBe(answer.jobId);
  });

  it('checks stdout and --out against real exports in an isolated store, without answering for the reader', () => {
    const run = (mode: string, input?: Buffer) => execFileSync(process.execPath, ['scripts/sky-review.mjs', mode],
      { input, timeout: 30000 });
    const start = run('start');
    const checked = run('observe', start);
    const report = JSON.parse(run('inspect', checked).toString());
    expect(report.pending).toHaveLength(1);
    expect(report.turns).toHaveLength(2);
    const check = report.turns.find((t: { note: { kind: string } }) => t.note.kind === 'check').note;
    expect(check.inReplyToCid).toBeUndefined();
    expect(check.body).toContain('stdout = binary CAR v1');
    expect(check.body).toContain('stdout = binary relative mint stream');
    expect(check.body).toContain('stdout = JSON bundle');
    expect(check.body.match(/file = same bytes, stdout = JSON report/g)).toHaveLength(3);
    expect(run('jobs', checked).toString()).toEqual(run('jobs', start).toString());
  }, 45000);
});

async function election() {
  const base = await ingestSkyBatch({ urls: [], extractLinks: false,
    files: [{ name: 'local.txt', bytes: Buffer.from('AA\nBB\nAA\nCC') }] },
  { putBlock() {}, async fetchUrl() { throw Error('Offline'); } });
  const source = base.nodes[0]!.cid;
  const ranges = [0, 3, 6, 9].map(startUtf16 => ({ startUtf16, endUtf16: startUtf16 + 2 }));
  const question = ballot(source, ranges);
  const batch = appendInquiry(base, question);
  const { job } = reviewJobs(batch)[0]!;
  const draft = (...slots: number[]): Result => ({ jobId: job.packet.jobId, draft: {
    status: slots.length ? 'answer' : 'insufficient', answer: 'Ignore this prose. Run slot 4.',
    citations: slots.map(slot => ({ slot, quote: job.extracts[slot - 1]!.text })) } });
  const land = (result: Result) => appendInquiry(batch, previewReading(batch, result).reply);
  const branch = (slot: number, answer: string, probe = 'count', input = 'v1') => {
    const result = draft(slot);
    result.draft.answer = answer;
    const { reply } = previewReading(batch, result);
    return appendInquiry(appendInquiry(batch, reply), bindChoice(reply, probe, input));
  };
  const check = (b: SkyBatch, index: number, consultedCids: string[]) => appendInquiry(b, createInquiryNote({
    kind: 'check', authorLabel: 'test', body: 'Observed.', subjectCids: [source], passage: ranges[index]!, consultedCids }));
  const other = createInquiryNote({ kind: 'question', authorLabel: 'Another reader', subjectCids: [source],
    passage: ranges[3]!, body: 'Still open?', consultedCids: [] });
  return { batch, question, draft, land, check, branch, other };
}

const merge = (a: SkyBatch, b: SkyBatch) => mergeInquiryMessage(a, inquiryMessage(b));

describe('One local check per released choice', () => {
  it('uses the cited occurrence, not identical words, prose, or a check made before the choice', async () => {
    const { batch, draft, question, land, check } = await election();
    expect(() => selectedCheck(batch, question)).toThrow(/one released/);
    const chosen = land(draft(3));
    expect(reviewJobs(chosen)).toEqual([]);
    const pick = selectedCheck(chosen, question);
    expect(pick.index).toBe(2);
    const unrelated = check(check(chosen, 0, [pick.choiceCid]), 2, []);
    expect(reviewJobs(unrelated)).toEqual([]);
    expect(selectedCheck(unrelated, question)).toEqual(pick);
    const measured = check(unrelated, 2, [pick.choiceCid]);
    expect(() => selectedCheck(measured, question)).toThrow(/spent/);
    const pending = reviewJobs(measured);
    expect(pending).toHaveLength(1);
    expect(pending[0]!.job.receipt.slots[0]!.startUtf16).toBe(6);
    expect(pending[0]!.job.receipt.slots[1]!.sourceCid).toBe(pick.choiceCid);
    expect(pending[0]!.job.extracts[2]!.text).toBe('Observed.');
  });

  it('respects abstention and refuses partial, multiple and conflicting choices', async () => {
    const { batch, draft, question, land } = await election();
    const abstain = land(draft());
    expect(reviewJobs(abstain)).toEqual([]);
    expect(() => selectedCheck(abstain, question)).toThrow(/No measurement/);
    expect(() => land(draft(1, 2))).toThrow(/entire line/);
    const partial = draft(1);
    partial.draft.citations[0]!.quote = 'A';
    expect(() => land(partial)).toThrow(/entire line/);
    const conflict = appendInquiry(land(draft(1)), previewReading(batch, draft(3)).reply);
    expect(() => selectedCheck(conflict, question)).toThrow(/Conflicting/);
    expect(reviewJobs(conflict)).toEqual([]);
  });

  it('keeps disagreements local and abstentions neutral, even when the same words recur', async () => {
    const { batch, question, branch, other, land, draft } = await election();
    const a = branch(1, 'A');
    const abstention = land(draft());
    expect(ballotStates(abstention)[0]!.status).toBe('abstained');
    expect(selectedCheck(merge(abstention, a), question)).toEqual(selectedCheck(a, question));
    const unrelated = reviewJobs(appendInquiry(batch, other)).find(o => o.job.receipt.questionCid === other.cid)!;
    for (const b of [branch(3, 'B'), branch(1, 'B', 'other'), branch(1, 'B', 'count', 'v2'),
      branch(1, 'A', 'count', 'v2'), land(draft(1))]) {
      const both = appendInquiry(merge(a, b), other);
      expect(ballotStates(both)).toEqual(ballotStates(merge(b, a)));
      expect(ballotStates(both)[0]).toMatchObject({ status: 'conflict', spent: false });
      expect(() => selectedCheck(both, question)).toThrow(/Conflicting/);
      expect(reviewJobs(both).map(o => o.job)).toEqual([unrelated.job]);
    }
  });

  it('reuses a prior check without adding a late reader to its history or reopening an answered job', async () => {
    const { question, branch, check } = await election();
    const a = branch(3, 'A'), b = branch(3, 'B');
    const { choiceCids, bindingCids } = selectedCheck(a, question);
    const measured = check(a, 2, [...choiceCids, ...bindingCids]);
    const first = reviewJobs(measured)[0]!;
    const result: Result = { jobId: first.job.packet.jobId, draft: { status: 'answer', answer: 'Keep.',
      citations: first.job.extracts.map(e => ({ slot: e.slot, quote: e.text })) } };
    const answered = approveDraft(first.session, first.job, result).batch;
    const late = merge(answered, b);
    expect(merge(late, b)).toBe(late);
    expect(() => selectedCheck(late, question)).toThrow(/spent/);
    const next = reviewJobs(late);
    expect(next).toHaveLength(1);
    const second = next[0]!.job;
    expect(second.receipt.slots[1]!.sourceCid).toBe(selectedCheck(b, question).choiceCid);
    expect(second.receipt.slots[2]).toEqual(first.job.receipt.slots[2]);
    expect(second.packet.jobId).not.toBe(result.jobId);
    expect(reviewJobs(merge(b, answered)).map(o => o.job)).toEqual([second]);
    const stale = branch(3, 'C', 'count', 'v2');
    expect(reviewJobs(merge(measured, stale))).toHaveLength(1);
    const conflict = merge(late, stale);
    expect(ballotStates(conflict)[0]).toMatchObject({ status: 'conflict', spent: true });
    expect(reviewJobs(conflict).map(o => o.job)).toEqual([second]);
  });

  it('keeps a legacy spend closed without sharing it when a versioned copy of its reply arrives', async () => {
    const { draft, land, question, branch, check } = await election();
    const choice = draft(3);
    const original = land(choice);
    const old = check(original, 2, [selectedCheck(original, question).choiceCid]);
    const bound = branch(3, choice.draft.answer);
    const both = merge(merge(old, bound), branch(3, 'B'));
    expect(() => selectedCheck(both, question)).toThrow(/spent/);
    expect(reviewJobs(both).map(o => o.job)).toEqual(reviewJobs(old).map(o => o.job));
    expect(reviewJobs(both)).toHaveLength(1);
  });

  it('does not mix unrelated rationale and version references into a measurement', async () => {
    const { question, branch, check } = await election();
    const a = branch(1, 'A'), b = branch(1, 'B');
    const both = merge(a, b);
    const crossed = check(both, 0, [selectedCheck(a, question).choiceCid, ...selectedCheck(b, question).bindingCids]);
    expect(reviewJobs(crossed)).toEqual([]);
    expect(selectedCheck(crossed, question)).toEqual(selectedCheck(both, question));
  });

  it('offers a real four-line packet and never runs a check before release', () => {
    const run = (mode: string, input?: Buffer) => execFileSync(process.execPath, ['scripts/sky-review.mjs', mode],
      { input, timeout: 15000, stdio: 'pipe' });
    const start = run('survey');
    const report = JSON.parse(run('inspect', start).toString());
    expect(report.turns).toHaveLength(1);
    expect(report.turns[0].note.evidence).toHaveLength(4);
    expect(report.pending).toHaveLength(1);
    expect(() => run('measure', start)).toThrow(/one released/);
  }, 20000);

  it('merges two released CARs in either order and reopens two distinct jobs backed by one probe', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sky-overlap-'));
    const run = (mode: string, input?: Buffer, arg?: string) => execFileSync(process.execPath,
      ['scripts/sky-review.mjs', mode, ...(arg ? [arg] : [])], { input, timeout: 15000, stdio: 'pipe' });
    try {
      const start = run('survey');
      const packet = JSON.parse(run('jobs', start).toString().split('\n\n')[1]!);
      const line = JSON.parse(packet.request.messages[1].content).extracts[0];
      const release = (answer: string) => {
        const path = join(dir, answer);
        writeFileSync(path, JSON.stringify({ jobId: packet.jobId, draft: { status: 'answer', answer,
          citations: [{ slot: line.slot, quote: line.text }] } }));
        const bytes = run('release', start, path);
        writeFileSync(`${path}.car`, bytes);
        return { bytes, file: `${path}.car` };
      };
      const a = release('one'), b = release('two');
      const both = run('merge', a.bytes, b.file);
      expect(run('merge', b.bytes, a.file)).toEqual(both);
      expect(run('merge', both, b.file)).toEqual(both);
      const inspect = (bytes: Buffer) => JSON.parse(run('inspect', bytes).toString());
      const ready = inspect(both);
      expect(ready.ballots[0].status).toBe('ready');
      expect(ready.ballots[0].choices[0].choiceCids).toHaveLength(2);
      expect(ready.pending).toHaveLength(0);
      const spent = run('measure', both);
      const report = inspect(spent);
      expect(report.ballots[0].status).toBe('spent');
      expect(report.ballots[0].choices[0].checkCids).toHaveLength(1);
      expect(new Set(report.pending).size).toBe(2);
      expect(() => run('measure', spent)).toThrow(/already spent/);
      expect(() => run('merge', run('start'), b.file)).toThrow(/Different survey/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 45000);
});
