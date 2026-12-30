// Pure byte accounting for one inventory and one snapshot. Ordinals index the
// original units; the caller checks digests in the original span order. Neither
// a peer offer nor the presence of a range is evidence of a successful check.
export type ByteSpan = Readonly<{ id: string; offset: number; length: number }>;
type ObjectSize = Readonly<{ id: string; bytes: number }>;
type Snapshot = { matched?: Iterable<number>; present?: readonly ByteSpan[] };
const end = (s: ByteSpan) => s.offset + s.length;
const count = (n: number) => Number.isSafeInteger(n) && n >= 0;

// Sort a private list; never reorder the source's verification recipe.
function union(spans: ByteSpan[]): ByteSpan[] {
  const result: ByteSpan[] = [];
  for (const span of spans.sort((a, b) => a.offset - b.offset)) {
    if (!span.length) continue;
    const last = result.at(-1);
    if (!last || span.offset > end(last)) result.push(span);
    else if (end(span) > end(last)) result[result.length - 1] = { ...last, length: end(span) - last.offset };
  }
  return result;
}

// Both arguments are sorted, disjoint ranges of the same object.
function subtract(from: ByteSpan[], remove: ByteSpan[]): ByteSpan[] {
  const result: ByteSpan[] = [];
  let i = 0;
  for (const span of from) {
    let offset = span.offset;
    while (i < remove.length && end(remove[i]!) <= offset) i++;
    for (let j = i; j < remove.length && remove[j]!.offset < end(span); j++) {
      const cut = remove[j]!;
      if (offset < cut.offset) result.push({ id: span.id, offset, length: cut.offset - offset });
      offset = Math.max(offset, end(cut));
    }
    if (offset < end(span)) result.push({ id: span.id, offset, length: end(span) - offset });
  }
  return result;
}

// Find just the gaps a candidate touches, even with thousands of alternating
// matched and unmatched units in the same object.
function contribution(span: ByteSpan, gaps: ByteSpan[]) {
  let lo = 0, hi = gaps.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (end(gaps[mid]!) <= span.offset) lo = mid + 1;
    else hi = mid;
  }
  let bytes = 0;
  for (let i = lo; i < gaps.length && gaps[i]!.offset < end(span); i++) {
    const gap = gaps[i]!;
    bytes += Math.min(end(span), end(gap)) - Math.max(span.offset, gap.offset);
  }
  return bytes;
}

export function collectionCoverage(inventory: readonly ObjectSize[], units: readonly (readonly ByteSpan[])[],
  { matched = [], present = [] }: Snapshot = {}) {
  const checked = new Set(matched);
  for (const i of checked) if (!count(i) || i >= units.length) throw new Error('Unknown verification unit.');
  const index = new Map<string, { bytes: number; present: ByteSpan[]; parts: Map<number, ByteSpan[]> }>();
  for (const { id, bytes } of inventory) {
    if (!id || index.has(id) || !count(bytes)) throw new Error('Invalid or duplicate object.');
    index.set(id, { bytes, present: [], parts: new Map() });
  }
  function owner({ id, offset, length }: ByteSpan) {
    const object = index.get(id);
    if (!object || !count(offset) || !count(length) || length > object.bytes - offset || (!length && object.bytes)) {
      throw new Error('Invalid object span.');
    }
    return object;
  }
  for (const span of present) owner(span).present.push(span);
  for (const [i, spans] of units.entries()) {
    if (!spans.length) throw new Error('Empty verification unit.');
    for (const span of spans) {
      const { parts } = owner(span);
      if (!parts.has(i)) parts.set(i, []);
      parts.get(i)!.push(span);
    }
  }

  const finishes = units.map(() => [] as string[]);
  const objects = new Map<string, { complete: boolean; covered: ByteSpan[]; uncovered: ByteSpan[];
    unmapped: ByteSpan[]; candidates: number[] }>();
  const available = new Map<string, ByteSpan[]>();
  for (const [id, { bytes, parts, present }] of index) {
    const whole = [{ id, offset: 0, length: bytes }];
    const all = [...parts.values()].flat();
    const matchedSpans = [...parts].flatMap(([i, spans]) => checked.has(i) ? spans : []);
    const covered = union(matchedSpans);
    const uncovered = subtract(whole, covered);
    const unmapped = subtract(whole, union(all));
    // Empty objects need an explicit whole-object check, not a vacuous success.
    const complete = bytes ? !uncovered.length : matchedSpans.length > 0;
    const remaining = uncovered.reduce((n, s) => n + s.length, 0);
    const candidates: number[] = [];
    if (!complete) for (const [i, spans] of parts) {
      if (checked.has(i)) continue;
      const gain = union(spans).reduce((n, s) => n + contribution(s, uncovered), 0);
      if (bytes && !gain) continue;
      candidates.push(i);
      if (gain === remaining) finishes[i]!.push(id);
    }
    available.set(id, union([...present, ...covered]));
    objects.set(id, { complete, covered, uncovered, unmapped, candidates });
  }

  // Cost of checking ALL relevant candidates, including neighboring spans.
  // This is not a minimum cover or a prediction that any check will succeed.
  function plan(targets: Iterable<string>) {
    const selected = new Set<number>();
    for (const id of targets) {
      const object = objects.get(id);
      if (!object) throw new Error('Unknown target.');
      for (const i of object.candidates) selected.add(i);
    }
    const ordinals = [...selected].sort((a, b) => a - b);
    const needed = new Map<string, ByteSpan[]>();
    for (const i of ordinals) for (const span of units[i]!) {
      if (!needed.has(span.id)) needed.set(span.id, []);
      needed.get(span.id)!.push(span);
    }
    const missing: ByteSpan[] = [];
    let missingBytes = 0;
    for (const [id, spans] of needed) {
      for (const gap of subtract(union(spans), available.get(id)!)) {
        missing.push(gap);
        missingBytes += gap.length;
        if (!count(missingBytes)) throw new Error('Byte total exceeds safe integer range.');
      }
    }
    return { units: ordinals, missing, missingBytes };
  }
  return { objects, finishes, plan };
}
