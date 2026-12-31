// The portable reader's JSON stays in this tab. A path is a membership, not
// part of the document (or the bytes of its sky anchor).
import { sha256Async } from '../storage/cid-codec.ts';
import { readerReference } from './sky-inquiry-record.ts';
import { projectCollection, siblingStep, type CollectionMount } from './collection-sky.ts';
import { MAX_CATALOG_ITEMS, MAX_ITEM_BYTES } from './swarm-protocol.ts';
import { allocateNamedBaseMinibrot, mintAndLandPlace, type BasePairSpec, type LandedMintPacket } from './scene.ts';

type Chapter = { title: string; pages: string[] };
type Book = { slug: string; title: string; groups: string[]; chapters: Chapter[];
  author?: string; year?: string | number; source?: string; source_id?: string | number; copyright?: string };
type ReadingPath = { id: string; title: string };
type Library = { paths: readonly ReadingPath[]; books: Book[] };
type Containers = readonly { baseSpecs: readonly BasePairSpec[] }[];
export type BookHeader = Readonly<Pick<Book, 'slug' | 'title' | 'author' | 'year'> & {
  id: string; sha256: string; bytes: number; paths: readonly Readonly<ReadingPath>[];
}>;
type FetchItem = (header: BookHeader) => Promise<Uint8Array>;
type Copy = { book: Book; read: () => Uint8Array; sections?: ReturnType<typeof sectionsFor> };
type Lookup = (header: BookHeader) => Copy | undefined;
type Edition = { header: BookHeader; copy?: Copy };
// Compare the validated display and route claims too, not just a peer's digest.
const contentKey = (h: BookHeader) => JSON.stringify([h.id, h.sha256, h.bytes, h.slug, h.title, h.author, h.year,
  h.paths.map(p => [p.id, p.title])]);
const credit = { url: 'https://manycopies.org', label: 'About Many Copies' };
const localName = 'Many Copies';
const maxSessionBytes = 64 * 1024 * 1024;
const maxHeaderBytes = 8192;
// The portable wrapper contains only the paths from the header and JSON framing.
export const MAX_PORTABLE_BYTES = MAX_ITEM_BYTES + maxHeaderBytes;
const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
const hash = async (bytes: Uint8Array) => Array.from(await sha256Async(bytes), b => b.toString(16).padStart(2, '0')).join('');
const editionId = async (book: Book) => `many-copies:${await hash(encode([book.slug, book.chapters.map(c => [c.title, c.pages])]))}`;
const text = (v: unknown) => typeof v === 'string' && v.trim().length > 0;
const pair = (s: BasePairSpec) => `${s.B0}:${s.B1}`;

function validate(data: Library) {
  const paths = new Set<string>(), slugs = new Set<string>();
  if (!Array.isArray(data.paths) || !data.paths.length || !Array.isArray(data.books) || !data.books.length) {
    throw new Error('Many Copies needs nonempty paths and books.');
  }
  for (const path of data.paths) {
    if (!text(path?.id) || !text(path.title) || paths.has(path.id)) throw new Error('Invalid or duplicate reading path.');
    paths.add(path.id);
  }
  for (const book of data.books) {
    if (!text(book?.slug) || !text(book.title) || slugs.has(book.slug)) throw new Error('Invalid or duplicate book.');
    slugs.add(book.slug);
    if (!Array.isArray(book.groups) || !book.groups.length || book.groups.some(id => !paths.has(id))) {
      throw new Error(`Missing or unknown reading path for ${book.title}.`);
    }
    if (!Array.isArray(book.chapters) || !book.chapters.length || book.chapters.some(c =>
      !text(c?.title) || !Array.isArray(c.pages) || !c.pages.length || c.pages.some(p => typeof p !== 'string'))) {
      throw new Error(`Invalid chapters or pages in ${book.title}.`);
    }
    if ([book.author, book.source, book.copyright].some(v => v != null && typeof v !== 'string') ||
        [book.year, book.source_id].some(v => v != null && typeof v !== 'string' && typeof v !== 'number')) {
      throw new Error(`Invalid metadata for ${book.title}.`);
    }
  }
}

// Only catalog fields cross the discovery boundary. Never pass through an
// arbitrary spread of the book (or an untrusted peer's nested objects).
export function validateBookHeader(value: unknown): BookHeader {
  const h = value as BookHeader;
  const field = (s: unknown, max: number) => typeof s === 'string' && s.length <= max && text(s);
  if (!h || typeof h !== 'object' || Array.isArray(h) ||
      Object.keys(h).some(k => !['id', 'sha256', 'bytes', 'slug', 'title', 'author', 'year', 'paths'].includes(k)) ||
      typeof h.id !== 'string' || !/^many-copies:[0-9a-f]{64}$/.test(h.id) ||
      typeof h.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(h.sha256) ||
      !Number.isSafeInteger(h.bytes) || h.bytes < 1 || h.bytes > MAX_ITEM_BYTES ||
      !field(h.slug, 256) || !field(h.title, 512) ||
      (h.author !== undefined && (typeof h.author !== 'string' || h.author.length > 512)) ||
      (h.year !== undefined && !(typeof h.year === 'string' && h.year.length <= 64) && !Number.isFinite(h.year)) ||
      !Array.isArray(h.paths) || !h.paths.length || h.paths.length > 16) {
    throw new Error('Invalid or oversized room book header.');
  }
  const paths = new Map<string, ReadingPath>();
  for (const path of h.paths) {
    if (!field(path?.id, 128) || !field(path.title, 256) || Object.keys(path).some(k => k !== 'id' && k !== 'title') ||
        (paths.has(path.id) && paths.get(path.id)!.title !== path.title)) throw new Error('Invalid room reading path.');
    paths.set(path.id, Object.freeze({ id: path.id, title: path.title }));
  }
  const header = Object.freeze({ id: h.id, sha256: h.sha256, bytes: h.bytes, slug: h.slug, title: h.title,
    ...(h.author !== undefined && { author: h.author }), ...(h.year !== undefined && { year: h.year }),
    paths: Object.freeze([...paths.values()]) });
  if (encode(header).length > maxHeaderBytes) throw new Error('Oversized room book header.');
  return header;
}

async function verifiedCopy(header: BookHeader, fetchItem: FetchItem): Promise<Copy> {
  const received = await fetchItem(header);
  if (!(received instanceof Uint8Array) || received.byteLength !== header.bytes) throw new Error('Book byte length mismatch.');
  // Own a snapshot for verification and any later, explicitly authorized read.
  const bytes = new Uint8Array(received);
  if (await hash(bytes) !== header.sha256) throw new Error('Book SHA-256 mismatch.');
  const book: Book = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  validate({ paths: header.paths, books: [book] });
  const groups = [...new Set(book.groups)];
  if (book.title !== header.title || book.slug !== header.slug || (book.author ?? undefined) !== header.author ||
      (book.year ?? undefined) !== header.year || groups.length !== header.paths.length ||
      groups.some((id, i) => id !== header.paths[i]!.id)) throw new Error('Book metadata mismatch.');
  if (book.chapters.reduce((n, c) => n + c.pages.length, 0) > 50_000) throw new Error('Too many book pages.');
  if (await editionId(book) !== header.id) throw new Error('Book edition ID mismatch.');
  return { book, read: () => bytes.slice() };
}

// A saved item is itself a Sources file. Verify it without populating the
// reader cache, so a folder download only retains one book at a time.
export async function portableBook(raw: unknown, bytes: Uint8Array) {
  const header = validateBookHeader(raw);
  const { book } = await verifiedCopy(header, async () => bytes);
  return encode({ paths: header.paths, books: [book] });
}

function pageExcerpt(raw: string): string {
  const first = raw.trim().replace(/\s+/g, ' ');
  return first.length > 48 ? `${first.slice(0, 47)}…` : first;
}

function sourceFor(book: Book): { url: string; label: string; action?: string } | undefined {
  if (book.source === 'Project Gutenberg' && book.source_id != null && /^\d+$/.test(String(book.source_id))) {
    return {
      url: `https://www.gutenberg.org/ebooks/${book.source_id}`,
      label: `Project Gutenberg #${book.source_id}`,
      action: `Open on Project Gutenberg (#${book.source_id})`,
    };
  }
  return undefined;
}

function sectionsFor(book: Book) {
  let page = 0;
  return book.chapters.flatMap((chapter, i) => chapter.pages.map((text, j) => {
    const number = ++page;
    return { id: `page-${number}`, label: `Page ${number}`, shortLabel: String(number),
      group: `Chapter ${i + 1} · ${chapter.title}`, title: chapter.title,
      outlineTitle: pageExcerpt(text) || `Page ${number}`,
      read: async () => ({ text }) };
  }));
}

function indexBook(edition: Edition, name: string, download: (h: BookHeader) => Promise<Copy>, lookup?: Lookup) {
  const { header } = edition;
  const { id, title } = header;
  const hex = id.slice('many-copies:'.length);
  const collectionLink = { ...credit, label: 'Reader format: Many Copies' };
  const key = contentKey(header);
  const available = () => edition.copy ?? lookup?.(header);
  let pending: Promise<Copy> | undefined;
  let anchor: LandedMintPacket | undefined;
  return { edition, id, title, available,
    reference(route: string, bases: readonly BasePairSpec[]) {
      return {
        id, route, collection: name, title, label: header.author || header.slug, preserveCamera: true,
        contentKey: key, ...(name === localName ? {} : { roomItem: header }),
        get remote() { return !available(); },
        get badge() { return available() ? 'BOOK' : 'REMOTE BOOK'; },
        load: async () => {
          // All routes share one in-flight request. Only success makes a copy searchable and available for seeding.
          let copy = available();
          if (!copy) {
            pending ??= download(header).then(copy => edition.copy = copy).finally(() => { pending = undefined; });
            copy = await pending;
          }
          const { book } = copy;
          const source = sourceFor(book);
          const sections = copy.sections ??= sectionsFor(book);
          const links = [...(source ? [source] : []), collectionLink];
          return { title: book.title, edition: id, sections, unit: 'pages', contentLabel: 'Pages',
            meta: [book.author, book.year, `${book.chapters.length} chapters`, `${sections.length} pages`].filter(Boolean).join(' · '),
            outlinePlaceholder: 'Filter chapters or pages…',
            location: { baseSpecs: bases },
            source,
            links,
            provenance: [
              ['Reader format', localName, false, credit.url],
              ['Opened from', name === localName ? 'Local file' : `${name} · ${edition.copy ? 'Verified room copy' : 'Mounted local file'}`],
              ['Transfer SHA-256', header.sha256, true],
              ['Book', book.slug],
              ['Source', book.source && book.source_id != null ? `${book.source} #${book.source_id}` : book.source, false, source?.url],
              ['Rights', book.copyright],
              ['Book SHA-256', hex, true],
            ].filter(row => row[1]),
          };
        },
      };
    },
    land(route: string, bases: readonly BasePairSpec[], point: LandedMintPacket['localC']) {
      // As for atlas anchors, project the same wire at the preview position in each parent.
      anchor ??= mintAndLandPlace({ mode: 'bytes', rawBytes: Uint8Array.from(hex.match(/../g)!, b => parseInt(b, 16)),
        pStart: 1009n, labelOverride: title });
      return { ...anchor, baseSpecs: bases, containerLabel: bases.map(s => s.label).join(' → '),
        localC: point, c: point, rayPaths: [], localRayPaths: [], structuredDocument: this.reference(route, bases) };
    },
  };
}

/** Return null for ordinary JSON so it still follows the normal Sources pipeline. */
export async function manyCopiesLibrary(json: string, containersInSky: Containers = []) {
  let data: Library;
  try { data = JSON.parse(json); } catch { return null; }
  if (!data || typeof data !== 'object' || !('books' in data) || !('paths' in data)) return null;
  validate(data);
  const paths = new Map(data.paths.map(path => [path.id, { id: path.id, title: path.title }]));
  const editions: Edition[] = [];
  for (const book of data.books) {
    const read = () => encode(book);
    const bytes = read();
    const header = { id: await editionId(book), sha256: await hash(bytes), bytes: bytes.length, slug: book.slug, title: book.title,
      ...(book.author != null && { author: book.author }), ...(book.year != null && { year: book.year }),
      paths: [...new Set(book.groups)].map(id => paths.get(id)!) };
    editions.push({ header, copy: { book, read } });
  }
  const fingerprint = await hash(encode([data.paths, editions.map(e => e.header.sha256)]));
  return { ...collection(editions, data.paths, containersInSky, localName), fingerprint };
}

/** Mount a catalog only. The caller chooses the room label and resolves peer offers by edition ID. */
export async function roomLibrary(headers: readonly unknown[], fetchItem: FetchItem, containersInSky: Containers = [], name = 'Room books',
  previous?: ReturnType<typeof collection>, lookup?: Lookup) {
  if (!Array.isArray(headers) || !headers.length || headers.length > MAX_CATALOG_ITEMS || typeof fetchItem !== 'function' ||
      !text(name) || name.length > 128 || name.trim().toLowerCase() === localName.toLowerCase()) {
    throw new Error('Invalid or oversized room catalog.');
  }
  const paths = new Map<string, ReadingPath>();
  const ids = new Set<string>();
  const editions: Edition[] = [];
  let memberships = 0;
  for (const value of headers) {
    const header = validateBookHeader(value);
    if (ids.has(header.id)) throw new Error('Duplicate room edition.');
    ids.add(header.id);
    for (const path of header.paths) {
      if (paths.has(path.id) && paths.get(path.id)!.title !== path.title) throw new Error('Conflicting room reading paths.');
      paths.set(path.id, path);
    }
    memberships += header.paths.length;
    if (paths.size > 64 || memberships > 512) throw new Error('Too many room reading paths.');
    const copy = previous?.verified?.(header);
    editions.push(copy ? { header, copy } : { header });
  }
  return collection(editions, [...paths.values()], containersInSky, name, fetchItem, lookup);
}

function collection(editions: Edition[], paths: readonly ReadingPath[], containersInSky: Containers, name: string,
  fetchItem?: FetchItem, lookup?: Lookup) {
  let reserved = editions.reduce((n, e) => n + (e.copy ? e.header.bytes : 0), 0);
  const owned = new Map(editions.map(e => [contentKey(e.header), e]));
  const verified = (h: BookHeader) => owned.get(contentKey(h))?.copy;
  // Only owned copies can be offered, carried across refreshes, or counted as cached.
  const localCopy = fetchItem ? undefined : verified;
  async function download(header: BookHeader) {
    if (!fetchItem || reserved + header.bytes > maxSessionBytes) throw new Error('Room book cache limit reached.');
    reserved += header.bytes;
    try { return await verifiedCopy(header, fetchItem); }
    catch (error) { reserved -= header.bytes; throw error; }
  }
  function swarmItems() {
    // Local reading is independent of the stricter wire limits for sharing.
    return editions.flatMap(({ header, copy }) => copy ? [{ header: validateBookHeader(header), read: copy.read }] : []);
  }
  const occupiedRoots = containersInSky.flatMap(c => {
    const first = c.baseSpecs[0];
    return first && first.label !== name ? [pair(first)] : [];
  });
  const { B0, B1, center: localCenter } = allocateNamedBaseMinibrot({ label: name, occupiedStepKeys: occupiedRoots });
  const root = { B0, B1, label: name, localCenter };
  if (occupiedRoots.includes(pair(root))) throw new Error('No free root position for this library.');
  const pathKeys: string[] = [];
  const byPath = new Map<string, ReturnType<typeof indexBook>[]>();
  for (const edition of editions) {
    const indexed = indexBook(edition, name, download, lookup);
    for (const { id } of edition.header.paths) {
      let members = byPath.get(id);
      if (!members) byPath.set(id, members = []);
      members.push(indexed);
    }
  }
  const bookCount = editions.length;
  const containers = [{ key: pair(root), label: name, baseSpecs: [root], depth: 1, count: bookCount, fullBytes: 0 }];
  const entries = paths.flatMap(path => {
    const members = byPath.get(path.id);
    if (!members) return [];
    const step = siblingStep(path.title, pathKeys);
    const baseSpecs = [root, step];
    containers.push({ key: baseSpecs.map(pair).join('/'), label: `${name} → ${path.title}`, baseSpecs,
      depth: 2, count: members.length, fullBytes: 0 });
    const bookKeys: string[] = [];
    return members.map(b => {
      const leaf = siblingStep(b.title, bookKeys);
      return { ...b, baseSpecs, route: path.id, point: leaf.localCenter, coords: [pair(root), pair(step), pair(leaf)],
        labels: [name, path.title, b.title] };
    });
  });
  const mount: CollectionMount = async frame => {
    const portals = new Map(frame.portals.map(p => [p.key, p]));
    const projected = await projectCollection({ namespace: 'many-copies', entries, activeBases: frame.enrichedActiveBases,
      portals, coords: e => e.coords, labels: e => e.labels, title: e => e.title, identity: e => e.id,
      leafPortals: false,
      loadLeaves: async (rows, bases) => rows.map(e => e.land(e.route, bases, e.point)),
    });
    return { ...frame, enrichedActiveBases: projected.bases, portals: [...portals.values()],
      containers: [...frame.containers, ...containers], mints: [...frame.mints, ...projected.mints],
      totalActiveMints: frame.totalActiveMints + projected.mints.length,
      totalWorkspaceMints: frame.totalWorkspaceMints + bookCount };
  };
  // Pick the incoming membership before matching. Search reads the source strings,
  // not landed stars or the reader's lazy section objects. One best hit per edition.
  function search(query: string, { scope = [], preferred = [], documentId, limit = 35 }: {
    scope?: readonly BasePairSpec[]; preferred?: readonly BasePairSpec[]; documentId?: string; limit?: number;
  } = {}) {
    const matches = (entry: typeof entries[number], bases: readonly BasePairSpec[]) =>
      bases.length <= entry.baseSpecs.length && bases.every((s, i) => pair(s) === entry.coords[i] && (!s.label || s.label === entry.labels[i]));
    const unique = new Map<string, typeof entries[number]>();
    for (const entry of entries) {
      if ((documentId && documentId !== entry.id) || !matches(entry, scope)) continue;
      if (!unique.has(entry.id) || (preferred.length && matches(entry, preferred))) unique.set(entry.id, entry);
    }
    // Gutenberg hard-wraps prose. A phrase typed with spaces should still match.
    const fold = (s: string) => s.replace(/\s+/g, ' ').toLowerCase();
    const q = fold(query.trim());
    const firstWord = q.split(' ', 1)[0]!;
    const contains = (s: string) => {
      const lower = s.toLowerCase();
      return lower.includes(q) || (firstWord !== q && lower.includes(firstWord) && lower.replace(/\s+/g, ' ').includes(q));
    };
    const hits = [];
    for (const entry of unique.values()) {
      const { edition, baseSpecs, route } = entry;
      const { title, author, slug, year } = edition.header;
      // Keep the exact projected steps (including the camera's centers) when already in this path.
      const bases = preferred.length === baseSpecs.length && matches(entry, preferred) ? preferred : baseSpecs;
      const ref = entry.reference(route, bases);
      const detail = [author, year, entry.labels[1]].filter(Boolean).join(' · ');
      if (!q || [title, author, slug, year].some(v => contains(String(v ?? '')))) {
        hits.push({ ref, detail, rank: 0, remote: ref.remote });
        continue;
      }
      const copy = entry.available();
      if (!copy) continue;
      const { book } = copy;
      let page = 1;
      const chapter = book.chapters.find(c => contains(c.title));
      for (const c of book.chapters) {
        const offset = chapter ? (c === chapter ? 0 : -1) : c.pages.findIndex(contains);
        if (offset >= 0) {
          page += offset;
          const raw = c.pages[offset]!.replace(/\s+/g, ' ');
          const start = Math.max(0, raw.toLowerCase().indexOf(q) - 48);
          hits.push({ ref, target: `page-${page}`, rank: chapter ? 1 : 2,
            detail: `Page ${page} · ${c.title} · ${detail}`,
            snippet: chapter ? '' : raw.slice(start, start + 156) });
          break;
        }
        page += c.pages.length;
      }
    }
    return hits.sort((a, b) => a.rank - b.rank).slice(0, limit);
  }
  // A reference must never take the download branch of a remote room item.
  const localEditions = new Map(entries.map(e => [readerReference(e.id).documentCid, e]));
  function localEdition(documentCid: string) {
    const entry = localEditions.get(documentCid);
    if (!entry?.available()) return;
    return entry.reference(entry.route, entry.baseSpecs);
  }
  const pathCount = containers.length - 1;
  const summary = `${bookCount} book${bookCount === 1 ? '' : 's'} · ${pathCount} reading path${pathCount === 1 ? '' : 's'}`;
  return { name, mount, search, swarmItems, verified, localCopy, localEdition, credit, summary, bookCount, pathCount, memberships: entries.length };
}
