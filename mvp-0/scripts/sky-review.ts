// Local reading policy, not a new record type. No sends or approvals here.
import { appendInquiry, type SkyBatch } from '../view/sky-ingest.ts';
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
      reply.record.passage) throw Error('Choice does not match the ballot');
  const { evidence } = reply.record;
  if (!evidence?.length) return null;
  const index = question.record.evidence?.indexOf(evidence[0]!) ?? -1;
  if (evidence.length !== 1 || index < 0) throw Error('Expected one whole candidate');
  return index;
}

// Host supplies the local ballot. Never interpret a draft as a command.
export function selectedCheck(batch: SkyBatch, question: Turn) {
  const turns = batch.nodes.filter(n => batch.inquiryCids?.includes(n.cid)).map(n => ({ cid: n.cid, record: n.record as InquiryNote }));
  if (!turns.some(t => t.cid === question.cid)) throw Error('Wrong ballot');
  const replies = turns.filter(t => t.record.inReplyToCid === question.cid);
  if (replies.length !== 1) throw Error('Expected one released choice');
  const choice = replies[0]!;
  const index = selection(question, choice);
  if (index === null) throw Error('No measurement requested');
  if (turns.some(t => t.record.kind === 'check' && t.record.consultedCids.includes(choice.cid) && t.record.passage &&
      portableAddress({ cid: t.record.subjectCids[0]!, passage: t.record.passage }) === choice.record.evidence![0])) throw Error('Check already spent');
  return { index, choiceCid: choice.cid };
}

/** A check attaches to an occurrence, never to a reader or a question ID. A
 * second job exists only for a landed reading AND a check at that occurrence.
 * The review question stays private until the host releases the draft. */
export function reviewJobs(batch: SkyBatch) {
  const nodes = new Map(batch.nodes.map(n => [n.cid, n]));
  const turns: Turn[] = [...(batch.inquiryCids ?? [])].sort().map(cid => {
    const n = nodes.get(cid);
    if (n?.kind !== INQUIRY_TYPE) throw Error('Missing inquiry');
    return { cid, record: n.record as InquiryNote };
  });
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
    if (picking && ballot(sourceCid, resolveEvidence({ nodes }, question.record).map(e => e.target.passage!)).cid !== question.cid) throw Error('Invalid ballot');
    const same = ({ record: r }: Turn, passage: NonNullable<InquiryNote['passage']>) => r.subjectCids[0] === sourceCid &&
      r.passage?.startUtf16 === passage.startUtf16 && r.passage.endUtf16 === passage.endUtf16;
    const readings = replies(question.cid).filter(t => !original || same(t, original));
    if (picking && readings.length > 1) throw Error('Conflicting choices');
    if (!readings.length) {
      const context = resolveEvidence({ nodes }, question.record).map(({ state, target }) => {
        if (state !== 'passage' || !target.passage) throw Error('Missing context passage');
        return { sourceCid: target.cid, ...target.passage };
      });
      pending.push(offer('read', question, original ? [{ sourceCid, ...original }, ...context] : context));
    }
    for (const reading of readings) {
      if (picking && selection(question, reading) === null) continue;
      const passage = original ?? resolveEvidence({ nodes }, reading.record)[0]?.target.passage;
      if (!passage) throw Error('Missing selected passage');
      const anchor = { sourceCid, ...passage };
      for (const check of turns.filter(t => t.record.kind === 'check' && same(t, passage))) {
        if (picking && !check.record.consultedCids.includes(reading.cid)) continue;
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
