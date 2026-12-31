import { compareInspectionHistories, deliberateInspection, type InspectedAccount } from '../chronoscope/inspection.ts';
import { compareObservers, DELIB_DECISION_TYPE, type ObserverPosition } from '../chronoscope/deliberation.ts';
import { canonicalJson } from '../storage/cid-codec.ts';
import type { Constellation, ConstellationNode } from './constellation.ts';
import { INQUIRY_TYPE, READER_REFERENCE, type ReaderReference, type InquiryNote, classifySupport } from './sky-inquiry-record.ts';
import { compareObservations } from './collection-observation.ts';

type Graph = Pick<Constellation, 'nodes' | 'edges' | 'unresolved'>;
const normalize = (text: string) => text.normalize('NFKC').toLowerCase();
function headings(node: ConstellationNode): string[] {
  return Array.isArray(node.meta?.headings) ? node.meta.headings.filter(h => typeof h === 'string') : [];
}
function preview(node: ConstellationNode) {
  return [node.label, ...headings(node), node.meta?.title, node.meta?.excerpt].filter(s => typeof s === 'string').join(' ');
}

// The same unambiguous aliases as ingestion. Do not equate canonical hints,
// identical titles or domains with revisions of one requested page.
export function revisionGroups(graph: Graph) {
  const aliases = new Map<string, Set<string>>();
  for (const node of graph.nodes.values()) {
    if (node.kind !== 'url' || !node.meta?.finalUrl) continue;
    for (const raw of [node.meta?.url, node.meta?.finalUrl]) {
      if (typeof raw !== 'string') continue;
      const key = raw.split('#')[0]!;
      const group = aliases.get(key) ?? new Set<string>();
      group.add(node.cid);
      aliases.set(key, group);
    }
  }
  const revisions = new Map<string, Set<string>>();
  for (const group of aliases.values()) if (group.size > 1) for (const cid of group) {
    const others = revisions.get(cid) ?? new Set<string>();
    for (const other of group) if (other !== cid) others.add(other);
    revisions.set(cid, others);
  }
  return revisions;
}

export type SkyFilter = '' | 'unresolved' | 'isolated' | 'shared' | 'revisions' | 'unanswered' | 'unmarked';
export function searchConstellation(graph: Graph, query: string, filter: SkyFilter = '',
  shared: ReadonlySet<string> = new Set(), consulted: ReadonlySet<string> = new Set()) {
  const words = normalize(query).trim().split(/\s+/).filter(Boolean);
  const connected = new Set<string>(), unresolved = new Set<string>(), answered = new Set<string>();
  for (const edge of graph.edges) if (edge.kind !== 'membership' && edge.kind !== 'subject') {
    connected.add(edge.from); connected.add(edge.to);
  }
  for (const edge of graph.unresolved) if (edge.kind !== 'membership') unresolved.add(edge.from);
  const revisions = revisionGroups(graph);
  for (const node of graph.nodes.values()) if (node.kind === INQUIRY_TYPE) {
    const note = node.record as InquiryNote;
    if (note.kind === 'reply' && note.inReplyToCid) answered.add(note.inReplyToCid);
  }
  const matches = new Set<string>();
  for (const [cid, node] of graph.nodes) {
    const note = node.kind === INQUIRY_TYPE ? node.record as InquiryNote : undefined;
    if (filter === 'unresolved' && !unresolved.has(cid)) continue;
    if (filter === 'isolated' && (connected.has(cid) || node.kind === 'aesa-url-constellation-v1')) continue;
    if (filter === 'shared' && !shared.has(cid)) continue;
    if (filter === 'revisions' && !revisions.has(cid) && !note?.subjectCids.some(id => revisions.has(id))) continue;
    if (filter === 'unanswered' && (!note || note.kind === 'reply' || answered.has(cid))) continue;
    if (filter === 'unmarked' && consulted.has(cid)) continue;
    const text = normalize([cid, node.kind, preview(node), node.meta?.url, node.meta?.finalUrl,
      note?.body, note?.authorLabel, ...(note?.subjectCids ?? [])].join(' '));
    if (words.every(word => text.includes(word))) matches.add(cid);
  }
  return matches;
}

// Reattach the derived self-CID to a canonical block. Theatre also projects
// the enriched form, whereas a portable CAR stores the unsigned body.
function linked<T>(graph: Graph, cid: string, key: string): T {
  const record = graph.nodes.get(cid)?.record;
  if (!record || typeof record !== 'object' || (key in record && Reflect.get(record, key) !== cid)) {
    throw new Error(`Missing or mismatched ${key}`);
  }
  return { ...record, [key]: cid } as T;
}
function account(graph: Graph, node: ConstellationNode): InspectedAccount {
  if (node.kind !== 'aesa-inspection-decisions-v1') return node.record as InspectedAccount;
  const link = node.record as InspectedAccount['history'];
  const trace = linked<InspectedAccount['trace']>(graph, link.traceCid, 'traceCid');
  const profile = linked<InspectedAccount['profile']>(graph, link.profileCid, 'profileCid');
  const first = graph.nodes.get(link.decisionCids[0]!)?.record as ObserverPosition['decision'] | undefined;
  if (typeof first?.createdAt !== 'string') throw new Error('Missing initial decision');
  const history = deliberateInspection(trace, profile, first.createdAt);
  if (history.linkCid !== node.cid) throw new Error('History link does not replay');
  for (const d of history.ledger.decisions) {
    if (canonicalJson(linked(graph, d.decisionCid, 'decisionCid')) !== canonicalJson(d)) throw new Error('Decision does not replay');
  }
  return { trace, profile, history };
}
function position(graph: Graph, node: ConstellationNode): ObserverPosition {
  const decision = linked<ObserverPosition['decision']>(graph, node.cid, 'decisionCid');
  return { decision, evidence: linked(graph, decision.evidenceCid, 'evidenceCid'), profile: linked(graph, decision.profileCid, 'profileCid') };
}
function isAccount(node: ConstellationNode) {
  const r = node.record as Partial<InspectedAccount> | null;
  return node.kind === 'aesa-inspection-decisions-v1' || Boolean(r?.trace && r.profile && r.history);
}
function common(a: string[], b: string[]) {
  const right = new Set(b);
  return [...new Set(a.filter(value => right.has(value)))].sort();
}
export function compareSkyRecords(graph: Graph, a: ConstellationNode, b: ConstellationNode) {
  if (a.kind === READER_REFERENCE && b.kind === READER_REFERENCE) {
    const left = a.record as ReaderReference, right = b.record as ReaderReference;
    return { kind: 'reader', sameDocument: left.documentCid === right.documentCid,
      sameText: left.section && right.section ? left.section.textCid === right.section.textCid : undefined } as const;
  }
  if (isAccount(a) && isAccount(b)) {
    return { kind: 'history', result: compareInspectionHistories(account(graph, a), account(graph, b)) } as const;
  }
  if (a.kind === DELIB_DECISION_TYPE && b.kind === DELIB_DECISION_TYPE) {
    return { kind: 'decision', result: compareObservers(position(graph, a), position(graph, b)) } as const;
  }
  if (a.kind === INQUIRY_TYPE && b.kind === INQUIRY_TYPE) {
    const left = a.record as InquiryNote, right = b.record as InquiryNote;
    if (left.observation && right.observation) {
      return { kind: 'checks', result: compareObservations(left.observation, right.observation), scheme: left.observation.reference.scheme } as const;
    }
    if (left.kind === 'reply' && right.kind === 'reply') {
      return { kind: 'support', result: classifySupport(graph, a.cid, b.cid) } as const;
    }
    if (left.passage && right.passage && left.subjectCids[0] === right.subjectCids[0]) {
      const x = left.passage, y = right.passage;
      const overlap = Math.max(0, Math.min(x.endUtf16, y.endUtf16) - Math.max(x.startUtf16, y.startUtf16));
      return { kind: 'passages', same: x.startUtf16 === y.startUtf16 && x.endUtf16 === y.endUtf16, overlap } as const;
    }
  }
  const terms = (n: ConstellationNode) => normalize(preview(n)).match(/[\p{L}\p{N}]{3,}/gu) ?? [];
  const left = a.citations ?? [], right = b.citations ?? [];
  return { kind: 'documents', aCitesB: left.includes(b.cid), bCitesA: right.includes(a.cid),
    sharedCitations: common(left, right), sharedHeadings: common(headings(a).map(normalize), headings(b).map(normalize)),
    sharedTerms: common(terms(a), terms(b)) } as const;
}
