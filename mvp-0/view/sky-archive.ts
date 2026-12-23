import { encodeCarV1Sync } from './browser-store.ts';
import type { SkyBatch } from './sky-ingest.ts';

// Keep an export handle, not another copy of the files. Never accept an
// arbitrary list of store keys from a client or follow a document's links.
export class SkyArchives {
  private recent = new Map<string, string[]>();

  remember({ rootCid, blockCids }: SkyBatch) {
    if (!rootCid) return;
    this.recent.delete(rootCid);
    this.recent.set(rootCid, [...new Set([rootCid, ...blockCids])]);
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
