/**
 * Disposable landing & prefix index cache (`view/landing-cache.ts`).
 *
 * Cut 2 of the action plan:
 *   - Lives **beside** `.aesa-store/` (e.g. `.aesa-cache/`), NEVER inside a CID or the witness DAG.
 *   - Delete the entire cache directory at any time and the node still boots cleanly from the
 *     immutable Layer-1 witness DAG.
 *   - Stores two pure derived artifacts keyed by `NUMERICS_CACHE_VERSION`:
 *       1. `coords.json`: `(Address key, numericsVersion)` → landed coordinates (`c`, `localC`,
 *          `root`, `localScale`, `certifiedRadius`, `refined`, `greenPotential`, `summary`),
 *          so active-frame mints never re-trace rays across restarts or repeated visits.
 *       2. `prefix-<headCid>.json`: `(headCid, numericsVersion)` → precomputed workspace prefix
 *          index (`containers`, per-container `mintCids`, and per-mint `{ cid, p, steps, wireLength }`),
 *          so a restart does not re-read 15,000 block files from `.aesa-store/blocks/` just to build
 *          the root `ProjectionPlan` and container counts!
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Address } from "../core/address/index.ts";
import type { Complex } from "../numerics/index.ts";
import type { FrameStep } from "../session/projection.ts";

/** Bump whenever ray landing / greenPotential / FrameStack math changes to auto-invalidate stale caches. */
export const NUMERICS_CACHE_VERSION = "numerics-v1" as const;

export type CachedLandingCoords = {
  readonly c: Complex;
  readonly localC: Complex;
  readonly root: Complex | null;
  readonly localScale: number;
  readonly certifiedRadius: number | null;
  readonly refined: boolean;
  readonly greenPotential: number;
  readonly summary: string;
};

export type IndexedMintEntry = {
  readonly cid: string;
  readonly p: string;
  readonly wireLength: number;
  readonly steps: readonly FrameStep[];
};

export type IndexedContainerSummary = {
  readonly key: string;
  readonly label: string;
  readonly baseSpecs: readonly FrameStep[];
  readonly depth: number;
  readonly count: number;
  readonly fullBytes: number;
};

export type HeadPrefixIndex = {
  readonly version: 1;
  readonly numericsVersion: string;
  readonly headCid: string;
  readonly totalWorkspaceMints: number;
  readonly totalWorkspaceWireBytes: number;
  readonly mints: readonly IndexedMintEntry[];
  readonly containers: readonly IndexedContainerSummary[];
};

type CoordsCacheFile = {
  readonly version: 1;
  readonly numericsVersion: string;
  readonly entries: Record<string, CachedLandingCoords>;
};

/** Compute the default sibling disposable cache directory beside `storeDir` (never inside `storeDir`!). */
export function defaultCacheDirForStore(storeDir: string | null): string | null {
  if (!storeDir) return null;
  const parent = dirname(storeDir);
  const name = basename(storeDir);
  return join(parent, `${name}-cache`);
}

/** Deterministic key for an exact `core/` `Address` + `NUMERICS_CACHE_VERSION`. */
export function addressCacheKey(place: Address): string {
  const basesStr = place.bases.map((b) => `${b.B0}:${b.B1}`).join("/");
  const wordStr = `${place.modelWord.preperiod}:${place.modelWord.period}:${place.modelWord.bits.toString(16)}`;
  const raw = `${NUMERICS_CACHE_VERSION}|${place.kind}|${basesStr}|${wordStr}`;
  // Shorten very long base chains into a fixed SHA-256 hex digest for compact JSON keys
  return raw.length <= 128
    ? raw
    : `h:${createHash("sha256").update(raw).digest("hex")}`;
}

function atomicWriteJson(filePath: string, data: unknown): void {
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(data), "utf8");
  renameSync(tmp, filePath);
}

/**
 * Purely disposable sidecar cache for landed coordinates and per-head prefix indices.
 * All read/write errors are swallowed gracefully so corrupt or deleted cache files never break boot.
 */
export class DisposableLandingCache {
  readonly cacheDir: string | null;
  private readonly coordsPath: string | null;
  private readonly coords = new Map<string, CachedLandingCoords>();
  private readonly headIndexes = new Map<string, HeadPrefixIndex>();
  private coordsDirty = false;
  coordsHits = 0;
  coordsMisses = 0;
  headIndexHits = 0;
  headIndexMisses = 0;

  constructor(cacheDir: string | null) {
    this.cacheDir = cacheDir;
    this.coordsPath = cacheDir ? join(cacheDir, "coords.json") : null;
    if (this.cacheDir) {
      try {
        mkdirSync(this.cacheDir, { recursive: true });
      } catch {
        // non-fatal: continue in-memory
      }
      this.loadCoordsFromDisk();
    }
  }

  private loadCoordsFromDisk(): void {
    if (!this.coordsPath || !existsSync(this.coordsPath)) return;
    try {
      const parsed = JSON.parse(readFileSync(this.coordsPath, "utf8")) as Partial<CoordsCacheFile>;
      if (
        parsed.version !== 1 ||
        parsed.numericsVersion !== NUMERICS_CACHE_VERSION ||
        !parsed.entries ||
        typeof parsed.entries !== "object"
      ) {
        return;
      }
      for (const [k, v] of Object.entries(parsed.entries)) {
        if (v && typeof v === "object" && v.c && v.localC) {
          this.coords.set(k, v);
        }
      }
    } catch {
      // Corrupt cache file: ignore and rebuild lazily from DAG
    }
  }

  getCoords(key: string): CachedLandingCoords | undefined {
    const hit = this.coords.get(key);
    if (hit) {
      this.coordsHits++;
      return hit;
    }
    this.coordsMisses++;
    return undefined;
  }

  keyFor(place: Address): string {
    return addressCacheKey(place);
  }

  setCoords(key: string, value: CachedLandingCoords): void {
    this.coords.set(key, value);
    this.coordsDirty = true;
  }

  flushCoords(): void {
    if (!this.coordsDirty || !this.coordsPath || !this.cacheDir) return;
    try {
      mkdirSync(this.cacheDir, { recursive: true });
      const entries: Record<string, CachedLandingCoords> = {};
      for (const [k, v] of this.coords.entries()) {
        entries[k] = v;
      }
      const payload: CoordsCacheFile = {
        version: 1,
        numericsVersion: NUMERICS_CACHE_VERSION,
        entries,
      };
      atomicWriteJson(this.coordsPath, payload);
      this.coordsDirty = false;
    } catch {
      // Disposable cache: never fail a request if disk write fails
    }
  }

  private headIndexPath(headCid: string): string | null {
    if (!this.cacheDir) return null;
    const safe = headCid.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 96);
    return join(this.cacheDir, `prefix-${safe}.json`);
  }

  getHeadIndex(headCid: string): HeadPrefixIndex | null {
    const mem = this.headIndexes.get(headCid);
    if (mem && mem.numericsVersion === NUMERICS_CACHE_VERSION) {
      this.headIndexHits++;
      return mem;
    }
    const p = this.headIndexPath(headCid);
    if (p && existsSync(p)) {
      try {
        const parsed = JSON.parse(readFileSync(p, "utf8")) as Partial<HeadPrefixIndex>;
        if (
          parsed.version === 1 &&
          parsed.numericsVersion === NUMERICS_CACHE_VERSION &&
          parsed.headCid === headCid &&
          Array.isArray(parsed.mints) &&
          Array.isArray(parsed.containers)
        ) {
          const full = parsed as HeadPrefixIndex;
          this.headIndexes.set(headCid, full);
          this.headIndexHits++;
          return full;
        }
      } catch {
        // Ignore corrupt index file and rebuild from witness DAG
      }
    }
    this.headIndexMisses++;
    return null;
  }

  setHeadIndex(index: HeadPrefixIndex): void {
    this.headIndexes.set(index.headCid, index);
    const p = this.headIndexPath(index.headCid);
    if (!p || !this.cacheDir) return;
    try {
      mkdirSync(this.cacheDir, { recursive: true });
      atomicWriteJson(p, index);
    } catch {
      // Disposable cache write failure is non-fatal
    }
  }
}
