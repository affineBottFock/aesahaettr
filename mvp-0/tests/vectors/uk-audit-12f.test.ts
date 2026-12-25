import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error Node-only publication scripts.
import { replayReceipts, verifyRelease } from '../../scripts/replay-audit.mjs';
// @ts-expect-error Node-only publication scripts.
import { generate } from '../../scripts/audit-uk.mjs';
// @ts-expect-error Node-only publication scripts.
import { render } from '../../scripts/audit-report.mjs';

const base = resolve('../docs/uk-audit');
const read = (file:string) => readFileSync(join(base,file),'utf8');
const rows = (name:string) => read(name+'.jsonl').trimEnd().split('\n').map(line => JSON.parse(line));

describe('12F.5 public audit', () => {
  it('replays two frozen receipts and separately checks all eight dated readings', async () => {
    const dated = await verifyRelease(base);
    expect(dated.rows).toHaveLength(8);
    expect(dated.complete).toBe(true);
    expect(read('report.md')).toBe(render(JSON.parse(read('counts.json')),JSON.parse(read('exceptions.json'))));
  });

  it('reconciles every public case to a slice, including abstentions, flags and shared needs', () => {
    const { totals, witnesses, sampleSize, inventory } = JSON.parse(read('counts.json'));
    const exceptions = JSON.parse(read('exceptions.json'));
    const cases = rows('cases'), slices = rows('slices');
    const ids = new Set(cases.map(c => c.inquiryCid));
    expect(ids.size).toBe(3888);
    expect(cases).toHaveLength(ids.size);
    expect(slices).toHaveLength(inventory.slices);
    expect(new Set(slices.map(s => s.sliceId)).size).toBe(746);
    const bySlice = new Map<string,number>();
    const outcomes:Record<string,number> = {};
    for (const c of cases) {
      bySlice.set(c.sliceId, (bySlice.get(c.sliceId) ?? 0) + 1);
      outcomes[c.outcome] = (outcomes[c.outcome] ?? 0) + 1;
    }
    expect(outcomes).toEqual(totals.outcomes);
    for (const s of slices) expect(bySlice.get(s.sliceId) ?? 0).toBe(s.counts.emittedInquiries);
    for (const [key,value] of Object.entries(totals.probes)) {
      expect(slices.reduce((sum,s) => sum + s.counts[key],0)).toBe(value);
    }
    const flagged = cases.filter(c => c.welshPathChange !== 'neither');
    expect(flagged.every(c => c.outcome === 'abstained_unanswered')).toBe(true);
    expect(flagged.map(c => ({ inquiryCid:c.inquiryCid, marker:c.welshPathChange }))).toEqual(exceptions.flagged);
    expect(cases.filter(c => c.exceedsInquiryMaxBytes).map(c => c.inquiryCid)).toEqual(exceptions.overInquiryBytes);
    const needs: {id:string; inquiries:string[]}[] = exceptions.needs;
    expect(new Set(needs.map(row => row.id)).size).toBe(witnesses.observed + witnesses.discovery);
    const subscriptions = needs.flatMap(row => row.inquiries);
    expect(subscriptions).toHaveLength(totals.subscriptions);
    expect(new Set(subscriptions).size).toBe(totals.withRule);
    expect(subscriptions.every(id => ids.has(id))).toBe(true);
    expect(rows('sample')).toHaveLength(sampleSize);
  });

  it('refuses substituted roots, regenerated checksums and a non-frozen input', async () => {
    const dir = mkdtempSync(join(tmpdir(),'aesa-public-'));
    try {
      cpSync(base,dir,{recursive:true});
      const roots = join(dir,'receipts/roots.json');
      writeFileSync(roots,'{}');
      await expect(replayReceipts(dir)).rejects.toThrow();
      await expect(verifyRelease(dir)).rejects.toThrow('changed_file');
      writeFileSync(join(dir,'SHA256SUMS'),'');
      await expect(verifyRelease(dir)).rejects.toThrow('different_release');
      await expect(generate({inventory:roots,shift:dir,out:join(dir,'new')})).rejects.toThrow('wrong_frozen_input');
      await expect(generate({inventory:roots,shift:dir,out:dir})).rejects.toThrow('output_already_exists');
    } finally { rmSync(dir,{recursive:true,force:true}); }
  });
});
