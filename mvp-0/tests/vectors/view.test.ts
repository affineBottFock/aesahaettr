import { describe, expect, it } from "vitest";
import {
  buildGrooveState,
  buildInitialShowcase,
  buildPerturbationTilePacket,
  describeContainerStack,
  findLocalMinibrotAtViewport,
  getLandmarkWakes,
  getPruferLensPresets,
  getTimelinePresets,
  mintAndLandPlace,
  mintSequenceAndLand,
} from "../../view/scene.ts";
import { createTimelineBall, inTimelineBall } from "../../core/time/index.ts";

describe("M7 view/ scene builder", () => {
  it("builds initial showcase with presets, Prüfer lenses, wakes, Φ v2 groove, and v4 landed molecules", () => {
    const init = buildInitialShowcase();
    expect(init.presets.length).toBeGreaterThanOrEqual(5);
    expect(init.lensPresets.length).toBeGreaterThanOrEqual(5);
    expect(getPruferLensPresets().length).toBe(init.lensPresets.length);
    expect(init.wakes.length).toBeGreaterThanOrEqual(5);
    expect(init.groove.loPath.length).toBeGreaterThan(2);
    expect(init.groove.hiPath.length).toBeGreaterThan(2);

    // If default showcase mints are populated, verify their Prüfer lenses & invariants
    if (init.mints.length > 0) {
      const alice = createTimelineBall(3n, 1n);
      const bob = createTimelineBall(5n, 2n);
      const aliceHits = init.mints.filter((m) => inTimelineBall(BigInt(m.p), alice));
      const bothHits = init.mints.filter(
        (m) => inTimelineBall(BigInt(m.p), alice) && inTimelineBall(BigInt(m.p), bob),
      );
      expect(aliceHits.length).toBeGreaterThanOrEqual(1);
      expect(bothHits.length).toBeGreaterThanOrEqual(1);
    }

    for (const m of init.mints) {
      expect(m.consistent).toBe(true);
      expect(Number.isFinite(m.c.re)).toBe(true);
      expect(Number.isFinite(m.c.im)).toBe(true);
      expect(m.wireBytes).toBeGreaterThan(0);
      expect(m.relativeWireBytes).toBeGreaterThan(0);
      expect(m.relativeWireBytes).toBeLessThanOrEqual(m.wireBytes);
      // Bulk Ball H³ point lies strictly inside unit ball B³
      const rBall = Math.hypot(m.ballPos.x, m.ballPos.y, m.ballPos.z);
      expect(rBall).toBeLessThan(1.0);
      expect(Number.isFinite(m.hopfPos.x)).toBe(true);
    }
  });

  it("supports cosmic-depth CRT AP-jump minting, exploded sequences, local minibrot anchoring, and perturbation tiles", () => {
    const presets = getTimelinePresets();
    expect(presets.some((p) => p.id === "p2-p3")).toBe(true);

    const groove = buildGrooveState({ presetId: "p2", p: 1009n, cellBits: 5 });
    expect(groove.angles[0]).toBeGreaterThan(1 / 3);
    expect(groove.angles[2]).toBeLessThan(2 / 3);
    expect(groove.perceptual.homeWake).toContain("p2");

    const alice = createTimelineBall(3n, 1n);
    const cosmic = mintAndLandPlace({
      presetId: "p2",
      timeline: alice,
      mode: "text",
      text: "Hi",
      pStart: 10n ** 26n,
      searchCellBits: 12,
    });
    expect(cosmic.consistent).toBe(true);
    expect(cosmic.withinBVRegime).toBe(true);
    expect(cosmic.matchedDepth).toBeGreaterThanOrEqual(12);
    expect(cosmic.decodedUtf8).toBe("Hi");
    expect(inTimelineBall(BigInt(cosmic.p), alice)).toBe(true);
    expect(getLandmarkWakes().length).toBeGreaterThan(0);

    // Exploded sequence mint on a Prüfer lens U(2, 5) inside P3 Airplane
    const bob = createTimelineBall(5n, 2n);
    const seq = mintSequenceAndLand({
      text: "abca",
      profile: "aesa-cut-v1-grapheme",
      timeline: bob,
      presetId: "p3-airplane",
      pStart: 3001n,
      searchCellBits: 6,
    });
    expect(seq.length).toBe(4);
    expect(seq.map((m) => m.decodedUtf8).join("")).toBe("abca");
    for (let i = 0; i < seq.length; i++) {
      expect(inTimelineBall(BigInt(seq[i]!.p), bob)).toBe(true);
      if (i > 0) {
        expect(BigInt(seq[i]!.p) > BigInt(seq[i - 1]!.p)).toBe(true);
      }
    }

    // Explode chars past per-base ceil → nest-rebase; full payload retained, 1 molecule/char
    const long = "あいうえおかきくけこ"; // 10 graphemes
    const nested = mintSequenceAndLand({
      text: long,
      chunkMode: "chars",
      charsPerBase: 4,
      presetId: "root",
      pStart: 5003n,
      searchCellBits: 6,
    });
    expect(nested.length).toBe(10);
    expect(nested.map((m) => m.decodedUtf8).join("")).toBe(long);
    expect(nested.slice(0, 4).every((m) => (m.baseSpecs || []).length === 0)).toBe(true);
    expect(nested.slice(4, 8).every((m) => (m.baseSpecs || []).length === 1)).toBe(true);
    expect(nested.slice(8).every((m) => (m.baseSpecs || []).length === 2)).toBe(true);
    expect(nested[4]!.baseSpecs[0]!.label).toBe("χ1");
    expect(nested[8]!.baseSpecs[1]!.label).toBe("χ2");

    // Find Local Minibrot Here near upper Seahorse/antenna boundary
    const hit = findLocalMinibrotAtViewport({ centerRe: -1.75, centerIm: 0.02, halfW: 0.15 });
    expect(hit).not.toBeNull();
    expect(hit!.found).toBe(true);
    expect(hit!.period).toBeGreaterThanOrEqual(2);

    // Container stack description + perturbation tile packet
    const desc = describeContainerStack([{ B0: hit!.B0, B1: hit!.B1 }]);
    expect(desc.depth).toBe(1);
    expect(desc.period).toBe(hit!.period);

    const tile = buildPerturbationTilePacket({
      centerRe: "-2",
      centerIm: "0",
      halfW: 1e-16,
      width: 32,
      height: 32,
      maxIter: 256,
    });
    expect(tile.width).toBe(32);
    expect(tile.height).toBe(32);
    expect(tile.smoothBase64.length).toBeGreaterThan(0);
  });
});
