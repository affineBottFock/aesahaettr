#!/usr/bin/env node
// Release-specific projection: never substitute another shift behind this narrative.
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';
import { check, sha256 } from '../civic/atlas-inventory.ts';
import { canonicalJson } from '../storage/cid-codec.ts';
import { coverage } from './coverage-uk.mjs';
import { datedManifest, datedPin, examples, replayReceipts } from './replay-audit.mjs';
import { render } from './audit-report.mjs';

const frozen = {
  inventory:'270ca870901f8b59280e1364c9f1d38cc81688dec6d1ae92866f931116db07d9',
  runId:'a9399fdb737324310742a3833a61ca1475b91cfeaf977ab34d3333f08cfbc39c',
  plan:'063b99ee4af1e0bd25497d0f25b9a43442cec2d3a22f603868c3f81f90e7421b',
  coverage:'2f818bdda1a719a8aadf34f7b6365c226bd803776d79a8b6b7775196520345f7',
  findings:'2e6c9cd5838ab94b695abd4c45f297fbf4c1e6d33ade9911970c65f623e48e7e',
};
const usage = 'node scripts/audit-uk.mjs --inventory COVERAGE.json --shift DIR --out NEW_DIR';
const line = obj => canonicalJson(obj) + '\n';
const lines = rows => rows.map(line).join('');
function gzipDeterministic(bytes) {
  const out = gzipSync(bytes, { level: 9 });
  out[4] = out[5] = out[6] = out[7] = 0;
  out[9] = 255;
  return out;
}
function pinned(file, digest) {
  const bytes = readFileSync(file);
  check(sha256(bytes) === digest, 'wrong_frozen_input: ' + file);
  return JSON.parse(bytes);
}

export async function generate({ inventory, shift, out }) {
  if (!inventory || !shift || !out) throw Error(usage);
  check(!existsSync(out), 'output_already_exists');
  const ledger = pinned(inventory, frozen.inventory);
  const work = pinned(join(shift,'coverage.json'), frozen.coverage);
  const schedule = pinned(join(shift,'plan.json'), frozen.plan);
  const findings = pinned(join(shift,'findings.json'), frozen.findings);
  check(work.complete && work.runId === frozen.runId && findings.runId === frozen.runId, 'incomplete_shift');
  const needs = new Map();
  const summary = await coverage({ inventory, shift, 'inventory-sha256':frozen.inventory,
    manifest:datedManifest, 'manifest-sha256':datedPin }, page => {
    for (const { id, status, need, subscribers } of page.rows) {
      if (!needs.has(id)) needs.set(id, { id, status, need, inquiries:[] });
      for (const sub of subscribers) needs.get(id).inquiries.push(sub.origin.inquiryCid);
    }
  });
  check(summary.complete && summary.runId === frozen.runId && summary.planSha256 === frozen.plan &&
    summary.coverageSha256 === frozen.coverage, 'wrong_shift');
  const { totals, witnesses, corpora, seed, sampleSize, code } = summary;
  const markers = new Map(summary.flagged.map(f => [f.inquiryCid, f.marker]));
  const cases = work.rows.map(({ inquiryCid, sliceId, subjects, outcome, exceedsInquiryMaxBytes }, i) => ({
    inquiryCid, sliceId, subjects, outcome, exceedsInquiryMaxBytes, packageCid:findings.rows[i].report.packageCid,
    welshPathChange:markers.get(inquiryCid) ?? 'neither', questionKind:schedule.inquiries[i].questionKind,
  }));
  const inventorySlices = ledger.rows.filter(r => r.unit === 'slice');
  const roots = Object.fromEntries(inventorySlices.map(r => [r.sliceId,r.root]));
  const slices = work.probes.map(({ sliceId, corpusId, counts }) => ({ sliceId, corpusId, root:roots[sliceId], counts }));
  const exceptions = {
    repeated:inventorySlices.flatMap(r => r.repeated.map(ref => ({ sliceId:r.sliceId, ...ref }))),
    ambiguous:work.probes.flatMap(p => p.ambiguousReferences.map(ref => ({ sliceId:p.sliceId, ...ref }))),
    noEligibleQuery:slices.filter(s => !s.counts.eligibleQueries).map(s => s.sliceId),
    flagged:summary.flagged, overInquiryBytes:cases.filter(c => c.exceedsInquiryMaxBytes).map(c => c.inquiryCid),
    needs:[...needs.values()], problems:summary.problems, failed:summary.failed,
  };
  const counts = { type:'aesa-uk-audit-2026-12-15-v1', frozen, policy:schedule.probes[0].policyId,
    limits:schedule.probes[0].limits, seed, sampleSize, code, datedPin, inventory:ledger.measured,
    kinds:ledger.kinds, totals, witnesses, corpora, examples };
  const files = new Map([
    ['counts.json', JSON.stringify(counts,null,2) + '\n'], ['exceptions.json',line(exceptions)],
    ['cases.jsonl',lines(cases)], ['slices.jsonl',lines(slices)], ['sample.jsonl',lines(schedule.sample)],
  ]);
  const selectedRoots = {};
  for (const id of Object.values(examples)) {
    const row = work.rows.find(r => r.inquiryCid === id);
    check(row && !row.exceedsInquiryMaxBytes, 'not_releasable');
    for (const file of ['inquiry.json','recipe.json','evidence.car']) {
      const bytes = readFileSync(join(shift,'cases',id,file));
      check(sha256(bytes) === row.hashes[file], 'changed_receipt');
      if (file === 'evidence.car') {
        files.set(`receipts/${id}/evidence.car.gz`, gzipDeterministic(bytes));
      } else {
        files.set(`receipts/${id}/${file}`, bytes);
      }
      if (file === 'recipe.json') for (const key of Object.keys(JSON.parse(bytes).sliceRoots)) {
        check(Object.hasOwn(roots,key), 'missing_inventory_root');
        selectedRoots[key] = roots[key];
      }
    }
  }
  files.set('receipts/roots.json',line(selectedRoots));
  for (const bytes of files.values()) check(!/\/home\/|\/Users\/|file:\/\/|\/prose\/|\.headers\.txt|\.cursor\/|\.grok\//i.test(bytes.toString()), 'private_metadata');
  // Write the report last. No incomplete replay can produce a publication page.
  mkdirSync(out);
  mkdirSync(join(out,'receipts'));
  for (const id of Object.values(examples)) mkdirSync(join(out,'receipts',id));
  for (const [name,bytes] of files) writeFileSync(join(out,name),bytes,{ flag:'wx' });
  const readings = await replayReceipts(out);
  files.set('receipts/readings.json',JSON.stringify(readings,null,2) + '\n');
  files.set('report.md',render(counts,exceptions));
  for (const name of ['receipts/readings.json','report.md']) writeFileSync(join(out,name),files.get(name),{ flag:'wx' });
  const sums = [...files.keys()].sort().map(name => `${sha256(files.get(name))}  ${name}\n`).join('');
  writeFileSync(join(out,'SHA256SUMS'),sums,{ flag:'wx' });
  return { runId:frozen.runId, cases:cases.length, slices:slices.length, files:files.size, sha256:sha256(sums) };
}

if (import.meta.main) try {
  const { values } = parseArgs({ options:{ inventory:{type:'string'}, shift:{type:'string'}, out:{type:'string'}, help:{type:'boolean'} } });
  console.log(values.help ? usage : await generate(values));
} catch (err) { console.error(err.message); process.exitCode = 1; }
