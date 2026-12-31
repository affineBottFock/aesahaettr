/**
 * Zero-Trust Spectral Rendezvous Broker (`storage/broker.ts`).
 *
 * Strictly Layer-1 / `#userLand` — zero plaintext, zero global authority, fully swappable:
 *   - Nodes publish compact signed `SpectralBeacon` announcements containing ONLY:
 *       `headCid`, `workspace`, `SpectralDigest` (12-harmonic wave header), optional Prüfer
 *       lens hints, reachable endpoints (HTTP URLs and/or libp2p multiaddrs), TTL, and a
 *       cryptographic signature using the store's witness key.
 *   - Every beacon is self-verifying via `verifySpectralBeacon()`. Forged, tampered, or
 *     expired beacons are rejected locally.
 *   - `SpectralBroker` indexes active peers per `(authorKeyId, workspace)`, flags
 *     beacon-level divergence (if an author advertises competing heads on the same workspace
 *     within overlapping windows), and ranks top-K resonant peers in O(N) via wave cosine
 *     similarity (`spectralSimilarity`) + optional Prüfer CRT compatibility
 *     (`U(r_A, Q_A) ∩ U(r_B, Q_B) ≠ ∅`).
 */

import { type TimelineBall, createTimelineBall, intersectTimelines } from "../core/time/index.ts";
import {
  type AuthorKeyPair,
  isSignatureAlgorithm,
  type SignatureAlgorithm,
  computeAuthorKeyId,
  signDomainBytes,
  verifyDomainBytes,
} from "../userland/envelope.ts";
import { canonicalJson, isValidCidV1 } from "./cid.ts";
import { type SpectralDigest, spectralSimilarity } from "./spectrum.ts";

export const SPECTRAL_BEACON_VERSION = 1 as const;
const BEACON_SIG_DOMAIN = new TextEncoder().encode("aesa:l1:spectral-beacon:v1:");

export type PruferHint = {
  readonly modulus: string;
  readonly residue: string;
};

export type SpectralBeaconBody = {
  readonly version: typeof SPECTRAL_BEACON_VERSION;
  readonly authorKeyId: string;
  readonly algorithm: SignatureAlgorithm;
  readonly authorPublicKeyBase64: string;
  readonly headCid: string;
  readonly workspace: string;
  readonly spectrum: SpectralDigest;
  readonly pruferHints: readonly PruferHint[];
  readonly endpoints: readonly string[];
  readonly announcedAt: string;
  readonly ttlSec: number;
};

export type SpectralBeacon = SpectralBeaconBody & {
  readonly signatureBase64: string;
};

export type BeaconDivergenceAlert = {
  readonly authorKeyId: string;
  readonly workspace: string;
  readonly previousHeadCid: string;
  readonly newHeadCid: string;
  readonly previousAnnouncedAt: string;
  readonly newAnnouncedAt: string;
  readonly reason: string;
};

export type SpectralMatchEntry = {
  readonly beacon: SpectralBeacon;
  readonly similarity: number;
  readonly pruferCompatible: boolean;
  readonly divergenceAlerts: readonly BeaconDivergenceAlert[];
};

/** Create and cryptographically sign a `SpectralBeacon` using the node's `AuthorKeyPair`. */
export function createSignedSpectralBeacon(params: {
  readonly authorKeyPair: AuthorKeyPair;
  readonly headCid: string;
  readonly workspace: string;
  readonly spectrum: SpectralDigest;
  readonly pruferHints?: readonly PruferHint[];
  readonly endpoints?: readonly string[];
  readonly ttlSec?: number;
  readonly announcedAt?: string;
}): SpectralBeacon {
  if (!isValidCidV1(params.headCid)) {
    throw new Error(`Invalid headCid for SpectralBeacon: ${params.headCid}`);
  }
  const ttlSec = Math.max(10, Math.min(86_400, Math.trunc(params.ttlSec ?? 3600)));
  const body: SpectralBeaconBody = {
    version: SPECTRAL_BEACON_VERSION,
    authorKeyId: params.authorKeyPair.keyId,
    algorithm: params.authorKeyPair.algorithm,
    authorPublicKeyBase64: Buffer.from(params.authorKeyPair.publicKeyDer).toString("base64"),
    headCid: params.headCid,
    workspace: params.workspace,
    spectrum: params.spectrum,
    pruferHints: params.pruferHints ?? [],
    endpoints: params.endpoints ?? [],
    announcedAt: params.announcedAt ?? new Date().toISOString(),
    ttlSec,
  };
  const canonical = new TextEncoder().encode(canonicalJson(body));
  const sig = signDomainBytes(BEACON_SIG_DOMAIN, canonical, params.authorKeyPair);
  return {
    ...body,
    signatureBase64: Buffer.from(sig).toString("base64"),
  };
}

/** Independently verify a `SpectralBeacon`'s structure, key fingerprint, signature, and TTL. */
export function verifySpectralBeacon(
  beacon: SpectralBeacon,
  nowMs: number = Date.now(),
): {
  readonly valid: boolean;
  readonly expired: boolean;
  readonly reason?: string;
} {
  if (!beacon || beacon.version !== SPECTRAL_BEACON_VERSION) {
    return { valid: false, expired: false, reason: "Unsupported beacon version" };
  }
  if (!isValidCidV1(beacon.headCid)) {
    return { valid: false, expired: false, reason: "Invalid headCid" };
  }
  const announcedMs = Date.parse(beacon.announcedAt);
  if (!Number.isFinite(announcedMs)) {
    return { valid: false, expired: false, reason: "Invalid announcedAt timestamp" };
  }
  const ttlSec = Number(beacon.ttlSec);
  if (!Number.isFinite(ttlSec) || ttlSec <= 0 || ttlSec > 86_400) {
    return { valid: false, expired: false, reason: "Invalid ttlSec" };
  }
  const expired = nowMs > announcedMs + ttlSec * 1000;
  // Reject beacons stamped absurdly far in the future (> 5 minutes clock skew)
  if (announcedMs > nowMs + 5 * 60 * 1000) {
    return { valid: false, expired: false, reason: "announcedAt too far in the future" };
  }

  let pubBytes: Uint8Array;
  let sigBytes: Uint8Array;
  try {
    pubBytes = new Uint8Array(Buffer.from(beacon.authorPublicKeyBase64, "base64"));
    sigBytes = new Uint8Array(Buffer.from(beacon.signatureBase64, "base64"));
  } catch {
    return { valid: false, expired, reason: "Invalid base64 key or signature" };
  }

  if (!isSignatureAlgorithm(beacon.algorithm)) {
    return { valid: false, expired, reason: "Unsupported beacon signature algorithm" };
  }
  const computedId = computeAuthorKeyId(pubBytes, beacon.algorithm);
  if (computedId !== beacon.authorKeyId) {
    return { valid: false, expired, reason: "authorKeyId does not match public key" };
  }

  const { signatureBase64: _sig, ...body } = beacon;
  const canonical = new TextEncoder().encode(canonicalJson(body));
  const sigOk = verifyDomainBytes(BEACON_SIG_DOMAIN, canonical, pubBytes, sigBytes, beacon.algorithm);
  if (!sigOk) {
    return { valid: false, expired, reason: "Invalid cryptographic signature" };
  }
  return { valid: !expired, expired, ...(expired ? { reason: "Beacon expired" } : {}) };
}

function parseHintBall(hint: PruferHint): TimelineBall | null {
  try {
    return createTimelineBall(BigInt(hint.modulus), BigInt(hint.residue));
  } catch {
    return null;
  }
}

/** True iff two Prüfer hint sets share at least one non-empty CRT intersection `U(r_A, Q_A) ∩ U(r_B, Q_B)`. */
export function arePruferHintsCompatible(
  hintsA: readonly PruferHint[],
  filterBall: TimelineBall | null,
): boolean {
  if (!filterBall || filterBall.modulus === 1n) return true;
  if (hintsA.length === 0) return true; // unannotated peer advertises root compatibility
  for (const h of hintsA) {
    const ball = parseHintBall(h);
    if (!ball) continue;
    if (intersectTimelines(ball, filterBall) !== null) return true;
  }
  return false;
}

/**
 * In-memory zero-trust Spectral Rendezvous Broker.
 * Completely replaceable by DHT / GossipSub / local peer tables — stores ONLY signed beacons.
 */
export class SpectralBroker {
  /** Key: `${authorKeyId}::${workspace}` -> latest valid beacon */
  private readonly peers = new Map<string, SpectralBeacon>();
  /** Recent divergence alerts keyed by `${authorKeyId}::${workspace}` */
  private readonly alerts = new Map<string, BeaconDivergenceAlert[]>();
  private readonly maxPeers: number;

  constructor(opts: { readonly maxPeers?: number } = {}) {
    this.maxPeers = Math.max(16, opts.maxPeers ?? 2048);
  }

  private peerKey(authorKeyId: string, workspace: string): string {
    return `${authorKeyId}::${workspace}`;
  }

  /** Prune expired beacons and return the count removed. */
  pruneExpired(nowMs: number = Date.now()): number {
    let removed = 0;
    for (const [k, b] of this.peers.entries()) {
      const expiresAt = Date.parse(b.announcedAt) + b.ttlSec * 1000;
      if (nowMs > expiresAt) {
        this.peers.delete(k);
        removed++;
      }
    }
    return removed;
  }

  /**
   * Ingest and verify a signed `SpectralBeacon`.
   * If an author announces a different `headCid` with an equal/earlier timestamp (or rapid
   * conflicting heads), records a `BeaconDivergenceAlert` so downstream nodes inspect the DAG.
   */
  announce(
    beacon: SpectralBeacon,
    nowMs: number = Date.now(),
  ): {
    readonly accepted: boolean;
    readonly reason?: string;
    readonly divergenceAlert: BeaconDivergenceAlert | null;
    readonly activePeers: number;
  } {
    this.pruneExpired(nowMs);
    const check = verifySpectralBeacon(beacon, nowMs);
    if (!check.valid) {
      return {
        accepted: false,
        reason: check.reason ?? "Invalid beacon",
        divergenceAlert: null,
        activePeers: this.peers.size,
      };
    }

    const key = this.peerKey(beacon.authorKeyId, beacon.workspace);
    const prev = this.peers.get(key);
    let divergenceAlert: BeaconDivergenceAlert | null = null;

    if (prev && prev.headCid !== beacon.headCid) {
      const prevMs = Date.parse(prev.announcedAt);
      const nextMs = Date.parse(beacon.announcedAt);
      // Flag concurrent/out-of-order divergent heads for immediate DAG equivocation verification
      if (nextMs <= prevMs) {
        divergenceAlert = {
          authorKeyId: beacon.authorKeyId,
          workspace: beacon.workspace,
          previousHeadCid: prev.headCid,
          newHeadCid: beacon.headCid,
          previousAnnouncedAt: prev.announcedAt,
          newAnnouncedAt: beacon.announcedAt,
          reason: "Author announced distinct headCid with non-increasing timestamp (possible fork)",
        };
        const arr = this.alerts.get(key) ?? [];
        arr.push(divergenceAlert);
        this.alerts.set(key, arr.slice(-16));
      }
    }

    if (!prev && this.peers.size >= this.maxPeers) {
      // Evict equivocating peers first (highest divergence alert count), then oldest announced beacon
      let evictKey: string | null = null;
      let evictAlerts = -1;
      let evictMs = Number.POSITIVE_INFINITY;
      for (const [k, b] of this.peers.entries()) {
        const alertCount = (this.alerts.get(k) ?? []).length;
        const ms = Date.parse(b.announcedAt);
        if (alertCount > evictAlerts || (alertCount === evictAlerts && ms < evictMs)) {
          evictAlerts = alertCount;
          evictMs = ms;
          evictKey = k;
        }
      }
      if (evictKey) this.peers.delete(evictKey);
    }

    // Keep the newer announcement (or keep existing if same timestamp)
    if (!prev || Date.parse(beacon.announcedAt) >= Date.parse(prev.announcedAt)) {
      this.peers.set(key, beacon);
    }

    return {
      accepted: true,
      divergenceAlert,
      activePeers: this.peers.size,
    };
  }

  /** List all active non-expired peer beacons. */
  listPeers(nowMs: number = Date.now()): readonly SpectralBeacon[] {
    this.pruneExpired(nowMs);
    return Array.from(this.peers.values());
  }

  /** List all recorded beacon-level divergence alerts. */
  listDivergenceAlerts(): readonly BeaconDivergenceAlert[] {
    const out: BeaconDivergenceAlert[] = [];
    for (const arr of this.alerts.values()) {
      for (const a of arr) out.push(a);
    }
    return out;
  }

  /**
   * Rank active peers by compact DFT wave resonance (`spectralSimilarity`) against `querySpectrum`
   * with optional Prüfer CRT lens compatibility filtering.
   */
  match(
    querySpectrum: SpectralDigest,
    opts: {
      readonly topK?: number;
      readonly minSimilarity?: number;
      readonly excludeAuthorKeyId?: string;
      readonly workspace?: string;
      readonly modulus?: string | number | bigint;
      readonly residue?: string | number | bigint;
      readonly requirePruferCompatible?: boolean;
      readonly excludeDivergent?: boolean;
      readonly nowMs?: number;
    } = {},
  ): readonly SpectralMatchEntry[] {
    const nowMs = opts.nowMs ?? Date.now();
    this.pruneExpired(nowMs);

    const topK = Math.max(1, Math.min(100, opts.topK ?? 10));
    const minSimilarity = opts.minSimilarity ?? 0;
    const filterBall =
      opts.modulus !== undefined && opts.residue !== undefined
        ? createTimelineBall(BigInt(opts.modulus), BigInt(opts.residue))
        : null;

    const scored: SpectralMatchEntry[] = [];
    for (const [key, beacon] of this.peers.entries()) {
      if (opts.excludeAuthorKeyId && beacon.authorKeyId === opts.excludeAuthorKeyId) continue;
      if (opts.workspace && beacon.workspace !== opts.workspace) continue;

      const divergenceAlerts = this.alerts.get(key) ?? [];
      if (opts.excludeDivergent && divergenceAlerts.length > 0) continue;

      const pruferCompatible = arePruferHintsCompatible(beacon.pruferHints, filterBall);
      if (opts.requirePruferCompatible && !pruferCompatible) continue;

      const similarity = spectralSimilarity(querySpectrum, beacon.spectrum);
      if (similarity < minSimilarity) continue;

      scored.push({
        beacon,
        similarity,
        pruferCompatible,
        divergenceAlerts,
      });
    }

    scored.sort((a, b) => {
      // Rank clean peers ahead of peers with recorded beacon divergence alerts
      const aDiv = a.divergenceAlerts.length > 0 ? 1 : 0;
      const bDiv = b.divergenceAlerts.length > 0 ? 1 : 0;
      if (aDiv !== bDiv) return aDiv - bDiv;
      if (b.similarity !== a.similarity) return b.similarity - a.similarity;
      return Date.parse(b.beacon.announcedAt) - Date.parse(a.beacon.announcedAt);
    });

    return scored.slice(0, topK);
  }
}
