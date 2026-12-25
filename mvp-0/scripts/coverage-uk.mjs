#!/usr/bin/env node
// Aggregate the pinned within-slice run without creating an atlas-sized inbox.
// Only one page of case details lives in the witness planner at a time.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { check, sha256 } from '../civic/atlas-inventory.ts';
import { canonicalJson } from '../storage/cid-codec.ts';
import { decodeCarV1 } from '../storage/car.ts';
import { RECIPROCAL_DELTA_POLICY_V1 } from '../civic/reciprocal-delta.ts';
import { CIVIC_BLOCK_TYPES } from '../civic/atlas-types.ts';
import { pinnedReadings } from './dated-readings.mjs';
import { computeDagJsonCid as cid } from '../chronoscope/observer.ts';
import { checkProbe } from './shift-coverage.mjs';
import { plan } from './needs-uk.mjs';

const usage = `node scripts/coverage-uk.mjs --shift DIR --inventory COVERAGE.json --inventory-sha256 HEX
  [--manifest FILE --manifest-sha256 HEX]
Emit canonical JSON. Exit 2 for incomplete work (including a probe-only checkpoint), 1 for inconsistent inputs.`;
const read = file => JSON.parse(readFileSync(file));
const same = (left, right) => canonicalJson(left) === canonicalJson(right);
function add(into, counts) {
  for (const [key, n] of Object.entries(counts)) into[key] = (into[key] ?? 0) + n;
}
function bucket() {
  return { probes:{}, outcomes:{}, scheduled:0, replayed:0, pending:0, resolveFailed:0, replayFailed:0,
    overInquiryBytes:0, withRule:0, withoutRule:0, subscriptions:0, searches:0, missingIndexes:0,
    welshPathChanges:{ neither:0, one:0, both:0, unknown:0 }, flaggedOutcomes:{} };
}

// A source-path change is a comparability warning, not language detection or
// a claim that the text is unchanged. Do not alter selection or outcomes.
export function welshPathChanges(provisions, source) {
  let changes = 0;
  for (const side of ['a','b']) {
    const markers = [];
    for (const variant of ['enacted','revised']) {
      const claims = provisions.filter(p => p.role === `subject_${side}_${variant}`);
      if (claims.length !== 1 || claims[0].variant !== variant) return 'unknown';
      const url = URL.parse(source(claims[0].bundleCid));
      if (!url || !['http:','https:'].includes(url.protocol)) return 'unknown';
      markers.push(url.pathname.includes('/welsh/'));
    }
    if (markers[0] !== markers[1]) changes++;
  }
  return ['neither','one','both'][changes];
}

function sourceCheck(recipe, car, cache) {
  const { blocks } = decodeCarV1(car, { verifyHashes:true });
  return welshPathChanges(recipe.provisions, id => {
    const block = blocks.find(b => b.cid === id);
    check(block, 'missing_subject_bundle');
    if (!cache.has(id)) {
      const bundle = JSON.parse(block.bytes);
      check(bundle.type === CIVIC_BLOCK_TYPES.ACT_BUNDLE, 'invalid_subject_bundle');
      cache.set(id, bundle.provenance?.sourceUrl);
    }
    return cache.get(id);
  });
}

export async function coverage(opts, onPage) {
  if (!opts.shift || !opts.inventory || !opts['inventory-sha256'] || !!opts.manifest !== !!opts['manifest-sha256']) throw Error(usage);
  if (opts.manifest) pinnedReadings(opts.manifest, opts['manifest-sha256']);
  const path = name => join(opts.shift, name);
  const inventory = readFileSync(opts.inventory);
  const ledger = JSON.parse(inventory);
  const { runId, spec, planSha256 } = read(path('run.json'));
  check(spec.inventorySha256 === opts['inventory-sha256'] && sha256(inventory) === spec.inventorySha256 &&
    ledger.complete && ledger.type === 'aesa-atlas-coverage-v1', 'wrong_inventory');
  check(spec.policy === RECIPROCAL_DELTA_POLICY_V1 && sha256(canonicalJson(spec)) === runId &&
    sha256(readFileSync(path('plan.json'))) === planSha256, 'changed_plan');
  const { probes, inquiries, sample } = read(path('plan.json'));
  const slices = ledger.rows.filter(r => r.unit === 'slice');
  const byId = new Map(slices.map(s => [s.sliceId, s]));
  const roots = Object.fromEntries(slices.map(s => [s.sliceId, s.root]));
  check(same(roots, read(path('roots.json'))) && byId.size === slices.length &&
    same(Object.keys(roots).sort(), spec.slices) && same(probes.map(p => p.sliceId), spec.slices), 'slice_membership');
  const corpora = new Map(ledger.rows.filter(r => r.unit === 'corpus').map(r => [r.corpusId,
    { corpusId:r.corpusId, inventory:r.measured, ...bucket() }]));
  const problems = [], scheduled = new Map();
  for (const p of probes) {
    const expected = byId.get(p.sliceId);
    check(p.rootSnapshotCid === expected.root, 'different_slice_root');
    if (p.status !== 'complete') problems.push({ sliceId:p.sliceId, status:p.status, reason:p.reason ?? p.stopReason });
    if (p.status === 'failed') {
      if (p.reason === 'missing_l1_index') corpora.get(expected.corpusId).missingIndexes++;
      continue;
    }
    checkProbe(p, expected);
    // Count searches by their mutually exclusive results, not by eligibility.
    corpora.get(p.corpusId).searches += p.counts.noExternalHit + p.counts.externalNotMutual + 2 * p.counts.mutualPairs;
    check(p.policyId === spec.policy && p.truncated === (p.status === 'truncated'), 'different_probe');
    add(corpora.get(p.corpusId).probes, p.counts);
    scheduled.set(p.sliceId, p.counts.emittedInquiries);
  }
  const queue = new Map();
  for (const { inquiryCid, ...body } of inquiries) {
    const { sliceId, corpusId, rootSnapshotCid } = body.inputs;
    check(cid(body) === inquiryCid && !queue.has(inquiryCid) && scheduled.get(sliceId) > 0 &&
      rootSnapshotCid === roots[sliceId] && corpusId === byId.get(sliceId).corpusId && body.policyId === spec.policy, 'unbound_inquiry');
    scheduled.set(sliceId, scheduled.get(sliceId) - 1);
    queue.set(inquiryCid, body);
    corpora.get(corpusId).scheduled++;
  }
  check([...scheduled.values()].every(n => n === 0), 'omitted_inquiries');
  let shift = null;
  try { shift = read(path('report.json')); } catch (err) { if (err.code !== 'ENOENT') throw err; }
  const groups = new Map(), failed = [], sourceCache = new Map();
  const flagged = [];
  if (shift) {
    const bytes = readFileSync(path('coverage.json'));
    const work = JSON.parse(bytes);
    const findingBytes = readFileSync(path('findings.json'));
    const findings = JSON.parse(findingBytes);
    check(shift.runId === runId && work.runId === runId && findings.runId === runId && sha256(bytes) === shift.coverageSha256 &&
      sha256(findingBytes) === shift.findingsSha256 && same(work.probes, probes) &&
      work.scheduled === queue.size && shift.scheduled === queue.size &&
      same(work.rows.map(r => r.inquiryCid), [...queue.keys()]) &&
      same(findings.rows.map(({ report, ...row }) => row), work.rows), 'case_membership');
    const bySlice = Object.groupBy(work.rows, row => row.sliceId);
    check(same(shift.slices, probes.map(p => {
      const cases = bySlice[p.sliceId] ?? [];
      const outcomes = Object.fromEntries(Object.keys(shift.outcomes).map(k => [k,0]));
      for (const row of cases) if (row.outcome) add(outcomes, { [row.outcome]:1 });
      return { sliceId:p.sliceId, status:p.status, reason:p.reason, scheduled:cases.length,
        failed:cases.filter(row => row.status === 'failed').length, outcomes };
    })), 'slice_outcomes');
    check(work.complete === shift.complete && work.failed === shift.failed && same(work.outcomes,shift.outcomes), 'report_mismatch');
    for (let start = 0; start < work.rows.length; start += 32) {
      const ids = [], outcomes = new Map();
      for (const row of work.rows.slice(start, start + 32)) {
        const id = row.inquiryCid, question = queue.get(id);
        const corpus = corpora.get(question.inputs.corpusId);
        check(row.sliceId === question.inputs.sliceId, 'different_case_slice');
        if (row.status === 'failed') {
          if (row.stage === 'resolve') corpus.resolveFailed++; else corpus.replayFailed++;
          failed.push({ inquiryCid:id, reason:row.reason, stage:row.stage ?? 'replay' });
          continue;
        }
        check(row.status === 'replayed' && same(read(path(`acks/${id}.json`)), { runId, inquiryCid:id, hashes:row.hashes }), 'missing_ack');
        const verified = file => {
          const bytes = readFileSync(path(`cases/${id}/${file}`));
          check(sha256(bytes) === row.hashes[file], 'changed_case');
          return bytes;
        };
        check(same(JSON.parse(verified('inquiry.json')), { inquiryCid:id, ...question }), 'changed_question');
        const recipe = JSON.parse(verified('recipe.json')), car = verified('evidence.car');
        const marker = sourceCheck(recipe, car, sourceCache);
        corpus.welshPathChanges[marker]++;
        if (marker !== 'neither') {
          flagged.push({ inquiryCid:id, marker });
          add(corpus.flaggedOutcomes, { [row.outcome]:1 });
        }
        const over = question.limits.maxBytes > 0 && car.length > question.limits.maxBytes;
        check(row.exceedsInquiryMaxBytes === over, 'different_byte_limit');
        if (over) corpus.overInquiryBytes++;
        ids.push(id);
        outcomes.set(id, row.outcome);
      }
      if (!ids.length) continue;
      const page = await plan({ ...opts, roots:path('roots.json'), case:ids, retire:[], return:[] });
      for (const c of page.selection) {
        check(outcomes.get(c.inquiryCid) === c.outcome, 'changed_outcome');
        const corpus = corpora.get(queue.get(c.inquiryCid).inputs.corpusId);
        corpus.replayed++;
        corpus[c.ruleApplied ? 'withRule' : 'withoutRule']++;
        add(corpus.outcomes, { [c.outcome]:1 });
      }
      for (const row of page.rows) {
        const prior = groups.get(row.id);
        check(!prior || (prior.status === row.status && same(prior.blockCids, row.blockCids)), 'different_holdings');
        groups.set(row.id, { status:row.status, kind:row.need.kind, blockCids:row.blockCids });
        for (const sub of row.subscribers) corpora.get(sub.origin.corpusId).subscriptions++;
      }
      onPage?.(page);
    }
  }
  const totals = bucket();
  for (const corpus of corpora.values()) {
    if (!shift) corpus.pending = corpus.scheduled;
    check(corpus.scheduled === corpus.replayed + corpus.resolveFailed + corpus.replayFailed + corpus.pending, 'unaccounted_case');
    for (const k of Object.keys(totals)) {
      if (typeof totals[k] === 'number') totals[k] += corpus[k]; else add(totals[k], corpus[k]);
    }
  }
  if (shift) check(shift.failed === failed.length && same(shift.outcomes, totals.outcomes) &&
    shift.complete === (!failed.length && !problems.length), 'outcome_totals');
  const witnesses = { observed:0, compare:0, pending:0, discovery:0, discover_instrument:0, discover_edition:0 };
  for (const { status, kind } of groups.values()) {
    witnesses[status]++;
    if (status === 'discovery') witnesses[kind]++;
  }
  const complete = !!shift?.complete && !failed.length && !problems.length;
  const readers = ['scripts/coverage-uk.mjs','scripts/needs-uk.mjs','scripts/dated-readings.mjs','civic/acquisition.ts',
    'view/sky-clml.js','chronoscope/witness.ts','chronoscope/observer.ts'];
  const code = Object.fromEntries(readers.map(file => [file, sha256(readFileSync(new URL('../' + file, import.meta.url)))]));
  return { type:'aesa-uk-within-coverage-v1', runId, code, planSha256, inventorySha256:spec.inventorySha256,
    manifestSha256:opts['manifest-sha256'] ?? null, complete, phase:shift ? 'replay' : 'probe',
    coverageSha256:shift?.coverageSha256 ?? null, seed:spec.seed, sampleSize:sample.length,
    inventory:ledger.measured, totals, witnesses, problems, failed, flagged, corpora:[...corpora.values()] };
}

if (import.meta.main) try {
  const names = ['shift','inventory','inventory-sha256','manifest','manifest-sha256'];
  const { values } = parseArgs({ options:{ ...Object.fromEntries(names.map(k => [k,{ type:'string' }])), help:{ type:'boolean', short:'h' } } });
  if (values.help) console.log(usage);
  else {
    const report = await coverage(values);
    console.log(canonicalJson(report));
    if (!report.complete) process.exitCode = 2;
  }
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
}
