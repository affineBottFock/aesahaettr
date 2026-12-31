import { compareSkyRecords, revisionGroups, searchConstellation } from './sky-inspect.ts';
import { createInquiryNote, documentText, INQUIRY_TYPE, passageFromSelection, portableAddress, READER_REFERENCE, replyTarget, resolveEvidence, resolvePassage, verifySelection } from './sky-inquiry-record.ts';
import { showToast } from './state.js';
import { appendInquiry } from './sky-ingest.ts';
import { compose, compareCompositions, replayInquiryLayout, landRecord } from './composition.ts';
import { buildConstellation } from './constellation.ts';
import { REFERENCE_TYPE, referenceCid } from './collection-observation.ts';
import { listLocalCollections, localCollection } from './backend.js';

export async function copyReference(target) {
  const address = portableAddress(target);
  try {
    await navigator.clipboard.writeText(address);
    showToast('Reference copied. Paste in Search (Ctrl/⌘+K).', 3500);
  } catch { window.prompt('Copy this reference, then paste in Search (Ctrl/⌘+K):', address); }
}

export function downloadSky(data, type, name) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([data], { type }));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function describePair(graph, a, b) {
  try {
    const pair = compareSkyRecords(graph, a, b);
    if (pair.kind === 'history') return `First divergence: ${pair.result.firstDivergenceStage}. ${pair.result.summary}`;
    if (pair.kind === 'decision') return `${pair.result.primaryKinds.join(', ').replaceAll('_', ' ')} · ${pair.result.summary}`;
    if (pair.kind === 'passages') return pair.same ? 'Same source and exact selection.'
      : pair.overlap ? `Same source. Selections overlap by ${pair.overlap} UTF-16 units.` : 'Same source. Separate selections.';
    if (pair.kind === 'reader') {
      const edition = pair.sameDocument ? 'Same document edition.' : 'Different document editions.';
      return edition + (pair.sameText === undefined ? '' : pair.sameText ? ' Identical section text.' : ' Different section text.');
    }
    if (pair.kind === 'checks') {
      if (!pair.result) return 'Different references. These results are not comparable.';
      const { agree, onlyA, onlyB, neither, conflicts } = pair.result;
      if (pair.scheme === 'sha256') return `Whole-file reports ${agree ? 'agree' : 'disagree'}. Neither proves possession.`;
      return `${agree} agree · ${conflicts.length} disagree · checked only by A: ${onlyA} · only by B: ${onlyB} · neither: ${neither}`
        + (conflicts.length ? `\nDisputed pieces: ${conflicts.slice(0, 24).join(', ')}${conflicts.length > 24 ? '…' : ''}` : '');
    }
    if (pair.kind === 'support') {
      const { kind, direct, shared, missing } = pair.result;
      const label = { independent_primary_overlap:'Both list the same record directly', transitive_echo_only:'Overlap via another note',
        disjoint_sources:'No shared declared sources', incomplete:'Incomplete reading lists' }[kind];
      return `${label}. ${direct.length} direct · ${shared.length} including indirect · ${missing.length} missing. Self-reported, not proof of independence.`;
    }
    const direction = pair.aCitesB ? pair.bCitesA ? 'Mutual citations' : 'A cites B' : pair.bCitesA ? 'B cites A' : 'No direct citation';
    const titles = pair.sharedCitations.map(id => graph.nodes.get(id)?.label ?? id);
    return [direction, `Shared citations (${titles.length}): ${titles.join(', ') || 'none'}`,
      `Shared headings: ${pair.sharedHeadings.join(', ') || 'none'}`,
      `Shared preview terms: ${pair.sharedTerms.slice(0, 12).join(', ') || 'none'}`].join('\n');
  } catch (error) { return `Cannot verify comparison: ${error.message}`; }
}

export function mountSkyInspector(panel, layer, { select, land, redraw, goTo, signal, selectedMint, jobs, witnesses, chat }) {
  const el = selector => panel.querySelector(selector);
  const searchBar = document.createElement('div');
  el('#pins').before(searchBar);
  searchBar.innerHTML = `<div class="sky-row sky-search">
    <input type="search" maxlength="256" aria-label="Search stars" placeholder="Search titles, excerpts, URLs, notes…">
    <select aria-label="Filter stars"><option value="">All stars</option><option value="unresolved">Unresolved</option>
    <option value="isolated">Isolated</option><option value="shared">Shared by A + B</option><option value="revisions">Revisions</option>
    <option value="unmarked">Not marked</option><option value="unanswered">Unanswered</option></select>
    <button type="button" class="btn" id="nextHit">Next</button></div><small id="hits" aria-live="polite"></small>`;
  el('#raw').insertAdjacentHTML('beforebegin', `<p id="skyDiff" hidden></p>
    <details id="layoutTools" hidden><summary>Reference neighbourhood</summary>
    <div class="sky-row"><select aria-label="Neighbourhood of A"><option value="root">Root</option>
    <option value="p2">Basilica</option><option value="p3-rabbit">Rabbit</option><option value="p3-airplane">Airplane</option></select>
    <button class="btn" id="resetMap">Canonical</button><button class="btn" id="saveMap">Save layout</button></div>
    <p id="mapDiff"></p><label>Load layout <input type="file" accept=".json" id="loadMap"></label>
    <button class="btn" id="askMap">Ask about layout</button><p role="alert"></p></details>`);
  panel.insertAdjacentHTML('beforeend', `<div id="skyCards"></div>
    <section id="inquiryEditor" class="sky-float" hidden aria-label="Write note">
    <div class="sky-row"><strong class="sky-handle">Write note</strong><button class="btn" id="hideDraft">Hide draft</button></div>
    <form><div class="sky-row"><select aria-label="Inquiry kind"><option value="question">Question</option><option value="check">Check</option><option value="reply">Reply</option></select>
    <input name="author" aria-label="Author label" maxlength="80" placeholder="Name (optional)"></div>
    <div id="subjects"></div><textarea name="body" aria-label="Note body" maxlength="4096" rows="5" required placeholder="Write a note…"></textarea>
    <div class="sky-row"><button type="button" class="btn" id="includeMint">Insert selected mint</button><button class="btn primary">Land note</button></div>
    <details><summary>References · <span id="readCount"></span></summary><p id="readList"></p>
    <button type="button" class="btn" id="clearRead">Clear marks</button>
    <button type="button" class="btn" id="retarget">Use current pins</button></details>
    <p role="alert"></p></form></section>`);
  const query = el('.sky-search input'), filter = el('.sky-search select'), next = el('#nextHit');
  const cards = el('#skyCards'), editor = el('#inquiryEditor'), form = editor.querySelector('form');
  const kind = form.querySelector('select'), body = form.elements.body;
  const layout = el('#layoutTools'), neighbourhood = layout.querySelector('select');
  const consulted = new Set(), layouts = new Map();
  let batch, matches = new Set(), target, focus, revisions, graph, receipt;
  let assignments = new Map();
  const pins = () => [layer.focusCid, layer.secondaryCid].filter(Boolean);
  const title = id => layer.label(layer.graph.nodes.get(id) ?? { label:'Unavailable' });
  const positions = new Map();
  function position(box, x, y) {
    box.style.left = `${Math.max(12, Math.min(x, innerWidth - box.offsetWidth - 12))}px`;
    box.style.top = `${Math.max(12, Math.min(y, innerHeight - box.offsetHeight - 12))}px`;
  }
  function place(box, id, second = false) {
    const held = positions.get(id);
    if (held) return position(box, held.x, held.y);
    const stage = document.querySelector('.stage').getBoundingClientRect();
    const point = layer.points.find(p => p.s.cid === id && p.x >= 0 && p.x <= stage.width && p.y >= 0 && p.y <= stage.height);
    const x = point ? stage.left + point.x : Math.max(box.offsetWidth + 40, innerWidth * .4);
    const y = point ? stage.top + point.y : innerHeight * .32;
    const left = x - box.offsetWidth - 30, right = x + 30;
    const limit = panel.getBoundingClientRect().left;
    const first = cards.firstElementChild?.getBoundingClientRect();
    let start = left > 0 || right + box.offsetWidth > limit ? left : right;
    let top = y - 50;
    if (second && first) {
      const beside = first.right + 32;
      start = beside + box.offsetWidth < innerWidth ? beside : first.left - box.offsetWidth - 32;
      if (start < 0) start = first.left < innerWidth / 2 ? innerWidth - box.offsetWidth - 12 : 12;
      top = first.top;
    }
    position(box, start, innerWidth < 810 ? (second ? innerHeight * .48 : 90) : top);
  }
  function draggable(box, id) {
    const grip = box.querySelector('.sky-handle');
    grip.onpointerdown = e => {
      if (e.button !== 0) return;
      grip.setPointerCapture(e.pointerId);
      const dx = e.clientX - box.offsetLeft, dy = e.clientY - box.offsetTop;
      grip.onpointermove = move => {
        position(box, move.clientX - dx, move.clientY - dy);
        positions.set(id, { x:box.offsetLeft, y:box.offsetTop });
      };
      grip.onlostpointercapture = () => { grip.onpointermove = null; };
    };
  }
  window.addEventListener('resize', () => {
    for (const box of panel.querySelectorAll('.sky-float:not([hidden])')) position(box, box.offsetLeft, box.offsetTop);
  }, { signal });
  draggable(editor, 'draft');
  function write() {
    editor.hidden = false;
    el('#resumeDraft').hidden = true;
    place(editor, 'draft', true);
    body.focus({ preventScroll:true });
  }
  el('#hideDraft').onclick = () => { editor.hidden = true; el('#resumeDraft').hidden = false; };
  el('#resumeDraft').onclick = write;
  el('#includeMint').onclick = () => {
    const mint = selectedMint();
    if (!mint?.wireHex) return error(form, 'Select a workspace mint first.');
    const link = `${body.value && !body.value.endsWith('\n') ? '\n' : ''}#m=${mint.wireHex}\n`;
    if (body.value.length + link.length > body.maxLength) return error(form, 'Mint link exceeds the note limit.');
    body.setRangeText(link, body.value.length, body.value.length, 'end');
    error(form, '');
    body.focus();
  };
  const error = (container, text) => { container.querySelector('[role=alert]').textContent = text; };
  function search() {
    layer.searching = !!(query.value.trim() || filter.value);
    matches = searchConstellation(layer.graph, query.value, filter.value, focus?.shared, consulted);
    layer.lit = layer.searching ? matches : focus?.lit ?? new Set();
    next.disabled = !layer.searching || !matches.size || filter.value === 'shared';
    el('#hits').textContent = !layer.searching ? '' : filter.value === 'shared' && !layer.secondaryCid
      ? 'Pin two records to see common ancestors.' : `${matches.size} match${matches.size === 1 ? '' : 'es'} · highlighting only, not a reading list`;
    redraw();
  }
  query.oninput = filter.onchange = search;
  next.onclick = () => {
    const ids = [...matches];
    if (ids.length) select(ids[(ids.indexOf(layer.focusCid) + 1) % ids.length]);
  };
  query.onkeydown = event => { if (event.key === 'Enter') next.click(); };
  function marks() {
    el('#readCount').textContent = `${consulted.size} marked`;
    el('#readList').textContent = consulted.size ? `Consulted: ${[...consulted].map(title).join('; ')}`
      : 'No records marked. Only explicit marks enter your reading list.';
  }
  function button(parent, label, click) {
    const control = document.createElement('button');
    control.type = 'button'; control.className = 'btn'; control.textContent = label;
    control.onclick = click; parent.append(control);
    return control;
  }
  function passagePreview(parent, note) {
    const p = document.createElement('p');
    parent.append(p);
    const { startUtf16, endUtf16 } = note.passage;
    p.title = `Passage [${startUtf16}, ${endUtf16}) · UTF-16`;
    try {
      const quote = resolvePassage(layer.graph, note);
      if (quote === undefined) { p.append('Original document not loaded.'); return false; }
      const mark = document.createElement('mark');
      mark.textContent = quote.length > 360 ? quote.slice(0, 360) + '…' : quote;
      p.append(mark);
      return true;
    } catch (err) { p.append(err.message); return false; }
  }
  function documentReader(card, cid, text, isNote, reference) {
    const reader = document.createElement('textarea');
    reader.readOnly = true; reader.rows = isNote ? 1 : 10; reader.value = text;
    reader.setAttribute('aria-label', isNote ? 'Inquiry text' : 'Document text');
    if (isNote) reader.className = 'sky-body';
    card.append(reader);
    const ask = button(card, 'Ask about selection', () => {
      const passage = passageFromSelection(text, reader.selectionStart, reader.selectionEnd);
      kind.value = 'question';
      setTarget({ subjectCids:[cid], passage });
      write();
    });
    const add = button(card, 'Add passage to job', () => jobs.add(cid,
      passageFromSelection(text, reader.selectionStart, reader.selectionEnd)));
    const follow = button(card, 'Ask worker about selection', () => chat.compose(cid,
      passageFromSelection(text, reader.selectionStart, reader.selectionEnd)));
    const copy = button(card, 'Copy selection reference', () => {
      const passage = passageFromSelection(text, reader.selectionStart, reader.selectionEnd);
      try { verifySelection(text, passage); }
      catch (err) { return showToast(err.message); }
      return copyReference({ cid, reference, passage });
    });
    copy.disabled = ask.disabled = add.disabled = follow.disabled = true;
    reader.onselect = reader.onselectionchange = reader.onkeyup = reader.onpointerup = () => {
      copy.disabled = ask.disabled = add.disabled = follow.disabled = !batch.rootCid || reader.selectionStart === reader.selectionEnd;
    };
    return ({ startUtf16, endUtf16 }) => {
      reader.focus();
      const offset = i => text.slice(0, i).replaceAll('\r\n', '\n').length;
      reader.setSelectionRange(offset(startUtf16), offset(endUtf16));
    };
  }
  let revealPassage;
  const refreshThreads = [];
  function showCard(node) {
    const { cid, record, meta = {} } = node;
    const card = document.createElement('article');
    card.className = 'sky-float';
    const note = node.kind === INQUIRY_TYPE ? record : null;
    const bar = document.createElement('div'); bar.className = 'sky-row';
    const heading = document.createElement('strong'); heading.className = 'sky-handle';
    heading.textContent = note ? `${note.authorLabel} · ${note.kind}` : layer.label(node);
    bar.append(heading); card.append(bar);
    button(bar, 'Go there', () => goTo(cid));
    button(bar, 'Close', () => select(pins().find(id => id !== cid)));
    const info = document.createElement('details');
    info.innerHTML = '<summary>Details</summary>';
    function line(text, tag = 'p', parent = card) {
      const p = document.createElement(tag); p.textContent = text; parent.append(p); return p;
    }
    line(`${node.kind} · ${layer.landings.has(cid) ? 'Groove verified' : 'No landing'}\n${cid}`, 'small', info);
    if (meta.finalUrl) line(meta.finalUrl, 'p', info);
    if (meta.headings?.length) line(meta.headings.join(' · '), 'p', info);
    const text = documentText(node);
    const reader = node.kind === READER_REFERENCE;
    const locator = reader || node.kind === REFERENCE_TYPE ? record : undefined;
    button(card, 'Copy reference', () => copyReference({ cid, reference: locator }));
    const subject = note?.subjectCids.length === 1 ? layer.graph.nodes.get(note.subjectCids[0]) : node;
    if (subject?.kind === READER_REFERENCE) {
      const target = { cid: subject.cid, reference: subject.record, passage: note?.passage };
      if (note?.passage) button(card, 'Copy passage reference', () => copyReference(target));
      button(card, 'Open in reader', () => window.dispatchEvent(new CustomEvent('aesa:follow-reference', {
        detail: portableAddress(target),
      })));
    }
    if (reader) {
      line(`Document: ${record.documentCid}`, 'small', info);
      if (record.section) line(text === undefined
        ? 'No text attached. Open in reader checks for an exact local copy without downloading.'
        : 'Local text only. Selections share offsets, not quotes. Anything you write in a note travels with it.', 'small');
      else line('Whole document reference. Choose Discuss on a section to ask about specific words.', 'small');
    }
    const reference = node.kind === REFERENCE_TYPE ? record : note?.observation?.reference;
    if (reference) {
      const { fingerprint, index, scheme, first, count } = reference;
      const mounted = listLocalCollections().map(localCollection).find(c => c.fingerprint === fingerprint && c.referenceAt);
      const ref = mounted?.referenceAt(index);
      const exact = ref?.reference && referenceCid(ref.reference) === referenceCid(reference);
      line(`Entry ${index + 1} · ${scheme === 'sha256' ? 'Whole-file SHA-256' : `v1 pieces ${first}–${first + count - 1}`}\nManifest SHA-256: ${fingerprint}`, 'small');
      if (exact) button(card, `Inspect reference · ${ref.title}`, () => window.dispatchEvent(new CustomEvent('aesa:open-document', { detail: ref })));
      else line(mounted ? 'This check scope does not match the mounted manifest.' : 'Mount this exact manifest before opening the inquiry to recheck.', 'small');
      if (note) {
        line('Unsigned report of a past read. Not proof of possession or a check of your copy.', 'small');
        const { outcomes, gaps } = note.observation;
        if (scheme === 'sha1') {
          const pieces = { '+': [], '-': [], '?': [] };
          for (let i = 0; i < outcomes.length; i++) pieces[outcomes[i]].push(first + i);
          for (const [code, label] of [['+', 'Matched'], ['-', 'Mismatched'], ['?', 'Unchecked']]) {
            const ids = pieces[code];
            if (!ids.length) continue;
            if (ids.length <= 32) line(`${label} pieces: ${ids.join(', ')}`, 'small');
            else {
              const details = document.createElement('details');
              line(`${label} pieces (${ids.length})`, 'summary', details);
              line(ids.join(', '), 'small', details);
              card.append(details);
            }
          }
        }
        if (gaps) line('Reported gaps (end excluded):\n' + gaps.map(([n, start, length]) => `Entry ${n + 1} [${start}, ${start + length})`).join('\n'), 'small');
      }
    }
    if (text !== undefined) revealPassage = documentReader(card, cid, text, !!note, locator);
    if (note) {
      line('Unsigned author label', 'small', info);
      for (const [ref] of note.body.matchAll(/(?:^|(?<=\s))#m=[a-f0-9]{4,}(?=\s|$)/gi)) {
        const link = document.createElement('a'); link.href = ref; link.textContent = 'Open mint';
        link.target = '_blank'; link.rel = 'noopener noreferrer'; card.append(link);
      }
      if (note.passage && passagePreview(card, note)) {
        const source = layer.graph.nodes.get(note.subjectCids[0]);
        button(card, source.kind === INQUIRY_TYPE ? 'Show in note' : 'Show in document', () => {
          select(source.cid); revealPassage(note.passage);
        });
      }
      for (const [i, { target, state }] of resolveEvidence(layer.graph, note).entries()) {
        const row = line(`Evidence ${i + 1}: `, 'p', info);
        if (state === 'passage' || state === 'record') {
          button(row, title(target.cid), () => {
            select(target.cid);
            if (target.passage) revealPassage(target.passage);
          });
        } else row.append(state === 'missing-text' ? 'Text not mounted. ' : 'Record not loaded. ');
        if (state === 'missing-text' && target.reference?.type === READER_REFERENCE) {
          button(row, 'Open in reader', () => window.dispatchEvent(new CustomEvent('aesa:follow-reference', {
            detail: portableAddress(target),
          })));
        }
        button(row, 'Copy reference', () => copyReference(target));
      }
      if (note.compositionCid) {
        line(`About layout: ${note.compositionCid}`);
        const saved = layouts.get(note.compositionCid);
        if (saved) button(card, 'Save referenced layout', () => saveLayout(saved));
        else line('Layout not loaded. Load its separate JSON under Reference neighbourhood.');
      }
      for (const [label, ids] of [['Subject', note.subjectCids], ['Consulted', note.consultedCids], ['Reply to', [note.inReplyToCid].filter(Boolean)]]) {
        if (!ids.length) continue;
        const list = line(`${label}: `, 'p', label === 'Consulted' ? info : card);
        for (const id of ids) {
          if (layer.graph.nodes.has(id)) button(list, title(id), () => select(id));
          else list.append(`Missing ${id} `);
        }
      }
      const thread = line('');
      refreshThreads.push(() => {
        const replies = batch.nodes.filter(n => n.kind === INQUIRY_TYPE && n.record.inReplyToCid === cid);
        thread.textContent = replies.length ? 'Replies: ' : 'No replies in this collection.';
        for (const reply of replies) button(thread, title(reply.cid), () => select(reply.cid));
      });
      if (note.kind === 'question') {
        button(card, 'Assign', () => jobs.assign(node));
        button(card, 'Request evidence', () => witnesses.ask(node));
      }
      button(card, 'Reply', () => {
        if (cid !== layer.focusCid) select(cid);
        kind.value = 'reply'; retarget(); write();
      });
      button(info, 'Save note JSON', () => downloadSky(JSON.stringify(note, null, 2), 'application/json', `${cid}.json`));
    }
    if (!reader && !reference && !note && text === undefined && meta.excerpt) line(meta.excerpt).className = 'sky-body';
    if (reader || text !== undefined || reference) {
      const list = line('');
      refreshThreads.push(() => {
        const threads = layer.graph.edges.filter(e => e.kind === 'subject' && e.to === cid)
          .map(e => layer.graph.nodes.get(e.from)).filter(n => n.record.kind !== 'reply');
        list.hidden = !threads.length;
        list.textContent = 'Questions and checks: ';
        for (const n of threads) button(list, `${n.record.passage ? 'Passage' : reference ? 'Reference' : 'Document'} · ${title(n.cid)}`, () => select(n.cid));
      });
    }
    const shifted = (note?.subjectCids ?? [cid]).flatMap(id => [...(revisions.get(id) ?? [])]);
    if (shifted.length) line(`Other revisions loaded · original pin unchanged: ${shifted.map(title).join('; ')}`).className = 'warning';
    const out = layer.graph.edges.filter(e => e.from === cid && e.kind === 'citation');
    const missing = layer.graph.unresolved.filter(e => e.from === cid && e.kind === 'citation');
    const links = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = `${out.length} resolved · ${missing.length} unresolved citations`;
    links.append(summary);
    for (const e of out) button(links, title(e.to), () => select(e.to));
    for (const e of missing) { const p = document.createElement('p'); p.textContent = e.to; links.append(p); }
    if (out.length || missing.length) info.append(links);
    button(card, 'Ask / check', () => {
      kind.value = 'question';
      setTarget({ subjectCids:pins() });
      write();
    });
    const mark = button(card, '', () => {
      if (consulted.has(cid)) consulted.delete(cid); else consulted.add(cid);
      mark.setAttribute('aria-pressed', String(consulted.has(cid))); marks(); search();
    });
    mark.textContent = 'Mark as consulted'; mark.setAttribute('aria-pressed', String(consulted.has(cid)));
    card.append(info);
    cards.append(card);
    draggable(card, cid);
    place(card, cid, cid === layer.secondaryCid);
  }
  function retarget(map = false) {
    const first = layer.graph.nodes.get(layer.focusCid);
    if (map) kind.value = 'question';
    const reply = kind.value === 'reply' && first?.kind === INQUIRY_TYPE;
    if (kind.value === 'reply' && !reply) kind.value = 'question';
    setTarget(map ? { subjectCids: [], compositionCid:receipt.cid }
      : reply ? replyTarget(layer.graph, first) : { subjectCids:pins() });
  }
  function setTarget(value) {
    target = value;
    const subjects = el('#subjects');
    subjects.textContent = [target.inReplyToCid ? `Reply to ${title(target.inReplyToCid)}` : '', target.compositionCid ? `Layout: ${target.compositionCid}`
      : `About: ${target.subjectCids.map(title).join('; ') || 'pin a record first'}`].filter(Boolean).join('\n');
    if (target.passage) passagePreview(subjects, target);
    error(form, '');
  }
  kind.onchange = () => { if (kind.value === 'reply' || target?.inReplyToCid) retarget(); };
  el('#retarget').onclick = () => retarget();
  el('#clearRead').onclick = () => { consulted.clear(); marks(); renderCards(); search(); };
  form.onsubmit = event => {
    event.preventDefault();
    try {
      const note = createInquiryNote({ ...target, kind:kind.value, authorLabel:form.elements.author.value.trim() || 'Anonymous',
        body:body.value, consultedCids:[...consulted] });
      const updated = appendInquiry(batch, note);
      if (updated === batch) return error(form, 'This note is already in the exchange.');
      body.value = ''; kind.value = 'question'; target = undefined; consulted.clear(); error(form, ''); editor.hidden = true;
      query.value = filter.value = ''; land(updated, note.cid); select(note.cid);
    } catch (err) { error(form, err.message); }
  };
  function arrange() {
    if (!graph) return;
    const canonical = compose(graph, 'Canonical', new Map());
    receipt = compose(graph, 'Local visitor', assignments);
    const { changes } = compareCompositions(graph, canonical, receipt);
    layer.landings = new Map(Object.entries(batch.landings));
    for (const { cid, to } of changes) layer.landings.set(cid, landRecord(cid, to));
    el('#mapDiff').textContent = `${changes.length} moved from canonical. ${changes.map(c => `${title(c.cid)} → ${c.to}`).join('; ')}`;
    neighbourhood.value = assignments.get(layer.focusCid) ?? 'root';
    redraw();
  }
  neighbourhood.onchange = () => { assignments.set(layer.focusCid, neighbourhood.value); arrange(); };
  el('#resetMap').onclick = () => { assignments.clear(); arrange(); };
  function saveLayout(saved) {
    downloadSky(JSON.stringify(saved, null, 2), 'application/json', `${saved.cid}.layout.json`);
  }
  el('#saveMap').onclick = () => saveLayout(receipt);
  el('#askMap').onclick = () => {
    layouts.set(receipt.cid, receipt); retarget(true); write();
  };
  el('#loadMap').onchange = async event => {
    const file = event.target.files[0]; if (!file) return;
    try {
      if (file.size > 1024 * 1024) throw new Error('Layout exceeds 1 MiB');
      const saved = JSON.parse(await file.text());
      const { assignments: restored, later } = replayInquiryLayout(graph, batch.inquiryCids ?? [], saved);
      assignments = restored; arrange(); receipt = saved;
      layouts.set(saved.cid, saved); renderCards();
      el('#mapDiff').textContent += ` Verified ${saved.cid}. ${later.length} later notes at root, outside this layout.`;
      error(layout, '');
    } catch (err) { error(layout, err.message); }
    event.target.value = '';
  };
  function renderCards(live = false) {
    const selected = pins().map(cid => layer.graph.nodes.get(cid));
    // A live append never changes pinned records. Leave the reader, selection
    // and scroll position in place and only refresh incoming links.
    if (!live) {
      refreshThreads.length = 0;
      cards.replaceChildren();
      for (const node of selected) showCard(node);
    }
    for (const refresh of refreshThreads) refresh();
    el('#skyDiff').hidden = selected.length !== 2;
    el('#skyDiff').textContent = selected.length === 2 ? describePair(layer.graph, ...selected) : '';
  }
  return {
    showPassage(cid, passage) {
      select(cid);
      revealPassage(passage);
    },
    update(value) {
      batch = value; revisions = revisionGroups(layer.graph);
      if (!batch.rootCid) return;
      graph = buildConstellation('Sky batch', layer.graph.nodes);
      arrange();
    },
    focus(value, live) {
      focus = value; renderCards(live); marks();
      if (live) { search(); return; }
      layout.hidden = !batch?.rootCid || !layer.focusCid;
      const keepTarget = target && (body.value || !editor.hidden || !el('#resumeDraft').hidden);
      neighbourhood.value = assignments.get(layer.focusCid) ?? 'root';
      const canReply = layer.graph.nodes.get(layer.focusCid)?.kind === INQUIRY_TYPE;
      if (!keepTarget) retarget();
      kind.querySelector('[value=reply]').disabled = !canReply && !target.inReplyToCid;
      search();
    },
  };
}
