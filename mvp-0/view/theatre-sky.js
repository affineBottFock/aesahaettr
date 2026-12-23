import page from './theatre.html';
import styles from './theatre-sky.css';
import { mountTheatre } from './theatre.js';
import { constellation, landRecord } from './theatre-graph.ts';
import { dom, state, resetSkyLorentz, boostSkyCameraZ, rotateSkyCamera } from './state.js';
import { quatLookAt, qFromAxisAngle, qMul } from './lorentz.js';
import { drawOverlay, resize } from './ui.js';

const water = '#8adacf', fire = '#ffbb83';
const landings = new Map(); // At most the union of the 16 finite scenes.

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
  head.innerHTML = '<button>← Leave Theatre</button><span>Bywater · local simulation</span><button>Recenter</button>';
  foot.innerHTML = '<select aria-label="Trace a record"></select><button>Inspect star →</button>';
  root.append(head, foot);
  const select = foot.querySelector('select');
  const inspect = foot.querySelector('button');
  const el = id => root.getElementById(id);
  const saved = {};
  for (const key of ['viewMode','skyLorentz','camQuat','camPos','flightRho','signedFlightRho','flightDir',
    'camFovScale','wrapCenterRe','wrapRadius','lockedTargetId','hoveredMintId']) saved[key] = state[key];
  const events = new AbortController();
  let stars = new Map(), points = [], scene, axis, focus;
  const lit = new Set();

  function frame() {
    const w = dom.stage.clientWidth, h = dom.stage.clientHeight;
    // Fixed frame across all interventions: changing one duty must not move
    // the shared evidence. Fit the root disk with space for the two captions.
    const scale = Math.max(.1, Math.min(w * .42, (h - 100) * .5) / Math.min(w, h));
    state.camFovScale = scale;
    resetSkyLorentz(quatLookAt({ x:-1, y:0, z:0 }, { x:0, y:0, z:1 }), { x:.43, y:0, z:0 });
    drawOverlay();
  }

  function trace(cid) {
    if (lit.has(cid)) return;
    lit.add(cid);
    for (const input of stars.get(cid).inputs) trace(input);
  }
  function highlight(cid) {
    const target = stars.get(cid);
    if (target && target.axis !== axis) {
      const button = [...root.querySelectorAll('#rail button')].find(b => b.textContent === target.axis);
      button.click();
    }
    focus = target;
    select.value = focus?.cid ?? '';
    lit.clear();
    if (focus) {
      trace(focus.cid);
      focus.members?.forEach(trace);
    } else if (axis) {
      for (const { trace: t, profile, history } of [scene.a, scene.b]) {
        const final = t.steps.at(-1);
        if (axis === 'Archive') [t.archiveCid, ...Object.values(t.index)].forEach(trace);
        if (axis === 'Survey') [t.traceCid, t.index.coupled].forEach(trace);
        if (axis === 'Harm') trace(final.facts.factsCid);
        if (axis === 'Duty') trace(profile.profileCid);
        if (axis === 'Choice') trace(history.decisionCids.at(-1));
      }
    }
    inspect.textContent = focus ? 'Inspect star →' : 'Trace all';
    el('starDetails').replaceChildren();
    if (focus) {
      const pre = document.createElement('pre');
      pre.tabIndex = 0;
      pre.textContent = JSON.stringify({ label: focus.label, cid: focus.cid, inputs: focus.inputs,
        mint: landings.get(focus.cid), record: focus.record }, null, 2);
      el('starDetails').append(pre);
    }
    drawOverlay();
  }
  function show(record, nextAxis) {
    axis = nextAxis;
    foot.hidden = !axis;
    if (record !== scene) {
      scene = record;
      stars = constellation(record);
      select.replaceChildren(new Option(`All ${stars.size} stars · ${axis ?? 'Bywater'}`, ''));
      for (const s of stars.values()) {
        if (!landings.has(s.cid)) landings.set(s.cid, landRecord(s.cid));
        const owner = s.owners.length === 1 && !s.label.includes(s.owners[0]) ? `${s.owners[0]} · ` : '';
        const revision = s.record.revision ? ` · v${s.record.revision}` : '';
        select.add(new Option(owner + s.label + revision, s.cid));
      }
    }
    select.options[0].textContent = `${axis} · ${stars.size} stars`;
    highlight('');
  }

  function draw(ctx, w, h, project) {
    ctx.save();
    // A sparse, neutral rendering of the viewer's own Mandelbrot boundary.
    // Even an empty workspace has a sky; these samples are not selectable mints.
    for (const sample of state.skyStars) {
      const p = project({ re:sample.cr, im:sample.ci });
      if (!p || p.sx < 0 || p.sx > w || p.sy < 0 || p.sy > h) continue;
      ctx.fillStyle = sample.inside ? '#d5dbe414' : '#d5dbe434';
      ctx.fillRect(p.sx, p.sy, 1.2, 1.2);
    }
    // Workspace context stays visible but outside the fictional graph.
    for (const m of state.mints) {
      const p = project(m.localC ?? m.c);
      if (!p) continue;
      ctx.fillStyle = '#e0e5ed42';
      ctx.fillRect(p.sx - 1, p.sy - 1, 2, 2);
    }
    const positions = new Map();
    points = [];
    for (const s of stars.values()) {
      const p = project(landings.get(s.cid).c);
      if (!p) continue;
      positions.set(s.cid, p);
      points.push({ s, x: p.sx, y: p.sy });
    }
    const color = s => s.owners.length !== 1 ? '#ecece7' : s.owners[0] === scene.a.profile.observerId ? water : fire;
    if (axis) for (const { s, x, y } of points) {
      const membership = axis === 'Archive' && s.members;
      ctx.setLineDash(membership ? [2, 5] : []);
      for (const input of membership || s.inputs) {
        const p = positions.get(input);
        if (!p) continue;
        const active = lit.has(input) && lit.has(s.cid);
        ctx.strokeStyle = active ? color(s) : '#e5e8e9';
        ctx.globalAlpha = active ? .63 : .14;
        ctx.lineWidth = active ? 1 : .7;
        ctx.beginPath(); ctx.moveTo(p.sx, p.sy); ctx.lineTo(x, y); ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
    const boxes = [];
    const visible = points.filter(({x,y}) => x >= 0 && x <= w && y >= 0 && y <= h);
    for (const { s,x,y } of visible) {
      const bright = lit.has(s.cid), ink = bright ? color(s) : '#dadbd9';
      const r = focus === s ? 4.5 : bright ? 3.2 : 1.9;
      const glow = ctx.createRadialGradient(x,y,0,x,y,r * 6);
      glow.addColorStop(0, ink + (bright ? '50' : '23')); glow.addColorStop(1, ink + '00');
      ctx.fillStyle = glow; ctx.fillRect(x-r*6,y-r*6,r*12,r*12);
      ctx.fillStyle = ink; ctx.beginPath(); ctx.arc(x,y,r,0,Math.PI*2); ctx.fill();
      boxes.push([x-5,y-5,x+5,y+5]);
    }
    ctx.font = '12px ui-monospace, monospace';
    const priority = s => s === focus ? 3 : s.axis === axis ? 2 : 1;
    for (const {s,x,y} of visible.sort((a,b) => priority(b.s)-priority(a.s))) {
      if (!lit.has(s.cid) || (s !== focus && s.axis !== axis && !focus)) continue;
      const label = s.label + (s.record.revision ? ` · v${s.record.revision}` : '');
      const width = ctx.measureText(label).width;
      for (const [dx,dy] of [[9,-7],[-width-9,-7],[9,15],[-width-9,15],[9,-24],[-width-9,32]]) {
        const l = x+dx, t = y+dy-11, r = l+width, b = t+15;
        if (l < 4 || r > w-4 || t < 40 || b > h-40 || boxes.some(box => l<box[2] && r>box[0] && t<box[3] && b>box[1])) continue;
        boxes.push([l,t,r,b]);
        ctx.fillStyle = '#060709ce'; ctx.fillRect(l-2,t,width+4,15);
        ctx.fillStyle = color(s); ctx.fillText(label,l,t+11);
        break;
      }
    }
    ctx.restore();
  }

  const lens = {
    show, draw,
    pick(x,y) {
      if (!axis) return;
      const near = points.map(p => ({...p, d:Math.hypot(p.x-x,p.y-y)})).sort((a,b) => a.d-b.d)[0];
      highlight(near?.d <= 14 && near.s !== focus ? near.s.cid : '');
    },
    zoom(step) {
      if ((step > 0 && state.flightRho < 12) || (step < 0 && state.signedFlightRho > -3)) boostSkyCameraZ(step);
      drawOverlay();
    },
    close() {
      events.abort();
      host.remove();
      dom.appRoot.classList.remove('theatre-open');
      Object.assign(state, saved, { theatre: null, dragging: false });
      resize();
      document.getElementById('hudTheatreBtn').focus({ preventScroll:true });
    },
  };
  head.firstElementChild.onclick = exit;
  head.lastElementChild.onclick = frame;
  select.onchange = () => highlight(select.value);
  inspect.onclick = () => {
    if (!focus) return highlight(scene.comparison.comparisonCid);
    el('audit').open = true;
    el('starDetails').firstChild.focus();
  };
  window.addEventListener('keydown', event => {
    event.stopImmediatePropagation();
    if (event.key === 'Escape') { event.preventDefault(); exit(); }
  }, { capture:true, signal:events.signal });
  window.addEventListener('resize', frame, { signal:events.signal });
  let touch;
  dom.stage.addEventListener('pointerdown', e => {
    if (e.pointerType !== 'touch') return;
    touch = { x:e.clientX, y:e.clientY, moved:false };
    e.preventDefault();
  }, { signal:events.signal });
  dom.stage.addEventListener('pointermove', e => {
    if (!touch || e.pointerType !== 'touch') return;
    const dx = e.clientX-touch.x, dy = e.clientY-touch.y;
    if (!touch.moved && Math.hypot(dx,dy) < 5) return;
    touch = { x:e.clientX, y:e.clientY, moved:true };
    rotateSkyCamera(qMul(qFromAxisAngle(0,1,0,dx*.006),qFromAxisAngle(1,0,0,dy*.006)));
    drawOverlay();
  }, { signal:events.signal });
  dom.stage.addEventListener('pointerup', e => {
    if (touch && !touch.moved) lens.pick(e.clientX,e.clientY);
    touch = null;
  }, { signal:events.signal });
  dom.stage.addEventListener('pointercancel', () => { touch = null; }, { signal:events.signal });
  state.keysDown.clear();
  if (state.flyAnimRafId) cancelAnimationFrame(state.flyAnimRafId);
  Object.assign(state, { theatre:lens, viewMode:'sky', lockedTargetId:null, wrapCenterRe:-.5, wrapRadius:1.5 });
  dom.appRoot.classList.add('theatre-open');
  document.body.append(host);
  resize();
  frame();
  lens.render = mountTheatre(root, lens);
  head.firstElementChild.focus({preventScroll:true});
}
