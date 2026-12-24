import { computeDagJsonCid } from '../chronoscope/deliberation.ts';
import { canonicalJson } from '../storage/cid-codec.ts';
import { buildConstellation, COMPOSITION_TYPE, recordDigest, type Constellation } from './constellation.ts';
import { INQUIRY_TYPE } from './sky-inquiry-record.ts';
import { mintAndLandPlace, resolvePreset } from './scene.ts';

// The first palette is deliberately finite. Commit to the actual alphabet,
// never a display name (or resolvePreset's fallback for unknown names).
export const neighbourhoods = ['root', 'p2', 'p3-rabbit', 'p3-airplane'] as const;
export type Neighbourhood = typeof neighbourhoods[number];
function basesFor(id: Neighbourhood) {
  if (!neighbourhoods.includes(id)) throw new Error('Unknown neighbourhood');
  return resolvePreset(id).baseSpecs.map(({ B0, B1 }) => ({ B0, B1 }));
}

export function landRecord(cid: string, id: Neighbourhood = 'root') {
  const rawBytes = recordDigest(cid);
  const { c, p, wireHex, consistent } = mintAndLandPlace({ mode: 'bytes', rawBytes, baseSpecs: basesFor(id), pStart: 1009n });
  if (!consistent || !Number.isFinite(c.re + c.im)) throw new Error('Invalid record landing');
  return { c, p, wireHex };
}

// One active occurrence per logical node in a composition. The original
// graph is untouched; two composers can refer to the same records freely.
export function compose(graph: Constellation, composer: string, assignments: ReadonlyMap<string, Neighbourhood>) {
  for (const cid of assignments.keys()) if (!graph.nodes.has(cid)) throw new Error('Unknown referent');
  const references = [...graph.nodes.keys()].sort().map(cid => ({ cid, bases: basesFor(assignments.get(cid) ?? 'root') }));
  const manifest = { type: COMPOSITION_TYPE, graphCid: graph.id, composer, references };
  return { cid: computeDagJsonCid(manifest), manifest };
}

/** Check graph binding, total coverage, canonical ordering and exact alphabets
 * before minting anything. The composer label is not a signature. */
export function replayComposition(graph: Constellation, { cid, manifest }: ReturnType<typeof compose>) {
  if (manifest.graphCid !== graph.id || typeof manifest.composer !== 'string' || manifest.references.length !== graph.nodes.size ||
      computeDagJsonCid(manifest) !== cid) throw new Error('Composition mismatch');
  const ids = new Map(neighbourhoods.map(id => [canonicalJson(basesFor(id)), id]));
  const assignments = new Map<string, Neighbourhood>();
  for (const ref of manifest.references) {
    const id = ids.get(canonicalJson(ref.bases));
    if (!id || assignments.has(ref.cid)) throw new Error('Invalid composition reference');
    assignments.set(ref.cid, id);
  }
  if (compose(graph, manifest.composer, assignments).cid !== cid) throw new Error('Noncanonical composition');
  return assignments;
}

/** A question about a layout necessarily postdates that layout. Reconstruct
 * exactly the earlier graph, omitting only additional CAR note roots. Never
 * loosen replayComposition's binding or silently discard an original source. */
export function replayInquiryLayout(graph: Constellation, extraNotes: readonly string[], saved: ReturnType<typeof compose>) {
  const visible = new Set(saved.manifest.references.map(ref => ref.cid));
  const nodes = new Map(graph.nodes);
  const later: string[] = [];
  for (const id of extraNotes) {
    if (visible.has(id)) continue;
    if (nodes.get(id)?.kind !== INQUIRY_TYPE) throw new Error('Expected an appended inquiry');
    nodes.delete(id);
    later.push(id);
  }
  const original = buildConstellation(graph.title, nodes);
  return { assignments: replayComposition(original, saved), later };
}

// A separate question with two explicit subjects. This result describes
// assignments, not provenance, inspected sources or agreement between people.
export function compareCompositions(graph: Constellation, before: ReturnType<typeof compose>, after: ReturnType<typeof compose>) {
  const a = replayComposition(graph, before);
  const b = replayComposition(graph, after);
  const changes = [];
  for (const [cid, from] of a) {
    const to = b.get(cid)!;
    if (from !== to) changes.push({ cid, from, to });
  }
  return { graphCid: graph.id, beforeCid: before.cid, afterCid: after.cid, changes };
}
