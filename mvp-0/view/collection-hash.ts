// Worker-only implementation. SHA-1 is for comparing legacy v1 pieces, never
// for identity or authentication. One outstanding payload slice per job.
import { sha1 } from '@noble/hashes/legacy.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type { CheckJob, CheckResult } from './collection-check.ts';

export const SLICE_BYTES = 256 * 1024;
export async function hashSelection(job: CheckJob, progress: (bytes: number) => void, signal?: AbortSignal) {
  const result: CheckResult = { matched: [], mismatched: [], bytesRead: 0, peakSlice: 0 };
  const hash = job.scheme === 'sha1' ? sha1 : sha256;
  for (const { ordinal, expected, spans } of job.units) {
    signal?.throwIfAborted();
    const digest = hash.create();
    for (const { id, offset, length } of spans) {
      const file = job.files.get(id);
      if (!file || file.size < offset + length) throw Error(`Missing range in ${id}.`);
      const end = offset + length;
      for (let start = offset; start < end; start += SLICE_BYTES) {
        signal?.throwIfAborted();
        const stop = Math.min(end, start + SLICE_BYTES);
        let data;
        try { data = await file.slice(start, stop).arrayBuffer(); }
        catch { throw Error(`Cannot read ${id}. It may have changed. Choose again.`); }
        signal?.throwIfAborted();
        if (data.byteLength !== stop - start) throw Error(`Short read in ${id}. Choose again.`);
        digest.update(new Uint8Array(data));
        result.bytesRead += data.byteLength;
        result.peakSlice = Math.max(result.peakSlice, data.byteLength);
        progress(result.bytesRead);
      }
    }
    (bytesToHex(digest.digest()) === expected ? result.matched : result.mismatched).push(ordinal);
  }
  signal?.throwIfAborted();
  return result;
}
