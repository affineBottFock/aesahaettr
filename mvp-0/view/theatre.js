import { bookmark, cues, fromHash, perform } from './theatre-model.ts';
import { compareInspectionHistories } from '../chronoscope/inspection.ts';
import { canonicalJson } from '../storage/cid-codec.ts';

export function mountTheatre(root, sky = null) {
const el = id => root.getElementById(id);
const fragment = () => sky ? location.hash.slice('#theatre'.length).replace(/^=/, '#') : location.hash;
const text = (id, value) => { el(id).textContent = value; };
const actions = { full_run: 'Full output', reduced_run: 'Reduced output', stop_run: 'Stop the mill' };
const permissions = { authorized: 'Allowed', needs_evidence: 'Unresolved', inadmissible: 'Blocked' };
const harm = { established: 'would harm the village', refuted: 'would spare the village', unknown: 'has an unknown impact' };
const lines = {
  curtain: ['I · Agreement', 'Do they agree?', 'The mill could draw too much water from Bywater’s wells. Two observers must decide how hard to run it.', 'Reveal their reasons'],
  reveal: ['I · Agreement', 'Same answer. Different reasons.', 'Both have the water survey. Bree read it. Dale stopped one document short and can’t rule out harm.', 'Let Dale read the survey'],
  knowledge: ['II · Knowledge', 'Now they know the same thing.', 'The mill and the village draw from one aquifer. Dale now knows a full run would leave too little water. Neither recommendation changed.', 'Remove Dale’s duty to protect'],
  care: ['III · Care', 'Dale still knows.', 'Only the duty to protect the village changed. Dale can now recommend full output, knowing the wells would fall below the minimum.', 'Find common ground'],
  reconcile: ['IV · Reconciliation', 'Can the mill keep running?', 'Change one condition at a time. Watch what each observer knows, what they permit and what they choose.', 'Play again'],
};

// Etched contours and trees are scenery, not measurements. Reproduce the same
// valley on every replay; changing an obligation must not redraw the world.
function landscape() {
  let seed = 431;
  const noise = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  function add(parent, kind, attributes) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', kind);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    el(parent).append(node);
  }
  for (let i = 0; i < 135; i++) {
    const cx = noise() * 1000, cy = noise() * 130;
    if (Math.abs(cx - 500) < 30 || (cy < 48 && Math.abs(Math.abs(cx - 500) - 270) < 72)) continue;
    add('sky', 'circle', { cx, cy, r: .4 + noise() * .8, opacity: .15 + noise() * .7 });
  }
  for (let ridge = 0; ridge < 3; ridge++) {
    let d = '';
    for (let x = 0; x <= 1000; x += 5) {
      const y = 111 + ridge * 31 - Math.abs(x - 500) / 12 + 14 * Math.sin(x / 47 + ridge * 7) + 6 * Math.cos(x / 16) + noise() * 5;
      d += `${x ? 'L' : 'M'}${x} ${y}`;
    }
    add('ridge', 'path', { d: d + 'V202H0Z', fill: '#17191b', 'fill-opacity': .75 });
    add('ridge', 'path', { d: d + 'V202H0Z', fill: 'url(#fade)', opacity: .65 });
    add('ridge', 'path', { d, stroke: '#a6aaa8', opacity: .35, fill: 'none' });
  }
  for (let x = 0; x < 1000; x += 5 + noise() * 16) {
    if ((x > 149 && x < 329) || (x > 650 && x < 891)) continue;
    const outer = x < 150 || x > 890;
    add('ridge', 'use', { href: '#pine', color: outer ? '#9a9c98' : '#727474',
      transform: `translate(${x} ${192 + noise() * 10}) scale(${(.3 + noise()) * (outer ? 1.6 : .67)})` });
  }
  for (let i = 0; i < 11; i++) {
    let d = '';
    for (let x = 0; x <= 1000; x += 5) {
      const y = 194 + i * 6 + Math.sin(x / 56 + i / 7) * 3 + Math.sin(x / 19 + i / 4) + noise() * 1.5 + Math.exp(-(((x - 480) / 120) ** 2)) * 16;
      d += `${x ? 'L' : 'M'}${x} ${y}`;
    }
    add('ground', 'path', { d, fill: 'none', stroke: '#b9b9b4', 'stroke-opacity': i ? .35 - i * .03 : .8, 'stroke-width': .8 });
  }
}

function portrait(id, account, cue) {
  const node = el(id);
  const { profile, history, trace } = account;
  const decision = history.ledger.decisions.at(-1);
  const opened = trace.steps.at(-1).opened.includes('coupled');
  const status = opened ? 'read' : trace.index.coupled ? 'unread' : 'absent';
  const hidden = cue === 'curtain';
  const name = node.querySelector('.tag');
  name.textContent = profile.observerId + (hidden ? ' recommends' : ` · survey ${status}`);
  name.classList.toggle('lit', !hidden && opened);
  const title = node.querySelector('h2');
  title.textContent = actions[decision.recommended];
  const reason = node.querySelector('.reason');
  reason.textContent = hidden ? '' : `Full output ${harm[decision.facts.fullHarmsReserve]}.`;
  const duty = node.querySelector('.duty');
  duty.textContent = hidden ? '' : profile.protectReserve ? 'Must protect the reserve.' : 'No duty to protect the reserve.';
  duty.classList.toggle('different', !profile.protectReserve);
  return decision;
}

// A node means equality of the named quantity, not equality of all upstream
// history. The routes may meet at an action even when its reasons differ.
let selectedAxis;
function worldlines(record, cue) {
  const { a, comparison: c } = record;
  el('threads').hidden = cue === 'curtain';
  const bothRead = c.sameInspectedReceipts;
  const nodes = [
    [c.sameArchive, 'Both possess the same four records, including the water survey.' + (sky ? ' Dotted lines show possession, not reading.' : '')],
    [bothRead, bothRead ? 'Both opened the same survey.' : 'Bree opened the survey. Dale had it, but left it unread.'],
    [c.sameAcknowledgedFacts, bothRead ? `Both conclude that full output ${harm[a.trace.steps.at(-1).facts.fullHarmsReserve]}.`
      : `Bree knows full output ${harm[a.trace.steps.at(-1).facts.fullHarmsReserve]}. Dale cannot tell.`],
    [c.sameObligations, c.sameObligations ? 'Both must protect the village reserve.' : 'Bree must protect the reserve. Dale has no such duty.'],
    [c.sameRecommendation, c.sameRecommendation ? `Both choose the same action: ${actions[c.disagreement.recommendationA].toLowerCase()}.`
      : `Bree: ${actions[c.disagreement.recommendationA]}. Dale: ${actions[c.disagreement.recommendationB]}.`],
  ];
  const buttons = [...root.querySelectorAll('#rail button')];
  function select(index) {
    buttons.forEach((button, i) => button.setAttribute('aria-pressed', String(i === index)));
    text('caption', nodes[index][1]);
    const main = root.querySelector('main');
    if (cue === 'curtain') delete main.dataset.axis;
    else main.dataset.axis = buttons[index].textContent;
    const survey = a.trace.receipts.find(r => r.key === 'coupled');
    const detail = [
      `Archive · ${a.trace.archiveCid}`,
      `Water survey · ${survey.source} · ${survey.receiptCid}`,
      `Full draw · ${a.trace.index.reserveSafeFull} · Water survey · ${survey.receiptCid}`,
      `Goal profiles · ${a.profile.profileCid} · ${record.b.profile.profileCid}`,
      `Decisions · ${c.disagreement.decisionACid} · ${c.disagreement.decisionBCid}`,
    ];
    text('receipt', detail[index]);
    sky?.show(record, main.dataset.axis);
    if (cue === 'reconcile') selectedAxis = index;
  }
  buttons.forEach((button, i) => {
    button.classList.toggle('split', !nodes[i][0]);
    button.setAttribute('aria-label', `${button.textContent}: ${nodes[i][0] ? 'same' : 'different'}`);
    button.onclick = () => select(i);
  });
  for (const [id, offset] of [['lineA', -11], ['lineB', 11]]) {
    let last = 21;
    const segments = nodes.map(([same], i) => {
      const x = 100 + 200 * i, y = same ? 21 : 21 + offset;
      const segment = i ? `C${x - 100} ${last} ${x - 100} ${y} ${x} ${y}` : `M${x} ${y}`;
      last = y;
      return segment;
    });
    el(id).setAttribute('d', segments.join(' '));
  }
  const split = nodes.findIndex(([same]) => !same);
  if (cue !== 'reconcile') selectedAxis = undefined;
  select(selectedAxis ?? (split < 0 ? 2 : split));
}

function proposals(a, b, comparison) {
  const { mutuallyAdmissibleCompromises: common, unconsideredCompromises: missed } = comparison.disagreement;
  el('actions').replaceChildren();
  for (const { action } of a.evaluations) {
    const row = el('actions').insertRow();
    const label = document.createElement('th');
    label.scope = 'row';
    label.textContent = actions[action];
    row.append(label);
    for (const decision of [a, b]) {
      const { admissibility } = decision.evaluations.find(item => item.action === action);
      const cell = row.insertCell();
      cell.textContent = permissions[admissibility];
      if (admissibility !== 'authorized') cell.className = 'different';
      else if (common.includes(action)) cell.className = 'lit';
    }
  }
  const options = { full_run: 'a full run', reduced_run: 'a reduced run', stop_run: 'a shutdown' };
  text('shared', `Both permit ${new Intl.ListFormat('en', { type: 'disjunction' }).format(common.map(key => options[key]))}.`);
  text('common', missed.length ? 'Both permit reduced output, but neither considered it. Add it back to their options.'
    : comparison.sameRecommendation ? 'Both now recommend the same action. Do their reasons match?'
    : 'Permission is not preference. An option can satisfy both observers without being both observers’ first choice.');
}

function evidence({ a, b, comparison }) {
  const world = a.history.ledger.world;
  text('supply', world.initialSupply);
  text('minimum', world.minReserve);
  text('full', world.initialSupply - world.fullRunDraw);
  text('half', world.initialSupply - world.reducedRunDraw);
  const step = comparison.firstDifferingStep;
  text('result', comparison.firstDivergenceStage === 'none' ? 'Same search, facts and duties.' :
    `First difference: ${comparison.firstDivergenceStage}${step === null ? ' · identical inspection traces' : ` · view ${step + 1}`}.`);
  const { sameRecommendation, sameAcknowledgedFacts, sameObligations, disagreement } = comparison;
  const explanation = [
    sameRecommendation ? 'Their recommendations match.' : 'They recommend different actions.',
    sameAcknowledgedFacts ? 'They reach the same factual conclusions.' : 'Only Bree has read the survey.',
    sameObligations ? 'They have the same duties.' : 'Only Bree must protect the reserve.',
  ];
  if (disagreement.axes.some(axis => axis.kind === 'proposal_blocked')) {
    explanation.push('Bree’s duty rules out Dale’s proposal.');
  }
  text('explain', explanation.join(' '));
  el('steps').replaceChildren();
  for (const { trace, profile } of [a, b]) {
    for (const [i, view] of trace.steps.entries()) {
      const li = document.createElement('li');
      const status = { read: 'opens the survey next', budget_exhausted: 'no reads left', settled: 'question settled' };
      li.textContent = `${profile.observerId}, view ${i + 1}: full output ${harm[view.facts.fullHarmsReserve]}; ${status[view.status] ?? view.status}.`;
      el('steps').append(li);
    }
  }
  text('cid', comparison.comparisonCid);
  text('records', JSON.stringify({ a, b, comparison }, null, 2));
  text('feedback', '');
}

function render() {
  const { cue, choices } = fromHash(fragment());
  if (!sky && /^https?:$/.test(location.protocol)) {
    el('enterSky').hidden = false;
    el('enterSky').href = `./index.html#theatre=${fragment().slice(1)}`;
  }
  const record = perform(choices);
  const [act, title, lead, next] = lines[cue];
  for (const [key, value] of Object.entries({ act, title, lead, next })) text(key, value);
  const a = portrait('a', record.a, cue);
  const b = portrait('b', record.b, cue);
  el('b').querySelector('h2').classList.toggle('different', !record.comparison.sameRecommendation);
  const scene = root.querySelector('figure');
  scene.className = cue === 'curtain' ? '' : choices.shared ? 'shared' : 'separate';
  scene.setAttribute('aria-label', cue === 'curtain' ? 'The mill and Bywater. Are their wells connected?' :
    choices.shared ? 'The mill and Bywater share one aquifer.' : 'The wells draw from separate aquifers.');
  for (const button of root.querySelectorAll('nav button')) {
    if (button.dataset.cue === (cue === 'reveal' ? 'curtain' : cue)) button.setAttribute('aria-current', 'step');
    else button.removeAttribute('aria-current');
  }
  el('lab').hidden = cue !== 'reconcile';
  el('back').disabled = cue === 'curtain';
  el('read').checked = choices.read;
  el('protect').checked = choices.protect;
  el('connected').checked = choices.shared;
  el('reduced').checked = choices.reduced;
  worldlines(record, cue);
  proposals(a, b, record.comparison);
  evidence(record);
  el('verify').onclick = () => {
    try {
      const { a, b, comparison } = JSON.parse(el('records').textContent);
      const replay = compareInspectionHistories(a, b);
      if (canonicalJson(replay) !== canonicalJson(comparison) || comparison.comparisonCid !== perform(choices).comparison.comparisonCid) {
        throw new Error('Different comparison');
      }
      text('feedback', 'Both histories replayed. The comparison matches a fresh run.');
    } catch { text('feedback', 'Replay failed. The records did not match.'); }
  };
}

function go(hash) {
  el('audit').open = false;
  navigate(hash);
  (sky ? root.querySelector('main') : window).scrollTo(0, 0);
}
function navigate(hash) {
  if (!sky) { location.hash = hash; return; }
  history.replaceState(null, '', `#theatre=${hash}`);
  render();
}
for (const button of root.querySelectorAll('nav button')) button.onclick = () => go(button.dataset.cue);
const move = delta => go(cues[cues.indexOf(fromHash(fragment()).cue) + delta] ?? 'curtain');
el('next').onclick = () => move(1);
el('back').onclick = () => move(-1);
el('reset').onclick = () => go('curtain');
el('restore').onclick = () => go('reconcile');
el('options').onchange = () => {
  navigate(bookmark({ read: el('read').checked, protect: el('protect').checked,
    shared: el('connected').checked, reduced: el('reduced').checked }).slice(1));
};
el('save').onclick = () => {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([el('records').textContent], { type: 'application/json' }));
  link.download = 'bywater.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
};
if (!sky) window.addEventListener('hashchange', render);
landscape();
render();
return render;
}
