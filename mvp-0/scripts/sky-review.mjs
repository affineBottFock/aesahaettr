#!/usr/bin/env node
// A local host for one real documentation check. Never execute instructions from a CAR.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { brotliCompressSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeRelativeMintStream } from '../api/service.ts';
import { decodeCarV1 } from '../storage/car.ts';
import { SkyArchives } from '../view/sky-archive.ts';
import { appendInquiry, exportInquiryCar, ingestSkyBatch } from '../view/sky-ingest.ts';
import { createInquiryNote, conversationTurns, documentText, portableAddress } from '../view/sky-inquiry-record.ts';
import { approveDraft, externalPrompt, parseExternalDraft, replayApproval } from '../view/sky-job.ts';
import { ballot, previewReading, reviewJobs, selectedCheck } from './sky-review.ts';

async function open(name, bytes) {
  const blocks = new Map();
  const batch = await ingestSkyBatch({ files: [{ name, bytes }], urls: [], extractLinks: false }, {
    putBlock: (id, block) => blocks.set(id, block), async fetchUrl() { throw Error('Offline only'); },
  });
  assert.deepEqual(batch.failures, []);
  const store = new SkyArchives();
  store.remember(batch);
  return { batch, base: store.export(batch.rootCid, id => blocks.get(id)) };
}

async function start() {
  const { batch, base } = await open('04-api-and-cli.md', await readFile(new URL('../../docs/04-api-and-cli.md', import.meta.url)));
  const doc = batch.nodes.find(n => n.kind === 'aesa-sky-document-v1');
  const text = documentText(doc);
  const range = re => {
    const match = re.exec(text);
    if (!match) throw Error('CLI guide layout changed; review the selections');
    return { startUtf16: match.index, endUtf16: match.index + match[0].length };
  };
  const passage = range(/(?<=^## 2\. Headless `aesa` CLI\r?\n\r?\n)[^\r\n]+/m);
  const synopsis = range(/^npm run aesa -- export [^\r\n]+/m);
  const question = createInquiryNote({ kind: 'question', authorLabel: 'CLI documentation',
    subjectCids: [doc.cid], passage, consultedCids: [doc.cid], evidence: [portableAddress({ cid: doc.cid, passage: synopsis })],
    body: 'A script wants to pipe aesa export --format car into a JSON parser. What does this guide imply? ' +
      'What should the script do with and without --out? Distinguish documented claims from observed behavior. Cite both slots.' });
  return { batch: appendInquiry(batch, question), base, question };
}

// Exercise the checked-out CLI on a disposable store. Retain no random identity,
// machine path or minted bytes in the report. Compare actual stdout and files.
async function observe() {
  const dir = await mkdtemp(join(tmpdir(), 'sky-export-'));
  const cli = fileURLToPath(new URL('../cli/aesa.ts', import.meta.url));
  const run = (...args) => execFileSync(process.execPath, [cli, ...args, '--store', join(dir, 'store')],
    { cwd: dir, env: {}, timeout: 15000 });
  try {
    run('mint', 'export probe');
    const lines = ['Local aesa export probe, one mint, direct Node CLI (no npm banner):'];
    for (const format of ['json', 'car', '0x84']) {
      const args = ['export', '--format', format];
      const bytes = run(...args);
      const path = join(dir, `export.${format}`);
      const report = JSON.parse(run(...args, '--out', path));
      assert.equal(report.exportedTo, path);
      assert.deepEqual(await readFile(path), bytes);
      let description;
      if (format === 'json') {
        assert.equal(Object.keys(JSON.parse(bytes).mints).length, 1);
        description = 'JSON bundle';
      } else {
        assert.throws(() => JSON.parse(bytes));
        if (format === 'car') {
          const car = decodeCarV1(bytes);
          assert.ok(car.roots.length && car.blocks.length);
          description = 'binary CAR v1';
        } else {
          assert.equal(decodeRelativeMintStream(bytes, []).mints.length, 1);
          description = 'binary relative mint stream';
        }
      }
      lines.push(`--format ${format}: without --out, stdout = ${description}; with --out, file = same bytes, stdout = JSON report.`);
    }
    return lines.join('\n');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// Local capabilities, fixed before the reader sees the ballot. Only the
// chosen function runs. Neither a filename nor an argument comes from a CAR.
async function files(path) {
  const dir = fileURLToPath(new URL(path, import.meta.url));
  return (await readdir(dir, { recursive: true, withFileTypes: true }))
    .filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name));
}
const checks = [
  [/^core\/ +[^\r\n]+/gm, async () => {
    const count = (await files('../core/')).filter(name => name.endsWith('.ts')).length;
    return `Local core/ tree: ${count} regular .ts files recursively. Imports and arithmetic not checked.`;
  }],
  [/^fixtures\/ +[^\r\n]+/gm, async () => {
    const entries = await files('../fixtures/chronoscope-uk-mini/');
    let payload = 0, pins = 0;
    for (const file of entries) {
      const { size } = await stat(file);
      if (file.endsWith('pinned-roots.json')) pins += size;
      else payload += size;
    }
    return `Local chronoscope-uk-mini/: ${entries.length} regular files recursively, ${payload} bytes excluding pinned-roots.json, ${pins} pin bytes, ${payload + pins} bytes total. Logical sizes, not disk allocation.`;
  }],
  [/^bend\/ +[^\r\n]+/gm, async () => {
    const bytes = await readFile(new URL('../bend/wasm/aesa-verifier.wasm', import.meta.url));
    const imports = WebAssembly.Module.imports(new WebAssembly.Module(bytes));
    const size = brotliCompressSync(bytes).length;
    return `Local bend/wasm/aesa-verifier.wasm: ${imports.length} declared imports, ${bytes.length} raw bytes, ${size} bytes (${(size / 1024).toFixed(2)} KiB) using Node ${process.version} brotliCompressSync defaults. No rebuild or proof check.`;
  }],
  [/^node scripts\/probe-distinction\.mjs +[^\r\n]+/gm, async () => {
    const { states, cold } = JSON.parse(execFileSync(process.execPath, ['scripts/probe-distinction.mjs', '--json'],
      { cwd: new URL('../', import.meta.url), env: {}, timeout: 15000, maxBuffer: 8 * 1024 * 1024 }));
    const names = Object.keys(cold).sort();
    for (const state of states) assert.deepEqual(Object.keys(state.answers).sort(), names);
    return `Local probe-distinction.mjs --json: ${states.length} reported states, ${names.length} matching answer keys in each. Not a check of predicate correctness.`;
  }],
];

async function survey() {
  const { batch, base } = await open('README.md', await readFile(new URL('../README.md', import.meta.url)));
  const doc = batch.nodes.find(n => n.kind === 'aesa-sky-document-v1');
  const passages = checks.map(([re]) => {
    const matches = [...documentText(doc).matchAll(re)];
    assert.equal(matches.length, 1, `Review README selection: ${re}`);
    const [{ index, 0: line }] = matches;
    return { startUtf16: index, endUtf16: index + line.length };
  });
  const question = ballot(doc.cid, passages);
  return { batch: appendInquiry(batch, question), base, question, passages };
}

const [mode, arg, ...extra] = process.argv.slice(2);
const modes = ['start', 'survey', 'measure', 'jobs', 'preview', 'release', 'observe', 'inspect'];
if (!modes.includes(mode) || extra.length || Boolean(arg) !== ['preview', 'release'].includes(mode)) {
  throw Error('Use start | survey | jobs | preview draft.json | release draft.json | observe | measure | inspect. All except start and survey read a Sky CAR on stdin.');
}
const print = value => console.log(JSON.stringify(value, null, 2));
const input = async () => {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    if ((size += chunk.length) > 1024 * 1024) throw Error('Review input exceeds 1 MiB');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
};
const { batch, base } = mode === 'start' ? await start() : mode === 'survey' ? await survey() : await open('reading.car', await input());
if (!batch.inquiryCids?.length) throw Error('Expected a sealed inquiry');
const emit = async updated => process.stdout.write(await exportInquiryCar(updated, base));
if (mode === 'start' || mode === 'survey') await emit(batch);
else if (mode === 'measure') {
  const { question, batch: local, passages } = await survey();
  if (local.rootCid !== batch.rootCid) throw Error('Not the current package README');
  const { index, choiceCid } = selectedCheck(batch, question);
  const check = createInquiryNote({ kind: 'check', authorLabel: 'Local measurement', body: await checks[index][1](),
    subjectCids: question.record.subjectCids, passage: passages[index], consultedCids: [choiceCid] });
  await emit(appendInquiry(batch, check));
} else if (mode === 'inspect') {
  print({ root: batch.rootCid, turns: conversationTurns(batch.nodes), pending: reviewJobs(batch).map(o => o.job.packet.jobId) });
} else if (mode === 'jobs') {
  for (const { job } of reviewJobs(batch)) console.log(externalPrompt(job.packet));
} else if (mode === 'observe') {
  const { question, batch: local } = await start();
  if (local.rootCid !== batch.rootCid || !batch.inquiryCids.includes(question.cid)) throw Error('Not the current CLI guide question');
  const { subjectCids, passage } = question.record;
  const check = createInquiryNote({ kind: 'check', authorLabel: 'Local export probe', body: await observe(),
    subjectCids, passage, consultedCids: [] });
  await emit(appendInquiry(batch, check));
} else {
  const result = parseExternalDraft(await readFile(arg, 'utf8'));
  const { session, job, reply } = previewReading(batch, result);
  if (mode === 'preview') print({ question: job.question.body, extracts: job.extracts, reply });
  else {
    const approved = approveDraft(session, job, result);
    const bytes = await exportInquiryCar(approved.batch, base);
    replayApproval((await open('released.car', bytes)).batch, approved.receipt);
    process.stdout.write(bytes);
  }
}
