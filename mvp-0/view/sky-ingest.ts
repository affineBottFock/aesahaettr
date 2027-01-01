import {
  CODEC_DAG_JSON, CODEC_RAW, cidV1BytesFromDigest, computeCidV1Async, decodeCidV1Bytes,
  decodeUvarint, encodeCidV1String, encodeDagJsonBlockAsync, parseCidV1At, sha256Async,
} from '../storage/cid-codec.ts';
import { computeDagJsonCid } from '../chronoscope/deliberation.ts';
import { inspectSkyHtml, MAX_MEDIA_BYTES, snapshotUrl, UrlCredentialsError, type MediaManifest } from '../storage/media-pointer.ts';
import { decodeCarV1Async, encodeCarV1Sync } from './browser-store.ts';
import { discussionCid, INQUIRY_TYPE, inquiryNode, resolveEvidence, resolvePassage, type DiscussionReference, type InquiryNote } from './sky-inquiry-record.ts';
import { landRecord } from './composition.ts';
import { requireMint } from './sky-occurrence.ts';
import {
  buildConstellation, extractDagConstellation, extractUrlConstellation,
  type ConstellationEdge, type ConstellationNode, type UrlSnapshot,
} from './constellation.ts';

export { fetchSkyDocument } from '../storage/media-pointer.ts';

export interface SkyBatch {
  rootCid: string | null;
  nodes: ConstellationNode[];
  edges: ConstellationEdge[];
  unresolved: ConstellationEdge[];
  landings: Record<string, ReturnType<typeof landRecord>>;
  failures: { source: string; error: string }[];
  blockCids: string[];
  /** Additional CAR roots, outside the immutable base batch. */
  inquiryCids?: string[];
}

type FileSource = { name: string; bytes: Uint8Array };
type Block = { cid: string; bytes: Uint8Array };
type Fetched = { manifestCid: string; manifest: MediaManifest; bytes: Uint8Array };
type Source = { nodes: ConstellationNode[]; snapshots: UrlSnapshot[]; blockCids: string[] };
const MAX_SOURCES = 32, MAX_NODES = 128, MAX_LINKS = 128, MAX_CAR_BLOCKS = 512;
const MAX_JSON_BYTES = 4 * 1024 * 1024;
// A replay may contain both input budgets, the receipt, manifests and CAR framing.
export const MAX_SKY_CAR_BYTES = 40 * 1024 * 1024;
const BATCH_TYPE = 'aesa-url-constellation-v1';

function page(input: string, base?: string) {
  try {
    const url = snapshotUrl(new URL(input, base).href);
    url.hash = '';
    return url.href;
  } catch { return undefined; }
}

function embeddedCid(value: string) {
  if (!/^b[a-z2-7]{58,60}$/.test(value)) return false;
  const digest = decodeCidV1Bytes(value).slice(-32);
  return ([CODEC_RAW, CODEC_DAG_JSON] as const).some(codec =>
    encodeCidV1String(cidV1BytesFromDigest(digest, codec)) === value);
}

/** Extraction is a bounded projection. A canonical hint is neither an alias nor a citation. */
function inspect(text: string, mime: string, label: string, extractLinks: boolean, base?: string) {
  const links = new Set<string>();
  let linkChars = 0, truncated = false;
  function add(value: string) {
    if (!extractLinks || truncated || value.length > 4096 || !value.trim() || value.trim().startsWith('#')) return;
    const target = embeddedCid(value) ? value : page(value, base);
    if (!target || links.has(target)) return;
    linkChars += target.length;
    if (links.size >= MAX_LINKS || linkChars > 32768) { truncated = true; return; }
    links.add(target);
  }
  function scanCids(value: string) {
    if (!extractLinks || truncated) return;
    for (const [cid] of value.matchAll(/\b(?:baguqee|bafkrei)[a-z2-7]{52,54}\b/g)) {
      if (embeddedCid(cid)) add(cid);
      if (truncated) break;
    }
  }
  let title = label, excerpt = text.trim().slice(0, 480), canonicalUrl: string | undefined;
  let headings: string[] = [];
  if (mime === 'text/html' || mime === 'application/xhtml+xml') {
    const html = inspectSkyHtml(text, label, href => { add(href); scanCids(href); }, scanCids);
    ({ title, headings, excerpt } = html);
    if (html.canonicalUrl) canonicalUrl = page(html.canonicalUrl, base);
  } else if (/[+/]json$/.test(mime)) {
    // A malformed remote JSON response is still a real snapshot; don't invent fields for it.
    let data: unknown;
    try { data = JSON.parse(text); } catch { data = null; }
    if (data && typeof data === 'object' && 'title' in data && typeof data.title === 'string') {
      title = data.title.trim().slice(0, 140) || label;
    }
    function visit(value: unknown, key: string, depth: number) {
      if (!extractLinks || truncated || depth > 64) return;
      if (typeof value === 'string') {
        if (/^(\$ref|href|urls?|uris?|links?|citations?)$/i.test(key)) add(value);
        // Don't relabel DAG dependency and membership fields as citations.
        if (base) scanCids(value);
      } else if (Array.isArray(value)) {
        for (const item of value) visit(item, key, depth + 1);
      } else if (value && typeof value === 'object') {
        for (const [name, item] of Object.entries(value)) visit(item, name, depth + 1);
      }
    }
    visit(data, '', 0);
  } else {
    scanCids(text);
    for (const match of text.matchAll(/^#{1,6}[ \t]+([^\r\n]+)/gm)) {
      headings.push(match[1]!.trim().slice(0, 140));
      if (headings.length >= 24) break;
    }
    title = headings[0] || label;
    if (extractLinks) for (const [url] of text.matchAll(/https?:\/\/[^\s<>"'\])]+/gi)) {
      add(url.replace(/[.,;!?]+$/, ''));
      if (truncated) break;
    }
  }
  return { title, excerpt, headings, ...(canonicalUrl ? { canonicalUrl } : {}), outbound: [...links].sort(),
    ...(truncated ? { linksTruncated: true } : {}) };
}

async function inspectSnapshot({ manifestCid, manifest, bytes }: Fetched, links: boolean, requested?: string) {
  const meta = manifest.urlMeta;
  if (!meta || manifest.type !== 'aesa-media-manifest' || manifest.version !== 1 || manifest.kind !== 'url' ||
      !page(meta.url) || !page(meta.finalUrl) || (requested && page(requested) !== page(meta.url)) ||
      typeof meta.title !== 'string' || typeof meta.excerpt !== 'string' || typeof meta.fetchedAt !== 'string' ||
      !Number.isInteger(meta.httpStatus) || meta.httpStatus < 200 || meta.httpStatus >= 300 ||
      typeof manifest.mimeType !== 'string' || bytes.length > MAX_MEDIA_BYTES || manifest.byteLength !== bytes.length ||
      !Number.isSafeInteger(manifest.chunkSize) || manifest.chunkSize < 1024 || !Array.isArray(manifest.chunks) ||
      manifest.chunks.length !== Math.max(1, Math.ceil(bytes.length / manifest.chunkSize))) {
    throw new Error('Invalid URL manifest or payload size');
  }
  const digest = Array.from(await sha256Async(bytes), b => b.toString(16).padStart(2, '0')).join('');
  if (digest !== manifest.sha256Hex) throw new Error('URL payload SHA-256 mismatch');
  for (const [i, cid] of manifest.chunks.entries()) {
    const chunk = bytes.subarray(i * manifest.chunkSize, (i + 1) * manifest.chunkSize);
    if (await computeCidV1Async(chunk) !== cid) throw new Error('URL chunk CID mismatch');
  }
  const contentType = manifest.mimeType.toLowerCase();
  const text = contentType.startsWith('text/') || /[+/]json$/.test(contentType) || contentType === 'application/xhtml+xml';
  const details = inspect(text ? new TextDecoder().decode(bytes) : '', contentType, meta.title || meta.finalUrl, links, meta.finalUrl);
  const snapshot = { manifestCid, manifest, links: details.outbound };
  // Also verifies the canonical manifest CID before the source can enter the batch.
  const node = extractUrlConstellation([snapshot]).nodes.get(manifestCid)!;
  node.label = details.title;
  node.meta = { ...meta, ...details, excerpt: details.excerpt || meta.excerpt, contentType, sha256Hex: digest, manifestCid };
  return { node, snapshot };
}

// Bound section count and lengths before the async codec allocates or hashes any blocks.
async function readCar(bytes: Uint8Array) {
  const header = decodeUvarint(bytes);
  let offset = header.bytesRead + header.value, count = 0;
  if (header.value > 65536 || offset > bytes.length) throw new Error('Invalid CAR header size');
  while (offset < bytes.length) {
    const section = decodeUvarint(bytes, offset);
    const start = offset + section.bytesRead;
    offset = start + section.value;
    if (section.value < 36 || offset > bytes.length) throw new Error('Invalid CAR section length');
    if (++count > MAX_CAR_BLOCKS) throw new Error(`CAR exceeds ${MAX_CAR_BLOCKS} blocks`);
    // The codec accepts a slice ending past the section boundary; require a complete CID here.
    parseCidV1At(bytes.subarray(start, Math.min(start + 37, offset)));
  }
  const { roots, blocks } = await decodeCarV1Async(bytes);
  const available = new Set(blocks.map(b => b.cid));
  if (!roots.length || roots.some(cid => !available.has(cid))) throw new Error('Missing CAR root block');
  return { roots, blocks };
}

function validateReading(nodes: Map<string, ConstellationNode>, node: ConstellationNode) {
  if (node.kind !== INQUIRY_TYPE) return;
  const note = node.record as InquiryNote;
  resolvePassage({ nodes }, note);
  resolveEvidence({ nodes }, note);
}

async function readFile({ name, bytes }: FileSource, links: boolean, standalone: boolean) {
  const ext = /\.(md|txt|json|car)$/i.exec(name)?.[1]?.toLowerCase();
  if (!ext) throw new Error('Expected .json, .md, .txt or .car');
  let blocks: readonly Block[], roots: readonly string[] = [];
  if (ext === 'car') {
    ({ blocks, roots } = await readCar(bytes));
  } else {
    if (bytes.length > MAX_JSON_BYTES) throw new Error('Document exceeds 4 MiB');
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const record = ext === 'json' ? JSON.parse(text, (_: string, value: unknown) => {
      if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('Invalid JSON number');
      return value;
    }) : { type: 'aesa-sky-document-v1', filename: name,
      contentType: ext === 'md' ? 'text/markdown' : 'text/plain', text };
    blocks = [await encodeDagJsonBlockAsync(record)];
  }
  const json = blocks.filter(b => b.cid.startsWith('baguqee'));
  // The batch's own receipt is additional to the source-record budget.
  if (json.length > MAX_NODES + 1 || json.some(b => b.bytes.length > MAX_JSON_BYTES)) {
    throw new Error(`Source exceeds ${MAX_NODES} DAG records or 4 MiB per record`);
  }
  const graph = extractDagConstellation(blocks);
  if (!graph.nodes.size) throw new Error('No eligible DAG-JSON records (raw blocks and compositions are not stars)');
  const snapshots: UrlSnapshot[] = [];
  const byCid = new Map(blocks.map(b => [b.cid, b.bytes]));
  // A standalone sealed CAR is a replay, not an inquiry about that inquiry.
  // Check the exact closure before trusting its root; still derive citations
  // from the payloads below, never from untrusted descriptive metadata.
  const root = graph.nodes.get(roots[0]!);
  let replay: { root: ConstellationNode; failures: SkyBatch['failures']; inquiryCids: string[] } | undefined;
  if (standalone && root?.kind === BATCH_TYPE) {
    for (const n of graph.nodes.values()) validateReading(graph.nodes, n);
    const record = root.record as Record<string, unknown>;
    const notes = new Set(roots.slice(1));
    if (notes.size !== roots.length - 1 || [...notes].some(id => graph.nodes.get(id)?.kind !== INQUIRY_TYPE)) {
      throw new Error('Expected unique inquiry roots alongside the batch');
    }
    const matches = (field: unknown, cids: Iterable<string>) => Array.isArray(field) &&
      JSON.stringify(field) === JSON.stringify([...cids].filter(cid => cid !== root.cid && !notes.has(cid)).sort());
    if (!matches(record.members, graph.nodes.keys()) || !matches(record.blockCids, byCid.keys()) ||
        typeof record.extractLinks !== 'boolean' || !Array.isArray(record.failures) ||
        record.failures.some(f => typeof f?.source !== 'string' || typeof f?.error !== 'string')) {
      throw new Error('Incomplete or invalid sky batch');
    }
    links = record.extractLinks;
    root.label = typeof record.workspace === 'string' && record.workspace || 'Sky batch';
    replay = { root, failures: record.failures, inquiryCids: [...notes].sort() };
    graph.nodes.delete(root.cid);
  }
  let expanded = 0;
  for (const [cid, node] of graph.nodes) {
    const r = node.record as Record<string, unknown> | null;
    if (node.kind === 'aesa-media-manifest' && r?.kind === 'url') {
      const manifest = node.record as MediaManifest;
      expanded += manifest.byteLength;
      if (!Number.isSafeInteger(manifest.byteLength) || manifest.byteLength < 0 || expanded > MAX_MEDIA_BYTES ||
          !Array.isArray(manifest.chunks) || manifest.chunks.length > MAX_CAR_BLOCKS) throw new Error('Invalid or oversized URL archive');
      const payload = new Uint8Array(manifest.byteLength);
      let offset = 0;
      for (const chunk of manifest.chunks) {
        const part = byCid.get(chunk);
        if (!part) throw new Error(`Missing URL chunk ${chunk}`);
        payload.set(part, offset);
        offset += part.length;
      }
      if (offset !== payload.length) throw new Error('Invalid archived URL length');
      const result = await inspectSnapshot({ manifestCid: cid, manifest, bytes: payload }, links);
      graph.nodes.set(cid, result.node);
      snapshots.push(result.snapshot);
    } else if (node.kind !== BATCH_TYPE && node.kind !== INQUIRY_TYPE) {
      const isText = node.kind === 'aesa-sky-document-v1' && typeof r?.text === 'string';
      const contentType = isText && r?.contentType === 'text/markdown' ? 'text/markdown' : isText ? 'text/plain' : 'application/json';
      const text = isText ? String(r!.text) : new TextDecoder().decode(byCid.get(cid)!);
      const label = ext === 'json' && node.label === 'dag-json' ? name : node.label;
      const details = inspect(text, contentType, label.slice(0, 140), links);
      node.label = details.title;
      node.meta = { ...details, contentType };
    }
  }
  return { blocks, nodes: [...graph.nodes.values()], snapshots, replay,
    blockCids: [...byCid.keys()].filter(cid => cid !== replay?.root.cid) };
}

/** The current tab/CAR formats transport referents, not occurrence claims.
 * Verify the local map before consuming it, even on a duplicate delivery. */
export function requireMintedBatch(batch: SkyBatch) {
  if (!batch.rootCid) throw Error('Wait for the batch to seal');
  const ids = new Set(batch.nodes.map(node => node.cid));
  if (!ids.has(batch.rootCid) || ids.size !== batch.nodes.length ||
      batch.inquiryCids?.some(cid => !ids.has(cid))) throw Error('Incomplete Sky batch');
  for (const node of batch.nodes) {
    requireMint(batch, node.cid);
    if (computeDagJsonCid(node.record) !== node.cid) throw Error('Record does not match its mint');
  }
}

/** Add a local note without changing the receipt or any existing star. */
export function appendInquiry(batch: SkyBatch, note: { cid: string; record: InquiryNote }): SkyBatch {
  if (!batch.rootCid) throw new Error('Wait for the batch to seal');
  const node = inquiryNode(note.cid, note.record);
  const nodes = new Map(batch.nodes.map(n => [n.cid, n]));
  if (nodes.has(node.cid)) {
    requireMintedBatch(batch);
    return batch;
  }
  const parent = note.record.inReplyToCid;
  if (parent && nodes.get(parent)?.kind !== INQUIRY_TYPE) throw new Error('Select a parent inquiry');
  if (!parent && note.record.subjectCids.some(id => !nodes.has(id))) throw new Error('Subject record not loaded');
  if (note.record.passage && resolvePassage({ nodes }, note.record) === undefined) throw new Error('Passage document not loaded');
  for (const id of note.record.consultedCids) if (!nodes.has(id)) throw new Error('Consulted record not loaded');
  return mergeInquiryUpdate(batch, { rootCid: batch.rootCid, notes: [node] });
}

/** Read locally without importing other collections into the workspace store. */
export async function readInquiryUpdate(bytes: Uint8Array, rootCid: string) {
  if (bytes.length > MAX_SKY_CAR_BYTES) throw new Error('Exchange exceeds replay limit');
  const { nodes, replay } = await readFile({ name: 'update.car', bytes }, false, true);
  if (!replay || replay.root.cid !== rootCid) return null;
  const roots = new Set(replay.inquiryCids);
  const notes = nodes.filter(n => roots.has(n.cid));
  // A re-import of our own export adds nothing, but still confirms which
  // notes made it into that file. Never infer this from the merged session.
  const apply = (batch: SkyBatch) => mergeInquiryUpdate(batch, { rootCid, notes });
  return Object.assign(apply, { inquiryCids: replay.inquiryCids });
}

/** Same-origin tab exchange: only explicitly landed notes, never source blocks or drafts. */
export function inquiryMessage(batch: SkyBatch) {
  if (!batch.rootCid) throw new Error('Wait for the batch to seal');
  requireMintedBatch(batch);
  const ids = new Set(batch.inquiryCids);
  return { rootCid: batch.rootCid, notes: batch.nodes.filter(n => ids.has(n.cid)).map(({ cid, record }) => ({ cid, record })) };
}

export function mergeInquiryMessage(batch: SkyBatch, message: ReturnType<typeof inquiryMessage>) {
  if (!batch.rootCid || message?.rootCid !== batch.rootCid || !Array.isArray(message.notes) || message.notes.length > MAX_NODES) {
    throw new Error('Invalid note exchange or different collection');
  }
  const notes = message.notes.map(({ cid, record }) => inquiryNode(cid, record));
  if (new Set(notes.map(n => n.cid)).size !== notes.length) throw new Error('Duplicate note in exchange');
  return mergeInquiryUpdate(batch, { rootCid: batch.rootCid, notes });
}

/** Merge against the *current* session after asynchronous verification. CAR roots
 * are CID-sorted, not chronological: a child may arrive before its parent. */
function mergeInquiryUpdate(batch: SkyBatch, update: { rootCid: string; notes: ConstellationNode[] }): SkyBatch {
  if (batch.rootCid !== update.rootCid) throw new Error('Different sky collection');
  requireMintedBatch(batch);
  const nodes = new Map(batch.nodes.map(n => [n.cid, n]));
  const added = update.notes.filter(n => !nodes.has(n.cid));
  if (!added.length) return batch;
  if (batch.blockCids.length + added.length > MAX_CAR_BLOCKS ||
      batch.blockCids.filter(id => id.startsWith('baguqee')).length + added.length > MAX_NODES + 1) {
    throw new Error('Not enough room to merge this exchange');
  }
  const landings = { ...batch.landings };
  for (const node of added) {
    nodes.set(node.cid, node);
    landings[node.cid] = landRecord(node.cid);
  }
  // A detached selector may only become checkable when its subject arrives.
  for (const node of nodes.values()) validateReading(nodes, node);
  const { edges, unresolved } = buildConstellation('Sky batch', nodes);
  const ids = added.map(n => n.cid);
  return { ...batch, nodes: [...nodes.values()], edges, unresolved, landings,
    blockCids: [update.rootCid, ...[...batch.blockCids.slice(1), ...ids].sort()],
    inquiryCids: [...(batch.inquiryCids ?? []), ...ids].sort() };
}

/** The first root remains the sealed source collection. Additional roots are
 * explicit, session-local notes; never ask the store for arbitrary note CIDs. */
export async function exportInquiryCar(batch: SkyBatch, base: Uint8Array) {
  requireMintedBatch(batch);
  const ids = batch.inquiryCids ?? [];
  const { roots, blocks } = await readCar(base);
  if (!batch.rootCid || roots.length !== 1 || roots[0] !== batch.rootCid) throw new Error('Wrong base CAR');
  const notes = await Promise.all(ids.map(async id => {
    const node = batch.nodes.find(n => n.cid === id);
    if (node?.kind !== INQUIRY_TYPE) throw new Error('Missing inquiry');
    return encodeDagJsonBlockAsync(inquiryNode(id, node.record).record);
  }));
  const bytes = encodeCarV1Sync([batch.rootCid, ...ids], [...blocks, ...notes]);
  if (bytes.length > MAX_SKY_CAR_BYTES) throw new Error('Exchange exceeds replay limit');
  return bytes;
}

// Unlike arbitrary document ingestion, this base never touches the viewer
// server or workspace store. A fixed name makes independently opened roots agree.
export async function referenceBatch(reference: DiscussionReference) {
  const cid = discussionCid(reference);
  const blocks: Block[] = [];
  const batch = await ingestSkyBatch({ urls: [], extractLinks: false,
    files: [{ name: 'reference.json', bytes: new TextEncoder().encode(JSON.stringify(reference)) }] }, {
    putBlock: (cid, bytes) => { blocks.push({ cid, bytes }); },
    fetchUrl: async () => { throw Error('A reference cannot request a URL.'); },
  });
  if (!batch.rootCid || batch.failures.length || !batch.landings[cid]) throw Error('Cannot open this reference.');
  return { batch, base: encodeCarV1Sync([batch.rootCid], blocks) };
}

/** Caller persists fetched manifests/chunks. Only complete, verified sources contribute stars. */
export async function ingestSkyBatch(
  request: { urls: string[]; files?: { name: string; bytes: Uint8Array }[]; workspace?: string; extractLinks?: boolean },
  io: { putBlock: (cid: string, bytes: Uint8Array) => void | Promise<void>; fetchUrl: (url: string) => Promise<Fetched> },
  onProgress?: (event: SkyBatch) => void,
): Promise<SkyBatch> {
  const { urls, files = [], workspace, extractLinks = true } = request;
  if (!Array.isArray(urls) || !Array.isArray(files) || (!urls.length && !files.length) || urls.length + files.length > MAX_SOURCES ||
      urls.some(url => typeof url !== 'string' || url.length > 4096) || typeof extractLinks !== 'boolean' ||
      files.some(f => !f || typeof f.name !== 'string' || !f.name || f.name.length > 512 || !(f.bytes instanceof Uint8Array)) ||
      (workspace !== undefined && (typeof workspace !== 'string' || workspace.length > 256))) {
    throw new Error(`Expected 1–${MAX_SOURCES} URL/file sources and valid batch options`);
  }
  const sources = [...urls, ...files.map(f => f.name)];
  let fileBytes = 0, payloadBytes = 0;
  const acceptedBlocks = new Set<string>();
  let replayRoot: ConstellationNode | undefined;
  let inquiryCids: string[] = [];
  const results: Source[] = [], errors: SkyBatch['failures'] = [];
  const landings = new Map<string, ReturnType<typeof landRecord>>();
  function accept(i: number, result: Source) {
    // Bound expanded URL bytes even when a CAR repeats the same chunk.
    const size = result.snapshots.reduce((n, s) => n + s.manifest.byteLength, 0);
    if (payloadBytes + size > MAX_MEDIA_BYTES) throw new Error('Combined URL payloads exceed 16 MiB');
    const blocks = new Set([...acceptedBlocks, ...result.blockCids]);
    if (blocks.size >= MAX_CAR_BLOCKS || [...blocks].filter(cid => cid.startsWith('baguqee')).length > MAX_NODES) {
      throw new Error('Too many blocks for a single batch CAR');
    }
    const fresh = new Map<string, ReturnType<typeof landRecord>>();
    for (const node of result.nodes) {
      if (landings.has(node.cid)) continue;
      if (fresh.size + landings.size >= MAX_NODES) throw new Error(`Batch exceeds ${MAX_NODES} records`);
      fresh.set(node.cid, landRecord(node.cid));
    }
    for (const [cid, landing] of fresh) landings.set(cid, landing);
    payloadBytes += size;
    for (const cid of result.blockCids) acceptedBlocks.add(cid);
    results[i] = result;
  }
  function render(root?: ConstellationNode): SkyBatch {
    const snapshots = results.flatMap(r => r.snapshots);
    const urls = extractUrlConstellation(snapshots);
    // Local documents can cite a supplied page too. Use exactly the same two aliases as 12A.
    const aliases = new Map<string, string | null>();
    for (const { manifestCid, manifest } of snapshots) {
      for (const value of [manifest.urlMeta!.url, manifest.urlMeta!.finalUrl]) {
        const key = page(value)!;
        aliases.set(key, aliases.has(key) && aliases.get(key) !== manifestCid ? null : manifestCid);
      }
    }
    const nodes = new Map<string, ConstellationNode>();
    for (const node of results.flatMap(r => r.nodes)) {
      const outbound = (node.meta?.outbound ?? []) as string[];
      const citations = urls.nodes.get(node.cid)?.citations ?? [...new Set([
        ...node.citations ?? [], ...outbound.map(link => aliases.get(link) ?? link),
      ])].filter(to => to !== node.cid).sort();
      nodes.set(node.cid, { ...node, citations });
    }
    if (root) nodes.set(root.cid, root);
    const { edges, unresolved } = buildConstellation('Sky batch', nodes);
    const blockCids = [...new Set(results.flatMap(r => r.blockCids))].sort();
    if (root) blockCids.unshift(root.cid);
    return { rootCid: root?.cid ?? null, nodes: [...nodes.values()], edges, unresolved,
      landings: Object.fromEntries(landings), failures: errors.filter(Boolean), blockCids };
  }
  async function process(i: number) {
    const source = sources[i]!;
    try {
      if (i < urls.length) {
        const url = snapshotUrl(source).href;
        const fetched = await io.fetchUrl(url);
        const { node, snapshot } = await inspectSnapshot(fetched, extractLinks, url);
        accept(i, { nodes: [node], snapshots: [snapshot], blockCids: [node.cid, ...fetched.manifest.chunks] });
      } else {
        const file = files[i - urls.length]!;
        const standalone = sources.length === 1 && /\.car$/i.test(file.name);
        const limit = standalone ? MAX_SKY_CAR_BYTES : MAX_MEDIA_BYTES;
        if (fileBytes + file.bytes.length > limit) throw new Error(`Local files exceed ${limit} bytes`);
        const result = await readFile(file, extractLinks, standalone);
        // Canonical encoding can expand a text file (e.g. escaping control characters).
        const size = Math.max(file.bytes.length, result.blocks.reduce((n, b) => n + b.bytes.length, 0));
        if (!result.replay && fileBytes + size > MAX_MEDIA_BYTES) throw new Error('Local records exceed 16 MiB');
        for (const block of result.blocks) await io.putBlock(block.cid, block.bytes);
        accept(i, result);
        if (result.replay) {
          replayRoot = result.replay.root;
          inquiryCids = result.replay.inquiryCids;
          errors.push(...result.replay.failures);
        }
        fileBytes += size;
      }
    } catch (error) {
      const message = (error instanceof Error ? error.message : String(error)).slice(0, 512);
      // Never seal rejected userinfo into an exportable receipt.
      errors[i] = { source: error instanceof UrlCredentialsError ? '(URL with credentials)' : source, error: message };
    }
    onProgress?.(render());
  }
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(4, urls.length) }, async () => {
    while (next < urls.length) await process(next++);
  }));
  for (let i = urls.length; i < sources.length; i++) await process(i);

  if (replayRoot) {
    landings.set(replayRoot.cid, landRecord(replayRoot.cid));
    return { ...render(replayRoot), ...(inquiryCids.length ? { inquiryCids } : {}) };
  }
  // Notes and their sources may arrive in separate files, in either order.
  // Reject the file carrying an invalid selector, not the document it names.
  const nodes = new Map(results.flatMap(r => r.nodes).map(n => [n.cid, n]));
  results.forEach((result, i) => {
    try {
      for (const n of result.nodes) validateReading(nodes, n);
    } catch (error) {
      delete results[i];
      errors[i] = { source: sources[i]!, error: (error as Error).message };
      const kept = new Set(results.flatMap(r => r.nodes.map(n => n.cid)));
      for (const n of result.nodes) if (!kept.has(n.cid)) landings.delete(n.cid);
    }
  });
  const batch = render();
  const members = batch.nodes.map(node => node.cid).sort();
  const record = { type: BATCH_TYPE, ...(workspace !== undefined ? { workspace } : {}), extractLinks,
    members, blockCids: batch.blockCids, failures: batch.failures,
    sources: results.flatMap((r, i) => ({ source: sources[i]!, members: r.nodes.map(n => n.cid).sort() })) };
  // Extracted metadata is a cache. A link-heavy archive must still replay
  // under the same DAG record cap; the payloads suffice to rebuild it.
  const detailed = { ...record, metadata: Object.fromEntries(batch.nodes.map(n => [n.cid, n.meta ?? {}])) };
  const encoded = await encodeDagJsonBlockAsync(detailed);
  const root = encoded.bytes.length <= MAX_JSON_BYTES ? encoded : await encodeDagJsonBlockAsync(record);
  landings.set(root.cid, landRecord(root.cid));
  await io.putBlock(root.cid, root.bytes);
  return render({ cid: root.cid, label: workspace || 'Sky batch', kind: BATCH_TYPE, inputs: [], members,
    record: root === encoded ? detailed : record });
}
