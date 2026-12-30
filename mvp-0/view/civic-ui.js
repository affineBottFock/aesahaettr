// Shared search palette and structured reader. Typeahead reads mounted indexes
// only. Tab-only queries stay on this side of both viewer transports.

import { backend, listLocalCollections, localCollection, searchLocalCollections } from "./backend.js";
import { civicDocument, documentForMint } from './civic-document.js';
import {
  createReadingSession,
  escHtml,
  formatSectionMarkdown,
  headerLinksHtml,
  outlineHtml,
  provenanceHtml,
  relationsHtml,
  safeHttpUrl,
  sourceLink,
  windowHtml,
} from './structured-reader.js';
import { baseSpecsKey, isPrefixOf, showToast, state } from "./state.js";
import {
  centerCameraOnMint,
  drawOverlay,
  isBaseDocumentOverlayOpen,
  renderBreadcrumbs,
  renderDagPanel,
  renderInspector,
  renderMintList,
  renderPopulatedBasesAndResources,
  selectMint,
  setContainerStack,
  toggleBaseDocumentOverlay,
} from "./ui.js";

const reader = createReadingSession();
let closeLocalCheck;
function clearLocalCheck() {
  closeLocalCheck?.();
  closeLocalCheck = null;
  const button = document.getElementById('readerCheckLocal');
  if (button) { button.hidden = true; button.onclick = null; }
}
const civicState = {
  available: false,
  paletteOpen: false,
  readerOpen: false,
  paletteMode: 'all',
  collection: '',
  querySeq: 0,
  paletteResults: [],
  paletteIdx: 0,
  searchTimer: null,
  pendingRead: null,
  hudVisible: { nav: true, doc: true, crypto: true, edges: true },
  hudShaded: { nav: false, doc: false, crypto: false, edges: false },
  worldlinesBeforeReader: null, // restores user's worldline preference when closing reader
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
  outlineFilter: "",
  expandedGroups: new Set(),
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

export function isCivicOverlayOpen() {
  return civicState.paletteOpen || civicState.readerOpen;
}

export function isCivicPaletteOpen() {
  return civicState.paletteOpen;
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
    const input = document.getElementById('civicPaletteInput');
    // Only an explicit scope click can leave Tab only. Don't replay text that
    // was entered before an atlas became available, even across reader changes.
    if (civicState.paletteMode !== 'sky') input.value = '';
    document.getElementById('civicPaletteYear').value = '';
    setPaletteMode(civicState.paletteMode === 'sky' ? 'sky' : 'all');
    input.select();
  } else {
    clearPaletteResults();
  }
}

export function toggleCivicPalette() {
  setPaletteOpen(!civicState.paletteOpen);
}

function updateCollectionPicker() {
  const picker = document.getElementById('civicPaletteCollection');
  const { available, paletteMode: mode, collection } = civicState;
  const names = listLocalCollections();
  const local = names.length ? '<optgroup label="In this tab">' + names.map(name =>
    `<option value="local:${escHtml(name)}">${escHtml(name)}</option>`).join('') + '</optgroup>' : '';
  const atlas = available ? '<optgroup label="UK legislation"><option value="acts">UK titles</option><option value="fulltext">UK clauses</option></optgroup>' : '';
  document.getElementById('civicCollectionWrap').hidden = !local && !atlas;
  picker.innerHTML = local || atlas ? '<option value="">Filter by source…</option>' + local + atlas : '';
  picker.value = collection ? `local:${collection}` : mode === 'acts' || mode === 'fulltext' ? mode : '';
}

function setPaletteMode(mode, collection = '') {
  civicState.paletteMode = mode;
  civicState.collection = collection;
  updateCollectionPicker();
  updatePaletteControls();
  document.getElementById('civicPaletteInput').focus();
  runPaletteQuery();
}

function updatePaletteControls() {
  const { paletteMode: mode, available } = civicState;
  for (const [key, id] of [['all', 'All'], ['sky', 'Sky']]) {
    const button = document.getElementById(`civicMode${id}Btn`);
    button.classList.toggle('active', key === mode);
    button.setAttribute('aria-pressed', String(key === mode));
  }
  const input = document.getElementById('civicPaletteInput');
  input.placeholder = { acts: 'UK title, year:2020..2026 or ukpga/1998/42…', fulltext: 'Search UK clauses…' }[mode]
    ?? 'Title, author, passage, base or star…';
  const atlas = available && mode !== 'sky';
  const showYear = atlas && (mode === 'acts' || mode === 'fulltext');
  document.getElementById('civicPaletteYearWrap').style.display = showYear ? 'flex' : 'none';
  if (!showYear) document.getElementById('civicPaletteYear').value = '';
  const more = document.getElementById('civicSearchMoreBtn');
  more.hidden = !atlas;
  more.disabled = !input.value.trim();
  const privacy = !available ? 'Tab only · No atlas available' : mode === 'sky'
    ? 'Tab only · No atlas lookup' + (backend.isWorker ? '' : ' · All and UK scopes send this query to the viewer server')
    : (backend.isWorker ? 'Queries stay in this tab' : 'Typing sends your query to the viewer server · Choose Tab only for private searches')
      + (mode === 'acts' ? ' · Use type:uksi or an ID with Search more to load a title index'
        : ' · Search more may load UK indexes or selected slices');
  document.getElementById('civicPalettePrivacy').textContent = privacy;
}

function clearPaletteResults() {
  clearTimeout(civicState.searchTimer);
  civicState.querySeq++;
  civicState.paletteResults = [];
  civicState.paletteIdx = 0;
  document.getElementById('civicPaletteResults').innerHTML = '';
  document.getElementById('civicPaletteMeta').textContent = '';
}

// Use the workspace summaries even for unopened bases. Only the active frame
// has individual stars; structured stars are already covered by their source.
function skyMatches(q, { scope, documentId, collection, limit = 35, onError } = {}) {
  const preferred = (civicState.readerOpen && reader.current?.doc.location?.baseSpecs) || state.baseSpecs;
  const hits = searchLocalCollections(q, { preferred, scope, documentId, collection, limit, onError })
    .map(h => ({ ...h, title: h.ref.title, badge: h.ref.badge, kind: 'document' }));
  if (documentId || collection) return hits;
  const needle = q.toLowerCase();
  const matches = text => text?.toLowerCase().includes(needle);
  for (const { baseSpecs, label } of state.workspaceContainers ?? []) {
    if (!baseSpecs?.length || !matches(label)) continue;
    if (scope && (baseSpecs.length <= scope.length || !isPrefixOf(scope, baseSpecs))) continue;
    hits.push({ kind: 'base', title: label, badge: 'Base', baseSpecs, rank: 1 });
  }
  if (!scope && needle) {
    for (const mint of state.mints ?? []) {
      if (mint.isVisit || mint.civicIdPath || mint.structuredDocument || !matches(mint.label)) continue;
      hits.push({ kind: 'star', title: mint.label, badge: 'Star', id: mint.id, rank: 1 });
    }
  }
  return scope ? mergeMatches(q, hits, limit) : hits;
}

// Give each source a turn before truncation. Within those results promote
// literal matches over loose matches, never comparing BM25 to adapter ranks.
function mergeMatches(q, items, limit = 35) {
  const fold = text => String(text ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
  const needle = fold(q);
  const groups = new Map();
  for (const item of items) {
    const { act, doc, snippet } = item.hit ?? {};
    const source = item.kind + ':' + (item.ref?.collection ?? act?.type ?? doc?.actIdPath.split('/')[0] ?? '');
    const title = fold(item.title ?? act?.title ?? doc?.sectionTitle);
    const exact = title === needle || fold(act?.idPath ?? doc?.canonicalUri) === needle;
    const literal = !item.hit || title.includes(needle) || fold(snippet).includes(needle);
    const priority = exact && needle ? 0 : literal ? 1 : 2;
    if (!groups.has(source)) groups.set(source, []);
    groups.get(source).push({ item, priority });
  }
  const entries = [];
  for (const group of groups.values()) {
    group.sort((a, b) => a.priority - b.priority || (a.item.rank ?? 0) - (b.item.rank ?? 0));
    group.slice(0, limit).forEach((entry, index) => entries.push({ ...entry, index }));
  }
  return entries.sort((a, b) => a.index - b.index || a.priority - b.priority).slice(0, limit)
    .sort((a, b) => a.priority - b.priority).map(entry => entry.item);
}

async function runPaletteQuery(deeper = false) {
  if (!civicState.paletteOpen) return;
  clearPaletteResults();
  const { querySeq, paletteMode: mode, available } = civicState;
  const meta = document.getElementById('civicPaletteMeta');
  const q = document.getElementById('civicPaletteInput').value.trim();
  const year = document.getElementById('civicPaletteYear').value.trim();
  const more = document.getElementById('civicSearchMoreBtn');
  const local = mode === 'all' || mode === 'sky';
  const atlas = available && mode !== 'sky';
  const { collection } = civicState;
  const coverage = local ? [collection || 'Mounted documents & headers, base names, current star labels'] : [];
  const hits = local ? skyMatches(q, { collection, onError: name => coverage.push(`${name} unavailable`) }) : [];
  const show = status => {
    meta.textContent = [`${civicState.paletteResults.length} shown`, ...coverage, status].filter(Boolean).join(' · ');
    renderPaletteResults(status);
  };
  civicState.paletteResults = mergeMatches(q, hits);
  const invalidYear = year && !/^\d{4}$/.test(year);
  more.disabled = !q || !!invalidYear || deeper;
  if (!atlas || invalidYear || (!q && mode !== 'acts')) {
    show(!atlas ? '' : invalidYear ? 'Enter a four-digit UK year' : mode === 'all' ? 'Type to search mounted sources' : 'Type to search loaded UK indexes');
    return;
  }
  show(deeper ? 'Loading additional UK material…' : 'Searching loaded UK indexes…');
  const params = { q, mode, ...(year ? { yearMin: Number(year), yearMax: Number(year) } : {}) };
  try {
    let titles, clauses, requestedTitles;
    if (deeper) {
      // Only this click may hydrate indexes. Retain the direct hits in case
      // a running Node process predates the mounted-only search endpoint.
      const type = (q.match(/\btype:([a-z]+)\b/i) ?? q.match(/^([a-z]{2,6})\//i))?.[1].toLowerCase();
      const text = q.replace(/\b(?:type:[a-z]+|year:\d{4}(?:\.\.\d{4})?)\b/gi, ' ').trim();
      requestedTitles = mode === 'acts' || !text;
      const limit = backend.isWorker ? 1 : 35;
      try {
        if (requestedTitles) titles = await backend.civicSearch({ ...params, limit });
        else clauses = await backend.civicFulltext({ q: text, type, year: year || q.match(/\byear:(\d{4})\b/i)?.[1], limit });
      } catch {
        coverage.push('Additional UK material unavailable');
      }
      if (querySeq !== civicState.querySeq) return;
    }
    let res;
    try {
      res = await backend.civicSearchMounted(params);
    } catch (err) {
      if (querySeq !== civicState.querySeq) return;
      if (backend.isWorker || err.status !== 404) throw err;
      if (!deeper) {
        show('Older viewer server. Use Search more for UK results or restart npm run view for live search.');
        return;
      }
      if (mode === 'all' && !requestedTitles) {
        try { titles = await backend.civicSearch({ ...params, limit: 35 }); }
        catch { coverage.push('UK title lookup failed'); }
      }
      if (!titles && !clauses) throw err;
      const range = q.match(/\byear:(\d{4})(?:\.\.(\d{4}))?\b/i);
      const from = Number(year || range?.[1] || 0), to = Number(year || range?.[2] || range?.[1] || 9999);
      res = {
        acts: mode === 'fulltext' ? [] : titles?.hits ?? [],
        sections: (clauses?.hits ?? []).filter(({ doc }) => !year && !range ||
          (doc.year >= Math.min(from, to) && doc.year <= Math.max(from, to))),
        searchedCorpora: titles?.searchedCorpora ?? [], searchedSlices: clauses?.searchedSlices ?? [],
      };
      coverage.push('Direct results only · Restart npm run view for live UK search');
    }
    if (querySeq !== civicState.querySeq) return;
    if (mode !== 'fulltext') coverage.push(`UK titles: ${res.searchedCorpora.join(', ') || 'none loaded'}`);
    if (mode !== 'acts') coverage.push(`UK text: ${res.searchedSlices.length} indexed slices`);
    if (res.failedCorpora?.length) coverage.push(`Unavailable: ${res.failedCorpora.join(', ')}`);
    const selected = civicState.paletteIdx ? civicState.paletteResults[civicState.paletteIdx] : null;
    civicState.paletteResults = mergeMatches(q, [...hits,
      ...res.acts.map(hit => ({ kind: 'act', hit })),
      ...res.sections.map(hit => ({ kind: 'section', hit })),
    ]);
    civicState.paletteIdx = Math.max(0, civicState.paletteResults.indexOf(selected));
    show();
  } catch {
    if (querySeq === civicState.querySeq) show('UK search unavailable');
  } finally {
    if (querySeq === civicState.querySeq) more.disabled = !q;
  }
}

function renderPaletteResults(status) {
  const listEl = document.getElementById("civicPaletteResults");
  if (!listEl) return;
  if (civicState.paletteResults.length === 0) {
    listEl.innerHTML = `<div class="civic-empty">${escHtml(status || 'No matches in the material searched.')}</div>`;
    return;
  }

  listEl.innerHTML = civicState.paletteResults
    .map((item, idx) => {
      const active = idx === civicState.paletteIdx ? " active" : "";
      if (item.kind !== 'act' && item.kind !== 'section') {
        return `<div class="civic-pal-item${active}" data-idx="${idx}">
          <div class="civic-pal-row"><span class="civic-pal-title">${escHtml(item.title)}</span>
            <span class="civic-pill${item.ref?.metadataOnly ? '' : ' ok'}">${escHtml(item.sources?.join(' + ') || item.ref?.collection || 'Workspace')} · ${escHtml(item.badge)}</span></div>
          ${item.detail ? `<div class="civic-pal-sub">${escHtml(item.detail)}</div>` : ''}
          ${item.snippet ? `<div class="civic-pal-snippet">${escHtml(item.snippet)}</div>` : ''}</div>`;
      }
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
              <span>UK title index · ${a.year}</span>
              ${item.hit.matchedTerms?.length ? `<span>· matched ${escHtml(item.hit.matchedTerms.join(', '))}</span>` : ''}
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
              <span class="civic-pill cyan">UK clause · BM25 ${item.hit.score}</span>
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
  await openMatch(item);
}

async function openMatch(item) {
  if (item.kind === 'act') return openCivicAct(item.hit.act.idPath);
  if (item.kind === 'section') return openCivicAct(item.hit.doc.actIdPath, item.hit.doc.canonicalUri);
  if (item.kind === 'document') return openStructuredDocument(item.ref, item.target);
  if (civicState.readerOpen) setReaderOpen(false);
  if (item.kind === 'star') return selectMint(item.id);
  await setContainerStack(item.baseSpecs, 'force', { resetFlight: true, skipVisitEmit: true });
}

// ---------------------------------------------------------------------------
// 3-Column Civic Statute Reader
// ---------------------------------------------------------------------------

function setReaderOpen(open) {
  const el = document.getElementById("civicReaderOverlay");
  if (!el) return;
  const wasOpen = civicState.readerOpen;
  civicState.readerOpen = open;
  let needsRedraw = false;
  const worldlineChk = document.getElementById("chkWorldline");
  if (open && !wasOpen) {
    if (isBaseDocumentOverlayOpen?.()) toggleBaseDocumentOverlay?.(false);
    if (worldlineChk) {
      civicState.worldlinesBeforeReader = worldlineChk.checked;
      if (!worldlineChk.checked) {
        worldlineChk.checked = true;
        needsRedraw = true;
      }
    }
  } else if (!open && wasOpen) {
    if (worldlineChk && civicState.worldlinesBeforeReader !== null) {
      if (worldlineChk.checked !== civicState.worldlinesBeforeReader) {
        worldlineChk.checked = civicState.worldlinesBeforeReader;
        needsRedraw = true;
      }
    }
    civicState.worldlinesBeforeReader = null;
  }
  if (!open) {
    clearLocalCheck();
    civicState.loadingLastDetail?.cancel?.();
    reader.cancel();
    civicState.loadingSeq++;
    civicState.pendingRead = null;
    stopCivicLoadingIndicator();
  }
  el.classList.toggle("open", open);
  el.setAttribute("aria-hidden", open ? "false" : "true");
  if (!open && state.highlightedCivicActId) {
    state.highlightedCivicActId = null;
    needsRedraw = true;
  }
  if (needsRedraw) drawOverlay();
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
        const pending = civicState.pendingRead;
        if (pending) openStructuredDocument(pending.ref, pending.target, pending.push);
      });
    }
    return;
  }

  if (!idPath) return;
  const d = civicState.loadingLastDetail;
  let stageText = civicState.pendingRead?.ref.loading || `Loading ${idPath}…`;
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
        stageText = `Connecting to ${d.cancel ? 'peers' : 'archive'} for ${d.label}…`;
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
      ${d?.cancel ? '<button type="button" class="btn small" id="itemCancel">Cancel</button>' : ''}
    </div>`;
    if (d?.cancel) document.getElementById('itemCancel').onclick = d.cancel;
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
  civicState.expandedGroups.clear();
  if (filterInp) filterInp.value = "";
  if (titleEl) titleEl.textContent = `Loading ${idPath}…`;
  if (metaEl) metaEl.textContent = civicState.pendingRead?.ref.loading || 'Loading document…';
  if (pinBtn) pinBtn.disabled = true;
  const save = document.getElementById('readerSaveItem');
  if (save) save.hidden = true;
  if (listEl) listEl.innerHTML = "";
  if (provEl) provEl.innerHTML = `<div class="civic-muted">Loading provenance…</div>`;
  if (graphEl) graphEl.innerHTML = `<div class="civic-muted">Loading relationships…</div>`;
  document.getElementById('civicContentLabel').textContent = 'Document';
  if (state.highlightedCivicActId) {
    state.highlightedCivicActId = null;
    drawOverlay();
  }

  if (civicState.navPreLoadShaded === null) {
    civicState.navPreLoadShaded = Boolean(civicState.hudShaded.nav);
  }
  civicState.hudShaded.nav = true;
  syncHudBoxVisibility();
}

export function openCivicAct(idPath, targetSectionUri = null, pushHistory = true) {
  return openStructuredDocument(civicDocument(idPath), targetSectionUri, pushHistory);
}

export async function openStructuredDocument(ref, target = null, push = true) {
  clearLocalCheck();
  if (civicState.pendingRead?.ref.id !== ref.id) civicState.loadingLastDetail?.cancel?.();
  const seq = ++civicState.loadingSeq;
  const idPath = ref.remote ? ref.title : ref.label || ref.id;
  civicState.pendingRead = { ref, target, push };
  try {
    setReaderOpen(true);
    civicState.hudVisible.doc = true;
    civicState.hudShaded.doc = false;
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

    const remote = ref.remote;
    const page = await reader.open(ref, target, push);
    if (remote) window.dispatchEvent(new Event('aesa:item-loaded'));
    if (!page || civicState.loadingSeq !== seq) return;
    stopCivicLoadingIndicator();
    civicState.pendingRead = null;
    const { doc, sections } = page;
    civicState.hudShaded.nav = sections.length ? Boolean(civicState.navPreLoadShaded) : true;
    civicState.navPreLoadShaded = null;
    renderReaderHeader();
    renderReaderOutline();
    renderReaderProvenance();
    syncHudBoxVisibility();
    if (civicState.syncSkyOnRead && doc.location?.baseSpecs?.length) {
      syncSkyToDocument(ref, doc.location.baseSpecs);
    }
    const bodyEl = document.getElementById('civicReaderBody');
    if (sections.length) {
      await loadAndRenderSectionWindow(page.target);
    } else if (bodyEl) {
      bodyEl.innerHTML = `<div class="civic-empty"><strong>${escHtml(doc.title)}</strong> ${escHtml(doc.emptyMessage || 'No readable content.')}<br/><br/>
        ${sourceLink(doc.source, doc.source?.action)}</div>`;
    }
  } catch (err) {
    if (civicState.loadingSeq !== seq) return;
    const msg = err?.message || String(err);
    if (civicState.loadingTickTimer) {
      clearInterval(civicState.loadingTickTimer);
      civicState.loadingTickTimer = null;
    }
    updateCivicLoadingDisplay(msg);
    showToast(`Reader error: ${msg}`, 4500);
  }
}

function renderReaderHeader() {
  const { doc } = reader.current;
  const el = id => document.getElementById(id);
  el('civicActTitle').textContent = doc.title;
  const check = el('readerCheckLocal');
  if (check && doc.checkLocal) {
    check.hidden = false;
    check.onclick = async () => {
      try {
        const { showLocalCheck } = await import('./sky-inquiry.js');
        if (reader.current?.doc !== doc || !civicState.readerOpen || civicState.pendingRead) return;
        closeLocalCheck?.();
        closeLocalCheck = showLocalCheck(doc.checkLocal());
      } catch (err) { showToast(`Cannot start local check: ${err.message}`, 4500); }
    };
  }
  const save = el('readerSaveItem');
  if (save) {
    const item = reader.current.ref.roomItem;
    save.hidden = !item;
    save.onclick = item ? () => window.dispatchEvent(new CustomEvent('aesa:save-item', { detail: item })) : null;
  }
  const metaEl = el('civicActMeta');
  if (metaEl) {
    const links = headerLinksHtml(doc);
    metaEl.innerHTML = [escHtml(doc.meta ?? ''), links].filter(Boolean).join(' · ');
  }
  el('civicContentLabel').textContent = doc.contentLabel ?? 'Document';
  el('civicProvenanceLabel').textContent = doc.provenanceLabel ?? 'Provenance';
  el('civicRelationsLabel').textContent = doc.relationsLabel ?? 'Relationships';
  el('civicOutlineFilter').placeholder = doc.outlinePlaceholder ?? 'Filter outline…';
  el('civicBackBtn').style.display = reader.canGoBack ? 'inline-flex' : 'none';
  el('civicPinSkyBtn').disabled = !doc.pin;
  el('civicPinSkyBtn').hidden = !doc.pin && !doc.pinTitle;
  el('civicPinSkyBtn').title = doc.pinTitle || 'Pin this document in the sky';
  el('civicSyncSkyBtn').hidden = !doc.location;
  el('civicSyncSkyBtn').title = doc.syncTitle || 'Follow the document in the sky';
  el('civicReaderSearchBtn').hidden = !doc.search && !reader.current.ref.collection;
  el('civicPopoutBtn').title = doc.popoutHint || 'Open document in external tab';
}

function syncOutlineActive(scrollIntoView = false) {
  const listEl = document.getElementById('civicOutlineList');
  const page = reader.current;
  if (!listEl || !page) return;
  const target = page.target;
  const activeSec = page.sections.find(s => s.id === target);
  if (activeSec?.group && !listEl.querySelector(`.civic-outline-item[data-uri="${CSS.escape(target)}"]`)) {
    civicState.expandedGroups.add(activeSec.group);
    renderReaderOutline();
  }
  listEl.querySelectorAll('.civic-outline-item').forEach(n => {
    n.classList.toggle('active', n.getAttribute('data-uri') === target);
  });
  listEl.querySelectorAll('.civic-outline-part').forEach(n => {
    n.classList.toggle('active', Boolean(activeSec?.group && n.getAttribute('data-group') === activeSec.group));
  });
  listEl.querySelectorAll('.civic-outline-group').forEach(g => {
    const part = g.querySelector('.civic-outline-part');
    g.classList.toggle('has-active', Boolean(activeSec?.group && part?.getAttribute('data-group') === activeSec.group));
  });
  if (scrollIntoView) {
    const activeBtn = listEl.querySelector('.civic-outline-item.active') || listEl.querySelector('.civic-outline-part.active');
    if (activeBtn) activeBtn.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
}

function focusVisibleSection(uri, bodyEl) {
  if (!uri || !reader.current) return;
  const focused = reader.focus(uri);
  if (!focused) return;
  bodyEl.querySelectorAll('.civic-clause').forEach(el => {
    el.classList.toggle('focused', el.getAttribute('data-uri') === focused);
  });
  syncOutlineActive(true);
}

function renderReaderOutline() {
  const listEl = document.getElementById('civicOutlineList');
  if (!listEl || !reader.current || civicState.pendingRead) return;
  listEl.innerHTML = outlineHtml(reader.current, civicState.outlineFilter, civicState.expandedGroups);

  listEl.querySelectorAll(".civic-outline-toggle").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const group = btn.getAttribute("data-group-toggle");
      if (!group) return;
      if (civicState.expandedGroups.has(group)) civicState.expandedGroups.delete(group);
      else civicState.expandedGroups.add(group);
      renderReaderOutline();
    });
  });

  listEl.querySelectorAll(".civic-outline-part").forEach((btn) => {
    btn.addEventListener("click", () => {
      const group = btn.getAttribute("data-group");
      const uri = btn.getAttribute("data-uri");
      if (group) {
        civicState.expandedGroups.clear();
        civicState.expandedGroups.add(group);
        renderReaderOutline();
      }
      if (uri) loadAndRenderSectionWindow(uri);
    });
  });

  listEl.querySelectorAll(".civic-outline-item").forEach((btn) => {
    btn.addEventListener("click", () => {
      const uri = btn.getAttribute("data-uri");
      if (uri) loadAndRenderSectionWindow(uri);
    });
  });
}

/**
 * Render the selected section and its neighbors without materializing the whole document.
 */
async function loadAndRenderSectionWindow(targetUri) {
  const bodyEl = document.getElementById('civicReaderBody');
  if (!bodyEl || civicState.pendingRead || !civicState.readerOpen) return;
  const page = reader.current;
  const { doc, sections } = page;
  let result;
  try {
    result = await reader.window(targetUri);
  } catch (err) {
    if (reader.current !== page || !civicState.readerOpen || civicState.pendingRead) return;
    bodyEl.innerHTML = `<div class="civic-empty">${escHtml(err.message || err)} <button class="btn small" id="civicRetryLoadBtn">Retry</button></div>`;
    document.getElementById('civicRetryLoadBtn')?.addEventListener('click', () => loadAndRenderSectionWindow(targetUri));
    return;
  }
  if (!result || reader.current !== page || !civicState.readerOpen) return;
  const { start: windowStart, end: windowEnd } = result;
  const activeSec = sections.find(s => s.id === page.target);
  if (activeSec?.group && !civicState.expandedGroups.has(activeSec.group)) {
    civicState.expandedGroups.clear();
    civicState.expandedGroups.add(activeSec.group);
    renderReaderOutline();
  }
  syncOutlineActive(true);
  bodyEl.innerHTML = windowHtml(page, result);

  // Clicking any visible clause/page focuses it and syncs the outline box.
  bodyEl.querySelectorAll('.civic-clause').forEach((article) => {
    article.addEventListener('click', (e) => {
      if (e.target.closest('button, a, input, select')) return;
      const sel = window.getSelection?.();
      if (sel && sel.type === 'Range' && sel.toString().trim().length > 0) return;
      const uri = article.getAttribute('data-uri');
      if (uri) focusVisibleSection(uri, bodyEl);
    });
  });

  // Bind window paging, citation jumps & surgical receipt export
  document.getElementById("civicPrevWinBtn")?.addEventListener("click", () => {
    const prevIdx = Math.max(0, windowStart - 8);
    loadAndRenderSectionWindow(sections[prevIdx].id);
  });
  document.getElementById("civicNextWinBtn")?.addEventListener("click", () => {
    const nextIdx = Math.min(sections.length - 1, windowEnd);
    loadAndRenderSectionWindow(sections[nextIdx].id);
  });

  bodyEl.querySelectorAll(".civic-cite-chip").forEach((btn) => {
    btn.addEventListener("click", () => {
      const targetAct = btn.getAttribute("data-act");
      if (targetAct && doc.related) openStructuredDocument(doc.related(targetAct));
    });
  });

  bodyEl.querySelectorAll(".civic-receipt-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const uri = btn.getAttribute("data-uri");
      if (!uri) return;
      try {
        const res = await doc.receipt(uri);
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
  const { doc } = reader.current;
  if (!provEl || !graphEl) return;
  provEl.innerHTML = provenanceHtml(doc);
  graphEl.innerHTML = relationsHtml(doc);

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
        if (doc.related) openStructuredDocument(doc.related(target));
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
    const doc = reader.current?.doc;
    const supported = !doc || key === 'doc' || (key === 'nav' && (reader.current.sections.length || doc.emptyOutline)) ||
      (key === 'crypto' && (doc.provenance?.length || doc.source)) || (key === 'edges' && doc.relations?.length);
    const toggle = document.getElementById(btnId);
    if (toggle) toggle.hidden = !supported;
    const visible = Boolean(supported && civicState.hudVisible[key]);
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
  const rightStack = document.querySelector?.(".civic-hud-right-stack");
  if (rightStack) {
    const anyRightVisible =
      !document.getElementById("civicBoxCrypto")?.classList?.contains?.("is-hidden") ||
      !document.getElementById("civicBoxEdges")?.classList?.contains?.("is-hidden");
    rightStack.classList?.toggle?.("is-empty", !anyRightVisible);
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
      ? "Auto-fly #camSphere to document being read: ON"
      : "Auto-fly #camSphere to document being read: OFF",
    2200,
  );
  const page = reader.current;
  if (civicState.syncSkyOnRead && page?.doc.location?.baseSpecs?.length) {
    syncSkyToDocument(page.ref, page.doc.location.baseSpecs);
  }
}

async function syncSkyToDocument(ref, baseSpecs) {
  try {
    const idPath = ref.label || ref.id;
    const targetKey = baseSpecsKey(baseSpecs);
    const currentKey = baseSpecsKey(state.baseSpecs);
    // A document opened in place can keep the exact camera pose. Back to
    // another membership still follows the saved route when Sync Sky is on.
    if (currentKey === targetKey && ref.preserveCamera) return;
    if (currentKey !== targetKey) {
      await setContainerStack(baseSpecs, false, {
        resetFlight: true,
        skipVisitEmit: true,
        portalTransit: false,
      });
    }
    if (!civicState.readerOpen || reader.current?.ref !== ref || civicState.pendingRead) return;
    // Cancel any leftover portal transit animation so it cannot drift the star off-center
    if (state.flyAnimRafId) {
      cancelAnimationFrame(state.flyAnimRafId);
      state.flyAnimRafId = null;
    }
    const star = state.mints.find(m => documentForMint(m)?.id === ref.id);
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
    state.highlightedCivicActId = reader.current.doc.location.id ?? null;
    drawOverlay();
  } catch {
    // Non-fatal: reading succeeds even if sky navigation fails
  }
}

function toggleHudBox(key, forceVal = null) {
  civicState.hudVisible[key] = forceVal === null ? !civicState.hudVisible[key] : Boolean(forceVal);
  syncHudBoxVisibility();
}

function renderPopoutSectionHtml(doc, section, content) {
  const body = content?.text != null
    ? `<p class="sec-p" style="white-space:pre-wrap">${escHtml(content.text)}</p>`
    : formatSectionMarkdown(content?.markdown, doc.inlineMarkers);
  const notes = (content?.notes ?? []).map(note =>
    `<div class="sec-note"><span class="amend">${escHtml(note.type)}</span> ${escHtml(note.text.slice(0, 260))}${note.text.length > 260 ? '…' : ''}</div>`
  ).join('');
  return `<section class="sec" data-uri="${escHtml(section.id)}" id="s-${escHtml(section.id)}">
    <header class="sec-head">
      <span class="sec-num">${escHtml(section.label)}</span>
      ${section.title ? `<span class="sec-title">${escHtml(section.title)}</span>` : ''}
    </header>
    <div class="sec-body">${body}</div>
    ${notes ? `<div class="sec-notes">${notes}</div>` : ''}
  </section>`;
}

async function handlePopoutCurrentAct() {
  if (!reader.current || civicState.pendingRead) return;
  const { doc, ref, sections, target } = reader.current;
  const title = escHtml(doc.title || ref.id);
  const unit = doc.unit || 'sections';

  // Open synchronously inside the click gesture so pop-up blockers allow the tab.
  const win = window.open("", "_blank");
  if (!win) {
    showToast("Pop-out blocked by browser — allow pop-ups for this site to open in a new tab.", 4000);
    return;
  }

  const startIdx = Math.max(0, sections.findIndex(s => s.id === target));
  const initialCount = Math.min(sections.length, Math.max(40, startIdx + 20));
  const linksHtml = headerLinksHtml(doc);
  const metaHtml = [escHtml(doc.popoutMeta ?? doc.meta ?? ''), linksHtml].filter(Boolean).join(' · ');

  // Build chapter / group TOC anchors if the document has named groups.
  const seenGroups = new Set();
  const tocItems = [];
  for (let i = 0; i < sections.length; i++) {
    const s = sections[i];
    if (s.group && !seenGroups.has(s.group)) {
      seenGroups.add(s.group);
      tocItems.push({ index: i, label: s.group, id: s.id });
    }
  }
  const tocHtml = tocItems.length > 1
    ? `<details class="toc"><summary>Contents (${tocItems.length})</summary><ol>${tocItems.map(
        t => `<li><button type="button" class="toc-jump" data-idx="${t.index}">${escHtml(t.label)}</button></li>`
      ).join('')}</ol></details>`
    : '';

  const shellHtml = `<!DOCTYPE html>
<html lang="en" data-theme="dark" data-cols="1"><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${title} — Æsahættr ${escHtml(doc.popoutTitle || 'Reader')}</title>
<style>
  :root {
    --bg: #050608;
    --bg-bar: rgba(5, 6, 8, 0.90);
    --fg: #e7e8e3;
    --fg-strong: #f7f7f4;
    --muted: #9a9f9c;
    --accent: #8adacf;
    --rule: rgba(236, 236, 231, 0.12);
    --subtle: rgba(236, 236, 231, 0.04);
    --thumb: rgba(236, 236, 231, 0.18);
  }
  html[data-theme="light"] {
    --bg: #f8f6f1;
    --bg-bar: rgba(248, 246, 241, 0.92);
    --fg: #1d1e1c;
    --fg-strong: #0e0f0e;
    --muted: #666863;
    --accent: #0f6b60;
    --rule: rgba(29, 30, 28, 0.12);
    --subtle: rgba(29, 30, 28, 0.04);
    --thumb: rgba(29, 30, 28, 0.20);
  }
  * { box-sizing: border-box; scrollbar-width: thin; scrollbar-color: var(--thumb) transparent; }
  body {
    margin: 0;
    background: var(--bg);
    color: var(--fg);
    font: 16px/1.72 Georgia, "Iowan Old Style", "Palatino Linotype", ui-serif, serif;
    transition: background 160ms ease, color 160ms ease;
  }
  .topbar {
    position: sticky;
    top: 0;
    z-index: 10;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 8px 20px;
    background: var(--bg-bar);
    backdrop-filter: blur(8px);
    -webkit-backdrop-filter: blur(8px);
    border-bottom: 1px solid var(--rule);
    font: 12px/1.4 system-ui, -apple-system, sans-serif;
  }
  .topbar-title { color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .topbar-controls { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
  .ctl {
    background: transparent;
    color: var(--muted);
    border: 1px solid var(--rule);
    border-radius: 5px;
    padding: 4px 9px;
    font: 11.5px/1.2 system-ui, -apple-system, sans-serif;
    cursor: pointer;
  }
  .ctl:hover, .ctl[aria-pressed="true"] { color: var(--fg-strong); border-color: var(--accent); }
  main {
    max-width: 68ch;
    margin: 0 auto;
    padding: 36px 24px 80px;
  }
  html[data-cols="2"] main { max-width: min(132ch, 94vw); }
  h1 {
    font: 600 28px/1.22 Georgia, ui-serif, serif;
    color: var(--fg-strong);
    margin: 0 0 8px;
    letter-spacing: -0.015em;
  }
  .meta {
    font: 12px/1.55 ui-monospace, SFMono-Regular, Menlo, monospace;
    color: var(--muted);
    padding-bottom: 16px;
    margin-bottom: 24px;
    border-bottom: 1px solid var(--rule);
  }
  .meta a, a.civic-head-link, a.doc-link {
    color: var(--accent);
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  .intro {
    padding: 10px 14px;
    border-left: 2px solid var(--accent);
    background: var(--subtle);
    color: var(--muted);
    font-style: italic;
    margin-bottom: 24px;
  }
  .toc {
    margin: 0 0 24px;
    padding: 8px 0 12px;
    border-bottom: 1px solid var(--rule);
    font: 13px/1.5 system-ui, -apple-system, sans-serif;
  }
  .toc summary { cursor: pointer; color: var(--muted); font-weight: 600; }
  .toc ol {
    margin: 10px 0 0;
    padding-left: 20px;
    columns: 2;
    column-gap: 24px;
  }
  .toc li { break-inside: avoid; margin: 2px 0; }
  .toc-jump {
    background: none;
    border: 0;
    padding: 2px 0;
    color: var(--fg);
    font: inherit;
    text-align: left;
    cursor: pointer;
  }
  .toc-jump:hover { color: var(--accent); text-decoration: underline; }
  #content { }
  html[data-cols="2"] #content {
    column-count: 2;
    column-gap: 48px;
    column-rule: 1px solid var(--rule);
  }
  @media (max-width: 900px) {
    html[data-cols="2"] #content { column-count: 1; }
    .toc ol { columns: 1; }
  }
  .sec {
    padding: 14px 0 20px;
    border-bottom: 1px solid var(--rule);
    break-inside: avoid-column;
  }
  .sec:last-child { border-bottom: none; }
  .sec-head {
    display: flex;
    align-items: baseline;
    gap: 10px;
    margin-bottom: 8px;
    font-family: system-ui, -apple-system, sans-serif;
  }
  .sec-num {
    font: 600 11px/1 ui-monospace, SFMono-Regular, Menlo, monospace;
    color: var(--accent);
    letter-spacing: 0.03em;
    text-transform: uppercase;
  }
  .sec-title { font-size: 14px; font-weight: 600; color: var(--fg-strong); }
  .sec-body p, .civic-sec-p { margin: 0 0 0.85em; }
  .sec-body h3, .sec-body h4, .civic-sec-h {
    font-family: system-ui, -apple-system, sans-serif;
    color: var(--fg-strong);
    margin: 1em 0 0.4em;
  }
  .civic-sec-quote {
    margin: 0.7em 0;
    padding: 6px 14px;
    border-left: 2px solid var(--accent);
    color: var(--muted);
  }
  .civic-amend-tag, .amend {
    font: 700 10px ui-monospace, monospace;
    color: #d97706;
    background: rgba(217, 119, 6, 0.14);
    padding: 1px 4px;
    border-radius: 3px;
  }
  .sec-notes {
    margin-top: 10px;
    padding: 8px 12px;
    background: var(--subtle);
    border-radius: 4px;
    font: 12px/1.5 system-ui, -apple-system, sans-serif;
    color: var(--muted);
  }
  .pager {
    margin-top: 28px;
    padding-top: 16px;
    border-top: 1px solid var(--rule);
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 10px;
    font: 12.5px system-ui, -apple-system, sans-serif;
    color: var(--muted);
  }
</style></head><body>
  <div class="topbar">
    <div class="topbar-title">${title} · <span id="progressCount">0 / ${sections.length} ${escHtml(unit)}</span></div>
    <div class="topbar-controls">
      <button type="button" class="ctl" id="themeBtn" aria-pressed="false" title="Switch dark / light theme">☀ Light</button>
      <button type="button" class="ctl" id="colsBtn" aria-pressed="false" title="Toggle 2-column book layout">⫴ 2-Column</button>
    </div>
  </div>
  <main>
    <h1>${title}</h1>
    <div class="meta">${metaHtml}</div>
    ${doc.introduction ? `<div class="intro">${escHtml(doc.introduction)}</div>` : ''}
    ${tocHtml}
    <div id="content"></div>
    <div class="pager" id="pager">
      <span id="pagerStatus">Loading ${escHtml(unit)}…</span>
      <button type="button" class="ctl" id="loadMoreBtn" hidden>Load next 40 ${escHtml(unit)}</button>
      <button type="button" class="ctl" id="loadAllBtn" hidden>Load entire document (${sections.length})</button>
    </div>
  </main>
</body></html>`;

  win.document.open();
  win.document.write(shellHtml);
  win.document.close();

  const contentEl = win.document.getElementById('content');
  const progressEl = win.document.getElementById('progressCount');
  const pagerStatus = win.document.getElementById('pagerStatus');
  const loadMoreBtn = win.document.getElementById('loadMoreBtn');
  const loadAllBtn = win.document.getElementById('loadAllBtn');
  const themeBtn = win.document.getElementById('themeBtn');
  const colsBtn = win.document.getElementById('colsBtn');

  try {
    const savedTheme = localStorage.getItem('aesa:popoutTheme');
    if (savedTheme === 'light') {
      win.document.documentElement.dataset.theme = 'light';
      themeBtn.setAttribute('aria-pressed', 'true');
      themeBtn.textContent = '☾ Dark';
    }
    const savedCols = localStorage.getItem('aesa:popoutCols');
    if (savedCols === '2') {
      win.document.documentElement.dataset.cols = '2';
      colsBtn.setAttribute('aria-pressed', 'true');
    }
  } catch {}

  themeBtn.addEventListener('click', () => {
    const next = win.document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
    win.document.documentElement.dataset.theme = next;
    themeBtn.setAttribute('aria-pressed', next === 'light' ? 'true' : 'false');
    themeBtn.textContent = next === 'light' ? '☾ Dark' : '☀ Light';
    try { localStorage.setItem('aesa:popoutTheme', next); } catch {}
  });

  colsBtn.addEventListener('click', () => {
    const next = win.document.documentElement.dataset.cols === '2' ? '1' : '2';
    win.document.documentElement.dataset.cols = next;
    colsBtn.setAttribute('aria-pressed', next === '2' ? 'true' : 'false');
    try { localStorage.setItem('aesa:popoutCols', next); } catch {}
  });

  let rendered = 0;
  let loading = false;

  const updatePager = () => {
    if (win.closed) return;
    progressEl.textContent = `${rendered} / ${sections.length} ${unit}`;
    const remaining = sections.length - rendered;
    if (remaining <= 0) {
      pagerStatus.textContent = `End of document · ${sections.length} ${unit}`;
      loadMoreBtn.hidden = true;
      loadAllBtn.hidden = true;
    } else {
      pagerStatus.textContent = `${rendered} of ${sections.length} ${unit} loaded`;
      loadMoreBtn.hidden = false;
      loadMoreBtn.textContent = `Load next ${Math.min(60, remaining)} ${unit}`;
      loadAllBtn.hidden = false;
      loadAllBtn.textContent = `Load all remaining (${remaining})`;
    }
  };

  async function appendUntil(targetCount) {
    if (loading || win.closed) return;
    const goal = Math.min(sections.length, targetCount);
    if (goal <= rendered) { updatePager(); return; }
    loading = true;
    loadMoreBtn.disabled = true;
    loadAllBtn.disabled = true;
    try {
      while (rendered < goal && !win.closed) {
        const batchEnd = Math.min(goal, rendered + 30);
        const batch = await Promise.all(
          sections.slice(rendered, batchEnd).map(async section => ({
            section,
            content: await section.read(),
          }))
        );
        if (win.closed) return;
        const frag = win.document.createElement('div');
        frag.innerHTML = batch.map(({ section, content }) => renderPopoutSectionHtml(doc, section, content)).join('');
        while (frag.firstChild) contentEl.appendChild(frag.firstChild);
        rendered = batchEnd;
        updatePager();
        // Yield a frame on large "Load all" runs so the tab stays responsive.
        if (rendered < goal) await new Promise(r => setTimeout(r, 0));
      }
    } catch (err) {
      if (!win.closed) pagerStatus.textContent = `Error loading ${unit}: ${err?.message || err}`;
    } finally {
      loading = false;
      if (!win.closed) {
        loadMoreBtn.disabled = false;
        loadAllBtn.disabled = false;
        updatePager();
      }
    }
  }

  loadMoreBtn.addEventListener('click', () => appendUntil(rendered + 60));
  loadAllBtn.addEventListener('click', () => appendUntil(sections.length));

  win.document.querySelectorAll('.toc-jump').forEach(btn => {
    btn.addEventListener('click', async () => {
      const idx = Number(btn.getAttribute('data-idx'));
      if (!Number.isFinite(idx)) return;
      if (idx >= rendered) await appendUntil(idx + 30);
      const id = sections[idx]?.id;
      const el = id && win.document.getElementById(`s-${id}`);
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  });

  showToast(`Opened ${doc.title || ref.label || ref.id} in reading tab ✓`, 3000);
  await appendUntil(initialCount);
  if (target && !win.closed) {
    const activeEl = win.document.getElementById(`s-${target}`);
    if (activeEl) activeEl.scrollIntoView({ block: 'start', behavior: 'instant' });
  }
}

// ---------------------------------------------------------------------------
// Subtle Hover-Anchored In-Sky Contextual Search Pill
// ---------------------------------------------------------------------------

let hoverHideTimer = null;

function hideHoverSearch() {
  clearTimeout(hoverHideTimer);
  clearTimeout(civicState.hoverSearchTimer);
  civicState.hoverScope = null;
  const pill = document.getElementById('skyHoverSearch');
  pill.classList.remove('open');
  pill.setAttribute('aria-hidden', 'true');
  document.getElementById('skyHoverResults').innerHTML = '';
  document.getElementById('skyHoverInput').value = '';
}

export function updateSkyHoverSearch(target, screenX, screenY) {
  const pill = document.getElementById("skyHoverSearch");
  const inputEl = document.getElementById("skyHoverInput");
  const resEl = document.getElementById("skyHoverResults");
  if (!pill || !inputEl || !resEl) return;

  // Keep pill pinned while user is actively typing or hovering over the pill itself
  if (pill.matches(":hover") || document.activeElement === inputEl) return;

  if (!target) {
    clearTimeout(hoverHideTimer);
    hoverHideTimer = setTimeout(() => {
      if (!pill.matches(":hover") && document.activeElement !== inputEl) {
        hideHoverSearch();
      }
    }, 260);
    return;
  }

  clearTimeout(hoverHideTimer);

  const scope = deriveHoverScope(target);
  if (!scope) return hideHoverSearch();
  const changed = !pill.classList.contains('open') || civicState.hoverScope?.key !== scope.key;
  civicState.hoverScope = scope;
  inputEl.setAttribute('aria-label', `Search ${scope.label}`);
  inputEl.placeholder = !scope.bases && !backend.isWorker ? `Viewer server · ${scope.placeholder}` : scope.placeholder;
  if (changed) {
    const credit = target.portal && scope.bases?.length === 1 && localCollection(scope.bases[0].label)?.credit;
    document.getElementById('skyHoverCredit').innerHTML = sourceLink(credit);
    resEl.innerHTML = "";
    inputEl.value = "";
  }

  // Anchor slightly offset from the hovered portal/star, clamped inside stage bounds
  const stage = document.getElementById("stage");
  const sw = stage ? stage.clientWidth : window.innerWidth;
  const sh = stage ? stage.clientHeight : window.innerHeight;
  const left = Math.min(Math.max(12, screenX + 20), Math.max(12, sw - 260));
  const top = Math.min(Math.max(54, screenY + 8), Math.max(54, sh - 120));
  pill.style.left = `${Math.round(left)}px`;
  pill.style.top = `${Math.round(top)}px`;
  pill.classList.add("open");
  pill.setAttribute("aria-hidden", "false");
}

function deriveHoverScope(target) {
  const ref = target.mint?.structuredDocument;
  const scope = target.portal?.childSpecs ?? target.mint?.baseSpecs;
  if (scope?.length && scope[0].label !== 'uk') {
    // Only offer the pill for a mounted collection or a base with searchable children.
    if (!listLocalCollections().includes(scope[0].label) && !(state.workspaceContainers ?? [])
      .some(c => c.baseSpecs.length > scope.length && isPrefixOf(scope, c.baseSpecs))) return null;
    const label = ref?.title || scope.at(-1).label || target.portal?.fullLabel;
    return { key: `sky:${baseSpecsKey(scope)}:${ref?.id ?? ''}`, bases: scope, documentId: ref?.id, label,
      placeholder: `Search ${label}…` };
  }
  if (!civicState.available) return null;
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
    let hits;
    if (scope.bases) {
      hits = skyMatches(q, { scope: scope.bases, documentId: scope.documentId, limit: 8 });
    } else {
      const res = await backend.civicSearchMounted({ q, mode: 'acts', limit: 8, xmlOnly: true,
        type: scope.type, yearMin: scope.yearMin, yearMax: scope.yearMax });
      if (scope.key !== civicState.hoverScope?.key || inputEl.value.trim() !== q) return;
      if (!res.searchedCorpora.length) {
        resEl.innerHTML = '<div class="civic-muted">No loaded title index here. Use Search more in the palette.</div>';
        return;
      }
      hits = res.acts.sort((a, b) => b.score - a.score).slice(0, 8)
        .map(hit => ({ kind: 'act', hit, title: hit.act.title, badge: hit.act.idPath }));
    }
    if (hits.length === 0) {
      resEl.innerHTML = `<div class="civic-muted" style="padding:6px;font-size:11px;">No matches in ${escHtml(scope.label)}</div>`;
      return;
    }
    resEl.innerHTML = hits
      .map(
        (h) => `
      <button type="button" class="sky-hover-hit">
        <span class="sky-hover-hit-id">${escHtml(h.badge)}</span>
        <span class="sky-hover-hit-title">${escHtml(h.title)}${h.target ? ` · ${escHtml(h.detail)}` : ''}</span>
      </button>`,
      )
      .join("");
    resEl.querySelectorAll('.sky-hover-hit').forEach((btn, i) => {
      btn.addEventListener('click', () => {
        hideHoverSearch();
        openMatch(hits[i]);
      });
    });
  } catch {
    // Ignore transient errors
  }
}

async function handlePinCurrentActToSky() {
  const page = reader.current;
  if (!page?.doc.pin || civicState.pendingRead) return;
  try {
    const res = await page.doc.pin();
    if (res.dag) state.dagSummary = res.dag;
    // Keep the outgoing frame intact until setContainerStack captures it.
    setReaderOpen(false);
    await setContainerStack(res.baseSpecs || [], "force", { resetFlight: true, skipVisitEmit: true });
    renderBreadcrumbs();
    renderDagPanel();
    renderPopulatedBasesAndResources();
    renderMintList();
    renderInspector();
    drawOverlay();
    showToast(`Pinned & flew to ${page.ref.label || page.ref.id} in #camSphere ✓`, 4000);
  } catch (err) {
    showToast(`Pin to sky error: ${err.message || err}`, 4500);
  }
}

// ---------------------------------------------------------------------------
// Bootstrap & Global Hotkeys (`Ctrl/Cmd+K`)
// ---------------------------------------------------------------------------

export async function refreshCivicStatus() {
  const wasAvailable = civicState.available;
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
      if (hudBtn && !civicState.available) hudBtn.title = "Search (loading atlas…)";
      st = await backend.civicLoadAtlas(targetAtlasUrl);
    } else {
      st = await backend.civicStatus();
    }
    civicState.available = Boolean(st?.available);

    const hudBtn = document.getElementById("hudCivicBtn");
    if (hudBtn) {
      hudBtn.textContent = "⌕ Search";
      hudBtn.title =
        civicState.available && st.totals
          ? `Search (${st.totals.xmlActs.toLocaleString()} indexed statutes · Ctrl/Cmd+K)`
          : "Search (Ctrl/Cmd+K)";
    }
    // In static worker mode with an active atlas URL, reload the active sky frame once hydrated
    // so the `uk` portal and populated bases appear immediately without a manual refresh!
    if (backend.isWorker && targetAtlasUrl && civicState.available) {
      await setContainerStack(state.baseSpecs || [], "force", { resetFlight: false, skipVisitEmit: true });
    }
  } catch {
    civicState.available = false;
    const hudBtn = document.getElementById("hudCivicBtn");
    if (hudBtn) {
      hudBtn.textContent = "⌕ Search";
      hudBtn.title = "Search (Ctrl/Cmd+K)";
    }
  }
  // A newly available atlas must not pick up a pending local debounce or
  // a year edit for text entered before the viewer-server notice was visible.
  if (civicState.paletteOpen && wasAvailable !== civicState.available) {
    const hasQuery = document.getElementById('civicPaletteInput').value.trim();
    setPaletteMode(hasQuery || civicState.paletteMode === 'sky' ? 'sky' : 'all', civicState.collection);
  } else {
    updatePaletteControls();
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
  window.addEventListener('aesa:item-progress', ({ detail }) => {
    if (civicState.pendingRead?.ref.id !== detail.id) return;
    civicState.loadingLastDetail = { ...detail, phase: 'download' };
    if (!detail.loaded) updateCivicLoadingDisplay();
  });
  window.addEventListener("aesa:civic-progress", (ev) => {
    if (!civicState.loadingActId || !civicState.pendingRead?.ref.loading) return;
    civicState.loadingLastDetail = ev?.detail || null;
    updateCivicLoadingDisplay();
  });
  syncHudBoxVisibility();

  // Subtle hover-anchored contextual search pill bindings
  const hoverPill = document.getElementById("skyHoverSearch");
  const hoverInput = document.getElementById("skyHoverInput");
  hoverInput?.addEventListener("input", () => {
    clearTimeout(civicState.hoverSearchTimer);
    document.getElementById('skyHoverResults').innerHTML = '';
    civicState.hoverSearchTimer = setTimeout(runSkyHoverSearch, 100);
  });
  hoverInput?.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      hoverInput.blur();
      hideHoverSearch();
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
    const prev = reader.back();
    if (prev) openStructuredDocument(prev.ref, prev.target, false);
  });

  window.addEventListener('aesa:workspace-changing', () => {
    if (civicState.paletteOpen) setPaletteOpen(false);
    hideHoverSearch();
  });
  window.addEventListener('aesa:collection-removed', ({ detail: name }) => {
    if (civicState.paletteOpen) setPaletteOpen(false);
    hideHoverSearch();
    const active = civicState.pendingRead?.ref ?? reader.current?.ref;
    if (civicState.readerOpen && active?.collection === name) setReaderOpen(false);
    reader.forgetCollection(name);
    document.getElementById('civicBackBtn').style.display = reader.canGoBack ? 'inline-flex' : 'none';
  });
  window.addEventListener('aesa:collection-mounted', () => {
    if (civicState.paletteOpen) updateCollectionPicker();
  });
  document.getElementById('civicPaletteCollection')?.addEventListener('change', e => {
    const value = e.target.value;
    if (value.startsWith('local:')) setPaletteMode('sky', value.slice(6));
    else if (value === 'acts' || value === 'fulltext') setPaletteMode(value);
    else setPaletteMode(civicState.paletteMode === 'sky' ? 'sky' : 'all');
  });
  document.getElementById('civicModeAllBtn')?.addEventListener('click', () => setPaletteMode('all'));
  document.getElementById('civicSearchMoreBtn')?.addEventListener('click', () => {
    document.getElementById('civicPaletteInput').focus();
    runPaletteQuery(true);
  });
  document.getElementById('civicModeSkyBtn')?.addEventListener('click', () => setPaletteMode('sky'));

  const palOverlay = document.getElementById("civicPaletteOverlay");
  window.addEventListener('aesa:open-document', ev => openStructuredDocument(ev.detail));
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
  document.querySelectorAll(".civic-hud-box, .civic-hud-topbar, .civic-hud-toggles").forEach((box) => {
    box.addEventListener("wheel", (e) => {
      e.stopPropagation();
    }, { passive: true });
  });

  const palInput = document.getElementById("civicPaletteInput");
  const scheduleQuery = () => {
    clearPaletteResults();
    document.getElementById('civicSearchMoreBtn').disabled = !palInput.value.trim();
    civicState.searchTimer = setTimeout(runPaletteQuery, civicState.paletteMode === 'acts' ? 60 : 160);
  };
  palInput?.addEventListener('input', scheduleQuery);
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
      e.stopPropagation();
      setPaletteOpen(false);
    }
  });

  document.getElementById('civicPaletteYear')?.addEventListener('input', scheduleQuery);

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
