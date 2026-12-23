import { describe, expect, it } from 'vitest';
import { bytesFromWord } from '../../core/codec/index.ts';
import { deserializeMint, verifyMintGroove } from '../../core/record/index.ts';
import { computeCidV1, encodeDagJsonBlock } from '../../storage/cid.ts';
import { WitnessDagStore } from '../../storage/dag.ts';
import { fetchAndStoreUrlSnapshot, loadMediaContent, storeMediaPayload } from '../../storage/media.ts';
import { BrowserWitnessDagStore, encodeCarV1Sync } from '../../view/browser-store.ts';
import { recordDigest } from '../../view/constellation.ts';
import { SkyArchives } from '../../view/sky-archive.ts';
import { fetchSkyDocument, ingestSkyBatch, type SkyBatch } from '../../view/sky-ingest.ts';

const utf8 = (text: string) => new TextEncoder().encode(text);
const url = (path: string) => `https://fixture.test/${path}`;
function fixture(pages: Record<string, [string, string, string?]> = {}) {
  const store = new WitnessDagStore({ storeDir: null });
  const calls: string[] = [];
  const io = {
    putBlock: (cid: string, bytes: Uint8Array) => store.putRawBlock(cid, bytes),
    async fetchUrl(target: string) {
      calls.push(target);
      const { manifestCid } = await fetchAndStoreUrlSnapshot(store, target, { fetchFn: async () => {
        const page = pages[target];
        if (!page) return new Response(null, { status: 404 });
        const response = new Response(page[0], { headers: { 'content-type': page[1] } });
        if (page[2]) Object.defineProperty(response, 'url', { value: page[2] });
        return response;
      } });
      return { manifestCid, ...loadMediaContent(store, manifestCid)! };
    },
  };
  return { store, io, calls };
}

describe('Shared sky ingestion', () => {
  it('seals only verified stars, progress packets, links and explicit failures, then replays a CAR offline', async () => {
    const json = encodeDagJsonBlock({ title: 'Note', url: url('a') });
    const html = `<title>A &amp; B</title><link href='/canonical' rel='canonical'><h2>Heading <em>one</em></h2>
      <a href='b#section'>B</a><a href='/missing'>missing</a> ${json.cid}
      <script>evil(); <a href='/never'>trap</a></script><!-- <a href="/hidden"> -->`;
    const { store, io, calls } = fixture({
      [url('a')]: [html, 'text/html', url('docs/a')],
      [url('docs/b')]: ['{"title":"B","nested":[{"$ref":"/a"}]}', 'application/json'],
      [url('canonical')]: ['irrelevant', 'text/plain'],
    });
    const progress: SkyBatch[] = [];
    const batch = await ingestSkyBatch({ urls: [url('a'), url('docs/b'), url('canonical'), url('bad'), 'file:///no'],
      files: [{ name: 'note.json', bytes: json.bytes }], workspace: 'Demo' }, io, packet => progress.push(packet));
    expect(calls).toHaveLength(4);
    expect(progress).toHaveLength(6);
    expect(progress.every(packet => packet.rootCid === null && packet.nodes.length === Object.keys(packet.landings).length)).toBe(true);
    expect(progress.map(p => p.nodes.length + p.failures.length)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(batch.failures.map(f => f.source)).toEqual([url('bad'), 'file:///no']);
    const a = batch.nodes.find(n => n.label === 'A & B')!, b = batch.nodes.find(n => n.label === 'B')!;
    expect(a.meta).toMatchObject({ headings: ['Heading one'], finalUrl: url('docs/a'), canonicalUrl: url('canonical'),
      outbound: [json.cid, url('docs/b'), url('missing')].sort(), manifestCid: a.cid, contentType: 'text/html' });
    expect(a.meta!.excerpt).not.toContain('evil');
    expect(loadMediaContent(store, a.cid)!.bytes).toEqual(utf8(html));
    expect(batch.unresolved).toEqual([{ from: a.cid, to: url('missing'), kind: 'citation' }]);
    expect(batch.edges.filter(e => e.kind === 'citation')).toHaveLength(4);
    for (const [from, to] of [[a.cid, b.cid], [b.cid, a.cid], [a.cid, json.cid], [json.cid, a.cid]]) {
      expect(batch.edges).toContainEqual({ from, to, kind: 'citation' });
    }
    const root = batch.nodes.find(n => n.cid === batch.rootCid)!;
    expect(root.members).toHaveLength(4);
    expect(root.record).toMatchObject({ workspace: 'Demo', failures: batch.failures, metadata: { [a.cid]: a.meta } });
    expect(batch.edges.filter(e => e.kind === 'membership' && e.from === root.cid)).toHaveLength(4);
    for (const node of batch.nodes) {
      expect(encodeDagJsonBlock(node.record).cid).toBe(node.cid);
      const mint = deserializeMint(Buffer.from(batch.landings[node.cid]!.wireHex, 'hex'));
      expect(verifyMintGroove(mint).consistent).toBe(true);
      expect(bytesFromWord(mint.place.modelWord)).toEqual(recordDigest(node.cid));
    }
    expect(batch.blockCids).toHaveLength(8);
    const car = encodeCarV1Sync([root.cid], batch.blockCids.map(cid => ({ cid, bytes: store.getRawBlock(cid)! })));
    const offline = fixture();
    const replay = await ingestSkyBatch({ urls: [], files: [{ name: 'demo.car', bytes: car }] }, offline.io);
    expect(offline.calls).toHaveLength(0);
    expect(replay.rootCid).toBe(batch.rootCid);
    expect(replay.failures).toEqual(batch.failures);
    expect(replay.edges).toEqual(batch.edges);
    expect(replay.landings).toEqual(batch.landings);
    expect(replay.blockCids).toEqual(batch.blockCids);
    const mixed = await ingestSkyBatch({ urls: [], files: [{ name: 'demo.car', bytes: car },
      { name: 'annotation.txt', bytes: utf8('A new inquiry') }] }, offline.io);
    expect(mixed.rootCid).not.toBe(batch.rootCid);
    expect(mixed.nodes.find(n => n.cid === mixed.rootCid)!.members).toContain(batch.rootCid);
  });

  it('leaves revision ambiguity unresolved and respects extraction opt-out', async () => {
    const { io } = fixture({ [url('src')]: ['<a href="/paper">read</a>', 'text/html'],
      [url('a')]: ['one', 'text/plain', url('paper')], [url('b')]: ['two', 'text/plain', url('paper')] });
    const request = { urls: [url('src'), url('a'), url('b')], files: [{ name: 'note.md', bytes: utf8(`# Heading\n${url('paper')}`) }] };
    const batch = await ingestSkyBatch(request, io);
    expect(batch.unresolved.map(e => e.to)).toEqual([url('paper'), url('paper')]);
    expect(batch.edges.some(e => e.kind === 'citation')).toBe(false);
    expect(batch.nodes.some(n => n.label === 'Heading')).toBe(true);
    expect((await ingestSkyBatch({ ...request, extractLinks: false }, io)).unresolved).toEqual([]);
  });

  it('preserves typed DAG relationships, deduplicates stars and never lands corrupt or unsupported files', async () => {
    const { io, store } = fixture();
    const raw = utf8('payload'), rawCid = computeCidV1(raw);
    const fact = encodeDagJsonBlock({ title: 'Fact' }), claim = encodeDagJsonBlock({ sources: [fact.cid] });
    const car = encodeCarV1Sync([claim.cid], [claim, fact, { cid: rawCid, bytes: raw }]);
    const damaged = car.slice();
    damaged[damaged.length - 1] = 0;
    const files = [{ name: 'bad.car', bytes: damaged }, { name: 'bad.json', bytes: utf8('{') },
      { name: 'bad.exe', bytes: raw }, { name: 'absent.car', bytes: encodeCarV1Sync([claim.cid], [fact]) },
      { name: 'report.car', bytes: car }, { name: 'fact.json', bytes: fact.bytes }, { name: 'quote.txt', bytes: utf8(fact.cid) }];
    const batch = await ingestSkyBatch({ urls: [], files }, io);
    expect(batch.failures.map(f => f.source)).toEqual(files.slice(0, 4).map(f => f.name));
    expect(batch.nodes).toHaveLength(4);
    expect(batch.edges).toContainEqual({ from: claim.cid, to: fact.cid, kind: 'causal' });
    expect(batch.edges.filter(e => e.kind === 'citation')).toHaveLength(1);
    expect(batch.blockCids).toContain(rawCid);
    expect(store.getRawBlock(rawCid)).toEqual(raw);
    expect(batch.landings[rawCid]).toBeUndefined();
  });

  it('bounds fetches, rejects invalid batches and retains only the receipt when all sources fail', async () => {
    const { io } = fixture({ [url('changed')]: ['a', 'text/plain'] });
    let active = 0, peak = 0;
    const urls = Array.from({ length: 9 }, (_, i) => url(String(i)));
    const batch = await ingestSkyBatch({ urls }, { ...io, async fetchUrl() {
      peak = Math.max(peak, ++active);
      await Promise.resolve();
      active--;
      throw new Error('cors_blocked or network error');
    } });
    expect(peak).toBe(4);
    expect(batch.failures).toHaveLength(9);
    expect(batch.nodes).toHaveLength(1);
    expect(batch.nodes[0]!.members).toEqual([]);
    const changed = await ingestSkyBatch({ urls: [url('changed')] }, { ...io, async fetchUrl(target) {
      return { ...await io.fetchUrl(target), bytes: utf8('b') };
    } });
    expect(changed.failures[0]!.error).toMatch(/SHA-256/);
    expect(changed.blockCids).toEqual([changed.rootCid]);
    const invalid = await ingestSkyBatch({ urls: ['https://user:secret@fixture.test/'],
      files: [{ name: 'overflow.json', bytes: utf8('{"n":1e500}') }] }, io);
    expect(invalid.failures).toHaveLength(2);
    expect(JSON.stringify(invalid)).not.toContain('secret');
    await expect(ingestSkyBatch({ urls: [] }, io)).rejects.toThrow(/sources/);
    await expect(ingestSkyBatch({ urls: Array(33).fill(url('a')) }, io)).rejects.toThrow(/sources/);
  });

  it('seals identical packets in the Node and browser stores for the same snapshot', async () => {
    const doc = await fetchSkyDocument(url('sample'), { fetchFn: async () => new Response('x'.repeat(300000), {
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    }) });
    const node = fixture(), worker = new BrowserWitnessDagStore();
    const request = { urls: [url('sample')], workspace: 'sample' };
    const a = await ingestSkyBatch(request, { ...node.io, async fetchUrl() {
      return { ...storeMediaPayload(node.store, doc), bytes: doc.bytes };
    } });
    const b = await ingestSkyBatch(request, {
      putBlock: (cid, bytes) => worker.putVerifiedBlock(cid, bytes),
      async fetchUrl() { return { ...await worker.storeMediaPayload(doc), bytes: doc.bytes }; },
    });
    expect(a.failures).toEqual([]);
    expect(a.blockCids).toHaveLength(4);
    expect(b).toEqual(a);
  });

  it('reopens a full-size payload plus CAR framing, and reports sources beyond the combined budget', async () => {
    const { io, store } = fixture();
    const bytes = new Uint8Array(16 * 1024 * 1024);
    for (let i = 0; i < 64; i++) bytes[i * 256 * 1024] = i;
    const doc = await fetchSkyDocument(url('full'), { maxBytes: bytes.length, fetchFn: async () => new Response(bytes) });
    const full = { ...storeMediaPayload(store, doc), bytes: doc.bytes };
    const archives = new SkyArchives();
    const batch = await ingestSkyBatch({ urls: [url('full')] }, { ...io, async fetchUrl() { return full; } });
    archives.remember(batch);
    const car = archives.export(batch.rootCid!, cid => store.getRawBlock(cid));
    expect(car.length).toBeGreaterThan(bytes.length);
    const replay = await ingestSkyBatch({ urls: [], files: [{ name: 'full.car', bytes: car }] }, io);
    expect(replay.rootCid).toBe(batch.rootCid);
    const extra = await fetchSkyDocument(url('extra'), { fetchFn: async () => new Response('x') });
    const both = await ingestSkyBatch({ urls: [url('full'), url('extra')] }, { ...io, async fetchUrl(target) {
      return target === url('full') ? full : { ...storeMediaPayload(store, extra), bytes: extra.bytes };
    } });
    expect(both.failures).toHaveLength(1);
    expect(both.failures[0]!.error).toMatch(/Combined URL payloads/);
    expect(both.nodes).toHaveLength(2);
  });

  it('enforces streaming size and timeout limits without buffering a whole response', async () => {
    const response = new Response('12345');
    Object.defineProperty(response, 'arrayBuffer', { value: () => { throw new Error('unexpected buffering'); } });
    await expect(fetchSkyDocument(url('a'), { fetchFn: async () => response, maxBytes: 4 })).rejects.toThrow(/byte cap/);
    await expect(fetchSkyDocument(url('a'), { timeoutMs: 5, fetchFn: (_, options) => new Promise((_, reject) => {
      options!.signal!.addEventListener('abort', () => reject(new Error('aborted')));
    }) })).rejects.toThrow(/timed out/);
  });
});
