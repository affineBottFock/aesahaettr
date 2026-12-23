import { describe, expect, it } from 'vitest';
import { bookmark, fromHash, perform, preset } from '../../view/theatre-model.ts';
import { compareInspectionHistories } from '../../chronoscope/inspection.ts';
import { constellation, landRecord } from '../../view/theatre-graph.ts';
import { bytesFromWord } from '../../core/codec/index.ts';
import { deserializeMint, verifyMintGroove } from '../../core/record/index.ts';
import { decodeCidV1Bytes } from '../../storage/cid-codec.ts';

describe('Deliberation Theatre — Bywater', () => {
  it('reveals a difference without changing either decision or opening Dale’s unread survey', () => {
    const opening = perform(preset('curtain'));
    expect(perform(preset('reveal'))).toEqual(opening);
    expect(opening.comparison).toMatchObject({
      firstDivergenceStage: 'inspection', firstDifferingStep: 0, concealedDifference: true,
      sameArchive: true, openedOnlyByA: ['coupled'], sameObligations: true,
      disagreement: { recommendationA: 'reduced_run', recommendationB: 'reduced_run' },
    });
    expect(opening.b.trace.receipts.some(r => r.key === 'coupled')).toBe(false);
    expect(opening.b.trace.steps.at(-1)?.facts.fullHarmsReserve).toBe('unknown');
  });

  it('changes the reading first, then changes only the duty', () => {
    const read = perform(preset('knowledge'));
    const care = perform(preset('care'));
    expect(read.comparison.firstDivergenceStage).toBe('none');
    expect(read.comparison.disagreement.primaryKinds).toEqual(['agreement_shared_justification']);
    expect(read.comparison.disagreement.recommendationB).toBe('reduced_run');
    expect(read.b.trace.steps.at(-1)?.facts.fullHarmsReserve).toBe('established');
    expect(care.b.trace).toEqual(read.b.trace);
    expect(care.a).toEqual(read.a);
    expect(care.comparison).toMatchObject({
      divergingStages: ['care'], firstDifferingStep: null,
      disagreement: { recommendationB: 'full_run', mutuallyAdmissibleCompromises: ['reduced_run', 'stop_run'] },
    });
    expect(perform(preset('reconcile'))).toEqual(care);
  });

  it('keeps unopened receipts out of Dale’s evidence and separates care from the inspection', () => {
    const first = perform(preset('reveal'));
    const read = perform(preset('knowledge'));
    const care = perform(preset('care'));
    const survey = first.a.trace.index.coupled!;
    const unread = constellation(first);
    expect(unread.get(survey)?.owners).toEqual(['Bree']);
    expect(unread.get(first.b.trace.archiveCid)?.members).toContain(survey);
    expect(unread.get(first.b.trace.archiveCid)?.inputs).toEqual([]);
    expect(unread.get(first.b.trace.steps[0]!.evidence.evidenceCid)?.inputs).not.toContain(survey);
    expect(first.b.trace.index.coupled).toBe(survey);
    const both = constellation(read), changed = constellation(care);
    expect(both.get(survey)?.owners).toEqual(['Bree', 'Dale']);
    expect(both.get(read.a.trace.traceCid)?.owners).toEqual(['Bree', 'Dale']);
    for (const s of both.values()) if (s.axis !== 'Duty' && s.axis !== 'Choice') expect(changed.get(s.cid)).toEqual(s);
    expect(changed.get(care.b.profile.profileCid)?.inputs).toEqual([]);
    expect(changed.get(care.comparison.disagreement.decisionBCid)?.inputs).toContain(care.b.profile.profileCid);
  });

  it('replays all 16 bookmarked interventions from serialized receipts', () => {
    const ids = new Set<string>();
    const verified = new Set<string>();
    for (let mask = 0; mask < 16; mask++) {
      const choices = { shared: !!(mask & 8), read: !!(mask & 4), protect: !!(mask & 2), reduced: !!(mask & 1) };
      const state = fromHash(bookmark(choices));
      expect(state).toEqual({ cue: 'reconcile', choices });
      const { a, b, comparison } = JSON.parse(JSON.stringify(perform(state.choices)));
      expect(compareInspectionHistories(a, b)).toEqual(comparison);
      const graph = constellation({ a, b, comparison });
      const reached = new Set<string>();
      function visit(cid: string) {
        if (reached.has(cid)) return;
        const star = graph.get(cid)!;
        if (!verified.has(cid)) {
          const mint = deserializeMint(Buffer.from(landRecord(cid).wireHex, 'hex'));
          expect(verifyMintGroove(mint).consistent).toBe(true);
          expect(bytesFromWord(mint.place.modelWord)).toEqual(decodeCidV1Bytes(cid).slice(-32));
          verified.add(cid);
        }
        reached.add(cid);
        star.inputs.forEach(visit);
      }
      visit(comparison.comparisonCid);
      expect(reached.size).toBe(graph.size);
      expect(comparison.disagreement.unconsideredCompromises).toEqual(choices.reduced ? [] : ['reduced_run']);
      ids.add(comparison.comparisonCid);
    }
    expect(ids.size).toBe(16);
    expect(fromHash('#care-0000')).toEqual(fromHash(''));
    expect(fromHash('#reconcile-1119')).toEqual(fromHash(''));
  });
});
