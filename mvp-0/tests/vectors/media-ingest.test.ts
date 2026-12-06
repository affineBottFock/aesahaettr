import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  MEDIA_LEAF_BYTE_LENGTH,
  WitnessDagStore,
  decodeMediaLeafPointer,
  extractHtmlSummary,
  fetchAndStoreUrlSnapshot,
  loadMediaContent,
  loadMediaManifest,
  storeMediaPayload,
} from "../../storage/index.ts";
import { landPersistedMint, mintAndLandPlace, toLandedMediaInfo } from "../../view/scene.ts";
import { PERIOD2_ALPHABET } from "../../core/tuning/index.ts";
import { bytesFromWord } from "../../core/codec/index.ts";
import { deserializeMint, verifyMintGroove } from "../../core/record/index.ts";

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

describe("M8 Phase 8C — Content-Addressed Multimedia Indirection & URL Ingestion", () => {
  it("chunks binary payloads into immutable IPLD blocks, mints a 36B AESA pointer leaf, and reloads deterministically", () => {
    const dir = mkdtempSync(join(tmpdir(), "aesa-media-test-"));
    try {
      const store = new WitnessDagStore({ storeDir: dir });

      // Synthetic 9000-byte binary image payload split across 2048-byte chunks (5 chunks)
      const payload = new Uint8Array(9000);
      for (let i = 0; i < payload.length; i++) payload[i] = (i * 37 + 13) & 0xff;

      const stored = storeMediaPayload(store, {
        bytes: payload,
        mimeType: "image/png",
        filename: "mandelbrot-preview.png",
        chunkSize: 2048,
      });

      expect(stored.leafBytes.length).toBe(MEDIA_LEAF_BYTE_LENGTH);
      expect(stored.manifest.kind).toBe("image");
      expect(stored.manifest.chunks.length).toBe(5);
      expect(stored.manifest.byteLength).toBe(9000);

      // Reconstruct manifest CID solely from the 36-byte leaf pointer!
      const decodedPtr = decodeMediaLeafPointer(stored.leafBytes);
      expect(decodedPtr).not.toBeNull();
      expect(decodedPtr!.manifestCid).toBe(stored.manifestCid);

      // Normal UTF-8 leaves are never mistaken for AESA pointers
      expect(decodeMediaLeafPointer(new TextEncoder().encode("hello world"))).toBeNull();

      // Mint the 36-byte pointer in core/ inside P2 container — wire size stays tiny!
      const mediaInfo = toLandedMediaInfo(stored.manifestCid, stored.manifest);
      const landed = mintAndLandPlace({
        baseSpecs: [{ B0: PERIOD2_ALPHABET.B0, B1: PERIOD2_ALPHABET.B1, label: "P2" }],
        mode: "bytes",
        rawBytes: stored.leafBytes,
        labelOverride: "🖼 mandelbrot-preview.png",
        media: mediaInfo,
        pStart: 2003n,
      });
      expect(landed.consistent).toBe(true);
      expect(landed.wireBytes).toBeLessThan(128); // tiny v4 core record despite 9KB media!

      // Persist raw v4 wire bytes & verify round-trip from disk with ZERO advisory metadata
      const rawWire = hexToBytes(landed.wireHex);
      const mint = deserializeMint(rawWire);
      expect(verifyMintGroove(mint).consistent).toBe(true);
      expect(decodeMediaLeafPointer(bytesFromWord(mint.place.modelWord))!.manifestCid).toBe(
        stored.manifestCid,
      );

      const persisted = store.putMint(rawWire);
      store.appendSnapshot({ trigger: "mint-close", mintCIDs: [persisted.cid] });

      // Reload from a fresh store instance & verify manifest + all 5 chunks reassemble byte-for-byte
      const store2 = new WitnessDagStore({ storeDir: dir });
      const reLanded = landPersistedMint(store2.getMint(persisted.cid)!.wireBytes, {
        cid: persisted.cid,
        resolveMediaManifest: (cid) => loadMediaManifest(store2, cid),
      });
      expect(reLanded.media?.manifestCid).toBe(stored.manifestCid);
      expect(reLanded.media?.kind).toBe("image");
      expect(reLanded.media?.filename).toBe("mandelbrot-preview.png");
      expect(reLanded.media?.chunkCount).toBe(5);

      const reassembled = loadMediaContent(store2, stored.manifestCid);
      expect(reassembled).not.toBeNull();
      expect(reassembled!.bytes).toEqual(payload);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("extracts HTML title/description/excerpt and snapshots URLs into content-addressed manifests", async () => {
    const html = `<!doctype html><html><head>
      <title>Douady–Hubbard Tuning &amp; Mandelbrot</title>
      <meta name="description" content="Combinatorial structure of M.">
    </head><body><script>evil()</script><h1>External Rays</h1><p>Landing theorems for rational angles.</p></body></html>`;

    const summary = extractHtmlSummary(html, "https://example.org/mandel");
    expect(summary.title).toBe("Douady–Hubbard Tuning & Mandelbrot");
    expect(summary.description).toBe("Combinatorial structure of M.");
    expect(summary.excerpt).toContain("External Rays");
    expect(summary.excerpt).not.toContain("evil()");

    const store = new WitnessDagStore({ storeDir: null });
    const mockFetch: typeof fetch = async (input) =>
      new Response(html, {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      }) as Response & { url: string };

    const rec = await fetchAndStoreUrlSnapshot(store, "https://example.org/mandel", {
      fetchFn: mockFetch,
    });
    expect(rec.manifest.kind).toBe("url");
    expect(rec.manifest.urlMeta?.title).toBe("Douady–Hubbard Tuning & Mandelbrot");
    expect(rec.manifest.urlMeta?.httpStatus).toBe(200);
    expect(rec.leafBytes.length).toBe(MEDIA_LEAF_BYTE_LENGTH);

    // Rejects non-http(s) URLs
    await expect(
      fetchAndStoreUrlSnapshot(store, "file:///etc/passwd", { fetchFn: mockFetch }),
    ).rejects.toThrow(/Only http/);
  });
});
