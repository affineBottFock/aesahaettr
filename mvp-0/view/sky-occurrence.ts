// A Sky record occurrence is a v4 leaf carrying a DAG-JSON digest. The wire
// identifies the occurrence; its model word identifies the referent. No camera.
import { tunedLeafFromBytes } from '../core/address/index.ts';
import { bytesFromWord } from '../core/codec/index.ts';
import { createMint, deserializeMint, serializeMint, verifyMintGroove } from '../core/record/index.ts';
import { findEraNear } from '../core/time/index.ts';
import type { Alphabet } from '../core/tuning/index.ts';
import { CODEC_DAG_JSON, cidV1BytesFromDigest, encodeCidV1String, sha256Sync } from '../storage/cid-codec.ts';
import { extractDagConstellation, recordDigest, type ConstellationNode } from './constellation.ts';
import { INQUIRY_TYPE, resolveEvidence, resolvePassage, type InquiryNote } from './sky-inquiry-record.ts';

export function mintRecordWire(cid: string, bases: readonly Alphabet[] = [], start = 1009n) {
  const place = tunedLeafFromBytes(recordDigest(cid), bases);
  const era = findEraNear(place, start);
  if (!era) throw Error('No matching record tick');
  const mint = createMint({ place, p: era.cell.p });
  if (!verifyMintGroove(mint).consistent) throw Error('Inconsistent record mint');
  return serializeMint(mint);
}

const hex = (wire: Uint8Array) => Array.from(wire, b => b.toString(16).padStart(2, '0')).join('');

/** Only use on explicitly designated record pointers, not arbitrary 32-byte user text. */
export function readOccurrence(wire: Uint8Array, expectedOccurrence?: string) {
  const mint = deserializeMint(wire, { maxPreperiod: 257, maxPeriod: 1 });
  const canonical = serializeMint(mint);
  if (canonical.length !== wire.length || canonical.some((b, i) => wire[i] !== b) ||
      mint.place.kind === 'center' || !verifyMintGroove(mint).consistent) throw Error('Invalid record mint');
  const digest = bytesFromWord(mint.place.modelWord);
  if (digest.length !== 32) throw Error('Expected a record digest');
  const cid = encodeCidV1String(cidV1BytesFromDigest(digest, CODEC_DAG_JSON));
  const occurrence = encodeCidV1String(cidV1BytesFromDigest(sha256Sync(canonical)));
  if (expectedOccurrence !== undefined && occurrence !== expectedOccurrence) throw Error('Wrong mint occurrence');
  return { cid, occurrence, wireHex: hex(canonical), p: mint.p.toString() };
}

type Pointer = { wireHex: string; p: string };
export type SkyReading = {
  rootCid: string | null;
  rootOccurrence?: string;
  nodes: ConstellationNode[];
  landings: Record<string, Pointer>;
};

/** Existing batch jobs cite records, not the particular view a reader chose. */
export function requireMint(batch: Pick<SkyReading, 'landings'>, cid: string) {
  const pointer = batch.landings[cid];
  if (!pointer || !/^(?:[0-9a-f]{2})+$/.test(pointer.wireHex)) throw Error('Missing or invalid record mint');
  const wire = Uint8Array.from(pointer.wireHex.match(/../g)!, pair => parseInt(pair, 16));
  const found = readOccurrence(wire);
  if (found.cid !== cid || found.p !== pointer.p) throw Error('Mismatched record mint');
  return found;
}

/** Rebuild only from designated wires. A record in the store, even one named by
 * another record, does not grant it an occurrence. Keep missing pointers visible.
 * The root wire is pinned by the caller, never chosen by arrival order. */
export function readMintMap(root: string, wires: Iterable<Uint8Array>,
    lookup: (cid: string) => Uint8Array | undefined) {
  const byWire = new Map<string, ReturnType<typeof readOccurrence>>();
  for (const wire of wires) {
    const item = readOccurrence(wire);
    byWire.set(item.occurrence, item);
  }
  const anchor = byWire.get(root);
  if (!anchor) throw Error('Missing root occurrence');
  const occurrences = new Map([...byWire.keys()].sort().map(id => [id, byWire.get(id)!]));
  // One representative for record-level reads only. Preserve every wire above.
  const landings: Record<string, Pointer> = {};
  for (const item of occurrences.values()) landings[item.cid] ??= item;
  landings[anchor.cid] = anchor;
  const missing: string[] = [];
  const blocks = [];
  for (const cid of Object.keys(landings).sort()) {
    const bytes = lookup(cid);
    if (bytes === undefined) missing.push(cid);
    else blocks.push({ cid, bytes });
  }
  const graph = extractDagConstellation(blocks);
  if (graph.excludedCompositionCids.length) throw Error('A layout is not a record');
  for (const node of graph.nodes.values()) {
    if (node.kind !== INQUIRY_TYPE) continue;
    resolvePassage(graph, node.record as InquiryNote);
    resolveEvidence(graph, node.record as InquiryNote);
  }
  const reading: SkyReading = { rootCid: graph.nodes.has(anchor.cid) ? anchor.cid : null, rootOccurrence: root,
    nodes: [...graph.nodes.values()], landings };
  return { occurrences, graph, missing, reading };
}
