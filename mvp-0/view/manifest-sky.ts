import { collectionCoverage } from './collection-coverage.ts';
import { checkTarget } from './collection-check.ts';
import { REFERENCE_TYPE, type CheckReference } from './collection-observation.ts';
import type { Manifest } from './collection-manifest.ts';
import { projectCollection, siblingStep, stepMatches, type CollectionMount } from './collection-sky.ts';
import { allocateNamedBaseMinibrot, mintAndLandPlace, type BasePairSpec, type LandedMintPacket } from './scene.ts';

type Path = readonly BasePairSpec[];
const pair = (step: BasePairSpec) => `${step.B0}:${step.B1}`;
const size = (n: number) => `${n.toLocaleString('en-US')} B`;
const section = (id: string, label: string, title: string, text: () => string) =>
  ({ id, label, title, read: async () => ({ text: text() }) });

export function manifestCollection(layout: Manifest, containers: readonly { baseSpecs: Path }[]) {
  const { fingerprint, inventory } = layout;
  const torrent = layout.kind === 'v1' ? layout : null;
  const report = torrent && collectionCoverage(torrent.inventory, torrent.units);
  const version = fingerprint.slice(0, 12);
  const name = `${torrent ? torrent.name : layout.source.slice(0, 80)} · ${version}`;
  const summary = `${inventory.length} files · ${torrent ? `${torrent.units.length} v1 pieces · ${size(torrent.total)}` : 'whole-file SHA-256'} · unchecked`;
  const occupied = containers.flatMap(({ baseSpecs: [first] }) => first && first.label !== name ? [pair(first)] : []);
  const { B0, B1, center: localCenter } = allocateNamedBaseMinibrot({ label: name, occupiedStepKeys: occupied });
  const root = { B0, B1, label: name, localCenter };
  if (occupied.includes(pair(root))) throw Error('No free sky position for this collection.');

  // Keep every object reachable in D. Group consecutive ordinals instead of
  // overflowing the projection's portal/leaf limits in a large flat directory.
  const width = 12, keys: string[] = [];
  const slots = Array.from({ length: width }, () => siblingStep('', keys));
  const branches = [{ key: pair(root), label: name, baseSpecs: [root], depth: 1, count: inventory.length, fullBytes: 0 }];
  const anchorBytes = new Uint8Array(34);
  anchorBytes.set(Uint8Array.from(fingerprint.match(/../g)!, b => parseInt(b, 16)));
  let pageSize = 1;
  while (pageSize * width < inventory.length) pageSize *= width;
  const entries = inventory.map((file, index) => {
    const bases = [root];
    for (let group = pageSize; group > 1; group /= width) {
      const start = index - index % group, end = Math.min(start + group, inventory.length);
      const label = `Files ${start + 1}–${end}`;
      bases.push({ ...slots[Math.floor(index / group) % width]!, label });
      if (start === index) branches.push({ key: bases.map(pair).join('/'), label: bases.map(b => b.label).join(' → '),
        baseSpecs: [...bases], depth: bases.length, count: end - start, fullBytes: 0 });
    }
    const slot = slots[index % width]!;
    const title = file.id;
    const coords = [...bases.map(pair), pair(slot)], labels = [...bases.map(s => s.label), title];
    const pieces = report?.objects.get(title)?.candidates ?? [];
    const detail = file.bytes === null ? 'Size unknown · whole-file SHA-256'
      : `${size(file.bytes)} · ${pieces.length} v1 piece${pieces.length === 1 ? '' : 's'}`;
    const reference: CheckReference | undefined = file.bytes === 0 ? undefined : {
      type: REFERENCE_TYPE, fingerprint, index, scheme: torrent ? 'sha1' : 'sha256',
      first: pieces[0] ?? index, count: torrent ? pieces.length : 1,
    };
    const ref = {
      reference, id: `manifest:${fingerprint}:${index}`, collection: name, title, label: detail, badge: 'UNCHECKED',
      action: 'Inspect reference', metadataOnly: true, preserveCamera: true,
      load: async () => {
        const sections = [];
        if (file.bytes === null) {
          sections.push(section('file', 'File', 'Whole-file check', () =>
            `Expected SHA-256: ${file.sha256}\nThe list gives no size. Checking requires the entire file, not a sample.`));
        } else if (torrent && report) {
          const plan = report.plan([title]);
          sections.push(section('file', 'File', 'What would it take to check this file?', () => !file.bytes
            ? 'Empty file. No v1 piece checks its existence.'
            : `${size(plan.missingBytes)} to read from scratch: ${size(file.bytes)} here and ${size(plan.missingBytes - file.bytes)} from neighboring files.\n${pieces.length === 1 ? 'One piece must match.' : `All ${pieces.length} pieces must match.`} Ranges below start at zero and exclude the end offset.`));
          for (const i of pieces) {
            const spans = torrent.units[i]!;
            // A single piece may span thousands of paths. Bound each reader row.
            for (let start = 0; start < spans.length; start += 48) {
              const part = start ? ` · continued at span ${start + 1}` : '';
              sections.push(section(`piece-${i}-${start}`, `Piece ${i}`, `${spans.length} file spans${part}`, () => [
                `Expected SHA-1: ${torrent.sha1(i)}`,
                ...spans.slice(start, start + 48).map(s => `${s.id} [${s.offset}, ${s.offset + s.length}) · ${size(s.length)}`),
              ].join('\n')));
            }
          }
        }
        return { title, sections, location: { baseSpecs: bases }, meta: detail,
          ...(reference ? { reference, checkLocal: () => checkTarget(layout, reference, pieces) } : {}),
          introduction: file.bytes === 0 ? 'Empty torrent entry. No check available.'
            : 'Choose Check local copy to compare a snapshot. A match confirms agreement with this reference, not its publisher.',
          contentLabel: 'Verification', outlinePlaceholder: 'Filter checks…',
          provenance: [['Source', layout.source], ['Manifest SHA-256', fingerprint], ['Inventory', summary]] };
      },
    };
    let anchor: LandedMintPacket | undefined;
    return { coords, labels, ref, pieces, detail, land() {
      // The anchor names the reference and ordinal, never the unseen payload.
      if (!anchor) {
        new DataView(anchorBytes.buffer).setUint16(32, index);
        anchor = mintAndLandPlace({ mode: 'bytes', rawBytes: anchorBytes.slice(), pStart: 1009n, labelOverride: title });
      }
      return { ...anchor, baseSpecs: bases, containerLabel: bases.map(b => b.label).join(' → '), c: slot.localCenter,
        localC: slot.localCenter, rayPaths: [], localRayPaths: [], structuredDocument: ref };
    } };
  });
  const mount: CollectionMount = async frame => {
    const portals = new Map(frame.portals.map(p => [p.key, p]));
    const projection = await projectCollection({ namespace: `manifest:${fingerprint}`, entries, portals,
      activeBases: frame.enrichedActiveBases, coords: e => e.coords, labels: e => e.labels, title: e => e.ref.title,
      leafPortals: false, loadLeaves: async rows => rows.map(e => e.land()) });
    return { ...frame, enrichedActiveBases: projection.bases, portals: [...portals.values()],
      containers: [...frame.containers, ...branches], mints: [...frame.mints, ...projection.mints],
      totalActiveMints: frame.totalActiveMints + projection.mints.length, totalWorkspaceMints: frame.totalWorkspaceMints + entries.length };
  };
  function search(query: string, { scope = [], documentId, limit = 35 }: {
    scope?: Path; documentId?: string; limit?: number;
  } = {}) {
    const needle = query.trim().toLowerCase();
    const piece = /^piece (\d+)$/.exec(needle);
    const hits = [];
    for (const { ref, coords, labels, pieces, detail } of entries) {
      if (hits.length >= limit) break;
      if (documentId && documentId !== ref.id) continue;
      if (!scope.every((s, i) => stepMatches(s, coords[i]!, labels[i]!))) continue;
      const ordinal = piece && Number(piece[1]);
      if (ordinal !== null && pieces.includes(ordinal)) hits.push({ ref, detail, target: `piece-${ordinal}-0` });
      else if (ref.title.toLowerCase().includes(needle)) hits.push({ ref, detail });
    }
    return hits;
  }
  function referenceAt(index: number) { return entries[index]?.ref; }
  return { name, fingerprint, summary, layout, metadataOnly: true, mount, search, referenceAt };
}
