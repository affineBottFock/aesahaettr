// Test-only adapter for IANA's public-domain zone1970.tab. A zone can serve
// several countries. The original zone name, not its country, identifies it.
import { projectCollection, siblingStep, stepMatches, type CollectionMount } from '../../view/collection-sky.ts';
import { allocateNamedBaseMinibrot, mintAndLandPlace, type BasePairSpec } from '../../view/scene.ts';

const name = 'Time zones';
const pair = (s: BasePairSpec) => `${s.B0}:${s.B1}`;
type Path = readonly BasePairSpec[];

export function timeZones(tsv: string, occupiedRoots: string[] = []) {
  const slots = new Map<string, string[]>();
  const byPath = new Map<string, ReturnType<typeof siblingStep>>();
  const { B0, B1, center } = allocateNamedBaseMinibrot({ label: name, occupiedStepKeys: occupiedRoots });
  const root = { label: name, B0, B1, localCenter: center };
  function path(labels: string[]) {
    let parent = '';
    return [root, ...labels.map(label => {
      const key = `${parent}/${label}`;
      if (!slots.has(parent)) slots.set(parent, []);
      if (!byPath.has(key)) byPath.set(key, siblingStep(label, slots.get(parent)!));
      parent = key;
      return byPath.get(key)!;
    })];
  }

  const rows = tsv.split(/\r?\n/).filter(line => line && !line.startsWith('#'));
  const entries = rows.flatMap(line => {
    const [countries, coordinates, zone, comment] = line.split('\t');
    if (!zone || !coordinates || !countries) throw new Error('Expected a zone1970.tab row');
    const [area, ...parts] = zone.split('/');
    const fields: [string, string][] = [['Countries', countries], ['Coordinates', coordinates]];
    if (comment) fields.push(['Notes', comment]);
    const sections = fields.map(([label, text]) => ({
      id: label.toLowerCase(), label, read: async () => ({ text }),
    }));
    return countries.split(',').map(country => {
      const steps = path([area!, country, ...parts]);
      const bases = steps.slice(0, -1);
      const ref = { id: `tz:${zone}`, route: country, collection: name, title: zone, badge: 'Zone', preserveCamera: true,
        load: async () => ({ title: zone, edition: `tz:${line}`, sections, location: { baseSpecs: bases },
          provenance: [['Source', 'zone1970.tab'], ['Via', country]] }) };
      return { ref, steps, bases, fields };
    });
  });
  const mount: CollectionMount = async frame => {
    const portals = new Map(frame.portals.map(p => [p.key, p]));
    const projected = await projectCollection({ namespace: 'tz', entries, activeBases: frame.enrichedActiveBases,
      portals, coords: e => e.steps.map(pair), labels: e => e.steps.map(s => s.label), leafPortals: false,
      identity: e => e.ref.id, title: e => e.ref.title,
      loadLeaves: async (visible, baseSpecs) => visible.map(({ ref, steps }) => {
        const anchor = mintAndLandPlace({ mode: 'text', text: ref.id, pStart: 1009n });
        const point = steps.at(-1)!.localCenter;
        return { ...anchor, label: ref.title, baseSpecs, c: point, localC: point, structuredDocument: ref };
      }),
    });
    return { ...frame, enrichedActiveBases: projected.bases, portals: [...portals.values()],
      mints: [...frame.mints, ...projected.mints], totalActiveMints: frame.totalActiveMints + projected.mints.length,
      totalWorkspaceMints: frame.totalWorkspaceMints + rows.length };
  };
  function search(q: string, { scope = [], preferred = [], documentId, limit = 35 }: {
    scope?: Path; preferred?: Path; documentId?: string; limit?: number;
  } = {}) {
    const matches = (bases: Path, prefix: Path) => prefix.length <= bases.length &&
      prefix.every((s, i) => stepMatches(s, pair(bases[i]!), bases[i]!.label!));
    const found = new Map<string, typeof entries[number]>();
    for (const e of entries) {
      if (documentId && e.ref.id !== documentId) continue;
      if (!matches(e.bases, scope)) continue;
      if (!found.has(e.ref.id) || (preferred.length && matches(e.bases, preferred))) found.set(e.ref.id, e);
    }
    const needle = q.toLowerCase();
    const hits = [];
    for (const { ref, fields } of found.values()) {
      const titleMatch = ref.title.toLowerCase().includes(needle);
      const target = fields.find(([, value]) => value.toLowerCase().includes(needle))?.[0].toLowerCase();
      if (titleMatch || target) hits.push({ ref, detail: ref.route, target: titleMatch ? undefined : target });
    }
    return hits.slice(0, limit);
  }
  return { name, mount, search, summary: `${rows.length} zones · ${entries.length} country memberships` };
}

export const zoneSource = {
  extensions: ['.tab'],
  async read(file: File, containers: readonly { baseSpecs: Path }[]) {
    if (file.name !== 'zone1970.tab') return null;
    const occupied = containers.flatMap(c => {
      const root = c.baseSpecs[0];
      return root && root.label !== name ? [pair(root)] : [];
    });
    return timeZones(await file.text(), occupied);
  },
};
