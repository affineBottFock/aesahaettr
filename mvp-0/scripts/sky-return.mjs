#!/usr/bin/env node
// Package one explicitly selected UTF-8 artifact. Never follow a locator,
// run worker-supplied code, or assert that a publisher authenticated the bytes.
import { readFile, stat } from 'node:fs/promises';
import { add, emptyBook, readRequest, returned } from '../chronoscope/witness.ts';
import { saveBook } from '../view/sky-witness.ts';
import { clmlText } from '../view/sky-clml.js';
import { DOMParser } from '@xmldom/xmldom';

const [file, source, retrievedAt, kind = 'observation', interpretation = '', ...extra] = process.argv.slice(2);
try {
  if (!file || !source || !retrievedAt || extra.length) throw Error('Usage: node scripts/sky-return.mjs FILE SOURCE UTC [KIND] [INTERPRETATION] < request.json > return.json');
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    if ((size += chunk.length) > 16384) throw Error('Request exceeds 16 KiB');
    chunks.push(chunk);
  }
  const request = readRequest(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  if (request.source !== null && request.source !== source) throw Error('Source does not match request');
  const info = await stat(file);
  if (!info.isFile() || info.size > 1024 * 1024) throw Error('Expected a file up to 1 MiB');
  const raw = new TextDecoder('utf-8', { fatal:true, ignoreBOM:true }).decode(await readFile(file));
  const record = returned(request.target, source, retrievedAt, raw, kind, interpretation);
  if (kind === 'observation' && request.recipe === 'clml-running-text-v1') {
    const parser = new DOMParser({ onError(level, message) { throw Error(`Malformed CLML XML (${level}): ${message}`); } });
    clmlText(request.target, source, raw, parser);
    console.error('CLML provision and edition checked; publisher and legal effect not verified.');
  } else {
    console.error('UTF-8 hash only; no source, claim or provision verification.');
  }
  process.stdout.write(saveBook(add(emptyBook(), record, raw)) + '\n');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
