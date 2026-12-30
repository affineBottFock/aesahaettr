import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { manyCopiesLibrary, roomLibrary, validateBookHeader, type BookHeader } from '../../view/many-copies.ts';
import type { BasePairSpec } from '../../view/scene.ts';
import { decodeCatalog, encodeCatalog } from '../../view/swarm-protocol.ts';
// @ts-expect-error Browser JS shared by both transports.
import { createReadingSession, headerLinksHtml, outlineHtml, provenanceHtml, windowHtml } from '../../view/structured-reader.js';
// @ts-expect-error Same reference resolver as the sky and inspector.
import { documentForMint } from '../../view/civic-document.js';

const paths = [{ id: 'first', title: 'Ancient & medieval' }, { id: 'second', title: 'A reading path for you' }];
const book = { slug: 'symposium', title: 'The Symposium', author: 'Plato', groups: ['first', 'second', 'first'],
  chapters: [{ title: 'Opening', pages: ['One', '<two>'] }, { title: 'Later', pages: ['Three'] }] };
const json = JSON.stringify({ paths, books: [book, { ...book, slug: 'other', title: 'Other', groups: ['second'] }] });
const workspace = (enrichedActiveBases: readonly BasePairSpec[] = []) => ({ enrichedActiveBases,
  containers: [], portals: [], mints: [], totalWorkspaceMints: 12, totalWorkspaceWireBytes: 99, totalActiveMints: 0 });

afterEach(() => vi.unstubAllGlobals());

describe('selective room catalog', () => {
  const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

  it('projects headers and searches without a fetch, then verifies only the selected edition across routes', async () => {
    const local = (await manyCopiesLibrary(json.replace('Three', 'Three\\nwords · here')))!;
    const items = local.swarmItems();
    expect(items).toHaveLength(2);
    const { header, read } = items[0]!;
    const body = read();
    expect(header).toMatchObject({ id: local.search('symposium')[0]!.ref.id, title: book.title, author: book.author,
      paths, bytes: body.length, sha256: sha(body) });
    expect(header.id).not.toBe(`many-copies:${header.sha256}`);
    expect(JSON.parse(new TextDecoder().decode(body))).toMatchObject({ slug: book.slug, groups: book.groups });
    const catalog = encodeCatalog(items.map(i => i.header));
    expect(catalog).not.toMatch(/chapters|Opening|<two>|Three/);
    const fetch = vi.fn(async (h: BookHeader) => {
      expect(h).toEqual(header);
      return body;
    });
    const localRoot = await local.mount(workspace());
    const room = await roomLibrary(decodeCatalog(catalog, validateBookHeader), fetch, localRoot.containers, 'Commons');
    expect(room).toMatchObject({ name: 'Commons', bookCount: 2, pathCount: 2, memberships: 3 });
    const root = await room.mount(localRoot);
    expect(root.portals.map(p => p.fullLabel)).toEqual(['Many Copies', 'Commons']);
    const collection = await room.mount(workspace(root.portals[1]!.childSpecs));
    const [first, second] = await Promise.all(collection.portals.map(p => room.mount(workspace(p.childSpecs))));
    const a = documentForMint(first!.mints[0]!);
    const b = documentForMint(second!.mints[0]!);
    expect(a.route).not.toBe(b.route);
    a.prefetch?.();
    expect(room.search('plato')).toHaveLength(2);
    expect(room.search('symposium')).toMatchObject([{ remote: true, ref: { id: header.id, badge: 'REMOTE BOOK', collection: 'Commons' } }]);
    expect(room.search('three words')).toEqual([]);
    expect(room.search('Opening')).toEqual([]);
    expect(room.swarmItems()).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();

    const reader = createReadingSession();
    const [opened, otherRoute] = await Promise.all([reader.open(a), b.load()]);
    expect(opened.sections).toBe(otherRoute.sections);
    expect(room.search('three words', { preferred: collection.portals[1]!.childSpecs }))
      .toMatchObject([{ target: 'page-3', ref: { route: 'second', remote: false } }]);
    expect(room.search('Opening')).toMatchObject([{ target: 'page-1' }]);
    expect(room.search('Other')).toMatchObject([{ remote: true }]);
    await reader.window('page-3');
    expect((await reader.open(b)).target).toBe('page-3');
    expect((await reader.open(local.search('symposium')[0]!.ref)).target).toBe('page-3');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(room.swarmItems()).toHaveLength(1);
    body.fill(0);
    room.swarmItems()[0]!.read().fill(0);
    expect(room.swarmItems()[0]!.read()).toEqual(read());
    const fresh = await roomLibrary([header], fetch);
    expect(fresh.name).toBe('Room books');
    expect(fresh.swarmItems()).toEqual([]);
    expect(fresh.search('three words')).toEqual([]);
  });

  it('saves one verified, independently mountable Sources file without filling the room cache', async () => {
    const { roomSource, recognizeCollection } = await import('../../view/collection-sources.ts');
    const { header, read } = (await manyCopiesLibrary(json))!.swarmItems()[0]!;
    const room = await roomLibrary([header], async () => read());
    await expect(roomSource.portable(header, read().fill(0))).rejects.toThrow('SHA-256');
    const data = await roomSource.portable(header, read());
    const saved = await recognizeCollection([new File([data], 'copy.json')], [], []);
    expect(saved?.summary).toBe('1 book · 2 reading paths');
    expect(room.swarmItems()).toEqual([]);
    expect(room.search('Three')).toEqual([]);
    expect((await manyCopiesLibrary(new TextDecoder().decode(data)))!.swarmItems()[0]!.header).toEqual(header);
  });

  it('reopens a maximum-size book with its paths without extending the ordinary Sources budget', async () => {
    const { roomSource, recognizeCollection } = await import('../../view/collection-sources.ts');
    const { MAX_ITEM_BYTES } = await import('../../view/swarm-protocol.ts');
    const full = { ...book, copyright: '' };
    full.copyright = 'x'.repeat(MAX_ITEM_BYTES - Buffer.byteLength(JSON.stringify(full)));
    const local = (await manyCopiesLibrary(JSON.stringify({ paths, books: [full] })))!;
    const { header, read } = local.swarmItems()[0]!;
    expect(header.bytes).toBe(MAX_ITEM_BYTES);
    const file = new File([await roomSource.portable(header, read())], 'saved.json');
    expect(file.size).toBeGreaterThan(MAX_ITEM_BYTES);
    expect((await recognizeCollection([file], [], []))?.summary).toBe('1 book · 2 reading paths');
    await expect(recognizeCollection([file, new File(['a'], 'extra.txt')], [], [])).rejects.toThrow('16 MiB');
    const ordinary = new File([' '.repeat(MAX_ITEM_BYTES), '{}'], 'notes.json');
    await expect(recognizeCollection([ordinary], [], [])).rejects.toThrow('16 MiB');
  });

  it('rejects invalid, oversized and conflicting catalog claims before any fetch', async () => {
    const local = (await manyCopiesLibrary(json))!;
    const [a, b] = local.swarmItems().map(item => item.header);
    const fetch = vi.fn(async () => new Uint8Array());
    expect(validateBookHeader({ ...a, paths: [...paths, paths[0]] })).toEqual(a);
    for (const patch of [{ id: 'spoof' }, { sha256: 'A'.repeat(64) }, { bytes: 0 }, { bytes: 1.5 },
      { bytes: 16 * 1024 * 1024 + 1 }, { title: ' ' }, { author: [] }, { year: Infinity }, { slug: 'a'.repeat(257) },
      { paths: [] }, { paths: [null] }, { paths: [{ ...paths[0], pages: ['hidden'] }] }, { chapters: book.chapters }]) {
      expect(() => validateBookHeader({ ...a, ...patch })).toThrow();
      await expect(roomLibrary([{ ...a, ...patch }], fetch)).rejects.toThrow();
    }
    await expect(roomLibrary([a], fetch, [], local.name)).rejects.toThrow();
    await expect(roomLibrary([a, a], fetch)).rejects.toThrow('Duplicate');
    await expect(roomLibrary([a, { ...b, paths: [{ id: 'first', title: 'Different' }] }], fetch)).rejects.toThrow('Conflicting');
    await expect(roomLibrary(Array(129).fill(a), fetch)).rejects.toThrow('oversized');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('borrows exact matches dynamically without borrowing grants or retaining a second cache', async () => {
    // @ts-expect-error Browser module.
    const { mountedCopy, mountLocalCollection, unmountLocalCollection, searchLocalCollections } = await import('../../view/backend.js');
    const local = (await manyCopiesLibrary(json))!;
    expect((await manyCopiesLibrary(` ${json}`))!.fingerprint).toBe(local.fingerprint);
    expect((await manyCopiesLibrary(json.replace('Three', 'Four')))!.fingerprint).not.toBe(local.fingerprint);
    const { header, read } = local.swarmItems()[0]!;
    const fetch = vi.fn(async () => read());
    const room = await roomLibrary([header], fetch, [], 'Room', undefined, mountedCopy);
    mountLocalCollection(room);
    try {
      const ref = room.search('symposium')[0]!.ref;
      expect(ref.remote).toBe(true);
      mountLocalCollection(local);
      expect(ref.remote).toBe(false);
      expect(searchLocalCollections('symposium')).toMatchObject([{ ref: { collection: local.name }, sources: ['Room', local.name] }]);
      expect(room.search('three')).toMatchObject([{ target: 'page-3' }]);
      expect((await ref.load()).sections).toBe((await local.search('symposium')[0]!.ref.load()).sections);
      expect(fetch).not.toHaveBeenCalled();
      expect(room.swarmItems()).toEqual([]);
      for (const patch of [{ title: 'Not Plato' }, { bytes: 1 }, { sha256: '0'.repeat(64) }, { paths: [paths[0]!] }]) {
        const other = await roomLibrary([{ ...header, ...patch }], fetch, [], 'Other', undefined, mountedCopy);
        expect(other.search('')[0]!.ref.remote).toBe(true);
      }
      unmountLocalCollection(local.name);
      expect(ref.remote).toBe(true);
      expect(room.search('three')).toEqual([]);
      await ref.load();
      mountLocalCollection(local);
      unmountLocalCollection(local.name);
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(room.swarmItems()).toHaveLength(1);
      expect(ref.remote).toBe(false);
    } finally {
      unmountLocalCollection(local.name);
      unmountLocalCollection(room.name);
    }
  });

  it('keeps failures out of search and seeding, and permits a clean retry', async () => {
    const { header, read } = (await manyCopiesLibrary(json))!.swarmItems()[0]!;
    const fetch = vi.fn(async () => read()).mockResolvedValueOnce(read().slice(1)).mockResolvedValueOnce(read().fill(0));
    const room = await roomLibrary([header], fetch);
    const { ref } = room.search('symposium')[0]!;
    for (const error of ['length', 'SHA-256']) {
      await expect(ref.load()).rejects.toThrow(error);
      expect(room.swarmItems()).toEqual([]);
      expect(room.search('<two>')).toEqual([]);
    }
    await ref.load();
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(room.swarmItems()).toHaveLength(1);
  });

  it('checks schema, advertised metadata, routes and edition even when the transfer hash is correct', async () => {
    const { header } = (await manyCopiesLibrary(json))!.swarmItems()[0]!;
    for (const [patch, error] of [[{ chapters: [] }, 'chapters'], [{ author: 'Another' }, 'metadata'],
      [{ title: 'Another' }, 'metadata'], [{ year: 2026 }, 'metadata'], [{ groups: ['first'] }, 'metadata'],
      [{ chapters: [{ title: 'Opening', pages: ['Different prose'] }] }, 'edition']] as const) {
      const bytes = new TextEncoder().encode(JSON.stringify({ ...book, ...patch }));
      const room = await roomLibrary([{ ...header, bytes: bytes.length, sha256: sha(bytes) }], async () => bytes);
      await expect(room.search('symposium')[0]!.ref.load()).rejects.toThrow(error);
      expect(room.search('Different prose')).toEqual([]);
      expect(room.swarmItems()).toEqual([]);
    }
  });
});

describe('portable library in the existing sky', () => {
  it('probes only adapter entry points, rejecting ambiguity, denied reads and broken or oversized folders', async () => {
    const { collectionSources, recognizeFolder } = await import('../../view/collection-sources.ts');
    const { zoneSource } = await import('../fixtures/time-zones.ts');
    const file = new File([json], 'library.json');
    const lookup = vi.fn(async (name: string) => name === file.name ? file : null);
    expect(await recognizeFolder(lookup, [])).toMatchObject({ filename: file.name, collection: { summary: '2 books · 2 reading paths' } });
    expect(lookup.mock.calls).toEqual([['SHA256SUMS'], ['SHA256SUMS.txt'], ['checksums.txt'], ['library.json']]);
    expect(await recognizeFolder(async () => null, [])).toBeNull();
    await expect(recognizeFolder(async () => { throw Error('denied'); }, [])).rejects.toThrow('denied');
    await expect(recognizeFolder(async n => n === file.name ? new File(['{}'], file.name) : null, [])).rejects.toThrow('not a supported collection');
    const oversized = new File([], file.name);
    Object.defineProperty(oversized, 'size', { value: 30 * 1024 * 1024 });
    const read = vi.spyOn(oversized, 'text');
    await expect(recognizeFolder(async n => n === file.name ? oversized : null, [])).rejects.toThrow('size limit');
    expect(read).not.toHaveBeenCalled();
    const zone = new File(['CH\t+4723+00832\tEurope/Zurich'], 'zone1970.tab');
    collectionSources.push({ ...zoneSource, entryPoints: [zone.name] });
    try {
      expect((await recognizeFolder(async n => n === zone.name ? zone : null, []))?.collection.name).toBe('Time zones');
      await expect(recognizeFolder(async n => n === zone.name ? zone : file, [])).rejects.toThrow('Multiple collections');
    } finally { collectionSources.pop(); }
  });

  it('lets an adapter reserve an entry before mixed drops or ordinary document imports', async () => {
    const { collectionSources, routesToSources, recognizeCollection } = await import('../../view/collection-sources.ts');
    const entry = new File(['bad'], 'INDEX'), extra = new File(['ignore'], 'other.bin');
    const read = vi.fn(async () => null);
    collectionSources.push({ extensions: [], standalone: file => file.name === 'INDEX', read });
    try {
      expect(routesToSources([extra, entry])).toBe(true);
      await expect(recognizeCollection([extra, entry], [], [])).rejects.toThrow('separately');
      expect(read).not.toHaveBeenCalled();
      await expect(recognizeCollection([entry], [], [])).rejects.toThrow('not a supported collection');
    } finally { collectionSources.pop(); }
  });

  it('recognizes a standalone collection, preserves validation and leaves ordinary batches alone', async () => {
    const { recognizeCollection } = await import('../../view/collection-sources.ts');
    const library = new File([json], 'renamed.JSON');
    const note = new File(['{"title":"notes"}'], 'notes.json');
    const car = new File([json], 'replay.car');
    const urls = ['https://fixture.test/page'];
    expect(await recognizeCollection([library], [], [])).toMatchObject({ name: 'Many Copies', summary: '2 books · 2 reading paths' });
    expect(await recognizeCollection([note, car, new File(['text'], 'note.txt')], urls, [])).toBeNull();
    await expect(recognizeCollection([note, library], [], [])).rejects.toThrow('separately');
    await expect(recognizeCollection([library], urls, [])).rejects.toThrow('separately');
    await expect(recognizeCollection([new File(['{"books":[],"paths":[]}'], 'bad.json')], [], [])).rejects.toThrow('nonempty');
  });

  it('counts documents once, projects only direct stars, shares reading progress and keeps the incoming route', async () => {
    const library = (await manyCopiesLibrary(json))!;
    expect(library).toMatchObject({ bookCount: 2, pathCount: 2, memberships: 3 });
    const root = await library.mount(workspace());
    expect(root).toMatchObject({ totalWorkspaceMints: 14, totalWorkspaceWireBytes: 99, mints: [],
      portals: [{ fullLabel: 'Many Copies', descendantCount: 2 }] });
    const collection = await library.mount(workspace(root.portals[0]!.childSpecs));
    expect(collection.mints).toEqual([]);
    expect(collection.portals.map(p => [p.fullLabel, p.descendantCount])).toEqual([[paths[0]!.title, 1], [paths[1]!.title, 2]]);
    const reader = createReadingSession();
    const frames = await Promise.all(collection.portals.map(p => library.mount(workspace(p.childSpecs))));
    expect(frames.map(f => f.totalActiveMints)).toEqual([1, 2]);
    expect(frames.map(f => f.portals)).toEqual([[], []]);
    const [first, second] = frames.map(f => f.mints[0]!);
    expect(first!.wireHex).toEqual(second!.wireHex);
    expect(first!.localC).toEqual(collection.portals[0]!.previewChildren![0]!.localCenter);
    expect(JSON.stringify(first)).not.toContain('<two>');
    const a = documentForMint(first), b = documentForMint(second);
    expect(a.id).toBe(b.id);
    expect(a.route).not.toBe(b.route);
    const page = await reader.open(a);
    expect(page.sections.map((s: { label: string }) => s.label)).toEqual(['Page 1', 'Page 2', 'Page 3']);
    expect(windowHtml(page, await reader.window('page-2'))).toContain('&lt;two&gt;');
    reader.cancel();
    const resumed = await reader.open(b);
    expect(resumed.target).toBe('page-2');
    expect(resumed.sections).toBe(page.sections);
    expect(resumed.doc.location.baseSpecs).toEqual(collection.portals[1]!.childSpecs);
    expect(reader.back()).toEqual({ ref: a, target: 'page-2' });
  });

  it('finds one edition across paths, prefers the current route, and targets chapter and page hits', async () => {
    const library = (await manyCopiesLibrary(json))!;
    const root = await library.mount(workspace());
    const paths = await library.mount(workspace(root.portals[0]!.childSpecs));
    const scope = paths.portals[0]!.childSpecs, preferred = paths.portals[1]!.childSpecs;
    const all = library.search('PLATO');
    expect(all.map(h => h.ref.title)).toEqual(['The Symposium', 'Other']);
    expect(library.search('plato', { scope, preferred })).toMatchObject([{ ref: { route: 'first' } }]);
    expect(library.search('sympos', { preferred })).toMatchObject([{ ref: { route: 'second', id: all[0]!.ref.id } }]);
    expect(library.search('later', { scope })).toMatchObject([{ target: 'page-3' }]);
    const wrapped = (await manyCopiesLibrary(json.replace('Three', 'Three\\nwords here')))!;
    expect(wrapped.search('three words', { scope })).toMatchObject([{ target: 'page-3' }]);
    const hit = library.search('<TWO>', { preferred, documentId: all[0]!.ref.id });
    expect(hit).toMatchObject([{ target: 'page-2', snippet: '<two>', ref: { route: 'second' } }]);
    const reader = createReadingSession();
    const page = await reader.open(hit[0]!.ref, hit[0]!.target);
    expect(page.doc.location.baseSpecs).toEqual(preferred);
    await reader.window(page.target);
    expect((await reader.open(all[0]!.ref)).target).toBe('page-2');
    reader.forgetCollection(library.name);
    expect(reader.current).toBeNull();
    expect(reader.canGoBack).toBe(false);
  });

  it('leaves ordinary documents alone and rejects broken libraries before mounting', async () => {
    expect(await manyCopiesLibrary('{"hello":"world"}')).toBeNull();
    expect(await manyCopiesLibrary('plain text')).toBeNull();
    for (const books of [[book, book], [{ ...book, groups: ['missing'] }],
      [{ ...book, chapters: [{ title: 'Bad', pages: [null] }] }]]) {
      await expect(manyCopiesLibrary(JSON.stringify({ paths, books }))).rejects.toThrow();
    }
  });

  it('reapplies one tab mount to fresh frames and nested peer responses without sending book text', async () => {
    // @ts-expect-error Plain JS transport adapter.
    const { backend, mountLocalCollection } = await import('../../view/backend.js');
    const library = await manyCopiesLibrary(json);
    mountLocalCollection(library);
    mountLocalCollection(library);
    const remote = { ...workspace(), enrichedSpecs: [], civicEdges: ['edge'],
      portals: [{ key: 'uk', fullLabel: 'uk' }, { key: 'source', fullLabel: 'source' }] };
    const request = vi.fn(async (url: string, _opts: unknown) => Response.json(url === '/api/frame' ? remote : { frame: remote }));
    vi.stubGlobal('fetch', request);
    const frame = await backend.frame({ baseSpecs: [] });
    expect(frame.portals.map((p: { fullLabel: string }) => p.fullLabel)).toEqual(['uk', 'source', 'Many Copies']);
    expect(frame.totalWorkspaceMints).toBe(14);
    expect((await backend.dagSyncPull({ baseSpecs: [] })).frame).toEqual(frame);
    expect(JSON.stringify(request.mock.calls)).not.toContain('Symposium');
  });

  it('builds clickable grouped outlines beyond 250 pages, syncs focus, and links Project Gutenberg & Many Copies sources', async () => {
    const bigBook = {
      slug: 'epic',
      title: 'Big Epic',
      author: 'Homer',
      year: -750,
      source: 'Project Gutenberg',
      source_id: 1727,
      copyright: 'Public domain',
      groups: ['first'],
      chapters: Array.from({ length: 12 }, (_, ci) => ({
        title: `Book ${ci + 1}`,
        pages: Array.from({ length: 25 }, (__, pi) => `Chapter ${ci + 1} page ${pi + 1} opening line.`),
      })),
    };
    const library = (await manyCopiesLibrary(JSON.stringify({ paths, books: [bigBook] })))!;
    const root = await library.mount(workspace());
    const col = await library.mount(workspace(root.portals[0]!.childSpecs));
    const pathFrame = await library.mount(workspace(col.portals[0]!.childSpecs));
    const ref = documentForMint(pathFrame.mints[0]!);
    const reader = createReadingSession();
    const page = await reader.open(ref);

    // 300 pages across 12 chapters — all 12 chapter buttons must be present (no 250-item truncation).
    expect(page.sections).toHaveLength(300);
    const outline = outlineHtml(page, '');
    expect(outline).toContain('data-group="Chapter 12 · Book 12"');
    expect(outline).toContain('data-uri="page-276"');
    expect(outline).toContain('Chapter 1 page 1 opening line.');

    // Focus updates reading position cleanly without re-windowing.
    expect(reader.focus('page-276')).toBe('page-276');
    const afterFocus = outlineHtml(page, '');
    expect(afterFocus).toContain('class="civic-outline-item active" data-uri="page-276"');
    expect(outlineHtml(page, '', new Set())).not.toContain('civic-outline-item active');

    // External source links are rendered safely for both header and provenance.
    expect(headerLinksHtml(page.doc)).toContain('https://www.gutenberg.org/ebooks/1727');
    expect(headerLinksHtml(page.doc)).toContain('https://manycopies.org');
    const prov = provenanceHtml(page.doc);
    expect(prov).toContain('https://www.gutenberg.org/ebooks/1727');
    expect(prov).toContain('https://manycopies.org');
  });
});
