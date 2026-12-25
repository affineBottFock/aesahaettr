#!/usr/bin/env node
/**
 * Finite experiment, not a general legal reasoner. Run from the package directory:
 *   node scripts/probe-distinction.mjs [--json]
 * The source atlas prepares pinned receipts. Probes see only the Markdown of
 * selected receipts, never variant metadata, sibling CIDs or the whole atlas.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CivicAtlasSession } from '../civic/atlas-reader.ts';
import { normalizeSectionMarkdownV1 } from '../civic/compare.ts';
import { buildDeduplicatedEvidenceCar, encodeMultiRootCarV1 } from '../civic/evidence-package.ts';
import { verifySectionReceiptCar } from '../civic/receipt.ts';
import { targetedOmissions, scheduleUri } from '../civic/targeted-omissions.ts';
import { decodeCarV1 } from '../storage/car.ts';

const read = name => readFileSync(new URL(`../fixtures/chronoscope-uk-mini/${name}`, import.meta.url));
const pins = JSON.parse(read('pinned-roots.json'));
const sessions = new Map();
for (const [slice, root] of Object.entries(pins)) {
  const corpus = slice.split('-')[0];
  if (!sessions.has(corpus)) {
    sessions.set(corpus, await CivicAtlasSession.fromIndexCarBytes(read(`${corpus}/uk-${corpus}-index.car`)));
  }
  const session = sessions.get(corpus);
  assert.equal(session.getSliceDescriptor(slice).rootSnapshotCid, root);
  await session.loadSliceCarBytes(slice, read(`${corpus}/slices/${slice}.car`));
}

// Same minimal block chains as the offline resolver (no optional display anchor).
function receipt(canonicalUri, variant, role) {
  const session = sessions.get(canonicalUri.split('/')[0]);
  const entry = { session, canonicalUri, variant, role };
  const { carBytes, allBlocks } = buildDeduplicatedEvidenceCar([entry]);
  const [type, year] = canonicalUri.split('/');
  const expected = { canonicalUri, variant, rootSnapshotCid: pins[`${type}-${year}`] };
  const verified = verifySectionReceiptCar(carBytes, expected);
  return { entry, expected, blocks: allBlocks, text: verified.section.markdown };
}

// One CAR per request, including framing and the requested roots. No request
// for locally complete chains. Count transfer, not disk I/O, CPU or discovery.
function transfer(wanted, held = []) {
  const have = new Set(held.flatMap(r => r.blocks.map(b => b.cid)));
  const blocks = wanted.flatMap(r => r.blocks).filter(b => !have.has(b.cid));
  if (!blocks.length) return 0;
  return encodeMultiRootCarV1(wanted.map(r => r.expected.rootSnapshotCid), blocks).byteLength;
}

function pair(uri, subject = 'a') {
  return ['enacted', 'revised'].map(v => receipt(uri, v, `subject_${subject}_${v}`));
}
const scotland = pair('ukpga/1998/46#section-57');
const ni = pair('ukpga/1998/47#section-24', 'b');
const schedule = pair('ukpga/2018/16#schedule-3');
const comparisons = [pair('ukpga/1998/42#section-11'), pair('ukpga/1998/42#section-6'),
  scotland, ni, pair('ukpga/2018/16#section-25'), schedule];

// The observer initially gets one Boolean (normalized equality), not the two
// summaries, which would disclose subject identity. Ground truth: UTF-8 bytes.
function normalized(text) {
  const { headingText, normalizedBody, omissionMarkerCount } = normalizeSectionMarkdownV1(text);
  return JSON.stringify([headingText, normalizedBody, omissionMarkerCount]);
}
const dot = text => text.split('\n', 1)[0].endsWith('.');
const omissions = text => normalizeSectionMarkdownV1(text).omissionMarkerCount;
const pairs = comparisons.map(([en, rev]) => {
  const a = Buffer.from(en.text), b = Buffer.from(rev.text);
  const rawEqual = a.equals(b);
  let offset = 0;
  while (offset < a.length && a[offset] === b[offset]) offset++;
  const extra = transfer([rev], [en]);
  if (!extra) {
    // Zero transport is not zero verification: reassemble and verify the second path.
    // The verifier rejects extraneous blocks. Remove the enacted-only bundle
    // using the enacted receipt itself, not a list of the desired revised CIDs.
    const root = en.expected.rootSnapshotCid;
    const enacted = verifySectionReceiptCar(encodeMultiRootCarV1([root], en.blocks), en.expected);
    const car = encodeMultiRootCarV1([root], en.blocks.filter(b => b.cid !== enacted.bundleCid));
    const revised = verifySectionReceiptCar(car, { ...en.expected, variant: 'revised' });
    assert.equal(revised.sectionBlockCid, enacted.sectionBlockCid);
    assert.equal(revised.section.markdown, rev.text);
  }
  return {
    uri: en.expected.canonicalUri, normalizedEqual: normalized(en.text) === normalized(rev.text), rawEqual,
    sameHeadingStop: dot(en.text) === dot(rev.text), lengths: [a.length, b.length],
    firstDifference: rawEqual ? null : { offset, enacted: a[offset] ?? null, revised: b[offset] ?? null },
    coldBytes: transfer([en, rev]), afterEnactedBytes: extra, afterRevisedBytes: transfer([en], [rev]),
  };
});

// Out-of-sample control, NOT evidence: change one interior space to a tab.
// The normalized texts, lengths and heading punctuation all survive the edit.
const original = comparisons[0][1].text;
const modified = original.replace('a Convention', 'a\tConvention');
const control = {
  normalizedEqual: normalized(original) === normalized(modified),
  sameLength: Buffer.byteLength(original) === Buffer.byteLength(modified),
  sameHeadingStop: dot(original) === dot(modified),
  rawEqual: Buffer.from(original).equals(Buffer.from(modified)),
};
assert.deepEqual(control, { normalizedEqual: true, sameLength: true, sameHeadingStop: true, rawEqual: false });

// Eight actual receipts. No imaginary intermediate version is a lattice dimension.
const [S0, S1] = scotland, [N0, N1] = ni;
const order = n => receipt(`uksi/2011/1043#article-${n}`, 'revised', 'candidate_explanation');
const evidence = { S0, S1, N0, N1, M: schedule[0], A2: order(2), A3: order(3), A6: order(6) };
const keys = Object.keys(evidence);
const selected = mask => keys.filter((_, i) => mask & (1 << i));
const receipts = mask => selected(mask).map(k => evidence[k]);
const check = (text, phrase) => text === undefined ? null : text.includes(phrase);
const every = (...xs) => xs.includes(false) ? false : xs.includes(null) ? null : true;
const either = (...xs) => xs.includes(true) ? true : xs.includes(null) ? null : false;
const not = x => x === null ? null : !x;
const community = text => check(text, 'Community law');
function probe({ S0, S1, N0, N1, M, A2, A3, A6 }) {
  const scot = every(community(S0), not(community(S1)));
  const northern = every(community(N0), not(community(N1)));
  // Alternative instruments for the *same* raw-inequality claim. Each partial
  // test can refute equality but a match is inconclusive, not a proof.
  const compareScot = fn => S0 === undefined || S1 === undefined ? null : fn(S0, S1);
  const operations = M === undefined ? [] : targetedOmissions(scheduleUri, 'enacted', M);
  const scoped = operations.length === 2 ? operations[0].operand === 'or with EU law' : null;
  const discrepancy = every(scot, northern, scoped);
  return {
    scotDifferentByNormalization: compareScot((a, b) => normalized(a) !== normalized(b) || null),
    scotDifferentByOmission: compareScot((a, b) => omissions(a) !== omissions(b) || null),
    scotDifferentByBytes: compareScot((a, b) => !Buffer.from(a).equals(Buffer.from(b))),
    neitherEnactedSaysCommunity: not(either(community(S0), community(N0))),
    eitherLostCommunity: either(scot, northern),
    bothLostCommunity: every(scot, northern),
    scheduleOmitsLiteralCommunity: check(M, 'omit “or with Community law”'),
    discrepancy,
    candidateWithCaveat: every(discrepancy, check(A6, 'for “Community” substitute “EU”'), community(A6),
      check(A2, '22nd April 2011'), check(A3, 'do not apply to excluded instruments')),
  };
}
const states = Array.from({ length: 1 << keys.length }, (_, mask) => {
  const held = selected(mask);
  const answers = probe(Object.fromEntries(held.map(k => [k, evidence[k].text])));
  return { held, answers };
});

// Exhaustive certificates, not the first successful search path. In this
// three-valued family a definite answer must survive every extension.
function minimal(question) {
  const sets = [];
  for (const [mask, state] of states.entries()) {
    const answer = state.answers[question];
    if (answer === null) continue;
    let necessary = true;
    for (let bit = 1; bit < states.length; bit <<= 1) {
      assert.equal(states[mask | bit].answers[question], answer);
      if ((mask & bit) && states[mask ^ bit].answers[question] === answer) necessary = false;
    }
    if (necessary) sets.push(mask);
  }
  return sets;
}
const questions = Object.keys(states[0].answers);
const certificates = Object.fromEntries(questions.map(q => [q, minimal(q)]));
function choices(q, cache = []) {
  const held = cache.map(k => evidence[k]);
  return certificates[q].map(mask => ({ witnesses: selected(mask), answer: states[mask].answers[q],
    bytes: transfer(receipts(mask), held) })).sort((a, b) => a.bytes - b.bytes);
}
const cold = Object.fromEntries(questions.map(q => [q, choices(q)]));
const warm = Object.fromEntries(['S0', 'S1', 'N0', 'N1'].map(k => [k, choices('eitherLostCommunity', [k])]));

// Price both alternatives at every cache. Recheck each distinct winning delta
// against the existing exporter and verifier. Do not fetch from the atlas on replay.
const replays = new Set();
const routes = { alreadyKnown: 0, scotland: 0, northernIreland: 0, tie: 0 };
for (const state of states) {
  const held = state.held.map(k => evidence[k]);
  const [winner, other] = choices('eitherLostCommunity', state.held);
  assert.equal(winner.bytes === 0, state.answers.eitherLostCommunity === true);
  const route = !winner.bytes ? 'alreadyKnown' : winner.bytes === other.bytes ? 'tie'
    : winner.witnesses.includes('S0') ? 'scotland' : 'northernIreland';
  routes[route]++;
  state.cheapestLossProof = { route, bytes: winner.bytes };
  const wanted = winner.witnesses.map(k => evidence[k]);
  const local = new Map(held.flatMap(r => r.blocks.map(b => [b.cid, b])));
  const missing = wanted.flatMap(r => r.blocks.map(b => b.cid)).filter(cid => !local.has(cid));
  const key = [...winner.witnesses, ...missing].join('|');
  if (replays.has(key)) continue;
  replays.add(key);
  if (missing.length) {
    const delta = buildDeduplicatedEvidenceCar(wanted.map(r => r.entry), { haveCids: new Set(local.keys()) }).deltaCarBytes;
    assert.equal(delta.length, winner.bytes);
    for (const b of decodeCarV1(delta).blocks) local.set(b.cid, b);
  }
  for (const r of wanted) {
    const bytes = encodeMultiRootCarV1([r.expected.rootSnapshotCid], r.blocks.map(b => local.get(b.cid)));
    assert.equal(verifySectionReceiptCar(bytes, r.expected).section.markdown, r.text);
  }
}

// Dual question: which minimal deletions hit EVERY proof of the same claim?
// Forget entire receipts, retaining shared blocks required by survivors. Recheck
// the answer, rather than using the number of surviving documents as a proxy.
const full = states.length - 1;
const knowsLoss = mask => states[mask].answers.eitherLostCommunity === true;
const cuts = [];
for (let removed = 1; removed <= full; removed++) {
  const left = full ^ removed;
  if (knowsLoss(left)) continue;
  if (keys.some((_, i) => (removed & (1 << i)) && !knowsLoss(left | (1 << i)))) continue;
  cuts.push({ forget: selected(removed), recovery: states[left].cheapestLossProof });
}
assert.deepEqual(cuts.map(c => c.forget), [['S0', 'N0'], ['S1', 'N0'], ['S0', 'N1'], ['S1', 'N1']]);
assert.deepEqual(pairs.filter(p => p.normalizedEqual).map(p => p.rawEqual), [false, true]);
assert.equal(pairs[3].sameHeadingStop, true);
assert.equal(pairs[3].rawEqual, false);
assert.deepEqual(cold.eitherLostCommunity.map(c => c.witnesses), [['N0', 'N1'], ['S0', 'S1']]);
assert.deepEqual(warm.S0[0].witnesses, ['S0', 'S1']);
assert.equal(cold.candidateWithCaveat[0].witnesses.length, 8);
assert.equal(states.filter(s => s.answers.discrepancy === true).length, 8);
assert.equal(states.filter(s => s.answers.candidateWithCaveat === true).length, 1);
assert.equal(states[0].answers.scheduleOmitsLiteralCommunity, null);
assert.equal(states.at(-1).answers.scheduleOmitsLiteralCommunity, false);

const report = { pairs, premises: Object.fromEntries(keys.map(k => [k, evidence[k].expected])),
  cold, warm, routes, cuts, states, syntheticControl: control,
  scope: 'Pinned fixture wording only; no intermediate text or legal effect inferred.' };
if (process.argv.includes('--json')) console.log(JSON.stringify(report, null, 2));
else {
  console.log(report.scope);
  console.log('Synthetic space → tab control:', control);
  console.log('Cheapest route to either loss across caches:', routes);
  for (const c of cuts) console.log(`Forget ${c.forget.join('+')} → unknown; recover via ${c.recovery.route} (${c.recovery.bytes} B)`);
  for (const p of pairs) console.log(`${p.uri}: normalized=${p.normalizedEqual} raw=${p.rawEqual} lengths=${p.lengths.join('/')} cold=${p.coldBytes} B after enacted=${p.afterEnactedBytes} B`);
  console.log(`\n${states.length} subsets × ${questions.length} probes. Minimal witness sets; deduplicated CAR bytes:`);
  const format = xs => xs.map(x => `${x.witnesses.join('+')} → ${x.answer} (${x.bytes} B)`).join(' or ');
  for (const [q, xs] of Object.entries(cold)) console.log(`${q}: ${format(xs)}`);
  for (const [k, xs] of Object.entries(warm)) console.log(`eitherLostCommunity holding ${k}: ${format(xs)}`);
}
