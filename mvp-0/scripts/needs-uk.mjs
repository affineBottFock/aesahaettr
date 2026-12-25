#!/usr/bin/env node
// Read-only, selected-case planning. A queue item is not permission to fetch.
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { DOMParser } from '@xmldom/xmldom';
import { canonicalJson } from '../storage/cid-codec.ts';
import { computeDagJsonCid as cid } from '../chronoscope/observer.ts';
import { add, emptyBook, MAX_BOOK, replayBook, returned } from '../chronoscope/witness.ts';
import { caseNeeds, reconcileNeeds } from '../civic/acquisition.ts';
import { clmlText } from '../view/sky-clml.js';
import { ingestSkyBatch, MAX_SKY_CAR_BYTES } from '../view/sky-ingest.ts';
import { promoteCivicNeed, readBook } from '../view/sky-witness.ts';
import { pinnedReadings } from './dated-readings.mjs';

const usage = `node scripts/needs-uk.mjs --shift DIR --roots PINNED.json --case INQUIRY_CID [--case ...]
  [--manifest FILE --manifest-sha256 HEX] [--return BOOK ...] [--retire SUBSCRIPTION_CID ...]
  [--subscription CID [--sky-car FILE --question LANDED_CID]]
Default: return the selected cases, evidence references and unresolved work as JSON.
--subscription alone emits one pending JSON star. Land a question on that star in Sky,
then supply its exported CAR and question to emit a packet for sky-return.mjs.
Re-supply all local holdings, returns and retirements on each replay. No network or publication.`;
const MiB = 1024 * 1024;
function read(path, limit = MiB) {
  const stat = statSync(path);
  if (!stat.isFile() || stat.size > limit) throw Error('Not a bounded regular input file');
  return readFileSync(path);
}
const json = path => JSON.parse(read(path));
const parser = new DOMParser({ onError(_level, message) { throw Error(message); } });
const extract = (target, source, raw) => clmlText(target, source, raw, parser);

export async function plan(opts) {
  const ids = [...new Set(opts.case)].sort();
  if (!opts.shift || !opts.roots || !ids.length || ids.length > 32 || ids.some(id => !/^baguqee[a-z2-7]{54}$/.test(id)) ||
      !!opts.manifest !== !!opts['manifest-sha256'] || !!opts['sky-car'] !== !!opts.question || (opts.question && !opts.subscription) ||
      opts.return.length > 32) throw Error(usage);
  const expectedSliceRoots = json(opts.roots);
  const cases = [];
  for (const id of ids) {
    const dir = join(opts.shift, 'cases', id);
    const expectedInquiry = json(join(dir, 'inquiry.json'));
    if (expectedInquiry.inquiryCid !== id) throw Error('Selected inquiry CID mismatch');
    cases.push(await caseNeeds({ expectedInquiry, expectedSliceRoots, recipe:json(join(dir, 'recipe.json')),
      carBytes:read(join(dir, 'evidence.car'), 32 * MiB) }));
  }
  const retired = new Set(opts.retire);
  const selected = reconcileNeeds(cases, [], retired);
  const scope = cid({ type:'aesa-civic-selection-v1', inquiries:ids });
  const matches = new Map();
  // Each contribution book is bounded and independently replayed. No remote
  // decisions, requests, or executable contributions enter the local plan.
  function absorb(book) {
    if (book.entries.some(e => e.record.type !== 'aesa-witness-return-v1')) throw Error('Expected returns only');
    for (const [id, match] of replayBook(book, scope, extract).returns) matches.set(id, match);
  }
  if (opts.manifest) {
    const lookup = pinnedReadings(opts.manifest, opts['manifest-sha256']);
    for (const { need } of selected.rows) {
      if (need.kind !== 'acquire') continue;
      const row = lookup(need.target);
      if (row.raw === undefined) continue;
      absorb(add(emptyBook(), returned(need.target, row.sourceUrl, row.retrievedAt, row.raw), row.raw));
    }
  }
  const before = reconcileNeeds(cases, matches.values(), retired);
  for (const path of opts.return) absorb(readBook(read(path, MAX_BOOK).toString('utf8')));
  const result = reconcileNeeds(cases, matches.values(), retired);
  if (opts.subscription) {
    if (!opts.question) {
      const sub = result.rows.filter(r => r.status === 'pending').flatMap(r => r.subscribers).find(s => s.id === opts.subscription);
      if (!sub) throw Error('Select an active outstanding acquisition');
      return { origin:sub.origin, need:sub.need };
    }
    const batch = await ingestSkyBatch({ urls:[], files:[{ name:'selection.car', bytes:read(opts['sky-car'], MAX_SKY_CAR_BYTES) }] },
      { putBlock() {}, async fetchUrl() { throw Error('Offline only'); } });
    if (batch.failures.length) throw Error('Could not replay Sky selection');
    return promoteCivicNeed(batch, result, opts.subscription, opts.question);
  }
  const used = new Set(result.rows.flatMap(r => r.returnCids));
  const observations = [...used].sort().map(id => {
    const { record, extract } = matches.get(id);
    return { id, blockCid:record.blockCid, retrievedAt:record.retrievedAt, source:record.source, textCid:cid(extract) };
  });
  const prior = new Map(before.rows.map(row => [row.id, row]));
  const changed = result.rows.filter(row => cid(prior.get(row.id)) !== cid(row)).map(row => row.id);
  const selection = cases.map(({ subscriptions, ...c }) => ({ ...c, ruleApplied:subscriptions.length > 0 }));
  return { type:'aesa-civic-needs-v1', selection, manifestSha256:opts['manifest-sha256'] ?? null,
    ...result, observations, changedByReturns:changed, queueBeforeReturns:before.queue,
    summary:{ observed:result.rows.filter(r => r.status === 'observed').length, compare:result.rows.filter(r => r.status === 'compare').length,
      pending:result.queue.length, discovery:result.discovery.length, ignoredReturns:matches.size - used.size } };
}

if (import.meta.main) try {
  const single = ['shift','roots','manifest','manifest-sha256','sky-car','question','subscription'];
  const multiple = ['case','return','retire'];
  const { values } = parseArgs({ options:{ help:{ type:'boolean', short:'h' },
    ...Object.fromEntries(single.map(k => [k, { type:'string' }])),
    ...Object.fromEntries(multiple.map(k => [k, { type:'string', multiple:true, default:[] }])) } });
  console.log(values.help ? usage : canonicalJson(await plan(values)));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
