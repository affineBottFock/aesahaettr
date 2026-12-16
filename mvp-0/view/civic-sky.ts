/**
 * Atlas-Native Sky Projection (`view/civic-sky.ts`) — ZERO `node:*` imports.
 *
 * Projects an entire sharded Civic Atlas (`CivicAtlasSession` and/or federated `CivicAtlasCatalog`)
 * directly into `#camSphere` as native hierarchical Mandelbrot base portals and lazy-hydrated
 * Layer-0 Act mints:
 *
 *   Standard (5 levels):  Root M -> uk -> <type> -> <decade> -> <year> -> <slug>
 *   Dense year (6 levels): Root M -> uk -> <type> -> <decade> -> <year> -> <bucket c0001-0100> -> <slug>
 *
 * Key property:
 *   - At Root M / `uk` / `<type>` / `<decade>`, ZERO slice CARs are loaded — only the tiny
 *     `atlas-catalog.json` (~4 KiB) or `<corpusId>-index.car` is read to project deterministic
 *     Lavaurs portals with exact Act counts.
 *   - Descending into a `<type>` lazily hydrates that type's index CAR on demand.
 *   - Descending into a leaf parent (`<year>` for 5-level acts, `<bucket>` for 6-level dense years)
 *     or `<slug>` lazily hydrates ONLY the matching slice CAR(s), extracts & lands the real
 *     Layer-0 v4 mints (cached in `landingCache`), and tags every Act star with `civicIdPath`.
 */

import type { CivicAtlasSession } from "../civic/atlas-reader.ts";
import type { CivicActIndexEntry, CivicAtlasCatalog } from "../civic/atlas-types.ts";
import {
  type BasePairSpec,
  type LandedMintPacket,
  type LandingCoordsCacheLike,
  landPersistedMint,
  resolveStepLocalCenter,
} from "./scene.ts";
import type { PopulatedContainerSummary, ViewerPortalEntry } from "./frame-loader.ts";

export interface CivicSkyEdge {
  readonly fromIdPath: string;
  readonly toIdPath: string;
  readonly fromLabel: string;
  readonly toLabel: string;
  readonly kind: "amendment" | "citation" | "repeal";
  readonly direction: "outbound" | "inbound";
  readonly fromLocalC: { readonly re: number; readonly im: number };
  readonly toLocalC: { readonly re: number; readonly im: number };
  /** True when the endpoint is projected onto a sibling/ancestor portal rather than an active star in this frame. */
  readonly toPortalLabel?: string;
}

export interface PortalPreviewNode {
  readonly label: string;
  readonly localCenter: { readonly re: number; readonly im: number };
  readonly kind: "portal" | "star";
  readonly count?: number;
}

export interface CivicSkyFrameMerge {
  readonly portals: readonly (ViewerPortalEntry & { readonly previewChildren?: readonly PortalPreviewNode[] })[];
  readonly mints: readonly LandedMintPacket[];
  readonly containers: readonly PopulatedContainerSummary[];
  readonly civicEdges: readonly CivicSkyEdge[];
  readonly totalActiveMints: number;
  readonly totalWorkspaceMints: number;
  readonly totalWorkspaceWireBytes: number;
  readonly enrichedActiveBases: readonly BasePairSpec[];
}

function parsePair(pair: string): { B0: string; B1: string } | null {
  const idx = pair.indexOf(":");
  if (idx <= 0) return null;
  return { B0: pair.slice(0, idx), B1: pair.slice(idx + 1) };
}

/**
 * Compute deterministic hierarchy labels matching `act.baseCoords`:
 *   - 5 coords: `["uk", type, decade, year, slug]`
 *   - 6 coords: `["uk", type, decade, year, bucketLabel, slug]` (for dense years > 200 acts, e.g. `uksi`)
 */
export function labelsForCivicAct(act: CivicActIndexEntry): readonly string[] {
  const decade = act.year > 0 ? `${Math.floor(act.year / 10) * 10}s` : "undated";
  const yearLabel = act.year > 0 ? String(act.year) : "undated";
  if (act.baseCoords.length >= 6) {
    const numVal = parseInt(act.number, 10) || 0;
    const bStart = Math.floor(Math.max(0, numVal - 1) / 100) * 100 + 1;
    const bucketLabel = `c${String(bStart).padStart(4, "0")}-${String(bStart + 99).padStart(4, "0")}`;
    return ["uk", act.type, decade, yearLabel, bucketLabel, act.slug];
  }
  return ["uk", act.type, decade, yearLabel, act.slug];
}

/** Build the leaf-parent container BasePairSpecs (`<year>` or `<year> -> <bucket>`) for any Civic Act. */
export function buildCivicActYearSpecs(act: CivicActIndexEntry): readonly BasePairSpec[] {
  const labels = labelsForCivicAct(act);
  const out: BasePairSpec[] = [];
  const limit = Math.max(0, act.baseCoords.length - 1);
  for (let i = 0; i < limit; i++) {
    const parsed = parsePair(act.baseCoords[i]!);
    if (!parsed) break;
    out.push({
      B0: parsed.B0,
      B1: parsed.B1,
      label: labels[i] ?? `b${i}`,
      localCenter: resolveStepLocalCenter(parsed),
    });
  }
  return out;
}

function stepMatches(
  active: BasePairSpec,
  pair: string,
  expectedLabel: string,
): boolean {
  const parsed = parsePair(pair);
  if (!parsed) return false;
  if (active.B0 !== parsed.B0 || active.B1 !== parsed.B1) return false;
  if (active.label && active.label !== expectedLabel) return false;
  return true;
}

function isAtlasPrefix(
  activeBases: readonly BasePairSpec[],
  act: CivicActIndexEntry,
): boolean {
  if (activeBases.length > act.baseCoords.length) return false;
  const labels = labelsForCivicAct(act);
  for (let i = 0; i < activeBases.length; i++) {
    if (!stepMatches(activeBases[i]!, act.baseCoords[i]!, labels[i]!)) {
      return false;
    }
  }
  return true;
}

/**
 * Project loaded Civic Atlas session(s) and/or federated `CivicAtlasCatalog` into the currently
 * active `#camSphere` frame and merge cleanly with local workspace portals/mints/containers.
 */
export async function mergeCivicAtlasIntoFrame(params: {
  readonly session: CivicAtlasSession | null;
  readonly catalog?: CivicAtlasCatalog | null;
  readonly ensureSliceLoaded: (sliceId: string) => Promise<void>;
  readonly activeBases: readonly BasePairSpec[];
  readonly existingPortals: readonly ViewerPortalEntry[];
  readonly existingMints: readonly LandedMintPacket[];
  readonly existingContainers: readonly PopulatedContainerSummary[];
  readonly totalActiveMints: number;
  readonly totalWorkspaceMints: number;
  readonly totalWorkspaceWireBytes: number;
  readonly landingCache?: LandingCoordsCacheLike;
  readonly maxPortals?: number;
}): Promise<CivicSkyFrameMerge> {
  const {
    session,
    catalog = null,
    ensureSliceLoaded,
    activeBases,
    existingPortals,
    existingMints,
    existingContainers,
    totalActiveMints,
    totalWorkspaceMints,
    totalWorkspaceWireBytes,
    landingCache,
  } = params;

  if (!session && !catalog) {
    return {
      portals: existingPortals,
      mints: existingMints,
      containers: existingContainers,
      civicEdges: [],
      totalActiveMints,
      totalWorkspaceMints,
      totalWorkspaceWireBytes,
      enrichedActiveBases: activeBases,
    };
  }

  const depth = activeBases.length;
  const portalMap = new Map<string, ViewerPortalEntry & { readonly previewChildren?: readonly PortalPreviewNode[] }>();
  for (const p of existingPortals) portalMap.set(p.key, p);

  const containerMap = new Map<string, PopulatedContainerSummary>();
  for (const c of existingContainers) containerMap.set(c.key, c);

  let enrichedActiveBases = activeBases;

  // ── Federated Catalog Level-0 (`Root M -> uk`) & Level-1 (`uk -> <18 types>`) ──
  // Projects ALL 18 UK legislation types immediately without downloading a single type index!
  if (catalog && catalog.corpora.length > 0) {
    const first = catalog.corpora[0]!;
    const ukParsed = parsePair(first.ukCoord);
    if (ukParsed) {
      const ukCenter = resolveStepLocalCenter(ukParsed);
      const ukSpec: BasePairSpec = {
        B0: ukParsed.B0,
        B1: ukParsed.B1,
        label: "uk",
        localCenter: ukCenter,
      };
      const ukKey = `${ukSpec.B0}:${ukSpec.B1}`;

      if (!containerMap.has(ukKey)) {
        containerMap.set(ukKey, {
          key: ukKey,
          label: `uk (UK Legislation Atlas · ${catalog.corpora.length} corpora)`,
          baseSpecs: [ukSpec],
          depth: 1,
          count: catalog.totals.xmlActs,
          fullBytes: catalog.totals.totalSliceCarBytes,
        });
      }

      const typePreviewChildren: PortalPreviewNode[] = [];
      for (const entry of catalog.corpora) {
        const tp = parsePair(entry.typeCoord);
        if (!tp) continue;
        const tCenter = resolveStepLocalCenter(tp);
        const tSpec: BasePairSpec = {
          B0: tp.B0,
          B1: tp.B1,
          label: entry.type,
          localCenter: tCenter,
        };
        const tKey = `${ukKey}/${tSpec.B0}:${tSpec.B1}`;
        if (!containerMap.has(tKey)) {
          containerMap.set(tKey, {
            key: tKey,
            label: `uk → ${entry.type} (${entry.label})`,
            baseSpecs: [ukSpec, tSpec],
            depth: 2,
            count: entry.totals.xmlActs,
            fullBytes: entry.totals.totalSliceCarBytes,
          });
        }
        typePreviewChildren.push({
          label: entry.type,
          localCenter: tCenter,
          kind: "portal",
          count: entry.totals.xmlActs,
        });
      }

      if (depth === 0) {
        const pKey = `civic:${first.ukCoord}#uk@0`;
        const existingByPair = portalMap.get(first.ukCoord);
        if (existingByPair) {
          portalMap.set(first.ukCoord, {
            ...existingByPair,
            descendantCount: Math.max(existingByPair.descendantCount, catalog.totals.xmlActs),
            passingCount: Math.max(existingByPair.passingCount, catalog.totals.xmlActs),
            previewChildren: typePreviewChildren.slice(0, 28),
          });
        } else {
          portalMap.set(pKey, {
            key: pKey,
            depth: 0,
            step: ukSpec,
            fullLabel: "uk",
            localCenter: ukCenter,
            descendantCount: catalog.totals.xmlActs,
            passingCount: catalog.totals.xmlActs,
            populated: true,
            childSpecs: [ukSpec],
            previewChildren: typePreviewChildren.slice(0, 28),
          });
        }
      } else if (depth === 1 && stepMatches(activeBases[0]!, first.ukCoord, "uk")) {
        enrichedActiveBases = [{ ...activeBases[0]!, label: "uk", localCenter: ukCenter }];
        for (const entry of catalog.corpora) {
          const tp = parsePair(entry.typeCoord);
          if (!tp) continue;
          const tCenter = resolveStepLocalCenter(tp);
          const tSpec: BasePairSpec = {
            B0: tp.B0,
            B1: tp.B1,
            label: entry.type,
            localCenter: tCenter,
          };
          const pKey = `civic:${entry.typeCoord}#${entry.type}@1`;
          if (!portalMap.has(pKey)) {
            portalMap.set(pKey, {
              key: pKey,
              depth: 1,
              step: tSpec,
              fullLabel: `${entry.type} · ${entry.label}`,
              localCenter: tCenter,
              descendantCount: entry.totals.xmlActs,
              passingCount: entry.totals.xmlActs,
              populated: true,
              childSpecs: [ukSpec, tSpec],
            });
          }
        }
      }
    }
  }

  const xmlActs = session
    ? session.index.acts.filter((a) => a.actMintCid !== null && a.baseCoords.length >= 5)
    : [];

  if (!session || xmlActs.length === 0) {
    return {
      portals: Array.from(portalMap.values()),
      mints: existingMints,
      containers: Array.from(containerMap.values()),
      civicEdges: [],
      totalActiveMints,
      totalWorkspaceMints: totalWorkspaceMints + (catalog ? catalog.totals.xmlActs : 0),
      totalWorkspaceWireBytes: totalWorkspaceWireBytes + (catalog ? catalog.totals.totalSliceCarBytes : 0),
      enrichedActiveBases,
    };
  }

  const matchingActs = xmlActs.filter((a) => isAtlasPrefix(activeBases, a));

  // Enrich activeBases with human-readable labels if they came in unlabeled
  if (matchingActs.length > 0 && depth > 0) {
    const sampleLabels = labelsForCivicAct(matchingActs[0]!);
    enrichedActiveBases = activeBases.map((s, i) => ({
      ...s,
      label: s.label || sampleLabels[i] || `b${i}`,
    }));
  }

  // Build child portals from the active session's hierarchy (supports both 5-level and 6-level bucketed trees!)
  const childAgg = new Map<
    string,
    {
      pair: string;
      label: string;
      count: number;
      isActLeaf: boolean;
      sampleAct: CivicActIndexEntry;
      grandChildren: Map<string, { label: string; pair: string; count: number; isActLeaf: boolean }>;
    }
  >();

  if (matchingActs.length > 0) {
    for (const act of matchingActs) {
      if (depth >= act.baseCoords.length) continue;
      const pair = act.baseCoords[depth];
      if (!pair) continue;
      const labels = labelsForCivicAct(act);
      const label = labels[depth]!;
      const isActLeaf = depth === act.baseCoords.length - 1;
      const aggKey = `${pair}#${label}`;
      let existing = childAgg.get(aggKey);
      if (existing) {
        existing.count++;
      } else {
        existing = { pair, label, count: 1, isActLeaf, sampleAct: act, grandChildren: new Map() };
        childAgg.set(aggKey, existing);
      }
      // Record 1-depth-ahead preview children for transparent horizonless portal windows
      if (depth + 1 < act.baseCoords.length && act.baseCoords[depth + 1]) {
        const gPair = act.baseCoords[depth + 1]!;
        const gLabel = labels[depth + 1]!;
        const gKey = `${gPair}#${gLabel}`;
        const gCur = existing.grandChildren.get(gKey);
        if (gCur) {
          gCur.count++;
        } else if (existing.grandChildren.size < 42) {
          existing.grandChildren.set(gKey, {
            label: gLabel,
            pair: gPair,
            count: 1,
            isActLeaf: depth + 1 === act.baseCoords.length - 1,
          });
        }
      }
    }
  }

  const sortedChildren = Array.from(childAgg.values()).sort((a, b) => {
    if (/^\d{4}s?$/.test(a.label) && /^\d{4}s?$/.test(b.label)) {
      return b.label.localeCompare(a.label);
    }
    if (/^c\d{4}-\d{4}$/.test(a.label) && /^c\d{4}-\d{4}$/.test(b.label)) {
      return a.label.localeCompare(b.label);
    }
    return b.count - a.count || a.label.localeCompare(b.label);
  });

  const maxCivicPortals = Math.max(24, params.maxPortals ?? 96);
  for (const ch of sortedChildren.slice(0, maxCivicPortals)) {
    const parsed = parsePair(ch.pair);
    if (!parsed) continue;
    const localCenter = resolveStepLocalCenter(parsed);
    const stepSpec: BasePairSpec = {
      B0: parsed.B0,
      B1: parsed.B1,
      label: ch.label,
      localCenter,
    };
    const childSpecs: BasePairSpec[] = [...enrichedActiveBases, stepSpec];
    const pKey = `civic:${ch.pair}#${ch.label}@${depth}`;
    const previewChildren: PortalPreviewNode[] = [];
    for (const gc of Array.from(ch.grandChildren.values())
      .sort((a, b) => b.count - a.count)
      .slice(0, 28)) {
      const gp = parsePair(gc.pair);
      if (!gp) continue;
      previewChildren.push({
        label: gc.label,
        localCenter: resolveStepLocalCenter(gp),
        kind: gc.isActLeaf ? "star" : "portal",
        count: gc.count,
      });
    }
    const existingByPair = portalMap.get(ch.pair);
    const existingByCivic = portalMap.get(pKey);
    if (existingByPair) {
      if (previewChildren.length > 0) {
        portalMap.set(ch.pair, {
          ...existingByPair,
          descendantCount: Math.max(
            existingByPair.descendantCount,
            ch.isActLeaf ? Math.max(1, ch.sampleAct.sectionCount) : ch.count,
          ),
          passingCount: Math.max(
            existingByPair.passingCount,
            ch.isActLeaf ? Math.max(1, ch.sampleAct.sectionCount) : ch.count,
          ),
          previewChildren,
        });
      }
    } else if (existingByCivic) {
      if (previewChildren.length > 0) {
        portalMap.set(pKey, { ...existingByCivic, previewChildren });
      }
    } else {
      portalMap.set(pKey, {
        key: pKey,
        depth,
        step: stepSpec,
        fullLabel: ch.isActLeaf
          ? `${ch.sampleAct.idPath} · ${ch.sampleAct.title.slice(0, 38)}`
          : ch.label,
        localCenter,
        descendantCount: ch.isActLeaf ? Math.max(1, ch.sampleAct.sectionCount) : ch.count,
        passingCount: ch.isActLeaf ? Math.max(1, ch.sampleAct.sectionCount) : ch.count,
        populated: true,
        childSpecs,
        ...(previewChildren.length > 0 ? { previewChildren } : {}),
      });
    }
  }

  // Lazy-hydrate real Layer-0 Act mints ONLY when inside a leaf parent (`depth === baseCoords.length - 1`)
  // or directly inside an Act (`depth === baseCoords.length`)!
  const directLeafActs = matchingActs.filter(
    (a) => depth === a.baseCoords.length - 1 || depth === a.baseCoords.length,
  );
  const mergedMints: LandedMintPacket[] = [...existingMints];
  const seenCids = new Set<string>(existingMints.map((m) => m.cid).filter(Boolean) as string[]);

  if (directLeafActs.length > 0) {
    const cap = directLeafActs.some((a) => depth === a.baseCoords.length) ? 64 : 180;
    const cappedActs = directLeafActs.slice(0, cap);
    const sliceIds = new Set<string>();
    for (const act of cappedActs) {
      if (act.sliceId) sliceIds.add(act.sliceId);
    }
    for (const sid of sliceIds) {
      await ensureSliceLoaded(sid);
    }

    for (const act of cappedActs) {
      const labels = labelsForCivicAct(act);
      const isInsideAct = depth === act.baseCoords.length;
      const actLeafCoordIdx = act.baseCoords.length - 1;
      const leafPair = parsePair(act.baseCoords[actLeafCoordIdx]!);
      if (!leafPair) continue;

      const wireCid = isInsideAct ? act.actMintCid : (act.anchorMintCid ?? act.actMintCid);
      if (!wireCid || seenCids.has(wireCid)) continue;
      const wire = session.getBlock(wireCid);
      if (!wire) continue;
      seenCids.add(wireCid);

      const landed = landPersistedMint(wire, {
        cid: wireCid,
        label: isInsideAct
          ? `${act.idPath} — ${act.title}`
          : `⚖ ${act.idPath} · ${act.title.slice(0, 42)}`,
        containerLabel: labels.join(" → "),
        timelineModulus: "1",
        timelineResidue: "0",
        baseLabels: labels,
        includeRays: false,
        ...(landingCache ? { landingCache } : {}),
      });

      const tagged = {
        ...landed,
        ...(!isInsideAct
          ? {
              baseSpecs: enrichedActiveBases,
              localC: resolveStepLocalCenter(leafPair),
              c: resolveStepLocalCenter(leafPair),
            }
          : {}),
        civicIdPath: act.idPath,
        civicTitle: act.title,
        civicYear: act.year,
        civicSectionCount: act.sectionCount,
        civicRawXmlSha256: act.rawXmlSha256,
      } as LandedMintPacket;

      mergedMints.push(tagged);

      if (isInsideAct && act.anchorMintCid && !seenCids.has(act.anchorMintCid)) {
        const anchorWire = session.getBlock(act.anchorMintCid);
        if (anchorWire) {
          seenCids.add(act.anchorMintCid);
          const anchorLanded = landPersistedMint(anchorWire, {
            cid: act.anchorMintCid,
            label: `⚖ ${act.idPath} (${act.year})`,
            containerLabel: labels.join(" → "),
            timelineModulus: "1",
            timelineResidue: "0",
            baseLabels: labels,
            includeRays: false,
            ...(landingCache ? { landingCache } : {}),
          });
          mergedMints.push({
            ...anchorLanded,
            civicIdPath: act.idPath,
            civicTitle: act.title,
            civicYear: act.year,
            civicSectionCount: act.sectionCount,
            civicRawXmlSha256: act.rawXmlSha256,
          } as LandedMintPacket);
        }
      }
    }
  }

  // Merge single-session Populated Bases if not already populated by catalog
  if (!catalog) {
    const sample = xmlActs[0]!;
    const ukPair = parsePair(sample.baseCoords[0]!);
    if (ukPair) {
      const ukSpec: BasePairSpec = {
        B0: ukPair.B0,
        B1: ukPair.B1,
        label: "uk",
        localCenter: resolveStepLocalCenter(ukPair),
      };
      const ukKey = `${ukSpec.B0}:${ukSpec.B1}`;
      if (!containerMap.has(ukKey)) {
        containerMap.set(ukKey, {
          key: ukKey,
          label: "uk (UK Legislation Atlas)",
          baseSpecs: [ukSpec],
          depth: 1,
          count: xmlActs.length,
          fullBytes: session.index.totals.totalSliceCarBytes,
        });
      }

      const byType = new Map<string, { pair: string; count: number }>();
      for (const a of xmlActs) {
        const p1 = a.baseCoords[1];
        if (!p1) continue;
        const cur = byType.get(a.type);
        if (cur) cur.count++;
        else byType.set(a.type, { pair: p1, count: 1 });
      }
      for (const [typeCode, info] of byType.entries()) {
        const tp = parsePair(info.pair);
        if (!tp) continue;
        const tSpec: BasePairSpec = {
          B0: tp.B0,
          B1: tp.B1,
          label: typeCode,
          localCenter: resolveStepLocalCenter(tp),
        };
        const tKey = `${ukKey}/${tSpec.B0}:${tSpec.B1}`;
        if (!containerMap.has(tKey)) {
          containerMap.set(tKey, {
            key: tKey,
            label: `uk → ${typeCode}`,
            baseSpecs: [ukSpec, tSpec],
            depth: 2,
            count: info.count,
            fullBytes: session.index.totals.totalSliceCarBytes,
          });
        }
      }
    }
  }

  // Build 3D Statutory Worldlines (`civicEdges`) when the graph block is loaded!
  const civicEdges: CivicSkyEdge[] = [];
  const classifyEdgeKind = (commentaryType: string | null): "amendment" | "citation" | "repeal" => {
    if (!commentaryType) return "citation";
    const t = commentaryType.toUpperCase();
    if (t === "F" || t === "M" || t === "C" || t === "I") return "amendment";
    if (t === "E" || t === "X" || t.includes("REPEAL")) return "repeal";
    return "citation";
  };

  if (session.isGraphLoaded() && matchingActs.length > 0) {
    const isLeafParentView = directLeafActs.length > 0 && directLeafActs.some((a) => depth === a.baseCoords.length - 1);
    const isSingleActView = directLeafActs.length > 0 && directLeafActs.every((a) => depth === a.baseCoords.length);

    if (isLeafParentView) {
      const inViewById = new Map<string, { act: CivicActIndexEntry; localC: { re: number; im: number } }>();
      for (const act of directLeafActs.slice(0, 180)) {
        const pLeaf = parsePair(act.baseCoords[act.baseCoords.length - 1]!);
        if (!pLeaf) continue;
        inViewById.set(act.idPath, { act, localC: resolveStepLocalCenter(pLeaf) });
      }
      const edgeDedup = new Set<string>();
      for (const [idPath, src] of inViewById.entries()) {
        if (civicEdges.length >= 220) break;
        const g = session.getActGraph(idPath);
        for (const edge of g.outbound.slice(0, 24)) {
          const tgt = session.getActEntry(edge.targetIdPath);
          if (!tgt || tgt.baseCoords.length < 5) continue;
          const key = `${idPath}->${edge.targetIdPath}`;
          if (edgeDedup.has(key)) continue;
          edgeDedup.add(key);

          const localTarget = inViewById.get(edge.targetIdPath);
          const tgtPair = parsePair(tgt.baseCoords[tgt.baseCoords.length - 1]!);
          if (!tgtPair) continue;
          civicEdges.push({
            fromIdPath: idPath,
            toIdPath: edge.targetIdPath,
            fromLabel: src.act.idPath,
            toLabel: localTarget ? tgt.idPath : `${tgt.idPath} (${tgt.year})`,
            kind: classifyEdgeKind(edge.commentaryType),
            direction: "outbound",
            fromLocalC: src.localC,
            toLocalC: localTarget ? localTarget.localC : resolveStepLocalCenter(tgtPair),
            ...(localTarget ? {} : { toPortalLabel: `${tgt.year}` }),
          });
          if (civicEdges.length >= 220) break;
        }
        for (const edge of g.inbound.slice(0, 12)) {
          if (civicEdges.length >= 220) break;
          const srcEntry = session.getActEntry(edge.sourceIdPath);
          if (!srcEntry || srcEntry.baseCoords.length < 5) continue;
          const key = `${edge.sourceIdPath}->${idPath}`;
          if (edgeDedup.has(key)) continue;
          edgeDedup.add(key);

          const localSrc = inViewById.get(edge.sourceIdPath);
          const srcPair = parsePair(srcEntry.baseCoords[srcEntry.baseCoords.length - 1]!);
          if (!srcPair) continue;
          civicEdges.push({
            fromIdPath: edge.sourceIdPath,
            toIdPath: idPath,
            fromLabel: localSrc ? srcEntry.idPath : `${srcEntry.idPath} (${srcEntry.year})`,
            toLabel: src.act.idPath,
            kind: classifyEdgeKind(edge.commentaryType),
            direction: "inbound",
            fromLocalC: localSrc ? localSrc.localC : resolveStepLocalCenter(srcPair),
            toLocalC: src.localC,
            ...(localSrc ? {} : { toPortalLabel: `${srcEntry.year}` }),
          });
        }
      }
    } else if (depth === 2) {
      const decadeCenter = new Map<string, { re: number; im: number }>();
      for (const act of matchingActs) {
        const dec = `${Math.floor(act.year / 10) * 10}s`;
        if (!decadeCenter.has(dec) && act.baseCoords[2]) {
          const p2 = parsePair(act.baseCoords[2]!);
          if (p2) decadeCenter.set(dec, resolveStepLocalCenter(p2));
        }
      }
      const pairSeen = new Set<string>();
      const stride = Math.max(1, Math.floor(matchingActs.length / 260));
      for (let i = 0; i < matchingActs.length && civicEdges.length < 90; i += stride) {
        const act = matchingActs[i]!;
        const srcDec = `${Math.floor(act.year / 10) * 10}s`;
        const srcC = decadeCenter.get(srcDec);
        if (!srcC) continue;
        const g = session.getActGraph(act.idPath);
        for (const edge of g.outbound.slice(0, 6)) {
          const tgt = session.getActEntry(edge.targetIdPath);
          if (!tgt) continue;
          const tgtDec = `${Math.floor(tgt.year / 10) * 10}s`;
          if (tgtDec === srcDec) continue;
          const tgtC = decadeCenter.get(tgtDec);
          if (!tgtC) continue;
          const k = `${srcDec}->${tgtDec}`;
          if (pairSeen.has(k)) continue;
          pairSeen.add(k);
          civicEdges.push({
            fromIdPath: srcDec,
            toIdPath: tgtDec,
            fromLabel: srcDec,
            toLabel: tgtDec,
            kind: classifyEdgeKind(edge.commentaryType),
            direction: "outbound",
            fromLocalC: srcC,
            toLocalC: tgtC,
          });
          if (civicEdges.length >= 90) break;
        }
      }
    } else if (depth === 3) {
      const yearCenterByYear = new Map<number, { re: number; im: number }>();
      for (const act of matchingActs) {
        if (!yearCenterByYear.has(act.year) && act.baseCoords[3]) {
          const p3 = parsePair(act.baseCoords[3]!);
          if (p3) yearCenterByYear.set(act.year, resolveStepLocalCenter(p3));
        }
      }
      const pairSeen = new Set<string>();
      for (const act of matchingActs.slice(0, 160)) {
        if (civicEdges.length >= 90) break;
        const srcC = yearCenterByYear.get(act.year);
        if (!srcC) continue;
        const g = session.getActGraph(act.idPath);
        for (const edge of g.outbound.slice(0, 10)) {
          const tgt = session.getActEntry(edge.targetIdPath);
          if (!tgt || tgt.year === act.year) continue;
          const tgtC = yearCenterByYear.get(tgt.year);
          if (!tgtC) continue;
          const k = `${act.year}->${tgt.year}`;
          if (pairSeen.has(k)) continue;
          pairSeen.add(k);
          civicEdges.push({
            fromIdPath: `${act.year}`,
            toIdPath: `${tgt.year}`,
            fromLabel: `${act.year}`,
            toLabel: `${tgt.year}`,
            kind: classifyEdgeKind(edge.commentaryType),
            direction: "outbound",
            fromLocalC: srcC,
            toLocalC: tgtC,
          });
        }
      }
    } else if (isSingleActView) {
      const act = directLeafActs[0]!;
      const anchorMint = mergedMints[0];
      const originC = anchorMint?.localC ?? { re: -0.5, im: 0 };
      const g = session.getActGraph(act.idPath);
      const seen = new Set<string>();
      for (const edge of g.outbound.slice(0, 24)) {
        if (seen.has(`out:${edge.targetIdPath}`)) continue;
        seen.add(`out:${edge.targetIdPath}`);
        const tgt = session.getActEntry(edge.targetIdPath);
        const pair = tgt?.baseCoords.length ? parsePair(tgt.baseCoords[tgt.baseCoords.length - 1]!) : null;
        if (!pair) continue;
        civicEdges.push({
          fromIdPath: act.idPath,
          toIdPath: edge.targetIdPath,
          fromLabel: act.idPath,
          toLabel: `${edge.targetIdPath}${tgt ? ` · ${tgt.title.slice(0, 28)}` : ""}`,
          kind: classifyEdgeKind(edge.commentaryType),
          direction: "outbound",
          fromLocalC: originC,
          toLocalC: resolveStepLocalCenter(pair),
          ...(tgt ? { toPortalLabel: `${tgt.year}` } : {}),
        });
      }
      for (const edge of g.inbound.slice(0, 24)) {
        if (seen.has(`in:${edge.sourceIdPath}`)) continue;
        seen.add(`in:${edge.sourceIdPath}`);
        const src = session.getActEntry(edge.sourceIdPath);
        const pair = src?.baseCoords.length ? parsePair(src.baseCoords[src.baseCoords.length - 1]!) : null;
        if (!pair) continue;
        civicEdges.push({
          fromIdPath: edge.sourceIdPath,
          toIdPath: act.idPath,
          fromLabel: `${edge.sourceIdPath}${src ? ` · ${src.title.slice(0, 28)}` : ""}`,
          toLabel: act.idPath,
          kind: classifyEdgeKind(edge.commentaryType),
          direction: "inbound",
          fromLocalC: resolveStepLocalCenter(pair),
          toLocalC: originC,
          ...(src ? { toPortalLabel: `${src.year}` } : {}),
        });
      }
    }
  }

  const addedMints = mergedMints.length - existingMints.length;
  const wsMintsDelta = catalog ? catalog.totals.xmlActs : xmlActs.length;
  const wsBytesDelta = catalog ? catalog.totals.totalSliceCarBytes : session.index.totals.totalSliceCarBytes;
  return {
    portals: Array.from(portalMap.values()),
    mints: mergedMints,
    containers: Array.from(containerMap.values()),
    civicEdges,
    totalActiveMints: totalActiveMints + addedMints,
    totalWorkspaceMints: totalWorkspaceMints + wsMintsDelta,
    totalWorkspaceWireBytes: totalWorkspaceWireBytes + wsBytesDelta,
    enrichedActiveBases,
  };
}
