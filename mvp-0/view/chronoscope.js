import { caseArchive, papers, startCase, updateCase } from '../chronoscope/gate-story.ts';
import { computeDagJsonCid } from '../chronoscope/observer.ts';
import { verifyAndReplayEvidencePackageOffline } from '../civic/evidence-package.ts';
import { decodeCarV1BrowserSafe } from '../civic/atlas-reader.ts';
import { communityLoss } from '../scripts/community-loss.ts';

const $ = id => document.getElementById(id);
const element = (tag, text) => Object.assign(document.createElement(tag), { textContent: text });
function download(name, data) {
  const link = document.createElement('a');
  const car = data instanceof Uint8Array;
  link.href = URL.createObjectURL(new Blob([car ? data : JSON.stringify(data, null, 2)], {
    type: car ? 'application/vnd.ipld.car' : 'application/json',
  }));
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

let current = startCase();
const names = { quote: 'quote', invoice: 'bill', ticket: 'ticket' };
const labels = { verified: 'Supported by the records', incomplete: 'Not enough evidence', contradicted: 'Conflicting copies' };
function render() {
  const { reading, ledger } = current;
  $('records').replaceChildren();
  for (const key of Object.keys(papers)) {
    const doc = reading[key];
    const card = $(key);
    card.classList.toggle('off', !doc);
    card.querySelector('.value').textContent = !doc ? 'Withheld' : doc.delivered ?? `€${doc.gateEUR + doc.deliveryEUR}`;
    card.querySelector('small').textContent = !doc ? 'Excluded from this check' : doc.delivered ? 'Gate delivered' :
      reading.conflict && key === 'quote' ? 'Other copy: €480 total' : `Gate €${doc.gateEUR} · Delivery €${doc.deliveryEUR}`;
    const button = card.querySelector('button');
    button.textContent = `${doc ? 'Remove' : 'Restore'} ${names[key]}`;
    button.disabled = reading.conflict && key !== 'ticket';
    $('records').append(element('pre', `${key} · ${doc ? JSON.stringify(doc) : 'missing'}\n${computeDagJsonCid(doc ?? papers[key])}`));
  }
  if (reading.conflict) $('records').append(element('pre', `First quote · ${JSON.stringify(papers.quote)}\n${computeDagJsonCid(papers.quote)}`));
  const head = id => ledger.conclusions.find(c => c.conclusionCid === ledger.headByConclusionId[id]);
  const charge = head('charge');
  const answer = $('answer');
  answer.dataset.status = charge.status;
  answer.querySelector('span').textContent = labels[charge.status];
  answer.querySelector('strong').textContent = charge.summary;
  answer.querySelector('p').textContent = head('arrival').summary;
  const last = ledger.events.at(-1);
  const messages = {
    relevant: 'Evidence changed.', contradictory: reading.conflict ? 'Q17 conflicts with the first copy.' : 'Back to the original copy of Q17.',
    unrelated: 'Saturday’s weather has no bearing on either question.', duplicate: 'The same quote information was already recorded.',
  };
  $('event').textContent = last ? `${messages[last.classification]} ${last.promptedConclusionIds.length} of 2 answers rechecked. ${last.skippedConclusionIds.length} unchanged.` :
    'Two independent checks: the price difference and the recorded delivery day.';
  const conflict = document.querySelector('[data-action="conflict"]');
  conflict.disabled = !reading.quote || !reading.invoice;
  conflict.textContent = reading.conflict ? 'Set second copy aside' : 'Show second quote';
  $('copyHint').textContent = conflict.disabled ? 'Restore the quote and bill to compare the two copies.' : reading.conflict ?
    'Q17 says delivery was free in one copy and €60 in the other. Both are retained. Set the second copy aside to return to your original comparison.' :
    'A second copy has the same quote number but lists €60 for delivery. Does the latest arrival win?';
  $('history').querySelector('summary').textContent = `Review history · ${ledger.conclusions.length} entries`;
  $('revisions').replaceChildren(...[...ledger.conclusions].reverse().map(c => {
    const li = element('li', `${c.conclusionId === 'charge' ? 'Price' : 'Day'} · Revision ${c.revision} — ${c.summary}`);
    if (c.supersedesConclusionCid) li.append(element('small', ` Replaces revision ${c.revision - 1}.`));
    return li;
  }));
}
for (const button of document.querySelectorAll('[data-action]')) button.onclick = () => {
  current = updateCase(current, button.dataset.action);
  render();
  if (button.dataset.action === 'conflict') $('history').open = true;
};
$('reset').onclick = () => {
  current = startCase();
  $('story').querySelectorAll('details').forEach(d => { d.open = false; });
  render();
  (document.getElementById('play') ?? document.body).scrollIntoView();
};
$('saveCase').onclick = () => download('gate.car', caseArchive(current));
$('saveLog').onclick = () => download('gate-history.json', current.ledger);
render();

const { carBase64, ...inputs } = JSON.parse($('fixture').textContent);
const carBytes = Uint8Array.from(atob(carBase64), c => c.charCodeAt(0));
const resources = {
  'evidence.car': carBytes, 'recipe.json': inputs.recipe,
  'pinned-roots.json': inputs.expectedSliceRoots, 'inquiry.json': inputs.expectedInquiry,
};
for (const [name, data] of Object.entries(resources)) {
  const button = element('button', name);
  button.onclick = () => download(name, data);
  $('downloads').append(button);
}

function showReadings(provisions, blocks) {
  const available = new Map();
  const keys = {
    'ukpga/1998/46#section-57': ['S', 'Scotland §57'],
    'ukpga/1998/47#section-24': ['N', 'Northern Ireland §24'],
  };
  const update = () => {
    const result = communityLoss(available);
    $('loss').dataset.status = result === null ? 'incomplete' : 'verified';
    $('loss').textContent = result === null ? 'Unknown. Restore both versions of either section to check again.' :
      result ? 'Yes. At least one complete pair shows the phrase disappearing.' : 'No. The selected readings rule out both changes.';
  };
  $('choices').replaceChildren();
  $('passages').replaceChildren();
  for (const p of provisions) {
    const text = JSON.parse(new TextDecoder().decode(blocks.get(p.sectionBlockCid))).markdown;
    const key = keys[p.canonicalUri];
    const title = `${key?.[1] ?? p.canonicalUri} · ${p.variant}`;
    const details = element('details', '');
    details.append(element('summary', title), element('pre', text), element('code', p.sectionBlockCid));
    $('passages').append(details);
    if (!key) continue;
    const id = key[0] + (p.variant === 'enacted' ? '0' : '1');
    const label = element('label', title);
    const input = Object.assign(document.createElement('input'), { type: 'checkbox', checked: true });
    available.set(id, text);
    input.onchange = () => {
      if (input.checked) available.set(id, text); else available.delete(id);
      update();
    };
    label.prepend(input);
    $('choices').append(label);
  }
  if (available.size !== 4) throw new Error('Expected both versions of each section.');
  update();
}
async function check() {
  $('check').disabled = true;
  $('verified').hidden = true;
  $('report').textContent = 'Verifying the archive on this device…';
  try {
    const r = await verifyAndReplayEvidencePackageOffline({ carBytes, ...inputs });
    if (!r.inquiryBinding.checked || !r.inquiryBinding.matched || !r.allProvisionsVerified ||
        !r.allExactQuotesVerified || !r.allDiscrepanciesReproduced || r.inquiryOutcome !== 'discrepancy_found' ||
        r.verifiedProvisions.length !== 8 || r.exactTextChecks.length !== 7 || r.discrepancyChecks.length !== 1 ||
        r.inferredSequenceCount !== 1 || r.missingPremises.length !== 1) throw new Error('Unexpected replay result.');
    const { blocks } = await decodeCarV1BrowserSafe(carBytes);
    showReadings(r.verifiedProvisions, new Map(blocks.map(b => [b.cid, b.bytes])));
    $('report').textContent = `${r.verifiedProvisions.length}/${inputs.recipe.provisions.length} provisions verified · ${r.exactTextChecks.length} quotes checked · ${r.discrepancyChecks.length} wording discrepancy reproduced.`;
    const [scotland, ni] = r.discrepancyChecks[0].operations;
    if (scotland?.operation !== 'omit_words' || ni?.operation !== 'omit_provision') throw Error('Missing target-specific instructions.');
    $('gap').textContent = `Schedule 3, paragraph 1(a): omit “${scotland.operand}” from Scotland §57(2). Paragraph 3(a): omit Northern Ireland §24(1)(b) itself. The 2011 terminology order is a lead. This archive contains no dated intermediate readings.`;
    $('verified').hidden = false;
  } catch (error) {
    $('report').textContent = `Could not verify this example. ${error.message}`;
  } finally {
    $('check').disabled = false;
  }
}
function select(law) {
  $('story').hidden = law;
  $('law').hidden = !law;
  $('lawTab').setAttribute('aria-pressed', String(law));
  $('storyTab').setAttribute('aria-pressed', String(!law));
  if (law && $('verified').hidden && !$('check').disabled) void check();
  (document.getElementById('play') ?? document.body).scrollIntoView();
}
$('lawTab').onclick = $('next').onclick = () => select(true);
$('storyTab').onclick = $('back').onclick = () => select(false);
$('check').onclick = check;
