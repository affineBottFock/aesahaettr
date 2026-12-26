import { caseArchive, papers, startCase, updateCase } from '../chronoscope/gate-story.ts';
import { computeDagJsonCid } from '../chronoscope/observer.ts';
import { verifyAndReplayEvidencePackageOffline } from '../civic/evidence-package.ts';
import { decodeCarV1BrowserSafe } from '../civic/atlas-reader.ts';
import { communityLoss } from '../scripts/community-loss.ts';

const $ = id => document.getElementById(id);
const element = (tag, text, cls) => {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  if (cls) el.className = cls;
  return el;
};
const fmt = n => Number(n).toLocaleString('en-US');
const fmtBytes = b => `${(Number(b) / 1e9).toFixed(2)} GB`;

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

// Theme toggle (dark by default, matching Deliberation Theatre; persisted in localStorage)
const themeBtn = $('themeBtn');
function syncThemeButton() {
  const isDark = (document.documentElement.dataset.theme || 'dark') === 'dark';
  themeBtn.textContent = isDark ? '☀ Light' : '☾ Dark';
  themeBtn.setAttribute('aria-pressed', String(!isDark));
}
themeBtn.onclick = () => {
  const next = (document.documentElement.dataset.theme || 'dark') === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem('aesa-chronoscope-theme', next); } catch {}
  syncThemeButton();
};
syncThemeButton();

// 01 · The gate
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

// Fixture bundle (mini UK legislation CAR + frozen UK audit summary)
const { carBase64, audit, ...inputs } = JSON.parse($('fixture').textContent);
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

// 02 · UK legislation live offline replay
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

// 03 · UK Law Atlas Audit Receipts showcase
function renderAudit() {
  if (!audit) return;
  const inv = audit.inventory;
  const pr = audit.probes;
  const out = audit.outcomes;

  const stats = [
    { k: 'Indexed sections', v: fmt(inv.sections), sub: `${fmt(inv.acts)} instruments (${fmt(inv.xmlActs)} XML, ${fmt(inv.pdfOnlyActs)} PDF-only)` },
    { k: 'Citation edges', v: fmt(inv.citationEdges), sub: `Across ${audit.corporaCount} corpora · ${fmt(inv.slices)} CAR slices (${fmtBytes(inv.totalSliceCarBytes)})` },
    { k: 'BM25 queries run', v: fmt(pr.eligibleQueries), sub: `${fmt(pr.mutualPairs)} reciprocal top-10 pairs · ${fmt(pr.uncitedMutualPairs)} uncited` },
    { k: 'Offline replays', v: `${fmt(audit.replayed)} / ${fmt(audit.scheduled)}`, sub: `${audit.resolveFailed} resolve failures · ${audit.replayFailed} replay failures`, fire: true },
  ];
  $('auditStats').replaceChildren(...stats.map(s => {
    const card = element('div', '', `stat-card${s.fire ? ' fire' : ''}`);
    card.append(element('span', s.k, 'stat-k'), element('span', s.v, 'stat-v'), element('span', s.sub, 'stat-sub'));
    return card;
  }));

  const outcomes = [
    { cls: 'outcome-pill hit', k: 'discrepancy_found', v: fmt(out.discrepancy_found || 0), sub: 'Scotland Act 1998 §57(2) vs Northern Ireland Act 1998 §24(1)(b) — wording discrepancy reproduced offline' },
    { cls: 'outcome-pill lead', k: 'supported_lead', v: fmt(out.supported_lead || 0), sub: '90 in UK Public General Acts, 1 in Acts of the Scottish Parliament — shared F-note target warrants follow-up' },
    { cls: 'outcome-pill', k: 'abstained_unanswered', v: fmt(out.abstained_unanswered || 0), sub: `Includes ${fmt(audit.welshPathChanges.both)} Welsh /welsh/ URL flips flagged after the run; reader refused to guess` },
  ];
  $('auditOutcomes').replaceChildren(...outcomes.map(o => {
    const pill = element('div', '', o.cls);
    pill.append(element('span', o.k, 'stat-k'), element('strong', o.v), element('span', o.sub, 'stat-sub'));
    return pill;
  }));

  $('auditWelshNote').innerHTML = `<b>False leads caught, not hidden.</b> In <b>${fmt(audit.welshPathChanges.both)}</b> of ${fmt(audit.scheduled)} questions, both subjects switched a <code>/welsh/</code> URL path marker between editions (e.g. an English heading turning Welsh). All ${fmt(audit.welshPathChanges.both)} ended <code>abstained_unanswered</code>. Separately, the inventory caught <b>76</b> repeated address groups and excluded ambiguous references instead of letting last-write-wins silently drop variants.`;

  const baseRepo = 'https://github.com/affineBottFock/aesahaettr/tree/main/docs/uk-audit/receipts';
  const cases = [
    {
      cls: 'case-card',
      badge: 'Verified discrepancy · ukpga',
      title: 'Scotland Act 1998 §57(2) & Northern Ireland Act 1998 §24(1)(b)',
      cid: audit.examples.discrepancy_found,
      desc: 'Schedule 3 of the EU (Withdrawal) Act 2018 omits “or with EU law” from Scotland §57(2) (words absent from the enacted text, which said “Community law”), while omitting Northern Ireland §24(1)(b) outright. Witnessed by 8 dated CLML readings.',
      href: `${baseRepo}/${audit.examples.discrepancy_found}`,
    },
    {
      cls: 'case-card warn',
      badge: 'Flagged false lead · wsi (abstained)',
      title: 'Welsh SIs 2022/1259 reg. 13 & 2022/639 reg. 7',
      cid: audit.examples.abstained_unanswered,
      desc: 'Shared loss of “the repayment”, but one edition flipped from English (“Notice of recovery of payment”) to Welsh (“Hysbysiad am adennill taliad”). Kept in the ledger as a transparent counterexample to naive text diffs.',
      href: `${baseRepo}/${audit.examples.abstained_unanswered}`,
    },
  ];
  $('auditCases').replaceChildren(...cases.map(c => {
    const card = element('div', '', c.cls);
    const link = element('a', 'Inspect CAR receipt & recipe on GitHub ↗');
    link.href = c.href;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    card.append(
      element('span', c.badge, 'badge'),
      element('h3', c.title),
      element('code', c.cid, 'cid'),
      element('p', c.desc, 'muted'),
      link,
    );
    return card;
  }));

  // 8 dated CLML publisher readings grouped by subject
  const groups = [
    { key: 'ukpga/1998/46#section-57-2', title: 'Scotland Act 1998 · §57(2)' },
    { key: 'ukpga/1998/47#section-24-1-b', title: 'Northern Ireland Act 1998 · §24(1)(b)' },
  ];
  $('auditTimeline').replaceChildren(...groups.map(g => {
    const col = element('div', '', 'timeline-col');
    col.append(element('h3', g.title));
    const rows = audit.readings.rows.filter(r => r.subject === g.key);
    for (const r of rows) {
      const step = element('div', '', 'reading-step');
      const note = r.omissionMarkerOnly ? ' · editorial omission dots' : '';
      step.append(
        element('div', `${r.version}${note}`, 'reading-date'),
        element('p', `“${r.text}”`, 'reading-text'),
        element('div', `XML sha256 ${r.sha256.slice(0, 16)}… · ${fmt(r.byteCount)} B`, 'reading-hash'),
      );
      col.append(step);
    }
    return col;
  }));

  // 18 corpora breakdown table
  const tbody = $('auditCorporaTable').querySelector('tbody');
  tbody.replaceChildren(...audit.corpora.map(c => {
    const tr = document.createElement('tr');
    const leads = (c.outcomes.supported_lead || 0);
    const hits = (c.outcomes.discrepancy_found || 0);
    const cells = [
      c.corpusId,
      fmt(c.acts),
      fmt(c.sections),
      fmt(c.slices),
      fmt(c.eligibleQueries),
      fmt(c.mutualPairs),
      fmt(c.scheduled),
      hits ? `${leads} / ${hits} ★` : leads ? String(leads) : '—',
      c.welshBoth ? fmt(c.welshBoth) : '—',
    ];
    for (const text of cells) tr.append(element('td', text));
    return tr;
  }));

  // Frozen SHA-256 pins
  const pins = [
    ['Release SHA256SUMS pin', audit.releasePin],
    ['Dated CLML manifest pin', audit.datedPin],
    ['Dated readings package CID', audit.readings.packageCid],
    ['Review sample', `${fmt(audit.sampleSize)} minimum-hash cases · policy ${audit.policy}`],
    ['Witness needs ledger', `${audit.witnesses.observed} dated readings held · ${audit.witnesses.discover_instrument} instruments & ${audit.witnesses.discover_edition} editions open · 0 conflicts`],
  ];
  $('auditPins').replaceChildren(...pins.map(([k, v]) => {
    const row = element('div');
    row.append(element('strong', `${k}: `), document.createTextNode(v));
    return row;
  }));
}
renderAudit();

// Tab navigation (01 · The gate | 02 · UK legislation | 03 · UK audit receipts)
const tabs = {
  story: { panel: $('story'), btn: $('storyTab') },
  law: { panel: $('law'), btn: $('lawTab') },
  audit: { panel: $('audit'), btn: $('auditTab') },
};
function selectTab(name) {
  for (const [key, { panel, btn }] of Object.entries(tabs)) {
    const active = key === name;
    panel.hidden = !active;
    btn.setAttribute('aria-pressed', String(active));
  }
  if (name === 'law' && $('verified').hidden && !$('check').disabled) void check();
  (document.getElementById('play') ?? document.body).scrollIntoView();
}
$('storyTab').onclick = $('back').onclick = $('auditToStory').onclick = () => selectTab('story');
$('lawTab').onclick = $('next').onclick = $('auditToLaw').onclick = () => selectTab('law');
$('auditTab').onclick = $('toAudit').onclick = () => selectTab('audit');
$('check').onclick = check;

if (location.hash === '#audit') selectTab('audit');
else if (location.hash === '#law') selectTab('law');
