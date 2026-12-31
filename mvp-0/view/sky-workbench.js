import { canonicalJson } from '../storage/cid-codec.ts';
import { approveDraft, externalPrompt, JOB_LIMIT, LOCAL_MODEL, parseExternalDraft, prepareFollowUp, prepareJob, replayApproval, reviewDraft, runWorker } from './sky-job.ts';
import { resolvePassage } from './sky-inquiry-record.ts';

// Short teaching extracts from scripts/build-chronoscope-fixture.mjs, not a civic receipt.
export const example = {
  question: 'Can the 2018 omission be applied directly to the supplied 1998 text? Quote both wordings. What evidence is missing?',
  texts: [
    'Scotland Act 1998, section 57 (2) A member of the Scottish Executive has no power to make any subordinate legislation, or to do any other act, so far as the legislation or act is incompatible with any of the Convention rights or with Community law.',
    '2018, Schedule 3. In section 57 of the Scotland Act 1998 (EU law and Convention rights)— (a) in subsection (2) omit “or with EU law”.',
  ],
};

export function workbench(panel, { current, land, select, inspect, download, signal, activity }) {
  const box = document.createElement('details');
  box.id = 'skyJobs';
  box.hidden = true;
  box.innerHTML = `<summary>Ask a worker · <span>no assignment</span></summary>
    <p id="jobQuestion">On a question card choose Assign. Select text in a document, then Add passage.</p>
    <div id="jobSlots"></div>
    <label>Destination<select aria-label="Worker destination">
      <option value="fixture">Offline rehearsal · no model</option>
      <option value="ollama">Local Ollama · ${LOCAL_MODEL}</option>
      <option value="external">External worker · JSON handoff</option>
    </select></label>
    <div class="sky-row"><button class="btn primary" id="jobPrepare">Preview request</button><button class="btn" id="jobReset">Clear assignment</button></div>
    <section id="jobPreview" hidden><small></small><pre tabindex="0"></pre>
      <div class="sky-row"><button class="btn primary" id="jobSend"></button><button class="btn" id="jobCancel" hidden>Cancel</button></div>
      <div id="jobImport" hidden>
        <button class="btn" id="jobCopy">Copy prompt + job</button>
        <small>Paste in a fresh external chat. Only the instructions and packet shown above are copied. No automatic send.</small>
        <label>Paste returned JSON<textarea rows="3" id="jobPaste" spellcheck="false" placeholder='{"jobId":"…","draft":{…}}'></textarea></label>
        <button class="btn primary" id="jobCheck">Check draft</button>
        <input type="file" accept=".json" aria-label="Load worker draft"></div>
    </section>
    <p class="warning" aria-live="polite"></p>
    <section id="jobReview" hidden><strong>Review draft · not landed</strong><p></p>
      <small>Literal quotes checked, not conclusions. Only cited sources will be declared consulted. Your marks stay separate.</small>
      <div class="sky-row"><button class="btn primary" id="jobApprove">Approve &amp; land</button><button class="btn" id="jobReject">Reject draft</button></div>
    </section>
    <div id="jobReceipts" hidden><label>Session approvals<select aria-label="Session approvals"></select></label>
      <button class="btn" id="jobReceipt">Save local receipt</button>
      <small>Private to this tab. Save receipts before closing; they are not in the CAR.</small></div>
    <details><summary>Replay a local receipt</summary>
      <small>Load alongside the matching exchange CAR. Receipts include the answer, quotes and source references.</small>
      <input type="file" accept=".json" aria-label="Replay saved receipt" id="replayReceipt">
      <div id="receiptResult"></div></details>`;
  panel.querySelector('#raw').before(box);
  const el = s => box.querySelector(s);
  const dest = el('select'), preview = el('#jobPreview'), review = el('#jobReview'), send = el('#jobSend');
  const file = el('input'), cancel = el('#jobCancel'), save = el('#jobReceipt');
  el('#jobPrepare').disabled = true;
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname);
  if (!local) {
    dest.options[1].disabled = true;
    dest.options[1].textContent = 'Ollama · use local viewer or JSON handoff';
  }
  let question, job, result, controller, started;
  const paste = el('#jobPaste'), receipts = new Map(), savedJobs = el('#jobReceipts select');
  const slots = [];
  const status = text => { el('summary span').textContent = text; activity(text); };
  const warn = text => { el('.warning').textContent = text; };
  function reveal() {
    if (panel.classList.contains('compact')) panel.querySelector('#toggleBatch').click();
    box.open = true;
    box.scrollIntoView({ block:'nearest' });
  }
  function editing() {
    reveal();
    if (controller || result) { warn('Cancel the request or review the draft first.'); return false; }
    if (paste.value) { warn('Check or clear the pasted draft first.'); return false; }
    job = undefined;
    preview.hidden = true;
    warn('');
    return true;
  }
  function render() {
    const nodes = new Map(current().nodes.map(n => [n.cid,n]));
    el('#jobQuestion').textContent = question ? nodes.get(question).record.body : 'Choose Assign on a landed question.';
    const list = el('#jobSlots');
    list.replaceChildren();
    slots.forEach(({ sourceCid, ...passage }, index) => {
      const p = document.createElement('p');
      const text = resolvePassage({ nodes }, { subjectCids:[sourceCid], passage });
      const label = document.createElement('button');
      label.className = 'btn'; label.textContent = `[${index + 1}] ${nodes.get(sourceCid).label} · ${passage.startUtf16}–${passage.endUtf16}`;
      label.onclick = () => inspect(sourceCid, passage);
      const remove = document.createElement('button');
      remove.className = 'btn'; remove.textContent = 'Remove';
      remove.onclick = () => { if (editing()) { slots.splice(index, 1); render(); } };
      p.append(label, remove, document.createElement('br'), text.length > 260 ? text.slice(0, 260) + '…' : text);
      list.append(p);
    });
    el('#jobPrepare').disabled = !question || !slots.length;
    el('summary span').textContent = `${question ? 'question' : 'choose question'} · ${slots.length} passage(s)`;
  }
  function add(sourceCid, passage) {
    if (!editing()) return;
    if (slots.length >= 8) return warn('At most eight passages per assignment.');
    if (!slots.some(s => s.sourceCid === sourceCid && s.startUtf16 === passage.startUtf16 && s.endUtf16 === passage.endUtf16)) {
      slots.push({ sourceCid, ...passage });
    }
    render();
  }
  function assign(node) {
    if (!editing()) return;
    if (question && question !== node.cid) slots.length = 0;
    question = node.cid;
    if (node.record.passage) {
      const nodes = new Map(current().nodes.map(n => [n.cid, n]));
      if (resolvePassage({ nodes }, node.record) !== undefined) add(node.record.subjectCids[0], node.record.passage);
      else warn('Open the original source before assigning this passage.');
    }
    render();
  }
  dest.onchange = () => { if (editing()) render(); else if (job) dest.value = job.receipt.destination; };
  el('#jobReset').onclick = () => { if (editing()) { slots.length = 0; question = undefined; render(); } };
  function showPreview(prepared) {
    job = prepared;
    const mode = job.receipt.destination;
    dest.value = mode;
    el('#jobPreview small').textContent = `${job.receipt.bytes}/${JOB_LIMIT} request bytes · ${dest.selectedOptions[0].textContent} · not sent`;
    el('pre').textContent = mode === 'external' ? externalPrompt(job.packet) : canonicalJson(job.packet.request);
    send.textContent = { fixture:'Run offline rehearsal', ollama:'Send once to local Ollama', external:'Save job JSON' }[mode];
    preview.hidden = send.hidden = false;
    el('#jobImport').hidden = mode !== 'external';
    status('Prepared · not sent');
    preview.scrollIntoView({ block:'nearest' });
  }
  el('#jobPrepare').onclick = () => {
    if (!editing()) return;
    try {
      const batch = current();
      showPreview(prepareJob(batch, batch.rootCid, question, slots, dest.value));
    } catch (err) { warn(err.message); }
  };
  function followUp(selection, author, body, mode) {
    if (controller || result || paste.value || job) throw new Error('Finish or clear the current worker assignment first.');
    if (mode === 'ollama' && !local) throw new Error('Use the local viewer for Ollama.');
    const before = current();
    const prepared = prepareFollowUp(before, selection, author, body, mode);
    question = prepared.job.receipt.questionCid;
    if (before !== prepared.batch) land(prepared.batch, question);
    slots.splice(0, slots.length, ...prepared.job.receipt.slots);
    warn(''); render(); reveal(); showPreview(prepared.job);
  }
  el('#jobCopy').onclick = async () => {
    const pending = job;
    try {
      await navigator.clipboard.writeText(el('pre').textContent);
      if (pending === job && !result) status('Copied · not sent');
    } catch { if (pending === job) warn('Clipboard unavailable. Select and copy the preview above.'); }
  };
  el('#jobCheck').onclick = () => {
    try { receive(parseExternalDraft(paste.value)); }
    catch (err) { warn(err.message); }
  };
  function receive(value) {
    const proposed = reviewDraft(current(), job, value);
    result = value;
    paste.value = '';
    el('#jobImport').hidden = true;
    el('#jobReview p').textContent = `${proposed.record.authorLabel}\n${proposed.record.body}`;
    review.hidden = false;
    dest.disabled = file.disabled = send.hidden = true;
    warn('');
    status('Draft ready · review required');
    review.scrollIntoView({ block:'nearest' });
  }
  file.onchange = async () => {
    const selected = file.files[0], pending = job;
    file.value = '';
    if (!selected) return;
    try {
      if (selected.size > 32768) throw new Error('Draft exceeds 32 KiB');
      const value = parseExternalDraft(await selected.text());
      if (job !== pending || signal.aborted || result) return;
      if (paste.value) return warn('Check or clear the pasted draft before loading a file.');
      receive(value);
    } catch (err) { if (job === pending && !signal.aborted && !result) warn(err.message); }
  };
  cancel.onclick = () => controller?.abort();
  signal.addEventListener('abort', () => controller?.abort(), { once:true });
  send.onclick = async () => {
    if (!job || controller || result) return;
    const mode = job.receipt.destination;
    warn('');
    if (mode === 'external') {
      download(canonicalJson(job.packet), 'application/json', `${job.packet.jobId}.job.json`);
      el('#jobPreview small').textContent = 'Download requested · no delivery confirmation';
      status('Waiting for external draft');
      return;
    }
    controller = new AbortController();
    started = performance.now();
    cancel.hidden = false;
    send.disabled = dest.disabled = true;
    const label = mode === 'fixture' ? 'Offline rehearsal' : 'Requesting local Ollama';
    el('#jobPreview small').textContent = `${label} · ${job.receipt.bytes} bytes`;
    status(label);
    try {
      const value = await runWorker(job.packet, mode, controller.signal);
      if (!signal.aborted && !controller.signal.aborted) receive(value);
    } catch (err) {
      status(controller.signal.aborted ? 'Cancelled' : 'Worker failed · no retry');
      warn(controller.signal.aborted ? 'No draft landed.' : `${err.message}${mode === 'ollama' ? ` Check ollama serve and ollama pull ${LOCAL_MODEL}.` : ''}`);
    } finally {
      el('#jobPreview small').textContent = `${label} · ${job.receipt.bytes} bytes · ${((performance.now() - started) / 1000).toFixed(1)} s`;
      controller = undefined; cancel.hidden = true; send.disabled = false; dest.disabled = !!result;
    }
  };
  function finish(message) {
    result = job = undefined;
    dest.disabled = file.disabled = false;
    review.hidden = preview.hidden = true;
    el('#jobReview p').textContent = el('pre').textContent = '';
    warn(''); status(message);
  }
  el('#jobReject').onclick = () => finish('Rejected · no note landed');
  el('#jobApprove').onclick = () => {
    try {
      const before = current();
      const approved = approveDraft(before, job, result);
      const { receipt } = approved;
      if (approved.batch !== before) land(approved.batch, receipt.replyCid);
      const key = `${receipt.replyCid}:${receipt.jobId}`;
      if (!receipts.has(key)) {
        receipts.set(key, receipt);
        savedJobs.add(new Option(`${receipts.size} · ${receipt.job.destination} · ${receipt.replyCid.slice(-8)}`, key));
      }
      savedJobs.value = key;
      el('#jobReceipts').hidden = false;
      finish(approved.batch === before ? 'Already landed' : 'Approved · landed locally');
      select(receipt.replyCid);
    } catch (err) { warn(err.message); }
  };
  save.onclick = () => {
    const receipt = receipts.get(savedJobs.value);
    download(canonicalJson(receipt), 'application/json', `${receipt.replyCid}.receipt.json`);
  };
  el('#replayReceipt').onchange = async event => {
    const input = event.target, selected = input.files[0], output = el('#receiptResult');
    if (!selected) return;
    input.disabled = true;
    output.replaceChildren();
    try {
      if (selected.size > 65536) throw new Error('Receipt exceeds 64 KiB');
      const saved = JSON.parse(await selected.text());
      if (signal.aborted) return;
      const verified = replayApproval(current(), saved);
      const request = document.createElement('pre');
      request.textContent = canonicalJson(verified.packet.request);
      output.append('Reconstructed request and matching reply. Not proof of execution.', request);
      function link(text, click) {
        const button = document.createElement('button'); button.className = 'btn';
        button.textContent = text; button.onclick = click; output.append(button);
      }
      link('Inspect reply', () => select(saved.replyCid));
      verified.receipt.slots.forEach(({ sourceCid, ...range }, i) => link(`Passage ${i+1}`, () => inspect(sourceCid, range)));
      activity('Local receipt replayed', saved.replyCid);
    } catch (err) { output.textContent = `Cannot replay: ${err.message}`; }
    finally { input.disabled = false; input.value = ''; }
  };
  return { add, assign, followUp, local, get dirty() { return !!(controller || result || job || paste.value); },
    update() { box.hidden = !current()?.rootCid; },
    example(node, docs) {
      assign(node);
      for (const doc of docs) add(doc.cid, { startUtf16:0, endUtf16:doc.record.text.length });
      el('#jobPrepare').click();
    },
  };
}
