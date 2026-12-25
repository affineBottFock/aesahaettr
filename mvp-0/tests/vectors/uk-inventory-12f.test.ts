import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { decodeCarV1, encodeCarV1 } from '../../storage/car.ts';
import { canonicalJson } from '../../storage/cid-codec.ts';
import { encodeDagJsonBlock } from '../../storage/cid.ts';
import { inventoryGraph, inventorySlice, sha256 } from '../../civic/atlas-inventory.ts';
import type { CivicAtlasIndexBlock } from '../../civic/atlas-types.ts';

const fixture = 'fixtures/chronoscope-uk-mini';
const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
let dir: string, atlas: string, pins: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'aesa-12f-'));
  atlas = join(dir, 'atlas');
  pins = join(dir, 'pins.json');
  cpSync(fixture, atlas, { recursive:true });
  cpSync('fixtures/uk-mini.pins.json', pins);
});
afterEach(() => rmSync(dir, { recursive:true, force:true }));

function cli(out: string, extra: string[] = [], revision = '1234567') {
  return spawnSync(process.execPath, ['scripts/inventory-uk.mjs', '--atlas', atlas, '--pins', pins,
    '--out', out, '--revision', revision, ...extra], { encoding:'utf8' });
}
function inventory(name: string, status = 0, extra: string[] = [], revision?: string) {
  const out = join(dir, name);
  const result = cli(out, extra, revision);
  expect(result.status, result.stderr || result.stdout).toBe(status);
  const run = read(join(out, 'run.json'));
  const ledger = read(join(out, 'coverage.json'));
  const problems = read(join(out, 'discrepancies.json'));
  expect(run.runId).toBe(sha256(canonicalJson(run.spec)));
  expect(ledger.runId).toBe(run.runId);
  expect(ledger.complete).toBe(status === 0);
  expect(problems.rows).toEqual(ledger.rows.filter((r: {status:string}) => r.status !== 'complete'));
  expect(JSON.parse(result.stdout).coverageSha256).toBe(sha256(readFileSync(join(out, 'coverage.json'))));
  expect(JSON.stringify([run, ledger, problems])).not.toContain(dir);
  return ledger;
}

// Re-encode a deliberately inconsistent index and its snapshot, so the semantic
// tests have to pass all outer CID/digest checks before they can fail.
function changeIndex(mutate: (index: CivicAtlasIndexBlock) => void) {
  const manifest = join(atlas, 'uksi/atlas-manifest.json');
  const m = read(manifest);
  const file = join(atlas, 'uksi', m.indexCarFilename);
  const car = decodeCarV1(readFileSync(file));
  const get = (id: string) => JSON.parse(Buffer.from(car.blocks.find(b => b.cid === id)!.bytes).toString());
  const index = get(m.indexBlockCid);
  mutate(index);
  const replacement = encodeDagJsonBlock(index);
  const root = get(m.rootSnapshotCid);
  root.note = root.note.replace(m.indexBlockCid, replacement.cid);
  const snapshot = encodeDagJsonBlock(root);
  const bytes = encodeCarV1([snapshot.cid], car.blocks.map(b => b.cid === m.rootSnapshotCid ? snapshot : b.cid === m.indexBlockCid ? replacement : b));
  writeFileSync(file, bytes);
  Object.assign(m, { rootSnapshotCid:snapshot.cid, indexBlockCid:replacement.cid, indexCarBytes:bytes.length, indexCarSha256:sha256(bytes) });
  writeFileSync(manifest, JSON.stringify(m));
  const p = read(pins);
  p.manifestSha256['uk-uksi'] = sha256(readFileSync(manifest));
  writeFileSync(pins, JSON.stringify(p));
}

describe('12F.0 pinned UK inventory', () => {
  it('reproduces the whole fixture, independent roots and byte-stable results with no overwrites', () => {
    const a = inventory('first');
    expect(a.measured).toMatchObject({ acts:5, sections:9, slices:3, citationEdges:12, totalSliceCarBytes:33080 });
    expect(a.kinds).toEqual({ section:8, schedule:1, prelims:0 });
    expect(a.repeatedAddresses).toBe(0);
    const roots = read(join(fixture, 'pinned-roots.json'));
    for (const [sliceId, root] of Object.entries(roots)) expect(a.rows).toContainEqual(expect.objectContaining({ unit:'slice', sliceId, root, status:'complete' }));
    expect(inventory('second')).toEqual(a);
    for (const file of ['run.json','coverage.json','discrepancies.json'])
      expect(readFileSync(join(dir,'first',file))).toEqual(readFileSync(join(dir,'second',file)));
    expect(cli(join(dir,'first')).status).toBe(1);
    expect(inventory('another-code', 0, [], '7654321').runId).not.toBe(a.runId);
  });
  it('names a hidden slice, refuses complete, and continues checking the other corpus', () => {
    const file = join(atlas,'ukpga/slices/ukpga-1998.car');
    rmSync(file);
    const result = inventory('missing',2);
    expect(result.scheduledSlices).toBe(3);
    expect(result.measured.slices).toBe(2);
    expect(result.rows).toContainEqual(expect.objectContaining({ sliceId:'ukpga-1998', status:'blocked', reason:'missing_file' }));
    expect(result.rows).toContainEqual(expect.objectContaining({ sliceId:'uksi-2011', status:'complete' }));
    expect(existsSync(file)).toBe(false);
  });
  it('reports mutated input bytes separately from changed pins and unsupported manifests', () => {
    const file = join(atlas,'ukpga/slices/ukpga-1998.car');
    const bytes = readFileSync(file);
    bytes[100] = bytes[100]! ^ 1;
    writeFileSync(file, bytes);
    const manifest = join(atlas,'uksi/atlas-manifest.json');
    writeFileSync(manifest, JSON.stringify({ ...read(manifest), version:99 }));
    const result = inventory('bad',2);
    expect(result.rows).toContainEqual(expect.objectContaining({ sliceId:'ukpga-1998', reason:'sha256_mismatch' }));
    expect(result.rows).toContainEqual(expect.objectContaining({ unit:'manifest', corpusId:'uk-uksi', reason:'sha256_mismatch' }));
    const p = read(pins);
    p.manifestSha256['uk-uksi'] = sha256(readFileSync(manifest));
    writeFileSync(pins, JSON.stringify(p));
    const repinned = inventory('repinned',2);
    expect(repinned.runId).not.toBe(result.runId);
    expect(repinned.rows).toContainEqual(expect.objectContaining({ unit:'manifest', status:'unsupported' }));
  });
  it('checks actual CAR roots even when the outer descriptor digest is valid', () => {
    changeIndex(index => Object.assign(index.slices[0]!, { rootSnapshotCid:read(join(fixture,'pinned-roots.json'))['ukpga-1998'] }));
    expect(inventory('wrong-root',2).rows).toContainEqual(expect.objectContaining({ sliceId:'uksi-2011', reason:'root_mismatch' }));
  });
  it('refuses both owners of an ambiguous slice ID', () => {
    changeIndex(index => {
      Object.assign(index.slices[0]!, { sliceId:'ukpga-1998' });
      Object.assign(index.acts[0]!, { sliceId:'ukpga-1998' });
    });
    const result = inventory('ambiguous',2);
    expect(result.rows.filter((r: {reason:string}) => r.reason === 'ambiguous_slice_id')).toHaveLength(2);
    expect(result.measured.slices).toBe(1);
  });
  it('counts each skipped slice and changes run IDs when limits change', () => {
    const result = inventory('limited',2,['--max-slices','1']);
    expect(result.rows.filter((r: {status:string}) => r.status === 'truncated')).toHaveLength(2);
    expect(result.measured.slices).toBe(1);
    const bounded = inventory('bytes',2,['--max-car-bytes','10000']);
    expect(bounded.runId).not.toBe(result.runId);
    expect(bounded.rows).toContainEqual(expect.objectContaining({ sliceId:'ukpga-1998', reason:'max_car_bytes' }));
  });
  it('does not create output inside the atlas, including via a symlink', () => {
    symlinkSync(atlas, join(dir,'alias'));
    expect(cli(join(dir,'alias','output','run')).status).toBe(1);
    expect(existsSync(join(atlas,'output'))).toBe(false);
  });
  it('recounts external graph edges by target, not just by matching the grand total', () => {
    const outbound = { source:[['a',null,null,null],['a',null,null,'s'],['b',null,null,null]] };
    function recount(inboundCounts: Record<string,number>) {
      const graph = encodeDagJsonBlock({ version:1, type:'aesa-civic-graph-v1', outbound, inboundCounts });
      return inventoryGraph(encodeCarV1([graph.cid], [graph]), graph.cid);
    }
    expect(recount({ a:2, b:1 })).toBe(3);
    expect(() => recount({ a:1, b:2 })).toThrow(/graph_inbound_count/);
  });
  it('does not treat an unavailable index as a corpus of zero slices', () => {
    rmSync(join(atlas,'uksi/uk-uksi-index.car'));
    const result = inventory('missing-index',2);
    expect(result.rows).toContainEqual(expect.objectContaining({ unit:'corpus', corpusId:'uk-uksi', declaredSlices:1, status:'blocked' }));
    expect(result.indexedCorpora).toBe(1);
  });
  it('retains both CIDs for a repeated URI and requires both in the L1 multiset', () => {
    const a = encodeDagJsonBlock({ version:1, type:'aesa-civic-section-v1', actIdPath:'act',
      kind:'section', localId:'section-28', canonicalUri:'act#section-28', markdown:'first' });
    const b = encodeDagJsonBlock({ ...JSON.parse(Buffer.from(a.bytes).toString()), markdown:'second' });
    const sections = [a,b].map(block => ({ sectionBlockCid:block.cid, byteLength:block.bytes.length,
      localId:'section-28', kind:'section', canonicalUri:'act#section-28' }));
    const bundle = encodeDagJsonBlock({ version:1, type:'aesa-civic-act-v1', idPath:'act', sections,
      provenance:{ rawXmlBytes:1, rawXmlSha256:'test' } });
    function verify(second: string) {
      const docs = [a.cid,second].map(sectionBlockCid => ({ sectionBlockCid, actIdPath:'act', canonicalUri:'act#section-28' }));
      const l1 = encodeDagJsonBlock({ version:1, type:'aesa-civic-search-l1-v1', sliceId:'s', docCount:2, docs });
      const snap = encodeDagJsonBlock({ workspace:'uk', mintCIDs:[], note:`civic-slice:s|acts:1|sections:2|searchL1:${l1.cid}` });
      const bytes = encodeCarV1([snap.cid], [a,b,bundle,l1,snap]);
      const m = read(join(atlas,'uksi/atlas-manifest.json'));
      const car = decodeCarV1(readFileSync(join(atlas,'uksi/uk-uksi-index.car')));
      const index: CivicAtlasIndexBlock = JSON.parse(Buffer.from(car.blocks.find(block => block.cid === m.indexBlockCid)!.bytes).toString());
      return inventorySlice(bytes, 'uk', { ...index.slices[0]!, sliceId:'s', rootSnapshotCid:snap.cid,
        searchL1Cid:l1.cid, sectionCount:2, actCount:1 }, [{ ...index.acts[0]!, idPath:'act', sliceId:'s',
        bundleCid:bundle.cid, sectionCount:2, rawXmlSha256:'test' }]);
    }
    expect(verify(b.cid).repeated).toEqual([{ canonicalUri:'act#section-28', cids:[a.cid,b.cid] }]);
    expect(() => verify(a.cid)).toThrow(/l1_membership/);
  });
  it('does not equate a valid CAR with an index-bound instrument', () => {
    const car = decodeCarV1(readFileSync(join(atlas,'uksi/uk-uksi-index.car')));
    const m = read(join(atlas,'uksi/atlas-manifest.json'));
    const index: CivicAtlasIndexBlock = JSON.parse(Buffer.from(car.blocks.find(b => b.cid === m.indexBlockCid)!.bytes).toString());
    const desc = index.slices[0]!;
    expect(() => inventorySlice(readFileSync(join(atlas,'uksi',desc.filename)), m.corpusId, desc,
      [{ ...index.acts[0]!, idPath:'ukpga/1998/46' }])).toThrow(/instrument_binding/);
  });
});
