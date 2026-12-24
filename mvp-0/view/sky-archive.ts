import { encodeCarV1Sync } from './browser-store.ts';
import type { SkyBatch } from './sky-ingest.ts';

// Keep an export handle, not another copy of the files. Never accept an
// arbitrary list of store keys from a client or follow a document's links.
export class SkyArchives {
  private recent = new Map<string, string[]>();

  remember({ rootCid, blockCids, inquiryCids = [] }: SkyBatch) {
    if (!rootCid) return;
    // Two visitors may have different private threads over the same base.
    // Only the original batch may ever be retrieved by its root alone.
    const notes = new Set(inquiryCids);
    this.recent.delete(rootCid);
    this.recent.set(rootCid, [...new Set([rootCid, ...blockCids.filter(cid => !notes.has(cid))])]);
    if (this.recent.size > 32) this.recent.delete(this.recent.keys().next().value!);
  }

  export(rootCid: string, read: (cid: string) => Uint8Array | null) {
    const keys = this.recent.get(rootCid);
    if (!keys) throw new Error('No active batch for that root');
    return encodeCarV1Sync([rootCid], keys.map(cid => {
      const bytes = read(cid);
      if (!bytes) throw new Error(`Missing batch block: ${cid}`);
      return { cid, bytes };
    }));
  }
}
