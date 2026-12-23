import { focusConstellation } from './constellation.ts';
import { backend } from './backend.js';
import { dom, state } from './state.js';
import { drawOverlay, resize } from './ui.js';
import { borrowSkyCamera } from './sky-camera.js';

// Pasting never makes a network request. Only an explicit list of URLs is
// opened; links found in prose, JSON, CARs or downloaded pages stay inert.
export function showSources(text, files) {
  if (document.getElementById('sourcesDialog')) return;
  const dialog = document.createElement('dialog');
  dialog.id = 'sourcesDialog';
  dialog.className = 'sky-panel';
  dialog.setAttribute('aria-labelledby', 'sourcesTitle');
  dialog.innerHTML = `<form>
    <div class="sky-row"><strong id="sourcesTitle">New constellation</strong><button type="button" class="btn">Cancel</button></div>
    <p>Paste HTTP(S) URLs, one per line, or a single JSON or text document. Only listed URLs will be fetched.</p>
    <textarea rows="6" aria-label="URLs or document" placeholder="Paste here, or drop files…" autofocus></textarea>
    <p>Drop JSON, CAR, Markdown or text files here. Up to 32 sources. 4 MiB per local document, 16 MiB each for files and URL payloads. A single replay CAR can be up to 40 MiB.</p>
    <input type="file" multiple accept=".json,.car,.md,.txt" aria-label="Source files">
    <pre></pre><p class="warning" role="alert"></p>
    <div class="sky-row"><span>Local only · no publishing</span><button class="btn primary">Land sources</button></div>
  </form>`;
  const area = dialog.querySelector('textarea');
  const warning = dialog.querySelector('[role=alert]');
  const input = dialog.querySelector('input');
  const list = dialog.querySelector('pre');
  area.value = text;
  const update = () => { list.textContent = files.map(f => f.name).join('\n'); };
  update();
  if (backend.isWorker) warning.textContent = 'Static sky: sites must permit CORS. If blocked, save and drop the file or use the local viewer.';
  input.onchange = () => { files = Array.from(input.files); update(); };
  dialog.ondragover = e => e.preventDefault();
  dialog.ondrop = e => {
    e.preventDefault();
    if (e.dataTransfer.files.length) {
      files.push(...e.dataTransfer.files);
      update();
    } else area.value = [area.value, e.dataTransfer.getData('text/plain')].filter(Boolean).join('\n');
  };
  dialog.querySelector('button').onclick = () => dialog.close();
  dialog.onclose = () => dialog.remove();
  dialog.onkeydown = e => e.stopPropagation();
  dialog.querySelector('form').onsubmit = e => {
    e.preventDefault();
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
    const limit = !urls.length && docs.length === 1 && /\.car$/i.test(docs[0].name) ? 40 : 16;
    if (docs.reduce((sum, f) => sum + f.size, 0) > limit * 1024 * 1024) {
      warning.textContent = `Files exceed ${limit} MiB. Try a smaller batch.`;
      return;
    }
    dialog.close();
    const omni = document.getElementById('omniPayloadInput');
    if (omni.value === text) omni.value = '';
    openBatch(urls, docs);
  };
  document.body.append(dialog);
  dialog.showModal();
}

async function openBatch(urls, docs) {
  const panel = document.createElement('section');
  panel.id = 'skyBatch';
  panel.className = 'sky-panel';
  panel.setAttribute('aria-label', 'Source constellation');
  panel.innerHTML = `<div class="sky-row"><strong>Landing…</strong><button class="btn" id="frameBatch">Recenter</button>
    <button class="btn" id="exportBatch" disabled>Save CAR</button><button class="btn" id="leaveBatch">Back</button></div>
    <div class="sky-row"><label>A<select aria-label="Trace a source"></select></label>
    <label>B<select aria-label="Compare with" disabled></select></label></div>
    <p role="status"></p><p class="warning" role="alert"></p>
    <details><summary>Record and batch root</summary><pre tabindex="0"></pre></details>`;
  const el = selector => panel.querySelector(selector);
  const [a, b] = panel.querySelectorAll('select');
  const warning = el('[role=alert]');
  const save = el('#exportBatch');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const layer = { points: [], graph: { nodes:new Map(), edges:[] }, landings:new Map(), lit:new Set(),
    pulses:new Map(), label: s => s.label.length > 46 ? s.label.slice(0, 45) + '…' : s.label };
  let rootCid, animation;
  function select(first = '', second = '') {
    a.value = layer.focusCid = first;
    b.disabled = !first;
    b.value = layer.secondaryCid = first && first !== second ? second : '';
    for (const option of b.options) option.disabled = !!first && option.value === first;
    const focus = focusConstellation(layer.graph, a.value, b.value);
    Object.assign(layer, focus);
    el('[role=status]').textContent = !first ? 'Pick a star, then Shift+click another to compare.' : b.value
      ? `Shared ancestors: ${focus.shared.size} · divergence rings: ${focus.boundary.size}`
      : `${focus.upstream.size} upstream · ${focus.downstream.size} downstream · dotted lines show membership`;
    const details = el('details');
    details.ontoggle = () => {
      if (!details.open) return;
      const selected = [a.value, b.value].filter(Boolean).map(cid => ({ ...layer.graph.nodes.get(cid), landing: layer.landings.get(cid) }));
      el('pre').textContent = JSON.stringify({ rootCid, selected, ...(b.value ? { boundary: [...focus.boundary] } : {}) }, null, 2);
    };
    if (details.open) details.ontoggle();
    drawOverlay();
  }
  const lens = {
    pick(x, y, compare) {
      let nearest, distance = 14;
      for (const point of layer.points) {
        const d = Math.hypot(point.x - x, point.y - y);
        if (d < distance) { nearest = point.s.cid; distance = d; }
      }
      if (compare && a.value && nearest) select(a.value, nearest);
      else select(nearest === a.value ? '' : nearest);
    },
    close() {
      cancelAnimationFrame(animation);
      panel.remove();
      dom.appRoot.classList.remove('inquiry-open');
      state.inquiry = null;
      camera.restore();
      document.getElementById('addSources').focus({ preventScroll:true });
    },
  };
  const camera = borrowSkyCamera(lens);
  state.inquiry = lens;
  state.constellation = layer;
  dom.appRoot.classList.add('inquiry-open');
  document.body.append(panel);
  resize(); camera.frame();
  a.onchange = () => select(a.value);
  b.onchange = () => select(a.value, b.value);
  el('#frameBatch').onclick = camera.frame;
  el('#leaveBatch').onclick = lens.close;
  el('#leaveBatch').focus({ preventScroll:true });
  window.addEventListener('keydown', e => {
    e.stopImmediatePropagation();
    if (e.key === 'Escape') lens.close();
  }, { capture:true, signal:camera.signal });
  save.onclick = async () => {
    try {
      const bytes = await backend.skyCar(rootCid);
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([bytes], { type:'application/vnd.ipld.car' }));
      link.download = `${rootCid}.car`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    } catch (err) { warning.hidden = false; warning.textContent = err.message; }
  };
  function animate(now) {
    for (const [cid, until] of layer.pulses) if (until <= now) layer.pulses.delete(cid);
    drawOverlay();
    animation = layer.pulses.size ? requestAnimationFrame(animate) : null;
  }
  function land(batch) {
    if (camera.signal.aborted) return;
    const { nodes, edges, failures, landings } = batch;
    rootCid = batch.rootCid;
    const first = a.value, second = b.value;
    const next = new Map(nodes.map(s => [s.cid, s]));
    if (!reduced) for (const cid of next.keys()) {
      if (!layer.graph.nodes.has(cid)) layer.pulses.set(cid, performance.now() + 750);
    }
    layer.graph = { nodes:next, edges };
    layer.landings = new Map(Object.entries(landings));
    for (const input of [a,b]) {
      input.replaceChildren(new Option(input === a ? 'All stars' : 'Compare with…', ''));
      for (const s of nodes) input.add(new Option(`${layer.label(s)} · ${s.cid.slice(-6)}`, s.cid));
    }
    const landed = nodes.length - Number(!!rootCid);
    el('strong').textContent = `${rootCid ? 'Sealed' : 'Landing…'} · ${landed} record${landed === 1 ? '' : 's'}`;
    warning.textContent = failures.map(f => `${f.source}: ${f.error}`).join('\n');
    warning.hidden = !failures.length;
    save.disabled = !rootCid;
    select(next.has(first) ? first : '', next.has(second) ? second : '');
    if (!animation && layer.pulses.size) animation = requestAnimationFrame(animate);
  }
  try {
    const files = await Promise.all(docs.map(async f => ({ name:f.name, bytes:new Uint8Array(await f.arrayBuffer()) })));
    if (!camera.signal.aborted) land(await backend.ingestSources({ urls, files }, land));
  } catch (err) {
    el('strong').textContent = 'Not sealed';
    warning.hidden = false;
    warning.textContent = err.message;
  }
}
