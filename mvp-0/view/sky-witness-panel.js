import { add, contributions, emptyBook, evidenceClasses, MAX_BOOK, packet, request, returned } from '../chronoscope/witness.ts';
import { getConclusionHistory } from '../chronoscope/observer.ts';
import { decide, inspectBook, readBook, receiveBook, requestHistory, saveBook, singleReturn, verificationLabel, waitingForEvidence, witnessReply } from './sky-witness.ts';
import { clmlText, fromManifest, readUtf8 } from './sky-clml.js';

// A private sidecar. Only a reviewed excerpt can enter the note exchange.
export function witnessPanel(panel, { current, select, land, download, activity, signal }) {
  const box = document.createElement('details');
  box.id = 'skyWitness'; box.hidden = true;
  box.innerHTML = `<summary>Evidence inbox · <span>no requests</span></summary>
    <small>Independent returns can arrive first. Save this inbox separately from the CAR. No automatic sharing, downloads or execution.</small>
    <div class="sky-row"><button class="btn" id="wAsk">Request evidence</button><button class="btn" id="wOffer">Offer evidence</button>
      <button class="btn" id="wSave" disabled>Save inbox</button></div>
    <details id="wImport"><summary>Receive or replay offline</summary>
      <label>Merge requests or returns <input type="file" id="wMerge" accept=".json"></label>
      <label>Reopen saved inbox · empty inbox only <input type="file" id="wReplay" accept=".json"></label>
      <small>Load the matching CAR first. A revised request needs its predecessor; use Save request history for a new peer. Reviews are local, even when a reply is shared.</small>
      <label>UK publisher snapshots · choose manifest.json <input id="wManifest" type="file" accept=".json"></label>
      <label>Then choose dated or enacted section XML <input id="wXml" type="file" accept=".xml" multiple></label>
      <small>Checks selected bytes, provision ID and edition, not publisher identity or legal effect.</small>
    </details>
    <section id="wEditor" hidden><p></p>
      <label>Subject ID<input id="wSubject" placeholder="ukpga/1998/46#section-57-2" maxlength="256"></label>
      <label>Version or date<input id="wVersion" placeholder="2011-04-22" maxlength="100"></label>
      <label>Evidence class<select id="wClass"></select></label>
      <label>Source locator <span></span><input id="wSource" maxlength="1024"></label>
      <div id="wReturn"><label>Contribution<select id="wKind"></select></label>
        <label>Retrieved at · UTC<input id="wTime" placeholder="2026-12-25T00:46:40Z"></label>
        <label>Original UTF-8 file · up to 1 MiB<input id="wRaw" type="file"></label>
        <label>Interpretation · optional, not evidence<textarea id="wMeaning" rows="2" maxlength="4096"></textarea></label></div>
      <div class="sky-row"><button class="btn primary" id="wSubmit"></button><button class="btn" id="wCancel">Cancel</button></div>
    </section><p class="warning" aria-live="polite"></p><div id="wList"></div>`;
  panel.querySelector('#skyJobs').before(box);
  const el = s => box.querySelector(s), editor = el('#wEditor');
  for (const c of evidenceClasses) el('#wClass').add(new Option(c.replaceAll('_',' '), c));
  for (const c of contributions) el('#wKind').add(new Option(c.replaceAll('_',' '), c));
  let book = emptyBook(), dirty = false, editing, seen = 0;
  const warn = msg => { el('.warning').textContent = msg; };
  const save = (value, name) => download(saveBook(value), 'application/json', name + '.witness.json');
  function action(fn) {
    return async () => { warn(''); try { await fn(); } catch (err) { if (!signal.aborted) warn(err.message); } };
  }
  function button(parent, label, fn) {
    const b = document.createElement('button'); b.className = 'btn'; b.textContent = label; b.onclick = action(fn); parent.append(b);
  }
  function line(parent, label, tag = 'small') {
    const n = document.createElement(tag); n.textContent = label; parent.append(n); return n;
  }
  function edit(question, prior, target) {
    if (!editor.hidden) throw Error('Finish or cancel the current entry first');
    if (panel.classList.contains('compact')) panel.querySelector('#toggleBatch').click();
    box.open = true;
    editing = { question, prior };
    editor.hidden = false;
    el('#wReturn').hidden = !!question;
    el('#wEditor p').textContent = question ? `For: ${question.record.body}` : 'Offer a file without waiting for an assignment.';
    el('#wEditor span').textContent = question ? '· optional exact constraint' : '· required';
    el('#wSubject').value = target?.subject ?? '';
    el('#wVersion').value = target?.version ?? '';
    el('#wClass').value = target?.evidenceClass ?? evidenceClasses[0];
    el('#wSource').value = prior?.record.source ?? '';
    el('#wTime').value = el('#wRaw').value = el('#wMeaning').value = '';
    el('#wKind').selectedIndex = 0;
    el('#wSubmit').textContent = !question ? 'Add return locally' : prior ? 'Supersede request' : 'Register request';
    el('#wSubject').focus(); editor.scrollIntoView({ block:'nearest' });
  }
  const ask = node => action(() => {
    box.open = true;
    if (node?.record?.kind !== 'question') throw Error('Pin a landed question as A, or use Request evidence on its card.');
    edit(node, null, node.record.authorLabel === 'UK law example' ? { subject:'ukpga/1998/46#section-57-2', version:'2011-04-22' } : null);
  })();
  el('#wAsk').onclick = () => ask(current().nodes.find(n => n.cid === panel.querySelector('#pins select').value));
  el('#wOffer').onclick = action(() => edit());
  el('#wCancel').onclick = () => { editing = null; editor.hidden = true; warn(''); };
  const title = t => `${t.subject} @ ${t.version} · ${t.evidenceClass.replaceAll('_',' ')}`;
  // Refresh only CAR-dependent controls on tab sync; leave open previews,
  // editor contents and the checked private book intact.
  const replyControls = [];
  function update() {
    const batch = current();
    box.hidden = !batch?.rootCid;
    if (box.hidden || !replyControls.length) return;
    const landed = new Set(batch.nodes.map(n => n.cid));
    for (const refresh of replyControls) refresh(landed);
  }
  function render(view) {
    replyControls.length = 0;
    const list = el('#wList'); list.replaceChildren();
    let waiting = 0, conflicts = 0, pending = 0;
    const matched = new Set();
    function show(parent, m, row) {
      const r = m.record;
      const detail = line(parent, '', 'details');
      line(detail, `${view.times.get(m.id) > seen ? 'New · ' : ''}${r.contribution.replaceAll('_',' ')} · ${m.id.slice(-8)} · ${m.verdict ?? (row ? 'review' : 'unmatched')}`, 'summary');
      line(detail, title(r.target)); line(detail, verificationLabel(m));
      line(detail, `${r.source}\n${r.retrievedAt}\nRaw ${r.blockCid}`);
      const content = line(detail, '', 'pre');
      detail.ontoggle = () => { content.textContent = detail.open ? m.extract : ''; };
      if (r.interpretation) line(detail, `Proposed interpretation only: ${r.interpretation}`, 'p');
      button(detail, 'Save return', () => save(singleReturn(book, m), m.id));
      button(detail, 'Raw bytes', () => download(book.blocks[r.blockCid], 'application/octet-stream', `${r.blockCid}.bin`));
      if (!row) return;
      const reply = witnessReply(current(), row, m);
      const presence = line(detail, '', 'div');
      replyControls.push(landed => {
        presence.replaceChildren();
        if (landed.has(reply.cid)) {
          button(presence, 'Inspect matching reply', () => select(reply.cid));
          if (!m.verdict) line(presence, 'Already in CAR · not yet reviewed here.');
        } else if (m.verdict === 'accept') line(presence, 'Saved acceptance · matching reply not in this CAR.');
      });
      if (!row.active || m.reviewedAtAssessment === row.assessmentCid) return;
      if (m.verdict) line(detail, 'Evidence set changed · optional new decision. Earlier reviews and replies remain.');
      else pending++;
      const preview = line(detail, '', 'details'); line(preview, 'Preview public reply', 'summary');
      line(preview, reply.record.body, 'pre');
      line(detail, 'Approval shares the excerpt and locator as a reply, not the raw file or interpretation. No conflicts are erased.');
      for (const verdict of ['accept','reject']) button(detail, verdict === 'accept' ? 'Approve & land reply' : 'Reject locally', () => {
        const before = current();
        const result = decide(before, book, row, m.id, verdict, clmlText);
        if (result.batch !== before) land(result.batch, result.reply.cid);
        commit(result.book, result.reply ? 'Witness reply approved' : 'Contribution rejected locally');
        if (result.reply) select(result.reply.cid);
      });
    }
    for (const row of view.rows.values()) {
      const history = getConclusionHistory(view.ledger, row.id), head = history.at(-1);
      const conflict = head.status === 'contradicted', missing = waitingForEvidence(row);
      if (missing) waiting++; if (conflict) conflicts++;
      const card = line(list, '', 'article');
      const state = !row.active ? 'Superseded' : [conflict && 'Conflict · compare blocks',
        missing && (head.status === 'incomplete' ? 'Waiting' : 'Waiting · all observations rejected locally'),
        !missing && !conflict && (row.record.recipe === 'utf8-block-v1' ? 'UTF-8 · hash checked only' : 'CLML text available')].filter(Boolean).join(' · ');
      line(card, `${state} · ${title(row.record.target)}`, 'strong');
      const q = current().nodes.find(n => n.cid === row.record.questionCid);
      line(card, q.record.body, 'p'); line(card, `${row.record.recipe} · ${row.id.slice(-8)}${row.record.source ? '\nOnly '+row.record.source : ''}`);
      button(card, 'Inspect question', () => select(q.cid));
      if (row.active) {
        button(card, 'Save request', () => download(JSON.stringify(packet(row.record), null, 2), 'application/json', `${row.id}.request.json`));
        if (row.record.supersedes) button(card, 'Save request history', () => save(requestHistory(view.rows, row.id), row.id));
        button(card, 'Revise', () => edit(q, row, row.record.target));
        button(card, 'Offer file', () => edit(null, row, row.record.target));
      }
      const timeline = line(card, '', 'details'); line(timeline, `History · ${history.length}`, 'summary');
      for (const h of history) line(timeline, `r${h.revision} · ${h.createdAt} · ${h.summary}\n${h.conclusionCid}`);
      for (const m of row.matches) { if (row.active) matched.add(m.id); show(card, m, row); }
    }
    for (const m of view.returns.values()) if (!matched.has(m.id)) show(list, m);
    update();
    el('summary span').textContent = `${waiting} waiting · ${pending} to review locally · ${conflicts} conflicts · ${view.returns.size - matched.size} unassigned`;
    el('#wSave').disabled = !book.entries.length;
    if ([...view.returns.keys()].some(id => view.times.get(id) > seen)) button(list, 'Mark arrivals seen', () => { seen = book.entries.length; render(view); });
  }
  function commit(next, message, restored = false) {
    if (signal.aborted) return;
    if (next === book) { activity('Already in evidence inbox'); return; }
    const view = inspectBook(current(), next, clmlText);
    book = next; dirty = !restored;
    render(view); activity(`${message} · ${view.returns.size} return(s)`);
  }
  el('#wSubmit').onclick = action(async () => {
    const pending = editing;
    const target = { subject:el('#wSubject').value.trim(), version:el('#wVersion').value.trim(), evidenceClass:el('#wClass').value };
    const source = el('#wSource').value.trim();
    let r, raw;
    if (pending.question) r = request(target, current().rootCid, pending.question.cid, source || null, pending.prior?.id);
    else {
      const file = el('#wRaw').files[0]; if (!file) throw Error('Choose an original file');
      const time = el('#wTime').value, kind = el('#wKind').value, interpretation = el('#wMeaning').value;
      raw = await readUtf8(file);
      if (editing !== pending || signal.aborted) return;
      r = returned(target, source, time, raw, kind, interpretation);
    }
    commit(add(book, r, raw), pending.question ? 'Registered evidence request' : 'Local return');
    el('#wCancel').click();
  });
  el('#wSave').onclick = action(() => { save(book, 'inbox'); dirty = false; activity('Inbox download requested · keep the CAR too'); });
  for (const id of ['wMerge','wReplay','wXml']) {
    const input = el('#'+id);
    input.onchange = action(async () => {
      const files = [...input.files]; input.value = ''; if (!files.length) return;
      if (files.reduce((n,f) => n + f.size, 0) > MAX_BOOK + 512) throw Error('Inbox transfer exceeds 8 MiB');
      const skipped = [];
      const incoming = id === 'wXml' ? await fromManifest([...el('#wManifest').files, ...files], reason => skipped.push(reason)) : readBook(await files[0].text());
      if (signal.aborted) return;
      const restore = id === 'wReplay';
      commit(receiveBook(current(), book, incoming, clmlText, restore), restore ? 'Replayed local evidence history' : 'Received evidence', restore);
      if (skipped.length) warn(`Skipped broader provision(s): ${skipped.join('; ')}`);
    });
  }
  return { ask, update, get dirty() { return dirty || !editor.hidden; } };
}
