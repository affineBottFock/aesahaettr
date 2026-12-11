import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AesaNodeApi } from "../../api/index.ts";
import { centerFromLavaurs, modelLeafFromBytes } from "../../core/address/index.ts";
import {
  type KrawczykCertificate,
  certifyCenterKrawczyk,
  certifyMisiurewiczKrawczyk,
  ciBox,
  ciMul,
  ciPoint,
  ciSqr,
  evaluateKrawczykStep,
  evalCenterIntervalJet,
  iAdd,
  iDiv,
  iMul,
  iPoint,
  iSqr,
  iSub,
  landAddress,
  nextDown,
  nextUp,
  proveExactPeriodOnBox,
  solveCenter,
  solveMisiurewicz,
  verifyKrawczykCertificate,
} from "../../numerics/index.ts";
import { WitnessDagStore } from "../../storage/index.ts";

describe("Track 1 — True Interval-Arithmetic Krawczyk Root Certification", () => {
  it("enforces exact IEEE-754 directed ULP stepping and outward-rounded interval soundness", () => {
    // 0 transitions to signed minimum subnormals
    const posSub = nextUp(0);
    const negSub = nextDown(0);
    expect(posSub).toBeGreaterThan(0);
    expect(negSub).toBeLessThan(0);
    expect(nextDown(posSub)).toBe(0);
    expect(nextUp(negSub)).toBe(0);

    // Adjacent normal floats step by exactly 1 ULP
    expect(nextUp(1)).toBe(1 + Number.EPSILON);
    expect(nextDown(1)).toBe(1 - Number.EPSILON / 2);
    expect(nextUp(-1)).toBe(-1 + Number.EPSILON / 2);
    expect(nextDown(-1)).toBe(-1 - Number.EPSILON);

    // Infinity / NaN edge cases
    expect(nextUp(Number.POSITIVE_INFINITY)).toBe(Number.POSITIVE_INFINITY);
    expect(nextDown(Number.NEGATIVE_INFINITY)).toBe(Number.NEGATIVE_INFINITY);
    expect(nextUp(Number.NEGATIVE_INFINITY)).toBe(-Number.MAX_VALUE);
    expect(nextDown(Number.POSITIVE_INFINITY)).toBe(Number.MAX_VALUE);
    expect(Number.isNaN(nextUp(Number.NaN))).toBe(true);
    expect(Number.isNaN(nextDown(Number.NaN))).toBe(true);

    // Classic non-representable rational: 1/3 must lie strictly inside iDiv([1,1], [3,3])
    const oneThird = iDiv(iPoint(1), iPoint(3));
    expect(oneThird.lo).toBeLessThan(1 / 3);
    expect(oneThird.hi).toBeGreaterThan(1 / 3);
    const threeTimes = iMul(oneThird, iPoint(3));
    expect(threeTimes.lo).toBeLessThan(1);
    expect(threeTimes.hi).toBeGreaterThan(1);

    // IEEE-754 float(0.1) + float(0.2) = nextUp(0.3) = 0.30000000000000004 > 0.3,
    // so outward-rounded iAdd([float(0.1)], [float(0.2)]) spans [0.3, nextUp(0.30000000000000004)]
    // and rigorously encloses the exact sum float(0.1) + float(0.2) AND float(0.3)!
    const sum = iAdd(iPoint(0.1), iPoint(0.2));
    expect(sum.lo).toBeLessThanOrEqual(0.3);
    expect(sum.hi).toBeGreaterThan(0.1 + 0.2);
    expect(sum.lo).toBeLessThan(0.1 + 0.2);

    // iSqr exploits x^2 >= 0 when 0 ∈ interval
    const sq = iSqr({ lo: -2, hi: 3 });
    expect(sq.lo).toBe(0);
    expect(sq.hi).toBeGreaterThan(9);

    // Complex squaring encloses (1+2i)^2 = -3 + 4i
    const csq = ciSqr(ciPoint({ re: 1, im: 2 }));
    expect(csq.re.lo).toBeLessThanOrEqual(-3);
    expect(csq.re.hi).toBeGreaterThanOrEqual(-3);
    expect(csq.im.lo).toBeLessThanOrEqual(4);
    expect(csq.im.hi).toBeGreaterThanOrEqual(4);

    // Sub and Mul enclosure sanity
    const diff = iSub(iPoint(1), iPoint(0.9999999999999999));
    expect(diff.lo).toBeLessThanOrEqual(1 - 0.9999999999999999);
    expect(diff.hi).toBeGreaterThanOrEqual(1 - 0.9999999999999999);
    const cm = ciMul(ciPoint({ re: 2, im: -3 }), ciPoint({ re: -1, im: 5 }));
    // (2 - 3i)(-1 + 5i) = (-2 + 15) + i(10 + 3) = 13 + 13i
    expect(cm.re.lo).toBeLessThanOrEqual(13);
    expect(cm.re.hi).toBeGreaterThanOrEqual(13);
    expect(cm.im.lo).toBeLessThanOrEqual(13);
    expect(cm.im.hi).toBeGreaterThanOrEqual(13);
  });

  it("rigorously certifies hyperbolic centers across periods 1..7 with exact-period non-divisibility proofs", () => {
    const knownCenters: ReadonlyArray<{
      readonly name: string;
      readonly period: number;
      readonly guess: { re: number; im: number };
      readonly exact?: { re: number; im: number };
    }> = [
      { name: "main cardioid (p=1)", period: 1, guess: { re: 0, im: 0 }, exact: { re: 0, im: 0 } },
      { name: "period-2 bulb", period: 2, guess: { re: -1.01, im: 0.01 }, exact: { re: -1, im: 0 } },
      { name: "airplane minibrot (p=3)", period: 3, guess: { re: -1.755, im: 0.0 } },
      { name: "Douady rabbit (p=3)", period: 3, guess: { re: -0.12, im: 0.74 } },
      { name: "period-4 real minibrot", period: 4, guess: { re: -1.9408, im: 0.0 } },
      { name: "period-4 basilica bulb", period: 4, guess: { re: -1.31, im: 0.0 } },
      { name: "period-5 real minibrot", period: 5, guess: { re: -1.6254, im: 0.0 } },
      { name: "period-6 bulb", period: 6, guess: { re: -1.7729, im: 0.0 } },
      { name: "period-7 minibrot", period: 7, guess: { re: -1.5748, im: 0.0 } },
    ];

    for (const item of knownCenters) {
      const solved = solveCenter(item.period, item.guess);
      expect(solved.converged, item.name).toBe(true);
      expect(solved.krawczyk, item.name).not.toBeNull();

      const cert = solved.krawczyk!;
      expect(cert.method).toBe("interval-krawczyk-v1");
      expect(cert.kind).toBe("center");
      expect(cert.period).toBe(item.period);
      expect(cert.verified).toBe(true);
      expect(cert.exactPeriodProven).toBe(true);
      expect(cert.contractionBound).toBeLessThan(1);
      expect(cert.rigorousRadius).toBeGreaterThan(0);
      expect(cert.rigorousRadius).toBeLessThan(1e-11);

      // Independent verifier must pass from scratch
      const check = verifyKrawczykCertificate(cert);
      expect(check.ok, `${item.name}: ${check.reason ?? ""}`).toBe(true);

      // Known exact roots must lie inside the proven K(B) box!
      if (item.exact) {
        expect(item.exact.re).toBeGreaterThanOrEqual(cert.krawczykBox.re.lo);
        expect(item.exact.re).toBeLessThanOrEqual(cert.krawczykBox.re.hi);
        expect(item.exact.im).toBeGreaterThanOrEqual(cert.krawczykBox.im.lo);
        expect(item.exact.im).toBeLessThanOrEqual(cert.krawczykBox.im.hi);
      }
    }
  });

  it("rigorously certifies Misiurewicz points (tip c=-2, dendrite c=i, and landed dyadic leaves)", () => {
    // c = -2 has exact critical orbit 0 -> -2 -> 2 -> 2 (m=2, p=1)
    const tip = solveMisiurewicz(2, 1, { re: -1.999, im: 0.001 });
    expect(tip.converged).toBe(true);
    expect(tip.krawczyk).not.toBeNull();
    expect(tip.krawczyk!.krawczykBox.re.lo).toBeLessThanOrEqual(-2);
    expect(tip.krawczyk!.krawczykBox.re.hi).toBeGreaterThanOrEqual(-2);
    expect(tip.krawczyk!.krawczykBox.im.lo).toBeLessThanOrEqual(0);
    expect(tip.krawczyk!.krawczykBox.im.hi).toBeGreaterThanOrEqual(0);
    expect(verifyKrawczykCertificate(tip.krawczyk!).ok).toBe(true);

    // c = i has critical orbit 0 -> i -> -1+i -> -i -> -1+i (m=2, p=2)
    const dendrite = solveMisiurewicz(2, 2, { re: 0.01, im: 0.99 });
    expect(dendrite.converged).toBe(true);
    expect(dendrite.krawczyk).not.toBeNull();
    expect(dendrite.krawczyk!.krawczykBox.re.lo).toBeLessThanOrEqual(0);
    expect(dendrite.krawczyk!.krawczykBox.re.hi).toBeGreaterThanOrEqual(0);
    expect(dendrite.krawczyk!.krawczykBox.im.lo).toBeLessThanOrEqual(1);
    expect(dendrite.krawczyk!.krawczykBox.im.hi).toBeGreaterThanOrEqual(1);
    expect(verifyKrawczykCertificate(dendrite.krawczyk!).ok).toBe(true);

    // End-to-end landAddress for both a Lavaurs center and a dyadic leaf carries a valid certificate
    const landedCenter = landAddress(centerFromLavaurs(2, 0));
    expect(landedCenter.krawczyk).not.toBeNull();
    expect(verifyKrawczykCertificate(landedCenter.krawczyk!).ok).toBe(true);

    const landedLeaf = landAddress(modelLeafFromBytes(new TextEncoder().encode("A")));
    expect(landedLeaf.krawczyk).not.toBeNull();
    expect(verifyKrawczykCertificate(landedLeaf.krawczyk!).ok).toBe(true);
  });

  it("rejects non-roots, sub-period impostors, multi-root boxes, and tampered certificates", () => {
    // 1. Non-root point (c = 0.5 is far from any period-3 center) must fail certification
    expect(certifyCenterKrawczyk({ re: 0.5, im: 0.5 }, 3)).toBeNull();

    // 2. Sub-period impostor: c = 0 satisfies f_c^2(0) = 0, but its exact period is 1, not 2!
    //    proveExactPeriodOnBox must reject any box around 0 for period = 2.
    expect(proveExactPeriodOnBox(ciBox({ re: 0, im: 0 }, 1e-10), 2)).toBe(false);
    expect(certifyCenterKrawczyk({ re: 0, im: 0 }, 2)).toBeNull();

    // 3. Overly wide box containing TWO roots of f_c^2(0) = c^2 + c (both c = 0 and c = -1)
    //    must NEVER pass K(B) ⊂ int(B) with contraction < 1!
    const hugeBox = ciBox({ re: -0.5, im: 0 }, 1.2);
    const hugeStep = evaluateKrawczykStep(hugeBox, { re: -0.5, im: 0 }, (b) =>
      evalCenterIntervalJet(b, 2),
    );
    expect(hugeStep === null || !hugeStep.inside || hugeStep.contractionBound >= 1).toBe(true);

    // 4. Independent verifier rejects tampered certificates
    const validCert = certifyCenterKrawczyk({ re: -1, im: 0 }, 2)!;
    expect(validCert).not.toBeNull();
    expect(verifyKrawczykCertificate(validCert).ok).toBe(true);

    // 4a. Shift box away from the root
    const shiftedCert: KrawczykCertificate = {
      ...validCert,
      box: ciBox({ re: -0.9, im: 0 }, 1e-8),
      expansionPoint: { re: -0.9, im: 0 },
    };
    expect(verifyKrawczykCertificate(shiftedCert).ok).toBe(false);

    // 4b. Claim a tighter krawczykBox than K(B) actually warrants
    const shrunkCert: KrawczykCertificate = {
      ...validCert,
      krawczykBox: ciBox({ re: -1, im: 0 }, 0),
    };
    expect(verifyKrawczykCertificate(shrunkCert).ok).toBe(false);

    // 4c. Claim an impossibly small rigorousRadius
    const fakeRadiusCert: KrawczykCertificate = {
      ...validCert,
      rigorousRadius: validCert.rigorousRadius * 0.01,
    };
    expect(verifyKrawczykCertificate(fakeRadiusCert).ok).toBe(false);

    // 4d. Misiurewicz non-root fails
    expect(certifyMisiurewiczKrawczyk({ re: 0.3, im: -0.2 }, 2, 1)).toBeNull();
  });

  it("exposes rigorous certification & independent verification through AesaNodeApi and JSON-RPC", async () => {
    const dir = mkdtempSync(join(tmpdir(), "aesa-krawczyk-"));
    try {
      const store = new WitnessDagStore({ storeDir: dir });
      const api = new AesaNodeApi(store);

      // Solve + certify a Lavaurs period-3 airplane center ("011" / "100")
      const solved = api.certifyLandmark({ center: { B0: "011", B1: "100" } });
      expect(solved.ok).toBe(true);
      expect(solved.certificate).not.toBeNull();
      expect(solved.verification?.ok).toBe(true);

      // Re-verify the certificate via JSON-RPC `aesa.certify`
      const rpc = await api.handleJsonRpc({
        jsonrpc: "2.0",
        id: 42,
        method: "aesa.certify",
        params: { certificate: solved.certificate },
      });
      const result = rpc["result"] as { ok: boolean; mode: string };
      expect(result.ok).toBe(true);
      expect(result.mode).toBe("verify");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
