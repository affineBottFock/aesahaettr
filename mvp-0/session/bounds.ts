/**
 * Bounds for `#v1` lists. Every page has a cursor and a max.
 * A single oversized item is still returned alone so a cursor can advance.
 */

export const V1_DEFAULT_LIMIT = 256;
export const V1_MAX_LIMIT = 1024;
export const V1_DEFAULT_MAX_BYTES = 1_048_576;
export const V1_MAX_MAX_BYTES = 8 * 1_048_576;

export type Page<T> = {
  readonly items: readonly T[];
  readonly total: number;
  readonly limit: number;
  readonly nextCursor: string | null;
};

export function clampLimit(raw: unknown): number {
  if (raw === undefined || raw === null || raw === "") return V1_DEFAULT_LIMIT;
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n) || n < 1) return V1_DEFAULT_LIMIT;
  return Math.min(Math.floor(n), V1_MAX_LIMIT);
}

export function clampMaxBytes(raw: unknown): number {
  if (raw === undefined || raw === null || raw === "") return V1_DEFAULT_MAX_BYTES;
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n) || n < 1) return V1_DEFAULT_MAX_BYTES;
  return Math.min(Math.floor(n), V1_MAX_MAX_BYTES);
}

export function pageByCursor<T>(
  items: readonly T[],
  opts: {
    readonly cursor?: string | null | undefined;
    readonly limit: number;
    readonly maxBytes: number;
    readonly cursorOf: (item: T) => string;
    readonly byteSize: (item: T) => number;
  },
): Page<T> {
  let start = 0;
  if (opts.cursor) {
    const at = items.findIndex((item) => opts.cursorOf(item) === opts.cursor);
    if (at < 0) throw new Error("unknown cursor");
    start = at + 1;
  }

  const page: T[] = [];
  let bytes = 0;
  for (let i = start; i < items.length && page.length < opts.limit; i++) {
    const item = items[i]!;
    const size = opts.byteSize(item);
    if (page.length > 0 && bytes + size > opts.maxBytes) break;
    page.push(item);
    bytes += size;
  }

  const consumedThrough = start + page.length;
  const nextCursor =
    page.length > 0 && consumedThrough < items.length ? opts.cursorOf(page[page.length - 1]!) : null;

  return {
    items: page,
    total: items.length,
    limit: opts.limit,
    nextCursor,
  };
}
