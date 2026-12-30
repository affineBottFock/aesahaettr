import { describe, expect, it, vi } from 'vitest';
import { projectCollection, type CollectionMount } from '../../view/collection-sky.ts';
import { labelsForCivicAct, projectMountedFrame } from '../../view/civic-sky.ts';
import { projectFrame } from '../../session/projection.ts';
import { describeContainerStack, type BasePairSpec } from '../../view/scene.ts';
import type { ViewerPortalEntry } from '../../view/frame-loader.ts';
import { CIVIC_ATLAS_SCHEMA_VERSION, type CivicAtlasCatalog } from '../../civic/atlas-types.ts';

const route = (label: string) => ({ B0: '01', B1: '10', label });
const entries = [
  { labels: ['library', 'history', 'book'], id: 'shared' },
  { labels: ['library', 'favorites', 'book'], id: 'shared' },
  { labels: ['library', 'favorites', 'notes', 'fragment'], id: 'fragment' },
];
const source = {
  namespace: 'books', entries,
  coords: (row: typeof entries[number]) => row.labels.map(() => '01:10'),
  labels: (row: typeof entries[number]) => row.labels,
  title: (row: typeof entries[number]) => row.id,
};

describe('mounted collection projection', () => {
  it('distinguishes equal coordinates by route, previews mixed depths and opens only direct memberships', async () => {
    const loadLeaves = vi.fn(async () => []);
    async function visit(activeBases: BasePairSpec[]) {
      const portals = new Map<string, ViewerPortalEntry>();
      const result = await projectCollection({ ...source, activeBases, portals, loadLeaves });
      return { ...result, portals: [...portals.values()] };
    }
    const library = await visit([{ B0: '01', B1: '10' }]);
    expect(library.bases.map(s => s.label)).toEqual(['library']);
    expect(library.portals.map(p => p.step.label)).toEqual(['history', 'favorites']);
    expect(library.portals[1]?.previewChildren?.map(p => p.kind)).toEqual(['star', 'portal']);
    expect((await visit([route('unrelated')])).portals).toEqual([]);
    expect(loadLeaves).not.toHaveBeenCalled();
    for (const label of ['history', 'favorites']) {
      const path = [route('library'), route(label)];
      const frame = await visit(path);
      expect(frame.leaves.map(m => m.id)).toEqual(['shared']);
      expect(loadLeaves).toHaveBeenLastCalledWith(frame.leaves, path);
      expect((await visit([...path, route('book')])).leaves).toEqual(frame.leaves);
    }
    expect(loadLeaves).toHaveBeenCalledTimes(4);
  });

  it('composes a workspace and two mounts at Root without losing a same-coordinate sibling or accruing totals', async () => {
    const step = route('source');
    const localCenter = { re: -1, im: 0 };
    const local: ViewerPortalEntry = { key: '01:10', step, localCenter, depth: 0, fullLabel: 'source',
      descendantCount: 3, passingCount: 3, populated: true, childSpecs: [step] };
    const lazy = { activeBases: [], frame: describeContainerStack([]), plan: projectFrame({ activeBases: [], mints: [] }),
      portals: [local], mints: [], containers: [], totalActiveMints: 10, activeOffset: 4, hasMoreActiveMints: true,
      totalWorkspaceMints: 13, totalWorkspaceWireBytes: 42 };
    const books: CollectionMount = async current => {
      const portals = new Map(current.portals.map(p => [p.key, p]));
      await projectCollection({ ...source, activeBases: current.enrichedActiveBases, portals,
        loadLeaves: async () => { throw new Error('root fetched a book'); } });
      return { ...current, portals: [...portals.values()], totalWorkspaceMints: current.totalWorkspaceMints + 2 };
    };
    const totals = { acts: 30, xmlActs: 30, pdfOnlyActs: 0, totalSliceCarBytes: 100, totalRawXmlBytes: 50,
      sections: 30, citationEdges: 0, slices: 1 };
    const catalog: CivicAtlasCatalog = { version: CIVIC_ATLAS_SCHEMA_VERSION, kind: 'aesa-civic-catalog-v1',
      jurisdiction: 'uk', generatedAt: '', defaultCorpusId: 'uk-ukpga', totals,
      corpora: [{ type: 'ukpga', label: 'Acts', ukCoord: '01:10', typeCoord: '001:010', totals,
        corpusId: 'uk-ukpga', manifestPath: 'atlas-manifest.json', indexCarBytes: 10 }] };
    const refresh = () => projectMountedFrame(lazy, { catalog, session: null,
      ensureSliceLoaded: async () => { throw new Error('root fetched an Act'); } }, [books]);
    const frame = await refresh();
    expect(frame.portals.map(p => p.step.label)).toEqual(['source', 'library', 'uk']);
    expect(frame.portals[0]).toEqual(local);
    expect(frame).toMatchObject({ totalWorkspaceMints: 45, totalWorkspaceWireBytes: 142, activeOffset: 4,
      hasMoreActiveMints: true, totalActiveMints: 10, plan: lazy.plan });
    expect(await refresh()).toEqual(frame);
  });

  it('keeps dense year bucketing in the UK adapter', () => {
    const act = { type: 'uksi', year: 2024, number: '201', slug: 'instrument', baseCoords: Array<string>(6).fill('01:10') };
    expect(labelsForCivicAct(act)).toEqual(['uk', 'uksi', '2020s', '2024', 'c0201-0300', 'instrument']);
  });
});
