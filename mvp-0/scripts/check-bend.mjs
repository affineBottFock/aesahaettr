// Proof-only gate. Unlike optional parity tests, never skip an absent Bend toolchain.
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const dir = new URL('../bend/', import.meta.url);
const args = process.argv.slice(2);
if (args.length && (args.length !== 1 || args[0] !== '--verdict')) {
  throw new Error('Usage: npm run check:bend [-- --verdict]');
}
const mode = args[0] ?? '--check-only';
const modules = readdirSync(dir).filter(name => name.endsWith('.bend')).sort();
let count = 0;
try {
  const version = execFileSync('bend', ['version'], { encoding: 'utf8' }).trim();
  console.log(`${version} ${mode}`);
  if (!modules.length) throw new Error('No Bend modules found');
  for (const name of modules) {
    const file = fileURLToPath(new URL(name, dir));
    const out = execFileSync('bend', [file, mode], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
    if (!/^ALL PROOFS CHECK\s*$/m.test(out) || out.includes('SOME PROOFS FAIL')) {
      throw new Error(`${name}: ${out.trim() || 'missing proof verdict'}`);
    }
    // Count declarations in this file only, not transitive imports or helper defs.
    const laws = [...readFileSync(file, 'utf8').matchAll(/^law\s+([^:\s]+)/gm)].map(m => m[1]);
    count += laws.length;
    console.log(`${name}: ${laws.join(', ') || '(no local laws)'}`);
  }
  if (!count) throw new Error('No law declarations found');
  console.log(`${modules.length} modules, ${count} law declarations: ALL PROOFS CHECK (${mode})`);
} catch (error) {
  console.error(error.code === 'ENOENT' ? 'Bend is required: install bend and put it on PATH.' : error.message);
  if (error.stdout) console.error(error.stdout);
  process.exitCode = 1;
}
