import { describe, expect, it } from 'vitest';
import { bytesFromWord } from '../../core/codec/index.ts';
import { deserializeMint, verifyMintGroove } from '../../core/record/index.ts';
import { encodeDagJsonBlock } from '../../storage/cid.ts';
import { decodeCidV1Bytes } from '../../storage/cid-codec.ts';
import { WitnessDagStore } from '../../storage/dag.ts';
import { storeMediaPayload } from '../../storage/media.ts';
import { extractDagConstellation, extractUrlConstellation, traceConstellation } from '../../view/constellation.ts';
import { compareCompositions, compose, landRecord, neighbourhoods, replayComposition } from '../../view/composition.ts';
import { extractDeliberationConstellation } from '../../view/theatre-graph.ts';
import { perform, preset } from '../../view/theatre-model.ts';

describe('Sky-native constellations', () => {
  it('walks verified blocks or a rooted store without interpreting possession as inspection', () => {
    const store = new WitnessDagStore();
    const opened = encodeDagJsonBlock({ title: 'Read' }), unread = encodeDagJsonBlock({ title: 'Unopened' });
    const index = { opened: opened.cid, unread: unread.cid };
    const archive = encodeDagJsonBlock({ type: 'aesa-inspection-archive-v1', index });
    const evidence = encodeDagJsonBlock({ type: 'aesa-delib-evidence-v1', sources: [opened.cid, opened.cid] });
    const trace = encodeDagJsonBlock({ type: 'aesa-inspection-trace-v1', index, archiveCid: archive.cid,
      steps: [{ evidence: { evidenceCid: evidence.cid } }] });
    const blocks = [trace, archive, opened, evidence, unread];
    for (const b of blocks) store.putRawBlock(b.cid, b.bytes);
    const graph = extractDagConstellation([...blocks, trace]);
    expect(graph.nodes.size).toBe(5);
    expect(extractDagConstellation(store, [trace.cid])).toEqual(graph);
    expect(extractDagConstellation([...blocks].reverse()).id).toBe(graph.id);
    expect(traceConstellation(graph, [trace.cid])).toEqual(new Set([trace.cid, archive.cid, evidence.cid, opened.cid]));
    expect(traceConstellation(graph, [unread.cid], ['causal'], true)).toEqual(new Set([unread.cid]));
    expect(extractDagConstellation(blocks.slice(0, -1)).unresolved).toEqual([{ from: archive.cid, to: unread.cid, kind: 'membership' }]);
    expect(() => extractDagConstellation([{ cid: opened.cid, bytes: unread.bytes }])).toThrow(/mismatch/);
    expect(() => extractDagConstellation(store, [encodeDagJsonBlock('missing').cid])).toThrow(/Missing root/);
  });

  it('keeps Chronoscope corpus membership, observation and contradiction distinct', () => {
    const file = encodeDagJsonBlock({ title: 'Report' });
    const snapshot = encodeDagJsonBlock({ type: 'aesa-chronoscope-repo-snapshot-v1', nodes: [{ contentCid: file.cid }, { contentCid: null }] });
    const prior = encodeDagJsonBlock({ type: 'aesa-chronoscope-observation-v1', contentCid: file.cid });
    const now = encodeDagJsonBlock({ type: 'aesa-chronoscope-observation-v1', contentCid: file.cid, contradictsCid: prior.cid });
    const graph = extractDagConstellation([file, snapshot, prior, now]);
    expect(graph.edges).toContainEqual({ from: snapshot.cid, to: file.cid, kind: 'membership' });
    expect(graph.edges).toContainEqual({ from: now.cid, to: prior.cid, kind: 'comparison' });
    expect(traceConstellation(graph, [file.cid], ['causal'], true)).toEqual(new Set([file.cid, prior.cid, now.cid]));
  });

  it('resolves supplied links, not domain proximity, and leaves ambiguous revisions unresolved', () => {
    const store = new WitnessDagStore();
    function snapshot(path: string, links: string[], title = path) {
      const url = `https://example.org/${path}`;
      return { ...storeMediaPayload(store, { filename: path, mimeType: 'text/html', bytes: new TextEncoder().encode(title),
        urlMeta: { url, finalUrl: `https://example.org/docs/${path}`, title, excerpt: '', fetchedAt: '2026-12-23T00:00:00Z', httpStatus: 200 } }), links };
    }
    const a = snapshot('a', ['b#anchor', '/b', '#self', '/missing']), b = snapshot('b', ['/a']), c = snapshot('c', []);
    const graph = extractUrlConstellation([a, b, a, c]);
    expect(graph.id).toBe(extractUrlConstellation([c, b, a]).id);
    expect(graph.nodes.size).toBe(3);
    expect(graph.edges).toHaveLength(2);
    expect(graph.unresolved).toEqual([{ from: a.manifestCid, to: 'https://example.org/missing', kind: 'citation' }]);
    expect(traceConstellation(graph, [a.manifestCid], ['citation'])).toEqual(new Set([a.manifestCid, b.manifestCid]));
    expect(traceConstellation(graph, [a.manifestCid])).toEqual(new Set([a.manifestCid]));
    expect(extractUrlConstellation([a, b, snapshot('b', [], 'revision')]).edges.some(e => e.from === a.manifestCid)).toBe(false);
    expect(() => extractUrlConstellation([{ ...a, manifestCid: b.manifestCid }])).toThrow(/manifest/);
    expect(() => landRecord(a.manifest.chunks[0]!)).toThrow(/DAG-JSON/);
  });

  it('keeps all 20 logical stars and separates the four archive links from the 33 decision links', () => {
    const scene = perform(preset('care'));
    const graph = extractDeliberationConstellation(scene);
    expect(graph.nodes.size).toBe(20);
    expect(graph.edges.filter(e => e.kind === 'membership')).toHaveLength(4);
    expect(graph.edges.filter(e => e.kind !== 'membership')).toHaveLength(33);
    expect(graph.edges.filter(e => e.kind === 'comparison')).toHaveLength(4);
    expect(graph.unresolved).toEqual([]);
    expect(traceConstellation(graph, [scene.comparison.comparisonCid], ['causal', 'comparison']).size).toBe(20);
  });

  it('keeps layout sidecars out of the graph even when another block claims one as a source', () => {
    const report = encodeDagJsonBlock({ title: 'Survey' });
    const graph = extractDagConstellation([report]);
    const receipt = compose(graph, 'Visitor', new Map([[report.cid, 'p2']]));
    const manifest = encodeDagJsonBlock(receipt.manifest);
    const envelope = encodeDagJsonBlock(receipt);
    const mixed = extractDagConstellation([manifest, envelope, report]);
    expect(mixed.excludedCompositionCids).toEqual([manifest.cid, envelope.cid].sort());
    expect(mixed.id).toBe(graph.id);
    expect(mixed.nodes).toEqual(graph.nodes);
    expect(replayComposition(mixed, receipt).get(report.cid)).toBe('p2');
    const claim = encodeDagJsonBlock({ sources: [report.cid, manifest.cid] });
    const store = new WitnessDagStore();
    for (const block of [claim, report, manifest]) store.putRawBlock(block.cid, block.bytes);
    const rooted = extractDagConstellation(store, [claim.cid]);
    expect(rooted.excludedCompositionCids).toEqual([manifest.cid]);
    expect(rooted.unresolved).toEqual([{ from: claim.cid, to: manifest.cid, kind: 'causal' }]);
    expect(traceConstellation(rooted, [claim.cid])).toEqual(new Set([claim.cid, report.cid]));
    expect(() => extractDagConstellation([{ cid: manifest.cid, bytes: envelope.bytes }])).toThrow(/mismatch/);
  });

  it('compares layouts only on request and leaves all 16 Bywater histories intact', () => {
    for (let mask = 0; mask < 16; mask++) {
      const scene = perform({ shared: !!(mask & 8), read: !!(mask & 4), protect: !!(mask & 2), reduced: !!(mask & 1) });
      const saved = JSON.stringify(scene);
      const graph = extractDeliberationConstellation(scene);
      const survey = scene.a.trace.index.coupled!;
      const choice = scene.comparison.disagreement.decisionBCid;
      const before = traceConstellation(graph, [choice]);
      expect(before.has(survey)).toBe(!!(mask & 4));
      const root = compose(graph, 'Visitor', new Map());
      const other = compose(graph, 'Another visitor', new Map());
      expect(other.cid).not.toBe(root.cid);
      expect(compareCompositions(graph, root, other).changes).toEqual([]);
      const grouped = compose(graph, 'Visitor', new Map([[survey, 'p2'], [choice, 'p2']]));
      const edited = compose(graph, 'Visitor', new Map([[survey, 'p3-rabbit'], [choice, 'p2']]));
      expect(compareCompositions(graph, grouped, edited).changes).toEqual([{ cid: survey, from: 'p2', to: 'p3-rabbit' }]);
      expect(traceConstellation(graph, [choice])).toEqual(before);
      expect(JSON.stringify(scene)).toBe(saved);
      expect(extractDeliberationConstellation(scene).id).toBe(graph.id);
      expect(() => compareCompositions(graph, grouped, { ...edited, cid: root.cid })).toThrow(/mismatch/);
    }
  });

  it('rejects an edited history or comparison before projecting a single star', () => {
    const scene = perform(preset('care'));
    const other = perform(preset('knowledge'));
    expect(() => extractDeliberationConstellation({ ...scene, comparison: other.comparison })).toThrow(/Comparison/);
    expect(() => extractDeliberationConstellation({ ...scene, b: { ...scene.b, history: other.b.history } })).toThrow(/verification/);
  });

  it('replays a composition by CID and verifies both the tune and the original digest on every wire', () => {
    const scene = perform(preset('care'));
    const graph = extractDeliberationConstellation(scene);
    const survey = scene.a.trace.index.coupled!;
    const original = landRecord(survey);
    const cids = new Set<string>(), wires = new Set<string>();
    for (const id of neighbourhoods) {
      const receipt = compose(graph, 'Visitor', new Map([[survey, id]]));
      const replay = replayComposition(graph, JSON.parse(JSON.stringify(receipt)));
      const { wireHex } = landRecord(survey, replay.get(survey));
      const mint = deserializeMint(Buffer.from(wireHex, 'hex'));
      expect(verifyMintGroove(mint).consistent).toBe(true);
      expect(bytesFromWord(mint.place.modelWord)).toEqual(decodeCidV1Bytes(survey).slice(-32));
      expect(mint.place.bases).toEqual(receipt.manifest.references.find(r => r.cid === survey)!.bases);
      expect(receipt.manifest.references).toHaveLength(20);
      cids.add(receipt.cid);
      wires.add(wireHex);
    }
    expect(wires.size).toBe(neighbourhoods.length);
    expect(cids.size).toBe(neighbourhoods.length);
    expect(landRecord(survey)).toEqual(original);
    expect(graph).toEqual(extractDeliberationConstellation(perform(preset('care'))));
    const receipt = compose(graph, 'Visitor', new Map([[survey, 'p2']]));
    expect(() => replayComposition(extractDeliberationConstellation(perform(preset('reveal'))), receipt)).toThrow(/mismatch/);
    receipt.manifest.references.reverse();
    expect(() => replayComposition(graph, receipt)).toThrow(/mismatch/);
    receipt.cid = encodeDagJsonBlock(receipt.manifest).cid;
    expect(() => replayComposition(graph, receipt)).toThrow(/Noncanonical/);
  });
});
