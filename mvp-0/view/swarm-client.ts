/**
 * Zero-Server Browser P2P Swarm Client (`view/swarm-client.ts`).
 *
 * Runs on the browser main thread (where `RTCPeerConnection` and `WebSocket` live) and pairs
 * directly with the `#camSphere` Web Worker (`view/backend.js`) and zero-import WASM verifier
 * (`view/wasm-client.js`).
 *
 * Architecture ($0/mo hosting, zero server owned by Æsahættr):
 *   1. Connects to a set of free public Nostr relays (`wss://relay.damus.io`, `wss://nos.lol`, …)
 *      using an ephemeral secp256k1/BIP-340 keypair generated in pure TS (`view/nostr-sign.ts`).
 *   2. Subscribes to the chosen room tag (`aesa-sky-v2:<room>`):
 *      - **Live WebRTC mesh (kind `29333`):** Exchanges non-trickle SDP offers/answers (complete
 *        ICE gathered before sending so signaling takes a single Nostr event per direction!) and
 *        opens a direct `RTCPeerConnection` DataChannel (`aesa-car-v1`) between browser tabs.
 *        Connected tabs swap `SpectralDigest` beacons and chunked IPLD CAR v1 archives directly.
 *      - **Async Nostr dead-drops (kind `30078`):** When minting or clicking "Publish to Swarm",
 *        broadcasts compact verified CAR v1 / v4 wire drops so new visitors receive recent stars
 *        even when zero other tabs are simultaneously online.
 *   3. **Zero-trust verification:** Every incoming molecule/CAR from any relay or WebRTC peer is
 *      verified by `aesa-verifier.wasm` (Bend 2 kernel) AND CIDv1 SHA-256 + Layer-0 groove checks
 *      before entering IndexedDB. Untrusted relays/peers can never inject forged molecules.
 */

import { spectralSimilarity, type SpectralDigest } from "../storage/spectrum.ts";
import { sha256Async } from '../storage/cid-codec.ts';
import {
  checkItemHeader, decodeCatalog, encodeCatalog, itemTopic, RTC_CHUNK_BYTES,
  type ItemHeader, type SharedItem,
} from './swarm-protocol.ts';
import {
  type NostrEvent,
  createSignedNostrEvent,
  generateNostrKeypair,
  verifyNostrEvent,
} from "./nostr-sign.ts";
import {
  DEFAULT_ICE_SERVERS,
  DEFAULT_NOSTR_RELAYS,
  MAX_DEADDROP_WIRE_BYTES,
  NOSTR_KIND_DEADDROP,
  NOSTR_KIND_SIGNAL,
  RtcCarAssembler,
  type RtcChannelMessage,
  SWARM_ROOM_DEFAULT,
  type SwarmDeadDropPayload,
  type SwarmSignalPayload,
  base64ToBytes,
  bytesToBase64,
  chunkCarForRtc,
  normalizeSwarmRoom,
  parseSwarmDeadDrop,
  parseSwarmSignal,
  roomTopicTag,
  shouldInitiateOffer,
} from "./swarm-protocol.ts";

export type SwarmPeerInfo = {
  readonly pubkey: string;
  readonly shortId: string;
  state: "seen" | "connecting" | "connected" | "closed";
  headCid: string | null;
  mintCount: number;
  resonance: number | null;
  lastSeenAt: number;
};

export type SwarmRelayInfo = {
  readonly url: string;
  state: "connecting" | "open" | "closed" | "error";
};

export type SwarmStatus = {
  readonly active: boolean;
  readonly room: string;
  readonly localPubkey: string;
  readonly localShortId: string;
  readonly relays: readonly SwarmRelayInfo[];
  readonly openRelayCount: number;
  readonly peers: readonly SwarmPeerInfo[];
  readonly connectedPeerCount: number;
  readonly seenPeerCount: number;
  readonly receivedMints: number;
  readonly rejectedMints: number;
  readonly publishedDrops: number;
  readonly lastEventText: string;
};

export type SwarmCallbacks = {
  /** Return current local DAG headCid, mintCount, and SpectralDigest. */
  getLocalState: () => {
    readonly headCid: string | null;
    readonly mintCount: number;
    readonly spectrum: SpectralDigest | null;
    readonly baseLabels?: Record<string, string>;
  };
  /** Export local active workspace as IPLD CAR v1 bytes (from worker/backend). */
  exportLocalCar: () => Promise<Uint8Array | null>;
  /** Export recent raw v4 wire hex strings for compact dead-drop fallback if CAR > 48 KiB. */
  exportRecentWiresHex?: () => Promise<readonly string[]>;
  /**
   * Verify incoming CAR v1 bytes (via `aesa-verifier.wasm` + worker CIDv1/groove check)
   * and merge into local DAG. Returns counts of newly imported & rejected mints.
   */
  importVerifiedCar: (
    carBytes: Uint8Array,
    sourceLabel: string,
    baseLabels?: Record<string, string>,
  ) => Promise<{ readonly importedMints: number; readonly rejectedMints: number }>;
  /** Verify & import individual v4 wire hex strings from compact Nostr dead-drops or direct WebRTC pushes. */
  importVerifiedWires: (
    wiresHex: readonly string[],
    sourceLabel: string,
    baseLabels?: Record<string, string>,
  ) => Promise<{ readonly importedMints: number; readonly rejectedMints: number }>;
  /** Called whenever swarm status changes (for UI badge & status rendering). */
  onStatus?: (status: SwarmStatus) => void;
};

interface RtcDataChannelLike {
  readonly readyState: string;
  readonly bufferedAmount: number;
  bufferedAmountLowThreshold: number;
  binaryType: string;
  addEventListener(type: 'bufferedamountlow', listener: () => void): void;
  removeEventListener(type: 'bufferedamountlow' | 'close', listener: () => void): void;
  send(data: string | Uint8Array): void;
  close(): void;
  addEventListener(type: "open", listener: () => void): void;
  addEventListener(type: "close", listener: () => void): void;
  addEventListener(type: "message", listener: (ev: { readonly data: unknown }) => void): void;
}

interface RtcSessionDescLike {
  readonly type?: string;
  readonly sdp?: string;
}

interface RtcPeerConnectionLike {
  readonly iceGatheringState: string;
  readonly connectionState: string;
  readonly signalingState: string;
  readonly localDescription: RtcSessionDescLike | null;
  createDataChannel(label: string, opts?: { ordered?: boolean }): RtcDataChannelLike;
  createOffer(): Promise<RtcSessionDescLike>;
  createAnswer(): Promise<RtcSessionDescLike>;
  setLocalDescription(desc: RtcSessionDescLike): Promise<void>;
  setRemoteDescription(desc: RtcSessionDescLike): Promise<void>;
  close(): void;
  addEventListener(type: "icegatheringstatechange", listener: () => void): void;
  addEventListener(type: "connectionstatechange", listener: () => void): void;
  addEventListener(type: "datachannel", listener: (ev: { readonly channel: RtcDataChannelLike }) => void): void;
  removeEventListener(type: "icegatheringstatechange", listener: () => void): void;
}

type RtcPeerConnectionCtor = new (config?: {
  iceServers?: ReadonlyArray<{ urls: readonly string[] }>;
}) => RtcPeerConnectionLike;

function getRtcPeerConnectionCtor(): RtcPeerConnectionCtor | null {
  const ctor = (globalThis as { RTCPeerConnection?: RtcPeerConnectionCtor }).RTCPeerConnection;
  return typeof ctor === "function" ? ctor : null;
}

interface PeerConnState {
  readonly pubkey: string;
  readonly pc: RtcPeerConnectionLike;
  dc: RtcDataChannelLike | null;
  readonly assembler: RtcCarAssembler;
  requestedHeadCid: string | null;
}

const HELLO_INTERVAL_MS = 22_000;
const ICE_GATHER_TIMEOUT_MS = 3_500;
const MAX_RTC_PEERS = 8;

async function waitForIceGathering(pc: RtcPeerConnectionLike, timeoutMs = ICE_GATHER_TIMEOUT_MS): Promise<void> {
  if (pc.iceGatheringState === "complete") return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      pc.removeEventListener("icegatheringstatechange", onChange);
      resolve();
    }, timeoutMs);
    const onChange = () => {
      if (pc.iceGatheringState === "complete") {
        clearTimeout(timer);
        pc.removeEventListener("icegatheringstatechange", onChange);
        resolve();
      }
    };
    pc.addEventListener("icegatheringstatechange", onChange);
  });
}

export class AesaBrowserSwarm {
  private readonly cb: SwarmCallbacks;
  private readonly keypair = generateNostrKeypair();
  private active = false;
  private room = SWARM_ROOM_DEFAULT;
  private relayUrls: string[] = [...DEFAULT_NOSTR_RELAYS];
  private sockets = new Map<string, WebSocket>();
  private relayStates = new Map<string, SwarmRelayInfo>();
  private peerInfos = new Map<string, SwarmPeerInfo>();
  private peerConns = new Map<string, PeerConnState>();
  private seenEventIds = new Set<string>();
  private seenDeadDropHeads = new Set<string>();
  private helloTimer: ReturnType<typeof setInterval> | null = null;
  private bc: BroadcastChannel | null = null;
  private subId = "";
  private receivedMints = 0;
  private rejectedMints = 0;
  private publishedDrops = 0;
  private lastEventText = "Idle — start two-way sync to exchange workspace updates.";
  private transferSeq = 0;

  constructor(callbacks: SwarmCallbacks) {
    this.cb = callbacks;
  }

  getStatus(): SwarmStatus {
    const relays = Array.from(this.relayStates.values());
    const peers = Array.from(this.peerInfos.values()).sort((a, b) => b.lastSeenAt - a.lastSeenAt);
    return {
      active: this.active,
      room: this.room,
      localPubkey: this.keypair.pubkeyHex,
      localShortId: this.keypair.pubkeyHex.slice(0, 10),
      relays,
      openRelayCount: relays.filter((r) => r.state === "open").length,
      peers,
      connectedPeerCount: peers.filter((p) => p.state === "connected").length,
      seenPeerCount: peers.length,
      receivedMints: this.receivedMints,
      rejectedMints: this.rejectedMints,
      publishedDrops: this.publishedDrops,
      lastEventText: this.lastEventText,
    };
  }

  private emitStatus(note?: string): void {
    if (note !== undefined) this.lastEventText = note;
    this.cb.onStatus?.(this.getStatus());
  }

  // This legacy transport always exchanges entire workspaces. Never use it to browse.
  start(opts: { readonly mode: 'workspace'; readonly room?: string; readonly relays?: readonly string[] }): void {
    if (opts?.mode !== 'workspace') throw new Error('Explicit two-way workspace consent required.');
    this.stop();
    this.room = normalizeSwarmRoom(opts.room ?? SWARM_ROOM_DEFAULT);
    this.relayUrls =
      opts.relays && opts.relays.length > 0
        ? opts.relays.map((u) => u.trim()).filter((u) => u.startsWith("ws://") || u.startsWith("wss://"))
        : [...DEFAULT_NOSTR_RELAYS];
    if (this.relayUrls.length === 0) this.relayUrls = [...DEFAULT_NOSTR_RELAYS];

    this.active = true;
    this.subId = `aesa-${Math.random().toString(36).slice(2, 10)}`;
    this.seenEventIds.clear();
    this.peerInfos.clear();

    // Instant zero-latency same-origin tab bridge (works even when STUN/WebRTC is blocked by VPN/localhost)
    this.openLocalBroadcastChannel();

    for (const url of this.relayUrls) {
      this.connectRelay(url);
    }

    this.helloTimer = setInterval(() => {
      if (this.active) this.broadcastHello();
    }, HELLO_INTERVAL_MS);

    this.emitStatus(`Connecting to ${this.relayUrls.length} public Nostr relays (room "${this.room}")…`);
  }

  stop(): void {
    this.active = false;
    if (this.helloTimer) {
      clearInterval(this.helloTimer);
      this.helloTimer = null;
    }
    if (this.bc) {
      try {
        this.bc.close();
      } catch {
        // ignore
      }
      this.bc = null;
    }
    for (const ws of this.sockets.values()) {
      try {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify(["CLOSE", this.subId]));
        }
        ws.close();
      } catch {
        // ignore
      }
    }
    this.sockets.clear();
    this.relayStates.clear();

    for (const conn of this.peerConns.values()) {
      try {
        conn.dc?.close();
        conn.pc.close();
      } catch {
        // ignore
      }
      conn.assembler.clear();
    }
    this.peerConns.clear();
    this.peerInfos.clear();
    this.emitStatus("Swarm disconnected.");
  }

  /**
   * Announce local DAG update to both connected WebRTC peers (live CAR beacon) AND
   * public Nostr relays (compact async dead-drop so offline visitors catch up).
   */
  async announceLocalUpdate(opts: {
    readonly publishDeadDrop?: boolean;
    readonly wiresHex?: readonly string[];
  } = {}): Promise<{
    readonly rtcPeersNotified: number;
    readonly relaysPublished: number;
  }> {
    if (!this.active) return { rtcPeersNotified: 0, relaysPublished: 0 };
    const local = this.cb.getLocalState();

    // 1. Live WebRTC DataChannel push to every connected tab:
    //    If exact newly minted wire hexes are supplied, push them directly (instant sub-10ms sync
    //    without re-streaming the entire multi-thousand-mint workspace CAR!); otherwise send a beacon.
    let rtcPeersNotified = 0;
    const directWires =
      Array.isArray(opts.wiresHex) && opts.wiresHex.length > 0 ? opts.wiresHex : null;
    const optLabels =
      local.baseLabels && Object.keys(local.baseLabels).length > 0
        ? { baseLabels: local.baseLabels }
        : {};
    // Chunk direct wire lists into safe 64-wire batches so large sequence mints (e.g. 200+ graphemes)
    // still push instantly over WebRTC & BroadcastChannel without hitting SCTP frame limits.
    const wireBatches: string[][] = [];
    if (directWires) {
      for (let i = 0; i < directWires.length; i += 64) {
        wireBatches.push(directWires.slice(i, i + 64));
      }
    }
    for (const conn of this.peerConns.values()) {
      if (conn.dc && conn.dc.readyState === "open") {
        try {
          if (wireBatches.length > 0) {
            for (const batch of wireBatches) {
              conn.dc.send(
                JSON.stringify({
                  type: "wires",
                  headCid: local.headCid,
                  wiresHex: batch,
                  ...optLabels,
                } satisfies RtcChannelMessage),
              );
            }
          } else {
            conn.dc.send(
              JSON.stringify({
                type: "beacon",
                peerId: this.keypair.pubkeyHex,
                headCid: local.headCid,
                mintCount: local.mintCount,
                spectrum: local.spectrum,
              } satisfies RtcChannelMessage),
            );
          }
          rtcPeersNotified++;
        } catch {
          // ignore closed channel
        }
      }
    }

    // 1b. Same-origin instant tab broadcast (zero-RTT fallback when two tabs share an origin)
    if (this.bc) {
      const toSend =
        wireBatches.length > 0
          ? wireBatches
          : this.cb.exportRecentWiresHex
            ? [Array.from(await this.cb.exportRecentWiresHex())]
            : [];
      for (const batch of toSend) {
        if (batch.length === 0) continue;
        try {
          this.bc.postMessage({
            type: "wires",
            from: this.keypair.pubkeyHex,
            headCid: local.headCid,
            mintCount: local.mintCount,
            wiresHex: batch,
            ...optLabels,
          });
        } catch {
          // ignore
        }
      }
    }

    // 2. Refresh ephemeral presence on Nostr relays
    this.broadcastHello();

    // 3. Optional async Nostr dead-drop (kind 30078)
    let relaysPublished = 0;
    if (this.active && opts.publishDeadDrop === true && local.mintCount > 0) {
      relaysPublished = await this.publishDeadDrop(directWires ?? undefined);
    }

    return { rtcPeersNotified, relaysPublished };
  }

  /** Publish a compact verified CAR v1 (or recent v4 wire list) dead-drop to open Nostr relays. */
  async publishDeadDrop(preferWiresHex?: readonly string[]): Promise<number> {
    if (!this.active) return 0;
    const local = this.cb.getLocalState();
    let payload: SwarmDeadDropPayload | null = null;

    const optLabels =
      local.baseLabels && Object.keys(local.baseLabels).length > 0
        ? { baseLabels: local.baseLabels }
        : {};

    if (preferWiresHex && preferWiresHex.length > 0) {
      // Split large sequence mints across multiple bounded NIP-78 dead-drop chunks (<= 48 KiB each)
      // so none of the newly minted wires are silently truncated by Nostr relay payload limits!
      const chunks: string[][] = [];
      let cur: string[] = [];
      let bytesBudget = 0;
      for (const hex of preferWiresHex) {
        if (cur.length > 0 && bytesBudget + hex.length > MAX_DEADDROP_WIRE_BYTES) {
          chunks.push(cur);
          cur = [];
          bytesBudget = 0;
        }
        cur.push(hex);
        bytesBudget += hex.length;
      }
      if (cur.length > 0) chunks.push(cur);

      const topic = roomTopicTag(this.room);
      const baseTag = `aesa-v2:${this.room}:${local.headCid ? local.headCid.slice(-16) : Date.now().toString(36)}`;
      let maxSent = 0;
      for (let ci = 0; ci < chunks.length; ci++) {
        const chunkPayload: SwarmDeadDropPayload = {
          v: 1,
          kind: "aesa-wire-drop",
          room: this.room,
          headCid: local.headCid ? `${local.headCid}#${ci}` : null,
          mintCount: local.mintCount,
          wiresHex: chunks[ci]!,
          ...optLabels,
          spectrum: local.spectrum,
        };
        const ev = createSignedNostrEvent(
          {
            kind: NOSTR_KIND_DEADDROP,
            tags: [
              ["d", chunks.length === 1 ? baseTag : `${baseTag}:${ci}`],
              ["t", topic],
              ...(local.headCid ? [["r", local.headCid]] : []),
            ],
            content: JSON.stringify(chunkPayload),
          },
          this.keypair.privKey,
        );
        const sent = this.publishNostrEvent(ev);
        if (sent > maxSent) maxSent = sent;
        if (sent > 0) {
          this.publishedDrops++;
          if (chunkPayload.headCid) this.seenDeadDropHeads.add(chunkPayload.headCid);
        }
      }
      if (maxSent > 0) {
        this.emitStatus(
          `Published ${preferWiresHex.length} wire(s) in ${chunks.length} drop(s) to ${maxSent} Nostr relay(s) ✓`,
        );
      }
      return maxSent;
    }

    if (!payload) {
      const carBytes = await this.cb.exportLocalCar();
      if (carBytes && carBytes.length > 0 && carBytes.length <= MAX_DEADDROP_WIRE_BYTES) {
        payload = {
          v: 1,
          kind: "aesa-wire-drop",
          room: this.room,
          headCid: local.headCid,
          mintCount: local.mintCount,
          carB64: bytesToBase64(carBytes),
          ...optLabels,
          spectrum: local.spectrum,
        };
      } else if (this.cb.exportRecentWiresHex) {
        const wiresHex = await this.cb.exportRecentWiresHex();
        const bounded: string[] = [];
        let bytesBudget = 0;
        for (const hex of wiresHex) {
          if (bytesBudget + hex.length > MAX_DEADDROP_WIRE_BYTES) break;
          bounded.push(hex);
          bytesBudget += hex.length;
        }
        if (bounded.length > 0) {
          payload = {
            v: 1,
            kind: "aesa-wire-drop",
            room: this.room,
            headCid: local.headCid,
            mintCount: local.mintCount,
            wiresHex: bounded,
            ...optLabels,
            spectrum: local.spectrum,
          };
        }
      }
    }
    if (!payload) return 0;

    const topic = roomTopicTag(this.room);
    const dTag = `aesa-v2:${this.room}:${local.headCid ? local.headCid.slice(-16) : Date.now().toString(36)}`;
    const ev = createSignedNostrEvent(
      {
        kind: NOSTR_KIND_DEADDROP,
        tags: [
          ["d", dTag],
          ["t", topic],
          ...(local.headCid ? [["r", local.headCid]] : []),
        ],
        content: JSON.stringify(payload),
      },
      this.keypair.privKey,
    );
    const sent = this.publishNostrEvent(ev);
    if (sent > 0) {
      this.publishedDrops++;
      if (local.headCid) this.seenDeadDropHeads.add(local.headCid);
      this.emitStatus(`Published verified sky dead-drop to ${sent} Nostr relay(s) ✓`);
    }
    return sent;
  }

  private openLocalBroadcastChannel(): void {
    const BCtor = (globalThis as { BroadcastChannel?: typeof BroadcastChannel }).BroadcastChannel;
    if (typeof BCtor !== "function") return;
    try {
      const bc = new BCtor(`aesa-swarm-v1:${this.room}`);
      this.bc = bc;
      bc.addEventListener("message", (ev: MessageEvent) => {
        if (!this.active) return;
        const msg = ev.data as Record<string, unknown> | null;
        if (!msg || typeof msg !== "object") return;
        const from = typeof msg["from"] === "string" ? msg["from"] : "";
        if (!from || from === this.keypair.pubkeyHex) return;

        if (msg["type"] === "wires" && Array.isArray(msg["wiresHex"]) && msg["wiresHex"].length > 0) {
          const wiresHex = msg["wiresHex"].filter((x): x is string => typeof x === "string");
          const baseLabels =
            msg["baseLabels"] && typeof msg["baseLabels"] === "object"
              ? (msg["baseLabels"] as Record<string, string>)
              : undefined;
          const headCid = typeof msg["headCid"] === "string" ? msg["headCid"] : null;
          const mintCount = typeof msg["mintCount"] === "number" ? msg["mintCount"] : 0;
          this.upsertPeerInfo(from, { state: "connected", headCid, mintCount });
          void this.cb
            .importVerifiedWires(wiresHex, `Local tab ${from.slice(0, 8)}`, baseLabels)
            .then((r) => {
              this.receivedMints += r.importedMints;
              this.rejectedMints += r.rejectedMints;
              this.emitStatus(
                `Local tab ${from.slice(0, 8)}…: +${r.importedMints} WASM-verified mint(s)${r.rejectedMints > 0 ? `, ${r.rejectedMints} rejected` : ""}`,
              );
            })
            .catch(() => {
              this.rejectedMints++;
            });
        }
      });
    } catch {
      this.bc = null;
    }
  }

  private connectRelay(url: string): void {
    const info: SwarmRelayInfo = { url, state: "connecting" };
    this.relayStates.set(url, info);
    try {
      const ws = new WebSocket(url);
      this.sockets.set(url, ws);

      ws.addEventListener("open", () => {
        if (!this.active) {
          ws.close();
          return;
        }
        info.state = "open";
        const topic = roomTopicTag(this.room);
        const nowSec = Math.floor(Date.now() / 1000);
        // Filter 1: live ephemeral WebRTC signals & presence in this room
        const fSignal = {
          kinds: [NOSTR_KIND_SIGNAL],
          "#t": [topic],
          since: nowSec - 90,
          limit: 64,
        };
        // Filter 2: recent async dead-drops (last 7 days) so offline gaps bridge cleanly
        const fDrop = {
          kinds: [NOSTR_KIND_DEADDROP],
          "#t": [topic],
          since: nowSec - 7 * 86400,
          limit: 24,
        };
        ws.send(JSON.stringify(["REQ", this.subId, fSignal, fDrop]));
        this.broadcastHello(ws);
        this.emitStatus(`Relay open (${this.getStatus().openRelayCount}/${this.relayUrls.length}) · listening on "${this.room}"`);
      });

      ws.addEventListener("message", (ev) => {
        if (!this.active || typeof ev.data !== "string") return;
        this.handleRelayMessage(ev.data);
      });

      ws.addEventListener("error", () => {
        info.state = "error";
        this.emitStatus();
      });

      ws.addEventListener("close", () => {
        if (info.state !== "error") info.state = "closed";
        this.sockets.delete(url);
        this.emitStatus();
      });
    } catch {
      info.state = "error";
      this.emitStatus();
    }
  }

  private publishNostrEvent(ev: NostrEvent, onlySocket?: WebSocket): number {
    if (!this.active) return 0;
    const frame = JSON.stringify(["EVENT", ev]);
    let count = 0;
    if (onlySocket) {
      if (onlySocket.readyState === WebSocket.OPEN) {
        try {
          onlySocket.send(frame);
          count++;
        } catch {
          // ignore
        }
      }
      return count;
    }
    for (const ws of this.sockets.values()) {
      if (ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(frame);
          count++;
        } catch {
          // ignore
        }
      }
    }
    return count;
  }

  private broadcastHello(onlySocket?: WebSocket): void {
    const local = this.cb.getLocalState();
    const payload: SwarmSignalPayload = {
      type: "hello",
      headCid: local.headCid,
      mintCount: local.mintCount,
      spectrum: local.spectrum,
      ts: Date.now(),
    };
    const ev = createSignedNostrEvent(
      {
        kind: NOSTR_KIND_SIGNAL,
        tags: [["t", roomTopicTag(this.room)]],
        content: JSON.stringify(payload),
      },
      this.keypair.privKey,
    );
    this.publishNostrEvent(ev, onlySocket);
  }

  private sendDirectedSignal(targetPubkey: string, payload: SwarmSignalPayload): void {
    const ev = createSignedNostrEvent(
      {
        kind: NOSTR_KIND_SIGNAL,
        tags: [
          ["t", roomTopicTag(this.room)],
          ["p", targetPubkey],
        ],
        content: JSON.stringify(payload),
      },
      this.keypair.privKey,
    );
    this.publishNostrEvent(ev);
  }

  private handleRelayMessage(raw: string): void {
    let msg: unknown;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (!Array.isArray(msg) || msg[0] !== "EVENT" || msg.length < 3) return;
    const ev = msg[2] as NostrEvent;
    if (!ev || typeof ev.id !== "string") return;
    if (this.seenEventIds.has(ev.id)) return;
    this.seenEventIds.add(ev.id);
    if (this.seenEventIds.size > 4096) {
      // Bound memory on long-lived sessions
      const first = this.seenEventIds.values().next().value;
      if (first) this.seenEventIds.delete(first);
    }

    if (ev.pubkey === this.keypair.pubkeyHex) return;
    if (!verifyNostrEvent(ev)) return;

    if (ev.kind === NOSTR_KIND_SIGNAL) {
      void this.handleSignalEvent(ev);
    } else if (ev.kind === NOSTR_KIND_DEADDROP) {
      void this.handleDeadDropEvent(ev);
    }
  }

  private upsertPeerInfo(
    pubkey: string,
    patch: Partial<Pick<SwarmPeerInfo, "state" | "headCid" | "mintCount" | "resonance">>,
  ): SwarmPeerInfo {
    let info = this.peerInfos.get(pubkey);
    if (!info) {
      info = {
        pubkey,
        shortId: pubkey.slice(0, 10),
        state: "seen",
        headCid: null,
        mintCount: 0,
        resonance: null,
        lastSeenAt: Date.now(),
      };
      this.peerInfos.set(pubkey, info);
    }
    if (patch.state !== undefined) info.state = patch.state;
    if (patch.headCid !== undefined) info.headCid = patch.headCid;
    if (patch.mintCount !== undefined) info.mintCount = patch.mintCount;
    if (patch.resonance !== undefined) info.resonance = patch.resonance;
    info.lastSeenAt = Date.now();
    return info;
  }

  private computeResonance(remoteSpectrum: SpectralDigest | null | undefined): number | null {
    const localSpec = this.cb.getLocalState().spectrum;
    if (!localSpec || !remoteSpectrum) return null;
    try {
      return spectralSimilarity(localSpec, remoteSpectrum);
    } catch {
      return null;
    }
  }

  private async handleSignalEvent(ev: NostrEvent): Promise<void> {
    const pTag = ev.tags.find((t) => t[0] === "p")?.[1];
    if (pTag && pTag !== this.keypair.pubkeyHex) return; // directed to another peer

    const sig = parseSwarmSignal(ev.content);
    if (!sig) return;

    if (sig.type === "hello") {
      const res = this.computeResonance(sig.spectrum);
      this.upsertPeerInfo(ev.pubkey, {
        headCid: sig.headCid,
        mintCount: sig.mintCount,
        resonance: res,
      });
      this.emitStatus();

      // Initiate WebRTC offer if we are the deterministic initiator and have room
      if (
        getRtcPeerConnectionCtor() !== null &&
        !this.peerConns.has(ev.pubkey) &&
        this.peerConns.size < MAX_RTC_PEERS &&
        shouldInitiateOffer(this.keypair.pubkeyHex, ev.pubkey)
      ) {
        await this.initiateRtcOffer(ev.pubkey);
      }
      return;
    }

    if (sig.type === "offer") {
      if (getRtcPeerConnectionCtor() === null) return;
      if (this.peerConns.has(ev.pubkey) || this.peerConns.size >= MAX_RTC_PEERS) return;
      await this.acceptRtcOffer(ev.pubkey, sig.sdp, sig.headCid);
      return;
    }

    if (sig.type === "answer") {
      const conn = this.peerConns.get(ev.pubkey);
      if (!conn || conn.pc.signalingState !== "have-local-offer") return;
      try {
        await conn.pc.setRemoteDescription({ type: "answer", sdp: sig.sdp });
        if (sig.headCid) this.upsertPeerInfo(ev.pubkey, { headCid: sig.headCid });
      } catch {
        this.closePeerConn(ev.pubkey);
      }
    }
  }

  private async handleDeadDropEvent(ev: NostrEvent): Promise<void> {
    const drop = parseSwarmDeadDrop(ev.content);
    if (!drop) return;
    if (drop.room !== this.room) return;

    const local = this.cb.getLocalState();
    if (drop.headCid && (drop.headCid === local.headCid || this.seenDeadDropHeads.has(drop.headCid))) {
      return;
    }
    if (drop.headCid) this.seenDeadDropHeads.add(drop.headCid);

    const res = this.computeResonance(drop.spectrum);
    this.upsertPeerInfo(ev.pubkey, {
      headCid: drop.headCid,
      mintCount: drop.mintCount,
      resonance: res,
    });

    try {
      let imported = 0;
      let rejected = 0;
      if (drop.carB64) {
        const bytes = base64ToBytes(drop.carB64);
        if (bytes.length > MAX_DEADDROP_WIRE_BYTES) return;
        const r = await this.cb.importVerifiedCar(
          bytes,
          `Nostr drop ${ev.pubkey.slice(0, 8)}`,
          drop.baseLabels,
        );
        imported = r.importedMints;
        rejected = r.rejectedMints;
      } else if (drop.wiresHex && drop.wiresHex.length > 0) {
        const r = await this.cb.importVerifiedWires(
          drop.wiresHex,
          `Nostr drop ${ev.pubkey.slice(0, 8)}`,
          drop.baseLabels,
        );
        imported = r.importedMints;
        rejected = r.rejectedMints;
      }
      this.receivedMints += imported;
      this.rejectedMints += rejected;
      if (imported > 0 || rejected > 0) {
        this.emitStatus(
          `Nostr drop ${ev.pubkey.slice(0, 8)}…: +${imported} verified mint(s)${rejected > 0 ? `, ${rejected} rejected` : ""}`,
        );
      } else {
        this.emitStatus();
      }
    } catch {
      this.rejectedMints++;
      this.emitStatus(`Rejected malformed Nostr drop from ${ev.pubkey.slice(0, 8)}…`);
    }
  }

  private createPeerConn(remotePubkey: string): PeerConnState {
    const Ctor = getRtcPeerConnectionCtor();
    if (!Ctor) throw new Error("RTCPeerConnection is unavailable in this environment");
    const pc = new Ctor({ iceServers: [...DEFAULT_ICE_SERVERS] });
    const conn: PeerConnState = {
      pubkey: remotePubkey,
      pc,
      dc: null,
      assembler: new RtcCarAssembler(),
      requestedHeadCid: null,
    };
    this.peerConns.set(remotePubkey, conn);
    this.upsertPeerInfo(remotePubkey, { state: "connecting" });

    pc.addEventListener("connectionstatechange", () => {
      if (pc.connectionState === "failed" || pc.connectionState === "closed" || pc.connectionState === "disconnected") {
        this.closePeerConn(remotePubkey);
      }
    });
    return conn;
  }

  private attachDataChannel(conn: PeerConnState, dc: RtcDataChannelLike): void {
    conn.dc = dc;
    dc.addEventListener("open", () => {
      this.upsertPeerInfo(conn.pubkey, { state: "connected" });
      const local = this.cb.getLocalState();
      const beacon: RtcChannelMessage = {
        type: "beacon",
        peerId: this.keypair.pubkeyHex,
        headCid: local.headCid,
        mintCount: local.mintCount,
        spectrum: local.spectrum,
      };
      try {
        dc.send(JSON.stringify(beacon));
      } catch {
        // ignore
      }
      this.emitStatus(`WebRTC peer ${conn.pubkey.slice(0, 8)}… connected directly ✓`);
    });

    dc.addEventListener("message", (ev) => {
      if (typeof ev.data !== "string") return;
      void this.handleRtcMessage(conn, ev.data);
    });

    dc.addEventListener("close", () => {
      this.closePeerConn(conn.pubkey);
    });
  }

  private async initiateRtcOffer(remotePubkey: string): Promise<void> {
    const conn = this.createPeerConn(remotePubkey);
    try {
      const dc = conn.pc.createDataChannel("aesa-car-v1", { ordered: true });
      this.attachDataChannel(conn, dc);
      const offer = await conn.pc.createOffer();
      await conn.pc.setLocalDescription(offer);
      await waitForIceGathering(conn.pc);
      const sdp = conn.pc.localDescription?.sdp;
      if (!sdp) {
        this.closePeerConn(remotePubkey);
        return;
      }
      this.sendDirectedSignal(remotePubkey, {
        type: "offer",
        sdp,
        headCid: this.cb.getLocalState().headCid,
      });
      this.emitStatus(`Sent WebRTC offer to peer ${remotePubkey.slice(0, 8)}…`);
    } catch {
      this.closePeerConn(remotePubkey);
    }
  }

  private async acceptRtcOffer(
    remotePubkey: string,
    offerSdp: string,
    remoteHeadCid: string | null,
  ): Promise<void> {
    const conn = this.createPeerConn(remotePubkey);
    if (remoteHeadCid) this.upsertPeerInfo(remotePubkey, { headCid: remoteHeadCid });
    try {
      conn.pc.addEventListener("datachannel", (ev) => {
        this.attachDataChannel(conn, ev.channel);
      });
      await conn.pc.setRemoteDescription({ type: "offer", sdp: offerSdp });
      const answer = await conn.pc.createAnswer();
      await conn.pc.setLocalDescription(answer);
      await waitForIceGathering(conn.pc);
      const sdp = conn.pc.localDescription?.sdp;
      if (!sdp) {
        this.closePeerConn(remotePubkey);
        return;
      }
      this.sendDirectedSignal(remotePubkey, {
        type: "answer",
        sdp,
        headCid: this.cb.getLocalState().headCid,
      });
      this.emitStatus(`Answered WebRTC offer from peer ${remotePubkey.slice(0, 8)}…`);
    } catch {
      this.closePeerConn(remotePubkey);
    }
  }

  private async handleRtcMessage(conn: PeerConnState, raw: string): Promise<void> {
    let msg: RtcChannelMessage;
    try {
      msg = JSON.parse(raw) as RtcChannelMessage;
    } catch {
      return;
    }
    if (!msg || typeof msg !== "object") return;

    if (msg.type === "beacon") {
      const res = this.computeResonance(msg.spectrum);
      this.upsertPeerInfo(conn.pubkey, {
        state: "connected",
        headCid: msg.headCid,
        mintCount: msg.mintCount,
        resonance: res,
      });
      const localHead = this.cb.getLocalState().headCid;
      if (msg.headCid && msg.headCid !== localHead && msg.headCid !== conn.requestedHeadCid) {
        conn.requestedHeadCid = msg.headCid;
        const req: RtcChannelMessage = { type: "want-car", knownHeadCid: localHead };
        try {
          conn.dc?.send(JSON.stringify(req));
        } catch {
          // ignore
        }
      }
      this.emitStatus();
      return;
    }

    if (msg.type === "wires") {
      if (!Array.isArray(msg.wiresHex) || msg.wiresHex.length === 0) return;
      try {
        const r = await this.cb.importVerifiedWires(
          msg.wiresHex,
          `WebRTC peer ${conn.pubkey.slice(0, 8)}`,
          msg.baseLabels,
        );
        this.receivedMints += r.importedMints;
        this.rejectedMints += r.rejectedMints;
        if (msg.headCid) this.upsertPeerInfo(conn.pubkey, { state: "connected", headCid: msg.headCid });
        this.emitStatus(
          `WebRTC instant push ${conn.pubkey.slice(0, 8)}…: +${r.importedMints} WASM-verified mint(s)${r.rejectedMints > 0 ? `, ${r.rejectedMints} rejected` : ""}`,
        );
      } catch {
        this.rejectedMints++;
        this.emitStatus(`Rejected invalid wire push from WebRTC peer ${conn.pubkey.slice(0, 8)}…`);
      }
      return;
    }

    if (msg.type === "want-car") {
      if (!conn.dc || conn.dc.readyState !== "open") return;
      const local = this.cb.getLocalState();
      if (!local.headCid || local.headCid === msg.knownHeadCid) return;
      const carBytes = await this.cb.exportLocalCar();
      if (!carBytes || carBytes.length === 0) return;
      const tid = `t-${++this.transferSeq}-${Date.now().toString(36)}`;
      try {
        const frames = chunkCarForRtc(carBytes, tid, local.headCid);
        for (const f of frames) {
          if (!conn.dc || conn.dc.readyState !== "open") break;
          conn.dc.send(JSON.stringify(f));
        }
      } catch {
        // ignore oversized CAR or closed channel
      }
      return;
    }

    if (msg.type === "car-start" || msg.type === "car-chunk" || msg.type === "car-end") {
      const assembled = conn.assembler.handleMessage(msg);
      if (!assembled) return;
      try {
        const r = await this.cb.importVerifiedCar(
          assembled.carBytes,
          `WebRTC peer ${conn.pubkey.slice(0, 8)}`,
        );
        this.receivedMints += r.importedMints;
        this.rejectedMints += r.rejectedMints;
        this.emitStatus(
          `WebRTC sync ${conn.pubkey.slice(0, 8)}…: +${r.importedMints} WASM-verified mint(s)${r.rejectedMints > 0 ? `, ${r.rejectedMints} rejected` : ""}`,
        );
      } catch {
        this.rejectedMints++;
        this.emitStatus(`Rejected invalid CAR from WebRTC peer ${conn.pubkey.slice(0, 8)}…`);
      }
    }
  }

  private closePeerConn(remotePubkey: string): void {
    const conn = this.peerConns.get(remotePubkey);
    if (conn) {
      this.peerConns.delete(remotePubkey);
      conn.assembler.clear();
      try {
        conn.dc?.close();
        conn.pc.close();
      } catch {
        // ignore
      }
    }
    const info = this.peerInfos.get(remotePubkey);
    if (info && info.state !== "closed") {
      info.state = "closed";
      this.emitStatus();
    }
  }
}

export { DEFAULT_NOSTR_RELAYS, SWARM_ROOM_DEFAULT };

// Unlike workspace sync this transport has no access to a DAG, a tab bridge,
// or even a local collection. Only explicit grants can supply bytes.
type RoomCallbacks = {
  validate: (raw: unknown) => ItemHeader;
  changed: () => void;
};
type Listing = { timestamp: number; headers: ItemHeader[] };
type Link = {
  peer: string; token: string; header: ItemHeader; pc: RtcPeerConnectionLike;
  grant?: SharedItem; dc?: RtcDataChannelLike; timeout?: ReturnType<typeof setTimeout>;
  finish: (reason: string, bytes?: Uint8Array) => void;
};
const seconds = () => Math.floor(Date.now() / 1000);
const lease = 75;

// Background tabs throttle timers. Let SCTP wake the sender when its queue
// drains, and release the waiter on cancellation, timeout, or disconnect.
function waitForDrain(dc: RtcDataChannelLike) {
  return new Promise<void>(resolve => {
    const done = () => {
      dc.removeEventListener('bufferedamountlow', done);
      dc.removeEventListener('close', done);
      resolve();
    };
    dc.addEventListener('bufferedamountlow', done);
    dc.addEventListener('close', done);
    if (dc.bufferedAmount <= dc.bufferedAmountLowThreshold || dc.readyState !== 'open') done();
  });
}
function resetTimeout(link: Link) {
  clearTimeout(link.timeout);
  link.timeout = setTimeout(() => link.finish('Peer timed out.'), 30_000);
}
const sameItem = (a: ItemHeader, b: ItemHeader) => a.id === b.id && a.sha256 === b.sha256 && a.bytes === b.bytes;

export class ItemRoom {
  private readonly keys = generateNostrKeypair();
  private readonly sockets = new Set<WebSocket>();
  private readonly seen = new Set<string>();
  private readonly listings = new Map<string, Listing>();
  private readonly links = new Map<string, Link>();
  private sharedItems = new Map<string, SharedItem>();
  private readonly cb: RoomCallbacks;
  private readonly topic: string;
  private readonly sub = `items-${this.keys.pubkeyHex.slice(0, 12)}`;
  private readonly heartbeat: ReturnType<typeof setInterval>;
  private readonly relayUrls: string[];
  private connectDeadline?: ReturnType<typeof setTimeout>;
  private closed = false;
  private stamp = 0;
  readonly room: string;

  constructor(room: string, relays: readonly string[], callbacks: RoomCallbacks) {
    this.cb = callbacks;
    this.room = normalizeSwarmRoom(room);
    this.topic = itemTopic(this.room);
    this.relayUrls = [...new Set(relays)];
    this.retryRelays();
    this.heartbeat = setInterval(() => {
      if (this.sharedItems.size) this.advertise();
      for (const [peer, entry] of this.listings) if (entry.timestamp < seconds() - lease) this.listings.delete(peer);
      this.cb.changed();
    }, HELLO_INTERVAL_MS);
  }

  // Retry only on request. Keep the room identity, authorized offers and tab
  // copies; never re-enter workspace sync or repeat a failed item request.
  retryRelays() {
    if (this.closed || this.sockets.size) return;
    for (const url of this.relayUrls) {
      let ws: WebSocket;
      try { ws = new WebSocket(url); } catch { continue; }
      this.sockets.add(ws);
      ws.addEventListener('open', () => {
        if (!this.sockets.has(ws) || this.closed) return;
        const filter = { '#t': [this.topic], since: seconds() - lease, limit: 32 };
        ws.send(JSON.stringify(['REQ', this.sub, { ...filter, kinds: [NOSTR_KIND_DEADDROP] },
          { ...filter, kinds: [NOSTR_KIND_SIGNAL], '#p': [this.keys.pubkeyHex] }]));
        if (this.sharedItems.size) this.advertise();
        this.cb.changed();
      });
      ws.addEventListener('message', e => {
        if (this.closed || !this.sockets.has(ws) || typeof e.data !== 'string') return;
        this.receive(ws, e.data);
      });
      ws.addEventListener('close', () => {
        this.sockets.delete(ws);
        if (!this.sockets.size) clearTimeout(this.connectDeadline);
        if (!this.closed) this.cb.changed();
      });
    }
    if (!this.sockets.size) throw new Error('Could not open any relay. Check relay addresses and permissions.');
    this.connectDeadline = setTimeout(() => {
      for (const ws of this.sockets) if (ws.readyState === WebSocket.CONNECTING) ws.close();
    }, 12_000);
  }

  get connecting() { return this.sockets.size > 0 && !this.openRelays; }
  get openRelays() { return [...this.sockets].filter(ws => ws.readyState === WebSocket.OPEN).length; }
  get connections() { return this.links.size; }
  get offers() { return [...this.listings.values()].flatMap(entry => entry.headers); }
  providers(header: ItemHeader) {
    return [...this.listings].filter(([, entry]) => entry.timestamp >= seconds() - lease &&
      entry.headers.some(h => sameItem(h, header))).map(([peer]) => peer);
  }

  setSharing(items: readonly SharedItem[]) {
    if (this.closed) throw new Error('Room closed.');
    const next = new Map(items.map(item => [item.header.sha256, item]));
    const content = encodeCatalog([...next.values()].map(item => this.cb.validate(item.header)));
    const wasSharing = this.sharedItems.size > 0;
    this.sharedItems = next;
    for (const link of this.links.values()) {
      if (link.grant && next.get(link.header.sha256) !== link.grant) link.finish('Sharing stopped.');
    }
    if (wasSharing || next.size) this.advertise(content);
  }

  stop() {
    if (this.closed) return;
    this.setSharing([]);
    this.closed = true;
    clearInterval(this.heartbeat);
    clearTimeout(this.connectDeadline);
    for (const link of this.links.values()) link.finish('Room closed.');
    for (const ws of this.sockets) ws.close();
    this.sockets.clear();
    this.listings.clear();
  }

  private publish(content: string, peer?: string) {
    if (this.closed || !this.openRelays) return;
    const tags = [['t', this.topic], peer ? ['p', peer] : ['d', this.topic]];
    // NIP-33 replacements must increase created_at even on a quick Stop.
    const created_at = peer ? seconds() : (this.stamp = Math.max(this.stamp + 1, seconds()));
    const event = createSignedNostrEvent({ tags, content, created_at,
      kind: peer ? NOSTR_KIND_SIGNAL : NOSTR_KIND_DEADDROP }, this.keys.privKey);
    const frame = JSON.stringify(['EVENT', event]);
    for (const ws of this.sockets) if (ws.readyState === WebSocket.OPEN) ws.send(frame);
  }
  private advertise(content = encodeCatalog([...this.sharedItems.values()].map(item => this.cb.validate(item.header)))) {
    this.publish(content);
  }

  private receive(ws: WebSocket, raw: string) {
    if (raw.length > 80_000) return;
    try {
      const [op, sub, event] = JSON.parse(raw);
      // A relay can reject the subscription without closing the socket.
      if (op === 'CLOSED' && sub === this.sub) return ws.close();
      const ev: NostrEvent = event;
      if (op !== 'EVENT' || sub !== this.sub || !ev || this.seen.has(ev.id) || ev.pubkey === this.keys.pubkeyHex ||
          !Number.isSafeInteger(ev.created_at) || ev.created_at < seconds() - lease || ev.created_at > seconds() + 30 ||
          !ev.tags.some(t => t[0] === 't' && t[1] === this.topic) || !verifyNostrEvent(ev)) return;
      this.seen.add(ev.id);
      if (this.seen.size > 1024) this.seen.delete(this.seen.values().next().value!);
      if (ev.kind === NOSTR_KIND_DEADDROP && ev.tags.some(t => t[0] === 'd' && t[1] === this.topic)) {
        const old = this.listings.get(ev.pubkey);
        if (old ? old.timestamp >= ev.created_at : this.listings.size >= 32) return;
        const headers = decodeCatalog(ev.content, this.cb.validate);
        this.listings.set(ev.pubkey, { timestamp: ev.created_at, headers });
        this.cb.changed();
      } else if (ev.kind === NOSTR_KIND_SIGNAL && ev.tags.some(t => t[0] === 'p' && t[1] === this.keys.pubkeyHex)) {
        const { type, token, sha256, sdp } = JSON.parse(ev.content);
        if (typeof token !== 'string' || !/^[a-f0-9]{32}$/.test(token) || typeof sdp !== 'string' || sdp.length > 16384) return;
        const link = this.links.get(token);
        if (type === 'offer' && !link) {
          const grant = this.sharedItems.get(sha256);
          if (!grant || [...this.links.values()].filter(l => l.grant).length >= 2) return;
          const upload = this.connect(ev.pubkey, token, grant.header, grant);
          void this.negotiate(upload, sdp);
        } else if (type === 'answer' && link && !link.grant && link.peer === ev.pubkey && link.header.sha256 === sha256 &&
                   link.pc.signalingState === 'have-local-offer') {
          void link.pc.setRemoteDescription({ type: 'answer', sdp }).catch(() => link.finish('Invalid peer answer.'));
        }
      }
    } catch { /* Ignore unrelated or malformed relay messages. */ }
  }

  private connect(peer: string, token: string, header: ItemHeader, grant?: SharedItem,
    settle?: (reason: string, bytes?: Uint8Array) => void): Link {
    const Ctor = getRtcPeerConnectionCtor();
    if (!Ctor) throw new Error('WebRTC unavailable.');
    const pc = new Ctor({ iceServers: [...DEFAULT_ICE_SERVERS] });
    const link: Link = { pc, token, peer, header, ...(grant ? { grant } : {}), finish: (reason, bytes) => {
      if (this.links.get(token) !== link) return;
      this.links.delete(token);
      clearTimeout(link.timeout);
      link.dc?.close();
      pc.close();
      settle?.(reason, bytes);
      this.cb.changed();
    } };
    this.links.set(token, link);
    resetTimeout(link);
    pc.addEventListener('connectionstatechange', () => {
      if (['failed', 'disconnected', 'closed'].includes(pc.connectionState)) link.finish('Peer disconnected.');
    });
    this.cb.changed();
    return link;
  }

  private async negotiate(link: Link, remote?: string) {
    const { pc, token, peer, header } = link;
    try {
      if (remote !== undefined) {
        pc.addEventListener('datachannel', e => this.serve(link, e.channel));
        await pc.setRemoteDescription({ type: 'offer', sdp: remote });
      }
      const type = link.grant ? 'answer' : 'offer';
      await pc.setLocalDescription(await (link.grant ? pc.createAnswer() : pc.createOffer()));
      await waitForIceGathering(pc);
      if (!this.links.has(token)) return;
      const sdp = pc.localDescription?.sdp;
      if (!sdp) throw new Error('Missing peer description.');
      this.publish(JSON.stringify({ type, token, sha256: header.sha256, sdp }), peer);
    } catch { link.finish('Could not connect to peer.'); }
  }

  private serve(link: Link, dc: RtcDataChannelLike) {
    const { header, grant, token } = link;
    if (link.dc || !grant || !this.links.has(token)) return dc.close();
    link.dc = dc;
    dc.addEventListener('close', () => link.finish('Closed.'));
    let started = false;
    dc.addEventListener('message', async ({ data }) => {
      if (started) return;
      started = true;
      const allowed = () => this.sharedItems.get(header.sha256) === grant &&
        this.links.get(token) === link && dc.readyState === 'open';
      try {
        const msg = typeof data === 'string' && data.length < 1024 ? JSON.parse(data) : null;
        if (!allowed() || msg?.type !== 'want-item' || !sameItem(header, msg)) return link.finish('Not shared.');
        const bytes = grant.read();
        if (bytes.length !== header.bytes) return link.finish('Item changed.');
        dc.send(JSON.stringify({ type: 'item-meta', id: header.id, bytes: bytes.length, sha256: header.sha256 }));
        dc.bufferedAmountLowThreshold = 64 * 1024;
        for (let offset = 0; offset < bytes.length; offset += RTC_CHUNK_BYTES) {
          if (dc.bufferedAmount > 128 * 1024) {
            resetTimeout(link);
            await waitForDrain(dc);
          }
          if (!allowed()) return;
          dc.send(bytes.subarray(offset, offset + RTC_CHUNK_BYTES));
        }
        dc.send(JSON.stringify({ type: 'item-done' }));
        // The receiver closes after item-done; don't discard queued bytes.
      } catch { link.finish('Upload failed.'); }
    });
  }

  async fetchItem(header: ItemHeader, signal: AbortSignal, progress: (loaded: number) => void) {
    checkItemHeader(header);
    let failure = 'No current offers for this item. Retry when a peer shares it.';
    for (const peer of this.providers(header)) {
      if (signal.aborted || this.closed) break;
      if (!this.openRelays) throw new Error('No relay connected.');
      if ([...this.links.values()].some(l => !l.grant)) throw new Error('Another download is running.');
      try {
        const bytes = await this.pull(peer, header, signal, progress);
        const digest = Array.from(await sha256Async(bytes), b => b.toString(16).padStart(2, '0')).join('');
        if (digest !== header.sha256) throw new Error('Peer returned incorrect SHA-256.');
        if (signal.aborted || this.closed) break;
        return bytes;
      } catch (e) { failure = e instanceof Error ? e.message : 'Transfer failed.'; }
    }
    throw new Error(signal.aborted || this.closed ? 'Download canceled.' : failure);
  }

  private pull(peer: string, header: ItemHeader, signal: AbortSignal, progress: (loaded: number) => void) {
    return new Promise<Uint8Array>((resolve, reject) => {
      const token = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
      const cancel = () => link.finish('Download canceled.');
      const link = this.connect(peer, token, header, undefined, (reason, bytes) => {
        signal.removeEventListener('abort', cancel);
        if (bytes) resolve(bytes); else reject(new Error(reason));
      });
      signal.addEventListener('abort', cancel, { once: true });
      let bytes: Uint8Array | undefined, offset = 0;
      const { id, sha256 } = header;
      const dc = link.pc.createDataChannel('aesa-item-v1', { ordered: true });
      link.dc = dc;
      dc.binaryType = 'arraybuffer';
      dc.addEventListener('close', () => link.finish('Incomplete transfer.'));
      dc.addEventListener('open', () => dc.send(JSON.stringify({ type: 'want-item', id, sha256, bytes: header.bytes })));
      dc.addEventListener('message', ({ data }) => {
        if (!this.links.has(token)) return;
        try {
          if (bytes && data instanceof ArrayBuffer && data.byteLength && data.byteLength <= RTC_CHUNK_BYTES) {
            bytes.set(new Uint8Array(data), offset);
            resetTimeout(link);
            offset += data.byteLength;
            progress(offset);
            return;
          }
          const msg = typeof data === 'string' && data.length < 1024 ? JSON.parse(data) : null;
          if (!bytes && msg?.type === 'item-meta' && sameItem(msg, header)) {
            bytes = new Uint8Array(header.bytes);
            return;
          }
          if (bytes && msg?.type === 'item-done' && offset === bytes.length) return link.finish('', bytes);
        } catch { /* Invalid frame or out of bounds write. */ }
        link.finish('Invalid item transfer.');
      });
      void this.negotiate(link);
    });
  }
}
