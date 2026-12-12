/**
 * Pure Pointer, Checksum & SHA256SUMS Manifest Helpers (`view/pointer-utils.js`).
 *
 * Strictly zero-dependency, browser-native ES module (no TypeScript syntax, zero node:* imports):
 *   - Extracts verifiable content pointers (`magnet:`, `ipfs://`, `ipns://`, `ar://`, `sha256:`,
 *     `blake3:`, CIDv0/CIDv1, `https://`) from any minted Layer-0 molecule label/payload.
 *   - Parses standard `SHA256SUMS` / `sha256sum` text manifests (`<64-hex>  <filename>`) into
 *     compact ~200-byte verifiable pointer records ready to mint into a named Mandelbrot base.
 *   - Computes local SHA-256 checksums via Web Crypto (`crypto.subtle`) with zero file uploads.
 *   - Parses `?room=<slug>` / `#room=<slug>` URL routing for zero-click swarm entry.
 */

const HEX64_RE = /\b([0-9a-fA-F]{64})\b/;
const SHA256_TAG_RE = /\bsha256[:=]([0-9a-fA-F]{64})\b/i;
const BLAKE3_TAG_RE = /\bblake3[:=]([0-9a-fA-F]{64})\b/i;
const MAGNET_RE = /(magnet:\?[^\s"'<>]+)/i;
const IPFS_URI_RE = /((?:ipfs|ipns):\/\/[a-zA-Z0-9._~:/?#[\]@!$&'()*+,;=-]+)/i;
const AR_URI_RE = /(ar:\/\/[a-zA-Z0-9_-]{32,})/i;
const CIDV1_RE = /\b(baf[a-z2-7]{50,})\b/;
const CIDV0_RE = /\b(Qm[1-9A-HJ-NP-Za-km-z]{44})\b/;
const HTTP_URL_RE = /(https?:\/\/[^\s"'<>]+)/i;

/** Sanitize a URL so only safe, non-script protocols can ever be attached to an anchor href. */
export function sanitizeOpenHref(raw) {
  const s = String(raw || "").trim();
  if (/^magnet:\?/i.test(s)) return s;
  if (/^https?:\/\//i.test(s)) return s;
  if (/^ipfs:\/\/([a-zA-Z0-9._~:/?#[\]@!$&'()*+,;=-]+)$/i.test(s)) {
    return `https://ipfs.io/ipfs/${s.slice("ipfs://".length)}`;
  }
  if (/^ipns:\/\/([a-zA-Z0-9._~:/?#[\]@!$&'()*+,;=-]+)$/i.test(s)) {
    return `https://ipfs.io/ipns/${s.slice("ipns://".length)}`;
  }
  if (/^ar:\/\/([a-zA-Z0-9_-]{32,})$/i.test(s)) {
    return `https://arweave.net/${s.slice("ar://".length)}`;
  }
  return undefined;
}

/**
 * Extract all recognized content pointers & checksums from a molecule's label or UTF-8 leaf text.
 * Strips surrounding ASCII quotes that the viewer adds around leaf labels (`"..."`).
 */
export function detectPointersInText(rawText) {
  let text = String(rawText || "").trim();
  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) {
    text = text.slice(1, -1).trim();
  }
  if (!text) return [];

  const results = [];
  const seen = new Set();
  const add = (p) => {
    const k = `${p.kind}:${p.value.toLowerCase()}`;
    if (seen.has(k)) return;
    seen.add(k);
    results.push(p);
  };

  // 1. Magnet URI
  const mag = text.match(MAGNET_RE);
  if (mag && mag[1]) {
    const value = mag[1];
    add({
      kind: "magnet",
      value,
      displayLabel: value.length > 56 ? `${value.slice(0, 44)}…${value.slice(-10)}` : value,
      openHref: sanitizeOpenHref(value),
      badge: "MAGNET",
    });
  }

  // 2. Explicit sha256:<hex>, blake3:<hex>, or standalone 64-char hex checksum
  const shaTag = text.match(SHA256_TAG_RE);
  if (shaTag && shaTag[1]) {
    const hex = shaTag[1].toLowerCase();
    add({
      kind: "sha256",
      value: `sha256:${hex}`,
      displayLabel: `sha256:${hex.slice(0, 16)}…${hex.slice(-8)}`,
      sha256Hex: hex,
      badge: "SHA-256",
    });
  } else {
    const b3Tag = text.match(BLAKE3_TAG_RE);
    if (b3Tag && b3Tag[1]) {
      const hex = b3Tag[1].toLowerCase();
      add({
        kind: "blake3",
        value: `blake3:${hex}`,
        displayLabel: `blake3:${hex.slice(0, 16)}…${hex.slice(-8)}`,
        badge: "BLAKE3",
      });
    } else {
      const stripped = text.replace(MAGNET_RE, " ");
      const hex64 = stripped.match(HEX64_RE);
      if (hex64 && hex64[1]) {
        const hex = hex64[1].toLowerCase();
        add({
          kind: "sha256",
          value: `sha256:${hex}`,
          displayLabel: `sha256:${hex.slice(0, 16)}…${hex.slice(-8)}`,
          sha256Hex: hex,
          badge: "SHA-256",
        });
      }
    }
  }

  // 3. IPFS / IPNS / Arweave URI
  const ipfs = text.match(IPFS_URI_RE);
  if (ipfs && ipfs[1]) {
    const value = ipfs[1];
    add({
      kind: "ipfs",
      value,
      displayLabel: value.length > 52 ? `${value.slice(0, 40)}…${value.slice(-8)}` : value,
      openHref: sanitizeOpenHref(value),
      badge: value.toLowerCase().startsWith("ipns://") ? "IPNS" : "IPFS",
    });
  }
  const ar = text.match(AR_URI_RE);
  if (ar && ar[1]) {
    const value = ar[1];
    add({
      kind: "ipfs",
      value,
      displayLabel: value.length > 52 ? `${value.slice(0, 40)}…${value.slice(-8)}` : value,
      openHref: sanitizeOpenHref(value),
      badge: "ARWEAVE",
    });
  }

  // 4. Bare CIDv1 (bafy.../bafk...) or CIDv0 (Qm...)
  if (!ipfs) {
    const cid1 = text.match(CIDV1_RE);
    if (cid1 && cid1[1]) {
      const cid = cid1[1];
      add({
        kind: "cid",
        value: cid,
        displayLabel: `${cid.slice(0, 18)}…${cid.slice(-8)}`,
        openHref: `https://ipfs.io/ipfs/${cid}`,
        badge: "IPFS CID",
      });
    } else {
      const cid0 = text.match(CIDV0_RE);
      if (cid0 && cid0[1]) {
        const cid = cid0[1];
        add({
          kind: "cid",
          value: cid,
          displayLabel: `${cid.slice(0, 16)}…${cid.slice(-6)}`,
          openHref: `https://ipfs.io/ipfs/${cid}`,
          badge: "IPFS CID",
        });
      }
    }
  }

  // 5. Standard HTTPS / HTTP URL
  const url = text.match(HTTP_URL_RE);
  if (url && url[1]) {
    const value = url[1].replace(/[),.;]+$/, "");
    add({
      kind: "url",
      value,
      displayLabel: value.length > 54 ? `${value.slice(0, 42)}…${value.slice(-8)}` : value,
      openHref: sanitizeOpenHref(value),
      badge: "URL",
    });
  }

  return results;
}

/**
 * Parse a standard `SHA256SUMS` / `sha256sum` manifest text into verifiable pointer entries.
 * Supports GNU (`<hex>  <file>` / `<hex> *<file>`), BSD (`SHA256 (<file>) = <hex>`),
 * and tagged (`sha256:<hex> <file>`) formats.
 */
export function parseSha256SumsManifest(rawText, maxEntries = 256) {
  const lines = String(rawText || "").split(/\r?\n/);
  const out = [];
  const seen = new Set();

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;

    let hex = null;
    let filename = null;

    const gnu = line.match(/^([0-9a-fA-F]{64})\s+\*?(.+)$/);
    if (gnu) {
      hex = gnu[1].toLowerCase();
      filename = gnu[2].trim();
    } else {
      const bsd = line.match(/^SHA256\s*\((.+)\)\s*=\s*([0-9a-fA-F]{64})$/i);
      if (bsd) {
        filename = bsd[1].trim();
        hex = bsd[2].toLowerCase();
      } else {
        const tagged = line.match(/^sha256:([0-9a-fA-F]{64})(?:\s+(.+))?$/i);
        if (tagged) {
          hex = tagged[1].toLowerCase();
          filename = (tagged[2] || "").trim() || `artifact-${hex.slice(0, 8)}`;
        }
      }
    }

    if (!hex || !filename) continue;
    const key = `${hex}:${filename}`;
    if (seen.has(key)) continue;
    seen.add(key);

    out.push({
      sha256Hex: hex,
      filename,
      pointerText: `sha256:${hex} ${filename}`,
    });
    if (out.length >= maxEntries) break;
  }

  return out;
}

/** Detect whether a dropped filename looks like a checksum manifest (`SHA256SUMS`, `*.sha256`, etc.). */
export function isChecksumManifestFilename(filename) {
  const lower = String(filename || "").trim().toLowerCase();
  return (
    lower === "sha256sums" ||
    lower === "sha256sums.txt" ||
    lower === "checksums.txt" ||
    lower.endsWith(".sha256") ||
    lower.endsWith(".sha256sum") ||
    lower.endsWith(".sha256sums")
  );
}

/** Format a compact zero-upload checksum pointer string for a local file. */
export function formatLocalFilePointer(filename, sha256Hex, byteLength) {
  const cleanName = String(filename || "file").replace(/[\r\n]+/g, " ").trim();
  const hex = String(sha256Hex || "").toLowerCase();
  if (typeof byteLength === "number" && Number.isFinite(byteLength) && byteLength >= 0) {
    return `sha256:${hex} ${cleanName} (${byteLength}B)`;
  }
  return `sha256:${hex} ${cleanName}`;
}

/** Extract `?room=<slug>` (or `#room=<slug>`) from a URL search/hash string, sanitized to safe room chars. */
export function parseRoomSlugFromLocation(search, hash = "") {
  try {
    const sp = new URLSearchParams(search || "");
    const qRoom = sp.get("room");
    if (qRoom && qRoom.trim()) {
      const cleaned = qRoom.trim().slice(0, 64).replace(/[^a-zA-Z0-9._:/-]/g, "");
      if (cleaned) return cleaned;
    }
  } catch {
    // ignore malformed query
  }
  const hMatch = String(hash || "").match(/(?:^|[#&])room=([a-zA-Z0-9._:/-]{1,64})/);
  if (hMatch && hMatch[1]) return hMatch[1];
  return null;
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** Pure-JS FIPS 180-4 SHA-256 hex digest (works on HTTP / LAN / .onion / file:// without crypto.subtle). */
export function sha256HexPure(bytesOrBuffer) {
  const bytes = bytesOrBuffer instanceof Uint8Array
    ? bytesOrBuffer
    : new Uint8Array(bytesOrBuffer);
  const len = bytes.length;
  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);

  const compressBlock = (block, off) => {
    for (let i = 0; i < 16; i++) {
      const p = off + i * 4;
      w[i] = ((block[p] << 24) | (block[p + 1] << 16) | (block[p + 2] << 8) | block[p + 3]) >>> 0;
    }
    for (let i = 16; i < 64; i++) {
      const w15 = w[i - 15];
      const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
      const w2 = w[i - 2];
      const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  };

  // Compress all full 64-byte blocks in place (zero extra full-file copy!)
  const fullEnd = len & ~63;
  for (let off = 0; off < fullEnd; off += 64) {
    compressBlock(bytes, off);
  }

  // Final 1 or 2 padded blocks
  const rem = len - fullEnd;
  const padBlocks = rem >= 56 ? 2 : 1;
  const tail = new Uint8Array(padBlocks * 64);
  if (rem > 0) tail.set(bytes.subarray(fullEnd, len), 0);
  tail[rem] = 0x80;
  const bitLenHi = Math.floor(len / 0x20000000);
  const bitLenLo = (len << 3) >>> 0;
  const dv = new DataView(tail.buffer);
  dv.setUint32(tail.length - 8, bitLenHi, false);
  dv.setUint32(tail.length - 4, bitLenLo, false);
  for (let off = 0; off < tail.length; off += 64) {
    compressBlock(tail, off);
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((x) => x.toString(16).padStart(8, "0"))
    .join("");
}

/** Pure client-side SHA-256 hex digest (Web Crypto when available, pure-JS FIPS 180-4 fallback otherwise). */
export async function sha256HexClient(bytesOrBuffer) {
  const buf = bytesOrBuffer instanceof Uint8Array
    ? bytesOrBuffer
    : new Uint8Array(bytesOrBuffer);
  if (typeof globalThis.crypto?.subtle?.digest === "function") {
    try {
      const hashBuf = await globalThis.crypto.subtle.digest("SHA-256", buf);
      const out = new Uint8Array(hashBuf);
      let hex = "";
      for (let i = 0; i < out.length; i++) hex += out[i].toString(16).padStart(2, "0");
      return hex;
    } catch {
      // Fall back to pure-JS FIPS 180-4 below
    }
  }
  return sha256HexPure(buf);
}
