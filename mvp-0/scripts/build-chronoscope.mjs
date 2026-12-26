// Generate a single portable HTML file; no atlas, CDN or server at runtime.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rolldown } from 'rolldown';
import { SNAPSHOT_SCHEMA_VERSION } from '../storage/dag.ts';
import { verifyAndReplayEvidencePackageOffline } from '../civic/evidence-package.ts';
import { releasePin } from './replay-audit.mjs';

const cwd = fileURLToPath(new URL('../', import.meta.url));
const atlas = join(cwd, 'fixtures/chronoscope-uk-mini');
const auditDir = join(cwd, '../docs/uk-audit');
const output = resolve(process.env.AESA_SITE_OUT || join(cwd, '../site'));
const temp = mkdtempSync(join(tmpdir(), 'chronoscope-page-'));
const cli = (...args) => execFileSync(process.execPath, args, { cwd });
const json = file => JSON.parse(readFileSync(file, 'utf8'));
try {
  const inquiry = join(temp, 'inquiry.jsonl'), car = join(temp, 'evidence.car'), recipe = join(temp, 'recipe.json');
  cli('scripts/probe-parallels.mjs', '--atlas', join(atlas, 'ukpga'), '--slice', 'ukpga-1998', '--inquiries-out', inquiry, '--summary-only');
  cli('scripts/resolve-inquiry.mjs', 'resolve', '--atlas', atlas, '--inquiry', inquiry, '--out-car', car, '--out-recipe', recipe);
  const inputs = { expectedInquiry: json(inquiry), expectedSliceRoots: json(join(atlas, 'pinned-roots.json')), recipe: json(recipe) };
  const carBytes = readFileSync(car);
  const check = await verifyAndReplayEvidencePackageOffline({ ...inputs, carBytes });
  if (!check.allProvisionsVerified || !check.allExactQuotesVerified || !check.allDiscrepanciesReproduced || !check.inquiryBinding.matched) {
    throw new Error('Mini evidence replay failed');
  }
  const counts = json(join(auditDir, 'counts.json'));
  const readings = json(join(auditDir, 'receipts/readings.json'));
  const auditSummary = {
    type: counts.type,
    policy: counts.policy,
    releasePin,
    datedPin: counts.datedPin,
    sampleSize: counts.sampleSize,
    corporaCount: counts.corpora.length,
    inventory: counts.inventory,
    probes: counts.totals.probes,
    outcomes: counts.totals.outcomes,
    scheduled: counts.totals.scheduled,
    replayed: counts.totals.replayed,
    resolveFailed: counts.totals.resolveFailed,
    replayFailed: counts.totals.replayFailed,
    welshPathChanges: counts.totals.welshPathChanges,
    witnesses: counts.witnesses,
    examples: counts.examples,
    corpora: counts.corpora.map(c => ({
      corpusId: c.corpusId,
      acts: c.inventory.acts,
      sections: c.inventory.sections,
      slices: c.inventory.slices,
      eligibleQueries: c.probes.eligibleQueries,
      mutualPairs: c.probes.mutualPairs,
      scheduled: c.scheduled,
      outcomes: c.outcomes,
      welshBoth: c.welshPathChanges.both,
    })),
    readings: {
      recipe: readings.recipe,
      packageCid: readings.packageCid,
      manifestSha256: readings.manifestSha256,
      rows: readings.rows.map(r => ({
        subject: r.subject,
        version: r.version,
        sourceUrl: r.sourceUrl,
        sha256: r.sha256,
        byteCount: r.byteCount,
        text: r.text,
        omissionMarkerOnly: r.omissionMarkerOnly,
      })),
    },
  };
  const bundle = await rolldown({
    input: join(cwd, 'view/chronoscope.js'), platform: 'browser',
    plugins: [{
      // The replayer needs only this constant from the Node filesystem store.
      name: 'snapshot-version',
      resolveId(source, importer) {
        if (source === '../storage/dag.ts' && importer === join(cwd, 'civic/evidence-package.ts')) return '\0schema';
      },
      load(id) { if (id === '\0schema') return `export const SNAPSHOT_SCHEMA_VERSION=${SNAPSHOT_SCHEMA_VERSION};`; },
    }],
  });
  const { output: chunks } = await bundle.generate({ format: 'iife', minify: true });
  await bundle.close();
  if (chunks.length !== 1 || chunks[0].type !== 'chunk' || chunks[0].imports.length || /node:|<\/script/i.test(chunks[0].code)) {
    throw new Error('Expected one self-contained browser script');
  }
  const data = JSON.stringify({ ...inputs, carBase64: carBytes.toString('base64'), audit: auditSummary }).replaceAll('<', '\\u003c');
  const page = readFileSync(join(cwd, 'view/chronoscope.html'), 'utf8')
    .replace('<!-- LICENSE -->', () => readFileSync(join(cwd, '../LICENSE'), 'utf8'))
    .replace('<!-- BUNDLE -->', () => `<script id="fixture" type="application/json">${data}</script>\n<script>${chunks[0].code}</script>`);
  mkdirSync(output, { recursive: true });
  writeFileSync(join(output, 'chronoscope.html'), page);
  console.log(`[chronoscope] ${Buffer.byteLength(page)} bytes, ${check.verifiedProvisions.length} verified provisions, ${auditSummary.inventory.sections} audited sections`);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
