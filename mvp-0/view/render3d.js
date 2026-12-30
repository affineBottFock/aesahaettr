// 3D Renderers: Inside-Out #camSphere (SO⁺(3,1) Lorentz Sky), Bulk Ball H³, Hopf S³
// Includes Phase 8A label decluttering / LOD, clear ancestor vs active styling, and backdrop stats.

import {
  hopfLiftR3,
  hypBoost,
  qRot,
  skyWorldToCamDir,
} from "./lorentz.js";
import { createLabelPlacer, drawWorldlineViewportEdges } from "./render2d.js";
import {
  PORTAL_ENTER_RHO,
  PORTAL_EXIT_RHO,
  advanceLeafApproach,
  complexToLocalBall,
  complexToS2,
  dom,
  getActiveChildPortals,
  isAlignedPortal,
  isPrefixOf,
  oCtx,
  passesActiveLens,
  specsEqual,
  state,
} from "./state.js";

export function buildSphereBackdrop() {
  const pts = [];
  const nx = 148, ny = 104;
  let boundaryCount = 0;
  let negXCount = 0;
  let eqBandCount = 0;
  let sumAbsX = 0;

  for (let iy = 0; iy < ny; iy++) {
    const ci = -1.25 + (iy / (ny - 1)) * 2.5;
    for (let ix = 0; ix < nx; ix++) {
      const cr = -2.1 + (ix / (nx - 1)) * 2.75;
      let zr = 0, zi = 0, it = 0;
      const maxI = 46;
      while (it < maxI && zr * zr + zi * zi <= 4) {
        const nr = zr * zr - zi * zi + cr;
        zi = 2 * zr * zi + ci;
        zr = nr;
        it++;
      }
      if (it === maxI || it >= 9) {
        const s = complexToS2(cr, ci);
        const isBoundary = it >= 9 && it < maxI;
        if (isBoundary) {
          boundaryCount++;
          if (s.x <= 0) negXCount++;
          if (Math.abs(s.x) <= 0.5) eqBandCount++;
          sumAbsX += Math.abs(s.x);
        }
        pts.push({
          cr, ci,
          bx: s.x * 0.72, by: s.y * 0.72, bz: s.z * 0.72,
          sx: s.x, sy: s.y, sz: s.z,
          inside: it === maxI,
          it,
        });
      }
    }
  }
  state.skyStars = pts;
  const denom = Math.max(1, boundaryCount);
  state.wrapStats = {
    negXFrac: negXCount / denom,
    eqBandFrac: eqBandCount / denom,
    meanAbsX: sumAbsX / denom,
    boundaryCount,
  };
  renderWrapStats();
}

export function renderWrapStats() {
  const st = state.wrapStats;
  const negPct = (st.negXFrac * 100).toFixed(1);
  const posPct = ((1 - st.negXFrac) * 100).toFixed(1);
  const eqPct = (st.eqBandFrac * 100).toFixed(1);
  document.getElementById("wrapRadiusVal").textContent = state.wrapRadius.toFixed(2);
  document.getElementById("wrapCenterReVal").textContent = state.wrapCenterRe.toFixed(2);
  document.getElementById("wrapStatsKv").innerHTML = `
    <span class="k">∂M Hemispheres</span><span class="v">−X ${negPct}% · +X ${posPct}%</span>
    <span class="k">Equatorial Band</span><span class="v">${eqPct}% (|x| ≤ 0.5)</span>
    <span class="k">Mean |x|</span><span class="v">${st.meanAbsX.toFixed(3)} (lower = flatter belt)</span>
  `;
  document.getElementById("wrapBalanceBar").style.width = `${Math.max(4, Math.min(100, st.eqBandFrac * 100))}%`;
}

// ---------------------------------------------------------------------------
// Mint Coordinate Mapping for 3D Modes
// ---------------------------------------------------------------------------

export function getMintSkyS2InActiveFrame(m) {
  const bs = m.baseSpecs || [];
  const depth = state.baseSpecs.length;
  if (specsEqual(bs, state.baseSpecs)) {
    const pt = depth === 0 ? m.c : (m.localC || m.c);
    return complexToS2(pt.re, pt.im);
  }
  if (bs.length > depth && isPrefixOf(state.baseSpecs, bs)) {
    const nextStep = bs[depth];
    const lc = nextStep.localCenter || m.c;
    return complexToS2(lc.re, lc.im);
  }
  return complexToS2(m.c.re, m.c.im);
}

export function getMintBallVecInActiveFrame(m) {
  const bs = m.baseSpecs || [];
  const depth = state.baseSpecs.length;
  if (specsEqual(bs, state.baseSpecs)) {
    const pt = depth === 0 ? m.c : (m.localC || m.c);
    return complexToLocalBall(pt.re, pt.im, 0.72, 0.25, m.greenPotential || 0);
  }
  if (bs.length > depth && isPrefixOf(state.baseSpecs, bs)) {
    const nextStep = bs[depth];
    const lc = nextStep.localCenter || m.c;
    const alt = (bs.length - depth) * 0.42;
    return complexToLocalBall(lc.re, lc.im, 0.76, alt, 0);
  }
  return complexToLocalBall(m.c.re, m.c.im, 0.68, 0, m.greenPotential || 0);
}

/**
 * Transform a mint into projection-ready coordinates:
 *  - `sky`: CAMERA-SPACE unit direction via exact SO⁺(3,1) `skyWorldToCamDir` for
 *    active & descendant mints; outer concentric sky shell `qRot(camQuat, s)` for ancestors.
 *  - `ball` / `hopf`: WORLD-SPACE 3D vector (rotated by `camQuat` in `project3D`).
 */
export function getMintVecFor3D(m) {
  if (state.viewMode === "hopf") {
    return hopfLiftR3(complexToS2(m.c.re, m.c.im), m.hopfPhase || 0);
  }
  if (state.viewMode === "sky") {
    const bs = m.baseSpecs || [];
    const depth = state.baseSpecs.length;
    const inCurrent = specsEqual(bs, state.baseSpecs);
    const isDescendant = bs.length > depth && isPrefixOf(state.baseSpecs, bs);
    const s = getMintSkyS2InActiveFrame(m);
    if (inCurrent || isDescendant) {
      return skyWorldToCamDir(state.skyLorentz, s);
    }
    // Outer concentric sky shell (r > r_camSphere): rotates with head, unboosted by inner zoom
    return qRot(state.camQuat, s);
  }
  return hypBoost(getMintBallVecInActiveFrame(m), state.camPos);
}

export function project3D(vec) {
  const w = dom.stage.clientWidth;
  const h = dom.stage.clientHeight;

  if (state.viewMode === "sky") {
    if (vec.z <= 0.03) return null;
    const focal = Math.min(w, h) * state.camFovScale;
    const sx = w * 0.5 + (vec.x / vec.z) * focal;
    const sy = h * 0.5 - (vec.y / vec.z) * focal;
    return { sx, sy, depth: vec.z, dist: Math.hypot(vec.x, vec.y, vec.z) };
  }

  const v = qRot(state.camQuat, vec);
  const camDist = state.viewMode === "hopf" ? 3.8 : 3.0;
  const R = Math.min(w, h) * state.ballScale;
  const denom = Math.max(0.25, camDist - v.z);
  const persp = camDist / denom;
  return {
    sx: w * 0.5 + v.x * R * persp,
    sy: h * 0.5 - v.y * R * persp,
    depth: v.z,
    dist: Math.hypot(v.x, v.y, v.z),
  };
}

function strokePolyline3D(pts3, color, width, dash = []) {
  if (!pts3 || pts3.length < 2) return;
  oCtx.save();
  oCtx.strokeStyle = color;
  oCtx.lineWidth = width;
  oCtx.setLineDash(dash);
  oCtx.beginPath();
  let penDown = false;
  for (let i = 0; i < pts3.length; i++) {
    const p = project3D(pts3[i]);
    if (!p || p.sx < -2200 || p.sx > 4400 || p.sy < -2200 || p.sy > 4400) {
      penDown = false;
      continue;
    }
    if (!penDown) {
      oCtx.moveTo(p.sx, p.sy);
      penDown = true;
    } else {
      oCtx.lineTo(p.sx, p.sy);
    }
  }
  oCtx.stroke();
  oCtx.restore();
}

// One camera, one projection and one hit map for every record lens. Screen
// collision avoidance applies to labels only; stars never leave their mint.
function drawConstellation(layer, w, h) {
  const { graph, landings, lit, points, focusCid, showEdge, color, label, priority } = layer;
  const ctx = oCtx;
  const project = c => project3D(skyWorldToCamDir(state.skyLorentz, complexToS2(c.re, c.im)));
  ctx.save();
  // Theatre owns the stage. Inquiries are painted over the normal workspace.
  if (state.theatre) for (const sample of state.skyStars) {
    const p = project({ re: sample.cr, im: sample.ci });
    if (!p || p.sx < 0 || p.sx > w || p.sy < 0 || p.sy > h) continue;
    ctx.fillStyle = sample.inside ? '#d5dbe414' : '#d5dbe434';
    ctx.fillRect(p.sx, p.sy, 1.2, 1.2);
  }
  if (state.theatre) for (const m of state.mints) {
    const p = project(m.localC ?? m.c);
    if (!p) continue;
    ctx.fillStyle = '#e0e5ed42';
    ctx.fillRect(p.sx - 1, p.sy - 1, 2, 2);
  }
  const positions = new Map();
  points.length = 0;
  for (const s of graph.nodes.values()) {
    const landing = landings.get(s.cid);
    if (!landing) continue;
    const p = project(landing.c);
    if (!p) continue;
    positions.set(s.cid, p);
    points.push({ s, x: p.sx, y: p.sy });
  }
  const ink = cid => color?.(graph.nodes.get(cid)) ?? '#ecece7';
  if (!layer.edgesHidden) for (const edge of graph.edges) {
    const { from, to, kind } = edge;
    if (showEdge && !showEdge(edge)) continue;
    const a = positions.get(from), b = positions.get(to);
    if (!a || !b) continue;
    // Theatre supplies its own axis highlights. The Sources layer instead
    // emphasizes pinned paths, even when a search replaces its star highlights.
    const opacity = layer.edgeOpacity?.(edge);
    const active = opacity == null ? lit.has(from) && lit.has(to) : opacity > .14;
    ctx.setLineDash(kind === 'membership' ? [2, 5] : kind === 'subject' ? [6, 4] : []);
    if (active && kind === 'comparison') {
      const split = ctx.createLinearGradient(a.sx, a.sy, b.sx, b.sy);
      split.addColorStop(.49, '#8adacf'); split.addColorStop(.51, '#ffbb83');
      ctx.strokeStyle = split;
    } else ctx.strokeStyle = active ? ink(from) : '#e5e8e9';
    ctx.globalAlpha = opacity ?? (active ? .63 : .14);
    ctx.lineWidth = active && kind !== 'citation' ? 1 : .7;
    ctx.beginPath(); ctx.moveTo(a.sx, a.sy); ctx.lineTo(b.sx, b.sy); ctx.stroke();
  }
  ctx.globalAlpha = 1;
  const boxes = [];
  const visible = points.filter(({ x, y }) => x >= 0 && x <= w && y >= 0 && y <= h);
  for (const { s, x, y } of visible) {
    const bright = lit.has(s.cid), paint = bright ? ink(s.cid) : '#dadbd9';
    const pulse = Math.max(0, ((layer.pulses?.get(s.cid) ?? 0) - performance.now()) / 750);
    const pinned = focusCid === s.cid || layer.secondaryCid === s.cid;
    const r = (pinned ? 4.5 : bright ? 3.2 : 1.9) + 3 * pulse;
    ctx.globalAlpha = !bright && (focusCid || layer.searching) && !pulse ? .27 : 1;
    if (layer.boundary?.has(s.cid) || pulse) {
      ctx.setLineDash([]);
      ctx.strokeStyle = pulse ? '#8adacf' : '#ecece7a0';
      ctx.lineWidth = .8;
      ctx.beginPath(); ctx.arc(x, y, r + 3 + pulse * 5, 0, Math.PI * 2); ctx.stroke();
    }
    const glow = ctx.createRadialGradient(x, y, 0, x, y, r * 6);
    glow.addColorStop(0, paint + (bright ? '50' : '23')); glow.addColorStop(1, paint + '00');
    ctx.fillStyle = glow; ctx.fillRect(x-r*6, y-r*6, r*12, r*12);
    ctx.fillStyle = paint; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI*2); ctx.fill();
    boxes.push([x-5, y-5, x+5, y+5]);
  }
  ctx.globalAlpha = 1;
  ctx.font = '12px ui-monospace, monospace';
  const rank = s => s.cid === focusCid ? Infinity : s.cid === layer.secondaryCid ? 1e6 : (priority?.(s) ?? 0);
  for (const { s, x, y } of visible.sort((a,b) => rank(b.s) - rank(a.s))) {
    if (!lit.has(s.cid)) continue;
    const text = label ? label(s) : s.label;
    if (!text) continue;
    const width = ctx.measureText(text).width;
    for (const [dx,dy] of [[9,-7],[-width-9,-7],[9,15],[-width-9,15],[9,-24],[-width-9,32]]) {
      const l = x+dx, t = y+dy-11, r = l+width, b = t+15;
      if (l < 4 || r > w-4 || t < 40 || b > h-40 || boxes.some(box => l<box[2] && r>box[0] && t<box[3] && b>box[1])) continue;
      boxes.push([l,t,r,b]);
      ctx.fillStyle = '#060709ce'; ctx.fillRect(l-2,t,width+4,15);
      ctx.fillStyle = ink(s.cid); ctx.fillText(text,l,t+11);
      break;
    }
  }
  ctx.restore();
}

// Distant stars have fixed sky directions. Apply camera orientation and the
// usual field of view, but not the active frame's flight boost.
function drawUpperSkies(w, h) {
  const levels = state.skyLineage;
  const candidates = [];
  if (!levels.length) return candidates;
  const occupied = new Set();
  oCtx.save();
  oCtx.fillStyle = '#eee7d8';
  for (let i = levels.length - 1; i >= 0; i--) {
    const distance = levels.length - i;
    const points = levels[i];
    if (!points?.length) continue;
    const labels = [];
    const fade = 1 / Math.sqrt(distance);
    const pathLabel = state.baseSpecs[i]?.label;
    for (const point of points) {
      const p = project3D(qRot(state.camQuat, complexToS2(point.re, point.im)));
      if (!p || p.sx < 0 || p.sx > w || p.sy < 0 || p.sy > h) continue;
      const { sx:x, sy:y } = p;
      const cell = Math.floor(x / 6) + ':' + Math.floor(y / 6);
      if (occupied.has(cell)) continue;
      occupied.add(cell);
      const portal = point.kind === 'portal';
      oCtx.globalAlpha = .22 + .32 * fade;
      oCtx.beginPath();
      oCtx.arc(x, y, (portal ? 1.6 : 1) + fade, 0, Math.PI * 2);
      oCtx.fill();
      if (point.label) {
        const label = { x, y, text:`↑${distance} · ${point.label}` };
        if (point.label === pathLabel) labels.unshift(label);
        else if (labels.length < 12) labels.push(label);
      }
    }
    candidates.push({ labels, fade });
  }
  oCtx.restore();
  return candidates;
}

export function draw3DOverlay(flightStep = 0) {
  const w = dom.stage.clientWidth;
  const h = dom.stage.clientHeight;
  oCtx.clearRect(0, 0, w, h);
  state.visiblePortals = [];

  if (state.theatre && state.constellation && state.viewMode === 'sky') {
    drawConstellation(state.constellation, w, h);
    return;
  }

  const isSky = state.viewMode === "sky";
  const isHopf = state.viewMode === "hopf";
  const anchor = isHopf ? { x: 0, y: 0, z: 0 } : state.camPos;
  const blackSky = state.blackSky;
  const L = state.skyLorentz;

  // 1. Graticule on boundary S² (hidden in Black Sky mode)
  if (!blackSky) {
    const gratColor = isSky ? '#ecece70e' : 'rgba(56, 189, 248, 0.12)';
    for (let lat = -60; lat <= 60; lat += 30) {
      const phi = (lat * Math.PI) / 180;
      const ring = [];
      for (let i = 0; i <= 72; i++) {
        const lam = (i / 72) * 2 * Math.PI;
        const pt = { x: Math.cos(phi) * Math.cos(lam), y: Math.cos(phi) * Math.sin(lam), z: Math.sin(phi) };
        ring.push(
          isHopf
            ? hopfLiftR3(pt, state.hopfAnimPhase)
            : isSky
              ? skyWorldToCamDir(L, pt)
              : hypBoost(pt, anchor),
        );
      }
      strokePolyline3D(ring, lat === 0 ? '#dadbd92d' : gratColor, lat === 0 ? 1 : .85);
    }
    if (!isHopf) {
      for (let lon = 0; lon < 180; lon += 30) {
        const lam = (lon * Math.PI) / 180;
        const merid = [];
        for (let i = 0; i <= 72; i++) {
          const t = (i / 72) * 2 * Math.PI;
          const pt = { x: Math.sin(t) * Math.cos(lam), y: Math.sin(t) * Math.sin(lam), z: Math.cos(t) };
          merid.push(isSky ? skyWorldToCamDir(L, pt) : hypBoost(pt, anchor));
        }
        strokePolyline3D(merid, gratColor, 0.85);
      }
    }

    // 2. Mandelbrot silhouette point cloud on S² (sky) or shell r=0.72 (ball)
    //    During boot/frame loading, animate iridescent hue & luminosity ripple waves across M-set dots!
    const loadingWave = !isSky && Boolean(state.bootLoading || state.transitionBusy);
    const waveNow = loadingWave ? performance.now() * 0.0032 : 0;
    for (const st of state.skyStars) {
      const vec = isHopf
        ? hopfLiftR3({ x: st.sx, y: st.sy, z: st.sz }, 0)
        : isSky
          ? skyWorldToCamDir(L, { x: st.sx, y: st.sy, z: st.sz })
          : hypBoost({ x: st.bx, y: st.by, z: st.bz }, anchor);
      const p = project3D(vec);
      if (!p) continue;
      // In Bulk Ball H³ / Hopf S³, keep the entire transparent ball visible (no artificial
      // opaque backface clipping sphere hiding far-side stars or child portals).
      const baseAlpha = isSky ? 0.44 : Math.max(0.10, Math.min(0.75, (p.depth + 1.05) * 0.42));
      if (loadingWave) {
        const phase = (st.cr * 2.4 + st.ci * 1.9 + st.it * 0.14) - waveNow * 2.2;
        const ripple = 0.5 + 0.5 * Math.sin(phase);
        const crest = Math.pow(ripple, 2.2);
        const hue = (196 + st.it * 4 + waveNow * 38 + ripple * 96) % 360;
        const lum = st.inside ? 26 + crest * 28 : 48 + crest * 34;
        const a = Math.min(0.95, baseAlpha * (0.45 + crest * 1.35));
        const sz = 2.2 + crest * 1.5;
        oCtx.fillStyle = `hsla(${hue.toFixed(0)}, 88%, ${lum.toFixed(0)}%, ${a.toFixed(3)})`;
        oCtx.fillRect(p.sx - sz * 0.5, p.sy - sz * 0.5, sz, sz);
      } else {
        oCtx.fillStyle = isSky ? (st.inside ? '#dadbd913' : '#ecece732') : st.inside
          ? `rgba(28, 44, 76, ${baseAlpha})`
          : `rgba(56, 189, 248, ${baseAlpha * 0.58})`;
        const size = isSky ? 1.2 : 2.3;
        oCtx.fillRect(p.sx - size/2, p.sy - size/2, size, size);
      }
    }
  }

  // Ancestors rotate with the head, not the child's zoom. Their labels get
  // the space left over after placing the active frame's labels.
  const upperLabels = isSky ? drawUpperSkies(w, h) : [];

  // 3. Groove wedge rays
  if (!blackSky && !(isSky && state.minimalMode) && document.getElementById("chkGroove").checked && state.groove && !isHopf) {
    const g = state.groove;
    const gLo = state.baseSpecs.length > 0 ? (g.localLoPath || g.loPath) : g.loPath;
    const gHi = state.baseSpecs.length > 0 ? (g.localHiPath || g.hiPath) : g.hiPath;
    const gSeed = state.baseSpecs.length > 0 ? (g.localSeedPath || g.seedPath) : g.seedPath;
    const drawRayBall = (path, color, width) => {
      if (!path || path.length < 2) return;
      const pts = path.map((pt, idx) => {
        const frac = idx / Math.max(1, path.length - 1);
        const s = complexToS2(pt.re, pt.im);
        if (isSky) return skyWorldToCamDir(L, s);
        const r = 0.46 + 0.30 * frac;
        return hypBoost({ x: s.x * r, y: s.y * r, z: s.z * r }, anchor);
      });
      strokePolyline3D(pts, color, width);
    };
    drawRayBall(gLo, "rgba(56, 189, 248, 0.85)", 1.6);
    drawRayBall(gHi, "rgba(56, 189, 248, 0.85)", 1.6);
    drawRayBall(gSeed, "rgba(245, 158, 11, 0.80)", 1.25);
  }

  // 4. Collapsible Child Container Portals
  const showLabels = document.getElementById("chkLabels").checked;
  const declutter = document.getElementById("chkDeclutterLabels")?.checked ?? true;
  const labelPlacer = createLabelPlacer();

  if (!isHopf) {
    const portals = getActiveChildPortals();
    const cx0 = w * 0.5;
    const cy0 = h * 0.5;
    const forwardRho = Math.max(0, state.signedFlightRho ?? 0);

    // Pre-project portals and identify the SINGLE best portal aligned with the crosshair
    // so only the portal you are genuinely flying toward dilates its transparent window!
    const projectedPortals = [];
    let focusPortalKey = null;
    let bestFocusDist = Infinity;
    for (const pt of portals) {
      if (blackSky && !pt.populated) continue;
      const vec = isSky
        ? skyWorldToCamDir(L, complexToS2(pt.localCenter.re, pt.localCenter.im))
        : hypBoost(complexToLocalBall(pt.localCenter.re, pt.localCenter.im, 0.72), anchor);
      const p = project3D(vec);
      if (!p) continue;
      const align = isSky ? Math.max(0, vec.z) : 0;
      const distToCenter = Math.hypot(p.sx - cx0, p.sy - cy0);
      projectedPortals.push({ pt, vec, p, align, distToCenter });
      if (isSky && pt.populated && align > 0.90 && distToCenter < Math.min(w, h) * 0.28 && distToCenter < bestFocusDist) {
        bestFocusDist = distToCenter;
        focusPortalKey = pt.key;
      }
    }

    // Draw far-to-near in 3D ball mode (back-hemisphere portals behind front ones),
    // and focused dilating portal last (on top) in sky mode.
    projectedPortals.sort((a, b) => {
      if (isSky) return (a.pt.key === focusPortalKey ? 1 : 0) - (b.pt.key === focusPortalKey ? 1 : 0);
      return a.p.depth - b.p.depth;
    });

    for (const { pt, p, align, distToCenter } of projectedPortals) {
      const isFocus = isSky && pt.key === focusPortalKey;
      const centerProx = Math.max(0, 1 - distToCenter / (Math.min(w, h) * 0.30));
      const baseRadius = pt.populated ? 11 : 6.5;
      const depthFade = isSky ? 1 : Math.max(0.38, Math.min(1, 0.72 + p.depth * 0.38));
      let rPx;
      if (isSky) {
        // Only dilate on FORWARD flight (`signedFlightRho > 0`), NEVER when pulling back!
        const mildGrowth = baseRadius * (1 + Math.min(0.85, forwardRho * 0.22));
        const approachBoost =
          isFocus && forwardRho > 0.15
            ? Math.pow(forwardRho, 1.55) * 44 * (0.45 + 0.55 * centerProx)
            : 0;
        rPx = Math.max(
          7,
          Math.min(Math.min(w, h) * 0.42, mildGrowth + approachBoost),
        );
      } else {
        rPx = Math.max(5, Math.min(26, baseRadius / Math.max(0.32, p.dist)));
      }
      state.visiblePortals.push({
        portal: pt,
        sx: p.sx,
        sy: p.sy,
        rPx: Math.max(14, rPx + 6),
        aperturePx: rPx,
        align,
        isFocus,
      });

      oCtx.save();
      if (!isSky && depthFade < 0.99) oCtx.globalAlpha = depthFade;
      // Transparent Window Interior: render 1-depth-ahead child portals/stars live *inside* the dilated portal lens!
      const preview = Array.isArray(pt.previewChildren) ? pt.previewChildren : [];
      if (pt.populated && rPx >= 11) {
        oCtx.save();
        oCtx.beginPath();
        oCtx.arc(p.sx, p.sy, Math.max(2, rPx - 1), 0, Math.PI * 2);
        oCtx.clip();

        if (preview.length > 0) {
          // Auto-normalize child coordinates inside the aperture so even tightly clustered
          // minibrot children fan out legibly across the entire circular window!
          let minR = Infinity, maxR = -Infinity, minI = Infinity, maxI = -Infinity;
          for (const ch of preview) {
            if (ch.localCenter.re < minR) minR = ch.localCenter.re;
            if (ch.localCenter.re > maxR) maxR = ch.localCenter.re;
            if (ch.localCenter.im < minI) minI = ch.localCenter.im;
            if (ch.localCenter.im > maxI) maxI = ch.localCenter.im;
          }
          const midR = 0.5 * (minR + maxR);
          const midI = 0.5 * (minI + maxI);
          const halfSpan = Math.max(0.08, 0.5 * Math.max(maxR - minR, maxI - minI));

          const showInnerLabels = rPx >= 42;
          for (let i = 0; i < preview.length; i++) {
            const ch = preview[i];
            let nx, ny;
            if (preview.length === 1) {
              nx = 0;
              ny = 0;
            } else {
              nx = (ch.localCenter.re - midR) / halfSpan;
              ny = -(ch.localCenter.im - midI) / halfSpan;
              const rad = Math.hypot(nx, ny);
              if (rad < 0.04) {
                const ang = (i / preview.length) * Math.PI * 2;
                nx = Math.cos(ang) * 0.42;
                ny = Math.sin(ang) * 0.42;
              } else if (rad > 0.85) {
                nx = (nx / rad) * 0.85;
                ny = (ny / rad) * 0.85;
              }
            }
            const gx = p.sx + nx * (rPx * 0.78);
            const gy = p.sy + ny * (rPx * 0.78);
            const isStar = ch.kind === "star";
            const dotR = isStar
              ? Math.max(2.0, Math.min(4.2, rPx * 0.055))
              : Math.max(2.6, Math.min(6.5, rPx * 0.075));

            // Glow halo around inner child so it pops clearly against dark sky
            oCtx.beginPath();
            oCtx.arc(gx, gy, dotR * 2.1, 0, Math.PI * 2);
            oCtx.fillStyle = '#ecece722';
            oCtx.fill();

            oCtx.beginPath();
            oCtx.arc(gx, gy, dotR, 0, Math.PI * 2);
            oCtx.fillStyle = isStar ? '#ecece7' : '#dadbd9a8';
            oCtx.fill();

            if (showInnerLabels && i < 12) {
              oCtx.font = "10px ui-monospace, monospace";
              oCtx.fillStyle = '#dadbd9';
              oCtx.fillText(ch.label, gx + dotR + 4, gy + 3);
            }
          }
        }
        oCtx.restore();
      }

      // The aperture is a hit area, not a visible boundary. Empty wakes still
      // need a point to aim at when labels are disabled.
      if (!isSky || !pt.populated || !preview.length) {
        oCtx.beginPath();
        oCtx.arc(p.sx, p.sy, isSky ? (pt.populated ? 3 : 1.6) : rPx, 0, Math.PI * 2);
        if (isSky) {
          oCtx.fillStyle = isFocus ? '#8adacf' : '#dadbd980';
          oCtx.fill();
        } else {
          oCtx.strokeStyle = pt.populated ? '#ecece752' : '#dadbd92b';
          if (!pt.populated) oCtx.setLineDash([4, 3]);
          oCtx.stroke();
        }
      }

      if (pt.populated && rPx < 38 && (!isSky || !showLabels)) {
        oCtx.font = "600 10px ui-monospace, monospace";
        oCtx.fillStyle = rPx > 24 ? '#dadbd98c' : '#ecece7';
        oCtx.textAlign = "center";
        oCtx.textBaseline = "middle";
        oCtx.fillText(String(pt.mintCount), p.sx, p.sy);
        oCtx.textAlign = "start";
        oCtx.textBaseline = "alphabetic";
      }
      if (showLabels && (pt.populated || isSky)) {
        const font = pt.populated ? "600 11px ui-monospace, monospace" : "10px ui-monospace, monospace";
        const tag = pt.populated ? `${pt.fullLabel} [${pt.mintCount}]` : pt.fullLabel;
        if (!declutter || labelPlacer.tryPlace(p.sx + rPx + 6, p.sy + 3, tag, font, pt.populated)) {
          oCtx.font = font;
          oCtx.fillStyle = pt.populated ? '#dadbd9' : '#dadbd990';
          oCtx.fillText(tag, p.sx + rPx + 6, p.sy + 3);
        }
      }
      oCtx.restore();
    }
  }

  // 5. Hopf S¹ fibers (GodMode)
  if (isHopf && !blackSky && document.getElementById("chkHopfFibers").checked) {
    for (const m of state.mints) {
      const match = passesActiveLens(m);
      if (!match && m.id !== state.selectedMintId) continue;
      const b = complexToS2(m.c.re, m.c.im);
      const fiber = [];
      for (let i = 0; i <= 40; i++) fiber.push(hopfLiftR3(b, (i / 40) * Math.PI * 2));
      const isSel = m.id === state.selectedMintId;
      strokePolyline3D(fiber, isSel ? "rgba(245, 158, 11, 0.88)" : "rgba(167, 139, 250, 0.36)", isSel ? 1.8 : 1.0);
    }
  }

  // 6. Viewport-scoped Prüfer prime worldline (skip when real statutory civicEdges are present
  //    so the sky displays authentic legal citation/amendment/repeal worldlines cleanly!)
  const depth = state.baseSpecs.length;
  const hasCivicEdges = Array.isArray(state.civicEdges) && state.civicEdges.length > 0;
  if (document.getElementById("chkWorldline").checked && !hasCivicEdges) {
    const passing = state.mints
      .filter((m) => passesActiveLens(m) && (!isSky || specsEqual(m.baseSpecs || [], state.baseSpecs)))
      .sort((a, b) => (BigInt(a.p) < BigInt(b.p) ? -1 : 1));
    if (passing.length >= 2) {
      const wlItems = passing.map((m) => {
        const vec = getMintVecFor3D(m);
        const p = project3D(vec);
        const dirCam = isSky ? vec : qRot(state.camQuat, vec);
        return { mint: m, p, dirCam };
      });
      drawWorldlineViewportEdges(wlItems, w, h, state.lensColor, labelPlacer);
    }
  }

  // 6b. 3D Statutory Worldlines (Citation, Amendment & Repeal Geodesic Arcs in `#camSphere`)
  if (!isHopf && hasCivicEdges && document.getElementById("chkWorldline").checked) {
    const selMint = state.mints.find((m) => m.id === state.selectedMintId);
    const hovMint = state.mints.find((m) => m.id === state.hoveredMintId);
    const activeCivicId =
      state.highlightedCivicActId ||
      hovMint?.civicIdPath ||
      selMint?.civicIdPath ||
      null;

    // Check if the focused Act actually has any matching edges before dimming the rest!
    const focusHasEdge =
      activeCivicId !== null &&
      state.civicEdges.some((e) => e.fromIdPath === activeCivicId || e.toIdPath === activeCivicId);

    for (const edge of state.civicEdges) {
      const isFocused =
        focusHasEdge &&
        (edge.fromIdPath === activeCivicId || edge.toIdPath === activeCivicId);
      if (focusHasEdge && !isFocused && state.civicEdges.length > 50) continue;

      const sFrom = complexToS2(edge.fromLocalC.re, edge.fromLocalC.im);
      const sTo = complexToS2(edge.toLocalC.re, edge.toLocalC.im);
      const steps = 18;
      const pts = [];
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const x = sFrom.x * (1 - t) + sTo.x * t;
        const y = sFrom.y * (1 - t) + sTo.y * t;
        const z = sFrom.z * (1 - t) + sTo.z * t;
        const n = Math.hypot(x, y, z) || 1;
        const u = { x: x / n, y: y / n, z: z / n };
        if (isSky) {
          pts.push(skyWorldToCamDir(L, u));
        } else {
          const r = 0.72 - 0.14 * Math.sin(Math.PI * t);
          pts.push(hypBoost({ x: u.x * r, y: u.y * r, z: u.z * r }, anchor));
        }
      }

      const alpha = isFocused ? 0.92 : focusHasEdge ? 0.18 : 0.48;
      const strokeColor =
        edge.kind === "amendment"
          ? `rgba(245, 158, 11, ${alpha})` // Amber = Amendment
          : edge.kind === "repeal"
            ? `rgba(248, 113, 113, ${alpha})` // Crimson = Repeal / Flagged revision
            : `rgba(56, 189, 248, ${alpha})`; // Cyan = Citation
      const width = isFocused ? 2.2 : 1.25;
      const dash = edge.kind === "repeal" ? [5, 4] : edge.toPortalLabel ? [3, 3] : [];
      strokePolyline3D(pts, strokeColor, width, dash);

      // Draw subtle destination beacon & label for focused cross-year statutory endpoints
      if (isFocused && edge.toPortalLabel) {
        const endVec = pts[edge.direction === "outbound" ? pts.length - 1 : 0];
        const ep = project3D(endVec);
        if (ep && ep.sx > 8 && ep.sx < w - 8 && ep.sy > 8 && ep.sy < h - 8) {
          oCtx.save();
          oCtx.beginPath();
          oCtx.arc(ep.sx, ep.sy, 3.2, 0, Math.PI * 2);
          oCtx.fillStyle = strokeColor;
          oCtx.fill();
          const tag = edge.direction === "outbound" ? `→ ${edge.toLabel}` : `← ${edge.fromLabel}`;
          const font = "10px ui-monospace, monospace";
          if (!declutter || labelPlacer.tryPlace(ep.sx + 6, ep.sy + 3, tag, font, false)) {
            oCtx.font = font;
            oCtx.fillStyle = strokeColor;
            oCtx.fillText(tag, ep.sx + 6, ep.sy + 3);
          }
          oCtx.restore();
        }
      }
    }
  }

  // 7. Render all mints (outer-shell ancestors -> descendants -> active container -> hovered/selected)
  //    Uses screen-space occupancy culling when mint count is dense (> 400) so dense frames stay 60 FPS.
  const labelQueue = [];
  const cx = w * 0.5, cy = h * 0.5;
  const denseMode = state.mints.length > 400;
  const cellSize = denseMode ? 5 : 0;
  const occupiedCells = denseMode ? new Set() : null;
  let culledDots = 0;
  const maxLabelCandidates = 96;
  const canApproach = isSky && !state.bootLoading && !state.transitionBusy && !state.theatre &&
    !state.inquiry && document.getElementById('treadmillChk').checked;
  let leaf = null;
  let leafDistance = Infinity;

  for (const m of state.mints) {
    const bs = m.baseSpecs || [];
    const inCurrent = specsEqual(bs, state.baseSpecs);
    const isDescendant = bs.length > depth && isPrefixOf(state.baseSpecs, bs);
    const isOutsideAncestor = !inCurrent && !isDescendant;

    const match = passesActiveLens(m);
    const vec = getMintVecFor3D(m);
    const isRep = m.id === state.replayingId;
    const isSel = m.id === state.selectedMintId;
    const isHov = m.id === state.hoveredMintId;
    const isPinned = isRep || isSel || isHov;

    const p = project3D(vec);
    if (!p) continue;
    if (p.sx < -40 || p.sx > w + 40 || p.sy < -40 || p.sy > h + 40) continue;

    if (occupiedCells && !isPinned) {
      const gx = (p.sx / cellSize) | 0;
      const gy = (p.sy / cellSize) | 0;
      const key = (gx << 16) ^ gy;
      if (occupiedCells.has(key)) {
        culledDots++;
        continue;
      }
      occupiedCells.add(key);
    }

    const activeHere = inCurrent && match;
    if (canApproach && activeHere && (!state.lockedTargetId || state.lockedTargetId === m.id) &&
        (m.civicIdPath || m.structuredDocument || (!m.isVisit && (m.kind === 'model-leaf' || m.kind === 'tuned-leaf')))) {
      const distance = Math.hypot(p.sx - cx, p.sy - cy);
      // A small initial aiming tolerance grows with magnification for the
      // same star, so a slightly off-axis approach doesn't flicker or jump.
      const tolerance = state.leafApproach?.mint === m ? 24 + 12 * state.leafApproach.travel : 24;
      if (distance < tolerance && distance < leafDistance) {
        leaf = m;
        leafDistance = distance;
      }
    }
    const radius = isRep
      ? 7.5
      : isSel
        ? 6.2
        : isHov
          ? 5.8
          : activeHere
            ? (denseMode ? 3.8 : 4.8)
            : isDescendant
              ? 3.4
              : isOutsideAncestor
                ? (match ? 2.8 : 2.0)
                : match
                  ? 3.5
                  : 2.6;

    // In sky mode use shape/opacity for depth; reserve colour for selection and explicit lenses.
    if (isSky && isOutsideAncestor && !isPinned) {
      oCtx.beginPath();
      oCtx.arc(p.sx, p.sy, radius + 0.8, 0, Math.PI * 2);
      oCtx.strokeStyle = match ? '#dadbd98c' : '#dadbd93d';
      oCtx.lineWidth = 1.1;
      oCtx.stroke();
    } else {
      const col = isRep
        ? "#ffffff"
        : activeHere
          ? (state.lensModulus > 1n ? state.lensColor : (m.kind === "center" ? "#a78bfa" : "#10b981"))
          : isDescendant
            ? "rgba(167, 139, 250, 0.78)"
            : isOutsideAncestor
              ? "rgba(167, 139, 250, 0.65)"
              : match
                ? "rgba(56, 189, 248, 0.48)"
                : "rgba(142, 163, 195, 0.30)";

      oCtx.beginPath();
      oCtx.arc(p.sx, p.sy, radius, 0, Math.PI * 2);
      oCtx.fillStyle = isSky && state.lensModulus === 1n
        ? (isSel || isHov ? '#8adacf' : activeHere || isRep ? '#ecece7' : '#dadbd986') : col;
      oCtx.fill();
      if (!denseMode || isPinned) {
        oCtx.strokeStyle = isPinned ? "#ffffff" : "#070a10";
        oCtx.lineWidth = isPinned ? 2 : 1;
        oCtx.stroke();
      }
    }

    if (
      showLabels &&
      (activeHere || isPinned) &&
      (isPinned || labelQueue.length < maxLabelCandidates)
    ) {
      const distCenter = Math.hypot(p.sx - cx, p.sy - cy);
      // Compact label for dense constellations when zoomed inside a named container:
      // show full `label (p=...)` for selected/hovered/replaying, clean short token for neighbors
      const shortLbl = isPinned
        ? `${m.label} (p=${m.p})`
        : (depth > 0 && m.decodedUtf8 && m.decodedUtf8.length <= 8
          ? `"${m.decodedUtf8}" · p=${m.p}`
          : `${m.label} (p=${m.p})`);
      labelQueue.push({
        priority: isRep ? 1000 : isSel ? 900 : isHov ? 850 : Math.max(0, 500 - distCenter * 0.5),
        force: isPinned,
        highlight: isPinned,
        sx: p.sx + 7,
        sy: p.sy - 5,
        text: shortLbl,
      });
    }
  }

  // Draw decluttered labels (highest priority / closest to crosshair first; hovered & selected always win!)
  labelQueue.sort((a, b) => b.priority - a.priority);
  let hiddenLabelCount = 0;
  for (const item of labelQueue) {
    const font = item.highlight
      ? "600 11.5px ui-monospace, monospace"
      : "10.5px ui-monospace, monospace";
    if (!declutter || labelPlacer.tryPlace(item.sx, item.sy, item.text, font, item.force)) {
      oCtx.font = font;
      if (item.highlight) {
        const tw = oCtx.measureText(item.text).width;
        oCtx.fillStyle = "rgba(6, 10, 18, 0.78)";
        oCtx.fillRect(item.sx - 3, item.sy - 11, tw + 6, 15);
      }
      oCtx.fillStyle = item.highlight ? '#ffffff' : '#dadbd9';
      oCtx.fillText(item.text, item.sx, item.sy);
    } else {
      hiddenLabelCount++;
    }
  }

  // Subtle indicator when dense cluster labels or overlapping dots are culled (zoom in to reveal!)
  if (isSky && (hiddenLabelCount > 0 || culledDots > 0) && !state.minimalMode) {
    oCtx.font = "10px ui-monospace, monospace";
    oCtx.fillStyle = "rgba(142, 163, 195, 0.65)";
    const parts = [];
    if (culledDots > 0) parts.push(`${culledDots} overlapped`);
    if (hiddenLabelCount > 0) parts.push(`+${hiddenLabelCount} labels`);
    oCtx.fillText(`LOD: ${parts.join(" · ")} (zoom in)`, w - 265, 24);
  }

  if (showLabels && upperLabels.length) {
    oCtx.save();
    const font = '11px ui-monospace, monospace';
    oCtx.font = font;
    oCtx.fillStyle = '#eee7d8';
    for (const { labels, fade } of upperLabels) {
      let remaining = w < 600 ? 1 : 3;
      oCtx.globalAlpha = .36 + .28 * fade;
      for (const { x, y, text } of labels) {
        const width = oCtx.measureText(text).width;
        const sides = [x + 6, x - width - 6];
        if (x > w / 2) sides.reverse();
        if (y < 50 || y > h - 74) continue;
        const left = sides.find(l => l >= 4 && l + width <= w - 4 && labelPlacer.tryPlace(l, y + 3, text, font));
        if (left === undefined) continue;
        oCtx.fillText(text, left, y + 3);
        if (--remaining === 0) break;
      }
    }
    oCtx.restore();
  }

  // Draw the flight reticle last so an inquiry cannot obscure the approach cue.
  if (isSky && state.inquiry) drawConstellation(state.inquiry.layer, w, h);

  // 8. Chiral poles + crosshair
  if (!isHopf && !blackSky && !(isSky && state.minimalMode)) {
    const markers = [
      { v: { x: 0, y: 0, z: 1 }, lbl: "+i Chiral North" },
      { v: { x: 0, y: 0, z: -1 }, lbl: "−i Chiral South" },
      { v: { x: 1, y: 0, z: 0 }, lbl: "∞" },
    ];
    oCtx.font = "10px ui-monospace, monospace";
    oCtx.fillStyle = "rgba(167, 139, 250, 0.65)";
    for (const mk of markers) {
      const mv = isSky ? skyWorldToCamDir(L, mk.v) : hypBoost(mk.v, anchor);
      const p = project3D(mv);
      if (p) oCtx.fillText(mk.lbl, p.sx + 6, p.sy + 3);
    }
  }

  if (isSky) {
    // Signed flight, not |camPos|: pulling back approaches the parent, not a child.
    const rho = state.signedFlightRho;
    const ascending = rho < 0;
    // Prefer a nearer portal; on a tie the readable leaf wins.
    const portal = state.visiblePortals.find(v => v.isFocus);
    if (leaf && portal && Math.hypot(portal.sx - cx, portal.sy - cy) < leafDistance) leaf = null;
    state.leafApproach = advanceLeafApproach(state.leafApproach, leaf, flightStep, rho);
    const approach = state.leafApproach;
    const progress = ascending ? (depth ? -rho / PORTAL_EXIT_RHO : 0) : (approach?.travel ?? rho) / PORTAL_ENTER_RHO;
    const frac = Math.min(1, progress);
    const aligned = ascending || approach || (portal && isAlignedPortal(portal, w, h));
    const near = frac >= .78 && aligned && document.getElementById('treadmillChk').checked;
    const locked = Boolean(state.lockedTargetId);
    const isLoading = Boolean(state.bootLoading || state.transitionBusy);
    const cx0 = Math.round(w / 2) + 0.5;
    const cy0 = Math.round(h / 2) + 0.5;
    oCtx.strokeStyle = isLoading ? '#8adacf' : locked ? '#ffbb83' : near ? '#61e5b9' : '#dadbd978';
    oCtx.lineWidth = 1;
    oCtx.beginPath();
    oCtx.moveTo(cx0 - 9, cy0); oCtx.lineTo(cx0 + 9, cy0);
    oCtx.moveTo(cx0, cy0 - 9); oCtx.lineTo(cx0, cy0 + 9);
    oCtx.stroke();

    if (isLoading) {
      // Crosshair turns into a live dual-arc orbital spinner + subtle status caption while loading!
      const spin = performance.now() * 0.0055;
      oCtx.save();
      oCtx.beginPath();
      oCtx.arc(cx0, cy0, 15, spin, spin + Math.PI * 1.15);
      oCtx.strokeStyle = "rgba(56, 189, 248, 0.92)";
      oCtx.lineWidth = 1.8;
      oCtx.stroke();

      oCtx.beginPath();
      oCtx.arc(cx0, cy0, 20, -spin * 0.75, -spin * 0.75 + Math.PI * 0.72);
      oCtx.strokeStyle = '#ecece7b8';
      oCtx.lineWidth = 1.25;
      oCtx.stroke();

      if (state.loadingLabel) {
        oCtx.font = "11px ui-monospace, monospace";
        oCtx.fillStyle = "rgba(186, 230, 253, 0.86)";
        oCtx.textAlign = "center";
        oCtx.fillText(state.loadingLabel, cx0, cy0 + 36);
        oCtx.textAlign = "start";
      }
      oCtx.restore();
    } else if (locked) {
      oCtx.beginPath();
      oCtx.arc(cx0, cy0, 13, 0, Math.PI * 2);
      oCtx.strokeStyle = "rgba(245, 158, 11, 0.72)";
      oCtx.lineWidth = 1;
      oCtx.setLineDash([3, 3]);
      oCtx.stroke();
      oCtx.setLineDash([]);
    }
    if (!isLoading && !approach?.opened && frac > .02) {
      const start = -Math.PI / 2;
      oCtx.beginPath();
      oCtx.arc(cx0, cy0, 17, start, start + (ascending ? -1 : 1) * frac * Math.PI * 2, ascending);
      oCtx.strokeStyle = approach ? (near ? '#86efac' : '#10b981') : near ? '#61e5b9' : '#9eced3b0';
      oCtx.lineWidth = near ? 2.5 : 1.5;
      oCtx.stroke();
      if (approach && frac >= .4) {
        oCtx.save();
        oCtx.font = '11px ui-monospace, monospace';
        oCtx.textAlign = 'center';
        oCtx.fillStyle = '#ecece7';
        oCtx.shadowColor = '#000';
        oCtx.shadowBlur = 4;
        oCtx.fillText('Zoom to read', cx0, cy0 + 36);
        oCtx.restore();
      }
    }
  }
}
