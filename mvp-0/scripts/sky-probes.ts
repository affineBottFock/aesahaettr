// Fixed local capabilities. A document or a worker can never supply a path or command.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync } from 'node:zlib';
import { measurementKey } from './sky-review.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const fixture = 'fixtures/chronoscope-uk-mini';
type Files = ReadonlyMap<string, Uint8Array>;
const digest = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');

async function paths(dir: string) {
  return (await readdir(join(root, dir), { recursive: true, withFileTypes: true }))
    .filter(entry => entry.isFile()).map(entry => relative(root, join(entry.parentPath, entry.name)).split(sep).join('/')).sort();
}
async function snapshot(names: string[]) {
  return new Map(await Promise.all(names.map(async name => [name, await readFile(join(root, name))] as const)));
}
function fingerprint(files: Files) {
  return digest(JSON.stringify([...files.keys()].sort().map(name => [name, digest(files.get(name)!)])));
}

// Keep each report function self-contained. Fingerprint just the chosen code,
// its runtime and (for the subprocess) its local source dependencies.
function core(files: Files) {
  const count = [...files.keys()].filter(name => name.endsWith('.ts')).length;
  return `Local core/ tree: ${count} regular .ts files recursively. Imports and arithmetic not checked.`;
}
function inventory(files: Files) {
  let payload = 0, pins = 0;
  for (const [name, bytes] of files) {
    if (name.endsWith('/pinned-roots.json')) pins += bytes.length;
    else payload += bytes.length;
  }
  return `Local chronoscope-uk-mini/: ${files.size} regular files recursively, ${payload} bytes excluding pinned-roots.json, ${pins} pin bytes, ${payload + pins} bytes total. Logical sizes, not disk allocation.`;
}
function wasm(files: Files) {
  const bytes = files.get('bend/wasm/aesa-verifier.wasm')!;
  // Like the verifier loader, avoid pulling browser globals into the Node build.
  const { WebAssembly } = globalThis as unknown as { WebAssembly: {
    Module: { new (bytes: Uint8Array): object; imports(module: object): unknown[] } } };
  const imports = WebAssembly.Module.imports(new WebAssembly.Module(Uint8Array.from(bytes)));
  const size = brotliCompressSync(bytes).length;
  return `Local bend/wasm/aesa-verifier.wasm: ${imports.length} declared imports, ${bytes.length} raw bytes, ${size} bytes (${(size / 1024).toFixed(2)} KiB) using Node ${process.version} brotliCompressSync defaults. No rebuild or proof check.`;
}
function distinction() {
  const { states, cold } = JSON.parse(execFileSync(process.execPath, ['scripts/probe-distinction.mjs', '--json'],
    { cwd: root, env: {}, timeout: 15000, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' }));
  const names = Object.keys(cold).sort();
  for (const state of states) assert.deepEqual(Object.keys(state.answers).sort(), names);
  return `Local probe-distinction.mjs --json: ${states.length} reported states, ${names.length} matching answer keys in each. Not a check of predicate correctness.`;
}

export const surveyLines = [
  ['core', /^core\/ +[^\r\n]+/gm], ['fixture', /^fixtures\/ +[^\r\n]+/gm],
  ['wasm', /^bend\/ +[^\r\n]+/gm], ['distinction', /^node scripts\/probe-distinction\.mjs +[^\r\n]+/gm],
] as const;
export type ProbeId = typeof surveyLines[number][0];
const reports = { core, fixture: inventory, wasm, distinction };

// The inventory sees every file. The distinction subprocess reads the pin
// list, index CARs and slices, not the catalog, manifests or checksum lists.
export async function fixtureFiles() { return snapshot(await paths(fixture)); }
export function fixtureInputs(id: 'fixture' | 'distinction', files: Files) {
  if (id === 'fixture') return files;
  return new Map([...files].filter(([name]) => name === `${fixture}/pinned-roots.json` || name.endsWith('.car')));
}

export async function localProbe(probeId: ProbeId, fixtureCopy?: Files) {
  const report = reports[probeId];
  const inputs = probeId === 'core' ? await snapshot((await paths('core')).filter(n => n.endsWith('.ts'))) :
    probeId === 'wasm' ? await snapshot(['bend/wasm/aesa-verifier.wasm']) :
    fixtureInputs(probeId, fixtureCopy ?? await fixtureFiles());
  const sources: string[] = [];
  if (probeId === 'distinction') {
    sources.push('scripts/probe-distinction.mjs');
    for (const dir of ['civic', 'storage', 'core', 'userland', 'numerics']) {
      sources.push(...(await paths(dir)).filter(path => path.endsWith('.ts')));
    }
  }
  const probeDigest = digest(JSON.stringify([report.toString(), process.version, process.versions.brotli,
    fingerprint(await snapshot(sources))]));
  const inputDigest = fingerprint(inputs);
  const key = measurementKey(probeId, probeDigest, inputDigest);
  const run = async () => {
    if (fingerprint(inputs) !== inputDigest) throw Error('Probe snapshot changed');
    if (probeId === 'distinction' && fixtureCopy &&
        fingerprint(fixtureInputs('distinction', await fixtureFiles())) !== inputDigest) {
      throw Error('Cannot run child against a different fixture');
    }
    const body = report(inputs);
    if (probeId === 'distinction' && (await localProbe(probeId)).key !== key) throw Error('Probe inputs changed');
    return body;
  };
  return { probeId, probeDigest, inputDigest, key, run };
}
export type Probe = Awaited<ReturnType<typeof localProbe>>;
