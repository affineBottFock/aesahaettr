/**
 * Zero-Server Browser-to-Browser Swarm Protocol & Wire Codec (`view/swarm-protocol.ts`).
 *
 * Pure TypeScript (zero `node:*` imports, zero DOM assumptions) so it is unit-tested in Node/Vitest
 * and bundled into `site/aesa-swarm.js` (main-thread WebRTC + Nostr client) as well as referenced
 * by `view/browser-worker.ts`.
 *
 * Two complementary $0 mechanisms:
 *   1. **Public Nostr Relays (NIP-01):**
 *      - Kind `29333` (ephemeral): WebRTC SDP offer/answer/ICE signaling & live peer presence
 *        scoped by room tag `["t", "aesa-sky-v2:<room>"]`.
 *      - Kind `30078` (NIP-78 parameterized replaceable app data, `["d", "aesa-v2:<room>:<headCid>"]`
 *        or compact `0x84` / raw v4 wire dead-drops): async persistence across offline gaps so new
 *        visitors receive recent verified molecules even when zero other tabs are currently open.
 *   2. **WebRTC DataChannels (`aesa-car-v1`):**
 *      - Direct browser-to-browser exchange of `SpectralDigest` beacons + chunked IPLD CAR v1
 *        archives (with max payload caps and client-side `aesa-verifier.wasm` + CIDv1 SHA-256
 *        verification before anything enters IndexedDB).
 */

import type { SpectralDigest } from "../storage/spectrum.ts";

export const DEFAULT_NOSTR_RELAYS: readonly string[] = [
  "wss://relay.damus.io",
  "wss://nos.lol",
  "wss://relay.primal.net",
  "wss://relay.snort.social",
];

export const DEFAULT_ICE_SERVERS: readonly { readonly urls: readonly string[] }[] = [
  { urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] },
  { urls: ["stun:stun.cloudflare.com:3478"] },
];

export const SWARM_ROOM_DEFAULT = "commons";

/** Ephemeral Nostr kind (20000–29999) for real-time WebRTC signaling & presence. */
export const NOSTR_KIND_SIGNAL = 29333;

/** Parameterized replaceable Nostr kind (NIP-78) for async verified wire/CAR dead-drops. */
export const NOSTR_KIND_DEADDROP = 30078;

/** Safety caps against spam/OOM from untrusted public relays or peers. */
export const MAX_DEADDROP_WIRE_BYTES = 48 * 1024; // 48 KiB per Nostr event
export const MAX_RTC_CAR_BYTES = 4 * 1024 * 1024; // 4 MiB max CAR per WebRTC transfer
export const RTC_CHUNK_BYTES = 16 * 1024; // 16 KiB safe SCTP DataChannel chunk

export function normalizeSwarmRoom(raw: string | undefined | null): string {
  const cleaned = String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._:/-]/g, "")
    .slice(0, 64);
  return cleaned || SWARM_ROOM_DEFAULT;
}

export function roomTopicTag(room: string): string {
  return `aesa-sky-v2:${normalizeSwarmRoom(room)}`;
}

/**
 * Deterministic tie-breaker: given two Nostr pubkeys (hex), returns true iff `localPubkey`
 * should initiate the WebRTC offer (`localPubkey < remotePubkey`) to avoid glare/dual-offers.
 */
export function shouldInitiateOffer(localPubkey: string, remotePubkey: string): boolean {
  return localPubkey < remotePubkey;
}

// The item room has no workspace messages. One ordered channel per request
// binds the binary frames to the signed negotiation; offsets are implicit.
export type ItemHeader = { readonly id: string; readonly sha256: string; readonly bytes: number; readonly title: string };
export type SharedItem = { readonly header: ItemHeader; readonly read: () => Uint8Array };
export const MAX_ITEM_BYTES = 16 * 1024 * 1024;
export const MAX_CATALOG_BYTES = 32 * 1024;
export const MAX_CATALOG_ITEMS = 128;
export const itemTopic = (room: string) => `aesa-items-v1:${normalizeSwarmRoom(room)}`;

export function checkItemHeader(header: ItemHeader): ItemHeader {
  if (!header || typeof header.id !== 'string' || !header.id || header.id.length > 256 ||
      typeof header.title !== 'string' || !header.title || header.title.length > 512 ||
      typeof header.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(header.sha256) ||
      !Number.isSafeInteger(header.bytes) || header.bytes < 1 || header.bytes > MAX_ITEM_BYTES) {
    throw new Error('Invalid item header or size (maximum 16 MiB).');
  }
  return header;
}

export function encodeCatalog(headers: readonly ItemHeader[]) {
  const content = JSON.stringify({ type: 'catalog', offers: headers.map(checkItemHeader) });
  if (headers.length > MAX_CATALOG_ITEMS || new TextEncoder().encode(content).length > MAX_CATALOG_BYTES) {
    throw new Error('Catalog too large. Share fewer items.');
  }
  return content;
}

export function decodeCatalog(content: string, validate: (raw: unknown) => ItemHeader): ItemHeader[] {
  if (new TextEncoder().encode(content).length > MAX_CATALOG_BYTES) throw new Error('Oversize catalog.');
  const msg = JSON.parse(content);
  if (msg?.type !== 'catalog' || !Array.isArray(msg.offers) || msg.offers.length > MAX_CATALOG_ITEMS) {
    throw new Error('Invalid catalog.');
  }
  return msg.offers.map((h: unknown) => checkItemHeader(validate(h)));
}

export type SwarmSignalPayload =
  | {
      readonly type: "hello";
      readonly headCid: string | null;
      readonly mintCount: number;
      readonly spectrum: SpectralDigest | null;
      readonly ts: number;
    }
  | {
      readonly type: "offer";
      readonly sdp: string;
      readonly headCid: string | null;
    }
  | {
      readonly type: "answer";
      readonly sdp: string;
      readonly headCid: string | null;
    };

export type SwarmDeadDropPayload = {
  readonly v: 1;
  readonly kind: "aesa-wire-drop";
  readonly room: string;
  readonly headCid: string | null;
  readonly mintCount: number;
  /** Either compact base64 CAR v1 bytes (preferred when <= MAX_DEADDROP_WIRE_BYTES) or individual v4 wire hex strings. */
  readonly carB64?: string;
  readonly wiresHex?: readonly string[];
  /** Optional human-friendly base labels keyed by `B0:B1/...` path (UI hint only; mathematically verified wires remain canonical). */
  readonly baseLabels?: Record<string, string>;
  readonly spectrum?: SpectralDigest | null;
};

/** Messages exchanged directly over the WebRTC DataChannel (`aesa-car-v1`). */
export type RtcChannelMessage =
  | {
      readonly type: "beacon";
      readonly peerId: string;
      readonly headCid: string | null;
      readonly mintCount: number;
      readonly spectrum: SpectralDigest | null;
    }
  | {
      readonly type: "wires";
      readonly headCid: string | null;
      readonly wiresHex: readonly string[];
      readonly baseLabels?: Record<string, string>;
    }
  | {
      readonly type: "want-car";
      readonly knownHeadCid: string | null;
    }
  | {
      readonly type: "car-start";
      readonly transferId: string;
      readonly headCid: string | null;
      readonly totalBytes: number;
      readonly totalChunks: number;
    }
  | {
      readonly type: "car-chunk";
      readonly transferId: string;
      readonly index: number;
      readonly dataB64: string;
    }
  | {
      readonly type: "car-end";
      readonly transferId: string;
    };

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    const slice = bytes.subarray(i, Math.min(i + step, bytes.length));
    bin += String.fromCharCode(...slice);
  }
  return btoa(bin);
}

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Split a CAR v1 byte array into safe 16 KiB base64 chunks for WebRTC DataChannels. */
export function chunkCarForRtc(
  carBytes: Uint8Array,
  transferId: string,
  headCid: string | null,
  chunkSize = RTC_CHUNK_BYTES,
): readonly RtcChannelMessage[] {
  if (carBytes.length > MAX_RTC_CAR_BYTES) {
    throw new RangeError(`CAR payload (${carBytes.length} B) exceeds RTC limit (${MAX_RTC_CAR_BYTES} B)`);
  }
  const totalChunks = Math.max(1, Math.ceil(carBytes.length / chunkSize));
  const msgs: RtcChannelMessage[] = [
    {
      type: "car-start",
      transferId,
      headCid,
      totalBytes: carBytes.length,
      totalChunks,
    },
  ];
  for (let i = 0; i < totalChunks; i++) {
    const start = i * chunkSize;
    const slice = carBytes.subarray(start, Math.min(start + chunkSize, carBytes.length));
    msgs.push({
      type: "car-chunk",
      transferId,
      index: i,
      dataB64: bytesToBase64(slice),
    });
  }
  msgs.push({ type: "car-end", transferId });
  return msgs;
}

/** Reassemble chunked CAR v1 transfers over an unreliable/ordered WebRTC DataChannel with strict size caps. */
export class RtcCarAssembler {
  private readonly pending = new Map<
    string,
    {
      readonly headCid: string | null;
      readonly totalBytes: number;
      readonly totalChunks: number;
      readonly chunks: Array<Uint8Array | null>;
      receivedChunks: number;
      receivedBytes: number;
    }
  >();

  handleMessage(
    msg: RtcChannelMessage,
  ): { readonly transferId: string; readonly headCid: string | null; readonly carBytes: Uint8Array } | null {
    if (msg.type === "car-start") {
      if (
        !msg.transferId ||
        msg.totalBytes < 0 ||
        msg.totalBytes > MAX_RTC_CAR_BYTES ||
        msg.totalChunks < 1 ||
        msg.totalChunks > 1024
      ) {
        return null;
      }
      this.pending.set(msg.transferId, {
        headCid: msg.headCid,
        totalBytes: msg.totalBytes,
        totalChunks: msg.totalChunks,
        chunks: new Array<Uint8Array | null>(msg.totalChunks).fill(null),
        receivedChunks: 0,
        receivedBytes: 0,
      });
      return null;
    }

    if (msg.type === "car-chunk") {
      const st = this.pending.get(msg.transferId);
      if (!st) return null;
      if (msg.index < 0 || msg.index >= st.totalChunks) return null;
      if (st.chunks[msg.index] !== null) return null;
      const bytes = base64ToBytes(msg.dataB64);
      if (st.receivedBytes + bytes.length > MAX_RTC_CAR_BYTES) {
        this.pending.delete(msg.transferId);
        return null;
      }
      st.chunks[msg.index] = bytes;
      st.receivedChunks++;
      st.receivedBytes += bytes.length;
      return null;
    }

    if (msg.type === "car-end") {
      const st = this.pending.get(msg.transferId);
      this.pending.delete(msg.transferId);
      if (!st || st.receivedChunks !== st.totalChunks) return null;
      const out = new Uint8Array(st.receivedBytes);
      let off = 0;
      for (const ch of st.chunks) {
        if (!ch) return null;
        out.set(ch, off);
        off += ch.length;
      }
      if (out.length !== st.totalBytes) return null;
      return { transferId: msg.transferId, headCid: st.headCid, carBytes: out };
    }

    return null;
  }

  clear(): void {
    this.pending.clear();
  }
}

export function parseSwarmSignal(raw: string): SwarmSignalPayload | null {
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    if (!obj || typeof obj !== "object") return null;
    if (obj["type"] === "hello") {
      return {
        type: "hello",
        headCid: typeof obj["headCid"] === "string" ? obj["headCid"] : null,
        mintCount: typeof obj["mintCount"] === "number" ? obj["mintCount"] : 0,
        spectrum: (obj["spectrum"] as SpectralDigest | null) ?? null,
        ts: typeof obj["ts"] === "number" ? obj["ts"] : 0,
      };
    }
    if ((obj["type"] === "offer" || obj["type"] === "answer") && typeof obj["sdp"] === "string") {
      return {
        type: obj["type"],
        sdp: obj["sdp"],
        headCid: typeof obj["headCid"] === "string" ? obj["headCid"] : null,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function parseSwarmDeadDrop(raw: string): SwarmDeadDropPayload | null {
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    if (!obj || typeof obj !== "object") return null;
    if (obj["v"] !== 1 || obj["kind"] !== "aesa-wire-drop") return null;
    const room = normalizeSwarmRoom(typeof obj["room"] === "string" ? obj["room"] : "");
    const headCid = typeof obj["headCid"] === "string" ? obj["headCid"] : null;
    const mintCount = typeof obj["mintCount"] === "number" ? obj["mintCount"] : 0;
    const carB64 = typeof obj["carB64"] === "string" ? obj["carB64"] : undefined;
    const wiresHex = Array.isArray(obj["wiresHex"])
      ? obj["wiresHex"].filter((x): x is string => typeof x === "string" && /^[0-9a-fA-F]+$/.test(x))
      : undefined;
    if (!carB64 && (!wiresHex || wiresHex.length === 0)) return null;
    const rawLabels = obj["baseLabels"];
    let baseLabels: Record<string, string> | undefined;
    if (rawLabels && typeof rawLabels === "object" && !Array.isArray(rawLabels)) {
      const cleaned: Record<string, string> = {};
      let count = 0;
      for (const [k, v] of Object.entries(rawLabels as Record<string, unknown>)) {
        if (count >= 64) break;
        if (typeof v === "string" && k.length > 0 && k.length <= 256) {
          const t = v.trim().slice(0, 64);
          if (t) {
            cleaned[k] = t;
            count++;
          }
        }
      }
      if (count > 0) baseLabels = cleaned;
    }
    return {
      v: 1,
      kind: "aesa-wire-drop",
      room,
      headCid,
      mintCount,
      ...(carB64 !== undefined ? { carB64 } : {}),
      ...(wiresHex !== undefined ? { wiresHex } : {}),
      ...(baseLabels !== undefined ? { baseLabels } : {}),
      spectrum: (obj["spectrum"] as SpectralDigest | null) ?? null,
    };
  } catch {
    return null;
  }
}
