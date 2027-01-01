// A bounded experiment, not a contract parser. Two equally priced offers, one
// register, an ordered chain of receipts through the cut. Only exact fixture records
// count. CIDs establish what was said, not who said it or whether it was true.
import { createObservation, createObserverLedger, ingestObservation, recordConclusion } from '../chronoscope/observer.ts';
import { appendInquiry, requireMintedBatch, type SkyBatch } from '../view/sky-ingest.ts';
import { createInquiryNote, documentText, parseAddress, portableAddress, type InquiryNote } from '../view/sky-inquiry-record.ts';

const cut = '2027-01-01T00:00:00Z';
const documents = (unit: string) => [`Quote: 480 ${unit}\nQuote: 480 ${unit}`, `Invoice: 540 ${unit}`] as const;
export const standingDocuments = documents('EUR');
export const circulationDocuments = documents('USD');
const rules = {
  issued: ['issue-close'],
  accepted: ['receipt', 'acceptance-close'],
} as const;
type Reader = keyof typeof rules;
type Subject = typeof rules[Reader][number];
type Note = ReturnType<typeof createInquiryNote>;
type Event = [subject: Subject, witness: Note, invalid: boolean];

// Rebuild the finite vocabulary from the two original documents alone. Never
// use CAR root order, author labels alone, or a search for the quoted words.
export function standingCase(batch: SkyBatch) {
  requireMintedBatch(batch);
  const source = (text: string) => {
    const matches = batch.nodes.filter(n => n.kind === 'aesa-sky-document-v1' && documentText(n) === text);
    if (matches.length !== 1) throw Error('Expected one standing fixture source');
    return matches[0]!.cid;
  };
  const usd = batch.nodes.some(n => n.kind === 'aesa-sky-document-v1' && documentText(n) === circulationDocuments[0]);
  const [quotes, billing] = usd ? circulationDocuments : standingDocuments;
  const line = quotes.split('\n')[0]!;
  const register = source(quotes), invoice = source(billing);
  const quote = (startUtf16: number) => portableAddress({ cid: register,
    passage: { startUtf16, endUtf16: startUtf16 + line.length } });
  const offers = [quote(0), quote(line.length + 1)] as const;
  const bill = portableAddress({ cid: invoice, passage: { startUtf16: 0, endUtf16: billing.length } });
  const question = (reader: Reader) => createInquiryNote({ kind: 'question', authorLabel: `Fixture ${reader}`,
    subjectCids: [register, invoice], consultedCids: [invoice], evidence: [bill],
    body: `Invoice minus last ${reader} quote through ${cut} in ${reader === 'issued' ? 'register' : 'receipt chain'} order? Require: ${rules[reader].join(', ')}.` });
  const issued = question('issued'), accepted = question('accepted');
  // One common checkpoint makes the declarations ancestors of every witness
  // without putting a recipient, a question ID or a reply target on the receipt.
  const check = (body: string, parents: string[], evidence?: string[]) => createInquiryNote({
    kind: 'check', authorLabel: 'Fixture register', subjectCids: [register],
    consultedCids: [register, ...parents], body: `${body} through ${cut}.`, ...(evidence ? { evidence } : {}),
  });
  const checkpoint = check('Standing questions recorded', [issued.cid, accepted.cid]);
  const issue = check('Issue register complete in citation order', [checkpoint.cid], [...offers]);
  const receipt = (address: string, prior?: string) => check('Customer accepted this occurrence',
    [prior ?? checkpoint.cid], [address, ...(prior ? [portableAddress({ cid: prior })] : [])]);
  const close = (tip: string) => check('Acceptance register complete through this receipt', [tip],
    [portableAddress({ cid: tip })]);
  return { register, invoice, bill, issued, accepted, checkpoint, issue, offers, receipt, close };
}

// The producer chooses a history. Readers only know how to verify one link.
// Reconstruct each candidate to check the exact occurrence, cut and parents.
function observations(batch: SkyBatch, scene: ReturnType<typeof standingCase>) {
  const records = new Map(batch.nodes.map(n => [n.cid, n.record as InquiryNote]));
  const receipts = new Map<string, { prior: string; note: Note }>();
  const closures: { tip: string; note: Note }[] = [];
  const events: Event[] = [];
  for (const cid of [...batch.inquiryCids!].sort()) {
    if (cid === scene.issue.cid) events.push(['issue-close', scene.issue, false]);
    const record = records.get(cid)!;
    if (record.kind !== 'check' || !record.evidence?.length) continue;
    const [address, predecessor] = record.evidence;
    if (scene.offers.includes(address!)) {
      const prior = predecessor && parseAddress(predecessor).cid;
      const note = scene.receipt(address!, prior);
      if (note.cid === cid) receipts.set(cid, { prior: prior ?? scene.checkpoint.cid, note });
    } else {
      const tip = parseAddress(address!).cid;
      const note = scene.close(tip);
      if (note.cid === cid) closures.push({ tip, note });
    }
  }
  let tip: Note | undefined;
  while (receipts.size) {
    const prior = tip?.cid ?? scene.checkpoint.cid;
    const next = [...receipts.values()].filter(r => r.prior === prior);
    if (next.length !== 1) {
      // Missing predecessor or competing successors: never choose by CID.
      for (const r of receipts.values()) events.push(['receipt', r.note, true]);
      break;
    }
    tip = next[0]!.note;
    events.push(['receipt', tip, false]);
    receipts.delete(tip.cid);
  }
  for (const c of closures) events.push(['acceptance-close', c.note, c.tip !== tip?.cid]);
  return { events, tip };
}

// Reconstruct a causal prefix in a fresh process. The same observations go to
// both owners; only each ledger's premise index may call its reevaluator.
export function readStanding(batch: SkyBatch, reader: Reader) {
  const scene = standingCase(batch);
  const present = new Set(batch.inquiryCids);
  const has = (note: Note) => present.has(note.cid);
  if (![scene.issued, scene.accepted, scene.checkpoint].every(has)) throw Error('Missing standing commitments');
  const { events, tip } = observations(batch, scene);
  const question = scene[reader];
  const required: readonly Subject[] = rules[reader];
  const kind = 'cli_observation', corpusId = scene.checkpoint.cid;
  const initial = recordConclusion(createObserverLedger(question.cid), {
    corpusId, conclusionId: reader, recipeId: question.cid, createdAt: cut,
    premises: required.map(subjectKey => ({ subjectKey, kind, contentCid: null, status: 'missing' })),
    status: 'incomplete', summary: `Need ${required.join(', ')}`,
  });
  let { ledger } = initial, head = initial.conclusion;
  const trace = [];
  const text = (address: string) => {
    const { cid, passage } = parseAddress(address);
    return documentText(batch.nodes.find(n => n.cid === cid)!)!.slice(passage!.startUtf16, passage!.endUtf16);
  };
  for (const [subjectKey, note, invalid] of events) {
    const observation = createObservation({ subjectKey, kind, corpusId, contentCid: note.cid,
      status: invalid ? 'refuted' : 'witnessed', summary: note.record.body, observedAt: cut });
    const result = ingestObservation(ledger, observation, { reevaluate(previous) {
      if (invalid || previous.status === 'contradicted')
        return { status: 'contradicted', summary: 'Check receipt chain and closure' };
      const missing = previous.premises.filter(p => !p.contentCid && p.subjectKey !== subjectKey);
      if (missing.length) return { status: 'incomplete', summary: `Need ${missing.map(p => p.subjectKey).join(', ')}` };
      const address = reader === 'issued' ? scene.issue.record.evidence!.at(-1)! : tip!.record.evidence![0]!;
      const amount = (a: string) => BigInt(text(a).split(' ')[1]!);
      const delta = amount(scene.bill) - amount(address);
      return { status: 'verified', summary: text(scene.bill).endsWith(' USD') ? `$${delta}` : `${delta} EUR`, payload: address };
    } });
    ledger = result.ledger;
    head = result.newConclusions[0] ?? head;
    trace.push({ subjectKey, observation: observation.observationCid, classification: result.event.classification,
      prompted: result.event.promptedConclusionIds, head: head.conclusionCid, status: head.status, summary: head.summary });
  }
  const evidence = [scene.bill, ...(head.payload ? [String(head.payload)] : []),
    ...events.filter(([key]) => required.includes(key)).map(([, n]) => portableAddress({ cid: n.cid }))];
  const reply = createInquiryNote({ kind: 'reply', authorLabel: question.record.authorLabel,
    subjectCids: [scene.register, scene.invoice], inReplyToCid: question.cid,
    consultedCids: evidence.map(a => parseAddress(a).cid), evidence,
    body: `Last ${reader} through ${cut}: ${head.summary}.` });
  return { question: question.cid, initial: initial.conclusion.conclusionCid, trace, head: head.conclusionCid,
    status: head.status, summary: head.summary, address: head.payload ?? null,
    missing: head.status === 'incomplete' ? head.premises.filter(p => !p.contentCid).map(p => p.subjectKey) : [],
    landed: has(reply) ? reply.cid : null, draft: has(reply) ? null : reply };
}

// Local register policy: a question alone is not a request. Reproduce the
// current incomplete reply and require its exact CID on the shared record.
// Only consider preauthorized holdings; the ability to construct a plausible
// closure from a public receipt is not evidence that we have one.
export function supplyStanding(batch: SkyBatch, holdings: readonly Note[]) {
  const scene = standingCase(batch);
  const requests = (['issued', 'accepted'] as const).map(reader => readStanding(batch, reader))
    .filter(r => r.landed && r.missing.length);
  const present = new Set(batch.nodes.map(n => n.cid));
  const proposals = new Map<string, { trigger: string; note: Note }>();
  for (const note of holdings) {
    if (present.has(note.cid) || !note.record.consultedCids.every(id => present.has(id))) continue;
    // Use the reader's own scope and chain checks, never a substring in a reply.
    const { events } = observations(appendInquiry(batch, note), scene);
    const event = events.find(([, witness]) => witness.cid === note.cid);
    if (!event || event[2]) continue;
    const request = requests.find(r => r.missing.includes(event[0]));
    if (request) proposals.set(note.cid, { trigger: request.landed!, note });
  }
  return [...proposals.values()];
}
