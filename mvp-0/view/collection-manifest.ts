// Reference metadata only. No payload access, discovery, or implied evidence.
import { parseSha256SumLine, sha256HexClient } from './pointer-utils.js';
import type { ByteSpan } from './collection-coverage.ts';

export const MAX_MANIFEST_BYTES = 16 * 1024 * 1024;
const maxFiles = 20_000, maxPieces = 100_000;
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const hex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');

function component(name: string) {
  if (!name || name === '.' || name === '..' || name.length > 255 || name !== name.trim() ||
      /[\\/:\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(name)) throw Error('Unsafe or unsupported path component.');
  return name;
}

function paths() {
  const files = new Set<string>(), directories = new Set<string>();
  return (parts: string[]) => {
    if (!parts.length || parts.length > 64 || files.size >= maxFiles) throw Error('Invalid path depth or too many files.');
    const id = parts.map(component).join('/');
    if (id.length > 1024) throw Error('Path too long.');
    if (files.has(id) || directories.has(id)) throw Error('Duplicate or conflicting file path.');
    for (let i = id.indexOf('/'); i !== -1; i = id.indexOf('/', i + 1)) {
      const parent = id.slice(0, i);
      if (files.has(parent)) throw Error('Conflicting file and directory paths.');
      directories.add(parent);
    }
    files.add(id);
    return id;
  };
}

function checksums(bytes: Uint8Array) {
  const path = paths();
  const inventory: { id: string; bytes: null; sha256: string }[] = [];
  const text = utf8.decode(bytes).replace(/^\uFEFF/, '');
  let n = 0;
  for (const [line] of text.matchAll(/[^\n]+/g)) {
    const raw = line.replace(/\r$/, '');
    if (!raw.trim() || raw.trimStart().startsWith('#')) continue;
    n++;
    const entry = raw.length <= 1120 && parseSha256SumLine(raw, true);
    if (!entry) throw Error(`Unsupported SHA-256 entry ${n}. Expected a digest and a named file.`);
    inventory.push({ id: path(entry.filename.split('/')), bytes: null, sha256: entry.hex });
  }
  if (!inventory.length) throw Error('No named SHA-256 entries.');
  return { kind: 'sha256' as const, inventory };
}

// Only materialize spans when the actual whole-file size is known. A checksum
// alone supplies no length, not even for an expected empty file.
export function wholeFileLayout(id: string, bytes: number) {
  if (!Number.isSafeInteger(bytes) || bytes < 0) throw Error('Invalid file size.');
  return { inventory: [{ id, bytes }], units: [[{ id, offset: 0, length: bytes }]] };
}

type Value = number | Uint8Array | Value[] | Map<string, Value>;
function dict(v?: Value) {
  if (!(v instanceof Map)) throw Error('Expected a torrent dictionary.');
  return v;
}
function binary(v?: Value) {
  if (!(v instanceof Uint8Array)) throw Error('Expected a torrent byte string.');
  return v;
}
function length(v?: Value) {
  if (typeof v !== 'number' || v < 0) throw Error('Invalid torrent length.');
  return v;
}

// Read the exact info slice, never a re-encoding. Bencode keys are ordered by
// raw bytes; binary values (especially pieces) are not decoded as text.
function decode(bytes: Uint8Array) {
  let pos = 0, nodes = 0, infoBytes: Uint8Array | undefined;
  function integer(delimiter: number) {
    const start = pos;
    while (bytes[pos] !== delimiter) {
      if (pos >= bytes.length || pos - start >= 17) throw Error('Invalid bencode number.');
      pos++;
    }
    const raw = utf8.decode(bytes.subarray(start, pos++));
    if (!/^(?:0|-?[1-9][0-9]*)$/.test(raw) || !Number.isSafeInteger(Number(raw))) throw Error('Invalid bencode integer.');
    return Number(raw);
  }
  function string() {
    const size = integer(58); // :
    if (size < 0 || size > bytes.length - pos) throw Error('Invalid bencode string length.');
    return bytes.subarray(pos, pos += size);
  }
  function read(depth: number): Value {
    if (depth > 32 || ++nodes > 300_000 || pos >= bytes.length) throw Error('Truncated or oversized torrent structure.');
    const tag = bytes[pos]!;
    if (tag >= 48 && tag <= 57) return string();
    pos++;
    if (tag === 105) return integer(101); // i…e
    if (tag === 108) { // l…e
      const list: Value[] = [];
      while (bytes[pos] !== 101) list.push(read(depth + 1));
      pos++;
      return list;
    }
    if (tag !== 100) throw Error('Invalid bencode tag.');
    const map = new Map<string, Value>();
    let last: string | undefined;
    while (bytes[pos] !== 101) {
      const raw = string();
      if (raw.length > 256) throw Error('Oversized torrent dictionary key.');
      const key = String.fromCharCode(...raw);
      if (last !== undefined && key <= last) throw Error('Duplicate or unordered torrent keys.');
      last = key;
      const start = pos;
      map.set(key, read(depth + 1));
      if (!depth && key === 'info') infoBytes = bytes.subarray(start, pos);
    }
    pos++;
    return map;
  }
  const root = dict(read(0));
  if (pos !== bytes.length || !infoBytes) throw Error('Missing torrent info or trailing data.');
  if (root.has('piece layers')) throw Error('Unsupported v2 or hybrid torrent.');
  return { info: dict(root.get('info')), infoBytes };
}

function torrent(bytes: Uint8Array) {
  const { info, infoBytes } = decode(bytes);
  if (info.has('meta version') || info.has('file tree')) throw Error('Unsupported v2 or hybrid torrent.');
  const files = info.get('files');
  if (!Array.isArray(files) || !files.length || files.length > maxFiles || info.has('length')) {
    throw Error('Expected a v1 multi-file torrent with 1–20,000 files.');
  }
  if (info.has('name.utf-8') || info.has('attr') || info.has('symlink path')) throw Error('Unsupported alternate torrent layout.');
  const name = component(utf8.decode(binary(info.get('name'))));
  const pieceLength = length(info.get('piece length'));
  const pieces = binary(info.get('pieces'));
  let total = 0;
  const path = paths();
  const inventory = files.map(file => {
    const row = dict(file), parts = row.get('path');
    if (!Array.isArray(parts) || row.has('path.utf-8') || row.has('attr') || row.has('symlink path')) {
      throw Error('Unsupported torrent path, attributes, padding or link.');
    }
    const id = path(parts.map(part => utf8.decode(binary(part))));
    const bytes = length(row.get('length'));
    total += bytes;
    if (!Number.isSafeInteger(total)) throw Error('Torrent byte total exceeds safe integer range.');
    return { id, bytes };
  });
  if (!pieceLength || !total || pieces.length !== 20 * Math.ceil(total / pieceLength) || pieces.length > 20 * maxPieces) {
    throw Error('Invalid or unsupported v1 piece count or length.');
  }
  const units: ByteSpan[][] = [];
  let remaining = 0;
  for (const { id, bytes } of inventory) {
    for (let offset = 0; offset < bytes;) {
      if (!remaining) { units.push([]); remaining = pieceLength; }
      const length = Math.min(remaining, bytes - offset);
      units.at(-1)!.push({ id, offset, length });
      offset += length;
      remaining -= length;
    }
  }
  return { kind: 'v1' as const, inventory, name, infoBytes, total, pieceLength, units,
    sha1: (i: number) => {
      if (!Number.isInteger(i) || i < 0 || i >= units.length) throw Error('Unknown piece.');
      return hex(pieces.subarray(i * 20, (i + 1) * 20));
    } };
}

export async function parseManifest(file: File) {
  if (file.size > MAX_MANIFEST_BYTES) throw Error('Manifest exceeds 16 MiB.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const layout = /\.torrent$/i.test(file.name) ? torrent(bytes) : checksums(bytes);
  return { ...layout, source: file.name, fingerprint: await sha256HexClient(bytes) };
}
export type Manifest = Awaited<ReturnType<typeof parseManifest>>;
