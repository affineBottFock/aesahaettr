import { manyCopiesLibrary, roomLibrary, validateBookHeader, portableBook, MAX_PORTABLE_BYTES } from './many-copies.ts';

import { MAX_ITEM_BYTES } from './swarm-protocol.ts';
import { MAX_MANIFEST_BYTES, parseManifest } from './collection-manifest.ts';
import { manifestCollection } from './manifest-sky.ts';
import { isChecksumManifestFilename } from './pointer-utils.js';
import type { CollectionMount } from './collection-sky.ts';
import type { BasePairSpec } from './scene.ts';

// Room codecs own validation and the portable format, never networking or permissions.
export const roomSource = {
  validate: validateBookHeader, mount: roomLibrary, portable: portableBook,
  extension: '.json', mime: 'application/json', label: 'Room books',
  sharingHint: `Many Copies books only · ${MAX_ITEM_BYTES / 1048576} MiB per book. Reopen saved JSON files individually in Sources.`,
};

type Containers = readonly { baseSpecs: readonly BasePairSpec[] }[];
type Collection = { name: string; mount: CollectionMount; summary?: string };
type Adapter = {
  extensions: readonly string[];
  // An unambiguous entry must be opened alone, even in a mixed drop.
  standalone?: (file: File) => boolean;
  // Only literal root filenames. Never walk a mirror looking for a match.
  entryPoints?: readonly string[];
  maxFileBytes?: number;
  // Return null for unrelated input. A recognized but invalid collection must not land as a document.
  read: (file: File, containers: Containers) => Promise<Collection | null>;
};

const manifestSource: Adapter = {
  extensions: ['.torrent', '.sha256', '.sha256sum', '.sha256sums'],
  standalone: file => isChecksumManifestFilename(file.name) || /\.torrent$/i.test(file.name),
  entryPoints: ['SHA256SUMS', 'SHA256SUMS.txt', 'checksums.txt'], maxFileBytes: MAX_MANIFEST_BYTES,
  read: async (file, containers) => manifestCollection(await parseManifest(file), containers),
};

export const collectionSources: Adapter[] = [
  manifestSource,
  { extensions: ['.json'], entryPoints: ['library.json'], maxFileBytes: MAX_PORTABLE_BYTES,
    read: async (file, containers) => manyCopiesLibrary(await file.text(), containers) },
];

// Both the drop and picker supply read-only lookups. A missing entry is the
// only non-match; denial, ambiguity and corrupt data must never fall into minting.
export async function recognizeFolder(lookup: (name: string) => Promise<File | null>, containers: Containers) {
  const candidates: { file: File; adapter: Adapter }[] = [];
  for (const adapter of collectionSources) {
    for (const name of adapter.entryPoints ?? []) {
      if (!name || /[/\\]/.test(name) || name === '.' || name === '..') throw new Error('Invalid collection entry point.');
      const file = await lookup(name);
      if (file) candidates.push({ adapter, file });
    }
  }
  if (!candidates.length) return null;
  if (candidates.length > 1) throw new Error('Multiple collections found. Choose one entry file instead.');
  const { file, adapter } = candidates[0]!;
  return { collection: await readEntry(adapter, file, containers), filename: file.name };
}

async function readEntry(adapter: Adapter, file: File, containers: Containers) {
  const limit = adapter.maxFileBytes ?? 16 * 1024 * 1024;
  if (file.size > limit) throw new Error(`${file.name} exceeds the collection size limit (${limit / 1048576} MiB).`);
  const collection = await adapter.read(file, containers);
  if (!collection) throw new Error(`${file.name} is not a supported collection. Nothing imported.`);
  return collection;
}

export function sourceExtensions() {
  return [...new Set(['.json', '.car', '.md', '.txt', ...collectionSources.flatMap(a => a.extensions)])];
}

// A mixed drop with a reserved entry must never fall through to workspace minting.
function standaloneSource(file: File) {
  return collectionSources.find(adapter => adapter.standalone?.(file));
}

export function routesToSources(files: readonly File[]) {
  const extensions = sourceExtensions();
  return files.some(standaloneSource) || files.every(file => extensions.some(ext => file.name.toLowerCase().endsWith(ext)));
}

export async function recognizeCollection(files: readonly File[], urls: readonly string[], containers: Containers) {
  const standalone = files.length === 1 && !urls.length;
  for (const file of files) {
    const adapter = standaloneSource(file);
    if (!adapter) continue;
    if (!standalone) throw new Error('Open the collection separately from other sources.');
    return readEntry(adapter, file, containers);
  }
  const limit = standalone && /\.car$/i.test(files[0]!.name) ? 40 : 16;
  const overBudget = files.reduce((sum, file) => sum + file.size, 0) > limit * 1024 * 1024;
  // Only a recognized single collection can use its adapter's larger allowance.
  for (const file of files) {
    for (const adapter of collectionSources) {
      if (!adapter.extensions.some(ext => file.name.toLowerCase().endsWith(ext))) continue;
      if (overBudget && (!standalone || file.size > (adapter.maxFileBytes ?? 0))) continue;
      const collection = await adapter.read(file, containers);
      if (!collection) continue;
      if (files.length + urls.length !== 1) throw new Error('Open the collection separately from other sources.');
      return collection;
    }
  }
  if (overBudget) throw new Error(`Files exceed ${limit} MiB. Try a smaller batch.`);
  return null;
}
