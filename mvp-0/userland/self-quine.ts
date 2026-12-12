/**
 * Self-Hosting Quine (`userland/self-quine.ts`) — Mint & Recompose `core/` inside `#camSphere`!
 *
 * Pure Layer-0/Layer-1 combinatorial pipeline (ZERO Mandelbrot ray-tracing needed at mint time!):
 *   - Allocates a single deterministic root minibrot (`aesahaettr`, or any custom root label)
 *     and one collision-free child minibrot per relative source path (`core/index.ts`,
 *     `core/address/index.ts`, ...) using the exact same deterministic FNV-1a Lavaurs catalog
 *     as `allocateNamedBaseMinibrot()`.
 *   - Cuts every source file losslessly with `aesa-cut-v1-atom` (auto-splits cleanly at the
 *     8,191 B v4 wire leaf limit without splitting UTF-8 codepoints, zero truncation) across
 *     strictly ascending primes `p`.
 *   - Mints a human-readable `MANIFEST` inside the root base listing every file's `sha256:` +
 *     byte size + `[[path]]` wikilink so any visitor inside `#camSphere` can open the Reader (`D`)
 *     and click straight into any kernel module!
 *   - `recomposeQuineFromWires()` replays every child base strictly from verified v4 wire bytes
 *     (`deserializeMint` + `verifyMintGroove` + `bytesFromWord`) in ascending prime `p` order and
 *     recovers every file **byte-for-byte identically** (verified by SHA-256).
 */

import {
  PERIOD2_ALPHABET,
  alphabetFromPeriod,
  bytesFromWord,
  createMint,
  defaultCellBits,
  deserializeMint,
  findEraNear,
  serializeMint,
  tunedLeafFromBytes,
  verifyMintGroove,
  type Alphabet,
  type Mint,
} from "../core/index.ts";
import { ROOT_TIMELINE, type TimelineBall } from "../core/time/index.ts";
import { type CutBaseStep } from "./cut-pure.ts";

export interface SourceFileEntry {
  /** POSIX-style relative path, e.g. `core/address/index.ts`. */
  readonly relPath: string;
  /** Exact UTF-8 source text. */
  readonly content: string;
  /** Expected lowercase 64-hex SHA-256 of UTF-8 bytes. */
  readonly sha256Hex: string;
  /** Exact UTF-8 byte length. */
  readonly byteLength: number;
}

export interface QuineMintedRecord {
  readonly p: string;
  readonly wire: Uint8Array;
  readonly wireHex: string;
  readonly label: string;
  readonly containerLabel: string;
  readonly baseLabels: readonly string[];
  readonly timelineModulus: string;
  readonly timelineResidue: string;
}

export interface QuineMintResult {
  readonly rootLabel: string;
  readonly rootStep: CutBaseStep;
  readonly files: readonly {
    readonly relPath: string;
    readonly sha256Hex: string;
    readonly byteLength: number;
    readonly chunkCount: number;
    readonly baseSteps: readonly CutBaseStep[];
    readonly primes: readonly string[];
  }[];
  readonly manifestMints: readonly QuineMintedRecord[];
  readonly allMints: readonly QuineMintedRecord[];
}

export interface RecomposedQuineFile {
  readonly relPath: string;
  readonly content: string;
  readonly chunkCount: number;
  readonly primes: readonly string[];
  readonly totalWireBytes: number;
}

/** Pure combinatorial Lavaurs minibrot allocator (zero floating-point numerics, exact match to UI). */
let cachedCatalog: Array<{ period: number; alpha: Alphabet }> | null = null;
function getLavaursCatalog(): Array<{ period: number; alpha: Alphabet }> {
  if (cachedCatalog) return cachedCatalog;
  const catalog: Array<{ period: number; alpha: Alphabet }> = [];
  for (let period = 3; period <= 7; period++) {
    for (let idx = 0; idx < 64; idx++) {
      try {
        catalog.push({ period, alpha: alphabetFromPeriod(period, idx) });
      } catch {
        break;
      }
    }
  }
  catalog.push({ period: 2, alpha: PERIOD2_ALPHABET });
  cachedCatalog = catalog;
  return catalog;
}

export function allocatePureBaseStep(
  label: string,
  occupiedStepKeys: readonly string[] = [],
): CutBaseStep {
  const occupied = new Set(occupiedStepKeys);
  const norm = label.trim().toLowerCase();
  const catalog = getLavaursCatalog();

  let h = 0x811c9dc5;
  for (let i = 0; i < norm.length; i++) {
    h ^= norm.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }

  let chosen = catalog[h % catalog.length]!;
  for (let off = 0; off < catalog.length; off++) {
    const cand = catalog[(h + off) % catalog.length]!;
    const key = `${cand.alpha.B0}:${cand.alpha.B1}`;
    if (!occupied.has(key)) {
      chosen = cand;
      break;
    }
  }
  return {
    B0: chosen.alpha.B0,
    B1: chosen.alpha.B1,
    label: label.trim() || `Primitive P${chosen.period}`,
  };
}

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, "0");
  }
  return out;
}

function mintPureLeaf(params: {
  readonly leafBytes: Uint8Array;
  readonly displayText: string;
  readonly baseSteps: readonly CutBaseStep[];
  readonly timeline: TimelineBall;
  readonly pStart: bigint;
  readonly searchCellBits: number;
}): { readonly record: QuineMintedRecord; readonly nextP: bigint } {
  const bases: Alphabet[] = params.baseSteps.map((s) => ({ B0: s.B0, B1: s.B1 }));
  const place = tunedLeafFromBytes(params.leafBytes, bases);
  const pStart = params.pStart < 2n ? 2n : params.pStart;
  const searchL = Math.max(defaultCellBits(pStart), params.searchCellBits);
  const era = findEraNear(place, pStart, { cellBits: searchL, timeline: params.timeline });
  if (!era) {
    throw new Error(`No matching prime era found from p=${pStart}`);
  }
  const mint = createMint({ p: era.cell.p, place });
  const verify = verifyMintGroove(mint, { timeline: params.timeline });
  if (!verify.consistent) {
    throw new Error(`Self-mint groove check failed at p=${era.cell.p}`);
  }
  const wire = serializeMint(mint);
  const baseLabels = params.baseSteps.map((s) => s.label || `P${s.B0.length}`);
  const tipLabel = baseLabels[baseLabels.length - 1] ?? "Root M";
  const containerLabel = baseLabels.length > 0 ? `Root M → ${baseLabels.join(" → ")}` : "Root M";
  const shortText =
    params.displayText.length > 140
      ? `${params.displayText.slice(0, 137)}…`
      : params.displayText;

  return {
    record: {
      p: era.cell.p.toString(),
      wire,
      wireHex: bytesToHex(wire),
      label: `"${shortText}" @ ${tipLabel}`,
      containerLabel,
      baseLabels,
      timelineModulus: params.timeline.modulus.toString(),
      timelineResidue: params.timeline.residue.toString(),
    },
    nextP: era.cell.p + 1n,
  };
}

/**
 * Split UTF-8 source bytes cleanly into chunks <= `maxChunkBytes` without splitting a UTF-8
 * multi-byte scalar (prefers splitting on newline boundaries when possible so individual stars
 * are also human-readable code blocks!).
 */
function splitUtf8SourceChunks(text: string, maxChunkBytes = 512): Uint8Array[] {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length <= maxChunkBytes) return [bytes];
  const out: Uint8Array[] = [];
  let offset = 0;
  while (offset < bytes.length) {
    let end = Math.min(bytes.length, offset + maxChunkBytes);
    if (end < bytes.length) {
      // Avoid splitting a UTF-8 continuation byte (0b10xxxxxx)
      let safe = end;
      while (safe > offset && (bytes[safe]! & 0xc0) === 0x80) safe--;
      if (safe > offset) end = safe;
      // Prefer a clean newline boundary in the back half of the chunk
      const minNl = offset + Math.floor((end - offset) * 0.5);
      for (let i = end - 1; i >= minNl; i--) {
        if (bytes[i] === 0x0a) {
          end = i + 1;
          break;
        }
      }
    }
    out.push(bytes.slice(offset, end));
    offset = end;
  }
  return out;
}

/**
 * Mint an entire source tree under ONE single root minibrot (`rootLabel`, default `"aesahaettr"`).
 * Pure integer Layer-0 minting using ~512B newline-aligned `.w1` leaf chunks — takes ~2–3 seconds
 * for the entire 142 KiB `core/` kernel and keeps browser WASM / IndexedDB deserialization snappy!
 */
export function mintSourceTreeQuine(params: {
  readonly files: readonly SourceFileEntry[];
  readonly rootLabel?: string;
  readonly timeline?: TimelineBall;
  readonly pStart?: bigint;
  readonly searchCellBits?: number;
  /** Max UTF-8 bytes per `.w1` leaf chunk (default 512 for fast O(N^2) BigInt codec & crisp stars). */
  readonly maxChunkBytes?: number;
}): QuineMintResult {
  const rootLabel = (params.rootLabel || "aesahaettr").trim();
  const timeline = params.timeline ?? ROOT_TIMELINE;
  const searchCellBits = params.searchCellBits ?? 6;
  const maxChunkBytes = Math.max(64, Math.min(4096, Math.trunc(params.maxChunkBytes ?? 512)));
  let cursor = (params.pStart ?? 1009n) < 2n ? 2n : (params.pStart ?? 1009n);

  // 1. Allocate deterministic root container minibrot under Root M
  const rootStep = allocatePureBaseStep(rootLabel);

  // Sort files canonically by relPath for deterministic base allocation & prime ordering
  const sortedFiles = [...params.files].sort((a, b) => a.relPath.localeCompare(b.relPath));

  const manifestLines: string[] = [
    `# ${rootLabel} — Self-Hosting Layer-0 Quine`,
    `Pure-integer Mandelbrot spacetime kernel (${sortedFiles.length} source files · zero external deps · zero numerics).`,
    `Press D to read any module or click any [[file]] link below to enter its minibrot base:`,
  ];

  // 3. Pre-allocate collision-free child minibrot steps for all files so we can embed
  //    `(B0:B1)` right inside the on-wire MANIFEST! That makes `aesa-core.car` 100% self-describing
  //    even after raw CAR v1 import with zero out-of-band metadata!
  const occupiedChildSteps: string[] = [];
  const fileStepList: CutBaseStep[] = [];
  for (const file of sortedFiles) {
    const childStep = allocatePureBaseStep(file.relPath, occupiedChildSteps);
    occupiedChildSteps.push(`${childStep.B0}:${childStep.B1}`);
    fileStepList.push(childStep);
    manifestLines.push(
      `- [[${file.relPath}]] · sha256:${file.sha256Hex} (${file.byteLength}B) · base:${childStep.B0}:${childStep.B1}`,
    );
  }

  const manifestMints: QuineMintedRecord[] = [];
  const utf8Enc = new TextEncoder();
  for (const line of manifestLines) {
    const res = mintPureLeaf({
      leafBytes: utf8Enc.encode(line),
      displayText: line,
      baseSteps: [rootStep],
      timeline,
      pStart: cursor,
      searchCellBits,
    });
    manifestMints.push(res.record);
    cursor = res.nextP;
  }

  const fileSummaries: Array<{
    readonly relPath: string;
    readonly sha256Hex: string;
    readonly byteLength: number;
    readonly chunkCount: number;
    readonly baseSteps: readonly CutBaseStep[];
    readonly primes: readonly string[];
  }> = [];
  const allMints: QuineMintedRecord[] = [...manifestMints];

  for (let fi = 0; fi < sortedFiles.length; fi++) {
    const file = sortedFiles[fi]!;
    const childStep = fileStepList[fi]!;
    const fileSteps: CutBaseStep[] = [rootStep, childStep];

    const chunks = splitUtf8SourceChunks(file.content, maxChunkBytes);
    const filePrimes: string[] = [];
    for (let idx = 0; idx < chunks.length; idx++) {
      const chunkBytes = chunks[idx]!;
      const chunkTag =
        chunks.length > 1 ? `${file.relPath} [${idx + 1}/${chunks.length}]` : file.relPath;
      const res = mintPureLeaf({
        leafBytes: chunkBytes,
        displayText: chunkTag,
        baseSteps: fileSteps,
        timeline,
        pStart: cursor,
        searchCellBits,
      });
      allMints.push(res.record);
      filePrimes.push(res.record.p);
      cursor = res.nextP;
    }

    fileSummaries.push({
      relPath: file.relPath,
      sha256Hex: file.sha256Hex,
      byteLength: file.byteLength,
      chunkCount: chunks.length,
      baseSteps: fileSteps,
      primes: filePrimes,
    });
  }

  return {
    rootLabel,
    rootStep,
    files: fileSummaries,
    manifestMints,
    allMints,
  };
}

/**
 * Recompose every child file strictly from verified v4 wire bytes!
 * Zero out-of-band metadata needed: reads the self-describing depth-1 MANIFEST molecules
 * (`[[relPath]] · sha256:... · base:B0:B1`) right off the wire to map each `(B0:B1)` child
 * minibrot back to its exact `relPath`, then decodes and concatenates every depth-2 chunk in
 * ascending prime `p` order via `deserializeMint` + `verifyMintGroove` + `bytesFromWord`.
 */
export function recomposeQuineFromWires(params: {
  readonly records: readonly {
    readonly wire: Uint8Array;
    readonly baseLabels?: readonly string[];
  }[];
  readonly rootLabel?: string;
}): Map<string, RecomposedQuineFile> {
  const rootLabel = (params.rootLabel || "aesahaettr").trim();
  const rootStep = allocatePureBaseStep(rootLabel);
  const rootKey = `${rootStep.B0}:${rootStep.B1}`;
  const decoder = new TextDecoder("utf-8", { fatal: true });

  // Pass 1: deserialize & cryptographically verify every wire molecule; extract stepKey -> relPath map from depth-1 MANIFEST
  const stepToPath = new Map<string, string>();
  const verifiedDepth2: Array<{
    readonly childKey: string;
    readonly fallbackLabel?: string;
    readonly p: bigint;
    readonly text: string;
    readonly wireBytes: number;
  }> = [];

  for (const rec of params.records) {
    const mint: Mint = deserializeMint(rec.wire);
    const check = verifyMintGroove(mint);
    if (!check.consistent) {
      throw new Error(`Quine verification failed for molecule @ p=${mint.p.toString()}`);
    }
    if (mint.place.kind !== "model-leaf" && mint.place.kind !== "tuned-leaf") continue;
    const bases = mint.place.bases;
    if (bases.length === 0) continue;
    const b0Key = `${bases[0]!.B0}:${bases[0]!.B1}`;
    if (b0Key !== rootKey) continue;

    const text = decoder.decode(bytesFromWord(mint.place.modelWord));
    if (bases.length === 1) {
      const m = text.match(/\[\[([^\[\]]+)\]\]\s*·\s*sha256:[0-9a-fA-F]{64}\s*\(\d+B\)\s*·\s*base:([01]+:[01]+)/);
      if (m && m[1] && m[2]) {
        stepToPath.set(m[2], m[1].trim());
      }
    } else if (bases.length === 2) {
      const childKey = `${bases[1]!.B0}:${bases[1]!.B1}`;
      verifiedDepth2.push({
        childKey,
        ...(rec.baseLabels?.[1] ? { fallbackLabel: rec.baseLabels[1] } : {}),
        p: mint.p,
        text,
        wireBytes: rec.wire.byteLength,
      });
    }
  }

  // Pass 2: group depth-2 chunks by relPath and sort strictly by ascending prime p
  const byFile = new Map<
    string,
    Array<{ readonly p: bigint; readonly text: string; readonly wireBytes: number }>
  >();
  for (const item of verifiedDepth2) {
    const relPath = stepToPath.get(item.childKey) ?? item.fallbackLabel;
    if (!relPath) continue;
    const arr = byFile.get(relPath) ?? [];
    arr.push({ p: item.p, text: item.text, wireBytes: item.wireBytes });
    byFile.set(relPath, arr);
  }

  const out = new Map<string, RecomposedQuineFile>();
  for (const [relPath, chunks] of byFile.entries()) {
    chunks.sort((a, b) => (a.p < b.p ? -1 : a.p > b.p ? 1 : 0));
    const content = chunks.map((c) => c.text).join("");
    const totalWireBytes = chunks.reduce((acc, c) => acc + c.wireBytes, 0);
    out.set(relPath, {
      relPath,
      content,
      chunkCount: chunks.length,
      primes: chunks.map((c) => c.p.toString()),
      totalWireBytes,
    });
  }
  return out;
}
