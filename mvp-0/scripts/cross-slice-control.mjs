#!/usr/bin/env node
// Synthetic resharding control only. No civic inquiry, evidence or baseline
// statistics are emitted. Test recall of positive-overlap reciprocal matches.
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { canonicalJson } from '../storage/cid-codec.ts';
import { check } from '../civic/atlas-inventory.ts';
import { extractHeadinglessAsciiBigramsV1 } from '../civic/reciprocal-delta.ts';
import { pinnedAtlas } from './shift-atlas.mjs';

const fixtures = join(import.meta.dirname, '../fixtures');
const pins = JSON.parse(readFileSync(join(fixtures, 'uk-mini.pins.json')));
const atlas = pinnedAtlas(realpathSync(join(fixtures, 'chronoscope-uk-mini')), pins);
const session = await atlas.load('ukpga-1998');
const docs = [];
// Give each instrument its own virtual shard. Use the same pinned section
// blocks for the exhaustive oracle and the postings-based candidate search.
for (const act of session.index.acts.filter(a => a.sliceId === 'ukpga-1998')) {
  for (const ref of session.getActBundle(act.idPath).sections) {
    const { markdown } = session.getSectionBlock(ref.sectionBlockCid);
    if (ref.kind !== 'section' || markdown.length < 200 || markdown.length > 4096) continue;
    docs.push({ shard:act.idPath, uri:ref.canonicalUri, terms:extractHeadinglessAsciiBigramsV1(markdown) });
  }
}
const known = ['ukpga/1998/46#section-57','ukpga/1998/47#section-24'];
const postings = new Map();
let postingEntries = 0;
for (const doc of docs) for (const term of doc.terms) {
  if (!postings.has(term)) postings.set(term, []);
  postings.get(term).push(doc);
  postingEntries++;
}
function search(indexed) {
  const best = new Map();
  let comparisons = 0, postingVisits = 0;
  for (const a of docs) {
    const overlap = new Map();
    if (indexed) for (const term of a.terms) for (const b of postings.get(term)) {
      postingVisits++;
      if (b.shard !== a.shard) overlap.set(b, (overlap.get(b) ?? 0) + 1);
    }
    let score = 0, winner = null;
    for (const b of indexed ? overlap.keys() : docs) {
      if (a.shard === b.shard) continue;
      comparisons++;
      const n = indexed ? overlap.get(b) : [...a.terms].filter(t => b.terms.has(t)).length;
      if (!n) continue;
      const jaccard = n / (a.terms.size + b.terms.size - n);
      if (jaccard > score || (jaccard === score && b.uri < winner)) {
        score = jaccard;
        winner = b.uri;
      }
    }
    if (winner) best.set(a.uri, winner);
  }
  const pairs = [...best].filter(([a,b]) => a < b && best.get(b) === a).sort();
  return { pairs, comparisons, postingVisits };
}
const exhaustive = search(false), indexed = search(true);
const recovered = exhaustive.pairs.filter(([a,b]) => indexed.pairs.some(([x,y]) => x === a && y === b)).length;
check(exhaustive.pairs.some(([a,b]) => a === known[0] && b === known[1]), 'known_pair_not_in_oracle');
check(canonicalJson(exhaustive.pairs) === canonicalJson(indexed.pairs), 'cross_control_mismatch');
console.log(canonicalJson({ policy:'split-mini-bigram-jaccard-v1', root:atlas.roots['ukpga-1998'],
  virtualShards:new Set(docs.map(d => d.shard)).size, documents:docs.length, postingEntries,
  exhaustive, indexed, recall:{ recovered, reference:exhaustive.pairs.length } }));
