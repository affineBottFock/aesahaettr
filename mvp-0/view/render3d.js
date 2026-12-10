// 3D Renderers: Inside-Out #camSphere (SO⁺(3,1) Lorentz Sky), Bulk Ball H³, Hopf S³
// Includes Phase 8A label decluttering / LOD, clear ancestor vs active styling, and backdrop stats.

import {
  hopfLiftR3,
  hypBoost,
  qRot,
  skyWorldToCamDir,
  vNorm,
} from "./lorentz.js";
import { createLabelPlacer } from "./render2d.js";
import {
  DESCENT_RADIUS,
  complexToLocalBall,
  complexToS2,
  dom,
  getActiveChildPortals,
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

export function draw3DOverlay() {
  const w = dom.stage.clientWidth;
  const h = dom.stage.clientHeight;
  oCtx.clearRect(0, 0, w, h);
  state.visiblePortals = [];

  const isSky = state.viewMode === "sky";
  const isHopf = state.viewMode === "hopf";
  const anchor = isHopf ? { x: 0, y: 0, z: 0 } : state.camPos;
  const blackSky = state.blackSky;
  const L = state.skyLorentz;

  // 1. Graticule on boundary S² (hidden in Black Sky mode)
  if (!blackSky) {
    const gratColor = isSky ? "rgba(56, 189, 248, 0.14)" : "rgba(56, 189, 248, 0.12)";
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
      strokePolyline3D(ring, lat === 0 ? "rgba(56, 189, 248, 0.24)" : gratColor, lat === 0 ? 1.15 : 0.85);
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
    for (const st of state.skyStars) {
      const vec = isHopf
        ? hopfLiftR3({ x: st.sx, y: st.sy, z: st.sz }, 0)
        : isSky
          ? skyWorldToCamDir(L, { x: st.sx, y: st.sy, z: st.sz })
          : hypBoost({ x: st.bx, y: st.by, z: st.bz }, anchor);
      const p = project3D(vec);
      if (!p) continue;
      if (!isSky && p.depth < -0.55) continue;
      const alpha = isSky ? 0.44 : Math.max(0.08, Math.min(0.75, (p.depth + 0.7) * 0.55));
      oCtx.fillStyle = st.inside
        ? `rgba(28, 44, 76, ${alpha})`
        : `rgba(56, 189, 248, ${alpha * 0.58})`;
      oCtx.fillRect(p.sx - 1.15, p.sy - 1.15, 2.3, 2.3);
    }
  }

  // 3. Groove wedge rays
  if (!blackSky && document.getElementById("chkGroove").checked && state.groove && !isHopf) {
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
    for (const pt of portals) {
      if (blackSky && !pt.populated) continue;
      const vec = isSky
        ? skyWorldToCamDir(L, complexToS2(pt.localCenter.re, pt.localCenter.im))
        : hypBoost(complexToLocalBall(pt.localCenter.re, pt.localCenter.im, 0.72), anchor);
      const p = project3D(vec);
      if (!p) continue;
      if (!isSky && p.depth < -0.35) continue;

      const baseRadius = pt.populated ? 10 : 6.5;
      const rPx = isSky
        ? Math.max(6, Math.min(26, baseRadius * (1 + Math.min(1.8, state.flightRho * 0.25))))
        : Math.max(5, Math.min(26, baseRadius / Math.max(0.32, p.dist)));
      state.visiblePortals.push({ portal: pt, sx: p.sx, sy: p.sy, rPx: Math.max(14, rPx + 6) });

      oCtx.save();
      oCtx.beginPath();
      oCtx.arc(p.sx, p.sy, rPx, 0, Math.PI * 2);
      oCtx.strokeStyle = pt.populated ? "rgba(167, 139, 250, 0.92)" : "rgba(167, 139, 250, 0.42)";
      oCtx.lineWidth = pt.populated ? 2.0 : 1.2;
      if (!pt.populated) oCtx.setLineDash([4, 3]);
      oCtx.stroke();

      if (pt.populated) {
        oCtx.fillStyle = "rgba(167, 139, 250, 0.16)";
        oCtx.fill();
        oCtx.font = "600 10px ui-monospace, monospace";
        oCtx.fillStyle = "#e6ddff";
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
          oCtx.fillStyle = pt.populated ? "#d8c4ff" : "rgba(167, 139, 250, 0.65)";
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

  // 6. Worldline connecting passing mints in active container (or all passing in Hopf/Ball)
  const depth = state.baseSpecs.length;
  if (document.getElementById("chkWorldline").checked) {
    const passing = state.mints
      .filter((m) => passesActiveLens(m) && (!isSky || specsEqual(m.baseSpecs || [], state.baseSpecs)))
      .sort((a, b) => (BigInt(a.p) < BigInt(b.p) ? -1 : 1));
    if (passing.length >= 2) {
      // Stride-sample ultra-dense worldlines to keep 60 FPS on multi-thousand-mint frames
      const maxWlPts = 512;
      const wlStep = passing.length > maxWlPts ? Math.ceil(passing.length / maxWlPts) : 1;
      const wlPts = [];
      for (let i = 0; i < passing.length; i += wlStep) {
        wlPts.push(getMintVecFor3D(passing[i]));
      }
      if (wlStep > 1) wlPts.push(getMintVecFor3D(passing[passing.length - 1]));
      strokePolyline3D(wlPts, state.lensColor, 1.6, [6, 4]);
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

    // Distinct visual language:
    //   - Active container mints: crisp emerald/amber solid dot with dark rim
    //   - Child-portal descendants: violet dot
    //   - Outer-shell ancestors (r > r_camSphere): soft hollow violet ring (never confused with active!)
    if (isSky && isOutsideAncestor && !isPinned) {
      oCtx.beginPath();
      oCtx.arc(p.sx, p.sy, radius + 0.8, 0, Math.PI * 2);
      oCtx.strokeStyle = match ? "rgba(167, 139, 250, 0.55)" : "rgba(142, 163, 195, 0.24)";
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
      oCtx.fillStyle = col;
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
      (isSky || p.depth > -0.25) &&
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
      oCtx.fillStyle = item.highlight ? "#ffffff" : "#d8e6ff";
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

  // 8. Chiral poles + crosshair
  if (!isHopf && !blackSky) {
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
    const rFlight = vNorm(state.camPos);
    const frac = Math.min(1, rFlight / DESCENT_RADIUS);
    const locked = Boolean(state.lockedTargetId);
    const cx0 = Math.round(w / 2) + 0.5;
    const cy0 = Math.round(h / 2) + 0.5;
    oCtx.strokeStyle = locked
      ? "rgba(245, 158, 11, 0.78)"
      : frac > 0.78
        ? "rgba(16, 185, 129, 0.55)"
        : "rgba(56, 189, 248, 0.28)";
    oCtx.lineWidth = 1;
    oCtx.beginPath();
    oCtx.moveTo(cx0 - 9, cy0); oCtx.lineTo(cx0 + 9, cy0);
    oCtx.moveTo(cx0, cy0 - 9); oCtx.lineTo(cx0, cy0 + 9);
    oCtx.stroke();
    if (locked) {
      oCtx.beginPath();
      oCtx.arc(cx0, cy0, 13, 0, Math.PI * 2);
      oCtx.strokeStyle = "rgba(245, 158, 11, 0.72)";
      oCtx.lineWidth = 1;
      oCtx.setLineDash([3, 3]);
      oCtx.stroke();
      oCtx.setLineDash([]);
    } else if (rFlight > 0.04) {
      oCtx.beginPath();
      oCtx.arc(cx0, cy0, 15, -Math.PI / 2, -Math.PI / 2 + frac * Math.PI * 2);
      oCtx.strokeStyle = frac > 0.78 ? "rgba(16, 185, 129, 0.58)" : "rgba(56, 189, 248, 0.45)";
      oCtx.lineWidth = 1;
      oCtx.stroke();
    }
  }
}
