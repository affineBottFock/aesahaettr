#!/usr/bin/env node
// Only the selected public receipts and eight XML readings. No atlas or resolver.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { check, sha256 } from '../civic/atlas-inventory.ts';
import { verifyAndReplayEvidencePackageOffline } from '../civic/evidence-package.ts';
import { decodeCarV1 } from '../storage/car.ts';
import { canonicalJson } from '../storage/cid-codec.ts';
import { datedReadings } from './dated-readings.mjs';
import { welshPathChanges } from './coverage-uk.mjs';

export const datedManifest = resolve(import.meta.dirname,'../fixtures/uk-audit-dates/manifest.json');
export const datedPin = '1536a984069e63cf3bf1a457e781e51f166688de6c7fa068eafc1066b7418168';
export const examples = {
  discrepancy_found:'baguqeerabbbpn4gncgv2rti343mj4w7wf4cb56ybaljqggukqx53owgczfvq',
  abstained_unanswered:'baguqeera22nluca6zm7zwbiywqo46c3q6iobbcspbkyfjlabx3unf4l45xza',
};
const MAX_RECEIPT_CAR_BYTES = 8 * 1024 * 1024;
const json = path => JSON.parse(readFileSync(path));
export const release = resolve(import.meta.dirname,'../../docs/uk-audit');
export async function replayReceipts(base) {
  const root = join(base,'receipts');
  const expectedSliceRoots = json(join(root,'roots.json'));
  let dated;
  for (const [outcome,id] of Object.entries(examples)) {
    const path = file => join(root,id,file);
    const expectedInquiry = json(path('inquiry.json'));
    const recipe = json(path('recipe.json'));
    const carBytes = gunzipSync(readFileSync(path('evidence.car.gz')), { maxOutputLength: MAX_RECEIPT_CAR_BYTES });
    const report = await verifyAndReplayEvidencePackageOffline({ expectedSliceRoots, expectedInquiry, recipe, carBytes });
    check(expectedInquiry.inquiryCid === id && report.inquiryBinding.matched && report.inquiryBinding.checked &&
      report.allProvisionsVerified && report.allExactQuotesVerified && report.allDiscrepanciesReproduced &&
      report.inquiryOutcome === outcome, 'receipt_mismatch');
    if (id === examples.discrepancy_found) {
      dated = datedReadings(report, datedManifest, datedPin);
      check(dated.complete && dated.rows.length === 8, 'missing_dated_reading');
      for (const row of dated.rows) {
        const last = row.version === '2020-12-31';
        check(last ? (row.subject.endsWith('24-1-b') ? row.omissionMarkerOnly : !row.text.includes('EU law')) :
          row.text.includes(row.version === '2011-04-21' ? 'Community law' : 'EU law'), 'unexpected_dated_reading');
      }
    } else {
      const { blocks } = decodeCarV1(carBytes,{ verifyHashes:true });
      const source = cid => JSON.parse(blocks.find(b => b.cid === cid).bytes).provenance.sourceUrl;
      check(welshPathChanges(recipe.provisions,source) === 'both', 'different_path_marker');
    }
  }
  return dated;
}

// The digest is kept outside the generated directory. A different bundle
// requires deliberate review, not just a regenerated list of checksums.
export const releasePin = '6e5e5a61a14124c7e3bd743ab3040603b899791dc9d90c75dcd1f74ae4c1d2f4';
export async function verifyRelease(base) {
  const sums = readFileSync(join(base,'SHA256SUMS'));
  check(sha256(sums) === releasePin, 'different_release');
  for (const line of sums.toString().trimEnd().split('\n')) {
    const [hash,name] = line.split('  ');
    check(sha256(readFileSync(join(base,name))) === hash, 'changed_file: ' + name);
  }
  const readings = await replayReceipts(base);
  check(canonicalJson(readings) === canonicalJson(json(join(base,'receipts/readings.json'))), 'changed_readings');
  return readings;
}

if (import.meta.main) try {
  const readings = await verifyRelease(release);
  for (const [result,id] of Object.entries(examples)) console.log(id,result);
  for (const { subject,version,text } of readings.rows) console.log(`${subject} @ ${version}: ${text}`);
} catch (err) { console.error(err.message); process.exitCode = 1; }
