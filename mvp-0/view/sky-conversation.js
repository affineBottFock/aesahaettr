import { conversationTurns, createInquiryNote, documentText, passageFromSelection, resolvePassage } from './sky-inquiry-record.ts';
import { appendInquiry } from './sky-ingest.ts';

// A view over ordinary notes. Reading a turn never adds it to an outgoing assignment.
export function conversation(panel, { current, land, select, jobs }) {
  const box = document.createElement('details');
  box.id = 'skyConversation';
  box.hidden = true;
  box.innerHTML = `<summary>Conversation · <span></span></summary>
    <small>References first, not time order. Unsigned labels. Select words to ask a worker, or reply directly.</small>
    <div id="skyTurns" aria-label="Conversation turns"></div>
    <form hidden><div class="sky-row"><strong></strong><button class="btn" type="button">Discard</button></div>
      <blockquote></blockquote>
      <div class="sky-row"><input name="author" maxlength="80" aria-label="Conversation name" placeholder="Name (optional)">
        <select aria-label="Follow-up destination"><option value="fixture">Offline rehearsal</option>
        <option value="ollama">Local Qwen</option><option value="external">External chat</option></select></div>
      <textarea name="body" rows="3" maxlength="4096" required aria-label="Conversation message"></textarea>
      <small>Landing shares the note with linked tabs. No private marks or other turns are included.</small>
      <button class="btn primary" type="submit"></button></form>
    <p class="warning" role="alert"></p>`;
  panel.querySelector('#skyActivity').after(box);
  const el = s => box.querySelector(s);
  const list = el('#skyTurns'), form = el('form'), body = form.elements.body;
  const dest = el('select'), error = el('[role=alert]');
  dest.options[1].disabled = !jobs.local;
  dest.value = jobs.local ? 'ollama' : 'external';
  const rows = new Map();
  let target;
  function reveal() {
    if (panel.classList.contains('compact')) panel.querySelector('#toggleBatch').click();
    box.hidden = false;
    box.open = true;
  }
  function compose(cid, passage) {
    reveal();
    if (body.value) {
      error.textContent = 'Finish or discard your current message first.';
      body.focus(); return;
    }
    const nodes = new Map(current().nodes.map(n => [n.cid, n]));
    const node = nodes.get(cid);
    const quote = passage ? resolvePassage({ nodes }, { subjectCids:[cid], passage }) : documentText(node);
    if (!quote?.trim()) { error.textContent = 'Select a nonblank passage.'; return; }
    target = { cid, passage };
    el('strong').textContent = `${passage ? 'Ask about' : 'Reply to'} · ${node.record.authorLabel || node.label}`;
    el('blockquote').textContent = quote;
    dest.hidden = !passage;
    body.placeholder = passage ? 'What should the next reader check?' : 'Write your reply…';
    el('[type=submit]').textContent = passage ? 'Land question & preview' : 'Land reply';
    error.textContent = '';
    form.hidden = false;
    form.scrollIntoView({ block:'nearest' });
    body.focus();
  }
  function reset() {
    target = undefined;
    form.hidden = true;
    body.value = error.textContent = el('blockquote').textContent = '';
  }
  el('[type=button]').onclick = reset;
  form.onsubmit = event => {
    event.preventDefault();
    const { cid, passage } = target;
    const authorLabel = form.elements.author.value.trim() || 'Anonymous';
    try {
      if (passage) {
        jobs.followUp({ sourceCid:cid, ...passage }, authorLabel, body.value, dest.value);
      } else {
        const batch = current();
        const parent = batch.nodes.find(n => n.cid === cid).record;
        const { subjectCids, passage, compositionCid } = parent;
        const reply = createInquiryNote({ subjectCids, passage, compositionCid, kind:'reply', inReplyToCid:cid, authorLabel,
          body:body.value, consultedCids:[] });
        const updated = appendInquiry(batch, reply);
        if (updated === batch) throw new Error('This reply is already in the exchange.');
        land(updated, reply.cid);
        rows.get(reply.cid).scrollIntoView({ block:'nearest' });
      }
      reset();
    } catch (err) { error.textContent = err.message; }
  };
  function button(label, click) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'btn'; b.textContent = label; b.onclick = click;
    return b;
  }
  function rowFor({ cid, note }) {
    const row = document.createElement('article');
    const heading = button(`${note.authorLabel} · ${note.kind} · ${cid.slice(-6)}`, () => select(cid));
    const refs = document.createElement('div');
    const text = document.createElement('textarea');
    text.readOnly = true; text.value = note.body;
    text.rows = Math.min(7, Math.ceil(note.body.length / 42) + 1);
    text.setAttribute('aria-label', `Turn by ${note.authorLabel}`);
    const follow = button('Ask about selection', () => compose(cid,
      passageFromSelection(note.body, text.selectionStart, text.selectionEnd)));
    follow.disabled = true;
    text.onselect = text.onselectionchange = text.onkeyup = text.onpointerup = () => {
      follow.disabled = text.selectionStart === text.selectionEnd;
    };
    row.append(heading, refs, text, button('Reply', () => compose(cid)), follow);
    if (note.kind === 'question') row.append(button('Assign', () => jobs.assign({ cid, record:note })));
    return row;
  }
  function update() {
    const batch = current();
    if (!batch.rootCid) return;
    const turns = conversationTurns(batch.nodes);
    box.hidden = !turns.length && !target;
    el('summary span').textContent = `${turns.length} notes`;
    const scroll = list.scrollTop;
    const atEnd = list.scrollHeight - scroll - list.clientHeight < 8;
    turns.forEach((turn, index) => {
      const row = rows.get(turn.cid) || rowFor(turn);
      rows.set(turn.cid, row);
      const refs = row.querySelector('div');
      refs.replaceChildren();
      for (const { kind, cid } of turn.links) {
        const link = button(`${kind} · ${cid.slice(-6)}`, () => rows.get(cid)?.scrollIntoView({ block:'nearest' }));
        link.disabled = !rows.has(cid);
        refs.append(link);
      }
      if (list.children[index] !== row) list.insertBefore(row, list.children[index] ?? null);
    });
    list.scrollTop = atEnd ? list.scrollHeight : scroll;
  }
  return { update, compose, get dirty() { return !!body.value; } };
}
