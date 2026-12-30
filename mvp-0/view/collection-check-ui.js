import { directoryLookup } from './collection-check.ts';
import { observeCheck } from './collection-observation.ts';
import { createCheckNote } from './sky-inquiry-record.ts';

const size = n => `${n.toLocaleString('en-US')} B`;
const range = s => `${s.id} [${s.offset}, ${s.offset + s.length}) · ${size(s.length)}`;

async function run(plan, signal, progress) {
  await plan.assertCurrent();
  signal.throwIfAborted();
  const worker = new Worker(new URL('./collection-worker.js', import.meta.url), { type: 'module' });
  try {
    const result = await new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      worker.onerror = worker.onmessageerror = () => reject(Error('Cannot run the local check worker.'));
      worker.onmessage = ({ data }) => {
        if (data.error) reject(Error(data.error));
        else if (data.result) resolve(data.result);
        else progress(data.bytes);
      };
      worker.postMessage(plan.job);
    });
    if (result.bytesRead !== plan.bytes) throw Error('Incomplete read. Choose again.');
    await plan.assertCurrent();
    return result;
  } finally { worker.terminate(); }
}

// The dialog owns the selection. Results describe a past read, never a durable
// grant or an assertion about the next version of a file.
export function showLocalCheck(target, land) {
  const dialog = document.createElement('dialog');
  dialog.className = 'sky-panel';
  dialog.id = 'localCheck';
  dialog.setAttribute('aria-labelledby', 'checkTitle');
  dialog.innerHTML = `<div class="sky-row"><strong id="checkTitle">Check local copy</strong><button class="btn" id="checkClose">Close</button></div>
    <p id="checkTarget"></p>
    <small>Read only · nothing uploaded, saved or offered. Select the folder containing these paths, or files with unique names.</small>
    <details><summary id="checkNeeded"></summary><pre id="checkPaths"></pre></details>
    <div class="sky-row sky-file-row"><button class="btn" id="checkFolder">Choose folder</button>
      <button class="btn" id="checkPick">Choose files</button><input type="file" multiple hidden></div>
    <p class="warning" id="checkIssues"></p>
    <pre id="checkRanges"></pre>
    <p role="status" id="checkStatus"></p>
    <button class="btn primary" id="checkStart" hidden>Check now</button>
    <button class="btn" id="checkCancel" hidden>Cancel check</button>
    <pre id="checkResults"></pre>
    <section id="checkReport" hidden>
      <strong>Keep this check as a sky note?</strong>
      <p>Records the manifest fingerprint, entry number, time, bytes read and outcomes (including unchecked pieces). No paths or file contents.</p>
      <label id="checkGapOption"><input type="checkbox" id="checkGaps"> Include known missing ranges by entry number</label>
      <label>Unsigned name <input id="checkAuthor" maxlength="80" placeholder="Anonymous" autocomplete="off"></label>
      <small>Local to this inquiry unless you share it. Linked tabs and auto-save apply if enabled.</small>
      <button class="btn primary" id="checkLand">Land check in sky</button>
      <p class="warning" role="alert" id="checkError"></p>
    </section>`;
  const el = id => dialog.querySelector(`#check${id}`);
  const status = el('Status'), start = el('Start'), cancel = el('Cancel');
  const folder = el('Folder'), pick = el('Pick'), input = dialog.querySelector('input[type=file]');
  el('Target').textContent = `${target.id}\n${target.source} · ${target.fingerprint.slice(0, 12)}`;
  el('Needed').textContent = `Required paths (${target.paths.length})`;
  el('Paths').textContent = target.paths.join('\n');
  folder.hidden = !window.showDirectoryPicker;
  let selection, plan, report;
  el('Land').onclick = async () => {
    if (!report || el('Land').disabled) return;
    const saved = report;
    el('Land').disabled = true;
    el('Error').textContent = '';
    try {
      const { observation, gaps } = saved;
      const note = createCheckNote(el('Gaps').checked && gaps.length ? { ...observation, gaps } : observation,
        el('Author').value.trim() || 'Anonymous');
      await land(note, () => dialog.open && report === saved);
    } catch (err) {
      if (report === saved) el('Error').textContent = err.message;
    } finally { el('Land').disabled = false; }
  };
  function busy(active) {
    folder.disabled = pick.disabled = active;
    cancel.hidden = !active;
    start.hidden = active || !plan?.job.units.length;
  }
  function reset() {
    selection?.abort();
    selection = plan = report = null;
    el('Report').hidden = true;
    el('Gaps').checked = false;
    el('Author').value = el('Error').textContent = '';
    input.value = '';
    for (const key of ['Issues', 'Ranges', 'Results', 'Status']) el(key).textContent = '';
    busy(false);
  }
  async function prepare(choose) {
    reset();
    selection = new AbortController();
    const { signal } = selection;
    busy(true);
    try {
      const lookup = await choose();
      if (signal.aborted) return;
      status.textContent = 'Looking up file sizes…';
      const preview = await target.prepare(lookup, signal);
      if (signal.aborted) return;
      plan = preview;
      const { issues, blocked, ranges, missing, bytes, job } = plan;
      const notes = [...issues].map(([id, reason]) => `${id}: ${reason}`);
      if (missing.length) {
        const total = missing.reduce((sum, s) => sum + s.length, 0);
        notes.push(`Still needed for blocked checks (${size(total)}):`, ...missing.map(range));
      }
      if (blocked.length && job.scheme === 'sha1') notes.push(`Unchecked pieces: ${blocked.join(', ')}`);
      el('Issues').textContent = notes.join('\n');
      el('Ranges').textContent = ranges.map(range).join('\n');
      status.textContent = job.units.length
        ? `Will read ${size(bytes)} for ${job.scheme === 'sha1' ? `${job.units.length} v1 piece${job.units.length === 1 ? '' : 's'}` : 'one whole-file SHA-256 check'}. End offsets excluded.`
        : 'Unchecked. No complete check can be read from this selection.';
    } catch (err) {
      if (!signal.aborted) status.textContent = err.name === 'AbortError' ? 'Selection canceled.' : 'Cannot access this selection. Check read permission or choose files.';
    } finally { if (!signal.aborted) busy(false); }
  }
  folder.onclick = () => prepare(async () => directoryLookup(await window.showDirectoryPicker({ mode: 'read' })));
  pick.onclick = () => { reset(); input.click(); };
  input.onchange = () => {
    const files = Array.from(input.files);
    if (files.length) void prepare(() => target.fromFiles(files));
  };
  start.onclick = async () => {
    if (!plan || start.hidden) return;
    const { signal } = selection;
    const approved = plan;
    busy(true);
    status.textContent = 'Checking selection…';
    try {
      const result = await run(approved, signal, n => {
        if (!signal.aborted) status.textContent = `Read ${size(n)} of ${size(approved.bytes)}…`;
      });
      if (signal.aborted) return;
      const { matched, mismatched, bytesRead, peakSlice } = result;
      const observation = observeCheck(target.reference, result, approved.blocked, new Date().toISOString());
      report = { observation, gaps: approved.gaps };
      el('GapOption').hidden = !approved.gaps.length;
      el('Report').hidden = false;
      const pieces = approved.job.scheme === 'sha1';
      const outcome = mismatched.length ? (pieces ? 'Piece mismatch. This does not identify a faulty file.' : 'Whole-file SHA-256 mismatch.')
        : approved.blocked.length ? 'Partial match. Other pieces remain unchecked.' : 'Snapshot matches the reference.';
      status.textContent = `${outcome}\nRead ${size(bytesRead)} · largest slice ${size(peakSlice)}. Choose again to recheck.`;
      if (pieces) el('Results').textContent = [matched.length && `Matched pieces: ${matched.join(', ')}`,
        mismatched.length && `Mismatched pieces: ${mismatched.join(', ')}`].filter(Boolean).join('\n');
    } catch (err) {
      if (!signal.aborted) status.textContent = `Unchecked. ${err.message}`;
    } finally {
      if (!signal.aborted) { input.value = ''; plan = selection = null; busy(false); }
    }
  };
  cancel.onclick = () => { reset(); status.textContent = 'Canceled. No result retained.'; };
  dialog.onkeydown = e => e.stopPropagation();
  dialog.oncancel = () => reset();
  const close = () => { reset(); dialog.close(); dialog.remove(); };
  el('Close').onclick = close;
  dialog.onclose = () => { reset(); dialog.remove(); };
  document.body.append(dialog);
  dialog.showModal();
  return close;
}
