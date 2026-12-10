/**
 * Session projection plan. One decision for one frame.
 *
 * A plan names the live depth, which subtrees are a single portal, and which
 * ancestors sit on the shell. It refers to molecules by the steps they already
 * have. It carries no mint text, no author key, and no geometry.
 *
 * `open-chi` is the default: a linear `χn` overflow that reuses one period-2
 * alphabet becomes one portal per nest step. `shared-chi-fallback` is today's
 * viewer collapse (portal key = `B0:B1` of the immediate child) and is what
 * runs when `maxPortals` cannot hold the opened chain, or when no mediator is
 * consulted.
 */

export const DEFAULT_MAX_PORTALS = 32;
export const MAX_MAX_PORTALS = 256;

const CHI_LABEL = /^χ\d+$/;

export type FrameStep = {
  readonly B0: string;
  readonly B1: string;
  readonly label?: string;
};

export type FrameMint = {
  readonly bases: readonly FrameStep[];
};

export type ProjectionLens = {
  readonly modulus: string;
  readonly residue: string;
};

export type ProjectionPortal = {
  readonly key: string;
  readonly depth: number;
  readonly step: FrameStep;
  readonly descendantCount: number;
};

export type ProjectionPlan = {
  readonly version: 1;
  readonly policy: "open-chi" | "shared-chi-fallback";
  readonly liveDepth: number;
  readonly lens: ProjectionLens | null;
  readonly portals: readonly ProjectionPortal[];
  readonly shell: readonly ProjectionPortal[];
  readonly truncated: boolean;
};

export function clampMaxPortals(raw: unknown): number {
  if (raw === undefined || raw === null || raw === "") return DEFAULT_MAX_PORTALS;
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n) || n < 1) return DEFAULT_MAX_PORTALS;
  return Math.min(Math.floor(n), MAX_MAX_PORTALS);
}

function sameStep(a: FrameStep, b: FrameStep): boolean {
  if (a.B0 !== b.B0 || a.B1 !== b.B1) return false;
  if (a.label && b.label && a.label !== b.label) return false;
  return true;
}

function isPrefix(active: readonly FrameStep[], bases: readonly FrameStep[]): boolean {
  if (bases.length < active.length) return false;
  for (let i = 0; i < active.length; i++) {
    if (!sameStep(active[i]!, bases[i]!)) return false;
  }
  return true;
}

function portalKey(step: FrameStep, depth: number, openChi: boolean): string {
  if (openChi && step.label && CHI_LABEL.test(step.label)) {
    return `${step.B0}:${step.B1}#${step.label}@${depth}`;
  }
  return `${step.B0}:${step.B1}`;
}

/** χ run starting at `from`, sharing the first step's alphabet. Empty when the next step is not χ. */
function chiRun(bases: readonly FrameStep[], from: number): readonly FrameStep[] {
  const first = bases[from];
  if (!first?.label || !CHI_LABEL.test(first.label)) return [];
  const run: FrameStep[] = [first];
  for (let i = from + 1; i < bases.length; i++) {
    const step = bases[i]!;
    if (step.B0 !== first.B0 || step.B1 !== first.B1) break;
    if (!step.label || !CHI_LABEL.test(step.label)) break;
    run.push(step);
  }
  return run;
}

function collectPortals(
  active: readonly FrameStep[],
  mints: readonly FrameMint[],
  openChi: boolean,
): ProjectionPortal[] {
  const byKey = new Map<string, ProjectionPortal>();

  const add = (step: FrameStep, depth: number) => {
    const key = portalKey(step, depth, openChi);
    const prev = byKey.get(key);
    if (prev) {
      byKey.set(key, { ...prev, descendantCount: prev.descendantCount + 1 });
      return;
    }
    byKey.set(key, { key, depth, step, descendantCount: 1 });
  };

  for (const mint of mints) {
    if (!isPrefix(active, mint.bases) || mint.bases.length <= active.length) continue;
    const run = openChi ? chiRun(mint.bases, active.length) : [];
    if (run.length > 0) {
      for (let k = 0; k < run.length; k++) add(run[k]!, active.length + k);
      continue;
    }
    add(mint.bases[active.length]!, active.length);
  }

  return Array.from(byKey.values()).sort((a, b) => a.depth - b.depth || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

function shellOf(active: readonly FrameStep[]): ProjectionPortal[] {
  return active.map((step, depth) => ({
    key: `${step.B0}:${step.B1}`,
    depth,
    step,
    descendantCount: 0,
  }));
}

function capPortals(
  portals: readonly ProjectionPortal[],
  maxPortals: number,
): { readonly portals: readonly ProjectionPortal[]; readonly truncated: boolean } {
  if (portals.length <= maxPortals) return { portals, truncated: false };
  const ranked = [...portals].sort(
    (a, b) => b.descendantCount - a.descendantCount || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
  );
  return {
    portals: ranked.slice(0, maxPortals).sort((a, b) => a.depth - b.depth || (a.key < b.key ? -1 : 1)),
    truncated: true,
  };
}

export function projectFrame(input: {
  readonly activeBases: readonly FrameStep[];
  readonly mints: readonly FrameMint[];
  readonly maxPortals?: number;
  readonly lens?: ProjectionLens | null;
}): ProjectionPlan {
  const maxPortals = clampMaxPortals(input.maxPortals);
  const opened = collectPortals(input.activeBases, input.mints, true);
  const useOpen = opened.length <= maxPortals;
  const chosen = useOpen ? opened : collectPortals(input.activeBases, input.mints, false);
  const capped = capPortals(chosen, maxPortals);
  return {
    version: 1,
    policy: useOpen ? "open-chi" : "shared-chi-fallback",
    liveDepth: input.activeBases.length,
    lens: input.lens ?? null,
    portals: capped.portals,
    shell: shellOf(input.activeBases),
    truncated: capped.truncated,
  };
}
