// Local reading policy, not a new record type. No sends or approvals here.
import { computeDagJsonCid } from '../chronoscope/deliberation.ts';
import { appendInquiry, requireMintedBatch, type SkyBatch } from '../view/sky-ingest.ts';
import { createInquiryNote, INQUIRY_TYPE, portableAddress, resolveEvidence, type InquiryNote } from '../view/sky-inquiry-record.ts';
import { prepareJob, reviewDraft, type Result, type Selection } from '../view/sky-job.ts';

type Turn = { cid: string; record: InquiryNote };
const review = 'Review the proposed reading against the observation. Slot 1 is the original passage, ' +
  'slot 2 the prior reply (not independent evidence), slot 3 a reported check. ' +
  'What stands, what needs correction, and what is still unknown? Give usable replacement wording. ' +
  'Cite all three slots. Do not claim to have performed the check.';

const choose = 'You have one local measurement. Which package documentation claim is most worth testing for a ' +
  'release reviewer? Prefer a consequential, falsifiable claim at risk of drift. Available checks: count core ' +
  'TypeScript files, measure fixture file sizes, measure shipped WASM imports and Brotli size, or count reported ' +
  'subsets and predicates. Choose by citing exactly ONE whole line verbatim. Explain your prediction and what ' +
  'would change your mind, not a verdict. Use insufficient with no citations to spend nothing.';

export function ballot(sourceCid: string, passages: NonNullable<InquiryNote['passage']>[]) {
  const evidence = passages.map(passage => portableAddress({ cid: sourceCid, passage }));
  if (evidence.length !== 4 || new Set(evidence).size !== 4) throw Error('Expected four distinct choices');
  return createInquiryNote({ kind: 'question', authorLabel: 'One check', body: choose,
    subjectCids: [sourceCid], consultedCids: [sourceCid], evidence });
}

function selection(question: Turn, reply: Turn) {
  if (reply.record.subjectCids.length !== 1 || reply.record.subjectCids[0] !== question.record.subjectCids[0] ||
      reply.record.passage) return undefined;
  const { evidence } = reply.record;
  if (!evidence?.length) return null;
  const index = question.record.evidence?.indexOf(evidence[0]!) ?? -1;
  if (evidence.length !== 1 || index < 0) return undefined;
  return index;
}

function inquiryTurns(batch: SkyBatch) {
  requireMintedBatch(batch);
  const nodes = new Map(batch.nodes.map(n => [n.cid, n]));
  const turns: Turn[] = [...(batch.inquiryCids ?? [])].sort().map(cid => {
    const n = nodes.get(cid);
    if (n?.kind !== INQUIRY_TYPE) throw Error('Missing inquiry');
    return { cid, record: n.record as InquiryNote };
  });
  return { nodes, turns };
}

// The occurrence remains on the reply. Two documents may ask about one input.
export function measurementKey(probeId: string, probeDigest: string, inputDigest: string) {
  if (!probeId || !probeDigest || !inputDigest) throw Error('Missing measurement identity');
  return computeDagJsonCid({ probeId, probeDigest, inputDigest });
}

// Bind each released choice separately, not the merged collection: a late
// reading must not silently inherit another reader's version. No new wire type.
const bindingLabel = 'Local survey inputs v1';
export function bindChoice(choice: Turn, probe: string, input: string, probeId = 'survey') {
  if (choice.record.evidence?.length !== 1) throw Error('Missing measurement target');
  const key = measurementKey(probeId, probe, input);
  return createInquiryNote({ kind: 'check', authorLabel: bindingLabel, subjectCids: [choice.cid],
    consultedCids: [choice.cid], body: key });
}

function tally(turns: Turn[], question: Turn) {
  const bindings = turns.filter(({ record: r }) => r.kind === 'check' && r.authorLabel === bindingLabel &&
    r.subjectCids.length === 1 && r.consultedCids.length === 1 && r.subjectCids[0] === r.consultedCids[0] && !r.passage);
  const replies = turns.filter(t => t.record.inReplyToCid === question.cid);
  const abstentions: string[] = [];
  const invalid: string[] = [];
  const legacy = new Map<string, string[]>();
  const groups = new Map<string, { slot: number; target: string; key: string | null;
    choiceCids: string[]; bindingCids: string[]; checkCids: string[] }>();
  for (const reply of replies) {
    const index = selection(question, reply);
    if (index === undefined) { invalid.push(reply.cid); continue; }
    if (index === null) { abstentions.push(reply.cid); continue; }
    const target = question.record.evidence![index]!;
    const bound = bindings.filter(t => t.record.subjectCids[0] === reply.cid);
    // A subsequent binding must neither erase nor redistribute a 15E report.
    const prior = turns.filter(({ record: r }) => r.kind === 'check' && r.passage &&
      r.consultedCids.length === 1 && r.consultedCids[0] === reply.cid &&
      portableAddress({ cid: r.subjectCids[0]!, passage: r.passage }) === target);
    if (prior.length) legacy.set(reply.cid, prior.map(t => t.cid));
    for (const binding of bound.length ? bound : [undefined]) {
      const key = binding?.record.body ?? null;
      const id = key === null ? `unbound:${reply.cid}` : `${target}/${key}`;
      const group = groups.get(id) ?? { slot: index + 1, target, key, choiceCids: [], bindingCids: [], checkCids: [] };
      group.choiceCids.push(reply.cid);
      if (binding) group.bindingCids.push(binding.cid);
      groups.set(id, group);
    }
  }
  const choices = [...groups.values()].sort((a, b) => a.slot - b.slot);
  for (const group of choices) {
    if (group.key === null) continue;
    for (const { cid, record: r } of turns) {
      if (r.kind !== 'check' || !r.passage) continue;
      const linked = group.choiceCids.some((id, i) => r.consultedCids.includes(id) &&
        r.consultedCids.includes(group.bindingCids[i]!));
      if (!linked) continue;
      if (portableAddress({ cid: r.subjectCids[0]!, passage: r.passage }) === group.target) group.checkCids.push(cid);
    }
  }
  const conflict = choices.length > 1 || invalid.length > 0;
  const spent = legacy.size > 0 || choices.some(c => c.checkCids.length > 0);
  const status = conflict ? 'conflict' : spent ? 'spent' : choices.length ? 'ready' : replies.length ? 'abstained' : 'waiting';
  return { questionCid: question.cid, status, spent, abstentions, invalid, choices, legacy: Object.fromEntries(legacy) };
}

export function ballotStates(batch: SkyBatch) {
  const { turns } = inquiryTurns(batch);
  return turns.filter(t => t.record.kind === 'question' && !t.record.passage && t.record.body === choose)
    .map(question => tally(turns, question));
}

// The host supplies the local ballot. Unversioned singletons allow 15E replay.
export function selectedCheck(batch: SkyBatch, question: Turn) {
  const { turns } = inquiryTurns(batch);
  if (!turns.some(t => t.cid === question.cid)) throw Error('Wrong ballot');
  const state = tally(turns, question);
  if (state.status === 'waiting') throw Error('Expected at least one released choice');
  if (state.status === 'abstained') throw Error('No measurement requested');
  if (state.status === 'conflict') throw Error('Conflicting choices or input versions');
  if (state.spent) throw Error('Check already spent');
  const { slot, choiceCids, bindingCids } = state.choices[0]!;
  return { index: slot - 1, choiceCid: choiceCids[0]!, choiceCids, bindingCids };
}

/** Keep each rationale as an independent review. A late rationale may use
 * the same historical report, but cannot change what the probe consulted. */
export function reviewJobs(batch: SkyBatch) {
  const { nodes, turns } = inquiryTurns(batch);
  const replies = (parent: string) => turns.filter(t => t.record.inReplyToCid === parent);
  const whole = ({ cid, record }: Turn) => ({ sourceCid: cid, startUtf16: 0, endUtf16: record.body.length });
  const offer = (kind: 'read' | 'review', question: Turn, slots: Selection[]) => {
    const session = appendInquiry(batch, question);
    const job = prepareJob(session, session.rootCid!, question.cid, slots, 'external');
    return { kind, session, job };
  };
  const pending: ReturnType<typeof offer>[] = [];
  for (const question of turns) {
    const { kind, passage: original, subjectCids } = question.record;
    const sourceCid = subjectCids[0]!;
    const picking = !original && question.record.body === choose;
    if (kind !== 'question' || (!original && !picking) || nodes.get(sourceCid)?.kind !== 'aesa-sky-document-v1') continue;
    if (picking) {
      const context = resolveEvidence({ nodes }, question.record);
      if (context.length !== 4 || context.some(e => e.state !== 'passage' || e.target.cid !== sourceCid) ||
          new Set(question.record.evidence).size !== 4 ||
          ballot(sourceCid, context.map(e => e.target.passage!)).cid !== question.cid) continue;
    }
    const same = ({ record: r }: Turn, passage: NonNullable<InquiryNote['passage']>) => r.subjectCids[0] === sourceCid &&
      r.passage?.startUtf16 === passage.startUtf16 && r.passage.endUtf16 === passage.endUtf16;
    const readings = replies(question.cid).filter(t => !original || same(t, original));
    const state = picking ? tally(turns, question) : undefined;
    if (!readings.length) {
      const context = resolveEvidence({ nodes }, question.record).map(({ state, target }) => {
        if (state !== 'passage' || !target.passage) throw Error('Missing context passage');
        return { sourceCid: target.cid, ...target.passage };
      });
      pending.push(offer('read', question, original ? [{ sourceCid, ...original }, ...context] : context));
    }
    for (const reading of readings) {
      const groups = state?.choices.filter(c => c.choiceCids.includes(reading.cid));
      if (groups && !groups.length) continue;
      const passage = original ?? resolveEvidence({ nodes }, reading.record)[0]?.target.passage;
      if (!passage) throw Error('Missing selected passage');
      const anchor = { sourceCid, ...passage };
      for (const check of turns.filter(t => t.record.kind === 'check' && same(t, passage))) {
        if (groups && !state?.legacy[reading.cid]?.includes(check.cid) &&
            !groups.some(group => group.checkCids.includes(check.cid))) continue;
        const follow = createInquiryNote({ kind: 'question', body: review, authorLabel: 'Passage review',
          subjectCids: [reading.cid, check.cid], consultedCids: [sourceCid, reading.cid, check.cid],
          evidence: [portableAddress({ cid: sourceCid, passage }), portableAddress({ cid: reading.cid }),
            portableAddress({ cid: check.cid })] });
        const answered = nodes.has(follow.cid) && replies(follow.cid).some(({ record }) =>
          record.subjectCids.length === 2 && record.subjectCids.every(id => follow.record.subjectCids.includes(id)));
        if (!answered) pending.push(offer('review', follow, [anchor, whole(reading), whole(check)]));
      }
    }
  }
  return pending;
}

export function previewReading(batch: SkyBatch, result: Result) {
  const offer = reviewJobs(batch).find(o => o.job.packet.jobId === result.jobId);
  if (!offer) throw Error('No open reading for this job');
  const reply = reviewDraft(offer.session, offer.job, result);
  if (offer.job.question.body === choose && !offer.job.question.passage) {
    const { status, citations } = result.draft;
    if (status === 'insufficient' ? citations.length !== 0 : citations.length !== 1 ||
        citations[0]!.quote !== offer.job.extracts[citations[0]!.slot - 1]!.text) throw Error('Choose one entire line or abstain');
    return { ...offer, reply };
  }
  const required = offer.job.extracts.map(e => e.slot);
  if (result.draft.status === 'answer' && required.some(slot => !result.draft.citations.some(c => c.slot === slot))) {
    throw Error('Missing required citation');
  }
  return { ...offer, reply };
}
