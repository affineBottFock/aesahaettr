/**
 * Lazy frame loader for `#viewer` (`view/frame-loader.ts`).
 *
 * Cut 1 + Cut 2 of the action plan:
 *   - Lands ONLY the mints in the active `baseSpecs` frame (plus the child portal anchors
 *     the `ProjectionPlan` names). Deeper mints stay counts and a portal key — never ray-landed
 *     until the observer enters their portal!
 *   - Omits heavy `rayPaths` / `localRayPaths` from bulk init; rays are traced on demand for
 *     the single selected mint via `GET /api/mint/:cid/rays`.
 *   - Uses `projectFrame` (`session/projection.ts`) directly — the exact same policy (`open-chi`
 *     with `shared-chi-fallback` when `maxPortals` is exceeded) exposed by `GET /v1/frame`.
 *   - Accepts an optional `DisposableLandingCache` (sidecar directory beside `.aesa-store/`):
 *       * On a warm cache hit for `headCid`, builds the active `ProjectionPlan` and container
 *         summaries without reading 15,000 raw mint blocks from disk! Only the active frame's
 *         mints are fetched by CID, and their landed coords come straight from `coords.json`.
 *       * Delete the cache directory at any time and `loadLazyFrame` rebuilds everything from
 *         the immutable Layer-1 witness DAG.
 */

import { type Complex } from "../numerics/index.ts";
import { type TimelineBall, ROOT_TIMELINE, inTimelineBall } from "../core/time/index.ts";
import {
  type FrameStep,
  type ProjectionLens,
  type ProjectionPlan,
  type ProjectionPortal,
  clampMaxPortals,
  projectFrame,
} from "../session/projection.ts";
import { type WitnessDagStore, loadMediaManifest } from "../storage/index.ts";
import {
  type BasePairSpec,
  type LandedMintPacket,
  describeContainerStack,
  formatContainerLabel,
  inferQuineLabels,
  landPersistedMint,
  resolveStepLocalCenter,
  traceMintRays,
} from "./scene.ts";
import {
  type DisposableLandingCache,
  type HeadPrefixIndex,
  type IndexedContainerSummary,
  type IndexedMintEntry,
  NUMERICS_CACHE_VERSION,
} from "./landing-cache.ts";

export type PortalPreviewNode = {
  readonly label: string;
  readonly localCenter: Complex;
  readonly kind: "portal" | "star";
  readonly count?: number;
};

export type ViewerPortalEntry = {
  readonly key: string;
  readonly depth: number;
  readonly step: BasePairSpec;
  readonly fullLabel: string;
  readonly localCenter: Complex;
  readonly descendantCount: number;
  readonly passingCount: number;
  readonly populated: true;
  /** Exact container stack to enter when clicking or descending into this portal. */
  readonly childSpecs: readonly BasePairSpec[];
  /** Optional 1-depth-ahead preview children rendered live inside the transparent portal aperture. */
  readonly previewChildren?: readonly PortalPreviewNode[];
};

export type PopulatedContainerSummary = {
  readonly key: string;
  readonly label: string;
  readonly baseSpecs: readonly BasePairSpec[];
  readonly depth: number;
  readonly count: number;
  readonly fullBytes: number;
};

export const DEFAULT_MAX_ACTIVE_MINTS = 1024 as const;
export const HARD_MAX_ACTIVE_MINTS = 8192 as const;

export type LazyFrameResult = {
  readonly activeBases: readonly BasePairSpec[];
  readonly frame: ReturnType<typeof describeContainerStack>;
  readonly plan: ProjectionPlan;
  readonly portals: readonly ViewerPortalEntry[];
  readonly mints: readonly LandedMintPacket[];
  /** Total mints belonging directly to `activeBases` before pagination. */
  readonly totalActiveMints: number;
  /** Offset from the start of the active frame's mint list (0 = oldest, or tail page when unspecified). */
  readonly activeOffset: number;
  /** True when more mints exist in `activeBases` beyond this page. */
  readonly hasMoreActiveMints: boolean;
  readonly totalWorkspaceMints: number;
  readonly totalWorkspaceWireBytes: number;
  readonly containers: readonly PopulatedContainerSummary[];
};

function sameStep(
  a: { readonly B0: string; readonly B1: string; readonly label?: string },
  b: { readonly B0: string; readonly B1: string; readonly label?: string },
): boolean {
  if (a.B0 !== b.B0 || a.B1 !== b.B1) return false;
  if (a.label && b.label && a.label !== b.label) return false;
  return true;
}

function specsEqual(
  a: readonly { readonly B0: string; readonly B1: string; readonly label?: string }[],
  b: readonly { readonly B0: string; readonly B1: string; readonly label?: string }[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!sameStep(a[i]!, b[i]!)) return false;
  }
  return true;
}

function isPrefix(
  prefix: readonly { readonly B0: string; readonly B1: string; readonly label?: string }[],
  full: readonly { readonly B0: string; readonly B1: string; readonly label?: string }[],
): boolean {
  if (full.length < prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (!sameStep(prefix[i]!, full[i]!)) return false;
  }
  return true;
}

function containerKey(
  specs: readonly { readonly B0: string; readonly B1: string; readonly label?: string }[],
): string {
  if (specs.length === 0) return "ROOT";
  return specs.map((s) => `${s.B0}:${s.B1}${s.label ? `#${s.label}` : ""}`).join("/");
}

const CHI_LABEL = /^χ\d+$/;

function portalKeyForStep(step: FrameStep, depth: number, openChi: boolean): string {
  if (openChi && step.label && CHI_LABEL.test(step.label)) {
    return `${step.B0}:${step.B1}#${step.label}@${depth}`;
  }
  return `${step.B0}:${step.B1}`;
}

/** Build a fresh `HeadPrefixIndex` by scanning reachable mints from `store` for `headCid`. */
function buildHeadPrefixIndex(
  store: WitnessDagStore,
  headCid: string,
): {
  readonly index: HeadPrefixIndex;
  readonly wireByCid: Map<string, Uint8Array>;
} {
  const storedMints = store.collectReachableMints(headCid);
  const wireByCid = new Map<string, Uint8Array>();
  const mintEntries: IndexedMintEntry[] = [];

  const containerMap = new Map<
    string,
    {
      key: string;
      label: string;
      baseSpecs: readonly FrameStep[];
      depth: number;
      count: number;
      fullBytes: number;
    }
  >();
  containerMap.set("ROOT", {
    key: "ROOT",
    label: "Root M",
    baseSpecs: [],
    depth: 0,
    count: 0,
    fullBytes: 0,
  });

  let totalWorkspaceWireBytes = 0;

  const inferredStepLabels = inferQuineLabels(storedMints);

  for (const rec of storedMints) {
    wireByCid.set(rec.cid, rec.wireBytes);
    totalWorkspaceWireBytes += rec.wireBytes.length;
    const meta = store.getMintMeta(rec.cid);
    const labels = meta?.baseLabels;
    let prefix = "";
    const steps: FrameStep[] = rec.mint.place.bases.map((alphabet, i) => {
      const stepKey = `${alphabet.B0}:${alphabet.B1}`;
      prefix = prefix ? `${prefix}/${stepKey}` : stepKey;
      const explicit = labels?.[i];
      const label =
        typeof explicit === "string" && explicit.length > 0
          ? explicit
          : inferredStepLabels.get(prefix);
      return {
        B0: alphabet.B0,
        B1: alphabet.B1,
        ...(typeof label === "string" && label.length > 0 ? { label } : {}),
      };
    });

    mintEntries.push({
      cid: rec.cid,
      p: rec.mint.p.toString(),
      wireLength: rec.wireBytes.length,
      steps,
    });

    const cKey = containerKey(steps);
    let grp = containerMap.get(cKey);
    if (!grp) {
      grp = {
        key: cKey,
        label: formatContainerLabel(steps),
        baseSpecs: steps,
        depth: steps.length,
        count: 0,
        fullBytes: 0,
      };
      containerMap.set(cKey, grp);
    }
    grp.count += 1;
    grp.fullBytes += rec.wireBytes.length;
  }

  const containers: IndexedContainerSummary[] = Array.from(containerMap.values()).sort(
    (a, b) => a.depth - b.depth || b.count - a.count,
  );

  return {
    index: {
      version: 1,
      numericsVersion: NUMERICS_CACHE_VERSION,
      headCid,
      totalWorkspaceMints: storedMints.length,
      totalWorkspaceWireBytes,
      mints: mintEntries,
      containers,
    },
    wireByCid,
  };
}

/**
 * Load ONLY the active container frame from `store`:
 *   1. Uses `cache.getHeadIndex(headCid)` when available so restarts skip scanning all blocks;
 *      otherwise scans reachable mints once and writes the disposable prefix index.
 *   2. Computes the `ProjectionPlan` via `projectFrame` (`open-chi` vs `shared-chi-fallback`).
 *   3. Lands ONLY mints belonging directly to `activeBases` with `includeRays: false`, reusing
 *      cached `(Address, numericsVersion) -> coords` when available.
 *   4. Resolves lightweight portal anchor coordinates for the plan's `portals` only.
 */
export function loadLazyFrame(
  store: WitnessDagStore,
  params: {
    readonly activeBases?: readonly BasePairSpec[];
    readonly timeline?: TimelineBall;
    readonly maxPortals?: number;
    readonly workspace?: string;
    readonly maxActiveMints?: number;
    /** Optional 0-based start offset inside the active frame's mint list (defaults to tail page of size `maxActiveMints`). */
    readonly activeOffset?: number;
    readonly cache?: DisposableLandingCache;
  } = {},
): LazyFrameResult {
  const activeBases = params.activeBases ?? [];
  const timeline = params.timeline ?? ROOT_TIMELINE;
  const maxPortals = clampMaxPortals(params.maxPortals);
  const headCid = store.getHeadCid(params.workspace);

  const activeFrameSteps: FrameStep[] = activeBases.map((b) => ({
    B0: b.B0,
    B1: b.B1,
    ...(b.label !== undefined ? { label: b.label } : {}),
  }));

  let headIndex: HeadPrefixIndex | null = null;
  let wireByCid: Map<string, Uint8Array> | null = null;

  if (headCid) {
    headIndex = params.cache?.getHeadIndex(headCid) ?? null;
    if (!headIndex) {
      const built = buildHeadPrefixIndex(store, headCid);
      headIndex = built.index;
      wireByCid = built.wireByCid;
      params.cache?.setHeadIndex(headIndex);
    }
  }

  const mintEntries = headIndex?.mints ?? [];
  const containers: readonly PopulatedContainerSummary[] = headIndex?.containers ?? [
    { key: "ROOT", label: "Root M", baseSpecs: [], depth: 0, count: 0, fullBytes: 0 },
  ];

  const frameMints: Array<{ readonly bases: readonly FrameStep[] }> = [];
  const activeCids: string[] = [];

  // Track exact child stacks for each portal key (needed when `open-chi` opens a χ1→χ2→…→χN step at depth > active.length)
  const sampleStackByOpenKey = new Map<string, readonly BasePairSpec[]>();
  const sampleStackBySharedKey = new Map<string, readonly BasePairSpec[]>();
  const passingByOpenKey = new Map<string, number>();
  const passingBySharedKey = new Map<string, number>();

  for (const entry of mintEntries) {
    const steps = entry.steps;
    const passesLens = timeline.modulus <= 1n ? true : inTimelineBall(BigInt(entry.p), timeline);
    if (passesLens) {
      frameMints.push({ bases: steps });
    }

    if (specsEqual(steps, activeFrameSteps)) {
      activeCids.push(entry.cid);
    } else if (steps.length > activeFrameSteps.length && isPrefix(activeFrameSteps, steps)) {
      const firstChild = steps[activeFrameSteps.length]!;
      const sharedKey = portalKeyForStep(firstChild, activeFrameSteps.length, false);
      if (!sampleStackBySharedKey.has(sharedKey)) {
        sampleStackBySharedKey.set(sharedKey, steps.slice(0, activeFrameSteps.length + 1));
      }
      if (passesLens) {
        passingBySharedKey.set(sharedKey, (passingBySharedKey.get(sharedKey) ?? 0) + 1);
      }

      if (firstChild.label && CHI_LABEL.test(firstChild.label)) {
        for (let i = activeFrameSteps.length; i < steps.length; i++) {
          const st = steps[i]!;
          if (st.B0 !== firstChild.B0 || st.B1 !== firstChild.B1) break;
          if (!st.label || !CHI_LABEL.test(st.label)) break;
          const oKey = portalKeyForStep(st, i, true);
          if (!sampleStackByOpenKey.has(oKey)) {
            sampleStackByOpenKey.set(oKey, steps.slice(0, i + 1));
          }
          if (passesLens) {
            passingByOpenKey.set(oKey, (passingByOpenKey.get(oKey) ?? 0) + 1);
          }
        }
      } else {
        const oKey = portalKeyForStep(firstChild, activeFrameSteps.length, true);
        if (!sampleStackByOpenKey.has(oKey)) {
          sampleStackByOpenKey.set(oKey, steps.slice(0, activeFrameSteps.length + 1));
        }
        if (passesLens) {
          passingByOpenKey.set(oKey, (passingByOpenKey.get(oKey) ?? 0) + 1);
        }
      }
    }
  }

  const lens: ProjectionLens | null =
    timeline.modulus > 1n
      ? { modulus: timeline.modulus.toString(), residue: timeline.residue.toString() }
      : null;

  const plan = projectFrame({
    activeBases: activeFrameSteps,
    mints: frameMints,
    maxPortals,
    lens,
  });

  // Land ONLY the mints in the active frame (never deeper subtrees!), and omit heavy rays.
  // For ultra-dense frames (e.g. 15k+ mints in Root M), page cleanly instead of stalling the UI.
  const totalActiveMints = activeCids.length;
  const maxActive = Math.max(
    1,
    Math.min(
      HARD_MAX_ACTIVE_MINTS,
      Math.trunc(params.maxActiveMints ?? DEFAULT_MAX_ACTIVE_MINTS),
    ),
  );
  const defaultOffset = Math.max(0, totalActiveMints - maxActive);
  const activeOffset =
    params.activeOffset !== undefined && Number.isFinite(params.activeOffset)
      ? Math.max(0, Math.min(totalActiveMints, Math.trunc(params.activeOffset)))
      : defaultOffset;
  const slice = activeCids.slice(activeOffset, activeOffset + maxActive);
  const hasMoreActiveMints = activeOffset > 0 || activeOffset + slice.length < totalActiveMints;

  const landedMints: LandedMintPacket[] = [];
  for (const cid of slice) {
    const wire = wireByCid?.get(cid) ?? store.getMint(cid)?.wireBytes;
    if (!wire) continue;
    const meta = store.getMintMeta(cid);
    landedMints.push(
      landPersistedMint(wire, {
        cid,
        ...meta,
        includeRays: false,
        ...(params.cache ? { landingCache: params.cache } : {}),
        resolveMediaManifest: (mCid) => loadMediaManifest(store, mCid),
      }),
    );
  }
  params.cache?.flushCoords();

  // Resolve lightweight portal anchors ONLY for the portals the plan named
  const stackMap =
    plan.policy === "open-chi" ? sampleStackByOpenKey : sampleStackBySharedKey;
  const passingMap =
    plan.policy === "open-chi" ? passingByOpenKey : passingBySharedKey;

  const portals: ViewerPortalEntry[] = plan.portals.map((p: ProjectionPortal, idx: number) => {
    const baseCenter = resolveStepLocalCenter(p.step);
    const chiOffsetDepth =
      plan.policy === "open-chi" && p.depth > activeFrameSteps.length
        ? p.depth - activeFrameSteps.length
        : 0;
    let localCenter = baseCenter;
    if (chiOffsetDepth > 0) {
      const ang = (chiOffsetDepth * 0.72 + idx * 0.13) % (Math.PI * 2);
      const rad = Math.min(0.32, 0.045 * Math.sqrt(chiOffsetDepth));
      localCenter = {
        re: baseCenter.re + Math.cos(ang) * rad,
        im: baseCenter.im + Math.sin(ang) * rad,
      };
    }

    const childSpecs = stackMap.get(p.key) ?? [...activeBases, p.step];
    const stepSpec: BasePairSpec = {
      B0: p.step.B0,
      B1: p.step.B1,
      ...(p.step.label !== undefined ? { label: p.step.label } : {}),
      localCenter,
    };

    // Collect 1-depth-ahead preview nodes from workspace mintEntries so even non-Civic bases
    // (like `aesahaettr` or user folders) show live inner stars/portals through their window!
    const childDepth = childSpecs.length;
    const previewMap = new Map<string, PortalPreviewNode>();
    for (const me of mintEntries) {
      if (previewMap.size >= 24) break;
      if (!isPrefix(childSpecs, me.steps)) continue;
      if (me.steps.length > childDepth) {
        const gStep = me.steps[childDepth]!;
        const gKey = `p:${gStep.B0}:${gStep.B1}#${gStep.label ?? ""}`;
        const prev = previewMap.get(gKey);
        if (prev) {
          previewMap.set(gKey, { ...prev, count: (prev.count ?? 1) + 1 });
        } else {
          previewMap.set(gKey, {
            label: gStep.label || `P${gStep.B0.length}`,
            localCenter: resolveStepLocalCenter(gStep),
            kind: "portal",
            count: 1,
          });
        }
      } else {
        const sKey = `s:${me.cid}`;
        if (!previewMap.has(sKey)) {
          // Spread direct child stars deterministically inside the aperture using prime hash
          const h = Number(BigInt(me.p) % 360n);
          const ang = (h * Math.PI) / 180;
          const rad = 0.35 + ((Number(BigInt(me.p) % 17n)) / 17) * 0.7;
          previewMap.set(sKey, {
            label: `p=${me.p}`,
            localCenter: { re: -0.5 + Math.cos(ang) * rad, im: Math.sin(ang) * rad },
            kind: "star",
          });
        }
      }
    }
    const previewChildren = Array.from(previewMap.values());

    return {
      key: p.key,
      depth: p.depth,
      step: stepSpec,
      fullLabel: p.step.label
        ? p.depth > activeFrameSteps.length
          ? `${p.step.label} (d=${p.depth + 1})`
          : p.step.label
        : `P${p.step.B0.length}(${p.step.B0})`,
      localCenter,
      descendantCount: p.descendantCount,
      passingCount: passingMap.get(p.key) ?? p.descendantCount,
      populated: true,
      childSpecs,
      ...(previewChildren.length > 0 ? { previewChildren } : {}),
    };
  });

  return {
    activeBases,
    frame: describeContainerStack(activeBases),
    plan,
    portals,
    mints: landedMints,
    totalActiveMints,
    activeOffset,
    hasMoreActiveMints,
    totalWorkspaceMints: headIndex?.totalWorkspaceMints ?? 0,
    totalWorkspaceWireBytes: headIndex?.totalWorkspaceWireBytes ?? 0,
    containers,
  };
}

/** Trace external rays for one persisted mint CID on demand (when selected in the inspector). */
export function loadMintRaysByCid(
  store: WitnessDagStore,
  cid: string,
): {
  readonly cid: string;
  readonly rayPaths: readonly (readonly Complex[])[];
  readonly localRayPaths: readonly (readonly Complex[])[];
} | null {
  const rec = store.getMint(cid);
  if (!rec) return null;
  const traced = traceMintRays(rec.wireBytes);
  return {
    cid,
    ...traced,
  };
}
