import { focusConstellation } from './constellation.ts';
import { backend, listLocalCollections, localCollection, mountLocalCollection, unmountLocalCollection } from './backend.js';
import { recognizeCollection, recognizeFolder, sourceExtensions } from './collection-sources.ts';
import { isChecksumManifestFilename } from './pointer-utils.js';
import { sourceLink } from './structured-reader.js';
export { collectionSources, roomSource, sourceExtensions, routesToSources } from './collection-sources.ts';
export { downloadSky } from './sky-inspector.js';
import { showLocalCheck as checkDialog } from './collection-check-ui.js';
import { attachReading, createInquiryNote, discussionCid, documentText, parseAddress, readerReference, READER_REFERENCE, textReference, verifySelection } from './sky-inquiry-record.ts';
import { REFERENCE_TYPE } from './collection-observation.ts';
import { appendInquiry, exportInquiryCar, MAX_SKY_CAR_BYTES, readInquiryUpdate, referenceBatch } from './sky-ingest.ts';
import { mountSkyInspector, downloadSky, copyReference } from './sky-inspector.js';
import { state, showToast } from './state.js';
import { drawOverlay, setViewMode, centerCameraOnMint, setContainerStack } from './ui.js';
import { skyOutbox } from './sky-outbox.js';
import { linkTabs } from './sky-tabs.js';
import { workbench, example } from './sky-workbench.js';
import { conversation } from './sky-conversation.js';
import { witnessPanel } from './sky-witness-panel.js';

// Pasting never makes a network request. Only an explicit list of URLs is
// opened; links found in prose, JSON, CARs or downloaded pages stay inert.
export function showSources(text, files, folder) {
  const previous = document.getElementById('sourcesDialog');
  if (previous?.open) return;
  // Background tabs can defer the close event until the next rendered frame.
  previous?.remove();
  const dialog = document.createElement('dialog');
  dialog.id = 'sourcesDialog';
  dialog.className = 'sky-panel';
  dialog.setAttribute('aria-labelledby', 'sourcesTitle');
  dialog.innerHTML = `<form>
    <div class="sky-row"><strong id="sourcesTitle">Add sources to this sky</strong><button type="button" class="btn">Cancel</button></div>
    <div id="sourceInputs">
    <p>Open the same collection in two tabs and choose Link tabs in both, or load an exchange CAR.</p>
    <button type="button" id="tryJob" class="btn">Try a worker · UK law example</button>
    <small>Two teaching extracts and one question. No network or model needed.</small>
    <p>Paste HTTP(S) URLs, one per line, or a single JSON or text document. Only listed URLs will be fetched.</p>
    <textarea rows="6" aria-label="URLs or document" placeholder="Paste here, or drop files…" autofocus></textarea>
    <p>Open a collection folder or a single entry file. Drop SHA256SUMS or a multi-file v1 .torrent to inspect metadata only. No payloads or trackers.</p>
    <p>For ordinary documents, drop up to 32 sources. 4 MiB per local document, 16 MiB total for files. A single replay CAR can be up to 40 MiB.</p>
    <div class="sky-row sky-file-row">
      <input type="file" multiple aria-label="Source files" hidden>
      <button type="button" class="btn" id="pickFiles">Choose files</button>
      <button type="button" class="btn" id="pickFolder">Choose folder</button>
      <input type="file" id="folderFiles" webkitdirectory multiple hidden>
      <span id="fileStatus" class="sky-file-status">No files selected</span>
      <button type="button" class="btn" id="clearFiles" hidden>Clear</button>
    </div>
    <div class="sky-file-list" id="fileList"></div>
    <div class="sky-row"><button type="button" class="btn" id="discussText">Discuss text</button>
      <small>One paste or .txt / .md file. Keep the text and filename out of the exchange.</small></div>
    <div class="sky-mounted" id="mountedCollections" hidden></div>
    </div>
    <p id="folderPreview" role="status"></p>
    <p class="warning" role="alert"></p>
    <div class="sky-row"><span>Local only · no publishing</span><button class="btn primary">Land sources</button></div>
  </form>`;
  const area = dialog.querySelector('textarea');
  const warning = dialog.querySelector('[role=alert]');
  const input = dialog.querySelector('input[type=file]');
  input.accept = sourceExtensions().join(',');
  const pickBtn = dialog.querySelector('#pickFiles');
  const clearBtn = dialog.querySelector('#clearFiles');
  const statusEl = dialog.querySelector('#fileStatus');
  const list = dialog.querySelector('#fileList');
  const mountedEl = dialog.querySelector('#mountedCollections');
  area.value = text;
  files = [...files];
  const fileKey = f => `${f.name}:${f.size}:${f.lastModified}`;
  const addFiles = incoming => {
    const seen = new Set(files.map(fileKey));
    for (const f of incoming) {
      const k = fileKey(f);
      if (!seen.has(k)) { files.push(f); seen.add(k); }
    }
    update();
  };
  const fmtSize = bytes => bytes < 1024 ? `${bytes} B`
    : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(0)} KiB`
    : `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
  const update = () => {
    input.value = '';
    statusEl.textContent = !files.length ? 'No files selected'
      : files.length === 1 ? `${files[0].name} (${fmtSize(files[0].size)})`
      : `${files.length} files (${fmtSize(files.reduce((s, f) => s + f.size, 0))})`;
    clearBtn.hidden = !files.length;
    list.replaceChildren(...files.map((f, idx) => {
      const row = document.createElement('div');
      row.className = 'sky-file-item';
      const label = document.createElement('span');
      label.textContent = `${f.name} · ${fmtSize(f.size)}`;
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'btn';
      rm.textContent = '×';
      rm.title = `Remove ${f.name}`;
      rm.onclick = () => { files.splice(idx, 1); update(); };
      row.append(label, rm);
      return row;
    }));
  };
  const renderMounted = () => {
    const names = listLocalCollections();
    mountedEl.hidden = !names.length;
    mountedEl.replaceChildren(...names.map(name => {
      const row = document.createElement('div');
      row.className = 'sky-row';
      const label = document.createElement('span');
      label.textContent = `Mounted in this tab: ${name}`;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn';
      btn.textContent = 'Leave collection';
      btn.onclick = async () => {
        unmountLocalCollection(name);
        renderMounted();
        const leaving = state.baseSpecs?.[0]?.label === name;
        await setContainerStack(leaving ? [] : state.baseSpecs, 'force', { resetFlight: leaving, skipVisitEmit: true });
        showToast(`Unmounted ${name}`, 2500);
      };
      row.append(label);
      const credit = localCollection(name)?.credit;
      if (credit) row.insertAdjacentHTML('beforeend', sourceLink(credit));
      row.append(btn);
      return row;
    }));
  };
  update();
  renderMounted();
  if (backend.isWorker) warning.textContent = 'Static sky: sites must permit CORS. If blocked, save and drop the file or use the local viewer.';
  const submit = dialog.querySelector('button.primary');
  const pickFolder = dialog.querySelector('#pickFolder');
  const folderFiles = dialog.querySelector('#folderFiles');
  const preview = dialog.querySelector('#folderPreview');
  let prepared, ordinaryImport;
  const hasDraft = () => files.length || area.value.trim();
  const discussText = dialog.querySelector('#discussText');
  discussText.onclick = async () => {
    if (submit.disabled) return;
    const [file] = files, paste = area.value;
    const active = () => dialog.open && area.value === paste && files[0] === file && files.length === (file ? 1 : 0);
    discussText.disabled = submit.disabled = true;
    try {
      if (file && (files.length !== 1 || paste.trim() || !/\.(txt|md)$/i.test(file.name) || isChecksumManifestFilename(file.name))) {
        throw Error('Choose one .txt or .md file, or paste text by itself.');
      }
      if ((file?.size ?? new TextEncoder().encode(paste).length) > 4 * 1024 * 1024) throw Error('Text exceeds 4 MiB.');
      const body = file ? new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()) : paste;
      if (active() && await discussReference(textReference(body), active, undefined, body)) closeSources();
    } catch (err) { warning.textContent = err.message; }
    finally { discussText.disabled = submit.disabled = false; }
  };
  async function inspectFolder(lookup, importFiles) {
    if (!dialog.open || prepared || ordinaryImport || submit.disabled) return;
    if (hasDraft()) { warning.textContent = 'Open a collection folder by itself.'; return; }
    submit.disabled = true;
    dialog.querySelector('#sourceInputs').hidden = true;
    warning.textContent = '';
    preview.textContent = 'Checking for a collection…';
    try {
      const found = await recognizeFolder(async name => {
        try { return await lookup(name); }
        catch (err) { if (err.name === 'NotFoundError') return null; throw err; }
      }, state.workspaceContainers);
      if (!dialog.open) return;
      if (found) {
        prepared = found.collection;
        preview.textContent = `${prepared.name} · ${prepared.summary || 'Collection'} · Only ${found.filename} was read. No disk copy or sharing.`;
        if (prepared.credit) preview.insertAdjacentHTML('beforeend', ' ' + sourceLink(prepared.credit));
        submit.textContent = 'Open in this tab';
      } else if (importFiles) {
        ordinaryImport = importFiles;
        submit.previousElementSibling.textContent = 'Workspace import';
        preview.textContent = 'No supported collection at the folder root. Ordinary import can store up to 64 files in your workspace and share them if sync is on.';
        submit.textContent = 'Import as workspace files';
      } else throw new Error('No supported collection at the folder root. Choose its entry file instead.');
      submit.disabled = false;
      submit.focus();
    } catch (err) {
      preview.textContent = '';
      warning.textContent = err.message || 'Cannot read this folder. Choose the collection file instead.';
      dialog.querySelector('#sourceInputs').hidden = false;
      submit.disabled = false;
    }
  }
  const inspectEntry = ({ entry, importFiles }) => inspectFolder(name => new Promise((resolve, reject) =>
    entry.getFile(name, { create: false }, child => child.file(resolve, reject), reject)), importFiles);
  pickFolder.hidden = !window.showDirectoryPicker && !('webkitdirectory' in folderFiles);
  pickFolder.onclick = async () => {
    if (!window.showDirectoryPicker) return folderFiles.click();
    try {
      const dir = await window.showDirectoryPicker({ mode: 'read' });
      await inspectFolder(async name => (await dir.getFileHandle(name)).getFile());
    } catch (err) { if (err.name !== 'AbortError') warning.textContent = 'Cannot open folder. Choose its entry file instead.'; }
  };
  folderFiles.onchange = () => {
    const roots = Array.from(folderFiles.files).filter(f => f.webkitRelativePath.split('/').length === 2);
    folderFiles.value = '';
    void inspectFolder(name => roots.find(f => f.name === name) ?? null);
  };
  pickBtn.onclick = () => input.click();
  clearBtn.onclick = () => { files = []; update(); };
  input.onchange = () => { if (input.files?.length) addFiles(Array.from(input.files)); };
  dialog.ondragover = e => e.preventDefault();
  dialog.ondrop = e => {
    e.preventDefault();
    if (prepared || ordinaryImport || submit.disabled) return;
    const dropped = Array.from(e.dataTransfer.items || []).filter(item => item.kind === 'file');
    const entry = dropped.map(item => item.webkitGetAsEntry?.()).find(item => item?.isDirectory);
    if (entry) {
      if (dropped.length !== 1) { warning.textContent = 'Open a collection folder by itself.'; return; }
      return inspectEntry({ entry });
    }
    if (e.dataTransfer.files.length) {
      addFiles(Array.from(e.dataTransfer.files));
    } else area.value = [area.value, e.dataTransfer.getData('text/plain')].filter(Boolean).join('\n');
  };
  dialog.querySelector('button').onclick = () => dialog.close();
  dialog.querySelector('#tryJob').onclick = () => {
    if ((area.value.trim() || files.length) && !confirm('Open the standalone example instead of these sources?')) return;
    dialog.close();
    openBatch([], example.texts.map((text, i) => new File([text], `example-${i ? 2018 : 1998}.txt`)), true);
  };
  dialog.onclose = () => dialog.remove();
  dialog.onkeydown = e => e.stopPropagation();
  dialog.querySelector('form').onsubmit = async e => {
    e.preventDefault();
    if (submit.disabled) return;
    if (ordinaryImport) {
      dialog.close();
      return ordinaryImport();
    }
    if (prepared) return openCollection(prepared);
    const value = area.value.trim();
    const docs = [...files];
    const urls = [];
    if (/^https?:\/\//i.test(value)) {
      for (const url of value.split(/\s+/)) {
        if (!/^https?:\/\/\S+$/i.test(url)) {
          warning.textContent = 'Use only URLs in the list. Drop prose as a text file.';
          return;
        }
        urls.push(url);
      }
    } else if (value) {
      const name = /^[\[{]/.test(value) ? 'paste.json' : 'paste.txt';
      docs.push(new File([area.value], name));
    }
    if (!urls.length && !docs.length) { warning.textContent = 'Add at least one source.'; return; }
    if (docs.length + urls.length > 32) { warning.textContent = 'Use at most 32 sources per batch.'; return; }
    submit.disabled = true;
    let collection;
    try {
      collection = await recognizeCollection(docs, urls, state.workspaceContainers);
    } catch (error) {
      warning.textContent = error.message;
      return;
    } finally {
      submit.disabled = false;
    }
    if (!dialog.open) return;
    if (collection) return openCollection(collection);
    closeSources();
    return openBatch(urls, docs);
  };
  function closeSources() {
    dialog.close();
    const omni = document.getElementById('omniPayloadInput');
    if (omni.value === text) omni.value = '';
  }
  async function openCollection(collection) {
    const mounted = localCollection(collection.name);
    if (mounted && collection.fingerprint && mounted.fingerprint === collection.fingerprint) {
      closeSources();
      return showToast(`${collection.name} is already open. Sharing unchanged.`);
    }
    if (mounted && !confirm(`Replace ${collection.name} in this tab? This stops its current offers.`)) return;
    closeSources();
    mountLocalCollection(collection);
    if (state.viewMode !== 'sky') setViewMode('sky');
    await setContainerStack([], 'force', { resetFlight: true, skipVisitEmit: true });
    showToast([collection.name, collection.summary, 'this tab only'].filter(Boolean).join(' · '), 4500);
  }
  document.body.append(dialog);
  dialog.showModal();
  if (folder) void inspectEntry(folder);
}

export function showLocalCheck(target, onLanded) {
  return checkDialog(target, async (note, active) => {
    if (await discussReference(target.reference, active, note)) onLanded();
  });
}

function readingTarget(doc, row) {
  const reference = !row && doc.reference ? doc.reference : readerReference(doc.edition, row);
  return { reference, cid: discussionCid(reference) };
}

export function copyReaderTarget(doc, row) {
  return copyReference(readingTarget(doc, row));
}

export function discussReaderTarget(doc, row, active) {
  const { reference, cid } = readingTarget(doc, row);
  const lens = state.inquiry;
  if (lens?.rootCid && lens.layer.graph.nodes.has(cid)) {
    if (row) attachReading(lens.layer.graph, cid, row.text);
    lens.discuss(cid);
    return true;
  }
  return discussReference(reference, active, undefined, row?.text);
}

// Resolve only against already-open reader data, local mounts and the current
// inquiry. In particular, never load an Act by ID or request a remote book.
export async function resolveAddress(address, pages) {
  const { cid, reference, passage } = parseAddress(address);
  const lens = state.inquiry;
  const node = lens?.layer.graph.nodes.get(cid);
  const mounts = listLocalCollections().map(localCollection);
  if (reference?.type === REFERENCE_TYPE) {
    const mount = mounts.find(m => m.fingerprint === reference.fingerprint && m.referenceAt);
    const ref = mount?.referenceAt(reference.index);
    if (!ref?.reference || discussionCid(ref.reference) !== cid) {
      throw Error(`Missing exact manifest ${reference.fingerprint}, entry ${reference.index + 1}.`);
    }
    return { ref, doc: await ref.load(), mount };
  }
  if (reference?.type === READER_REFERENCE) {
    const { documentCid, section } = reference;
    let local = [...pages].find(p => p.doc?.edition && !p.ref.remote && readerReference(p.doc.edition).documentCid === documentCid);
    if (!local) for (const mount of mounts) {
      const ref = mount.localEdition?.(documentCid);
      if (ref && !ref.remote) { local = { ref, doc: await ref.load(), mount }; break; }
    }
    if (local) {
      const { ref, doc, mount } = local;
      const index = section?.index ?? doc.sections.findIndex(s => s.cached?.() !== false);
      if (index < 0) throw Error('Open a section of this edition first.');
      const s = doc.sections[index];
      if (!s || s.cached?.() === false) throw Error(`Open section ${index + 1} of this edition first.`);
      const content = await s.read();
      const text = content.text ?? content.markdown;
      const row = section && { index, id: s.id, cid: s.cid, text };
      if (readingTarget(doc, row).cid !== cid) throw Error('Local edition, section or text does not match.');
      if (passage) verifySelection(text, passage);
      if (node && section) attachReading(lens.layer.graph, cid, text);
      return { ref, doc, mount, target: s.id, passage, text };
    }
    if (!node || documentText(node) === undefined) {
      throw Error(`Open the matching edition or Discuss text first. Missing ${documentCid}${section ? ` · section ${section.index + 1}` : ''}.`);
    }
  }
  if (!node) throw Error(`Open the exchange containing ${cid} first.`);
  if (passage) {
    const text = documentText(node);
    if (text === undefined) throw Error('Missing original text for this passage.');
    verifySelection(text, passage);
  }
  return { lens, cid, passage };
}

// Count only direct subjects, not citations, consulted records or text matches.
export async function readingCounts(doc, graph) {
  const counts = new Map();
  const ids = new Map();
  for (const edge of graph.edges) if (edge.kind === 'subject') ids.set(edge.to, (ids.get(edge.to) ?? 0) + 1);
  if (doc.reference || doc.edition) counts.set(null, ids.get(readingTarget(doc).cid) ?? 0);
  if (!doc.edition) return counts;
  const { documentCid } = readerReference(doc.edition);
  for (const [cid, count] of ids) {
    const node = graph.nodes.get(cid);
    if (node?.kind !== READER_REFERENCE || node.record.documentCid !== documentCid || !node.record.section) continue;
    const { index } = node.record.section;
    const s = doc.sections[index];
    if (!s || s.cached?.() === false) continue;
    const content = await s.read();
    const row = { index, id:s.id, cid:s.cid, text:content.text ?? content.markdown };
    if (readingTarget(doc, row).cid === cid) counts.set(s.id, count);
  }
  return counts;
}

// One sealed source per target. Never replace another open thread or silently
// add its other sources to a report export. Reuse a matching replay as-is.
export async function discussReference(reference, active, note, text) {
  const cid = discussionCid(reference);
  const prepared = await referenceBatch(reference);
  if (!active()) return false;
  if (!state.inquiry && !state.theatre) await openBatch([], [], false, prepared);
  if (!active()) return false;
  if (!state.inquiry || state.inquiry.rootCid !== prepared.batch.rootCid) {
    throw Error('Close the other sky inquiry before opening this reference.');
  }
  if (text !== undefined) attachReading(state.inquiry.layer.graph, cid, text);
  state.inquiry.discuss(cid, note);
  return true;
}

async function encodeExchange(snapshot, localBase) {
  const base = localBase ?? new Uint8Array(await backend.skyCar(snapshot.rootCid));
  return snapshot.inquiryCids?.length ? exportInquiryCar(snapshot, base) : base;
}

// Watching and writing are separate permissions. Only verified note roots merge.
function liveExchange(panel, signal, getBatch, land, select, outbox, activity) {
  const watch = panel.querySelector('#watchSky'), pick = panel.querySelector('#refreshSky');
  const status = panel.querySelector('#liveStatus'), fresh = panel.querySelector('#newNotes');
  const pending = new Set();
  let watcher;
  function showCount() {
    fresh.hidden = !pending.size;
    fresh.textContent = `${pending.size} new · View next`;
  }
  fresh.onclick = () => select(pending.values().next().value);
  const stopped = token => signal.aborted || (token && token !== watcher);
  async function receive(file, token) {
    if (!/\.car$/i.test(file.name) || file.size > MAX_SKY_CAR_BYTES) throw new Error('Choose a CAR up to 40 MiB');
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (stopped(token)) return;
    const apply = await readInquiryUpdate(bytes, getBatch().rootCid);
    if (stopped(token)) return;
    if (!apply) {
      if (!token) throw new Error('This CAR belongs to a different collection');
      return;
    }
    const before = getBatch(), after = apply(before);
    outbox.confirmed(apply.inquiryCids);
    if (before !== after) incoming(before, after, token ? 'folder' : 'CAR');
  }
  function incoming(before, after, source) {
    const known = new Set(before.inquiryCids);
    for (const id of after.inquiryCids) if (!known.has(id)) {
      pending.add(id);
      const node = after.nodes.find(n => n.cid === id);
      activity(`From ${source} · ${node.label}`, id);
      if (source === 'tab') outbox.received(id);
    }
    land(after, true);
    showCount();
  }
  const tabs = linkTabs(panel, signal, getBatch, incoming, activity);
  async function manual(file) {
    if (!file || !getBatch()?.rootCid) return;
    try {
      await receive(file);
      status.textContent = `Checked ${file.name}`;
    } catch (err) { status.textContent = err.message; }
  }
  pick.onchange = () => { manual(pick.files[0]); pick.value = ''; };
  panel.querySelector('#chooseUpdate').onclick = () => pick.click();
  panel.ondragover = e => e.preventDefault();
  panel.ondrop = e => { e.preventDefault(); manual(e.dataTransfer.files[0]); };
  function stop() {
    clearTimeout(watcher?.timer);
    watcher = null;
    outbox.attach(null);
    watch.textContent = 'Watch folder';
    status.textContent = 'Live reload off';
  }
  signal.addEventListener('abort', stop, { once:true });
  async function poll(token) {
    if (stopped(token)) return;
    if (!document.hidden) {
      try {
        const next = new Map();
        let failed = 0;
        for await (const entry of token.folder.values()) {
          if (stopped(token)) return;
          if (entry.kind !== 'file' || !/\.car$/i.test(entry.name)) continue;
          if (next.size >= 512) throw new Error('Archive older files; watch at most 512 CARs');
          try {
            const file = await entry.getFile();
            if (stopped(token)) return;
            const stamp = `${file.lastModified}:${file.size}`;
            const cached = token.seen.get(file.name);
            if (cached?.stamp === stamp && !cached.failed) { next.set(file.name, cached); continue; }
            const state = { stamp, failed:false };
            next.set(file.name, state);
            // Give a partial write one retry. A changed stamp always retries.
            if (cached?.stamp === stamp && cached.retried) {
              next.set(file.name, cached); failed++; continue;
            }
            state.retried = cached?.stamp === stamp;
            await receive(file, token);
          } catch (err) {
            if (err.name === 'NotAllowedError') throw err;
            const state = next.get(entry.name);
            if (state) state.failed = true;
            failed++;
          }
        }
        if (stopped(token)) return;
        token.seen = next;
        const label = `Watching ${token.folder.name} · matching CARs only` + (failed ? ` · ${failed} unreadable` : '');
        if (status.textContent !== label) status.textContent = label;
      } catch (err) {
        if (!stopped(token)) { stop(); status.textContent = `Watch stopped: ${err.message}`; }
        return;
      }
    }
    if (!stopped(token)) token.timer = setTimeout(() => poll(token), 2000);
  }
  watch.disabled = typeof window.showDirectoryPicker !== 'function';
  if (watch.disabled) status.textContent = window.isSecureContext
    ? 'Folder access unavailable in this browser. Use Load update or drop a CAR.'
    : 'Folder access needs localhost or HTTPS. Use Load update or drop a CAR.';
  watch.onclick = async () => {
    if (watcher) return stop();
    try {
      const folder = await window.showDirectoryPicker({ mode:'read' });
      if (signal.aborted) return;
      watch.textContent = 'Stop watching';
      watcher = { folder, seen:new Map() };
      outbox.attach(folder);
      poll(watcher);
    } catch (err) { if (err.name !== 'AbortError') status.textContent = err.message; }
  };
  return { seen(id) { if (pending.delete(id)) showCount(); }, manual, tabs };
}

async function openBatch(urls, docs, demo = false, prepared) {
  const panel = document.createElement('section');
  panel.id = 'skyBatch';
  panel.className = 'sky-panel';
  panel.setAttribute('aria-label', 'Source constellation');
  panel.innerHTML = `<div class="sky-row"><strong id="batchCount">Landing…</strong>
    <button class="btn primary" id="newNotes" hidden></button><button class="btn" id="resumeDraft" hidden>Resume draft</button>
    <button class="btn" id="toggleEdges" aria-pressed="true" title="Show or hide source and inquiry edges">Edges</button>
    <button class="btn" id="toggleBatch">Minimize</button><button class="btn" id="leaveBatch">Close sources</button></div>
    <small aria-live="polite" id="writeStatus"></small>
    <details id="skyActivity"><summary aria-live="polite">Session activity</summary><div></div></details>
    <div id="liveSky" hidden><div class="sky-row">
      <button class="btn" id="linkTabs" aria-pressed="false">Link tabs</button><small id="tabStatus">Tab sync off</small></div>
      <small>Share all landed notes with linked tabs on this origin and collection. No drafts, source files or automatic disk writes from incoming notes.</small>
      <div class="sky-row">
      <button class="btn" id="watchSky" title="Read local CARs in a dedicated exchange folder every two seconds">Watch folder</button>
      <button class="btn" id="chooseUpdate">Load update</button><input id="refreshSky" type="file" accept=".car" hidden>
      <button class="btn" id="exportBatch" disabled>Save CAR</button></div>
      <small aria-live="polite" id="liveStatus">Watch read-only or load a matching CAR.</small>
      <div class="sky-row"><button class="btn" id="writeSky" hidden aria-pressed="false">Auto-save on land</button>
      <button class="btn" id="retrySky" hidden>Save pending</button></div>
      <small>${prepared ? 'Saves only the reference and all landed notes. No original texts, manifests or checked files.' : 'Each save includes all source files, filenames, failures and landed notes.'} No drafts or private marks.</small></div>
    <div class="sky-row" id="pins"><label>A<select aria-label="Trace a source"></select></label>
    <label>B<select aria-label="Compare with" disabled></select></label></div>
    <p class="warning" role="alert"></p>
    <details id="raw"><summary>Trace details and raw JSON</summary><p role="status"></p><pre tabindex="0"></pre></details>`;
  const el = selector => panel.querySelector(selector);
  const [a, b] = panel.querySelectorAll('select');
  const warning = el('[role=alert]');
  const save = el('#exportBatch');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const layer = { points: [], graph: { nodes:new Map(), edges:[], unresolved:[] }, landings:new Map(), lit:new Set(),
    pulses:new Map(), label: s => s.label.length > 46 ? s.label.slice(0, 45) + '…' : s.label };
  let rootCid, animation, current;
  const events = new AbortController();
  const { signal } = events;
  function activity(message, id) {
    const log = el('#skyActivity div');
    const row = document.createElement(id ? 'button' : 'small');
    row.textContent = `${new Date().toLocaleTimeString()} · ${message}`;
    if (id) { row.className = 'btn'; row.onclick = () => select(id); }
    log.prepend(row);
    if (log.childElementCount > 32) log.lastChild.remove();
    el('#skyActivity summary').textContent = `Activity · ${message}`;
  }
  const encode = snapshot => encodeExchange(snapshot, prepared?.base);
  const outbox = skyOutbox(panel, signal, encode);
  function localLanding(snapshot, cid) {
    land(snapshot);
    outbox.landed(snapshot, cid);
    activity(`Local · ${layer.graph.nodes.get(cid).label}`, cid);
    updates.tabs.send();
  }
  const jobs = workbench(panel, { current:() => current, land:localLanding, select, download:downloadSky, signal, activity,
    inspect:(cid, passage) => inspector.showPassage(cid, passage) });
  const witnesses = witnessPanel(panel, { current:() => current, land:localLanding, select, download:downloadSky, signal, activity });
  const chat = conversation(panel, { current:() => current, land:localLanding, select, jobs });
  const inspector = mountSkyInspector(panel, layer, {
    select, signal, jobs, witnesses, chat, redraw:drawOverlay,
    selectedMint: () => state.mints.find(m => m.id === state.selectedMintId),
    goTo(cid) {
      const c = layer.landings.get(cid)?.c;
      if (!c) return;
      if (state.viewMode !== 'sky') setViewMode('sky');
      centerCameraOnMint({ c, baseSpecs:state.baseSpecs });
    },
    land:localLanding,
  });
  function select(first = '', second = '', live = false) {
    updates.seen(first); updates.seen(second);
    a.value = layer.focusCid = first;
    b.disabled = !first;
    b.value = layer.secondaryCid = first && first !== second ? second : '';
    for (const option of b.options) option.disabled = !!first && option.value === first;
    const focus = focusConstellation(layer.graph, a.value, b.value);
    Object.assign(layer, focus);
    el('[role=status]').textContent = !first ? 'Pick a star, then Shift+click another to compare.' : b.value
      ? `Shared ancestors: ${focus.shared.size} · divergence rings: ${focus.boundary.size}`
      : `${focus.upstream.size} upstream · ${focus.downstream.size} downstream · dotted membership, dashed subjects`;
    inspector.focus(focus, live);
    const details = el('#raw');
    details.ontoggle = () => {
      if (!details.open) return;
      const selected = [a.value, b.value].filter(Boolean).map(cid => ({ ...layer.graph.nodes.get(cid), landing: layer.landings.get(cid) }));
      el('#raw pre').textContent = JSON.stringify({ rootCid, selected, ...(b.value ? { boundary: [...focus.boundary] } : {}) }, null, 2);
    };
    if (details.open) details.ontoggle();
  }
  const lens = {
    get rootCid() { return rootCid; },
    reveal(cid, passage) {
      if (panel.classList.contains('compact')) lens.toggle();
      if (passage) inspector.showPassage(cid, passage);
      else select(cid);
    },
    discuss(cid, note) {
      if (!current?.rootCid) throw Error('Wait for the inquiry to finish loading.');
      if (note) {
        const updated = appendInquiry(current, note);
        if (updated !== current) localLanding(updated, note.cid);
      }
      if (state.viewMode !== 'sky') setViewMode('sky');
      if (panel.classList.contains('compact')) lens.toggle();
      select(note?.cid ?? cid);
    },
    pick(x, y, compare) {
      let nearest, distance = 14;
      for (const point of layer.points) {
        const d = Math.hypot(point.x - x, point.y - y);
        if (d < distance) { nearest = point.s.cid; distance = d; }
      }
      if (!nearest) return false;
      if (compare && a.value) select(a.value, nearest);
      else select(nearest === a.value ? '' : nearest);
      return true;
    },
    layer,
    toggle() {
      const compact = panel.classList.toggle('compact');
      el('#toggleBatch').textContent = compact ? 'Sources' : 'Minimize';
    },
    close() {
      if (dirty() && !confirm('A job, draft, note or evidence inbox may be unsaved. Close sources anyway?')) return false;
      events.abort();
      cancelAnimationFrame(animation);
      panel.remove();
      state.inquiry = null;
      window.dispatchEvent(new Event('aesa:inquiry-changed'));
      drawOverlay();
      document.getElementById('addSources').focus({ preventScroll:true });
      return true;
    },
  };
  const updates = liveExchange(panel, signal, () => current, land, select, outbox, activity);
  const dirty = () => outbox.dirty || jobs.dirty || witnesses.dirty || chat.dirty || !!el('#inquiryEditor textarea[name=body]').value;
  window.addEventListener('beforeunload', e => {
    if (dirty()) { e.preventDefault(); e.returnValue = true; }
  }, { signal });
  lens.receiveCar = updates.manual;
  state.inquiry = lens;
  document.body.append(panel);
  if (state.viewMode !== 'sky') setViewMode('sky');
  a.onchange = () => select(a.value);
  b.onchange = () => select(a.value, b.value);
  const edges = el('#toggleEdges');
  edges.onclick = () => {
    layer.edgesHidden = !layer.edgesHidden;
    edges.setAttribute('aria-pressed', String(!layer.edgesHidden));
    drawOverlay();
  };
  el('#toggleBatch').onclick = lens.toggle;
  el('#leaveBatch').onclick = lens.close;
  panel.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') return;
    e.stopPropagation();
    if (e.key === 'Escape' && !e.target.closest('input,textarea,select')) lens.toggle();
  });
  save.onclick = async () => {
    try {
      const snapshot = current;
      const bytes = await encode(snapshot);
      downloadSky(bytes, 'application/vnd.ipld.car', `${rootCid}${snapshot.inquiryCids?.length ? '.exchange' : ''}.car`);
    } catch (err) { warning.hidden = false; warning.textContent = err.message; }
  };
  function animate(now) {
    for (const [cid, until] of layer.pulses) if (until <= now) layer.pulses.delete(cid);
    drawOverlay();
    animation = layer.pulses.size ? requestAnimationFrame(animate) : null;
  }
  function land(batch, live = false) {
    if (signal.aborted) return;
    const { nodes, edges, failures, landings } = batch;
    rootCid = batch.rootCid;
    const first = a.value, second = b.value;
    const next = new Map(nodes.map(s => [s.cid, s]));
    if (!reduced) for (const cid of next.keys()) {
      if (!layer.graph.nodes.has(cid)) layer.pulses.set(cid, performance.now() + 750);
    }
    current = batch;
    layer.graph = { nodes:next, edges, unresolved:batch.unresolved };
    layer.landings = new Map(Object.entries(landings));
    inspector.update(batch);
    window.dispatchEvent(new Event('aesa:inquiry-changed'));
    for (const input of [a,b]) {
      input.replaceChildren(new Option(input === a ? 'All stars' : 'Compare with…', ''));
      for (const s of nodes) input.add(new Option(`${layer.label(s)} · ${s.cid.slice(-6)}`, s.cid));
    }
    const landed = nodes.length - Number(!!rootCid);
    const notes = batch.inquiryCids?.length ?? 0;
    el('strong').textContent = `${rootCid ? 'Sealed' : 'Landing…'} · ${landed - notes} source${landed - notes === 1 ? '' : 's'}`
      + (notes ? ` + ${notes} note${notes === 1 ? '' : 's'}` : '');
    warning.textContent = failures.map(f => `${f.source}: ${f.error}`).join('\n');
    warning.hidden = !failures.length;
    save.disabled = !rootCid;
    el('#liveSky').hidden = !rootCid;
    jobs.update(); witnesses.update(); chat.update();
    select(next.has(first) ? first : '', next.has(second) ? second : '', live);
    if (!animation && layer.pulses.size) animation = requestAnimationFrame(animate);
  }
  if (prepared) return land(prepared.batch);
  try {
    const files = await Promise.all(docs.map(async f => ({ name:f.name, bytes:new Uint8Array(await f.arrayBuffer()) })));
    if (signal.aborted) return;
    const batch = await backend.ingestSources({ urls, files }, land);
    if (signal.aborted) return;
    land(batch);
    if (demo && batch.rootCid && !batch.failures.length) {
      const sources = batch.nodes.filter(n => n.kind === 'aesa-sky-document-v1');
      const question = createInquiryNote({ kind:'question', subjectCids:sources.map(n => n.cid),
        consultedCids:[], authorLabel:'UK law example', body:example.question });
      localLanding(appendInquiry(batch, question), question.cid);
      jobs.example(layer.graph.nodes.get(question.cid), sources);
    }
  } catch (err) {
    el('strong').textContent = 'Not sealed';
    warning.hidden = false;
    warning.textContent = err.message;
  }
}
