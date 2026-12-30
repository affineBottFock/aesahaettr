// Shared viewer state, DOM refs, Lorentz sync helpers, lineage predicates & toast/formatting utils

import {
  buildSkyLorentz,
  complexToLocalBall as complexToLocalBallRaw,
  complexToS2 as complexToS2Raw,
  decomposeSkyLorentz,
  defaultCamQuat,
  lorentzBoostZ,
  lorentzFromQuat,
  lorentzMul,
  lorentzOrthonormalize,
  qAlignFromTo,
  qConj,
  qMul,
  qRot,
  s2ToComplex as s2ToComplexRaw,
  skyCamDirToWorld,
  skyWorldToCamDir,
  vNorm,
  vNormalize,
} from "./lorentz.js";

export const PORTAL_ENTER_RHO = 2;
export const PORTAL_EXIT_RHO = 1.25;
export const DESCENT_RADIUS = 0.72; // |a| threshold in B³ for Ctrl+Zoom lineage handoff
export const MAX_IN_BASE_RHO = 32.0; // e^32 ≈ 7.9×10¹³× conformal magnification in SL(2, C) f64

export const dom = {
  appRoot: document.getElementById("appRoot"),
  mandelCanvas: document.getElementById("mandelCanvas"),
  overlayCanvas: document.getElementById("overlayCanvas"),
  minimapCanvas: document.getElementById("minimapCanvas"),
  stage: document.getElementById("stage"),
};

export const mCtx = dom.mandelCanvas.getContext("2d");
export const oCtx = dom.overlayCanvas.getContext("2d");
export const mmCtx = dom.minimapCanvas.getContext("2d");

export const state = {
  viewMode: "sky", // Default UI: Inside-Out #camSphere ("sky" | "ball" | "2d" | "hopf")
  theatre: null, // Temporary record lens; never part of the workspace or swarm
  constellation: null, // Active graph, projected occurrences and selection; not workspace mints
  inquiry: null, // Reversible URL / local-document lens
  minimalMode: true,
  drawerCollapsed: false,
  blackSky: false,

  // Stereographic M-wrap parameters (live tunable!)
  wrapRadius: 1.5,
  wrapCenterRe: -0.5,
  wrapStats: { negXFrac: 0.5, eqBandFrac: 0.5, meanAbsX: 0.5, boundaryCount: 0 },

  // 2D camera
  camRe: -0.65,
  camIm: 0.0,
  camHalfW: 1.9,
  highPrecReStr: null,
  highPrecImStr: null,

  // 3D #camSphere orientation + SO⁺(3,1) Lorentz camera
  camQuat: defaultCamQuat(),
  skyLorentz: lorentzFromQuat(defaultCamQuat()),
  camPos: { x: 0, y: 0, z: 0 },
  flightRho: 0,
  signedFlightRho: 0, // Signed along camera look axis: >0 flying forward toward constellation, <0 pulled back into overview
  flightDir: { x: -1, y: 0, z: 0 },
  camFovScale: 0.88,
  ballScale: 0.42,
  skyStars: [],
  bootLoading: true, // Crosshair spinner + M-set hue/luminosity wave during boot / frame load
  loadingLabel: "Booting #camSphere…",
  loadingRafId: null,
  transitionBusy: false,
  lastHandoffAt: 0,
  visiblePortals: [],
  leafApproach: null, // Per-target travel, not the zoom already accumulated elsewhere.
  skyLineage: [], // Lightweight upper-level projections, never active mints or hit targets.
  cubeHovered: false,
  cubeFaceHits: [],
  minimap2DCache: null,

  // Prüfer Polarizer lens ⟨Q, r|
  lensModulus: 1n,
  lensResidue: 0n,
  lensColor: "#f59e0b",
  lensPresets: [],

  // Spatial container stack
  baseSpecs: [],
  containerLabel: "Root M",
  frameInfo: { depth: 0, totalPeriod: "1", log10Scale: Math.log10(0.25), fitsInGlobalF64: true },
  projectionPlan: null,
  planPortals: [],
  workspaceContainers: [],
  civicEdges: [], // 3D Statutory Worldlines (amendments, citations, repeals) in active frame
  highlightedCivicActId: null, // Optional Act idPath emphasized via floating Graph HUD hover
  hoveredPortalKey: null, // Currently hovered child portal key for subtle contextual search pill
  totalActiveMints: 0,
  activeOffset: 0,
  hasMoreActiveMints: false,
  framePageSize: 1024,
  totalWorkspaceMints: 0,
  totalWorkspaceWireBytes: 0,
  cutProfileId: "aesa-cut-v1-grapheme",
  lastSyncResult: null,
  presets: [],
  wakes: [],
  groove: null,
  mints: [],
  selectedMintId: null,
  hoveredMintId: null,
  lockedTargetId: null, // Active target locked onto crosshair via Space
  flipControls: false,
  localHit: null,
  dagSummary: null, // Live Layer-1 Witness DAG metadata from server
  lastVisitedContainerKey: "ROOT",

  // Replay & animation
  replayTimer: null,
  replayingId: null,
  hopfAnimPhase: 0,
  flyAnimRafId: null,

  // Render & input control
  maxIter: 256,
  renderTimer: null,
  perturbAbort: 0,
  dragging: false,
  dragStartX: 0,
  dragStartY: 0,
  dragLastX: 0,
  dragLastY: 0,
  dragCamRe: 0,
  dragCamIm: 0,
  lastEngine: "#camSphere H³",
  keysDown: new Set(),
  keyRafId: null,
};

// ---------------------------------------------------------------------------
// Active-wrap stereographic shortcuts
// ---------------------------------------------------------------------------

export function complexToS2(re, im) {
  return complexToS2Raw(re, im, state.wrapCenterRe, state.wrapRadius);
}

export function s2ToComplex(p) {
  return s2ToComplexRaw(p, state.wrapCenterRe, state.wrapRadius);
}

export function complexToLocalBall(re, im, baseR = 0.72, alt = 0, gp = 0) {
  return complexToLocalBallRaw(re, im, state.wrapCenterRe, state.wrapRadius, baseR, alt, gp);
}

// ---------------------------------------------------------------------------
// SO⁺(3,1) Camera State Operations
// ---------------------------------------------------------------------------

export function syncStateFromSkyLorentz() {
  const { flightRho, flightDir, camPos, camQuat } = decomposeSkyLorentz(state.skyLorentz);
  state.flightRho = flightRho;
  state.flightDir = flightDir;
  state.camPos = camPos;
  state.camQuat = camQuat;
  const lookWorld = vNormalize(qRot(qConj(camQuat), { x: 0, y: 0, z: 1 }));
  const dot = flightDir.x * lookWorld.x + flightDir.y * lookWorld.y + flightDir.z * lookWorld.z;
  state.signedFlightRho = flightRho * dot;
}

export function resetSkyLorentz(quat = defaultCamQuat(), worldBoostPos = null) {
  state.skyLorentz = buildSkyLorentz(quat, worldBoostPos);
  syncStateFromSkyLorentz();
}

export function rotateSkyCamera(dqCam) {
  state.skyLorentz = lorentzOrthonormalize(lorentzMul(lorentzFromQuat(dqCam), state.skyLorentz));
  syncStateFromSkyLorentz();
}

export function boostSkyCameraZ(stepRho) {
  state.skyLorentz = lorentzOrthonormalize(lorentzMul(lorentzBoostZ(stepRho), state.skyLorentz));
  syncStateFromSkyLorentz();
}

export function cameraLookDirWorld() {
  return vNormalize(qRot(qConj(state.camQuat), { x: 0, y: 0, z: 1 }));
}

export function aimCameraAtCamDir(vCam) {
  const dir = vNormalize(vCam);
  if (vNorm(dir) < 1e-9) return;
  const dqCam = qAlignFromTo(dir, { x: 0, y: 0, z: 1 });
  if (state.viewMode === "sky") {
    rotateSkyCamera(dqCam);
  } else {
    state.camQuat = qMul(dqCam, state.camQuat);
  }
}

export function aimCameraAtDir(dirWorld) {
  const dir = vNormalize(dirWorld);
  if (vNorm(dir) < 1e-9) return;
  const vCam = state.viewMode === "sky"
    ? skyWorldToCamDir(state.skyLorentz, dir)
    : vNormalize(qRot(state.camQuat, dir));
  aimCameraAtCamDir(vCam);
}

export function crosshairComplexInActiveFrame() {
  if (state.viewMode === "2d") return { re: state.camRe, im: state.camIm };
  const origS2 = state.viewMode === "sky"
    ? skyCamDirToWorld(state.skyLorentz, { x: 0, y: 0, z: 1 })
    : cameraLookDirWorld();
  return s2ToComplex(origS2) || { re: state.wrapCenterRe, im: 0 };
}

// ---------------------------------------------------------------------------
// Lineage, Lens & Formatting Helpers
// ---------------------------------------------------------------------------

export function passesActiveLens(m) {
  if (state.lensModulus <= 1n) return true;
  try {
    const p = BigInt(m.p);
    return ((p % state.lensModulus) + state.lensModulus) % state.lensModulus === state.lensResidue;
  } catch {
    return false;
  }
}

export function formatLensLabel() {
  return state.lensModulus === 1n
    ? "⟨1,0| #0"
    : `⟨${state.lensModulus.toString()},${state.lensResidue.toString()}|`;
}

let toastTimer = null;
export function showToast(msg, ms = 2600) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.style.display = "block";
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.style.display = "none"; }, ms);
}

export function fmtC(re, im, digits = 6) {
  return `${re.toFixed(digits)} ${im >= 0 ? "+" : "−"} ${Math.abs(im).toFixed(digits)}i`;
}

export function truncateMiddle(str, maxLen = 36) {
  if (!str || str.length <= maxLen) return str;
  const half = Math.floor((maxLen - 3) / 2);
  return `${str.slice(0, half)}…${str.slice(str.length - half)}`;
}

/** Collapse trailing explode-nest steps χ1→…→χN for HUD / list labels. */
export function formatContainerLabel(baseSpecs) {
  if (!baseSpecs || baseSpecs.length === 0) return "Root M";
  const labels = baseSpecs.map((s) => s.label || `P${s.B0.length}`);
  let i = labels.length - 1;
  while (i >= 0 && /^χ\d+$/.test(labels[i])) i--;
  const head = labels.slice(0, i + 1);
  const nestCount = labels.length - 1 - i;
  if (nestCount === 0) return labels.join(" → ");
  const nestTail = labels[labels.length - 1];
  const nest =
    nestCount === 1 ? nestTail : nestCount === 2 ? `χ1 → ${nestTail}` : `χ1…${nestTail}`;
  return head.length === 0 ? nest : `${head.join(" → ")} → ${nest}`;
}

export function baseSpecsKey(specs) {
  if (!specs || specs.length === 0) return "ROOT";
  return specs.map((s) => `${s.B0}:${s.B1}`).join("/");
}

export function isPrefixOf(prefix, full) {
  if (!prefix || !full || prefix.length > full.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (prefix[i].B0 !== full[i].B0 || prefix[i].B1 !== full[i].B1) return false;
  }
  return true;
}

export function specsEqual(a, b) {
  return Boolean(a && b && a.length === b.length && isPrefixOf(a, b));
}

// Refreshes may finish after the user has entered another container. Never
// install a delayed peer frame over a different route, even at the same depth.
export function isCurrentFrame(frame) {
  const route = frame?.enrichedSpecs;
  return Boolean(frame && (!route || (specsEqual(route, state.baseSpecs) && route.every((step, i) =>
    !step.label || !state.baseSpecs[i].label || step.label === state.baseSpecs[i].label))));
}

export function applyFrame(frame) {
  if (!isCurrentFrame(frame)) return false;
  if (frame.enrichedSpecs) state.baseSpecs = frame.enrichedSpecs;
  state.mints = frame.mints;
  state.projectionPlan = frame.plan;
  state.planPortals = frame.portals;
  state.workspaceContainers = frame.containers;
  state.civicEdges = frame.civicEdges ?? [];
  state.totalActiveMints = frame.totalActiveMints;
  state.activeOffset = frame.activeOffset;
  state.hasMoreActiveMints = frame.hasMoreActiveMints;
  state.totalWorkspaceMints = frame.totalWorkspaceMints;
  state.totalWorkspaceWireBytes = frame.totalWorkspaceWireBytes;
  if (!state.mints.some(m => m.id === state.selectedMintId)) state.selectedMintId = state.mints[0]?.id ?? null;
  return true;
}

export function isSameContainer(m) {
  return specsEqual(m.baseSpecs || [], state.baseSpecs);
}

export function isLocalRebaseMode() {
  if (state.baseSpecs.length === 0) return false;
  if (!state.frameInfo.fitsInGlobalF64) return true;
  return document.getElementById("localFrameChk").checked;
}

export function getMintDrawCoord(m) {
  if (isLocalRebaseMode() && isSameContainer(m)) {
    return m.localC || m.c;
  }
  return m.c;
}

export function getMintDrawRays(m) {
  if (isLocalRebaseMode() && isSameContainer(m)) {
    return m.localRayPaths || [];
  }
  return m.rayPaths || [];
}

// Keep a bounded, presentation-only sample per level. In particular don't
// retain wire data, rays, or the recursively nested child previews.
export function skyLevel(portals, mints) {
  const points = [];
  function add(c, label, kind) {
    if (Number.isFinite(c?.re) && Number.isFinite(c?.im)) {
      points.push({ re:c.re, im:c.im, label:truncateMiddle(label, 24), kind });
    }
  }
  for (const p of portals.slice(0, 48)) add(p.localCenter, p.step?.label || p.fullLabel, 'portal');
  for (const m of mints.filter(passesActiveLens).slice(0, 48)) add(m.localC ?? m.c, m.label, 'star');
  return points;
}

// Keep only strict ancestors of the new address. Civic branches can share
// coordinates, so a labelled step is not interchangeable with its namesake.
export function nextSkyLineage(previous, next, levels, portals, mints) {
  let shared = 0;
  while (shared < Math.min(previous.length, next.length)) {
    const a = previous[shared], b = next[shared];
    if (a.B0 !== b.B0 || a.B1 !== b.B1 || a.label !== b.label) break;
    shared++;
  }
  const kept = levels.slice(0, Math.min(shared + 1, next.length));
  if (shared === previous.length && shared < next.length) kept[shared] = skyLevel(portals, mints);
  kept.length = next.length;
  return kept;
}

// Only user flight counts. A redraw, camera snap or zoom accumulated on a
// different target must never open a reader. Latch a completed approach until
// the observer backs away or changes target (including a frame replacement).
export function advanceLeafApproach(previous, mint, step, rho) {
  if (!mint || rho <= 0) return null;
  const same = previous?.mint === mint;
  let travel = Math.min(PORTAL_ENTER_RHO, rho, (same ? previous.travel : 0) + step);
  if (PORTAL_ENTER_RHO - travel < 1e-9) travel = PORTAL_ENTER_RHO;
  if (travel <= 0) return null;
  const opened = same && previous.opened && travel > PORTAL_ENTER_RHO * .5;
  return { mint, travel, opened, prefetched: same && previous.prefetched };
}

export function isAlignedPortal(v, w, h) {
  return v.isFocus && v.portal.populated && v.align > .94 && v.aperturePx >= 64 &&
    Math.hypot(v.sx - w / 2, v.sy - h / 2) < Math.max(56, v.aperturePx * .72);
}

export function getActiveChildPortals() {
  const byKey = new Map();

  // Optional unpopulated landmark wake guides (for exploration when chkWakes is checked)
  if (document.getElementById("chkWakes").checked) {
    for (const wk of state.wakes) {
      const key = `${wk.B0}:${wk.B1}`;
      byKey.set(key, {
        key,
        spec: {
          B0: wk.B0,
          B1: wk.B1,
          label: wk.label.split(" ")[0] + (wk.id.includes("rabbit") ? " Rabbit" : wk.id.includes("airplane") ? " Airplane" : ""),
          localCenter: wk.center,
        },
        fullLabel: wk.label,
        localCenter: wk.center,
        mintCount: 0,
        passingCount: 0,
        populated: false,
        childSpecs: [...state.baseSpecs, { B0: wk.B0, B1: wk.B1, label: wk.label.split(" (")[0], localCenter: wk.center }],
      });
    }
  }

  // Populated portals come strictly from the server-computed ProjectionPlan (`open-chi` or `shared-chi-fallback`).
  // Never re-derive portal policy client-side!
  for (const pp of state.planPortals || []) {
    const entry = {
      key: pp.key,
      depth: pp.depth,
      spec: pp.step,
      fullLabel: pp.fullLabel,
      localCenter: pp.localCenter,
      mintCount: pp.descendantCount,
      passingCount: pp.passingCount ?? pp.descendantCount,
      populated: true,
      childSpecs: pp.childSpecs,
      previewChildren: Array.isArray(pp.previewChildren) ? pp.previewChildren : [],
    };
    byKey.set(pp.key, entry);
  }

  return Array.from(byKey.values());
}
