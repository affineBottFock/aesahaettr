// One target, one selection, one approval. The plan contains only file metadata
// and ordered ranges. No payload reads until the caller starts the worker.
import type { ByteSpan } from './collection-coverage.ts';
import type { CheckReference } from './collection-observation.ts';
import { wholeFileLayout, type Manifest } from './collection-manifest.ts';

type Lookup = (id: string) => Promise<File | null>;
type Unit = { ordinal: number; expected: string; spans: readonly ByteSpan[] };
export type CheckJob = { scheme: 'sha1' | 'sha256'; units: Unit[]; files: Map<string, File> };
export type CheckResult = { matched: number[]; mismatched: number[]; bytesRead: number; peakSlice: number };

type Directory = {
  name: string;
  getDirectoryHandle(name: string): Promise<Directory>;
  getFileHandle(name: string): Promise<{ name: string; getFile(): Promise<File> }>;
};

// Only decoded, validated manifest components are passed to the picker API.
// Re-resolve from the selected root on every metadata check, without creation.
export function directoryLookup(root: Directory): Lookup {
  return async id => {
    let dir = root;
    const parts = id.split('/');
    const leaf = parts.pop()!;
    for (const part of parts) {
      dir = await dir.getDirectoryHandle(part);
      if (dir.name !== part) throw Error('Directory name differs from the reference.');
    }
    const handle = await dir.getFileHandle(leaf);
    if (handle.name !== leaf) throw Error('File name differs from the reference.');
    return handle.getFile();
  };
}

// Explicit file picks have no trusted parent path. Allow a basename only if
// unique across the entire reference AND the selection. Never guess a suffix.
export function selectedLookup(inventory: readonly { id: string }[], files: readonly File[]): Lookup {
  const names = new Map<string, string | null>(), picked = new Map<string, File | null>();
  for (const { id } of inventory) {
    const name = id.split('/').at(-1)!;
    names.set(name, names.has(name) ? null : id);
  }
  for (const file of files) picked.set(file.name, picked.has(file.name) ? null : file);
  return async id => {
    const name = id.split('/').at(-1)!;
    if (!picked.has(name)) return null;
    if (names.get(name) !== id || !picked.get(name)) throw Error('Ambiguous filename. Choose the collection folder.');
    return picked.get(name)!;
  };
}

function problem(err: unknown) {
  if (err instanceof Error) {
    if (err.name === 'NotFoundError') return 'missing';
    if (err.name === 'NotAllowedError' || err.name === 'SecurityError') return 'permission denied';
    if (err.message.startsWith('Ambiguous filename')) return 'ambiguous name; choose folder';
  }
  return 'unreadable or different name';
}

// These formats have ordered, disjoint spans. Merge adjacent spans only in
// the preview, never across the original hashing boundaries.
function appendRange(ranges: ByteSpan[], span: ByteSpan) {
  const last = ranges.at(-1);
  if (last && last.id === span.id && last.offset + last.length === span.offset) {
    ranges[ranges.length - 1] = { ...last, length: last.length + span.length };
  } else ranges.push(span);
}

export function checkTarget(layout: Manifest, reference: CheckReference, ordinals: readonly number[]) {
  const { index } = reference;
  const file = layout.inventory[index]!;
  const id = file.id;
  const units: Unit[] = layout.kind === 'v1' ? ordinals.map(ordinal => ({
    ordinal, expected: layout.sha1(ordinal), spans: layout.units[ordinal]!,
  })) : [];
  const paths = new Set([id]);
  for (const unit of units) for (const span of unit.spans) paths.add(span.id);
  const indices = new Map(layout.inventory.map((f, i) => [f.id, i]));

  async function prepare(lookup: Lookup, signal: AbortSignal) {
    const available = new Map<string, File>(), issues = new Map<string, string>();
    for (const path of paths) {
      signal.throwIfAborted();
      try {
        const local = await lookup(path);
        const expected = layout.inventory[indices.get(path)!]!.bytes;
        if (!local) issues.set(path, 'missing or not selected');
        else if (expected != null && local.size > expected) issues.set(path, `larger than listed (${local.size} B)`);
        else {
          available.set(path, local);
          if (expected != null && local.size < expected) issues.set(path, `short (${local.size} of ${expected} B)`);
        }
      } catch (err) { issues.set(path, problem(err)); }
    }
    signal.throwIfAborted();
    const local = available.get(id);
    const checks = file.bytes === null && local ? [{ ordinal: index, expected: file.sha256,
      spans: wholeFileLayout(id, local.size).units[0]! }] : units;
    const job: CheckJob = { scheme: layout.kind === 'v1' ? 'sha1' : 'sha256', units: [], files: new Map() };
    const blocked: number[] = [];
    const ranges: ByteSpan[] = [], missing: ByteSpan[] = [];
    let bytes = 0;
    for (const unit of checks) {
      let complete = true;
      for (const span of unit.spans) {
        const present = available.get(span.id);
        const offset = Math.max(span.offset, present?.size ?? 0);
        const end = span.offset + span.length;
        if (offset >= end) continue;
        complete = false;
        if (present || issues.get(span.id) === 'missing or not selected') {
          appendRange(missing, { id: span.id, offset, length: end - offset });
        }
      }
      if (!complete) {
        blocked.push(unit.ordinal);
        continue;
      }
      job.units.push(unit);
      for (const span of unit.spans) {
        job.files.set(span.id, available.get(span.id)!);
        bytes += span.length;
        appendRange(ranges, span);
      }
    }
    if (file.bytes === null && !local) blocked.push(index);
    // A directory can change while the preview is open or hashing is running.
    // File picker snapshots cannot be reopened; report only what was read.
    async function assertCurrent() {
      for (const [path, before] of job.files) {
        signal.throwIfAborted();
        let now;
        try { now = await lookup(path); } catch { /* access lost */ }
        if (!now || before.size !== now.size || before.lastModified !== now.lastModified) {
          throw Error(`Changed or no longer readable: ${path}. Discarded this check. Choose again.`);
        }
      }
      signal.throwIfAborted();
    }
    const gaps = missing.map(({ id, offset, length }): [number, number, number] => [indices.get(id)!, offset, length]);
    return { job, issues, blocked, bytes, ranges, missing, gaps, assertCurrent };
  }
  return { id, reference, source: layout.source, fingerprint: layout.fingerprint, paths: [...paths],
    fromFiles: (files: readonly File[]) => selectedLookup(layout.inventory, files), prepare };
}
