#!/usr/bin/env node
// One reviewed packet on stdin, one unapproved draft on stdout. Never open a CAR here.
import { runWorker } from '../view/sky-job.ts';

const [mode, ...rest] = process.argv.slice(2);
try {
  if (rest.length || !['fixture', 'ollama'].includes(mode)) throw new Error('Usage: node scripts/sky-worker.mjs fixture|ollama < job.json > draft.json');
  let size = 0;
  const chunks = [];
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 32768) throw new Error('Packet exceeds 32 KiB');
    chunks.push(chunk);
  }
  const result = await runWorker(JSON.parse(Buffer.concat(chunks).toString('utf8')), mode);
  process.stdout.write(JSON.stringify(result) + '\n');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
