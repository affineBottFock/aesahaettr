/** 12F.0 — verify one CAR at a time. No query, network, store or long-lived slice cache. */
import { createHash } from 'node:crypto';
import { decodeCarV1, type CarV1Block } from '../storage/car.ts';
import { CODEC_DAG_JSON } from '../storage/cid-codec.ts';
import {
  CIVIC_BLOCK_TYPES as types, type CivicAtlasHttpManifest, type CivicAtlasIndexBlock,
  type CivicActBundleBlock, type CivicActIndexEntry, type CivicGraphBlock, type CivicSearchL0Block,
  type CivicSearchL1Block, type CivicSectionBlock, type CivicSliceDescriptor,
} from './atlas-types.ts';

export function sha256(bytes: Uint8Array | string) {
  return createHash('sha256').update(bytes).digest('hex');
}

export class InventoryIssue extends Error {
  readonly status: 'failed' | 'blocked' | 'unsupported' | 'truncated';
  constructor(reason: string, status: InventoryIssue['status'] = 'failed') {
    super(reason);
    this.status = status;
  }
}

export function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new InventoryIssue(reason);
}

export function schema(ok: unknown): asserts ok {
  if (!ok) throw new InventoryIssue('unsupported_schema', 'unsupported');
}

const decoder = new TextDecoder('utf-8', { fatal: true });
type Blocks = Map<string, CarV1Block>;
function car(bytes: Uint8Array, root: string): Blocks {
  const decoded = decodeCarV1(bytes, { verifyHashes: true });
  check(decoded.roots.length === 1 && decoded.roots[0] === root, 'root_mismatch');
  const blocks = new Map(decoded.blocks.map(b => [b.cid, b]));
  check(blocks.has(root), 'missing_root_block');
  check(blocks.size === decoded.blocks.length, 'duplicate_car_block');
  return blocks;
}
function block<T>(blocks: Blocks, cid: string, type?: string): T {
  const b = blocks.get(cid);
  check(b?.codec === CODEC_DAG_JSON, 'missing_or_wrong_block');
  const value = JSON.parse(decoder.decode(b.bytes));
  if (type) schema(value?.type === type && value.version === 1);
  return value;
}
function snapshot(blocks: Blocks, root: string, workspace: string, note: string) {
  const snap = block<{workspace:string; note:string; mintCIDs:string[]}>(blocks, root);
  check(snap.workspace === workspace && snap.note === note, 'snapshot_binding');
  check(snap.mintCIDs.every(cid => blocks.has(cid)), 'missing_snapshot_mint');
}

export function inventoryIndex(bytes: Uint8Array, m: CivicAtlasHttpManifest) {
  const blocks = car(bytes, m.rootSnapshotCid);
  snapshot(blocks, m.rootSnapshotCid, m.corpusId,
    `civic-atlas:${m.corpusId}|index:${m.indexBlockCid}|graph:${m.graphBlockCid}|searchL0:${m.searchL0Cid}`);
  const index = block<CivicAtlasIndexBlock>(blocks, m.indexBlockCid, types.ATLAS_INDEX);
  check(index.corpusId === m.corpusId && index.jurisdiction === 'uk' &&
    index.graphBlockCid === m.graphBlockCid && index.searchL0Cid === m.searchL0Cid, 'index_binding');
  const l0 = block<CivicSearchL0Block>(blocks, m.searchL0Cid, types.SEARCH_L0);
  check(l0.docCount === index.acts.length && l0.docIds.length === index.acts.length &&
    index.acts.every((a, n) => l0.docIds[n] === a.idPath), 'l0_membership');
  const bySlice = new Map<string, CivicActIndexEntry[]>();
  for (const s of index.slices) {
    check(typeof s.sliceId === 'string' && s.sliceId.length && typeof s.rootSnapshotCid === 'string', 'invalid_descriptor');
    bySlice.set(s.sliceId, []);
  }
  const ids = new Set<string>();
  let pdfOnlyActs = 0;
  for (const a of index.acts) {
    check(!ids.has(a.idPath), 'duplicate_instrument');
    ids.add(a.idPath);
    if (a.bundleCid === null) {
      check(a.sliceId === null && a.sectionCount === 0 && a.rawXmlSha256 === null, 'pdf_only_binding');
      pdfOnlyActs++;
    } else {
      const group = a.sliceId && bySlice.get(a.sliceId);
      check(group, 'unknown_instrument_slice');
      group.push(a);
    }
  }
  // Do not retain the CAR or search postings between corpora.
  const embedded = m.graphCarFilename === undefined ? block<CivicGraphBlock>(blocks, m.graphBlockCid, types.GRAPH) : null;
  return { index, bySlice, pdfOnlyActs, embedded };
}

export function inventoryGraph(input: CivicGraphBlock | Uint8Array, cid: string) {
  const g = input instanceof Uint8Array ? block<CivicGraphBlock>(car(input, cid), cid, types.GRAPH) : input;
  let edges = 0;
  const inbound = new Map<string, number>();
  for (const group of Object.values(g.outbound)) {
    check(Array.isArray(group), 'invalid_citation_group');
    for (const edge of group) {
      check(Array.isArray(edge) && edge.length === 4 && typeof edge[0] === 'string', 'invalid_citation_edge');
      inbound.set(edge[0], (inbound.get(edge[0]) ?? 0) + 1);
      edges++;
    }
  }
  check(Object.keys(g.inboundCounts).length === inbound.size, 'graph_inbound_targets');
  for (const [target, count] of inbound) check(g.inboundCounts[target] === count, 'graph_inbound_count');
  return edges;
}

export function inventorySlice(bytes: Uint8Array, corpusId: string, s: CivicSliceDescriptor, acts: CivicActIndexEntry[]) {
  const blocks = car(bytes, s.rootSnapshotCid);
  snapshot(blocks, s.rootSnapshotCid, corpusId,
    `civic-slice:${s.sliceId}|acts:${s.actCount}|sections:${s.sectionCount}|searchL1:${s.searchL1Cid}`);
  const l1 = block<CivicSearchL1Block>(blocks, s.searchL1Cid, types.SEARCH_L1);
  check(l1.sliceId === s.sliceId && l1.docCount === s.sectionCount && l1.docs.length === l1.docCount, 'l1_counts');
  check(acts.length === s.actCount, 'slice_act_count');
  let sections = 0, rawXmlBytes = 0;
  const kinds = { section:0, schedule:0, prelims:0 };
  const addresses = new Map<string, string[]>();
  // The emitter stores enacted alternatives too. Count references of the
  // indexed bundles only. Match L1 as a multiset, not a set of URI strings.
  const remaining = new Map<string, number>();
  for (const doc of l1.docs) {
    const key = JSON.stringify([doc.actIdPath, doc.canonicalUri, doc.sectionBlockCid]);
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }
  for (const a of acts) {
    const bundle = block<CivicActBundleBlock>(blocks, a.bundleCid!, types.ACT_BUNDLE);
    check(bundle.idPath === a.idPath && bundle.sections.length === a.sectionCount &&
      bundle.provenance.rawXmlSha256 === a.rawXmlSha256, 'instrument_binding');
    check(Number.isSafeInteger(bundle.provenance.rawXmlBytes) && bundle.provenance.rawXmlBytes >= 0, 'xml_size');
    rawXmlBytes += bundle.provenance.rawXmlBytes;
    for (const ref of bundle.sections) {
      const sec = block<CivicSectionBlock>(blocks, ref.sectionBlockCid, types.SECTION);
      check(sec.actIdPath === a.idPath && sec.canonicalUri === ref.canonicalUri && sec.localId === ref.localId &&
        sec.kind === ref.kind && blocks.get(ref.sectionBlockCid)!.bytes.length === ref.byteLength, 'section_binding');
      schema(Object.hasOwn(kinds, sec.kind));
      kinds[sec.kind]++;
      const prior = addresses.get(sec.canonicalUri);
      if (prior) prior.push(ref.sectionBlockCid); else addresses.set(sec.canonicalUri, [ref.sectionBlockCid]);
      const key = JSON.stringify([a.idPath, ref.canonicalUri, ref.sectionBlockCid]);
      const count = remaining.get(key);
      check(count, 'l1_membership');
      if (count === 1) remaining.delete(key); else remaining.set(key, count - 1);
      sections++;
    }
  }
  check(!remaining.size && sections === s.sectionCount, 'slice_section_count');
  const repeated = [...addresses].filter(([, cids]) => cids.length > 1)
    .map(([canonicalUri, cids]) => ({ canonicalUri, cids }));
  return { sections, kinds, repeated, rawXmlBytes, blocks: blocks.size, xmlActs: acts.length };
}
