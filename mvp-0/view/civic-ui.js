// Sleek High-Density Civic Legislation Atlas UI (`view/civic-ui.js`)
//
// Features:
//   - Command Palette (`Ctrl/Cmd+K` or HUD "⚖ Law Atlas" button)
//       * Instant L0 title/citation/year search across all Acts (~2ms)
//       * On-demand L1 BM25 full-text search across statutory clauses (~2ms)
//       * Keyboard navigation (↑/↓/Enter/Esc)
//   - 3-Column Adaptive Civic Statute Reader Overlay
//       * Left Rail: Collapsible Part/Section outline with instant section filter
//       * Center Column (68ch optimal measure): Virtualized/lazy section reader with
//         clickable internal & cross-Act citations, amendment notes, defined terms,
//         and 1-click surgical `.car` proof receipt export per clause
//       * Right Rail: Cryptographic Provenance (`rawXmlSha256`, Layer-0 Mint CID,
//         Bundle CID, Section CID), bidirectional Citation/Amendment Graph (Cites / Cited By),
//         and "Pin to #camSphere Sky" button (lands the Act's real Layer-0 mints in the sky!)

import { backend } from "./backend.js";
import { baseSpecsKey, showToast, state } from "./state.js";
import {
  centerCameraOnMint,
  drawOverlay,
  renderBreadcrumbs,
  renderDagPanel,
  renderInspector,
  renderMintList,
  renderPopulatedBasesAndResources,
  setContainerStack,
} from "./ui.js";

const civicState = {
  available: false,
  status: null,
  paletteOpen: false,
  readerOpen: false,
  paletteMode: "acts", // "acts" | "fulltext"
  paletteResults: [],
  paletteIdx: 0,
  searchTimer: null,
  currentAct: null, // { entry, bundle, graph }
  activeSectionUri: null,
  sectionCache: new Map(), // sectionBlockCid -> section
  hudVisible: { nav: true, doc: true, crypto: true, edges: true },
  hudShaded: { nav: false, doc: false, crypto: false, edges: false },
  navPreLoadShaded: null, // tracks whether Nav was shaded before auto-minimizing during fetch
  loadingActId: null,
  loadingSeq: 0,
  loadingStartedAt: 0,
  loadingTickTimer: null,
  loadingLastDetail: null,
  syncSkyOnRead: (() => {
    try {
      const saved = localStorage.getItem("aesa:civicSyncSky");
      return saved === null ? true : saved !== "0";
    } catch {
      return true;
    }
  })(),
  hoverSearchTimer: null,
  hoverScope: null, // { label, type?, yearMin?, yearMax?, idPath? }
  historyStack: [], // { actIdPath, sectionUri }
  outlineFilter: "",
};

function fmtProgressBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

function makeFloatingBoxDraggable(boxEl, handleEl, onDoubleClick) {
  if (!boxEl || !handleEl) return;
  let tx = 0;
  let ty = 0;
  let dragging = false;
  let startX = 0;
  let startY = 0;
  let baseTx = 0;
  let baseTy = 0;

  handleEl.addEventListener("mousedown", (e) => {
    if (e.button !== 0 || e.target.closest("button, input, select, a")) return;
    e.preventDefault();
    e.stopPropagation();
    dragging = true;
    startX = e.clientX;
    startY = e.clientY;
    baseTx = tx;
    baseTy = ty;
    boxEl.classList.add("is-dragging");
  });

  window.addEventListener("mousemove", (e) => {
    if (!dragging) return;
    tx = baseTx + (e.clientX - startX);
    ty = baseTy + (e.clientY - startY);
    boxEl.style.transform = `translate3d(${Math.round(tx)}px, ${Math.round(ty)}px, 0)`;
  });

  window.addEventListener("mouseup", () => {
    if (!dragging) return;
    dragging = false;
    boxEl.classList.remove("is-dragging");
  });

  if (typeof onDoubleClick === "function") {
    handleEl.addEventListener("dblclick", (e) => {
      if (e.target.closest("button, input, select, a")) return;
      onDoubleClick();
    });
  }
}

function escHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function shortCid(cid) {
  if (!cid || cid.length <= 20) return cid || "—";
  return `${cid.slice(0, 12)}…${cid.slice(-8)}`;
}

function formatSectionMarkdown(md) {
  const lines = String(md || "").split("\n");
  const out = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    let html = escHtml(line)
      // Highlight [F1 ...], [C1 ...], [I1 ...] statutory amendment markers
      .replace(/\[(F|C|I|X|E|M|P)\d+\]/g, '<span class="civic-amend-tag">$&</span>')
      // Bold inline markers
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    if (line.startsWith("### ")) {
      out.push(`<h4 class="civic-sec-h">${html.slice(4)}</h4>`);
    } else if (line.startsWith("## ")) {
      out.push(`<h3 class="civic-sec-h">${html.slice(3)}</h3>`);
    } else if (line.startsWith("> ")) {
      out.push(`<blockquote class="civic-sec-quote">${html.slice(2)}</blockquote>`);
    } else {
      out.push(`<p class="civic-sec-p">${html}</p>`);
    }
  }
  return out.join("");
}

export function isCivicOverlayOpen() {
  return civicState.paletteOpen || civicState.readerOpen;
}

export function closeCivicOverlays() {
  if (civicState.paletteOpen) {
    setPaletteOpen(false);
    return true;
  }
  if (civicState.readerOpen) {
    setReaderOpen(false);
    return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Command Palette (`Ctrl/Cmd+K`)
// ---------------------------------------------------------------------------

export function setPaletteOpen(open) {
  const el = document.getElementById("civicPaletteOverlay");
  if (!el) return;
  civicState.paletteOpen = open;
  el.classList.toggle("open", open);
  el.setAttribute("aria-hidden", open ? "false" : "true");
  if (open) {
    const inp = document.getElementById("civicPaletteInput");
    if (inp) {
      inp.focus();
      inp.select();
    }
    if (!civicState.available) {
      refreshCivicStatus().then(() => runPaletteQuery());
    } else if (civicState.paletteResults.length === 0) {
      runPaletteQuery();
    }
  }
}

export function toggleCivicPalette() {
  setPaletteOpen(!civicState.paletteOpen);
}

function setPaletteMode(mode) {
  civicState.paletteMode = mode;
  document.getElementById("civicModeActsBtn")?.classList.toggle("active", mode === "acts");
  document.getElementById("civicModeFulltextBtn")?.classList.toggle("active", mode === "fulltext");
  const yearWrap = document.getElementById("civicPaletteYearWrap");
  if (yearWrap) yearWrap.style.display = mode === "fulltext" ? "flex" : "none";
  runPaletteQuery();
}

async function runPaletteQuery() {
  const listEl = document.getElementById("civicPaletteResults");
  const metaEl = document.getElementById("civicPaletteMeta");
  if (!listEl) return;

  if (!civicState.available) {
    if (backend.isWorker) {
      listEl.innerHTML = `<div class="civic-empty">No remote Civic Atlas loaded yet.<br/>Open with <code>?atlas=&lt;manifestUrl&gt;</code> (e.g. an IPFS gateway or static host serving <code>atlas-manifest.json</code> + sharded <code>.car</code> files), or run locally via <code>npm run view</code>.</div>`;
    } else {
      listEl.innerHTML = `<div class="civic-empty">No UK Civic Atlas detected at <code>data/uk/atlas</code>.<br/>Run <code>npm run emit:uk -- --types ukpga --verify</code> in <code>mvp-0/</code>, then click Refresh.</div>`;
    }
    return;
  }

  const q = (document.getElementById("civicPaletteInput")?.value || "").trim();
  const yearVal = (document.getElementById("civicPaletteYear")?.value || "").trim();

  try {
    if (civicState.paletteMode === "acts") {
      const res = await backend.civicSearch({ q, limit: 35, xmlOnly: false });
      civicState.paletteResults = (res.hits || []).map((h) => ({ kind: "act", hit: h }));
      civicState.paletteIdx = 0;
      if (metaEl) {
        const totals = civicState.status?.totals;
        metaEl.textContent = `${civicState.paletteResults.length} acts · ${res.elapsedMs}ms · ${totals ? `${totals.xmlActs.toLocaleString()} XML acts (${totals.sections.toLocaleString()} clauses)` : ""}`;
      }
    } else {
      if (!q) {
        civicState.paletteResults = [];
        listEl.innerHTML = `<div class="civic-empty">Type any legal phrase (e.g. <code>duty of care</code>, <code>peppercorn rent</code>, <code>public authority</code>) for instant BM25 clause search.</div>`;
        if (metaEl) metaEl.textContent = "L1 BM25 Full-Text Search (lazy shard hydration)";
        return;
      }
      if (metaEl) metaEl.textContent = "Hydrating matching shards & running BM25…";
      const res = await backend.civicFulltext({ q, year: yearVal || undefined, limit: 30 });
      civicState.paletteResults = (res.hits || []).map((h) => ({ kind: "section", hit: h }));
      civicState.paletteIdx = 0;
      if (metaEl) {
        metaEl.textContent = `${civicState.paletteResults.length} clauses · ${res.elapsedMs}ms · slices: ${(res.searchedSlices || []).join(", ")}`;
      }
    }
    renderPaletteResults();
  } catch (err) {
    listEl.innerHTML = `<div class="civic-empty">Search error: ${escHtml(err.message || err)}</div>`;
  }
}

function renderPaletteResults() {
  const listEl = document.getElementById("civicPaletteResults");
  if (!listEl) return;
  if (civicState.paletteResults.length === 0) {
    listEl.innerHTML = `<div class="civic-empty">No matching statutes or clauses found.</div>`;
    return;
  }

  listEl.innerHTML = civicState.paletteResults
    .map((item, idx) => {
      const active = idx === civicState.paletteIdx ? " active" : "";
      if (item.kind === "act") {
        const a = item.hit.act;
        const badge = a.bundleCid
          ? `<span class="civic-pill ok">${a.sectionCount} clauses</span>`
          : `<span class="civic-pill muted">pdf-only</span>`;
        return `
          <div class="civic-pal-item${active}" data-idx="${idx}">
            <div class="civic-pal-row">
              <span class="civic-pal-id">${escHtml(a.idPath)}</span>
              <span class="civic-pal-title">${escHtml(a.title)}</span>
              ${badge}
            </div>
            <div class="civic-pal-sub">
              <span>${a.year}</span>
              <span>· ${escHtml(a.status)}</span>
              ${a.extent ? `<span>· ${escHtml(a.extent)}</span>` : ""}
              ${a.citationCount ? `<span>· ${a.citationCount} citations</span>` : ""}
              ${a.sliceId ? `<span>· shard ${escHtml(a.sliceId)}</span>` : ""}
            </div>
          </div>`;
      } else {
        const d = item.hit.doc;
        return `
          <div class="civic-pal-item${active}" data-idx="${idx}">
            <div class="civic-pal-row">
              <span class="civic-pal-id">${escHtml(d.canonicalUri)}</span>
              <span class="civic-pal-title">${escHtml(d.actTitle)} — §${escHtml(d.sectionNumber)} ${escHtml(d.sectionTitle)}</span>
              <span class="civic-pill cyan">BM25 ${item.hit.score}</span>
            </div>
            <div class="civic-pal-snippet">${escHtml(item.hit.snippet)}</div>
          </div>`;
      }
    })
    .join("");

  listEl.querySelectorAll(".civic-pal-item").forEach((node) => {
    node.addEventListener("click", () => {
      const idx = Number(node.getAttribute("data-idx"));
      activatePaletteIndex(idx);
    });
  });

  const activeNode = listEl.querySelector(".civic-pal-item.active");
  if (activeNode) activeNode.scrollIntoView({ block: "nearest" });
}

async function activatePaletteIndex(idx) {
  const item = civicState.paletteResults[idx];
  if (!item) return;
  setPaletteOpen(false);
  if (item.kind === "act") {
    await openCivicAct(item.hit.act.idPath);
  } else {
    await openCivicAct(item.hit.doc.actIdPath, item.hit.doc.canonicalUri);
  }
}

// ---------------------------------------------------------------------------
// 3-Column Civic Statute Reader
// ---------------------------------------------------------------------------

function setReaderOpen(open) {
  const el = document.getElementById("civicReaderOverlay");
  if (!el) return;
  civicState.readerOpen = open;
  el.classList.toggle("open", open);
  el.setAttribute("aria-hidden", open ? "false" : "true");
  if (!open && state.highlightedCivicActId) {
    state.highlightedCivicActId = null;
    drawOverlay();
  }
}

function stopCivicLoadingIndicator() {
  if (civicState.loadingTickTimer) {
    clearInterval(civicState.loadingTickTimer);
    civicState.loadingTickTimer = null;
  }
  civicState.loadingActId = null;
  civicState.loadingLastDetail = null;
  const pill = document.getElementById("civicDocLoadPill");
  if (pill) {
    pill.classList.remove("active", "is-error");
    pill.innerHTML = "";
  }
}

function updateCivicLoadingDisplay(errorMsg = null) {
  const idPath = civicState.loadingActId;
  const bodyEl = document.getElementById("civicReaderBody");
  const pill = document.getElementById("civicDocLoadPill");
  const elapsedSec = civicState.loadingStartedAt
    ? ((performance.now() - civicState.loadingStartedAt) / 1000).toFixed(1)
    : "0.0";

  if (errorMsg) {
    if (pill) {
      pill.classList.add("active", "is-error");
      pill.textContent = "✗ Failed";
    }
    if (bodyEl) {
      bodyEl.innerHTML = `<div class="civic-loading-card is-error">
        <strong>Could not load ${escHtml(idPath || "statute")}</strong>
        <div class="civic-loading-sub">${escHtml(errorMsg)}</div>
        <button type="button" class="btn small primary" id="civicRetryLoadBtn">Retry</button>
      </div>`;
      document.getElementById("civicRetryLoadBtn")?.addEventListener("click", () => {
        if (idPath) openCivicAct(idPath, null, false);
      });
    }
    return;
  }

  if (!idPath) return;
  const d = civicState.loadingLastDetail;
  let stageText = `Fetching shard & verifying IPLD blocks for ${idPath}…`;
  let pct = null;
  let subText = `Elapsed ${elapsedSec}s · drag title bar or click ▾ to explore while loading`;
  if (d) {
    if (d.phase === "download") {
      if (d.total > 0 && d.loaded > 0) {
        pct = Math.max(4, Math.min(99, Math.round((d.loaded / d.total) * 100)));
        stageText = `Downloading ${d.label} (${pct}%)…`;
        subText = `${fmtProgressBytes(d.loaded)} / ${fmtProgressBytes(d.total)} · ${elapsedSec}s · minimize (▾) to roam sky`;
      } else if (d.loaded > 0) {
        stageText = `Downloading ${d.label} (${fmtProgressBytes(d.loaded)})…`;
        subText = `Streaming CAR v1 shard · ${elapsedSec}s`;
      } else {
        stageText = `Connecting to archive for ${d.label}…`;
      }
    } else if (d.phase === "verify") {
      pct = 100;
      stageText = `Verifying SHA-256 / CIDv1 hashes for ${d.label}…`;
      subText = `${fmtProgressBytes(d.loaded)} received · ${elapsedSec}s`;
    }
  }

  if (pill) {
    pill.classList.add("active");
    pill.classList.remove("is-error");
    pill.innerHTML = `<span class="civic-spinner"></span><span>${escHtml(pct !== null ? `${pct}% · ${elapsedSec}s` : `${elapsedSec}s`)}</span>`;
  }
  if (bodyEl) {
    const barStyle = pct !== null ? `style="width:${pct}%"` : "";
    const barClass = pct !== null ? "civic-loading-bar-fill" : "civic-loading-bar-fill indeterminate";
    bodyEl.innerHTML = `<div class="civic-loading-card">
      <span class="civic-spinner lg"></span>
      <div><strong>${escHtml(stageText)}</strong></div>
      <div class="civic-loading-bar"><div class="${barClass}" ${barStyle}></div></div>
      <div class="civic-loading-sub">${escHtml(subText)}</div>
    </div>`;
  }
}

function clearStaleReaderPanelsForLoad(idPath) {
  // Immediately clear stale headlines/provenance/graph from any previously visited Act
  // and shade Outline until the new payload arrives.
  const titleEl = document.getElementById("civicActTitle");
  const metaEl = document.getElementById("civicActMeta");
  const listEl = document.getElementById("civicOutlineList");
  const provEl = document.getElementById("civicProvKv");
  const graphEl = document.getElementById("civicGraphBox");
  const filterInp = document.getElementById("civicOutlineFilter");
  const pinBtn = document.getElementById("civicPinSkyBtn");

  civicState.outlineFilter = "";
  if (filterInp) filterInp.value = "";
  if (titleEl) titleEl.textContent = `Loading ${idPath}…`;
  if (metaEl) metaEl.textContent = "Fetching & verifying IPLD shard…";
  if (pinBtn) pinBtn.disabled = true;
  if (listEl) listEl.innerHTML = "";
  if (provEl) provEl.innerHTML = `<div class="civic-muted">Loading provenance…</div>`;
  if (graphEl) graphEl.innerHTML = `<div class="civic-muted">Loading citation graph…</div>`;

  if (civicState.navPreLoadShaded === null) {
    civicState.navPreLoadShaded = Boolean(civicState.hudShaded.nav);
  }
  civicState.hudShaded.nav = true;
  syncHudBoxVisibility();
}

export async function openCivicAct(idPath, targetSectionUri = null, pushHistory = true) {
  const seq = ++civicState.loadingSeq;
  try {
    if (pushHistory && civicState.currentAct?.entry?.idPath && civicState.currentAct.entry.idPath !== idPath) {
      civicState.historyStack.push({
        actIdPath: civicState.currentAct.entry.idPath,
        sectionUri: civicState.activeSectionUri,
      });
    }
    setReaderOpen(true);
    civicState.hudVisible.doc = true;
    clearStaleReaderPanelsForLoad(idPath);

    civicState.loadingActId = idPath;
    civicState.loadingStartedAt = performance.now();
    civicState.loadingLastDetail = null;
    if (civicState.loadingTickTimer) clearInterval(civicState.loadingTickTimer);
    civicState.loadingTickTimer = setInterval(() => {
      if (civicState.loadingSeq === seq && civicState.loadingActId === idPath) {
        updateCivicLoadingDisplay();
      }
    }, 350);
    updateCivicLoadingDisplay();

    const data = await backend.civicAct(idPath);
    if (civicState.loadingSeq !== seq) return; // superseded by a newer click

    stopCivicLoadingIndicator();
    civicState.currentAct = data;
    civicState.outlineFilter = "";
    const filterInp = document.getElementById("civicOutlineFilter");
    if (filterInp) filterInp.value = "";

    const firstUri = targetSectionUri || data.bundle?.sections?.[0]?.canonicalUri || null;
    civicState.activeSectionUri = firstUri;

    // Restore Outline shade state once new clauses arrive (keep shaded if PDF-only with no clauses)
    const hasClauses = Boolean(data.bundle?.sections?.length);
    civicState.hudShaded.nav = hasClauses ? Boolean(civicState.navPreLoadShaded) : true;
    civicState.navPreLoadShaded = null;
    syncHudBoxVisibility();

    renderReaderHeader();
    renderReaderOutline();
    renderReaderProvenance();

    // Auto-navigate `#camSphere` to the Act star being read (optional, default ON = 1)!
    if (civicState.syncSkyOnRead && Array.isArray(data.yearBaseSpecs) && data.yearBaseSpecs.length > 0) {
      syncSkyToActBeingRead(data.entry.idPath, data.yearBaseSpecs);
    }

    const bodyEl = document.getElementById("civicReaderBody");
    if (firstUri && data.bundle) {
      await loadAndRenderSectionWindow(firstUri);
    } else if (bodyEl) {
      bodyEl.innerHTML = `<div class="civic-empty">
        <strong>${escHtml(data.entry.title)}</strong> (${escHtml(data.entry.idPath)}) is catalogued as a historical PDF-only shell on legislation.gov.uk (no CLML XML available).<br/><br/>
        <a class="doc-link" href="${escHtml(data.entry.sourceUrl)}" target="_blank" rel="noopener">Open official record on legislation.gov.uk ↗</a>
      </div>`;
    }
  } catch (err) {
    if (civicState.loadingSeq !== seq) return;
    const msg = err?.message || String(err);
    if (civicState.loadingTickTimer) {
      clearInterval(civicState.loadingTickTimer);
      civicState.loadingTickTimer = null;
    }
    updateCivicLoadingDisplay(msg);
    showToast(`Civic reader error: ${msg}`, 4500);
  }
}

function renderReaderHeader() {
  const act = civicState.currentAct;
  if (!act) return;
  const e = act.entry;
  const titleEl = document.getElementById("civicActTitle");
  const metaEl = document.getElementById("civicActMeta");
  const backBtn = document.getElementById("civicBackBtn");
  const pinBtn = document.getElementById("civicPinSkyBtn");

  if (titleEl) titleEl.textContent = e.title;
  if (metaEl) {
    metaEl.textContent = `${e.idPath} · ${e.year} · ${e.status}${e.extent ? ` · ${e.extent}` : ""} · ${e.sectionCount} clauses`;
  }
  if (backBtn) backBtn.style.display = civicState.historyStack.length > 0 ? "inline-flex" : "none";
  if (pinBtn) pinBtn.disabled = !e.actMintCid;
}

function renderReaderOutline() {
  const listEl = document.getElementById("civicOutlineList");
  const bundle = civicState.currentAct?.bundle;
  if (!listEl) return;
  if (!bundle || !bundle.sections?.length) {
    listEl.innerHTML = `<div class="civic-empty">No XML clauses</div>`;
    return;
  }
  const needle = civicState.outlineFilter.trim().toLowerCase();
  const filtered = needle
    ? bundle.sections.filter(
        (s) =>
          s.number.toLowerCase().includes(needle) ||
          s.title.toLowerCase().includes(needle) ||
          (s.partTitle || "").toLowerCase().includes(needle),
      )
    : bundle.sections;

  // Cap DOM nodes cleanly for mega-Acts (e.g. 1,300+ clauses)
  const cap = 250;
  let lastPart = null;
  const rows = [];
  for (let i = 0; i < Math.min(filtered.length, cap); i++) {
    const s = filtered[i];
    if (s.partTitle && s.partTitle !== lastPart) {
      lastPart = s.partTitle;
      rows.push(`<div class="civic-outline-part">${escHtml(s.partTitle)}</div>`);
    }
    const active = s.canonicalUri === civicState.activeSectionUri ? " active" : "";
    const prefix = s.kind === "schedule" ? "Sch " : "§";
    rows.push(`
      <button type="button" class="civic-outline-item${active}" data-uri="${escHtml(s.canonicalUri)}">
        <span class="civic-outline-num">${prefix}${escHtml(s.number || s.localId)}</span>
        <span class="civic-outline-txt">${escHtml(s.title || s.localId)}</span>
      </button>`);
  }
  if (filtered.length > cap) {
    rows.push(`<div class="civic-outline-more">+${filtered.length - cap} more clauses — type above to filter</div>`);
  }
  listEl.innerHTML = rows.join("");

  listEl.querySelectorAll(".civic-outline-item").forEach((btn) => {
    btn.addEventListener("click", () => {
      const uri = btn.getAttribute("data-uri");
      if (uri) loadAndRenderSectionWindow(uri);
    });
  });
}

/**
 * Virtualized section windowing: renders the selected clause + nearby neighbors (window of 12)
 * so even 1,300-section mega-Acts stay buttery 120fps with tiny DOM footprint.
 */
async function loadAndRenderSectionWindow(targetUri) {
  const act = civicState.currentAct;
  const bundle = act?.bundle;
  const bodyEl = document.getElementById("civicReaderBody");
  if (!bundle || !bodyEl) return;

  const sections = bundle.sections || [];
  let idx = sections.findIndex((s) => s.canonicalUri === targetUri);
  if (idx < 0) idx = 0;
  civicState.activeSectionUri = sections[idx]?.canonicalUri || null;

  // Update active class in left outline rail
  document.querySelectorAll(".civic-outline-item").forEach((n) => {
    n.classList.toggle("active", n.getAttribute("data-uri") === civicState.activeSectionUri);
  });

  const windowStart = Math.max(0, idx - 2);
  const windowEnd = Math.min(sections.length, idx + 10);
  const sliceRefs = sections.slice(windowStart, windowEnd);

  // Fetch missing section blocks in parallel (hits in-memory cache immediately once loaded)
  const loaded = await Promise.all(
    sliceRefs.map(async (ref) => {
      if (civicState.sectionCache.has(ref.sectionBlockCid)) {
        return { ref, sec: civicState.sectionCache.get(ref.sectionBlockCid) };
      }
      const res = await backend.civicSection({
        cid: ref.sectionBlockCid,
        sliceId: act.entry.sliceId,
      });
      civicState.sectionCache.set(ref.sectionBlockCid, res.section);
      return { ref, sec: res.section };
    }),
  );

  const navTop =
    windowStart > 0
      ? `<div class="civic-win-nav"><button type="button" class="btn small" id="civicPrevWinBtn">↑ Previous clauses (${windowStart} earlier)</button></div>`
      : "";
  const navBot =
    windowEnd < sections.length
      ? `<div class="civic-win-nav"><button type="button" class="btn small" id="civicNextWinBtn">↓ Load next clauses (${sections.length - windowEnd} remaining)</button></div>`
      : "";

  const longTitleHtml =
    windowStart === 0 && bundle.longTitle
      ? `<div class="civic-long-title">${escHtml(bundle.longTitle)}</div>`
      : "";

  const cardsHtml = loaded
    .map(({ ref, sec }) => {
      const isFocused = ref.canonicalUri === civicState.activeSectionUri;
      const citationsHtml =
        sec.directCitations && sec.directCitations.length > 0
          ? `<div class="civic-sec-refs">
              <span class="civic-ref-label">Cites:</span>
              ${sec.directCitations
                .slice(0, 10)
                .map(
                  (c) =>
                    `<button type="button" class="civic-cite-chip" data-act="${escHtml(c)}">${escHtml(c)}</button>`,
                )
                .join("")}
            </div>`
          : "";
      const notesHtml =
        sec.commentaryRefs && sec.commentaryRefs.length > 0
          ? `<div class="civic-sec-notes">
              ${sec.commentaryRefs
                .slice(0, 6)
                .map((cid) => {
                  const note = bundle.commentaries?.[cid];
                  if (!note) return "";
                  return `<div class="civic-note-line"><span class="civic-amend-tag">${escHtml(note.type)}</span> ${escHtml(note.text.slice(0, 220))}${note.text.length > 220 ? "…" : ""}</div>`;
                })
                .join("")}
            </div>`
          : "";

      return `
        <article class="civic-clause${isFocused ? " focused" : ""}" data-uri="${escHtml(ref.canonicalUri)}">
          <header class="civic-clause-head">
            <div class="civic-clause-id">
              <span class="civic-clause-num">${ref.kind === "schedule" ? "Schedule" : "Section"} ${escHtml(ref.number || ref.localId)}</span>
              <span class="civic-clause-title">${escHtml(ref.title || "")}</span>
            </div>
            <div class="civic-clause-actions">
              <span class="civic-cid-tag" title="Section IPLD CIDv1: ${escHtml(ref.sectionBlockCid)}">${escHtml(shortCid(ref.sectionBlockCid))}</span>
              <button type="button" class="btn small emerald civic-receipt-btn" data-uri="${escHtml(ref.canonicalUri)}" title="Export self-verifying IPLD CAR v1 proof receipt for this single clause">⤓ Receipt .car</button>
            </div>
          </header>
          <div class="civic-clause-body">${formatSectionMarkdown(sec.markdown)}</div>
          ${citationsHtml}
          ${notesHtml}
        </article>`;
    })
    .join("");

  bodyEl.innerHTML = `${longTitleHtml}${navTop}${cardsHtml}${navBot}`;

  // Bind window paging, citation jumps & surgical receipt export
  document.getElementById("civicPrevWinBtn")?.addEventListener("click", () => {
    const prevIdx = Math.max(0, windowStart - 8);
    loadAndRenderSectionWindow(sections[prevIdx].canonicalUri);
  });
  document.getElementById("civicNextWinBtn")?.addEventListener("click", () => {
    const nextIdx = Math.min(sections.length - 1, windowEnd);
    loadAndRenderSectionWindow(sections[nextIdx].canonicalUri);
  });

  bodyEl.querySelectorAll(".civic-cite-chip").forEach((btn) => {
    btn.addEventListener("click", () => {
      const targetAct = btn.getAttribute("data-act");
      if (targetAct) openCivicAct(targetAct);
    });
  });

  bodyEl.querySelectorAll(".civic-receipt-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const uri = btn.getAttribute("data-uri");
      if (!uri) return;
      try {
        const res = await backend.civicReceipt(uri);
        const blob = new Blob([res.bytes], { type: "application/vnd.ipld.car" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = res.filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 4000);
        showToast(`Exported verified proof receipt ${res.filename} (${res.bytes.byteLength.toLocaleString()} B) ✓`, 4000);
      } catch (err) {
        showToast(`Receipt export error: ${err.message || err}`, 4500);
      }
    });
  });

  const focusedEl = bodyEl.querySelector(".civic-clause.focused");
  if (focusedEl) focusedEl.scrollIntoView({ block: "start", behavior: "instant" });
}

function renderReaderProvenance() {
  const provEl = document.getElementById("civicProvKv");
  const graphEl = document.getElementById("civicGraphBox");
  const act = civicState.currentAct;
  if (!act || !provEl || !graphEl) return;
  const e = act.entry;
  const g = act.graph;

  provEl.innerHTML = `
    <div class="civic-kv-row"><span>ID Path</span><code>${escHtml(e.idPath)}</code></div>
    <div class="civic-kv-row"><span>Shard</span><code>${escHtml(e.sliceId || "—")}</code></div>
    <div class="civic-kv-row"><span>Raw XML SHA-256</span><code title="${escHtml(e.rawXmlSha256 || "")}">${escHtml(shortCid(e.rawXmlSha256))}</code></div>
    <div class="civic-kv-row"><span>Layer-0 Mint CID</span><code title="${escHtml(e.actMintCid || "")}">${escHtml(shortCid(e.actMintCid))}</code></div>
    <div class="civic-kv-row"><span>Bundle CID</span><code title="${escHtml(e.bundleCid || "")}">${escHtml(shortCid(e.bundleCid))}</code></div>
    <div class="civic-kv-row"><span>Enacted</span><span>${escHtml(e.enactmentDate || String(e.year))}</span></div>
    <div class="civic-kv-row"><span>Source</span><a class="doc-link" href="${escHtml(e.sourceUrl)}" target="_blank" rel="noopener">legislation.gov.uk ↗</a></div>
  `;

  // Deduplicate displayed target acts for clean high-signal graph rail
  const uniqOut = new Map();
  for (const edge of g.outbound || []) {
    if (!uniqOut.has(edge.targetIdPath)) uniqOut.set(edge.targetIdPath, edge);
  }
  const uniqIn = new Map();
  for (const edge of g.inbound || []) {
    if (!uniqIn.has(edge.sourceIdPath)) uniqIn.set(edge.sourceIdPath, edge);
  }

  const outList = [...uniqOut.values()]
    .slice(0, 28)
    .map(
      (edge) => `
      <button type="button" class="civic-graph-link" data-act="${escHtml(edge.targetIdPath)}">
        <span class="civic-graph-id">→ ${escHtml(edge.targetIdPath)}</span>
        <span class="civic-graph-title">${escHtml(edge.targetTitle || "External / other corpus")}</span>
      </button>`,
    )
    .join("");

  const inList = [...uniqIn.values()]
    .slice(0, 28)
    .map(
      (edge) => `
      <button type="button" class="civic-graph-link" data-act="${escHtml(edge.sourceIdPath)}">
        <span class="civic-graph-id">← ${escHtml(edge.sourceIdPath)}</span>
        <span class="civic-graph-title">${escHtml(edge.sourceTitle || edge.sourceIdPath)}</span>
      </button>`,
    )
    .join("");

  graphEl.innerHTML = `
    <div class="civic-graph-sec">
      <h4>Cites / Amends (${g.outboundCount} edges · ${uniqOut.size} acts)</h4>
      ${outList || '<div class="civic-muted">None recorded</div>'}
    </div>
    <div class="civic-graph-sec">
      <h4>Cited / Amended By (${g.inboundCount} edges · ${uniqIn.size} acts)</h4>
      ${inList || '<div class="civic-muted">None recorded in current atlas</div>'}
    </div>
  `;

  graphEl.querySelectorAll(".civic-graph-link").forEach((btn) => {
    const target = btn.getAttribute("data-act");
    btn.addEventListener("mouseenter", () => {
      if (target) {
        state.highlightedCivicActId = target;
        drawOverlay();
      }
    });
    btn.addEventListener("mouseleave", () => {
      if (state.highlightedCivicActId === target) {
        state.highlightedCivicActId = null;
        drawOverlay();
      }
    });
    btn.addEventListener("click", () => {
      if (target) {
        state.highlightedCivicActId = null;
        openCivicAct(target);
      }
    });
  });
}

function syncHudBoxVisibility() {
  const map = [
    ["nav", "civicBoxNav", "civicToggleNavBtn"],
    ["doc", "civicBoxDoc", "civicToggleDocBtn"],
    ["crypto", "civicBoxCrypto", "civicToggleCryptoBtn"],
    ["edges", "civicBoxEdges", "civicToggleEdgesBtn"],
  ];
  for (const [key, boxId, btnId] of map) {
    const visible = Boolean(civicState.hudVisible[key]);
    const shaded = Boolean(civicState.hudShaded[key]);
    const boxEl = document.getElementById(boxId);
    if (boxEl) {
      boxEl.classList.toggle("is-hidden", !visible);
      boxEl.classList.toggle("is-shaded", shaded);
      const shadeBtn = boxEl.querySelector(`[data-shade-box="${key}"]`);
      if (shadeBtn) {
        shadeBtn.textContent = shaded ? "▸" : "▾";
        shadeBtn.title = shaded ? "Expand panel" : "Minimize to title bar";
      }
    }
    document.getElementById(btnId)?.classList.toggle("active", visible);
  }
  const syncBtn = document.getElementById("civicSyncSkyBtn");
  if (syncBtn) {
    syncBtn.classList.toggle("active", civicState.syncSkyOnRead);
    syncBtn.textContent = civicState.syncSkyOnRead ? "◎ Sync Sky" : "○ Sync Off";
  }
}

function toggleHudBoxShade(key, forceVal = null) {
  civicState.hudShaded[key] = forceVal === null ? !civicState.hudShaded[key] : Boolean(forceVal);
  if (key === "nav") civicState.navPreLoadShaded = null;
  syncHudBoxVisibility();
}

function toggleSyncSkyOnRead() {
  civicState.syncSkyOnRead = !civicState.syncSkyOnRead;
  try {
    localStorage.setItem("aesa:civicSyncSky", civicState.syncSkyOnRead ? "1" : "0");
  } catch {}
  syncHudBoxVisibility();
  showToast(
    civicState.syncSkyOnRead
      ? "Auto-fly #camSphere to Act being read: ON"
      : "Auto-fly #camSphere to Act being read: OFF",
    2200,
  );
  if (civicState.syncSkyOnRead && civicState.currentAct?.yearBaseSpecs?.length) {
    syncSkyToActBeingRead(civicState.currentAct.entry.idPath, civicState.currentAct.yearBaseSpecs);
  }
}

async function syncSkyToActBeingRead(idPath, yearBaseSpecs) {
  try {
    const targetKey = baseSpecsKey(yearBaseSpecs);
    const currentKey = baseSpecsKey(state.baseSpecs);
    if (currentKey !== targetKey) {
      await setContainerStack(yearBaseSpecs, false, {
        resetFlight: true,
        skipVisitEmit: true,
        portalTransit: false,
      });
    }
    // Cancel any leftover portal transit animation so it cannot drift the star off-center
    if (state.flyAnimRafId) {
      cancelAnimationFrame(state.flyAnimRafId);
      state.flyAnimRafId = null;
      state.portalTransit = null;
    }
    const star = state.mints.find((m) => m.civicIdPath === idPath);
    if (star) {
      state.selectedMintId = star.id;
      centerCameraOnMint(star, false);
      renderMintList();
      renderInspector();
    } else if (state.viewMode !== "2d") {
      // Fallback: if this Act is still represented as a portal or paginated out of the active slice,
      // aim directly at its matching child portal when available.
      const portal = (state.planPortals || []).find(
        (p) => p.fullLabel && p.fullLabel.startsWith(`${idPath} `),
      );
      if (portal?.localCenter) {
        centerCameraOnMint({ c: portal.localCenter, localC: portal.localCenter, baseSpecs: state.baseSpecs }, false);
      }
    }
    state.highlightedCivicActId = idPath;
    drawOverlay();
  } catch {
    // Non-fatal: reading succeeds even if sky navigation fails
  }
}

function toggleHudBox(key, forceVal = null) {
  civicState.hudVisible[key] = forceVal === null ? !civicState.hudVisible[key] : Boolean(forceVal);
  syncHudBoxVisibility();
}

function handlePopoutCurrentAct() {
  const act = civicState.currentAct;
  if (!act?.entry) return;
  const e = act.entry;
  const b = act.bundle;
  const bodyHtml = document.getElementById("civicReaderBody")?.innerHTML || "";
  const title = escHtml(e.title || e.idPath);
  const popHtml = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8" /><title>${title} — Æsahættr Verified Statute</title>
<style>
  body { margin:0; padding:32px 24px 64px; background:#070b14; color:#dce7fa; font:15px/1.68 system-ui,-apple-system,sans-serif; }
  main { max-width:74ch; margin:0 auto; }
  h1 { font-size:24px; color:#f4f8ff; margin:0 0 6px; }
  .meta { font:12px ui-monospace,SFMono-Regular,Menlo,monospace; color:#38bdf8; margin-bottom:22px; padding-bottom:14px; border-bottom:1px solid #1e2d48; }
  .civic-long-title { padding:10px 14px; border-left:2px solid #38bdf8; background:rgba(56,189,248,.07); color:#b7c8e5; font-style:italic; margin-bottom:18px; }
  .civic-clause { background:#0d1526; border:1px solid #1f3152; border-radius:9px; padding:16px 20px; margin-bottom:16px; }
  .civic-clause-head { display:flex; justify-content:space-between; gap:10px; border-bottom:1px solid #1c2c4a; padding-bottom:8px; margin-bottom:10px; }
  .civic-clause-num { font:700 12px ui-monospace,monospace; color:#38bdf8; margin-right:6px; }
  .civic-clause-title { font-weight:600; color:#f4f8ff; }
  .civic-clause-actions, .civic-win-nav, .civic-cite-chip { display:none; }
  .civic-amend-tag { font:700 10px ui-monospace,monospace; color:#fbbf24; background:rgba(245,158,11,.14); padding:0 4px; border-radius:3px; }
  .civic-sec-notes { margin-top:10px; padding:8px 10px; background:#060b14; border-radius:6px; font-size:12px; color:#9cb0cf; }
  a { color:#38bdf8; }
</style></head><body><main>
  <h1>${title}</h1>
  <div class="meta">${escHtml(e.idPath)} · Enacted ${escHtml(e.enactmentDate || String(e.year))} · ${b?.sections?.length || 0} sections · Raw XML SHA-256: ${escHtml(e.rawXmlSha256 || "—")} · <a href="${escHtml(e.sourceUrl)}" target="_blank" rel="noopener">legislation.gov.uk ↗</a></div>
  ${bodyHtml}
</main></body></html>`;
  const blob = new Blob([popHtml], { type: "text/html;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  window.open(url, "_blank", "noopener");
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  showToast(`Opened ${e.idPath} in external reading tab — #camSphere remains clear ✓`, 3500);
}

// ---------------------------------------------------------------------------
// Subtle Hover-Anchored In-Sky Contextual Search Pill
// ---------------------------------------------------------------------------

let hoverHideTimer = null;

export function updateSkyHoverSearch(target, screenX, screenY) {
  const pill = document.getElementById("skyHoverSearch");
  const scopeEl = document.getElementById("skyHoverScope");
  const inputEl = document.getElementById("skyHoverInput");
  const resEl = document.getElementById("skyHoverResults");
  if (!pill || !scopeEl || !inputEl || !resEl) return;

  // Keep pill pinned while user is actively typing or hovering over the pill itself
  if (pill.matches(":hover") || document.activeElement === inputEl) return;

  if (!target || !civicState.available) {
    clearTimeout(hoverHideTimer);
    hoverHideTimer = setTimeout(() => {
      if (!pill.matches(":hover") && document.activeElement !== inputEl) {
        pill.classList.remove("open");
        pill.setAttribute("aria-hidden", "true");
        resEl.innerHTML = "";
        inputEl.value = "";
        civicState.hoverScope = null;
      }
    }, 260);
    return;
  }

  clearTimeout(hoverHideTimer);

  // Derive search scope from the hovered portal / Act star
  const scope = deriveHoverScope(target);
  if (!scope) {
    pill.classList.remove("open");
    return;
  }
  const changed = !civicState.hoverScope || civicState.hoverScope.key !== scope.key;
  civicState.hoverScope = scope;
  scopeEl.textContent = `⌕ ${scope.label}`;
  inputEl.placeholder = scope.placeholder;
  if (changed) {
    resEl.innerHTML = "";
    inputEl.value = "";
  }

  // Anchor slightly offset from the hovered portal/star, clamped inside stage bounds
  const stage = document.getElementById("stage");
  const sw = stage ? stage.clientWidth : window.innerWidth;
  const sh = stage ? stage.clientHeight : window.innerHeight;
  const left = Math.min(Math.max(12, screenX + 20), Math.max(12, sw - 260));
  const top = Math.min(Math.max(54, screenY - 18), Math.max(54, sh - 120));
  pill.style.left = `${Math.round(left)}px`;
  pill.style.top = `${Math.round(top)}px`;
  pill.classList.add("open");
  pill.setAttribute("aria-hidden", "false");
}

function deriveHoverScope(target) {
  if (target.kind === "mint" && target.mint?.civicIdPath) {
    const idPath = target.mint.civicIdPath;
    const parts = idPath.split("/");
    return {
      key: `act:${idPath}`,
      label: idPath,
      placeholder: `search in ${parts[1] || idPath}…`,
      type: parts[0],
      yearMin: Number(parts[1]) || undefined,
      yearMax: Number(parts[1]) || undefined,
    };
  }
  if (target.kind === "portal" && target.portal) {
    const labels = (target.portal.childSpecs || []).map((s) => String(s.label || "").trim());
    if (labels[0] !== "uk") return null;
    const type = labels[1] || undefined;
    let yearMin;
    let yearMax;
    if (labels[2] && /^\d{4}s$/.test(labels[2])) {
      yearMin = Number(labels[2].slice(0, 4));
      yearMax = yearMin + 9;
    }
    if (labels[3] && /^\d{4}$/.test(labels[3])) {
      yearMin = Number(labels[3]);
      yearMax = yearMin;
    }
    const label = labels.join(" → ");
    return {
      key: `portal:${label}`,
      label,
      placeholder: `search ${labels[labels.length - 1]}…`,
      ...(type ? { type } : {}),
      ...(yearMin ? { yearMin } : {}),
      ...(yearMax ? { yearMax } : {}),
    };
  }
  return null;
}

async function runSkyHoverSearch() {
  const inputEl = document.getElementById("skyHoverInput");
  const resEl = document.getElementById("skyHoverResults");
  const scope = civicState.hoverScope;
  if (!inputEl || !resEl || !scope) return;
  const q = inputEl.value.trim();
  if (!q) {
    resEl.innerHTML = "";
    return;
  }
  try {
    const res = await backend.civicSearch({
      q,
      limit: 8,
      xmlOnly: true,
      ...(scope.type ? { type: scope.type } : {}),
      ...(scope.yearMin ? { yearMin: scope.yearMin } : {}),
      ...(scope.yearMax ? { yearMax: scope.yearMax } : {}),
    });
    const hits = res.hits || [];
    if (hits.length === 0) {
      resEl.innerHTML = `<div class="civic-muted" style="padding:6px;font-size:11px;">No matches in ${escHtml(scope.label)}</div>`;
      return;
    }
    resEl.innerHTML = hits
      .map(
        (h) => `
      <button type="button" class="sky-hover-hit" data-act="${escHtml(h.act.idPath)}">
        <span class="sky-hover-hit-id">${escHtml(h.act.idPath)}</span>
        <span class="sky-hover-hit-title">${escHtml(h.act.title)}</span>
      </button>`,
      )
      .join("");
    resEl.querySelectorAll(".sky-hover-hit").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idPath = btn.getAttribute("data-act");
        if (idPath) {
          document.getElementById("skyHoverSearch")?.classList.remove("open");
          openCivicAct(idPath);
        }
      });
    });
  } catch {
    // Ignore transient errors
  }
}

async function handlePinCurrentActToSky() {
  const act = civicState.currentAct;
  if (!act?.entry?.idPath) return;
  try {
    const res = await backend.civicPinAct(act.entry.idPath);
    if (res.dag) state.dagSummary = res.dag;
    if (res.frame) {
      const fr = res.frame;
      if (Array.isArray(fr.mints)) state.mints = fr.mints;
      if (fr.plan) state.projectionPlan = fr.plan;
      if (Array.isArray(fr.portals)) state.planPortals = fr.portals;
      if (Array.isArray(fr.containers)) state.workspaceContainers = fr.containers;
      if (typeof fr.totalActiveMints === "number") state.totalActiveMints = fr.totalActiveMints;
      if (typeof fr.totalWorkspaceMints === "number") state.totalWorkspaceMints = fr.totalWorkspaceMints;
      if (typeof fr.totalWorkspaceWireBytes === "number") state.totalWorkspaceWireBytes = fr.totalWorkspaceWireBytes;
    }
    setReaderOpen(false);
    await setContainerStack(res.baseSpecs || [], "force", { resetFlight: true, skipVisitEmit: true });
    renderBreadcrumbs();
    renderDagPanel();
    renderPopulatedBasesAndResources();
    renderMintList();
    renderInspector();
    drawOverlay();
    showToast(`Pinned & flew to ${act.entry.idPath} in #camSphere ✓`, 4000);
  } catch (err) {
    showToast(`Pin to sky error: ${err.message || err}`, 4500);
  }
}

// ---------------------------------------------------------------------------
// Bootstrap & Global Hotkeys (`Ctrl/Cmd+K`)
// ---------------------------------------------------------------------------

export async function refreshCivicStatus() {
  try {
    // Support `?atlas=<manifestOrCatalogUrl>` OR `window.__AESA_CONFIG__.defaultAtlasUrl`
    // in static browser-worker mode so the `uk` Law Atlas portal appears by default on live sites!
    const params = new URLSearchParams(window.location.search);
    const cfg = (typeof window !== "undefined" && window.__AESA_CONFIG__) || {};
    const atlasParam = params.get("atlas");
    const targetAtlasUrl =
      atlasParam === "off" || atlasParam === "none"
        ? ""
        : (atlasParam || cfg.defaultAtlasUrl || "");
    let st;
    if (backend.isWorker && targetAtlasUrl) {
      const hudBtn = document.getElementById("hudCivicBtn");
      if (hudBtn && !civicState.available) hudBtn.textContent = "⚖ Law Atlas (loading…)";
      st = await backend.civicLoadAtlas(targetAtlasUrl);
    } else {
      st = await backend.civicStatus();
    }
    civicState.available = Boolean(st?.available);
    civicState.status = st;

    const hudBtn = document.getElementById("hudCivicBtn");
    if (hudBtn) {
      if (civicState.available && st.totals) {
        hudBtn.textContent = `⚖ Law Atlas (${st.totals.xmlActs.toLocaleString()})`;
        hudBtn.classList.add("emerald");
      } else {
        hudBtn.textContent = "⚖ Law Atlas";
      }
    }
    // In static worker mode with an active atlas URL, reload the active sky frame once hydrated
    // so the `uk` portal and populated bases appear immediately without a manual refresh!
    if (backend.isWorker && targetAtlasUrl && civicState.available) {
      await setContainerStack(state.baseSpecs || [], "force", { resetFlight: false, skipVisitEmit: true });
    }
  } catch {
    civicState.available = false;
    const hudBtn = document.getElementById("hudCivicBtn");
    if (hudBtn) hudBtn.textContent = "⚖ Law Atlas";
  }
}

export function initCivicAtlasUi() {
  document.getElementById("hudCivicBtn")?.addEventListener("click", () => toggleCivicPalette());
  document.getElementById("civicPaletteCloseBtn")?.addEventListener("click", () => setPaletteOpen(false));
  document.getElementById("civicReaderCloseBtn")?.addEventListener("click", () => setReaderOpen(false));
  document.getElementById("civicReaderSearchBtn")?.addEventListener("click", () => setPaletteOpen(true));
  document.getElementById("civicPinSkyBtn")?.addEventListener("click", handlePinCurrentActToSky);
  document.getElementById("civicPopoutBtn")?.addEventListener("click", handlePopoutCurrentAct);

  // Modular floating HUD box toggles (Nav / Doc / Crypto / Edges) + Auto-fly Sync Sky toggle
  document.getElementById("civicToggleNavBtn")?.addEventListener("click", () => toggleHudBox("nav"));
  document.getElementById("civicToggleDocBtn")?.addEventListener("click", () => toggleHudBox("doc"));
  document.getElementById("civicToggleCryptoBtn")?.addEventListener("click", () => toggleHudBox("crypto"));
  document.getElementById("civicToggleEdgesBtn")?.addEventListener("click", () => toggleHudBox("edges"));
  document.getElementById("civicSyncSkyBtn")?.addEventListener("click", () => toggleSyncSkyOnRead());
  document.querySelectorAll("[data-hide-box]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.getAttribute("data-hide-box");
      if (key) toggleHudBox(key, false);
    });
  });
  document.querySelectorAll("[data-shade-box]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.getAttribute("data-shade-box");
      if (key) toggleHudBoxShade(key);
    });
  });
  for (const [key, boxId] of [
    ["nav", "civicBoxNav"],
    ["doc", "civicBoxDoc"],
    ["crypto", "civicBoxCrypto"],
    ["edges", "civicBoxEdges"],
  ]) {
    const boxEl = document.getElementById(boxId);
    const headEl = boxEl?.querySelector(".civic-box-head");
    makeFloatingBoxDraggable(boxEl, headEl, () => toggleHudBoxShade(key));
  }
  window.addEventListener("aesa:civic-progress", (ev) => {
    if (!civicState.loadingActId) return;
    civicState.loadingLastDetail = ev?.detail || null;
    updateCivicLoadingDisplay();
  });
  syncHudBoxVisibility();

  // Subtle hover-anchored contextual search pill bindings
  const hoverPill = document.getElementById("skyHoverSearch");
  const hoverInput = document.getElementById("skyHoverInput");
  hoverInput?.addEventListener("input", () => {
    clearTimeout(civicState.hoverSearchTimer);
    civicState.hoverSearchTimer = setTimeout(runSkyHoverSearch, 70);
  });
  hoverInput?.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      hoverInput.blur();
      hoverPill?.classList.remove("open");
    } else if (e.key === "Enter") {
      const first = document.querySelector("#skyHoverResults .sky-hover-hit");
      if (first) first.click();
    }
  });
  hoverPill?.addEventListener("mouseleave", () => {
    if (document.activeElement !== hoverInput) {
      updateSkyHoverSearch(null, 0, 0);
    }
  });
  hoverPill?.addEventListener("wheel", (e) => e.stopPropagation(), { passive: true });

  document.getElementById("civicBackBtn")?.addEventListener("click", () => {
    const prev = civicState.historyStack.pop();
    if (prev) openCivicAct(prev.actIdPath, prev.sectionUri, false);
  });

  document.getElementById("civicModeActsBtn")?.addEventListener("click", () => setPaletteMode("acts"));
  document.getElementById("civicModeFulltextBtn")?.addEventListener("click", () => setPaletteMode("fulltext"));

  const palOverlay = document.getElementById("civicPaletteOverlay");
  window.addEventListener("aesa:open-civic-act", (ev) => {
    const idPath = ev?.detail?.idPath;
    if (idPath) openCivicAct(idPath);
  });
  palOverlay?.addEventListener("click", (e) => {
    if (e.target === palOverlay) setPaletteOpen(false);
  });
  palOverlay?.addEventListener("wheel", (e) => {
    e.stopPropagation();
  }, { passive: true });

  // Capture scroll wheel ONLY inside individual floating HUD boxes, leaving void pass-through to #camSphere!
  document.querySelectorAll(".civic-hud-box, .civic-hud-topbar").forEach((box) => {
    box.addEventListener("wheel", (e) => {
      e.stopPropagation();
    }, { passive: true });
  });

  const palInput = document.getElementById("civicPaletteInput");
  palInput?.addEventListener("input", () => {
    clearTimeout(civicState.searchTimer);
    civicState.searchTimer = setTimeout(runPaletteQuery, civicState.paletteMode === "fulltext" ? 180 : 60);
  });
  palInput?.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (civicState.paletteResults.length > 0) {
        civicState.paletteIdx = (civicState.paletteIdx + 1) % civicState.paletteResults.length;
        renderPaletteResults();
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (civicState.paletteResults.length > 0) {
        civicState.paletteIdx =
          (civicState.paletteIdx - 1 + civicState.paletteResults.length) % civicState.paletteResults.length;
        renderPaletteResults();
      }
    } else if (e.key === "Enter") {
      e.preventDefault();
      activatePaletteIndex(civicState.paletteIdx);
    } else if (e.key === "Escape") {
      e.preventDefault();
      setPaletteOpen(false);
    }
  });

  document.getElementById("civicPaletteYear")?.addEventListener("change", () => runPaletteQuery());

  document.getElementById("civicOutlineFilter")?.addEventListener("input", (e) => {
    civicState.outlineFilter = e.target.value || "";
    renderReaderOutline();
  });

  // Global Cmd/Ctrl+K shortcut
  window.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && (e.key === "k" || e.key === "K")) {
      e.preventDefault();
      toggleCivicPalette();
      return;
    }
    if (e.key === "Escape" && isCivicOverlayOpen()) {
      e.preventDefault();
      closeCivicOverlays();
    }
  });

  refreshCivicStatus();
}
