import { computeDagJsonCid } from '../chronoscope/deliberation.ts';
import { canonicalJson } from '../storage/cid-codec.ts';
import type { CheckResult } from './collection-check.ts';

// An address for the check, not the bytes checked. Both supported layouts give
// each target a contiguous interval of units; a whole-file unit is its entry.
export const REFERENCE_TYPE = 'aesa-manifest-reference-v1' as const;
export type CheckReference = {
  type: typeof REFERENCE_TYPE; fingerprint: string; index: number;
  scheme: 'sha1' | 'sha256'; first: number; count: number;
};
export type CheckObservation = {
  reference: CheckReference; checkedAt: string; bytesRead: number;
  /** One character per unit from first: match, mismatch, unchecked. */
  outcomes: string;
  /** Optional known gaps only: [inventory ordinal, offset, length]. */
  gaps?: [number, number, number][];
};
const natural = (n: number) => Number.isSafeInteger(n) && n >= 0;

export function referenceCid(ref: CheckReference) {
  const { fingerprint, index, scheme, first, count } = ref;
  if (typeof fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(fingerprint) || !natural(index) || index >= 20_000 ||
      !natural(first) || !natural(count) || !count || first + count > 100_000 ||
      (scheme === 'sha256' ? first !== index || count !== 1 : scheme !== 'sha1') ||
      canonicalJson(ref) !== canonicalJson({ type: REFERENCE_TYPE, fingerprint, index, scheme, first, count })) {
    throw Error('Invalid manifest reference.');
  }
  return computeDagJsonCid(ref);
}

export function referenceLabel({ index, fingerprint }: CheckReference) {
  return `Entry ${index + 1} · ${fingerprint.slice(0, 12)}`;
}

// Only the worker's outcome partition and explicit blocked units can contribute.
// Never serialize the job, picker diagnostics, path strings or local digests.
export function observeCheck(reference: CheckReference, result: CheckResult, blocked: readonly number[], checkedAt: string): CheckObservation {
  referenceCid(reference);
  const units = new Array<string>(reference.count);
  for (const [code, list] of [['+', result.matched], ['-', result.mismatched], ['?', blocked]] as const) {
    for (const ordinal of list) {
      const i = ordinal - reference.first;
      if (!natural(i) || i >= units.length || units[i]) throw Error('Invalid check partition.');
      units[i] = code;
    }
  }
  const observation = { reference, checkedAt, bytesRead: result.bytesRead, outcomes: units.join('') };
  describeObservation(observation);
  return observation;
}

// Keep the human-readable claim a deterministic projection, including on import.
export function describeObservation(value: CheckObservation) {
  const { reference, checkedAt, bytesRead, outcomes, gaps } = value;
  const subject = referenceCid(reference);
  if (typeof checkedAt !== 'string' || checkedAt.length !== 24 || !Number.isFinite(Date.parse(checkedAt)) ||
      new Date(checkedAt).toISOString() !== checkedAt || !natural(bytesRead) || typeof outcomes !== 'string' ||
      outcomes.length !== reference.count || /[^+?\-]/.test(outcomes) || !/[+\-]/.test(outcomes) ||
      (reference.scheme === 'sha1' && !bytesRead)) throw Error('Invalid check observation.');
  if (gaps !== undefined) {
    if (!outcomes.includes('?') || !Array.isArray(gaps) || !gaps.length || gaps.length > 20_000) throw Error('Invalid check gaps.');
    let last = -1;
    for (const gap of gaps) {
      if (!Array.isArray(gap) || gap.length !== 3) throw Error('Invalid gap.');
      const [index, offset, length] = gap;
      if (!natural(index) || index <= last || index >= 20_000 || !natural(offset) || !natural(length) || !length ||
          !natural(offset + length)) throw Error('Invalid gap range.');
      last = index;
    }
  }
  if (canonicalJson(value) !== canonicalJson({ reference, checkedAt, bytesRead, outcomes, ...(gaps ? { gaps } : {}) })) {
    throw Error('Unexpected check fields.');
  }
  let matched = 0, failed = 0;
  for (const code of outcomes) {
    if (code === '+') matched++;
    if (code === '-') failed++;
  }
  const summary = reference.scheme === 'sha256' ? `Whole-file SHA-256 ${matched ? 'match' : 'mismatch'}`
    : `${matched} matched · ${failed} mismatched · ${outcomes.length - matched - failed} unchecked (v1 pieces)`;
  const body = `${summary}\n${referenceLabel(reference)} · ${bytesRead} B read · ${checkedAt}`;
  return { subject, body };
}

export function compareObservations(a: CheckObservation, b: CheckObservation) {
  if (referenceCid(a.reference) !== referenceCid(b.reference)) return null;
  let agree = 0, onlyA = 0, onlyB = 0, neither = 0;
  const conflicts: number[] = [];
  for (let i = 0; i < a.outcomes.length; i++) {
    const left = a.outcomes[i], right = b.outcomes[i];
    if (left === '?') { if (right === '?') neither++; else onlyB++; }
    else if (right === '?') onlyA++;
    else if (left === right) agree++;
    else conflicts.push(a.reference.first + i);
  }
  return { agree, onlyA, onlyB, neither, conflicts };
}
