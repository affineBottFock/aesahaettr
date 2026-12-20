#!/usr/bin/env node
// Rebuild the public mini-fixture handoff, then time only in-memory offline replay.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { cpus, tmpdir, release } from 'node:os';
import { join } from 'node:path';
import { verifyAndReplayEvidencePackageOffline } from '../civic/evidence-package.ts';
import { decodeCarV1 } from '../storage/car.ts';

const root = new URL('../', import.meta.url);
const atlas = 'fixtures/chronoscope-uk-mini';
const subject = 'ukpga/1998/46#section-57';
const samples = 7;
const cli = (...args) => execFileSync(process.execPath, args, { cwd: root });
const json = file => JSON.parse(readFileSync(file, 'utf8'));

async function measure(car, recipeFile, common) {
  const carBytes = readFileSync(car);
  const recipe = json(recipeFile);
  const input = { ...common, carBytes, recipe };
  const ms = [];
  for (let i = 0; i <= samples; i++) {
    const start = performance.now();
    const r = await verifyAndReplayEvidencePackageOffline(input);
    const elapsed = performance.now() - start;
    if (i !== 0) ms.push(elapsed);
    assert.ok(r.inquiryBinding.checked && r.inquiryBinding.matched);
    assert.equal(r.inquiryOutcome, 'discrepancy_found');
    assert.ok(r.allProvisionsVerified && r.allExactQuotesVerified && r.allDiscrepanciesReproduced);
    assert.deepEqual([r.verifiedProvisions.length, r.exactTextChecks.length, r.discrepancyChecks.length,
      r.inferredSequenceCount, r.missingPremises.length], [8, 7, 1, 1, 1]);
    assert.equal(r.metrics.carBytesRead, carBytes.length);
  }
  return {
    carBytes: carBytes.length, recipeBytes: statSync(recipeFile).size,
    blocks: decodeCarV1(carBytes).blocks.length, naiveReceiptBytes: recipe.transferStats.naiveSeparateReceiptBytes,
    medianMs: ms.toSorted((a, b) => a - b)[Math.floor(ms.length / 2)], samplesMs: ms,
  };
}

const dir = mkdtempSync(join(tmpdir(), 'aesa-replay-'));
try {
  const inquiry = join(dir, 'inquiry.jsonl');
  const local = join(dir, 'scotland.car');
  cli('scripts/probe-parallels.mjs', '--atlas', `${atlas}/ukpga`, '--slice', 'ukpga-1998',
    '--inquiries-out', inquiry, '--summary-only');
  cli('scripts/query-uk.mjs', 'receipt', subject, '--atlas', `${atlas}/ukpga`, '--variant', 'enacted', '--out', local, '--json');
  const resolve = ['scripts/resolve-inquiry.mjs', 'resolve', '--atlas', atlas, '--inquiry', inquiry, '--subject-uri', subject];
  const fullCar = join(dir, 'full.car'), deltaCar = join(dir, 'delta.car');
  const fullRecipe = join(dir, 'full.json'), deltaRecipe = join(dir, 'delta.json');
  cli(...resolve, '--out-car', fullCar, '--out-recipe', fullRecipe);
  cli(...resolve, '--have-car', local, '--out-delta-car', deltaCar, '--out-recipe', deltaRecipe);
  // This fixture emits exactly one inquiry. Never substitute the recipe's own inputs.
  const inputs = { expectedInquiry: json(inquiry), expectedSliceRoots: json(new URL(`${atlas}/pinned-roots.json`, root)) };
  const full = await measure(fullCar, fullRecipe, inputs);
  const localBlocks = new Map(decodeCarV1(readFileSync(local)).blocks.map(b => [b.cid, b]));
  const delta = await measure(deltaCar, deltaRecipe, { ...inputs, localBlocks });
  // The standalone receipt includes an optional display anchor. Count only
  // blocks actually reused and check the delta is precisely the complement.
  const fullCids = decodeCarV1(readFileSync(fullCar)).blocks.map(b => b.cid);
  const reused = fullCids.filter(cid => localBlocks.has(cid));
  assert.deepEqual(decodeCarV1(readFileSync(deltaCar)).blocks.map(b => b.cid).sort(),
    fullCids.filter(cid => !localBlocks.has(cid)).sort());
  assert.deepEqual([full.blocks, delta.blocks, reused.length], [22, 17, 5]);
  assert.ok(delta.carBytes < full.carBytes && full.carBytes < full.naiveReceiptBytes);
  console.log(JSON.stringify({
    fixture: 'chronoscope-uk-mini', inquiryCid: inputs.expectedInquiry.inquiryCid,
    environment: { node: process.version, platform: process.platform, kernel: release(), arch: process.arch, cpu: cpus()[0]?.model },
    warmupsPerCase: 1, inquiryBytes: statSync(inquiry).size, receiverCarBytes: statSync(local).size,
    receiverBlocks: localBlocks.size, reusedBlocks: reused.length,
    full, delta, processPeakRssKiB: process.resourceUsage().maxRSS,
  }, null, 2));
} finally {
  rmSync(dir, { recursive: true, force: true });
}
