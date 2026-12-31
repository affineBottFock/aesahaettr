/**
 * Pure TypeScript Browser IndexedDB Witness DAG Store (`view/browser-store.ts`).
 *
 * Implements a zero-dependency, browser-native Layer-1 IPLD Witness DAG backed by:
 *   - IndexedDB (`aesa-witness-dag-v1`) with two object stores:
 *       * `blocks` — immutable `(cid -> Uint8Array)` CIDv1 raw & dag-json blocks
 *       * `meta`   — workspace heads, optional Web Crypto witness keypair, genesis marker
 *   - Standard IPLD CAR v1 import & export (100% wire-compatible with `storage/car.ts`,
 *     Kubo, Helia, and the Æsahættr Node CLI `aesa export-car` / `aesa import-car`).
 *   - Web Crypto (`crypto.subtle`) SHA-256 CIDv1 verification & optional ML-DSA-87 or Ed25519 snapshot signing.
 *   - Spectral digests (`storage/spectrum.ts`) & content-addressed media chunking.
 *
 * Zero `node:*` imports — runs inside a browser Web Worker (or main thread) with zero server trust.
 */

import { bytesFromWord } from "../core/codec/index.ts";
import { type Mint, deserializeMint, verifyMintGroove } from "../core/record/index.ts";
import { ROOT_TIMELINE } from "../core/time/index.ts";
import {
  CODEC_DAG_JSON,
  CODEC_RAW,
  type CidCodec,
  canonicalJson,
  computeCidV1Async,
  decodeCidV1Bytes,
  decodeUvarint,
  encodeCidV1String,
  encodeDagJsonBlockAsync,
  encodeUvarint,
  parseCidV1At,
  sha256Async,
} from "../storage/cid-codec.ts";
import {
  DEFAULT_CHUNK_SIZE,
  MAX_MEDIA_BYTES,
  MEDIA_LEAF_BYTE_LENGTH,
  MEDIA_LEAF_MAGIC,
  type MediaManifest,
  classifyMediaKind,
} from "../storage/media-pointer.ts";
import {
  type SpectralDigest,
  computeSpectralDigest,
} from "../storage/spectrum.ts";

import type { WitnessSnapshot, WitnessSignatureBlock } from "../storage/dag.ts";
import { authorKeyIdBytes, WITNESS_SNAPSHOT_DOMAIN } from "../userland/signature-policy.ts";

export type BrowserWitnessSnapshot = WitnessSnapshot;

export type BrowserStoredMint = {
  readonly cid: string;
  readonly wire: Uint8Array;
  readonly mint: Mint;
};

export type BrowserDagSummary = {
  readonly storeDir: string;
  readonly witnessPubKeyHex: string;
  readonly authorKeyId: string;
  readonly activeWorkspace: string;
  readonly workspaces: readonly string[];
  readonly headCid: string | null;
  readonly totalBlocks: number;
  readonly totalSnapshots: number;
  readonly totalUniqueMints: number;
  readonly activeMintCount: number;
  readonly latestSpectrum: SpectralDigest | null;
  readonly activeSpectrum: SpectralDigest | null;
  readonly equivocations: readonly never[];
  readonly browserNative: true;
};

const DB_NAME = "aesa-witness-dag-v1";
const DB_VERSION = 1;
const STORE_BLOCKS = "blocks";
const STORE_META = "meta";

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, "0");
  }
  return out;
}

function concatUint8(chunks: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

// ── Minimal DAG-CBOR CAR v1 codec (matches storage/car.ts byte-for-byte) ────

function cborHead(major: number, arg: number): Uint8Array {
  const m = (major & 0x07) << 5;
  if (arg < 24) return new Uint8Array([m | arg]);
  if (arg <= 0xff) return new Uint8Array([m | 24, arg]);
  if (arg <= 0xffff) return new Uint8Array([m | 25, (arg >>> 8) & 0xff, arg & 0xff]);
  if (arg <= 0xffffffff) {
    return new Uint8Array([
      m | 26,
      (arg >>> 24) & 0xff,
      (arg >>> 16) & 0xff,
      (arg >>> 8) & 0xff,
      arg & 0xff,
    ]);
  }
  throw new RangeError(`CBOR length too large: ${arg}`);
}

function cborText(str: string): Uint8Array {
  const utf8 = new TextEncoder().encode(str);
  return concatUint8([cborHead(3, utf8.length), utf8]);
}

function cborCidTag42(cidBytes: Uint8Array): Uint8Array {
  const payload = new Uint8Array(1 + cidBytes.length);
  payload[0] = 0x00;
  payload.set(cidBytes, 1);
  return concatUint8([cborHead(6, 42), cborHead(2, payload.length), payload]);
}

function encodeCarV1Header(rootCids: readonly string[]): Uint8Array {
  const encodedRoots = rootCids.map((cid) => cborCidTag42(decodeCidV1Bytes(cid)));
  return concatUint8([
    cborHead(5, 2),
    cborText("roots"),
    cborHead(4, encodedRoots.length),
    ...encodedRoots,
    cborText("version"),
    cborHead(0, 1),
  ]);
}

function decodeCborHead(
  buf: Uint8Array,
  offset: number,
): { readonly major: number; readonly arg: number; readonly nextOffset: number } {
  if (offset >= buf.length) throw new RangeError("Truncated CBOR header");
  const initial = buf[offset]!;
  const major = initial >>> 5;
  const ai = initial & 0x1f;
  if (ai < 24) return { major, arg: ai, nextOffset: offset + 1 };
  if (ai === 24) return { major, arg: buf[offset + 1]!, nextOffset: offset + 2 };
  if (ai === 25) {
    return { major, arg: (buf[offset + 1]! << 8) | buf[offset + 2]!, nextOffset: offset + 3 };
  }
  if (ai === 26) {
    const arg =
      ((buf[offset + 1]! << 24) >>> 0) +
      (buf[offset + 2]! << 16) +
      (buf[offset + 3]! << 8) +
      buf[offset + 4]!;
    return { major, arg, nextOffset: offset + 5 };
  }
  throw new Error(`Unsupported CBOR additional info: ${ai}`);
}

function decodeCborValue(
  buf: Uint8Array,
  offset: number,
): { readonly value: unknown; readonly nextOffset: number } {
  const head = decodeCborHead(buf, offset);
  let cursor = head.nextOffset;
  switch (head.major) {
    case 0:
      return { value: head.arg, nextOffset: cursor };
    case 1:
      return { value: -1 - head.arg, nextOffset: cursor };
    case 2: {
      const bytes = buf.slice(cursor, cursor + head.arg);
      return { value: bytes, nextOffset: cursor + head.arg };
    }
    case 3: {
      const text = new TextDecoder().decode(buf.subarray(cursor, cursor + head.arg));
      return { value: text, nextOffset: cursor + head.arg };
    }
    case 4: {
      const arr: unknown[] = [];
      for (let i = 0; i < head.arg; i++) {
        const item = decodeCborValue(buf, cursor);
        arr.push(item.value);
        cursor = item.nextOffset;
      }
      return { value: arr, nextOffset: cursor };
    }
    case 5: {
      const obj: Record<string, unknown> = {};
      for (let i = 0; i < head.arg; i++) {
        const k = decodeCborValue(buf, cursor);
        cursor = k.nextOffset;
        const v = decodeCborValue(buf, cursor);
        cursor = v.nextOffset;
        obj[String(k.value)] = v.value;
      }
      return { value: obj, nextOffset: cursor };
    }
    case 6: {
      const inner = decodeCborValue(buf, cursor);
      if (head.arg === 42 && inner.value instanceof Uint8Array) {
        if (inner.value.length < 2 || inner.value[0] !== 0x00) {
          throw new Error("Invalid DAG-CBOR tag 42 CID prefix");
        }
        return { value: encodeCidV1String(inner.value.subarray(1)), nextOffset: inner.nextOffset };
      }
      return inner;
    }
    default:
      throw new Error(`Unsupported CBOR major type ${head.major}`);
  }
}

export async function decodeCarV1Async(
  carBytes: Uint8Array,
  verifyHashes = true,
): Promise<{
  readonly version: 1;
  readonly roots: readonly string[];
  readonly blocks: readonly { readonly cid: string; readonly codec: number; readonly bytes: Uint8Array }[];
}> {
  let offset = 0;
  const headerLen = decodeUvarint(carBytes, offset);
  offset += headerLen.bytesRead;
  const headerSlice = carBytes.subarray(offset, offset + headerLen.value);
  offset += headerLen.value;

  const decodedHeader = decodeCborValue(headerSlice, 0).value as Record<string, unknown>;
  if (decodedHeader["version"] !== 1) {
    throw new Error(`Unsupported CAR version: ${String(decodedHeader["version"])}`);
  }
  const rawRoots = Array.isArray(decodedHeader["roots"]) ? decodedHeader["roots"] : [];
  const roots = rawRoots.filter((r): r is string => typeof r === "string");

  const blocks: Array<{ cid: string; codec: number; bytes: Uint8Array }> = [];
  while (offset < carBytes.length) {
    const sectionLen = decodeUvarint(carBytes, offset);
    offset += sectionLen.bytesRead;
    if (sectionLen.value === 0) continue;
    const sectionEnd = offset + sectionLen.value;
    const cidInfo = parseCidV1At(carBytes, offset);
    const blockBytes = carBytes.slice(offset + cidInfo.bytesRead, sectionEnd);
    offset = sectionEnd;

    if (verifyHashes) {
      if (cidInfo.hashCode !== 0x12 || cidInfo.digestLength !== 32) {
        throw new Error(`Unsupported multihash in CAR block ${cidInfo.cidString}`);
      }
      if (cidInfo.codec !== CODEC_RAW && cidInfo.codec !== CODEC_DAG_JSON) {
        throw new Error(`Unsupported codec 0x${cidInfo.codec.toString(16)}`);
      }
      const recomputed = await computeCidV1Async(blockBytes, cidInfo.codec as CidCodec);
      if (recomputed !== cidInfo.cidString) {
        throw new Error(`CAR integrity failure: expected ${cidInfo.cidString}, got ${recomputed}`);
      }
    }
    blocks.push({ cid: cidInfo.cidString, codec: cidInfo.codec, bytes: blockBytes });
  }
  return { version: 1, roots, blocks };
}

export function encodeCarV1Sync(
  roots: readonly string[],
  blocks: readonly { readonly cid: string; readonly bytes: Uint8Array }[],
): Uint8Array {
  const headerBytes = encodeCarV1Header(roots);
  const chunks: Uint8Array[] = [encodeUvarint(headerBytes.length), headerBytes];
  const seen = new Set<string>();
  for (const blk of blocks) {
    if (seen.has(blk.cid)) continue;
    seen.add(blk.cid);
    const cidBytes = decodeCidV1Bytes(blk.cid);
    chunks.push(encodeUvarint(cidBytes.length + blk.bytes.length), cidBytes, blk.bytes);
  }
  return concatUint8(chunks);
}

// ── IndexedDB wrapper (gracefully falls back to in-memory if IDB unavailable) ─

type AnyIdbRequest = {
  result: unknown;
  error: unknown;
  onsuccess: (() => void) | null;
  onerror: (() => void) | null;
  onupgradeneeded?: (() => void) | null;
};

type AnyIdbStore = {
  openCursor(): AnyIdbRequest;
  put(value: unknown, key: string): AnyIdbRequest;
  get(key: string): AnyIdbRequest;
  delete(key: string): AnyIdbRequest;
  clear(): AnyIdbRequest;
};

type AnyIdbTx = {
  objectStore(name: string): AnyIdbStore;
  oncomplete: (() => void) | null;
  onerror: (() => void) | null;
  error: unknown;
};

type AnyIdbDatabase = {
  objectStoreNames: { contains(name: string): boolean };
  createObjectStore(name: string): void;
  transaction(name: string, mode: "readonly" | "readwrite"): AnyIdbTx;
};

type AnyCryptoKeyPair = { publicKey: CryptoKey; privateKey: CryptoKey };
type BrowserSigner = Omit<WitnessSignatureBlock, "signatureBase64"> & {
  readonly pair: AnyCryptoKeyPair;
};

function toBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

class IdbKv {
  private db: AnyIdbDatabase | null = null;

  async open(): Promise<boolean> {
    const idbFactory = (globalThis as { indexedDB?: { open(n: string, v: number): AnyIdbRequest } })
      .indexedDB;
    if (!idbFactory) return false;
    try {
      this.db = await new Promise<AnyIdbDatabase>((resolve, reject) => {
        const req = idbFactory.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result as AnyIdbDatabase;
          if (!db.objectStoreNames.contains(STORE_BLOCKS)) db.createObjectStore(STORE_BLOCKS);
          if (!db.objectStoreNames.contains(STORE_META)) db.createObjectStore(STORE_META);
        };
        req.onsuccess = () => resolve(req.result as AnyIdbDatabase);
        req.onerror = () => reject(req.error);
      });
      return true;
    } catch {
      this.db = null;
      return false;
    }
  }

  async loadAllBlocks(): Promise<Map<string, Uint8Array>> {
    const out = new Map<string, Uint8Array>();
    if (!this.db) return out;
    await new Promise<void>((resolve, reject) => {
      const tx = this.db!.transaction(STORE_BLOCKS, "readonly");
      const store = tx.objectStore(STORE_BLOCKS);
      const req = store.openCursor();
      req.onsuccess = () => {
        const cursor = req.result as { key: unknown; value: unknown; continue(): void } | null;
        if (!cursor) {
          resolve();
          return;
        }
        const key = String(cursor.key);
        const val = cursor.value;
        if (val instanceof Uint8Array) {
          out.set(key, val);
        } else if (val instanceof ArrayBuffer) {
          out.set(key, new Uint8Array(val));
        }
        cursor.continue();
      };
      req.onerror = () => reject(req.error);
    });
    return out;
  }

  async putBlock(cid: string, bytes: Uint8Array): Promise<void> {
    if (!this.db) return;
    await new Promise<void>((resolve, reject) => {
      const tx = this.db!.transaction(STORE_BLOCKS, "readwrite");
      tx.objectStore(STORE_BLOCKS).put(bytes, cid);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async getMeta<T>(key: string): Promise<T | null> {
    if (!this.db) return null;
    return await new Promise<T | null>((resolve, reject) => {
      const tx = this.db!.transaction(STORE_META, "readonly");
      const req = tx.objectStore(STORE_META).get(key);
      req.onsuccess = () => resolve((req.result as T | undefined) ?? null);
      req.onerror = () => reject(req.error);
    });
  }

  async putMeta(key: string, value: unknown): Promise<void> {
    if (!this.db) return;
    await new Promise<void>((resolve, reject) => {
      const tx = this.db!.transaction(STORE_META, "readwrite");
      tx.objectStore(STORE_META).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async clearAll(): Promise<void> {
    if (!this.db) return;
    await new Promise<void>((resolve, reject) => {
      const tx = this.db!.transaction(STORE_BLOCKS, "readwrite");
      tx.objectStore(STORE_BLOCKS).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = this.db!.transaction(STORE_META, "readwrite");
      // Keep both current and legacy witness keys, even if signing is temporarily unavailable.
      tx.objectStore(STORE_META).delete("state");
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }
}

type PersistedState = {
  activeWorkspace: string;
  heads: Record<string, string | null>;
  genesisLoaded: boolean;
  witnessPubKeyHex: string;
  /** Optional user-assigned friendly labels keyed by canonical base-pair `B0:B1` (e.g. `"01:10" -> "Mandarin"`). */
  baseLabels?: Record<string, string>;
};

/**
 * Browser-native Witness DAG Store backed by IndexedDB + Web Crypto.
 * Keeps a hot in-memory mirror of CIDv1 blocks so synchronous frame queries remain instant.
 */
export class BrowserWitnessDagStore {
  private readonly idb = new IdbKv();
  private readonly blocks = new Map<string, Uint8Array>();
  private readonly snapshots = new Map<string, BrowserWitnessSnapshot>();
  private readonly mediaManifests = new Map<string, MediaManifest>();
  private activeWorkspace = "sky";
  private heads: Record<string, string | null> = { sky: null };
  private baseLabels: Record<string, string> = {};
  private genesisLoaded = false;
  private witnessPubKeyHex = "";
  private signer: BrowserSigner | null = null;
  private idbAvailable = false;

  async init(): Promise<void> {
    this.idbAvailable = await this.idb.open();
    if (this.idbAvailable) {
      const loadedBlocks = await this.idb.loadAllBlocks();
      for (const [cid, bytes] of loadedBlocks) {
        this.blocks.set(cid, bytes);
        this.indexBlock(cid, bytes);
      }
      const saved = await this.idb.getMeta<PersistedState>("state");
      if (saved && typeof saved === "object") {
        this.activeWorkspace = saved.activeWorkspace || "sky";
        this.heads = saved.heads && typeof saved.heads === "object" ? { ...saved.heads } : { sky: null };
        this.genesisLoaded = Boolean(saved.genesisLoaded);
        if (saved.witnessPubKeyHex) this.witnessPubKeyHex = saved.witnessPubKeyHex;
        if (saved.baseLabels && typeof saved.baseLabels === "object") {
          this.baseLabels = { ...saved.baseLabels };
        }
      }
    }
    await this.initWitnessIdentity();
    await this.saveState();
  }

  private async initWitnessIdentity(): Promise<void> {
    const subtle = globalThis.crypto?.subtle;
    if (!subtle) return;
    const saved = await this.idb.getMeta<AnyCryptoKeyPair>("witness-keypair") ??
      await this.idb.getMeta<AnyCryptoKeyPair>("ed25519-keypair");
    // A saved public identifier alone is not signing material. Never impersonate or rotate it.
    if (!saved && this.witnessPubKeyHex) return;
    try {
      let pair = saved;
      if (!pair) {
        try {
          pair = await subtle.generateKey("ML-DSA-87", false, ["sign", "verify"]) as AnyCryptoKeyPair;
        } catch (err) {
          if (!(err instanceof Error) || err.name !== "NotSupportedError") throw err;
          pair = await subtle.generateKey("Ed25519", false, ["sign", "verify"]) as AnyCryptoKeyPair;
        }
      }
      const name = pair.publicKey.algorithm.name;
      if ((name !== "Ed25519" && name !== "ML-DSA-87") || pair.privateKey.algorithm.name !== name) return;
      const algorithm = name === "Ed25519" ? "ed25519" : "ml-dsa-87";
      const spki = new Uint8Array(await subtle.exportKey("spki", pair.publicKey));
      // Keep the original raw Ed25519 identifier in browser state and bundle metadata.
      const pubHex = name === "Ed25519"
        ? bytesToHex(new Uint8Array(await subtle.exportKey("raw", pair.publicKey))) : bytesToHex(spki);
      if (this.witnessPubKeyHex && this.witnessPubKeyHex !== pubHex) return;
      const digest = await sha256Async(authorKeyIdBytes(algorithm, spki));
      if (!saved) await this.idb.putMeta("witness-keypair", pair);
      this.witnessPubKeyHex = pubHex;
      this.signer = {
        pair, algorithm, authorPublicKeyBase64: toBase64(spki),
        authorKeyId: `${algorithm}:${bytesToHex(digest).slice(0, 16)}`,
      };
    } catch {
      // No usable/persistable Web Crypto key: local snapshots remain explicitly unsigned.
      this.signer = null;
    }
  }

  private async saveState(): Promise<void> {
    if (!this.idbAvailable) return;
    const state: PersistedState = {
      activeWorkspace: this.activeWorkspace,
      heads: this.heads,
      genesisLoaded: this.genesisLoaded,
      witnessPubKeyHex: this.witnessPubKeyHex,
      baseLabels: this.baseLabels,
    };
    await this.idb.putMeta("state", state);
  }

  /** Remember a human-friendly container label for a canonical `(B0, B1)` base pair (or container path key). */
  async rememberBaseLabels(
    specs: readonly { readonly B0: string; readonly B1: string; readonly label?: string }[],
  ): Promise<void> {
    let changed = false;
    let prefix = "";
    for (const s of specs) {
      const stepKey = `${s.B0}:${s.B1}`;
      prefix = prefix ? `${prefix}/${stepKey}` : stepKey;
      const lbl = s.label?.trim();
      if (!lbl || /^P\d+/.test(lbl) || /^χ\d+$/.test(lbl)) continue;
      if (this.baseLabels[prefix] !== lbl) {
        this.baseLabels[prefix] = lbl;
        changed = true;
      }
    }
    if (changed) await this.saveState();
  }

  /** Look up a user-assigned label for a container step path `B0:B1/B0:B1/...`. */
  getBaseLabelForPath(pathKey: string): string | undefined {
    return this.baseLabels[pathKey];
  }

  /** Export all user-assigned container labels (for snapshot metadata or swarm sync). */
  getAllBaseLabels(): Record<string, string> {
    return { ...this.baseLabels };
  }

  /** Merge incoming base labels without overwriting non-empty local ones. */
  async mergeBaseLabels(incoming: Record<string, string> | undefined | null): Promise<void> {
    if (!incoming || typeof incoming !== "object") return;
    let changed = false;
    for (const [k, v] of Object.entries(incoming)) {
      if (typeof v !== "string") continue;
      const clean = v.trim().slice(0, 64);
      if (!clean || /^P\d+/.test(clean) || /^χ\d+$/.test(clean)) continue;
      if (!this.baseLabels[k]) {
        this.baseLabels[k] = clean;
        changed = true;
      }
    }
    if (changed) await this.saveState();
  }

  private indexBlock(cid: string, bytes: Uint8Array): void {
    // Only dag-json blocks (`bagu...`) contain JSON snapshots or media manifests
    if (!cid.startsWith("bagu")) return;
    try {
      const parsed = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
      if (
        parsed &&
        parsed["version"] === 1 &&
        Array.isArray(parsed["prevCIDs"]) &&
        Array.isArray(parsed["mintCIDs"])
      ) {
        this.snapshots.set(cid, parsed as unknown as BrowserWitnessSnapshot);
      } else if (parsed && parsed["type"] === "aesa-media-manifest" && parsed["version"] === 1) {
        this.mediaManifests.set(cid, parsed as unknown as MediaManifest);
      }
    } catch {
      // ignore non-JSON
    }
  }

  get hasLoadedGenesis(): boolean {
    return this.genesisLoaded;
  }

  async markGenesisLoaded(): Promise<void> {
    this.genesisLoaded = true;
    await this.saveState();
  }

  /**
   * Wipe all local IndexedDB blocks, snapshots, workspaces, and baseLabels.
   * Marks `genesisLoaded = true` by default so the next reload stays clean unless `reloadGenesis` is requested.
   */
  async resetAll(opts: { readonly keepGenesisFlag?: boolean } = {}): Promise<void> {
    this.blocks.clear();
    this.snapshots.clear();
    this.mediaManifests.clear();
    this.activeWorkspace = "sky";
    this.heads = { sky: null };
    this.baseLabels = {};
    this.genesisLoaded = opts.keepGenesisFlag !== false;
    await this.idb.clearAll();
    await this.saveState();
  }

  getActiveWorkspace(): string {
    return this.activeWorkspace;
  }

  getActiveHeadCid(): string | null {
    return this.heads[this.activeWorkspace] ?? null;
  }

  listWorkspaces(): string[] {
    return Object.keys(this.heads).sort();
  }

  async switchWorkspace(name: string): Promise<string> {
    const clean = name.trim().replace(/[^a-zA-Z0-9._-]/g, "_") || "sky";
    if (!(clean in this.heads)) {
      this.heads[clean] = null;
    }
    this.activeWorkspace = clean;
    await this.saveState();
    return clean;
  }

  getBlock(cid: string): Uint8Array | null {
    return this.blocks.get(cid) ?? null;
  }

  getSnapshot(cid: string): BrowserWitnessSnapshot | null {
    return this.snapshots.get(cid) ?? null;
  }

  getMediaManifest(cid: string): MediaManifest | null {
    return this.mediaManifests.get(cid) ?? null;
  }

  loadMediaBytes(manifestCid: string): { readonly manifest: MediaManifest; readonly bytes: Uint8Array } | null {
    const manifest = this.mediaManifests.get(manifestCid);
    if (!manifest) return null;
    const parts: Uint8Array[] = [];
    for (const cCid of manifest.chunks) {
      const chunk = this.blocks.get(cCid);
      if (!chunk) return null;
      parts.push(chunk);
    }
    return { manifest, bytes: concatUint8(parts) };
  }

  /** Store a content-addressed block supplied by a document lens, without moving a workspace head. */
  async putVerifiedBlock(cid: string, bytes: Uint8Array): Promise<void> {
    const { codec } = parseCidV1At(decodeCidV1Bytes(cid), 0);
    if ((codec !== CODEC_RAW && codec !== CODEC_DAG_JSON) || await computeCidV1Async(bytes, codec) !== cid) {
      throw new Error('Invalid block CID');
    }
    await this.putBlock(cid, bytes);
  }

  private async putBlock(cid: string, bytes: Uint8Array): Promise<void> {
    if (!this.blocks.has(cid)) {
      this.blocks.set(cid, bytes);
      this.indexBlock(cid, bytes);
      if (this.idbAvailable) {
        await this.idb.putBlock(cid, bytes);
      }
    }
  }

  async putMintWire(wire: Uint8Array): Promise<{ readonly cid: string; readonly mint: Mint }> {
    const mint = deserializeMint(wire);
    const cid = await computeCidV1Async(wire, CODEC_RAW);
    await this.putBlock(cid, wire);
    return { cid, mint };
  }

  async storeMediaPayload(params: {
    readonly bytes: Uint8Array;
    readonly mimeType: string;
    readonly filename: string;
    readonly urlMeta?: NonNullable<MediaManifest['urlMeta']>;
  }): Promise<{ readonly manifestCid: string; readonly manifest: MediaManifest; readonly leafBytes: Uint8Array }> {
    if (params.bytes.length > MAX_MEDIA_BYTES) {
      throw new Error(`Media exceeds maximum size (${params.bytes.length} > ${MAX_MEDIA_BYTES})`);
    }
    const chunks: string[] = [];
    if (params.bytes.length === 0) {
      const empty = new Uint8Array(0);
      const cid = await computeCidV1Async(empty, CODEC_RAW);
      await this.putBlock(cid, empty);
      chunks.push(cid);
    } else {
      for (let off = 0; off < params.bytes.length; off += DEFAULT_CHUNK_SIZE) {
        const slice = params.bytes.slice(off, Math.min(params.bytes.length, off + DEFAULT_CHUNK_SIZE));
        const cCid = await computeCidV1Async(slice, CODEC_RAW);
        await this.putBlock(cCid, slice);
        chunks.push(cCid);
      }
    }
    const digestBytes = await sha256Async(params.bytes);
    const sha256Hex = bytesToHex(digestBytes);

    const manifest: MediaManifest = {
      version: 1,
      type: "aesa-media-manifest",
      kind: classifyMediaKind(params.mimeType, Boolean(params.urlMeta)),
      ...(params.urlMeta ? { urlMeta: params.urlMeta } : {}),
      mimeType: params.mimeType || "application/octet-stream",
      filename: params.filename || "file.bin",
      byteLength: params.bytes.length,
      sha256Hex,
      chunkSize: DEFAULT_CHUNK_SIZE,
      chunks,
    };
    const encoded = await encodeDagJsonBlockAsync(manifest);
    await this.putBlock(encoded.cid, encoded.bytes);

    // 36-byte AESA || sha256(manifestBytes) pointer leaf
    const mDigest = await sha256Async(encoded.bytes);
    const leafBytes = new Uint8Array(MEDIA_LEAF_BYTE_LENGTH);
    leafBytes.set(MEDIA_LEAF_MAGIC, 0);
    leafBytes.set(mDigest, 4);

    return { manifestCid: encoded.cid, manifest, leafBytes };
  }

  private async signSnapshotPayload(body: Record<string, unknown>): Promise<WitnessSignatureBlock | null> {
    if (!this.signer) return null;
    const { pair, ...identity } = this.signer;
    const msg = new TextEncoder().encode(WITNESS_SNAPSHOT_DOMAIN + canonicalJson(body));
    try {
      const subtle = globalThis.crypto.subtle;
      const name = pair.privateKey.algorithm.name;
      const sig = await subtle.sign(name, pair.privateKey, msg);
      if (!await subtle.verify(name, pair.publicKey, sig, msg)) throw new Error("Witness key mismatch");
      return { ...identity, signatureBase64: toBase64(new Uint8Array(sig)) };
    } catch {
      this.signer = null;
      return null;
    }
  }

  async commitSnapshot(params: {
    readonly mintCids: readonly string[];
    readonly reason: "mint-close" | "visit-handoff" | "session-close" | "peer-witness" | "genesis";
    readonly note?: string;
    readonly extraPrevCids?: readonly string[];
  }): Promise<{ readonly cid: string; readonly snapshot: BrowserWitnessSnapshot }> {
    const head = this.getActiveHeadCid();
    const prevSet = new Set<string>();
    if (head) prevSet.add(head);
    for (const p of params.extraPrevCids ?? []) prevSet.add(p);
    const prevCIDs = Array.from(prevSet).sort();

    const trigger: BrowserWitnessSnapshot["trigger"] =
      params.reason === "peer-witness"
        ? "witness-absorb"
        : params.reason === "session-close"
          ? "checkpoint"
          : params.reason;

    const mintObjs: Mint[] = [];
    for (const mCid of params.mintCids) {
      const raw = this.blocks.get(mCid);
      if (raw) {
        try {
          mintObjs.push(deserializeMint(raw));
        } catch {
          // ignore
        }
      }
    }
    const spectrum = computeSpectralDigest(mintObjs);
    const body = {
      version: 1 as const,
      trigger,
      workspace: this.activeWorkspace,
      createdAt: new Date().toISOString(),
      prevCIDs,
      mintCIDs: [...params.mintCids],
      spectrum,
      ...(params.note !== undefined ? { note: params.note } : {}),
    };
    const witnessSig = await this.signSnapshotPayload(body);
    const snapshot: BrowserWitnessSnapshot = witnessSig ? { ...body, witnessSig } : body;
    const encoded = await encodeDagJsonBlockAsync(snapshot);
    await this.putBlock(encoded.cid, encoded.bytes);
    this.heads[this.activeWorkspace] = encoded.cid;
    await this.saveState();
    return { cid: encoded.cid, snapshot };
  }

  collectReachableSnapshots(startHeadCid: string | null = this.getActiveHeadCid()): Array<{
    readonly cid: string;
    readonly snapshot: BrowserWitnessSnapshot;
  }> {
    if (!startHeadCid) return [];
    const visited = new Set<string>();
    const out: Array<{ cid: string; snapshot: BrowserWitnessSnapshot }> = [];
    const stack = [startHeadCid];
    while (stack.length > 0) {
      const cid = stack.pop()!;
      if (visited.has(cid)) continue;
      visited.add(cid);
      const snap = this.snapshots.get(cid);
      if (!snap) continue;
      out.push({ cid, snapshot: snap });
      for (const prev of snap.prevCIDs) {
        if (!visited.has(prev)) stack.push(prev);
      }
    }
    out.sort(
      (a, b) =>
        a.snapshot.createdAt.localeCompare(b.snapshot.createdAt) || a.cid.localeCompare(b.cid),
    );
    return out;
  }

  collectReachableMints(startHeadCid: string | null = this.getActiveHeadCid()): BrowserStoredMint[] {
    const snaps = this.collectReachableSnapshots(startHeadCid);
    const seen = new Set<string>();
    const out: BrowserStoredMint[] = [];
    for (const { snapshot } of snaps) {
      for (const mCid of snapshot.mintCIDs) {
        if (seen.has(mCid)) continue;
        seen.add(mCid);
        const wire = this.blocks.get(mCid);
        if (!wire) continue;
        try {
          const mint = deserializeMint(wire);
          out.push({ cid: mCid, wire, mint });
        } catch {
          // ignore invalid block
        }
      }
    }
    return out;
  }

  /** Import a standard IPLD CAR v1 byte stream, verifying every CIDv1 multihash + Layer-0 groove and merging its root into the active workspace. */
  async importCarV1(
    carBytes: Uint8Array,
    opts: {
      readonly pinToActiveWorkspace?: boolean;
      readonly note?: string;
      readonly verifyGrooves?: boolean;
    } = {},
  ): Promise<{
    readonly roots: readonly string[];
    readonly importedBlocks: number;
    readonly importedMints: number;
    readonly importedSnapshots: number;
    readonly rejectedMints: number;
    readonly importedWiresHex: readonly string[];
  }> {
    const decoded = await decodeCarV1Async(carBytes, true);
    const verifyGrooves = opts.verifyGrooves !== false;

    // Pre-validate every raw mint block (referenced by any snapshot or decoded as v4 mint)
    // before mutating IndexedDB so tampered/forged molecules from untrusted peers are rejected.
    const referencedMintCids = new Set<string>();
    for (const blk of decoded.blocks) {
      if (blk.codec === CODEC_DAG_JSON) {
        try {
          const obj = JSON.parse(new TextDecoder().decode(blk.bytes)) as Record<string, unknown>;
          if (obj && obj["version"] === 1 && Array.isArray(obj["mintCIDs"])) {
            for (const mCid of obj["mintCIDs"]) {
              if (typeof mCid === "string") referencedMintCids.add(mCid);
            }
          }
        } catch {
          // ignore
        }
      }
    }

    let rejectedMints = 0;
    const validMintCids = new Set<string>();
    const validMintWires = new Map<string, Uint8Array>();
    const autoBaseLabels: Record<string, string> = {};
    const utf8Dec = new TextDecoder("utf-8", { fatal: false });
    for (const blk of decoded.blocks) {
      if (blk.codec !== CODEC_RAW) continue;
      if (!referencedMintCids.has(blk.cid)) continue;
      try {
        const mint = deserializeMint(blk.bytes);
        if (verifyGrooves) {
          const check = verifyMintGroove(mint, { timeline: ROOT_TIMELINE });
          if (!check.consistent) {
            rejectedMints++;
            continue;
          }
        }
        validMintCids.add(blk.cid);
        validMintWires.set(blk.cid, blk.bytes);
        // Self-describing quine manifest auto-labeling (zero out-of-band metadata needed!)
        if (
          (mint.place.kind === "model-leaf" || mint.place.kind === "tuned-leaf") &&
          mint.place.bases.length === 1
        ) {
          const b0 = mint.place.bases[0]!;
          const rootKey = `${b0.B0}:${b0.B1}`;
          const text = utf8Dec.decode(bytesFromWord(mint.place.modelWord));
          const hdr = text.match(/^#\s+([^\s—–-]+)\s+[—–-]\s+Self-Hosting/i);
          if (hdr && hdr[1]) {
            autoBaseLabels[rootKey] = hdr[1].trim();
          }
          const entry = text.match(
            /\[\[([^\[\]]+)\]\]\s*·\s*sha256:[0-9a-fA-F]{64}\s*\(\d+B\)\s*·\s*base:([01]+:[01]+)/,
          );
          if (entry && entry[1] && entry[2]) {
            autoBaseLabels[`${rootKey}/${entry[2]}`] = entry[1].trim();
          }
        }
      } catch {
        rejectedMints++;
      }
    }
    if (Object.keys(autoBaseLabels).length > 0) {
      await this.mergeBaseLabels(autoBaseLabels);
    }

    // If a CAR references forged mints, refuse to trust its snapshots wholesale (import only verified mints)
    const carHasForgedMints = rejectedMints > 0;
    let importedBlocks = 0;
    let importedMints = 0;
    let importedSnapshots = 0;
    const importedWiresHex: string[] = [];
    const newlyVerifiedMintCids: string[] = [];

    for (const blk of decoded.blocks) {
      if (carHasForgedMints && blk.codec === CODEC_DAG_JSON) {
        // Do not persist snapshots pointing to forged mints
        continue;
      }
      if (referencedMintCids.has(blk.cid) && !validMintCids.has(blk.cid)) {
        continue;
      }
      const existed = this.blocks.has(blk.cid);
      await this.putBlock(blk.cid, blk.bytes);
      if (!existed) {
        importedBlocks++;
        if (this.snapshots.has(blk.cid)) {
          importedSnapshots++;
        } else if (validMintCids.has(blk.cid)) {
          importedMints++;
          newlyVerifiedMintCids.push(blk.cid);
          importedWiresHex.push(bytesToHex(blk.bytes));
        } else if (blk.codec === CODEC_RAW) {
          try {
            const m = deserializeMint(blk.bytes);
            if (!verifyGrooves || verifyMintGroove(m, { timeline: ROOT_TIMELINE }).consistent) {
              importedMints++;
              newlyVerifiedMintCids.push(blk.cid);
              importedWiresHex.push(bytesToHex(blk.bytes));
            }
          } catch {
            // media chunk or other raw block
          }
        }
      }
    }

    if (opts.pinToActiveWorkspace !== false) {
      if (carHasForgedMints) {
        if (newlyVerifiedMintCids.length > 0) {
          await this.commitSnapshot({
            mintCids: newlyVerifiedMintCids,
            reason: "peer-witness",
            note: `${opts.note ?? "Imported CAR v1"} (quarantined ${rejectedMints} invalid mint(s))`,
          });
        }
      } else if (decoded.roots.length > 0) {
        const currentHead = this.getActiveHeadCid();
        const rootSnapshots = decoded.roots.filter((r) => this.snapshots.has(r));
        if (rootSnapshots.length > 0) {
          if (!currentHead) {
            this.heads[this.activeWorkspace] = rootSnapshots[0]!;
            await this.saveState();
          } else if (!rootSnapshots.includes(currentHead)) {
            await this.commitSnapshot({
              mintCids: [],
              reason: "peer-witness",
              note: opts.note ?? "Imported CAR v1",
              extraPrevCids: rootSnapshots,
            });
          }
        }
      }
    }

    return {
      roots: decoded.roots,
      importedBlocks,
      importedMints,
      importedSnapshots,
      rejectedMints,
      importedWiresHex,
    };
  }

  /** Export the active workspace's complete causal DAG (snapshots + raw mints + media) as standard IPLD CAR v1 bytes. */
  exportCarV1({ includeMedia = true } = {}): Uint8Array {
    const head = this.getActiveHeadCid();
    const roots = head ? [head] : [];
    const blocks: Array<{ cid: string; bytes: Uint8Array }> = [];
    const seen = new Set<string>();
    const addBlock = (cid: string) => {
      if (seen.has(cid)) return;
      const bytes = this.blocks.get(cid);
      if (!bytes) return;
      seen.add(cid);
      blocks.push({ cid, bytes });
    };

    const snaps = this.collectReachableSnapshots(head);
    for (const { cid, snapshot } of snaps) {
      addBlock(cid);
      for (const mCid of snapshot.mintCIDs) {
        addBlock(mCid);
      }
    }
    // This registry is global, not scoped to the exported head.
    if (includeMedia) for (const [mCid, manifest] of this.mediaManifests) {
      addBlock(mCid);
      for (const chCid of manifest.chunks) {
        addBlock(chCid);
      }
    }
    return encodeCarV1Sync(roots, blocks);
  }

  exportDagBundle(): Record<string, unknown> {
    const head = this.getActiveHeadCid();
    const snaps = this.collectReachableSnapshots(head);
    const snapshotsObj: Record<string, BrowserWitnessSnapshot> = {};
    const mintsObj: Record<string, string> = {};
    for (const { cid, snapshot } of snaps) {
      snapshotsObj[cid] = snapshot;
      for (const mCid of snapshot.mintCIDs) {
        const wire = this.blocks.get(mCid);
        if (wire) mintsObj[mCid] = bytesToHex(wire);
      }
    }
    return {
      format: "aesa-dag-bundle-v1",
      workspace: this.activeWorkspace,
      headCid: head,
      exportedAt: new Date().toISOString(),
      witnessPubKeyHex: this.witnessPubKeyHex,
      snapshots: snapshotsObj,
      mints: mintsObj,
    };
  }

  getSummary(): BrowserDagSummary {
    const head = this.getActiveHeadCid();
    const activeMints = this.collectReachableMints(head);
    const activeSpectrum =
      activeMints.length > 0 ? computeSpectralDigest(activeMints.map((m) => m.mint)) : null;
    const allMintCids = new Set<string>();
    for (const snap of this.snapshots.values()) {
      for (const cid of snap.mintCIDs) allMintCids.add(cid);
    }
    return {
      storeDir: this.idbAvailable ? "IndexedDB://aesa-witness-dag-v1" : "memory://ephemeral",
      witnessPubKeyHex: this.witnessPubKeyHex,
      authorKeyId: this.signer?.authorKeyId ?? "unsigned",
      activeWorkspace: this.activeWorkspace,
      workspaces: this.listWorkspaces(),
      headCid: head,
      totalBlocks: this.blocks.size,
      totalSnapshots: this.snapshots.size,
      totalUniqueMints: allMintCids.size,
      activeMintCount: activeMints.length,
      latestSpectrum: activeSpectrum,
      activeSpectrum,
      equivocations: [],
      browserNative: true,
    };
  }
}
