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
  minimalMode: false,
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
  flightDir: { x: -1, y: 0, z: 0 },
  camFovScale: 0.88,
  ballScale: 0.42,
  skyStars: [],
  transitionBusy: false,
  lastHandoffAt: 0,
  visiblePortals: [],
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

export function getActiveChildPortals() {
  const depth = state.baseSpecs.length;
  const byKey = new Map();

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

  for (const m of state.mints) {
    const bs = m.baseSpecs || [];
    if (bs.length <= depth || !isPrefixOf(state.baseSpecs, bs)) continue;
    const nextStep = bs[depth];
    const key = `${nextStep.B0}:${nextStep.B1}`;
    let entry = byKey.get(key);
    if (!entry) {
      const lc = nextStep.localCenter || m.c || { re: -0.75, im: 0 };
      entry = {
        key,
        spec: nextStep,
        fullLabel: nextStep.label || `P${nextStep.B0.length}(${nextStep.B0})`,
        localCenter: lc,
        mintCount: 0,
        passingCount: 0,
        populated: true,
        childSpecs: [...state.baseSpecs, nextStep],
      };
      byKey.set(key, entry);
    } else {
      entry.populated = true;
      if (nextStep.localCenter) entry.localCenter = nextStep.localCenter;
      if (nextStep.label) entry.fullLabel = nextStep.label;
    }
    entry.mintCount++;
    if (passesActiveLens(m)) entry.passingCount++;
  }

  return Array.from(byKey.values());
}
