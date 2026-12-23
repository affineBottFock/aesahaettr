import { compareInspectionHistories } from '../chronoscope/inspection.ts';
import { canonicalJson } from '../storage/cid-codec.ts';
import { buildConstellation, type ConstellationNode } from './constellation.ts';
import type { perform } from './theatre-model.ts';
export { landRecord } from './composition.ts';

type Scene = ReturnType<typeof perform>;
export type Axis = 'Archive' | 'Survey' | 'Harm' | 'Duty' | 'Choice';
export interface Star extends ConstellationNode {
  axis: Axis;
  owners: string[];
}

// A star represents a record, not a rail position. Equal verdicts can have
// different decision CIDs; equal records reached by both people get one star.
export function extractDeliberationConstellation({ a, b, comparison }: Scene) {
  // Reconstruct the comparison from both accounts before projecting it. A
  // valid-looking CID alone does not bind an edited scene to its history.
  if (canonicalJson(compareInspectionHistories(a, b)) !== canonicalJson(comparison)) {
    throw new Error('Comparison does not match the inspected histories');
  }
  const stars = new Map<string, Star>();
  const receipts = { feasible: 'Mill log', reserveSafeFull: 'Full draw', reserveSafeReduced: 'Reduced draw',
    coupled: 'Water survey', futureInflowRange: 'Inflow' };
  for (const { trace, profile, history } of [a, b]) {
    function add(cid: string, label: string, axis: Axis, record: unknown, ...inputs: string[]) {
      const kind = (record as { type?: string }).type ?? (axis === 'Harm' ? 'facts' : 'receipt');
      const star: Star = stars.get(cid) ?? { cid, label, kind, axis, record, owners: [], inputs: [] };
      if (!star.owners.includes(profile.observerId)) star.owners.push(profile.observerId);
      for (const id of inputs) if (!star.inputs.includes(id)) star.inputs.push(id);
      stars.set(cid, star);
    }
    const { ledger, linkCid, ...link } = history;
    const { index, archiveCid } = trace;
    // Possession commits to the index, not an extra read. Only opened receipts
    // feed an evidence view. The archive is a separate input to the trace.
    add(archiveCid, 'Archive', 'Archive', { type: 'aesa-inspection-archive-v1', world: ledger.world, index });
    stars.get(archiveCid)!.members = Object.values(index);
    for (const r of trace.receipts) add(r.receiptCid, receipts[r.key], r.key === 'coupled' ? 'Survey' : 'Archive', r);
    add(profile.profileCid, `${profile.observerId} · duty`, 'Duty', profile);
    for (const [i, step] of trace.steps.entries()) {
      const { evidence, facts } = step;
      const d = ledger.decisions[i]!;
      add(evidence.evidenceCid, `View ${i + 1}`, 'Survey', evidence, ...evidence.sources);
      add(facts.factsCid, `Harm · ${facts.fullHarmsReserve}`, 'Harm', facts, evidence.evidenceCid);
      add(d.decisionCid, `${profile.observerId} · ${d.recommended.split('_')[0]}`, 'Choice', d,
        facts.factsCid, d.profileCid, ...(d.supersedesDecisionCid ? [d.supersedesDecisionCid] : []));
    }
    add(trace.traceCid, 'Inspection', 'Survey', trace, archiveCid, ...trace.steps.map(s => s.evidence.evidenceCid));
    add(linkCid, `${profile.observerId} · history`, 'Choice', link, trace.traceCid, ...link.decisionCids);
  }
  const d = comparison.disagreement;
  const decisions = [d.decisionACid, d.decisionBCid];
  const histories = [comparison.linkACid, comparison.linkBCid];
  stars.set(d.disagreementCid, { cid: d.disagreementCid, kind: d.type, axis: 'Choice', label: 'Proposals',
    record: d, owners: [], inputs: decisions, comparisons: decisions });
  stars.set(comparison.comparisonCid, { cid: comparison.comparisonCid, kind: comparison.type,
    axis: 'Choice', label: 'Comparison', record: comparison, owners: [],
    inputs: [...histories, d.disagreementCid], comparisons: histories });
  return buildConstellation('The mill at Bywater', stars);
}

export function constellation(scene: Scene) {
  return extractDeliberationConstellation(scene).nodes;
}
