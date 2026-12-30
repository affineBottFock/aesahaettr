import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { collectionCoverage, type ByteSpan } from '../../view/collection-coverage.ts';
import { parseSha256SumsManifest } from '../../view/pointer-utils.js';

const span = (id: string, offset: number, length: number): ByteSpan => ({ id, offset, length });
const pair = [{ id: 'A', bytes: 3 }, { id: 'B', bytes: 6 }];
const pieces = [[span('A', 0, 3), span('B', 0, 1)], [span('B', 1, 4)], [span('B', 5, 1)]];
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

describe('coverage of one inventory snapshot', () => {
  it('distinguishes present bytes from matched units and shows the neighboring read', () => {
    const report = collectionCoverage(pair, pieces, { present: [span('A', 0, 3)] });
    expect(report.objects.get('A')).toMatchObject({ complete: false, covered: [], candidates: [0] });
    expect(report.plan(['A', 'A'])).toEqual({ units: [0], missing: [span('B', 0, 1)], missingBytes: 1 });
    expect(report.finishes).toEqual([['A'], [], []]);
    const tail = collectionCoverage(pair, pieces, { matched: [1, 2] });
    expect(tail.objects.get('B')?.covered).toEqual([span('B', 1, 5)]);
    expect(tail.finishes[0]).toEqual(['A', 'B']);
    expect(tail.plan(['A', 'B']).missingBytes).toBe(4);
  });

  it('depends on the first byte of B for A, not the last', () => {
    const digest = sha('abcd');
    function check(b: string) {
      const matched = sha('abc' + b[0]) === digest ? [0] : [];
      return collectionCoverage(pair, pieces, { matched }).objects.get('A');
    }
    expect(check('defghi')?.complete).toBe(true);
    expect(check('defgh!')).toEqual(check('defghi'));
    expect(check('!efghi')?.complete).toBe(false);
  });

  it('accepts whole-file checks without inferring a match from size, presence, or an alias', () => {
    const files = ['same', 'same', 'edit', 'gone', ''];
    const sums = parseSha256SumsManifest(files.map((s, i) => `${sha(s)}  file-${i}`).join('\n'));
    const objects = sums.map(({ filename: id }, i) => ({ id, bytes: files[i]!.length }));
    const units = objects.map(o => [span(o.id, 0, o.bytes)]);
    const actual = ['same', 'same', 'EDIT', undefined, ''];
    const matched = sums.flatMap(({ sha256Hex }, i) => actual[i] !== undefined && sha(actual[i]) === sha256Hex ? [i] : []);
    const present = units.flatMap((u, i) => actual[i] === undefined ? [] : u);
    const report = collectionCoverage(objects, units, { matched, present });
    expect([...report.objects.values()].map(o => o.complete)).toEqual([true, true, false, false, true]);
    expect(report.plan(['file-2', 'file-3'])).toEqual({ units: [2, 3], missing: [span('file-3', 0, 4)], missingBytes: 4 });
    expect(collectionCoverage(objects, units).objects.get('file-4')?.complete).toBe(false);
  });

  it('unions overlaps, retains unmapped holes and reports alternative checks without summing their costs', () => {
    const units = [[span('B', 0, 2)], [span('B', 1, 3), span('B', 3, 3)], [span('B', 2, 4)]];
    const report = collectionCoverage(pair, units, { matched: [0, 0], present: [span('B', 3, 1)] });
    expect(report.objects.get('A')?.unmapped).toEqual([span('A', 0, 3)]);
    expect(report.objects.get('B')?.uncovered).toEqual([span('B', 2, 4)]);
    expect(report.finishes).toEqual([[], ['B'], ['B']]);
    expect(report.plan(['B'])).toEqual({ units: [1, 2], missing: [span('B', 2, 1), span('B', 4, 2)], missingBytes: 3 });
    expect(collectionCoverage(pair, units, { matched: [1, 0] }).plan(['B']).units).toEqual([]);
  });

  it('needs both missing units when neither alone finishes a file, even at multi-GiB offsets', () => {
    const size = 2 ** 36;
    const units = [[span('X', 0, size)], [span('X', size, 4)], [span('X', size + 4, 1)]];
    const report = collectionCoverage([{ id: 'X', bytes: size + 5 }], units, { matched: [0] });
    expect(report.finishes).toEqual([[], [], []]);
    expect(report.plan(['X'])).toEqual({ units: [1, 2], missing: [span('X', size, 5)], missingBytes: 5 });
  });

  it('agrees with a byte-by-byte oracle on 250 deterministic layouts and snapshots', () => {
    let seed = 3026;
    const pick = (n: number) => {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
      return Math.floor(n * seed / 2 ** 32);
    };
    const expand = (spans: readonly ByteSpan[]) => new Set(spans.flatMap(s =>
      Array.from({ length: s.length }, (_, j) => `${s.id}:${s.offset + j}`)));
    for (let trial = 0; trial < 250; trial++) {
      const inventory = Array.from({ length: 1 + pick(5) }, (_, i) => ({ id: String(i), bytes: pick(10) }));
      const randomSpan = () => {
        const { id, bytes } = inventory[pick(inventory.length)]!;
        const start = pick(bytes);
        return span(id, start, bytes ? 1 + pick(bytes - start) : 0);
      };
      const units = Array.from({ length: pick(12) }, () => Array.from({ length: 1 + pick(4) }, randomSpan));
      const present = Array.from({ length: pick(6) }, randomSpan);
      const matched = units.flatMap((_, i) => pick(3) ? [] : [i]);
      const report = collectionCoverage(inventory, units, { matched, present });
      const checked = matched.flatMap(i => units[i]!);
      const covered = expand(checked), available = expand([...present, ...checked]);
      const mapped = expand(units.flat());
      const perUnit = units.map(expand);
      const finishes = units.map(() => [] as string[]);
      const wanted = new Set<string>();
      for (const { id, bytes } of inventory) {
        const all = [...expand([span(id, 0, bytes)])];
        const gaps = all.filter(b => !covered.has(b));
        const complete = bytes ? !gaps.length : checked.some(s => s.id === id);
        const result = report.objects.get(id)!;
        expect(result.complete).toBe(complete);
        expect(expand(result.covered)).toEqual(new Set(all.filter(b => covered.has(b))));
        expect(expand(result.uncovered)).toEqual(new Set(gaps));
        expect(expand(result.unmapped)).toEqual(new Set(all.filter(b => !mapped.has(b))));
        const candidates: number[] = [];
        if (!complete) units.forEach((unit, i) => {
          const adds = gaps.filter(b => perUnit[i]!.has(b));
          if (bytes ? !adds.length : !unit.some(s => s.id === id)) return;
          candidates.push(i);
          if (adds.length === gaps.length) finishes[i]!.push(id);
          for (const b of perUnit[i]!) if (!available.has(b)) wanted.add(b);
        });
        expect(result.candidates).toEqual(candidates);
        const selected = candidates.flatMap(i => units[i]!);
        const missing = new Set([...expand(selected)].filter(b => !available.has(b)));
        const plan = report.plan([id, id]);
        expect(expand(plan.missing)).toEqual(missing);
        expect(plan.missingBytes).toBe(missing.size);
      }
      expect(report.finishes).toEqual(finishes);
      expect(report.plan(report.objects.keys()).missingBytes).toBe(wanted.size);
    }
  });

  it('rejects ambiguous identities, unsafe counts, invalid spans and stale ordinals', () => {
    expect(() => collectionCoverage([...pair, ...pair], [])).toThrow();
    expect(() => collectionCoverage(pair, [[]])).toThrow();
    for (const n of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => collectionCoverage([{ id: 'A', bytes: n }], [])).toThrow();
      expect(() => collectionCoverage(pair, [[span('A', n, 1)]])).toThrow();
      expect(() => collectionCoverage(pair, [[span('A', 0, n)]])).toThrow();
    }
    for (const s of [span('Z', 0, 1), span('B', 6, 1), span('A', 0, 0)]) {
      expect(() => collectionCoverage(pair, [[s]])).toThrow();
      expect(() => collectionCoverage(pair, pieces, { present: [s] })).toThrow();
    }
    expect(() => collectionCoverage(pair, pieces, { matched: [3] })).toThrow();
    expect(() => collectionCoverage(pair, pieces).plan(['Z'])).toThrow();
  });
});
