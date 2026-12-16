/**
 * UK Legislation (`legislation.gov.uk`) Resumable, Polite Corpus Fetcher
 * (`civic/uk-fetcher.ts`).
 *
 * Pure zero-dependency TypeScript (Node >= 24 native fetch + crypto + fs + zlib).
 *
 * Design principles:
 *   1. Strictly obeys legislation.gov.uk Fair Use Policy:
 *        - Explicit User-Agent header.
 *        - Token-bucket rate limiter well under 3,000 req / 5 min (default: 4 req/s = 1,200 / 5 min,
 *          adaptive backoff on HTTP 429 / 503 with Retry-After respect).
 *   2. 100% Resumable & Idempotent:
 *        - Discovers year facets & paginated Atom feeds per legislation type.
 *        - Persists `catalog.jsonl` + `state.json` + atomic temp-rename writes (`*.tmp` → final).
 *        - Skips already-fetched documents whose `updated` timestamp has not changed, UNLESS
 *          `--force` is passed.
 *        - If a document's `updated` timestamp DID change (or its SHA-256 differs from previous),
 *          archives the prior revision under `history/` and logs a `version-change` event!
 *   3. Verbatim Provenance:
 *        - Stores raw CLML XML compressed as `.xml.gz` (optional `--uncompressed` for raw `.xml`),
 *          preserving the exact uncompressed `rawXmlSha256`, `rawXmlBytes`, HTTP `Last-Modified`,
 *          `ETag`, source URL, and `fetchedAt` ISO timestamp in `provenance.jsonl`.
 *        - Handles PDF-only historical items cleanly (records `availability: "pdf-only"` + PDF URL
 *          instead of failing; optional `--download-pdfs` if the user wants scanned PDFs too).
 *        - Optionally fetches `/enacted/data.xml` alongside revised `/data.xml` (`--with-enacted`).
 */

import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";

export const DEFAULT_USER_AGENT =
  "AesahaettrCivicArchive/0.1 (+https://aesahaettr.com; OpenGovernmentLicence-v3.0)";

export const LEGISLATION_BASE_URL = "https://www.legislation.gov.uk";

/** Standard UK legislation type codes on legislation.gov.uk. */
export const UK_PRIMARY_TYPES = [
  "ukpga", // UK Public General Acts (1801-)
  "asp",   // Acts of the Scottish Parliament (1999-)
  "asc",   // Acts of Senedd Cymru (2020-)
  "anaw",  // Acts of the National Assembly for Wales (2012-2020)
  "nia",   // Acts of the Northern Ireland Assembly (2000-)
  "apgb",  // Acts of the Parliament of Great Britain (1707-1800)
  "aep",   // Acts of the English Parliament (1267-1706)
  "aosp",  // Acts of the Old Scottish Parliament (1424-1707)
  "apni",  // Acts of the Parliament of Northern Ireland (1921-1972)
  "aip",   // Acts of the Old Irish Parliament (1495-1800)
  "mwa",   // Measures of the National Assembly for Wales (2008-2011)
  "mnia",  // Measures of the Northern Ireland Assembly (1974)
  "ukcm",  // Church of England Measures (1920-)
] as const;

export const UK_SECONDARY_TYPES = [
  "uksi",  // UK Statutory Instruments (1948-)
  "ssi",   // Scottish Statutory Instruments (1999-)
  "wsi",   // Welsh Statutory Instruments (1999-)
  "nisr",  // Northern Ireland Statutory Rules (1996-)
  "nisi",  // Northern Ireland Orders in Council (1972-)
  "nisro", // Northern Ireland Statutory Rules & Orders (1922-1995)
  "uksro", // UK Statutory Rules & Orders (1900-1947)
  "ukci",  // Church Instruments
  "ukmo",  // Ministerial Orders
  "ukmd",  // Ministerial Directions
] as const;

export const UK_LOCAL_PRIVATE_TYPES = [
  "ukla",  // UK Local Acts
  "ukppa", // UK Private and Personal Acts
  "gbla",  // Great Britain Local Acts
] as const;

export const UK_RETAINED_EU_TYPES = [
  "eur",   // Retained EU Regulations
  "eudn",  // Retained EU Decisions
  "eudr",  // Retained EU Directives
  "eut",   // EU Treaties
] as const;

export const TYPE_PRESETS: Readonly<Record<string, readonly string[]>> = {
  ukpga: ["ukpga"],
  primary: [...UK_PRIMARY_TYPES],
  "primary+si": ["ukpga", "asp", "asc", "anaw", "nia", "uksi", "ssi", "wsi", "nisr", "nisi"],
  secondary: [...UK_SECONDARY_TYPES],
  "all-uk": [...UK_PRIMARY_TYPES, ...UK_SECONDARY_TYPES, ...UK_LOCAL_PRIVATE_TYPES],
  "all-with-eu": [
    ...UK_PRIMARY_TYPES,
    ...UK_SECONDARY_TYPES,
    ...UK_LOCAL_PRIVATE_TYPES,
    ...UK_RETAINED_EU_TYPES,
  ],
};

export interface AtomYearFacet {
  readonly year: number;
  readonly total: number;
  readonly href: string;
}

export interface AtomFeedEntry {
  /** Canonical ID path, e.g. `ukpga/2024/24` or `ukpga/Vict/13-14/116`. */
  readonly idPath: string;
  /** Safe filesystem slug, e.g. `ukpga_2024_24` or `ukpga_Vict_13-14_116`. */
  readonly slug: string;
  readonly type: string;
  readonly year: number;
  readonly number: string;
  readonly regnal: string | null;
  readonly title: string;
  readonly summary: string;
  readonly updated: string;
  readonly published: string;
  readonly creationDate: string | null;
  readonly isbn: string | null;
  /** Exact CLML XML URL advertised by the feed, or null if PDF-only / un-digitized. */
  readonly xmlUrl: string | null;
  /** Canonical latest `/data.xml` URL derived from `idPath`. */
  readonly canonicalXmlUrl: string;
  /** Optional `/enacted/data.xml` URL derived from `idPath`. */
  readonly enactedXmlUrl: string;
  readonly pdfUrl: string | null;
  readonly htmlUrl: string | null;
  readonly hasXmlAdvertised: boolean;
}

export interface ProvenanceRecord {
  readonly idPath: string;
  readonly slug: string;
  readonly type: string;
  readonly year: number;
  readonly number: string;
  readonly title: string;
  readonly variant: "revised" | "enacted";
  readonly status: "ok" | "pdf-only" | "not-found" | "error";
  readonly sourceUrl: string;
  readonly localRelPath: string | null;
  readonly rawXmlSha256: string | null;
  readonly rawXmlBytes: number;
  readonly storedBytes: number;
  readonly httpStatus: number;
  readonly lastModified: string | null;
  readonly etag: string | null;
  readonly feedUpdated: string;
  readonly fetchedAt: string;
  readonly error?: string;
}

export interface FetchOptions {
  /** Output root directory (default: `<repoRoot>/data/uk`). */
  readonly outDir: string;
  /** Legislation type codes to crawl, e.g. `["ukpga"]`. */
  readonly types: readonly string[];
  /** Inclusive minimum year filter (optional). */
  readonly minYear?: number;
  /** Inclusive maximum year filter (optional). */
  readonly maxYear?: number;
  /** Explicit list of years to crawl (overrides minYear/maxYear when non-empty). */
  readonly years?: readonly number[];
  /** Max documents to download across the entire run (0 = unlimited). */
  readonly limit?: number;
  /** Concurrent HTTP workers (default: 3). */
  readonly concurrency?: number;
  /** Sustained max requests per second (default: 4.0 → 1,200 req/5min, < 40% of 3,000 limit). */
  readonly rps?: number;
  /** Also fetch `/enacted/data.xml` alongside latest revised `/data.xml` (default: false). */
  readonly withEnacted?: boolean;
  /** Store gzipped `.xml.gz` (default: true — saves ~80% disk space while keeping exact SHA-256). */
  readonly gzip?: boolean;
  /** Re-fetch even if already downloaded and `feedUpdated` matches (default: false). */
  readonly force?: boolean;
  /** Only discover and write catalog feeds; do not download XML documents yet (default: false). */
  readonly catalogOnly?: boolean;
  /** Custom User-Agent header. */
  readonly userAgent?: string;
  /** Optional progress callback. */
  readonly onProgress?: (msg: string) => void;
}

export interface FetchSummary {
  readonly types: readonly string[];
  readonly catalogEntries: number;
  readonly downloadedOk: number;
  readonly skippedCached: number;
  readonly pdfOnly: number;
  readonly notFound: number;
  readonly errors: number;
  readonly versionChanges: number;
  readonly rawXmlBytesTotal: number;
  readonly storedBytesTotal: number;
  readonly elapsedMs: number;
}

// ---------------------------------------------------------------------------
// XML helpers (zero external deps, strict entity decoding)
// ---------------------------------------------------------------------------

export function decodeXmlEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#([0-9]+);/g, (_, dec: string) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function getTagText(xml: string, tag: string): string {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, "i");
  const m = re.exec(xml);
  if (!m || m[1] === undefined) return "";
  return decodeXmlEntities(m[1].replace(/<[^>]+>/g, "").trim());
}

function getTagAttr(xml: string, tag: string, attr: string): string | null {
  const re = new RegExp(`<${tag}\\s[^>]*\\b${attr}="([^"]*)"`, "i");
  const m = re.exec(xml);
  return m && m[1] !== undefined ? decodeXmlEntities(m[1]) : null;
}

function normalizeHttps(url: string): string {
  return url.replace(/^http:\/\//i, "https://");
}

/**
 * Parse year facets (`<leg:facetYear year="2024" total="25" .../>`) from any type's Atom feed.
 */
export function parseYearFacets(feedXml: string): AtomYearFacet[] {
  const facets: AtomYearFacet[] = [];
  const re = /<leg:facetYear\s+([^>]+?)\/>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(feedXml)) !== null) {
    const attrs = m[1] ?? "";
    const yearM = /\byear="(\d+)"/.exec(attrs);
    const totalM = /\btotal="(\d+)"/.exec(attrs);
    const hrefM = /\bhref="([^"]+)"/.exec(attrs);
    if (!yearM?.[1] || !totalM?.[1]) continue;
    const year = parseInt(yearM[1], 10);
    const total = parseInt(totalM[1], 10);
    const href = hrefM?.[1] ? normalizeHttps(decodeXmlEntities(hrefM[1])) : "";
    facets.push({ year, total, href });
  }
  return facets.sort((a, b) => b.year - a.year);
}

/**
 * Parse pagination `rel="next"` link from an Atom feed.
 */
export function parseNextFeedUrl(feedXml: string): string | null {
  const linkRe = /<link\s+([^>]+?)\/>/g;
  let m: RegExpExecArray | null;
  while ((m = linkRe.exec(feedXml)) !== null) {
    const attrs = m[1] ?? "";
    if (/\brel="next"/.test(attrs)) {
      const hrefM = /\bhref="([^"]+)"/.exec(attrs);
      if (hrefM?.[1]) return normalizeHttps(decodeXmlEntities(hrefM[1]));
    }
  }
  return null;
}

/**
 * Parse `<entry>` items from a legislation.gov.uk Atom feed.
 */
export function parseAtomFeedEntries(feedXml: string, fallbackType: string): AtomFeedEntry[] {
  const entries: AtomFeedEntry[] = [];
  const entryRe = /<entry>([\s\S]*?)<\/entry>/g;
  let m: RegExpExecArray | null;

  while ((m = entryRe.exec(feedXml)) !== null) {
    const body = m[1] ?? "";
    const rawId = getTagText(body, "id");
    if (!rawId) continue;

    // Extract canonical path after `/id/` (e.g. `http://www.legislation.gov.uk/id/ukpga/2024/24`)
    const idPathMatch = /\/id\/(.+)$/.exec(rawId);
    const idPath = (idPathMatch?.[1] ?? rawId.replace(/^https?:\/\/[^/]+\//, "")).replace(/^\/+|\/+$/g, "");
    const parts = idPath.split("/");
    const type = parts[0] || fallbackType;

    const yearAttr = getTagAttr(body, "ukm:Year", "Value");
    const numAttr = getTagAttr(body, "ukm:Number", "Value");
    const regnal = getTagAttr(body, "ukm:AlternativeNumber", "Value");
    const isbn = getTagAttr(body, "ukm:ISBN", "Value");
    const creationDate = getTagAttr(body, "ukm:CreationDate", "Date");

    // Fallback year/number extraction from idPath if metadata tag is absent
    const yearFromPath = parts.find((p) => /^\d{4}$/.test(p));
    const year = yearAttr ? parseInt(yearAttr, 10) : yearFromPath ? parseInt(yearFromPath, 10) : 0;
    const number = numAttr ?? parts[parts.length - 1] ?? "0";

    const title = getTagText(body, "title");
    const summary = getTagText(body, "summary");
    const updated = getTagText(body, "updated");
    const published = getTagText(body, "published");

    let xmlUrl: string | null = null;
    let pdfUrl: string | null = null;
    let htmlUrl: string | null = null;

    const linkRe = /<link\s+([^>]+?)\/>/g;
    let lm: RegExpExecArray | null;
    while ((lm = linkRe.exec(body)) !== null) {
      const attrs = lm[1] ?? "";
      const rel = /\brel="([^"]+)"/.exec(attrs)?.[1] ?? "";
      const ltype = /\btype="([^"]+)"/.exec(attrs)?.[1] ?? "";
      const hrefRaw = /\bhref="([^"]+)"/.exec(attrs)?.[1];
      if (!hrefRaw) continue;
      const href = normalizeHttps(decodeXmlEntities(hrefRaw));

      if (rel === "alternate" && ltype === "application/xml" && href.endsWith("/data.xml")) {
        xmlUrl = href;
      } else if (rel === "alternate" && ltype === "application/pdf") {
        pdfUrl = href;
      } else if (rel === "alternate" && ltype === "text/html") {
        htmlUrl = href;
      }
    }

    const slug = idPath.replace(/[^a-zA-Z0-9_-]+/g, "_");
    const canonicalXmlUrl = `${LEGISLATION_BASE_URL}/${idPath}/data.xml`;
    const enactedXmlUrl = `${LEGISLATION_BASE_URL}/${idPath}/enacted/data.xml`;

    entries.push({
      idPath,
      slug,
      type,
      year,
      number,
      regnal,
      title,
      summary,
      updated,
      published,
      creationDate,
      isbn,
      xmlUrl,
      canonicalXmlUrl,
      enactedXmlUrl,
      pdfUrl,
      htmlUrl,
      hasXmlAdvertised: xmlUrl !== null,
    });
  }

  return entries;
}

// ---------------------------------------------------------------------------
// Polite Token-Bucket Rate Limiter + Exponential Backoff Fetch
// ---------------------------------------------------------------------------

class RateLimiter {
  private nextSlotMs = 0;
  private readonly intervalMs: number;
  private penaltyUntilMs = 0;

  constructor(rps: number) {
    this.intervalMs = Math.max(50, Math.ceil(1000 / Math.max(0.2, rps)));
  }

  /** Push back all queued requests when the server asks us to slow down (429 / 503). */
  penalize(waitMs: number): void {
    const until = Date.now() + Math.max(1000, waitMs);
    if (until > this.penaltyUntilMs) this.penaltyUntilMs = until;
  }

  async acquire(): Promise<void> {
    const now = Date.now();
    const earliest = Math.max(now, this.nextSlotMs, this.penaltyUntilMs);
    this.nextSlotMs = earliest + this.intervalMs;
    const delay = earliest - now;
    if (delay > 0) {
      await new Promise((r) => setTimeout(r, delay));
    }
  }
}

interface HttpResult {
  readonly status: number;
  readonly ok: boolean;
  readonly body: Uint8Array;
  readonly contentType: string;
  readonly lastModified: string | null;
  readonly etag: string | null;
}

async function politeFetch(
  url: string,
  limiter: RateLimiter,
  userAgent: string,
  maxRetries = 5,
): Promise<HttpResult> {
  let attempt = 0;
  while (true) {
    attempt++;
    await limiter.acquire();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 45_000);
    try {
      const res = await fetch(url, {
        headers: {
          "User-Agent": userAgent,
          Accept: "application/xml, application/atom+xml, text/xml;q=0.9, */*;q=0.1",
          "Accept-Encoding": "gzip, deflate",
        },
        redirect: "follow",
        signal: controller.signal,
      });
      clearTimeout(timeout);

      if (res.status === 429 || res.status === 503 || res.status === 502 || res.status === 504) {
        const retryAfter = res.headers.get("retry-after");
        const parsedRetrySec = retryAfter ? Number(retryAfter) : NaN;
        const backoffMs = Number.isFinite(parsedRetrySec)
          ? parsedRetrySec * 1000
          : Math.min(60_000, 1500 * 2 ** (attempt - 1));
        limiter.penalize(backoffMs);
        if (attempt <= maxRetries) {
          await new Promise((r) => setTimeout(r, backoffMs));
          continue;
        }
      }

      const buf = new Uint8Array(await res.arrayBuffer());
      return {
        status: res.status,
        ok: res.ok,
        body: buf,
        contentType: res.headers.get("content-type") ?? "",
        lastModified: res.headers.get("last-modified"),
        etag: res.headers.get("etag"),
      };
    } catch (err) {
      clearTimeout(timeout);
      if (attempt <= maxRetries) {
        const backoffMs = Math.min(30_000, 1000 * 2 ** (attempt - 1));
        limiter.penalize(backoffMs);
        await new Promise((r) => setTimeout(r, backoffMs));
        continue;
      }
      throw err;
    }
  }
}

// ---------------------------------------------------------------------------
// Local State & Atomic File Persistence
// ---------------------------------------------------------------------------

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function writeAtomic(filePath: string, data: Uint8Array | string): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 8)}`;
  writeFileSync(tmpPath, data);
  renameSync(tmpPath, filePath);
}

/**
 * Load existing latest provenance state keyed by `<idPath>::<variant>`.
 */
export function loadProvenanceMap(provenancePath: string): Map<string, ProvenanceRecord> {
  const map = new Map<string, ProvenanceRecord>();
  if (!existsSync(provenancePath)) return map;
  const lines = readFileSync(provenancePath, "utf8").split("\n");
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const rec = JSON.parse(trimmed) as ProvenanceRecord;
      if (rec.idPath && rec.variant) {
        map.set(`${rec.idPath}::${rec.variant}`, rec);
      }
    } catch {
      // Ignore partially flushed trailing line if a previous run crashed hard
    }
  }
  return map;
}

/**
 * Read a stored XML file (whether `.xml.gz` or `.xml`) back as UTF-8 text.
 */
export function readStoredXml(filePath: string): string {
  const raw = readFileSync(filePath);
  if (filePath.endsWith(".gz")) {
    return gunzipSync(raw).toString("utf8");
  }
  return raw.toString("utf8");
}

// ---------------------------------------------------------------------------
// Main Resumable Crawler
// ---------------------------------------------------------------------------

export async function discoverTypeCatalog(
  type: string,
  options: {
    outDir: string;
    minYear?: number;
    maxYear?: number;
    years?: readonly number[];
    limiter: RateLimiter;
    userAgent: string;
    onProgress?: (msg: string) => void;
  },
): Promise<AtomFeedEntry[]> {
  const { outDir, minYear, maxYear, years, limiter, userAgent, onProgress } = options;
  const feedCacheDir = join(outDir, "feeds", type);
  mkdirSync(feedCacheDir, { recursive: true });

  // Step 1: Probe top-level type feed to read all available years
  const probeUrl = `${LEGISLATION_BASE_URL}/${type}/data.feed?results-count=1`;
  const probeRes = await politeFetch(probeUrl, limiter, userAgent);
  if (!probeRes.ok) {
    throw new Error(`Failed to probe feed ${probeUrl}: HTTP ${probeRes.status}`);
  }
  const probeXml = new TextDecoder().decode(probeRes.body);
  const allFacets = parseYearFacets(probeXml);

  const yearSet = years && years.length > 0 ? new Set(years) : null;
  const targetYears = allFacets
    .filter((f) => {
      if (yearSet) return yearSet.has(f.year);
      if (minYear !== undefined && f.year < minYear) return false;
      if (maxYear !== undefined && f.year > maxYear) return false;
      return true;
    })
    .sort((a, b) => b.year - a.year);

  const expectedTotal = targetYears.reduce((sum, f) => sum + f.total, 0);
  onProgress?.(
    `[catalog] ${type}: ${targetYears.length} years selected (${expectedTotal.toLocaleString()} catalogued items)`,
  );

  // If no year facets exist (very small / undated type), crawl the flat feed directly
  const entriesById = new Map<string, AtomFeedEntry>();

  if (allFacets.length === 0) {
    let nextUrl: string | null = `${LEGISLATION_BASE_URL}/${type}/data.feed?results-count=100`;
    let page = 1;
    while (nextUrl) {
      const res = await politeFetch(nextUrl, limiter, userAgent);
      if (!res.ok) break;
      const xml = new TextDecoder().decode(res.body);
      writeAtomic(join(feedCacheDir, `all-p${page}.atom`), xml);
      for (const e of parseAtomFeedEntries(xml, type)) {
        entriesById.set(e.idPath, e);
      }
      nextUrl = parseNextFeedUrl(xml);
      page++;
    }
    return [...entriesById.values()];
  }

  for (const facet of targetYears) {
    let nextUrl: string | null = `${LEGISLATION_BASE_URL}/${type}/${facet.year}/data.feed?results-count=100`;
    let page = 1;
    let yearCount = 0;

    while (nextUrl) {
      const res = await politeFetch(nextUrl, limiter, userAgent);
      if (!res.ok) {
        onProgress?.(`[catalog] WARN ${type}/${facet.year} p${page}: HTTP ${res.status}`);
        break;
      }
      const xml = new TextDecoder().decode(res.body);
      writeAtomic(join(feedCacheDir, `${facet.year}-p${page}.atom`), xml);
      const parsed = parseAtomFeedEntries(xml, type);
      for (const e of parsed) {
        entriesById.set(e.idPath, e);
        yearCount++;
      }
      nextUrl = parseNextFeedUrl(xml);
      page++;
    }

    onProgress?.(
      `[catalog] ${type}/${facet.year}: ${yearCount} entries (${entriesById.size.toLocaleString()} total)`,
    );
  }

  return [...entriesById.values()];
}

export async function runUkCorpusFetch(opts: FetchOptions): Promise<FetchSummary> {
  const startedAt = Date.now();
  const outDir = opts.outDir;
  const userAgent = opts.userAgent ?? DEFAULT_USER_AGENT;
  const rps = opts.rps ?? 4.0;
  const concurrency = Math.max(1, Math.min(8, opts.concurrency ?? 3));
  const useGzip = opts.gzip ?? true;
  const withEnacted = opts.withEnacted ?? false;
  const force = opts.force ?? false;
  const limit = opts.limit ?? 0;
  const onProgress = opts.onProgress;

  mkdirSync(outDir, { recursive: true });
  const catalogPath = join(outDir, "catalog.jsonl");
  const provenancePath = join(outDir, "provenance.jsonl");
  const changesPath = join(outDir, "changes.jsonl");

  const limiter = new RateLimiter(rps);
  const existingProv = loadProvenanceMap(provenancePath);

  // 1. Discover catalog across requested legislation types
  const allEntries: AtomFeedEntry[] = [];
  for (const type of opts.types) {
    const typeEntries = await discoverTypeCatalog(type, {
      outDir,
      ...(opts.minYear !== undefined ? { minYear: opts.minYear } : {}),
      ...(opts.maxYear !== undefined ? { maxYear: opts.maxYear } : {}),
      ...(opts.years !== undefined ? { years: opts.years } : {}),
      limiter,
      userAgent,
      ...(onProgress ? { onProgress } : {}),
    });
    allEntries.push(...typeEntries);
  }

  // Persist merged catalog (latest discovery overwrites catalog.json/jsonl atomically)
  const catalogMap = new Map<string, AtomFeedEntry>();
  if (existsSync(catalogPath)) {
    for (const line of readFileSync(catalogPath, "utf8").split("\n")) {
      const t = line.trim();
      if (!t) continue;
      try {
        const e = JSON.parse(t) as AtomFeedEntry;
        if (e.idPath) catalogMap.set(e.idPath, e);
      } catch {
        // ignore
      }
    }
  }
  for (const e of allEntries) catalogMap.set(e.idPath, e);
  const sortedCatalog = [...catalogMap.values()].sort((a, b) =>
    a.type !== b.type
      ? a.type.localeCompare(b.type)
      : b.year !== a.year
        ? b.year - a.year
        : a.idPath.localeCompare(b.idPath),
  );
  writeAtomic(
    catalogPath,
    sortedCatalog.map((e) => JSON.stringify(e)).join("\n") + (sortedCatalog.length ? "\n" : ""),
  );

  onProgress?.(
    `[catalog] saved ${sortedCatalog.length.toLocaleString()} total entries → ${catalogPath}`,
  );

  if (opts.catalogOnly) {
    return {
      types: opts.types,
      catalogEntries: allEntries.length,
      downloadedOk: 0,
      skippedCached: 0,
      pdfOnly: 0,
      notFound: 0,
      errors: 0,
      versionChanges: 0,
      rawXmlBytesTotal: 0,
      storedBytesTotal: 0,
      elapsedMs: Date.now() - startedAt,
    };
  }

  // 2. Build download work queue
  interface WorkItem {
    readonly entry: AtomFeedEntry;
    readonly variant: "revised" | "enacted";
    readonly url: string;
  }

  const workQueue: WorkItem[] = [];
  const entriesToProcess = limit > 0 ? allEntries.slice(0, limit) : allEntries;

  for (const entry of entriesToProcess) {
    workQueue.push({
      entry,
      variant: "revised",
      url: entry.xmlUrl ?? entry.canonicalXmlUrl,
    });
    if (withEnacted && entry.hasXmlAdvertised) {
      workQueue.push({
        entry,
        variant: "enacted",
        url: entry.enactedXmlUrl,
      });
    }
  }

  let downloadedOk = 0;
  let skippedCached = 0;
  let pdfOnly = 0;
  let notFound = 0;
  let errors = 0;
  let versionChanges = 0;
  let rawXmlBytesTotal = 0;
  let storedBytesTotal = 0;
  let completed = 0;
  let queueIdx = 0;

  const totalWork = workQueue.length;
  onProgress?.(
    `[fetch] starting ${totalWork.toLocaleString()} document tasks (concurrency=${concurrency}, max=${rps} req/s, gzip=${useGzip})`,
  );

  async function processOne(item: WorkItem): Promise<void> {
    const { entry, variant, url } = item;
    const key = `${entry.idPath}::${variant}`;
    const prev = existingProv.get(key);

    // Relative path: raw/<type>/<year>/<slug>[.enacted].xml[.gz]
    const yearDir = entry.year > 0 ? String(entry.year) : "undated";
    const variantSuffix = variant === "enacted" ? ".enacted" : "";
    const ext = useGzip ? ".xml.gz" : ".xml";
    const localRelPath = join("raw", entry.type, yearDir, `${entry.slug}${variantSuffix}${ext}`);
    const localAbsPath = join(outDir, localRelPath);

    // Fast skip if already fetched and feed `updated` hasn't moved
    if (!force && prev) {
      if (prev.status === "ok" && prev.feedUpdated === entry.updated && existsSync(localAbsPath)) {
        skippedCached++;
        return;
      }
      if (prev.status === "pdf-only" && prev.feedUpdated === entry.updated && !entry.hasXmlAdvertised) {
        skippedCached++;
        return;
      }
      if (prev.status === "not-found" && prev.feedUpdated === entry.updated) {
        skippedCached++;
        return;
      }
    }

    // If feed explicitly indicates PDF-only (no XML advertised, has PDF link) for historical docs,
    // verify only once unless forced; skip extra 404 round-trip when feed says no XML & PDF exists.
    if (!entry.hasXmlAdvertised && entry.pdfUrl) {
      const rec: ProvenanceRecord = {
        idPath: entry.idPath,
        slug: entry.slug,
        type: entry.type,
        year: entry.year,
        number: entry.number,
        title: entry.title,
        variant,
        status: "pdf-only",
        sourceUrl: entry.pdfUrl,
        localRelPath: null,
        rawXmlSha256: null,
        rawXmlBytes: 0,
        storedBytes: 0,
        httpStatus: 0,
        lastModified: null,
        etag: null,
        feedUpdated: entry.updated,
        fetchedAt: new Date().toISOString(),
      };
      appendFileSync(provenancePath, JSON.stringify(rec) + "\n");
      existingProv.set(key, rec);
      pdfOnly++;
      return;
    }

    try {
      const res = await politeFetch(url, limiter, userAgent);

      if (res.status === 404) {
        const rec: ProvenanceRecord = {
          idPath: entry.idPath,
          slug: entry.slug,
          type: entry.type,
          year: entry.year,
          number: entry.number,
          title: entry.title,
          variant,
          status: entry.pdfUrl ? "pdf-only" : "not-found",
          sourceUrl: url,
          localRelPath: null,
          rawXmlSha256: null,
          rawXmlBytes: 0,
          storedBytes: 0,
          httpStatus: 404,
          lastModified: res.lastModified,
          etag: res.etag,
          feedUpdated: entry.updated,
          fetchedAt: new Date().toISOString(),
        };
        appendFileSync(provenancePath, JSON.stringify(rec) + "\n");
        existingProv.set(key, rec);
        if (rec.status === "pdf-only") pdfOnly++;
        else notFound++;
        return;
      }

      if (!res.ok) {
        throw new Error(`HTTP ${res.status} (${res.contentType})`);
      }

      // Sanity check: ensure payload is actually CLML XML (<Legislation ...)
      const headAscii = new TextDecoder().decode(res.body.subarray(0, 512));
      if (!headAscii.includes("<Legislation") && !headAscii.includes("<?xml")) {
        throw new Error(`Unexpected non-XML body (${res.contentType})`);
      }

      const rawSha = sha256Hex(res.body);
      const rawBytes = res.body.byteLength;

      // Detect retroactive / silent change against prior cached SHA-256!
      if (prev && prev.status === "ok" && prev.rawXmlSha256 && prev.rawXmlSha256 !== rawSha) {
        versionChanges++;
        if (existsSync(localAbsPath)) {
          const histDir = join(outDir, "history", entry.type, yearDir);
          mkdirSync(histDir, { recursive: true });
          const histFile = join(
            histDir,
            `${entry.slug}${variantSuffix}.${prev.rawXmlSha256.slice(0, 12)}${ext}`,
          );
          if (!existsSync(histFile)) {
            writeAtomic(histFile, readFileSync(localAbsPath));
          }
        }
        appendFileSync(
          changesPath,
          JSON.stringify({
            detectedAt: new Date().toISOString(),
            idPath: entry.idPath,
            variant,
            prevSha256: prev.rawXmlSha256,
            newSha256: rawSha,
            prevFeedUpdated: prev.feedUpdated,
            newFeedUpdated: entry.updated,
            silentEditSuspected: prev.feedUpdated === entry.updated,
          }) + "\n",
        );
      }

      const payloadToStore = useGzip ? gzipSync(res.body, { level: 6 }) : res.body;
      writeAtomic(localAbsPath, payloadToStore);
      const storedBytes = statSync(localAbsPath).size;

      const rec: ProvenanceRecord = {
        idPath: entry.idPath,
        slug: entry.slug,
        type: entry.type,
        year: entry.year,
        number: entry.number,
        title: entry.title,
        variant,
        status: "ok",
        sourceUrl: url,
        localRelPath,
        rawXmlSha256: rawSha,
        rawXmlBytes: rawBytes,
        storedBytes,
        httpStatus: res.status,
        lastModified: res.lastModified,
        etag: res.etag,
        feedUpdated: entry.updated,
        fetchedAt: new Date().toISOString(),
      };
      appendFileSync(provenancePath, JSON.stringify(rec) + "\n");
      existingProv.set(key, rec);

      downloadedOk++;
      rawXmlBytesTotal += rawBytes;
      storedBytesTotal += storedBytes;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const rec: ProvenanceRecord = {
        idPath: entry.idPath,
        slug: entry.slug,
        type: entry.type,
        year: entry.year,
        number: entry.number,
        title: entry.title,
        variant,
        status: "error",
        sourceUrl: url,
        localRelPath: null,
        rawXmlSha256: null,
        rawXmlBytes: 0,
        storedBytes: 0,
        httpStatus: 0,
        lastModified: null,
        etag: null,
        feedUpdated: entry.updated,
        fetchedAt: new Date().toISOString(),
        error: msg,
      };
      appendFileSync(provenancePath, JSON.stringify(rec) + "\n");
      errors++;
    }
  }

  async function worker(): Promise<void> {
    while (true) {
      const idx = queueIdx++;
      if (idx >= workQueue.length) break;
      const item = workQueue[idx]!;
      await processOne(item);
      completed++;
      if (completed % 25 === 0 || completed === totalWork) {
        const elapsedSec = Math.max(0.1, (Date.now() - startedAt) / 1000);
        const rawMb = (rawXmlBytesTotal / (1024 * 1024)).toFixed(1);
        const diskMb = (storedBytesTotal / (1024 * 1024)).toFixed(1);
        onProgress?.(
          `[fetch] ${completed}/${totalWork} (${((completed / totalWork) * 100).toFixed(1)}%) | ok=${downloadedOk} cached=${skippedCached} pdf=${pdfOnly} 404=${notFound} err=${errors} | xml=${rawMb}MB disk=${diskMb}MB | ${(completed / elapsedSec).toFixed(1)} docs/s`,
        );
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  const summary: FetchSummary = {
    types: opts.types,
    catalogEntries: allEntries.length,
    downloadedOk,
    skippedCached,
    pdfOnly,
    notFound,
    errors,
    versionChanges,
    rawXmlBytesTotal,
    storedBytesTotal,
    elapsedMs: Date.now() - startedAt,
  };

  writeAtomic(
    join(outDir, "last-run.json"),
    JSON.stringify({ ...summary, finishedAt: new Date().toISOString() }, null, 2) + "\n",
  );

  return summary;
}
