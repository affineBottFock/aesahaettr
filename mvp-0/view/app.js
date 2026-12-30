// Æsahættr Viewer Entry Point: Event Listeners, Pointer/Wheel/Keyboard Ergonomics & Bootstrap

import { backend } from "./backend.js";
import { initSwarmControls, notifySwarmLocalMint } from "./swarm-ui.js";
import { initCivicAtlasUi, isCivicOverlayOpen, isCivicPaletteOpen, openStructuredDocument, updateSkyHoverSearch } from "./civic-ui.js";
import { documentForMint } from './civic-document.js';
import {
  defaultCamQuat,
  qFromAxisAngle,
  qMul,
  quatLookAt,
} from "./lorentz.js";
import {
  drawMinimap,
  pointInPoly,
  renderMain,
  scheduleFullRender,
  screenToWorld,
  worldToScreen,
} from "./render2d.js";
import {
  buildSphereBackdrop,
  getMintVecFor3D,
  project3D,
} from "./render3d.js";
import {
  aimCameraAtDir,
  applyFrame,
  complexToS2,
  dom,
  fmtC,
  getMintDrawCoord,
  passesActiveLens,
  resetSkyLorentz,
  rotateSkyCamera,
  showToast,
  state,
} from "./state.js";
import {
  applyPruferLens,
  attemptLineageAscent,
  attemptLineageDescent,
  centerCameraOnMint,
  copyRecomposedBaseDocument,
  downloadRecomposedBaseDocument,
  drawOverlay,
  ensureSelectedMintRays,
  findCrosshairTarget,
  fitViewportToMints,
  frameActiveSkyConstellation,
  flyHyperbolic,
  flyThroughPortalSmooth,
  flyToMintSmooth,
  handleBatchFileDrop,
  handleFileIngest,
  handleFindLocalMinibrot,
  handleHashFileToPointer,
  handleMint,
  handleOmniSubmit,
  handleBrokerDiscover,
  handlePeerSyncPull,
  handleReplay,
  handleUrlIngest,
  handleWasmVerifyFrame,
  handleWasmVerifySelected,
  isBaseDocumentOverlayOpen,
  keepLockedTargetCentered,
  navigateBackBaseDocument,
  refreshGroove,
  renderBreadcrumbs,
  renderDagPanel,
  renderGroovePanel,
  renderInspector,
  renderMintList,
  renderPopulatedBasesAndResources,
  resize,
  selectMint,
  setContainerStack,
  setCutProfile,
  setViewMode,
  startLoadingLoop,
  stepFramePage,
  stopLoadingLoop,
  switchWorkspace,
  toggleBaseDocumentMinimized,
  toggleBaseDocumentOverlay,
  toggleBaseDocumentRawMode,
  toggleBlackSky,
  toggleDrawer,
  toggleMinimalMode,
  updateSkyLineage,
  toggleWorldlines,
  updateHud,
} from "./ui.js";

// ---------------------------------------------------------------------------
// Hit-testing helper for click, dblclick & hover label reveal
// ---------------------------------------------------------------------------

function hitTestMint(sx, sy, maxDist = 16) {
  let best = null;
  let bestD = maxDist;
  if (state.viewMode === "2d") {
    for (const m of state.mints) {
      const pt = getMintDrawCoord(m);
      const [mx, my] = worldToScreen(pt.re, pt.im);
      const d = Math.hypot(mx - sx, my - sy);
      if (d < bestD) { bestD = d; best = m; }
    }
  } else {
    for (const m of state.mints) {
      const vec = getMintVecFor3D(m);
      const p = project3D(vec);
      if (!p) continue;
      const d = Math.hypot(p.sx - sx, p.sy - sy);
      if (d < bestD) { bestD = d; best = m; }
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// Tabs & Header / Mode Controls
// ---------------------------------------------------------------------------

function selectInspectorTab(name) {
  document.querySelectorAll(".tabs button").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === name);
  });
  document.querySelectorAll(".tab-pane").forEach((pane) => {
    pane.classList.toggle("active", pane.id === `tab-${name}`);
  });
  document.getElementById("inspectorDrawer").scrollTop = 0;
}

document.querySelectorAll(".tabs button").forEach((btn) => {
  btn.addEventListener("click", () => selectInspectorTab(btn.dataset.tab));
});

document.getElementById("mode2dBtn").addEventListener("click", () => setViewMode("2d"));
document.getElementById("modeSkyBtn").addEventListener("click", () => setViewMode("sky"));
document.getElementById("modeBallBtn").addEventListener("click", () => setViewMode("ball"));
document.getElementById("modeHopfBtn").addEventListener("click", () => setViewMode("hopf"));
document.querySelectorAll("#hudModes [data-view-mode]").forEach((btn) => {
  btn.addEventListener("click", () => setViewMode(btn.dataset.viewMode));
});
document.getElementById("toggleDrawerBtn").addEventListener("click", toggleDrawer);
document.getElementById("hudMinimalBtn").addEventListener("click", () => toggleMinimalMode());
document.getElementById("hudBlackSkyBtn").addEventListener("click", () => toggleBlackSky());
document.getElementById("blackSkyChk").addEventListener("change", (e) => toggleBlackSky(e.target.checked));
document.getElementById("flipControlsChk").addEventListener("change", (e) => {
  state.flipControls = e.target.checked;
  showToast(state.flipControls ? "Controls flipped (inverted look/pan)" : "Controls normal");
});
document.getElementById("chkOmniBar").addEventListener("change", (e) => {
  document.getElementById('omniBar').classList.toggle('lineage-only', !e.target.checked);
});
document.getElementById("chkTelemetry").addEventListener("change", (e) => {
  document.getElementById("hud").style.display = e.target.checked ? "block" : "none";
});

// ---------------------------------------------------------------------------
// Pointer Controls (2D Pan/Zoom, 3D Quaternion Drag, Hover Reveal & Fly-to-Mint)
// ---------------------------------------------------------------------------

dom.stage.addEventListener("mousedown", (e) => {
  if (
    e.target.closest(".omni-bar") ||
    e.target.closest(".hud-top") ||
    e.target.closest(".info-popover") ||
    e.target.closest(".minimap-box") ||
    e.target.closest(".doc-overlay") ||
    e.target.closest(".civic-palette-overlay") ||
    e.target.closest(".civic-hud-box") ||
    e.target.closest(".civic-hud-topbar") ||
    e.target.closest(".sky-hover-search")
  ) return;
  dom.stage.focus();
  state.dragging = true;
  state.dragStartX = e.clientX;
  state.dragStartY = e.clientY;
  state.dragLastX = e.clientX;
  state.dragLastY = e.clientY;
  state.dragCamRe = state.camRe;
  state.dragCamIm = state.camIm;
});

window.addEventListener("mousemove", (e) => {
  const rect = dom.stage.getBoundingClientRect();
  const inStage =
    e.clientX >= rect.left && e.clientX <= rect.right &&
    e.clientY >= rect.top && e.clientY <= rect.bottom;

  if (state.viewMode === "2d" && inStage) {
    const [re, im] = screenToWorld(e.clientX - rect.left, e.clientY - rect.top);
    document.getElementById("hudCursor").textContent = fmtC(re, im, 6);
  }

  if (!state.dragging) {
    if (state.theatre) return;
    // Hover-to-reveal decluttered mint labels + subtle contextual hover search pill
    if (
      inStage &&
      !e.target.closest(".omni-bar") &&
      !e.target.closest(".hud-top") &&
      !e.target.closest(".minimap-box") &&
      !e.target.closest(".doc-overlay") &&
      !e.target.closest(".civic-palette-overlay") &&
      !e.target.closest(".civic-hud-box") &&
      !e.target.closest(".civic-hud-topbar") &&
      !e.target.closest(".sky-hover-search")
    ) {
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const hit = hitTestMint(sx, sy, 14);
      const nextId = hit ? hit.id : null;
      if (nextId !== state.hoveredMintId) {
        state.hoveredMintId = nextId;
        drawOverlay();
      }
      if (hit?.civicIdPath || hit?.structuredDocument?.collection) {
        updateSkyHoverSearch({ kind: "mint", mint: hit }, sx, sy);
      } else {
        let hitPortal = null;
        if (state.viewMode !== "hopf") {
          for (const vp of state.visiblePortals) {
            if (Math.hypot(vp.sx - sx, vp.sy - sy) <= vp.rPx + 6) {
              hitPortal = vp;
              break;
            }
          }
        }
        if (hitPortal) {
          updateSkyHoverSearch({ kind: "portal", portal: hitPortal.portal }, hitPortal.sx, hitPortal.sy);
        } else {
          updateSkyHoverSearch(null, 0, 0);
        }
      }
    } else {
      if (state.hoveredMintId !== null) {
        state.hoveredMintId = null;
        drawOverlay();
      }
      if (!e.target.closest(".sky-hover-search")) {
        updateSkyHoverSearch(null, 0, 0);
      }
    }
    return;
  }

  if (state.viewMode !== "2d") {
    const ddx = e.clientX - state.dragLastX;
    const ddy = e.clientY - state.dragLastY;
    state.dragLastX = e.clientX;
    state.dragLastY = e.clientY;
    const flip = state.flipControls ? -1 : 1;
    const sign = (state.viewMode === "sky" ? -1 : 1) * flip;
    const qYaw = qFromAxisAngle(0, 1, 0, sign * ddx * 0.0065);
    const qPitch = qFromAxisAngle(1, 0, 0, sign * ddy * 0.0065);
    const dq = qMul(qPitch, qYaw);
    if (state.viewMode === "sky") {
      rotateSkyCamera(dq);
    } else {
      state.camQuat = qMul(dq, state.camQuat);
    }
    drawOverlay();
    updateHud();
    return;
  }

  const dx = e.clientX - state.dragStartX;
  const dy = e.clientY - state.dragStartY;
  const w = dom.stage.clientWidth;
  const h = dom.stage.clientHeight;
  const halfH = (state.camHalfW * h) / w;
  state.highPrecReStr = null;
  state.highPrecImStr = null;
  state.camRe = state.dragCamRe - (dx / w) * 2 * state.camHalfW;
  state.camIm = state.dragCamIm + (dy / h) * 2 * halfH;
  renderMain(true, updateHud);
  drawOverlay();
  scheduleFullRender(updateHud);
});

window.addEventListener("mouseup", () => {
  if (state.dragging) {
    state.dragging = false;
    if (state.viewMode === "2d") scheduleFullRender(updateHud);
  }
});

// Wheel zoom (proportional to deltaY so trackpads & mice both feel smooth!)
dom.stage.addEventListener("wheel", (e) => {
  if (
    e.target.closest(".omni-bar") ||
    e.target.closest(".minimap-box") ||
    e.target.closest(".doc-overlay") ||
    e.target.closest(".civic-palette-overlay") ||
    e.target.closest(".civic-hud-box") ||
    e.target.closest(".civic-hud-topbar") ||
    e.target.closest(".sky-hover-search")
  ) return;
  e.preventDefault();
  if (state.viewMode === "sky") {
    // Normalize pixel vs line wheel deltas for buttery smooth trackpad & mouse-wheel flight
    const norm = e.deltaMode === 1 ? e.deltaY * 28 : e.deltaY;
    const mag = Math.min(0.42, Math.max(0.05, Math.abs(norm) * 0.0024));
    const stepRho = e.deltaY < 0 ? mag : -mag;
    if (state.theatre) state.theatre.zoom(stepRho);
    else flyHyperbolic(stepRho, e.ctrlKey);
    return;
  }
  if (state.viewMode !== "2d") {
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    state.ballScale = Math.max(0.18, Math.min(0.95, state.ballScale * factor));
    drawOverlay();
    return;
  }
  const rect = dom.stage.getBoundingClientRect();
  const sx = e.clientX - rect.left;
  const sy = e.clientY - rect.top;
  const [wx, wy] = screenToWorld(sx, sy);
  const factor = e.deltaY < 0 ? 0.72 : 1.38;
  state.camHalfW = Math.max(1e-15, Math.min(4.5, state.camHalfW * factor));
  if (state.lockedTargetId) {
    keepLockedTargetCentered();
  } else if (state.highPrecReStr === null) {
    const w = dom.stage.clientWidth;
    const h = dom.stage.clientHeight;
    const halfH = (state.camHalfW * h) / w;
    state.camRe = wx - (sx / w - 0.5) * 2 * state.camHalfW;
    state.camIm = wy + (sy / h - 0.5) * 2 * halfH;
  }
  renderMain(true, updateHud);
  drawOverlay();
  scheduleFullRender(updateHud);
}, { passive: false });

// Click mint OR child container portal
dom.stage.addEventListener("click", (e) => {
  if (
    e.target.closest(".omni-bar") ||
    e.target.closest(".hud-top") ||
    e.target.closest(".info-popover") ||
    e.target.closest(".minimap-box") ||
    e.target.closest(".doc-overlay") ||
    e.target.closest(".civic-palette-overlay") ||
    e.target.closest(".civic-hud-box") ||
    e.target.closest(".civic-hud-topbar") ||
    e.target.closest(".sky-hover-search")
  ) return;
  if (Math.hypot(e.clientX - state.dragStartX, e.clientY - state.dragStartY) > 4) return;
  const rect = dom.stage.getBoundingClientRect();
  const sx = e.clientX - rect.left;
  const sy = e.clientY - rect.top;

  if (state.theatre) {
    if (e.pointerType !== 'touch') state.theatre.pick(sx, sy, e.shiftKey);
    return;
  }
  if (state.viewMode === 'sky' && state.inquiry?.pick(sx, sy, e.shiftKey)) return;
  const best = hitTestMint(sx, sy, 16);
  if (best) {
    // Don't move an in-place document away from the pointer between the
    // first click and the double-click that opens it.
    selectMint(best.id, { center: !best.structuredDocument?.preserveCamera });
    return;
  }

  if (state.viewMode !== "hopf") {
    for (const vp of state.visiblePortals) {
      if (Math.hypot(vp.sx - sx, vp.sy - sy) <= vp.rPx) {
        flyThroughPortalSmooth(vp.portal);
        return;
      }
    }
  }
});

// Double-click any mint to smoothly fly toward it in #camSphere (or zoom in 2D)
dom.stage.addEventListener("dblclick", (e) => {
  if (state.theatre) return;
  if (
    e.target.closest(".omni-bar") ||
    e.target.closest(".hud-top") ||
    e.target.closest(".info-popover") ||
    e.target.closest(".minimap-box") ||
    e.target.closest(".doc-overlay") ||
    e.target.closest(".civic-palette-overlay") ||
    e.target.closest(".civic-hud-box") ||
    e.target.closest(".civic-hud-topbar") ||
    e.target.closest(".sky-hover-search")
  ) return;
  const rect = dom.stage.getBoundingClientRect();
  const hit = hitTestMint(e.clientX - rect.left, e.clientY - rect.top, 18);
  if (hit) {
    state.selectedMintId = hit.id;
    renderMintList();
    renderInspector();
    const ref = documentForMint(hit);
    if (ref) {
      openStructuredDocument(ref);
      return;
    }
    flyToMintSmooth(hit);
  }
});

// ---------------------------------------------------------------------------
// Keyboard Controls (Shift+Arrows = fly forward, Alt+Arrows = fly backward)
// ---------------------------------------------------------------------------

document.getElementById("mintText").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    handleMint();
  }
});
const payload = document.getElementById('omniPayloadInput');
const sourcesButton = document.getElementById('addSources');

// The same invitation in the local and static skies. Nothing loads on open.
const support = document.createElement('button');
support.id = 'supportSky';
support.textContent = 'pay me. I deserve it.';
support.setAttribute('aria-haspopup', 'dialog');
const offer = document.createElement('dialog');
offer.className = 'sky-panel';
offer.id = 'skyOffer';
offer.setAttribute('aria-labelledby', 'offerTitle');
offer.innerHTML = `<form method="dialog" class="sky-row"><strong id="offerTitle">Keep Æsahættr open</strong><button class="btn">Close</button></form>
  <p>This is just an MVP — there’s a lot more work to be done to fulfill the true potential of this novel stack. Help me build the Universal UI for both humans and machines.</p>
  <h3>Bring me one question.</h3>
  <p>Send two versions of a public source and a decision that depends on them. I’ll quote the work up front. You’ll get a comparison and a check someone else can replay offline, even if the answer is “we don’t know yet.”</p>
  <a href="mailto:affinebottfock@proton.me?subject=Chronoscope%20pilot">Commission a small pilot</a>
  <h3>Or sponsor the next piece.</h3>
  <p>Help fund a new dataset, a feature or ongoing maintenance. You fund the work, not the conclusion.</p>
  <a href="mailto:affinebottfock@proton.me?subject=Milestone%20sponsorship">Sponsor public work</a>
  <p>affinebottfock@proton.me · Public samples only, please.</p>
  <a href="https://github.com/affineBottFock/aesahaettr/blob/main/FUNDING.md" target="_blank" rel="noopener noreferrer">Full offer and other ways to get in touch</a>`;
for (const event of ['mousedown', 'mouseup', 'click', 'dblclick', 'pointerdown', 'wheel', 'keydown']) {
  support.addEventListener(event, e => e.stopPropagation());
}
offer.onkeydown = e => e.stopPropagation();
support.onclick = () => offer.showModal();
dom.stage.append(support);
document.body.append(offer);
const urlList = text => /^https?:\/\/\S+(?:\s+https?:\/\/\S+)*$/i.test(text.trim());
async function openSources(text = '', files = [], folder) {
  if (sourcesButton.disabled || state.theatre || state.inquiry) return;
  try {
    const { showSources } = await import('./sky-inquiry.js');
    if (!state.theatre && !state.inquiry) showSources(text, files, folder);
  } catch (err) { showToast(`Sources unavailable: ${err.message}`, 5000); }
}
sourcesButton.onclick = () => state.inquiry ? state.inquiry.toggle() : openSources(payload.value);
window.addEventListener('paste', event => {
  if (sourcesButton.disabled || state.theatre || state.inquiry || isCivicOverlayOpen() || event.defaultPrevented) return;
  const text = event.clipboardData?.getData('text/plain') ?? '';
  if (event.target !== payload && (event.target.isContentEditable || event.target.closest?.('input,textarea,select,dialog'))) return;
  if (!text || (event.target === payload && (!urlList(text) || payload.value || document.getElementById('omniBaseInput').value))) return;
  event.preventDefault();
  openSources(text);
});
function submitOmni() {
  if (urlList(payload.value) && !document.getElementById('omniBaseInput').value.trim()) return openSources(payload.value);
  return handleOmniSubmit();
}
payload.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    submitOmni();
  } else if (e.key === "Escape") {
    e.target.blur();
    dom.stage.focus();
  }
});
document.getElementById("omniBaseInput").addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    submitOmni();
  } else if (e.key === "Escape") {
    e.target.blur();
    dom.stage.focus();
  }
});

function stepKeyboardLoop() {
  const k = state.keysDown;
  const arrows = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"];
  const active = arrows.some((a) => k.has(a));
  if (!active) {
    state.keyRafId = null;
    if (state.viewMode === "2d") scheduleFullRender(updateHud);
    return;
  }
  const flip = state.flipControls ? -1 : 1;
  const dx = ((k.has("ArrowRight") ? 1 : 0) - (k.has("ArrowLeft") ? 1 : 0)) * flip;
  const dy = ((k.has("ArrowUp") ? 1 : 0) - (k.has("ArrowDown") ? 1 : 0)) * flip;
  const shift = k.has("Shift");
  const alt = k.has("Alt");
  const ctrl = k.has("Control");

  if (state.viewMode === "2d") {
    if (alt && !shift) {
      state.camHalfW = Math.min(4.5, state.camHalfW * 1.038);
      state.camRe += dx * state.camHalfW * 0.04;
      state.camIm += dy * state.camHalfW * 0.04;
    } else if (shift) {
      state.camHalfW = Math.max(1e-15, state.camHalfW * 0.965);
      state.camRe += dx * state.camHalfW * 0.045;
      state.camIm += dy * state.camHalfW * 0.045;
    } else {
      state.camRe += dx * state.camHalfW * 0.04;
      state.camIm += dy * state.camHalfW * 0.04;
    }
    if (state.lockedTargetId) keepLockedTargetCentered();
    state.highPrecReStr = null;
    state.highPrecImStr = null;
    renderMain(true, updateHud);
    drawOverlay();
  } else {
    const qYaw = qFromAxisAngle(0, 1, 0, dx * 0.028);
    const qPitch = qFromAxisAngle(1, 0, 0, -dy * 0.028);
    const dq = qMul(qPitch, qYaw);
    if (state.viewMode === "sky") {
      if (!state.lockedTargetId && (dx !== 0 || dy !== 0)) rotateSkyCamera(dq);
      if (alt && !shift) {
        flyHyperbolic(-0.07, ctrl);
      } else if (shift) {
        flyHyperbolic(0.07, ctrl);
      } else {
        if (state.lockedTargetId) keepLockedTargetCentered();
        drawOverlay();
        updateHud();
      }
    } else {
      state.camQuat = qMul(dq, state.camQuat);
      if (alt && !shift) state.ballScale = Math.max(0.18, state.ballScale * 0.98);
      else if (shift) state.ballScale = Math.min(0.95, state.ballScale * 1.02);
      if (state.lockedTargetId) keepLockedTargetCentered();
      drawOverlay();
      updateHud();
    }
  }
  state.keyRafId = requestAnimationFrame(stepKeyboardLoop);
}

window.addEventListener("keydown", (e) => {
  const tag = (e.target && e.target.tagName) || "";
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || e.target?.isContentEditable) return;

  // When the HUD info popover or Command Palette is open, don't hijack typing/hotkeys.
  // When the floating structured reader is open, keep sky flight & navigation keys active
  // (Arrow keys, Space target lock, Shift/Alt+Enter portal descent/ascent, 1-4 views, W/B/M).
  const infoPopover = document.getElementById("infoPopover");
  const infoVisible = Boolean(infoPopover && !infoPopover.classList.contains("hidden"));
  if (infoVisible || isCivicPaletteOpen()) return;

  // If focus is on an interactive control inside the reader (e.g. an outline button),
  // let Space/Enter activate that focused control rather than locking/descending the sky.
  const focusedInReader = Boolean(
    (isCivicOverlayOpen() || isBaseDocumentOverlayOpen()) &&
    document.activeElement &&
    document.activeElement !== document.body &&
    document.activeElement.closest?.("#civicReaderOverlay, #docOverlay") &&
    document.activeElement.matches?.("button, a, summary, [tabindex]")
  );

  const noMod = !e.ctrlKey && !e.altKey && !e.metaKey;
  if (noMod && e.key === "Escape" && isBaseDocumentOverlayOpen()) {
    e.preventDefault();
    toggleBaseDocumentOverlay(false);
    return;
  }
  if (noMod && (e.key === "d" || e.key === "D")) { e.preventDefault(); toggleBaseDocumentOverlay(); return; }
  if (noMod && (e.key === "b" || e.key === "B")) { e.preventDefault(); toggleBlackSky(); return; }
  if (noMod && (e.key === "m" || e.key === "M")) { e.preventDefault(); toggleMinimalMode(); return; }
  if (noMod && (e.key === "w" || e.key === "W")) { e.preventDefault(); toggleWorldlines(); return; }
  if (noMod && e.key === "1") { e.preventDefault(); setViewMode("sky"); return; }
  if (noMod && e.key === "2") { e.preventDefault(); setViewMode("ball"); return; }
  if (noMod && e.key === "3") { e.preventDefault(); setViewMode("2d"); return; }
  if (noMod && e.key === "4") { e.preventDefault(); setViewMode("hopf"); return; }
  if (noMod && e.key === "/" && !isCivicOverlayOpen() && document.getElementById("chkOmniBar")?.checked !== false) {
    e.preventDefault();
    const payEl = document.getElementById("omniPayloadInput");
    if (payEl) payEl.focus();
    return;
  }
  if (e.key === "Enter" && e.altKey && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
    e.preventDefault();
    attemptLineageAscent();
    return;
  }
  if (e.key === "Enter" && e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
    e.preventDefault();
    attemptLineageDescent({ allowSelectedFallback: true });
    return;
  }
  if (e.code === "Space" || e.key === " ") {
    if (focusedInReader) return;
    e.preventDefault();
    if (!e.repeat && !state.lockedTargetId) {
      const target = findCrosshairTarget();
      if (target) {
        state.lockedTargetId = target.id;
        keepLockedTargetCentered();
        if (state.viewMode === "2d") {
          state.highPrecReStr = null;
          state.highPrecImStr = null;
          renderMain(false, updateHud);
        }
        drawOverlay();
        updateHud();
        showToast(`◎ Locked onto ${target.label} (hold Space while zooming)`, 1400);
      }
    }
    return;
  }
  if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Shift", "Alt", "Control"].includes(e.key)) {
    if (e.key.startsWith("Arrow") || e.key === "Alt") e.preventDefault();
    state.keysDown.add(e.key);
    if (!state.keyRafId) state.keyRafId = requestAnimationFrame(stepKeyboardLoop);
    return;
  }
});
window.addEventListener("keyup", (e) => {
  state.keysDown.delete(e.key);
  if (e.code === "Space" || e.key === " ") {
    if (state.lockedTargetId) {
      state.lockedTargetId = null;
      drawOverlay();
      updateHud();
    }
  }
});
window.addEventListener("blur", () => {
  state.keysDown.clear();
  if (state.lockedTargetId) {
    state.lockedTargetId = null;
    drawOverlay();
    updateHud();
  }
});

// ---------------------------------------------------------------------------
// Stereographic M-Wrap Sliders & Presets
// ---------------------------------------------------------------------------

function setWrapParams(radius, centerRe) {
  state.wrapRadius = radius;
  state.wrapCenterRe = centerRe;
  document.getElementById("wrapRadiusSlider").value = radius.toFixed(2);
  document.getElementById("wrapCenterReSlider").value = centerRe.toFixed(2);
  buildSphereBackdrop();
  drawOverlay();
  updateHud();
}
document.getElementById("wrapRadiusSlider").addEventListener("input", (e) => {
  setWrapParams(Number(e.target.value), state.wrapCenterRe);
});
document.getElementById("wrapCenterReSlider").addEventListener("input", (e) => {
  setWrapParams(state.wrapRadius, Number(e.target.value));
});
document.getElementById("resetWrapBtn").addEventListener("click", () => setWrapParams(1.5, -0.5));
document.getElementById("wrapPresetClassicBtn").addEventListener("click", () => setWrapParams(1.5, -0.5));
document.getElementById("wrapPresetEquatorBtn").addEventListener("click", () => setWrapParams(0.85, -0.75));
document.getElementById("wrapPresetWideBtn").addEventListener("click", () => setWrapParams(0.60, -0.75));

// ---------------------------------------------------------------------------
// Container, Resource, Inspector, Groove & Minimap Controls
// ---------------------------------------------------------------------------

document.getElementById("populatedBaseSelect").addEventListener("change", (e) => {
  const map = e.target._groupMap;
  const g = map && map.get(e.target.value);
  if (g) setContainerStack([...g.baseSpecs], "force", { resetFlight: true });
});
document.getElementById("presetSelect").addEventListener("change", () => {
  const p = state.presets.find((x) => x.id === document.getElementById("presetSelect").value);
  if (p) setContainerStack([...p.baseSpecs], true, { resetFlight: true });
});
document.getElementById("focusContainerBtn").addEventListener("click", () => {
  setContainerStack([...state.baseSpecs], "force", { resetFlight: true });
});
document.getElementById("stepOutBtn").addEventListener("click", attemptLineageAscent);
document.getElementById("hudAscendBtn").addEventListener("click", attemptLineageAscent);
const hudDocBtn = document.getElementById("hudDocBtn");
if (hudDocBtn) hudDocBtn.addEventListener("click", () => toggleBaseDocumentOverlay());
const docCloseBtn = document.getElementById("docCloseBtn");
if (docCloseBtn) docCloseBtn.addEventListener("click", () => toggleBaseDocumentOverlay(false));
const docMinBtn = document.getElementById("docMinBtn");
if (docMinBtn) docMinBtn.addEventListener("click", () => toggleBaseDocumentMinimized());
const docRawToggleBtn = document.getElementById("docRawToggleBtn");
if (docRawToggleBtn) docRawToggleBtn.addEventListener("click", () => toggleBaseDocumentRawMode());
const docCopyBtn = document.getElementById("docCopyBtn");
if (docCopyBtn) docCopyBtn.addEventListener("click", () => copyRecomposedBaseDocument());
const docDownloadBtn = document.getElementById("docDownloadBtn");
if (docDownloadBtn) docDownloadBtn.addEventListener("click", () => downloadRecomposedBaseDocument());
const docSheetEl = document.getElementById("docSheet") || document.querySelector("#docOverlay .doc-sheet");
const docHeadEl = document.getElementById("docHead") || document.querySelector("#docOverlay .doc-head");
if (docSheetEl) {
  // Capture wheel scroll ONLY inside the floating sheet so #camSphere stays live & zoomable beside it!
  docSheetEl.addEventListener("wheel", (e) => {
    e.stopPropagation();
  }, { passive: true });
}
if (docSheetEl && docHeadEl) {
  let docTx = 0, docTy = 0, docDragging = false, dsx = 0, dsy = 0, baseTx = 0, baseTy = 0;
  docHeadEl.addEventListener("mousedown", (e) => {
    if (e.button !== 0 || e.target.closest("button, input, select, a")) return;
    e.preventDefault();
    e.stopPropagation();
    docDragging = true;
    dsx = e.clientX;
    dsy = e.clientY;
    baseTx = docTx;
    baseTy = docTy;
    docSheetEl.classList.add("is-dragging");
  });
  window.addEventListener("mousemove", (e) => {
    if (!docDragging) return;
    docTx = baseTx + (e.clientX - dsx);
    docTy = baseTy + (e.clientY - dsy);
    docSheetEl.style.transform = `translate3d(${Math.round(docTx)}px, ${Math.round(docTy)}px, 0)`;
  });
  window.addEventListener("mouseup", () => {
    if (!docDragging) return;
    docDragging = false;
    docSheetEl.classList.remove("is-dragging");
  });
  docHeadEl.addEventListener("dblclick", (e) => {
    if (e.target.closest("button, input, select, a")) return;
    toggleBaseDocumentMinimized();
  });
}
const docBackBtn = document.getElementById("docBackBtn");
if (docBackBtn) {
  docBackBtn.addEventListener("click", () => navigateBackBaseDocument());
}
document.getElementById("findLocalBtn").addEventListener("click", handleFindLocalMinibrot);
document.getElementById("enterLocalBtn").addEventListener("click", () => {
  if (!state.localHit || !state.localHit.found) return;
  const spec = {
    B0: state.localHit.B0,
    B1: state.localHit.B1,
    label: `P${state.localHit.period}`,
    localCenter: state.localHit.center,
  };
  setContainerStack([...state.baseSpecs, spec], "force", { resetFlight: true });
});
document.getElementById("focusLocalBtn").addEventListener("click", () => {
  if (!state.localHit || !state.localHit.found) return;
  if (state.viewMode !== "2d") {
    aimCameraAtDir(complexToS2(state.localHit.center.re, state.localHit.center.im));
    drawOverlay();
    return;
  }
  state.highPrecReStr = null;
  state.highPrecImStr = null;
  state.camRe = state.localHit.center.re;
  state.camIm = state.localHit.center.im;
  state.camHalfW = Math.max(1e-6, state.localHit.radius * 5.5);
  renderMain(false, updateHud);
  drawOverlay();
});

document.getElementById("exportJsonBtn").addEventListener("click", () => {
  const blob = new Blob([JSON.stringify({ container: state.baseSpecs, mints: state.mints }, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `aesa-session-${Date.now()}.json`;
  a.click();
  URL.revokeObjectURL(url);
  showToast("Exported session JSON");
});
document.getElementById("copySummaryBtn").addEventListener("click", async () => {
  const txt = `Æsahættr | container=${state.containerLabel} (d=${state.baseSpecs.length}) | mints=${state.mints.length} | wrapR=${state.wrapRadius.toFixed(2)} | wrapRe=${state.wrapCenterRe.toFixed(2)}`;
  try { await navigator.clipboard.writeText(txt); showToast("Copied session telemetry"); } catch { showToast(txt); }
});
document.getElementById("clearMintsBtn").addEventListener("click", () => {
  const wsName = `ws-${new Date().toISOString().slice(11, 19).replaceAll(":", "")}`;
  switchWorkspace(wsName);
});

document.getElementById("workspaceSelect").addEventListener("change", (e) => {
  if (e.target.value) switchWorkspace(e.target.value);
});
document.getElementById("newWorkspaceBtn").addEventListener("click", () => {
  const name = window.prompt("New local workspace name (stored CIDs in previous workspaces remain immutable):", `session-${Date.now().toString(36).slice(-4)}`);
  if (name && name.trim()) switchWorkspace(name.trim());
});
document.getElementById("exportDagBtn").addEventListener("click", async () => {
  try {
    if (backend.isWorker) {
      const res = await backend.dagExportCar();
      const blob = new Blob([res.bytes], { type: "application/vnd.ipld.car" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `aesa-${res.workspace}-${Date.now()}.car`;
      a.click();
      URL.revokeObjectURL(url);
      showToast(`Exported standard IPLD CAR v1 (${res.bytes.byteLength} bytes)`);
      return;
    }
    const bundle = await backend.dagExport();
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `aesa-dag-${bundle.workspace}-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast(`Exported IPLD DAG bundle (${Object.keys(bundle.snapshots).length} snapshots, ${Object.keys(bundle.mints).length} mints)`);
  } catch (err) {
    showToast(`DAG export error: ${err.message || err}`);
  }
});
document.getElementById("refreshDagBtn").addEventListener("click", async () => {
  try {
    const data = await backend.dagSummary();
    state.dagSummary = data;
    renderDagPanel();
    showToast(`DAG refreshed: ${data.totalBlocks} blocks, ${data.totalSnapshots} snapshots`);
  } catch (err) {
    showToast(`DAG refresh error: ${err.message || err}`);
  }
});
const resetLocalSkyBtn = document.getElementById("resetLocalSkyBtn");
if (resetLocalSkyBtn) {
  resetLocalSkyBtn.addEventListener("click", async () => {
    if (!backend.isWorker) {
      showToast("Reset Local Sky is for browser IndexedDB mode; use '+ New' workspace on Node.");
      return;
    }
    const ok = window.confirm(
      "Reset your local browser sky to the default Æsahættr self-hosting sky (wiping local IndexedDB mints, snapshots, and custom labels)?\n\n(Export a .car backup first if you want to keep anything!)",
    );
    if (!ok) return;
    try {
      const data = await backend.dagReset(true);
      state.mints = data.mints || [];
      state.groove = data.groove || state.groove;
      state.dagSummary = data.dag || null;
      state.projectionPlan = data.plan || null;
      state.planPortals = data.portals || [];
      state.civicEdges = data.civicEdges ?? [];
      state.workspaceContainers = data.containers || [];
      state.totalActiveMints = data.totalActiveMints ?? 0;
      state.activeOffset = 0;
      state.hasMoreActiveMints = false;
      state.totalWorkspaceMints = data.totalWorkspaceMints ?? 0;
      state.totalWorkspaceWireBytes = data.totalWorkspaceWireBytes ?? 0;
      state.selectedMintId = null;
      const pInput = document.getElementById("mintPStart");
      if (pInput) pInput.value = "1009";
      await setContainerStack([], "force", { resetFlight: true, skipVisitEmit: true });
      renderDagPanel();
      renderPopulatedBasesAndResources();
      renderGroovePanel();
      renderMintList();
      renderInspector();
      drawOverlay();
      showToast(
        state.totalWorkspaceMints > 0
          ? `Reset to default Æsahættr sky ✓ (${state.totalWorkspaceMints} verified molecules)`
          : "Local IndexedDB sky wiped clean ✓ (0 mints)",
      );
    } catch (err) {
      showToast(`Reset error: ${err.message || err}`);
    }
  });
}

document.getElementById("mintMode").addEventListener("change", () => {
  const isCenter = document.getElementById("mintMode").value === "center";
  document.getElementById("textModeInputs").style.display = isCenter ? "none" : "block";
  document.getElementById("centerModeInputs").style.display = isCenter ? "block" : "none";
  const cutWrap = document.getElementById("cutProfileWrap");
  if (cutWrap) cutWrap.style.opacity = isCenter ? "0.4" : "1";
});
const cutProfileSel = document.getElementById("cutProfileSelect");
const omniProfileSel = document.getElementById("omniProfileSelect");
if (cutProfileSel) {
  cutProfileSel.addEventListener("change", (e) => setCutProfile(e.target.value));
}
if (omniProfileSel) {
  omniProfileSel.addEventListener("change", (e) => setCutProfile(e.target.value));
}

const syncPullBtn = document.getElementById("syncPullBtn");
const brokerDiscoverBtn = document.getElementById("brokerDiscoverBtn");
const peerUrlInput = document.getElementById("peerUrlInput");
if (!backend.isWorker) {
  document.getElementById("hudSwarmBtn").addEventListener("click", () => {
    if (state.minimalMode || state.drawerCollapsed) toggleDrawer();
    selectInspectorTab("resources");
    peerUrlInput.focus();
    peerUrlInput.closest(".card").scrollIntoView({ block: "center" });
  });
}
if (syncPullBtn) syncPullBtn.addEventListener("click", handlePeerSyncPull);
if (brokerDiscoverBtn) brokerDiscoverBtn.addEventListener("click", handleBrokerDiscover);
if (peerUrlInput) {
  peerUrlInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      handlePeerSyncPull();
    }
  });
}

const mintPagePrevBtn = document.getElementById("mintPagePrevBtn");
const mintPageNextBtn = document.getElementById("mintPageNextBtn");
if (mintPagePrevBtn) mintPagePrevBtn.addEventListener("click", () => stepFramePage(-1));
if (mintPageNextBtn) mintPageNextBtn.addEventListener("click", () => stepFramePage(1));

document.getElementById("mintBtn").addEventListener("click", () => handleMint());
document.getElementById("replayBtn").addEventListener("click", handleReplay);

// Phase 8C: Multimedia file upload, drag-and-drop & URL snapshot ingestion
const mediaFileInput = document.getElementById("mediaFileInput");
const mediaDropzone = document.getElementById("mediaDropzone");
const hashFilePointerBtn = document.getElementById("hashFilePointerBtn");
const hashFilePointerInput = document.getElementById("hashFilePointerInput");
const omniBarEl = document.getElementById("omniBar");
const urlIngestInput = document.getElementById("urlIngestInput");
const urlIngestBtn = document.getElementById("urlIngestBtn");

if (mediaDropzone && mediaFileInput) {
  mediaDropzone.addEventListener("click", () => mediaFileInput.click());
}
if (mediaFileInput) {
  mediaFileInput.addEventListener("change", async () => {
    const files = Array.from(mediaFileInput.files || []);
    const entries = files.map((f) => ({ file: f, folderName: "" }));
    await handleBatchFileDrop(entries, { pointerOnly: false });
    mediaFileInput.value = "";
  });
}
if (hashFilePointerBtn && hashFilePointerInput) {
  hashFilePointerBtn.addEventListener("click", () => hashFilePointerInput.click());
  hashFilePointerInput.addEventListener("change", async () => {
    const files = Array.from(hashFilePointerInput.files || []);
    for (const f of files) {
      await handleHashFileToPointer(f);
    }
    hashFilePointerInput.value = "";
  });
}

/** Recursively extract files (preserving top-level dropped folder name) from DataTransfer items. */
async function collectDroppedFiles(entries) {
  const out = [];
  const MAX_FILES = 64;

  const readEntry = async (entry, topFolder) => {
    if (!entry || out.length >= MAX_FILES) return;
    if (entry.name && entry.name.startsWith(".")) return;
    if (entry.isFile) {
      const file = await new Promise((resolve) => entry.file(resolve, () => resolve(null)));
      if (file) out.push({ file, folderName: topFolder });
      return;
    }
    if (entry.isDirectory) {
      const folderLabel = topFolder || entry.name || "";
      const reader = entry.createReader();
      // readEntries() may return batches of 100 entries until empty
      while (out.length < MAX_FILES) {
        const batch = await new Promise((resolve) => reader.readEntries(resolve, () => resolve([])));
        if (!batch || batch.length === 0) break;
        for (const child of batch) {
          await readEntry(child, folderLabel);
          if (out.length >= MAX_FILES) break;
        }
      }
    }
  };

  for (const entry of entries) {
    if (entry instanceof File) out.push({ file: entry, folderName: '' });
    else await readEntry(entry, '');
    if (out.length >= MAX_FILES) break;
  }
  return out;
}

function wireDropTarget(el) {
  if (!el) return;
  el.addEventListener("dragover", (e) => {
    e.preventDefault();
    el.classList.add("drag-over");
  });
  el.addEventListener("dragleave", () => {
    el.classList.remove("drag-over");
  });
  el.addEventListener("drop", async (e) => {
    e.preventDefault();
    e.stopPropagation();
    dom.stage.classList.remove('drag-over');
    el.classList.remove('drag-over');
    if (state.theatre) return;
    const pointerOnly = Boolean(e.shiftKey);
    if (state.inquiry && !pointerOnly && el !== mediaDropzone && e.dataTransfer.files.length === 1 && /\.car$/i.test(e.dataTransfer.files[0].name)) {
      return state.inquiry.receiveCar(e.dataTransfer.files[0]);
    }
    // Capture handles synchronously: the drag data store expires after this event.
    const files = Array.from(e.dataTransfer.files);
    const items = Array.from(e.dataTransfer.items || []).filter(item => item.kind === 'file');
    const entries = items.length ? items.map(item => item.webkitGetAsEntry?.() || item.getAsFile()) : files;
    const importFiles = async () => handleBatchFileDrop(await collectDroppedFiles(entries), { pointerOnly });
    if (!pointerOnly && el !== mediaDropzone && entries.some(entry => entry?.isDirectory)) {
      if (state.inquiry) return showToast('Leave the current inquiry before opening a folder.');
      if (entries.length !== 1) return showToast('Open a collection folder by itself.');
      return openSources('', [], { entry: entries[0], importFiles });
    }
    if (!state.inquiry && !pointerOnly && el !== mediaDropzone) {
      if (!files.length) {
        const text = e.dataTransfer.getData('text/plain') || e.dataTransfer.getData('text/uri-list');
        if (text) return openSources(text);
      } else {
        try {
          const { sourceExtensions } = await import('./sky-inquiry.js');
          const extensions = sourceExtensions();
          if (files.every(file => extensions.some(ext => file.name.toLowerCase().endsWith(ext)))) return openSources('', files);
        } catch (err) { return showToast(`Sources unavailable: ${err.message}`, 5000); }
      }
    }
    await importFiles();
  });
}
wireDropTarget(mediaDropzone);
wireDropTarget(omniBarEl);
wireDropTarget(dom.stage);

if (urlIngestBtn && urlIngestInput) {
  const triggerUrlIngest = async () => {
    const val = urlIngestInput.value.trim();
    if (!val) return;
    urlIngestBtn.disabled = true;
    try {
      await handleUrlIngest(val);
      urlIngestInput.value = "";
    } finally {
      urlIngestBtn.disabled = false;
    }
  };
  urlIngestBtn.addEventListener("click", triggerUrlIngest);
  urlIngestInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      triggerUrlIngest();
    }
  });
}

document.getElementById("lensPresetSelect").addEventListener("change", (e) => {
  const preset = state.lensPresets.find((x) => x.id === e.target.value);
  if (preset) applyPruferLens(preset.modulus, preset.residue, preset.color);
});
document.getElementById("applyLensBtn").addEventListener("click", () => {
  applyPruferLens(
    document.getElementById("lensModulus").value,
    document.getElementById("lensResidue").value,
    "#f59e0b",
  );
});

const centerActiveMint = () => {
  const m = state.mints.find((x) => x.id === state.selectedMintId);
  if (!m) { showToast("Select a mint first"); return; }
  centerCameraOnMint(m, true);
};
document.getElementById("inspCenterBtn").addEventListener("click", centerActiveMint);
document.getElementById("hudCenterMintBtn").addEventListener("click", centerActiveMint);
document.getElementById("inspRecoverBaseBtn").addEventListener("click", () => {
  const m = state.mints.find((x) => x.id === state.selectedMintId);
  if (!m) return;
  setContainerStack([...m.baseSpecs], "force", { resetFlight: true });
});
document.getElementById("inspWasmVerifyBtn")?.addEventListener("click", () => {
  handleWasmVerifySelected(false);
});
document.getElementById("inspWasmTamperBtn")?.addEventListener("click", () => {
  handleWasmVerifySelected(true);
});
document.getElementById("wasmVerifyFrameBtn")?.addEventListener("click", () => {
  handleWasmVerifyFrame(false);
});
document.getElementById("wasmTamperFrameBtn")?.addEventListener("click", () => {
  handleWasmVerifyFrame(true);
});

document.getElementById("prevPrimeBtn").addEventListener("click", () => {
  if (state.groove && state.groove.prevP) refreshGroove(state.groove.prevP);
});
document.getElementById("nextPrimeBtn").addEventListener("click", () => {
  if (state.groove && state.groove.nextP) refreshGroove(state.groove.nextP);
});
document.getElementById("primeInput").addEventListener("change", () => {
  refreshGroove(document.getElementById("primeInput").value);
});
document.getElementById("cellBitsSelect").addEventListener("change", () => {
  refreshGroove(document.getElementById("primeInput").value);
});
document.getElementById("jumpGenesisBtn").addEventListener("click", () => refreshGroove("2"));
document.getElementById("jump1009Btn").addEventListener("click", () => refreshGroove("1009"));
document.getElementById("jumpCosmicBtn").addEventListener("click", () => {
  document.getElementById("cellBitsSelect").value = "auto";
  refreshGroove("10000000000000000000000013");
});

const resetRoot = () => {
  state.highPrecReStr = null;
  state.highPrecImStr = null;
  state.camRe = -0.65;
  state.camIm = 0.0;
  state.camHalfW = 1.9;
  resetSkyLorentz(defaultCamQuat(), { x: Math.tanh(0.35), y: 0, z: 0 });
  state.camFovScale = 0.88;
  state.ballScale = 0.42;
  setContainerStack([], "force", { resetFlight: false });
};
document.getElementById("resetViewBtn").addEventListener("click", resetRoot);
document.getElementById("hudResetBtn").addEventListener("click", resetRoot);
document.getElementById("resetQuatBtn").addEventListener("click", () => {
  resetSkyLorentz(defaultCamQuat(), null);
  state.camFovScale = 0.88;
  state.ballScale = 0.42;
  drawOverlay();
  updateHud();
});

document.getElementById("minimapResetBtn").addEventListener("click", () => {
  if (state.viewMode === "2d") {
    state.highPrecReStr = null;
    state.highPrecImStr = null;
    state.camRe = -0.65;
    state.camIm = 0.0;
    state.camHalfW = 1.9;
    renderMain(false, updateHud);
    drawOverlay();
  } else {
    resetSkyLorentz(defaultCamQuat(), null);
    state.camFovScale = 0.88;
    state.ballScale = 0.42;
    drawOverlay();
    updateHud();
  }
});

for (const event of ['pointerenter', 'pointerleave']) {
  dom.minimapCanvas.addEventListener(event, () => {
    state.cubeHovered = event === 'pointerenter';
    drawMinimap();
  });
}
dom.minimapCanvas.addEventListener("click", (e) => {
  const rect = dom.minimapCanvas.getBoundingClientRect();
  const px = ((e.clientX - rect.left) / rect.width) * dom.minimapCanvas.width;
  const py = ((e.clientY - rect.top) / rect.height) * dom.minimapCanvas.height;

  if (state.viewMode === "2d") {
    const minRe = -2.25, maxRe = 0.85, minIm = -1.32, maxIm = 1.32;
    state.highPrecReStr = null;
    state.highPrecImStr = null;
    state.camRe = minRe + (px / dom.minimapCanvas.width) * (maxRe - minRe);
    state.camIm = maxIm - (py / dom.minimapCanvas.height) * (maxIm - minIm);
    renderMain(false, updateHud);
    drawOverlay();
    return;
  }

  for (let i = state.cubeFaceHits.length - 1; i >= 0; i--) {
    const hit = state.cubeFaceHits[i];
    if (pointInPoly(px, py, hit.pts)) {
      const qSnap = quatLookAt(hit.face.n, hit.face.up);
      if (state.viewMode === "sky") {
        resetSkyLorentz(qSnap, state.flightRho > 1e-4 ? state.camPos : null);
      } else {
        state.camQuat = qSnap;
      }
      drawOverlay();
      updateHud();
      showToast(`Snapped camera orthogonal to ${hit.face.label}`);
      return;
    }
  }
});

document.getElementById("fitMintsBtn").addEventListener("click", () => {
  const prevLock = document.getElementById("lockCameraChk").checked;
  document.getElementById("lockCameraChk").checked = false;
  fitViewportToMints(state.mints.filter(passesActiveLens));
  document.getElementById("lockCameraChk").checked = prevLock;
  updateHud();
});
document.getElementById("hudLockBtn").addEventListener("click", () => {
  const chk = document.getElementById("lockCameraChk");
  chk.checked = !chk.checked;
  updateHud();
});
document.getElementById("lockCameraChk").addEventListener("change", updateHud);
document.getElementById("localFrameChk").addEventListener("change", () => {
  setContainerStack([...state.baseSpecs], "force");
});
document.getElementById("reRenderBtn").addEventListener("click", () => renderMain(false, updateHud));
document.getElementById("forcePerturbChk").addEventListener("change", () => renderMain(false, updateHud));
document.getElementById("deepDemoBtn").addEventListener("click", () => {
  setViewMode("2d");
  state.highPrecReStr = "-2";
  state.highPrecImStr = "0";
  state.camRe = -2.0;
  state.camIm = 0.0;
  state.camHalfW = 1e-16;
  renderMain(false, updateHud);
  drawOverlay();
  showToast("Perturbation active at c = −2, halfW = 1e−16 (past f64 limit!)");
});

["chkGroove", "chkWakes", "chkRays", "chkWorldline", "chkLabels", "chkDeclutterLabels", "chkHopfFibers"].forEach((id) => {
  const el = document.getElementById(id);
  if (el) el.addEventListener("change", drawOverlay);
});

// ---------------------------------------------------------------------------
// Bootstrap
// ---------------------------------------------------------------------------

async function handleStarHashLink() {
  if (!backend.isWorker) return;
  const rawHash = window.location.hash || "";
  const match = rawHash.match(/#m=([0-9a-fA-F]+)/);
  if (!match) return;
  const wireHex = match[1];
  try {
    const res = await backend.importWire(wireHex);
    if (!res || !res.mint) return;
    if (res.dag) state.dagSummary = res.dag;
    if (res.frame) {
      updateSkyLineage(res.mint.baseSpecs || []);
      state.baseSpecs = res.mint.baseSpecs || [];
      applyFrame(res.frame);
    }
    state.selectedMintId = res.mint.id;
    renderBreadcrumbs();
    renderMintList();
    renderInspector();
    centerCameraOnMint(res.mint, true);
    drawOverlay();
    showToast(`Verified & landed shared star ${res.mint.label} |p=${res.mint.p}⟩ ✓`, 5000);
  } catch (err) {
    showToast(`Shared star #m= rejected: ${err.message || err}`, 6000);
  }
}

async function init() {
  buildSphereBackdrop();
  resize();
  startLoadingLoop("Hydrating #camSphere & Law Atlas…");
  window.addEventListener("resize", resize);
  window.addEventListener("hashchange", handleStarHashLink);
  let data;
  try {
    data = await backend.init();
  } finally {
    stopLoadingLoop();
  }
  if (data.serverVersion !== "m8-v4") {
    showToast("⚠ Old server process detected on this port! Restart `npm run view` for latest backend.", 10000);
  }
  state.presets = data.presets || [];
  state.lensPresets = data.lensPresets || [
    { id: "root", label: "#0 All Primes (Q=1)", modulus: "1", residue: "0", color: "#57d1ff" },
  ];
  state.wakes = data.wakes || [];
  state.groove = data.groove || null;
  state.mints = data.mints || [];
  state.dagSummary = data.dag || null;
  state.projectionPlan = data.plan || null;
  state.planPortals = data.portals || [];
  state.workspaceContainers = data.containers || [];
  state.civicEdges = data.civicEdges || [];
  state.totalActiveMints = data.totalActiveMints ?? state.mints.length;
  state.activeOffset = data.activeOffset ?? 0;
  state.hasMoreActiveMints = Boolean(data.hasMoreActiveMints);
  state.totalWorkspaceMints = data.totalWorkspaceMints ?? state.mints.length;
  state.totalWorkspaceWireBytes = data.totalWorkspaceWireBytes ?? 0;
  if (data.frame) {
    state.frameInfo = {
      depth: data.frame.depth ?? 0,
      totalPeriod: data.frame.totalPeriod || String(data.frame.period ?? "1"),
      log10Scale: data.frame.log10Scale ?? Math.log10(0.25),
      fitsInGlobalF64: data.frame.fitsInGlobalF64 !== false,
    };
  }
  state.selectedMintId = state.mints[1]?.id ?? state.mints[0]?.id ?? null;

  const sel = document.getElementById("presetSelect");
  sel.innerHTML = "";
  for (const p of state.presets) {
    const opt = document.createElement("option");
    opt.value = p.id;
    opt.textContent = p.label;
    sel.appendChild(opt);
  }

  const lensSel = document.getElementById("lensPresetSelect");
  lensSel.innerHTML = "";
  for (const lp of state.lensPresets) {
    const opt = document.createElement("option");
    opt.value = lp.id;
    opt.textContent = lp.label;
    lensSel.appendChild(opt);
  }

  // Respect HTML default checkbox state (e.g., flipControlsChk checked by default)
  state.flipControls = Boolean(document.getElementById("flipControlsChk")?.checked);
  const hudEl = document.getElementById("hud");
  const telChk = document.getElementById("chkTelemetry");
  if (hudEl && telChk) hudEl.style.display = telChk.checked ? "block" : "none";

  const siteCfg = window.__AESA_CONFIG__ || {};
  toggleMinimalMode(siteCfg.startMinimal !== false);
  if (siteCfg.startBlackSky) {
    toggleBlackSky(true);
  }

  // Default overview pull-back in H³ so the entire active constellation / portals are framed on boot
  if (state.viewMode === "sky") {
    frameActiveSkyConstellation();
  }

  renderBreadcrumbs();
  renderGroovePanel();
  renderMintList();
  renderInspector();
  renderPopulatedBasesAndResources();
  initSwarmControls();
  initCivicAtlasUi();
  window.addEventListener("aesa:local-mint", (ev) => {
    notifySwarmLocalMint(ev?.detail?.wiresHex);
  });
  if (state.selectedMintId) {
    ensureSelectedMintRays(state.selectedMintId);
  }
  await handleStarHashLink();
  resize();

  sourcesButton.disabled = false;
  const theatreBtn = document.getElementById('hudTheatreBtn');
  if (theatreBtn) {
    let previous = '', loading = false;
    const active = () => /^#theatre(?:=|$)/.test(location.hash);
    async function route() {
      if (!active()) return state.theatre?.close();
      if (state.theatre) return state.theatre.render();
      if (state.inquiry && !state.inquiry.close()) {
        history.replaceState(null, '', location.pathname + location.search + previous);
        return;
      }
      document.getElementById('sourcesDialog')?.close();
      if (loading) return;
      loading = true;
      try {
        const { openTheatre } = await import('./theatre-sky.js');
        if (active()) openTheatre(() => {
          history.replaceState(null, '', location.pathname + location.search + previous);
          state.theatre.close();
        });
      } catch (err) {
        state.theatre?.close();
        showToast(`Theatre unavailable: ${err.message}`, 5000);
      } finally { loading = false; }
    }
    theatreBtn.disabled = false;
    theatreBtn.onclick = () => {
      if (active()) return route();
      previous = location.hash;
      location.hash = 'theatre';
    };
    window.addEventListener('hashchange', route);
    await route();
  }

  if (siteCfg.autoFocusOmni && !state.theatre && !isCivicOverlayOpen()) {
    const payEl = document.getElementById("omniPayloadInput");
    if (payEl) payEl.focus({ preventScroll: true });
  }
}

init();
