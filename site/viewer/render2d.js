// 2D Mandelbrot Plane Renderer (f64 + BigInt perturbation tiles) & 2D Overlay + Minimap

import { qRot } from "./lorentz.js";
import { backend } from "./backend.js";
import {
  dom,
  getActiveChildPortals,
  getMintDrawCoord,
  getMintDrawRays,
  isLocalRebaseMode,
  isSameContainer,
  mCtx,
  mmCtx,
  oCtx,
  passesActiveLens,
  state,
} from "./state.js";

export function worldToScreen(re, im) {
  const w = dom.stage.clientWidth;
  const h = dom.stage.clientHeight;
  const halfH = (state.camHalfW * h) / w;
  const x = ((re - (state.camRe - state.camHalfW)) / (2 * state.camHalfW)) * w;
  const y = (((state.camIm + halfH) - im) / (2 * halfH)) * h;
  return [x, y];
}

export function screenToWorld(sx, sy) {
  const w = dom.stage.clientWidth;
  const h = dom.stage.clientHeight;
  const halfH = (state.camHalfW * h) / w;
  const re = (state.camRe - state.camHalfW) + (sx / w) * 2 * state.camHalfW;
  const im = (state.camIm + halfH) - (sy / h) * 2 * halfH;
  return [re, im];
}

function paletteRGB(smooth) {
  const t = Math.log(smooth + 1) * 0.42;
  const r = Math.floor(14 + 34 * (0.5 + 0.5 * Math.cos(t * 3.1 + 0.2)));
  const g = Math.floor(22 + 74 * (0.5 + 0.5 * Math.cos(t * 2.6 + 1.5)));
  const b = Math.floor(42 + 128 * (0.5 + 0.5 * Math.cos(t * 2.1 + 2.7)));
  return [r, g, b];
}

function effectiveMaxIter() {
  const userIter = Math.max(64, Number(document.getElementById("maxIterInput").value) || 256);
  return Math.min(2800, Math.max(userIter, Math.floor(200 + 85 * Math.max(0, -Math.log10(state.camHalfW)))));
}

function shouldUsePerturbation() {
  return (
    document.getElementById("forcePerturbChk").checked ||
    state.camHalfW < 1e-11 ||
    state.highPrecReStr !== null
  );
}

export function renderMain(coarse = false, onHudUpdate = () => {}) {
  if (state.blackSky || state.viewMode !== "2d") {
    mCtx.fillStyle = state.blackSky ? "#000000" : "#04060a";
    mCtx.fillRect(0, 0, dom.mandelCanvas.width, dom.mandelCanvas.height);
    state.lastEngine =
      state.viewMode === "sky"
        ? "Sky-Dome #camSphere H³"
        : state.viewMode === "ball"
          ? "Bulk Ball H³ / B³"
          : state.viewMode === "hopf"
            ? "Hopf S³ → S² Fiber"
            : "2D Black Sky";
    onHudUpdate();
    return;
  }

  if (!coarse && shouldUsePerturbation()) {
    renderPerturbationAsync(onHudUpdate);
    return;
  }

  const w = dom.mandelCanvas.width;
  const h = dom.mandelCanvas.height;
  if (w <= 0 || h <= 0) return;

  const step = coarse ? 3 : 1;
  const rw = Math.max(1, Math.ceil(w / step));
  const rh = Math.max(1, Math.ceil(h / step));
  const img = mCtx.createImageData(rw, rh);
  const data = img.data;
  const halfH = (state.camHalfW * h) / w;
  const minRe = state.camRe - state.camHalfW;
  const maxIm = state.camIm + halfH;
  const dRe = (2 * state.camHalfW) / rw;
  const dIm = (2 * halfH) / rh;
  const maxIter = effectiveMaxIter();

  for (let py = 0; py < rh; py++) {
    const ci = maxIm - (py + 0.5) * dIm;
    const ci2 = ci * ci;
    for (let px = 0; px < rw; px++) {
      const cr = minRe + (px + 0.5) * dRe;
      const idx = (py * rw + px) * 4;
      const q = (cr - 0.25) * (cr - 0.25) + ci2;
      if (q * (q + (cr - 0.25)) <= 0.25 * ci2 || (cr + 1) * (cr + 1) + ci2 <= 0.0625) {
        data[idx] = 5; data[idx + 1] = 8; data[idx + 2] = 14; data[idx + 3] = 255;
        continue;
      }
      let zr = 0, zi = 0, zr2 = 0, zi2 = 0, iter = 0;
      while (iter < maxIter && zr2 + zi2 <= 64) {
        zi = 2 * zr * zi + ci;
        zr = zr2 - zi2 + cr;
        zr2 = zr * zr;
        zi2 = zi * zi;
        iter++;
      }
      if (iter === maxIter) {
        data[idx] = 5; data[idx + 1] = 8; data[idx + 2] = 14; data[idx + 3] = 255;
      } else {
        const logZn = Math.log(zr2 + zi2) * 0.5;
        const nu = Math.log(Math.max(1e-12, logZn / Math.LN2)) / Math.LN2;
        const smooth = Math.max(0, iter + 1 - nu);
        const [r, g, b] = paletteRGB(smooth);
        data[idx] = r; data[idx + 1] = g; data[idx + 2] = b; data[idx + 3] = 255;
      }
    }
  }

  if (step === 1) {
    mCtx.putImageData(img, 0, 0);
  } else {
    const tmp = document.createElement("canvas");
    tmp.width = rw;
    tmp.height = rh;
    tmp.getContext("2d").putImageData(img, 0, 0);
    mCtx.imageSmoothingEnabled = false;
    mCtx.drawImage(tmp, 0, 0, w, h);
  }
  state.lastEngine = "f64";
  onHudUpdate();
}

async function renderPerturbationAsync(onHudUpdate) {
  const token = ++state.perturbAbort;
  const w = dom.mandelCanvas.width;
  const h = dom.mandelCanvas.height;
  if (w <= 0 || h <= 0) return;

  const tw = Math.min(360, Math.max(160, Math.floor(w / 2.5)));
  const th = Math.min(260, Math.max(120, Math.floor((tw * h) / w)));
  const maxIter = effectiveMaxIter();

  document.getElementById("engineBadge").textContent = "bigint perturb…";
  try {
    const data = await backend.perturbTile({
      centerRe: state.highPrecReStr ?? state.camRe,
      centerIm: state.highPrecImStr ?? state.camIm,
      halfW: state.camHalfW,
      width: tw,
      height: th,
      maxIter,
    });
    if (token !== state.perturbAbort) return;

    const bin = atob(data.smoothBase64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const smoothArr = new Float32Array(bytes.buffer);

    const img = mCtx.createImageData(data.width, data.height);
    const px = img.data;
    for (let i = 0; i < smoothArr.length; i++) {
      const v = smoothArr[i];
      const off = i * 4;
      if (v < 0) {
        px[off] = 5; px[off + 1] = 8; px[off + 2] = 14; px[off + 3] = 255;
      } else {
        const [r, g, b] = paletteRGB(v);
        px[off] = r; px[off + 1] = g; px[off + 2] = b; px[off + 3] = 255;
      }
    }
    const tmp = document.createElement("canvas");
    tmp.width = data.width;
    tmp.height = data.height;
    tmp.getContext("2d").putImageData(img, 0, 0);
    mCtx.imageSmoothingEnabled = true;
    mCtx.drawImage(tmp, 0, 0, w, h);

    state.lastEngine = `perturb ${data.fracBits}b (ref=${data.refLength}, reb=${data.totalRebases})`;
    document.getElementById("engineBadge").textContent = `perturb ${data.fracBits}-bit`;
    onHudUpdate();
  } catch {
    document.getElementById("engineBadge").textContent = "perturb err";
  }
}

export function scheduleFullRender(onHudUpdate) {
  clearTimeout(state.renderTimer);
  state.renderTimer = setTimeout(() => renderMain(false, onHudUpdate), 120);
}

// ---------------------------------------------------------------------------
// 2D Overlay + Shared Label Collision Helper
// ---------------------------------------------------------------------------

export function createLabelPlacer() {
  const placed = [];
  return {
    tryPlace(x, y, text, font, force = false) {
      oCtx.font = font;
      const w = oCtx.measureText(text).width + 6;
      const h = 13;
      const box = { x0: x - 2, y0: y - h + 2, x1: x + w, y1: y + 3 };
      if (!force) {
        for (let i = 0; i < placed.length; i++) {
          const b = placed[i];
          if (box.x0 < b.x1 && box.x1 > b.x0 && box.y0 < b.y1 && box.y1 > b.y0) {
            return false;
          }
        }
      }
      placed.push(box);
      return true;
    },
  };
}

export function drawWorldlineViewportEdges(items, w, h, color, labelPlacer) {
  if (!items || items.length < 2) return;
  const pad = 12;
  const xMin = pad, xMax = w - pad;
  const yMin = pad, yMax = h - pad;
  const inBounds = (p) => p && p.sx >= 0 && p.sx <= w && p.sy >= 0 && p.sy <= h;

  // Clip ray from in-view point (ax, ay) toward off-screen point (bx, by) against padded viewport box
  const clipExit = (ax, ay, bx, by) => {
    const dx = bx - ax;
    const dy = by - ay;
    if (Math.hypot(dx, dy) < 1e-6) return null;
    let tBest = Infinity;
    if (dx > 1e-9) { const t = (xMax - ax) / dx; if (t >= 0 && t < tBest) tBest = t; }
    else if (dx < -1e-9) { const t = (xMin - ax) / dx; if (t >= 0 && t < tBest) tBest = t; }
    if (dy > 1e-9) { const t = (yMax - ay) / dy; if (t >= 0 && t < tBest) tBest = t; }
    else if (dy < -1e-9) { const t = (yMin - ay) / dy; if (t >= 0 && t < tBest) tBest = t; }
    if (!Number.isFinite(tBest) || tBest < 0) return null;
    return {
      ex: Math.max(xMin, Math.min(xMax, ax + dx * tBest)),
      ey: Math.max(yMin, Math.min(yMax, ay + dy * tBest)),
      dx,
      dy,
    };
  };

  const shortDestLabel = (m) => {
    if (!m) return "";
    const base = m.decodedUtf8 && m.decodedUtf8.length > 0 && m.decodedUtf8.length <= 16
      ? `"${m.decodedUtf8}"`
      : (m.label || `p=${m.p}`);
    const clean = base.length > 22 ? base.slice(0, 20) + "…" : base;
    return `${clean} (p=${m.p})`;
  };

  // Only draw edges where at least one endpoint is currently inside the viewport
  const edgeMarkers = [];
  oCtx.save();
  oCtx.strokeStyle = color;
  oCtx.lineWidth = 1.5;
  oCtx.setLineDash([6, 4]);
  oCtx.beginPath();

  const maxSegments = 512;
  let drawn = 0;

  for (let i = 0; i < items.length - 1; i++) {
    const a = items[i];
    const b = items[i + 1];
    const aIn = inBounds(a.p);
    const bIn = inBounds(b.p);
    if (!aIn && !bIn) continue;

    if (aIn && bIn) {
      if (drawn < maxSegments) {
        oCtx.moveTo(a.p.sx, a.p.sy);
        oCtx.lineTo(b.p.sx, b.p.sy);
        drawn++;
      }
      continue;
    }

    // Exactly one endpoint is in view; draw the ray to the viewport edge & tag the off-screen neighbor!
    const inItem = aIn ? a : b;
    const outItem = aIn ? b : a;
    const arrow = aIn ? "→" : "←";
    let dirX, dirY;
    if (outItem.p) {
      dirX = outItem.p.sx - inItem.p.sx;
      dirY = outItem.p.sy - inItem.p.sy;
    } else if (outItem.dirCam) {
      // Point is behind the camera hemisphere in sky mode: project camera-space (x, -y) direction
      dirX = outItem.dirCam.x;
      dirY = -outItem.dirCam.y;
      if (Math.hypot(dirX, dirY) < 1e-6) { dirX = 0; dirY = -1; }
    } else {
      continue;
    }

    const exit = clipExit(inItem.p.sx, inItem.p.sy, inItem.p.sx + dirX * 1e4, inItem.p.sy + dirY * 1e4);
    if (!exit) continue;

    if (drawn < maxSegments) {
      oCtx.moveTo(inItem.p.sx, inItem.p.sy);
      oCtx.lineTo(exit.ex, exit.ey);
      drawn++;
    }
    if (edgeMarkers.length < 48) {
      edgeMarkers.push({
        ex: exit.ex,
        ey: exit.ey,
        dx: exit.dx,
        dy: exit.dy,
        text: `${arrow} ${shortDestLabel(outItem.mint)}`,
        pinned:
          inItem.mint.id === state.selectedMintId ||
          outItem.mint.id === state.selectedMintId ||
          inItem.mint.id === state.replayingId,
      });
    }
  }
  oCtx.stroke();
  oCtx.restore();

  // Render edge-of-viewport destination pills (selected/pinned first, collision-checked)
  if (edgeMarkers.length === 0) return;
  edgeMarkers.sort((u, v) => (v.pinned ? 1 : 0) - (u.pinned ? 1 : 0));

  const font = "600 10px ui-monospace, monospace";
  oCtx.save();
  oCtx.font = font;
  for (const mk of edgeMarkers) {
    const tw = oCtx.measureText(mk.text).width;
    // Anchor pill neatly inside the viewport edge along the ray exit point
    let lx = mk.ex + 6;
    if (mk.ex > w * 0.65) lx = mk.ex - tw - 8;
    else if (mk.ex > xMin + 4 && mk.ex < xMax - 4) lx = mk.ex - tw * 0.5;
    lx = Math.max(8, Math.min(w - tw - 8, lx));

    let ly = mk.ey + 4;
    if (mk.ey < 26) ly = 22;
    else if (mk.ey > h - 14) ly = h - 10;

    if (labelPlacer && !labelPlacer.tryPlace(lx, ly, mk.text, font, mk.pinned)) continue;

    // Small directional diamond at the exact viewport edge intersection
    oCtx.beginPath();
    oCtx.arc(mk.ex, mk.ey, 2.8, 0, Math.PI * 2);
    oCtx.fillStyle = color;
    oCtx.fill();

    // Subtle dark pill behind text so edge labels stay legible over stars/HUD
    oCtx.fillStyle = "rgba(6, 10, 18, 0.84)";
    oCtx.fillRect(lx - 4, ly - 10.5, tw + 8, 14);
    oCtx.strokeStyle = mk.pinned ? "#ffffff" : color;
    oCtx.lineWidth = mk.pinned ? 1.2 : 0.8;
    oCtx.strokeRect(lx - 4, ly - 10.5, tw + 8, 14);

    oCtx.fillStyle = mk.pinned ? "#ffffff" : "#fde68a";
    oCtx.fillText(mk.text, lx, ly);
  }
  oCtx.restore();
}

function strokePath2D(pts, color, width, dash = []) {
  if (!pts || pts.length < 2) return;
  oCtx.save();
  oCtx.beginPath();
  oCtx.setLineDash(dash);
  for (let i = 0; i < pts.length; i++) {
    const [x, y] = worldToScreen(pts[i].re, pts[i].im);
    if (i === 0) oCtx.moveTo(x, y);
    else oCtx.lineTo(x, y);
  }
  oCtx.strokeStyle = color;
  oCtx.lineWidth = width;
  oCtx.stroke();
  oCtx.restore();
}

export function draw2DOverlay() {
  const w = dom.stage.clientWidth;
  const h = dom.stage.clientHeight;
  oCtx.clearRect(0, 0, w, h);
  state.visiblePortals = [];
  const blackSky = state.blackSky;

  if (!blackSky) {
    const [ax0, ay0] = worldToScreen(0, 0);
    oCtx.strokeStyle = "rgba(142, 163, 195, 0.14)";
    oCtx.lineWidth = 1;
    oCtx.beginPath();
    oCtx.moveTo(0, ay0); oCtx.lineTo(w, ay0);
    oCtx.moveTo(ax0, 0); oCtx.lineTo(ax0, h);
    oCtx.stroke();

    const cx0 = Math.round(w / 2) + 0.5;
    const cy0 = Math.round(h / 2) + 0.5;
    oCtx.strokeStyle = state.lockedTargetId ? "rgba(245, 158, 11, 0.72)" : "rgba(56, 189, 248, 0.28)";
    oCtx.lineWidth = 1;
    oCtx.beginPath();
    oCtx.moveTo(cx0 - 9, cy0); oCtx.lineTo(cx0 + 9, cy0);
    oCtx.moveTo(cx0, cy0 - 9); oCtx.lineTo(cx0, cy0 + 9);
    oCtx.stroke();

    if (document.getElementById("chkWakes").checked) {
      for (const wk of state.wakes) {
        strokePath2D(wk.loPath, "rgba(167, 139, 250, 0.30)", 1.1, [4, 4]);
        strokePath2D(wk.hiPath, "rgba(167, 139, 250, 0.30)", 1.1, [4, 4]);
        const [cx, cy] = worldToScreen(wk.center.re, wk.center.im);
        oCtx.beginPath();
        oCtx.arc(cx, cy, 3, 0, Math.PI * 2);
        oCtx.fillStyle = "rgba(167, 139, 250, 0.72)";
        oCtx.fill();
      }
    }

    if (state.localHit && state.localHit.found) {
      const lh = state.localHit;
      strokePath2D(lh.loPath, "rgba(16, 185, 129, 0.85)", 1.6, [5, 3]);
      strokePath2D(lh.hiPath, "rgba(16, 185, 129, 0.85)", 1.6, [5, 3]);
      const [cx, cy] = worldToScreen(lh.center.re, lh.center.im);
      oCtx.beginPath();
      oCtx.arc(cx, cy, 8, 0, Math.PI * 2);
      oCtx.strokeStyle = "#10b981";
      oCtx.lineWidth = 2;
      oCtx.stroke();
      oCtx.font = "11px ui-monospace, monospace";
      oCtx.fillStyle = "#10b981";
      oCtx.fillText(lh.label, cx + 10, cy - 6);
    }

    if (document.getElementById("chkGroove").checked && state.groove) {
      const g = state.groove;
      const gLo = isLocalRebaseMode() ? (g.localLoPath || g.loPath) : g.loPath;
      const gHi = isLocalRebaseMode() ? (g.localHiPath || g.hiPath) : g.hiPath;
      const gSeed = isLocalRebaseMode() ? (g.localSeedPath || g.seedPath) : g.seedPath;
      if (gLo.length >= 2 && gHi.length >= 2) {
        oCtx.save();
        oCtx.beginPath();
        for (let i = 0; i < gLo.length; i++) {
          const [x, y] = worldToScreen(gLo[i].re, gLo[i].im);
          if (i === 0) oCtx.moveTo(x, y); else oCtx.lineTo(x, y);
        }
        for (let i = gHi.length - 1; i >= 0; i--) {
          const [x, y] = worldToScreen(gHi[i].re, gHi[i].im);
          oCtx.lineTo(x, y);
        }
        oCtx.closePath();
        oCtx.fillStyle = "rgba(56, 189, 248, 0.10)";
        oCtx.fill();
        oCtx.restore();
      }
      strokePath2D(gLo, "rgba(56, 189, 248, 0.90)", 1.7);
      strokePath2D(gHi, "rgba(56, 189, 248, 0.90)", 1.7);
      strokePath2D(gSeed, "rgba(245, 158, 11, 0.80)", 1.3, [5, 3]);
    }
  }

  const showRays = document.getElementById("chkRays").checked && !blackSky;
  const showLabels = document.getElementById("chkLabels").checked;
  const declutter = document.getElementById("chkDeclutterLabels")?.checked ?? true;
  const labelPlacer = createLabelPlacer();

  // Child container portals in 2D plane (clickable halos matching #camSphere!)
  const portals = getActiveChildPortals();
  for (const pt of portals) {
    if (blackSky && !pt.populated) continue;
    if (!pt.localCenter) continue;
    const [px, py] = worldToScreen(pt.localCenter.re, pt.localCenter.im);
    if (px < -40 || px > w + 40 || py < -40 || py > h + 40) continue;

    const rPx = pt.populated ? 10 : 6;
    state.visiblePortals.push({ portal: pt, sx: px, sy: py, rPx: Math.max(14, rPx + 5) });

    oCtx.save();
    oCtx.beginPath();
    oCtx.arc(px, py, rPx, 0, Math.PI * 2);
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
      oCtx.fillText(String(pt.mintCount), px, py);
      oCtx.textAlign = "start";
      oCtx.textBaseline = "alphabetic";
    }
    if (showLabels) {
      const font = pt.populated ? "600 11px ui-monospace, monospace" : "10px ui-monospace, monospace";
      const tag = pt.populated ? `${pt.fullLabel} [${pt.mintCount}]` : pt.fullLabel;
      if (!declutter || labelPlacer.tryPlace(px + rPx + 6, py + 3, tag, font, pt.populated)) {
        oCtx.font = font;
        oCtx.fillStyle = pt.populated ? "#d8c4ff" : "rgba(167, 139, 250, 0.65)";
        oCtx.fillText(tag, px + rPx + 6, py + 3);
      }
    }
    oCtx.restore();
  }

  if (document.getElementById("chkWorldline").checked) {
    const passing = state.mints
      .filter((m) => passesActiveLens(m) && (!isLocalRebaseMode() || isSameContainer(m)))
      .sort((a, b) => (BigInt(a.p) < BigInt(b.p) ? -1 : 1));
    if (passing.length >= 2) {
      const wlItems = passing.map((m) => {
        const pt = getMintDrawCoord(m);
        const [sx, sy] = worldToScreen(pt.re, pt.im);
        return { mint: m, p: { sx, sy } };
      });
      const wlCol = state.lensModulus > 1n ? state.lensColor : "rgba(245, 158, 11, 0.72)";
      drawWorldlineViewportEdges(wlItems, w, h, wlCol, labelPlacer);
    }
  }

  for (const m of state.mints) {
    const sel = m.id === state.selectedMintId || m.id === state.replayingId;
    const rays = getMintDrawRays(m);
    if (sel && showRays && rays.length) {
      for (const path of rays) {
        strokePath2D(path, m.kind === "center" ? "rgba(167, 139, 250, 0.95)" : "rgba(16, 185, 129, 0.92)", 1.7);
      }
    }
  }

  const labelQueue = [];
  const dense2d = state.mints.length > 400;
  const cell2d = dense2d ? 5 : 0;
  const occupied2d = dense2d ? new Set() : null;
  const maxLabels2d = 96;

  for (const m of state.mints) {
    const sameCont = isSameContainer(m);
    const matchLens = passesActiveLens(m);
    const pt = getMintDrawCoord(m);
    const [x, y] = worldToScreen(pt.re, pt.im);
    if (x < -40 || x > w + 40 || y < -40 || y > h + 40) continue;

    const isRep = m.id === state.replayingId;
    const isSel = m.id === state.selectedMintId;
    const isHov = m.id === state.hoveredMintId;
    const isPinned = isRep || isSel || isHov;

    if (occupied2d && !isPinned) {
      const gx = (x / cell2d) | 0;
      const gy = (y / cell2d) | 0;
      const key = (gx << 16) ^ gy;
      if (occupied2d.has(key)) continue;
      occupied2d.add(key);
    }

    const localActive = !isLocalRebaseMode() || sameCont;
    const dimmed = !matchLens || !localActive;

    const color = isRep
      ? "#ffffff"
      : dimmed
        ? "rgba(142, 163, 195, 0.36)"
        : state.lensModulus > 1n
          ? state.lensColor
          : m.kind === "center"
            ? "#a78bfa"
            : "#10b981";
    const r = isRep ? 7.5 : isSel ? 6.2 : isHov ? 5.6 : dimmed ? 3.2 : (dense2d ? 3.6 : 4.6);

    oCtx.beginPath();
    oCtx.arc(x, y, r, 0, Math.PI * 2);
    oCtx.fillStyle = color;
    oCtx.fill();
    if (!dense2d || isPinned) {
      oCtx.lineWidth = isPinned ? 2.2 : 1.0;
      oCtx.strokeStyle = isPinned ? "#ffffff" : "#05070c";
      oCtx.stroke();
    }

    if (showLabels && (!dimmed || isPinned) && (isPinned || labelQueue.length < maxLabels2d)) {
      labelQueue.push({
        priority: isRep ? 3 : isSel ? 2 : isHov ? 1.5 : 0,
        x: x + 8,
        y: y - 6,
        text: m.label,
        highlight: isPinned,
      });
    }
  }

  labelQueue.sort((a, b) => b.priority - a.priority);
  for (const item of labelQueue) {
    const font = item.highlight
      ? "600 11.5px ui-monospace, SFMono-Regular, Menlo, monospace"
      : "11px ui-monospace, SFMono-Regular, Menlo, monospace";
    if (!declutter || labelPlacer.tryPlace(item.x, item.y, item.text, font, item.highlight)) {
      oCtx.font = font;
      oCtx.fillStyle = item.highlight ? "#ffffff" : "#d8e6ff";
      oCtx.fillText(item.text, item.x, item.y);
    }
  }
}

// ---------------------------------------------------------------------------
// Bottom-Right Minimap: 2D M-Plane Map OR 3D Blender-style Orientation Cube
// ---------------------------------------------------------------------------

function buildMinimap2DCache() {
  const w = 132, h = 112;
  const off = document.createElement("canvas");
  off.width = w; off.height = h;
  const ctx = off.getContext("2d");
  const img = ctx.createImageData(w, h);
  const d = img.data;
  const minRe = -2.25, maxRe = 0.85, minIm = -1.32, maxIm = 1.32;
  for (let py = 0; py < h; py++) {
    const ci = maxIm - (py / (h - 1)) * (maxIm - minIm);
    for (let px = 0; px < w; px++) {
      const cr = minRe + (px / (w - 1)) * (maxRe - minRe);
      let zr = 0, zi = 0, it = 0;
      while (it < 36 && zr * zr + zi * zi <= 4) {
        const nr = zr * zr - zi * zi + cr;
        zi = 2 * zr * zi + ci;
        zr = nr;
        it++;
      }
      const i = (py * w + px) * 4;
      if (it === 36) {
        d[i] = 16; d[i + 1] = 28; d[i + 2] = 52; d[i + 3] = 255;
      } else {
        const v = Math.min(255, it * 7);
        d[i] = 6 + (v >> 3); d[i + 1] = 12 + (v >> 2); d[i + 2] = 24 + (v >> 1); d[i + 3] = 255;
      }
    }
  }
  ctx.putImageData(img, 0, 0);
  state.minimap2DCache = off;
}

const CUBE_FACES = [
  { id: "front", label: "M",   n: { x: -1, y: 0, z: 0 }, up: { x: 0, y: 0, z: 1 },  color: "#80b6ca",
    verts: [{ x: -1, y: -1, z: -1 }, { x: -1, y: 1, z: -1 }, { x: -1, y: 1, z: 1 }, { x: -1, y: -1, z: 1 }] },
  { id: "inf",   label: "∞",   n: { x: 1, y: 0, z: 0 },  up: { x: 0, y: 0, z: 1 },  color: "#b3a1cf",
    verts: [{ x: 1, y: -1, z: -1 }, { x: 1, y: -1, z: 1 }, { x: 1, y: 1, z: 1 }, { x: 1, y: 1, z: -1 }] },
  { id: "north", label: "+i",  n: { x: 0, y: 0, z: 1 },  up: { x: 1, y: 0, z: 0 },  color: "#8ab9a6",
    verts: [{ x: -1, y: -1, z: 1 }, { x: -1, y: 1, z: 1 }, { x: 1, y: 1, z: 1 }, { x: 1, y: -1, z: 1 }] },
  { id: "south", label: "−i",  n: { x: 0, y: 0, z: -1 }, up: { x: -1, y: 0, z: 0 }, color: "#d4999e",
    verts: [{ x: -1, y: -1, z: -1 }, { x: 1, y: -1, z: -1 }, { x: 1, y: 1, z: -1 }, { x: -1, y: 1, z: -1 }] },
  { id: "east",  label: "+Re", n: { x: 0, y: 1, z: 0 },  up: { x: 0, y: 0, z: 1 },  color: "#d3b782",
    verts: [{ x: -1, y: 1, z: -1 }, { x: 1, y: 1, z: -1 }, { x: 1, y: 1, z: 1 }, { x: -1, y: 1, z: 1 }] },
  { id: "west",  label: "−Re", n: { x: 0, y: -1, z: 0 }, up: { x: 0, y: 0, z: 1 },  color: "#8da8cc",
    verts: [{ x: -1, y: -1, z: -1 }, { x: -1, y: -1, z: 1 }, { x: 1, y: -1, z: 1 }, { x: 1, y: -1, z: -1 }] },
];

export function drawMinimap() {
  const w = dom.minimapCanvas.width, h = dom.minimapCanvas.height;
  mmCtx.clearRect(0, 0, w, h);
  state.cubeFaceHits = [];

  const mmTitle = document.getElementById("minimapTitle");
  const name = state.viewMode === '2d' ? 'M-Plane Map' : 'Orientation cube';
  if (dom.minimapCanvas.getAttribute('aria-label') !== name) dom.minimapCanvas.setAttribute('aria-label', name);
  if (state.viewMode === "2d") {
    if (mmTitle) mmTitle.textContent = "M-Plane Map";
    if (!state.minimap2DCache) buildMinimap2DCache();
    mmCtx.drawImage(state.minimap2DCache, 0, 0);
    const minRe = -2.25, maxRe = 0.85, minIm = -1.32, maxIm = 1.32;
    const toX = (re) => ((re - minRe) / (maxRe - minRe)) * w;
    const toY = (im) => ((maxIm - im) / (maxIm - minIm)) * h;
    const halfH = (state.camHalfW * dom.stage.clientHeight) / Math.max(1, dom.stage.clientWidth);
    const x0 = toX(state.camRe - state.camHalfW);
    const x1 = toX(state.camRe + state.camHalfW);
    const y0 = toY(state.camIm + halfH);
    const y1 = toY(state.camIm - halfH);
    const rw = Math.max(5, x1 - x0);
    const rh = Math.max(5, y1 - y0);
    const cx = toX(state.camRe);
    const cy = toY(state.camIm);
    mmCtx.strokeStyle = "#38bdf8";
    mmCtx.lineWidth = 1.5;
    mmCtx.strokeRect(cx - rw / 2, cy - rh / 2, rw, rh);
    mmCtx.fillStyle = "#f59e0b";
    mmCtx.beginPath();
    mmCtx.arc(cx, cy, 2.3, 0, Math.PI * 2);
    mmCtx.fill();
    return;
  }

  if (mmTitle) mmTitle.textContent = "";
  const cx = w * 0.5, cy = h * 0.5, scale = 30;
  const faces = CUBE_FACES.map((f) => {
    const rn = qRot(state.camQuat, f.n);
    const pts = f.verts.map((v) => {
      const rv = qRot(state.camQuat, v);
      const p = 3.4 / (4.4 - rv.z);
      return { x: cx + rv.x * scale * p, y: cy - rv.y * scale * p, z: rv.z };
    });
    const avgZ = pts.reduce((acc, p) => acc + p.z, 0) / 4;
    return { f, rn, pts, avgZ };
  }).sort((a, b) => a.avgZ - b.avgZ);

  const hovering = state.cubeHovered;
  for (const item of faces) {
    // Perspective camera at z=4.4; only faces towards the eye are snap targets.
    const front = item.rn.z * 4.4 > 1;
    mmCtx.beginPath();
    item.pts.forEach((p, idx) => (idx === 0 ? mmCtx.moveTo(p.x, p.y) : mmCtx.lineTo(p.x, p.y)));
    mmCtx.closePath();
    if (front && hovering) {
      mmCtx.fillStyle = item.f.color + '45';
      mmCtx.fill();
    }
    mmCtx.strokeStyle = front ? (hovering ? item.f.color + 'be' : '#f4efdf8c') : '#f4efdf22';
    mmCtx.lineWidth = 1;
    mmCtx.stroke();
    if (!front) continue;

    const midX = item.pts.reduce((s, p) => s + p.x, 0) / 4;
    const midY = item.pts.reduce((s, p) => s + p.y, 0) / 4;
    mmCtx.font = "600 11px ui-monospace, monospace";
    mmCtx.fillStyle = "#eef6ff";
    mmCtx.textAlign = "center";
    mmCtx.textBaseline = "middle";
    mmCtx.fillText(item.f.label, midX, midY);
    state.cubeFaceHits.push({ face: item.f, pts: item.pts });
  }
  mmCtx.textAlign = "start";
  mmCtx.textBaseline = "alphabetic";
}

export function pointInPoly(px, py, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i].x, yi = pts[i].y, xj = pts[j].x, yj = pts[j].y;
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-9) + xi) {
      inside = !inside;
    }
  }
  return inside;
}
