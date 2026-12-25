import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { sha256 } from '../../civic/atlas-inventory.ts';
import { caseNeeds, reconcileNeeds, type CaseNeeds, type NeedGroup } from '../../civic/acquisition.ts';
import { computeDagJsonCid as cid } from '../../chronoscope/observer.ts';
import { emptyBook, add, returned, replayBook, readRequest } from '../../chronoscope/witness.ts';
import { appendInquiry, exportInquiryCar, ingestSkyBatch } from '../../view/sky-ingest.ts';
import { SkyArchives } from '../../view/sky-archive.ts';
import { createInquiryNote } from '../../view/sky-inquiry-record.ts';

const atlas = 'fixtures/chronoscope-uk-mini';
const at = '2026-12-25T01:00:00Z';
const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
function run(args: string[], input = '', success = true) {
  const result = spawnSync(process.execPath, args, { encoding:'utf8', input });
  expect(result.status, result.stderr || result.stdout).toBe(success ? 0 : 1);
  return result.stdout;
}

// Real probe, root pins, evidence chains and offline replay. Only the dated XML
// below is synthetic. No private atlas or witness directory is needed in CI.
function setup(dir: string) {
  const shift = join(dir, 'shift');
  run(['scripts/shift-uk.mjs','--atlas',atlas,'--pins','fixtures/uk-mini.pins.json','--revision','1234567',
    '--slice','ukpga-1998','--out',shift]);
  const expectedInquiry = read(join(shift, 'plan.json')).inquiries[0];
  const base = join(shift,'cases',expectedInquiry.inquiryCid);
  const roots = join(atlas, 'pinned-roots.json');
  const cli = ['scripts/needs-uk.mjs','--shift',shift,'--roots',roots,'--case',expectedInquiry.inquiryCid];
  const params = { expectedInquiry, expectedSliceRoots:read(roots), recipe:read(join(base,'recipe.json')),
    carBytes:readFileSync(join(base,'evidence.car')) };
  return { cli, params };
}

describe('12F.3 selected civic acquisitions', () => {
  it('groups identical needs, keeps origins distinct and never reopens a retired subscriber', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'aesa-needs-'));
    try {
      const { params } = setup(dir);
      const a = await caseNeeds(params);
      expect(a.subscriptions).toHaveLength(8);
      expect(a.subscriptions[0]!.origin).toMatchObject({ rootSnapshotCid:params.expectedSliceRoots['ukpga-1998'],
        scheduleRoot:params.expectedSliceRoots['ukpga-2018'], policyId:'reciprocal-delta-v1', recipeId:'civic-inquiry-resolve-v2' });
      await expect(caseNeeds({ ...params, expectedSliceRoots:{} })).rejects.toThrow(/matched civic replay/);
      // Neither a new transfer nor invented dates in narrative text may revise the job.
      const { packageCid, ...recipe } = params.recipe;
      const changed = { ...recipe, missingPremises:[{ kind:'missing_premise', statement:'2025-01-01', requiredToProve:'other' }] };
      const other = await caseNeeds({ ...params, recipe:{ ...changed, packageCid:cid(changed) } });
      expect(other.subscriptions).toEqual(a.subscriptions);
      const { inquiryCid, ...question } = params.expectedInquiry;
      const edited = { ...question, prompt:'Independent inquiry on the same pair' };
      const second = { ...edited, inquiryCid:cid(edited) };
      const body = { ...recipe, inquiryCid:second.inquiryCid, inquiryPrompt:second.prompt };
      const b = await caseNeeds({ ...params, expectedInquiry:second, recipe:{ ...body, packageCid:cid(body) } });
      const plan = reconcileNeeds([b, a, other], []);
      expect(plan).toEqual(reconcileNeeds([a, b], []));
      expect(plan.queue).toHaveLength(8);
      expect(plan.rows.every(r => r.subscribers.length === 2)).toBe(true);
      const sub = a.subscriptions[0]!;
      const { need } = sub;
      if (need.kind !== 'acquire') throw Error('Expected an address');
      const fork = (patch: Partial<typeof need>): CaseNeeds => {
        const value = { origin:sub.origin, need:{ ...need, ...patch } };
        return { ...a, subscriptions:[{ ...value, id:cid(value) }] };
      };
      const extra = [fork({ source:'other' }), fork({ recipe:'different' }), fork({ target:{ ...need.target, evidenceClass:'reconstruction' } })];
      expect(reconcileNeeds([a, ...extra], []).queue).toHaveLength(11);
      // Use a test extractor for the grouping unit; the CLI test exercises real XML.
      const offer = (raw: string, time = at) => {
        const r = returned(need.target, need.source, time, raw);
        return replayBook(add(emptyBook(), r, raw), cid('test'), () => raw).returns.get(cid(r))!;
      };
      const one = offer('one'), copy = offer('one','2026-12-25T02:00:00Z'), two = offer('two');
      const retired = new Set([sub.id]);
      const late = reconcileNeeds([a,b,...extra], [one,copy,one], retired);
      const seen = late.rows.find(r => r.id === cid(need))!;
      expect(seen.status).toBe('observed');
      expect(seen.returnCids).toHaveLength(2);
      expect(seen.blockCids).toHaveLength(1);
      expect(seen.subscribers).toEqual([b.subscriptions[0]]);
      expect(late.queue).toHaveLength(10);
      const conflict = reconcileNeeds([a,b], [one,two,copy], retired);
      expect(conflict).toEqual(reconcileNeeds([b,a], [two,copy,one,one], retired));
      expect(conflict.rows.find(r => r.status === 'compare')?.blockCids).toHaveLength(2);
      expect(reconcileNeeds([a], [one], retired).rows).toHaveLength(7);
      expect(() => reconcileNeeds([a], [], new Set(['unknown']))).toThrow(/Unknown retired/);
    } finally { rmSync(dir, { recursive:true, force:true }); }
  }, 15000);

  it('withholds one snapshot, lands its actual Sky question and closes only the corresponding need on return', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'aesa-needs-'));
    try {
      const { cli } = setup(dir);
      const host = 'http://www.legislation.gov.uk', path = `${host}/ukpga/1998/46/section/57`, version = '2011-04-22';
      const source = `${path.replace('http:', 'https:')}/${version}/data.xml`;
      const xml = `<Legislation xmlns="${host}/namespaces/legislation" IdURI="${host}/id/ukpga/1998/46">
        <dc:identifier xmlns:dc="http://purl.org/dc/elements/1.1/">${path}/${version}</dc:identifier>
        <Body><P1 id="section-57" DocumentURI="${path}/${version}"><P2 id="section-57-2" DocumentURI="${path}/2/${version}">
        <Text>Unexpected reading</Text></P2></P1></Body></Legislation>`;
      const manifest = join(dir, 'manifest.json'), file = join(dir, 'sources/s.xml');
      mkdirSync(join(dir, 'sources'));
      const metadata = JSON.stringify({ sources:[{ path:'sources/s.xml', sourceUrl:source, retrievedAt:at,
        byteCount:Buffer.byteLength(xml), sha256:sha256(xml), mediaType:'application/xml',
        evidenceClasses:['published_provision_text'], xmlIds:['section-57-2'] }] });
      writeFileSync(manifest, metadata);
      const args = [...cli,'--manifest',manifest,'--manifest-sha256',sha256(metadata)];
      const before = JSON.parse(run(args));
      expect(before.queue).toHaveLength(8);
      const row = before.rows.find((r: NeedGroup) => r.need.kind === 'acquire' && r.need.source === source);
      const sub = row.subscribers[0];
      const select = [...args,'--subscription',sub.id];
      const star = run(select);
      expect(cid(JSON.parse(star))).toBe(sub.id);
      const store = new Map<string, Uint8Array>();
      const batch = await ingestSkyBatch({ urls:[], files:[{ name:'selected.json', bytes:Buffer.from(star) }] }, {
        putBlock(id, bytes) { store.set(id, bytes); }, async fetchUrl(): Promise<never> { throw Error('offline'); } });
      const archive = new SkyArchives(); archive.remember(batch);
      const note = createInquiryNote({ kind:'question', subjectCids:[sub.id], body:'Private question', authorLabel:'Reviewer', consultedCids:[] });
      const car = join(dir,'sky.car');
      writeFileSync(car, await exportInquiryCar(appendInquiry(batch, note), archive.export(batch.rootCid!, id => store.get(id) ?? null)));
      const dispatch = [...select,'--sky-car',car,'--question'];
      run([...dispatch,sub.origin.inquiryCid], '', false);
      const packet = run([...dispatch,note.cid]);
      expect(packet).not.toContain('Private question');
      expect(readRequest(JSON.parse(packet))).toMatchObject({ questionCid:note.cid, rootCid:batch.rootCid, source });
      const offered = join(dir, 'return.json');
      const send = (kind: string) => writeFileSync(offered, run(['scripts/sky-return.mjs',file,source,at,kind],packet));
      writeFileSync(file, xml);
      const local = JSON.parse(run(args));
      expect(local.summary).toMatchObject({ observed:1, pending:7 });
      run([...dispatch,note.cid], '', false);
      send('counterexample');
      expect(JSON.parse(run([...cli,'--return',offered])).summary).toMatchObject({ pending:8, ignoredReturns:1 });
      send('observation');
      const saved = readFileSync(offered, 'utf8');
      rmSync(file);
      const after = JSON.parse(run([...args,'--return',offered,'--return',offered]));
      expect(after.rows).toEqual(local.rows);
      expect(after.changedByReturns).toEqual([row.id]);
      expect(after.queueBeforeReturns).toHaveLength(8);
      expect(after.queue).toHaveLength(7);
      const late = JSON.parse(run([...args,'--retire',sub.id,'--return',offered]));
      expect(late.summary).toMatchObject({ observed:0, pending:7, ignoredReturns:1 });
      writeFileSync(offered, saved.replace('Unexpected', 'Altered'));
      run([...cli,'--return',offered], '', false);
      run([...cli,'--manifest',manifest,'--manifest-sha256','0'.repeat(64)], '', false);
    } finally { rmSync(dir, { recursive:true, force:true }); }
  }, 25000);
});
