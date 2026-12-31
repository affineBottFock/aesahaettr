/**
 * Layer-1 Append-Only IPLD / Witness DAG Local Store (`mvp-0/storage/dag.ts`).
 *
 * Implements the Layer-1 Witness DAG (`docs/03-layer1-witness-and-sync.md`, `PAPER.md` §4):
 *   - **Strict boundary:** Never mutates or extends `core/` v4 wire bytes. Every mint is
 *     content-addressed by its exact lossless `serializeMint` bytes (`CODEC_RAW`, CIDv1).
 *   - **Append-only immutable blockstore:** Stored on disk under `.aesa-store/` as:
 *       - `blocks/<cid>.bin`      (immutable content-addressed blocks: raw v4 mints & dag-json snapshots)
 *       - `heads.json`            (mutable workspace head pointers & local observer key reference)
 *       - `identity.json`         (local observer keypair — supports Ed25519 or PQ ML-DSA / SLH-DSA)
 *   - **Causal Witness Snapshots:** Every frontier update (mint-close, container visit handoff,
 *     or peer witness-absorb) appends an immutable `WitnessSnapshot` block containing:
 *       `prevCIDs`, `mintCIDs`, `spectrum` (compact wave header), optional `note`, and
 *       optional PQ/Ed25519 signature over the unsigned canonical snapshot body.
 *   - **Offline Equivocation Detection (`detectEquivocation`):** Given a set of signed
 *     snapshots in the DAG, detects when the same `authorKeyId` signed two divergent
 *     history heads where neither is a causal ancestor of the other!
 *   - **No silent deletion:** `switchWorkspace` / view clearing changes workspace pointers
 *     only; stored CID blocks remain append-only and intact on disk.
 */

import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  type Mint,
  deserializeMint,
  serializeMint,
  verifyMintGroove,
} from "../core/record/index.ts";
import {
  DEFAULT_SIGNATURE_ALGORITHM,
  WITNESS_SNAPSHOT_DOMAIN,
  assertAuthorKeyPair,
  isSignatureAlgorithm,
  type AuthorKeyPair,
  type SignatureAlgorithm,
  computeAuthorKeyId,
  deriveTimelineBallFromPubKey,
  generateAuthorKeyPair,
  signDomainBytes,
  verifyDomainBytes,
} from "../userland/envelope.ts";
import {
  CODEC_DAG_JSON,
  CODEC_RAW,
  canonicalJson,
  computeCidV1,
  encodeDagJsonBlock,
  isValidCidV1,
} from "./cid.ts";
import {
  type SpectralDigest,
  computeSpectralDigest,
  isEmptyVisitMint,
} from "./spectrum.ts";

export const SNAPSHOT_SCHEMA_VERSION = 1 as const;
const SNAPSHOT_SIG_DOMAIN = new TextEncoder().encode(WITNESS_SNAPSHOT_DOMAIN);

export type SnapshotTrigger =
  | "genesis"
  | "mint-close"
  | "visit-handoff"
  | "witness-absorb"
  | "checkpoint";

export type WitnessSignatureBlock = {
  readonly algorithm: SignatureAlgorithm;
  readonly authorKeyId: string;
  readonly authorPublicKeyBase64: string;
  readonly signatureBase64: string;
};

/** Unsigned canonical payload of a Layer-1 Witness Snapshot. */
export type WitnessSnapshotBody = {
  readonly version: typeof SNAPSHOT_SCHEMA_VERSION;
  readonly trigger: SnapshotTrigger;
  readonly workspace: string;
  readonly createdAt: string;
  /** Causal Merkle-DAG parent snapshot CIDs (self head + any witnessed peer CIDs). */
  readonly prevCIDs: readonly string[];
  /** Ordered content-addressed CIDs of raw `core/record` v4 mint blocks included in this snapshot. */
  readonly mintCIDs: readonly string[];
  /** Compact fixed-size wave impression (power spectrum + depth profile + visit fraction). */
  readonly spectrum: SpectralDigest;
  /** Optional human/machine annotation (e.g. container label or witness note). */
  readonly note?: string;
};

/** Signed (or unsigned anonymous) immutable IPLD `dag-json` snapshot node. */
export type WitnessSnapshot = WitnessSnapshotBody & {
  readonly witnessSig?: WitnessSignatureBlock;
};

export type StoredSnapshotRecord = {
  readonly cid: string;
  readonly snapshot: WitnessSnapshot;
};

export type StoredMintRecord = {
  readonly cid: string;
  readonly wireBytes: Uint8Array;
  readonly mint: Mint;
};

export type EquivocationProof = {
  readonly authorKeyId: string;
  readonly headA: string;
  readonly headB: string;
  readonly commonAncestors: readonly string[];
  readonly reason: string;
};

export type DagStoreSummary = {
  readonly storeDir: string;
  readonly activeWorkspace: string;
  readonly workspaces: readonly string[];
  readonly headCid: string | null;
  readonly totalBlocks: number;
  readonly totalSnapshots: number;
  readonly totalMints: number;
  readonly emptyVisitMints: number;
  readonly authorKeyId: string;
  readonly authorAlgorithm: SignatureAlgorithm;
  readonly latestSpectrum: SpectralDigest | null;
  readonly equivocations: readonly EquivocationProof[];
};

type HeadsIndexFile = {
  version: 1;
  activeWorkspace: string;
  /** workspaceName -> latest snapshot CID */
  heads: Record<string, string | null>;
  /** All known snapshot CIDs in insertion order (for fast traversal without scanning raw mints). */
  snapshotCids: string[];
  /** All known raw mint CIDs. */
  mintCids: string[];
  /** Optional UI metadata per mint CID (advisory only — never alters core/ v4 bytes). */
  mintMeta: Record<
    string,
    {
      readonly label?: string;
      readonly containerLabel?: string;
      readonly presetId?: string;
      readonly timelineModulus?: string;
      readonly timelineResidue?: string;
      readonly isVisit?: boolean;
      readonly baseLabels?: readonly (string | undefined)[];
    }
  >;
};

type IdentityFile = {
  version: 1;
  algorithm: SignatureAlgorithm;
  publicKeyBase64: string;
  privateKeyBase64: string;
};

/** Verify the cryptographic signature attached to a `WitnessSnapshot` (if present). */
export function verifyWitnessSnapshotSignature(snapshot: WitnessSnapshot): {
  readonly signed: boolean;
  readonly valid: boolean;
  readonly authorKeyId: string | null;
} {
  if (snapshot.witnessSig === undefined) {
    return { signed: false, valid: true, authorKeyId: null };
  }
  const { witnessSig, ...body } = snapshot;
  if (!witnessSig || !isSignatureAlgorithm(witnessSig.algorithm) ||
      typeof witnessSig.authorPublicKeyBase64 !== "string" || typeof witnessSig.signatureBase64 !== "string") {
    return { signed: true, valid: false, authorKeyId: null };
  }
  const canonicalBody = new TextEncoder().encode(canonicalJson(body));
  const pubBytes = new Uint8Array(Buffer.from(witnessSig.authorPublicKeyBase64, "base64"));
  const sigBytes = new Uint8Array(Buffer.from(witnessSig.signatureBase64, "base64"));
  const computedId = computeAuthorKeyId(pubBytes, witnessSig.algorithm);
  if (computedId !== witnessSig.authorKeyId) {
    return { signed: true, valid: false, authorKeyId: witnessSig.authorKeyId };
  }
  const ok = verifyDomainBytes(SNAPSHOT_SIG_DOMAIN, canonicalBody, pubBytes, sigBytes, witnessSig.algorithm);
  return { signed: true, valid: ok, authorKeyId: witnessSig.authorKeyId };
}

/**
 * Sign a `WitnessSnapshotBody` with an `AuthorKeyPair` (Ed25519 or PQ ML-DSA / SLH-DSA)
 * and encode it into a deterministic `dag-json` IPLD block + CIDv1.
 */
export function buildSignedSnapshot(
  body: WitnessSnapshotBody,
  author?: AuthorKeyPair | null,
): { readonly cid: string; readonly bytes: Uint8Array; readonly snapshot: WitnessSnapshot } {
  const canonicalBody = new TextEncoder().encode(canonicalJson(body));
  let snapshot: WitnessSnapshot = body;
  if (author) {
    const sig = signDomainBytes(SNAPSHOT_SIG_DOMAIN, canonicalBody, author);
    snapshot = {
      ...body,
      witnessSig: {
        algorithm: author.algorithm,
        authorKeyId: author.keyId,
        authorPublicKeyBase64: Buffer.from(author.publicKeyDer).toString("base64"),
        signatureBase64: Buffer.from(sig).toString("base64"),
      },
    };
  }
  const { cid, bytes } = encodeDagJsonBlock(snapshot);
  return { cid, bytes, snapshot };
}

/**
 * Append-only disk-backed (or in-memory when `storeDir === null`) Layer-1 IPLD Witness DAG store.
 */
export class WitnessDagStore {
  readonly storeDir: string | null;
  private readonly blocksDir: string | null;
  private readonly headsPath: string | null;
  private readonly identityPath: string | null;
  private readonly memBlocks = new Map<string, Uint8Array>();
  private index: HeadsIndexFile;
  private readonly snapshotCidSet = new Set<string>();
  private readonly mintCidSet = new Set<string>();
  private readonly knownDiskBlocks = new Set<string>();
  private batchDepth = 0;
  private indexDirty = false;
  private lastHeadsStamp = "";
  private author: AuthorKeyPair;

  constructor(
    opts: {
      readonly storeDir?: string | null;
      readonly algorithm?: SignatureAlgorithm;
      readonly author?: AuthorKeyPair;
      readonly defaultWorkspace?: string;
    } = {},
  ) {
    const defaultWs = opts.defaultWorkspace ?? "default";
    this.storeDir = opts.storeDir === undefined ? null : opts.storeDir;
    this.blocksDir = this.storeDir ? join(this.storeDir, "blocks") : null;
    this.headsPath = this.storeDir ? join(this.storeDir, "heads.json") : null;
    this.identityPath = this.storeDir ? join(this.storeDir, "identity.json") : null;

    if (this.storeDir && this.blocksDir) {
      mkdirSync(this.blocksDir, { recursive: true });
    }

    this.author = opts.author ?? this.loadOrCreateIdentity(opts.algorithm ?? DEFAULT_SIGNATURE_ALGORITHM);
    this.index = this.loadOrCreateIndex(defaultWs);
    this.syncIndexSetsFromMemory();
  }

  private computeHeadsStamp(): string {
    if (!this.headsPath || !existsSync(this.headsPath)) return "";
    const st = statSync(this.headsPath);
    return `${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`;
  }

  private syncIndexSetsFromMemory(): void {
    this.snapshotCidSet.clear();
    this.mintCidSet.clear();
    for (const cid of this.index.snapshotCids) this.snapshotCidSet.add(cid);
    for (const cid of this.index.mintCids) this.mintCidSet.add(cid);
  }

  /**
   * Reload `heads.json` if another process (e.g. `aesa cut` / `aesa mint` CLI running while
   * `aesa serve` is open against the same `--store` directory) atomically replaced `heads.json`.
   */
  reloadIndexIfChanged(): void {
    if (!this.headsPath || this.batchDepth > 0 || !existsSync(this.headsPath)) return;
    const stamp = this.computeHeadsStamp();
    if (!stamp || stamp === this.lastHeadsStamp) return;
    const raw = JSON.parse(readFileSync(this.headsPath, "utf8")) as Partial<HeadsIndexFile>;
    const fallbackWs = this.index.activeWorkspace || "default";
    this.index = {
      version: 1,
      activeWorkspace: raw.activeWorkspace ?? fallbackWs,
      heads: raw.heads ?? { [fallbackWs]: null },
      snapshotCids: raw.snapshotCids ?? [],
      mintCids: raw.mintCids ?? [],
      mintMeta: raw.mintMeta ?? {},
    };
    this.lastHeadsStamp = stamp;
    this.syncIndexSetsFromMemory();
  }

  getAuthor(): AuthorKeyPair {
    return this.author;
  }

  getActiveWorkspace(): string {
    this.reloadIndexIfChanged();
    return this.index.activeWorkspace;
  }

  getWorkspaces(): string[] {
    this.reloadIndexIfChanged();
    return Object.keys(this.index.heads).sort();
  }

  getHeadCid(workspace?: string): string | null {
    this.reloadIndexIfChanged();
    const ws = workspace ?? this.index.activeWorkspace;
    return this.index.heads[ws] ?? null;
  }

  private loadOrCreateIdentity(algorithm: SignatureAlgorithm): AuthorKeyPair {
    if (this.identityPath && existsSync(this.identityPath)) {
      const parsed = JSON.parse(readFileSync(this.identityPath, "utf8")) as IdentityFile;
      const publicKeyDer = new Uint8Array(Buffer.from(parsed.publicKeyBase64, "base64"));
      const privateKeyDer = new Uint8Array(Buffer.from(parsed.privateKeyBase64, "base64"));
      assertAuthorKeyPair({ algorithm: parsed.algorithm, publicKeyDer, privateKeyDer });
      return {
        algorithm: parsed.algorithm,
        publicKeyDer,
        privateKeyDer,
        keyId: computeAuthorKeyId(publicKeyDer, parsed.algorithm),
        defaultTimeline: deriveTimelineBallFromPubKey(publicKeyDer),
      };
    }
    const fresh = generateAuthorKeyPair(undefined, algorithm);
    if (this.identityPath) {
      const file: IdentityFile = {
        version: 1,
        algorithm: fresh.algorithm,
        publicKeyBase64: Buffer.from(fresh.publicKeyDer).toString("base64"),
        privateKeyBase64: Buffer.from(fresh.privateKeyDer).toString("base64"),
      };
      this.atomicWriteFile(this.identityPath, JSON.stringify(file, null, 2) + "\n");
    }
    return fresh;
  }

  private loadOrCreateIndex(defaultWorkspace: string): HeadsIndexFile {
    if (this.headsPath && existsSync(this.headsPath)) {
      try {
        const raw = JSON.parse(readFileSync(this.headsPath, "utf8")) as Partial<HeadsIndexFile>;
        this.lastHeadsStamp = this.computeHeadsStamp();
        return {
          version: 1,
          activeWorkspace: raw.activeWorkspace ?? defaultWorkspace,
          heads: raw.heads ?? { [defaultWorkspace]: null },
          snapshotCids: raw.snapshotCids ?? [],
          mintCids: raw.mintCids ?? [],
          mintMeta: raw.mintMeta ?? {},
        };
      } catch {
        // Corrupted heads.json — fall back to rebuilding from immutable blocks/*.bin
        return this.buildIndexFromDiskBlocks(defaultWorkspace);
      }
    }
    // Missing heads.json — if immutable blocks/*.bin exist on disk, recover them automatically!
    if (this.blocksDir && existsSync(this.blocksDir)) {
      const entries = readdirSync(this.blocksDir);
      if (entries.some((f) => f.endsWith(".bin"))) {
        return this.buildIndexFromDiskBlocks(defaultWorkspace);
      }
    }
    const fresh: HeadsIndexFile = {
      version: 1,
      activeWorkspace: defaultWorkspace,
      heads: { [defaultWorkspace]: null },
      snapshotCids: [],
      mintCids: [],
      mintMeta: {},
    };
    this.saveIndex(fresh);
    return fresh;
  }

  /**
   * Scan `blocks/*.bin` (plus in-memory blocks) and reconstruct `heads.json` purely from
   * immutable, integrity-checked content-addressed blocks. Corrupt blocks on disk are
   * skipped rather than aborting recovery.
   */
  private buildIndexFromDiskBlocks(defaultWorkspace: string, priorHeads?: HeadsIndexFile["heads"]): HeadsIndexFile {
    const recoveredSnaps: { cid: string; snapshot: WitnessSnapshot }[] = [];
    const recoveredMintCids: string[] = [];

    const inspectBlock = (cid: string, bytes: Uint8Array) => {
      if (!isValidCidV1(cid)) return;
      if (computeCidV1(bytes, CODEC_DAG_JSON) === cid) {
        try {
          const parsed = JSON.parse(new TextDecoder().decode(bytes)) as Partial<WitnessSnapshot>;
          if (
            parsed &&
            parsed.version === SNAPSHOT_SCHEMA_VERSION &&
            typeof parsed.trigger === "string" &&
            typeof parsed.workspace === "string" &&
            Array.isArray(parsed.prevCIDs) &&
            Array.isArray(parsed.mintCIDs) &&
            typeof parsed.spectrum === "object"
          ) {
            const snap = parsed as WitnessSnapshot;
            const sig = verifyWitnessSnapshotSignature(snap);
            if (!sig.signed || sig.valid) {
              recoveredSnaps.push({ cid, snapshot: snap });
            }
          }
        } catch {
          // non-snapshot dag-json block (e.g. MediaManifest, civic block)
        }
        return;
      }
      if (computeCidV1(bytes, CODEC_RAW) === cid) {
        try {
          const mint = deserializeMint(bytes);
          if (verifyMintGroove(mint).consistent) {
            recoveredMintCids.push(cid);
          }
        } catch {
          // non-mint raw block (e.g. media chunk)
        }
      }
    };

    if (this.blocksDir && existsSync(this.blocksDir)) {
      for (const fname of readdirSync(this.blocksDir).sort()) {
        if (!fname.endsWith(".bin")) continue;
        const cid = fname.slice(0, -4);
        try {
          const bytes = new Uint8Array(readFileSync(join(this.blocksDir, fname)));
          this.knownDiskBlocks.add(cid);
          inspectBlock(cid, bytes);
        } catch {
          // ignore unreadable entry
        }
      }
    }
    for (const [cid, bytes] of this.memBlocks.entries()) {
      inspectBlock(cid, bytes);
    }

    // Sort snapshots chronologically by createdAt then CID for deterministic ordering
    recoveredSnaps.sort((a, b) => {
      if (a.snapshot.createdAt !== b.snapshot.createdAt) {
        return a.snapshot.createdAt < b.snapshot.createdAt ? -1 : 1;
      }
      return a.cid < b.cid ? -1 : a.cid > b.cid ? 1 : 0;
    });

    // Rebuild the catalogue for everyone, but infer local history only from a
    // unique, locally signed tip. An import is not a workspace selection, and
    // neither timestamps nor CID ordering resolve a fork on the observer's behalf.
    const tips = new Map<string, Set<string>>([[defaultWorkspace, new Set()]]);
    for (const { cid, snapshot } of recoveredSnaps) {
      if (snapshot.witnessSig?.authorKeyId !== this.author.keyId) continue;
      const ws = snapshot.workspace;
      if (!tips.has(ws)) tips.set(ws, new Set());
      tips.get(ws)!.add(cid);
    }
    for (const { snapshot } of recoveredSnaps) {
      if (snapshot.witnessSig?.authorKeyId !== this.author.keyId) continue;
      const candidates = tips.get(snapshot.workspace)!;
      for (const parent of snapshot.prevCIDs) candidates.delete(parent);
    }
    const heads: Record<string, string | null> = Object.fromEntries(
      [...tips].map(([ws, candidates]) => [ws, candidates.size === 1 ? [...candidates][0]! : null]),
    );
    // An explicit catalogue rebuild still has the observer's selections (even
    // unsigned heads and empty workspaces). Preserve them if still available.
    const snapshotCids = new Set(recoveredSnaps.map(s => s.cid));
    for (const [ws, cid] of Object.entries(priorHeads ?? {})) {
      if (cid === null || snapshotCids.has(cid)) heads[ws] = cid;
    }

    const rebuilt: HeadsIndexFile = {
      version: 1,
      activeWorkspace: defaultWorkspace,
      heads,
      snapshotCids: [...snapshotCids],
      mintCids: Array.from(new Set(recoveredMintCids)),
      mintMeta: {},
    };
    this.saveIndex(rebuilt, true);
    return rebuilt;
  }

  /**
   * Explicitly rebuild `heads.json` from immutable `blocks/*.bin` on disk (or in-memory blocks).
   * Useful after a crash, partial deletion, or manual block copying.
   */
  rebuildIndexFromBlocks(): {
    readonly recoveredSnapshots: number;
    readonly recoveredMints: number;
    readonly workspaces: readonly string[];
  } {
    this.index = this.buildIndexFromDiskBlocks(this.index.activeWorkspace, this.index.heads);
    this.syncIndexSetsFromMemory();
    return {
      recoveredSnapshots: this.index.snapshotCids.length,
      recoveredMints: this.index.mintCids.length,
      workspaces: Object.keys(this.index.heads).sort(),
    };
  }

  private atomicWriteFile(targetPath: string, data: string | Uint8Array): void {
    const tmpPath = `${targetPath}.${process.pid}.${Math.random().toString(36).slice(2, 10)}.tmp`;
    try {
      writeFileSync(tmpPath, data, { flag: "wx", mode: targetPath === this.identityPath ? 0o600 : 0o666 });
      renameSync(tmpPath, targetPath);
    } catch (err) {
      try {
        if (existsSync(tmpPath)) unlinkSync(tmpPath);
      } catch {
        // ignore cleanup errors
      }
      throw err;
    }
  }

  /**
   * Execute multiple store mutations (`putMint`, `registerExternalSnapshotCid`, `appendSnapshot`)
   * and flush `heads.json` atomically **once** at the end of the outermost batch.
   * Turns 1,500-mint writes from O(N^2) gigabytes of index rewrites into O(N) + 1 atomic rename.
   */
  withIndexBatch<T>(fn: () => T): T {
    if (this.batchDepth === 0) this.reloadIndexIfChanged();
    this.batchDepth++;
    try {
      return fn();
    } finally {
      this.batchDepth--;
      if (this.batchDepth === 0 && this.indexDirty) {
        this.indexDirty = false;
        this.saveIndex(this.index, true);
      }
    }
  }

  private saveIndex(index: HeadsIndexFile = this.index, force = false): void {
    if (!this.headsPath) return;
    if (!force && this.batchDepth > 0) {
      this.indexDirty = true;
      return;
    }
    this.atomicWriteFile(this.headsPath, JSON.stringify(index, null, 2) + "\n");
    this.lastHeadsStamp = this.computeHeadsStamp();
  }

  private blockPathFor(cid: string): string {
    return join(this.blocksDir!, `${cid}.bin`);
  }

  private addSnapshotCid(cid: string): boolean {
    if (this.snapshotCidSet.has(cid)) return false;
    this.snapshotCidSet.add(cid);
    this.index.snapshotCids.push(cid);
    return true;
  }

  private addMintCid(cid: string): boolean {
    if (this.mintCidSet.has(cid)) return false;
    this.mintCidSet.add(cid);
    this.index.mintCids.push(cid);
    return true;
  }

  /** Write an immutable content-addressed block (idempotent + crash-safe atomic rename). */
  putRawBlock(cid: string, bytes: Uint8Array): void {
    if (!isValidCidV1(cid)) throw new Error(`Invalid CIDv1: ${cid}`);
    this.memBlocks.set(cid, new Uint8Array(bytes));
    if (this.blocksDir && !this.knownDiskBlocks.has(cid)) {
      const filePath = this.blockPathFor(cid);
      if (!existsSync(filePath)) {
        this.atomicWriteFile(filePath, bytes);
      }
      this.knownDiskBlocks.add(cid);
    }
  }

  /** Read an immutable content-addressed block by CIDv1 (returns null if absent). */
  getRawBlock(cid: string): Uint8Array | null {
    const cached = this.memBlocks.get(cid);
    if (cached) return new Uint8Array(cached);
    if (this.blocksDir) {
      const filePath = this.blockPathFor(cid);
      if (existsSync(filePath)) {
        const bytes = new Uint8Array(readFileSync(filePath));
        this.memBlocks.set(cid, bytes);
        this.knownDiskBlocks.add(cid);
        return new Uint8Array(bytes);
      }
    }
    return null;
  }

  hasBlock(cid: string): boolean {
    if (this.memBlocks.has(cid) || this.knownDiskBlocks.has(cid)) return true;
    if (this.blocksDir && existsSync(this.blockPathFor(cid))) {
      this.knownDiskBlocks.add(cid);
      return true;
    }
    return false;
  }

  /**
   * Persist a raw `core/record` v4 `Mint` molecule as an immutable `CODEC_RAW` IPLD block.
   * Re-verifies `verifyMintGroove(mint)` before writing.
   */
  putMint(
    mintOrWire: Mint | Uint8Array,
    meta?: HeadsIndexFile["mintMeta"][string],
  ): StoredMintRecord {
    this.reloadIndexIfChanged();
    const wireBytes =
      mintOrWire instanceof Uint8Array ? new Uint8Array(mintOrWire) : serializeMint(mintOrWire);
    const mint = deserializeMint(wireBytes);
    const check = verifyMintGroove(mint);
    if (!check.consistent) {
      throw new Error(`Refusing to persist groove-inconsistent mint at p=${mint.p.toString()}`);
    }
    const cid = computeCidV1(wireBytes, CODEC_RAW);
    this.putRawBlock(cid, wireBytes);

    const added = this.addMintCid(cid);
    if (meta) {
      this.index.mintMeta[cid] = { ...this.index.mintMeta[cid], ...meta };
    }
    if (added || meta) {
      this.saveIndex();
    }
    return { cid, wireBytes, mint };
  }

  /**
   * Persist a batch of raw `core/record` v4 `Mint` molecules with a single atomic `heads.json` flush.
   */
  putMintBatch(
    items: readonly {
      readonly mintOrWire: Mint | Uint8Array;
      readonly meta?: HeadsIndexFile["mintMeta"][string];
    }[],
  ): StoredMintRecord[] {
    return this.withIndexBatch(() => items.map((item) => this.putMint(item.mintOrWire, item.meta)));
  }

  getMint(cid: string): StoredMintRecord | null {
    const wireBytes = this.getRawBlock(cid);
    if (!wireBytes) return null;
    // Verify content integrity against CID!
    if (computeCidV1(wireBytes, CODEC_RAW) !== cid) {
      throw new Error(`Corrupted raw mint block for CID ${cid}`);
    }
    const mint = deserializeMint(wireBytes);
    return { cid, wireBytes, mint };
  }

  getMintMeta(cid: string): HeadsIndexFile["mintMeta"][string] | undefined {
    this.reloadIndexIfChanged();
    return this.index.mintMeta[cid];
  }

  /** Read and integrity-check a `WitnessSnapshot` block by CIDv1. */
  getSnapshot(cid: string): StoredSnapshotRecord | null {
    const bytes = this.getRawBlock(cid);
    if (!bytes) return null;
    if (computeCidV1(bytes, CODEC_DAG_JSON) !== cid) {
      throw new Error(`Corrupted snapshot block for CID ${cid}`);
    }
    const snapshot = JSON.parse(new TextDecoder().decode(bytes)) as WitnessSnapshot;
    return { cid, snapshot };
  }

  /**
   * Append a new immutable `WitnessSnapshot` advancing the active (or specified) workspace head.
   * Automatically computes the compact `SpectralDigest` wave header across all mints reachable
   * from the workspace's causal frontier!
   */
  appendSnapshot(params: {
    readonly trigger: SnapshotTrigger;
    readonly mintCIDs: readonly string[];
    readonly extraPrevCIDs?: readonly string[];
    readonly workspace?: string;
    readonly note?: string;
    readonly sign?: boolean;
    readonly authorOverride?: AuthorKeyPair;
  }): StoredSnapshotRecord {
    this.reloadIndexIfChanged();
    const workspace = params.workspace ?? this.index.activeWorkspace;
    const currentHead = this.index.heads[workspace] ?? null;

    const prevSet = new Set<string>();
    if (currentHead) prevSet.add(currentHead);
    if (params.extraPrevCIDs) {
      for (const p of params.extraPrevCIDs) {
        if (isValidCidV1(p)) prevSet.add(p);
      }
    }
    const prevCIDs = Array.from(prevSet).sort();

    // Deduplicate mintCIDs while verifying every referenced mint block exists locally
    const uniqueMintCIDs = Array.from(new Set(params.mintCIDs));
    const frontierMints: Mint[] = [];
    const seenMintCids = new Set<string>();

    // Collect existing frontier mints from causal ancestors so the snapshot's wave header
    // reflects the cumulative workspace sky impression
    for (const prevCid of prevCIDs) {
      for (const mRec of this.collectReachableMints(prevCid)) {
        if (!seenMintCids.has(mRec.cid)) {
          seenMintCids.add(mRec.cid);
          frontierMints.push(mRec.mint);
        }
      }
    }
    for (const mCid of uniqueMintCIDs) {
      const mRec = this.getMint(mCid);
      if (!mRec) throw new Error(`Missing mint block ${mCid} referenced by snapshot`);
      if (!seenMintCids.has(mCid)) {
        seenMintCids.add(mCid);
        frontierMints.push(mRec.mint);
      }
    }

    const spectrum = computeSpectralDigest(frontierMints);
    const body: WitnessSnapshotBody = {
      version: SNAPSHOT_SCHEMA_VERSION,
      trigger: params.trigger,
      workspace,
      createdAt: new Date().toISOString(),
      prevCIDs,
      mintCIDs: uniqueMintCIDs,
      spectrum,
      ...(params.note !== undefined ? { note: params.note } : {}),
    };

    const signer = params.sign === false ? null : (params.authorOverride ?? this.author);
    const { cid, bytes, snapshot } = buildSignedSnapshot(body, signer);

    this.putRawBlock(cid, bytes);
    this.addSnapshotCid(cid);
    this.index.heads[workspace] = cid;
    this.saveIndex();

    return { cid, snapshot };
  }

  /**
   * Absorb an external peer's signed `WitnessSnapshot` block (plus its raw mint blocks) into
   * the local DAG and cut a `witness-absorb` snapshot pinning `peerSnapshotCid` in `prevCIDs`!
   * Cost-of-observation = causal pinning (`docs/03-layer1-witness-and-sync.md`).
   */
  absorbPeerSnapshot(params: {
    readonly snapshotBytes: Uint8Array;
    readonly mintBlocks: Readonly<Record<string, Uint8Array>>;
    readonly workspace?: string;
    readonly note?: string;
  }): {
    readonly peerCid: string;
    readonly peerSigValid: boolean;
    readonly localAbsorbSnapshot: StoredSnapshotRecord;
  } {
    const peerCid = computeCidV1(params.snapshotBytes, CODEC_DAG_JSON);
    const peerSnap = JSON.parse(new TextDecoder().decode(params.snapshotBytes)) as WitnessSnapshot;
    const sigCheck = verifyWitnessSnapshotSignature(peerSnap);
    if (sigCheck.signed && !sigCheck.valid) {
      throw new Error(`Invalid witness signature on peer snapshot ${peerCid}`);
    }

    return this.withIndexBatch(() => {
      // Verify and store all referenced raw mint blocks first (re-checking core/ grooves!)
      for (const mCid of peerSnap.mintCIDs) {
        if (this.hasBlock(mCid)) continue;
        const raw = params.mintBlocks[mCid];
        if (!raw) throw new Error(`Missing raw mint block ${mCid} in peer bundle`);
        const actualCid = computeCidV1(raw, CODEC_RAW);
        if (actualCid !== mCid) {
          throw new Error(`CID mismatch for peer mint block: expected ${mCid}, got ${actualCid}`);
        }
        this.putMint(raw);
      }

      this.putRawBlock(peerCid, params.snapshotBytes);
      this.addSnapshotCid(peerCid);

      const localAbsorbSnapshot = this.appendSnapshot({
        trigger: "witness-absorb",
        mintCIDs: [],
        extraPrevCIDs: [peerCid],
        ...(params.workspace !== undefined ? { workspace: params.workspace } : {}),
        note: params.note ?? `Witnessed peer snapshot ${peerCid.slice(0, 18)}…`,
      });

      return {
        peerCid,
        peerSigValid: sigCheck.signed && sigCheck.valid,
        localAbsorbSnapshot,
      };
    });
  }

  /**
   * Switch or create a named local workspace (replaces destructive "Clear Mints":
   * existing CID blocks and prior workspaces remain 100% immutable on disk!).
   */
  switchWorkspace(name: string): { readonly workspace: string; readonly headCid: string | null } {
    this.reloadIndexIfChanged();
    const clean = name.trim().replace(/[^a-zA-Z0-9._-]/g, "-").slice(0, 48) || "default";
    if (!(clean in this.index.heads)) {
      this.index.heads[clean] = null;
    }
    this.index.activeWorkspace = clean;
    this.saveIndex();
    return { workspace: clean, headCid: this.index.heads[clean] ?? null };
  }

  /** Collect all ancestor snapshot CIDs reachable from `startCid` (inclusive). */
  collectAncestorSnapshotCids(startCid: string): Set<string> {
    const visited = new Set<string>();
    const stack = [startCid];
    while (stack.length > 0) {
      const cid = stack.pop()!;
      if (visited.has(cid)) continue;
      visited.add(cid);
      const rec = this.getSnapshot(cid);
      if (!rec) continue;
      for (const p of rec.snapshot.prevCIDs) {
        if (!visited.has(p)) stack.push(p);
      }
    }
    return visited;
  }

  /**
   * Collect all distinct `StoredMintRecord`s reachable from `startCid` (default: active workspace head)
   * PLUS an explicit report of any missing snapshot or mint CIDs referenced by the causal DAG.
   * Never fabricates or silently hides missing blocks: callers can distinguish a complete DAG
   * (`complete: true`) from a partial/damaged store (`missingMintCids` / `missingSnapshotCids`).
   */
  collectReachableMintsWithDiagnostics(startCid: string | null = this.getHeadCid()): {
    readonly mints: StoredMintRecord[];
    readonly visitedSnapshotCids: readonly string[];
    readonly missingSnapshotCids: readonly string[];
    readonly missingMintCids: readonly string[];
    readonly complete: boolean;
  } {
    this.reloadIndexIfChanged();
    if (!startCid) {
      return {
        mints: [],
        visitedSnapshotCids: [],
        missingSnapshotCids: [],
        missingMintCids: [],
        complete: true,
      };
    }
    const visited = new Set<string>();
    const missingSnaps = new Set<string>();
    const stack = [startCid];
    while (stack.length > 0) {
      const cid = stack.pop()!;
      if (visited.has(cid)) continue;
      visited.add(cid);
      const rec = this.getSnapshot(cid);
      if (!rec) {
        missingSnaps.add(cid);
        continue;
      }
      for (const p of rec.snapshot.prevCIDs) {
        if (!visited.has(p)) stack.push(p);
      }
    }

    const presentSnaps = [...visited].filter((c) => !missingSnaps.has(c));
    const orderedSnapCids = this.index.snapshotCids.filter((c) => visited.has(c) && !missingSnaps.has(c));
    for (const c of presentSnaps) {
      if (!orderedSnapCids.includes(c)) orderedSnapCids.push(c);
    }

    const seenMints = new Set<string>();
    const missingMints = new Set<string>();
    const out: StoredMintRecord[] = [];
    for (const sCid of orderedSnapCids) {
      const snap = this.getSnapshot(sCid);
      if (!snap) continue;
      for (const mCid of snap.snapshot.mintCIDs) {
        if (seenMints.has(mCid)) continue;
        seenMints.add(mCid);
        const mRec = this.getMint(mCid);
        if (mRec) {
          out.push(mRec);
        } else {
          missingMints.add(mCid);
        }
      }
    }

    const missingSnapshotCids = [...missingSnaps].sort();
    const missingMintCids = [...missingMints].sort();
    return {
      mints: out,
      visitedSnapshotCids: orderedSnapCids,
      missingSnapshotCids,
      missingMintCids,
      complete: missingSnapshotCids.length === 0 && missingMintCids.length === 0,
    };
  }

  /** Collect all distinct `StoredMintRecord`s reachable from `startCid` (default: active workspace head). */
  collectReachableMints(startCid: string | null = this.getHeadCid()): StoredMintRecord[] {
    return this.collectReachableMintsWithDiagnostics(startCid).mints;
  }

  /** Register an already-stored external snapshot CID in the local index (for bundle import & equivocation checks). */
  registerExternalSnapshotCid(cid: string): void {
    this.reloadIndexIfChanged();
    if (!this.hasBlock(cid)) throw new Error(`Cannot register missing snapshot block ${cid}`);
    if (this.addSnapshotCid(cid)) {
      this.saveIndex();
    }
  }

  /** Return all stored snapshots (newest last). */
  listSnapshots(workspace?: string): StoredSnapshotRecord[] {
    this.reloadIndexIfChanged();
    const out: StoredSnapshotRecord[] = [];
    for (const cid of this.index.snapshotCids) {
      const rec = this.getSnapshot(cid);
      if (!rec) continue;
      if (workspace && rec.snapshot.workspace !== workspace) continue;
      out.push(rec);
    }
    return out;
  }

  /**
   * Detect **cryptographically provable offline equivocation** across all signed snapshots
   * in the DAG: if the same `authorKeyId` has two valid signed snapshots `A` and `B` where
   * neither is a causal ancestor of the other (`A ∉ ancestors(B)` and `B ∉ ancestors(A)`),
   * the author forked their own signed history!
   *
   * Note: snapshots explicitly tagged in different local workspaces are checked per-author
   * within the same workspace unless `acrossWorkspaces: true` is passed.
   */
  detectEquivocation(opts: { readonly acrossWorkspaces?: boolean } = {}): EquivocationProof[] {
    this.reloadIndexIfChanged();
    const byAuthor = new Map<string, StoredSnapshotRecord[]>();

    for (const cid of this.index.snapshotCids) {
      const rec = this.getSnapshot(cid);
      if (!rec) continue;
      const sig = verifyWitnessSnapshotSignature(rec.snapshot);
      if (!sig.signed || !sig.valid || !sig.authorKeyId) continue;
      const bucketKey = opts.acrossWorkspaces
        ? sig.authorKeyId
        : `${sig.authorKeyId}::${rec.snapshot.workspace}`;
      const list = byAuthor.get(bucketKey) ?? [];
      list.push(rec);
      byAuthor.set(bucketKey, list);
    }

    const proofs: EquivocationProof[] = [];
    for (const [, snaps] of byAuthor) {
      if (snaps.length < 2) continue;
      const ancMap = new Map<string, Set<string>>();
      for (const s of snaps) {
        ancMap.set(s.cid, this.collectAncestorSnapshotCids(s.cid));
      }

      // Compute tips (snapshots by this author that are NOT ancestors of another snapshot by this author)
      const tips = snaps.filter((cand) => {
        for (const other of snaps) {
          if (other.cid === cand.cid) continue;
          if (ancMap.get(other.cid)!.has(cand.cid)) return false;
        }
        return true;
      });

      if (tips.length >= 2) {
        const headA = tips[0]!;
        const headB = tips[1]!;
        const ancA = ancMap.get(headA.cid)!;
        const ancB = ancMap.get(headB.cid)!;
        const common: string[] = [];
        for (const c of ancA) {
          if (ancB.has(c)) common.push(c);
        }
        const authorKeyId = headA.snapshot.witnessSig!.authorKeyId;
        proofs.push({
          authorKeyId,
          headA: headA.cid,
          headB: headB.cid,
          commonAncestors: common,
          reason: `Author ${authorKeyId} signed divergent history tips (${headA.cid.slice(0, 16)}… vs ${headB.cid.slice(0, 16)}…) with neither descending from the other`,
        });
      }
    }
    return proofs;
  }

  /** Export a portable, self-verifying JSON bundle (CAR-equivalent) for the active workspace or a snapshot CID. */
  exportBundle(startCid: string | null = this.getHeadCid()): {
    readonly version: 1;
    readonly format: "aesa-dag-bundle-v1";
    readonly headCid: string | null;
    readonly workspace: string;
    readonly snapshots: Readonly<Record<string, string>>;
    readonly mints: Readonly<Record<string, string>>;
  } {
    const snapshots: Record<string, string> = {};
    const mints: Record<string, string> = {};
    if (startCid) {
      const snapCids = this.collectAncestorSnapshotCids(startCid);
      for (const sCid of snapCids) {
        const sBytes = this.getRawBlock(sCid);
        if (sBytes) snapshots[sCid] = Buffer.from(sBytes).toString("base64");
        const sRec = this.getSnapshot(sCid);
        if (!sRec) continue;
        for (const mCid of sRec.snapshot.mintCIDs) {
          if (mCid in mints) continue;
          const mBytes = this.getRawBlock(mCid);
          if (mBytes) mints[mCid] = Buffer.from(mBytes).toString("base64");
        }
      }
    }
    return {
      version: 1,
      format: "aesa-dag-bundle-v1",
      headCid: startCid,
      workspace: this.index.activeWorkspace,
      snapshots,
      mints,
    };
  }

  /** Return a compact live summary for the viewer Resource Manager & HUD. */
  getSummary(): DagStoreSummary {
    const headCid = this.getHeadCid();
    const headSnap = headCid ? this.getSnapshot(headCid) : null;
    const reachableMints = this.collectReachableMints(headCid);
    const emptyVisitMints = reachableMints.filter((m) => isEmptyVisitMint(m.mint)).length;

    let totalBlocks = this.memBlocks.size;
    if (this.blocksDir && existsSync(this.blocksDir)) {
      totalBlocks = Math.max(totalBlocks, readdirSync(this.blocksDir).length);
    }

    return {
      storeDir: this.storeDir ?? ":memory:",
      activeWorkspace: this.index.activeWorkspace,
      workspaces: this.getWorkspaces(),
      headCid,
      totalBlocks,
      totalSnapshots: this.index.snapshotCids.length,
      totalMints: reachableMints.length,
      emptyVisitMints,
      authorKeyId: this.author.keyId,
      authorAlgorithm: this.author.algorithm,
      latestSpectrum: headSnap?.snapshot.spectrum ?? null,
      equivocations: this.detectEquivocation(),
    };
  }
}
