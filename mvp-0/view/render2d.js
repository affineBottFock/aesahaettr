// 2D Mandelbrot Plane Renderer (f64 + BigInt perturbation tiles) & 2D Overlay + Minimap

import { qRot } from "./lorentz.js";
import {
  dom,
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
    const res = await fetch("/api/perturb-tile", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        centerRe: state.highPrecReStr ?? state.camRe,
        centerIm: state.highPrecImStr ?? state.camIm,
        halfW: state.camHalfW,
        width: tw,
        height: th,
        maxIter,
      }),
    });
    const data = await res.json();
    if (token !== state.perturbAbort || !res.ok) return;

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

  if (document.getElementById("chkWorldline").checked) {
    const passing = state.mints
      .filter((m) => passesActiveLens(m) && (!isLocalRebaseMode() || isSameContainer(m)))
      .sort((a, b) => (BigInt(a.p) < BigInt(b.p) ? -1 : 1));
    if (passing.length >= 2 && (state.lensModulus > 1n || passing.length <= 64)) {
      oCtx.save();
      oCtx.beginPath();
      for (let i = 0; i < passing.length; i++) {
        const pt = getMintDrawCoord(passing[i]);
        const [x, y] = worldToScreen(pt.re, pt.im);
        if (i === 0) oCtx.moveTo(x, y); else oCtx.lineTo(x, y);
      }
      oCtx.strokeStyle = state.lensModulus > 1n ? state.lensColor : "rgba(245, 158, 11, 0.50)";
      oCtx.lineWidth = 1.6;
      oCtx.setLineDash([6, 4]);
      oCtx.stroke();
      oCtx.restore();
    }
  }

  const showRays = document.getElementById("chkRays").checked && !blackSky;
  const showLabels = document.getElementById("chkLabels").checked;
  const declutter = document.getElementById("chkDeclutterLabels")?.checked ?? true;
  const labelPlacer = createLabelPlacer();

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
  { id: "front", label: "M",   n: { x: -1, y: 0, z: 0 }, up: { x: 0, y: 0, z: 1 },  color: "#0e4a6f", stroke: "#38bdf8",
    verts: [{ x: -1, y: -1, z: -1 }, { x: -1, y: 1, z: -1 }, { x: -1, y: 1, z: 1 }, { x: -1, y: -1, z: 1 }] },
  { id: "inf",   label: "∞",   n: { x: 1, y: 0, z: 0 },  up: { x: 0, y: 0, z: 1 },  color: "#1e1b38", stroke: "#a78bfa",
    verts: [{ x: 1, y: -1, z: -1 }, { x: 1, y: -1, z: 1 }, { x: 1, y: 1, z: 1 }, { x: 1, y: 1, z: -1 }] },
  { id: "north", label: "+i",  n: { x: 0, y: 0, z: 1 },  up: { x: 1, y: 0, z: 0 },  color: "#133a2d", stroke: "#10b981",
    verts: [{ x: -1, y: -1, z: 1 }, { x: -1, y: 1, z: 1 }, { x: 1, y: 1, z: 1 }, { x: 1, y: -1, z: 1 }] },
  { id: "south", label: "−i",  n: { x: 0, y: 0, z: -1 }, up: { x: -1, y: 0, z: 0 }, color: "#2d1a26", stroke: "#fb7185",
    verts: [{ x: -1, y: -1, z: -1 }, { x: 1, y: -1, z: -1 }, { x: 1, y: 1, z: -1 }, { x: -1, y: 1, z: -1 }] },
  { id: "east",  label: "+Re", n: { x: 0, y: 1, z: 0 },  up: { x: 0, y: 0, z: 1 },  color: "#2b2110", stroke: "#f59e0b",
    verts: [{ x: -1, y: 1, z: -1 }, { x: 1, y: 1, z: -1 }, { x: 1, y: 1, z: 1 }, { x: -1, y: 1, z: 1 }] },
  { id: "west",  label: "−Re", n: { x: 0, y: -1, z: 0 }, up: { x: 0, y: 0, z: 1 },  color: "#152338", stroke: "#60a5fa",
    verts: [{ x: -1, y: -1, z: -1 }, { x: -1, y: -1, z: 1 }, { x: 1, y: -1, z: 1 }, { x: 1, y: -1, z: -1 }] },
];

export function drawMinimap() {
  const w = dom.minimapCanvas.width, h = dom.minimapCanvas.height;
  mmCtx.clearRect(0, 0, w, h);
  state.cubeFaceHits = [];

  if (state.viewMode === "2d") {
    document.getElementById("minimapTitle").textContent = "M-Plane Map";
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

  document.getElementById("minimapTitle").textContent = "Orientation Cube";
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

  for (const item of faces) {
    if (item.rn.z < -0.08) continue;
    mmCtx.beginPath();
    item.pts.forEach((p, idx) => (idx === 0 ? mmCtx.moveTo(p.x, p.y) : mmCtx.lineTo(p.x, p.y)));
    mmCtx.closePath();
    mmCtx.fillStyle = item.f.color;
    mmCtx.fill();
    mmCtx.strokeStyle = item.f.stroke;
    mmCtx.lineWidth = 1.3;
    mmCtx.stroke();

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
