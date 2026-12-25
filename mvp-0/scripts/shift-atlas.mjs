// 12F.2: derive replay pins from verified indexes, never from a resolver receipt.
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { check, inventoryIndex, sha256 } from '../civic/atlas-inventory.ts';
import { CivicAtlasSession } from '../civic/atlas-reader.ts';
import { canonicalJson } from '../storage/cid-codec.ts';

export const within = (base, path) => !relative(base, path).split(sep).includes('..');
export const limits = { cachedShards:3, maxCarBytes:134217728 };

export function pinnedAtlas(atlas, pins) {
  function read(file, digest, size) {
    const path = realpathSync(join(atlas, file));
    check(within(atlas, path), 'outside_atlas');
    const stat = statSync(path);
    check(stat.isFile() && stat.size <= limits.maxCarBytes, 'invalid_file_or_size');
    if (size !== undefined) check(size === stat.size, 'length_mismatch');
    const bytes = readFileSync(path);
    check(sha256(bytes) === digest, 'sha256_mismatch');
    return bytes;
  }
  check(pins.type === 'aesa-atlas-pins-v1', 'invalid_pins');
  const catalog = JSON.parse(read('atlas-catalog.json', pins.catalogSha256));
  check(catalog.version === 1 && canonicalJson(catalog.corpora.map(c => c.corpusId).sort()) ===
    canonicalJson(Object.keys(pins.manifestSha256).sort()), 'catalog_membership');
  const corpora = new Map(), slices = new Map(), acts = new Map();
  const stats = { loads:0, hits:0, evictions:0, indexLoads:0 };
  const inventory = [];
  for (const { corpusId, type, manifestPath } of catalog.corpora) {
    const m = JSON.parse(read(manifestPath, pins.manifestSha256[corpusId]));
    check(m.corpusId === corpusId && m.version === 1 && m.jurisdiction === 'uk' && !corpora.has(type), 'manifest_binding');
    const base = dirname(manifestPath);
    const indexBytes = () => read(join(base, m.indexCarFilename), m.indexCarSha256, m.indexCarBytes);
    const { index, pdfOnlyActs } = inventoryIndex(indexBytes(), m);
    inventory.push({ corpusId, root:m.rootSnapshotCid, acts:index.acts.length, pdfOnlyActs, slices:index.slices });
    // Only index-only sessions live for the run. Search the same L0 postings
    // on every fallback; never let the corpus cache retain a hydrated shard.
    let baseSession;
    const open = async () => {
      if (!baseSession) {
        const session = await CivicAtlasSession.fromIndexCarBytes(indexBytes(), { verifyHashes:true });
        check(session.rootSnapshotCid === m.rootSnapshotCid && session.index.corpusId === corpusId, 'index_binding');
        baseSession = session;
        stats.indexLoads++;
      }
      return baseSession;
    };
    corpora.set(type, open);
    for (const s of index.slices) {
      check(!slices.has(s.sliceId), 'ambiguous_slice_id');
      slices.set(s.sliceId, { root:s.rootSnapshotCid, open, bytes:() => read(join(base, s.filename), s.carSha256, s.carBytes) });
    }
    for (const act of index.acts) {
      check(!acts.has(act.idPath), 'ambiguous_act_id');
      acts.set(act.idPath, act.sliceId);
    }
  }

  // One session per shard: dropping a cache entry also drops its L1 and block maps.
  // A resolver may still hold references to its current case until it returns.
  const cache = new Map();
  async function load(sliceId) {
    const slice = slices.get(sliceId);
    check(slice, 'unknown_slice');
    let session = cache.get(sliceId);
    if (session) {
      cache.delete(sliceId);
      stats.hits++;
    } else {
      if (cache.size === limits.cachedShards) {
        cache.delete(cache.keys().next().value);
        stats.evictions++;
      }
      session = (await slice.open()).forkIndex();
      await session.loadSliceCarBytes(sliceId, slice.bytes(), { verifyHashes:true });
      stats.loads++;
    }
    cache.set(sliceId, session);
    return session;
  }
  const loader = {
    async resolveActSession(id) {
      const slice = acts.get(id);
      return slice ? load(slice) : null;
    },
    async searchCandidateInstruments(query, limit = 5) {
      const hits = [];
      for (const open of corpora.values()) {
        const session = await open();
        for (const { act } of session.searchActs(query, { xmlOnly:true, limit })) {
          hits.push({ idPath:act.idPath, title:act.title, corpusId:session.index.corpusId });
          if (hits.length === limit) return hits;
        }
      }
      return hits;
    },
  };
  const roots = Object.fromEntries(Array.from(slices, ([id, slice]) => [id, slice.root]));
  return { load, loader, roots, stats, inventory };
}
