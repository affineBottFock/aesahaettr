import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { attachReading, createInquiryNote, discussionCid, parseAddress, passageFromSelection, portableAddress, readerReference, replyTarget, resolvePassage, textReference, verifySelection } from '../../view/sky-inquiry-record.ts';
import { appendInquiry, exportInquiryCar, ingestSkyBatch, inquiryMessage, readInquiryUpdate, referenceBatch, type SkyBatch } from '../../view/sky-ingest.ts';
import { compareSkyRecords } from '../../view/sky-inspect.ts';

// Exercise the existing HUD's public entry points and handlers. No atlas download,
// live browser profile or persistent workspace is needed for this regression.
const backend = vi.hoisted(() => ({
  civicStatus: vi.fn(async () => ({ available: true, totals: { xmlActs: 2, sections: 32 } })),
  isWorker: false,
  civicSearchMounted: vi.fn(async ({ mode }: { mode: string; q: string }) => ({
    acts: mode === 'fulltext' ? [] : [{ act: { idPath: 'A', title: 'Act A', year: 1998 } }],
    sections: mode === 'acts' ? [] : [{ doc: { actIdPath: 'A', canonicalUri: 'A/7', actTitle: 'Act A' }, snippet: 'care' }],
    searchedCorpora: ['ukpga'], searchedSlices: ['1998'],
  })),
  civicSearch: vi.fn(async () => ({ hits: [{ act: { idPath: 'A', title: 'Act A', year: 1998 } }] })),
  civicFulltext: vi.fn(async () => ({ hits: [{ doc: { actIdPath: 'A', canonicalUri: 'A/7', actTitle: 'Act A' }, snippet: 'care' }] })),
  civicSection: vi.fn(async ({ cid }: { cid: string }) => ({ section: {
    markdown: `**${cid}** [F1]`, directCitations: ['B'], commentaryRefs: ['F1'],
  } })),
  civicAct: vi.fn(async (id: string) => ({
    entry: { idPath: id, title: `Act ${id}`, year: 1998, status: 'current', sectionCount: 16,
      sliceId: 'slice', actMintCid: 'mint', rawXmlSha256: 'checksum', sourceUrl: 'https://example.org/' },
    graph: { outbound: [{ targetIdPath: 'B', targetTitle: 'Act B' }], inbound: [] },
    bundle: id === 'pdf' ? null : {
      commentaries: { F1: { type: 'F', text: 'amended' } },
      sections: Array.from({ length: 16 }, (_, i) => ({ canonicalUri: `${id}/${i}`, number: String(i),
        title: `Title ${i}`, sectionBlockCid: `cid-${id}/${i}`, kind: i === 7 ? 'schedule' : 'section' })),
    },
  })),
}));
vi.mock('../../view/backend.js', async importOriginal => ({
  ...await importOriginal<object>(), backend, readCivicAct: backend.civicAct,
}));
const state = vi.hoisted(() => ({ baseSpecs: [] as { label: string }[], workspaceContainers: [] as unknown[] }));
vi.mock('../../view/state.js', () => ({ state, showToast: vi.fn(), baseSpecsKey: vi.fn() }));
vi.mock('../../view/ui.js', () => ({
  drawOverlay: vi.fn(),
  isBaseDocumentOverlayOpen: vi.fn(() => false),
  setContainerStack: vi.fn(),
  toggleBaseDocumentOverlay: vi.fn(),
}));

function element() {
  const handlers = new Map<string, (e: unknown) => void>();
  return { innerHTML: '', textContent: '', value: '', style: {}, dataset: {}, hidden: false, disabled: false,
    classList: { toggle: vi.fn(), add: vi.fn(), remove: vi.fn(), contains: () => false }, setAttribute: vi.fn(), matches: () => false,
    querySelector: () => null, querySelectorAll: () => [], focus: vi.fn(), select: vi.fn(),
    addEventListener: (key: string, cb: (e: unknown) => void) => handlers.set(key, cb),
    fire: (key: string, props = {}) => handlers.get(key)?.({ preventDefault() {}, ...props }),
  };
}
const elements = new Map<string, ReturnType<typeof element>>();
function el(id: string) {
  if (!elements.has(id)) elements.set(id, element());
  return elements.get(id)!;
}
// @ts-expect-error Browser ES module.
let ui: typeof import('../../view/civic-ui.js');
const window = Object.assign(new EventTarget(), { location: { search: '' } });
beforeAll(async () => {
  vi.stubGlobal('window', window);
  vi.stubGlobal('CSS', { escape: (s: string) => s });
  vi.stubGlobal('document', { getElementById: el, querySelectorAll: () => [] });
  // @ts-expect-error Browser ES module.
  ui = await import('../../view/civic-ui.js');
  ui.initCivicAtlasUi();
});
afterAll(() => vi.unstubAllGlobals());

it('keeps the public entry points, both readers and the existing examples', () => {
  const html = readFileSync(new URL('../../../site/index.html', import.meta.url), 'utf8');
  expect(html).not.toMatch(/UK Legislation Reader|Statute Clauses|clean statute|Fly to Act|UK year|Room books/i);
  for (const id of ['hudInfoBtn', 'hudCivicBtn', 'hudTheatreBtn', 'hudSwarmBtn', 'addSources', 'searchScopes', 'swarmSourceHint', 'readerCheckLocal', 'readerDiscuss', 'readerCopy',
    'swarmPanel', 'swarmInventory', 'swarmRetry', 'swarmItemStatus', 'swarmSave', 'swarmFolder', 'readerSaveItem',
    'docOverlay', 'civicReaderOverlay', 'civicOutlineList', 'civicGraphBox', 'civicProvKv',
    'civicModeAllBtn', 'civicModeSkyBtn', 'civicPaletteCollection', 'civicSearchMoreBtn', 'civicPalettePrivacy']) {
    expect(html.split(`id="${id}"`)).toHaveLength(2);
  }
  expect(html).not.toMatch(/civicMode(?:Acts|Fulltext)Btn/);
  expect(html).toContain('./chronoscope.html');
  expect(html).toContain('data-backend="worker"');
  for (const file of ['app.js', 'ui.js', 'civic-ui.js', 'structured-reader.js', 'civic-document.js', 'civic-search.js', 'swarm-ui.js', 'backend.js']) {
    expect(readFileSync(new URL(`../../../site/viewer/${file}`, import.meta.url), 'utf8'))
      .toBe(readFileSync(new URL(`../../view/${file}`, import.meta.url), 'utf8'));
  }
});

it('keeps title and full-text search, deep links, lazy sections, receipts, references, Back and PDF fallback', async () => {
  ui.setPaletteOpen(true);
  expect(el('civicPalettePrivacy').textContent).toContain('viewer server');
  expect(el('civicPaletteMeta').textContent).toContain('Type to search mounted sources');
  el('civicPaletteInput').value = 'care';
  expect(el('civicPaletteYearWrap').style).toMatchObject({ display: 'none' });
  expect(el('civicPaletteCollection').innerHTML).toContain('UK titles');
  el('civicPaletteCollection').fire('change', { target: { value: 'acts' } });
  expect(el('civicPaletteYearWrap').style).toMatchObject({ display: 'flex' });
  await vi.waitFor(() => expect(el('civicPaletteResults').innerHTML).toContain('Act A'));
  expect(backend.civicSearch).not.toHaveBeenCalled();
  el('civicSearchMoreBtn').fire('click');
  expect(backend.civicSearch).toHaveBeenCalledWith(expect.objectContaining({ q: 'care' }));
  el('civicPaletteCollection').fire('change', { target: { value: 'fulltext' } });
  el('civicPaletteYear').value = '1998';
  el('civicPaletteYear').fire('input');
  await vi.waitFor(() => expect(el('civicPaletteResults').innerHTML).toContain('A/7'));
  expect(backend.civicSearchMounted).toHaveBeenLastCalledWith({ mode: 'fulltext', q: 'care', yearMin: 1998, yearMax: 1998 });
  expect(backend.civicFulltext).not.toHaveBeenCalled();
  el('civicSearchMoreBtn').fire('click');
  expect(backend.civicFulltext).toHaveBeenCalledWith(expect.objectContaining({ q: 'care', year: '1998' }));
  await vi.waitFor(() => expect(el('civicPaletteResults').innerHTML).toContain('A/7'));
  el('civicPaletteInput').fire('keydown', { key: 'Enter' });
  const body = el('civicReaderBody');
  await vi.waitFor(() => expect(body.innerHTML).toContain('focused" data-uri="A/7"'));
  expect(backend.civicSection).toHaveBeenCalledTimes(11);
  expect(backend.civicSection).toHaveBeenCalledWith({ cid: 'cid-A/7', sliceId: 'slice' });
  for (const text of ['Schedule 7', 'Receipt .car', 'amended', 'data-act="B"', '<strong>cid-A/7</strong>']) {
    expect(body.innerHTML).toContain(text);
  }
  expect(el('civicProvKv').innerHTML).toContain('checksum');
  expect(el('civicGraphBox').innerHTML).toContain('Act B');
  await ui.openCivicAct('B');
  el('civicBackBtn').fire('click');
  await vi.waitFor(() => expect(body.innerHTML).toContain('focused" data-uri="A/7"'));
  await ui.openCivicAct('pdf');
  expect(body.innerHTML).toContain('Open official record');
  el('civicReaderCloseBtn').fire('click');
  expect(ui.isCivicOverlayOpen()).toBe(false);
});

it('uses that same HUD for text, persists position by identity, and restores UK capabilities', async () => {
  const read = vi.fn(async () => ({ text: '<tag> [F1] **literal**' }));
  const ref = { id: 'notes:one', route: 'folder', load: () => ({
    title: 'Notes', sections: ['a', 'b'].map(id => ({ id, title: `Page ${id}`, read })),
  }) };
  const calls = backend.civicSection.mock.calls.length;
  await ui.openStructuredDocument(ref, 'b');
  const body = el('civicReaderBody');
  expect(body.innerHTML).toContain('&lt;tag&gt; [F1] **literal**');
  expect(body.innerHTML).not.toMatch(/Receipt|clause-num">Section|<tag>/);
  for (const key of ['PinSky', 'ToggleCrypto', 'ToggleEdges', 'SyncSky', 'ReaderSearch']) {
    expect(el(`civic${key}Btn`).hidden).toBe(true);
  }
  ui.closeCivicOverlays();
  await ui.openStructuredDocument({ ...ref, route: 'favorites' });
  expect(body.innerHTML).toContain('focused" data-uri="b"');
  expect(backend.civicSection.mock.calls).toHaveLength(calls);
  await ui.openCivicAct('A', 'A/2');
  expect(body.innerHTML).toContain('focused" data-uri="A/2"');
  expect(el('civicToggleCryptoBtn').hidden).toBe(false);
  expect(el('civicReaderSearchBtn').hidden).toBe(false);
  expect(el('civicPinSkyBtn').hidden).toBe(false);
  ui.closeCivicOverlays();
});

it('offers discussion and checks only while the reference is open', async () => {
  const { manifestCollection } = await import('../../view/manifest-sky.ts');
  const { parseManifest } = await import('../../view/collection-manifest.ts');
  const source = manifestCollection(await parseManifest(new File([`${'a'.repeat(64)}  local`], 'SHA256SUMS')), []);
  await ui.openStructuredDocument(source.referenceAt(0)!);
  for (const id of ['readerDiscuss', 'readerCheckLocal']) expect(el(id).hidden).toBe(false);
  expect(el('readerDiscuss').textContent).toBe('Discuss reference');
  expect(el('civicReaderBody').innerHTML).not.toContain('civic-discuss-btn');
  await ui.openCivicAct('A', 'A/0');
  expect(el('readerCheckLocal')).toMatchObject({ hidden: true, onclick: null });
  expect(el('readerDiscuss')).toMatchObject({ hidden: false, textContent: 'Discuss document' });
  expect(el('civicReaderBody').innerHTML.match(/civic-discuss-btn/g)).toHaveLength(10);
  await ui.openCivicAct('pdf');
  expect(el('readerDiscuss')).toMatchObject({ hidden: true, onclick: null });
  ui.closeCivicOverlays();
});

const graphOf = (batch: SkyBatch) => ({ ...batch, nodes: new Map(batch.nodes.map(n => [n.cid, n])) });

it('converges across book routes and exchanges an exact selection and reply without the book', async () => {
  const { manyCopiesLibrary } = await import('../../view/many-copies.ts');
  const text = 'hidden first\r\nsecond phrase';
  async function open(route: string, index = 1, last = 'end') {
    const library = (await manyCopiesLibrary(JSON.stringify({ paths: [{ id: route, title: route }], books: [{
      title: 'Hidden title', slug: 'example', groups: [route], chapters: [{ title: 'Intro', pages: [text, text, last] }],
    }] })))!;
    const doc = await library.search('example')[0]!.ref.load();
    const section = doc.sections[index]!;
    const ref = readerReference(doc.edition, { index, id: section.id, ...(await section.read()) });
    const prepared = await referenceBatch(ref);
    const source = graphOf(prepared.batch).nodes.get(discussionCid(ref))!;
    attachReading(graphOf(prepared.batch), source.cid, text);
    return { ...prepared, source };
  }
  const a = await open('private-route'), b = await open('another-route');
  expect(a.source.cid).toBe(b.source.cid);
  expect(a.batch.rootCid).toBe(b.batch.rootCid);
  expect(a.base).toEqual(b.base);
  const other = await open('private-route', 0);
  expect(other.batch.rootCid).not.toBe(a.batch.rootCid);
  expect(compareSkyRecords(graphOf(a.batch), a.source, other.source)).toEqual({ kind: 'reader', sameDocument: true, sameText: true });
  const revision = await open('private-route', 1, 'changed');
  expect(revision.batch.rootCid).not.toBe(a.batch.rootCid);
  const subjectCids = [a.source.cid];
  const ask = createInquiryNote({ kind: 'question', subjectCids, consultedCids: [], authorLabel: 'A', body: 'Why?',
    passage: passageFromSelection(text, 13, 19) });
  const sent = appendInquiry(a.batch, ask);
  const graphA = graphOf(sent);
  for (const [startUtf16, same, overlap] of [[14, true, 6], [16, false, 4], [20, false, 0]] as const) {
    const second = createInquiryNote({ ...ask.record, authorLabel: 'B', passage: { startUtf16, endUtf16: startUtf16 + 6 } });
    const pair = graphOf(appendInquiry(sent, second));
    expect(compareSkyRecords(pair, graphA.nodes.get(ask.cid)!, pair.nodes.get(second.cid)!)).toEqual({ kind: 'passages', same, overlap });
  }
  const bytes = await exportInquiryCar(sent, a.base);
  for (const value of [new TextDecoder().decode(bytes), JSON.stringify(inquiryMessage(sent)), JSON.stringify(sent)]) {
    expect(value).not.toMatch(/private-route|Hidden title|hidden first|second phrase|page-2/);
  }
  expect(await readInquiryUpdate(bytes, other.batch.rootCid!)).toBeNull();
  const received = (await readInquiryUpdate(bytes, b.batch.rootCid!))!(b.batch);
  expect(resolvePassage(graphOf(received), ask.record)).toBe('second');
  const reply = createInquiryNote({ kind: 'reply', subjectCids, inReplyToCid: ask.cid, consultedCids: [], authorLabel: 'B', body: 'Here.' });
  const answer = await exportInquiryCar(appendInquiry(received, reply), b.base);
  const merged = (await readInquiryUpdate(answer, a.batch.rootCid!))!(sent);
  expect(merged.edges).toContainEqual({ kind: 'causal', from: reply.cid, to: ask.cid });
  const detached = await ingestSkyBatch({ urls: [], files: [{ name: 'answer.car', bytes: answer }] }, {
    putBlock: vi.fn(), fetchUrl: async () => { throw Error('No network'); },
  });
  expect(detached.inquiryCids).toEqual(merged.inquiryCids);
  const graph = graphOf(detached);
  expect(resolvePassage(graph, ask.record)).toBeUndefined();
  const parent = graph.nodes.get(ask.cid)!;
  expect(replyTarget(graph, parent)).toEqual({ inReplyToCid: ask.cid, subjectCids });
  expect(() => attachReading(graph, a.source.cid, text.replace('first', 'other'))).toThrow(/match/);
  attachReading(graph, a.source.cid, text);
  expect(replyTarget(graph, parent).passage).toEqual(ask.record.passage);
  expect(resolvePassage(graph, ask.record)).toBe('second');
});

it('binds a clause to the edition, block, position and raw markdown, not a route or heading', async () => {
  // @ts-expect-error Shared browser adapter.
  const { civicDocument } = await import('../../view/civic-document.js');
  async function clause() {
    const doc = await civicDocument('A').load();
    const { id, cid, read } = doc.sections[7];
    const row = { index: 7, id, cid, text: (await read()).markdown };
    return { edition: doc.edition, row, ref: readerReference(doc.edition, row) };
  }
  const { edition, row, ref } = await clause();
  const { batch } = await referenceBatch(ref);
  expect((await referenceBatch((await clause()).ref)).batch.rootCid).toBe(batch.rootCid);
  for (const other of [readerReference(edition), readerReference(edition + ':revision', row),
    ...[{ index: 8 }, { cid: 'new' }, { id: 'other' }, { text: 'different' }].map(change => readerReference(edition, { ...row, ...change }))]) {
    expect(discussionCid(other)).not.toBe(discussionCid(ref));
  }
});

it('copies only the address and exact offsets, rejecting altered locators and ambiguous selectors', () => {
  const text = 'private\r\n\u{1F4D6} text';
  const reference = textReference(text);
  const cid = discussionCid(reference);
  const passage = passageFromSelection(text, 8, 10);
  const address = portableAddress({ cid, reference, passage });
  expect(address).not.toContain('private');
  expect(parseAddress(address)).toEqual({ cid, reference, passage });
  expect(parseAddress(portableAddress({ cid }))).toEqual({ cid });
  expect(() => verifySelection(text, passage)).not.toThrow();
  for (const startUtf16 of [8, 10]) expect(() => verifySelection(text, { startUtf16, endUtf16: 12 })).toThrow();
  for (const bad of [address + '!', address.replace(':9:11:', ':11:9:'), address.replace(':9:11:', ':9:99:'),
    address.replace('"index":0', '"index":1'), address.replace('{', '{"path":"private",'), address.replace(':9:', ':09:')]) {
    expect(() => parseAddress(bad)).toThrow();
  }
});

it('follows a cached clause through the shared palette without querying an index or loading a neighbor', async () => {
  await ui.openCivicAct('local', 'local/0');
  ui.closeCivicOverlays();
  const counts = () => [backend.civicSearchMounted, backend.civicSearch, backend.civicAct, backend.civicSection].map(fn => fn.mock.calls.length);
  const before = counts();
  const follow = (index: number) => {
    const id = `local/${index}`, cid = `cid-${id}`;
    const reference = readerReference('uk:local:checksum', { index, id, cid, text: `**${cid}** [F1]` });
    const input = el('civicPaletteInput');
    ui.setPaletteOpen(true);
    input.value = portableAddress({ cid: discussionCid(reference), reference, passage: { startUtf16: 2, endUtf16: 5 } });
    input.fire('input');
    input.fire('keydown', { key: 'Enter' });
  };
  follow(9);
  await vi.waitFor(() => expect(el('civicReaderBody').innerHTML).toContain('focused" data-uri="local/9"'));
  expect(counts()).toEqual(before);
  follow(10);
  await vi.waitFor(() => expect(el('civicPaletteMeta').textContent).toContain('Open section 11'));
  expect(counts()).toEqual(before);
  ui.closeCivicOverlays();
  ui.closeCivicOverlays();
});

it('resolves only exact local books and manifests and counts direct discussion, not consultation', async () => {
  // @ts-expect-error Shared browser module.
  const { resolveAddress, readingCounts } = await import('../../view/sky-inquiry.js');
  // @ts-expect-error Shared browser module.
  const { mountLocalCollection, unmountLocalCollection } = await import('../../view/backend.js');
  const { manyCopiesLibrary, roomLibrary } = await import('../../view/many-copies.ts');
  const { manifestCollection } = await import('../../view/manifest-sky.ts');
  const { parseManifest } = await import('../../view/collection-manifest.ts');
  const manifest = manifestCollection(await parseManifest(new File([`${'a'.repeat(64)}  private.bin`], 'SHA256SUMS')), []);
  const check = manifest.referenceAt(0)!.reference!;
  const address = portableAddress({ reference: check, cid: discussionCid(check) });
  expect(address).not.toContain('private.bin');
  const library = (await manyCopiesLibrary(JSON.stringify({ paths: [{ id: 'one', title: 'One' }], books: [
    { title: 'Private', slug: 'book', groups: ['one'], chapters: [{ title: 'Intro', pages: ['same', 'same'] }] },
  ] })))!;
  const fetch = vi.fn(async () => { throw Error('Do not download'); });
  const room = await roomLibrary(library.swarmItems().map(item => item.header), fetch);
  const doc = await library.search('book')[0]!.ref.load();
  const reference = readerReference(doc.edition, { index: 1, id: 'page-2', text: 'same' });
  const cid = discussionCid(reference), page = portableAddress({ cid, reference });
  mountLocalCollection(room);
  try {
    await expect(resolveAddress(page, [])).rejects.toThrow(/Missing/);
    expect(fetch).not.toHaveBeenCalled();
    await expect(resolveAddress(address, [])).rejects.toThrow(/manifest/);
    mountLocalCollection(manifest);
    mountLocalCollection(library);
    expect((await resolveAddress(address, [])).ref.reference).toEqual(check);
    expect((await resolveAddress(page, [])).target).toBe('page-2');
    const other = readerReference(doc.edition, { index: 1, id: 'page-2', text: 'fake' });
    await expect(resolveAddress(portableAddress({ cid: discussionCid(other), reference: other }), [])).rejects.toThrow(/match/);
    const { batch } = await referenceBatch(reference);
    const question = createInquiryNote({ kind: 'question', authorLabel: 'A', body: 'Where?', subjectCids: [cid], consultedCids: [] });
    const graph = graphOf(appendInquiry(batch, question));
    graph.edges.push({ kind: 'causal', from: question.cid, to: cid });
    const counts = await readingCounts(doc, graph);
    expect(counts.get('page-2')).toBe(1);
    expect(counts.has('page-1')).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    for (const source of [library, room, manifest]) unmountLocalCollection(source.name);
  }
});

it('rejects malformed or path-bearing references and keeps standalone text local', async () => {
  const ref = textReference('/private/notes.txt');
  const { base, batch } = await referenceBatch(ref);
  expect(new TextDecoder().decode(base)).not.toContain('private');
  expect(batch.rootCid).toBe((await referenceBatch(textReference('/private/notes.txt'))).batch.rootCid);
  expect(batch.rootCid).not.toBe((await referenceBatch(textReference('/private/notes.txt!'))).batch.rootCid);
  for (const bad of [{ ...ref, filename: 'leak' }, { ...ref, documentCid: 'bad' },
    ...[{ index: -1 }, { length: 1.5 }, { textCid: 'bad' }, { path: 'leak' }].map(change => ({ ...ref, section: { ...ref.section!, ...change } }))]) {
    await expect(referenceBatch(bad)).rejects.toThrow();
    const imported = await ingestSkyBatch({ urls: [], files: [{ name: 'ref.json', bytes: new TextEncoder().encode(JSON.stringify(bad)) }] }, {
      putBlock: vi.fn(), fetchUrl: async () => { throw Error('No network'); },
    });
    expect(imported.failures).toHaveLength(1);
  }
});

it('clears source-specific actions and ignores unrelated progress while switching documents', async () => {
  await ui.openCivicAct('A');
  expect(el('civicContentLabel').textContent).toBe('Statute Clauses');
  let fail!: (error: Error) => void;
  const loading = ui.openStructuredDocument({ id: 'notes:missing', title: 'Notes', loading: 'Opening notes…',
    load: () => new Promise((_, reject) => { fail = reject; }) });
  const body = el('civicReaderBody');
  expect(el('civicContentLabel').textContent).toBe('Document');
  expect(el('civicRelationsLabel').textContent).toBe('Relationships');
  expect(el('civicPinSkyBtn').hidden).toBe(true);
  expect(el('civicPopoutBtn').disabled).toBe(true);
  expect(el('civicToggleEdgesBtn').hidden).toBe(true);
  window.dispatchEvent(new CustomEvent('aesa:civic-progress', { detail: { phase: 'download', label: 'wrong shard' } }));
  expect(body.innerHTML).toContain('Opening notes');
  expect(body.innerHTML).not.toContain('wrong shard');
  fail(Error('Unavailable'));
  await loading;
  expect(body.innerHTML).toContain('Could not load Notes');
  expect(el('civicPinSkyBtn').hidden).toBe(true);
  ui.closeCivicOverlays();
});

it('searches mounted text without an atlas, opens the page and drops stale results on Leave library', async () => {
  // @ts-expect-error Browser JS shared with the worker UI.
  const { mountLocalCollection, unmountLocalCollection } = await import('../../view/backend.js');
  const { manyCopiesLibrary } = await import('../../view/many-copies.ts');
  const library = (await manyCopiesLibrary(JSON.stringify({ paths: [{ id: 'one', title: 'One' }], books: [{
    title: 'A <Book>', slug: 'one', author: 'Plato', groups: ['one'],
    chapters: [{ title: 'Beginning', pages: ['first', 'local <text>'] }],
  }] })))!;
  backend.civicStatus.mockResolvedValueOnce({ available: false, totals: { xmlActs: 0, sections: 0 } });
  await ui.refreshCivicStatus();
  const requests = backend.civicSearch.mock.calls.length;
  mountLocalCollection(library);
  ui.setPaletteOpen(true);
  expect(el('civicPaletteCollection').innerHTML).not.toContain('UK titles');
  const input = el('civicPaletteInput');
  input.value = 'local';
  input.fire('input');
  await vi.waitFor(() => expect(el('civicPaletteResults').innerHTML).toContain('local &lt;text&gt;'));
  expect(el('civicPaletteResults').innerHTML).toContain('A &lt;Book&gt;');
  input.fire('keydown', { key: 'Enter' });
  await vi.waitFor(() => expect(el('civicReaderBody').innerHTML).toContain('focused" data-uri="page-2"'));
  expect(el('civicReaderSearchBtn').hidden).toBe(false);
  el('civicReaderSearchBtn').fire('click');
  unmountLocalCollection(library.name);
  expect(ui.isCivicOverlayOpen()).toBe(false);
  ui.setPaletteOpen(true);
  expect(el('civicPaletteResults').innerHTML).toContain('No matches');
  expect(backend.civicSearch).toHaveBeenCalledTimes(requests);
  ui.setPaletteOpen(false);
  await ui.refreshCivicStatus();
});

it('navigates a non-book hierarchy, resumes a zone by identity and restores route and field on Back', async () => {
  // Small public-domain zone1970.tab extract. No host tzdb or network required.
  const { zoneSource } = await import('../fixtures/time-zones.ts');
  const { collectionSources, recognizeCollection, sourceExtensions } = await import('../../view/collection-sources.ts');
  const file = new File([[
    'CH,DE,LI\t+4723+00832\tEurope/Zurich\tBüsingen',
    'US\t+404251-0740023\tAmerica/New_York\tEastern (most areas)',
    'US\t+411745-0863730\tAmerica/Indiana/Knox\tCentral - IN (Starke)',
  ].join('\n')], 'zone1970.tab');
  collectionSources.push(zoneSource);
  let zones;
  try {
    expect(sourceExtensions()).toContain('.tab');
    zones = (await recognizeCollection([file], [], []))!;
    expect(zones.summary).toBe('3 zones · 5 country memberships');
  } finally { collectionSources.pop(); }
  // @ts-expect-error Browser ES module. Exercise real frame composition, not the atlas mock.
  const transport = await vi.importActual<typeof import('../../view/backend.js')>('../../view/backend.js');
  // @ts-expect-error Same reference lookup as the inspector.
  const { documentForMint } = await import('../../view/civic-document.js');
  type Path = readonly import('../../view/scene.ts').BasePairSpec[];
  const frame = (baseSpecs: Path = []) => transport.backend.frame({ baseSpecs });
  async function enter(parent: Awaited<ReturnType<typeof frame>>, label: string) {
    const portal = parent.portals.find((p: { fullLabel: string }) => p.fullLabel === label);
    expect(portal, label).toBeDefined();
    return frame(portal.childSpecs);
  }
  const requests = backend.civicSearch.mock.calls.length;
  const fetchFrame = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, options) => {
    const { baseSpecs } = JSON.parse(String(options?.body));
    return Response.json({ enrichedSpecs: baseSpecs, portals: [], containers: [], mints: [],
      totalActiveMints: 0, totalWorkspaceMints: 0, totalWorkspaceWireBytes: 0 });
  });
  transport.mountLocalCollection(zones);
  try {
    const root = await frame();
    expect(root).toMatchObject({ totalWorkspaceMints: 3, mints: [], portals: [{ descendantCount: 3 }] });
    const all = await enter(root, zones.name);
    const us = await enter(await enter(all, 'America'), 'US');
    expect(us).toMatchObject({ mints: [{ label: 'America/New_York' }], portals: [{ fullLabel: 'Indiana' }] });
    const knox = (await enter(us, 'Indiana')).mints[0];
    await ui.openStructuredDocument(documentForMint(knox), 'notes');
    const body = el('civicReaderBody'), provenance = el('civicProvKv');
    expect(body.innerHTML).toContain('Starke');
    const input = el('civicPaletteInput');
    el('civicReaderSearchBtn').fire('click');
    input.value = 'Büsingen';
    input.fire('input');
    await vi.waitFor(() => expect(el('civicPaletteResults').innerHTML.match(/Europe\/Zurich/g)).toHaveLength(1));
    input.fire('keydown', { key: 'Enter' });
    await vi.waitFor(() => expect(body.innerHTML).toContain('Büsingen'));
    expect(body.innerHTML).toContain('focused" data-uri="notes"');
    expect(provenance.innerHTML).toContain('>CH<');
    expect(el('civicPinSkyBtn').hidden).toBe(true);
    ui.closeCivicOverlays();
    const germany = await enter(await enter(all, 'Europe'), 'DE');
    const zurich = documentForMint(germany.mints[0]);
    await ui.openStructuredDocument(zurich);
    expect(body.innerHTML).toContain('focused" data-uri="notes"');
    expect(provenance.innerHTML).toContain('>DE<');
    await ui.openStructuredDocument(zurich, 'coordinates');
    expect(body.innerHTML).toContain('focused" data-uri="coordinates"');
    el('civicBackBtn').fire('click');
    await vi.waitFor(() => expect(body.innerHTML).toContain('focused" data-uri="notes"'));
    expect(provenance.innerHTML).toContain('>CH<');
    el('civicBackBtn').fire('click');
    await vi.waitFor(() => expect(body.innerHTML).toContain('Starke'));
    expect(backend.civicSearch).toHaveBeenCalledTimes(requests);
  } finally {
    transport.unmountLocalCollection(zones.name);
    fetchFrame.mockRestore();
  }
  expect(ui.isCivicOverlayOpen()).toBe(false);
});

it('merges war across mounted books, offline headers, workspace and UK without opening documents or fetching slices', async () => {
  // @ts-expect-error Browser module.
  const { mountLocalCollection, unmountLocalCollection } = await import('../../view/backend.js');
  const { manyCopiesLibrary, roomLibrary } = await import('../../view/many-copies.ts');
  const library = (await manyCopiesLibrary(JSON.stringify({ paths: [{ id: 'one', title: 'One' }], books: [
    { title: 'War and Peace', slug: 'war', groups: ['one'], chapters: [{ title: 'One', pages: ['a literal passage'] }] },
  ] })))!;
  const load = vi.fn(async () => { throw Error('Swarm is off'); });
  const headers = await roomLibrary(library.swarmItems().map(item => item.header), load, [], 'Remote <headers>');
  const failing = { name: 'Broken source', search: () => { throw Error('offline'); } };
  mountLocalCollection(library);
  mountLocalCollection(headers);
  mountLocalCollection(failing);
  state.workspaceContainers = Array.from({ length: 50 }, (_, i) => ({ label: `war ${i}`, baseSpecs: [{ label: 'files' }] }));
  const titles = backend.civicSearch.mock.calls.length, clauses = backend.civicFulltext.mock.calls.length;
  const input = el('civicPaletteInput'), results = el('civicPaletteResults');
  try {
    backend.civicSearchMounted.mockResolvedValueOnce({
      acts: [{ act: { idPath: 'ukpga/1996/1', title: 'Hong Kong (War Wives and Widows) Act 1996', year: 1996 } }],
      sections: [], searchedCorpora: ['ukpga'], searchedSlices: [],
    });
    ui.setPaletteOpen(true);
    input.value = 'war';
    input.fire('input');
    await vi.waitFor(() => expect(results.innerHTML).toContain('Hong Kong'));
    expect(results.innerHTML.match(/War and Peace/g)).toHaveLength(1);
    for (const text of ['Many Copies + Remote &lt;headers&gt; · BOOK', 'Workspace', 'UK title index']) {
      expect(results.innerHTML).toContain(text);
    }
    expect(el('civicPaletteMeta').textContent).toContain('Broken source unavailable');
    expect(el('civicPaletteMeta').textContent).toContain('0 indexed slices');
    expect(load).not.toHaveBeenCalled();
    expect(backend.civicSearch).toHaveBeenCalledTimes(titles);
    expect(backend.civicFulltext).toHaveBeenCalledTimes(clauses);
    const requests = backend.civicSearchMounted.mock.calls.length;
    el('civicPaletteCollection').fire('change', { target: { value: `local:${headers.name}` } });
    expect(results.innerHTML).toContain('REMOTE BOOK');
    expect(results.innerHTML).not.toMatch(/Many Copies|Workspace|UK title index/);
    expect(backend.civicSearchMounted).toHaveBeenCalledTimes(requests);
    input.value = 'literal passage';
    el('civicModeAllBtn').fire('click');
    await vi.waitFor(() => expect(results.innerHTML).toContain('Act A'));
    expect(results.innerHTML).toContain('literal passage');
    expect(results.innerHTML.indexOf('literal passage')).toBeLessThan(results.innerHTML.indexOf('Act A'));
    backend.civicSearchMounted.mockRejectedValueOnce(Error('offline'));
    input.fire('input');
    await vi.waitFor(() => expect(el('civicPaletteMeta').textContent).toContain('UK search unavailable'));
    expect(results.innerHTML).toContain('literal passage');
  } finally {
    for (const source of [library, headers, failing]) unmountLocalCollection(source.name);
    state.workspaceContainers = [];
  }
});

it('hides the empty collection picker and updates it when a source arrives during search', async () => {
  // @ts-expect-error Browser module.
  const { mountLocalCollection, unmountLocalCollection } = await import('../../view/backend.js');
  backend.civicStatus.mockResolvedValueOnce({ available: false, totals: { xmlActs: 0, sections: 0 } });
  await ui.refreshCivicStatus();
  ui.setPaletteOpen(true);
  expect(el('civicCollectionWrap').hidden).toBe(true);
  expect(el('civicPaletteCollection').innerHTML).toBe('');
  expect(el('searchScopes').hidden).toBe(true);
  expect(el('civicPalettePrivacy').textContent).not.toMatch(/atlas|UK|viewer server/i);
  expect(el('civicPaletteResults').innerHTML).toContain('Sources');
  try {
    mountLocalCollection({ name: 'Room books' });
    expect(el('civicCollectionWrap').hidden).toBe(false);
    expect(el('civicPaletteCollection').innerHTML).toContain('Room books');
  } finally { unmountLocalCollection('Room books'); await ui.refreshCivicStatus(); }
});

it('keeps direct UK hits on an older Node viewer, only after Search more', async () => {
  const missingRoute = Object.assign(Error('not found'), { status: 404 });
  backend.civicSearchMounted.mockRejectedValueOnce(missingRoute).mockRejectedValueOnce(missingRoute);
  const titles = backend.civicSearch.mock.calls.length, clauses = backend.civicFulltext.mock.calls.length;
  state.workspaceContainers = [{ label: 'Beer notes', baseSpecs: [{ label: 'files' }] }];
  try {
    ui.setPaletteOpen(true);
    const input = el('civicPaletteInput'), results = el('civicPaletteResults');
    input.value = 'beer';
    input.fire('input');
    await vi.waitFor(() => expect(el('civicPaletteMeta').textContent).toContain('restart npm run view'));
    expect(results.innerHTML).toContain('Beer notes');
    expect(backend.civicSearch).toHaveBeenCalledTimes(titles);
    expect(backend.civicFulltext).toHaveBeenCalledTimes(clauses);
    backend.civicSearch.mockResolvedValueOnce({ hits: [{ act: { title: 'Beer Act', idPath: 'ukpga/1916/1', year: 1916 } }] });
    el('civicSearchMoreBtn').fire('click');
    await vi.waitFor(() => expect(results.innerHTML).toContain('Beer Act'));
    expect(results.innerHTML).toContain('Beer notes');
    expect(results.innerHTML).toContain('A/7');
    expect(backend.civicFulltext).toHaveBeenCalledTimes(clauses + 1);
    expect(backend.civicSearch).toHaveBeenCalledTimes(titles + 1);
    expect(el('civicSearchMoreBtn').disabled).toBe(false);
  } finally { state.workspaceContainers = []; ui.setPaletteOpen(false); }
});

it('does not send a pending local query when an atlas becomes available', async () => {
  backend.civicStatus.mockResolvedValueOnce({ available: false, totals: { xmlActs: 0, sections: 0 } });
  await ui.refreshCivicStatus();
  ui.setPaletteOpen(true);
  const input = el('civicPaletteInput');
  const before = backend.civicSearchMounted.mock.calls.length;
  input.value = 'private';
  input.fire('input');
  await ui.refreshCivicStatus();
  expect(el('civicPalettePrivacy').textContent).toContain('Tab only');
  expect(el('civicSearchMoreBtn').hidden).toBe(true);
  expect(backend.civicSearchMounted).toHaveBeenCalledTimes(before);
  input.value = '';
  el('civicModeAllBtn').fire('click');
  ui.setPaletteOpen(false);
});

it('keeps local hover text in the tab even when a collection shares an index label', async () => {
  // @ts-expect-error Browser module.
  const { mountLocalCollection, unmountLocalCollection } = await import('../../view/backend.js');
  const before = backend.civicSearchMounted.mock.calls.length;
  const search = vi.fn(() => [{ ref: { title: 'Local match', id: 'local:one', collection: 'uk' } }]);
  mountLocalCollection({ name: 'uk', search });
  try {
    ui.updateSkyHoverSearch({ kind: 'portal', portal: { childSpecs: [{ label: 'uk' }] } }, 0, 0);
    const input = el('skyHoverInput');
    input.value = 'private';
    input.fire('input');
    await vi.waitFor(() => expect(el('skyHoverResults').innerHTML).toContain('Local match'));
    expect(backend.civicSearchMounted).toHaveBeenCalledTimes(before);
  } finally { unmountLocalCollection('uk'); }
});

it('keeps the UK hover scoped to loaded titles and the hovered year', async () => {
  const deepCalls = backend.civicSearch.mock.calls.length;
  ui.updateSkyHoverSearch({ kind: 'portal', portal: {
    childSpecs: ['uk', 'ukpga', '1990s', '1998'].map(label => ({ label })),
  } }, 0, 0);
  const input = el('skyHoverInput');
  input.value = 'care';
  input.fire('input');
  await vi.waitFor(() => expect(el('skyHoverResults').innerHTML).toContain('Act A'));
  expect(backend.civicSearchMounted).toHaveBeenLastCalledWith({ q: 'care', mode: 'acts', limit: 8,
    type: 'ukpga', yearMin: 1998, yearMax: 1998, xmlOnly: true });
  expect(backend.civicSearch).toHaveBeenCalledTimes(deepCalls);
});

it('keeps tab-only text private across reader changes and ignores late atlas results', async () => {
  let resolve!: (r: Awaited<ReturnType<typeof backend.civicSearchMounted>>) => void;
  backend.civicSearchMounted.mockImplementationOnce(() => new Promise(r => { resolve = r; }));
  state.workspaceContainers = [{ label: 'core/index.ts', baseSpecs: [{ label: 'source' }] }];
  ui.setPaletteOpen(true);
  const input = el('civicPaletteInput');
  input.value = 'core';
  input.fire('input');
  await vi.waitFor(() => expect(backend.civicSearchMounted).toHaveBeenLastCalledWith({ q: 'core', mode: 'all' }));
  expect(el('civicPaletteResults').innerHTML).toContain('core/index.ts');
  const requests = backend.civicSearchMounted.mock.calls.length;
  el('civicModeSkyBtn').fire('click');
  resolve({ acts: [{ act: { idPath: 'late', title: 'Late UK result', year: 1998 } }], sections: [], searchedCorpora: ['ukpga'], searchedSlices: [] });
  await Promise.resolve();
  expect(el('civicPaletteResults').innerHTML).toContain('core/index.ts');
  expect(el('civicPaletteResults').innerHTML).not.toContain('Late UK result');
  input.value = 'private';
  input.fire('input');
  ui.setPaletteOpen(false);
  state.baseSpecs = [{ label: 'uk' }];
  ui.setPaletteOpen(true);
  expect(el('civicSearchMoreBtn').hidden).toBe(true);
  expect(el('civicPalettePrivacy').textContent).toContain('Tab only');
  expect(backend.civicSearchMounted).toHaveBeenCalledTimes(requests);
  ui.setPaletteOpen(false);
  state.baseSpecs = [];
  state.workspaceContainers = [];
});

it('remembers the incoming route separately from the document and ignores late reads after close', async () => {
  // @ts-expect-error Plain JS session shared with the HUD.
  const { createReadingSession } = await import('../../view/structured-reader.js');
  const session = createReadingSession();
  const read = vi.fn(async () => ({ text: 'ok' }));
  const ref = { id: 'single', route: 'one', load: () => ({ sections: Array.from({ length: 1000 }, (_, i) => ({ id: String(i), read })) }) };
  await session.open(ref, '35');
  await session.window('35');
  expect(read).toHaveBeenCalledTimes(12);
  expect((await session.open({ ...ref, route: 'two' })).target).toBe('35');
  expect(session.back()).toEqual({ ref, target: '35' });
  let rejectSlow!: (error: Error) => void;
  read.mockImplementationOnce(() => new Promise((_, reject) => { rejectSlow = reject; }));
  const stale = session.window('7');
  await session.window('90');
  rejectSlow(new Error('late'));
  expect(await stale).toBeNull();
  expect(session.current.target).toBe('90');
  const loading = session.open({ ...ref, id: 'other' });
  session.cancel();
  expect(await loading).toBeNull();
  expect(session.current.ref.id).toBe(ref.id);
});
