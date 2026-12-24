import { describe, expect, it } from 'vitest';
import { encodeDagJsonBlock } from '../../storage/cid.ts';
import { encodeCarV1Sync } from '../../view/browser-store.ts';
import { buildConstellation, focusConstellation } from '../../view/constellation.ts';
import { compareCompositions, compose, replayComposition, replayInquiryLayout } from '../../view/composition.ts';
import { SkyArchives } from '../../view/sky-archive.ts';
import { appendInquiry, exportInquiryCar, ingestSkyBatch, readInquiryUpdate, type SkyBatch } from '../../view/sky-ingest.ts';
import { compareSkyRecords, revisionGroups, searchConstellation } from '../../view/sky-inspect.ts';
import { classifySupport, createInquiryNote, inquiryNode, passageFromSelection, resolvePassage } from '../../view/sky-inquiry-record.ts';
import { extractDeliberationConstellation } from '../../view/theatre-graph.ts';
import { perform, preset } from '../../view/theatre-model.ts';

function session() {
  const store = new Map<string, Uint8Array>();
  const archives = new SkyArchives();
  const io = {
    putBlock(cid: string, bytes: Uint8Array) { store.set(cid, bytes); },
    async fetchUrl(): Promise<never> { throw new Error('No network in an exchange'); },
  };
  async function openFiles(files: { name: string; bytes: Uint8Array }[]) {
    const batch = await ingestSkyBatch({ urls: [], files }, io);
    archives.remember(batch);
    return batch;
  }
  function base(batch: SkyBatch) { return archives.export(batch.rootCid!, cid => store.get(cid) ?? null); }
  const open = (bytes: Uint8Array, name = 'inquiry.car') => openFiles([{ name, bytes }]);
  return { openFiles, open, base, save: (batch: SkyBatch) => exportInquiryCar(batch, base(batch)) };
}
const graphOf = (batch: SkyBatch) => buildConstellation('Exchange', new Map(batch.nodes.map(n => [n.cid, n])));
const scene = perform(preset('reveal'));
const graph = extractDeliberationConstellation(scene);
const survey = scene.a.trace.index.coupled!, archive = scene.b.trace.archiveCid;
const dale = scene.b.history.decisionCids.at(-1)!;
const question = createInquiryNote({ kind:'question', subjectCids:[survey], consultedCids:[], authorLabel:'One',
  body:'Was this survey an input to Dale’s decision?' });
function reply(authorLabel: string, consultedCids: string[]) {
  return createInquiryNote({ kind:'reply', inReplyToCid:question.cid, subjectCids:[survey], consultedCids, authorLabel,
    body: authorLabel === 'Two' ? 'The archive contains it.' : 'I cannot find it in the decision inputs.' });
}

// Theatre presents self-CIDs for inspection. CAR blocks hold the exact bodies
// to which those IDs were assigned, never an envelope that hashes differently.
function bywaterCar() {
  const blocks = [...graph.nodes.values()].map(({ record, cid }) => {
    const body = Object.fromEntries(Object.entries(record as object).filter(([, value]) => value !== cid));
    const block = encodeDagJsonBlock(body);
    expect(block.cid).toBe(cid);
    return block;
  });
  return encodeCarV1Sync([scene.comparison.comparisonCid], blocks);
}

describe('Sky inspection and offline inquiry exchange', () => {
  it('replays two history links and decision pairs from canonical CAR blocks, not claimed summaries', async () => {
    const batch = await session().open(bywaterCar());
    expect(batch.failures).toEqual([]);
    const g = graphOf(batch);
    const pair = (a: string, b: string) => compareSkyRecords(g, g.nodes.get(a)!, g.nodes.get(b)!);
    const { linkACid, linkBCid, disagreement } = scene.comparison;
    expect(pair(linkACid, linkBCid)).toEqual({ kind:'history', result:scene.comparison });
    expect(pair(disagreement.decisionACid, dale)).toEqual({ kind:'decision', result:disagreement });
    g.nodes.delete(scene.b.profile.profileCid);
    expect(() => pair(linkACid, linkBCid)).toThrow(/profileCid/);
    for (const cue of ['reveal', 'knowledge', 'care'] as const) {
      const performance = perform(preset(cue)), theatre = extractDeliberationConstellation(performance);
      const { linkACid:a, linkBCid:b } = performance.comparison;
      expect(compareSkyRecords(theatre, theatre.nodes.get(a)!, theatre.nodes.get(b)!)).toEqual({ kind:'history', result:performance.comparison });
    }
  });

  it('passes a question through three offline sessions, retaining parallel replies, immutable roots and explicit reads', async () => {
    const one = session(), two = session(), three = session();
    const original = await one.open(bywaterCar());
    const asked = appendInquiry(original, question);
    const g = graphOf(asked);
    expect(g.edges.filter(e => e.from === question.cid)).toEqual([{ from:question.cid, to:survey, kind:'subject' }]);
    expect(focusConstellation(g, question.cid).upstream.size).toBe(0);
    expect(searchConstellation(g, '', 'unanswered')).toEqual(new Set([question.cid]));
    expect(searchConstellation(g, 'dale SURVEY').has(question.cid)).toBe(true);
    const possession = reply('Two', [archive]), decision = reply('Three', [dale]);
    const checked = appendInquiry(await two.open(await one.save(asked)), possession);
    const restored = await three.open(await two.save(checked));
    expect(three.base(restored)).toEqual(one.base(original));
    const result = appendInquiry(restored, decision);
    const stillOpen = createInquiryNote({ ...question.record, body:'Was the survey itself correct?' });
    const exchange = appendInquiry(result, stillOpen);
    const saved = await three.save(exchange);
    const replay = await one.open(saved);
    expect(replay.failures).toEqual([]);
    expect(replay.rootCid).toBe(original.rootCid);
    expect(replay.edges).toEqual(exchange.edges);
    expect(replay.landings).toEqual(exchange.landings);
    expect(await one.save(replay)).toEqual(saved);
    const after = graphOf(replay);
    expect(searchConstellation(after, '', 'unanswered')).toEqual(new Set([stillOpen.cid]));
    expect(classifySupport(after, possession.cid, decision.cid).kind).toBe('disjoint_sources');
    expect(focusConstellation(after, possession.cid).upstream.has(survey)).toBe(false);
    expect(focusConstellation(after, decision.cid).upstream.has(survey)).toBe(false);
    const before = compose(after, 'One', new Map());
    const moved = compose(after, 'Three', new Map([[survey, 'p3-rabbit']]));
    expect(replayComposition(after, moved).get(survey)).toBe('p3-rabbit');
    expect(compareCompositions(after, before, moved).changes).toHaveLength(1);
    for (const note of [question, possession, decision]) expect(after.nodes.get(note.cid)?.record).toEqual(note.record);
    expect(original.nodes.some(n => n.cid === question.cid)).toBe(false);
    const damaged = saved.slice(); damaged[damaged.length - 1] = 0;
    expect((await one.open(damaged)).failures[0]?.error).toMatch(/integrity/);
  });

  it('merges live updates by root and CID without losing a local branch or replaying stale snapshots', async () => {
    const visitor = session();
    const original = await visitor.open(bywaterCar());
    const asked = appendInquiry(original, question);
    const local = reply('Local', [dale]), remote = reply('Remote', [archive]);
    const follow = createInquiryNote({ ...remote.record, inReplyToCid:remote.cid, consultedCids:[remote.cid], body:'Follow-up' });
    const incoming = await visitor.save(appendInquiry(appendInquiry(asked, remote), follow));
    const apply = await readInquiryUpdate(incoming, original.rootCid!);
    const working = appendInquiry(asked, local);
    const merged = apply!(working);
    // Confirm writes only for roots actually present on disk, not the local branch.
    expect(apply!.inquiryCids).toEqual([question.cid, remote.cid, follow.cid].sort());
    expect(merged.inquiryCids).toEqual([question.cid, local.cid, remote.cid, follow.cid].sort());
    expect(working.inquiryCids).not.toContain(remote.cid);
    expect(merged.rootCid).toBe(original.rootCid);
    expect(merged.nodes.find(n => n.cid === local.cid)).toBe(working.nodes.find(n => n.cid === local.cid));
    expect(apply!(merged)).toBe(merged);
    expect((await readInquiryUpdate(await visitor.save(asked), original.rootCid!))!(merged)).toBe(merged);
    const reopened = await session().open(await visitor.save(merged));
    expect(reopened.edges).toEqual(merged.edges);
    expect(reopened.inquiryCids).toEqual(merged.inquiryCids);
    expect(await readInquiryUpdate(incoming, dale)).toBeNull();
    expect(() => apply!({ ...working, rootCid:dale })).toThrow(/Different/);
    await expect(readInquiryUpdate(incoming.slice(0, -4), original.rootCid!)).rejects.toThrow();
    const corrupt = incoming.slice(); corrupt[corrupt.length - 1] = corrupt.at(-1)! ^ 1;
    await expect(readInquiryUpdate(corrupt, original.rootCid!)).rejects.toThrow(/integrity/);
  });

  it('pins a repeated phrase beyond the excerpt, with original line endings and no implied read', async () => {
    const one = session(), two = session();
    const text = '# Log\r\n' + 'water\r\n'.repeat(120) + '𝄞 water\r\nlevel';
    const original = await one.open(new TextEncoder().encode(text), 'notes.md');
    const doc = original.nodes.find(n => n.kind === 'aesa-sky-document-v1')!;
    const displayed = text.replaceAll('\r\n', '\n');
    const passage = passageFromSelection(text, displayed.lastIndexOf('water'), displayed.length);
    const ask = createInquiryNote({ ...question.record, subjectCids:[doc.cid], passage });
    expect(JSON.stringify(ask.record)).not.toContain('water\\r');
    expect(ask.cid).not.toBe(createInquiryNote({ ...ask.record, passage:{ startUtf16:7, endUtf16:12 } }).cid);
    const asked = appendInquiry(original, ask);
    const received = await two.open(await one.save(asked));
    const answer = createInquiryNote({ ...ask.record, kind:'reply', inReplyToCid:ask.cid, authorLabel:'Two', body:'I see it.' });
    const restored = await one.open(await two.save(appendInquiry(received, answer)));
    expect(restored.rootCid).toBe(original.rootCid);
    const g = graphOf(restored);
    for (const note of [ask, answer]) {
      expect(g.nodes.get(note.cid)?.record).toEqual(note.record);
      expect(resolvePassage(g, note.record)).toBe('water\r\nlevel');
      expect(focusConstellation(g, note.cid).upstream.has(doc.cid)).toBe(false);
    }
    const revised = await two.open(new TextEncoder().encode(text + '!'), 'notes.md');
    expect(resolvePassage(graphOf(revised), ask.record)).toBeUndefined();
    const detached = await two.open(encodeDagJsonBlock(ask.record).bytes, 'ask.json');
    expect(detached.unresolved).toContainEqual({ from:ask.cid, kind:'subject', to:doc.cid });
  });

  it('quotes a specific occurrence in another note without implying a consultation or reply', async () => {
    const one = session();
    const parent = createInquiryNote({ ...question.record, body:'here\r\nand here' });
    const first = appendInquiry(await one.open(bywaterCar()), parent);
    const passage = passageFromSelection(parent.record.body, 9, 13);
    const child = createInquiryNote({ ...question.record, subjectCids:[parent.cid], passage, body:'Why this one?' });
    const bytes = await one.save(appendInquiry(first, child));
    const graph = graphOf(await session().open(bytes));
    expect(child.record.passage).toEqual({ startUtf16:10, endUtf16:14 });
    expect(resolvePassage(graph, child.record)).toBe('here');
    expect(graph.edges).toContainEqual({ from:child.cid, to:parent.cid, kind:'subject' });
    expect(graph.nodes.get(child.cid)?.inputs).toEqual([]);
  });

  it('rejects ambiguous, out-of-bounds and split Unicode passages on creation or replay', async () => {
    const doc = encodeDagJsonBlock({ type:'aesa-sky-document-v1', text:'a𝄞b' });
    const input = { ...question.record, subjectCids:[doc.cid] };
    const passage = { startUtf16:1, endUtf16:3 };
    expect(() => createInquiryNote({ ...input, passage, subjectCids:[survey, dale] })).toThrow(/passage/);
    expect(() => createInquiryNote({ ...input, passage, subjectCids:[], compositionCid:dale })).toThrow(/passage/);
    for (const startUtf16 of [-1, 0.5, 3, 4]) {
      expect(() => createInquiryNote({ ...input, passage:{ ...passage, startUtf16 } })).toThrow(/passage/);
    }
    const batch = await session().open(doc.bytes, 'doc.json');
    expect(resolvePassage(graphOf(batch), { ...input, passage })).toBe('𝄞');
    for (const endUtf16 of [2, 5]) {
      const invalid = createInquiryNote({ ...input, passage:{ ...passage, endUtf16 } });
      expect(() => appendInquiry(batch, invalid)).toThrow(/passage/);
      const badCar = encodeCarV1Sync([doc.cid], [doc, encodeDagJsonBlock(invalid.record)]);
      expect((await session().open(badCar)).failures[0]?.error).toMatch(/passage/);
    }
  });

  it('joins detached notes in either input order without sealing bad ranges into the exchange', async () => {
    const doc = encodeDagJsonBlock({ type:'aesa-sky-document-v1', text:'Mill' });
    const file = { name:'doc.json', bytes:doc.bytes };
    const note = (endUtf16: number) => createInquiryNote({ ...question.record, subjectCids:[doc.cid], passage:{ startUtf16:0, endUtf16 } });
    const good = note(4), bad = note(5);
    const files = [file, { name:'good.json', bytes:encodeDagJsonBlock(good.record).bytes },
      { name:'bad.json', bytes:encodeDagJsonBlock(bad.record).bytes }];
    for (const inputs of [files, [...files].reverse()]) {
      const visitor = session(), batch = await visitor.openFiles(inputs);
      expect(batch.failures).toEqual([{ source:'bad.json', error:expect.stringMatching(/passage/) }]);
      expect(batch.landings).not.toHaveProperty(bad.cid);
      expect(batch.blockCids).not.toContain(bad.cid);
      const reopened = await session().open(await visitor.save(batch));
      expect(reopened.rootCid).toEqual(batch.rootCid);
      expect(graphOf(reopened).nodes.has(good.cid)).toBe(true);
      expect(resolvePassage(graphOf(reopened), good.record)).toBe('Mill');
    }
  });

  it('distinguishes direct overlap, indirect echo and unknown sources without using shared parents', () => {
    const a = reply('A', [survey]), b = reply('B', [survey]), echo = reply('C', [a.cid]);
    const unknown = reply('D', [encodeDagJsonBlock({ missing:true }).cid]);
    const nodes = new Map<string, ReturnType<typeof inquiryNode>>(graph.nodes);
    for (const note of [question, a, b, echo, unknown]) nodes.set(note.cid, inquiryNode(note.cid, note.record));
    expect(classifySupport({ nodes }, a.cid, b.cid)).toMatchObject({ kind:'independent_primary_overlap', direct:[survey] });
    expect(classifySupport({ nodes }, a.cid, echo.cid)).toMatchObject({ kind:'transitive_echo_only', direct:[], shared:[survey] });
    expect(classifySupport({ nodes }, a.cid, unknown.cid).kind).toBe('incomplete');
    expect(() => createInquiryNote({ ...question.record, compositionCid:survey })).toThrow(/composition/);
    expect(() => createInquiryNote({ ...question.record, kind:'reply' })).toThrow(/parent/);
    expect(() => createInquiryNote({ ...question.record, consultedCids:['bad'] })).toThrow(/CID/);
    const forged = { ...question.record, sources:[survey] };
    expect(() => inquiryNode(encodeDagJsonBlock(forged).cid, forged)).toThrow(/noncanonical/);
  });

  it('replays the exact earlier layout under a later question without relaxing graph binding', async () => {
    const visitor = session();
    const batch = await visitor.open(bywaterCar());
    const original = graphOf(batch), layout = compose(original, 'Editor', new Map([[survey, 'p2']]));
    const note = createInquiryNote({ ...question.record, subjectCids:[], compositionCid:layout.cid });
    const result = await session().open(await visitor.save(appendInquiry(batch, note)));
    const after = graphOf(result);
    expect(() => replayComposition(after, layout)).toThrow(/mismatch/);
    const replay = replayInquiryLayout(after, result.inquiryCids!, layout);
    expect(replay.assignments.get(survey)).toBe('p2');
    expect(replay.later).toEqual([note.cid]);
    expect(() => replayInquiryLayout(after, [note.cid, dale], compose(graph, 'Other', new Map()))).toThrow();
    expect(() => replayInquiryLayout(after, [note.cid], { ...layout, cid:survey })).toThrow();
  });

  it('keeps note text inert and composition questions separate from premises', async () => {
    const layout = compose(graph, 'Visitor', new Map());
    const note = createInquiryNote({ ...question.record, subjectCids:[], compositionCid:layout.cid,
      body:`Why put ${survey} beside the mill? https://example.invalid` });
    const batch = await session().open(encodeDagJsonBlock(note.record).bytes, 'note.json');
    expect(batch.failures).toEqual([]);
    expect([...batch.edges, ...batch.unresolved].filter(e => e.from === note.cid)).toEqual([]);
    expect(batch.nodes.find(n => n.cid === note.cid)?.record).toEqual(note.record);
  });

  it('searches previews and unresolved targets, and flags revisions without moving a question', () => {
    const url = 'https://example.invalid/page', other = 'https://example.invalid/absent';
    const nodes = new Map([survey, dale].map((cid, i) => [cid, { cid, kind:'url', label:'Report', record:{}, inputs:[],
      citations:i ? [other] : [dale, other], meta:{ finalUrl:url, headings:['Water supply'], excerpt:i ? 'A canal' : 'A reservoir' } }] as const));
    const records = new Map<string, ReturnType<typeof inquiryNode>>();
    for (const [cid, node] of nodes) records.set(cid, { ...node, inputs:[], citations:[...node.citations] });
    records.set(question.cid, inquiryNode(question.cid, question.record));
    const g = buildConstellation('Reports', records);
    expect(searchConstellation(g, 'water RESERVOIR', 'unresolved')).toEqual(new Set([survey]));
    expect(searchConstellation(g, '', 'revisions')).toEqual(new Set([survey, dale, question.cid]));
    expect(revisionGroups(g).get(survey)).toEqual(new Set([dale]));
    expect(compareSkyRecords(g, records.get(survey)!, records.get(dale)!)).toMatchObject({ aCitesB:true, bCitesA:false,
      sharedHeadings:['water supply'], sharedCitations:[other] });
    expect(records.get(question.cid)?.subjects).toEqual([survey]);
  });
});
