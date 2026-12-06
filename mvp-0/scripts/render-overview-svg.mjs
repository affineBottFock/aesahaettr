#!/usr/bin/env node
/**
 * Generate a crisp static SVG overview (`scripts/phi-overview.svg`) from `phi-viz-data.js`
 * so the 4-way visual comparison can be viewed inline in Obsidian/chat as well as in
 * the full interactive browser workbench (`scripts/phi-viz.html`).
 */

import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const SCRIPTS_DIR = new URL(".", import.meta.url).pathname;
const raw = await readFile(join(SCRIPTS_DIR, "phi-viz-data.js"), "utf8");
const jsonStr = raw.replace(/^[\s\S]*?window\.AESA_PHI_VIZ\s*=\s*/, "").replace(/;\s*$/, "");
const DATA = JSON.parse(jsonStr);

const ORDER = ["ln-v1", "weyl-phi", "bitrev-dyadic", "farey"];

function lerpColor(t) {
  const r = t < 0.5 ? 56 + (167 - 56) * (t * 2) : 167 + (245 - 167) * ((t - 0.5) * 2);
  const g = t < 0.5 ? 189 + (139 - 189) * (t * 2) : 139 + (158 - 139) * ((t - 0.5) * 2);
  const b = t < 0.5 ? 248 + (250 - 248) * (t * 2) : 250 + (11 - 250) * ((t - 0.5) * 2);
  return `rgb(${Math.round(r)},${Math.round(g)},${Math.round(b)})`;
}

function xy(cx, cy, r, theta) {
  const a = -2 * Math.PI * theta;
  return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
}

const W = 1220;
const H = 820;
const parts = [];

parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`);
parts.push(`<style>
  text { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
  .title { font-family: ui-sans-serif, system-ui, sans-serif; font-weight: 700; fill: #e6edf7; }
  .sub { font-family: ui-sans-serif, system-ui, sans-serif; fill: #8ea0bc; font-size: 12px; }
  .lbl { fill: #e6edf7; font-size: 12px; font-weight: 600; }
  .muted { fill: #8ea0bc; font-size: 10.5px; }
  .good { fill: #34d399; font-weight: 700; }
  .bad { fill: #f87171; font-weight: 700; }
</style>`);

// Background
parts.push(`<rect width="${W}" height="${H}" fill="#0b0e14"/>`);
parts.push(`<text x="24" y="34" class="title" font-size="18">Æsahættr — Multi-Φ Visual Benchmark (Deep Window n = 1000..1499, δ = 0, L = 4)</text>`);
parts.push(`<text x="24" y="54" class="sub">Top: Unit-circle external rays (cyan/rim = early n=1000 → gold/center = late n=1499; dashed chords = period-2/3 M-set wakes) · Middle: 16-bin histograms · Bottom: Inversion scaling L=4..12</text>`);

// Row 1: 4 unit circles (n = 1000..1499)
const startN = 1000;
const count = 500;
const cardW = 285;
const gap = 12;

ORDER.forEach((id, idx) => {
  const cand = DATA.candidates[id];
  const x0 = 24 + idx * (cardW + gap);
  const y0 = 72;
  const ch = 290;
  parts.push(`<rect x="${x0}" y="${y0}" width="${cardW}" height="${ch}" rx="8" fill="#121722" stroke="#253047"/>`);
  parts.push(`<circle cx="${x0 + 16}" cy="${y0 + 19}" r="4.5" fill="${cand.color}"/>`);
  parts.push(`<text x="${x0 + 27}" y="${y0 + 23}" class="lbl">${cand.shortLabel}</text>`);

  const cx = x0 + cardW / 2;
  const cy = y0 + 148;
  const R = 94;

  // 16 sector dividers
  for (let k = 0; k < 16; k++) {
    const [x1, y1] = xy(cx, cy, R * 0.35, k / 16);
    const [x2, y2] = xy(cx, cy, R * 1.04, k / 16);
    parts.push(`<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="#1d273b" stroke-width="1"/>`);
  }
  parts.push(`<circle cx="${cx}" cy="${cy}" r="${R}" fill="none" stroke="#334361" stroke-width="1.4"/>`);

  // Major M-set wakes
  const wakes = [
    [1 / 3, 2 / 3, "#a78bfa88"],
    [1 / 7, 2 / 7, "#f472b677"],
    [3 / 7, 4 / 7, "#f472b677"],
    [5 / 7, 6 / 7, "#f472b677"],
  ];
  for (const [a, b, col] of wakes) {
    const [ax, ay] = xy(cx, cy, R, a);
    const [bx, by] = xy(cx, cy, R, b);
    parts.push(`<path d="M ${ax.toFixed(1)} ${ay.toFixed(1)} Q ${cx} ${cy} ${bx.toFixed(1)} ${by.toFixed(1)}" fill="none" stroke="${col}" stroke-width="1.2"/>`);
  }

  // Axis labels
  for (const [th, txt] of [[0, "0"], [0.25, "1/4"], [0.5, "1/2"], [0.75, "3/4"]]) {
    const [lx, ly] = xy(cx, cy, R + 14, th);
    parts.push(`<text x="${lx.toFixed(1)}" y="${(ly + 3).toFixed(1)}" text-anchor="middle" class="muted">${txt}</text>`);
  }

  // Dots
  const u = DATA.benchmarks.uniformity.deepL4[id];
  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    const theta = cand.angles[startN - 1 + i];
    // Older ticks at exterior rim -> newer ticks descend inward (matches Böttcher external rays)
    const rr = R * (0.98 - 0.58 * t);
    const [px, py] = xy(cx, cy, rr, theta);
    parts.push(`<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="1.8" fill="${lerpColor(t)}" opacity="0.88"/>`);
  }

  const chiCls = u.chi2 < 25 ? "good" : "bad";
  parts.push(`<text x="${x0 + 12}" y="${y0 + ch - 12}" class="muted">χ²=<tspan class="${chiCls}">${u.chi2}</tspan> · empty=${u.emptyBins} · H=${u.entropy}/4</text>`);

  // Row 2: 16-bin histogram directly underneath
  const hy0 = y0 + ch + 12;
  const hh = 155;
  parts.push(`<rect x="${x0}" y="${hy0}" width="${cardW}" height="${hh}" rx="8" fill="#121722" stroke="#253047"/>`);
  parts.push(`<text x="${x0 + 12}" y="${hy0 + 20}" class="muted">16-bin histogram (mean = 31.3)</text>`);
  const padL = 28, padR = 12, padT = 30, padB = 26;
  const pw = cardW - padL - padR;
  const ph = hh - padT - padB;
  const yMax = Math.max(u.max, 62);
  const meanY = hy0 + padT + ph * (1 - 31.25 / yMax);
  parts.push(`<line x1="${x0 + padL}" y1="${meanY.toFixed(1)}" x2="${x0 + cardW - padR}" y2="${meanY.toFixed(1)}" stroke="#94a3b877" stroke-dasharray="4 3"/>`);
  const bw = pw / 16;
  u.bins.forEach((v, k) => {
    const bh = (v / yMax) * ph;
    const bx = x0 + padL + k * bw + 1;
    const by = hy0 + padT + ph - bh;
    const fill = v === 0 ? "#ef444455" : cand.color;
    parts.push(`<rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${(bw - 2).toFixed(1)}" height="${Math.max(2, bh).toFixed(1)}" fill="${fill}" rx="1"/>`);
  });
  parts.push(`<text x="${x0 + padL - 4}" y="${hy0 + padT + 6}" text-anchor="end" class="muted">${yMax}</text>`);
  parts.push(`<text x="${x0 + padL - 4}" y="${hy0 + padT + ph}" text-anchor="end" class="muted">0</text>`);
  parts.push(`<text x="${x0 + 12}" y="${hy0 + hh - 8}" class="muted">min=${u.min}  max=${u.max}  fwd=${DATA.benchmarks.throughput[id].usPerEval}µs/eval</text>`);
});

// Row 3: Left = Inversion Scaling Chart (L=4..12), Right = 256-Byte-Tip Summary
const r3y = 544;
const r3h = 254;
const leftW = 620;
const rightX = 24 + leftW + 14;
const rightW = W - rightX - 24;

parts.push(`<rect x="24" y="${r3y}" width="${leftW}" height="${r3h}" rx="8" fill="#121722" stroke="#253047"/>`);
parts.push(`<text x="38" y="${r3y + 24}" class="lbl">Inversion Scaling Curve (start n = 1000, L = 4..12, log10 Y-axis)</text>`);

const padL = 62, padR = 24, padT = 40, padB = 38;
const pw = leftW - padL - padR;
const ph = r3h - padT - padB;
const rows = DATA.benchmarks.scalingCurve;

for (let e = 0; e <= 4; e++) {
  const y = r3y + padT + ph * (1 - e / 4.0);
  parts.push(`<line x1="${24 + padL}" y1="${y.toFixed(1)}" x2="${24 + leftW - padR}" y2="${y.toFixed(1)}" stroke="#1e293b"/>`);
  parts.push(`<text x="${24 + padL - 6}" y="${(y + 4).toFixed(1)}" text-anchor="end" class="muted">${10 ** e}</text>`);
}
rows.forEach((r, i) => {
  const x = 24 + padL + (i / (rows.length - 1)) * pw;
  parts.push(`<text x="${x.toFixed(1)}" y="${r3y + r3h - 14}" text-anchor="middle" class="muted">L=${r.L} (${r.numBins})</text>`);
});

const series = [
  ["weyl-linear", "weyl-phi linear scan — O(2^L)", "#3b82f6"],
  ["bitrev-linear", "bitrev-dyadic linear scan — O(2^L)", "#a78bfa"],
  ["bitrev-ap", "bitrev-dyadic AP-jump — O(ln p) MR tests!", "#10b981"],
];
series.forEach(([key, lbl, col], si) => {
  const pts = rows.map((r, i) => {
    const val = r.results[key].avgSteps;
    const x = 24 + padL + (i / (rows.length - 1)) * pw;
    const y = r3y + padT + ph * (1 - Math.log10(Math.max(1, val)) / 4.0);
    return [x, y, val];
  });
  const d = pts.map(([x, y], i) => `${i === 0 ? "M" : "L"} ${x.toFixed(1)} ${y.toFixed(1)}`).join(" ");
  parts.push(`<path d="${d}" fill="none" stroke="${col}" stroke-width="2.5"/>`);
  for (const [x, y, val] of pts) {
    parts.push(`<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="4" fill="${col}"/>`);
    parts.push(`<text x="${x.toFixed(1)}" y="${(y - 8).toFixed(1)}" text-anchor="middle" fill="${col}" font-size="10">${val}</text>`);
  }
  const ly = r3y + padT + 14 + si * 17;
  parts.push(`<rect x="${24 + padL + 10}" y="${ly - 5}" width="12" height="4" fill="${col}"/>`);
  parts.push(`<text x="${24 + padL + 28}" y="${ly}" class="muted">${lbl}</text>`);
});

// Right panel: 256-Byte-Tip Heatmap (start n = 1000, L = 6)
parts.push(`<rect x="${rightX}" y="${r3y}" width="${rightW}" height="${r3h}" rx="8" fill="#121722" stroke="#253047"/>`);
parts.push(`<text x="${rightX + 14}" y="${r3y + 24}" class="lbl">256-Byte-Tip First-Hit Latency (start n = 1000, L = 6 / 64 cells)</text>`);
const hmKeys = ["ln-v1", "weyl-phi", "bitrev-dyadic", "bitrev-ap", "farey"];
const hmPadL = 104, hmPadR = 16, hmPadT = 44, hmPadB = 30;
const hmW = rightW - hmPadL - hmPadR;
const hmRowH = (r3h - hmPadT - hmPadB) / hmKeys.length;
const hmCellW = hmW / 256;

hmKeys.forEach((k, rIdx) => {
  const rec = DATA.benchmarks.byteInversion.deepL6[k];
  const ry = r3y + hmPadT + rIdx * hmRowH;
  parts.push(`<text x="${rightX + hmPadL - 8}" y="${(ry + hmRowH / 2 + 2).toFixed(1)}" text-anchor="end" class="muted">${k}</text>`);
  for (let b = 0; b < 256; b++) {
    const v = rec.tipTicks[b];
    let fill = "#7f1d1d";
    if (v >= 0) {
      const t = Math.min(1, Math.log10(Math.max(1, v)) / 3.3);
      const hue = Math.round(155 * (1 - t));
      fill = `hsl(${hue}, 78%, 46%)`;
    }
    parts.push(`<rect x="${(rightX + hmPadL + b * hmCellW).toFixed(1)}" y="${(ry + 3).toFixed(1)}" width="${Math.max(1.6, hmCellW + 0.3).toFixed(1)}" height="${(hmRowH - 14).toFixed(1)}" fill="${fill}"/>`);
  }
  parts.push(`<text x="${rightX + hmPadL}" y="${(ry + hmRowH - 1).toFixed(1)}" class="muted">hits ${rec.hits}/256 · avg ${rec.avgSteps} · max ${rec.maxSteps} · ${rec.elapsedMs}ms</text>`);
});
parts.push(`<text x="${rightX + 14}" y="${r3y + r3h - 10}" class="muted">Green = 1 step · Yellow ≈ 40 · Orange ≈ 300 · Red ≥ 2000 · Dark red = MISS (cap 4000)</text>`);

parts.push(`</svg>`);

const outPath = join(SCRIPTS_DIR, "phi-overview.svg");
await writeFile(outPath, parts.join("\n"), "utf8");
console.log(`Wrote static SVG overview -> ${outPath}`);
