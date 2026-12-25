import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sha256 } from '../../civic/atlas-inventory.ts';
// @ts-expect-error Node-only loader shared with the shift CLI.
import { pinnedAtlas } from '../../scripts/shift-atlas.mjs';
// @ts-expect-error Node-only coverage diagnostic.
import { welshPathChanges } from '../../scripts/coverage-uk.mjs';

const pins = 'fixtures/uk-mini.pins.json';
const json = (file: string) => JSON.parse(readFileSync(file,'utf8'));
function run(script: string, args: string[], exit = 0) {
  const result = spawnSync(process.execPath,[`scripts/${script}-uk.mjs`, ...args],{ encoding:'utf8' });
  expect(result.status, result.stderr || result.stdout).toBe(exit);
  return exit === 1 ? result.stderr : JSON.parse(result.stdout);
}
let dir: string, atlas: string, shift: string, ledger: string, common: string[], bound: string[], args: string[];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(),'aesa-coverage-'));
  atlas = join(dir,'atlas');
  cpSync('fixtures/chronoscope-uk-mini',atlas,{ recursive:true });
  shift = join(dir,'shift');
  ledger = join(dir,'inventory','coverage.json');
  common = ['--atlas',atlas,'--pins',pins,'--revision','1234567'];
  const inventory = run('inventory',[...common,'--out',join(dir,'inventory')]);
  bound = ['--inventory',ledger,'--inventory-sha256',inventory.coverageSha256];
  args = [...common,...bound,'--seed','held-out','--out',shift];
});
afterEach(() => rmSync(dir,{ recursive:true, force:true }));

describe('12F.4 pinned within-slice coverage', () => {
  it('separates scheduled, replayed and outstanding work and reproduces a seeded sample after interruption', () => {
    const audit = [...bound,'--shift',shift];
    const phase = run('shift',[...args,'--probe-only']);
    expect(phase).toMatchObject({ slices:3, scheduled:1, phase:'probe', incomplete:[] });
    const pending = run('coverage',audit,2);
    expect(pending.totals).toMatchObject({ scheduled:1, pending:1, replayed:0,
      probes:{ xmlActs:5, indexedSectionsInSlice:9, nonSection:1, emittedInquiries:1 } });
    const plan = json(join(shift,'plan.json'));
    expect(plan.sample.map((p: { disposition:string }) => p.disposition)).toEqual(expect.arrayContaining(['sharedDelta','nonSection']));
    const state = join(shift,'run.json');
    const saved = json(state);
    writeFileSync(state, JSON.stringify({ ...saved, planSha256:null }));
    const checkpoints = join(shift,'probes');
    const files = readdirSync(checkpoints);
    expect(files).toHaveLength(3);
    const bad = join(checkpoints,files[0]!);
    const bytes = readFileSync(bad);
    writeFileSync(bad,JSON.stringify({ ...json(bad), digest:'bad' }));
    expect(run('shift',[...args,'--resume'],1)).toContain('changed_probe_checkpoint');
    writeFileSync(bad,bytes);
    rmSync(join(checkpoints,files[1]!));
    expect(run('shift',[...args,'--resume']).scheduled).toBe(1);
    expect(json(state)).toEqual(saved);
    expect(json(join(shift,'plan.json'))).toEqual(plan);
    expect(Object.keys(json(join(shift,'resources.json'))[1].probeMs)).toHaveLength(1);
    const done = run('coverage',audit);
    expect(done).toMatchObject({ complete:true, phase:'replay', totals:{ replayed:1, pending:0, withRule:1, subscriptions:8,
      outcomes:{ discrepancy_found:1 } }, witnesses:{ pending:8, discovery:0 } });
    const reportPath = join(shift,'report.json'), coveragePath = join(shift,'coverage.json');
    writeFileSync(coveragePath,JSON.stringify({ ...json(coveragePath), rows:[] }));
    writeFileSync(reportPath,JSON.stringify({ ...json(reportPath), coverageSha256:sha256(readFileSync(coveragePath)) }));
    expect(run('coverage',audit,1)).toContain('case_membership');
  },20000);

  it('blocks changed roots and missing rows even with a freshly hashed ledger; never counts an absent slice as empty', () => {
    const original = readFileSync(ledger);
    for (const omit of [true,false]) {
      const data = JSON.parse(original.toString());
      const index = data.rows.findIndex((r: { unit:string }) => r.unit === 'slice');
      if (omit) data.rows.splice(index,1); else data.rows[index].root = 'other';
      writeFileSync(ledger,JSON.stringify(data));
      expect(run('shift',[...args,'--inventory-sha256',sha256(readFileSync(ledger))],1)).toContain(omit ? 'inventory_membership' : 'inventory_slice_binding');
    }
    writeFileSync(ledger,original);
    rmSync(join(atlas,'ukpga/slices/ukpga-2018.car'));
    const partial = run('shift',[...args,'--probe-only'],2);
    expect(partial.incomplete).toMatchObject([{ sliceId:'ukpga-2018', reason:'ENOENT' }]);
    expect(run('coverage',[...bound,'--shift',shift],2)).toMatchObject({ complete:false, problems:[{ sliceId:'ukpga-2018' }] });
  },10000);

  it('keeps the split mini control independent of the within-slice ledger', () => {
    const result = spawnSync(process.execPath,['scripts/cross-slice-control.mjs'],{ encoding:'utf8' });
    expect(result.status, result.stderr).toBe(0);
    const control = JSON.parse(result.stdout);
    expect(control).toMatchObject({ policy:'split-mini-bigram-jaccard-v1', documents:4, virtualShards:3,
      recall:{ recovered:1, reference:1 }, exhaustive:{ comparisons:10 }, indexed:{ comparisons:10 } });
    expect(control.indexed.pairs).toEqual([['ukpga/1998/46#section-57','ukpga/1998/47#section-24']]);
    expect(control.exhaustive.pairs).toEqual(control.indexed.pairs);
    expect(control.indexed.postingVisits).toBeGreaterThan(0);
  });

  it('flags source path changes without inferring language from a query string or missing metadata', () => {
    const roles = ['a','b'].flatMap(side => ['enacted','revised'].map(variant => ({
      role:`subject_${side}_${variant}`, variant, bundleCid:`${side}_${variant}`,
    })));
    const plain = 'https://example.test/data.xml?foo=/welsh/';
    const welsh = 'https://example.test/made/welsh/data.xml';
    const sources = new Map(roles.map(r => [r.bundleCid,plain]));
    const classify = () => welshPathChanges(roles,(id: string) => sources.get(id));
    expect(classify()).toBe('neither');
    sources.set('a_revised',welsh);
    expect(classify()).toBe('one');
    sources.set('b_revised',welsh);
    expect(classify()).toBe('both');
    sources.delete('a_enacted');
    expect(classify()).toBe('unknown');
  });

  it('keeps one L0 session per corpus without sharing hydrated slice state', async () => {
    const store = pinnedAtlas(atlas,json(pins));
    const a = await store.load('ukpga-1998'), b = await store.load('ukpga-2018');
    expect(a.getLoadedSliceIds()).toEqual(['ukpga-1998']);
    expect(b.getLoadedSliceIds()).toEqual(['ukpga-2018']);
    expect(() => a.forkIndex()).toThrow(/index-only/);
    const search = () => store.loader.searchCandidateInstruments('terminology');
    const hits = await search();
    expect(hits.length).toBeGreaterThan(0);
    expect(await search()).toEqual(hits);
    expect(store.stats.indexLoads).toBe(2);
  });
});
