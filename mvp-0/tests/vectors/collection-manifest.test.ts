import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { collectionCoverage } from '../../view/collection-coverage.ts';
import { MAX_MANIFEST_BYTES, parseManifest, wholeFileLayout } from '../../view/collection-manifest.ts';
import { manifestCollection } from '../../view/manifest-sky.ts';
import { recognizeCollection, recognizeFolder, routesToSources } from '../../view/collection-sources.ts';
import { renderBaseDirectoryHtml } from '../../view/pointer-utils.js';
import type { CollectionFrame } from '../../view/collection-sky.ts';

const h = 'a'.repeat(64);
const sums = (text: string, name = 'SHA256SUMS') => new File([text], name);
const torrent = (raw: string) => new File([Buffer.from(raw, 'latin1')], 'sample.TORRENT');
const row = (parts: string, n: number) => `d6:lengthi${n}e4:pathl${parts}ee`;
const files = row('1:Z', 3) + row('1:E', 0) + row('1:a1:B', 6);
const info = `d5:filesl${files}e4:name1:X12:piece lengthi4e6:pieces60:${'\xff'.repeat(20)}${'\0'.repeat(20)}${'c'.repeat(20)}e`;
const raw = `d8:announce14:https://unused4:info${info}e`;
const empty: CollectionFrame = { enrichedActiveBases: [], portals: [], mints: [], containers: [],
  totalActiveMints: 0, totalWorkspaceMints: 0, totalWorkspaceWireBytes: 0 };

describe('metadata-only references', () => {
  it('retains the encoded info, binary piece hashes, order, empty file and short tail without contacting a tracker', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(Error('unexpected request'));
    try {
      const m = await parseManifest(torrent(raw));
      if (m.kind !== 'v1') throw Error('Expected v1');
      expect(Buffer.from(m.infoBytes).toString('latin1')).toBe(info);
      expect(m.fingerprint).toBe(createHash('sha256').update(raw, 'latin1').digest('hex'));
      expect(m.inventory.map(x => x.id)).toEqual(['Z', 'E', 'a/B']);
      expect(m.units).toEqual([[{ id: 'Z', offset: 0, length: 3 }, { id: 'a/B', offset: 0, length: 1 }],
        [{ id: 'a/B', offset: 1, length: 4 }], [{ id: 'a/B', offset: 5, length: 1 }]]);
      expect([m.sha1(0), m.sha1(1), m.sha1(2)]).toEqual(['ff'.repeat(20), '00'.repeat(20), '63'.repeat(20)]);
      const c = collectionCoverage(m.inventory, m.units, { present: [m.units[0]![0]!] });
      expect(c.plan(['Z']).missingBytes).toBe(1);
      expect(c.objects.get('E')?.complete).toBe(false);
      const source = manifestCollection(m, []);
      const hits = source.search('piece 0');
      expect(hits.map(hit => hit.ref.title)).toEqual(['Z', 'a/B']);
      const doc = await hits[0]!.ref.load();
      expect((await doc.sections[0]!.read()).text).toContain('1 B from neighboring files');
      expect((await doc.sections[1]!.read()).text).toContain('a/B [0, 1)');
      expect((await source.search('E')[0]!.ref.load()).sections).toHaveLength(1);
      expect(await recognizeCollection([torrent(raw)], [], [])).toMatchObject({ summary: source.summary });
      expect(source).not.toHaveProperty('swarmItems');
      expect(fetch).not.toHaveBeenCalled();
    } finally { fetch.mockRestore(); }
  });

  it('rejects broken, ambiguous, unsupported or oversized inputs before any ordinary import', async () => {
    for (const bad of [raw + 'x', raw.slice(0, -1), raw.replace('i4e', 'i04e'), raw.replace('i4e', 'i0e'),
      raw.replace('i4e', 'i5e'), raw.replace('i4e', 'i9007199254740992e'), raw.replace('i3e', 'i-1e'),
      raw.replace('1:Z', '2:..'), raw.replace('1:Z', '3:a/b'), raw.replace('1:Z', '1:\xff'), raw.replace('1:Z', '1:E'),
      raw.replace('1:Z', '1:a'), raw.replace('4:name', '12:meta versioni2e4:name'), raw.replace('4:name', '4:name1:X4:name'),
      raw.replace('6:length', '4:attr1:p6:length'), raw.replace('5:filesl' + files + 'e', '6:lengthi9e'),
      'd4:info' + 'l'.repeat(40) + 'e'.repeat(41)]) {
      await expect(recognizeCollection([torrent(bad)], [], [])).rejects.toThrow();
    }
    const huge = torrent(raw);
    Object.defineProperty(huge, 'size', { value: MAX_MANIFEST_BYTES + 1 });
    const read = vi.spyOn(huge, 'arrayBuffer');
    await expect(recognizeCollection([huge], [], [])).rejects.toThrow('16 MiB');
    expect(read).not.toHaveBeenCalled();
  });

  it('preserves GNU modes, BSD and tagged paths without inventing a byte size or collapsing equal bodies', async () => {
    const file = sums(`# comment\r\n${h}  *literal\r\n${h} *binary\nSHA256 (dir/π) = ${h.toUpperCase()}\nsha256:${h} tagged`);
    const m = await parseManifest(file);
    expect(m.inventory.map(x => x.id)).toEqual(['*literal', 'binary', 'dir/π', 'tagged']);
    expect(m.inventory.every(x => x.bytes === null)).toBe(true);
    const bound = wholeFileLayout('binary', 0);
    expect(collectionCoverage(bound.inventory, bound.units).objects.get('binary')?.complete).toBe(false);
    expect(collectionCoverage(bound.inventory, bound.units, { matched: [0] }).objects.get('binary')?.complete).toBe(true);
    const found = await recognizeFolder(async n => n === file.name ? file : null, []);
    expect(found?.collection.summary).toContain('4 files');
    const source = manifestCollection(m, []);
    const refs = source.search('').map(hit => hit.ref);
    expect(new Set(refs.map(r => r.id)).size).toBe(4);
    expect((await (await refs[2]!.load()).sections[0]!.read()).text).toContain(h);
    const changed = manifestCollection(await parseManifest(sums(`${h}  *literal`)), []);
    expect(changed.search('')[0]!.ref.id).not.toBe(refs[0]!.id);
    expect(changed.name).not.toBe(source.name);
  });

  it('never silently drops a bad line, unnamed digest, duplicate or mixed selection', async () => {
    for (const suffix of ['bad', `sha256:${h}`, `${h}  a`, `${h}  a/b`, `${h}  ../x`, `${h}  /x`, `${h}  C:\\x`, `${h}  x `]) {
      await expect(recognizeCollection([sums(`${h}  a\n${suffix}`, 'test.sha256')], [], [])).rejects.toThrow();
    }
    const other = new File(['body'], 'unknown.bin');
    for (const file of [torrent(raw), sums(`${h}  x`)]) {
      expect(routesToSources([file, other])).toBe(true);
      const read = vi.spyOn(file, 'arrayBuffer');
      await expect(recognizeCollection([other, file], [], [])).rejects.toThrow('separately');
      await expect(recognizeCollection([file], ['https://unused'], [])).rejects.toThrow('separately');
      expect(read).not.toHaveBeenCalled();
    }
    expect(routesToSources([other])).toBe(false);
    await expect(recognizeFolder(async n => n === 'library.json' || n === 'SHA256SUMS' ? sums('', n) : null, [])).rejects.toThrow('Multiple');
  });

  it('reaches the last file beyond the preview and projection limits via directory, search and inspector', async () => {
    const file = sums(Array.from({ length: 301 }, (_, i) => `${h}  f-${i}`).join('\n'));
    const source = manifestCollection(await parseManifest(file), []);
    let frame = await source.mount(empty);
    expect(frame.portals[0]?.descendantCount).toBe(301);
    while (frame.portals.length) {
      const portal = frame.portals.at(-1)!;
      frame = await source.mount({ ...empty, enrichedActiveBases: portal.childSpecs });
    }
    expect(frame.mints.map(m => m.label)).toEqual(['f-300']);
    const hits = source.search('f-', { scope: frame.enrichedActiveBases });
    expect(hits).toHaveLength(1);
    expect(frame.mints[0]).toMatchObject({ structuredDocument: { id: hits[0]!.ref.id, badge: 'UNCHECKED' } });
    expect(renderBaseDirectoryHtml([], [hits[0]!.ref])).toContain('Inspect reference');
    expect(source.search('f-300')[0]!.ref.title).toBe('f-300');
    expect(source.search('', { limit: 400 })).toHaveLength(301);
  });
});
