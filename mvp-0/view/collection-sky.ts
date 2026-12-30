// Project indexed routes into the ordinary viewer frame. No storage, catalog
// schema or DOM dependencies: the source decides how to read visible leaves.
import { alphabetFromPeriod } from '../core/tuning/index.ts';
import { allocateNamedBaseMinibrot, resolveStepLocalCenter, type BasePairSpec, type LandedMintPacket } from './scene.ts';
import type { LazyFrameResult, ViewerPortalEntry, PortalPreviewNode } from './frame-loader.ts';

// Sources without coordinates use ordered sibling slots. Start with separated
// (period, Lavaurs index) wakes in one hemisphere so a small group fits the
// ordinary arrival camera. Reuse slots across parents, never within one.
const overviewSlots = [[5, 4], [7, 8], [6, 9], [5, 0], [7, 21], [6, 4],
  [7, 0], [6, 10], [7, 20], [5, 1], [7, 17], [7, 9]] as const;

export function siblingStep(label: string, siblings: string[]) {
  const slot = overviewSlots[siblings.length];
  const { B0, B1 } = slot ? alphabetFromPeriod(slot[0], slot[1])
    : allocateNamedBaseMinibrot({ label, occupiedStepKeys: siblings });
  const key = `${B0}:${B1}`;
  if (siblings.includes(key)) throw new Error('Not enough distinct sky positions for these siblings.');
  siblings.push(key);
  return { B0, B1, label, localCenter: resolveStepLocalCenter({ B0, B1 }) };
}

export function parsePair(pair: string) {
  const idx = pair.indexOf(':');
  if (idx <= 0 || idx === pair.length - 1) return null;
  return { B0: pair.slice(0, idx), B1: pair.slice(idx + 1) };
}

export function stepMatches(active: BasePairSpec, pair: string, label: string) {
  return `${active.B0}:${active.B1}` === pair && (!active.label || active.label === label);
}

type Child<T> = {
  pair: string;
  label: string;
  count: number;
  leaf: boolean;
  sample: T;
  previews: Map<string, { pair: string; label: string; count: number; leaf: boolean }>;
};

/** One route per membership. Only the active prefix contributes children;
 * previewing the next level never reads a document or opens a shard. */
export async function projectCollection<T>(opts: {
  namespace: string;
  entries: readonly T[];
  coords: (entry: T) => readonly string[];
  labels: (entry: T) => readonly string[];
  title: (entry: T) => string;
  size?: (entry: T) => number;
  /** A terminal document need not also be an enterable container. */
  leafPortals?: boolean;
  /** Count distinct documents, not routes, under a shared ancestor. */
  identity?: (entry: T) => string;
  compare?: (a: Child<T>, b: Child<T>) => number;
  activeBases: readonly BasePairSpec[];
  portals: Map<string, ViewerPortalEntry>;
  maxPortals?: number;
  maxLeaves?: number;
  loadLeaves: (entries: readonly T[], bases: readonly BasePairSpec[]) => Promise<readonly LandedMintPacket[]>;
}) {
  const { activeBases, portals } = opts;
  const depth = activeBases.length;
  const matching: T[] = [];
  const leaves: T[] = [];
  const children = new Map<string, Child<T>>();
  const counted = new Map<{ count: number }, Set<string>>();
  function count(node: { count: number }, entry: T) {
    if (!opts.identity) { node.count++; return; }
    let ids = counted.get(node);
    if (!ids) counted.set(node, ids = new Set());
    ids.add(opts.identity(entry));
    node.count = ids.size;
  }
  let bases = activeBases;
  for (const entry of opts.entries) {
    const path = opts.coords(entry);
    if (!path.length || path.length < depth) continue;
    const labels = opts.labels(entry);
    if (!activeBases.every((step, i) => stepMatches(step, path[i]!, labels[i]!))) continue;
    if (!matching.length && depth) {
      bases = activeBases.map((step, i) => ({ ...step, label: step.label || labels[i] || `b${i}` }));
    }
    matching.push(entry);
    if (depth >= path.length - 1) leaves.push(entry);
    if (depth === path.length || (opts.leafPortals === false && depth === path.length - 1)) continue;
    const pair = path[depth]!;
    const label = labels[depth]!;
    const key = `${pair}#${label}`;
    let child = children.get(key);
    if (!child) {
      child = { pair, label, count: 0, leaf: depth === path.length - 1, sample: entry, previews: new Map() };
      children.set(key, child);
    }
    count(child, entry);
    const nextPair = path[depth + 1];
    if (!nextPair) continue;
    const nextLabel = labels[depth + 1]!;
    const nextKey = `${nextPair}#${nextLabel}`;
    let preview = child.previews.get(nextKey);
    if (!preview && child.previews.size < 42) {
      preview = { pair: nextPair, label: nextLabel, count: 0, leaf: depth + 2 === path.length };
      child.previews.set(nextKey, preview);
    }
    if (preview) count(preview, entry);
  }

  const sorted = [...children.values()];
  if (opts.compare) sorted.sort(opts.compare);
  for (const child of sorted.slice(0, opts.maxPortals ?? 96)) {
    const parsed = parsePair(child.pair);
    if (!parsed) continue;
    const localCenter = resolveStepLocalCenter(parsed);
    const step = { ...parsed, label: child.label, localCenter };
    const key = `${opts.namespace}:${child.pair}#${child.label}@${depth}`;
    const previewChildren: PortalPreviewNode[] = [];
    for (const preview of [...child.previews.values()].sort((a, b) => b.count - a.count).slice(0, 28)) {
      const pair = parsePair(preview.pair);
      if (pair) previewChildren.push({ label: preview.label, localCenter: resolveStepLocalCenter(pair),
        kind: preview.leaf ? 'star' : 'portal', count: preview.count });
    }
    const count = child.leaf ? Math.max(1, opts.size?.(child.sample) ?? 1) : child.count;
    const workspace = portals.get(child.pair);
    const existing = workspace && stepMatches(workspace.step, child.pair, child.label) ? workspace : portals.get(key);
    if (existing) {
      // A pinned document or a catalog summary may already own the portal.
      portals.set(existing.key, { ...existing,
        descendantCount: Math.max(existing.descendantCount, count), passingCount: Math.max(existing.passingCount, count),
        ...(!existing.previewChildren?.length && previewChildren.length ? { previewChildren } : {}),
      });
    } else {
      portals.set(key, { key, depth, step, localCenter, childSpecs: [...bases, step], populated: true,
        fullLabel: child.leaf ? opts.title(child.sample) : child.label, descendantCount: count, passingCount: count,
        ...(previewChildren.length ? { previewChildren } : {}),
      });
    }
  }
  const visible = leaves.slice(0, opts.maxLeaves ?? 180);
  const mints = visible.length ? await opts.loadLeaves(visible, bases) : [];
  return { bases, matching, leaves, mints };
}

export type CollectionFrame = Pick<LazyFrameResult,
  'portals' | 'mints' | 'containers' | 'totalActiveMints' | 'totalWorkspaceMints' | 'totalWorkspaceWireBytes'> & {
  readonly enrichedActiveBases: readonly BasePairSpec[];
};

/** Every refresh starts from a fresh workspace page. Each source sees the
 * previous source's portals, mints and totals, not the last rendered frame. */
export type CollectionMount = (frame: CollectionFrame) => Promise<CollectionFrame>;

export async function mountedFrame(lazy: LazyFrameResult, mounts: readonly CollectionMount[]) {
  let frame: CollectionFrame = {
    enrichedActiveBases: lazy.activeBases, portals: lazy.portals, mints: lazy.mints, containers: lazy.containers,
    totalActiveMints: lazy.totalActiveMints, totalWorkspaceMints: lazy.totalWorkspaceMints,
    totalWorkspaceWireBytes: lazy.totalWorkspaceWireBytes,
  };
  for (const mount of mounts) frame = await mount(frame);
  const { enrichedActiveBases, ...fields } = frame;
  return { ...lazy.frame, plan: lazy.plan, activeOffset: lazy.activeOffset, hasMoreActiveMints: lazy.hasMoreActiveMints,
    enrichedSpecs: enrichedActiveBases, ...fields };
}
