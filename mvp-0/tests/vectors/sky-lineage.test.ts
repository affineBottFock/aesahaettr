import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// The shared viewer state binds three canvases at module initialization.
let nextSkyLineage: (...args: unknown[]) => { label: string; re: number; im: number }[][];
const arc = vi.fn();
const fillText = vi.fn();
beforeAll(async () => {
  const noop = () => {};
  const ctx = { arc, fillText, clearRect:noop, save:noop, restore:noop, setLineDash:noop,
    beginPath:noop, closePath:noop, clip:noop, moveTo:noop, lineTo:noop, stroke:noop, fill:noop };
  vi.stubGlobal('document', { getElementById: (id: string) => ({
    clientWidth:800, clientHeight:600, getContext: () => ctx, checked:id === 'treadmillChk',
    getAttribute:noop, setAttribute:noop, classList:{ toggle:noop },
  }) });
  // @ts-expect-error Plain browser JS, as in the outbox tests.
  ({ nextSkyLineage } = await import('../../view/state.js'));
});
afterAll(() => vi.unstubAllGlobals());

const step = (label: string) => ({ B0:'01', B1:'10', label });
const uk = step('uk'), type = step('aosp'), decade = step('1590s');
const portal = (label: string) => ({ step:step(label), localCenter:{ re:1, im:0 }, previewChildren:['not kept'] });
const mint = { localC:{ re:-1, im:0 }, c:{ re:42, im:1 }, label:'star', wireHex:'not kept' };

describe('Upper sky context', () => {
  it('keeps a delayed peer response out of a sibling route and clears stale graph edges on refresh', async () => {
    // @ts-expect-error Plain browser JS.
    const { state, applyFrame } = await import('../../view/state.js');
    const saved = { ...state };
    try {
      state.baseSpecs = [uk];
      state.civicEdges = [{ fromIdPath: 'old' }];
      const frame = { enrichedSpecs: [step('books')], mints: [{ id: 'a' }, { id: 'b' }],
        portals: [portal('aosp')], containers: [], activeOffset: 7, hasMoreActiveMints: true,
        plan: {}, totalActiveMints: 9, totalWorkspaceMints: 22, totalWorkspaceWireBytes: 300 };
      expect(applyFrame(frame)).toBe(false);
      expect(state.baseSpecs).toEqual([uk]);
      expect(state.civicEdges).toHaveLength(1);
      state.selectedMintId = 'b';
      expect(applyFrame({ ...frame, enrichedSpecs: [uk] })).toBe(true);
      expect(state).toMatchObject({ selectedMintId: 'b', planPortals: frame.portals, activeOffset: 7,
        totalWorkspaceMints: 22, civicEdges: [], hasMoreActiveMints: true });
    } finally { Object.assign(state, saved); }
  });

  it('keeps root and intermediate levels, using local positions and no payloads', () => {
    const root = nextSkyLineage([], [uk], [], [portal('uk')], [mint]);
    const two = nextSkyLineage([uk], [uk,type], root, [portal('aosp')], []);
    const three = nextSkyLineage([uk,type], [uk,type,decade], two, [portal('1590s')], []);
    expect(three.map(level => level.map(p => p.label))).toEqual([['uk','star'], ['aosp'], ['1590s']]);
    expect(three[0]?.[1]).toEqual({ label:'star', kind:'star', re:-1, im:0 });
    expect(three[0]?.[0]).not.toHaveProperty('previewChildren');
    expect(nextSkyLineage([uk,type,decade], [uk], three, [], [])).toEqual(root);
    expect(nextSkyLineage([uk], [], root, [], [])).toEqual([]);
  });

  it.each([false, true])('projects distant ancestors on rotation, not forward flight (Black Sky: %s)', async blackSky => {
    // @ts-expect-error Plain browser JS.
    const { state, resetSkyLorentz, rotateSkyCamera, boostSkyCameraZ } = await import('../../view/state.js');
    const { qFromAxisAngle } = await import('../../view/lorentz.js');
    // @ts-expect-error Plain browser JS.
    const { draw3DOverlay } = await import('../../view/render3d.js');
    state.blackSky = blackSky;
    state.bootLoading = false;
    state.baseSpecs = [uk];
    // With the default wrap, this point lies on the +Z axis.
    state.skyLineage = [[{ re:-.5, im:1.5, kind:'star', label:'parent' }]];
    const draw = () => {
      arc.mockClear();
      draw3DOverlay();
      // Ignore the much larger crosshair progress arc.
      return arc.mock.calls.filter(([, , radius]) => radius < 4).map(([x, y]) => [x, y]);
    };
    const yaw = (angle: number) => rotateSkyCamera(qFromAxisAngle(0, 1, 0, angle));
    resetSkyLorentz(qFromAxisAngle(0, 1, 0, 0));
    expect(draw()).toEqual([[400, 300]]);
    yaw(.3);
    const offset = 600 * state.camFovScale * Math.tan(.3);
    expect(draw()).toEqual([[expect.closeTo(400 + offset), 300]]);
    boostSkyCameraZ(1.5);
    expect(draw()).toEqual([[expect.closeTo(400 + offset), 300]]);
    yaw(.7);
    expect(draw()).toEqual([]); // In front, but beyond the right edge.
    yaw(Math.PI - 1);
    expect(draw()).toEqual([]); // Behind the observer.
    yaw(Math.PI);
    expect(draw()).toEqual([[expect.closeTo(400), 300]]);
  });

  it('warms only the centered Act, unwinds on retreat and opens once instead of descending', async () => {
    // @ts-expect-error Plain browser JS.
    const { state, resetSkyLorentz, rotateSkyCamera } = await import('../../view/state.js');
    // @ts-expect-error Plain browser JS.
    const { drawOverlay, flyHyperbolic } = await import('../../view/ui.js');
    // @ts-expect-error Plain browser JS.
    const { backend, readCivicAct } = await import('../../view/backend.js');
    const { qFromAxisAngle } = await import('../../view/lorentz.js');
    const c = { re:-.5, im:1.5 };
    const act = { c, id:'act', civicIdPath:'aosp/1594/26', kind:'tuned-leaf', baseSpecs:[] };
    const load = vi.spyOn(backend, 'civicAct').mockResolvedValue(act);
    const open = vi.fn();
    vi.stubGlobal('window', { dispatchEvent:open });
    const saved = { ...state };
    try {
      Object.assign(state, { blackSky:true, bootLoading:false, lastHandoffAt:-1000, baseSpecs:[],
        mints:[act], skyLineage:[], planPortals:[{ step:step('act'), key:'act', localCenter:c, descendantCount:1 }] });
      resetSkyLorentz(qFromAxisAngle(0, 1, 0, 0));
      for (let i = 0; i < 3; i++) await flyHyperbolic(.35);
      expect(load).toHaveBeenCalledExactlyOnceWith(act.civicIdPath);
      expect(fillText).toHaveBeenCalledWith('Zoom to read', expect.any(Number), expect.any(Number));
      await flyHyperbolic(-.35);
      drawOverlay();
      expect(state.leafApproach.travel).toBeCloseTo(.7);
      rotateSkyCamera(qFromAxisAngle(0, 1, 0, .5));
      drawOverlay();
      expect(state.leafApproach).toBeNull();
      rotateSkyCamera(qFromAxisAngle(0, 1, 0, -.5));
      for (let i = 0; i < 5; i++) await flyHyperbolic(.35);
      expect(open).not.toHaveBeenCalled(); // Total zoom > 2, travel on this approach < 2.
      await flyHyperbolic(.35);
      await flyHyperbolic(.35);
      expect(open).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        type:'aesa:open-civic-act', detail:{ idPath:act.civicIdPath },
      }));
      expect(await readCivicAct(act.civicIdPath)).toBe(act);
      expect(load).toHaveBeenCalledTimes(1);
      expect(state.baseSpecs).toEqual([]);

      // A different adapter can use the same zoom gesture without a civic ID.
      const ref = { id: 'note:1', load: vi.fn(), prefetch: vi.fn() };
      open.mockClear();
      resetSkyLorentz(qFromAxisAngle(0, 1, 0, 0));
      Object.assign(state, { leafApproach: null, lastHandoffAt: -1000,
        mints: [{ id: 'note', c, baseSpecs: [], structuredDocument: ref }] });
      for (let i = 0; i < 7; i++) await flyHyperbolic(.35);
      expect(ref.prefetch).toHaveBeenCalledTimes(1);
      expect(open).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: 'aesa:open-document', detail: ref }));
      expect(load).toHaveBeenCalledTimes(1);
      expect(state.baseSpecs).toEqual([]);
    } finally {
      Object.assign(state, saved);
      load.mockRestore();
    }
  });

  it('accepts local text leaves but not visits, filtered mints, centers or other frames', async () => {
    // @ts-expect-error Plain browser JS.
    const { state, resetSkyLorentz, boostSkyCameraZ } = await import('../../view/state.js');
    // @ts-expect-error Plain browser JS.
    const { draw3DOverlay } = await import('../../view/render3d.js');
    const { qFromAxisAngle } = await import('../../view/lorentz.js');
    const saved = { ...state };
    try {
      Object.assign(state, { bootLoading:false, blackSky:true, baseSpecs:[uk], skyLineage:[], lensModulus:2n, lensResidue:1n });
      resetSkyLorentz(qFromAxisAngle(0, 1, 0, 0));
      boostSkyCameraZ(3);
      const local = { id:'text', c:{ re:-.5, im:1.5 }, p:'3', kind:'tuned-leaf', baseSpecs:[uk] };
      for (const overrides of [{ isVisit:true }, { p:'2' }, { kind:'center' }, { baseSpecs:[] }]) {
        state.mints = [{ ...local, ...overrides }];
        draw3DOverlay(.25);
        expect(state.leafApproach).toBeNull();
      }
      state.mints = [local];
      draw3DOverlay();
      expect(state.leafApproach).toBeNull();
      draw3DOverlay(.25);
      expect(state.leafApproach).toMatchObject({ mint:local, travel:.25 });
    } finally {
      Object.assign(state, saved);
    }
  });

  it('shares an in-flight read by Act ID and retries failed preloads on demand', async () => {
    // @ts-expect-error Plain browser JS.
    const { backend, prefetchCivicAct, readCivicAct } = await import('../../view/backend.js');
    const load = vi.spyOn(backend, 'civicAct').mockResolvedValue('other');
    try {
      const pending = Promise.resolve('first');
      load.mockReturnValueOnce(pending);
      prefetchCivicAct('first');
      prefetchCivicAct('first');
      const other = readCivicAct('other');
      expect(readCivicAct('first')).toBe(pending);
      expect(await other).toBe('other');
      expect(load).toHaveBeenCalledTimes(2);
      load.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce('recovered');
      prefetchCivicAct('retry');
      await Promise.resolve();
      expect(await readCivicAct('retry')).toBe('recovered');
    } finally {
      load.mockRestore();
    }
  });

  it('prunes divergent branches even for equal coordinates; gaps are not invented frames', () => {
    const prev = [uk,type,decade];
    const levels = [[portal('uk')], [portal('aosp')], [portal('1590s')]];
    const next = nextSkyLineage(prev, [uk,step('ukpga'),step('2020s')], levels, [], []);
    expect(next.slice(0,2)).toEqual(levels.slice(0,2));
    expect(next[2]).toBeUndefined();
    const jump = nextSkyLineage([], prev, [], [], [mint]);
    expect(jump.length).toBe(3);
    expect(jump[0]?.[0]?.label).toBe('star');
    expect(jump[1]).toBeUndefined();
    expect(nextSkyLineage(prev, prev, jump, [], [])).toEqual(jump);
  });
});
