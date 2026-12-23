/**
 * Browser-safe media pointer decoder & types (`storage/media-pointer.ts`).
 *
 * Pure TypeScript, zero `node:*` imports — safe to import from browser Web Workers
 * as well as Node.js (`storage/media.ts`, `view/scene.ts`).
 */

/** 4-byte magic prefix for content-addressed Layer-1 media pointer leaves (`"AESA"`). */
export const MEDIA_LEAF_MAGIC = Uint8Array.of(0x41, 0x45, 0x53, 0x41);
export const MEDIA_LEAF_BYTE_LENGTH = 36 as const;
export const DEFAULT_CHUNK_SIZE = 256 * 1024; // 256 KiB
export const MAX_MEDIA_BYTES = 16 * 1024 * 1024; // 16 MiB safety cap for interactive UI

export type MediaKind = "image" | "audio" | "video" | "url" | "text" | "binary";

export type MediaUrlSnapshotMeta = {
  readonly url: string;
  readonly finalUrl: string;
  readonly title: string;
  readonly description?: string;
  readonly excerpt: string;
  readonly fetchedAt: string;
  readonly httpStatus: number;
};

/** Immutable canonical `dag-json` manifest stored as a Layer-1 IPLD block (`CODEC_DAG_JSON`). */
export type MediaManifest = {
  readonly version: 1;
  readonly type: "aesa-media-manifest";
  readonly kind: MediaKind;
  readonly mimeType: string;
  readonly filename: string;
  readonly byteLength: number;
  readonly sha256Hex: string;
  readonly chunkSize: number;
  /** Ordered CIDv1 (`CODEC_RAW`) list of immutable payload chunks. */
  readonly chunks: readonly string[];
  /** Present when ingested via URL snapshot flow. */
  readonly urlMeta?: MediaUrlSnapshotMeta;
};

const BASE32_ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";

function base32Encode(bytes: Uint8Array): string {
  let out = "";
  let bits = 0;
  let value = 0;
  for (let i = 0; i < bytes.length; i++) {
    value = (value << 8) | bytes[i]!;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31]!;
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(value << (5 - bits)) & 31]!;
  }
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, "0");
  }
  return out;
}

/** Reconstruct the exact `dag-json` CIDv1 from a raw 32-byte SHA-256 digest of a manifest block. */
export function dagJsonCidFromSha256(digest32: Uint8Array): string {
  if (digest32.length !== 32) {
    throw new Error(`Expected 32-byte sha256 digest, got ${digest32.length}`);
  }
  // CIDv1 (0x01) + dag-json uvarint (0xa9 0x02) + sha2-256 (0x12) + len (0x20)
  const full = new Uint8Array(5 + 32);
  full[0] = 0x01;
  full[1] = 0xa9;
  full[2] = 0x02;
  full[3] = 0x12;
  full[4] = 0x20;
  full.set(digest32, 5);
  return "b" + base32Encode(full);
}

/**
 * Inspect raw bytes decoded from a `core/` `.w1` leaf (`bytesFromWord(place.modelWord)`).
 * If it is an `AESA` 36-byte media pointer, returns the exact `manifestCid` (`dag-json` CIDv1);
 * otherwise returns `null` (normal direct UTF-8 leaf).
 */
export function decodeMediaLeafPointer(leafBytes: Uint8Array): {
  readonly manifestCid: string;
  readonly manifestSha256Hex: string;
} | null {
  if (leafBytes.length !== MEDIA_LEAF_BYTE_LENGTH) return null;
  for (let i = 0; i < MEDIA_LEAF_MAGIC.length; i++) {
    if (leafBytes[i] !== MEDIA_LEAF_MAGIC[i]) return null;
  }
  const digest = leafBytes.subarray(4, 36);
  return {
    manifestCid: dagJsonCidFromSha256(digest),
    manifestSha256Hex: bytesToHex(digest),
  };
}

/** Classify a MIME type into a high-level `MediaKind` for Inspector rendering. */
export function classifyMediaKind(mimeType: string, isUrl = false): MediaKind {
  if (isUrl) return "url";
  const m = mimeType.toLowerCase().split(";")[0]!.trim();
  if (m.startsWith("image/")) return "image";
  if (m.startsWith("audio/")) return "audio";
  if (m.startsWith("video/")) return "video";
  if (m.startsWith("text/") || m === "application/json" || m === "application/xml") return "text";
  return "binary";
}

export class UrlCredentialsError extends Error {
  constructor() { super("URL credentials are not supported"); }
}

export function snapshotUrl(input: string): URL {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw new Error("Invalid URL");
  }
  if (url.username || url.password) throw new UrlCredentialsError();
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error(`Only http:// and https:// URLs are supported (got ${url.protocol})`);
  }
  if (url.href.length > 4096) throw new Error("URL exceeds 4096 characters");
  return url;
}

function decodeEntities(text: string) {
  const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
  return text.replace(/&(amp|lt|gt|quot|apos|nbsp|#\d{1,7}|#x[\da-f]{1,6});/gi, (raw, key: string) => {
    if (key[0] !== "#") return named[key.toLowerCase()]!;
    const n = key[1]?.toLowerCase() === "x" ? parseInt(key.slice(2), 16) : Number(key.slice(1));
    return n <= 0x10ffff ? String.fromCodePoint(n) : raw;
  });
}

/** Lightweight worker-safe tokenizer. Never execute or render the supplied markup. */
export function inspectSkyHtml(html: string, fallbackUrl: string, onLink?: (href: string) => void,
  onText?: (text: string) => void) {
  const headings: string[] = [];
  let title = "", description = "", excerpt = "", canonicalUrl = "";
  let hidden = "", capture = "", captured = "";
  const clean = (text: string) => text.replace(/\s+/g, " ").trim();
  for (const [token] of html.matchAll(/<!--[\s\S]*?(?:-->|$)|<[^<>]{0,8192}>|[^<]+|</g)) {
    if (token.startsWith("<!--")) continue;
    const tag = /^<(\/?)([a-z][\w:-]*)\b/i.exec(token);
    if (!tag) {
      if (hidden || token.startsWith("<!")) continue;
      const text = decodeEntities(token);
      onText?.(text);
      if (capture && captured.length < 512) captured += text.slice(0, 512);
      if (excerpt.length < 960) excerpt += " " + clean(text).slice(0, 480);
      continue;
    }
    const name = tag[2]!.toLowerCase();
    if (hidden) {
      if (tag[1] && hidden === name) hidden = "";
      continue;
    }
    if (tag[1]) {
      if (name === capture) {
        const text = clean(captured).slice(0, 140);
        if (name === "title") title ||= text;
        else if (text && headings.length < 24) headings.push(text);
        capture = "";
      }
      continue;
    }
    if (["script", "style", "noscript", "template"].includes(name)) hidden = name;
    if (/^(title|h[1-6])$/.test(name)) { capture = name; captured = ""; }
    if (name !== "a" && name !== "link" && name !== "meta") continue;
    const attrs = new Map<string, string>();
    for (const m of token.matchAll(/\s([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
      attrs.set(m[1]!.toLowerCase(), decodeEntities(m[2] ?? m[3] ?? m[4]!));
    }
    const href = attrs.get("href");
    if (name === "a" && href) onLink?.(href);
    if (name === "link" && href && attrs.get("rel")?.toLowerCase().split(/\s+/).includes("canonical")) {
      canonicalUrl ||= href;
    }
    if (name === "meta" && /^(og:)?description$/i.test(attrs.get("name") ?? attrs.get("property") ?? "")) {
      description ||= clean(attrs.get("content") ?? "").slice(0, 260);
    }
  }
  return { title: title || fallbackUrl, ...(description ? { description } : {}), excerpt: clean(excerpt).slice(0, 480),
    headings, canonicalUrl };
}

export function extractHtmlSummary(html: string, fallbackUrl: string) {
  const { title, description, excerpt } = inspectSkyHtml(html, fallbackUrl);
  return { title, ...(description ? { description } : {}), excerpt };
}

/** One bounded, credential-free fetch path for the Node store and static worker. */
export async function fetchSkyDocument(rawUrl: string,
  opts: { readonly timeoutMs?: number; readonly maxBytes?: number; readonly fetchFn?: typeof fetch } = {}) {
  const parsed = snapshotUrl(rawUrl);
  const maxBytes = Math.min(MAX_MEDIA_BYTES, opts.maxBytes ?? 4 * 1024 * 1024);
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new Error("Invalid URL byte cap");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 12_000);
  try {
    const resp = await (opts.fetchFn ?? fetch)(parsed.href, {
      redirect: "follow", credentials: "omit", referrerPolicy: "no-referrer", signal: controller.signal,
      headers: { accept: "text/html,application/xhtml+xml,text/plain,image/*,audio/*,application/json;q=0.9,*/*;q=0.5" },
    });
    if (!resp.ok) throw new Error(`URL fetch failed with HTTP ${resp.status} ${resp.statusText}`);
    const finalUrl = snapshotUrl(resp.url || parsed.href).href;
    const mimeType = resp.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() || "application/octet-stream";
    const tooLarge = new Error(`Fetched URL body exceeds ${maxBytes} byte cap`);
    if (Number(resp.headers.get("content-length")) > maxBytes) throw tooLarge;
    const reader = resp.body?.getReader();
    let buffer = new Uint8Array(Math.min(maxBytes, 64 * 1024));
    let size = 0;
    while (reader) {
      const { value, done } = await reader.read();
      if (done) break;
      const nextSize = size + value.length;
      if (nextSize > maxBytes) {
        void reader.cancel().catch(() => {});
        throw tooLarge;
      }
      if (nextSize > buffer.length) {
        const grown = new Uint8Array(Math.min(maxBytes, Math.max(nextSize, buffer.length * 2)));
        grown.set(buffer);
        buffer = grown;
      }
      buffer.set(value, size);
      size = nextSize;
    }
    const bytes = buffer.length === size ? buffer : buffer.slice(0, size);
    const isHtml = mimeType === "text/html" || mimeType === "application/xhtml+xml";
    const isText = mimeType.startsWith("text/") || /[+/]json$/.test(mimeType);
    const name = parsed.pathname.split("/").filter(Boolean).pop();
    const filename = name || `${parsed.hostname.replace(/[^a-zA-Z0-9.-]/g, "_")}${isHtml ? ".html" : ""}`;
    const summary = isHtml ? extractHtmlSummary(new TextDecoder().decode(bytes), finalUrl) : {
      title: name || parsed.hostname,
      excerpt: isText ? new TextDecoder().decode(bytes.subarray(0, 4096)).trim().slice(0, 480) : `${mimeType} (${size} bytes)`,
    };
    const urlMeta: MediaUrlSnapshotMeta = { url: parsed.href, finalUrl, ...summary,
      fetchedAt: new Date().toISOString(), httpStatus: resp.status };
    return { bytes, mimeType, filename, urlMeta };
  } catch (error) {
    if (controller.signal.aborted) throw new Error("URL fetch timed out");
    controller.abort();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
