// Borrow the workspace camera for a record lens. Keep workspace projection,
// focus, and the signed flight position intact for the return trip.
import { dom, state, resetSkyLorentz, boostSkyCameraZ, rotateSkyCamera } from './state.js';
import { quatLookAt, qFromAxisAngle, qMul } from './lorentz.js';
import { drawOverlay, resize } from './ui.js';

export function borrowSkyCamera(lens) {
  const saved = {};
  for (const key of ['viewMode','skyLorentz','camQuat','camPos','flightRho','signedFlightRho','flightDir',
    'camFovScale','wrapCenterRe','wrapRadius','lockedTargetId','hoveredMintId','constellation']) saved[key] = state[key];
  const events = new AbortController();
  const { signal } = events;
  function frame() {
    const w = dom.stage.clientWidth, h = dom.stage.clientHeight;
    state.camFovScale = Math.max(.1, Math.min(w * .39, (h - 100) * .46) / Math.min(w, h));
    resetSkyLorentz(quatLookAt({ x:-1, y:0, z:0 }, { x:0, y:0, z:1 }), { x:.43, y:0, z:0 });
    drawOverlay();
  }
  lens.zoom = step => {
    if ((step > 0 && state.flightRho < 12) || (step < 0 && state.signedFlightRho > -3)) boostSkyCameraZ(step);
    drawOverlay();
  };
  window.addEventListener('resize', frame, { signal });
  let touch;
  dom.stage.addEventListener('pointerdown', e => {
    if (e.pointerType !== 'touch' || !e.target.matches('#overlayCanvas, #mandelCanvas, .stage')) return;
    touch = { x:e.clientX, y:e.clientY, moved:false };
    e.preventDefault();
  }, { signal });
  dom.stage.addEventListener('pointermove', e => {
    if (!touch || e.pointerType !== 'touch') return;
    const dx = e.clientX-touch.x, dy = e.clientY-touch.y;
    if (!touch.moved && Math.hypot(dx,dy) < 5) return;
    touch = { x:e.clientX, y:e.clientY, moved:true };
    rotateSkyCamera(qMul(qFromAxisAngle(0,1,0,dx*.006),qFromAxisAngle(1,0,0,dy*.006)));
    drawOverlay();
  }, { signal });
  dom.stage.addEventListener('pointerup', e => {
    const rect = dom.stage.getBoundingClientRect();
    if (touch && !touch.moved) lens.pick(e.clientX-rect.left, e.clientY-rect.top, false);
    touch = null;
  }, { signal });
  dom.stage.addEventListener('pointercancel', () => { touch = null; }, { signal });
  state.keysDown.clear();
  if (state.flyAnimRafId) cancelAnimationFrame(state.flyAnimRafId);
  Object.assign(state, { viewMode:'sky', lockedTargetId:null, wrapCenterRe:-.5, wrapRadius:1.5 });
  return { frame, signal, restore() {
    events.abort();
    Object.assign(state, saved, { dragging:false });
    resize();
  } };
}
