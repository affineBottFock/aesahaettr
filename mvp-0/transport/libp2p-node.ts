/**
 * Real libp2p Mesh, GossipSub & CAR v1 Direct Stream Transport (`transport/libp2p-node.ts`).
 *
 * Strictly Layer-1 / outside `core/` (`core/` remains 100% pure-`bigint` & zero-dependency):
 *   - Stack: `libp2p` + `@libp2p/tcp` + `@libp2p/noise` + `@libp2p/yamux` +
 *            `@libp2p/gossipsub` + `@libp2p/identify` + optional `@libp2p/mdns` (LAN) +
 *            optional `@libp2p/bootstrap` (WAN).
 *   - GossipSub Topics:
 *       1. `/aesa/v1/beacons` — zero-plaintext signed `SpectralBeacon` announcements.
 *       2. `/aesa/v1/prufer/<Q>/<r>` — optional Prüfer-lens scoped topics so disjoint forks
 *          never waste bandwidth on each other's chatter.
 *       3. `/aesa/v1/equivocations` — verified `EquivocationProof` gossip propagation.
 *   - Direct Stream Protocol `/aesa/v1/car-sync/1.0.0`:
 *       - Client sends JSON `{ sinceHeadCid?, wantRoots?, includeMedia? }` + half-close (`stream.close()`).
 *       - Server streams standard IPLD CAR v1 bytes (`exportCarV1`) directly over Noise/Yamux.
 *       - Client verifies every CIDv1 multihash + witness signature, imports into `WitnessDagStore`,
 *         pins causally, and broadcasts any detected `EquivocationProof`s across the mesh.
 *   - Automatic HTTP Fallback: if a beacon advertises HTTP endpoints and direct libp2p stream
 *     sync fails, seamlessly falls back to `AesaNodeApi.syncPullFromPeer`.
 */

import { bootstrap } from "@libp2p/bootstrap";
import { gossipsub } from "@libp2p/gossipsub";
import { identify } from "@libp2p/identify";
import { mdns } from "@libp2p/mdns";
import { noise } from "@libp2p/noise";
import { tcp } from "@libp2p/tcp";
import { yamux } from "@libp2p/yamux";
import { multiaddr } from "@multiformats/multiaddr";
import { type Libp2p, createLibp2p } from "libp2p";
import type { AesaNodeApi } from "../api/service.ts";
import {
  type EquivocationProof,
  type ImportCarV1Result,
  type PruferHint,
  type SpectralBeacon,
  exportCarV1,
  importCarV1,
  spectralSimilarity,
  verifySpectralBeacon,
} from "../storage/index.ts";

export const AESA_TOPIC_BEACONS = "/aesa/v1/beacons" as const;
export const AESA_TOPIC_EQUIVOCATIONS = "/aesa/v1/equivocations" as const;
export const AESA_CAR_SYNC_PROTOCOL = "/aesa/v1/car-sync/1.0.0" as const;

export function pruferTopic(modulus: string | bigint, residue: string | bigint): string {
  return `/aesa/v1/prufer/${modulus.toString()}/${residue.toString()}`;
}

export type AesaP2pOptions = {
  readonly listenAddrs?: readonly string[];
  readonly bootstrapAddrs?: readonly string[];
  readonly enableMdns?: boolean;
  /** Minimum compact DFT wave similarity required to auto-sync on beacon receipt (`0` = sync all). */
  readonly minSimilarity?: number;
  /** Whether to automatically pull CAR v1 deltas upon receiving resonant beacons. */
  readonly autoSync?: boolean;
  /** Optional Prüfer lens topics `{ modulus, residue }` to subscribe to & publish on. */
  readonly pruferTopics?: readonly PruferHint[];
  /** Extra HTTP endpoints to advertise alongside libp2p multiaddrs in published beacons. */
  readonly advertiseHttpEndpoints?: readonly string[];
  /** Max CAR v1 response bytes accepted over a direct libp2p stream (default 32 MiB). */
  readonly maxCarStreamBytes?: number;
  /** Optional periodic beacon republish interval in ms (`0` disables timer). */
  readonly announceIntervalMs?: number;
};

export type CarSyncStreamRequest = {
  readonly sinceHeadCid?: string | null;
  readonly wantRoots?: readonly string[];
  readonly includeMedia?: boolean;
};

export type AesaP2pStatus = {
  readonly running: boolean;
  readonly peerId: string | null;
  readonly multiaddrs: readonly string[];
  readonly connectedPeers: readonly string[];
  readonly subscribedTopics: readonly string[];
  readonly beaconsReceived: number;
  readonly beaconsPublished: number;
  readonly carSyncsCompleted: number;
  readonly carSyncsServed: number;
  readonly equivocationsObserved: readonly EquivocationProof[];
};

type GossipSubService = {
  subscribe(topic: string): void;
  unsubscribe(topic: string): void;
  getTopics(): string[];
  publish(topic: string, data: Uint8Array): Promise<unknown>;
  addEventListener(type: string, listener: (evt: CustomEvent<{ topic: string; data: Uint8Array }>) => void): void;
  removeEventListener(type: string, listener: (evt: CustomEvent<{ topic: string; data: Uint8Array }>) => void): void;
};

type Libp2pStreamLike = AsyncIterable<Uint8Array | { subarray(): Uint8Array }> & {
  send(chunk: Uint8Array): boolean | void;
  close(): Promise<void>;
  abort?(err: Error): void;
};

function toUint8(chunk: Uint8Array | { subarray(): Uint8Array }): Uint8Array {
  return chunk instanceof Uint8Array ? chunk : chunk.subarray();
}

async function readStreamBounded(stream: Libp2pStreamLike, maxBytes: number): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const raw of stream) {
    const buf = toUint8(raw);
    total += buf.length;
    if (total > maxBytes) {
      stream.abort?.(new Error(`libp2p stream exceeded ${maxBytes} bytes`));
      throw new Error(`libp2p stream exceeded ${maxBytes} bytes`);
    }
    chunks.push(buf);
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

function sendChunked(stream: Libp2pStreamLike, bytes: Uint8Array, chunkSize = 64 * 1024): void {
  for (let off = 0; off < bytes.length; off += chunkSize) {
    stream.send(bytes.subarray(off, Math.min(bytes.length, off + chunkSize)));
  }
}

export class AesaP2pNode {
  private readonly api: AesaNodeApi;
  private readonly opts: Required<
    Pick<AesaP2pOptions, "minSimilarity" | "autoSync" | "maxCarStreamBytes" | "announceIntervalMs">
  > &
    AesaP2pOptions;

  private node: Libp2p | null = null;
  private pubsub: GossipSubService | null = null;
  private announceTimer: ReturnType<typeof setInterval> | null = null;

  private readonly lastSyncedHeadByAuthor = new Map<string, string>();
  private readonly inflightSyncs = new Set<string>();
  private readonly observedEquivocations = new Map<string, EquivocationProof>();
  private readonly syncListeners = new Set<(info: { beacon: SpectralBeacon; result: ImportCarV1Result }) => void>();
  private readonly equivocationListeners = new Set<(proof: EquivocationProof) => void>();

  private beaconsReceived = 0;
  private beaconsPublished = 0;
  private carSyncsCompleted = 0;
  private carSyncsServed = 0;

  constructor(api: AesaNodeApi, opts: AesaP2pOptions = {}) {
    this.api = api;
    this.opts = {
      ...opts,
      minSimilarity: opts.minSimilarity ?? 0,
      autoSync: opts.autoSync ?? true,
      maxCarStreamBytes: opts.maxCarStreamBytes ?? 32 * 1024 * 1024,
      announceIntervalMs: opts.announceIntervalMs ?? 0,
    };
  }

  onSync(listener: (info: { beacon: SpectralBeacon; result: ImportCarV1Result }) => void): () => void {
    this.syncListeners.add(listener);
    return () => this.syncListeners.delete(listener);
  }

  onEquivocation(listener: (proof: EquivocationProof) => void): () => void {
    this.equivocationListeners.add(listener);
    return () => this.equivocationListeners.delete(listener);
  }

  async start(): Promise<AesaP2pStatus> {
    if (this.node) return this.status();

    const peerDiscovery = [];
    if (this.opts.enableMdns) {
      peerDiscovery.push(mdns());
    }
    if (this.opts.bootstrapAddrs && this.opts.bootstrapAddrs.length > 0) {
      peerDiscovery.push(bootstrap({ list: [...this.opts.bootstrapAddrs] }));
    }

    const listen =
      this.opts.listenAddrs && this.opts.listenAddrs.length > 0
        ? [...this.opts.listenAddrs]
        : ["/ip4/127.0.0.1/tcp/0"];

    const node = await createLibp2p({
      addresses: { listen },
      transports: [tcp()],
      connectionEncrypters: [noise()],
      streamMuxers: [yamux()],
      ...(peerDiscovery.length > 0 ? { peerDiscovery } : {}),
      services: {
        identify: identify(),
        pubsub: gossipsub({
          allowPublishToZeroTopicPeers: true,
          emitSelf: false,
          fallbackToFloodsub: true,
        }),
      },
    });

    // Register direct CAR v1 delta sync stream handler
    await node.handle(AESA_CAR_SYNC_PROTOCOL, async (rawStream: unknown) => {
      const stream = rawStream as Libp2pStreamLike;
      try {
        const reqBytes = await readStreamBounded(stream, 64 * 1024);
        let req: CarSyncStreamRequest = {};
        if (reqBytes.length > 0) {
          req = JSON.parse(new TextDecoder().decode(reqBytes)) as CarSyncStreamRequest;
        }
        const exported = exportCarV1(this.api.store, {
          ...(req.wantRoots && req.wantRoots.length > 0 ? { roots: req.wantRoots } : {}),
          ...(req.sinceHeadCid !== undefined ? { sinceHeadCid: req.sinceHeadCid } : {}),
          includeMedia: req.includeMedia !== false,
        });
        sendChunked(stream, exported.carBytes);
        await stream.close();
        this.carSyncsServed++;
      } catch (err) {
        stream.abort?.(err instanceof Error ? err : new Error(String(err)));
      }
    });

    await node.start();
    this.node = node;
    const ps = (node.services as { pubsub: GossipSubService }).pubsub;
    this.pubsub = ps;

    ps.addEventListener("message", this.handleGossipMessage);
    ps.subscribe(AESA_TOPIC_BEACONS);
    ps.subscribe(AESA_TOPIC_EQUIVOCATIONS);
    for (const h of this.opts.pruferTopics ?? []) {
      ps.subscribe(pruferTopic(h.modulus, h.residue));
    }

    if (this.opts.announceIntervalMs > 0) {
      this.announceTimer = setInterval(() => {
        if (this.api.store.getHeadCid()) {
          void this.publishBeacon().catch(() => {});
        }
      }, this.opts.announceIntervalMs);
    }

    return this.status();
  }

  async stop(): Promise<void> {
    if (this.announceTimer) {
      clearInterval(this.announceTimer);
      this.announceTimer = null;
    }
    if (this.pubsub) {
      this.pubsub.removeEventListener("message", this.handleGossipMessage);
      this.pubsub = null;
    }
    if (this.node) {
      await this.node.stop();
      this.node = null;
    }
  }

  /** Dial a peer directly by multiaddr (e.g. `/ip4/127.0.0.1/tcp/4001/p2p/...`). */
  async dial(addr: string): Promise<void> {
    if (!this.node) throw new Error("AesaP2pNode is not started");
    await this.node.dial(multiaddr(addr));
  }

  /** Return all currently bound multiaddrs (including `/p2p/<peerId>`). */
  getMultiaddrs(): string[] {
    if (!this.node) return [];
    return this.node.getMultiaddrs().map((m) => m.toString());
  }

  /** Broadcast this node's signed `SpectralBeacon` on `/aesa/v1/beacons` and any configured Prüfer topics. */
  async publishBeacon(opts: { readonly ttlSec?: number } = {}): Promise<SpectralBeacon> {
    if (!this.node || !this.pubsub) throw new Error("AesaP2pNode is not started");
    const endpoints = [...this.getMultiaddrs(), ...(this.opts.advertiseHttpEndpoints ?? [])];
    const beacon = this.api.createBeacon({
      endpoints,
      ...(this.opts.pruferTopics ? { pruferHints: this.opts.pruferTopics } : {}),
      ...(opts.ttlSec !== undefined ? { ttlSec: opts.ttlSec } : {}),
    });

    const payload = new TextEncoder().encode(JSON.stringify(beacon));
    await this.pubsub.publish(AESA_TOPIC_BEACONS, payload);
    for (const h of this.opts.pruferTopics ?? []) {
      await this.pubsub.publish(pruferTopic(h.modulus, h.residue), payload);
    }
    this.beaconsPublished++;
    return beacon;
  }

  /** Broadcast a verified `EquivocationProof` to `/aesa/v1/equivocations`. */
  async publishEquivocation(proof: EquivocationProof): Promise<void> {
    if (!this.pubsub) return;
    const key = `${proof.authorKeyId}:${proof.headA}:${proof.headB}`;
    this.observedEquivocations.set(key, proof);
    const payload = new TextEncoder().encode(JSON.stringify(proof));
    await this.pubsub.publish(AESA_TOPIC_EQUIVOCATIONS, payload);
  }

  /**
   * Pull a verified CAR v1 delta directly from a peer's libp2p multiaddr over
   * `/aesa/v1/car-sync/1.0.0`, verify every block & signature, and import into `WitnessDagStore`.
   */
  async pullCarFromMultiaddr(
    targetMultiaddr: string,
    req: CarSyncStreamRequest = {},
  ): Promise<ImportCarV1Result> {
    if (!this.node) throw new Error("AesaP2pNode is not started");
    const rawStream = await this.node.dialProtocol(multiaddr(targetMultiaddr), AESA_CAR_SYNC_PROTOCOL);
    const stream = rawStream as unknown as Libp2pStreamLike;

    const reqBytes = new TextEncoder().encode(JSON.stringify(req));
    stream.send(reqBytes);
    await stream.close();

    const carBytes = await readStreamBounded(stream, this.opts.maxCarStreamBytes);
    const imported = importCarV1(this.api.store, carBytes, {
      pinCausal: true,
      note: `libp2p CAR sync from ${targetMultiaddr.slice(0, 36)}…`,
    });
    this.api.indexer.syncFromStore(this.api.store);
    this.carSyncsCompleted++;

    if (imported.equivocations.length > 0) {
      for (const eq of imported.equivocations) {
        this.recordAndPropagateEquivocation(eq);
      }
    }

    return imported;
  }

  private recordAndPropagateEquivocation(proof: EquivocationProof): void {
    const key = `${proof.authorKeyId}:${proof.headA}:${proof.headB}`;
    if (this.observedEquivocations.has(key)) return;
    this.observedEquivocations.set(key, proof);
    for (const cb of this.equivocationListeners) {
      try {
        cb(proof);
      } catch {
        // ignore listener errors
      }
    }
    void this.publishEquivocation(proof).catch(() => {});
  }

  private readonly handleGossipMessage = (
    evt: CustomEvent<{ topic: string; data: Uint8Array }>,
  ): void => {
    const { topic, data } = evt.detail;
    if (topic === AESA_TOPIC_EQUIVOCATIONS) {
      try {
        const proof = JSON.parse(new TextDecoder().decode(data)) as EquivocationProof;
        if (
          proof &&
          typeof proof.authorKeyId === "string" &&
          typeof proof.headA === "string" &&
          typeof proof.headB === "string"
        ) {
          const key = `${proof.authorKeyId}:${proof.headA}:${proof.headB}`;
          if (!this.observedEquivocations.has(key)) {
            this.observedEquivocations.set(key, proof);
            for (const cb of this.equivocationListeners) cb(proof);
          }
        }
      } catch {
        // ignore malformed gossip
      }
      return;
    }

    if (topic === AESA_TOPIC_BEACONS || topic.startsWith("/aesa/v1/prufer/")) {
      try {
        const beacon = JSON.parse(new TextDecoder().decode(data)) as SpectralBeacon;
        const check = verifySpectralBeacon(beacon);
        if (!check.valid) return;
        if (beacon.authorKeyId === this.api.store.getAuthor().keyId) return;

        this.beaconsReceived++;
        this.api.broker.announce(beacon);

        if (!this.opts.autoSync) return;
        void this.maybeAutoSyncFromBeacon(beacon);
      } catch {
        // ignore malformed gossip
      }
    }
  };

  private async maybeAutoSyncFromBeacon(beacon: SpectralBeacon): Promise<void> {
    const prevHead = this.lastSyncedHeadByAuthor.get(beacon.authorKeyId) ?? null;
    if (prevHead === beacon.headCid) return;
    if (this.api.store.getSnapshot(beacon.headCid)) {
      this.lastSyncedHeadByAuthor.set(beacon.authorKeyId, beacon.headCid);
      return;
    }

    // Check wave resonance if local store already has a spectrum
    const localSpec = this.api.spectrum().spectrum;
    if (localSpec && this.opts.minSimilarity > 0) {
      const sim = spectralSimilarity(localSpec, beacon.spectrum);
      if (sim < this.opts.minSimilarity) return;
    }

    const syncKey = `${beacon.authorKeyId}:${beacon.headCid}`;
    if (this.inflightSyncs.has(syncKey)) return;
    this.inflightSyncs.add(syncKey);

    try {
      const p2pAddr = beacon.endpoints.find((e) => e.startsWith("/"));
      if (p2pAddr) {
        try {
          const res = await this.pullCarFromMultiaddr(p2pAddr, {
            sinceHeadCid: prevHead,
            wantRoots: [beacon.headCid],
            includeMedia: true,
          });
          this.lastSyncedHeadByAuthor.set(beacon.authorKeyId, beacon.headCid);
          for (const cb of this.syncListeners) cb({ beacon, result: res });
          return;
        } catch {
          // fall through to HTTP fallback if available
        }
      }

      // Seamless HTTP fallback if direct libp2p stream was unavailable
      const httpEp = beacon.endpoints.find(
        (e) => e.startsWith("http://") || e.startsWith("https://"),
      );
      if (httpEp) {
        const pull = await this.api.syncPullFromPeer(httpEp);
        this.lastSyncedHeadByAuthor.set(beacon.authorKeyId, beacon.headCid);
        for (const eq of pull.equivocations) {
          this.recordAndPropagateEquivocation(eq);
        }
      }
    } finally {
      this.inflightSyncs.delete(syncKey);
    }
  }

  status(): AesaP2pStatus {
    return {
      running: this.node !== null,
      peerId: this.node ? this.node.peerId.toString() : null,
      multiaddrs: this.getMultiaddrs(),
      connectedPeers: this.node ? this.node.getPeers().map((p) => p.toString()) : [],
      subscribedTopics: this.pubsub ? this.pubsub.getTopics() : [],
      beaconsReceived: this.beaconsReceived,
      beaconsPublished: this.beaconsPublished,
      carSyncsCompleted: this.carSyncsCompleted,
      carSyncsServed: this.carSyncsServed,
      equivocationsObserved: Array.from(this.observedEquivocations.values()),
    };
  }
}
