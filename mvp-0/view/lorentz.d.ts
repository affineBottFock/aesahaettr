export interface Quat {
  w: number;
  x: number;
  y: number;
  z: number;
}
export interface Vec3 {
  x: number;
  y: number;
  z: number;
}
export interface CamDir extends Vec3 {
  doppler: number;
}

export function qNorm(q: Quat): Quat;
export function qConj(q: Quat): Quat;
export function qFromAxisAngle(ax: number, ay: number, az: number, rad: number): Quat;
export function qMul(a: Quat, b: Quat): Quat;
export function qRot(q: Quat, v: Vec3): Vec3;
export function qAlignFromTo(from: Vec3, to: Vec3): Quat;
export function quatLookAt(worldFwd: Vec3, worldUp: Vec3): Quat;
export function mat3RowsToQuat(
  m00: number, m01: number, m02: number,
  m10: number, m11: number, m12: number,
  m20: number, m21: number, m22: number,
): Quat;
export function defaultCamQuat(): Quat;

export function vNorm(v: Vec3): number;
export function vScale(v: Vec3, s: number): Vec3;
export function vNormalize(v: Vec3): Vec3;
export function vDot(a: Vec3, b: Vec3): number;
export function mobiusAddB3(a: Vec3, b: Vec3): Vec3;
export function hypBoost(p: Vec3, anchor: Vec3): Vec3;

export function complexToS2(re: number, im: number, wrapCenterRe?: number, wrapRadius?: number): Vec3;
export function s2ToComplex(p: Vec3, wrapCenterRe?: number, wrapRadius?: number): { re: number; im: number } | null;
export function complexToLocalBall(
  re: number, im: number, wrapCenterRe?: number, wrapRadius?: number,
  baseR?: number, alt?: number, gp?: number,
): Vec3;
export function hopfLiftR3(s2: Vec3, psi: number): Vec3;

export function lorentzIdentity(): number[];
export function lorentzMul(A: number[], B: number[]): number[];
export function lorentzFromQuat(q: Quat): number[];
export function lorentzBoostZ(stepRho: number): number[];
export function lorentzInv(L: number[]): number[];
export function lorentzOrthonormalize(L: number[]): number[];
export function buildSkyLorentz(quat?: Quat, worldBoostPos?: Vec3 | null): number[];
export function skyWorldToCamDir(L: number[], s: Vec3): CamDir;
export function skyCamDirToWorld(L: number[], dCam: Vec3): Vec3;
export function decomposeSkyLorentz(L: number[]): {
  flightRho: number;
  flightDir: Vec3;
  camPos: Vec3;
  camQuat: Quat;
};
