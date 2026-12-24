import { describe, expect, it } from 'vitest';
import { focusConstellation, type ConstellationEdgeKind, type ConstellationNode } from '../../view/constellation.ts';
import { extractDeliberationConstellation } from '../../view/theatre-graph.ts';
import { perform, preset } from '../../view/theatre-model.ts';

// Synthetic identities allow cyclic citations without pretending they are hash links.
function fixture(...links: [string, string, ConstellationEdgeKind?][]) {
  const nodes = new Map<string, ConstellationNode>();
  const edges = links.map(([from, to, kind = 'causal']) => {
    for (const cid of [from, to]) nodes.set(cid, { cid, label: cid, kind: 'fixture', inputs: [], record: null });
    return { from, to, kind };
  });
  return { nodes, edges };
}

const fork = fixture(['a', 'left'], ['b', 'right'], ['left', 'common', 'citation'], ['right', 'common'],
  ['common', 'base'], ['left', 'onlyA'], ['report', 'a', 'comparison'], ['report', 'b', 'comparison'],
  ['later', 'report'], ['archive', 'a', 'membership'], ['a', 'unread', 'membership'], ['a', 'base', 'membership']);

describe('Sky focus and structural comparison', () => {
  it('walks upstream and downstream separately, never through possession or across a later comparison', () => {
    const focus = focusConstellation(fork, 'a');
    expect(focus.upstream).toEqual(new Set(['left', 'common', 'base', 'onlyA']));
    expect(focus.downstream).toEqual(new Set(['report', 'later']));
    expect(focus.lit).toEqual(new Set(['a', ...focus.upstream, ...focus.downstream]));
    expect(focus.shared.size).toBe(0);
    expect(focus.boundary.size).toBe(0);
    expect(focus.color(fork.nodes.get('later')!)).toBe('#8adacf');
    expect(focusConstellation(fork, 'archive').lit).toEqual(new Set(['archive']));
  });

  it('marks only exclusive sources entering shared provenance, not common dependents or membership shortcuts', () => {
    const before = structuredClone(fork);
    const focus = focusConstellation(fork, 'a', 'b');
    expect(focus.shared).toEqual(new Set(['common', 'base']));
    expect(focus.boundary).toEqual(new Set(['left', 'right']));
    expect(focus.downstream).toEqual(new Set(['report', 'later']));
    expect(focus.lit).toEqual(new Set(['a', 'b', 'left', 'right', 'common', 'base', 'onlyA']));
    const ink = (cid: string) => focus.color(fork.nodes.get(cid)!);
    expect([ink('a'), ink('left'), ink('onlyA')]).toEqual(Array(3).fill('#8adacf'));
    expect([ink('b'), ink('right')]).toEqual(['#ffbb83', '#ffbb83']);
    expect(ink('common')).toBe('#ecece7');
    expect(ink('report')).toBe('#dadbd9');
    const swapped = focusConstellation(fork, 'b', 'a');
    expect(swapped.boundary).toEqual(focus.boundary);
    expect(swapped.shared).toEqual(focus.shared);
    expect(swapped.color(fork.nodes.get('left')!)).toBe('#ffbb83');
    expect(fork).toEqual(before);
  });

  it('keeps unpinned edges quiet and emphasizes direct links without treating subjects as evidence', () => {
    const graph = fixture(['a','parent'], ['parent','ancestor','citation'], ['later','a'], ['later2','later'],
      ['a','unread','subject'], ['archive','a','membership'], ['parent','ancestor','subject'],
      ['archive','b','membership'], ['b','other'], ['other','ancestor']);
    const quiet = focusConstellation(graph, '');
    expect(graph.edges.map(quiet.edgeOpacity)).toEqual(graph.edges.map(() => .14));
    const single = focusConstellation(graph, 'a');
    expect(graph.edges.map(single.edgeOpacity)).toEqual([.75,.28,.75,.28,.75,.75,.10,.10,.10,.10]);
    expect(single.lit.has('unread')).toBe(false);
    expect(single.lit.has('archive')).toBe(false);
    const pair = focusConstellation(graph, 'a', 'b');
    expect(graph.edges.map(pair.edgeOpacity)).toEqual([.75,.28,.75,.10,.75,.75,.10,.75,.75,.28]);
    expect(graph.edges.map(focusConstellation(graph, 'b', 'a').edgeOpacity)).toEqual(graph.edges.map(pair.edgeOpacity));
    expect(graph.edges.map(focusConstellation(graph, 'missing').edgeOpacity)).toEqual(graph.edges.map(quiet.edgeOpacity));
  });

  it('handles citation cycles, self-links, duplicate edges and pins inside the same cycle', () => {
    const graph = fixture(['a', 'x', 'citation'], ['b', 'y', 'citation'], ['x', 'y', 'citation'],
      ['y', 'x', 'citation'], ['x', 'x', 'citation'], ['x', 'y', 'citation'], ['y', 'leaf']);
    const split = focusConstellation(graph, 'a', 'b');
    expect(split.shared).toEqual(new Set(['x', 'y', 'leaf']));
    expect(split.boundary).toEqual(new Set(['a', 'b']));
    const loop = focusConstellation(graph, 'x', 'y');
    expect(loop.boundary.size).toBe(0);
    expect(loop.shared).toEqual(new Set(['leaf']));
    expect(loop.color(graph.nodes.get('x')!)).toBe('#8adacf');
    expect(loop.color(graph.nodes.get('y')!)).toBe('#ffbb83');
    expect(focusConstellation(graph, 'x').downstream).toEqual(new Set(['a', 'b', 'y']));
  });

  it('handles nested and disjoint pins, reset, and stale selection without inventing missing stars', () => {
    const graph = fixture(['a', 'b'], ['c', 'd']);
    graph.edges.push({ from: 'a', to: 'missing', kind: 'citation' });
    const nested = focusConstellation(graph, 'a', 'b');
    expect(nested.shared.size).toBe(0);
    expect(nested.boundary).toEqual(new Set(['a']));
    expect(focusConstellation(graph, 'a', 'c').boundary.size).toBe(0);
    for (const other of ['a', 'missing', '']) {
      expect(focusConstellation(graph, 'a', other).lit).toEqual(new Set(['a', 'b']));
    }
    for (const cid of ['', 'missing']) {
      const reset = focusConstellation(graph, cid, 'b');
      expect(reset.lit).toEqual(new Set(graph.nodes.keys()));
      expect(reset.color(graph.nodes.get('a')!)).toBe('#ecece7');
      expect(reset.upstream.size + reset.downstream.size + reset.shared.size + reset.boundary.size).toBe(0);
    }
  });

  it('traces all of Bywater from its comparison without making an unopened survey a shared premise', () => {
    for (const cue of ['reveal', 'knowledge', 'care'] as const) {
      const scene = perform(preset(cue));
      const graph = extractDeliberationConstellation(scene);
      const { comparisonCid, disagreement } = scene.comparison;
      const survey = scene.a.trace.index.coupled!;
      const pair = focusConstellation(graph, disagreement.decisionACid, disagreement.decisionBCid);
      expect(pair.shared.has(survey)).toBe(cue !== 'reveal');
      expect(pair.lit.has(comparisonCid)).toBe(false);
      expect(pair.shared.has(disagreement.disagreementCid)).toBe(false);
      expect(focusConstellation(graph, scene.b.history.linkCid).upstream.has(survey)).toBe(cue !== 'reveal');
      expect(focusConstellation(graph, comparisonCid).lit).toEqual(new Set(graph.nodes.keys()));
    }
  });
});
