export type PointerKind = "magnet" | "ipfs" | "sha256" | "blake3" | "cid" | "url" | "wikilink";

export interface DetectedPointer {
  readonly kind: PointerKind;
  readonly value: string;
  readonly displayLabel: string;
  readonly sha256Hex?: string;
  readonly openHref?: string;
  readonly wikilinkTarget?: string;
  readonly badge: string;
}

export interface Sha256SumEntry {
  readonly sha256Hex: string;
  readonly filename: string;
  readonly pointerText: string;
}

export interface ParsedMarkdownNote {
  readonly baseLabel: string;
  readonly title: string;
  readonly wikilinks: string[];
  readonly stars: string[];
}

export interface ParsedJsonManifest {
  readonly baseLabel: string;
  readonly entries: string[];
}

export function sanitizeOpenHref(raw: string): string | undefined;
export function detectPointersInText(rawText: string): DetectedPointer[];
export function parseSha256SumLine(line: string, strict?: boolean): { hex: string; filename: string } | null;
export function parseSha256SumsManifest(rawText: string, maxEntries?: number): Sha256SumEntry[];
export function isChecksumManifestFilename(filename: string): boolean;
export function isMarkdownFilename(filename: string): boolean;
export function isJsonManifestFilename(filename: string): boolean;
export function parseMarkdownNote(rawText: string, filename?: string, maxStars?: number): ParsedMarkdownNote;
export function parseJsonArtifactManifest(
  rawText: string,
  filename?: string,
  maxEntries?: number,
): ParsedJsonManifest | null;
export interface RecomposedEntry {
  readonly id: string;
  readonly p: string;
  readonly kind: string;
  readonly text: string;
  readonly wireBytes: number;
  readonly timelineLabel: string;
  readonly pointers: DetectedPointer[];
}

export interface RecomposedDocument {
  readonly mode: "markdown" | "stream" | "lines" | "code";
  readonly rawText: string;
  readonly entries: RecomposedEntry[];
}

export function unwrapMoleculeLabel(rawLabel: string): string;
export function recomposeMolecules(
  mints: ReadonlyArray<{
    readonly id?: string;
    readonly p?: string | number | bigint;
    readonly kind?: string;
    readonly label?: string;
    readonly decodedUtf8?: string | null;
    readonly wireBytes?: number;
    readonly timelineLabel?: string;
  }>,
): RecomposedDocument;
export function renderBaseDirectoryHtml(
  portals: ReadonlyArray<{ fullLabel: string; step?: { label?: string }; passingCount?: number; descendantCount: number }>,
  documents: ReadonlyArray<{ title?: string; label?: string; id?: string; action?: string }>,
): string;
export function renderRecomposedDocumentHtml(recomposed: RecomposedDocument): string;
export function formatLocalFilePointer(filename: string, sha256Hex: string, byteLength?: number): string;
export function parseRoomSlugFromLocation(search: string, hash?: string): string | null;
export function sha256HexPure(bytesOrBuffer: Uint8Array | ArrayBuffer): string;
export function sha256HexClient(bytesOrBuffer: Uint8Array | ArrayBuffer): Promise<string>;
