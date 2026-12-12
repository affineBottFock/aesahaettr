import { describe, expect, it } from "vitest";
import {
  detectPointersInText,
  formatLocalFilePointer,
  isChecksumManifestFilename,
  parseRoomSlugFromLocation,
  parseSha256SumsManifest,
  sanitizeOpenHref,
  sha256HexClient,
  sha256HexPure,
} from "../../view/pointer-utils.js";

describe("Action Plan 7: Zero-Server Pointer, Checksum & ?room= Helpers", () => {
  it("extracts magnet, sha256, IPFS CID, and HTTPS pointers safely while rejecting javascript: URIs", () => {
    const hash = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
    const magnet = "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567&dn=Qwen4-35B.gguf";
    const ptrs = detectPointersInText(`"${magnet} sha256:${hash} ipfs://bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi"`);
    expect(ptrs.map((p) => p.kind)).toEqual(["magnet", "sha256", "ipfs"]);
    expect(ptrs[0]?.openHref).toBe(magnet);
    expect(ptrs[1]?.sha256Hex).toBe(hash);
    expect(ptrs[2]?.openHref).toBe("https://ipfs.io/ipfs/bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi");

    // XSS / unsafe protocol rejection
    expect(sanitizeOpenHref("javascript:alert(1)")).toBeUndefined();
    expect(sanitizeOpenHref("data:text/html,<script>alert(1)</script>")).toBeUndefined();
    expect(detectPointersInText("javascript:alert(1)").length).toBe(0);
  });

  it("parses GNU, BSD, and tagged SHA256SUMS manifests cleanly and deduplicates entries", () => {
    const h1 = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const h2 = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const h3 = "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc";
    const manifest = [
      "# Open artifact checksums",
      `${h1}  Qwen4-35B-Q4_K_M.gguf`,
      `${h1} *Qwen4-35B-Q4_K_M.gguf`, // duplicate
      `SHA256 (DeepSeek-V4.1-Flash.gguf) = ${h2.toUpperCase()}`,
      `sha256:${h3} Forge-cyber-1.gguf`,
      "invalid garbage line",
    ].join("\n");

    const parsed = parseSha256SumsManifest(manifest);
    expect(parsed.length).toBe(3);
    expect(parsed[0]).toEqual({
      sha256Hex: h1,
      filename: "Qwen4-35B-Q4_K_M.gguf",
      pointerText: `sha256:${h1} Qwen4-35B-Q4_K_M.gguf`,
    });
    expect(parsed[1]?.sha256Hex).toBe(h2);
    expect(parsed[1]?.filename).toBe("DeepSeek-V4.1-Flash.gguf");
    expect(parsed[2]?.sha256Hex).toBe(h3);
    expect(isChecksumManifestFilename("SHA256SUMS")).toBe(true);
    expect(isChecksumManifestFilename("release.sha256")).toBe(true);
    expect(isChecksumManifestFilename("weights.gguf")).toBe(false);
  });

  it("computes standard SHA-256 via Web Crypto and pure-JS FIPS 180-4 fallback (non-secure HTTP/.onion)", async () => {
    const emptyHex = await sha256HexClient(new Uint8Array(0));
    const abcBytes = new TextEncoder().encode("abc");
    const longBytes = new TextEncoder().encode("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq");
    expect(emptyHex).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(sha256HexPure(new Uint8Array(0))).toBe(emptyHex);
    expect(sha256HexPure(abcBytes)).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(sha256HexPure(longBytes)).toBe("248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1");
    expect(await sha256HexClient(longBytes)).toBe(sha256HexPure(longBytes));
    expect(formatLocalFilePointer("model.gguf", emptyHex, 4096)).toBe(
      `sha256:${emptyHex} model.gguf (4096B)`,
    );
  });

  it("parses and sanitizes ?room=<slug> and #room=<slug> URL parameters", () => {
    expect(parseRoomSlugFromLocation("?room=oss-index")).toBe("oss-index");
    expect(parseRoomSlugFromLocation("?foo=1&room=open-weights/v1")).toBe("open-weights/v1");
    expect(parseRoomSlugFromLocation("", "#room=mirror-01")).toBe("mirror-01");
    expect(parseRoomSlugFromLocation("?room=<script>bad</script>")).toBe("scriptbad/script");
    expect(parseRoomSlugFromLocation("", "#m=04010203")).toBeNull();
  });
});
