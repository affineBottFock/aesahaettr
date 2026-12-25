#!/usr/bin/env node
// 12F.0. Pins are inputs, never generated from the files under examination.
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { canonicalJson } from '../storage/cid-codec.ts';
import { check, schema, sha256, InventoryIssue, inventoryIndex, inventoryGraph, inventorySlice } from '../civic/atlas-inventory.ts';

const usage = `node scripts/inventory-uk.mjs --atlas DIR --pins FILE --out NEW_DIR --revision COMMIT
  [--policy inventory-v1] [--max-car-bytes 134217728] [--max-slices N]
Verify all catalogued inputs offline. No search or repairs. Exit 0 complete, 2 incomplete, 1 usage or output error.`;
const positive = text => {
  const n = Number(text);
  if (!Number.isSafeInteger(n) || n <= 0) throw Error('Limits must be positive integers');
  return n;
};
const json = bytes => JSON.parse(new TextDecoder('utf-8', { fatal:true }).decode(bytes));
const within = (base, path) => !relative(base, path).split(sep).includes('..');
function prepareOutput(atlas, out) {
  if (existsSync(out)) throw Error('Choose a new output directory; existing runs are never overwritten');
  let parent = dirname(out);
  while (!existsSync(parent)) parent = dirname(parent);
  const target = resolve(realpathSync(parent), relative(parent, out));
  if (within(atlas, target)) throw Error('Output must be outside the atlas');
  mkdirSync(dirname(target), { recursive:true });
  mkdirSync(target);
  return (name, value) => writeFileSync(join(target, name), canonicalJson(value) + '\n', { flag:'wx' });
}

function run(opts) {
  if (!opts.atlas || !opts.pins || !opts.out || !/^[0-9a-f]{7,64}$/.test(opts.revision ?? '')) throw Error(usage);
  const policy = opts.policy ?? 'inventory-v1';
  if (policy !== 'inventory-v1') throw Error(`Unsupported inventory policy: ${policy}`);
  const limits = { maxCarBytes:positive(opts['max-car-bytes'] ?? 134217728),
    maxSlices:opts['max-slices'] === undefined ? null : positive(opts['max-slices']) };
  const atlas = realpathSync(opts.atlas);
  const pins = json(readFileSync(opts.pins));
  const digest = x => typeof x === 'string' && /^[0-9a-f]{64}$/.test(x);
  if (pins.type !== 'aesa-atlas-pins-v1' || !digest(pins.catalogSha256) || !pins.manifestSha256 ||
      Array.isArray(pins.manifestSha256) || !Object.keys(pins.manifestSha256).length ||
      !Object.values(pins.manifestSha256).every(digest)) throw Error('Invalid atlas pins');
  // The base revision alone does not describe a working-tree rehearsal.
  const sources = ['scripts/inventory-uk.mjs','civic/atlas-inventory.ts','civic/atlas-types.ts',
    'storage/car.ts','storage/cid.ts','storage/cid-codec.ts'];
  const code = Object.fromEntries(sources.map(path => [path, sha256(readFileSync(new URL('../' + path, import.meta.url)))]));
  const spec = { type:'aesa-atlas-inventory-run-v1', revision:opts.revision, code, policy, limits, pins };
  const runId = sha256(canonicalJson(spec));
  const write = prepareOutput(atlas, resolve(opts.out));
  write('run.json', { runId, spec });
  const rows = [], plans = [], counts = new Map();
  const totals = { acts:0, xmlActs:0, pdfOnlyActs:0, sections:0, citationEdges:0, slices:0, totalRawXmlBytes:0, totalSliceCarBytes:0 };
  const start = performance.now();

  // A row is scheduled before any file operation. Stable reasons never include
  // host paths, native decoder messages, clocks or machine resource data.
  function attempt(row, work) {
    rows.push(row);
    try {
      const result = work();
      Object.assign(row, { status:'complete', reason:'verified' });
      return result;
    } catch (err) {
      if (err instanceof InventoryIssue) Object.assign(row, { status:err.status, reason:err.message });
      else if (err.code === 'ENOENT') Object.assign(row, { status:'blocked', reason:'missing_file' });
      else Object.assign(row, { status:'failed', reason:err.code ?? 'invalid_data' });
      return null;
    }
  }
  function read(row, file, expected, size) {
    check(typeof file === 'string' && file.length > 0 && !file.startsWith('/') && !file.split('/').includes('..'), 'invalid_path');
    row.expectedSha256 = expected;
    const path = realpathSync(join(atlas, file));
    check(within(atlas, path), 'outside_atlas');
    const stat = statSync(path);
    check(stat.isFile(), 'not_regular_file');
    row.bytes = stat.size;
    if (size !== undefined) {
      check(stat.size === size, 'length_mismatch');
      if (size > limits.maxCarBytes) throw new InventoryIssue('max_car_bytes', 'truncated');
    }
    const bytes = readFileSync(path);
    row.sha256 = sha256(bytes);
    check(row.sha256 === expected, 'sha256_mismatch');
    return bytes;
  }
  function reconcile(actual, declared) {
    for (const [name, value] of Object.entries(actual)) check(declared?.[name] === value, `total_mismatch:${name}`);
  }
  const catalogRow = { unit:'catalog' };
  const catalog = attempt(catalogRow, () => {
    const c = json(read(catalogRow, 'atlas-catalog.json', pins.catalogSha256));
    schema(c.version === 1 && (c.kind === undefined || c.kind === 'aesa-civic-catalog-v1') &&
      (c.jurisdiction === undefined || c.jurisdiction === 'uk') && Array.isArray(c.corpora));
    const ids = c.corpora.map(e => e.corpusId).sort();
    check(canonicalJson(ids) === canonicalJson(Object.keys(pins.manifestSha256).sort()), 'catalog_membership');
    catalogRow.corpora = ids.length;
    return c;
  });
  if (!catalog) {
    for (const corpusId of Object.keys(pins.manifestSha256).sort())
      rows.push({ unit:'corpus', corpusId, status:'blocked', reason:'unverified_catalog' });
  }
  for (const entry of catalog?.corpora ?? []) {
    const { corpusId, manifestPath } = entry;
    const manifestRow = { unit:'manifest', corpusId };
    const m = attempt(manifestRow, () => {
      const value = json(read(manifestRow, manifestPath, pins.manifestSha256[corpusId]));
      schema(value.version === 1 && value.jurisdiction === 'uk');
      check(value.corpusId === corpusId, 'manifest_binding');
      return value;
    });
    if (!m) {
      rows.push({ unit:'corpus', corpusId, status:'blocked', reason:'unverified_manifest' });
      continue;
    }
    const base = dirname(manifestPath);
    const idx = { unit:'index', corpusId, root:m.rootSnapshotCid };
    const verified = attempt(idx, () => {
      schema(Number.isSafeInteger(m.indexCarBytes));
      const bytes = read(idx, join(base, m.indexCarFilename), m.indexCarSha256, m.indexCarBytes);
      const data = inventoryIndex(bytes, m);
      idx.slices = data.index.slices.length;
      idx.acts = data.index.acts.length;
      idx.pdfOnlyActs = data.pdfOnlyActs;
      return data;
    });
    const external = m.graphCarFilename !== undefined;
    const graph = { unit:'graph', corpusId, root:m.graphBlockCid, layout:external ? 'external' : 'embedded' };
    attempt(graph, () => {
      if (!external && !verified) throw new InventoryIssue('unverified_index', 'blocked');
      if (external) schema(Number.isSafeInteger(m.graphCarBytes));
      const input = external ? read(graph, join(base, m.graphCarFilename), m.graphCarSha256, m.graphCarBytes) : verified.embedded;
      graph.citationEdges = inventoryGraph(input, m.graphBlockCid);
    });
    if (!verified) {
      rows.push({ unit:'corpus', corpusId, status:'blocked', reason:'unverified_index', declaredSlices:m.totals?.slices });
      continue;
    }
    const { index, bySlice, pdfOnlyActs } = verified;
    for (const s of index.slices) counts.set(s.sliceId, (counts.get(s.sliceId) ?? 0) + 1);
    plans.push({ entry, base, m, graph, bySlice, pdfOnlyActs, slices:index.slices, declared:index.totals, acts:index.acts.length });
  }

  // Only now are cross-corpus aliases known. Never flatten an ambiguous ID.
  let scheduled = 0;
  for (const { entry, base, m, graph, bySlice, pdfOnlyActs, slices, declared, acts } of plans) {
    const { corpusId } = entry;
    const measured = { acts, pdfOnlyActs, xmlActs:0, sections:0, citationEdges:graph.citationEdges ?? 0,
      slices:0, totalRawXmlBytes:0, totalSliceCarBytes:0 };
    for (const s of slices) {
      const row = { unit:'slice', corpusId, sliceId:s.sliceId, root:s.rootSnapshotCid, expectedSha256:s.carSha256,
        expectedBytes:s.carBytes, expectedSections:s.sectionCount };
      scheduled++;
      attempt(row, () => {
        check(counts.get(s.sliceId) === 1, 'ambiguous_slice_id');
        if (limits.maxSlices !== null && scheduled > limits.maxSlices) throw new InventoryIssue('max_slices', 'truncated');
        schema(Number.isSafeInteger(s.carBytes));
        const bytes = read(row, join(base, s.filename), s.carSha256, s.carBytes);
        const result = inventorySlice(bytes, corpusId, s, bySlice.get(s.sliceId));
        Object.assign(row, result);
        measured.xmlActs += result.xmlActs;
        measured.sections += result.sections;
        measured.totalRawXmlBytes += result.rawXmlBytes;
        measured.totalSliceCarBytes += bytes.length;
        measured.slices++;
      });
    }
    const summary = { unit:'corpus', corpusId, root:m.rootSnapshotCid, measured, scheduledSlices:slices.length };
    attempt(summary, () => {
      if (measured.slices !== slices.length || graph.status !== 'complete') throw new InventoryIssue('incomplete_inputs', 'blocked');
      check(measured.xmlActs + pdfOnlyActs === acts, 'instrument_count');
      reconcile(measured, declared);
      reconcile(measured, m.totals);
      if (entry.totals !== undefined) reconcile(measured, entry.totals);
      if (entry.indexCarBytes !== undefined) check(entry.indexCarBytes === m.indexCarBytes, 'index_size');
      if (entry.graphCarBytes !== undefined) check(entry.graphCarBytes === m.graphCarBytes, 'graph_size');
    });
    for (const name of Object.keys(totals)) totals[name] += measured[name];
  }
  if (catalog) attempt({ unit:'reconciliation' }, () => {
    if (rows.some(r => r.unit === 'corpus' && r.status !== 'complete')) throw new InventoryIssue('incomplete_corpora', 'blocked');
    check(plans.length === catalog.corpora.length && totals.slices === scheduled, 'schedule_mismatch');
    if (catalog.totals !== undefined) reconcile(totals, catalog.totals);
  });
  const discrepancies = rows.filter(row => row.status !== 'complete');
  const kinds = { section:0, schedule:0, prelims:0 };
  let repeatedAddresses = 0;
  for (const row of rows) if (row.unit === 'slice' && row.status === 'complete') {
    for (const kind of Object.keys(kinds)) kinds[kind] += row.kinds[kind];
    repeatedAddresses += row.repeated.length;
  }
  const result = { runId, complete:discrepancies.length === 0, scheduledSlices:scheduled,
    indexedCorpora:plans.length, measured:totals, kinds, repeatedAddresses, discrepancies:discrepancies.length };
  const ledger = { type:'aesa-atlas-coverage-v1', ...result, rows };
  write('discrepancies.json', { runId, rows:discrepancies });
  write('coverage.json', ledger);
  write('resources.json', { runId, elapsedMs:Math.round(performance.now() - start), maxRSSKiB:process.resourceUsage().maxRSS });
  console.log(canonicalJson({ ...result, coverageSha256:sha256(canonicalJson(ledger) + '\n') }));
  if (!result.complete) process.exitCode = 2;
}

try {
  const names = ['atlas','out','pins','revision','policy','max-car-bytes','max-slices'];
  const { values } = parseArgs({ options:{ ...Object.fromEntries(names.map(k => [k,{ type:'string' }])), help:{ type:'boolean', short:'h' } } });
  if (values.help) console.log(usage); else run(values);
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
}
