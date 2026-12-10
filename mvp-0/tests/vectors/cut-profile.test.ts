import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AesaNodeApi } from "../../api/service.ts";
import { isValidRootPair } from "../../core/combinatorics/index.ts";
import { inTimelineBall, createTimelineBall } from "../../core/time/index.ts";
import { WitnessDagStore, loadMediaContent } from "../../storage/index.ts";
import {
  BUILTIN_CUT_PROFILES,
  CUT_PROFILE_ATOM,
  CUT_PROFILE_DEFAULT,
  CUT_PROFILE_EXPLODE_LEGACY,
  CUT_PROFILE_GRAPHEME,
  CUT_PROFILE_GRAPHEME_BRANCHING,
  CUT_PROFILE_LINE,
  CUT_PROFILE_MEDIA,
  MAX_LEAF_BYTES,
  canonicalCutProfileJson,
  computeCutProfileCid,
  cutPayload,
  materializeMediaCut,
  type CutProfileV1,
} from "../../userland/cut.ts";
import { mintSequenceAndLand } from "../../view/scene.ts";

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((acc, p) => acc + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

describe("CutProfile v1 (#userLand deterministic lossless cutting)", () => {
  it("computes deterministic JCS cutProfileCid for every built-in profile", () => {
    const cids = new Set<string>();
    for (const profile of Object.values(BUILTIN_CUT_PROFILES)) {
      const cid1 = computeCutProfileCid(profile);
      const cid2 = computeCutProfileCid(JSON.parse(canonicalCutProfileJson(profile)) as CutProfileV1);
      expect(cid1).toBe(cid2);
      expect(cid1.startsWith("b")).toBe(true);
      cids.add(cid1);
    }
    expect(cids.size).toBe(Object.keys(BUILTIN_CUT_PROFILES).length);
  });

  it("canonical default (token + flat siblings) is lossless and has ZERO 48-chunk or 2400-char cliff", () => {
    // 120 distinct words (~1,000+ chars, well past old 48-chunk truncation)
    const words = Array.from({ length: 120 }, (_, i) => `tok${i}`);
    const payload = `  ${words.join("  \n")}  `;
    const plan = cutPayload({ payload });

    expect(plan.kind).toBe("mints");
    if (plan.kind !== "mints") throw new Error("expected mints");
    expect(plan.profile.id).toBe(CUT_PROFILE_DEFAULT.id);
    expect(plan.profile.unit).toBe("token");
    expect(plan.profile.nesting.strategy).toBe("none");
    expect(plan.pieces.length).toBeGreaterThanOrEqual(120);
    // Flat siblings: every piece stays in anchor base (depth 0 here)
    expect(plan.pieces.every((p) => p.bases.length === 0)).toBe(true);
    // Exact byte-for-byte reconstruction
    const reconstructed = new TextDecoder().decode(concatBytes(plan.pieces.map((p) => p.leafBytes)));
    expect(reconstructed).toBe(payload);
  });

  it("supports grapheme, line, and atom units with exact lossless reconstruction and wire-bound splitting", () => {
    // Grapheme (including multi-codepoint emoji & CJK)
    const gText = "a👨‍👩‍👧‍👦éあ";
    const gPlan = cutPayload({ payload: gText, profile: CUT_PROFILE_GRAPHEME });
    expect(gPlan.kind).toBe("mints");
    if (gPlan.kind !== "mints") throw new Error("expected mints");
    expect(gPlan.pieces.length).toBe(4);
    expect(gPlan.pieces.map((p) => p.text).join("")).toBe(gText);

    // Line (lossless with CRLF and LF mixed)
    const lText = "first line\nsecond line\r\nthird line";
    const lPlan = cutPayload({ payload: lText, profile: CUT_PROFILE_LINE });
    expect(lPlan.kind).toBe("mints");
    if (lPlan.kind !== "mints") throw new Error("expected mints");
    expect(lPlan.pieces.length).toBe(3);
    expect(lPlan.pieces.map((p) => p.text).join("")).toBe(lText);

    // Atom under wire limit -> 1 leaf; atom above 8,191 B -> split cleanly at wire bound, never truncated
    const smallAtom = cutPayload({ payload: "whole note in one leaf", profile: CUT_PROFILE_ATOM });
    expect(smallAtom.kind === "mints" && smallAtom.pieces.length === 1).toBe(true);

    const hugeText = "λ".repeat(5000); // 10,000 UTF-8 bytes > 8,191 B
    const hugeAtom = cutPayload({ payload: hugeText, profile: CUT_PROFILE_ATOM });
    expect(hugeAtom.kind).toBe("mints");
    if (hugeAtom.kind !== "mints") throw new Error("expected mints");
    expect(hugeAtom.pieces.length).toBe(2);
    expect(hugeAtom.pieces.every((p) => p.leafBytes.length <= MAX_LEAF_BYTES)).toBe(true);
    expect(hugeAtom.pieces.map((p) => p.text).join("")).toBe(hugeText);
  });

  it("supports sibling-batches branching over certified distinct Lavaurs pairs (logarithmic depth)", () => {
    const profile: CutProfileV1 = {
      ...CUT_PROFILE_GRAPHEME_BRANCHING,
      nesting: {
        ...CUT_PROFILE_GRAPHEME_BRANCHING.nesting,
        maxMintsPerBase: 2,
        branchFactor: 3,
      },
    };
    // 12 graphemes -> 6 batches (batch 0 at depth 0; batches 1..3 at depth 1; batches 4..5 at depth 2)
    const text = "abcdefghijkl";
    const plan = cutPayload({ payload: text, profile });
    expect(plan.kind).toBe("mints");
    if (plan.kind !== "mints") throw new Error("expected mints");
    expect(plan.pieces.length).toBe(12);
    expect(plan.pieces.map((p) => p.text).join("")).toBe(text);

    // Batch 0 stays in anchor (depth 0)
    expect(plan.pieces[0]!.bases.length).toBe(0);
    expect(plan.pieces[1]!.bases.length).toBe(0);

    // Batches 1, 2, 3 are DISTINCT sibling portals at depth 1
    const d1Keys = new Set([
      `${plan.pieces[2]!.bases[0]!.B0}:${plan.pieces[2]!.bases[0]!.B1}`,
      `${plan.pieces[4]!.bases[0]!.B0}:${plan.pieces[4]!.bases[0]!.B1}`,
      `${plan.pieces[6]!.bases[0]!.B0}:${plan.pieces[6]!.bases[0]!.B1}`,
    ]);
    expect(d1Keys.size).toBe(3);

    // Batches 4, 5 step into depth 2 (never linear depth 5)
    expect(plan.pieces[8]!.bases.length).toBe(2);
    expect(plan.pieces[10]!.bases.length).toBe(2);

    // Every generated base step is a certified Lavaurs root pair
    for (const piece of plan.pieces) {
      for (const b of piece.bases) {
        expect(isValidRootPair(b.B0, b.B1)).toBe(true);
      }
    }
  });

  it("preserves legacy linear-chi nesting when explicitly selected", () => {
    const profile: CutProfileV1 = {
      ...CUT_PROFILE_EXPLODE_LEGACY,
      nesting: {
        ...CUT_PROFILE_EXPLODE_LEGACY.nesting,
        maxMintsPerBase: 3,
      },
    };
    const plan = cutPayload({ payload: "1234567", profile });
    expect(plan.kind).toBe("mints");
    if (plan.kind !== "mints") throw new Error("expected mints");
    expect(plan.pieces[0]!.bases.length).toBe(0);
    expect(plan.pieces[3]!.bases.length).toBe(1);
    expect(plan.pieces[3]!.baseSteps[0]!.label).toBe("χ1");
    expect(plan.pieces[6]!.bases.length).toBe(2);
    expect(plan.pieces[6]!.baseSteps[1]!.label).toBe("χ2");
  });

  it("materializes media CutProfile into a Layer-1 MediaManifest + single 36-byte pointer leaf", () => {
    const dir = mkdtempSync(join(tmpdir(), "aesa-cut-media-"));
    try {
      const store = new WitnessDagStore({ storeDir: dir });
      const bytes = new Uint8Array(64 * 1024);
      for (let i = 0; i < bytes.length; i++) bytes[i] = i & 0xff;

      const plan = cutPayload({ payload: bytes, profile: CUT_PROFILE_MEDIA });
      expect(plan.kind).toBe("media");
      if (plan.kind !== "media") throw new Error("expected media");

      const mat = materializeMediaCut({
        store,
        plan,
        mimeType: "application/octet-stream",
        filename: "blob.bin",
      });
      expect(mat.piece.leafBytes.length).toBe(36);
      expect(new TextDecoder().decode(mat.piece.leafBytes.slice(0, 4))).toBe("AESA");

      const loaded = loadMediaContent(store, mat.manifestCid);
      expect(loaded).not.toBeNull();
      expect(loaded!.bytes).toEqual(bytes);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("integrates CutProfile v1 end-to-end through AesaNodeApi.mintCut and mintSequenceAndLand", () => {
    const dir = mkdtempSync(join(tmpdir(), "aesa-cut-api-"));
    try {
      const store = new WitnessDagStore({ storeDir: dir });
      const api = new AesaNodeApi(store);

      expect(api.cutProfiles().length).toBe(Object.keys(BUILTIN_CUT_PROFILES).length);

      const lens = createTimelineBall(3n, 1n);
      const phrase = "alpha beta gamma delta epsilon";
      const res = api.mintCut({
        text: phrase,
        modulus: lens.modulus,
        residue: lens.residue,
        pStart: 1009n,
        searchCellBits: 5,
      });
      expect(res.profileId).toBe(CUT_PROFILE_DEFAULT.id);
      expect(res.kind).toBe("mints");
      expect(res.manifestCid).toBeNull();
      expect(res.mints.length).toBe(5);
      expect(res.mints.map((m) => m.decodedUtf8).join("")).toBe(phrase);
      for (let i = 0; i < res.mints.length; i++) {
        expect(inTimelineBall(BigInt(res.mints[i]!.p), lens)).toBe(true);
        if (i > 0) expect(BigInt(res.mints[i]!.p) > BigInt(res.mints[i - 1]!.p)).toBe(true);
      }

      // Media cut via API
      const mediaRes = api.mintCut({
        text: "media-backed payload",
        profile: "aesa-cut-v1-media",
        filename: "note.txt",
        mimeType: "text/plain",
        pStart: 2003n,
        searchCellBits: 5,
      });
      expect(mediaRes.kind).toBe("media");
      expect(mediaRes.manifestCid).not.toBeNull();
      expect(mediaRes.mints.length).toBe(1);
      expect(mediaRes.mints[0]!.mediaManifestCid).toBe(mediaRes.manifestCid);

      // View helper mintSequenceAndLand with >48 tokens does NOT truncate
      const manyWords = Array.from({ length: 55 }, (_, i) => `w${i}`).join(" ");
      const landed = mintSequenceAndLand({
        text: manyWords,
        chunkMode: "words",
        pStart: 3001n,
        searchCellBits: 5,
      });
      expect(landed.length).toBe(55);
      expect(landed.map((m) => m.decodedUtf8).join("")).toBe(manyWords);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
