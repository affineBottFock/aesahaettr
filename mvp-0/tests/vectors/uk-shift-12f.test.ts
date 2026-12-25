import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sha256 } from '../../civic/atlas-inventory.ts';
import { canonicalJson } from '../../storage/cid-codec.ts';

let dir: string, atlas: string;
const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'aesa-shift-'));
  atlas = join(dir, 'atlas');
  cpSync('fixtures/chronoscope-uk-mini', atlas, { recursive:true });
});
afterEach(() => rmSync(dir, { recursive:true, force:true }));
function shift(out: string, status: number, ...args: string[]) {
  const result = spawnSync(process.execPath, ['scripts/shift-uk.mjs','--atlas',atlas,'--pins','fixtures/uk-mini.pins.json',
    '--revision','1234567','--slice','ukpga-1998','--slice','uksi-2011','--out',out,...args], { encoding:'utf8' });
  expect(result.status, result.stderr || result.stdout).toBe(status);
  return result;
}

describe('12F.2 single-writer inquiry shift', () => {
  it('recovers a published case without another probe, resolution or duplicate acknowledgement', () => {
    const clean = join(dir, 'clean'), resumed = join(dir, 'resume');
    const report = JSON.parse(shift(clean, 0).stdout);
    expect(report).toMatchObject({ scheduled:1, failed:0, outcomes:{ discrepancy_found:1 }, uniqueBlocks:22 });
    expect(report.slices[1]).toMatchObject({ sliceId:'uksi-2011', scheduled:0, status:'complete' });
    expect(read(join(clean,'roots.json'))).toEqual(read(join(atlas,'pinned-roots.json')));
    const cid = JSON.parse(shift(resumed, 75, '--stop-after-publish','1').stdout).interruptedBeforeAck;
    const car = join(resumed,'cases',cid,'evidence.car');
    const inode = statSync(car).ino;
    expect(readdirSync(join(resumed,'acks'))).toEqual([]);
    const abandoned = mkdtempSync(join(resumed, '.publishing-'));
    writeFileSync(join(abandoned, 'partial.car'), 'unpublished');
    // Replay requires neither of the subject/instrument shards nor the resolver's root helper.
    rmSync(join(atlas, 'ukpga/slices'), { recursive:true });
    shift(resumed, 0, '--resume');
    expect(statSync(car).ino).toBe(inode);
    expect(read(join(resumed,'resources.json'))[1].disk.bytes).toBe(read(join(clean,'resources.json'))[0].disk.bytes);
    expect(readdirSync(join(resumed,'acks'))).toEqual([cid+'.json']);
    expect(read(join(resumed,'resources.json'))[1]).toMatchObject({ recovered:1, published:0, probeMs:{}, replays:1, cache:{loads:0} });
    for (const file of ['run.json','plan.json','findings.json','coverage.json','report.json']) {
      expect(readFileSync(join(resumed,file),'utf8')).toBe(readFileSync(join(clean,file),'utf8'));
    }
    expect(sha256(readFileSync(join(clean,'findings.json')))).toBe(report.findingsSha256);
    shift(resumed, 0, '--resume');
    expect(read(join(resumed,'resources.json'))[2]).toMatchObject({ rechecked:1, published:0, replays:1 });
    writeFileSync(car,'damaged');
    shift(resumed, 2, '--resume');
    expect(read(join(resumed,'coverage.json')).rows[0]).toMatchObject({ status:'failed', reason:'damaged_publication' });
  }, 20000);

  it('rejects an unacknowledged recipe even when the file digest is also replaced', () => {
    const out = join(dir, 'bad');
    const cid = JSON.parse(shift(out, 75, '--stop-after-publish','1').stdout).interruptedBeforeAck;
    const base = join(out,'cases',cid);
    const recipe = join(base,'recipe.json'), digests = join(base,'digests.json');
    writeFileSync(recipe, canonicalJson({ ...read(recipe), inquiryOutcome:'supported_lead' }));
    writeFileSync(digests, canonicalJson({ ...read(digests), 'recipe.json':sha256(readFileSync(recipe)) })+'\n');
    shift(out, 2, '--resume');
    expect(read(join(out,'coverage.json')).rows[0]).toMatchObject({ status:'failed', stage:'replay' });
    expect(readdirSync(join(out,'acks'))).toEqual([]);
  }, 10000);

  it('retains a failing resolution without conflating it with a legitimate abstention', () => {
    rmSync(join(atlas,'ukpga/slices/ukpga-2018.car'));
    const out = join(dir,'missing');
    shift(out, 2);
    expect(read(join(out,'coverage.json'))).toMatchObject({ complete:false, scheduled:1, failed:1, outcomes:{},
      rows:[{ stage:'resolve', reason:'ENOENT' }] });
    cpSync('fixtures/chronoscope-uk-mini/ukpga/slices/ukpga-2018.car', join(atlas,'ukpga/slices/ukpga-2018.car'));
    shift(out, 0, '--resume');
    expect(read(join(out,'report.json')).outcomes).toEqual({ discrepancy_found:1 });
  }, 10000);

  it('rejects changed pins or queue, parallel writers, changed scope and unsafe outputs', () => {
    const out = join(dir,'guard');
    shift(join(atlas,'cannot-write'), 1);
    shift(out, 75, '--stop-after-publish','1');
    shift(out, 1);
    const claim = join(out,`.writer-${process.pid}`);
    writeFileSync(claim,'');
    expect(shift(out, 1, '--resume').stderr).toContain('active_writer');
    rmSync(claim);
    expect(shift(out, 1, '--resume','--slice','ukpga-2018').stderr).toContain('different_experiment');
    for (const [file, error] of [['roots.json','changed_roots'],['plan.json','changed_probe']] as const) {
      const path = join(out,file), saved = readFileSync(path);
      writeFileSync(path,'{}');
      expect(shift(out, 1, '--resume').stderr).toContain(error);
      writeFileSync(path, saved);
    }
    expect(read(join(out,'resources.json'))).toHaveLength(1);
    writeFileSync(join(atlas,'atlas-catalog.json'),'{}');
    expect(shift(out, 1, '--resume').stderr).toContain('sha256_mismatch');
  }, 15000);
});
