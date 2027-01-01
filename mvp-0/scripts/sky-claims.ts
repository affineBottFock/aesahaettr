// Bounded release review: the host names the claims, probes and current editions.
// Never use a quotation search to infer which of two occurrences is current.
import { computeDagJsonCid as cid } from '../chronoscope/deliberation.ts';
import { SkyArchives } from '../view/sky-archive.ts';
import { appendInquiry, ingestSkyBatch, requireMintedBatch, type SkyBatch } from '../view/sky-ingest.ts';
import { conversationTurns, createInquiryNote, documentText, portableAddress, type InquiryNote } from '../view/sky-inquiry-record.ts';
import { prepareJob, approveDraft, reviewDraft, type Job, type Result } from '../view/sky-job.ts';
import { measurementKey } from './sky-review.ts';
import { surveyLines, type Probe, type ProbeId } from './sky-probes.ts';

export const policy = 'Local documentation review v1. Assess only the exact line against the reported measurement. Cite both.';
export const definitions = [
  ...surveyLines.map(([probeId, pattern]) => ({ id: `readme.${probeId}`, filename: 'README.md', probeId, pattern })),
  { id: 'guide.fixture', filename: 'CHRONOSCOPE.md', probeId: 'fixture' as const,
    pattern: /^[^\r\n]*`[^`\r\n]*\/fixtures\/chronoscope-uk-mini\/`[^\r\n]*$/gm },
];
export type Definition = typeof definitions[number];
export function locate(def: Definition, text: string) {
  const matches = [...text.matchAll(def.pattern)];
  if (matches.length !== 1) throw Error(`Expected one occurrence of ${def.id}, found ${matches.length}`);
  const { index: startUtf16, 0: literal } = matches[0]!;
  return { literal, literalDigest: cid(literal), passage: { startUtf16, endUtf16: startUtf16 + literal.length } };
}

type Note = ReturnType<typeof createInquiryNote>;
function measurement(policyCid: string, key: string, body: string) {
  return createInquiryNote({ kind: 'check', authorLabel: `Measure ${key}`, subjectCids: [policyCid],
    consultedCids: [policyCid], body });
}
function question(id: string, source: string, passage: NonNullable<InquiryNote['passage']>, report: Note) {
  return createInquiryNote({ kind: 'question', authorLabel: `Claim ${id}`, body: policy, subjectCids: [source],
    passage, consultedCids: [source, report.cid], evidence: [portableAddress({ cid: report.cid,
      passage: { startUtf16: 0, endUtf16: report.record.body.length } })] });
}

function assignment(batch: SkyBatch, ask: Note, report: Note) {
  return prepareJob(batch, batch.rootCid!, ask.cid, [
    { sourceCid: ask.record.subjectCids[0]!, ...ask.record.passage! },
    { sourceCid: report.cid, startUtf16: 0, endUtf16: report.record.body.length }], 'fixture');
}
function decision(job: Job, answer: string): Result {
  if (/[\r\n]/.test(answer)) throw Error('Expected a single-line fixture verdict');
  return { jobId: job.packet.jobId, draft: { status: 'answer', answer,
    citations: job.extracts.map(e => ({ slot: e.slot, quote: e.text })) } };
}

// A memo hit requires a landed, two-source verdict at a unique prior occurrence
// of the same named claim. The current coordinates are deliberately not the memo key.
function prior(batch: SkyBatch, def: Definition, literalDigest: string, report: Note) {
  const nodes = new Map(batch.nodes.map(n => [n.cid, n]));
  const hits: Note[] = [];
  for (const id of batch.inquiryCids ?? []) {
    const record = nodes.get(id)!.record as InquiryNote;
    if (record.kind !== 'reply' || !record.passage || !record.consultedCids.includes(report.cid)) continue;
    const source = nodes.get(record.subjectCids[0]!);
    if (!source || (source.record as { filename?: string }).filename !== def.filename) continue;
    const parent = question(def.id, source.cid, record.passage, report);
    if (parent.cid !== record.inReplyToCid || !nodes.has(parent.cid)) continue;
    const line = locate(def, documentText(source)!);
    if (line.literalDigest !== literalDigest || line.passage.startUtf16 !== record.passage.startUtf16 ||
        line.passage.endUtf16 !== record.passage.endUtf16) continue;
    // Reconstruct the whole reply, not just its evidence addresses. The old
    // approval receipt remains tied to the old root, even after re-anchoring.
    const job = assignment(batch, parent, report);
    const answer = record.body.split('\n')[0]!;
    if (reviewDraft(batch, job, decision(job, answer)).cid !== id) {
      throw Error(`Incomplete verdict for ${def.id}`);
    }
    hits.push({ cid: id, record });
  }
  if (hits.length > 1) throw Error(`Competing verdicts for ${def.id}`);
  return hits[0];
}

export type Review = (id: string, literal: string, report: string) => string;
export type Edition = { name: string; text: string };

// An edition changes the sealed root. Retain old documents and append their
// unchanged notes; never pretend this is a same-root CAR merge.
export async function claimArchive(editions: Edition[], previous?: SkyBatch) {
  if (previous) requireMintedBatch(previous);
  const all = [{ name: 'review.txt', text: policy }];
  for (const node of previous?.nodes ?? []) {
    if (node.kind !== 'aesa-sky-document-v1') continue;
    const name = (node.record as { filename: string }).filename;
    if (name !== 'review.txt') all.push({ name, text: documentText(node)! });
  }
  for (const edition of editions) {
    if (!all.some(e => e.name === edition.name && e.text === edition.text)) all.push(edition);
  }
  // The batch commits to source order; replay enumerates blocks in CID order.
  // Sort the host's edition set even on the first seal, independent of locale.
  const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
  all.sort((a, b) => compare(a.name, b.name) || compare(a.text, b.text));
  const blocks = new Map<string, Uint8Array>();
  const files = all.map(({ name, text }) => ({ name, bytes: new TextEncoder().encode(text) }));
  let batch = await ingestSkyBatch({ urls: [], extractLinks: false, files }, {
    putBlock(id, bytes) { blocks.set(id, bytes); }, async fetchUrl() { throw Error('Offline'); },
  });
  if (!batch.rootCid || batch.failures.length) throw Error('Cannot seal claim documents');
  const store = new SkyArchives();
  store.remember(batch);
  const base = store.export(batch.rootCid, id => blocks.get(id)!);
  if (previous) {
    for (const { cid, note } of conversationTurns(previous.nodes)) {
      if (previous.inquiryCids?.includes(cid)) batch = appendInquiry(batch, { cid, record: note });
    }
  }
  return { base, batch };
}

export type Work = { probes: ProbeId[]; reviews: string[]; anchors: Record<string, string>;
  reports: Record<string, string>; verdicts: Record<string, string> };
export function emptyWork(): Work { return { probes: [], reviews: [], anchors: {}, reports: {}, verdicts: {} }; }

export async function reviewClaims(batch: SkyBatch, editions: Edition[], probes: Map<ProbeId, Probe>,
    review: Review, claims = definitions) {
  requireMintedBatch(batch);
  const work = emptyWork();
  const receipts: ReturnType<typeof approveDraft>['receipt'][] = [];
  const document = (name: string, text: string) => {
    const matches = batch.nodes.filter(n => n.kind === 'aesa-sky-document-v1' &&
      (n.record as { filename: string }).filename === name && documentText(n) === text);
    if (matches.length !== 1) throw Error(`Missing edition: ${name}`);
    return matches[0]!.cid;
  };
  const policyCid = document('review.txt', policy);
  if (new Set(claims.map(c => c.id)).size !== claims.length) throw Error('Duplicate claim ID');
  const plan = claims.map(def => {
    const sources = editions.filter(e => e.name === def.filename);
    if (sources.length !== 1) throw Error(`Ambiguous current edition: ${def.filename}`);
    const text = sources[0]!.text;
    const probe = probes.get(def.probeId);
    if (!probe || probe.probeId !== def.probeId ||
        probe.key !== measurementKey(def.probeId, probe.probeDigest, probe.inputDigest)) throw Error('Wrong probe');
    return { def, probe, source: document(def.filename, text), ...locate(def, text) };
  });
  for (const { def, probe, source, literal, literalDigest, passage } of plan) {
    const { id } = def;
    const address = portableAddress({ cid: source, passage });
    work.anchors[id] = address;
    const candidates = batch.nodes.filter(n => n.kind === 'aesa-sky-inquiry-v1' &&
      (n.record as InquiryNote).authorLabel === `Measure ${probe.key}` && batch.inquiryCids?.includes(n.cid));
    if (candidates.length > 1) throw Error(`Competing reports for ${probe.probeId}`);
    const cached = candidates[0];
    if (!cached) work.probes.push(probe.probeId);
    const report = measurement(policyCid, probe.key, cached ? (cached.record as InquiryNote).body : await probe.run());
    if (cached && cached.cid !== report.cid) throw Error('Mismatched report');
    batch = appendInquiry(batch, report);
    work.reports[id] = report.record.body;
    const previous = prior(batch, def, literalDigest, report);
    const ask = question(id, source, passage, report);
    if (previous) {
      work.verdicts[id] = previous.record.body.split('\n')[0]!;
      if (previous.record.inReplyToCid !== ask.cid) {
        // Preserve the old answer verbatim. A moved citation is not a new review.
        batch = appendInquiry(batch, createInquiryNote({ kind: 'check', authorLabel: 'Re-anchored claim',
          subjectCids: [source], consultedCids: [source, previous.cid, report.cid], body: `${id}: ${literalDigest}`,
          evidence: [address, portableAddress({ cid: previous.cid }), portableAddress({ cid: report.cid })] }));
      }
      continue;
    }
    batch = appendInquiry(batch, ask);
    const job = assignment(batch, ask, report);
    work.reviews.push(id);
    work.verdicts[id] = review(id, literal, report.record.body).trim();
    const approved = approveDraft(batch, job, decision(job, work.verdicts[id]));
    batch = approved.batch;
    receipts.push(approved.receipt);
  }
  return { batch, work, receipts };
}
