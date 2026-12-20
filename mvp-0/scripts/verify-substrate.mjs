#!/usr/bin/env node
// One JSON report on stdout. Diagnostics go to stderr; a failed step exits nonzero.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const cwd = new URL('../', import.meta.url);
const report = { version: 1, ok: false, elapsedMs: {} };
function step(name, command, args, check) {
  console.error(`Checking ${name}…`);
  const start = performance.now();
  try {
    const out = execFileSync(command, args, {
      cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 8 * 1024 * 1024,
    });
    report[name] = check(out);
  } catch (err) {
    report.failed = name;
    if (err.stdout) console.error(err.stdout);
    throw err;
  } finally {
    report.elapsedMs[name] = Math.round(performance.now() - start);
  }
}

const dir = mkdtempSync(join(tmpdir(), 'aesa-check-'));
try {
  step('identity', process.execPath, ['scripts/seal-identity.mjs', '--verify'], out => {
    const result = JSON.parse(out);
    assert.equal(result.ok, true);
    return result;
  });
  step('demo', 'bash', ['scripts/demo-chronoscope-offline.sh'], out => {
    for (const marker of ['[formatting_only_under_norm_v1]', '4 __omitted__', '[incomplete_evidence]',
      '7 capability conclusions', '0 incomplete']) assert.ok(out.includes(marker), `Missing ${marker}`);
    assert.equal(out.match(/inquiry binding: MATCHED/g)?.length, 2);
    const prompts = [...out.matchAll(/-> \[(\w+)\]\s+prompted \((\d+)\): ([^\n]+)/g)].map(m => m.slice(1));
    assert.deepEqual(prompts, [['relevant', '1', 'cap:1-compare'], ['duplicate', '0', 'none'],
      ['unrelated', '0', 'none'], ['contradictory', '1', 'cap:1-compare']]);
    return { matchedReplays: 2, prompts };
  });
  step('lattice', process.execPath, ['scripts/probe-distinction.mjs', '--json'], out => {
    const { states, cold, cuts, routes } = JSON.parse(out);
    const counts = { subsets: states.length, probes: Object.keys(cold).length, minimalLossCuts: cuts.length };
    assert.deepEqual(counts, { subsets: 256, probes: 9, minimalLossCuts: 4 });
    return { ...counts, routes };
  });
  const results = join(dir, 'vitest.json');
  // npm test also runs the project's typecheck and frozen-core pretest gate.
  const npm = process.env.npm_execpath;
  assert.notEqual(process.env.npm_config_ignore_scripts, 'true', 'npm pretest must be enabled');
  step('tests', npm ? process.execPath : 'npm', [...(npm ? [npm] : []), 'test', '--',
    '--reporter=default', '--reporter=json', `--outputFile.json=${results}`], () => {
    const r = JSON.parse(readFileSync(results, 'utf8'));
    assert.ok(r.success && r.numTotalTests > 0 && r.numPassedTests === r.numTotalTests,
      `Expected a fully passing suite: ${r.numPassedTests}/${r.numTotalTests} passed`);
    return { files: r.testResults.length, passed: r.numPassedTests, total: r.numTotalTests };
  });
  step('benchmark', process.execPath, ['scripts/bench-replay.mjs'], JSON.parse);
  report.ok = true;
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
  console.log(JSON.stringify(report, null, 2));
}
