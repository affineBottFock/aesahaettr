#!/usr/bin/env node
/** Fail if core/ imports numerics/ (or anything outside core/). */
import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const coreRoot = join(root, "core");

async function walk(dir) {
  const out = [];
  for (const ent of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, ent.name);
    if (ent.isDirectory()) out.push(...(await walk(p)));
    else if (ent.name.endsWith(".ts")) out.push(p);
  }
  return out;
}

const files = await walk(coreRoot);
const bad = [];
const importRe = /from\s+["']([^"']+)["']/g;

for (const file of files) {
  const text = await readFile(file, "utf8");
  let m;
  while ((m = importRe.exec(text))) {
    const spec = m[1];
    if (spec.startsWith(".") || spec.startsWith("#")) {
      const resolved = join(file, "..", spec);
      const rel = relative(coreRoot, resolved);
      if (rel.startsWith("..") || rel.includes("numerics")) {
        bad.push(`${relative(root, file)}: ${spec}`);
      }
    } else {
      bad.push(`${relative(root, file)}: external '${spec}'`);
    }
  }
}

if (bad.length) {
  console.error("core/ import boundary violated:");
  for (const line of bad) console.error("  " + line);
  process.exit(1);
}
console.log(`ok: ${files.length} core files, no numerics/external imports`);
