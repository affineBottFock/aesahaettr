import { CODEC_DAG_JSON, cidV1BytesFromDigest, decodeCidV1Bytes, encodeCidV1String } from '../storage/cid-codec.ts';
import { mintAndLandPlace } from './scene.ts';
import type { perform } from './theatre-model.ts';

type Scene = ReturnType<typeof perform>;
export type Axis = 'Archive' | 'Survey' | 'Harm' | 'Duty' | 'Choice';
export interface Star {
  cid: string;
  label: string;
  axis: Axis;
  owners: string[];
  inputs: string[];
  // Membership is not an inference edge: possession alone never enters a view.
  members?: string[];
  record: unknown;
}

// A star represents a record, not a rail position. Equal verdicts can have
// different decision CIDs; equal records reached by both people get one star.
export function constellation({ a, b, comparison }: Scene) {
  const stars = new Map<string, Star>();
  const receipts = { feasible: 'Mill log', reserveSafeFull: 'Full draw', reserveSafeReduced: 'Reduced draw',
    coupled: 'Water survey', futureInflowRange: 'Inflow' };
  for (const { trace, profile, history } of [a, b]) {
    function add(cid: string, label: string, axis: Axis, record: unknown, ...inputs: string[]) {
      const star: Star = stars.get(cid) ?? { cid, label, axis, record, owners: [], inputs: [] };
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
  stars.set(d.disagreementCid, { cid: d.disagreementCid, axis: 'Choice', label: 'Proposals', record: d,
    owners: [], inputs: [d.decisionACid, d.decisionBCid] });
  stars.set(comparison.comparisonCid, { cid: comparison.comparisonCid, axis: 'Choice', label: 'Comparison',
    record: comparison, owners: [], inputs: [comparison.linkACid, comparison.linkBCid, d.disagreementCid] });
  return stars;
}

// Fixed DAG-JSON/SHA-256 namespace: the digest is a lossless pointer. Avoid a
// common textual CID prefix which would land every star on the same pixel.
export function landRecord(cid: string) {
  const rawBytes = decodeCidV1Bytes(cid).slice(-32);
  if (encodeCidV1String(cidV1BytesFromDigest(rawBytes, CODEC_DAG_JSON)) !== cid) throw new Error('Expected DAG-JSON record');
  const { c, p, wireHex, consistent } = mintAndLandPlace({ mode: 'bytes', rawBytes, pStart: 1009n });
  if (!consistent || !Number.isFinite(c.re + c.im)) throw new Error('Invalid Theatre landing');
  return { c, p, wireHex };
}
