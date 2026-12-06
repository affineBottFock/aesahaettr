import type { Rational } from "../core/word/index.ts";

export type LegacyDelta = { readonly num: bigint; readonly bits: number };
export declare const ZERO_DELTA: LegacyDelta;
export declare function normalizeDelta(num: bigint, bits: number): LegacyDelta;

export type InvertLinearResult = {
  n: bigint;
  prime: bigint;
  ticksScanned: number;
};
export type InvertAPResult = {
  prime: bigint;
  n: bigint | null;
  primalityTests: number;
  residue: bigint;
  step: bigint;
};
export type PhiCandidate = {
  id: string;
  label: string;
  shortLabel: string;
  color: string;
  supportsDeltaNatively: boolean;
  note: string;
  cellIndex(n: bigint, prime: bigint, L: number, delta?: LegacyDelta): bigint;
  approxAngle(n: bigint, prime: bigint, delta?: LegacyDelta): number;
  findNear(
    targetPrefix: string,
    L: number,
    startN: bigint,
    maxTicks: number,
    delta?: LegacyDelta,
  ): InvertLinearResult | null;
  findNearAP?(
    targetPrefix: string,
    L: number,
    startN: bigint,
    maxTests?: number,
    delta?: LegacyDelta,
  ): InvertAPResult | null;
};

export declare const PHI_CANDIDATES: readonly PhiCandidate[];
export declare function getCandidate(id: string): PhiCandidate;
export declare function bigintSqrt(n: bigint): bigint;
export declare function isPrimeBigInt(n: bigint): boolean;
export declare function reverseLowBits(val: bigint, bits: number): bigint;
export declare function prefixToIndex(prefix: string): bigint;
export declare function weylCellIndex(prime: bigint, cellBits: number, delta?: LegacyDelta): bigint;
export declare function bitrevCellIndex(prime: bigint, cellBits: number, delta?: LegacyDelta): bigint;
export declare function bitrevInvertAP(
  targetIndex: bigint,
  cellBits: number,
  startN: bigint,
  maxPrimalityTests?: number,
  delta?: LegacyDelta,
): InvertAPResult | null;
export declare function primeOrdinalLookup(prime: bigint, hintStartN?: bigint): bigint | null;
export declare function fareyRational(prime: bigint): Rational;
export declare function fareyCellIndex(prime: bigint, cellBits: number, delta?: LegacyDelta): bigint;
