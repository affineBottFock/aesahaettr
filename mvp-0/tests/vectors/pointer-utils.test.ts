import { describe, expect, it } from "vitest";
import {
  detectPointersInText,
  formatLocalFilePointer,
  isChecksumManifestFilename,
  isJsonManifestFilename,
  isMarkdownFilename,
  parseJsonArtifactManifest,
  parseMarkdownNote,
  parseRoomSlugFromLocation,
  parseSha256SumsManifest,
  recomposeMolecules,
  renderBaseDirectoryHtml,
  renderRecomposedDocumentHtml,
  sanitizeOpenHref,
  sha256HexClient,
  sha256HexPure,
} from "../../view/pointer-utils.js";

describe("Action Plan 7: Zero-Server Pointer, Checksum & ?room= Helpers", () => {
  it('keeps identically named portals distinct and escapes directory labels', () => {
    const branch = { fullLabel: 'A <branch>', descendantCount: 42, passingCount: 7 };
    const html = renderBaseDirectoryHtml([branch, branch], []);
    expect(html).toContain('data-doc-portal="0"');
    expect(html).toContain('data-doc-portal="1"');
    expect(html).toContain('A &lt;branch&gt;</span>7 →');
    expect(renderBaseDirectoryHtml([], [{ title: '<Book>' }])).toContain('data-doc-open="0"><span>&lt;Book&gt;');
    expect(renderBaseDirectoryHtml([], [])).toBe('');
  });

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

  it("extracts [[wikilinks]] with aliases/anchors as navigable pointers", () => {
    const ptrs = detectPointersInText(
      '"See [[Hopf S3#Fibers|Hopf Fibrations]] and [[Prüfer Lenses.md]]"',
    );
    expect(ptrs.map((p) => p.kind)).toEqual(["wikilink", "wikilink"]);
    expect(ptrs[0]?.wikilinkTarget).toBe("Hopf S3");
    expect(ptrs[0]?.displayLabel).toBe("Hopf Fibrations");
    expect(ptrs[1]?.wikilinkTarget).toBe("Prüfer Lenses");
  });

  it("parses Markdown / Obsidian notes (frontmatter, headings, pointers, bullets, [[wikilinks]]) into spatial stars", () => {
    const md = [
      "---",
      "title: Hyperbolic Sky Notes",
      "tags: [math, pkm]",
      "---",
      "# Hyperbolic Sky Notes",
      "",
      "## Key Mirrors",
      "- magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567",
      "- Related: [[Mandelbrot Renormalization|Renorm]] and [[Prufer Lens]]",
      "",
      "```ts",
      "// # Not a heading inside fenced code block",
      "const fake = '[[IgnoredInCode]]';",
      "```",
      "",
      "- Pure client-side IndexedDB + CAR v1 archive",
    ].join("\n");

    expect(isMarkdownFilename("vault/Hyperbolic.md")).toBe(true);
    expect(isMarkdownFilename("README.markdown")).toBe(true);
    expect(isMarkdownFilename("weights.gguf")).toBe(false);

    const parsed = parseMarkdownNote(md, "Hyperbolic.md");
    expect(parsed.baseLabel).toBe("Hyperbolic");
    expect(parsed.title).toBe("Hyperbolic Sky Notes");
    expect(parsed.wikilinks).toEqual(["Mandelbrot Renormalization", "Prufer Lens"]);
    expect(parsed.stars).toEqual([
      "# Hyperbolic Sky Notes",
      "## Key Mirrors",
      "- magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567",
      "- Related: [[Mandelbrot Renormalization|Renorm]] and [[Prufer Lens]]",
      "```ts",
      "// # Not a heading inside fenced code block",
      "const fake = '[[IgnoredInCode]]';",
      "```",
      "- Pure client-side IndexedDB + CAR v1 archive",
    ]);
  });

  it("recomposes molecules by ascending prime p into lossless Markdown or flowing text and sanitizes HTML", () => {
    // Out-of-order molecules simulating P2P arrival
    const hash = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
    const doc = recomposeMolecules([
      { id: "m3", p: "1021", label: `"- [x] Verify sha256:${hash}"`, wireBytes: 210 },
      { id: "m1", p: "1009", label: '"# Action Plan <script>alert(1)</script>"', wireBytes: 180 },
      { id: "m2", p: "1013", label: '"See [[Prufer Lens|Lenses]] & https://aesahaettr.com"', wireBytes: 195 },
    ]);
    expect(doc.mode).toBe("markdown");
    expect(doc.entries.map((e) => e.p)).toEqual(["1009", "1013", "1021"]);
    const html = renderRecomposedDocumentHtml(doc);
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain('data-doc-wikilink="Prufer Lens"');
    expect(html).toContain('data-doc-mint-id="m1"');
    expect(html).toContain('href="https://aesahaettr.com"');

    // Flowing grapheme stream recomposition
    const stream = recomposeMolecules([
      { id: "g3", p: "1019", label: '"!"' },
      { id: "g1", p: "1009", label: '"H"' },
      { id: "g2", p: "1013", label: '"i"' },
    ]);
    expect(stream.mode).toBe("stream");
    expect(stream.rawText).toBe("Hi!");
  });

  it("parses structured and flat JSON artifact manifests into verifiable pointer entries", () => {
    const h1 = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const h2 = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

    expect(isJsonManifestFilename("manifest.json")).toBe(true);
    expect(isJsonManifestFilename("notes.md")).toBe(false);

    const structured = parseJsonArtifactManifest(
      JSON.stringify({
        base: "OSS-Index-v1",
        items: [
          { name: "model-a.gguf", sha256: h1, size: 1024 },
          { name: "model-b.gguf", magnet: "magnet:?xt=urn:btih:abcdef0123456789abcdef0123456789abcdef01" },
          `sha256:${h2} raw-entry.bin`,
        ],
      }),
      "release.json",
    );
    expect(structured?.baseLabel).toBe("OSS-Index-v1");
    expect(structured?.entries).toEqual([
      `sha256:${h1} model-a.gguf (1024B)`,
      "magnet:?xt=urn:btih:abcdef0123456789abcdef0123456789abcdef01 model-b.gguf",
      `sha256:${h2} raw-entry.bin`,
    ]);

    const flat = parseJsonArtifactManifest(
      JSON.stringify({ "weights.bin": h1, "mirror.txt": "https://example.org/mirror.txt" }),
      "checksums.json",
    );
    expect(flat?.baseLabel).toBe("checksums");
    expect(flat?.entries).toEqual([
      `sha256:${h1} weights.bin`,
      "https://example.org/mirror.txt mirror.txt",
    ]);
  });
});
