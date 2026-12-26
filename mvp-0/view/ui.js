// UI Panels, HUD, Inspector, Breadcrumbs, Populated Bases, Mint/API Actions & Replay

import { backend, prefetchCivicAct, resolveMediaContentUrl } from "./backend.js";
import {
  getBrowserWasmVerifier,
  hexToBytes,
} from "./wasm-client.js";
import {
  detectPointersInText,
  formatLocalFilePointer,
  isChecksumManifestFilename,
  isJsonManifestFilename,
  isMarkdownFilename,
  parseJsonArtifactManifest,
  parseMarkdownNote,
  parseSha256SumsManifest,
  recomposeMolecules,
  renderRecomposedDocumentHtml,
  sha256HexClient,
} from "./pointer-utils.js";
import {
  defaultCamQuat,
  qRot,
  quatLookAt,
  skyWorldToCamDir,
  vNorm,
  vNormalize,
  vScale,
} from "./lorentz.js";
import {
  draw2DOverlay,
  drawMinimap,
  renderMain,
} from "./render2d.js";
import {
  draw3DOverlay,
  getMintVecFor3D,
} from "./render3d.js";
import {
  DESCENT_RADIUS,
  PORTAL_ENTER_RHO,
  PORTAL_EXIT_RHO,
  MAX_IN_BASE_RHO,
  aimCameraAtCamDir,
  aimCameraAtDir,
  baseSpecsKey,
  boostSkyCameraZ,
  complexToS2,
  crosshairComplexInActiveFrame,
  dom,
  fmtC,
  formatContainerLabel,
  formatLensLabel,
  getActiveChildPortals,
  getMintDrawCoord,
  isAlignedPortal,
  isLocalRebaseMode,
  nextSkyLineage,
  skyLevel,
  passesActiveLens,
  resetSkyLorentz,
  showToast,
  state,
  truncateMiddle,
} from "./state.js";

export function drawOverlay(flightStep = 0) {
  if (state.viewMode !== "sky") state.leafApproach = null;
  if (state.viewMode !== "2d") {
    draw3DOverlay(typeof flightStep === 'number' ? flightStep : 0);
    drawMinimap();
    return;
  }
  draw2DOverlay();
  drawMinimap();
}

export function resize() {
  const rect = dom.stage.getBoundingClientRect();
  const w = Math.max(1, Math.floor(rect.width));
  const h = Math.max(1, Math.floor(rect.height));
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  dom.mandelCanvas.width = w;
  dom.mandelCanvas.height = h;
  dom.overlayCanvas.width = Math.max(1, Math.floor(w * dpr));
  dom.overlayCanvas.height = Math.max(1, Math.floor(h * dpr));
  dom.overlayCanvas.getContext("2d").setTransform(dpr, 0, 0, dpr, 0, 0);
  renderMain(false, updateHud);
  drawOverlay();
}

// ---------------------------------------------------------------------------
// Seamless Horizonless Portal Transit + Hyperbolic Flight
// ---------------------------------------------------------------------------

/** Settle the camera after entering or ascending a base. */
export function triggerPortalTransitAnimation(kind = "enter", opts = {}) {
  if (state.viewMode !== "sky") return;
  if (state.flyAnimRafId) {
    cancelAnimationFrame(state.flyAnimRafId);
    state.flyAnimRafId = null;
  }
  const durationMs = opts.durationMs ?? 360;
  const startedAt = performance.now();

  // Compute gentle arrival glide: entering settles softly from slight pullback into panoramic view;
  // ascending glides softly outward from the portal just exited.
  const startRhoStep = kind === "enter" ? 0.34 : -0.26;
  let lastT = 0;
  const tick = () => {
    const now = performance.now();
    const t = Math.min(1, (now - startedAt) / durationMs);
    const ease = 1 - Math.pow(1 - t, 3);
    const dt = ease - lastT;
    lastT = ease;
    if (Math.abs(dt) > 1e-4) {
      boostSkyCameraZ(startRhoStep * dt);
    }
    drawOverlay();
    updateHud();
    if (t < 1) {
      state.flyAnimRafId = requestAnimationFrame(tick);
    } else {
      state.flyAnimRafId = null;
      drawOverlay();
    }
  };
  state.flyAnimRafId = requestAnimationFrame(tick);
}

/**
 * Smoothly fly into a child portal by aiming at its aperture, diving forward through
 * its dilating transparent window, and seamlessly rebasing into `portal.childSpecs`.
 */
export async function flyThroughPortalSmooth(portal) {
  if (!portal || state.transitionBusy) return;
  if (state.viewMode !== "sky") {
    await setContainerStack(portal.childSpecs, false, { resetFlight: true });
    showToast(`Entered portal ${portal.fullLabel} (depth ${portal.childSpecs.length})`);
    return;
  }
  state.transitionBusy = true;
  state.lastHandoffAt = performance.now();
  try {
    if (state.flyAnimRafId) {
      cancelAnimationFrame(state.flyAnimRafId);
      state.flyAnimRafId = null;
    }
    const targetS2 = complexToS2(portal.localCenter.re, portal.localCenter.im);
    // 10-frame rapid hyperbolic dive straight into the dilating transparent window (~160 ms)
    const frames = 10;
    for (let i = 0; i < frames; i++) {
      const dirCam = skyWorldToCamDir(state.skyLorentz, targetS2);
      aimCameraAtCamDir(dirCam);
      boostSkyCameraZ(0.22);
      drawOverlay();
      await new Promise((r) => requestAnimationFrame(r));
    }
    await setContainerStack(portal.childSpecs, false, { resetFlight: true, portalTransit: "enter" });
    showToast(`Entered ${portal.fullLabel} (depth ${portal.childSpecs.length})`, 2200);
  } finally {
    state.transitionBusy = false;
  }
}

export function startLoadingLoop(label = "Loading #camSphere…") {
  state.bootLoading = true;
  state.loadingLabel = label;
  if (state.loadingRafId) return;
  const tick = () => {
    if (!state.bootLoading && !state.transitionBusy) {
      state.loadingRafId = null;
      drawOverlay();
      return;
    }
    drawOverlay();
    state.loadingRafId = requestAnimationFrame(tick);
  };
  state.loadingRafId = requestAnimationFrame(tick);
}

export function stopLoadingLoop() {
  state.bootLoading = false;
  state.loadingLabel = "";
  if (state.loadingRafId && !state.transitionBusy) {
    cancelAnimationFrame(state.loadingRafId);
    state.loadingRafId = null;
  }
}

export async function flyHyperbolic(stepRho, allowDiscovery = false) {
  if (state.transitionBusy) return;
  const now = performance.now();
  const treadmillOn = Boolean(document.getElementById("treadmillChk")?.checked);
  const discoveryEnabled = allowDiscovery && treadmillOn;

  if (stepRho > 0) {
    // Ignore trackpad momentum after arrival; pulling back or turning re-arms flight.
    if (treadmillOn && !discoveryEnabled && state.leafApproach?.opened &&
        state.leafApproach.travel >= PORTAL_ENTER_RHO) return;
    if (discoveryEnabled) state.leafApproach = null;
    if (state.flightRho < MAX_IN_BASE_RHO || state.signedFlightRho < 0) {
      const clampedStep =
        state.signedFlightRho < 0
          ? stepRho
          : Math.min(stepRho, MAX_IN_BASE_RHO - state.flightRho);
      boostSkyCameraZ(clampedStep);
    } else if (!discoveryEnabled) {
      showToast("f64 horizon in active base (ρ=32) — zoom through a portal or hold Ctrl+Zoom", 1800);
    }

    // Resolve both kinds of target from the freshly projected frame. An Act
    // star can share the exact coordinates of its underlying child portal.
    keepLockedTargetCentered();
    drawOverlay(discoveryEnabled ? 0 : stepRho);
    updateHud();
    const approach = state.leafApproach;
    if (approach && !discoveryEnabled) {
      const { mint, travel } = approach;
      if (approach.opened) return;
      if (travel >= PORTAL_ENTER_RHO && now - state.lastHandoffAt > 560) {
        approach.opened = true;
        state.lastHandoffAt = now;
        state.keysDown.clear();
        if (mint.civicIdPath) {
          drawOverlay(); // Clear the approach hint even with reader camera sync off.
          window.dispatchEvent(new CustomEvent('aesa:open-civic-act', { detail: { idPath: mint.civicIdPath } }));
        } else {
          selectMint(mint.id);
          toggleBaseDocumentMinimized(false);
          toggleBaseDocumentOverlay(true);
          document.querySelector('#docBody .active-star')?.scrollIntoView({ block:'center' });
        }
      } else if (mint.civicIdPath && travel >= PORTAL_ENTER_RHO * .4 && !approach.prefetched) {
        approach.prefetched = true;
        prefetchCivicAct(mint.civicIdPath);
      }
      return;
    }

    // Seamless portal transit only on genuine forward flight.
    if (treadmillOn && state.viewMode === "sky" && state.signedFlightRho >= PORTAL_ENTER_RHO && now - state.lastHandoffAt > 560) {
      const w = dom.stage.clientWidth;
      const h = dom.stage.clientHeight;
      const centeredPortal = state.visiblePortals.find(v => isAlignedPortal(v, w, h))?.portal;
      if (centeredPortal) {
        state.transitionBusy = true;
        state.lastHandoffAt = now;
        startLoadingLoop(`Entering ${centeredPortal.fullLabel}…`);
        try {
          await setContainerStack(centeredPortal.childSpecs, false, { resetFlight: true, portalTransit: "enter" });
          showToast(`⬇ Passed through ${centeredPortal.fullLabel} (depth ${state.baseSpecs.length})`, 2200);
        } finally {
          state.transitionBusy = false;
          stopLoadingLoop();
        }
        return;
      }
    }

    const r = vNorm(state.camPos);

    if (discoveryEnabled && state.signedFlightRho > 0 && r >= DESCENT_RADIUS && now - state.lastHandoffAt > 420) {
      await attemptLineageDescent();
    }
    return;
  } else if (stepRho < 0) {
    // True signed hyperbolic pull-back:
    //   - When flying forward (`signedFlightRho > 0`), zoom-out smoothly unwinds forward flight.
    //   - Once past the panoramic overview (`signedFlightRho <= -1.25`), continuing to zoom out
    //     reliably ascends to the parent base at EVERY depth (including depth 3 ↔ 4 ↔ 5)!
    //   - At Root M (depth 0), gently clamp pull-back at `signedFlightRho >= -1.6` so you never
    //     run away to ρ = 30 behind the sphere!
    const atRoot = state.baseSpecs.length === 0;
    if (atRoot && state.signedFlightRho <= -1.6) {
      drawOverlay();
      updateHud();
      return;
    }
    boostSkyCameraZ(stepRho);

    if (
      !atRoot &&
      state.signedFlightRho <= -PORTAL_EXIT_RHO &&
      (discoveryEnabled || treadmillOn) &&
      now - state.lastHandoffAt > 560
    ) {
      await attemptLineageAscent();
      return;
    }
  }
  keepLockedTargetCentered();
  drawOverlay(stepRho);
  updateHud();
}

/** Find the mint or child portal closest to the viewport crosshair (or active selected mint). */
export function findCrosshairTarget() {
  const w = dom.stage.clientWidth;
  const h = dom.stage.clientHeight;
  const cx = w * 0.5, cy = h * 0.5;
  let best = null;
  let bestDist = Infinity;

  if (state.viewMode === "sky") {
    for (const m of state.mints) {
      const vec = getMintVecFor3D(m);
      if (vec.z <= 0.03) continue;
      const focal = Math.min(w, h) * state.camFovScale;
      const sx = cx + (vec.x / vec.z) * focal;
      const sy = cy - (vec.y / vec.z) * focal;
      const d = Math.hypot(sx - cx, sy - cy);
      if (d < bestDist) {
        bestDist = d;
        best = { kind: "mint", id: m.id, mint: m, label: m.label };
      }
    }
    for (const vp of state.visiblePortals) {
      const d = Math.hypot(vp.sx - cx, vp.sy - cy);
      if (d < bestDist) {
        bestDist = d;
        best = { kind: "portal", id: `portal:${vp.portal.key}`, portal: vp.portal, label: vp.portal.fullLabel };
      }
    }
  } else if (state.selectedMintId) {
    const m = state.mints.find((x) => x.id === state.selectedMintId);
    if (m) best = { kind: "mint", id: m.id, mint: m, label: m.label };
  }
  return best;
}

/** Re-aim camera so the Space-locked feature stays pinned dead-center in the crosshair. */
export function keepLockedTargetCentered() {
  if (!state.lockedTargetId) return;
  if (state.lockedTargetId.startsWith("portal:")) {
    const key = state.lockedTargetId.slice("portal:".length);
    const pt = getActiveChildPortals().find((p) => p.key === key);
    if (!pt) { state.lockedTargetId = null; return; }
    const s = complexToS2(pt.localCenter.re, pt.localCenter.im);
    if (state.viewMode === "sky") {
      aimCameraAtCamDir(skyWorldToCamDir(state.skyLorentz, s));
    } else if (state.viewMode !== "2d") {
      aimCameraAtDir(s);
    } else {
      state.camRe = pt.localCenter.re;
      state.camIm = pt.localCenter.im;
    }
    return;
  }
  const m = state.mints.find((x) => x.id === state.lockedTargetId);
  if (!m) { state.lockedTargetId = null; return; }
  if (state.viewMode === "sky") {
    aimCameraAtCamDir(getMintVecFor3D(m));
  } else if (state.viewMode !== "2d") {
    aimCameraAtDir(getMintVecFor3D(m));
  } else {
    const pt = getMintDrawCoord(m);
    state.camRe = pt.re;
    state.camIm = pt.im;
  }
}

export async function attemptLineageDescent(opts = {}) {
  if (state.transitionBusy) return;
  const allowSelectedFallback = Boolean(opts.allowSelectedFallback);
  state.transitionBusy = true;
  state.lastHandoffAt = performance.now();
  try {
    // 1. If the observer has Space-locked a child portal, enter it directly!
    if (state.lockedTargetId && state.lockedTargetId.startsWith("portal:")) {
      const key = state.lockedTargetId.slice("portal:".length);
      const lockedPt = getActiveChildPortals().find((p) => p.key === key);
      if (lockedPt) {
        state.lockedTargetId = null;
        await setContainerStack(lockedPt.childSpecs, false, { resetFlight: true });
        showToast(`⬇ Entered ${lockedPt.fullLabel} (depth ${state.baseSpecs.length})`);
        return;
      }
    }

    // 2. Portal nearest the crosshair in view (wider cone on explicit Shift+Enter)
    const portals = getActiveChildPortals();
    let bestPortal = null;
    if (state.viewMode === "2d") {
      const w = dom.stage.clientWidth;
      const h = dom.stage.clientHeight;
      let bestDist = Infinity;
      for (const pt of portals) {
        const dRe = pt.localCenter.re - state.camRe;
        const dIm = pt.localCenter.im - state.camIm;
        const halfH = (state.camHalfW * h) / Math.max(1, w);
        const normD = Math.hypot(dRe / Math.max(1e-12, state.camHalfW), dIm / Math.max(1e-12, halfH));
        if (normD < 0.65 && normD < bestDist) {
          bestDist = normD;
          bestPortal = pt;
        }
      }
    } else {
      let bestScore = allowSelectedFallback ? 0.72 : 0.84;
      for (const pt of portals) {
        const sPos = complexToS2(pt.localCenter.re, pt.localCenter.im);
        const dirCam =
          state.viewMode === "sky"
            ? skyWorldToCamDir(state.skyLorentz, sPos)
            : vNormalize(qRot(state.camQuat, sPos));
        const score = dirCam.z + (pt.populated ? 0.06 : 0);
        if (score > bestScore) {
          bestScore = score;
          bestPortal = pt;
        }
      }
    }

    if (bestPortal) {
      await setContainerStack(bestPortal.childSpecs, false, { resetFlight: true });
      showToast(`⬇ Descended into ${bestPortal.fullLabel} (depth ${state.baseSpecs.length}) — hyperbolic treadmill reset |a|=0`);
      return;
    }

    // 3. On explicit keyboard descent (Shift+Enter), also honor a selected mint whose base differs from current
    if (allowSelectedFallback && state.selectedMintId) {
      const sel = state.mints.find((x) => x.id === state.selectedMintId);
      if (sel && sel.baseSpecs && sel.baseSpecs.length > state.baseSpecs.length) {
        await setContainerStack(sel.baseSpecs, false, { resetFlight: true });
        showToast(`⬇ Entered ${sel.containerLabel || formatContainerLabel(sel.baseSpecs)} (depth ${state.baseSpecs.length})`);
        return;
      }
    }

    // 4. Otherwise try local minibrot discovery under the crosshair
    const cTarget = crosshairComplexInActiveFrame();
    const effHalfW =
      state.viewMode === "2d"
        ? Math.max(1e-6, Math.min(0.25, state.camHalfW * 0.35))
        : Math.max(1e-6, Math.min(0.18, 0.45 * Math.exp(-state.flightRho)));
    let hit = null;
    try {
      hit = await backend.localMinibrot({
        centerRe: cTarget.re,
        centerIm: cTarget.im,
        halfW: effHalfW,
      });
    } catch {}
    if (hit && hit.found) {
      const spec = {
        B0: hit.B0,
        B1: hit.B1,
        label: `P${hit.period}`,
        localCenter: hit.center,
      };
      await setContainerStack([...state.baseSpecs, spec], false, { resetFlight: true });
      showToast(`⬇ Discovered & descended into ${hit.label} (depth ${state.baseSpecs.length}) — treadmill reset |a|=0`);
      return;
    }

    showToast("Aim at a child portal or ∂M boundary to descend deeper", 1800);
  } finally {
    state.transitionBusy = false;
    drawOverlay();
    updateHud();
  }
}

export async function attemptLineageAscent() {
  if (state.transitionBusy) return;
  if (state.baseSpecs.length === 0) {
    showToast("Already at Root M (depth 0)", 1200);
    return;
  }
  state.transitionBusy = true;
  state.lastHandoffAt = performance.now();
  startLoadingLoop("Ascending…");
  try {
    const parentSpecs = state.baseSpecs.slice(0, -1);
    await setContainerStack(parentSpecs, false, { resetFlight: true, portalTransit: "ascend" });
    showToast(`⬆ Ascended to ${state.containerLabel} (depth ${state.baseSpecs.length})`);
  } finally {
    state.transitionBusy = false;
    stopLoadingLoop();
    drawOverlay();
    updateHud();
  }
}

export function toggleWorldlines() {
  const chk = document.getElementById("chkWorldline");
  if (!chk) return;
  chk.checked = !chk.checked;
  drawOverlay();
  showToast(chk.checked ? "Worldlines ON (in-view + edge labels)" : "Worldlines OFF", 1400);
}

// Smooth animated fly-to-mint (used on double-click of a mint in #camSphere!)
export function flyToMintSmooth(m, boostSteps = 1.6) {
  if (!m) return;
  if (state.flyAnimRafId) {
    cancelAnimationFrame(state.flyAnimRafId);
    state.flyAnimRafId = null;
  }
  centerCameraOnMint(m, true);
  if (state.viewMode !== "sky") return;

  const frames = 16;
  const perFrame = boostSteps / frames;
  let i = 0;
  const tick = () => {
    if (i >= frames || state.flightRho >= MAX_IN_BASE_RHO - 0.05) {
      state.flyAnimRafId = null;
      return;
    }
    const targetVec = getMintVecFor3D(m);
    aimCameraAtCamDir(targetVec);
    boostSkyCameraZ(perFrame);
    drawOverlay();
    updateHud();
    i++;
    state.flyAnimRafId = requestAnimationFrame(tick);
  };
  state.flyAnimRafId = requestAnimationFrame(tick);
}

// ---------------------------------------------------------------------------
// HUD, Populated Bases, Resource Manager & Breadcrumbs
// ---------------------------------------------------------------------------

export function renderPopulatedBasesAndResources() {
  const groups = new Map();

  // Prefer server-computed workspace container counts (covers all lazy/unloaded subtrees!)
  if (Array.isArray(state.workspaceContainers) && state.workspaceContainers.length > 0) {
    for (const c of state.workspaceContainers) {
      groups.set(c.key, {
        key: c.key,
        label: c.label,
        baseSpecs: c.baseSpecs || [],
        depth: c.depth,
        count: c.count,
        fullBytes: c.fullBytes || 0,
        relBytes: c.fullBytes || 0,
      });
    }
  } else {
    groups.set("ROOT", {
      key: "ROOT",
      label: "Root M",
      baseSpecs: [],
      depth: 0,
      count: 0,
      fullBytes: 0,
      relBytes: 0,
    });
  }

  let frameFullBytes = 0;
  let frameRelBytes = 0;
  let bvOk = 0;
  let maxDepth = 0;
  for (const g of groups.values()) {
    if (g.depth > maxDepth) maxDepth = g.depth;
  }

  for (const m of state.mints) {
    const bs = m.baseSpecs || [];
    const k = baseSpecsKey(bs);
    frameFullBytes += m.wireBytes || 0;
    frameRelBytes += m.relativeWireBytes ?? m.wireBytes ?? 0;
    if (m.withinBVRegime) bvOk++;
    if (bs.length > maxDepth) maxDepth = bs.length;

    if (!Array.isArray(state.workspaceContainers) || state.workspaceContainers.length === 0) {
      let g = groups.get(k);
      if (!g) {
        g = {
          key: k,
          label: formatContainerLabel(bs),
          baseSpecs: bs,
          depth: bs.length,
          count: 0,
          fullBytes: 0,
          relBytes: 0,
        };
        groups.set(k, g);
      }
      g.count++;
      g.fullBytes += m.wireBytes || 0;
      g.relBytes += m.relativeWireBytes ?? m.wireBytes ?? 0;
    }
  }

  const sorted = Array.from(groups.values()).sort((a, b) => a.depth - b.depth || b.count - a.count);

  const popSel = document.getElementById("populatedBaseSelect");
  const curKey = baseSpecsKey(state.baseSpecs);
  popSel.innerHTML = "";
  for (const g of sorted) {
    const opt = document.createElement("option");
    opt.value = g.key;
    opt.textContent = `${g.label} (d=${g.depth}, ${g.count} mints)`;
    if (g.key === curKey) opt.selected = true;
    popSel.appendChild(opt);
  }
  popSel._groupMap = groups;

  const totalCount = state.totalWorkspaceMints || state.mints.length;
  const totalActive = state.totalActiveMints || state.mints.length;
  const totalBytes = state.totalWorkspaceWireBytes || frameFullBytes;
  const planPolicy = state.projectionPlan ? state.projectionPlan.policy : "open-chi";
  document.getElementById("resTotalBadge").textContent = `${state.mints.length}/${totalCount} frame/ws`;
  const savedPct = frameFullBytes > 0 ? ((1 - frameRelBytes / frameFullBytes) * 100).toFixed(1) : "0.0";
  const pageNote =
    totalActive > state.mints.length
      ? ` (page ${state.activeOffset + 1}–${state.activeOffset + state.mints.length} of ${totalActive})`
      : "";
  document.getElementById("resourceSummaryKv").innerHTML = `
    <span class="k">Frame |p,a⟩</span><span class="v">${state.mints.length} landed${pageNote} (${state.mints.filter(passesActiveLens).length} pass) / ${totalCount} ws</span>
    <span class="k">Plan Policy</span><span class="v">${planPolicy} (${(state.planPortals || []).length} portals${state.projectionPlan?.truncated ? ", trunc" : ""})</span>
    <span class="k">Populated Bases</span><span class="v">${sorted.filter((g) => g.count > 0).length} containers (max d=${maxDepth})</span>
    <span class="k">Wire Full v4</span><span class="v">${frameFullBytes} B frame / ${totalBytes} B ws</span>
    <span class="k">Wire Anchor-Rel</span><span class="v">${frameRelBytes} B (${savedPct}% saved)</span>
    <span class="k">BV Regime</span><span class="v">${bvOk}/${state.mints.length} within Q·2^(L+1) ≤ √p</span>
    <span class="k">Active Scale</span><span class="v">10^${state.frameInfo.log10Scale.toFixed(1)} (P=${state.frameInfo.totalPeriod})</span>
  `;

  const tbody = document.getElementById("resContainersBody");
  tbody.innerHTML = "";
  for (const g of sorted) {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td style="color:${g.key === curKey ? "var(--cyan)" : "var(--text)"};" title="${escapeHtml(g.label)}">${escapeHtml(g.label)}</td>
      <td>${g.depth}</td>
      <td>${g.count}</td>
      <td>${g.relBytes}B</td>
    `;
    tr.addEventListener("click", () => setContainerStack([...g.baseSpecs], "force", { resetFlight: true }));
    tbody.appendChild(tr);
  }
  renderDagPanel();
}

export function renderDagPanel() {
  const kv = document.getElementById("dagSummaryKv");
  const badge = document.getElementById("dagStatusBadge");
  const sel = document.getElementById("workspaceSelect");
  if (!kv || !badge || !sel) return;

  const d = state.dagSummary;
  if (!d) {
    kv.innerHTML = `<span class="k">Status</span><span class="v">initializing…</span>`;
    return;
  }

  const eqCount = (d.equivocations || []).length;
  badge.textContent = eqCount > 0 ? `⚠ ${eqCount} fork` : `IPLD · ${d.totalSnapshots} snaps`;
  badge.className = eqCount > 0 ? "badge warn" : "badge ok";

  const headShort = d.headCid ? `${d.headCid.slice(0, 14)}…${d.headCid.slice(-6)}` : "empty";
  const spec = d.latestSpectrum;
  const specStr = spec
    ? `[${spec.power.slice(0, 5).map((v) => v.toFixed(2)).join(", ")}…] (${spec.mintCount}m, ${(spec.emptyVisitFraction * 100).toFixed(0)}% ∅)`
    : "—";

  kv.innerHTML = `
    <span class="k">Workspace</span><span class="v">${d.activeWorkspace} (${d.totalBlocks} blocks)</span>
    <span class="k">Head CID</span><span class="v copyable" id="copyHeadCidEl" title="${d.headCid || ""}">${headShort}</span>
    <span class="k">Witness Key</span><span class="v">${d.authorKeyId}</span>
    <span class="k">Wave Header</span><span class="v">${specStr}</span>
    <span class="k">Equivocation</span><span class="v">${eqCount === 0 ? "0 conflicts ✓" : `${eqCount} detected!`}</span>
  `;
  const copyHead = document.getElementById("copyHeadCidEl");
  if (copyHead && d.headCid) {
    copyHead.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(d.headCid);
        showToast("Copied head snapshot CIDv1!");
      } catch {
        showToast(d.headCid);
      }
    });
  }

  sel.innerHTML = "";
  for (const ws of d.workspaces || [d.activeWorkspace]) {
    const opt = document.createElement("option");
    opt.value = ws;
    opt.textContent = ws;
    if (ws === d.activeWorkspace) opt.selected = true;
    sel.appendChild(opt);
  }
}

export async function switchWorkspace(name) {
  let data;
  try {
    data = await backend.dagWorkspace(name);
  } catch (err) {
    showToast(`Workspace switch failed: ${err.message || err}`);
    return;
  }
  state.mints = data.mints || [];
  state.groove = data.groove || state.groove;
  state.dagSummary = data.dag || null;
  state.projectionPlan = data.plan || null;
  state.planPortals = data.portals || [];
  state.workspaceContainers = data.containers || [];
  state.totalActiveMints = data.totalActiveMints ?? state.mints.length;
  state.activeOffset = data.activeOffset ?? 0;
  state.hasMoreActiveMints = Boolean(data.hasMoreActiveMints);
  state.totalWorkspaceMints = data.totalWorkspaceMints ?? state.mints.length;
  state.totalWorkspaceWireBytes = data.totalWorkspaceWireBytes ?? 0;
  state.selectedMintId = state.mints[0]?.id ?? null;
  await setContainerStack([], "force", { resetFlight: true, skipVisitEmit: true });
  renderGroovePanel();
  renderMintList();
  renderInspector();
  showToast(`Switched to workspace "${state.dagSummary?.activeWorkspace ?? name}" (${state.totalWorkspaceMints} ws / ${state.mints.length} frame)`);
}

export async function handleBrokerDiscover() {
  const urlEl = document.getElementById("peerUrlInput");
  const tokenEl = document.getElementById("peerTokenInput");
  const btn = document.getElementById("brokerDiscoverBtn");
  const badge = document.getElementById("syncStatusBadge");
  const kv = document.getElementById("syncResultKv");
  const errEl = document.getElementById("syncErr");
  if (!urlEl || !btn) return;

  const brokerUrl = urlEl.value.trim();
  if (!brokerUrl) {
    if (errEl) errEl.textContent = "Enter a remote Spectral Broker URL (e.g. http://127.0.0.1:4180)";
    return;
  }
  if (errEl) errEl.textContent = "";
  btn.disabled = true;
  btn.textContent = "Discovering…";
  if (badge) {
    badge.textContent = "BROKER";
    badge.className = "badge tl";
  }

  try {
    const data = await backend.dagBrokerDiscover({
      brokerUrl,
      bearerToken: tokenEl ? tokenEl.value.trim() : "",
      autoSync: true,
      baseSpecs: state.baseSpecs,
      timelineModulus: state.lensModulus.toString(),
      timelineResidue: state.lensResidue.toString(),
    });
    const d = data.discovered;
    if (data.dag) state.dagSummary = data.dag;
    if (data.frame) {
      const fr = data.frame;
      if (Array.isArray(fr.mints)) state.mints = fr.mints;
      if (fr.plan) state.projectionPlan = fr.plan;
      if (Array.isArray(fr.portals)) state.planPortals = fr.portals;
      if (Array.isArray(fr.containers)) state.workspaceContainers = fr.containers;
      if (typeof fr.totalActiveMints === "number") state.totalActiveMints = fr.totalActiveMints;
      if (typeof fr.totalWorkspaceMints === "number") state.totalWorkspaceMints = fr.totalWorkspaceMints;
      if (typeof fr.totalWorkspaceWireBytes === "number") state.totalWorkspaceWireBytes = fr.totalWorkspaceWireBytes;
    }
    const okCount = (d.synced || []).filter((x) => x.ok).length;
    const totalImported = (d.synced || []).reduce((acc, x) => acc + (x.importedMints || 0), 0);
    if (badge) {
      badge.textContent = `${d.matches.length} MATCHED`;
      badge.className = "badge ok";
    }
    if (kv) {
      kv.innerHTML =
        `<span class="k">Resonant Peers</span><span class="v">${d.matches.length}</span>` +
        `<span class="k">Auto-Synced</span><span class="v">${okCount} peers (+${totalImported} mints)</span>`;
    }
    renderMintList();
    renderResources();
    renderInspector();
    drawOverlay();
    showToast(`Broker matched ${d.matches.length} peer(s); synced +${totalImported} mints`);
  } catch (err) {
    if (errEl) errEl.textContent = String(err);
  } finally {
    btn.disabled = false;
    btn.textContent = "Broker Discover";
  }
}

export async function handlePeerSyncPull() {
  const urlEl = document.getElementById("peerUrlInput");
  const tokenEl = document.getElementById("peerTokenInput");
  const btn = document.getElementById("syncPullBtn");
  const badge = document.getElementById("syncStatusBadge");
  const kv = document.getElementById("syncResultKv");
  const meter = document.getElementById("syncResonanceMeter");
  const bar = document.getElementById("syncResonanceBar");
  const errEl = document.getElementById("syncErr");
  if (!urlEl || !btn) return;

  const peerUrl = urlEl.value.trim();
  if (!peerUrl) {
    if (errEl) errEl.textContent = "Enter a remote peer API URL (e.g. http://127.0.0.1:4180)";
    return;
  }
  if (errEl) errEl.textContent = "";
  btn.disabled = true;
  btn.textContent = "Syncing…";
  if (badge) {
    badge.textContent = "PULLING";
    badge.className = "badge tl";
  }

  try {
    const data = await backend.dagSyncPull({
      peerUrl,
      bearerToken: tokenEl ? tokenEl.value.trim() : "",
      baseSpecs: state.baseSpecs,
      timelineModulus: state.lensModulus.toString(),
      timelineResidue: state.lensResidue.toString(),
    });

    const s = data.sync;
    state.lastSyncResult = s;
    if (data.dag) state.dagSummary = data.dag;
    if (data.frame) {
      const fr = data.frame;
      if (Array.isArray(fr.mints)) state.mints = fr.mints;
      if (fr.plan) state.projectionPlan = fr.plan;
      if (Array.isArray(fr.portals)) state.planPortals = fr.portals;
      if (Array.isArray(fr.containers)) state.workspaceContainers = fr.containers;
      if (typeof fr.totalActiveMints === "number") state.totalActiveMints = fr.totalActiveMints;
      if (typeof fr.activeOffset === "number") state.activeOffset = fr.activeOffset;
      state.hasMoreActiveMints = Boolean(fr.hasMoreActiveMints);
      if (typeof fr.totalWorkspaceMints === "number") state.totalWorkspaceMints = fr.totalWorkspaceMints;
      if (typeof fr.totalWorkspaceWireBytes === "number") state.totalWorkspaceWireBytes = fr.totalWorkspaceWireBytes;
      if (!state.mints.some((m) => m.id === state.selectedMintId)) {
        state.selectedMintId = state.mints[0]?.id ?? null;
      }
    }

    const resVal = typeof s.spectralResonance === "number" ? s.spectralResonance : null;
    const eqCount = (s.equivocations || []).length;
    if (badge) {
      badge.textContent = eqCount > 0 ? `⚠ ${eqCount} FORK` : s.skipped ? "IN SYNC ✓" : "DELTA ✓";
      badge.className = eqCount > 0 ? "badge warn" : "badge ok";
    }
    if (kv) {
      const resText = resVal !== null ? `${(resVal * 100).toFixed(1)}% cosine` : "—";
      const sinceText = s.sinceCid ? `${s.sinceCid.slice(0, 14)}…` : "full genesis";
      kv.innerHTML = `
        <span class="k">Peer</span><span class="v">${escapeHtml(s.peerUrl)}</span>
        <span class="k">Delta</span><span class="v">${s.skipped ? "already ancestor (0 pages)" : `+${s.importedSnapshots} snaps, +${s.importedMints} mints, +${s.importedMediaBlocks || 0} media (${s.pagesFetched} pg)`}</span>
        <span class="k">Since</span><span class="v">${sinceText}</span>
        <span class="k">Resonance</span><span class="v">${resText}</span>
        <span class="k">Equivocation</span><span class="v">${eqCount === 0 ? "0 conflicts ✓" : `${eqCount} fork(s)!`}</span>
      `;
    }
    if (meter && bar) {
      if (resVal !== null) {
        meter.style.display = "block";
        bar.style.width = `${Math.max(4, Math.min(100, resVal * 100))}%`;
      } else {
        meter.style.display = "none";
      }
    }

    renderMintList();
    renderInspector();
    drawOverlay();
    showToast(
      s.skipped
        ? `Peer ${s.peerUrl} already in sync (0 delta pages)`
        : `Synced delta from ${s.peerUrl}: +${s.importedMints} mints, +${s.importedMediaBlocks || 0} media`,
    );
  } catch (e) {
    if (errEl) errEl.textContent = String(e);
    if (badge) {
      badge.textContent = "ERR";
      badge.className = "badge warn";
    }
  } finally {
    btn.disabled = false;
    btn.textContent = "Pull Delta";
  }
}

export async function emitEmptyVisitForCurrentContainer() {
  const chk = document.getElementById("emitVisitChk");
  if (!chk || !chk.checked) return;
  const key = baseSpecsKey(state.baseSpecs);
  if (key === state.lastVisitedContainerKey) return;
  state.lastVisitedContainerKey = key;
  try {
    const pStart = document.getElementById("mintPStart").value.trim() || "1009";
    const data = await backend.visit({
      baseSpecs: state.baseSpecs,
      timelineModulus: state.lensModulus.toString(),
      timelineResidue: state.lensResidue.toString(),
      pStart,
    });
    if (data && data.mint) {
      state.mints.unshift(data.mint);
      if (data.dag) state.dagSummary = data.dag;
      try {
        document.getElementById("mintPStart").value = (BigInt(data.mint.p) + 1n).toString();
      } catch {}
      renderMintList();
      drawOverlay();
    }
  } catch {
    // non-fatal background visit tick
  }
}

export function updateHud() {
  const scaleExp = Number.isFinite(state.frameInfo.log10Scale)
    ? `10^${state.frameInfo.log10Scale.toFixed(1)}`
    : "—";
  const passCount = state.mints.filter(passesActiveLens).length;
  const rFlight = vNorm(state.camPos);
  const rho = state.flightRho;
  const mag = Math.exp(rho);
  const magStr = mag >= 1e4 ? `${mag.toExponential(1)}×` : `${mag.toFixed(1)}×`;

  document.getElementById("hdrLens").textContent = formatLensLabel();
  document.getElementById("mintLensTag").textContent = formatLensLabel();
  document.getElementById("lensMatchBadge").textContent = `${passCount}/${state.mints.length} pass`;
  document.getElementById("hdrContainer").textContent = `${state.containerLabel} (d=${state.baseSpecs.length})`;
  document.getElementById("hdrContainer").title = `${state.containerLabel} (d=${state.baseSpecs.length})`;
  document.getElementById("hdrZoom").textContent =
    state.viewMode === "2d"
      ? `halfW: ${state.camHalfW < 1e-4 ? state.camHalfW.toExponential(2) : state.camHalfW.toPrecision(3)}`
      : `zoom ${magStr} · ρ=${rho.toFixed(2)}`;
  document.getElementById("hdrMints").textContent =
    state.totalActiveMints > state.mints.length
      ? `mints: ${state.mints.length}/${state.totalActiveMints}`
      : `mints: ${state.mints.length}`;

  const cCross = crosshairComplexInActiveFrame();
  if (state.viewMode !== "2d") {
    document.getElementById("hudCursor").textContent = fmtC(cCross.re, cCross.im, 5);
  }
  document.getElementById("hudCenter").textContent = `${state.containerLabel} (d=${state.baseSpecs.length})`;
  const lockTag = state.lockedTargetId ? " · ◎ LOCK" : "";
  document.getElementById("hudHalfW").textContent =
    state.viewMode === "2d"
      ? `halfW=${state.camHalfW < 1e-4 ? state.camHalfW.toExponential(2) : state.camHalfW.toPrecision(3)}${lockTag}`
      : `zoom=${magStr} (ρ=${rho.toFixed(2)}, |a|=${rFlight.toFixed(3)}) · wrap R=${state.wrapRadius.toFixed(2)}${lockTag}`;
  document.getElementById("hudEngine").textContent =
    `${state.lastEngine} · scale≈${scaleExp}`;

  document.getElementById("hudAscendBtn").disabled = state.baseSpecs.length === 0;
  document.getElementById("hudBlackSkyBtn").classList.toggle("active-toggle", state.blackSky);
  const minimal = document.getElementById("hudMinimalBtn");
  const nextLabel = state.minimalMode ? 'Inspector' : 'Minimal';
  if (minimal.textContent !== nextLabel) minimal.textContent = nextLabel;
  document.getElementById("blackSkyChk").checked = state.blackSky;

  const locked = document.getElementById("lockCameraChk").checked;
  document.getElementById("camLockBadge").textContent = locked ? "LOCKED" : "AUTO-FOCUS";
  document.getElementById("hudLockBtn").textContent = locked ? "🔒 Locked" : "🔓 Auto";

  const q = state.camQuat;
  document.getElementById("camHudKv").innerHTML = `
    <span class="k">View</span><span class="v">${state.viewMode.toUpperCase()} ${state.blackSky ? "· BLACK SKY" : ""}</span>
    <span class="k">Flight (H³)</span><span class="v">zoom ${magStr} · ρ=${rho.toFixed(2)} · |a|=${rFlight.toFixed(4)}</span>
    <span class="k">Quat q</span><span class="v">(${q.w.toFixed(2)}, ${q.x.toFixed(2)}, ${q.y.toFixed(2)}, ${q.z.toFixed(2)})</span>
    <span class="k">Lineage</span><span class="v">d=${state.baseSpecs.length} · P=${state.frameInfo.totalPeriod} · 10^${state.frameInfo.log10Scale.toFixed(1)}</span>
    <span class="k">Lens ⟨Q,r|</span><span class="v">${formatLensLabel()} (${passCount}/${state.mints.length} pass)</span>
  `;
}

export function renderBreadcrumbs() {
  const el = document.getElementById("breadcrumbs");
  el.innerHTML = "";
  const lineage = document.getElementById('omniLineage');
  lineage.replaceChildren();
  const labels = ['Root M', ...state.baseSpecs.map(s => s.label || `P${s.B0.length}(${s.B0})`)];
  labels.forEach((label, depth) => {
    const go = () => setContainerStack(state.baseSpecs.slice(0, depth), 'force', { resetFlight:true });
    if (depth) {
      const sep = document.createElement('span');
      sep.className = 'crumb-sep';
      sep.textContent = '→';
      el.append(sep);
      lineage.append(' → ');
    }
    const crumb = document.createElement('span');
    crumb.className = 'crumb';
    crumb.textContent = label;
    crumb.onclick = go;
    el.append(crumb);
    const current = depth === state.baseSpecs.length;
    const step = document.createElement(current ? 'span' : 'button');
    step.textContent = label;
    if (current) step.setAttribute('aria-current', 'location');
    else step.onclick = go;
    lineage.append(step);
  });
  lineage.scrollLeft = lineage.scrollWidth;
  document.getElementById('stepOutBtn').disabled = state.baseSpecs.length === 0;
  state.containerLabel = formatContainerLabel(state.baseSpecs);
  updateHud();
}

export function updateSkyLineage(next, refresh = false) {
  const levels = refresh ? new Array(next.length) : nextSkyLineage(
    state.baseSpecs, next, state.skyLineage, state.planPortals, state.mints,
  );
  state.skyLineage = levels;
  // Hover belongs to the outgoing projection, never to its replacement.
  const hoverSearch = document.getElementById('skyHoverSearch');
  hoverSearch.classList.remove('open');
  hoverSearch.setAttribute('aria-hidden', 'true');
  // Direct jumps (including Atlas and mint links) can skip several frames.
  // Fill only missing prefixes, without changing the active page or emitting visits.
  // Bound background reads even for arbitrarily deep repeated χ steps.
  async function fillMissing() {
    const depths = [0];
    for (let i = next.length - 1; i > 0 && depths.length < 8; i--) depths.push(i);
    for (const depth of depths) {
      if (state.skyLineage !== levels) return;
      if (levels[depth]) continue;
      try {
        const frame = await backend.frame({ baseSpecs:next.slice(0, depth), maxActiveMints:48,
          timelineModulus:String(state.lensModulus), timelineResidue:String(state.lensResidue) });
        if (state.skyLineage !== levels) return;
        levels[depth] = skyLevel(frame.portals, frame.mints);
        drawOverlay();
      } catch { /* A missing backdrop must not interrupt navigation. */ }
    }
  }
  // Queue the destination read first; never hold up the active sky for context.
  if (next.length && levels.includes(undefined)) queueMicrotask(fillMissing);
}

export async function setContainerStack(newSpecs, focusCamera = true, opts = {}) {
  updateSkyLineage(newSpecs);
  state.baseSpecs = newSpecs;
  state.highPrecReStr = null;
  state.highPrecImStr = null;
  state.localHit = null;
  document.getElementById("localHitBox").style.display = "none";
  state.camFovScale = 0.88;
  renderBreadcrumbs();

  const frameBody = {
    baseSpecs: state.baseSpecs,
    timelineModulus: state.lensModulus.toString(),
    timelineResidue: state.lensResidue.toString(),
    maxActiveMints: state.framePageSize,
  };
  if (typeof opts.activeOffset === "number") {
    frameBody.activeOffset = opts.activeOffset;
  }
  const shouldSpin = !state.bootLoading && !state.transitionBusy;
  if (shouldSpin) {
    startLoadingLoop(`Loading ${newSpecs.length ? (newSpecs[newSpecs.length - 1]?.label || "base") : "Root M"}…`);
  }
  let frame = null;
  try {
    frame = await backend.frame(frameBody);
  } catch {}
  finally {
    if (shouldSpin) stopLoadingLoop();
  }
  if (frame) {
    if (Array.isArray(frame.enrichedSpecs) && frame.enrichedSpecs.length === state.baseSpecs.length) {
      state.baseSpecs = frame.enrichedSpecs;
      renderBreadcrumbs();
    }
    state.frameInfo = {
      depth: frame.depth,
      totalPeriod: frame.totalPeriod || String(frame.period),
      log10Scale: frame.log10Scale,
      fitsInGlobalF64: frame.fitsInGlobalF64 !== false,
    };
    // Update active frame mints & server-computed ProjectionPlan portals (lazy frame fetch!)
    if (Array.isArray(frame.mints)) {
      state.mints = frame.mints;
      if (!state.mints.some((m) => m.id === state.selectedMintId)) {
        state.selectedMintId = state.mints[0]?.id ?? null;
      }
    }
    if (frame.plan) state.projectionPlan = frame.plan;
    if (Array.isArray(frame.portals)) state.planPortals = frame.portals;
    if (Array.isArray(frame.containers)) state.workspaceContainers = frame.containers;
    state.civicEdges = Array.isArray(frame.civicEdges) ? frame.civicEdges : [];
    state.totalActiveMints =
      typeof frame.totalActiveMints === "number" ? frame.totalActiveMints : state.mints.length;
    state.activeOffset = typeof frame.activeOffset === "number" ? frame.activeOffset : 0;
    state.hasMoreActiveMints = Boolean(frame.hasMoreActiveMints);
    if (typeof frame.totalWorkspaceMints === "number") state.totalWorkspaceMints = frame.totalWorkspaceMints;
    if (typeof frame.totalWorkspaceWireBytes === "number") state.totalWorkspaceWireBytes = frame.totalWorkspaceWireBytes;

    // Frame the newly entered container's mints & portals panoramically in H³ so entering any base
    // never drops the camera at (0,0,0) staring into empty void!
    if (opts.resetFlight && state.viewMode !== "2d") {
      frameActiveSkyConstellation();
      if (opts.portalTransit) {
        triggerPortalTransitAnimation(opts.portalTransit);
      }
    }

    const localMode = isLocalRebaseMode();
    const targetView = localMode ? (frame.localView || [-0.65, 0, 1.9]) : frame.suggestedView;
    if (focusCamera === "force" || (focusCamera && !document.getElementById("lockCameraChk").checked) || localMode) {
      state.camRe = targetView[0];
      state.camIm = targetView[1];
      state.camHalfW = targetView[2];
      renderMain(false, updateHud);
    }
  } else if (opts.resetFlight && state.viewMode !== "2d") {
    frameActiveSkyConstellation();
  }

  await refreshGroove(document.getElementById("primeInput").value);
  renderMintList();
  renderInspector();
  if (state.selectedMintId) {
    ensureSelectedMintRays(state.selectedMintId);
  }
  renderPopulatedBasesAndResources();
  if (!opts.skipVisitEmit) {
    emitEmptyVisitForCurrentContainer();
  }
  drawOverlay();
}

export function renderGroovePanel() {
  const g = state.groove;
  if (!g) return;
  document.getElementById("grooveLBadge").textContent = `L=${g.cellBits} (def ${g.defaultCellBits})`;
  document.getElementById("primeInput").value = g.p;
  document.getElementById("grooveKv").innerHTML = `
    <span class="k">Prime tick p</span><span class="v">${g.p}</span>
    <span class="k">Φ_L prefix</span><span class="v">.${g.modelPrefix}… (idx ${g.cellIndex})</span>
    <span class="k">Cell [lo, hi)</span><span class="v">[${truncateMiddle(g.loRational, 20)}, ${truncateMiddle(g.hiRational, 20)})</span>
    <span class="k">Home wake</span><span class="v">${g.perceptual.homeWake ?? "main cardioid"}</span>
    <span class="k">Kneading</span><span class="v">${g.perceptual.midpointKneading}</span>
  `;
}

export async function stepFramePage(direction) {
  const total = state.totalActiveMints || state.mints.length;
  const pageSize = state.framePageSize || 1024;
  if (total <= pageSize) return;
  const nextOffset =
    direction < 0
      ? Math.max(0, state.activeOffset - pageSize)
      : Math.min(Math.max(0, total - pageSize), state.activeOffset + pageSize);
  if (nextOffset === state.activeOffset) return;
  await setContainerStack([...state.baseSpecs], false, {
    skipVisitEmit: true,
    activeOffset: nextOffset,
  });
}

export function renderMintList() {
  const list = document.getElementById("mintList");
  list.innerHTML = "";
  const totalActive = state.totalActiveMints || state.mints.length;
  const pageBadge = document.getElementById("mintPageBadge");
  const pagerBar = document.getElementById("mintPagerBar");
  const pageLabel = document.getElementById("mintPageLabel");
  const prevBtn = document.getElementById("mintPagePrevBtn");
  const nextBtn = document.getElementById("mintPageNextBtn");

  if (pageBadge) {
    pageBadge.textContent =
      totalActive > state.mints.length
        ? `${state.mints.length}/${totalActive}`
        : `${state.mints.length}`;
  }
  if (pagerBar && pageLabel && prevBtn && nextBtn) {
    if (totalActive > state.mints.length) {
      pagerBar.style.display = "flex";
      const start = state.activeOffset + 1;
      const end = state.activeOffset + state.mints.length;
      pageLabel.textContent = `${start}–${end} of ${totalActive}`;
      prevBtn.disabled = state.activeOffset <= 0;
      nextBtn.disabled = end >= totalActive;
    } else {
      pagerBar.style.display = "none";
    }
  }

  // Cap sidebar DOM list to 250 items for instant layout even when frame holds 1,024 landed mints
  const maxDomRows = 250;
  const shown = state.mints.length > maxDomRows ? state.mints.slice(0, maxDomRows) : state.mints;
  for (const m of shown) {
    const match = passesActiveLens(m);
    const div = document.createElement("div");
    div.className =
      "mint-item" +
      (m.id === state.selectedMintId ? " active" : "") +
      (m.id === state.replayingId ? " replaying" : "") +
      (!match ? " dimmed" : "");
    div.innerHTML = `
      <div class="mint-top">
        <span>${escapeHtml(m.label)}</span>
        <span>
          ${match && state.lensModulus > 1n ? `<span class="badge match">⟨Q,r| ✓</span>` : ""}
          <span class="badge ok">${m.consistent ? "✓" : "✗"} L*=${m.matchedDepth}</span>
        </span>
      </div>
      <div class="mint-sub">p=${m.p} · ${m.wireBytes}B (rel ${m.relativeWireBytes ?? m.wireBytes}B) v4 · ${fmtC(m.c.re, m.c.im, 4)}</div>
    `;
    div.addEventListener("click", () => selectMint(m.id));
    div.addEventListener("dblclick", () => flyToMintSmooth(m));
    list.appendChild(div);
  }
  if (state.mints.length > maxDomRows) {
    const note = document.createElement("div");
    note.className = "mint-sub";
    note.style.textAlign = "center";
    note.style.padding = "6px 0";
    note.textContent = `Showing ${maxDomRows} of ${state.mints.length} landed frame mints (all ${state.mints.length} rendered on canvas)`;
    list.appendChild(note);
  }
  renderPopulatedBasesAndResources();
  updateHud();
  renderBaseDocumentOverlay();
}

let docOverlayOpen = false;
let docOverlayRawMode = false;
let docOverlayMinimized = false;
let docLastRecomposed = null;
const docNavHistory = [];

/** Jump back to the previous base in the Base Document Reader navigation stack. */
export async function navigateBackBaseDocument() {
  if (docNavHistory.length === 0) {
    // Fallback: go up one container level if we're inside a child base
    if (state.baseSpecs.length > 0) {
      await setContainerStack(state.baseSpecs.slice(0, -1), "force", { resetFlight: true });
      const bodyEl = document.getElementById("docBody");
      if (bodyEl) bodyEl.scrollTop = 0;
    }
    return;
  }
  const prevSpecs = docNavHistory.pop();
  await setContainerStack(prevSpecs, "force", { resetFlight: true });
  const bodyEl = document.getElementById("docBody");
  if (bodyEl) bodyEl.scrollTop = 0;
}

/** Match a container or portal name against a `[[wikilink]]` target (supports exact, suffix, or filename match). */
function matchesWikilinkName(candidateRaw, targetLower) {
  const c = String(candidateRaw || "").trim().toLowerCase();
  if (!c) return false;
  if (c === targetLower) return true;
  if (c.replace(/\.md$/i, "") === targetLower) return true;
  const tail = c.split("→").pop().trim();
  if (tail === targetLower || tail.replace(/\.md$/i, "") === targetLower) return true;
  const leafName = tail.split("/").pop().trim();
  if (leafName === targetLower || leafName.replace(/\.md$/i, "") === targetLower) return true;
  return false;
}

/** Jump to a named base, portal, or matching star referenced by a `[[wikilink]]`. */
export async function jumpToWikilinkTarget(targetRaw, opts = {}) {
  const target = String(targetRaw || "").trim();
  if (!target) return false;
  const lower = target.toLowerCase();
  const basePathSnapshot = state.baseSpecs.map((s) => ({ ...s }));

  // 1. Populated workspace containers anywhere in the sky
  const existingContainer = (state.workspaceContainers || []).find((c) => {
    const specs = c.baseSpecs || [];
    if (specs.length === 0) return false;
    if (matchesWikilinkName(c.label, lower)) return true;
    const tip = specs[specs.length - 1];
    return tip && matchesWikilinkName(tip.label, lower);
  });
  if (existingContainer && Array.isArray(existingContainer.baseSpecs)) {
    if (docOverlayOpen) docNavHistory.push(basePathSnapshot);
    await setContainerStack([...existingContainer.baseSpecs], "force", { resetFlight: true });
    const bodyEl = document.getElementById("docBody");
    if (bodyEl) bodyEl.scrollTop = 0;
    showToast(`Opened [[${target}]] base ✓`, 2600);
    return true;
  }

  // 2. Active frame child portals (e.g. direct children inside the current container!)
  const existingPortal = (state.planPortals || []).find(
    (pt) =>
      matchesWikilinkName(pt.fullLabel, lower) ||
      matchesWikilinkName(pt.step?.label, lower),
  );
  if (existingPortal && Array.isArray(existingPortal.childSpecs)) {
    if (docOverlayOpen) docNavHistory.push(basePathSnapshot);
    await setContainerStack([...existingPortal.childSpecs], "force", { resetFlight: true });
    const bodyEl = document.getElementById("docBody");
    if (bodyEl) bodyEl.scrollTop = 0;
    showToast(`Entered [[${target}]] portal ✓`, 2600);
    return true;
  }

  // 3. Direct base-step jump when the clicked line includes an explicit `base:B0:B1` coordinate (e.g. quine MANIFEST!)
  if (typeof opts.baseStepKey === "string" && /^[01]+:[01]+$/.test(opts.baseStepKey)) {
    const [B0, B1] = opts.baseStepKey.split(":");
    if (docOverlayOpen) docNavHistory.push(basePathSnapshot);
    await setContainerStack(
      [...basePathSnapshot, { B0, B1, label: target }],
      "force",
      { resetFlight: true },
    );
    const bodyEl = document.getElementById("docBody");
    if (bodyEl) bodyEl.scrollTop = 0;
    showToast(`Entered [[${target}]] base ✓`, 2600);
    return true;
  }

  // 4. Stars in current frame whose label matches target (only if NOT a self-reference to the link line itself)
  const matchingStar = state.mints.find((x) => {
    if (opts.sourceMintId && x.id === opts.sourceMintId) return false;
    return (x.label || "").toLowerCase().includes(lower);
  });
  if (matchingStar) {
    selectMint(matchingStar.id);
    if (docOverlayOpen) {
      const bodyEl = document.getElementById("docBody");
      const targetRow = bodyEl?.querySelector(`[data-doc-mint-id="${CSS.escape(matchingStar.id)}"]`);
      if (targetRow) {
        bodyEl.querySelectorAll(".active-star").forEach((n) => n.classList.remove("active-star"));
        targetRow.classList.add("active-star");
        targetRow.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    }
    showToast(`Focused star matching [[${target}]] ✓`, 2500);
    return true;
  }

  showToast(`No base named "${target}" yet — drop ${target}.md to materialize it!`, 4000);
  return false;
}

export function isBaseDocumentOverlayOpen() {
  return docOverlayOpen;
}

export function toggleBaseDocumentOverlay(forceState) {
  const overlay = document.getElementById("docOverlay");
  const hudBtn = document.getElementById("hudDocBtn");
  if (!overlay) return;
  docOverlayOpen = typeof forceState === "boolean" ? forceState : !docOverlayOpen;
  overlay.classList.toggle("open", docOverlayOpen);
  overlay.setAttribute("aria-hidden", docOverlayOpen ? "false" : "true");
  if (hudBtn) hudBtn.classList.toggle("active-toggle", docOverlayOpen);
  if (docOverlayOpen) {
    renderBaseDocumentOverlay();
  }
}

export function toggleBaseDocumentMinimized(forceState) {
  const sheet = document.getElementById("docSheet") || document.querySelector("#docOverlay .doc-sheet");
  const minBtn = document.getElementById("docMinBtn");
  if (!sheet) return;
  docOverlayMinimized = typeof forceState === "boolean" ? forceState : !docOverlayMinimized;
  sheet.classList.toggle("is-minimized", docOverlayMinimized);
  if (minBtn) {
    minBtn.textContent = docOverlayMinimized ? "▸" : "▾";
    minBtn.title = docOverlayMinimized ? "Expand Reader" : "Minimize to title bar";
  }
}

export function toggleBaseDocumentRawMode() {
  docOverlayRawMode = !docOverlayRawMode;
  const rawBtn = document.getElementById("docRawToggleBtn");
  if (rawBtn) {
    rawBtn.textContent = docOverlayRawMode ? "Rendered" : "Raw";
    rawBtn.classList.toggle("active-toggle", docOverlayRawMode);
  }
  renderBaseDocumentOverlay();
}

export async function copyRecomposedBaseDocument() {
  if (!docLastRecomposed || !docLastRecomposed.rawText) {
    showToast("No molecules in this base to copy");
    return;
  }
  try {
    await navigator.clipboard.writeText(docLastRecomposed.rawText);
    showToast(`Copied recomposed document (${docLastRecomposed.entries.length} molecules) ✓`);
  } catch {
    showToast("Clipboard unavailable — use Download instead");
  }
}

export function downloadRecomposedBaseDocument() {
  if (!docLastRecomposed || !docLastRecomposed.rawText) {
    showToast("No molecules in this base to download");
    return;
  }
  const rawTip = (state.containerLabel || "base").split("→").pop().trim();
  const baseNameOnly = rawTip.split("/").pop().trim();
  const hasExt = /\.[a-zA-Z0-9]{1,8}$/.test(baseNameOnly);
  const safeBase = baseNameOnly.replace(/[^a-zA-Z0-9._-]+/g, "_") || "base";
  const filename = hasExt
    ? safeBase
    : `${safeBase}.${docLastRecomposed.mode === "markdown" ? "md" : "txt"}`;
  const blob = new Blob([docLastRecomposed.rawText], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  showToast(`Downloaded ${filename} (${docLastRecomposed.entries.length} recomposed molecules) ✓`);
}

export function renderBaseDocumentOverlay() {
  const overlay = document.getElementById("docOverlay");
  const titleEl = document.getElementById("docTitle");
  const metaEl = document.getElementById("docMeta");
  const bodyEl = document.getElementById("docBody");
  const hudBtn = document.getElementById("hudDocBtn");

  // Keep HUD button indicator fresh even when overlay is closed
  const passing = state.mints.filter(passesActiveLens);
  if (hudBtn) {
    hudBtn.textContent = passing.length > 0 ? `📄 Read (${passing.length})` : "📄 Read Base";
    hudBtn.classList.toggle("active-toggle", docOverlayOpen);
  }
  if (!overlay || !docOverlayOpen || !bodyEl) return;

  const recomposed = recomposeMolecules(passing);
  docLastRecomposed = recomposed;

  const totalWire = recomposed.entries.reduce((acc, e) => acc + (e.wireBytes || 0), 0);
  const lensTag = state.lensModulus > 1n ? ` · ${formatLensLabel()}` : "";
  if (titleEl) titleEl.textContent = state.containerLabel || "Root M";
  if (metaEl) {
    metaEl.textContent = `${recomposed.entries.length} molecule${recomposed.entries.length === 1 ? "" : "s"} · ${fmtBytes(totalWire)} wire · ascending prime p${lensTag}`;
  }
  const backBtn = document.getElementById("docBackBtn");
  if (backBtn) {
    const canBack = docNavHistory.length > 0 || state.baseSpecs.length > 0;
    backBtn.style.display = canBack ? "inline-flex" : "none";
    backBtn.textContent = docNavHistory.length > 0 ? "← Back" : "↑ Up";
  }

  bodyEl.classList.toggle("raw-mode", docOverlayRawMode);
  if (docOverlayRawMode) {
    bodyEl.textContent = recomposed.rawText || "(No molecules in this base under active lens)";
    return;
  }

  const prevScroll = bodyEl.scrollTop;
  bodyEl.innerHTML = renderRecomposedDocumentHtml(recomposed);
  bodyEl.scrollTop = prevScroll;

  // Highlight currently selected star inside the reader
  if (state.selectedMintId) {
    const activeRow = bodyEl.querySelector(`[data-doc-mint-id="${CSS.escape(state.selectedMintId)}"]`);
    if (activeRow) activeRow.classList.add("active-star");
  }

  // Click any line -> focus & highlight its exact star in #camSphere behind the glass!
  bodyEl.querySelectorAll("[data-doc-mint-id]").forEach((el) => {
    el.addEventListener("click", (ev) => {
      if (ev.target.closest("a, button")) return;
      const mid = el.getAttribute("data-doc-mint-id");
      if (!mid) return;
      const prevScroll = bodyEl.scrollTop;
      selectMint(mid);
      bodyEl.scrollTop = prevScroll;
      const freshRow = bodyEl.querySelector(`[data-doc-mint-id="${CSS.escape(mid)}"]`);
      if (freshRow) freshRow.classList.add("active-star");
    });
  });

  // Click any [[wikilink]] inside the document -> fly straight into that note/module's minibrot base!
  bodyEl.querySelectorAll("[data-doc-wikilink]").forEach((btn) => {
    btn.addEventListener("click", async (ev) => {
      ev.stopPropagation();
      const target = btn.getAttribute("data-doc-wikilink");
      if (!target) return;
      const lineEl = btn.closest("[data-doc-mint-id]");
      const sourceMintId = lineEl?.getAttribute("data-doc-mint-id") || null;
      const lineText = lineEl?.textContent || "";
      const stepMatch = lineText.match(/base:([01]+:[01]+)/);
      await jumpToWikilinkTarget(target, {
        sourceMintId,
        baseStepKey: stepMatch ? stepMatch[1] : undefined,
      });
    });
  });

  // Inline zero-upload SHA-256 verification straight from a recomposed SHA256SUMS / pointer doc!
  bodyEl.querySelectorAll("[data-doc-verify-sha]").forEach((btn) => {
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const expected = (btn.getAttribute("data-doc-verify-sha") || "").toLowerCase();
      const picker = document.createElement("input");
      picker.type = "file";
      picker.addEventListener("change", async () => {
        const f = picker.files?.[0];
        if (!f) return;
        btn.textContent = "Hashing…";
        try {
          const actual = await sha256HexClient(await f.arrayBuffer());
          const ok = actual === expected;
          btn.textContent = ok ? "✓ SHA-256 MATCH" : "✗ MISMATCH";
          btn.style.color = ok ? "var(--emerald)" : "#f87171";
          btn.style.borderColor = ok ? "var(--emerald)" : "#f87171";
          showToast(ok ? `SHA-256 MATCH ✓ (${f.name})` : `SHA-256 MISMATCH ✗ (${f.name})`, 5000);
        } catch (err) {
          btn.textContent = "Hash err";
          showToast(`Hash error: ${String(err?.message || err)}`, 5000);
        }
      });
      picker.click();
    });
  });
}

function escapeHtml(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function fmtBytes(n) {
  if (!Number.isFinite(n) || n < 1024) return `${n || 0} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KiB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MiB`;
}

export function renderInspector() {
  const m = state.mints.find((x) => x.id === state.selectedMintId);
  const kv = document.getElementById("inspectorKv");
  const previewEl = document.getElementById("inspMediaPreview");
  const centerBtn = document.getElementById("inspCenterBtn");
  const recoverBtn = document.getElementById("inspRecoverBaseBtn");
  const wasmVerifyBtn = document.getElementById("inspWasmVerifyBtn");
  const wasmTamperBtn = document.getElementById("inspWasmTamperBtn");
  const wasmResultKv = document.getElementById("inspWasmResultKv");
  if (!m) {
    centerBtn.disabled = true;
    recoverBtn.disabled = true;
    if (wasmVerifyBtn) wasmVerifyBtn.disabled = true;
    if (wasmTamperBtn) wasmTamperBtn.disabled = true;
    if (wasmResultKv) {
      wasmResultKv.style.display = "none";
      wasmResultKv.innerHTML = "";
    }
    if (previewEl) {
      previewEl.style.display = "none";
      previewEl.innerHTML = "";
    }
    const ptrBoxEmpty = document.getElementById("inspPointerCard");
    if (ptrBoxEmpty) {
      ptrBoxEmpty.style.display = "none";
      ptrBoxEmpty.innerHTML = "";
    }
    return;
  }
  centerBtn.disabled = false;
  recoverBtn.disabled = false;
  const hasWire = typeof m.wireHex === "string" && m.wireHex.length >= 4;
  if (wasmVerifyBtn) wasmVerifyBtn.disabled = !hasWire;
  if (wasmTamperBtn) wasmTamperBtn.disabled = !hasWire;
  if (wasmResultKv && wasmResultKv.dataset.mintId !== m.id) {
    wasmResultKv.style.display = "none";
    wasmResultKv.innerHTML = "";
    delete wasmResultKv.dataset.mintId;
  }
  const match = passesActiveLens(m);
  document.getElementById("inspTimeline").textContent = match ? `${formatLensLabel()} ✓` : "ambient |p, a⟩";

  const bp = m.ballPos || m.spherePos || complexToS2(m.c.re, m.c.im);
  const ballR = Math.hypot(bp.x, bp.y, bp.z);
  const altVal = typeof m.scaleAltitude === "number" ? m.scaleAltitude : 0;
  const relBytes = m.relativeWireBytes ?? m.wireBytes;
  const tlLabel = m.timelineLabel ?? "⟨1,0|";
  const flatLabel = m.flatBitsExact && m.flatBitsExact.length > 12 ? `${m.flatBitsExact.slice(0, 8)}…` : (m.flatBitsExact ?? String(m.flatBits ?? 0));

  kv.innerHTML = `
    <span class="k">Molecule</span><span class="v">${escapeHtml(m.label)} (${m.kind})</span>
    <span class="k">Container</span><span class="v">${escapeHtml(m.containerLabel)} (d=${(m.baseSpecs || []).length})</span>
    <span class="k">Prime p</span><span class="v">${m.p} (created ${escapeHtml(tlLabel)})</span>
    <span class="k">c ∈ ℂ</span><span class="v">${fmtC(m.c.re, m.c.im, 7)}</span>
    <span class="k">Bulk Ball r</span><span class="v">${ballR.toFixed(4)} · alt=${altVal.toFixed(2)}</span>
    <span class="k">Word Bits</span><span class="v">${m.modelBits ?? "?"}b local · ${escapeHtml(flatLabel)}b flat</span>
    <span class="k">Wire v4</span><span class="v ${hasWire ? "copyable" : ""}" id="copyWireEl" title="${hasWire ? "Click to copy lossless v4 wire hex" : ""}">${m.wireBytes}B full · ${relBytes}B rel · L*=${m.matchedDepth}${hasWire ? " 📋" : ""}</span>
    ${hasWire ? `<span class="k">Share Star</span><span class="v copyable" id="copyStarLinkEl" title="Copy direct #m= permalink that anyone can open &amp; verify in-browser">Copy #m= permalink 🔗</span>` : ""}
    ${m.cid ? `<span class="k">CIDv1</span><span class="v copyable" id="copyMintCidEl" title="${m.cid}">${m.cid.slice(0, 16)}…${m.cid.slice(-6)} 📋</span>` : ""}
    ${m.media ? `<span class="k">Media CID</span><span class="v copyable" id="copyMediaCidEl" title="${m.media.manifestCid}">${m.media.manifestCid.slice(0, 16)}… (${fmtBytes(m.media.byteLength)}, ${m.media.chunkCount} ch) 📋</span>` : ""}
  `;

  if (previewEl) {
    if (m.media) {
      const med = m.media;
      const renderMediaWithUrl = (url) => {
        if (state.selectedMintId !== m.id) return;
        let inner = "";
        if (med.kind === "image") {
          inner = `<img src="${escapeHtml(url)}" alt="${escapeHtml(med.filename)}" loading="lazy" />`;
        } else if (med.kind === "audio") {
          inner = `<audio controls preload="metadata" src="${escapeHtml(url)}"></audio>`;
        } else if (med.kind === "video") {
          inner = `<video controls preload="metadata" src="${escapeHtml(url)}"></video>`;
        } else if (med.kind === "url" && med.urlMeta) {
          const u = med.urlMeta;
          inner = `
            <div class="insp-url-card">
              <div class="insp-url-title">${escapeHtml(u.title)}</div>
              <a class="insp-url-link" href="${escapeHtml(u.finalUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(u.finalUrl)}</a>
              ${u.description ? `<div style="color:var(--text);font-size:11px;margin-bottom:4px;">${escapeHtml(u.description)}</div>` : ""}
              <div class="insp-url-excerpt">${escapeHtml(u.excerpt || "")}</div>
            </div>
          `;
        } else {
          inner = `<div style="font-size:11px;color:var(--text);">📦 ${escapeHtml(med.filename)} (${escapeHtml(med.mimeType)})</div>`;
        }
        inner += `
          <div class="insp-media-meta">
            <span>${escapeHtml(med.mimeType)} · ${fmtBytes(med.byteLength)}</span>
            <a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">Open raw ↗</a>
          </div>
        `;
        previewEl.innerHTML = inner;
        previewEl.style.display = "block";
      };

      if (backend.isWorker) {
        previewEl.innerHTML = `<div style="font-size:11px;color:var(--muted);">Loading verified media from IndexedDB…</div>`;
        previewEl.style.display = "block";
        resolveMediaContentUrl(med.manifestCid)
          .then(renderMediaWithUrl)
          .catch(() => renderMediaWithUrl(med.contentUrl));
      } else {
        renderMediaWithUrl(med.contentUrl);
      }
    } else {
      previewEl.style.display = "none";
      previewEl.innerHTML = "";
    }
  }

  const copyStarLinkEl = document.getElementById("copyStarLinkEl");
  if (copyStarLinkEl && hasWire) {
    copyStarLinkEl.addEventListener("click", async () => {
      const url = new URL(window.location.href);
      const roomInput = document.getElementById("swarmRoomInput");
      const activeRoom = (roomInput?.value || "").trim();
      if (activeRoom && activeRoom !== "commons") {
        url.searchParams.set("room", activeRoom);
      }
      url.hash = `m=${m.wireHex}`;
      const shareUrl = url.toString();
      try {
        await navigator.clipboard.writeText(shareUrl);
        showToast("Copied #m= star permalink (anyone can open & verify in WASM)!");
      } catch {
        window.location.hash = `m=${m.wireHex}`;
        showToast("Updated URL hash with #m= star permalink!");
      }
    });
  }

  // Actionable Pointer & Checksum Verification Card (magnet:, ipfs://, sha256:, CID, URL)
  // + Native Civic Statute Reader Card when selecting a UK Atlas Act star directly in `#camSphere`
  const ptrBox = document.getElementById("inspPointerCard");
  if (ptrBox) {
    const pointers = detectPointersInText(m.label || "");
    const civicHtml = m.civicIdPath
      ? `<div style="border:1px solid rgba(16,185,129,0.45);border-radius:6px;padding:7px 8px;margin-top:6px;background:rgba(16,185,129,0.10);">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:5px;">
            <span class="badge ok">⚖ UK STATUTE</span>
            <span class="mono" style="font-size:10px;color:var(--emerald);">${escapeHtml(m.civicIdPath)}</span>
          </div>
          <div style="font-size:11px;color:var(--text);margin-bottom:6px;">${escapeHtml(m.civicTitle || m.label)}</div>
          <div class="row" style="gap:5px;">
            <button class="btn emerald small" type="button" data-open-civic-act="${escapeHtml(m.civicIdPath)}">Open in Law Reader ↗</button>
          </div>
        </div>`
      : "";
    if (pointers.length === 0 && !civicHtml) {
      ptrBox.style.display = "none";
      ptrBox.innerHTML = "";
    } else {
      ptrBox.style.display = "block";
      ptrBox.innerHTML =
        civicHtml +
        pointers
        .map((p, idx) => {
          const openBtn = p.openHref
            ? `<a class="btn small" href="${escapeHtml(p.openHref)}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;display:inline-flex;align-items:center;">Open ↗</a>`
            : "";
          const verifyBtn = p.sha256Hex
            ? `<button class="btn emerald small" type="button" data-verify-sha="${escapeHtml(p.sha256Hex)}" data-ptr-idx="${idx}" title="Pick a local file to verify its SHA-256 locally in-browser (zero upload)">Verify Local File</button>`
            : "";
          const jumpWikiBtn = p.wikilinkTarget
            ? `<button class="btn violet small" type="button" data-jump-wikilink="${escapeHtml(p.wikilinkTarget)}" title="Fly into named minibrot base '${escapeHtml(p.wikilinkTarget)}' (or jump to matching star)">Jump to [[${escapeHtml(p.wikilinkTarget)}]] ↗</button>`
            : "";
          return `
            <div style="border:1px solid var(--line);border-radius:6px;padding:6px 8px;margin-top:6px;background:rgba(10,16,30,0.65);">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:4px;">
                <span class="badge ${p.kind === "wikilink" ? "tl" : "ok"}">${escapeHtml(p.badge)}</span>
                <span class="mono" style="font-size:10px;color:var(--text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escapeHtml(p.value)}">${escapeHtml(p.displayLabel)}</span>
              </div>
              <div class="row" style="gap:5px;">
                <button class="btn small" type="button" data-copy-ptr="${idx}">Copy</button>
                ${openBtn}
                ${verifyBtn}
                ${jumpWikiBtn}
              </div>
              ${p.sha256Hex ? `<div class="mint-sub" id="ptrVerifyOut_${idx}" style="margin-top:4px;display:none;"></div>` : ""}
            </div>
          `;
        })
        .join("");

      ptrBox.querySelectorAll("[data-open-civic-act]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const idPath = (btn.getAttribute("data-open-civic-act") || "").trim();
          if (idPath) {
            window.dispatchEvent(new CustomEvent("aesa:open-civic-act", { detail: { idPath } }));
          }
        });
      });

      ptrBox.querySelectorAll("[data-jump-wikilink]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const target = (btn.getAttribute("data-jump-wikilink") || "").trim();
          if (target) await jumpToWikilinkTarget(target);
        });
      });

      ptrBox.querySelectorAll("[data-copy-ptr]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const p = pointers[Number(btn.getAttribute("data-copy-ptr"))];
          if (!p) return;
          try {
            await navigator.clipboard.writeText(p.value);
            showToast(`Copied ${p.badge} pointer ✓`);
          } catch {
            showToast(p.value, 5000);
          }
        });
      });

      ptrBox.querySelectorAll("[data-verify-sha]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const expected = (btn.getAttribute("data-verify-sha") || "").toLowerCase();
          const idx = btn.getAttribute("data-ptr-idx") || "0";
          const outEl = document.getElementById(`ptrVerifyOut_${idx}`);
          const picker = document.createElement("input");
          picker.type = "file";
          picker.addEventListener("change", async () => {
            const f = picker.files?.[0];
            if (!f) return;
            if (outEl) {
              outEl.style.display = "block";
              outEl.style.color = "var(--muted)";
              outEl.textContent = `Hashing ${f.name} (${fmtBytes(f.size)}) locally…`;
            }
            try {
              const buf = await f.arrayBuffer();
              const actual = await sha256HexClient(buf);
              const matched = actual === expected;
              if (outEl) {
                outEl.style.color = matched ? "var(--emerald)" : "#f87171";
                outEl.textContent = matched
                  ? `✓ SHA-256 MATCH (${f.name} · ${fmtBytes(f.size)}) — zero upload`
                  : `✗ MISMATCH! Local file is ${actual.slice(0, 16)}… (expected ${expected.slice(0, 16)}…)`;
              }
              showToast(
                matched ? `SHA-256 MATCH ✓ (${f.name})` : `SHA-256 MISMATCH ✗ (${f.name})`,
                5000,
              );
            } catch (err) {
              if (outEl) {
                outEl.style.color = "#f87171";
                outEl.textContent = `Hash error: ${String(err?.message || err)}`;
              }
            }
          });
          picker.click();
        });
      });
    }
  }

  const copyMediaEl = document.getElementById("copyMediaCidEl");
  if (copyMediaEl && m.media) {
    copyMediaEl.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(m.media.manifestCid);
        showToast("Copied MediaManifest CIDv1!");
      } catch {
        showToast(m.media.manifestCid);
      }
    });
  }
  const copyCidEl = document.getElementById("copyMintCidEl");
  if (copyCidEl && m.cid) {
    copyCidEl.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(m.cid);
        showToast("Copied raw v4 mint CIDv1!");
      } catch {
        showToast(m.cid);
      }
    });
  }
  const copyWireEl = document.getElementById("copyWireEl");
  if (copyWireEl && hasWire) {
    copyWireEl.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(m.wireHex);
        showToast("Copied lossless v4 wire hex to clipboard!");
      } catch {
        showToast(`Wire: ${m.wireHex.slice(0, 24)}…`);
      }
    });
  }
  recoverBtn.textContent = m.baseSpecs.length > 0 ? `Enter Base (d=${m.baseSpecs.length})` : "Jump to Root M";
}

export function centerCameraOnMint(m, zoomIn = true) {
  if (!m) return;
  if (state.viewMode !== "2d") {
    const targetVec = getMintVecFor3D(m);
    if (state.viewMode === "sky") {
      aimCameraAtCamDir(targetVec);
    } else {
      aimCameraAtDir(targetVec);
    }
    drawOverlay();
    updateHud();
    return;
  }
  state.highPrecReStr = null;
  state.highPrecImStr = null;
  const pt = getMintDrawCoord(m);
  state.camRe = pt.re;
  state.camIm = pt.im;
  if (zoomIn) {
    state.camHalfW = Math.min(state.camHalfW, isLocalRebaseMode() ? 0.55 : Math.max(0.08, (m.localScale || 0.08) * 5));
  }
  renderMain(false, updateHud);
  drawOverlay();
}

/** Fetch on-demand external rays for one selected mint when bulk lazy init omitted them. */
export async function ensureSelectedMintRays(mintId) {
  const m = state.mints.find((x) => x.id === mintId);
  if (!m || !m.cid) return;
  if ((m.rayPaths && m.rayPaths.length > 0) || (m.localRayPaths && m.localRayPaths.length > 0) || m._raysLoading) {
    return;
  }
  m._raysLoading = true;
  try {
    const data = await backend.mintRays(m.cid);
    m.rayPaths = data.rayPaths || [];
    m.localRayPaths = data.localRayPaths || [];
    if (state.selectedMintId === m.id) {
      drawOverlay();
    }
  } catch {
    // non-fatal ray trace error
  } finally {
    m._raysLoading = false;
  }
}

export function selectMint(id) {
  state.selectedMintId = id;
  const m = state.mints.find((x) => x.id === id);
  if (m && !document.getElementById("lockCameraChk").checked) {
    centerCameraOnMint(m, true);
  }
  renderMintList();
  renderInspector();
  drawOverlay();
  ensureSelectedMintRays(id);
}

/**
 * Compute the unit-sphere centroid of active mints + child portals in the current base
 * and pull the H³ camera back gently along `-centroid` so conformal Lorentz aberration
 * frames the entire populated hemisphere in one panoramic glance (never staring into void!).
 */
export function frameActiveSkyConstellation() {
  if (state.viewMode === "2d") return;
  const dirs = [];
  for (const m of state.mints || []) {
    if (!passesActiveLens(m)) continue;
    const pt = getMintDrawCoord(m);
    if (pt && Number.isFinite(pt.re) && Number.isFinite(pt.im)) {
      dirs.push(complexToS2(pt.re, pt.im));
    }
  }
  for (const pt of state.planPortals || []) {
    if (pt.localCenter && Number.isFinite(pt.localCenter.re) && Number.isFinite(pt.localCenter.im)) {
      dirs.push(complexToS2(pt.localCenter.re, pt.localCenter.im));
    }
  }
  if (dirs.length > 0) {
    let sx = 0, sy = 0, sz = 0;
    for (const d of dirs) { sx += d.x; sy += d.y; sz += d.z; }
    const len = Math.hypot(sx, sy, sz);
    if (len > 1e-4) {
      const centroid = { x: sx / len, y: sy / len, z: sz / len };
      const q = quatLookAt(centroid, { x: 0, y: 0, z: 1 });
      const backR = Math.tanh(0.42);
      resetSkyLorentz(q, { x: -centroid.x * backR, y: -centroid.y * backR, z: -centroid.z * backR });
      return;
    }
  }
  // Fallback when empty or diametrically balanced: look toward Mandelbrot front (-1,0,0) with pull-back
  resetSkyLorentz(defaultCamQuat(), { x: Math.tanh(0.38), y: 0, z: 0 });
}

export function fitViewportToMints(mints) {
  if (!mints || mints.length === 0) return;
  if (state.viewMode !== "2d") {
    const dirs = [];
    for (const m of mints) {
      const pt = getMintDrawCoord(m);
      dirs.push(complexToS2(pt.re, pt.im));
    }
    let sx = 0, sy = 0, sz = 0;
    for (const d of dirs) { sx += d.x; sy += d.y; sz += d.z; }
    const len = Math.hypot(sx, sy, sz);
    if (len > 1e-4) {
      const centroid = { x: sx / len, y: sy / len, z: sz / len };
      const backR = Math.tanh(0.42);
      resetSkyLorentz(
        quatLookAt(centroid, { x: 0, y: 0, z: 1 }),
        { x: -centroid.x * backR, y: -centroid.y * backR, z: -centroid.z * backR },
      );
    } else {
      resetSkyLorentz(defaultCamQuat(), { x: Math.tanh(0.35), y: 0, z: 0 });
    }
    drawOverlay();
    updateHud();
    return;
  }
  if (document.getElementById("lockCameraChk").checked) return;
  let minR = Infinity, maxR = -Infinity, minI = Infinity, maxI = -Infinity;
  for (const m of mints) {
    const pt = getMintDrawCoord(m);
    if (pt.re < minR) minR = pt.re;
    if (pt.re > maxR) maxR = pt.re;
    if (pt.im < minI) minI = pt.im;
    if (pt.im > maxI) maxI = pt.im;
  }
  if (!Number.isFinite(minR)) return;
  const spanR = Math.max(0.12, (maxR - minR) * 0.72);
  const spanI = Math.max(0.12, (maxI - minI) * 0.72);
  const aspect = dom.stage.clientWidth / Math.max(1, dom.stage.clientHeight);
  state.camRe = (minR + maxR) * 0.5;
  state.camIm = (minI + maxI) * 0.5;
  state.camHalfW = Math.min(2.4, Math.max(0.15, Math.max(spanR, spanI * aspect)));
  renderMain(false, updateHud);
  drawOverlay();
}

export async function refreshGroove(pVal) {
  const cellBits = document.getElementById("cellBitsSelect").value;
  let data;
  try {
    data = await backend.groove({
      p: String(pVal),
      cellBits,
      bases: state.baseSpecs,
      coordSpace: isLocalRebaseMode() ? "local" : "auto",
    });
  } catch (err) {
    showToast(`Groove error: ${err.message || err}`);
    return;
  }
  state.groove = data;
  renderGroovePanel();
  drawOverlay();
}

export async function resolveOmniBase(baseLabelRaw) {
  const label = (baseLabelRaw || "").trim();
  if (!label) return state.baseSpecs;
  const lower = label.toLowerCase();
  if (lower === "root" || lower === "root m" || lower === "m") {
    await setContainerStack([], false, { resetFlight: true });
    return state.baseSpecs;
  }

  // 1. Check existing populated workspace containers across the ENTIRE sky (not just active frame!)
  const existingContainer = (state.workspaceContainers || []).find((c) => {
    const specs = c.baseSpecs || [];
    if (specs.length === 0) return false;
    if ((c.label || "").toLowerCase() === lower) return true;
    const tip = specs[specs.length - 1];
    return tip && (tip.label || "").toLowerCase() === lower;
  });
  if (existingContainer && Array.isArray(existingContainer.baseSpecs)) {
    await setContainerStack([...existingContainer.baseSpecs], false, { resetFlight: true });
    return state.baseSpecs;
  }

  // 2. Check existing active-frame mints & child portals by label
  const existingPortal = (state.planPortals || []).find(
    (p) =>
      (p.fullLabel || "").toLowerCase() === lower ||
      (p.step?.label || "").toLowerCase() === lower,
  );
  if (existingPortal && Array.isArray(existingPortal.childSpecs)) {
    await setContainerStack([...existingPortal.childSpecs], false, { resetFlight: true });
    return state.baseSpecs;
  }
  const existing = state.mints.find(
    (m) =>
      (m.containerLabel || "").toLowerCase() === lower ||
      (m.baseSpecs || []).some((s) => (s.label || "").toLowerCase() === lower),
  );
  if (existing) {
    await setContainerStack([...existing.baseSpecs], false, { resetFlight: true });
    return state.baseSpecs;
  }

  // 3. Exact preset or landmark wake match (e.g. "p2", "p3-rabbit", "Basilica")
  const preset = state.presets.find(
    (p) => p.id.toLowerCase() === lower || p.label.toLowerCase().includes(lower),
  );
  if (preset) {
    const specs = preset.baseSpecs.map((s, idx) =>
      idx === preset.baseSpecs.length - 1 ? { ...s, label } : s,
    );
    await setContainerStack(specs, false, { resetFlight: true });
    return state.baseSpecs;
  }
  const wk = state.wakes.find(
    (w) => w.id.toLowerCase() === lower || w.label.toLowerCase().includes(lower),
  );
  if (wk) {
    const next = [...state.baseSpecs, { B0: wk.B0, B1: wk.B1, label, localCenter: wk.center }];
    await setContainerStack(next, false, { resetFlight: true });
    return state.baseSpecs;
  }

  // 4. Brand-new custom label: collect all child (B0:B1) steps ALREADY occupied under current base
  //    so a new namespace (e.g. "Hiragana" vs "Mandarin") never silently collides with or renames
  //    an already-populated minibrot!
  const activeDepth = state.baseSpecs.length;
  const activePrefix = state.baseSpecs.map((s) => `${s.B0}:${s.B1}`).join("/");
  const occupiedStepKeys = new Set();
  for (const c of state.workspaceContainers || []) {
    const specs = c.baseSpecs || [];
    if (specs.length <= activeDepth || (c.count || 0) <= 0) continue;
    const pref = specs.slice(0, activeDepth).map((s) => `${s.B0}:${s.B1}`).join("/");
    if (pref === activePrefix) {
      const child = specs[activeDepth];
      if (child) occupiedStepKeys.add(`${child.B0}:${child.B1}`);
    }
  }
  for (const p of state.planPortals || []) {
    if (p.step && (p.descendantCount || 0) > 0) {
      occupiedStepKeys.add(`${p.step.B0}:${p.step.B1}`);
    }
  }

  // Prefer the crosshair's local minibrot ONLY if it is currently unoccupied!
  const cTarget = crosshairComplexInActiveFrame();
  let hit = null;
  try {
    hit = await backend.localMinibrot({ centerRe: cTarget.re, centerIm: cTarget.im, halfW: 0.18 });
  } catch {}
  if (hit && hit.found && !occupiedStepKeys.has(`${hit.B0}:${hit.B1}`)) {
    const next = [...state.baseSpecs, { B0: hit.B0, B1: hit.B1, label, localCenter: hit.center }];
    await setContainerStack(next, false, { resetFlight: true });
    return state.baseSpecs;
  }

  // Crosshair minibrot is already occupied (or not found) -> deterministically allocate a fresh
  // unoccupied primitive minibrot seeded by `label`!
  try {
    const fresh = await backend.allocateNamedBase({
      label,
      occupiedStepKeys: Array.from(occupiedStepKeys),
    });
    if (fresh && fresh.found) {
      const next = [...state.baseSpecs, { B0: fresh.B0, B1: fresh.B1, label, localCenter: fresh.center }];
      await setContainerStack(next, false, { resetFlight: true });
      return state.baseSpecs;
    }
  } catch {}

  const p2 = state.presets.find((p) => p.id === "p2");
  if (p2 && p2.baseSpecs[0]) {
    const next = [...state.baseSpecs, { ...p2.baseSpecs[0], label }];
    await setContainerStack(next, false, { resetFlight: true });
  }
  return state.baseSpecs;
}

export function setCutProfile(profileId) {
  state.cutProfileId = profileId || "aesa-cut-v1-default";
  const sideSel = document.getElementById("cutProfileSelect");
  const omniSel = document.getElementById("omniProfileSelect");
  if (sideSel && sideSel.value !== state.cutProfileId) sideSel.value = state.cutProfileId;
  if (omniSel && omniSel.value !== state.cutProfileId) omniSel.value = state.cutProfileId;
}

export async function handleMint(overrideText = null, overrideProfile = null) {
  const errEl = document.getElementById("mintErr");
  errEl.textContent = "";
  const mode = overrideText !== null ? "text" : document.getElementById("mintMode").value;
  const profileId =
    overrideProfile ||
    document.getElementById("cutProfileSelect")?.value ||
    state.cutProfileId ||
    "aesa-cut-v1-default";
  const pStart = document.getElementById("mintPStart").value.trim() || "1009";
  const searchCellBits = Number(document.getElementById("mintSearchL").value) || 7;
  const btn = document.getElementById("mintBtn");
  btn.disabled = true;
  btn.textContent = "Minting…";

  try {
    if (overrideText === null) {
      const sideBaseEl = document.getElementById("sideBaseLabel");
      const sideBaseVal = sideBaseEl ? sideBaseEl.value.trim() : "";
      if (sideBaseVal) {
        await resolveOmniBase(sideBaseVal);
        sideBaseEl.value = "";
      }
    }

    const rawText = overrideText !== null ? overrideText : document.getElementById("mintText").value;

    // Route all non-empty UTF-8 text mints through canonical `#userLand` CutProfile v1
    // (zero silent truncation, lossless across token / grapheme / branching / linear-chi / line / atom).
    // Smart guard: if the payload is a single-line content pointer (`magnet:`, `ipfs://`, `sha256:`,
    // `https://`, etc.) and the user didn't explicitly pick `line`, keep it intact as an `atom`
    // leaf so `grapheme` / `token` never accidentally shreds a magnet URI or checksum into pieces!
    if (rawText.length > 0 && mode === "text") {
      const trimmed = rawText.trim();
      const isSingleLine = !trimmed.includes("\n");
      const effectiveProfile =
        overrideProfile === null &&
        isSingleLine &&
        profileId !== "aesa-cut-v1-atom" &&
        detectPointersInText(trimmed).length > 0
          ? "aesa-cut-v1-atom"
          : profileId;
      const data = await backend.mintSequence({
        text: rawText,
        profile: effectiveProfile,
        timelineModulus: state.lensModulus.toString(),
        timelineResidue: state.lensResidue.toString(),
        baseSpecs: state.baseSpecs,
        pStart,
        searchCellBits,
      });
      const activeKey = baseSpecsKey(state.baseSpecs);
      const activeAdded = data.mints.filter((m) => baseSpecsKey(m.baseSpecs || []) === activeKey);
      for (const m of activeAdded) state.mints.unshift(m);
      state.totalActiveMints = Math.max(state.totalActiveMints + activeAdded.length, state.mints.length);
      state.totalWorkspaceMints = Math.max(state.totalWorkspaceMints + data.mints.length, state.mints.length);
      if (data.dag) state.dagSummary = data.dag;
      const last = activeAdded[activeAdded.length - 1] || data.mints[data.mints.length - 1];
      if (last) {
        document.getElementById("mintPStart").value = (BigInt(last.p) + 1n).toString();
        state.selectedMintId = last.id;
        await refreshGroove(last.p);
        if (!document.getElementById("lockCameraChk").checked) {
          centerCameraOnMint(last, false);
        }
      }
      // Refresh active frame portals & Populated Bases dropdown so nested child containers & custom labels appear immediately
      try {
        const refreshed = await backend.frame({
          baseSpecs: state.baseSpecs,
          timelineModulus: state.lensModulus.toString(),
          timelineResidue: state.lensResidue.toString(),
          maxActiveMints: state.framePageSize,
        });
        if (refreshed) {
          if (Array.isArray(refreshed.enrichedSpecs) && refreshed.enrichedSpecs.length === state.baseSpecs.length) {
            state.baseSpecs = refreshed.enrichedSpecs;
            renderBreadcrumbs();
          }
          if (refreshed.plan) state.projectionPlan = refreshed.plan;
          if (Array.isArray(refreshed.portals)) state.planPortals = refreshed.portals;
          if (Array.isArray(refreshed.containers)) state.workspaceContainers = refreshed.containers;
          if (typeof refreshed.totalWorkspaceMints === "number") {
            state.totalWorkspaceMints = refreshed.totalWorkspaceMints;
          }
          if (typeof refreshed.totalWorkspaceWireBytes === "number") {
            state.totalWorkspaceWireBytes = refreshed.totalWorkspaceWireBytes;
          }
        }
      } catch {}
      renderPopulatedBasesAndResources();
      renderMintList();
      renderInspector();
      if (state.viewMode === "2d") fitViewportToMints(data.mints);
      drawOverlay();
      const depths = new Set(data.mints.map((m) => (m.baseSpecs || []).length));
      const nestNote = depths.size > 1 ? ` across ${depths.size} nest depths` : "";
      const shortProf = effectiveProfile.replace(/^aesa-cut-v1-/, "");
      showToast(
        `Cut [${shortProf}] → ${data.mints.length} molecule${data.mints.length === 1 ? "" : "s"} |p, a⟩${nestNote} on ${formatLensLabel()}`,
      );
      window.dispatchEvent(
        new CustomEvent("aesa:local-mint", {
          detail: {
            count: data.mints.length,
            wiresHex: data.mints.map((x) => x.wireHex).filter(Boolean),
          },
        }),
      );
      return;
    }

    const body = {
      baseSpecs: state.baseSpecs,
      timelineModulus: state.lensModulus.toString(),
      timelineResidue: state.lensResidue.toString(),
      mode,
      pStart,
      searchCellBits,
    };
    if (mode === "text") {
      body.text = rawText;
    } else {
      body.centerPeriod = Number(document.getElementById("centerPeriod").value) || 3;
      body.centerIndex = Number(document.getElementById("centerIndex").value) || 0;
    }

    const data = await backend.mint(body);
    state.mints.unshift(data);
    if (data.dag) state.dagSummary = data.dag;
    state.selectedMintId = data.id;
    try {
      document.getElementById("mintPStart").value = (BigInt(data.p) + 1n).toString();
    } catch {}
    renderMintList();
    renderInspector();
    await refreshGroove(data.p);
    if (!document.getElementById("lockCameraChk").checked) {
      centerCameraOnMint(data, false);
    }
    showToast(`Minted ${data.label} @ p=${data.p} (${data.wireBytes}B v4, rel ${data.relativeWireBytes}B)`);
    window.dispatchEvent(
      new CustomEvent("aesa:local-mint", {
        detail: { count: 1, wiresHex: data.wireHex ? [data.wireHex] : [] },
      }),
    );
  } catch (e) {
    errEl.textContent = String(e);
  } finally {
    btn.disabled = false;
    btn.textContent = "CRT AP-Jump Mint |p, a⟩";
  }
}

export async function handleHashFileToPointer(file) {
  if (!file) return;
  const errEl = document.getElementById("mintErr");
  if (errEl) errEl.textContent = "";
  const pStart = document.getElementById("mintPStart").value.trim() || "1009";
  const searchCellBits = Number(document.getElementById("mintSearchL").value) || 7;
  showToast(`Hashing ${file.name} (${fmtBytes(file.size)}) locally — zero bytes stored…`, 4000);
  try {
    const buf = await file.arrayBuffer();
    const sha256Hex = await sha256HexClient(buf);
    const pointerText = formatLocalFilePointer(file.name, sha256Hex, file.size);
    const data = await backend.mint({
      baseSpecs: state.baseSpecs,
      timelineModulus: state.lensModulus.toString(),
      timelineResidue: state.lensResidue.toString(),
      mode: "text",
      text: pointerText,
      pStart,
      searchCellBits,
    });
    state.mints.unshift(data);
    if (data.dag) state.dagSummary = data.dag;
    state.selectedMintId = data.id;
    try {
      document.getElementById("mintPStart").value = (BigInt(data.p) + 1n).toString();
    } catch {}
    renderMintList();
    renderInspector();
    renderPopulatedBasesAndResources();
    await refreshGroove(data.p);
    if (!document.getElementById("lockCameraChk").checked) {
      centerCameraOnMint(data, false);
    }
    drawOverlay();
    showToast(`Minted zero-upload SHA-256 pointer for ${file.name} (${data.wireBytes}B v4) ✓`, 5000);
    window.dispatchEvent(
      new CustomEvent("aesa:local-mint", {
        detail: { count: 1, wiresHex: data.wireHex ? [data.wireHex] : [] },
      }),
    );
  } catch (e) {
    if (errEl) errEl.textContent = String(e);
    showToast(`Pointer hash error: ${String(e)}`, 5000);
  }
}

/**
 * Batch-mint a list of single-line payloads into an optional named child minibrot base,
 * refresh portals/containers/UI, and broadcast all minted wire molecules to the live swarm.
 */
async function mintLinesIntoNamedBase(lines, baseLabel, pStart, searchCellBits, toastLabel) {
  const savedSpecs = state.baseSpecs.map((s) => ({ ...s }));
  let targetSpecs = savedSpecs;
  if (baseLabel && baseLabel.trim()) {
    targetSpecs = await resolveOmniBase(baseLabel.trim());
  }
  const joinedLines = lines.join("\n");
  const data = await backend.mintSequence({
    text: joinedLines,
    profile: "aesa-cut-v1-line",
    timelineModulus: state.lensModulus.toString(),
    timelineResidue: state.lensResidue.toString(),
    baseSpecs: targetSpecs,
    pStart,
    searchCellBits,
  });
  const activeKey = baseSpecsKey(state.baseSpecs);
  const activeAdded = data.mints.filter((m) => baseSpecsKey(m.baseSpecs || []) === activeKey);
  for (const m of activeAdded) state.mints.unshift(m);
  state.totalActiveMints = Math.max(state.totalActiveMints + activeAdded.length, state.mints.length);
  state.totalWorkspaceMints = Math.max(state.totalWorkspaceMints + data.mints.length, state.mints.length);
  if (data.dag) state.dagSummary = data.dag;

  const last = activeAdded[activeAdded.length - 1] || data.mints[data.mints.length - 1];
  if (last) {
    try {
      document.getElementById("mintPStart").value = (BigInt(last.p) + 1n).toString();
    } catch {}
    state.selectedMintId = last.id;
    await refreshGroove(last.p);
    if (!document.getElementById("lockCameraChk").checked) {
      centerCameraOnMint(last, false);
    }
  }

  // Refresh active frame portals & workspace containers so new named minibrot shows up everywhere
  try {
    const refreshed = await backend.frame({
      baseSpecs: state.baseSpecs,
      timelineModulus: state.lensModulus.toString(),
      timelineResidue: state.lensResidue.toString(),
      maxActiveMints: state.framePageSize,
    });
    if (refreshed) {
      if (Array.isArray(refreshed.enrichedSpecs) && refreshed.enrichedSpecs.length === state.baseSpecs.length) {
        state.baseSpecs = refreshed.enrichedSpecs;
        renderBreadcrumbs();
      }
      if (refreshed.plan) state.projectionPlan = refreshed.plan;
      if (Array.isArray(refreshed.portals)) state.planPortals = refreshed.portals;
      if (Array.isArray(refreshed.containers)) state.workspaceContainers = refreshed.containers;
      if (typeof refreshed.totalActiveMints === "number") state.totalActiveMints = refreshed.totalActiveMints;
      if (typeof refreshed.totalWorkspaceMints === "number") state.totalWorkspaceMints = refreshed.totalWorkspaceMints;
      if (typeof refreshed.totalWorkspaceWireBytes === "number") state.totalWorkspaceWireBytes = refreshed.totalWorkspaceWireBytes;
    }
  } catch {}

  renderPopulatedBasesAndResources();
  renderMintList();
  renderInspector();
  drawOverlay();
  if (toastLabel) {
    showToast(toastLabel(data.mints.length, baseLabel), 5500);
  }
  window.dispatchEvent(
    new CustomEvent("aesa:local-mint", {
      detail: {
        count: data.mints.length,
        wiresHex: data.mints.map((x) => x.wireHex).filter(Boolean),
      },
    }),
  );
  return { data, savedSpecs };
}

export async function handleFileIngest(file, opts = {}) {
  if (!file) return;
  if (opts.pointerOnly) {
    return handleHashFileToPointer(file);
  }
  const errEl = document.getElementById("mintErr");
  if (errEl) errEl.textContent = "";
  const pStart = document.getElementById("mintPStart").value.trim() || "1009";
  const searchCellBits = Number(document.getElementById("mintSearchL").value) || 7;
  const sideBaseVal = (document.getElementById("sideBaseLabel")?.value || "").trim();

  showToast(`Ingesting ${file.name} (${fmtBytes(file.size)})…`, 5000);
  try {
    const buf = new Uint8Array(await file.arrayBuffer());

    // 1. Dropping a standard `SHA256SUMS` / `*.sha256` manifest batch-mints each checksum as a
    //    compact ~220B verifiable pointer leaf (zero payload bytes hosted!)
    if (isChecksumManifestFilename(file.name) && buf.byteLength <= 512 * 1024) {
      const text = new TextDecoder("utf-8", { fatal: false }).decode(buf);
      const entries = parseSha256SumsManifest(text);
      if (entries.length > 0) {
        const targetBase = sideBaseVal || opts.baseLabel || "";
        if (sideBaseVal && document.getElementById("sideBaseLabel")) {
          document.getElementById("sideBaseLabel").value = "";
        }
        await mintLinesIntoNamedBase(
          entries.map((e) => e.pointerText),
          targetBase,
          pStart,
          searchCellBits,
          (n, b) =>
            `Minted ${n} SHA-256 pointer(s) from "${file.name}"${b ? ` into [${b}]` : ""} ✓ (0 payload bytes stored)`,
        );
        return;
      }
    }

    // 2. Dropping a Markdown / Obsidian note (`*.md`) allocates a named minibrot base for the note
    //    (and optional parent folder when dropped as a vault folder) and mints headings, [[wikilinks]],
    //    pointers, and key bullets as navigable stars!
    if (isMarkdownFilename(file.name) && buf.byteLength <= 512 * 1024) {
      const text = new TextDecoder("utf-8", { fatal: false }).decode(buf);
      const parsed = parseMarkdownNote(text, file.name);
      const targetBase = sideBaseVal || opts.baseLabel || parsed.baseLabel;
      if (sideBaseVal && document.getElementById("sideBaseLabel")) {
        document.getElementById("sideBaseLabel").value = "";
      }
      const { savedSpecs } = await mintLinesIntoNamedBase(
        parsed.stars,
        targetBase,
        pStart,
        searchCellBits,
        (n, b) =>
          `Spatialized "${file.name}" → [${b}] (${n} star${n === 1 ? "" : "s"}${parsed.wikilinks.length ? `, ${parsed.wikilinks.length} [[links]]` : ""}) ✓`,
      );
      // When batch-dropping a folder of notes, return to parent container so sibling notes allocate as sibling minibrots!
      if (opts.returnToParentAfter) {
        await setContainerStack(savedSpecs, false, { resetFlight: true });
      }
      return;
    }

    // 3. Dropping a JSON artifact manifest (`manifest.json`, `pointers.json`, etc.) batch-mints
    //    verifiable pointer records into a named minibrot base (zero payload bytes hosted!).
    if (isJsonManifestFilename(file.name) && buf.byteLength <= 512 * 1024) {
      const text = new TextDecoder("utf-8", { fatal: false }).decode(buf);
      const manifest = parseJsonArtifactManifest(text, file.name);
      if (manifest && manifest.entries.length > 0) {
        const targetBase = sideBaseVal || opts.baseLabel || manifest.baseLabel;
        if (sideBaseVal && document.getElementById("sideBaseLabel")) {
          document.getElementById("sideBaseLabel").value = "";
        }
        const { savedSpecs } = await mintLinesIntoNamedBase(
          manifest.entries,
          targetBase,
          pStart,
          searchCellBits,
          (n, b) => `Minted ${n} pointer(s) from "${file.name}" into [${b}] ✓`,
        );
        if (opts.returnToParentAfter) {
          await setContainerStack(savedSpecs, false, { resetFlight: true });
        }
        return;
      }
    }

    // Dropping a standard IPLD `.car` file in browser mode imports the entire witness DAG!
    if (backend.isWorker && file.name.toLowerCase().endsWith(".car")) {
      const res = await backend.dagImportCar(buf, {
        note: `Dropped ${file.name}`,
        baseSpecs: state.baseSpecs,
        timelineModulus: state.lensModulus.toString(),
        timelineResidue: state.lensResidue.toString(),
      });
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
      renderMintList();
      renderInspector();
      drawOverlay();
      showToast(
        `Imported CAR v1 "${file.name}": +${res.imported.importedSnapshots} snapshots, +${res.imported.importedMints} mints ✓`,
      );
      return;
    }

    // Convert Uint8Array -> base64 in safe chunks (avoids stack overflow on multi-MB files)
    let bin = "";
    const step = 0x8000;
    for (let i = 0; i < buf.length; i += step) {
      bin += String.fromCharCode(...buf.subarray(i, Math.min(buf.length, i + step)));
    }
    const dataBase64 = btoa(bin);

    const data = await backend.ingestFile({
      filename: file.name,
      mimeType: file.type || "application/octet-stream",
      dataBase64,
      baseSpecs: state.baseSpecs,
      timelineModulus: state.lensModulus.toString(),
      timelineResidue: state.lensResidue.toString(),
      pStart,
      searchCellBits,
    });
    state.mints.unshift(data);
    if (data.dag) state.dagSummary = data.dag;
    state.selectedMintId = data.id;
    try {
      document.getElementById("mintPStart").value = (BigInt(data.p) + 1n).toString();
    } catch {}
    renderMintList();
    renderInspector();
    await refreshGroove(data.p);
    if (!document.getElementById("lockCameraChk").checked) {
      centerCameraOnMint(data, false);
    }
    showToast(`Ingested ${data.label} → 36B CID leaf @ p=${data.p} (${data.wireBytes}B v4)`);
    window.dispatchEvent(
      new CustomEvent("aesa:local-mint", {
        detail: { count: 1, wiresHex: data.wireHex ? [data.wireHex] : [] },
      }),
    );
  } catch (e) {
    if (errEl) errEl.textContent = String(e);
    showToast(`File ingest error: ${String(e)}`, 4000);
  }
}

/**
 * Batch-ingest a dropped folder or multiple dropped files (e.g. an Obsidian vault folder of `.md`
 * notes, `SHA256SUMS`, or `manifest.json` files).
 * When a top-level folder name is present (from webkitGetAsEntry / webkitRelativePath), allocates a
 * named parent minibrot for the folder first, then places each note/manifest as a sibling child
 * minibrot inside it (no accidental nesting!).
 */
export async function handleBatchFileDrop(entries, opts = {}) {
  if (!Array.isArray(entries) || entries.length === 0) return;
  if (entries.length === 1 && !entries[0].folderName) {
    return handleFileIngest(entries[0].file, { pointerOnly: Boolean(opts.pointerOnly) });
  }

  const savedRootSpecs = state.baseSpecs.map((s) => ({ ...s }));
  const firstFolder = entries.find((e) => e.folderName)?.folderName || "";
  const allSameFolder = Boolean(firstFolder) && entries.every((e) => e.folderName === firstFolder);
  const sideBaseVal = (document.getElementById("sideBaseLabel")?.value || "").trim();

  if (sideBaseVal) {
    await resolveOmniBase(sideBaseVal);
    const sideEl = document.getElementById("sideBaseLabel");
    if (sideEl) sideEl.value = "";
  } else if (allSameFolder && !opts.pointerOnly) {
    await resolveOmniBase(firstFolder);
  }

  const batchParentSpecs = state.baseSpecs.map((s) => ({ ...s }));
  let processed = 0;
  for (const item of entries) {
    if (!item?.file) continue;
    // Skip hidden dot-files (.DS_Store, .obsidian config noise, etc.)
    if (item.file.name.startsWith(".")) continue;
    await handleFileIngest(item.file, {
      pointerOnly: Boolean(opts.pointerOnly),
      returnToParentAfter: true,
    });
    processed += 1;
  }

  // Land observer in the folder's container (if a folder was dropped) so all sibling note portals glow around them!
  await setContainerStack(allSameFolder ? batchParentSpecs : savedRootSpecs, "force", { resetFlight: true });
  renderPopulatedBasesAndResources();
  renderMintList();
  renderInspector();
  drawOverlay();
  if (processed > 1) {
    showToast(
      `Ingested ${processed} file${processed === 1 ? "" : "s"}${allSameFolder ? ` into [${firstFolder}]` : ""} ✓`,
      5500,
    );
  }
}

export async function handleUrlIngest(rawUrl) {
  const targetUrl = (rawUrl || "").trim();
  if (!targetUrl) return;
  const errEl = document.getElementById("mintErr");
  if (errEl) errEl.textContent = "";
  const pStart = document.getElementById("mintPStart").value.trim() || "1009";
  const searchCellBits = Number(document.getElementById("mintSearchL").value) || 7;

  showToast(`Fetching & snapshotting ${targetUrl}…`, 5000);
  try {
    const data = await backend.ingestUrl({
      url: targetUrl,
      baseSpecs: state.baseSpecs,
      timelineModulus: state.lensModulus.toString(),
      timelineResidue: state.lensResidue.toString(),
      pStart,
      searchCellBits,
    });
    state.mints.unshift(data);
    if (data.dag) state.dagSummary = data.dag;
    state.selectedMintId = data.id;
    try {
      document.getElementById("mintPStart").value = (BigInt(data.p) + 1n).toString();
    } catch {}
    renderMintList();
    renderInspector();
    await refreshGroove(data.p);
    if (!document.getElementById("lockCameraChk").checked) {
      centerCameraOnMint(data, false);
    }
    showToast(`Snapshotted URL ${data.label} → 36B CID leaf @ p=${data.p}`);
  } catch (e) {
    if (errEl) errEl.textContent = String(e);
    showToast(`URL ingest error: ${String(e)}`, 4000);
  }
}

export async function handleOmniSubmit() {
  const baseEl = document.getElementById("omniBaseInput");
  const payEl = document.getElementById("omniPayloadInput");
  const payload = payEl.value;
  const baseVal = baseEl.value.trim();
  if (!payload && !baseVal) return;
  if (baseVal) {
    await resolveOmniBase(baseVal);
    baseEl.value = "";
  }
  if (payload.length > 0) {
    const trimmed = payload.trim();
    if (/^https?:\/\/\S+$/i.test(trimmed)) {
      await handleUrlIngest(trimmed);
      payEl.value = "";
      return;
    }
    document.getElementById("mintText").value = payload;
    const omniProf = document.getElementById("omniProfileSelect")?.value || state.cutProfileId;
    await handleMint(payload, omniProf);
    payEl.value = "";
  }
}

export function applyPruferLens(modStr, resStr, color = "#f59e0b") {
  try {
    const q = BigInt(modStr.trim() || "1");
    if (q < 1n || (q & 1n) === 0n) {
      showToast("Prüfer modulus Q must be an odd integer >= 1!");
      return;
    }
    const r = q === 1n ? 0n : (((BigInt(resStr.trim() || "0") % q) + q) % q);
    if (q > 1n) {
      let a = r, b = q;
      while (b !== 0n) { const t = a % b; a = b; b = t; }
      if (a !== 1n) {
        showToast(`Invalid Prüfer lens: gcd(${r}, ${q}) = ${a} ≠ 1`);
        return;
      }
    }
    state.lensModulus = q;
    state.lensResidue = r;
    state.lensColor = color;
    updateSkyLineage(state.baseSpecs, true);
    document.getElementById("lensModulus").value = q.toString();
    document.getElementById("lensResidue").value = r.toString();
    // Refresh the active frame's ProjectionPlan under the new Prüfer lens (portal counts/open-chi)
    backend
      .frame({
        baseSpecs: state.baseSpecs,
        timelineModulus: q.toString(),
        timelineResidue: r.toString(),
      })
      .then((frame) => {
        if (!frame) return;
        if (frame.plan) state.projectionPlan = frame.plan;
        if (Array.isArray(frame.portals)) state.planPortals = frame.portals;
        renderPopulatedBasesAndResources();
        drawOverlay();
      })
      .catch(() => {});
    renderMintList();
    renderInspector();
    drawOverlay();
    showToast(`Polarizer active: ${formatLensLabel()}`);
  } catch (e) {
    showToast(`Invalid lens input: ${e}`);
  }
}

export function handleReplay() {
  clearInterval(state.replayTimer);
  const btn = document.getElementById("replayBtn");
  if (state.replayingId !== null) {
    state.replayingId = null;
    btn.textContent = "▶ Replay Lens";
    drawOverlay();
    return;
  }
  const stream = state.mints
    .filter((m) => passesActiveLens(m))
    .sort((a, b) => (BigInt(a.p) < BigInt(b.p) ? -1 : 1));
  if (stream.length === 0) {
    showToast("No molecules match the active Prüfer lens!");
    return;
  }
  btn.textContent = "■ Stop Replay";
  let idx = 0;
  const statusKv = document.getElementById("replayStatusKv");
  const step = () => {
    if (idx >= stream.length) {
      clearInterval(state.replayTimer);
      state.replayingId = null;
      btn.textContent = "▶ Replay Lens";
      drawOverlay();
      return;
    }
    const cur = stream[idx];
    state.replayingId = cur.id;
    state.selectedMintId = cur.id;
    if (!document.getElementById("lockCameraChk").checked) centerCameraOnMint(cur, false);
    const recovered = stream.slice(0, idx + 1).map((m) => m.decodedUtf8 ?? "·").join("");
    statusKv.innerHTML = `
      <span class="k">Replay ${formatLensLabel()}</span><span class="v">${idx + 1}/${stream.length} (p=${cur.p})</span>
      <span class="k">Recovered</span><span class="v" style="color:var(--emerald);">${recovered}</span>
    `;
    renderMintList();
    renderInspector();
    drawOverlay();
    idx++;
  };
  step();
  state.replayTimer = setInterval(step, 520);
}

export async function handleFindLocalMinibrot() {
  const btn = document.getElementById("findLocalBtn");
  btn.disabled = true;
  btn.textContent = "Searching ∂M…";
  try {
    const cTarget = crosshairComplexInActiveFrame();
    const effHalfW = state.viewMode === "2d"
      ? state.camHalfW
      : Math.max(1e-6, Math.min(0.18, 0.45 * Math.exp(-state.flightRho)));
    const hit = await backend.localMinibrot({
      centerRe: cTarget.re,
      centerIm: cTarget.im,
      halfW: effHalfW,
    });
    const box = document.getElementById("localHitBox");
    if (!hit || !hit.found) {
      box.style.display = "none";
      state.localHit = null;
      showToast("No primitive minibrot found near crosshair — aim near ∂M boundary!");
      drawOverlay();
      return;
    }
    state.localHit = hit;
    box.style.display = "block";
    document.getElementById("localHitLabel").textContent = hit.label;
    document.getElementById("localHitMeta").textContent =
      `B0=${hit.B0} B1=${hit.B1} · c0=${fmtC(hit.center.re, hit.center.im, 5)}`;
    drawOverlay();
    showToast(`Found ${hit.label}! Click Enter Container to soft-rebase.`);
  } finally {
    btn.disabled = false;
    btn.textContent = "Find Local Minibrot Here";
  }
}

export function setViewMode(mode) {
  state.viewMode = mode;
  const map = { "2d": "mode2dBtn", sky: "modeSkyBtn", ball: "modeBallBtn", hopf: "modeHopfBtn" };
  Object.values(map).forEach((id) => document.getElementById(id)?.classList.remove("active"));
  document.getElementById(map[mode])?.classList.add("active");
  document.querySelectorAll("#hudModes [data-view-mode]").forEach((btn) => {
    const active = btn.dataset.viewMode === mode;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-pressed", String(active));
  });
  renderMain(false, updateHud);
  drawOverlay();
  updateHud();
}

export function toggleBlackSky(forceVal = null) {
  state.blackSky = forceVal !== null ? forceVal : !state.blackSky;
  renderMain(false, updateHud);
  drawOverlay();
  updateHud();
}

export function toggleMinimalMode(forceVal = null) {
  state.minimalMode = forceVal !== null ? forceVal : !state.minimalMode;
  dom.appRoot.classList.toggle("minimal-mode", state.minimalMode);
  setTimeout(resize, 175);
  updateHud();
}

export function toggleDrawer() {
  if (state.minimalMode) {
    toggleMinimalMode(false);
    return;
  }
  state.drawerCollapsed = !state.drawerCollapsed;
  dom.appRoot.classList.toggle("drawer-collapsed", state.drawerCollapsed);
  setTimeout(resize, 175);
}

// ---------------------------------------------------------------------------
// Zero-Import Browser WASM Verification (Bend 2 -> aesa-verifier.wasm)
// ---------------------------------------------------------------------------

function updateWasmKernelCard(verifier, extraRowsHtml = "", badgeText = null, badgeClass = "badge ok") {
  const kv = document.getElementById("wasmKernelKv");
  const badge = document.getElementById("wasmStatusBadge");
  if (badge && badgeText) {
    badge.textContent = badgeText;
    badge.className = badgeClass;
  }
  if (!kv || !verifier) return;
  const m = verifier.meta;
  const shaShort = m.sha256 ? `${m.sha256.slice(0, 12)}…${m.sha256.slice(-8)}` : "n/a";
  const kb = (m.byteLength / 1024).toFixed(1);
  kv.innerHTML = `
    <span class="k">Kernel</span><span class="v">aesa-verifier.wasm (${kb} KiB · ${m.importCount} imports)</span>
    <span class="k">SHA-256</span><span class="v" title="${m.sha256 || ""}">${shaShort}</span>
    <span class="k">Linear Mem</span><span class="v">${(verifier.memoryBytes / (1024 * 1024)).toFixed(1)} MiB · compile ${m.loadMs.toFixed(1)} ms</span>
    ${extraRowsHtml}
  `;
}

export async function handleWasmVerifySelected(tamper = false) {
  const m = state.mints.find((x) => x.id === state.selectedMintId);
  const kv = document.getElementById("inspWasmResultKv");
  const verifyBtn = document.getElementById("inspWasmVerifyBtn");
  const tamperBtn = document.getElementById("inspWasmTamperBtn");
  if (!m || !m.wireHex || !kv) return;

  if (verifyBtn) verifyBtn.disabled = true;
  if (tamperBtn) tamperBtn.disabled = true;
  kv.style.display = "grid";
  kv.dataset.mintId = m.id;
  kv.innerHTML = `<span class="k">WASM</span><span class="v">Loading zero-import aesa-verifier.wasm…</span>`;

  try {
    const verifier = await getBrowserWasmVerifier();
    const wire = hexToBytes(m.wireHex);
    let mutatedByteIdx = -1;
    if (tamper) {
      // Flip LSB of the prime p (byte 1 in v4 wire) to make p even/composite -> Baillie-PSW rejects!
      mutatedByteIdx = wire.length > 1 ? 1 : 0;
      wire[mutatedByteIdx] = wire[mutatedByteIdx] ^ 0x01;
    }

    const timeline = { Q: state.lensModulus, r: state.lensResidue };
    const r = verifier.verifyMintWire(wire, timeline);

    if (!r.ok) {
      kv.innerHTML = `
        <span class="k">WASM Decode</span><span class="v" style="color:var(--rose);">REJECTED (err=${r.errorCode}) · ${r.dtMs.toFixed(2)} ms</span>
        <span class="k">Imports</span><span class="v">${verifier.meta.importCount} (zero-trust client-side)</span>
      `;
      updateWasmKernelCard(verifier, `<span class="k">Last Check</span><span class="v">Decode error #${r.errorCode}</span>`, "REJECTED", "badge warn");
      showToast(`WASM rejected wire (decode error ${r.errorCode})`);
      return;
    }

    const statusColor = r.consistent ? "var(--emerald)" : "var(--rose)";
    const statusLabel = r.consistent
      ? "VERIFIED ✓ (consistent)"
      : tamper
        ? `TAMPER CAUGHT ✗ (byte[${mutatedByteIdx}] flipped)`
        : "REJECTED ✗ (inconsistent)";

    kv.innerHTML = `
      <span class="k">WASM Proof</span><span class="v" style="color:${statusColor};font-weight:600;">${statusLabel}</span>
      <span class="k">Checks</span><span class="v">prime=${r.isPrime ? "✓" : "✗"} · bases=${r.basesValid ? "✓" : "✗"} · groove=${r.inGroove ? "✓" : "✗"} · lens=${r.inTimeline ? "✓" : "✗"}</span>
      <span class="k">Prime p</span><span class="v">${r.p.toString()} (L=${r.cellBits}, L*=${r.matchedPrefixDepth})</span>
      <span class="k">Runtime</span><span class="v">${r.dtMs.toFixed(2)} ms · ${verifier.meta.importCount} imports · client-side</span>
    `;
    updateWasmKernelCard(
      verifier,
      `<span class="k">Selected</span><span class="v" style="color:${statusColor};">${statusLabel} (${r.dtMs.toFixed(2)} ms)</span>`,
      r.consistent ? "0 IMPORTS ✓" : "TAMPER CAUGHT",
      r.consistent ? "badge ok" : "badge warn",
    );
    showToast(
      tamper
        ? `Zero-import WASM caught forged byte[${mutatedByteIdx}]: prime=${r.isPrime}, groove=${r.inGroove} (${r.dtMs.toFixed(2)} ms)`
        : `Zero-import WASM verified |p=${r.p.toString()}⟩ in ${r.dtMs.toFixed(2)} ms`,
    );
  } catch (err) {
    kv.innerHTML = `<span class="k">WASM Error</span><span class="v" style="color:var(--rose);">${escapeHtml(String(err))}</span>`;
  } finally {
    if (verifyBtn) verifyBtn.disabled = false;
    if (tamperBtn) tamperBtn.disabled = false;
  }
}

export async function handleWasmVerifyFrame(injectTamper = false) {
  const btn = document.getElementById("wasmVerifyFrameBtn");
  const tamperBtn = document.getElementById("wasmTamperFrameBtn");
  const badge = document.getElementById("wasmStatusBadge");
  if (btn) btn.disabled = true;
  if (tamperBtn) tamperBtn.disabled = true;
  if (badge) {
    badge.textContent = "VERIFYING…";
    badge.className = "badge tl";
  }

  try {
    const verifier = await getBrowserWasmVerifier();
    const wires = [];
    for (const m of state.mints) {
      if (typeof m.wireHex === "string" && m.wireHex.length >= 4) {
        wires.push(hexToBytes(m.wireHex));
      }
    }
    if (wires.length === 0) {
      updateWasmKernelCard(verifier, `<span class="k">Frame</span><span class="v">0 molecules in active frame</span>`, "EMPTY", "badge tl");
      return;
    }

    let tamperedCount = 0;
    if (injectTamper) {
      const bad = Uint8Array.from(wires[0]);
      if (bad.length > 1) bad[1] ^= 0x01;
      wires.push(bad);
      wires.push(new Uint8Array([3, 1, 2])); // bad magic -> decode error
      tamperedCount = 2;
    }

    // Verify frame against root timeline ⟨1, 0| so all valid molecules pass regardless of active polarizer filter
    const stats = verifier.verifyBatchWire(wires, { Q: 1n, r: 0n });
    const rate = stats.dtMs > 0 ? Math.round((stats.total / stats.dtMs) * 1000) : 0;
    const allClean = !injectTamper && stats.invalid === 0 && stats.decodeErr === 0;
    const extraHtml = `
      <span class="k">Batch Result</span><span class="v" style="color:${allClean ? "var(--emerald)" : "var(--amber)"};">${stats.valid} valid · ${stats.invalid} invalid · ${stats.decodeErr} decodeErr (of ${stats.total})</span>
      <span class="k">Speed</span><span class="v">${stats.dtMs.toFixed(1)} ms (~${rate} mol/s in browser WASM)</span>
      ${tamperedCount > 0 ? `<span class="k">Adversarial</span><span class="v" style="color:var(--emerald);">Caught 1 forged composite + 1 bad-magic wire ✓</span>` : ""}
    `;
    updateWasmKernelCard(
      verifier,
      extraHtml,
      injectTamper ? "TAMPER CAUGHT ✓" : allClean ? `${stats.valid}/${stats.total} OK ✓` : "MISMATCH",
      injectTamper || allClean ? "badge ok" : "badge warn",
    );
    showToast(
      injectTamper
        ? `WASM batch caught ${stats.invalid} composite + ${stats.decodeErr} bad-magic out of ${stats.total} in ${stats.dtMs.toFixed(1)} ms`
        : `Zero-import WASM verified ${stats.valid}/${stats.total} frame molecules in ${stats.dtMs.toFixed(1)} ms (${rate} mol/s)`,
    );
  } catch (err) {
    if (badge) {
      badge.textContent = "ERR";
      badge.className = "badge warn";
    }
    showToast(`WASM error: ${err}`);
  } finally {
    if (btn) btn.disabled = false;
    if (tamperBtn) tamperBtn.disabled = false;
  }
}
