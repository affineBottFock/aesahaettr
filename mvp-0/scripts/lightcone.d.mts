import type { Alphabet } from "../core/tuning/index.ts";
import type { Rational, Word } from "../core/word/index.ts";
import type { LegacyDelta, PhiCandidate } from "./phi-candidates.mjs";

export type BranchPreset = {
  id: string;
  label: string;
  bases: readonly Alphabet[];
  wakeInterval: readonly [number, number];
};
export type WakeEntry = {
  id: string;
  period: number;
  pairIndex: number;
  loRat: Rational;
  hiRat: Rational;
  loWord: Word;
  hiWord: Word;
  loStr: string;
  hiStr: string;
  loFloat: number;
  hiFloat: number;
  width: number;
  internalAddress: string;
};
export type MacroCell = {
  candidateId: string;
  n: bigint;
  prime: bigint;
  L: number;
  cellIndex: bigint;
  modelPrefix: string;
  bases: readonly Alphabet[];
  lo: Word;
  hi: Word;
  seedTip: Word;
  loFloat: number;
  hiFloat: number;
  midFloat: number;
  modelLoFloat: number;
  modelHiFloat: number;
};
export type PerceptualMicro = {
  homeWake: WakeEntry | null;
  lowestContainedWake: WakeEntry | null;
  containedWakes: WakeEntry[];
  containingWakes: WakeEntry[];
  overlappingCount: number;
  midpointKneading: string;
  midpointInternalPeriods: number[];
};
export type ExactMicro = {
  totalMatchingBytes: number;
  examples: Array<{
    byte: number;
    label: string;
    angleFloat: number;
    mateCount: number;
    wireBytes: number;
    flatBits: number;
  }>;
};

export declare function buildBranchPresets(): BranchPreset[];
export declare function buildMacroCell(
  candidate: PhiCandidate,
  n: bigint,
  L: number,
  bases?: readonly Alphabet[],
  delta?: LegacyDelta,
): MacroCell;
export declare function buildWakeCatalog(maxPeriod?: number): WakeEntry[];
export declare function resolvePerceptualMicro(
  cell: MacroCell,
  wakeCatalog: WakeEntry[],
  kneadingLen?: number,
): PerceptualMicro;
export declare function resolveExactMicro(cell: MacroCell, maxExamples?: number): ExactMicro;
