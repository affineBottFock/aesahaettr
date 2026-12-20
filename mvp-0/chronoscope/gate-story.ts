// A deliberately small, fictional case. Only the typed fields below are compared;
// this is not a natural-language contract interpreter.
import { computeDagJsonCid, createObservation, createObserverLedger, ingestObservation, recordConclusion,
  type ObserverConclusionV1, type ObserverLedgerStateV1 } from './observer.ts';
import { canonicalJson } from '../storage/cid-codec.ts';
import { encodeMultiRootCarV1 } from '../civic/evidence-package.ts';

export const papers = {
  quote: { id: 'Q17', gateEUR: 480, deliveryEUR: 0 },
  invoice: { id: 'I42', gateEUR: 480, deliveryEUR: 60 },
  ticket: { id: 'D08', delivered: 'Friday' },
};
const otherQuote = { ...papers.quote, deliveryEUR: 60 };
const weather = { forecast: 'Rain on Saturday' };
export type Paper = keyof typeof papers;
export type Action = Paper | 'conflict' | 'weather' | 'repeat';
type Reading = { [K in Paper]: (typeof papers)[K] | null } & { conflict: boolean };
export type Case = { reading: Reading; ledger: ObserverLedgerStateV1 };
const corpusId = 'fictional-gate';
const kind = 'section_version';
const recipeId = 'compare-gate-fields-v1';
const initial = { ...papers, conflict: false };

function decide(id: string, r: Reading): Pick<ObserverConclusionV1, 'summary' | 'status'> {
  if (id === 'arrival') return r.ticket
    ? { status: 'verified', summary: `The ticket records delivery on ${r.ticket.delivered}.` }
    : { status: 'incomplete', summary: 'Without the ticket we cannot confirm the recorded day.' };
  if (r.conflict) return { status: 'contradicted', summary: 'Two copies of Q17 disagree. Which one was accepted?' };
  if (!r.quote || !r.invoice) return { status: 'incomplete', summary: 'We need both the quote and the invoice to compare delivery charges.' };
  const extra = r.invoice.deliveryEUR - r.quote.deliveryEUR;
  return { status: 'verified', summary: `Delivery costs €${extra} more on the invoice than on the quote.` };
}

export function startCase(): Case {
  let ledger = createObserverLedger('gate-reader');
  for (const conclusionId of ['charge', 'arrival']) {
    const keys: Paper[] = conclusionId === 'charge' ? ['quote', 'invoice'] : ['ticket'];
    ledger = recordConclusion(ledger, {
      conclusionId, corpusId, recipeId, createdAt: new Date().toISOString(), ...decide(conclusionId, initial),
      premises: keys.map(subjectKey => ({ subjectKey, kind, contentCid: computeDagJsonCid(papers[subjectKey]) })),
    }).ledger;
  }
  return { reading: initial, ledger };
}

export function updateCase({ reading, ledger }: Case, action: Action): Case {
  const next = { ...reading };
  if (action === 'conflict') {
    if (!next.quote) throw new Error('Restore the quote before comparing copies.');
    next.conflict = !next.conflict;
    next.quote = next.conflict ? otherQuote : papers.quote;
  } else if (action === 'quote' || action === 'invoice' || action === 'ticket') {
    if (next.conflict && action !== 'ticket') throw new Error('Close the second copy before removing price evidence.');
    Object.assign(next, { [action]: next[action] ? null : papers[action] });
  }
  const subjectKey = action === 'conflict' || action === 'repeat' ? 'quote' : action;
  const paper = subjectKey === 'weather' ? weather : next[subjectKey];
  const observation = createObservation({
    subjectKey, kind, corpusId, contentCid: paper ? computeDagJsonCid(paper) : null,
    status: paper ? 'witnessed' : 'missing', summary: `${action}: ${paper ? canonicalJson(paper) : 'withheld'}`,
    // Distinct observations, even if two clicks happen in the same millisecond.
    observedAt: new Date(Math.max(Date.now(), Date.parse(ledger.events.at(-1)?.recordedAt ?? '1970-01-01') + 1)).toISOString(),
  });
  const result = ingestObservation(ledger, observation, {
    reevaluate: head => decide(head.conclusionId, next),
  });
  return { reading: next, ledger: result.ledger };
}

// Include only the currently selected evidence. History is a separate export;
// otherwise a withheld document could be recovered from the history itself.
export function caseArchive({ reading }: Case) {
  const selected = [reading.quote, reading.invoice, reading.ticket, reading.conflict ? papers.quote : null].filter(Boolean);
  const blocks = selected.map(doc => ({ cid: computeDagJsonCid(doc), bytes: new TextEncoder().encode(canonicalJson(doc)) }));
  const index = { corpusId, recipeId, documents: blocks.map(b => b.cid) };
  const root = computeDagJsonCid(index);
  return encodeMultiRootCarV1([root], [{ cid: root, bytes: new TextEncoder().encode(canonicalJson(index)) }, ...blocks]);
}
