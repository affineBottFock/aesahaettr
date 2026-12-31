import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { parseAddress } from '../../view/sky-inquiry-record.ts';

const script = 'scripts/sky-meeting.mjs';
const meeting = (...args: string[]) => JSON.parse(execFileSync(process.execPath, [script, ...args], { encoding: 'utf8', timeout: 20000 }));
const release = ['--release-a', '--release-b'];

describe('One question, no follow-up assignment', () => {
  it('keeps both drafts private until their individual release', () => {
    const held = meeting(), first = meeting('--release-a');
    expect(held.b).toBeNull();
    expect(held.released).toEqual([held.question]);
    expect(first.question).toBe(held.question);
    expect(first.a).toBe(held.a);
    expect(first.b).toMatch(/^Replace/);
    expect(first.returned).toBeNull();
    expect(first.fresh).toEqual({ questions: 1, turns: 2 });
    const bytes = execFileSync(process.execPath, [script, '--release-a', '--car']);
    expect(bytes.toString()).not.toMatch(/Replace the selected quote|requestCid|jobId/);
  }, 30000);
  it('changes the second action with only the first reading changed and reopens the exact premise', () => {
    const original = meeting(...release), latest = meeting(...release, '--latest');
    expect(latest.root).toBe(original.root);
    expect(latest.question).toBe(original.question);
    expect(original.a).toMatch(/60 EUR/);
    expect(original.returned.prompted).toEqual(['comparison']);
    expect(original.fresh.verifiedReturn).toBeUndefined();
    expect(original.released).not.toContain(original.returned.note.cid);
    expect(latest.returned).toMatchObject({ outcome: 'retain', prompted: [], supersedes: null });
    expect(latest.returned.before).toEqual(latest.returned.after);
    expect(original.b).toMatch(/^Replace.*: 0 EUR/);
    expect(latest.b).toMatch(/^Keep.*: 0 EUR/);
    expect(original.fresh).toMatchObject({ questions: 1, turns: 3, evidence: ['Quote: 480 EUR', 'Invoice: 540 EUR', 'Quote: 540 EUR'] });
    const a = parseAddress(original.fresh.challenged), b = parseAddress(latest.fresh.challenged);
    expect(a.cid).toBe(b.cid);
    expect([a.passage?.startUtf16, b.passage?.startUtf16]).toEqual([0, 15]);
    const bytes = execFileSync(process.execPath, [script, ...release, '--car']);
    const replay = execFileSync(process.execPath, [script, 'inspect'], { input: bytes, encoding: 'utf8' });
    expect(JSON.parse(replay)).toEqual(original.fresh);
    const again = execFileSync(process.execPath, [script, 'reconsider'], { input: bytes, encoding: 'utf8' });
    expect(JSON.parse(again)).toBeNull();
  }, 30000);
  it('replays the return from four landed turns without accepting a duplicate', () => {
    const flags = [...release, '--release-return'];
    const { released, fresh, returned } = meeting(...flags);
    expect(fresh).toMatchObject({ questions: 1, turns: 4, verifiedReturn: returned.note.cid, outcome: 'revise' });
    expect(released).toContain(returned.note.cid);
    expect(returned.note.record.body).toMatch(/stands: 60 EUR.*last quote: 0 EUR/);
    expect(returned.before.arithmetic).toBe(returned.after.arithmetic);
    expect(returned.before.comparison).not.toBe(returned.after.comparison);
    expect(returned.supersedes).toBe(returned.before.comparison);
    const bytes = execFileSync(process.execPath, [script, ...flags, '--car']);
    expect(bytes.toString()).not.toContain(returned.before.comparison);
    const replay = (mode: string) => JSON.parse(execFileSync(process.execPath, [script, mode], { input: bytes, encoding: 'utf8' }));
    expect(replay('inspect')).toEqual(fresh);
    expect(replay('return')).toBeNull();
  }, 30000);
  it('revises a changed premise even when the quoted words and the answer are unchanged', () => {
    const flags = [...release, '--release-return', '--same-price'];
    const first = meeting(...flags), second = meeting(...flags, '--latest');
    expect(first.a).toBe(second.a);
    expect(first.root).toBe(second.root);
    expect(first.returned.note.record.body).toMatch(/stands: 60 EUR.*last quote: 60 EUR/);
    expect(first.returned.prompted).toEqual(['comparison']);
    expect(first.returned.before.comparison).not.toBe(first.returned.after.comparison);
    expect(second.returned.prompted).toEqual([]);
    expect(first.fresh.evidence).toEqual(['Quote: 480 EUR', 'Invoice: 540 EUR', 'Quote: 480 EUR']);
    expect(first.fresh.challenged).not.toBe(second.fresh.challenged);
  }, 30000);
  it('requests missing evidence, but does not change the calculation for a changed delivery date', () => {
    const incomplete = meeting(...release, '--incomplete'), later = meeting(...release, '--later');
    expect(incomplete.b).toMatch(/^Need the complete quote register/);
    expect(incomplete.fresh.evidence).toHaveLength(2);
    expect(incomplete.returned).toMatchObject({ outcome: 'suspend', prompted: ['comparison'] });
    expect(incomplete.returned.note.record.body).toContain('register is incomplete');
    expect(later.returned.outcome).toBe('revise');
    expect(later.b).toMatch(/^Replace.*: 0 EUR/);
    expect(later.fresh.evidence).toEqual(['Quote: 480 EUR', 'Invoice: 540 EUR', 'Quote: 540 EUR']);
  }, 30000);
});
