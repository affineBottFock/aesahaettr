import { computeDagJsonCid } from '../chronoscope/deliberation.ts';
import { CODEC_DAG_JSON, CODEC_RAW, cidV1BytesFromDigest, decodeCidV1Bytes, encodeCidV1String, sha256Sync } from '../storage/cid-codec.ts';
import type { MediaManifest } from '../storage/media-pointer.ts';
import { INQUIRY_TYPE, inquiryNode, READER_REFERENCE, discussionCid, type ReaderReference } from './sky-inquiry-record.ts';
import { REFERENCE_TYPE, referenceCid, referenceLabel, type CheckReference } from './collection-observation.ts';

export interface ConstellationNode {
  cid: string;
  label: string;
  kind: string;
  group?: string;
  owners?: string[];
  inputs: string[];
  members?: string[];
  citations?: string[];
  comparisons?: string[];
  subjects?: string[];
  meta?: Record<string, unknown>;
  record: unknown;
}
export type ConstellationEdgeKind = 'causal' | 'membership' | 'citation' | 'comparison' | 'subject';
export interface ConstellationEdge { from: string; to: string; kind: ConstellationEdgeKind }
export interface Constellation<N extends ConstellationNode = ConstellationNode> {
  id: string;
  title: string;
  nodes: Map<string, N>;
  edges: ConstellationEdge[];
  unresolved: ConstellationEdge[];
  focusCid?: string;
  secondaryCid?: string;
}

// Only DAG-JSON/SHA-256 nodes have a digest-star interpretation. A raw chunk
// can be a target, but must not be silently reinterpreted as a JSON record.
export function recordDigest(cid: string) {
  const digest = decodeCidV1Bytes(cid).slice(-32);
  if (encodeCidV1String(cidV1BytesFromDigest(digest, CODEC_DAG_JSON)) !== cid) throw new Error('Expected DAG-JSON record');
  return digest;
}

// A receipt can travel alongside the records it depicts, as either its
// DAG block or the exported {cid, manifest} envelope. It is not a premise.
export const COMPOSITION_TYPE = 'aesa-sky-composition-v1' as const;
function isComposition(record: unknown) {
  const r = object(record);
  return r.type === COMPOSITION_TYPE || object(r.manifest).type === COMPOSITION_TYPE;
}

// Direction is always subject -> dependency/member/reference. A comparison
// may itself consume both records; classify that edge once, not as two lines.
export function buildConstellation<N extends ConstellationNode>(title: string, nodes: Map<string, N>): Constellation<N> {
  const edges: ConstellationEdge[] = [], unresolved: ConstellationEdge[] = [];
  const cids = [...nodes.keys()].sort();
  for (const from of cids) {
    const node = nodes.get(from)!;
    if (node.cid !== from) throw new Error('Mismatched constellation key');
    if (node.kind === COMPOSITION_TYPE || isComposition(node.record)) {
      throw new Error('Inspect compositions separately from the record graph');
    }
    recordDigest(from);
    const compared = new Set(node.comparisons);
    function link(kind: ConstellationEdgeKind, targets: Iterable<string> = []) {
      for (const to of [...new Set(targets)].sort()) {
        if (kind === 'causal' && compared.has(to)) continue;
        (nodes.has(to) ? edges : unresolved).push({ from, to, kind });
      }
    }
    link('causal', node.inputs);
    link('membership', node.members);
    link('citation', node.citations);
    link('comparison', compared);
    link('subject', node.subjects);
  }
  // Identity covers topology, not transient focus, labels or camera state.
  const id = computeDagJsonCid({ type: 'aesa-constellation-v1', cids, edges, unresolved });
  return { id, title, nodes, edges, unresolved };
}

// No membership, citation or comparison traversal by default. Callers must
// choose their semantics explicitly; citation cycles are ordinary, not errors.
export function traceConstellation(graph: Constellation, seeds: Iterable<string>,
  kinds: readonly ConstellationEdgeKind[] = ['causal'], reverse = false): Set<string> {
  const links = new Map<string, string[]>();
  for (const e of graph.edges) {
    if (!kinds.includes(e.kind)) continue;
    const [key, target] = reverse ? [e.to, e.from] : [e.from, e.to];
    const next = links.get(key) ?? [];
    next.push(target);
    links.set(key, next);
  }
  const seen = new Set<string>();
  const pending = [...seeds];
  while (pending.length) {
    const cid = pending.pop()!;
    if (!graph.nodes.has(cid) || seen.has(cid)) continue;
    seen.add(cid);
    for (const next of links.get(cid) ?? []) pending.push(next);
  }
  return seen;
}

type Block = { readonly cid: string; readonly bytes: Uint8Array };
type BlockStore = { getRawBlock(cid: string): Uint8Array | null };
function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function list(value: unknown) { return Array.isArray(value) ? value : []; }
function refs(...values: unknown[]): string[] {
  const out = new Set<string>();
  for (const value of values.flat()) {
    const cid = typeof value === 'string' ? value : object(value)['/'];
    if (typeof cid !== 'string' || !/^b[a-z2-7]{58,60}$/.test(cid)) continue;
    const digest = decodeCidV1Bytes(cid).slice(-32);
    const codecs = [CODEC_DAG_JSON, CODEC_RAW] as const;
    if (codecs.some(codec => encodeCidV1String(cidV1BytesFromDigest(digest, codec)) === cid)) out.add(cid);
  }
  return [...out].sort();
}

// Read only known relationship fields. In particular, a nested copy of an
// archive index inside an inspection trace never counts as evidence.sources.
function dagNode(cid: string, record: unknown): ConstellationNode {
  const r = object(record);
  const kind = typeof r.type === 'string' ? r.type : 'dag-json';
  if (kind === INQUIRY_TYPE) return inquiryNode(cid, record);
  if (kind === READER_REFERENCE) {
    const ref = record as ReaderReference;
    if (discussionCid(ref) !== cid) throw Error('Noncanonical reader reference.');
    const scope = ref.section ? `Section ${ref.section.index + 1}` : 'Document';
    return { cid, kind, label: `${scope} · ${ref.documentCid.slice(-12)}`, record, inputs: [] };
  }
  if (kind === REFERENCE_TYPE) {
    const ref = record as CheckReference;
    if (referenceCid(ref) !== cid) throw Error('Noncanonical manifest reference.');
    return { cid, kind, label: referenceLabel(ref), record, inputs: [] };
  }
  const label = [r.title, r.label, r.filename, r.subjectKey].find(v => typeof v === 'string');
  const inputs = refs(r.inputs, r.sources, r.prevCIDs, r.evidenceCid, r.factsCid, r.profileCid,
    r.traceCid, r.archiveCid, r.decisionCids, r.supersedesCid, r.supersedesDecisionCid, r.supersedesConclusionCid,
    r.observationCid, r.contentCid, object(r.facts).factsCid, list(r.premises).map(p => object(p).contentCid),
    list(r.steps).map(s => object(object(s).evidence).evidenceCid));
  const members = refs(r.members, r.mintCIDs, r.chunks,
    kind === 'aesa-inspection-archive-v1' ? Object.values(object(r.index)) : [],
    kind === 'aesa-chronoscope-repo-snapshot-v1' ? list(r.nodes).map(n => object(n).contentCid) : [],
    kind === 'aesa-chronoscope-observer-ledger-v1' ? list(r.observations).map(o => object(o).observationCid) : [],
    kind === 'aesa-chronoscope-observer-ledger-v1' ? list(r.conclusions).map(c => object(c).conclusionCid) : []);
  const comparisons = refs(r.comparisons, r.contradictsCid, r.linkACid, r.linkBCid, r.decisionACid, r.decisionBCid,
    r.traceACid, r.traceBCid, r.archiveACid, r.archiveBCid, r.evidenceACid, r.evidenceBCid, object(r.disagreement).disagreementCid);
  return { cid, kind, label: typeof label === 'string' ? label : kind, record,
    inputs: inputs.filter(id => id !== cid), members, comparisons, citations: refs(r.citations) };
}

/** Supplied blocks form a closed batch. A store is walked only from explicit roots. */
export function extractDagConstellation(source: Iterable<Block> | BlockStore, roots: readonly string[] = []) {
  const nodes = new Map<string, ConstellationNode>();
  const seen = new Set<string>();
  const excluded = new Set<string>();
  const pending: string[] = [];
  function read({ cid, bytes }: Block) {
    const digest = sha256Sync(bytes);
    if (encodeCidV1String(cidV1BytesFromDigest(digest, CODEC_RAW)) === cid) return;
    if (encodeCidV1String(cidV1BytesFromDigest(digest, CODEC_DAG_JSON)) !== cid) throw new Error(`Block CID mismatch: ${cid}`);
    const record = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    // Check bytes first, then separate layouts before interpreting any fields.
    // A source naming a layout still has an unresolved link, never a read.
    if (isComposition(record)) {
      excluded.add(cid);
      return;
    }
    const node = dagNode(cid, record);
    nodes.set(cid, node);
    return node;
  }
  if ('getRawBlock' in source) {
    if (!roots.length) throw new Error('Explicit DAG roots required');
    for (const cid of roots) { recordDigest(cid); pending.push(cid); }
    while (pending.length) {
      const cid = pending.pop()!;
      if (seen.has(cid)) continue;
      seen.add(cid);
      const bytes = source.getRawBlock(cid);
      if (!bytes) {
        if (roots.includes(cid)) throw new Error(`Missing root: ${cid}`);
        continue;
      }
      const node = read({ cid, bytes });
      if (!node) continue;
      for (const links of [node.inputs, node.members, node.citations, node.comparisons]) {
        for (const target of links ?? []) if (target.startsWith('baguqeer')) pending.push(target);
      }
    }
  } else {
    for (const block of source) read(block);
  }
  // Diagnostics live outside the graph commitment. Importing a different
  // layout alongside the same records must not invalidate its graph binding.
  return { ...buildConstellation('DAG records', nodes), excludedCompositionCids: [...excluded].sort() };
}

export interface UrlSnapshot {
  readonly manifestCid: string;
  readonly manifest: MediaManifest;
  /** Extracted hrefs or explicit CIDs, not a claim that the destination was opened. */
  readonly links: readonly string[];
}
function pageUrl(input: string, base?: string) {
  try {
    const url = new URL(input, base);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return;
    url.hash = '';
    return url.href;
  } catch { return; }
}

/** No fetching. Only an unambiguous supplied snapshot can resolve a URL. */
export function extractUrlConstellation(snapshots: readonly UrlSnapshot[]) {
  const nodes = new Map<string, ConstellationNode>();
  const byUrl = new Map<string, Set<string>>();
  const outbound = new Map<string, Set<string>>();
  for (const { manifestCid: cid, manifest, links } of snapshots) {
    const meta = manifest.urlMeta;
    if (!meta || manifest.kind !== 'url' || computeDagJsonCid(manifest) !== cid) throw new Error('Invalid URL manifest');
    for (const value of [meta.url, meta.finalUrl]) {
      const url = pageUrl(value);
      if (!url) throw new Error('Invalid snapshot URL');
      const ids = byUrl.get(url) ?? new Set<string>();
      ids.add(cid);
      byUrl.set(url, ids);
    }
    nodes.set(cid, { cid, label: meta.title || meta.finalUrl, kind: 'url', inputs: [], record: manifest });
    const targets = outbound.get(cid) ?? new Set<string>();
    for (const link of links) {
      const target = refs(link)[0] ?? pageUrl(link, meta.finalUrl);
      if (target) targets.add(target);
    }
    outbound.set(cid, targets);
  }
  for (const [cid, links] of outbound) {
    const targets = new Set<string>();
    for (const link of links) {
      const matches = byUrl.get(link);
      const target = matches?.size === 1 ? [...matches][0]! : link;
      if (target !== cid) targets.add(target);
    }
    nodes.get(cid)!.citations = [...targets].sort();
  }
  return buildConstellation('URL snapshots', nodes);
}

/**
 * Follow resolved causal, citation and comparison links, never membership or subjects.
 * A single pin lights both directions independently (no turn at a common
 * dependent). Two pins light only their provenance, not later comparisons.
 * Upstream/downstream counts and shared ancestors exclude the pins themselves.
 *
 * Boundary = exclusive sources of edges into the intersection of the two
 * inclusive upstream closures. Including the roots in this cut handles A
 * depending on B; cycles entirely inside the intersection are not splits.
 * This is a structural frontier, not a claim about when two people disagreed.
 */
export function focusConstellation(graph: Pick<Constellation, 'nodes' | 'edges'>, focusCid: string, secondaryCid?: string) {
  const { nodes, edges } = graph;
  const first = nodes.has(focusCid) ? focusCid : '';
  const second = first && secondaryCid && secondaryCid !== first && nodes.has(secondaryCid) ? secondaryCid : '';
  const inputs = new Map<string, string[]>(), uses = new Map<string, string[]>();
  function link(index: Map<string, string[]>, from: string, to: string) {
    const next = index.get(from) ?? [];
    next.push(to);
    index.set(from, next);
  }
  if (first) for (const { from, to, kind } of edges) {
    if (kind === 'membership' || kind === 'subject' || !nodes.has(from) || !nodes.has(to)) continue;
    link(inputs, from, to);
    link(uses, to, from);
  }
  function closure(index: Map<string, string[]>, ...seeds: string[]) {
    const seen = new Set(seeds.filter(Boolean));
    // Set iteration visits newly inserted entries once, including in cycles.
    for (const cid of seen) for (const target of index.get(cid) ?? []) seen.add(target);
    return seen;
  }
  const a = closure(inputs, first), b = closure(inputs, second);
  const upstream = new Set([...a, ...b]);
  const downstream = closure(uses, first, second);
  const shared = new Set<string>(), boundary = new Set<string>();
  if (second) {
    for (const cid of a) if (b.has(cid)) shared.add(cid);
    for (const cid of upstream) {
      if (!shared.has(cid) && inputs.get(cid)?.some(target => shared.has(target))) boundary.add(cid);
    }
  }
  const lit = !first ? new Set(nodes.keys()) : second ? new Set(upstream) : new Set([...upstream, ...downstream]);
  for (const set of [upstream, downstream, shared]) {
    set.delete(first);
    set.delete(second);
  }
  function color({ cid }: ConstellationNode): string {
    if (cid === first) return '#8adacf';
    if (cid === second) return '#ffbb83';
    if (!first || shared.has(cid)) return '#ecece7';
    if (!lit.has(cid)) return '#dadbd9';
    return b.has(cid) ? '#ffbb83' : '#8adacf';
  }
  // Edge emphasis follows the pinned trace, not search hits. A direct subject
  // or membership link is visible without becoming a step in that trace.
  function edgeOpacity({ from, to, kind }: ConstellationEdge) {
    if (!first) return .14;
    if (from === first || to === first || from === second || to === second) return .75;
    if (kind !== 'membership' && kind !== 'subject' && lit.has(from) && lit.has(to)) return .28;
    return .10;
  }
  return { lit, upstream, downstream, shared, boundary, color, edgeOpacity };
}
