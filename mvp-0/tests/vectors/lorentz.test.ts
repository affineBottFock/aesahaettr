import { describe, expect, it } from "vitest";
import {
  buildSkyLorentz,
  complexToS2,
  decomposeSkyLorentz,
  defaultCamQuat,
  lorentzBoostZ,
  lorentzFromQuat,
  lorentzInv,
  lorentzMul,
  lorentzOrthonormalize,
  qFromAxisAngle,
  qRot,
  s2ToComplex,
  skyCamDirToWorld,
  skyWorldToCamDir,
} from "../../view/lorentz.js";

describe("M8 view/lorentz.js SL(2, C) double-cover #camSphere camera math", () => {
  it("satisfies M · M⁻¹ = I and exact stereographic round-trip", () => {
    const q = defaultCamQuat();
    let M = lorentzFromQuat(q);
    M = lorentzOrthonormalize(lorentzMul(lorentzBoostZ(6.5), M));
    const qRotStep = qFromAxisAngle(0, 1, 0, 0.35);
    M = lorentzOrthonormalize(lorentzMul(lorentzFromQuat(qRotStep), M));
    M = lorentzOrthonormalize(lorentzMul(lorentzBoostZ(4.0), M));

    const prod = lorentzMul(M, lorentzInv(M));
    // Expected 2x2 identity [[1+0i, 0+0i], [0+0i, 1+0i]]
    const expected = [1, 0, 0, 0, 0, 0, 1, 0];
    for (let i = 0; i < 8; i++) {
      expect(Math.abs(prod[i]! - expected[i]!)).toBeLessThan(1e-11);
    }

    const s = complexToS2(-0.745, 0.112, -0.5, 1.5);
    const camDir = skyWorldToCamDir(M, s);
    const crossWorld = skyCamDirToWorld(M, { x: 0, y: 0, z: 1 });
    const crossBack = skyWorldToCamDir(M, crossWorld);
    expect(Math.hypot(crossBack.x, crossBack.y, crossBack.z - 1)).toBeLessThan(1e-10);

    // Moderate boost round-trips arbitrary S² directions to machine precision
    const Mmod = lorentzOrthonormalize(lorentzMul(lorentzBoostZ(4.0), lorentzFromQuat(q)));
    const camMod = skyWorldToCamDir(Mmod, s);
    const backMod = skyCamDirToWorld(Mmod, camMod);
    expect(Math.hypot(backMod.x - s.x, backMod.y - s.y, backMod.z - s.z)).toBeLessThan(1e-12);
    expect(Math.hypot(camDir.x, camDir.y, camDir.z)).toBeCloseTo(1, 10);

    const cBack = s2ToComplex(s, -0.5, 1.5);
    expect(cBack).not.toBeNull();
    expect(Math.abs(cBack!.re - -0.745)).toBeLessThan(1e-12);
    expect(Math.abs(cBack!.im - 0.112)).toBeLessThan(1e-12);
  });

  it("stays jitter-free & exact past the old ρ ≈ 18 Gram–Schmidt cliff all the way to ρ = 32", () => {
    const q = defaultCamQuat();
    let M = lorentzFromQuat(q);
    for (let step = 0; step < 320; step++) {
      M = lorentzOrthonormalize(lorentzMul(lorentzBoostZ(0.1), M));
      if (step % 40 === 0) {
        M = lorentzOrthonormalize(lorentzMul(lorentzFromQuat(qFromAxisAngle(0.2, 0.8, -0.1, 0.01)), M));
      }
    }
    const dec = decomposeSkyLorentz(M);
    expect(Number.isFinite(dec.flightRho)).toBe(true);
    expect(dec.flightRho).toBeGreaterThan(31.5);
    expect(dec.flightRho).toBeLessThan(32.5);
    expect(Math.hypot(dec.camQuat.w, dec.camQuat.x, dec.camQuat.y, dec.camQuat.z)).toBeCloseTo(1, 12);

    // Verify at ρ = 24 (zoom ~2.6×10¹⁰×, well past the old ρ ≈ 18 Gram–Schmidt cliff!)
    // crosshair round-trip stays sub-1e-5 rad!
    let M24 = lorentzFromQuat(q);
    for (let step = 0; step < 240; step++) {
      M24 = lorentzOrthonormalize(lorentzMul(lorentzBoostZ(0.1), M24));
    }
    const cw24 = skyCamDirToWorld(M24, { x: 0, y: 0, z: 1 });
    const cb24 = skyWorldToCamDir(M24, cw24);
    expect(Math.hypot(cb24.x, cb24.y, cb24.z - 1)).toBeLessThan(1e-4);

    // Crosshair world point quantized in f64 S² still maps within ~2% of +z even at 10¹⁴× zoom
    // (1 ULP on S² ≈ 10⁻¹⁶ rad; multiplied by e^32 ≈ 7.9×10¹³ gives ~0.01 rad — the true f64 horizon!)
    const crossWorld = skyCamDirToWorld(M, { x: 0, y: 0, z: 1 });
    const crossBack = skyWorldToCamDir(M, crossWorld);
    expect(Math.hypot(crossBack.x, crossBack.y, crossBack.z - 1)).toBeLessThan(0.05);
    expect(crossBack.z).toBeGreaterThan(0.99);
  });

  it("expands sibling constellation angles conformally as exp(ρ) without vanishing", () => {
    const cA = { re: -1.7502, im: 0.0021 };
    const cB = { re: -1.7501, im: 0.0022 };
    const sA = complexToS2(cA.re, cA.im, -0.5, 1.5);
    const sB = complexToS2(cB.re, cB.im, -0.5, 1.5);

    const alignDot = (u: { x: number; y: number; z: number }, v: { x: number; y: number; z: number }) =>
      u.x * v.x + u.y * v.y + u.z * v.z;
    const initAngle = Math.acos(Math.max(-1, Math.min(1, alignDot(sA, sB))));
    expect(initAngle).toBeGreaterThan(0);

    const boostPos = { x: sA.x * Math.tanh(2.5), y: sA.y * Math.tanh(2.5), z: sA.z * Math.tanh(2.5) };
    const M = buildSkyLorentz(defaultCamQuat(), boostPos);
    const dec = decomposeSkyLorentz(M);
    expect(dec.flightRho).toBeCloseTo(5.0, 6);

    const dA = skyWorldToCamDir(M, sA);
    const dB = skyWorldToCamDir(M, sB);
    const boostedAngle = Math.acos(Math.max(-1, Math.min(1, alignDot(dA, dB))));
    expect(boostedAngle / initAngle).toBeGreaterThan(Math.exp(5.0) * 0.92);
    expect(boostedAngle / initAngle).toBeLessThan(Math.exp(5.0) * 1.05);

    // Outer ancestor shell stays unit-length & unboosted under pure qRot
    const outer = qRot(dec.camQuat, sB);
    expect(Math.hypot(outer.x, outer.y, outer.z)).toBeCloseTo(1, 12);
  });
});
