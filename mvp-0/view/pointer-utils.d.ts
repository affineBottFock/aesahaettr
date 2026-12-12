export type PointerKind = "magnet" | "ipfs" | "sha256" | "blake3" | "cid" | "url";

export interface DetectedPointer {
  readonly kind: PointerKind;
  readonly value: string;
  readonly displayLabel: string;
  readonly sha256Hex?: string;
  readonly openHref?: string;
  readonly badge: string;
}

export interface Sha256SumEntry {
  readonly sha256Hex: string;
  readonly filename: string;
  readonly pointerText: string;
}

export function sanitizeOpenHref(raw: string): string | undefined;
export function detectPointersInText(rawText: string): DetectedPointer[];
export function parseSha256SumsManifest(rawText: string, maxEntries?: number): Sha256SumEntry[];
export function isChecksumManifestFilename(filename: string): boolean;
export function formatLocalFilePointer(filename: string, sha256Hex: string, byteLength?: number): string;
export function parseRoomSlugFromLocation(search: string, hash?: string): string | null;
export function sha256HexPure(bytesOrBuffer: Uint8Array | ArrayBuffer): string;
export function sha256HexClient(bytesOrBuffer: Uint8Array | ArrayBuffer): Promise<string>;
