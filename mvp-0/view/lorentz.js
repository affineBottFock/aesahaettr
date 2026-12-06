// Pure JS Quaternion, Poincaré Bulk Ball H³, and SL(2, C) Double-Cover Spinor Sky Camera
//
// Because PSL(2, C) ≅ SO⁺(3, 1) ≅ Isom⁺(H³), storing the #camSphere camera as its
// exact 2×2 complex spinor matrix M ∈ SL(2, C) (det(M) = 1) has HALF the exponential
// growth of a 4×4 SO⁺(3, 1) matrix (entries ~ e^{ρ/2} instead of e^{ρ}):
//   - Zero Minkowski Gram–Schmidt cancellation blowup at ρ ≈ 18!
//   - Exact normalization via a single complex square root: M <- M / √det(M).
//   - Exact polar decomposition M = U·B gives jitter-free camQuat (Orientation Cube)
//     and exact crosshair recovery all the way past ρ = 34 (zoom > 5×10¹⁴×, f64 limit!).

export function qNorm(q) {
  const n = Math.hypot(q.w, q.x, q.y, q.z) || 1;
  return { w: q.w / n, x: q.x / n, y: q.y / n, z: q.z / n };
}

export function qConj(q) {
  return { w: q.w, x: -q.x, y: -q.y, z: -q.z };
}

export function qFromAxisAngle(ax, ay, az, rad) {
  const n = Math.hypot(ax, ay, az) || 1;
  const h = rad * 0.5;
  const s = Math.sin(h);
  return qNorm({ w: Math.cos(h), x: (ax / n) * s, y: (ay / n) * s, z: (az / n) * s });
}

export function qMul(a, b) {
  return qNorm({
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
  });
}

export function qRot(q, v) {
  const tx = 2 * (q.y * v.z - q.z * v.y);
  const ty = 2 * (q.z * v.x - q.x * v.z);
  const tz = 2 * (q.x * v.y - q.y * v.x);
  return {
    x: v.x + q.w * tx + (q.y * tz - q.z * ty),
    y: v.y + q.w * ty + (q.z * tx - q.x * tz),
    z: v.z + q.w * tz + (q.x * ty - q.y * tx),
  };
}

export function qAlignFromTo(from, to) {
  const fn = Math.hypot(from.x, from.y, from.z) || 1;
  const tn = Math.hypot(to.x, to.y, to.z) || 1;
  const fx = from.x / fn, fy = from.y / fn, fz = from.z / fn;
  const tx = to.x / tn, ty = to.y / tn, tz = to.z / tn;
  const dot = fx * tx + fy * ty + fz * tz;
  if (dot > 0.999999) return { w: 1, x: 0, y: 0, z: 0 };
  if (dot < -0.999999) return qFromAxisAngle(0, 1, 0, Math.PI);
  const cx = fy * tz - fz * ty;
  const cy = fz * tx - fx * tz;
  const cz = fx * ty - fy * tx;
  return qNorm({ w: 1 + dot, x: cx, y: cy, z: cz });
}

export function quatLookAt(worldFwd, worldUp) {
  const zAxis = vNormalize(worldFwd);
  let rx = worldUp.y * zAxis.z - worldUp.z * zAxis.y;
  let ry = worldUp.z * zAxis.x - worldUp.x * zAxis.z;
  let rz = worldUp.x * zAxis.y - worldUp.y * zAxis.x;
  let rn = Math.hypot(rx, ry, rz);
  if (rn < 1e-6) {
    const alt = Math.abs(zAxis.z) < 0.9 ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 };
    rx = alt.y * zAxis.z - alt.z * zAxis.y;
    ry = alt.z * zAxis.x - alt.x * zAxis.z;
    rz = alt.x * zAxis.y - alt.y * zAxis.x;
    rn = Math.hypot(rx, ry, rz) || 1;
  }
  const xAxis = { x: rx / rn, y: ry / rn, z: rz / rn };
  const yAxis = {
    x: zAxis.y * xAxis.z - zAxis.z * xAxis.y,
    y: zAxis.z * xAxis.x - zAxis.x * xAxis.z,
    z: zAxis.x * xAxis.y - zAxis.y * xAxis.x,
  };
  return mat3RowsToQuat(
    xAxis.x, xAxis.y, xAxis.z,
    yAxis.x, yAxis.y, yAxis.z,
    zAxis.x, zAxis.y, zAxis.z,
  );
}

export function mat3RowsToQuat(m00, m01, m02, m10, m11, m12, m20, m21, m22) {
  const tr = m00 + m11 + m22;
  let qw, qx, qy, qz;
  if (tr > 0) {
    const S = Math.sqrt(tr + 1.0) * 2;
    qw = 0.25 * S; qx = (m21 - m12) / S; qy = (m02 - m20) / S; qz = (m10 - m01) / S;
  } else if (m00 > m11 && m00 > m22) {
    const S = Math.sqrt(Math.max(1e-12, 1.0 + m00 - m11 - m22)) * 2;
    qw = (m21 - m12) / S; qx = 0.25 * S; qy = (m01 + m10) / S; qz = (m02 + m20) / S;
  } else if (m11 > m22) {
    const S = Math.sqrt(Math.max(1e-12, 1.0 + m11 - m00 - m22)) * 2;
    qw = (m02 - m20) / S; qx = (m01 + m10) / S; qy = 0.25 * S; qz = (m12 + m21) / S;
  } else {
    const S = Math.sqrt(Math.max(1e-12, 1.0 + m22 - m00 - m11)) * 2;
    qw = (m10 - m01) / S; qx = (m02 + m20) / S; qy = (m12 + m21) / S; qz = 0.25 * S;
  }
  return qNorm({ w: qw, x: qx, y: qy, z: qz });
}

export function defaultCamQuat() {
  // Maps Mandelbrot center (-1,0,0) -> (0,0,+1) forward & chiral North (0,0,+1) -> (0,+1,0) up
  const front = qMul(qFromAxisAngle(0, 0, 1, Math.PI / 2), qFromAxisAngle(0, 1, 0, Math.PI / 2));
  return qMul(qMul(qFromAxisAngle(1, 0, 0, 0.14), qFromAxisAngle(0, 1, 0, -0.18)), front);
}

// ---------------------------------------------------------------------------
// 3D Vectors & Poincaré Bulk Ball B³
// ---------------------------------------------------------------------------

export function vNorm(v) {
  return Math.hypot(v.x, v.y, v.z);
}

export function vScale(v, s) {
  return { x: v.x * s, y: v.y * s, z: v.z * s };
}

export function vNormalize(v) {
  const n = vNorm(v);
  return n > 1e-12 ? { x: v.x / n, y: v.y / n, z: v.z / n } : { x: -1, y: 0, z: 0 };
}

export function vDot(a, b) {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

export function mobiusAddB3(a, b) {
  const a2 = a.x * a.x + a.y * a.y + a.z * a.z;
  const b2 = b.x * b.x + b.y * b.y + b.z * b.z;
  const ab = a.x * b.x + a.y * b.y + a.z * b.z;
  const denom = 1 + 2 * ab + a2 * b2;
  if (Math.abs(denom) < 1e-12) return b;
  const ca = 1 + 2 * ab + b2;
  const cb = 1 - a2;
  return {
    x: (ca * a.x + cb * b.x) / denom,
    y: (ca * a.y + cb * b.y) / denom,
    z: (ca * a.z + cb * b.z) / denom,
  };
}

export function hypBoost(p, anchor) {
  return mobiusAddB3({ x: -anchor.x, y: -anchor.y, z: -anchor.z }, p);
}

// ---------------------------------------------------------------------------
// Stereographic C <-> S² & Hopf S³ -> R³
// ---------------------------------------------------------------------------

export function complexToS2(re, im, wrapCenterRe = -0.5, wrapRadius = 1.5) {
  const u = (re - wrapCenterRe) / wrapRadius;
  const v = im / wrapRadius;
  const r2 = u * u + v * v;
  const d = r2 + 1;
  return { x: (r2 - 1) / d, y: (2 * u) / d, z: (2 * v) / d };
}

export function s2ToComplex(p, wrapCenterRe = -0.5, wrapRadius = 1.5) {
  const n = vNorm(p);
  if (n < 1e-12) return { re: wrapCenterRe, im: 0 };
  const sx = p.x / n, sy = p.y / n, sz = p.z / n;
  const denom = 1 - sx;
  if (denom < 1e-4) return null;
  const u = sy / denom;
  const v = sz / denom;
  return { re: wrapCenterRe + u * wrapRadius, im: v * wrapRadius };
}

export function complexToLocalBall(re, im, wrapCenterRe, wrapRadius, baseR = 0.72, alt = 0, gp = 0) {
  const s = complexToS2(re, im, wrapCenterRe, wrapRadius);
  const baseAlt = 2 * Math.atanh(Math.min(0.96, baseR));
  const effAlt = Math.max(0.05, baseAlt + alt * 0.25 - gp * 0.85);
  const r = Math.min(0.985, Math.tanh(effAlt / 2));
  return vScale(s, r);
}

export function hopfLiftR3(s2, psi) {
  const n = Math.hypot(s2.x, s2.y, s2.z) || 1;
  const px = s2.x / n, py = s2.y / n, pz = s2.z / n;
  const cH = Math.sqrt(Math.max(0, (1 + pz) * 0.5));
  const sH = Math.sqrt(Math.max(0, (1 - pz) * 0.5));
  const phi = Math.atan2(py, px);
  const a1 = psi + phi * 0.5, a2 = psi - phi * 0.5;
  const qx = cH * Math.cos(a1), qy = cH * Math.sin(a1);
  const qz = sH * Math.cos(a2), qw = sH * Math.sin(a2);
  const denom = Math.max(0.12, 1 - qw);
  let x = qx / denom, y = qy / denom, z = qz / denom;
  const r = Math.hypot(x, y, z);
  if (r > 1e-12) {
    const scaled = (2 / Math.PI) * Math.atan(r * 0.55) * 1.45;
    x *= scaled / r; y *= scaled / r; z *= scaled / r;
  }
  return { x, y, z };
}

// ---------------------------------------------------------------------------
// Exact SL(2, C) Double-Cover Lorentz Sky Camera (PSL(2, C) ≅ SO⁺(3, 1))
//
// Stored as a flat 8-element array [ar, ai, br, bi, cr, ci, dr, di]
// representing M = [[a, b], [c, d]] ∈ SL(2, C) with det(M) = ad - bc = 1.
//
// Action on celestial sphere S²:
//   Each unit vector s ∈ S² lifts to a spinor u = (u0, u1) ∈ C² with
//     (u0, u1) = (1 + s.z, s.x + i·s.y)    for s.z >= 0
//     (u0, u1) = (s.x - i·s.y, 1 - s.z)    for s.z <  0
//   Then v = M · u maps back to S² via the Hopf map:
//     d_cam = (2 Re(v0* v1), 2 Im(v0* v1), |v0|² - |v1|²) / (|v0|² + |v1|²)
//
// Why SL(2, C) instead of 4×4 SO⁺(3, 1):
//   - Matrix entries grow only as exp(ρ/2) instead of exp(ρ).
//   - No Minkowski Gram–Schmidt cancellation (which exploded around ρ ≈ 18
//     when γ² ≈ 10¹⁶ lost all 53 bits of f64 precision).
//   - Normalization is simply M / √det(M), exact to machine epsilon at ρ = 34+.
// ---------------------------------------------------------------------------

export function lorentzIdentity() {
  return [1, 0, 0, 0, 0, 0, 1, 0];
}

export function lorentzMul(A, B) {
  return [
    (A[0] * B[0] - A[1] * B[1]) + (A[2] * B[4] - A[3] * B[5]),
    (A[0] * B[1] + A[1] * B[0]) + (A[2] * B[5] + A[3] * B[4]),
    (A[0] * B[2] - A[1] * B[3]) + (A[2] * B[6] - A[3] * B[7]),
    (A[0] * B[3] + A[1] * B[2]) + (A[2] * B[7] + A[3] * B[6]),
    (A[4] * B[0] - A[5] * B[1]) + (A[6] * B[4] - A[7] * B[5]),
    (A[4] * B[1] + A[5] * B[0]) + (A[6] * B[5] + A[7] * B[4]),
    (A[4] * B[2] - A[5] * B[3]) + (A[6] * B[6] - A[7] * B[7]),
    (A[4] * B[3] + A[5] * B[2]) + (A[6] * B[7] + A[7] * B[6]),
  ];
}

export function lorentzFromQuat(q) {
  const u = qNorm(q);
  // SU(2) element whose adjoint action on S² equals qRot(q, v) identically
  return [
    u.w, -u.z, -u.y, -u.x,
    u.y, -u.x,  u.w,  u.z,
  ];
}

export function lorentzBoostZ(stepRho) {
  const em = Math.exp(-stepRho * 0.5);
  const ep = Math.exp(stepRho * 0.5);
  return [em, 0, 0, 0, 0, 0, ep, 0];
}

export function lorentzInv(M) {
  // For det(M) = 1: [[a, b], [c, d]]⁻¹ = [[d, -b], [-c, a]]
  return [
     M[6],  M[7], -M[2], -M[3],
    -M[4], -M[5],  M[0],  M[1],
  ];
}

export function lorentzOrthonormalize(M) {
  // Enforce det(M) = 1 exactly via M / √det(M)
  const dr = (M[0] * M[6] - M[1] * M[7]) - (M[2] * M[4] - M[3] * M[5]);
  const di = (M[0] * M[7] + M[1] * M[6]) - (M[2] * M[5] + M[3] * M[4]);
  const r = Math.hypot(dr, di);
  if (!Number.isFinite(r) || r < 1e-300) return lorentzIdentity();
  const invMag = 1 / Math.sqrt(r);
  const halfAng = -0.5 * Math.atan2(di, dr);
  const cr = invMag * Math.cos(halfAng);
  const ci = invMag * Math.sin(halfAng);
  return [
    M[0] * cr - M[1] * ci, M[0] * ci + M[1] * cr,
    M[2] * cr - M[3] * ci, M[2] * ci + M[3] * cr,
    M[4] * cr - M[5] * ci, M[4] * ci + M[5] * cr,
    M[6] * cr - M[7] * ci, M[6] * ci + M[7] * cr,
  ];
}

export function buildSkyLorentz(quat = defaultCamQuat(), worldBoostPos = null) {
  let M = lorentzFromQuat(quat);
  if (worldBoostPos) {
    const r = vNorm(worldBoostPos);
    if (r > 1e-9) {
      const clamped = Math.min(0.999999999999, r);
      const rho = 2 * Math.atanh(clamped);
      const dx = worldBoostPos.x / r, dy = worldBoostPos.y / r, dz = worldBoostPos.z / r;
      // Hermitian SL(2, C) boost: B = cosh(ρ/2)·I - sinh(ρ/2)·(d · σ)
      const ch = Math.cosh(rho * 0.5);
      const sh = Math.sinh(rho * 0.5);
      const B = [
        ch - sh * dz,  0,        -sh * dx,  sh * dy,
        -sh * dx,     -sh * dy,   ch + sh * dz, 0,
      ];
      M = lorentzMul(M, B);
    }
  }
  return lorentzOrthonormalize(M);
}

function applySpinorS2(M, s) {
  let u0r, u0i, u1r, u1i;
  if (s.z >= 0) {
    u0r = 1 + s.z; u0i = 0; u1r = s.x; u1i = s.y;
  } else {
    u0r = s.x; u0i = -s.y; u1r = 1 - s.z; u1i = 0;
  }
  const v0r = (M[0] * u0r - M[1] * u0i) + (M[2] * u1r - M[3] * u1i);
  const v0i = (M[0] * u0i + M[1] * u0r) + (M[2] * u1i + M[3] * u1r);
  const v1r = (M[4] * u0r - M[5] * u0i) + (M[6] * u1r - M[7] * u1i);
  const v1i = (M[4] * u0i + M[5] * u0r) + (M[6] * u1i + M[7] * u1r);
  // Rescale by max component to avoid overflow/underflow even at extreme ρ
  const peak = Math.max(Math.abs(v0r), Math.abs(v0i), Math.abs(v1r), Math.abs(v1i));
  if (!Number.isFinite(peak) || peak < 1e-300) return { x: 0, y: 0, z: 1, doppler: 1 };
  const s0r = v0r / peak, s0i = v0i / peak, s1r = v1r / peak, s1i = v1i / peak;
  const n0 = s0r * s0r + s0i * s0i;
  const n1 = s1r * s1r + s1i * s1i;
  const denom = n0 + n1 || 1;
  const doppler = (peak * peak * denom) / (u0r * u0r + u0i * u0i + u1r * u1r + u1i * u1i || 1);
  return {
    x: (2 * (s0r * s1r + s0i * s1i)) / denom,
    y: (2 * (s0r * s1i - s0i * s1r)) / denom,
    z: (n0 - n1) / denom,
    doppler,
  };
}

export function skyWorldToCamDir(M, s) {
  return applySpinorS2(M, s);
}

export function skyCamDirToWorld(M, dCam) {
  const w = applySpinorS2(lorentzInv(M), dCam);
  return vNormalize({ x: w.x, y: w.y, z: w.z });
}

/**
 * Exact polar decomposition M = U · B with U ∈ SU(2) and B Hermitian positive-definite.
 * Uses Frobenius norm ½‖M‖_F² = cosh(ρ) and U ∝ M + (M†)⁻¹ — zero division by γ+1,
 * zero jitter on camQuat even at ρ > 30!
 */
export function decomposeSkyLorentz(M) {
  const f2 =
    M[0] * M[0] + M[1] * M[1] + M[2] * M[2] + M[3] * M[3] +
    M[4] * M[4] + M[5] * M[5] + M[6] * M[6] + M[7] * M[7];
  const coshRho = Math.max(1, 0.5 * f2);
  const rho = Math.acosh(coshRho);
  const flightRho = Number.isFinite(rho) ? rho : 0;

  // Direction of world boost from H = M†M = cosh(ρ)·I - sinh(ρ)·(u · σ)
  const h00 = M[0] * M[0] + M[1] * M[1] + M[4] * M[4] + M[5] * M[5];
  const h11 = M[2] * M[2] + M[3] * M[3] + M[6] * M[6] + M[7] * M[7];
  const h01r = (M[0] * M[2] + M[1] * M[3]) + (M[4] * M[6] + M[5] * M[7]);
  const h01i = (M[0] * M[3] - M[1] * M[2]) + (M[4] * M[7] - M[5] * M[6]);
  const ux = -2 * h01r;
  const uy =  2 * h01i;
  const uz = -(h00 - h11);
  const uNorm = Math.hypot(ux, uy, uz);

  let flightDir;
  let camPos;
  if (uNorm > 1e-12 && flightRho > 1e-7) {
    flightDir = { x: ux / uNorm, y: uy / uNorm, z: uz / uNorm };
    const r = Math.tanh(flightRho * 0.5);
    camPos = { x: flightDir.x * r, y: flightDir.y * r, z: flightDir.z * r };
  } else {
    flightDir = { x: -1, y: 0, z: 0 };
    camPos = { x: 0, y: 0, z: 0 };
  }

  // Exact SU(2) polar factor U ∝ M + (M†)⁻¹ = [[a + d*, b - c*], [c - b*, d + a*]]
  const u00r = M[0] + M[6], u00i = M[1] - M[7];
  const u01r = M[2] - M[4], u01i = M[3] + M[5];
  const un = Math.hypot(u00r, u00i, u01r, u01i);
  const camQuat = un > 1e-300
    ? qNorm({ w: u00r / un, x: -u01i / un, y: -u01r / un, z: -u00i / un })
    : defaultCamQuat();

  return { flightRho, flightDir, camPos, camQuat };
}
