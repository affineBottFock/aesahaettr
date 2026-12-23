/**
 * Browser-native `#camSphere` Web Worker (`view/browser-worker.ts`).
 *
 * Runs the EXACT same frozen Layer-0 `core/` v0.4 mathematics, `numerics/` external-ray landing,
 * `userland/cut-pure.ts` CutProfile v1, `session/projection.ts` ProjectionPlan, and a Layer-1
 * IndexedDB IPLD Witness DAG (`view/browser-store.ts`) completely client-side inside a browser
 * Web Worker — zero server required.
 *
 * Exposes the same request/response shapes as `view/server.ts` so `view/app.js`, `view/ui.js`,
 * `view/render2d.js`, and `view/render3d.js` work identically in both local Node (`npm run view`)
 * and static web hosting (`aesahaettr.com`).
 */

import {
  type TimelineBall,
  ROOT_TIMELINE,
  createTimelineBall,
  inTimelineBall,
} from "../core/time/index.ts";
import { deserializeMint, verifyMintGroove } from "../core/record/index.ts";
import {
  type FrameStep,
  type ProjectionPlan,
  clampMaxPortals,
  projectFrame,
} from "../session/projection.ts";
import {
  type BasePairSpec,
  type LandedMintPacket,
  type LandingCoordsCacheLike,
  allocateNamedBaseMinibrot,
  buildGrooveState,
  buildPerturbationTilePacket,
  describeContainerStack,
  findLocalMinibrotAtViewport,
  formatContainerLabel,
  getLandmarkWakes,
  getPruferLensPresets,
  getTimelinePresets,
  landPersistedMint,
  mintAndLandPlace,
  mintSequenceAndLand,
  resolveStepLocalCenter,
  toLandedMediaInfo,
  traceMintRays,
} from "./scene.ts";
import type { CachedLandingCoords } from "./landing-cache.ts";
import { BrowserWitnessDagStore } from "./browser-store.ts";
import { fetchSkyDocument, MAX_MEDIA_BYTES } from '../storage/media-pointer.ts';
import { ingestSkyBatch, type SkyBatch } from './sky-ingest.ts';
import { SkyArchives } from './sky-archive.ts';
import { CivicAtlasSession, type L0ActSearchHit, type L1SectionSearchHit } from "../civic/atlas-reader.ts";
import type {
  CivicAtlasCatalog,
  CivicAtlasCatalogEntry,
  CivicAtlasHttpManifest,
} from "../civic/atlas-types.ts";
import { buildCivicActYearSpecs, labelsForCivicAct, mergeCivicAtlasIntoFrame } from "./civic-sky.ts";

const DEFAULT_MAX_ACTIVE_MINTS = 1024;
const HARD_MAX_ACTIVE_MINTS = 8192;

const dagStore = new BrowserWitnessDagStore();
const skyArchives = new SkyArchives();

async function fetchBrowserDocument(url: string) {
  try {
    return await fetchSkyDocument(url, { maxBytes: MAX_MEDIA_BYTES });
  } catch (err) {
    // The browser deliberately does not distinguish CORS from a network failure.
    if (err instanceof TypeError) throw new Error('cors_blocked or network error — drop a saved file or use the local viewer');
    throw err;
  }
}
const inMemoryCoords = new Map<string, CachedLandingCoords>();
const coordsCache: LandingCoordsCacheLike = {
  getCoords: (k) => inMemoryCoords.get(k),
  setCoords: (k, v) => {
    inMemoryCoords.set(k, v);
  },
};

let initialized = false;
let initPromise: Promise<void> | null = null;
let genesisUrl = "./genesis.car";

// Browser-native Civic Atlas runtime (supports both single `atlas-manifest.json` and
// federated multi-type `atlas-catalog.json` with lazy per-type index, graph & slice CARs!)
interface MountedCorpus {
  readonly corpusId: string;
  readonly type: string;
  readonly baseUrl: string;
  readonly manifest: CivicAtlasHttpManifest;
  readonly session: CivicAtlasSession;
  graphPromise?: Promise<void>;
}

let civicCatalog: CivicAtlasCatalog | null = null;
let civicCatalogBaseUrl = "";
let primaryCivicCorpusId: string | null = null;
const civicCorpora = new Map<string, MountedCorpus>(); // keyed by typeCode (e.g. "ukpga")
const civicLoadPromises = new Map<string, Promise<MountedCorpus>>();

function getCatalogEntryByType(typeCode: string): CivicAtlasCatalogEntry | null {
  if (!civicCatalog) return null;
  return civicCatalog.corpora.find((c) => c.type === typeCode) ?? null;
}

function getCatalogEntryByStep(step: BasePairSpec): CivicAtlasCatalogEntry | null {
  if (!civicCatalog) return null;
  const pair = `${step.B0}:${step.B1}`;
  return (
    civicCatalog.corpora.find(
      (c) => c.typeCoord === pair && (!step.label || step.label === c.type),
    ) ?? null
  );
}

/**
 * Normalize Archive.org download URLs to their official CORS-enabled endpoint
 * (`https://archive.org/download/<item>/<path>` -> `https://cors.archive.org/cors/<item>/<path>`)
 * because Archive.org's direct `ia*.us.archive.org` redirects omit `Access-Control-Allow-Origin`
 * on binary `.car` files, whereas `cors.archive.org/cors/` returns HTTP 200 with full CORS headers.
 */
function normalizeRemoteAtlasUrl(url: string): string {
  const m = url.match(/^https?:\/\/(?:www\.)?archive\.org\/download\/(.+)$/i);
  if (m && m[1]) {
    return `https://cors.archive.org/cors/${m[1]}`;
  }
  return url;
}

async function mountSingleManifest(
  manifestUrl: string,
  expectedType?: string,
): Promise<MountedCorpus> {
  const normalizedUrl = normalizeRemoteAtlasUrl(manifestUrl);
  const res = await fetch(normalizedUrl);
  if (!res.ok) throw new Error(`Failed to fetch atlas manifest (${res.status}) from ${normalizedUrl}`);
  const manifest = (await res.json()) as CivicAtlasHttpManifest;
  const baseUrl = normalizedUrl.slice(0, normalizedUrl.lastIndexOf("/") + 1);
      const indexUrl = `${baseUrl}${manifest.indexCarFilename}`;
      const indexBytes = await fetchBytesWithProgress(indexUrl, `${manifest.corpusId} index`);
      const session = await CivicAtlasSession.fromIndexCarBytes(indexBytes, { verifyHashes: true });
  const typeCode =
    expectedType ??
    session.index.acts[0]?.type ??
    manifest.corpusId.replace(/^uk-/, "");
  const mounted: MountedCorpus = {
    corpusId: manifest.corpusId,
    type: typeCode,
    baseUrl,
    manifest,
    session,
  };
  civicCorpora.set(typeCode, mounted);
  return mounted;
}

async function ensureCivicCorpusByType(typeCode: string): Promise<MountedCorpus | null> {
  const existing = civicCorpora.get(typeCode);
  if (existing) return existing;
  const entry = getCatalogEntryByType(typeCode);
  if (!entry) return null;
  let inflight = civicLoadPromises.get(typeCode);
  if (!inflight) {
    const manifestUrl = `${civicCatalogBaseUrl}${entry.manifestPath}`;
    inflight = mountSingleManifest(manifestUrl, typeCode).finally(() => {
      civicLoadPromises.delete(typeCode);
    });
    civicLoadPromises.set(typeCode, inflight);
  }
  return inflight;
}

function emitCivicProgress(detail: {
  phase: "download" | "verify" | "done" | "error";
  label: string;
  loaded?: number;
  total?: number;
}): void {
  try {
    workerSelf.postMessage({ type: "civic-progress", ...detail });
  } catch {
    // Non-fatal
  }
}

async function fetchBytesWithProgress(url: string, label: string): Promise<Uint8Array> {
  emitCivicProgress({ phase: "download", label, loaded: 0, total: 0 });
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to fetch ${label} (${res.status}) from ${url}`);
  const totalHeader = Number(res.headers.get("content-length") || 0);
  const total = Number.isFinite(totalHeader) && totalHeader > 0 ? totalHeader : 0;

  if (!res.body || typeof res.body.getReader !== "function") {
    const bytes = new Uint8Array(await res.arrayBuffer());
    emitCivicProgress({ phase: "verify", label, loaded: bytes.byteLength, total: bytes.byteLength });
    return bytes;
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  let lastEmit = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      loaded += value.byteLength;
      const now = performance.now();
      if (now - lastEmit >= 120) {
        lastEmit = now;
        emitCivicProgress({ phase: "download", label, loaded, total });
      }
    }
  }
  const out = new Uint8Array(loaded);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  emitCivicProgress({ phase: "verify", label, loaded, total: total || loaded });
  return out;
}

async function ensureCorpusGraphLoaded(corpus: MountedCorpus): Promise<void> {
  if (corpus.session.isGraphLoaded()) return;
  if (!corpus.manifest.graphCarFilename) return;
  if (!corpus.graphPromise) {
    const graphUrl = `${corpus.baseUrl}${corpus.manifest.graphCarFilename}`;
    corpus.graphPromise = (async () => {
      const bytes = await fetchBytesWithProgress(graphUrl, `${corpus.corpusId} citation graph`);
      await corpus.session.loadGraphCarBytes(bytes, { verifyHashes: true });
    })().catch((err) => {
      delete corpus.graphPromise;
      throw err;
    });
  }
  await corpus.graphPromise;
}

async function ensureCorpusSliceLoaded(corpus: MountedCorpus, sliceId: string): Promise<void> {
  if (corpus.session.isSliceLoaded(sliceId)) return;
  const desc = corpus.session.getSliceDescriptor(sliceId);
  if (!desc) throw new Error(`Unknown civic slice "${sliceId}" in ${corpus.corpusId}`);
  const url = `${corpus.baseUrl.replace(/\/+$/, "")}/${desc.filename.replace(/^\/+/, "")}`;
  const bytes = await fetchBytesWithProgress(url, `shard ${sliceId}`);
  await corpus.session.loadSliceCarBytes(sliceId, bytes, { verifyHashes: true });
}

function getPrimaryMountedCorpus(): MountedCorpus | null {
  if (primaryCivicCorpusId) {
    for (const c of civicCorpora.values()) {
      if (c.corpusId === primaryCivicCorpusId) return c;
    }
  }
  return civicCorpora.values().next().value ?? null;
}

async function resolveCorpusForFrame(activeBases: readonly BasePairSpec[]): Promise<MountedCorpus | null> {
  if (activeBases.length >= 2) {
    const step1 = activeBases[1]!;
    // Check already-mounted corpora first
    for (const c of civicCorpora.values()) {
      const sample = c.session.index.acts.find((a) => a.baseCoords.length >= 2);
      if (sample && sample.baseCoords[1] === `${step1.B0}:${step1.B1}`) {
        return c;
      }
    }
    // Otherwise lazy-hydrate from federated catalog!
    const catEntry = getCatalogEntryByStep(step1);
    if (catEntry) {
      return ensureCivicCorpusByType(catEntry.type);
    }
  }
  return getPrimaryMountedCorpus();
}

async function resolveCorpusForActId(idPath: string): Promise<MountedCorpus | null> {
  const slashIdx = idPath.indexOf("/");
  if (slashIdx > 0) {
    const typeCode = idPath.slice(0, slashIdx);
    const byType = await ensureCivicCorpusByType(typeCode);
    if (byType && byType.session.getActEntry(idPath)) return byType;
  }
  for (const c of civicCorpora.values()) {
    if (c.session.getActEntry(idPath)) return c;
  }
  return null;
}

function buildCivicStatusPayload() {
  if (!civicCatalog && civicCorpora.size === 0) return { available: false };
  const primary = getPrimaryMountedCorpus();
  const loadedSlices: string[] = [];
  const allSlices = [];
  for (const c of civicCorpora.values()) {
    loadedSlices.push(...c.session.getLoadedSliceIds());
    allSlices.push(...c.session.index.slices);
  }
  return {
    available: true,
    federated: Boolean(civicCatalog),
    corpusId: civicCatalog ? "uk-all" : (primary?.corpusId ?? "uk"),
    generatedAt: civicCatalog?.generatedAt ?? primary?.session.index.generatedAt ?? "",
    rootSnapshotCid: primary?.session.rootSnapshotCid ?? "",
    totals: civicCatalog?.totals ?? primary?.session.index.totals,
    corpora: civicCatalog?.corpora ?? [],
    loadedCorpora: [...civicCorpora.keys()].sort(),
    slices: allSlices,
    loadedSlices: loadedSlices.sort(),
    manifest: primary?.manifest ?? null,
    catalog: civicCatalog,
  };
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim().replace(/^0x/i, "").replace(/\s+/g, "");
  if (clean.length === 0 || clean.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(clean)) {
    throw new Error("Invalid hex wire string");
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function parseBigIntParam(raw: unknown, fallback: bigint, min = 0n): bigint {
  if (typeof raw !== "string" && typeof raw !== "number" && typeof raw !== "bigint") return fallback;
  const s = String(raw).trim();
  if (!/^-?\d+$/.test(s)) return fallback;
  const v = BigInt(s);
  return v < min ? fallback : v;
}

function parseTimelineBall(body: Record<string, unknown>): TimelineBall {
  const q = parseBigIntParam(body["timelineModulus"], 1n, 1n);
  if (q === 1n) return ROOT_TIMELINE;
  const r = parseBigIntParam(body["timelineResidue"], 1n, 0n);
  return createTimelineBall(q, r);
}

function parseBaseSpecs(raw: unknown): BasePairSpec[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: BasePairSpec[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec["B0"] === "string" && typeof rec["B1"] === "string") {
      const lc = rec["localCenter"] as Record<string, unknown> | undefined;
      out.push({
        B0: rec["B0"],
        B1: rec["B1"],
        ...(typeof rec["label"] === "string" ? { label: rec["label"] } : {}),
        ...(lc && typeof lc["re"] === "number" && typeof lc["im"] === "number"
          ? { localCenter: { re: lc["re"], im: lc["im"] } }
          : {}),
      });
    }
  }
  return out;
}

function sameStep(a: FrameStep, b: FrameStep): boolean {
  if (a.B0 !== b.B0 || a.B1 !== b.B1) return false;
  if (a.label && b.label && a.label !== b.label) return false;
  return true;
}

function specsEqual(a: readonly FrameStep[], b: readonly FrameStep[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!sameStep(a[i]!, b[i]!)) return false;
  }
  return true;
}

function containerKey(specs: readonly FrameStep[]): string {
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

function loadLazyBrowserFrame(opts: {
  readonly activeBases: readonly BasePairSpec[];
  readonly timeline?: TimelineBall;
  readonly maxPortals?: number;
  readonly maxActiveMints?: number;
  readonly activeOffset?: number;
}) {
  const activeBases = opts.activeBases;
  const timeline = opts.timeline ?? ROOT_TIMELINE;
  const maxPortals = clampMaxPortals(opts.maxPortals);
  const maxActiveMints = Math.max(
    1,
    Math.min(HARD_MAX_ACTIVE_MINTS, Math.trunc(opts.maxActiveMints ?? DEFAULT_MAX_ACTIVE_MINTS)),
  );
  const decoratedActive: BasePairSpec[] = activeBases.map((s, idx) => {
    const prefix = activeBases
      .slice(0, idx + 1)
      .map((x) => `${x.B0}:${x.B1}`)
      .join("/");
    const label = s.label || dagStore.getBaseLabelForPath(prefix);
    return {
      ...s,
      ...(label !== undefined ? { label } : {}),
    };
  });
  const frame = describeContainerStack(decoratedActive);
  const storedMints = dagStore.collectReachableMints();

  let totalWorkspaceWireBytes = 0;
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

  const decorateSteps = (
    raw: readonly { readonly B0: string; readonly B1: string; readonly label?: string }[],
  ): FrameStep[] => {
    let prefix = "";
    return raw.map((s) => {
      const stepKey = `${s.B0}:${s.B1}`;
      prefix = prefix ? `${prefix}/${stepKey}` : stepKey;
      const savedLbl = dagStore.getBaseLabelForPath(prefix);
      const label = s.label || savedLbl;
      return {
        B0: s.B0,
        B1: s.B1,
        ...(label !== undefined ? { label } : {}),
      };
    });
  };

  const indexed = storedMints.map((sm) => {
    totalWorkspaceWireBytes += sm.wire.length;
    const steps: FrameStep[] = decorateSteps(sm.mint.place.bases);
    const key = containerKey(steps);
    let grp = containerMap.get(key);
    if (!grp) {
      grp = {
        key,
        label: formatContainerLabel(steps),
        baseSpecs: steps,
        depth: steps.length,
        count: 0,
        fullBytes: 0,
      };
      containerMap.set(key, grp);
    }
    grp.count++;
    grp.fullBytes += sm.wire.length;
    return { sm, steps };
  });

  const activeSteps: FrameStep[] = decorateSteps(activeBases);

  const plan: ProjectionPlan = projectFrame({
    mints: indexed.map((e) => ({ bases: e.steps })),
    activeBases: activeSteps,
    ...(timeline.modulus > 1n
      ? { lens: { modulus: timeline.modulus.toString(), residue: timeline.residue.toString() } }
      : {}),
    maxPortals,
  });

  const openChi = plan.policy === "open-chi";
  const passingByPortalKey = new Map<string, number>();
  const activeEntries: typeof indexed = [];

  for (const entry of indexed) {
    if (specsEqual(entry.steps, activeSteps)) {
      activeEntries.push(entry);
      continue;
    }
    if (entry.steps.length > activeSteps.length) {
      let matchesPrefix = true;
      for (let i = 0; i < activeSteps.length; i++) {
        if (!sameStep(activeSteps[i]!, entry.steps[i]!)) {
          matchesPrefix = false;
          break;
        }
      }
      if (matchesPrefix) {
        const nextStep = entry.steps[activeSteps.length]!;
        const pKey = portalKeyForStep(nextStep, activeSteps.length + 1, openChi);
        if (inTimelineBall(entry.sm.mint.p, timeline)) {
          passingByPortalKey.set(pKey, (passingByPortalKey.get(pKey) ?? 0) + 1);
        }
      }
    }
  }

  const totalActiveMints = activeEntries.length;
  const activeOffset =
    opts.activeOffset !== undefined
      ? Math.max(0, Math.min(Math.max(0, totalActiveMints - 1), Math.trunc(opts.activeOffset)))
      : Math.max(0, totalActiveMints - maxActiveMints);
  const pageEntries = activeEntries.slice(activeOffset, activeOffset + maxActiveMints);
  const hasMoreActiveMints = activeOffset > 0 || activeOffset + pageEntries.length < totalActiveMints;

  const landedMints: LandedMintPacket[] = pageEntries.map((entry) => {
    const baseLabels = entry.steps.map((s) => s.label);
    return landPersistedMint(entry.sm.wire, {
      cid: entry.sm.cid,
      ...(baseLabels.some((l) => l !== undefined) ? { baseLabels } : {}),
      includeRays: false,
      landingCache: coordsCache,
      resolveMediaManifest: (cid) => dagStore.getMediaManifest(cid),
    });
  });

  const activePrefix = activeSteps.map((s) => `${s.B0}:${s.B1}`).join("/");
  const portals = plan.portals.map((pp) => {
    const localCenter = resolveStepLocalCenter(pp.step);
    const stepPath = activePrefix
      ? `${activePrefix}/${pp.step.B0}:${pp.step.B1}`
      : `${pp.step.B0}:${pp.step.B1}`;
    const resolvedLabel = pp.step.label || dagStore.getBaseLabelForPath(stepPath);
    const enrichedStep: BasePairSpec = {
      B0: pp.step.B0,
      B1: pp.step.B1,
      ...(resolvedLabel !== undefined ? { label: resolvedLabel } : {}),
      localCenter,
    };
    const childSpecs = [...activeSteps, enrichedStep];
    return {
      key: pp.key,
      depth: pp.depth,
      step: enrichedStep,
      fullLabel: formatContainerLabel(childSpecs),
      localCenter,
      descendantCount: pp.descendantCount,
      passingCount: passingByPortalKey.get(pp.key) ?? 0,
      populated: true as const,
      childSpecs,
    };
  });

  const containers = Array.from(containerMap.values()).sort(
    (a, b) => a.depth - b.depth || b.count - a.count,
  );

  return {
    activeBases,
    frame,
    plan,
    portals,
    mints: landedMints,
    totalActiveMints,
    activeOffset,
    hasMoreActiveMints,
    totalWorkspaceMints: indexed.length,
    totalWorkspaceWireBytes,
    containers,
  };
}

async function persistPackets(
  packets: readonly LandedMintPacket[],
  reason: "mint-close" | "visit-handoff",
  note: string,
  includeRays = true,
) {
  const mintCids: string[] = [];
  const outPackets: LandedMintPacket[] = [];
  for (const pkt of packets) {
    if (pkt.baseSpecs && pkt.baseSpecs.length > 0) {
      await dagStore.rememberBaseLabels(pkt.baseSpecs);
    }
    const wire = hexToBytes(pkt.wireHex);
    const { cid } = await dagStore.putMintWire(wire);
    mintCids.push(cid);
    outPackets.push(
      includeRays
        ? { ...pkt, cid }
        : { ...pkt, cid, rayPaths: [], localRayPaths: [] },
    );
  }
  const snap = await dagStore.commitSnapshot({
    mintCids,
    reason,
    note,
  });
  return { packets: outPackets, snapshotCid: snap.cid };
}

async function ensureInit(opts?: { genesisUrl?: string | null }): Promise<void> {
  if (opts && "genesisUrl" in opts) genesisUrl = opts.genesisUrl || "";
  if (initialized) return;
  if (!initPromise) {
    initPromise = (async () => {
      await dagStore.init();
      // Optional genesis CAR bootstrap when `genesisUrl` is configured (empty = pristine 0-mint sky!)
      if (genesisUrl && !dagStore.hasLoadedGenesis && dagStore.getActiveHeadCid() === null) {
        try {
          const res = await fetch(genesisUrl);
          if (res.ok) {
            const bytes = new Uint8Array(await res.arrayBuffer());
            await dagStore.importCarV1(bytes, {
              pinToActiveWorkspace: true,
              note: "Æsahættr Genesis Sky CAR v1",
            });
            await dagStore.markGenesisLoaded();
          }
        } catch {
          // Offline or no genesis.car — start with a clean local sky
        }
      }
      initialized = true;
    })();
  }
  await initPromise;
}

async function buildInitPayload() {
  const lazy = loadLazyBrowserFrame({ activeBases: [], timeline: ROOT_TIMELINE });
  const primary = getPrimaryMountedCorpus();
  const merged = await mergeCivicAtlasIntoFrame({
    session: primary?.session ?? null,
    catalog: civicCatalog,
    ensureSliceLoaded: (sid) =>
      primary ? ensureCorpusSliceLoaded(primary, sid) : Promise.resolve(),
    activeBases: [],
    existingPortals: lazy.portals,
    existingMints: lazy.mints,
    existingContainers: lazy.containers,
    totalActiveMints: lazy.totalActiveMints,
    totalWorkspaceMints: lazy.totalWorkspaceMints,
    totalWorkspaceWireBytes: lazy.totalWorkspaceWireBytes,
    landingCache: coordsCache,
  });
  const anchorP =
    merged.mints[1] ? BigInt(merged.mints[1].p) : merged.mints[0] ? BigInt(merged.mints[0].p) : 1009n;
  const groove = buildGrooveState({ presetId: "root", p: anchorP, cellBits: 5 });
  return {
    serverVersion: "m8-v4",
    runtime: "browser-worker",
    presets: getTimelinePresets(),
    lensPresets: getPruferLensPresets(),
    wakes: getLandmarkWakes(),
    groove,
    mints: merged.mints,
    frame: lazy.frame,
    plan: lazy.plan,
    portals: merged.portals,
    containers: merged.containers,
    civicEdges: merged.civicEdges,
    totalActiveMints: merged.totalActiveMints,
    activeOffset: lazy.activeOffset,
    hasMoreActiveMints: lazy.hasMoreActiveMints,
    totalWorkspaceMints: merged.totalWorkspaceMints,
    totalWorkspaceWireBytes: merged.totalWorkspaceWireBytes,
    dag: dagStore.getSummary(),
  };
}

async function handleRpc(method: string, params: Record<string, unknown>, progress: (data: SkyBatch) => void): Promise<unknown> {
  await ensureInit(
    "genesisUrl" in params
      ? { genesisUrl: typeof params["genesisUrl"] === "string" ? params["genesisUrl"] : null }
      : undefined,
  );

  switch (method) {
    case "init":
      return buildInitPayload();

    case "groove": {
      const presetId = typeof params["preset"] === "string" ? params["preset"] : "root";
      const p = parseBigIntParam(params["p"], 1009n, 2n);
      const cellBitsRaw = params["cellBits"];
      const cellBits =
        cellBitsRaw !== undefined && cellBitsRaw !== "auto" && Number.isFinite(Number(cellBitsRaw))
          ? Number(cellBitsRaw)
          : undefined;
      const baseSpecs = parseBaseSpecs(params["bases"]);
      const coordSpaceRaw = params["coordSpace"];
      const coordSpace =
        coordSpaceRaw === "local" || coordSpaceRaw === "global" ? coordSpaceRaw : "auto";
      return buildGrooveState({
        presetId,
        ...(baseSpecs !== undefined ? { baseSpecs } : {}),
        p,
        ...(cellBits !== undefined ? { cellBits } : {}),
        coordSpace,
      });
    }

    case "frame": {
      const baseSpecs = parseBaseSpecs(params["baseSpecs"]) ?? [];
      if (baseSpecs.some((s) => s.label)) {
        await dagStore.rememberBaseLabels(baseSpecs);
      }
      const timeline = parseTimelineBall(params);
      const maxPortals =
        typeof params["maxPortals"] === "number" ? params["maxPortals"] : undefined;
      const maxActiveMints =
        typeof params["maxActiveMints"] === "number" ? params["maxActiveMints"] : undefined;
      const activeOffset =
        typeof params["activeOffset"] === "number" ? params["activeOffset"] : undefined;
      const lazy = loadLazyBrowserFrame({
        activeBases: baseSpecs,
        timeline,
        ...(maxPortals !== undefined ? { maxPortals } : {}),
        ...(maxActiveMints !== undefined ? { maxActiveMints } : {}),
        ...(activeOffset !== undefined ? { activeOffset } : {}),
      });
      const activeCorpus = await resolveCorpusForFrame(baseSpecs);
      const merged = await mergeCivicAtlasIntoFrame({
        session: activeCorpus?.session ?? null,
        catalog: civicCatalog,
        ensureSliceLoaded: (sid) =>
          activeCorpus ? ensureCorpusSliceLoaded(activeCorpus, sid) : Promise.resolve(),
        activeBases: baseSpecs,
        existingPortals: lazy.portals,
        existingMints: lazy.mints,
        existingContainers: lazy.containers,
        totalActiveMints: lazy.totalActiveMints,
        totalWorkspaceMints: lazy.totalWorkspaceMints,
        totalWorkspaceWireBytes: lazy.totalWorkspaceWireBytes,
        landingCache: coordsCache,
        ...(maxPortals !== undefined ? { maxPortals } : {}),
      });
      return {
        ...lazy.frame,
        enrichedSpecs: merged.enrichedActiveBases,
        plan: lazy.plan,
        portals: merged.portals,
        mints: merged.mints,
        containers: merged.containers,
        civicEdges: merged.civicEdges,
        totalActiveMints: merged.totalActiveMints,
        activeOffset: lazy.activeOffset,
        hasMoreActiveMints: lazy.hasMoreActiveMints,
        totalWorkspaceMints: merged.totalWorkspaceMints,
        totalWorkspaceWireBytes: merged.totalWorkspaceWireBytes,
      };
    }

    case "mint": {
      const presetId = typeof params["presetId"] === "string" ? params["presetId"] : undefined;
      const baseSpecs = parseBaseSpecs(params["baseSpecs"]);
      const timeline = parseTimelineBall(params);
      const mode = params["mode"] === "center" ? "center" : "text";
      const pStart = parseBigIntParam(params["pStart"], 1009n, 2n);
      const searchCellBits =
        typeof params["searchCellBits"] === "number" ? params["searchCellBits"] : undefined;

      const landed = mintAndLandPlace({
        ...(presetId !== undefined ? { presetId } : {}),
        ...(baseSpecs !== undefined ? { baseSpecs } : {}),
        timeline,
        mode,
        pStart,
        ...(typeof params["text"] === "string" ? { text: params["text"] } : {}),
        ...(typeof params["centerPeriod"] === "number" ? { centerPeriod: params["centerPeriod"] } : {}),
        ...(typeof params["centerIndex"] === "number" ? { centerIndex: params["centerIndex"] } : {}),
        ...(searchCellBits !== undefined ? { searchCellBits } : {}),
      });
      const persisted = await persistPackets([landed], "mint-close", `Minted ${landed.label}`);
      return {
        ...persisted.packets[0]!,
        snapshotCid: persisted.snapshotCid,
        dag: dagStore.getSummary(),
      };
    }

    case "mint-sequence": {
      const text = typeof params["text"] === "string" ? params["text"] : "";
      const profileRaw = params["profile"];
      const profile =
        typeof profileRaw === "string" || (profileRaw && typeof profileRaw === "object")
          ? (profileRaw as Parameters<typeof mintSequenceAndLand>[0]["profile"])
          : undefined;
      const chunkModeRaw = params["chunkMode"];
      const chunkMode =
        chunkModeRaw === "chars" || chunkModeRaw === "words" || chunkModeRaw === "auto"
          ? chunkModeRaw
          : "auto";
      const timeline = parseTimelineBall(params);
      const presetId = typeof params["presetId"] === "string" ? params["presetId"] : undefined;
      const baseSpecs = parseBaseSpecs(params["baseSpecs"]);
      const pStart = parseBigIntParam(params["pStart"], 1009n, 2n);
      const searchCellBits =
        typeof params["searchCellBits"] === "number" ? params["searchCellBits"] : undefined;

      const results = mintSequenceAndLand({
        text,
        ...(profile !== undefined ? { profile } : {}),
        chunkMode,
        timeline,
        ...(presetId !== undefined ? { presetId } : {}),
        ...(baseSpecs !== undefined ? { baseSpecs } : {}),
        pStart,
        ...(searchCellBits !== undefined ? { searchCellBits } : {}),
      });
      const persisted = await persistPackets(
        results,
        "mint-close",
        `Sequence "${text.slice(0, 24)}" (${results.length} mints)`,
      );
      return {
        mints: persisted.packets,
        snapshotCid: persisted.snapshotCid,
        dag: dagStore.getSummary(),
      };
    }

    case "visit": {
      const baseSpecs = parseBaseSpecs(params["baseSpecs"]) ?? [];
      const timeline = parseTimelineBall(params);
      const pStart = parseBigIntParam(params["pStart"], 1009n, 2n);
      const landed = mintAndLandPlace({
        baseSpecs,
        timeline,
        mode: "text",
        text: "",
        pStart,
        searchCellBits: 5,
      });
      const visitPacket: LandedMintPacket = {
        ...landed,
        isVisit: true,
        label: `∅ visit @ ${landed.containerLabel}`,
      };
      const persisted = await persistPackets(
        [visitPacket],
        "visit-handoff",
        `Visited container ${landed.containerLabel}`,
        false,
      );
      return {
        mint: persisted.packets[0]!,
        snapshotCid: persisted.snapshotCid,
        dag: dagStore.getSummary(),
      };
    }

    case 'ingest-url':
    case "ingest-file": {
      const dataBase64 = typeof params["dataBase64"] === "string" ? params["dataBase64"] : "";
      if (method === 'ingest-file' && !dataBase64) throw new Error("dataBase64 is required");
      const filename = typeof params["filename"] === "string" ? params["filename"] : "file.bin";
      const mimeType =
        typeof params["mimeType"] === "string" ? params["mimeType"] : "application/octet-stream";
      const baseSpecs = parseBaseSpecs(params["baseSpecs"]) ?? [];
      const timeline = parseTimelineBall(params);
      const pStart = parseBigIntParam(params["pStart"], 1009n, 2n);
      const searchCellBits =
        typeof params["searchCellBits"] === "number" ? params["searchCellBits"] : 7;

      const payload = method === 'ingest-url' ? await fetchBrowserDocument(String(params.url ?? ''))
        : { bytes: base64ToBytes(dataBase64), mimeType, filename };
      const stored = await dagStore.storeMediaPayload(payload);
      const mediaInfo = toLandedMediaInfo(stored.manifestCid, stored.manifest);
      const landed = mintAndLandPlace({
        baseSpecs,
        timeline,
        mode: "bytes",
        rawBytes: stored.leafBytes,
        labelOverride: stored.manifest.urlMeta
          ? (stored.manifest.urlMeta.title || stored.manifest.urlMeta.url).slice(0, 64)
          : `📎 ${filename}${baseSpecs.length > 0 ? ` @ ${formatContainerLabel(baseSpecs)}` : ""}`,
        media: mediaInfo,
        pStart,
        searchCellBits,
      });
      const persisted = await persistPackets([landed], "mint-close", `Ingested ${stored.manifest.urlMeta?.url ?? filename}`);
      return {
        ...persisted.packets[0]!,
        snapshotCid: persisted.snapshotCid,
        dag: dagStore.getSummary(),
      };
    }

    case 'sky-car':
      return skyArchives.export(String(params.rootCid), cid => dagStore.getBlock(cid));

    case 'ingest-urls': {
      const result = await ingestSkyBatch({
        urls: params.urls as string[], files: (params.files ?? []) as { name: string; bytes: Uint8Array }[],
        workspace: typeof params.workspace === 'string' ? params.workspace : dagStore.getActiveWorkspace(),
        extractLinks: params.extractLinks !== false,
      }, {
        putBlock: (cid, bytes) => dagStore.putVerifiedBlock(cid, bytes),
        async fetchUrl(url) {
          const doc = await fetchBrowserDocument(url);
          const { manifestCid, manifest } = await dagStore.storeMediaPayload(doc);
          return { manifestCid, manifest, bytes: doc.bytes };
        },
      }, progress);
      skyArchives.remember(result);
      return result;
    }

    case "mint-rays": {
      const cid = String(params["cid"] ?? "");
      const raw = dagStore.getBlock(cid);
      if (!raw) throw new Error("mint not found");
      return traceMintRays(raw);
    }

    case "local-minibrot": {
      const centerRe = Number(params["centerRe"] ?? -0.5);
      const centerIm = Number(params["centerIm"] ?? 0);
      const halfW = Number(params["halfW"] ?? 0.5);
      return findLocalMinibrotAtViewport({ centerRe, centerIm, halfW }) ?? { found: false };
    }

    case "allocate-named-base": {
      const label = typeof params["label"] === "string" ? params["label"].trim() : "";
      const occupiedStepKeys = Array.isArray(params["occupiedStepKeys"])
        ? params["occupiedStepKeys"].filter((x): x is string => typeof x === "string")
        : [];
      return allocateNamedBaseMinibrot({ label, occupiedStepKeys });
    }

    case "perturb-tile":
      return buildPerturbationTilePacket({
        centerRe:
          typeof params["centerRe"] === "string" || typeof params["centerRe"] === "number"
            ? params["centerRe"]
            : -0.5,
        centerIm:
          typeof params["centerIm"] === "string" || typeof params["centerIm"] === "number"
            ? params["centerIm"]
            : 0,
        halfW: Number(params["halfW"] ?? 1e-12),
        width: Number(params["width"] ?? 320),
        height: Number(params["height"] ?? 220),
        maxIter: Number(params["maxIter"] ?? 1200),
      });

    case "dag-summary":
      return dagStore.getSummary();

    case "dag-export":
      return dagStore.exportDagBundle();

    case "dag-export-car": {
      const bytes = dagStore.exportCarV1();
      return {
        workspace: dagStore.getActiveWorkspace(),
        bytes,
      };
    }

    case "dag-import-car": {
      const carBytes =
        params["bytes"] instanceof Uint8Array
          ? params["bytes"]
          : typeof params["dataBase64"] === "string"
            ? base64ToBytes(params["dataBase64"])
            : null;
      if (!carBytes) throw new Error("CAR v1 bytes are required");
      const res = await dagStore.importCarV1(carBytes, {
        pinToActiveWorkspace: true,
        note: typeof params["note"] === "string" ? params["note"] : "Imported CAR v1",
      });
      if (params["baseLabels"] && typeof params["baseLabels"] === "object") {
        await dagStore.mergeBaseLabels(params["baseLabels"] as Record<string, string>);
      }
      const baseSpecs = parseBaseSpecs(params["baseSpecs"]) ?? [];
      const timeline = parseTimelineBall(params);
      const lazy = loadLazyBrowserFrame({ activeBases: baseSpecs, timeline });
      return {
        imported: res,
        dag: dagStore.getSummary(),
        frame: {
          ...lazy.frame,
          plan: lazy.plan,
          portals: lazy.portals,
          mints: lazy.mints,
          containers: lazy.containers,
          totalActiveMints: lazy.totalActiveMints,
          activeOffset: lazy.activeOffset,
          hasMoreActiveMints: lazy.hasMoreActiveMints,
          totalWorkspaceMints: lazy.totalWorkspaceMints,
          totalWorkspaceWireBytes: lazy.totalWorkspaceWireBytes,
        },
      };
    }

    case "dag-export-wires": {
      const limitRaw = typeof params["limit"] === "number" ? params["limit"] : 64;
      const limit = Math.max(1, Math.min(256, Math.trunc(limitRaw)));
      const all = dagStore.collectReachableMints();
      const recent = all.slice(Math.max(0, all.length - limit));
      const wiresHex = recent.map((m) => {
        let hex = "";
        for (let i = 0; i < m.wire.length; i++) hex += m.wire[i]!.toString(16).padStart(2, "0");
        return hex;
      });
      return { wiresHex, total: all.length, baseLabels: dagStore.getAllBaseLabels() };
    }

    case "import-wires": {
      const rawList = Array.isArray(params["wiresHex"]) ? params["wiresHex"] : [];
      const existing = new Set(dagStore.collectReachableMints().map((m) => m.cid));
      const newlyMintedCids: string[] = [];
      let rejectedMints = 0;
      for (const item of rawList) {
        if (typeof item !== "string") continue;
        try {
          const wire = hexToBytes(item);
          const mint = deserializeMint(wire);
          const v = verifyMintGroove(mint, { timeline: ROOT_TIMELINE });
          if (!v.consistent) {
            rejectedMints++;
            continue;
          }
          const { cid } = await dagStore.putMintWire(wire);
          if (!existing.has(cid)) {
            existing.add(cid);
            newlyMintedCids.push(cid);
          }
        } catch {
          rejectedMints++;
        }
      }
      if (params["baseLabels"] && typeof params["baseLabels"] === "object") {
        await dagStore.mergeBaseLabels(params["baseLabels"] as Record<string, string>);
      }
      if (newlyMintedCids.length > 0) {
        await dagStore.commitSnapshot({
          mintCids: newlyMintedCids,
          reason: "peer-witness",
          note: typeof params["note"] === "string" ? params["note"] : "Imported swarm wires",
        });
      }
      const baseSpecs = parseBaseSpecs(params["baseSpecs"]) ?? [];
      const timeline = parseTimelineBall(params);
      const lazy = loadLazyBrowserFrame({ activeBases: baseSpecs, timeline });
      return {
        imported: {
          importedMints: newlyMintedCids.length,
          rejectedMints,
        },
        dag: dagStore.getSummary(),
        frame: {
          ...lazy.frame,
          plan: lazy.plan,
          portals: lazy.portals,
          mints: lazy.mints,
          containers: lazy.containers,
          totalActiveMints: lazy.totalActiveMints,
          activeOffset: lazy.activeOffset,
          hasMoreActiveMints: lazy.hasMoreActiveMints,
          totalWorkspaceMints: lazy.totalWorkspaceMints,
          totalWorkspaceWireBytes: lazy.totalWorkspaceWireBytes,
        },
      };
    }

    case "import-wire": {
      // Import a single lossless v4 wire molecule (e.g. from URL hash `#m=<hex>`)
      const wireHex = String(params["wireHex"] ?? "");
      const wire = hexToBytes(wireHex);
      const mint = deserializeMint(wire);
      const v = verifyMintGroove(mint, { timeline: ROOT_TIMELINE });
      if (!v.consistent) {
        throw new Error(
          `Shared molecule failed Layer-0 groove check (consistent=${v.consistent}, matchedDepth=${v.matchedDepth})`,
        );
      }
      const { cid } = await dagStore.putMintWire(wire);
      const alreadyReachable = dagStore.collectReachableMints().some((m) => m.cid === cid);
      if (!alreadyReachable) {
        await dagStore.commitSnapshot({
          mintCids: [cid],
          reason: "peer-witness",
          note: `Imported shared star |p=${mint.p.toString()}⟩ via URL`,
        });
      }
      const packet = landPersistedMint(wire, {
        cid,
        includeRays: true,
        landingCache: coordsCache,
        resolveMediaManifest: (mCid) => dagStore.getMediaManifest(mCid),
      });
      const baseSpecs = packet.baseSpecs;
      const lazy = loadLazyBrowserFrame({ activeBases: baseSpecs, timeline: ROOT_TIMELINE });
      return {
        mint: packet,
        dag: dagStore.getSummary(),
        frame: {
          ...lazy.frame,
          plan: lazy.plan,
          portals: lazy.portals,
          mints: lazy.mints,
          containers: lazy.containers,
          totalActiveMints: lazy.totalActiveMints,
          activeOffset: lazy.activeOffset,
          hasMoreActiveMints: lazy.hasMoreActiveMints,
          totalWorkspaceMints: lazy.totalWorkspaceMints,
          totalWorkspaceWireBytes: lazy.totalWorkspaceWireBytes,
        },
      };
    }

    case "dag-workspace": {
      const name = typeof params["name"] === "string" ? params["name"] : "sky";
      await dagStore.switchWorkspace(name);
      return buildInitPayload();
    }

    case "dag-reset": {
      const reloadGenesis = Boolean(params["reloadGenesis"]);
      await dagStore.resetAll({ keepGenesisFlag: !reloadGenesis });
      if (reloadGenesis && genesisUrl) {
        try {
          const res = await fetch(genesisUrl);
          if (res.ok) {
            const bytes = new Uint8Array(await res.arrayBuffer());
            await dagStore.importCarV1(bytes, {
              pinToActiveWorkspace: true,
              note: "Æsahættr Default Sky CAR v1",
            });
            await dagStore.markGenesisLoaded();
          }
        } catch {
          // stay empty if offline
        }
      }
      return buildInitPayload();
    }

    case "dag-sync-pull": {
      // Browser-native peer pull: supports pulling standard CAR v1 directly from any CORS-enabled
      // Æsahættr peer or Blind Witness Relay (`/v1/car` or `/v/<vaultId>/v1/car` or direct `.car` URL)!
      const rawUrl = String(params["peerUrl"] ?? "").trim();
      if (!rawUrl) throw new Error("peerUrl is required");
      const token = typeof params["bearerToken"] === "string" ? params["bearerToken"].trim() : "";
      const targetUrl =
        rawUrl.endsWith(".car") || rawUrl.includes("/v1/car")
          ? rawUrl
          : `${rawUrl.replace(/\/+$/, "")}/v1/car`;
      const headers: Record<string, string> = { accept: "application/vnd.ipld.car" };
      if (token) headers["authorization"] = `Bearer ${token}`;

      const res = await fetch(targetUrl, { headers });
      if (!res.ok) {
        throw new Error(`Peer CAR pull failed (${res.status} ${res.statusText}) from ${targetUrl}`);
      }
      const carBytes = new Uint8Array(await res.arrayBuffer());
      const imported = await dagStore.importCarV1(carBytes, {
        pinToActiveWorkspace: true,
        note: `CAR pull from ${rawUrl}`,
      });
      const baseSpecs = parseBaseSpecs(params["baseSpecs"]) ?? [];
      const timeline = parseTimelineBall(params);
      const lazy = loadLazyBrowserFrame({ activeBases: baseSpecs, timeline });
      return {
        sync: {
          peerUrl: targetUrl,
          skipped: imported.importedBlocks === 0,
          importedSnapshots: imported.importedSnapshots,
          importedMints: imported.importedMints,
          importedMediaBlocks: Math.max(
            0,
            imported.importedBlocks - imported.importedSnapshots - imported.importedMints,
          ),
          pagesFetched: 1,
          sinceCid: null,
          spectralResonance: null,
          equivocations: [],
        },
        dag: dagStore.getSummary(),
        frame: {
          ...lazy.frame,
          plan: lazy.plan,
          portals: lazy.portals,
          mints: lazy.mints,
          containers: lazy.containers,
          totalActiveMints: lazy.totalActiveMints,
          activeOffset: lazy.activeOffset,
          hasMoreActiveMints: lazy.hasMoreActiveMints,
          totalWorkspaceMints: lazy.totalWorkspaceMints,
          totalWorkspaceWireBytes: lazy.totalWorkspaceWireBytes,
        },
      };
    }

    case "dag-broker-discover":
      throw new Error(
        "Spectral Broker auto-discovery runs on a local Node peer (`npm run view`). In browser mode, paste any CORS-enabled peer or `.car` URL into Pull Delta!",
      );

    case "get-media": {
      const manifestCid = String(params["manifestCid"] ?? "");
      const loaded = dagStore.loadMediaBytes(manifestCid);
      if (!loaded) throw new Error("Media manifest not found in local IndexedDB");
      return {
        mimeType: loaded.manifest.mimeType,
        filename: loaded.manifest.filename,
        bytes: loaded.bytes,
      };
    }

    // ── Civic Legislation Atlas RPCs (pure browser Web Worker) ─────────────
    case "civic-load-atlas": {
      const rawManifestUrl = String(params["manifestUrl"] ?? "").trim();
      if (!rawManifestUrl) throw new Error("manifestUrl is required");
      const manifestUrl = normalizeRemoteAtlasUrl(rawManifestUrl);
      const res = await fetch(manifestUrl);
      if (!res.ok) throw new Error(`Failed to fetch atlas manifest (${res.status})`);
      const doc = (await res.json()) as Record<string, unknown>;
      const baseUrl = manifestUrl.slice(0, manifestUrl.lastIndexOf("/") + 1);

      // Reset previous mounts
      civicCatalog = null;
      civicCatalogBaseUrl = "";
      primaryCivicCorpusId = null;
      civicCorpora.clear();
      civicLoadPromises.clear();

      if (doc["kind"] === "aesa-civic-catalog-v1" && Array.isArray(doc["corpora"])) {
        const cat = doc as unknown as CivicAtlasCatalog;
        civicCatalog = cat;
        civicCatalogBaseUrl = baseUrl;
        primaryCivicCorpusId = cat.defaultCorpusId;
        // Eagerly hydrate ONLY the tiny default corpus index (e.g. `ukpga`) in the background/boot
        // so L0 search works immediately while all 18 types appear as instant portals in `Root M -> uk`!
        const defEntry =
          cat.corpora.find((c) => c.corpusId === cat.defaultCorpusId) ?? cat.corpora[0];
        if (defEntry) {
          await ensureCivicCorpusByType(defEntry.type).catch(() => null);
        }
      } else {
        const manifest = doc as unknown as CivicAtlasHttpManifest;
        const indexUrl = `${baseUrl}${manifest.indexCarFilename}`;
        const idxRes = await fetch(indexUrl);
        if (!idxRes.ok) throw new Error(`Failed to fetch atlas index CAR (${idxRes.status})`);
        const indexBytes = new Uint8Array(await idxRes.arrayBuffer());
        const session = await CivicAtlasSession.fromIndexCarBytes(indexBytes, { verifyHashes: true });
        const typeCode = session.index.acts[0]?.type ?? manifest.corpusId.replace(/^uk-/, "");
        civicCorpora.set(typeCode, {
          corpusId: manifest.corpusId,
          type: typeCode,
          baseUrl,
          manifest,
          session,
        });
        primaryCivicCorpusId = manifest.corpusId;
      }

      return buildCivicStatusPayload();
    }

    case "civic-status": {
      return buildCivicStatusPayload();
    }

    case "civic-search": {
      if (!civicCatalog && civicCorpora.size === 0) throw new Error("No Civic Atlas loaded");
      const q = String(params["q"] ?? "");
      const limit = Number(params["limit"] ?? 30);
      const xmlOnly = Boolean(params["xmlOnly"]);
      const yearMin =
        params["yearMin"] !== undefined && params["yearMin"] !== ""
          ? Number(params["yearMin"])
          : undefined;
      const yearMax =
        params["yearMax"] !== undefined && params["yearMax"] !== ""
          ? Number(params["yearMax"])
          : undefined;
      let type = typeof params["type"] === "string" && params["type"] ? params["type"] : undefined;

      // Auto-detect explicit type prefix in query (e.g. `uksi/2024/12`, `asp/2023/1`, `type:ssi`)
      const typeOp = q.match(/\btype:([a-z]+)\b/i);
      if (typeOp) type = typeOp[1]!.toLowerCase();
      const idPrefix = q.trim().match(/^([a-z]{2,6})\//i);
      if (!type && idPrefix && getCatalogEntryByType(idPrefix[1]!.toLowerCase())) {
        type = idPrefix[1]!.toLowerCase();
      }
      const cleanedQ = q.replace(/\btype:[a-z]+\b/gi, " ").trim();

      if (type) {
        await ensureCivicCorpusByType(type);
      } else if (civicCorpora.size === 0 && civicCatalog && civicCatalog.corpora.length > 0) {
        const defEntry =
          civicCatalog.corpora.find((c) => c.corpusId === civicCatalog!.defaultCorpusId) ??
          civicCatalog.corpora[0]!;
        await ensureCivicCorpusByType(defEntry.type);
      }

      const targets: MountedCorpus[] = type
        ? (civicCorpora.get(type) ? [civicCorpora.get(type)!] : [])
        : [...civicCorpora.values()];

      const t0 = performance.now();
      const allHits: L0ActSearchHit[] = [];
      for (const c of targets) {
        const sub = c.session.searchActs(cleanedQ, {
          limit,
          xmlOnly,
          ...(type ? { type } : {}),
          ...(yearMin !== undefined && Number.isFinite(yearMin) ? { yearMin } : {}),
          ...(yearMax !== undefined && Number.isFinite(yearMax) ? { yearMax } : {}),
        });
        allHits.push(...sub);
      }
      allHits.sort((a, b) => (b.score !== a.score ? b.score - a.score : b.act.year - a.act.year));
      return {
        query: q,
        elapsedMs: Math.round((performance.now() - t0) * 100) / 100,
        searchedCorpora: targets.map((c) => c.type),
        hits: allHits.slice(0, limit),
      };
    }

    case "civic-fulltext": {
      if (!civicCatalog && civicCorpora.size === 0) throw new Error("No Civic Atlas loaded");
      const q = String(params["q"] ?? "").trim();
      if (!q) return { query: "", elapsedMs: 0, searchedSlices: [], hits: [] };
      const limit = Number(params["limit"] ?? 25);
      const reqType = typeof params["type"] === "string" && params["type"] ? params["type"] : undefined;
      if (reqType) await ensureCivicCorpusByType(reqType);
      const targets = reqType
        ? (civicCorpora.get(reqType) ? [civicCorpora.get(reqType)!] : [])
        : [...civicCorpora.values()];
      if (targets.length === 0) throw new Error("No Civic Atlas corpus loaded");

      const explicitSlices: string[] = Array.isArray(params["slices"])
        ? (params["slices"] as string[])
        : [];
      const yearNum = typeof params["year"] === "number" ? params["year"] : Number(params["year"]);

      const searchedSlices: string[] = [];
      const mergedHits: L1SectionSearchHit[] = [];
      const t0 = performance.now();

      for (const corpus of targets) {
        let targetSlices: string[] = [];
        if (explicitSlices.length > 0) {
          targetSlices = explicitSlices.filter((sid) => corpus.session.getSliceDescriptor(sid) !== null);
        } else if (Number.isFinite(yearNum) && yearNum > 0) {
          targetSlices = corpus.session.index.slices
            .filter((s) => s.years.includes(yearNum))
            .slice(0, 6)
            .map((s) => s.sliceId);
        } else {
          const l0 = corpus.session.searchActs(q, { xmlOnly: true, limit: 25 });
          const set = new Set<string>(corpus.session.getLoadedSliceIds().slice(0, 3));
          for (const h of l0) {
            if (h.act.sliceId) set.add(h.act.sliceId);
            if (set.size >= 4) break;
          }
          if (set.size === 0) {
            for (const s of corpus.session.index.slices.slice(0, 3)) set.add(s.sliceId);
          }
          targetSlices = [...set];
        }
        for (const sid of targetSlices) {
          await ensureCorpusSliceLoaded(corpus, sid);
          searchedSlices.push(sid);
        }
        if (targetSlices.length > 0) {
          mergedHits.push(...corpus.session.searchSections(q, { sliceIds: targetSlices, limit }));
        }
      }

      mergedHits.sort((a, b) => b.score - a.score);
      const loadedSlices: string[] = [];
      for (const c of civicCorpora.values()) loadedSlices.push(...c.session.getLoadedSliceIds());
      return {
        query: q,
        elapsedMs: Math.round((performance.now() - t0) * 100) / 100,
        searchedSlices,
        loadedSlices: loadedSlices.sort(),
        hits: mergedHits.slice(0, limit),
      };
    }

    case "civic-act": {
      const idPath = String(params["id"] ?? "").trim();
      const corpus = await resolveCorpusForActId(idPath);
      if (!corpus) throw new Error(`Act "${idPath}" not found`);
      const entry = corpus.session.getActEntry(idPath);
      if (!entry) throw new Error(`Act "${idPath}" not found`);
      if (entry.sliceId) await ensureCorpusSliceLoaded(corpus, entry.sliceId);
      // Lazy-load external graph CAR when opening an Act so citations & inbound links are live!
      await ensureCorpusGraphLoaded(corpus).catch(() => {});
      const bundle = corpus.session.getActBundle(idPath);
      const graph = corpus.session.getActGraph(idPath);
      return {
        entry,
        yearBaseSpecs: buildCivicActYearSpecs(entry),
        bundle,
        graph: {
          outboundCount: graph.outbound.length,
          inboundCount: graph.inbound.length,
          outbound: graph.outbound.slice(0, 120),
          inbound: graph.inbound.slice(0, 120),
        },
        loadedSlices: corpus.session.getLoadedSliceIds(),
      };
    }

    case "civic-section": {
      const uri = String(params["uri"] ?? "").trim();
      const cid = String(params["cid"] ?? "").trim();
      if (uri) {
        const hashIdx = uri.indexOf("#");
        const actId = hashIdx > 0 ? uri.slice(0, hashIdx) : "";
        const corpus = await resolveCorpusForActId(actId);
        if (!corpus) throw new Error(`Section "${uri}" not found`);
        const entry = corpus.session.getActEntry(actId);
        if (entry?.sliceId) await ensureCorpusSliceLoaded(corpus, entry.sliceId);
        const res = corpus.session.getSectionByCanonicalUri(uri);
        if (!res) throw new Error(`Section "${uri}" not found`);
        return { sectionBlockCid: res.sectionBlockCid, section: res.section, actIdPath: res.act.idPath };
      }
      if (cid) {
        const sid = typeof params["sliceId"] === "string" ? params["sliceId"] : "";
        for (const corpus of civicCorpora.values()) {
          if (sid && corpus.session.getSliceDescriptor(sid)) {
            await ensureCorpusSliceLoaded(corpus, sid);
          }
          const section = corpus.session.getSectionBlock(cid);
          if (section) return { sectionBlockCid: cid, section };
        }
        throw new Error(`Section CID "${cid}" not found`);
      }
      throw new Error("uri or cid required");
    }

    case "civic-receipt": {
      const uri = String(params["uri"] ?? "").trim();
      const hashIdx = uri.indexOf("#");
      const actId = hashIdx > 0 ? uri.slice(0, hashIdx) : "";
      const corpus = await resolveCorpusForActId(actId);
      if (!corpus) throw new Error(`Clause "${uri}" not found`);
      const entry = corpus.session.getActEntry(actId);
      if (entry?.sliceId) await ensureCorpusSliceLoaded(corpus, entry.sliceId);
      const receipt = corpus.session.exportSectionReceiptCar(uri);
      return {
        filename: `${uri.replace(/[^a-zA-Z0-9_-]+/g, "_")}.receipt.car`,
        rootSnapshotCid: receipt.rootSnapshotCid,
        actMintCid: receipt.actMintCid,
        sectionBlockCid: receipt.sectionBlockCid,
        bytes: receipt.carBytes,
      };
    }

    case "civic-pin-act": {
      const idPath = String(params["idPath"] ?? "").trim();
      const corpus = await resolveCorpusForActId(idPath);
      if (!corpus) throw new Error(`Act "${idPath}" not found`);
      const entry = corpus.session.getActEntry(idPath);
      if (!entry?.sliceId || !entry.actMintCid) throw new Error(`Act "${idPath}" has no verifiable mint`);
      await ensureCorpusSliceLoaded(corpus, entry.sliceId);
      const actWire = corpus.session.getBlock(entry.actMintCid);
      const anchorWire = entry.anchorMintCid ? corpus.session.getBlock(entry.anchorMintCid) : null;
      if (!actWire) throw new Error("Act mint wire missing");
      const baseLabels = labelsForCivicAct(entry);
      const baseSpecs = entry.baseCoords.map((pair, idx) => {
        const [B0, B1] = pair.split(":");
        return { B0: B0!, B1: B1!, label: baseLabels[idx] ?? `b${idx}` };
      });
      await dagStore.rememberBaseLabels(baseSpecs);
      const mintCids: string[] = [];
      mintCids.push((await dagStore.putMintWire(actWire)).cid);
      if (anchorWire) mintCids.push((await dagStore.putMintWire(anchorWire)).cid);
      await dagStore.commitSnapshot({
        mintCids,
        reason: "peer-witness",
        note: `Pinned civic statute ${entry.idPath} (${entry.title})`,
      });
      const lazy = loadLazyBrowserFrame({ activeBases: baseSpecs, timeline: ROOT_TIMELINE });
      return {
        pinnedIdPath: entry.idPath,
        baseSpecs,
        dag: dagStore.getSummary(),
        frame: {
          ...lazy.frame,
          plan: lazy.plan,
          portals: lazy.portals,
          mints: lazy.mints,
          containers: lazy.containers,
          totalActiveMints: lazy.totalActiveMints,
          activeOffset: lazy.activeOffset,
          hasMoreActiveMints: lazy.hasMoreActiveMints,
          totalWorkspaceMints: lazy.totalWorkspaceMints,
          totalWorkspaceWireBytes: lazy.totalWorkspaceWireBytes,
        },
      };
    }

    default:
      throw new Error(`Unknown worker RPC method: ${method}`);
  }
}

type WorkerScopeLike = {
  addEventListener(type: "message", fn: (ev: { data: unknown }) => void): void;
  postMessage(data: unknown): void;
};

const workerSelf = globalThis as unknown as WorkerScopeLike;

workerSelf.addEventListener("message", async (ev) => {
  const msg = ev.data as { id: number; method: string; params?: Record<string, unknown> };
  if (!msg || typeof msg.id !== "number") return;
  try {
    const result = await handleRpc(msg.method, msg.params ?? {}, data => {
      workerSelf.postMessage({ id: msg.id, type: 'sky-progress', data });
    });
    workerSelf.postMessage({ id: msg.id, ok: true, data: result });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    workerSelf.postMessage({ id: msg.id, ok: false, error: message });
  }
});
