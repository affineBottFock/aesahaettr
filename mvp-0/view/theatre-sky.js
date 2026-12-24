import page from './theatre.html';
import styles from './theatre-sky.css';
import { mountTheatre } from './theatre.js';
import { extractDeliberationConstellation } from './theatre-graph.ts';
import { focusConstellation, traceConstellation } from './constellation.ts';
import { compareSkyRecords } from './sky-inspect.ts';
import { compareCompositions, compose, landRecord, replayComposition } from './composition.ts';
import { dom, state } from './state.js';
import { borrowSkyCamera } from './sky-camera.js';
import { drawOverlay, resize } from './ui.js';

const water = '#8adacf', fire = '#ffbb83';
const cache = new Map(); // Bounded by the finite scenes × neighbourhoods.
function landing(cid, id = 'root') {
  const key = `${id}:${cid}`;
  if (!cache.has(key)) cache.set(key, landRecord(cid, id));
  return cache.get(key);
}

export function openTheatre(exit) {
  const host = document.createElement('div');
  host.id = 'theatreLens';
  const root = host.attachShadow({ mode: 'open' });
  const template = new DOMParser().parseFromString(page, 'text/html');
  const css = template.querySelector('style');
  css.textContent = css.textContent.replace(':root', ':host') + styles;
  root.append(css, template.querySelector('main'));
  const head = document.createElement('div'), foot = document.createElement('div');
  head.id = 'mapHead'; foot.id = 'mapFoot';
  head.innerHTML = `<button>← Leave Theatre</button><select id="layout" aria-label="Sky composition" hidden>
    <option value="root">Canonical</option><option value="owners">By observer</option>
    <option value="custom" disabled>My composition</option></select><button>Recenter</button>`;
  foot.innerHTML = `<select aria-label="Trace a record"></select>
    <select id="compareStar" aria-label="Compare with" title="Compare with another star, or Shift-click it" hidden></select>
    <button>Inspect star →</button>`;
  root.append(head, foot);
  const select = foot.querySelector('select');
  const inspect = foot.querySelector('button');
  const el = id => root.getElementById(id);
  const layout = el('layout'), compare = el('compareStar');
  const summary = document.createElement('div');
  summary.id = 'traceSummary';
  summary.innerHTML = '<span role="status"></span> <button>Clear focus</button>';
  el('caption').after(summary);
  const status = summary.querySelector('span');
  summary.querySelector('button').onclick = () => { highlight(''); select.focus({ preventScroll:true }); };
  const editor = document.createElement('div');
  editor.id = 'composer';
  editor.innerHTML = `<label>Reference neighbourhood<select id="neighbourhood">
    <option value="root">Root</option><option value="p2">Basilica</option>
    <option value="p3-rabbit">Rabbit</option><option value="p3-airplane">Airplane</option></select></label>
    <p>Only this reference moves. Its record and evidence stay the same.</p>
    <details id="layoutDiff"><summary>Compare layouts</summary>
      <label>Compare this layout with<select id="baseline">
        <option value="root">Canonical</option><option value="owners">By observer</option></select></label>
      <p id="diffSummary" role="status"></p><ul id="moves"></ul>
    </details>
    <details id="composition"><summary>Composition receipt</summary><pre tabindex="0"></pre></details>`;
  el('starDetails').before(editor);
  const neighbourhood = el('neighbourhood');
  let scene, axis, focus, graph, composition;
  const custom = new Map();
  const ownerColor = s => s.owners.length !== 1 ? '#ecece7' : s.owners[0] === scene.a.profile.observerId ? water : fire;
  const layer = {
    points: [], landings: new Map(), lit: new Set(),
    priority: s => Number(s.axis === axis),
    label: s => !focus && s.axis !== axis ? '' : s.label + (s.record.revision ? ` · v${s.record.revision}` : ''),
    showEdge: e => axis && (e.kind !== 'membership' || axis === 'Archive'),
  };

  function layoutReceipt(mode) {
    const assignments = new Map();
    for (const s of graph.nodes.values()) {
      if (mode === 'custom') assignments.set(s.cid, custom.get(s.cid) ?? 'root');
      if (mode === 'owners' && s.owners.length === 1) {
        assignments.set(s.cid, s.owners[0] === scene.a.profile.observerId ? 'p2' : 'p3-rabbit');
      }
    }
    const composer = { root: 'Bywater · canonical', owners: 'Bywater · by observer', custom: 'Local visitor' };
    return compose(graph, composer[mode], assignments);
  }
  const baseline = el('baseline');
  const names = new Map([...neighbourhood.options].map(option => [option.value, option.text]));
  function describeMoves() {
    if (!el('layoutDiff').open || !composition) return;
    const { changes } = compareCompositions(graph, layoutReceipt(baseline.value), composition);
    el('diffSummary').textContent = `${changes.length} of ${graph.nodes.size} references moved from ${baseline.selectedOptions[0].text} to ${layout.selectedOptions[0].text}. No evidence changed.`;
    el('moves').replaceChildren(...changes.map(({ cid, from, to }) => {
      const item = document.createElement('li');
      const star = graph.nodes.get(cid);
      const revision = star.record.revision ? ` · v${star.record.revision}` : '';
      item.textContent = `${star.label}${revision}: ${names.get(from)} → ${names.get(to)}`;
      item.title = cid;
      return item;
    }));
  }
  baseline.onchange = describeMoves;
  el('layoutDiff').ontoggle = describeMoves;

  function arrange() {
    const mode = axis ? layout.value : 'root';
    composition = mode === 'root' ? null : layoutReceipt(mode);
    const active = composition ? replayComposition(graph, composition) : new Map([...graph.nodes.keys()].map(cid => [cid, 'root']));
    layer.landings = new Map([...active].map(([cid, id]) => [cid, landing(cid, id)]));
    layer.assignments = active;
    layer.graph = graph;
    state.constellation = layer;
    el('layoutDiff').hidden = el('composition').hidden = !composition;
    if (mode === 'owners') baseline.value = 'root';
    baseline.querySelector('[value="owners"]').disabled = mode === 'owners';
    describeMoves();
    el('composition').querySelector('pre').textContent = composition ? JSON.stringify(composition, null, 2) : '';
  }

  function axisTrace() {
    const seeds = [];
    if (axis) for (const { trace: t, profile, history } of [scene.a, scene.b]) {
      const final = t.steps.at(-1);
      // The Archive rail explicitly displays possession, not provenance.
      if (axis === 'Archive') seeds.push(t.archiveCid, ...Object.values(t.index));
      if (axis === 'Survey') seeds.push(t.traceCid, t.index.coupled);
      if (axis === 'Harm') seeds.push(final.facts.factsCid);
      if (axis === 'Duty') seeds.push(profile.profileCid);
      if (axis === 'Choice') seeds.push(history.decisionCids.at(-1));
    }
    return traceConstellation(graph, seeds, ['causal', 'comparison']);
  }

  function highlight(cid, other = '') {
    const target = graph.nodes.get(cid);
    if (target && target.axis !== axis) {
      const button = [...root.querySelectorAll('#rail button')].find(b => b.textContent === target.axis);
      button.click();
    }
    focus = target;
    select.value = layer.focusCid = focus?.cid ?? '';
    compare.hidden = summary.hidden = !focus;
    for (const option of compare.options) option.disabled = option.value === focus?.cid;
    compare.value = layer.secondaryCid = focus && other !== cid && graph.nodes.has(other) ? other : '';
    foot.toggleAttribute('data-focus', !!focus);
    foot.toggleAttribute('data-compare', !!layer.secondaryCid);
    if (focus) {
      const trace = focusConstellation(graph, cid, layer.secondaryCid);
      layer.lit = trace.lit;
      layer.color = trace.color;
      layer.boundary = trace.boundary;
      const primary = select.selectedOptions[0].text;
      if (layer.secondaryCid) {
        const frontier = [...select.options].filter(o => trace.boundary.has(o.value)).map(o => o.text);
        const split = frontier.length ? `Rings mark where branches reach a common record: ${frontier.join(', ')}.`
          : trace.shared.size ? 'No distinct branches.' : 'No common inputs.';
        const pair = compareSkyRecords(graph, focus, graph.nodes.get(layer.secondaryCid));
        const verdict = pair.kind === 'history' ? ` First divergence: ${pair.result.firstDivergenceStage}.`
          : pair.kind === 'decision' ? ` ${pair.result.primaryKinds.join(', ').replaceAll('_', ' ')}.` : '';
        status.textContent = `${primary} vs ${compare.selectedOptions[0].text} · ${trace.shared.size} shared upstream. ${split}${verdict}`;
      } else {
        status.textContent = `${primary} · ${trace.upstream.size} upstream · ${trace.downstream.size} downstream. Shift-click or choose a second star to compare.`;
      }
    } else {
      layer.lit = axisTrace();
      layer.color = ownerColor;
      layer.boundary = new Set();
      status.textContent = '';
    }
    inspect.textContent = focus ? 'Inspect star →' : 'Trace all';
    editor.hidden = !focus;
    el('starDetails').replaceChildren();
    if (focus) {
      neighbourhood.value = layer.assignments.get(cid);
      const pre = document.createElement('pre');
      pre.tabIndex = 0;
      pre.textContent = JSON.stringify({ label: focus.label, cid, inputs: focus.inputs, members: focus.members,
        canonicalMint: landing(cid), ...(composition ? { compositionCid: composition.cid,
          neighbourhood: neighbourhood.value, referenceMint: layer.landings.get(cid) } : {}), record: focus.record }, null, 2);
      el('starDetails').append(pre);
    }
    drawOverlay();
  }
  function show(record, nextAxis) {
    axis = nextAxis;
    foot.hidden = layout.hidden = !axis;
    if (record !== scene) {
      scene = record;
      graph = extractDeliberationConstellation(record);
      arrange();
      select.replaceChildren(new Option('', ''));
      compare.replaceChildren(new Option('Compare with…', ''));
      for (const s of graph.nodes.values()) {
        const owner = s.owners.length === 1 && !s.label.includes(s.owners[0]) ? `${s.owners[0]} · ` : '';
        const revision = s.record.revision ? ` · v${s.record.revision}` : '';
        const label = owner + s.label + revision;
        select.add(new Option(label, s.cid));
        compare.add(new Option(label, s.cid));
      }
    }
    select.options[0].textContent = `${axis} · ${graph.nodes.size} stars`;
    highlight('');
  }

  const lens = {
    show,
    pick(x, y, comparing = false) {
      if (!axis) return;
      const near = layer.points.map(p => ({...p, d:Math.hypot(p.x-x,p.y-y)})).sort((a,b) => a.d-b.d)[0];
      const cid = near?.d <= 14 && near.s !== focus ? near.s.cid : '';
      if (comparing && focus) highlight(focus.cid, cid === layer.secondaryCid ? '' : cid);
      else highlight(cid);
    },
    close() {
      host.remove();
      dom.appRoot.classList.remove('theatre-open');
      state.theatre = null;
      camera.restore();
      document.getElementById('hudTheatreBtn').focus({ preventScroll:true });
    },
  };
  const camera = borrowSkyCamera(lens);
  head.firstElementChild.onclick = exit;
  head.lastElementChild.onclick = camera.frame;
  layout.onchange = () => { arrange(); highlight(select.value, layer.secondaryCid); };
  neighbourhood.onchange = () => {
    if (layout.value !== 'custom') {
      baseline.value = layout.value;
      custom.clear();
      for (const [cid, id] of layer.assignments) custom.set(cid, id);
    }
    custom.set(focus.cid, neighbourhood.value);
    layout.querySelector('[value="custom"]').disabled = false;
    layout.value = 'custom';
    arrange();
    highlight(focus.cid, layer.secondaryCid);
  };
  select.onchange = () => highlight(select.value);
  compare.onchange = () => highlight(select.value, compare.value);
  inspect.onclick = () => {
    if (!focus) return highlight(scene.comparison.comparisonCid);
    el('audit').open = true;
    neighbourhood.focus();
    editor.scrollIntoView({ block: 'start' });
  };
  window.addEventListener('keydown', event => {
    event.stopImmediatePropagation();
    if (event.key === 'Escape') { event.preventDefault(); exit(); }
  }, { capture:true, signal:camera.signal });
  state.theatre = lens;
  dom.appRoot.classList.add('theatre-open');
  document.body.append(host);
  resize();
  camera.frame();
  lens.render = mountTheatre(root, lens);
  head.firstElementChild.focus({preventScroll:true});
}
