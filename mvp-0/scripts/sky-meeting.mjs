#!/usr/bin/env node
// Local, synthetic exercise. Only the host can release a draft. Each child exits after one turn.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { computeDagJsonCid, createObservation, createObserverLedger, ingestObservation, recordConclusion } from '../chronoscope/observer.ts';
import { SkyArchives } from '../view/sky-archive.ts';
import { appendInquiry, exportInquiryCar, ingestSkyBatch } from '../view/sky-ingest.ts';
import { createInquiryNote, documentText, inquiryNode, portableAddress, resolveEvidence, INQUIRY_TYPE } from '../view/sky-inquiry-record.ts';
import { approveDraft, prepareJob, reviewDraft } from '../view/sky-job.ts';

const offline = { putBlock() {}, async fetchUrl() { throw Error('Offline only'); } };
const file = fileURLToPath(import.meta.url);
const limit = 128 * 1024;
const encode = value => Buffer.from(JSON.stringify(value));
const graph = batch => ({ nodes: new Map(batch.nodes.map(n => [n.cid, n])) });
const selection = (node, line, last = false) => {
  const text = documentText(node);
  const startUtf16 = last ? text.lastIndexOf(line) : text.indexOf(line);
  if (startUtf16 < 0) throw Error('Missing fixture line');
  return { sourceCid: node.cid, startUtf16, endUtf16: startUtf16 + line.length };
};
function address({ sourceCid, ...passage }) { return portableAddress({ cid: sourceCid, passage }); }

// A sees two numbered extracts, not the collection, policy, or other revisions.
function difference(packet) {
  const { extracts } = JSON.parse(packet.request.messages[1].content);
  const amounts = extracts.map(e => /^(?:Quote|Invoice): (\d+) EUR$/.exec(e.text)?.[1]);
  if (amounts.length !== 2 || amounts.some(x => !x)) throw Error('Expected two amounts');
  return { jobId: packet.jobId, draft: { status: 'answer',
    answer: `Invoice minus selected quote: ${Number(amounts[1]) - Number(amounts[0])} EUR.`,
    citations: extracts.map(({ slot, text }) => ({ slot, quote: text })) } };
}

// B's standing rule, not a claim about contracts generally: compare the invoice
// with the last quote in the same register, and ignore unrelated entries.
function reconsider(batch) {
  const g = graph(batch);
  const turns = batch.nodes.filter(n => n.kind === INQUIRY_TYPE && n.record.kind === 'reply');
  for (const turn of turns) {
    if (g.nodes.get(turn.record.inReplyToCid)?.record.kind !== 'question') continue;
    const inputs = resolveEvidence(g, turn.record);
    const quoted = inputs.find(i => /^Quote: \d+ EUR$/.test(i.text ?? ''));
    const billed = inputs.find(i => /^Invoice: \d+ EUR$/.test(i.text ?? ''));
    if (!quoted || !billed) continue;
    const register = documentText(g.nodes.get(quoted.target.cid));
    const versions = [...register.matchAll(/^Quote: (\d+) EUR$/gm)];
    const latest = versions.at(-1);
    const cited = [quoted.address, billed.address];
    const consultedCids = [quoted.target.cid, billed.target.cid];
    let body;
    if (!latest || !register.endsWith('End of register')) {
      body = 'Need the complete quote register before identifying the last quote.';
    } else {
      const current = address({ sourceCid: quoted.target.cid, startUtf16: latest.index, endUtf16: latest.index + latest[0].length });
      const delta = Number(billed.text.split(' ')[1]) - Number(latest[1]);
      const revised = current !== quoted.address;
      if (revised) cited.push(current);
      body = `${revised ? 'Replace the selected quote' : 'Keep the selected quote'}. Invoice minus last quote: ${delta} EUR.`;
    }
    const proposal = createInquiryNote({ kind: 'reply', authorLabel: 'Fixture B · last quote', inReplyToCid: turn.cid,
      subjectCids: [turn.cid], body, consultedCids, evidence: cited });
    if (!g.nodes.has(proposal.cid)) return proposal;
  }
  return null;
}

// A's two standing interests are local policy, never extra questions in the CAR.
// Reconstruct the same starting heads from the first turn before considering B.
function startingLedger(first, quote, invoice, delta) {
  const corpusId = first.cid, kind = 'cli_observation';
  const premise = (subjectKey, input) => ({ subjectKey, kind, contentCid: computeDagJsonCid(input.address) });
  let ledger = createObserverLedger('Fixture A');
  for (const [conclusionId, key] of [['arithmetic', 'selected-quote'], ['comparison', 'applicable-quote']]) {
    ({ ledger } = recordConclusion(ledger, { conclusionId, corpusId, recipeId: 'invoice-minus-quote',
      premises: [premise(key, quote), premise('invoice', invoice)],
      status: conclusionId === 'arithmetic' ? 'verified' : 'mapped', summary: `${delta} EUR`,
      createdAt: '2026-12-31T00:00:00.000Z' }));
  }
  return ledger;
}

// Only a reply to a first reading can trigger this pass. Verify the references
// independently: neither B's label nor its proposed amount decides A's result.
function returnTrip(batch) {
  const g = graph(batch);
  for (const review of batch.nodes) {
    if (review.kind !== INQUIRY_TYPE || review.record.kind !== 'reply') continue;
    const first = g.nodes.get(review.record.inReplyToCid);
    if (first?.kind !== INQUIRY_TYPE || first.record.kind !== 'reply') continue;
    const question = g.nodes.get(first.record.inReplyToCid);
    if (question?.kind !== INQUIRY_TYPE || question.record.kind !== 'question') continue;
    const original = resolveEvidence(g, first.record);
    const [quote, invoice] = original;
    if (original.length !== 2 || !/^Quote: \d+ EUR$/.test(quote.text ?? '') || !/^Invoice: \d+ EUR$/.test(invoice.text ?? '')) continue;
    const amount = item => BigInt(item.text.split(' ')[1]);
    const initial = amount(invoice) - amount(quote);
    if (first.record.body.split('\n')[0] !== `Invoice minus selected quote: ${initial} EUR.`) continue;
    const before = startingLedger(first, quote, invoice, initial);
    const inputs = resolveEvidence(g, review.record);
    if (!original.every(i => inputs.some(x => x.address === i.address))) continue;
    const register = documentText(g.nodes.get(quote.target.cid));
    const last = [...register.matchAll(/^Quote: (\d+) EUR$/gm)].at(-1);
    if (!last) continue;
    const latest = address({ sourceCid: quote.target.cid, startUtf16: last.index, endUtf16: last.index + last[0].length });
    const current = inputs.find(i => i.address === latest);
    const complete = register.split('\n').at(-1) === 'End of register';
    if (complete && !current) continue; // A reply that omits the actual replacement is not a witness.
    const delta = complete ? amount(invoice) - amount(current) : null;
    const observation = createObservation({ subjectKey: 'applicable-quote', kind: 'cli_observation', corpusId: first.cid,
      contentCid: complete ? computeDagJsonCid(current.address) : null, status: complete ? 'witnessed' : 'missing',
      summary: `Review ${review.cid}`, observedAt: '2026-12-31T00:00:01.000Z' });
    const { ledger, event, newConclusions } = ingestObservation(before, observation, {
      reevaluate: () => ({ status: complete ? 'verified' : 'incomplete', summary: complete ? `${delta} EUR` : 'unknown' }),
    });
    assert.equal(before.headByConclusionId.arithmetic, ledger.headByConclusionId.arithmetic);
    assert.deepEqual(ingestObservation(ledger, observation).event.promptedConclusionIds, []);
    const change = newConclusions[0];
    const outcome = change ? (complete ? 'revise' : 'suspend') : 'retain';
    const evidence = original.map(i => i.address);
    if (complete && latest !== quote.address) evidence.push(latest);
    const body = `Selected arithmetic stands: ${initial} EUR. ` + (outcome === 'suspend'
      ? 'Suspend the comparison: the register is incomplete.'
      : `${change ? 'Revise' : 'Keep'} the comparison against the last quote: ${delta} EUR.`);
    const note = createInquiryNote({ kind: 'reply', authorLabel: 'Fixture A · return', inReplyToCid: review.cid,
      subjectCids: [first.cid], consultedCids: [first.cid, review.cid, quote.target.cid, invoice.target.cid], body, evidence });
    return { note, outcome, prompted: event.promptedConclusionIds, before: before.headByConclusionId,
      after: ledger.headByConclusionId, supersedes: change?.supersedesConclusionCid ?? null };
  }
  return null;
}

// C knows neither job nor receipt. Target the exact first premise in the comparison,
// not a search for equal words or a position in the CAR's sorted roots.
function inspect(batch) {
  const g = graph(batch);
  const turns = batch.nodes.filter(n => n.kind === INQUIRY_TYPE);
  const questions = turns.filter(n => n.record.kind === 'question').length;
  const replay = returnTrip(batch);
  if (!replay) return { questions, turns: turns.length };
  const review = g.nodes.get(replay.note.record.inReplyToCid);
  const returns = turns.filter(n => n.record.inReplyToCid === review.cid);
  const verified = returns.some(n => n.cid === replay.note.cid);
  const parent = g.nodes.get(review.record.inReplyToCid);
  const inputs = resolveEvidence(g, review.record);
  const premise = inputs.find(i => i.state === 'passage' && parent.record.evidence?.includes(i.address));
  if (!premise) throw Error('No shared passage to challenge');
  const challenge = createInquiryNote({ kind: 'question', authorLabel: 'Fixture C', subjectCids: [review.cid],
    consultedCids: [premise.target.cid], evidence: [premise.address], body: 'Why use or discard this exact premise?' });
  const branch = appendInquiry(batch, challenge);
  assert.ok(branch.landings[challenge.cid]);
  return { questions, turns: turns.length, evidence: inputs.map(i => i.text), challenge: challenge.cid, challenged: premise.address,
    ...(verified ? { verifiedReturn: replay.note.cid, outcome: replay.outcome } : {}) };
}

async function reopen(bytes) {
  const batch = await ingestSkyBatch({ files: [{ name: 'meeting.car', bytes }], urls: [] }, offline);
  if (batch.failures.length || !batch.inquiryCids?.length) throw Error('Expected a sealed Sky exchange');
  return batch;
}
function child(mode, input) {
  return JSON.parse(execFileSync(process.execPath, [file, mode], { input, maxBuffer: limit, timeout: 10000 }));
}
async function meeting(flags) {
  const releaseA = flags.has('--release-a'), releaseB = flags.has('--release-b');
  const releaseReturn = flags.has('--release-return');
  if (releaseB && !releaseA) throw Error('Release A before B');
  if (releaseReturn && !releaseB) throw Error('Release B before the return');
  const complete = !flags.has('--incomplete');
  const entries = ['Quote: 480 EUR', flags.has('--same-price') ? 'Quote: 480 EUR' : 'Quote: 540 EUR',
    `Delivery: ${flags.has('--later') ? 'Monday' : 'Friday'}`];
  if (complete) entries.push('End of register');
  const files = [entries.join('\n'), 'Invoice: 540 EUR'].map((text, i) => ({ name: `${i}.txt`, bytes: Buffer.from(text) }));
  const blocks = new Map();
  const base = await ingestSkyBatch({ urls: [], files, extractLinks: false }, { ...offline, putBlock: (id, bytes) => blocks.set(id, bytes) });
  assert.deepEqual(base.failures, []);
  const store = new SkyArchives(); store.remember(base);
  const original = store.export(base.rootCid, id => blocks.get(id));
  const [quotes, invoice] = base.nodes;
  const ask = createInquiryNote({ kind: 'question', authorLabel: 'Host', body: 'How much more does the invoice show than this quote?',
    subjectCids: [quotes.cid, invoice.cid], consultedCids: [] });
  const start = appendInquiry(base, ask);
  const latest = flags.has('--latest');
  const job = prepareJob(start, base.rootCid, ask.cid, [selection(quotes, entries[latest ? 1 : 0], latest),
    selection(invoice, documentText(invoice))], 'fixture');
  const result = child('difference', encode(job.packet));
  const draft = reviewDraft(start, job, result);
  const released = releaseA ? approveDraft(start, job, result).batch : start;
  const snapshot = await exportInquiryCar(released, original);
  // No follow-up prompt, target CID, private draft or receipt goes to the second process.
  const proposed = child('reconsider', snapshot);
  if (proposed) inquiryNode(proposed.cid, proposed.record);
  const exchange = releaseB && proposed ? appendInquiry(released, proposed) : released;
  const reviewed = await exportInquiryCar(exchange, original);
  const returned = child('return', reviewed);
  if (releaseReturn && !returned) throw Error('No verified return to release');
  const final = releaseReturn ? appendInquiry(exchange, returned.note) : exchange;
  const bytes = releaseReturn ? await exportInquiryCar(final, original) : reviewed;
  if (flags.has('--car')) return process.stdout.write(bytes);
  if (releaseB && proposed) {
    const restarted = await reopen(bytes);
    assert.equal(appendInquiry(restarted, proposed), restarted);
    assert.equal(child('reconsider', bytes), null);
  }
  const fresh = child('inspect', bytes);
  if (releaseReturn) assert.equal(fresh.verifiedReturn, returned.note.cid);
  console.log(JSON.stringify({ root: base.rootCid, question: ask.cid, released: final.inquiryCids,
    a: draft.record.body.split('\n')[0], b: proposed?.record.body ?? null, returned, bytes: bytes.length, fresh }, null, 2));
}

const args = process.argv.slice(2);
if (args.length === 1 && ['difference', 'reconsider', 'return', 'inspect'].includes(args[0])) {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > limit) throw Error('Fixture input too large');
    chunks.push(chunk);
  }
  const input = Buffer.concat(chunks);
  let output;
  if (args[0] === 'difference') output = difference(JSON.parse(input));
  else {
    const batch = await reopen(input);
    if (args[0] === 'return') {
      output = returnTrip(batch);
      if (output && batch.inquiryCids.includes(output.note.cid)) output = null;
    } else output = args[0] === 'inspect' ? inspect(batch) : reconsider(batch);
  }
  process.stdout.write(encode(output));
} else {
  const options = ['--release-a', '--release-b', '--release-return', '--latest', '--same-price', '--incomplete', '--later', '--car'];
  if (args.some(a => !options.includes(a))) throw Error(`Expected only: ${options.join(', ')}`);
  await meeting(new Set(args));
}
