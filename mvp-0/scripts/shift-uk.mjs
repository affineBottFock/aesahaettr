#!/usr/bin/env node
// 12F.2. One ledger writer. Checkpoint the probe before processing its queue;
// the publication directory and the acknowledgement are separate crash boundaries.
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync,
  renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { check, InventoryIssue, sha256 } from '../civic/atlas-inventory.ts';
import { RECIPROCAL_DELTA_POLICY_V1, runReciprocalDeltaV1 } from '../civic/reciprocal-delta.ts';
import { RESOLVER_RECIPE_V2, SCOPED_LEAD_RECIPE, resolveInquiryWithLocalShards } from '../civic/evidence-package.ts';
import { decodeCarV1 } from '../storage/car.ts';
import { canonicalJson } from '../storage/cid-codec.ts';
import { limits, pinnedAtlas, within } from './shift-atlas.mjs';
import { inventoryScope, checkProbe, sampler } from './shift-coverage.mjs';

const usage = `node scripts/shift-uk.mjs --atlas DIR --pins FILE --out DIR --revision COMMIT
  (--slice ID [--slice ID ...] | --inventory COVERAGE.json --inventory-sha256 HEX --seed TEXT)
  [--resume] [--probe-only] [--stop-after-publish N]
Exit 0 complete, 2 incomplete, 75 injected interruption, 1 invalid run or damaged checkpoint.`;
const project = resolve(import.meta.dirname, '..');
const text = value => canonicalJson(value) + '\n';
const read = path => {
  check(lstatSync(path).isFile(), 'not_regular_file');
  return readFileSync(path);
};
const json = path => JSON.parse(read(path));
const compare = (a, b) => a.inquiryCid < b.inquiryCid ? -1 : a.inquiryCid > b.inquiryCid ? 1 : 0;
const elapsed = start => Math.round(performance.now() - start);
const reason = err => err instanceof InventoryIssue ? err.message : err.code ?? 'invalid_data';
function atomic(path, value) {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, text(value), { flag:'wx' });
  renameSync(tmp, path);
}
function output(atlas, out, resume) {
  let parent = out;
  while (!existsSync(parent)) parent = dirname(parent);
  const target = resolve(realpathSync(parent), relative(parent, out));
  check(!within(atlas, target), 'output_inside_atlas');
  if (!resume) {
    mkdirSync(dirname(target), { recursive:true });
    mkdirSync(target);
  } else check(existsSync(join(target, 'run.json')), 'missing_run');
  for (const name of ['cases','acks']) {
    const path = join(target, name);
    if (!resume) mkdirSync(path);
    check(lstatSync(path).isDirectory(), 'invalid_run_directory');
  }
  return target;
}
function specification(opts, pins) {
  const sources = ['scripts/shift-uk.mjs','scripts/shift-atlas.mjs','scripts/shift-coverage.mjs','scripts/resolve-inquiry.mjs',
    'civic/atlas-inventory.ts','civic/atlas-reader.ts','civic/atlas-types.ts','civic/reciprocal-delta.ts',
    'civic/evidence-package.ts','civic/targeted-omissions.ts','civic/versions.ts','storage/car.ts','storage/cid-codec.ts'];
  const code = Object.fromEntries(sources.map(file => [file, sha256(read(join(project, file)))]));
  return { type:'aesa-uk-shift-v1', revision:opts.revision, code, pins, slices:opts.slice,
    ...(opts.inventory ? { inventorySha256:opts['inventory-sha256'], seed:opts.seed } : {}),
    policy:RECIPROCAL_DELTA_POLICY_V1, recipes:[RESOLVER_RECIPE_V2, SCOPED_LEAD_RECIPE], limits };
}

async function schedule(out, atlas, spec, resume, metrics, inventory) {
  const planPath = join(out, 'plan.json'), runPath = join(out, 'run.json'), rootsPath = join(out, 'roots.json');
  const runId = sha256(canonicalJson(spec));
  if (resume) {
    const run = json(runPath);
    check(run.runId === runId && canonicalJson(run.spec) === canonicalJson(spec), 'different_experiment');
    check(read(rootsPath).equals(Buffer.from(text(atlas.roots))), 'changed_roots');
    if (run.planSha256 !== null) {
      check(sha256(read(planPath)) === run.planSha256, 'changed_probe');
      return { runId, ...json(planPath) };
    }
    check(inventory && lstatSync(join(out,'probes')).isDirectory(), 'missing_probe_checkpoints');
  } else {
    atomic(rootsPath, atlas.roots);
    if (inventory) mkdirSync(join(out,'probes'));
    atomic(runPath, { runId, spec, planSha256:null });
  }
  const probes = [], inquiries = [], sample = new Map();
  for (const sliceId of spec.slices) {
    const expected = inventory?.get(sliceId);
    const path = join(out, 'probes', sha256(sliceId) + '.json');
    let result;
    if (inventory && existsSync(path)) {
      const saved = json(path);
      check(saved.runId === runId && saved.digest === sha256(text(saved.result)) &&
        saved.result.summary.sliceId === sliceId, 'changed_probe_checkpoint');
      result = saved.result;
      checkProbe(result.summary, expected);
    } else {
      try {
        const session = await atlas.load(sliceId);
        check(session.hasSearchIndex(sliceId), 'missing_l1_index');
        const sampling = expected && sampler(spec.seed, sliceId, expected.corpusId);
        const probe = runReciprocalDeltaV1(session, sliceId, {}, sampling?.observe);
        const { elapsedMs, ...summary } = probe.summary;
        metrics.probeMs[sliceId] = elapsedMs;
        if (expected) checkProbe(summary, expected);
        result = { summary, inquiries:probe.inquiries, picks:sampling?.finish(expected.sections) ?? [] };
      } catch (err) {
        probes.push({ sliceId, status:'failed', reason:reason(err), rootSnapshotCid:atlas.roots[sliceId] ?? null });
        console.error(sliceId, err.message);
        continue;
      }
      if (inventory) atomic(path, { runId, digest:sha256(text(result)), result });
    }
    const { summary } = result;
    check(summary.counts.emittedInquiries === result.inquiries.length, 'inquiry_count');
    probes.push({ ...summary, status:summary.truncated ? 'truncated' : 'complete' });
    inquiries.push(...result.inquiries);
    for (const pick of result.picks) {
      const prior = sample.get(pick.key);
      if (!prior || pick.rank < prior.rank) sample.set(pick.key, pick);
    }
    if (inventory && probes.length % 50 === 0) console.error(`Probed ${probes.length}/${spec.slices.length}; ${inquiries.length} inquiries`);
  }
  const plan = { probes, inquiries:inquiries.sort(compare), ...(inventory ? { sample:[...sample.values()] } : {}) };
  atomic(planPath, plan);
  atomic(runPath, { runId, spec, planSha256:sha256(text(plan)) });
  return { runId, ...plan };
}

const files = ['inquiry.json','recipe.json','evidence.car'];
function digest(dir) {
  return Object.fromEntries(files.map(name => [name, sha256(read(join(dir, name)))]));
}
async function publish(out, dir, inquiry, loader) {
  const { carBytes, recipe } = await resolveInquiryWithLocalShards({ inquiry, loader });
  const tmp = mkdtempSync(join(out, '.publishing-'));
  writeFileSync(join(tmp, 'inquiry.json'), text(inquiry));
  writeFileSync(join(tmp, 'recipe.json'), text(recipe));
  writeFileSync(join(tmp, 'evidence.car'), carBytes);
  writeFileSync(join(tmp, 'digests.json'), text(digest(tmp)));
  renameSync(tmp, dir);
}

// The child receives no catalog, shard, resolver state or --out-roots helper.
function replay(dir, rootsPath, metrics) {
  const [inquiry, recipe, car] = files.map(f => join(dir, f));
  const cli = join(project, 'scripts/resolve-inquiry.mjs');
  const allowed = [cli, ...['core','storage','civic','userland','package.json'].map(f => join(project, f)),
    inquiry, recipe, car, rootsPath];
  const start = performance.now();
  const child = spawnSync(process.execPath, ['--permission', ...allowed.map(p => `--allow-fs-read=${p}`), cli,
    'replay','--inquiry',inquiry,'--recipe',recipe,'--car',car,'--roots',rootsPath,'--json'],
    { env:{}, cwd:dir, encoding:'utf8', maxBuffer:16 * 1024 * 1024, timeout:120000 });
  metrics.replays++;
  metrics.replayWallMs += elapsed(start);
  if (child.error) throw child.error;
  if (!child.stdout) {
    console.error(child.stderr);
    throw new InventoryIssue('replay_process_failed');
  }
  const report = JSON.parse(child.stdout);
  metrics.verificationMs += report.metrics.replayElapsedMs;
  delete report.metrics.replayElapsedMs;
  return { report, passed:child.status === 0 && report.inquiryBinding.checked && report.inquiryBinding.matched };
}

function verifyCase(out, dir, inquiry, runId, metrics, blocks, totals) {
  check(lstatSync(dir).isDirectory(), 'invalid_case_directory');
  const hashes = digest(dir);
  check(text(hashes) === read(join(dir, 'digests.json')).toString(), 'damaged_publication');
  check(text(inquiry) === read(join(dir, 'inquiry.json')).toString(), 'different_inquiry');
  const recipe = json(join(dir, 'recipe.json'));
  check([RESOLVER_RECIPE_V2, SCOPED_LEAD_RECIPE].includes(recipe.recipeId), 'different_recipe');
  const ackPath = join(out, 'acks', inquiry.inquiryCid + '.json');
  const ack = { runId, inquiryCid:inquiry.inquiryCid, hashes };
  const acknowledged = existsSync(ackPath);
  if (acknowledged) check(read(ackPath).toString() === text(ack), 'damaged_acknowledgement');
  const { report, passed } = replay(dir, join(out, 'roots.json'), metrics);
  const bytes = read(join(dir, 'evidence.car'));
  const decoded = decodeCarV1(bytes, { verifyHashes:true });
  totals.carBytes += bytes.length;
  totals.recipeBytes += read(join(dir, 'recipe.json')).length;
  totals.naiveBytes += recipe.transferStats.naiveSeparateReceiptBytes;
  for (const block of decoded.blocks) {
    blocks.set(block.cid, block.bytes.length);
    totals.blockOccurrences++;
    totals.payloadBytes += block.bytes.length;
  }
  if (!passed) return { status:'failed', reason:'replay_rejected', report };
  if (!acknowledged) atomic(ackPath, ack);
  return { status:'replayed', outcome:report.inquiryOutcome, hashes, report,
    exceedsInquiryMaxBytes:recipe.transferStats.exceedsInquiryMaxBytes };
}

// Single-host writer election. Publish our claim BEFORE checking for other live
// owners. Concurrent contenders can both decline, but cannot both proceed. A
// killed process leaves an inert claim; never delete another writer's claim.
function claimWriter(out) {
  const path = join(out, `.writer-${process.pid}`);
  writeFileSync(path, '', { flag:'wx' });
  const release = () => unlinkSync(path);
  try {
    for (const name of readdirSync(out)) {
      const match = /^\.writer-(\d+)$/.exec(name);
      if (!match || Number(match[1]) === process.pid) continue;
      try { process.kill(Number(match[1]), 0); }
      catch (err) { if (err.code === 'ESRCH') continue; throw err; }
      throw Error('active_writer');
    }
    return release;
  } catch (err) { release(); throw err; }
}

function footprint(dir) {
  const totals = { bytes:0, allocatedBytes:0 };
  for (const name of readdirSync(dir, { recursive:true })) {
    if (name.startsWith('.publishing-')) continue; // Never count an abandoned staging tree as published evidence.
    const stat = lstatSync(join(dir, name));
    if (stat.isFile() && name !== 'resources.json' && !name.startsWith('.writer-')) {
      totals.bytes += stat.size;
      totals.allocatedBytes += stat.blocks * 512;
    }
  }
  return totals;
}
async function shift(opts) {
  const start = performance.now();
  const stop = Number(opts['stop-after-publish'] ?? 0);
  if (!opts.atlas || !opts.pins || !opts.out || !/^[a-f0-9]{7,64}$/.test(opts.revision ?? '') ||
    (opts.inventory ? (opts.slice || !opts.seed || !opts['inventory-sha256']) :
      (!opts.slice?.length || opts.seed || opts['inventory-sha256'] || new Set(opts.slice).size !== opts.slice.length)) ||
    !Number.isSafeInteger(stop) || stop < 0 || (opts['stop-after-publish'] && (!stop || opts['probe-only']))) throw Error(usage);
  const base = realpathSync(opts.atlas);
  const pins = json(opts.pins);
  const atlas = pinnedAtlas(base, pins);
  const inventory = opts.inventory && inventoryScope(atlas, read(opts.inventory), opts['inventory-sha256']);
  if (inventory) opts.slice = [...inventory.keys()].sort();
  const spec = specification(opts, pins);
  const out = output(base, resolve(opts.out), opts.resume);
  const release = claimWriter(out);
  const metrics = { resumed:!!opts.resume, probeMs:{}, published:0, recovered:0, rechecked:0,
    replays:0, replayWallMs:0, verificationMs:0, cache:atlas.stats };
  try {
    const { runId, probes, inquiries } = await schedule(out, atlas, spec, opts.resume, metrics, inventory);
    metrics.runId = runId;
    if (opts['probe-only']) {
      const incomplete = probes.filter(p => p.status !== 'complete');
      console.log(canonicalJson({ runId, phase:'probe', slices:probes.length, scheduled:inquiries.length, incomplete }));
      if (incomplete.length) process.exitCode = 2;
      return;
    }
    const rows = [], blocks = new Map(), outcomes = {}, seen = new Set();
    const totals = { carBytes:0, recipeBytes:0, naiveBytes:0, blockOccurrences:0, payloadBytes:0 };
    for (const inquiry of inquiries) {
      const { inquiryCid, inputs } = inquiry;
      check(/^baguqee[a-z2-7]{54}$/.test(inquiryCid) && !seen.has(inquiryCid), 'invalid_or_duplicate_inquiry');
      seen.add(inquiryCid);
      const dir = join(out, 'cases', inquiryCid);
      const row = { inquiryCid, sliceId:inputs.sliceId, subjects:[inputs.sectionA.canonicalUri, inputs.sectionB.canonicalUri] };
      rows.push(row);
      let stage = 'resolve';
      try {
        if (!existsSync(dir)) {
          await publish(out, dir, inquiry, atlas.loader);
          if (++metrics.published === stop) {
            console.log(canonicalJson({ runId, interruptedBeforeAck:inquiryCid }));
            process.exitCode = 75;
            return;
          }
        } else if (existsSync(join(out, 'acks', inquiryCid + '.json'))) metrics.rechecked++;
        else metrics.recovered++;
        stage = 'replay';
        Object.assign(row, verifyCase(out, dir, inquiry, runId, metrics, blocks, totals));
        if (row.outcome) outcomes[row.outcome] = (outcomes[row.outcome] ?? 0) + 1;
      } catch (err) {
        Object.assign(row, { status:'failed', stage, reason:reason(err) });
        console.error(inquiryCid, err.message);
      }
    }
    const failed = rows.filter(row => row.status === 'failed').length;
    const complete = !failed && probes.every(p => p.status === 'complete');
    const slices = probes.map(p => {
      const cases = rows.filter(r => r.sliceId === p.sliceId);
      return { sliceId:p.sliceId, status:p.status, reason:p.reason, scheduled:cases.length,
        failed:cases.filter(r => r.status === 'failed').length,
        outcomes:Object.fromEntries(Object.keys(outcomes).map(k => [k, cases.filter(r => r.outcome === k).length])) };
    });
    const coverage = { runId, complete, probes, scheduled:rows.length, failed, outcomes,
      rows:rows.map(({ report, ...row }) => row) };
    const findings = { runId, rows };
    const report = { runId, complete, slices, scheduled:rows.length, failed, outcomes, ...totals,
      uniqueBlocks:blocks.size, uniquePayloadBytes:Array.from(blocks.values()).reduce((a,b) => a+b, 0),
      coverageSha256:sha256(text(coverage)), findingsSha256:sha256(text(findings)) };
    atomic(join(out, 'coverage.json'), coverage);
    atomic(join(out, 'findings.json'), findings);
    atomic(join(out, 'report.json'), report);
    console.log(canonicalJson(report));
    if (!complete) process.exitCode = 2;
  } finally {
    try {
      if (metrics.runId) {
        const path = join(out, 'resources.json');
        const prior = existsSync(path) ? json(path) : [];
        atomic(path, [...prior, { ...metrics, verificationMs:Math.round(metrics.verificationMs * 100) / 100,
          disk:footprint(out), elapsedMs:elapsed(start), writerMaxRSSKiB:process.resourceUsage().maxRSS }]);
      }
    } finally { release(); }
  }
}
try {
  const names = ['atlas','out','pins','revision','stop-after-publish','inventory','inventory-sha256','seed'];
  const { values } = parseArgs({ options:{ ...Object.fromEntries(names.map(k => [k,{ type:'string' }])),
    slice:{ type:'string', multiple:true }, 'probe-only':{ type:'boolean' }, resume:{ type:'boolean' }, help:{ type:'boolean', short:'h' } } });
  if (values.help) console.log(usage); else await shift(values);
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
}
