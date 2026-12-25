// 12F.4: the inventory is an independently pinned denominator, not a list
// from which a worker can silently omit a difficult shard.
import { check, sha256 } from '../civic/atlas-inventory.ts';
import { canonicalJson } from '../storage/cid-codec.ts';

export function inventoryScope(atlas, bytes, digest) {
  check(sha256(bytes) === digest, 'inventory_digest');
  const ledger = JSON.parse(bytes);
  check(ledger.type === 'aesa-atlas-coverage-v1' && ledger.complete && !ledger.discrepancies &&
    ledger.rows.every(r => r.status === 'complete'), 'incomplete_inventory');
  const slices = ledger.rows.filter(r => r.unit === 'slice');
  const byId = new Map(slices.map(r => [r.sliceId, r]));
  const corpora = ledger.rows.filter(r => r.unit === 'corpus');
  check(corpora.length === atlas.inventory.length && ledger.indexedCorpora === corpora.length &&
    byId.size === slices.length && slices.length === Object.keys(atlas.roots).length &&
    ledger.scheduledSlices === slices.length, 'inventory_membership');
  const totals = { acts:0, pdfOnlyActs:0, xmlActs:0, slices:0, sections:0 };
  for (const corpus of atlas.inventory) {
    const row = corpora.find(r => r.corpusId === corpus.corpusId);
    check(row?.root === corpus.root, 'inventory_corpus_root');
    const actual = { acts:corpus.acts, pdfOnlyActs:corpus.pdfOnlyActs, xmlActs:0, slices:corpus.slices.length, sections:0 };
    for (const s of corpus.slices) {
      const r = byId.get(s.sliceId);
      check(r?.corpusId === corpus.corpusId && r.root === s.rootSnapshotCid && r.sha256 === s.carSha256 &&
        r.sections === s.sectionCount && r.xmlActs === s.actCount, 'inventory_slice_binding');
      actual.xmlActs += s.actCount;
      actual.sections += s.sectionCount;
    }
    for (const k of Object.keys(actual)) {
      check(row.measured[k] === actual[k], 'inventory_corpus_total');
      totals[k] += actual[k];
    }
  }
  for (const k of Object.keys(totals)) check(ledger.measured[k] === totals[k], 'inventory_total');
  return byId;
}

export function checkProbe(summary, expected) {
  const c = summary.counts;
  check(summary.rootSnapshotCid === expected.root && summary.corpusId === expected.corpusId &&
    c.xmlActs === expected.xmlActs && c.indexedSectionsInSlice === expected.sections &&
    c.nonSection === expected.kinds.schedule + expected.kinds.prelims, 'probe_inventory_mismatch');
  check(!c.invalidSectionAddress && !c.missingSectionBlock, 'invalid_section');
  check(Object.values(c).every(v => Number.isSafeInteger(v) && v >= 0) &&
    c.nonSection + c.ambiguousSections + c.tooShort + c.tooLong + c.eligibleQueries === expected.sections &&
    c.eligibleQueries === c.noExternalHit + c.externalNotMutual + 2 * c.mutualPairs &&
    c.mutualPairs === c.excludedByDirectCitation + c.uncitedMutualPairs &&
    c.uncitedMutualPairs === c.withBothEnacted + c.pairsWithoutBothEnacted &&
    c.uncitedMutualPairs === c.emittedPairs + c.droppedPairsByBudget &&
    c.withSharedDelta <= c.withBothEnacted && c.withSharedFNoteTarget <= c.withSharedDelta &&
    c.sharedDeltaLocalOnly <= c.withSharedFNoteTarget && c.eligibleWithoutEnacted <= c.eligibleQueries &&
    c.actsWithoutEnacted <= c.xmlActs && (summary.truncated || (c.withSharedDelta === c.emittedInquiries + c.sharedDeltaLocalOnly &&
    !c.droppedPairsByBudget && !c.droppedInquiriesByBudget)), 'unexplained_probe_counts');
}

// Keep one minimum hash per stratum. Taking the minimum a second time over
// slices gives exactly the same selection as one pass over the whole corpus.
export function sampler(seed, sliceId, corpusId) {
  const picks = new Map();
  let count = 0;
  function observe(row) {
    const decade = Math.floor(row.year / 10) * 10;
    const key = `${corpusId}:${decade}:${row.disposition}`;
    const rank = sha256(canonicalJson([seed, sliceId, row.canonicalUri, row.sectionBlockCid]));
    const prior = picks.get(key);
    if (!prior || rank < prior.rank) picks.set(key, { key, rank, sliceId, corpusId, decade, ...row });
    count++;
  }
  return { observe, finish(expected) {
    check(count === expected, 'unsampled_references');
    return [...picks.values()].sort((a,b) => a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0);
  } };
}
