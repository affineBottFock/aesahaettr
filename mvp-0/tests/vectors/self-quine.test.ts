import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ROOT_TIMELINE } from "../../core/time/index.ts";
import { addressFromModelWord } from '../../core/address/index.ts';
import { createMint } from '../../core/record/index.ts';
import { PERIOD2_ALPHABET } from '../../core/tuning/index.ts';
import { wordFromBitString } from '../../core/word/index.ts';
import { inferQuineLabels } from '../../view/scene.ts';
import { WitnessDagStore, exportCarV1, importCarV1 } from "../../storage/index.ts";
import { loadLazyFrame } from "../../view/frame-loader.ts";
import {
  mintSourceTreeQuine,
  recomposeQuineFromWires,
  type SourceFileEntry,
} from "../../userland/self-quine.ts";

function sha256Hex(buf: Uint8Array | string): string {
  return createHash("sha256").update(buf).digest("hex");
}

describe("Pillar 5: Self-Hosting Source Quine (CAR v1 round-trip + byte-identical SHA-256)", () => {
  it('skips non-byte leaves when recovering optional quine labels', () => {
    const place = addressFromModelWord('tuned-leaf', wordFromBitString(2, 1, '110'), [PERIOD2_ALPHABET]);
    expect(inferQuineLabels([{ mint: createMint({ place, p: 1009n }) }]).size).toBe(0);
  });

  it("mints real core/ TypeScript modules under one root minibrot, exports CAR v1, re-imports cold, and recomposes byte-for-byte identically", () => {
    const coreRoot = resolve(import.meta.dirname, "../../core");
    const sampleRelPaths = [
      "core/index.ts",
      "core/time/index.ts",
      "core/tuning/index.ts",
      "core/codec/index.ts",
    ];
    const files: SourceFileEntry[] = sampleRelPaths.map((relPath) => {
      const full = join(coreRoot, relPath.slice("core/".length));
      const raw = readFileSync(full);
      return {
        relPath,
        content: raw.toString("utf8"),
        sha256Hex: sha256Hex(raw),
        byteLength: raw.byteLength,
      };
    });

    const quine = mintSourceTreeQuine({
      files,
      rootLabel: "aesahaettr",
      timeline: ROOT_TIMELINE,
      pStart: 1009n,
      searchCellBits: 6,
      maxChunkBytes: 512,
    });

    expect(quine.files.length).toBe(files.length);
    // Every file must have a distinct child minibrot (B0:B1) step under root!
    const childKeys = new Set(
      quine.files.map((f) => {
        const tip = f.baseSteps[1]!;
        return `${tip.B0}:${tip.B1}`;
      }),
    );
    expect(childKeys.size).toBe(files.length);

    // Export into a standard IPLD CAR v1 and re-import into a completely empty WitnessDagStore
    const tmpA = mkdtempSync(join(tmpdir(), "aesa-quine-test-a-"));
    const tmpB = mkdtempSync(join(tmpdir(), "aesa-quine-test-b-"));
    try {
      const storeA = new WitnessDagStore({ storeDir: tmpA });
      storeA.switchWorkspace("commons");
      const mintCIDs = quine.allMints.map(
        (m) =>
          storeA.putMint(m.wire, {
            label: m.label,
            containerLabel: m.containerLabel,
            timelineModulus: m.timelineModulus,
            timelineResidue: m.timelineResidue,
            baseLabels: [...m.baseLabels],
          }).cid,
      );
      const snap = storeA.appendSnapshot({
        trigger: "checkpoint",
        mintCIDs,
        note: "Self-hosting quine test",
      });
      const car = exportCarV1(storeA, { roots: [snap.cid], includeMedia: false });

      // Cold import with ZERO out-of-band metadata
      const storeB = new WitnessDagStore({ storeDir: tmpB });
      storeB.switchWorkspace("commons");
      const imp = importCarV1(storeB, car.carBytes, { workspace: "commons", pinCausal: true });
      expect(imp.importedMints).toBe(quine.allMints.length);

      // Frame projection recovers both root and child file labels straight from the wire manifest
      const rootFrame = loadLazyFrame(storeB, { activeBases: [], timeline: ROOT_TIMELINE });
      expect(rootFrame.portals.map((p) => p.fullLabel)).toContain("aesahaettr");
      const childFrame = loadLazyFrame(storeB, {
        activeBases: [rootFrame.portals[0]!.step],
        timeline: ROOT_TIMELINE,
      });
      for (const orig of files) {
        expect(childFrame.portals.map((p) => p.fullLabel)).toContain(orig.relPath);
      }

      // Recompose strictly from raw v4 wire bytes (in scrambled reverse order to prove prime p ordering!)
      const wireRecords = storeB
        .collectReachableMints()
        .reverse()
        .map((r) => ({ wire: r.wireBytes }));
      const recomposed = recomposeQuineFromWires({
        records: wireRecords,
        rootLabel: "aesahaettr",
      });

      expect(recomposed.size).toBe(files.length);
      for (const orig of files) {
        const rec = recomposed.get(orig.relPath);
        expect(rec).toBeDefined();
        expect(rec!.content).toBe(orig.content);
        expect(sha256Hex(Buffer.from(rec!.content, "utf8"))).toBe(orig.sha256Hex);
      }
    } finally {
      rmSync(tmpA, { recursive: true, force: true });
      rmSync(tmpB, { recursive: true, force: true });
    }
  }, 20000);
});
