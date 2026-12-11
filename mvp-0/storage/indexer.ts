/**
 * Disposable Cross-Profile, Spatial-Groove & Prüfer Sidecar Indexer (`storage/indexer.ts`).
 *
 * Strictly Layer-1 / disposable sidecar (never alters `core/` v4 wire bytes or equality):
 *   - Persisted separately from the authoritative blockstore (e.g. `<storeDir>-cache/cross-profile-index.v1.json`)
 *     and 100% rebuildable from the IPLD `WitnessDagStore` at any time (`rebuildFromStore`).
 *   - Links different `CutProfile` cuts of the same underlying source payload via `sourceSha256`
 *     (`token`, `grapheme`, `grapheme-branching`, `explode`, `line`, `atom`, `media`).
 *   - Indexes:
 *       1. `bySourceDigest`: `sourceSha256` -> cut records across profiles & snapshots
 *       2. `byProfile`: `cutProfileId` / `cutProfileCid` -> cut records & mint CIDs
 *       3. `byGroove`: protocol-pinned 2-adic spatial groove cell `L:cellIndex` -> mint CIDs
 *       4. `byPrufer`: small odd-prime Prüfer residues `q:r` (`q ∈ {3, 5, 7, 11, 13}`) -> mint CIDs
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { bytesFromWord } from "../core/codec/index.ts";
import { type Mint } from "../core/record/index.ts";
import { defaultCellBits, grooveCell, inTimelineBall } from "../core/time/index.ts";
import type { WitnessDagStore, WitnessSnapshot } from "./dag.ts";
import { decodeMediaLeafPointer, loadMediaManifest } from "./media.ts";

export const CROSS_PROFILE_INDEX_VERSION = 1 as const;

/** Odd primes indexed eagerly for O(1) Prüfer residue lookup. */
export const INDEXED_PRUFER_PRIMES = [3n, 5n, 7n, 11n, 13n] as const;

export type CrossProfileCutEntry = {
  readonly sourceSha256: string;
  readonly cutProfileId: string;
  readonly cutProfileCid: string;
  readonly snapshotCid: string;
  readonly rootBaseKey: string;
  readonly mintCids: readonly string[];
  readonly manifestCid: string | null;
  readonly createdAt: string;
};

export type CrossProfileIndexState = {
  readonly version: typeof CROSS_PROFILE_INDEX_VERSION;
  readonly indexedSnapshots: string[];
  readonly indexedMints: string[];
  /** `sourceSha256 -> CrossProfileCutEntry[]` */
  readonly bySourceDigest: Record<string, CrossProfileCutEntry[]>;
  /** `cutProfileId or cutProfileCid -> CrossProfileCutEntry[]` */
  readonly byProfile: Record<string, CrossProfileCutEntry[]>;
  /** `${L}:${cellIndex}` -> mintCids[] */
  readonly byGroove: Record<string, string[]>;
  /** `${q}:${r}` for small odd primes q -> mintCids[] */
  readonly byPrufer: Record<string, string[]>;
};

export type IndexLookupParams = {
  readonly sourceSha256?: string;
  readonly profile?: string;
  readonly grooveL?: number;
  readonly grooveCell?: number;
  readonly modulus?: string | number | bigint;
  readonly residue?: string | number | bigint;
  readonly limit?: number;
};

export type IndexLookupResult = {
  readonly cuts: readonly CrossProfileCutEntry[];
  readonly mintCids: readonly string[];
  readonly totalMatchedMints: number;
  readonly indexedSnapshots: number;
  readonly indexedMints: number;
};

export function sha256Hex(bytes: Uint8Array | string): string {
  const raw = typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
  return createHash("sha256").update(raw).digest("hex");
}

function emptyIndexState(): CrossProfileIndexState {
  return {
    version: CROSS_PROFILE_INDEX_VERSION,
    indexedSnapshots: [],
    indexedMints: [],
    bySourceDigest: {},
    byProfile: {},
    byGroove: {},
    byPrufer: {},
  };
}

function pushUnique(map: Record<string, string[]>, key: string, value: string): void {
  let arr = map[key];
  if (!arr) {
    arr = [];
    map[key] = arr;
  }
  if (!arr.includes(value)) arr.push(value);
}

function pushUniqueCut(
  map: Record<string, CrossProfileCutEntry[]>,
  key: string,
  entry: CrossProfileCutEntry,
): void {
  let arr = map[key];
  if (!arr) {
    arr = [];
    map[key] = arr;
  }
  const exists = arr.some(
    (e) =>
      e.snapshotCid === entry.snapshotCid &&
      e.cutProfileCid === entry.cutProfileCid &&
      e.sourceSha256 === entry.sourceSha256,
  );
  if (!exists) arr.push(entry);
}

function rootBaseKeyOfMint(mint: Mint): string {
  if (mint.place.bases.length === 0) return "root";
  return mint.place.bases.map((b) => `${b.B0}:${b.B1}`).join("/");
}

/**
 * Parse a `CutProfile <id> (<cidPrefix>…, N mints)` note produced by `mintCut` when
 * rebuilding from an existing store without explicit cut annotations.
 */
function parseCutNote(note: string | undefined): {
  readonly profileId: string;
  readonly profileCidHint: string;
} | null {
  if (!note) return null;
  const m = /^CutProfile\s+(\S+)\s+\(([^,…)…]+)/.exec(note.trim());
  if (!m) return null;
  return {
    profileId: m[1]!,
    profileCidHint: m[2]!.trim(),
  };
}

export class CrossProfileIndexer {
  private readonly cachePath: string | null;
  private state: CrossProfileIndexState;
  private snapshotSet: Set<string>;
  private mintSet: Set<string>;

  constructor(opts: { readonly cachePath?: string | null } = {}) {
    this.cachePath = opts.cachePath ?? null;
    this.state = this.loadFromDisk() ?? emptyIndexState();
    this.snapshotSet = new Set(this.state.indexedSnapshots);
    this.mintSet = new Set(this.state.indexedMints);
  }

  /** Derive the default disposable sidecar path for a given `WitnessDagStore` directory. */
  static defaultPathForStore(storeDir: string | null): string | null {
    if (!storeDir) return null;
    return join(`${storeDir}-cache`, "cross-profile-index.v1.json");
  }

  private loadFromDisk(): CrossProfileIndexState | null {
    if (!this.cachePath || !existsSync(this.cachePath)) return null;
    try {
      const parsed = JSON.parse(readFileSync(this.cachePath, "utf8")) as Partial<CrossProfileIndexState>;
      if (parsed.version !== CROSS_PROFILE_INDEX_VERSION) return null;
      return {
        version: CROSS_PROFILE_INDEX_VERSION,
        indexedSnapshots: Array.isArray(parsed.indexedSnapshots) ? parsed.indexedSnapshots : [],
        indexedMints: Array.isArray(parsed.indexedMints) ? parsed.indexedMints : [],
        bySourceDigest: parsed.bySourceDigest ?? {},
        byProfile: parsed.byProfile ?? {},
        byGroove: parsed.byGroove ?? {},
        byPrufer: parsed.byPrufer ?? {},
      };
    } catch {
      return null;
    }
  }

  private saveToDisk(): void {
    if (!this.cachePath) return;
    mkdirSync(dirname(this.cachePath), { recursive: true });
    const tmp = `${this.cachePath}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
    try {
      writeFileSync(tmp, JSON.stringify(this.state, null, 2) + "\n", "utf8");
      renameSync(tmp, this.cachePath);
    } catch (err) {
      try {
        if (existsSync(tmp)) unlinkSync(tmp);
      } catch {
        // ignore
      }
      throw err;
    }
  }

  /** Index a single `core/` v4 mint into the spatial-groove and Prüfer residue buckets. */
  indexMint(mintCid: string, mint: Mint, persist = true): void {
    if (this.mintSet.has(mintCid)) return;
    this.mintSet.add(mintCid);
    this.state.indexedMints.push(mintCid);

    // 1. Spatial groove cell at protocol-pinned L(p)
    const L = defaultCellBits(mint.p);
    const cell = grooveCell(mint.p, L);
    pushUnique(this.state.byGroove, `${L}:${cell.cellIndex}`, mintCid);

    // 2. Small odd-prime Prüfer residue buckets (q ∈ {3, 5, 7, 11, 13})
    for (const q of INDEXED_PRUFER_PRIMES) {
      const r = mint.p % q;
      pushUnique(this.state.byPrufer, `${q.toString()}:${r.toString()}`, mintCid);
    }

    if (persist) this.saveToDisk();
  }

  /** Record a `CutProfile` cut entry explicitly (called on `mintCut` for exact `sourceSha256` & `cutProfileCid`). */
  recordCut(entry: CrossProfileCutEntry, mints?: readonly { cid: string; mint: Mint }[], persist = true): void {
    pushUniqueCut(this.state.bySourceDigest, entry.sourceSha256, entry);
    pushUniqueCut(this.state.byProfile, entry.cutProfileId, entry);
    if (entry.cutProfileCid && entry.cutProfileCid !== entry.cutProfileId) {
      pushUniqueCut(this.state.byProfile, entry.cutProfileCid, entry);
    }
    if (!this.snapshotSet.has(entry.snapshotCid)) {
      this.snapshotSet.add(entry.snapshotCid);
      this.state.indexedSnapshots.push(entry.snapshotCid);
    }
    if (mints) {
      for (const item of mints) {
        this.indexMint(item.cid, item.mint, false);
      }
    }
    if (persist) this.saveToDisk();
  }

  /**
   * Index a snapshot directly from the `WitnessDagStore` (reconstructing source digest
   * from concatenated leaf bytes or referenced `MediaManifest.sha256Hex`).
   */
  indexSnapshotFromStore(
    store: WitnessDagStore,
    snapshotCid: string,
    snapshot?: WitnessSnapshot,
    persist = true,
  ): void {
    const snap = snapshot ?? store.getSnapshot(snapshotCid)?.snapshot;
    if (!snap) return;

    const mints: { cid: string; mint: Mint }[] = [];
    for (const mCid of snap.mintCIDs) {
      const rec = store.getMint(mCid);
      if (!rec) continue;
      mints.push({ cid: mCid, mint: rec.mint });
      this.indexMint(mCid, rec.mint, false);
    }

    if (!this.snapshotSet.has(snapshotCid)) {
      this.snapshotSet.add(snapshotCid);
      this.state.indexedSnapshots.push(snapshotCid);
    }

    if (mints.length === 0) {
      if (persist) this.saveToDisk();
      return;
    }

    // Reconstruct cross-profile source digest directly from the snapshot's leaf bytes or MediaManifest
    const noteCut = parseCutNote(snap.note);
    let sourceSha256: string | null = null;
    let manifestCid: string | null = null;

    if (mints.length === 1 && mints[0]!.mint.place.kind !== "center") {
      const raw = bytesFromWord(mints[0]!.mint.place.modelWord);
      const ptr = decodeMediaLeafPointer(raw);
      if (ptr) {
        manifestCid = ptr.manifestCid;
        const manifest = loadMediaManifest(store, ptr.manifestCid);
        sourceSha256 = manifest ? manifest.sha256Hex : sha256Hex(raw);
      } else {
        sourceSha256 = sha256Hex(raw);
      }
    } else {
      // Lossless concatenation of leaf payloads in snapshot order reproduces the exact source payload
      const parts: Uint8Array[] = [];
      let allLeaves = true;
      for (const item of mints) {
        if (item.mint.place.kind === "center") {
          allLeaves = false;
          break;
        }
        parts.push(bytesFromWord(item.mint.place.modelWord));
      }
      if (allLeaves && parts.length > 0) {
        const totalLen = parts.reduce((acc, p) => acc + p.length, 0);
        const joined = new Uint8Array(totalLen);
        let offset = 0;
        for (const p of parts) {
          joined.set(p, offset);
          offset += p.length;
        }
        sourceSha256 = sha256Hex(joined);
      }
    }

    if (sourceSha256) {
      const cutProfileId =
        noteCut?.profileId ?? (manifestCid ? "media" : mints.length === 1 ? "atom" : "raw-batch");
      const cutProfileCid = noteCut?.profileCidHint ?? cutProfileId;
      const rootBaseKey = rootBaseKeyOfMint(mints[0]!.mint);
      this.recordCut(
        {
          sourceSha256,
          cutProfileId,
          cutProfileCid,
          snapshotCid,
          rootBaseKey,
          mintCids: mints.map((m) => m.cid),
          manifestCid,
          createdAt: snap.createdAt,
        },
        undefined,
        false,
      );
    }

    if (persist) this.saveToDisk();
  }

  /** Completely wipe and rebuild the disposable sidecar index from the authoritative `WitnessDagStore`. */
  rebuildFromStore(store: WitnessDagStore): {
    readonly indexedSnapshots: number;
    readonly indexedMints: number;
    readonly uniqueSources: number;
    readonly profiles: number;
  } {
    this.state = emptyIndexState();
    this.snapshotSet = new Set();
    this.mintSet = new Set();

    const snapshots = store.listSnapshots();
    for (const s of snapshots) {
      this.indexSnapshotFromStore(store, s.cid, s.snapshot, false);
    }

    // Also ensure any orphan raw mints reachable from snapshots are indexed
    for (const m of store.collectReachableMints()) {
      this.indexMint(m.cid, m.mint, false);
    }

    this.saveToDisk();
    return this.stats();
  }

  /** Ensure all snapshots currently in `store` have been indexed incrementally. */
  syncFromStore(store: WitnessDagStore): void {
    const snapshots = store.listSnapshots();
    let changed = false;
    for (const s of snapshots) {
      if (!this.snapshotSet.has(s.cid)) {
        this.indexSnapshotFromStore(store, s.cid, s.snapshot, false);
        changed = true;
      }
    }
    if (changed) this.saveToDisk();
  }

  /** Query across source digest, CutProfile, spatial groove cell, and/or Prüfer lens. */
  lookup(store: WitnessDagStore, params: IndexLookupParams = {}): IndexLookupResult {
    this.syncFromStore(store);

    const limit = Math.max(1, Math.min(500, params.limit ?? 100));
    let cuts: CrossProfileCutEntry[] = [];

    if (params.sourceSha256) {
      cuts = [...(this.state.bySourceDigest[params.sourceSha256] ?? [])];
      if (params.profile) {
        cuts = cuts.filter(
          (c) => c.cutProfileId === params.profile || c.cutProfileCid === params.profile,
        );
      }
    } else if (params.profile) {
      cuts = [...(this.state.byProfile[params.profile] ?? [])];
    }

    // Collect candidate mint CIDs using indexed intersections whenever possible
    let candidates: Set<string> | null = null;

    const intersectWith = (list: readonly string[]) => {
      if (candidates === null) {
        candidates = new Set(list);
      } else {
        const next = new Set<string>();
        for (const id of list) {
          if (candidates.has(id)) next.add(id);
        }
        candidates = next;
      }
    };

    if (params.sourceSha256 || params.profile) {
      const cutMints: string[] = [];
      for (const c of cuts) {
        for (const mCid of c.mintCids) cutMints.push(mCid);
      }
      intersectWith(cutMints);
    }

    if (params.grooveL !== undefined && params.grooveCell !== undefined) {
      const key = `${params.grooveL}:${params.grooveCell}`;
      intersectWith(this.state.byGroove[key] ?? []);
    }

    if (params.modulus !== undefined && params.residue !== undefined) {
      const Q = BigInt(params.modulus);
      const r = ((BigInt(params.residue) % Q) + Q) % Q;
      if (Q > 1n) {
        // Use small-prime Prüfer buckets for every prime factor q | Q that is indexed
        for (const q of INDEXED_PRUFER_PRIMES) {
          if (Q % q === 0n) {
            const rq = r % q;
            intersectWith(this.state.byPrufer[`${q.toString()}:${rq.toString()}`] ?? []);
          }
        }
        // Final exact verification against the full modulus Q
        const basePool: string[] = candidates !== null ? Array.from(candidates as Set<string>) : this.state.indexedMints;
        const exact: string[] = [];
        for (const mCid of basePool) {
          const rec = store.getMint(mCid);
          if (rec && inTimelineBall(rec.mint.p, { modulus: Q, residue: r })) {
            exact.push(mCid);
          }
        }
        candidates = new Set(exact);
      }
    }

    const matched: string[] = candidates !== null ? Array.from(candidates as Set<string>) : this.state.indexedMints;
    return {
      cuts,
      mintCids: matched.slice(0, limit),
      totalMatchedMints: matched.length,
      indexedSnapshots: this.state.indexedSnapshots.length,
      indexedMints: this.state.indexedMints.length,
    };
  }

  stats(): {
    readonly indexedSnapshots: number;
    readonly indexedMints: number;
    readonly uniqueSources: number;
    readonly profiles: number;
  } {
    return {
      indexedSnapshots: this.state.indexedSnapshots.length,
      indexedMints: this.state.indexedMints.length,
      uniqueSources: Object.keys(this.state.bySourceDigest).length,
      profiles: Object.keys(this.state.byProfile).length,
    };
  }
}
