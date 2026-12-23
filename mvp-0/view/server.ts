/**
 * Zero-dependency local HTTP server for the Æsahættr Mandelbrot Spacetime Viewer (`view/`).
 *
 * Run with:
 *   npm run view
 *   # or: node --experimental-strip-types view/server.ts [--port 4173] [--store .aesa-store]
 *
 * Exposes:
 *   GET  /                      -> view/index.html (+ static ES modules)
 *   GET  /api/init              -> presets, wakes, groove, persisted workspace mints, DAG summary
 *   GET  /api/groove            -> ?preset=root&p=1009[&cellBits=5][&bases=JSON]
 *   POST /api/mint              -> mints v4 molecule, persists to Layer-1 DAG, cuts mint-close snapshot
 *   POST /api/mint-sequence     -> mints exploded sequence, persists & cuts single mint-close snapshot
 *   POST /api/visit             -> emits lightweight empty-payload (.1(0)) visit mint on container handoff
 *   POST /api/local-minibrot    -> JSON { centerRe, centerIm, halfW } (F2 viewport anchoring)
 *   POST /api/frame             -> JSON { baseSpecs } (F4 FrameStack soft-rebase summary)
 *   POST /api/perturb-tile      -> JSON { centerRe, centerIm, halfW, width, height, maxIter }
 *   GET  /api/dag/summary       -> live Layer-1 Witness DAG summary, wave spectrum & equivocations
 *   GET  /api/dag/snapshots     -> list snapshots (causal prevCIDs, mintCIDs, wave header, witnessSig)
 *   GET  /api/dag/export        -> export portable self-verifying DAG bundle (aesa-dag-bundle-v1)
 *   POST /api/dag/workspace     -> switch or create named local workspace (never deletes stored CIDs!)
 *   POST /api/dag/absorb        -> absorb & witness a peer snapshot bundle into local causal DAG
 */

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CivicAtlasSession, type L0ActSearchHit, type L1SectionSearchHit } from "../civic/atlas-reader.ts";
import type {
  CivicAtlasCatalog,
  CivicAtlasCatalogEntry,
  CivicAtlasHttpManifest,
} from "../civic/atlas-types.ts";
import {
  type BasePairSpec,
  type LandedMintPacket,
  allocateNamedBaseMinibrot,
  buildGrooveState,
  buildInitialShowcase,
  buildPerturbationTilePacket,
  findLocalMinibrotAtViewport,
  getLandmarkWakes,
  getPruferLensPresets,
  getTimelinePresets,
  mintAndLandPlace,
  mintSequenceAndLand,
  toLandedMediaInfo,
} from "./scene.ts";
import { loadLazyFrame, loadMintRaysByCid } from "./frame-loader.ts";
import { buildCivicActYearSpecs, labelsForCivicAct, mergeCivicAtlasIntoFrame } from "./civic-sky.ts";
import {
  DisposableLandingCache,
  defaultCacheDirForStore,
} from "./landing-cache.ts";
import {
  type TimelineBall,
  ROOT_TIMELINE,
  createTimelineBall,
} from "../core/time/index.ts";
import {
  MAX_MEDIA_BYTES,
  WitnessDagStore,
  fetchAndStoreUrlSnapshot,
  importCarV1,
  loadMediaContent,
  loadMediaManifest,
  storeMediaPayload,
} from "../storage/index.ts";
import { AesaNodeApi } from "../api/service.ts";
import { SkyArchives } from './sky-archive.ts';
import { ingestSkyBatch, MAX_SKY_CAR_BYTES, type SkyBatch } from './sky-ingest.ts';

const skyArchives = new SkyArchives();

const __dirname = dirname(fileURLToPath(import.meta.url));
const INDEX_PATH = join(__dirname, "index.html");

const STATIC_ASSETS: Readonly<Record<string, { file: string; mime: string }>> = {
  "/styles.css": { file: "styles.css", mime: "text/css; charset=utf-8" },
  "/backend.js": { file: "backend.js", mime: "application/javascript; charset=utf-8" },
  "/lorentz.js": { file: "lorentz.js", mime: "application/javascript; charset=utf-8" },
  "/state.js": { file: "state.js", mime: "application/javascript; charset=utf-8" },
  "/render2d.js": { file: "render2d.js", mime: "application/javascript; charset=utf-8" },
  "/render3d.js": { file: "render3d.js", mime: "application/javascript; charset=utf-8" },
  "/wasm-client.js": { file: "wasm-client.js", mime: "application/javascript; charset=utf-8" },
  "/pointer-utils.js": { file: "pointer-utils.js", mime: "application/javascript; charset=utf-8" },
  "/swarm-ui.js": { file: "swarm-ui.js", mime: "application/javascript; charset=utf-8" },
  "/civic-ui.js": { file: "civic-ui.js", mime: "application/javascript; charset=utf-8" },
  "/ui.js": { file: "ui.js", mime: "application/javascript; charset=utf-8" },
  "/app.js": { file: "app.js", mime: "application/javascript; charset=utf-8" },
  "/theatre-sky.js": { file: "../../site/viewer/theatre-sky.js", mime: "application/javascript; charset=utf-8" },
  "/sky-inquiry.js": { file: "../../site/viewer/sky-inquiry.js", mime: "application/javascript; charset=utf-8" },
  "/sky-camera.js": { file: "sky-camera.js", mime: "application/javascript; charset=utf-8" },
};

const WASM_BUILD_PATH = resolve(__dirname, "..", "bend", ".build", "aesa-verifier.wasm");
const WASM_PREBUILT_PATH = resolve(__dirname, "..", "bend", "wasm", "aesa-verifier.wasm");

function parsePort(): number {
  const idx = process.argv.indexOf("--port");
  if (idx !== -1 && process.argv[idx + 1]) {
    const n = Number(process.argv[idx + 1]);
    if (Number.isInteger(n) && n > 0 && n < 65536) return n;
  }
  const envPort = Number(process.env["PORT"]);
  if (Number.isInteger(envPort) && envPort > 0 && envPort < 65536) return envPort;
  return 4173;
}

function parseStoreDir(): string {
  const idx = process.argv.indexOf("--store");
  if (idx !== -1 && process.argv[idx + 1]) {
    return resolve(process.argv[idx + 1]!);
  }
  if (process.env["AESA_STORE"]) {
    return resolve(process.env["AESA_STORE"]!);
  }
  return resolve(__dirname, "..", ".aesa-store");
}

function parseCivicAtlasDir(): string {
  const idx = process.argv.indexOf("--civic-atlas");
  if (idx !== -1 && process.argv[idx + 1]) {
    return resolve(process.argv[idx + 1]!);
  }
  if (process.env["AESA_CIVIC_ATLAS"]) {
    return resolve(process.env["AESA_CIVIC_ATLAS"]!);
  }
  return resolve(__dirname, "..", "..", "data", "uk", "atlas");
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(body);
}

async function readJsonBody(
  req: IncomingMessage,
  maxBytes = 2 * 1024 * 1024,
): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) throw new Error("request body too large");
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  return text.trim() ? (JSON.parse(text) as Record<string, unknown>) : {};
}

function parseBigIntParam(raw: unknown, fallback: bigint, minVal = 2n): bigint {
  if (typeof raw === "bigint") return raw < minVal ? minVal : raw;
  if (typeof raw === "number" && Number.isFinite(raw)) {
    const v = BigInt(Math.trunc(raw));
    return v < minVal ? minVal : v;
  }
  if (typeof raw === "string") {
    const cleaned = raw.trim().replaceAll("_", "").replaceAll(",", "");
    if (/^\d+$/.test(cleaned)) {
      const v = BigInt(cleaned);
      return v < minVal ? minVal : v;
    }
    const sci = cleaned.match(/^(\d+)\s*(?:e|\*10\^)\s*(\d+)$/i);
    if (sci) {
      const v = BigInt(sci[1]!) * 10n ** BigInt(sci[2]!);
      return v < minVal ? minVal : v;
    }
    const pow10 = cleaned.match(/^10\^(\d+)$/);
    if (pow10) {
      const v = 10n ** BigInt(pow10[1]!);
      return v < minVal ? minVal : v;
    }
  }
  return fallback;
}

function parseBaseSpecs(raw: unknown): BasePairSpec[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: BasePairSpec[] = [];
  for (const item of raw) {
    if (
      item &&
      typeof item === "object" &&
      typeof (item as Record<string, unknown>)["B0"] === "string" &&
      typeof (item as Record<string, unknown>)["B1"] === "string"
    ) {
      const rec = item as Record<string, unknown>;
      out.push({
        B0: rec["B0"] as string,
        B1: rec["B1"] as string,
        ...(typeof rec["label"] === "string" ? { label: rec["label"] as string } : {}),
      });
    }
  }
  return out;
}

function parseTimelineBall(body: Record<string, unknown>): TimelineBall {
  const modRaw = body["timelineModulus"] ?? body["modulus"];
  const resRaw = body["timelineResidue"] ?? body["residue"];
  if (modRaw === undefined) return ROOT_TIMELINE;
  const modulus = parseBigIntParam(modRaw, 1n, 1n);
  if (modulus === 1n) return ROOT_TIMELINE;
  const residue = parseBigIntParam(resRaw, 1n, 0n);
  return createTimelineBall(modulus, residue);
}

// ---------------------------------------------------------------------------
// Layer-1 Append-Only Witness DAG Store (`.aesa-store/`)
// ---------------------------------------------------------------------------

const storeDir = parseStoreDir();
const dagStore = new WitnessDagStore({ storeDir });
const apiService = new AesaNodeApi(dagStore);
/** Disposable sidecar landing & prefix-index cache beside `.aesa-store/` (never inside a CID). */
const landingCache = new DisposableLandingCache(defaultCacheDirForStore(storeDir));

// ---------------------------------------------------------------------------
// Lazy Civic Legislation Atlas Loader (`data/uk/atlas` or `--civic-atlas`)
// Supports both federated `atlas-catalog.json` (all 18 types) & single `atlas-manifest.json`!
// ---------------------------------------------------------------------------

const civicAtlasDir = parseCivicAtlasDir();

interface ServerMountedCorpus {
  readonly corpusId: string;
  readonly type: string;
  readonly dir: string;
  readonly manifest: CivicAtlasHttpManifest;
  readonly session: CivicAtlasSession;
  graphPromise?: Promise<void>;
}

let serverCatalog: CivicAtlasCatalog | null = null;
let serverBootPromise: Promise<void> | null = null;
let serverPrimaryCorpusId: string | null = null;
const serverCorpora = new Map<string, ServerMountedCorpus>();
const serverCorpusPromises = new Map<string, Promise<ServerMountedCorpus | null>>();

async function mountServerManifestDir(
  dir: string,
  expectedType?: string,
): Promise<ServerMountedCorpus> {
  const manifestPath = join(dir, "atlas-manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as CivicAtlasHttpManifest;
  const indexBytes = new Uint8Array(await readFile(join(dir, manifest.indexCarFilename)));
  const session = await CivicAtlasSession.fromIndexCarBytes(indexBytes, { verifyHashes: true });
  const typeCode =
    expectedType ?? session.index.acts[0]?.type ?? manifest.corpusId.replace(/^uk-/, "");
  const mounted: ServerMountedCorpus = {
    corpusId: manifest.corpusId,
    type: typeCode,
    dir,
    manifest,
    session,
  };
  serverCorpora.set(typeCode, mounted);
  return mounted;
}

async function ensureServerCivicBoot(): Promise<boolean> {
  if (!serverBootPromise) {
    serverBootPromise = (async () => {
      const catalogPath = join(civicAtlasDir, "atlas-catalog.json");
      const manifestPath = join(civicAtlasDir, "atlas-manifest.json");
      if (existsSync(catalogPath)) {
        serverCatalog = JSON.parse(await readFile(catalogPath, "utf8")) as CivicAtlasCatalog;
        serverPrimaryCorpusId = serverCatalog.defaultCorpusId;
        const defEntry =
          serverCatalog.corpora.find((c) => c.corpusId === serverCatalog!.defaultCorpusId) ??
          serverCatalog.corpora[0];
        if (defEntry) {
          await ensureServerCorpusByType(defEntry.type).catch(() => null);
        }
      } else if (existsSync(manifestPath)) {
        const mounted = await mountServerManifestDir(civicAtlasDir);
        serverPrimaryCorpusId = mounted.corpusId;
      }
    })().catch((err) => {
      serverBootPromise = null;
      throw err;
    });
  }
  await serverBootPromise;
  return Boolean(serverCatalog || serverCorpora.size > 0);
}

async function ensureServerCorpusByType(typeCode: string): Promise<ServerMountedCorpus | null> {
  const existing = serverCorpora.get(typeCode);
  if (existing) return existing;
  if (!serverCatalog) return null;
  const entry = serverCatalog.corpora.find((c) => c.type === typeCode);
  if (!entry) return null;
  let inflight = serverCorpusPromises.get(typeCode);
  if (!inflight) {
    const subDir = dirname(join(civicAtlasDir, entry.manifestPath));
    inflight = mountServerManifestDir(subDir, typeCode)
      .catch(() => null)
      .finally(() => {
        serverCorpusPromises.delete(typeCode);
      });
    serverCorpusPromises.set(typeCode, inflight);
  }
  return inflight;
}

async function ensureServerGraphLoaded(corpus: ServerMountedCorpus): Promise<void> {
  if (corpus.session.isGraphLoaded()) return;
  if (!corpus.manifest.graphCarFilename) return;
  if (!corpus.graphPromise) {
    const graphPath = join(corpus.dir, corpus.manifest.graphCarFilename);
    corpus.graphPromise = (async () => {
      const bytes = new Uint8Array(await readFile(graphPath));
      await corpus.session.loadGraphCarBytes(bytes, { verifyHashes: true });
    })().catch((err) => {
      delete corpus.graphPromise;
      throw err;
    });
  }
  await corpus.graphPromise;
}

async function ensureServerSliceLoaded(corpus: ServerMountedCorpus, sliceId: string): Promise<void> {
  if (corpus.session.isSliceLoaded(sliceId)) return;
  const desc = corpus.session.getSliceDescriptor(sliceId);
  if (!desc) throw new Error(`Unknown civic slice "${sliceId}"`);
  const sliceBytes = new Uint8Array(await readFile(join(corpus.dir, desc.filename)));
  await corpus.session.loadSliceCarBytes(sliceId, sliceBytes, { verifyHashes: true });
}

function getPrimaryServerCorpus(): ServerMountedCorpus | null {
  if (serverPrimaryCorpusId) {
    for (const c of serverCorpora.values()) {
      if (c.corpusId === serverPrimaryCorpusId) return c;
    }
  }
  return serverCorpora.values().next().value ?? null;
}

async function resolveServerCorpusForFrame(
  activeBases: readonly BasePairSpec[],
): Promise<ServerMountedCorpus | null> {
  await ensureServerCivicBoot().catch(() => false);
  if (activeBases.length >= 2) {
    const step1 = activeBases[1]!;
    const pair = `${step1.B0}:${step1.B1}`;
    for (const c of serverCorpora.values()) {
      const sample = c.session.index.acts.find((a) => a.baseCoords.length >= 2);
      if (sample && sample.baseCoords[1] === pair) return c;
    }
    const catEntry: CivicAtlasCatalogEntry | undefined = serverCatalog?.corpora.find(
      (c) => c.typeCoord === pair && (!step1.label || step1.label === c.type),
    );
    if (catEntry) return ensureServerCorpusByType(catEntry.type);
  }
  return getPrimaryServerCorpus();
}

async function resolveServerCorpusForActId(idPath: string): Promise<ServerMountedCorpus | null> {
  await ensureServerCivicBoot().catch(() => false);
  const slashIdx = idPath.indexOf("/");
  if (slashIdx > 0) {
    const t = idPath.slice(0, slashIdx);
    const byType = await ensureServerCorpusByType(t);
    if (byType && byType.session.getActEntry(idPath)) return byType;
  }
  for (const c of serverCorpora.values()) {
    if (c.session.getActEntry(idPath)) return c;
  }
  return null;
}

/** Persist a freshly landed packet (or batch) into the Layer-1 DAG and cut a causal snapshot. */
function persistLandedMints(
  packets: readonly LandedMintPacket[],
  trigger: "genesis" | "mint-close" | "visit-handoff",
  note?: string,
  isVisit = false,
): { readonly packets: LandedMintPacket[]; readonly snapshotCid: string } {
  const mintCids: string[] = [];
  const enriched: LandedMintPacket[] = [];

  const snap = dagStore.withIndexBatch(() => {
    for (const pkt of packets) {
      const wire = hexToBytes(pkt.wireHex);
      const stored = dagStore.putMint(wire, {
        label: pkt.label,
        containerLabel: pkt.containerLabel,
        presetId: pkt.presetId,
        timelineModulus: pkt.timelineModulus,
        timelineResidue: pkt.timelineResidue,
        isVisit: isVisit || pkt.isVisit === true,
        baseLabels: pkt.baseSpecs.map((b) => b.label),
      });
      mintCids.push(stored.cid);
      enriched.push({ ...pkt, cid: stored.cid, isVisit: isVisit || pkt.isVisit === true });
    }

    return dagStore.appendSnapshot({
      trigger,
      mintCIDs: mintCids,
      ...(note !== undefined ? { note } : {}),
    });
  });

  return { packets: enriched, snapshotCid: snap.cid };
}

const AESA_CORE_CAR_PATH = resolve(__dirname, "..", "..", "site", "aesa-core.car");

/**
 * Initial workspace policy:
 *   - By default, seed a brand-new `default` workspace with the self-hosting Æsahættr source
 *     quine (`site/aesa-core.car`) so the codebase itself lives in `#camSphere` out of the box.
 *   - Pass `--empty` (or `AESA_EMPTY_SKY=1`) to start with a literal 0-mint sky.
 *   - Pass `--seed-demo` (or `AESA_SEED_DEMO=1`) to seed the legacy M7/M8 demo showcase instead.
 */
function ensureDefaultWorkspaceSeeded(): void {
  if (
    dagStore.getSummary().totalSnapshots !== 0 ||
    dagStore.getActiveWorkspace() !== "default"
  ) {
    return;
  }
  if (process.argv.includes("--empty") || process.env["AESA_EMPTY_SKY"] === "1") {
    return;
  }
  if (process.argv.includes("--seed-demo") || process.env["AESA_SEED_DEMO"] === "1") {
    const showcase = buildInitialShowcase();
    persistLandedMints(showcase.mints, "genesis", "Initial Æsahættr demo showcase snapshot");
    return;
  }
  if (existsSync(AESA_CORE_CAR_PATH)) {
    try {
      const carBytes = new Uint8Array(readFileSync(AESA_CORE_CAR_PATH));
      importCarV1(dagStore, carBytes, { workspace: "default", pinCausal: true });
    } catch (err) {
      console.warn(`[aesa-view] Could not import default aesa-core.car: ${String(err)}`);
    }
  }
}

/**
 * Load ONLY the active root frame (`baseSpecs = []`) on boot — never ray-lands nested subtrees
 * or ships heavy `rayPaths`/`localRayPaths` in bulk init.
 */
async function loadActiveWorkspaceInit(opts: {
  readonly baseSpecs?: readonly BasePairSpec[];
  readonly timeline?: TimelineBall;
  readonly maxPortals?: number;
} = {}) {
  ensureDefaultWorkspaceSeeded();
  const presets = getTimelinePresets();
  const lensPresets = getPruferLensPresets();
  const wakes = getLandmarkWakes();

  const activeBases = opts.baseSpecs ?? [];
  const lazy = loadLazyFrame(dagStore, {
    activeBases,
    timeline: opts.timeline ?? ROOT_TIMELINE,
    ...(opts.maxPortals !== undefined ? { maxPortals: opts.maxPortals } : {}),
    cache: landingCache,
  });

  // Project any mounted Civic Atlas (e.g. UK Legislation) directly into `#camSphere` as native lazy portals!
  const civicCorpus = await resolveServerCorpusForFrame(lazy.activeBases).catch(() => null);
  const merged = await mergeCivicAtlasIntoFrame({
    session: civicCorpus?.session ?? null,
    catalog: serverCatalog,
    ensureSliceLoaded: (sid) =>
      civicCorpus ? ensureServerSliceLoaded(civicCorpus, sid) : Promise.resolve(),
    activeBases: lazy.activeBases,
    existingPortals: lazy.portals,
    existingMints: lazy.mints,
    existingContainers: lazy.containers,
    totalActiveMints: lazy.totalActiveMints,
    totalWorkspaceMints: lazy.totalWorkspaceMints,
    totalWorkspaceWireBytes: lazy.totalWorkspaceWireBytes,
    landingCache,
    ...(opts.maxPortals !== undefined ? { maxPortals: opts.maxPortals } : {}),
  });

  const anchorP = merged.mints.length > 0 ? BigInt(merged.mints[merged.mints.length - 1]!.p) : 1009n;
  const groove = buildGrooveState({
    presetId: "root",
    ...(merged.enrichedActiveBases.length > 0 ? { baseSpecs: merged.enrichedActiveBases } : {}),
    p: anchorP,
    cellBits: 5,
  });

  return {
    serverVersion: "m8-v4",
    presets,
    lensPresets,
    wakes,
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

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");

    if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
      const html = await readFile(INDEX_PATH, "utf8");
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      res.end(html);
      return;
    }

    const staticAsset = req.method === "GET" ? STATIC_ASSETS[url.pathname] : undefined;
    if (staticAsset) {
      const body = await readFile(join(__dirname, staticAsset.file), "utf8");
      res.writeHead(200, { "content-type": staticAsset.mime, "cache-control": "no-store" });
      res.end(body);
      return;
    }

    if (req.method === "GET" && url.pathname === "/wasm/aesa-verifier.wasm") {
      let wasmBuf: Buffer;
      try {
        wasmBuf = await readFile(WASM_BUILD_PATH);
      } catch {
        wasmBuf = await readFile(WASM_PREBUILT_PATH);
      }
      res.writeHead(200, {
        "content-type": "application/wasm",
        "content-length": String(wasmBuf.length),
        "cache-control": "public, max-age=3600",
      });
      res.end(wasmBuf);
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/init") {
      sendJson(res, 200, await loadActiveWorkspaceInit());
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/groove") {
      const presetId = url.searchParams.get("preset") ?? "root";
      const p = parseBigIntParam(url.searchParams.get("p"), 1009n, 2n);
      const cellBitsRaw = url.searchParams.get("cellBits");
      const cellBits = cellBitsRaw && cellBitsRaw !== "auto" ? Number(cellBitsRaw) : undefined;
      const basesRaw = url.searchParams.get("bases");
      const baseSpecs = basesRaw ? parseBaseSpecs(JSON.parse(basesRaw)) : undefined;
      const coordSpaceRaw = url.searchParams.get("coordSpace");
      const coordSpace =
        coordSpaceRaw === "local" || coordSpaceRaw === "global" ? coordSpaceRaw : "auto";
      const packet = buildGrooveState({
        presetId,
        ...(baseSpecs !== undefined ? { baseSpecs } : {}),
        p,
        ...(cellBits !== undefined && Number.isFinite(cellBits) ? { cellBits } : {}),
        coordSpace,
      });
      sendJson(res, 200, packet);
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/mint") {
      const body = await readJsonBody(req);
      const presetId = typeof body["presetId"] === "string" ? body["presetId"] : undefined;
      const baseSpecs = parseBaseSpecs(body["baseSpecs"]);
      const timeline = parseTimelineBall(body);
      const mode = body["mode"] === "center" ? "center" : "text";
      const pStart = parseBigIntParam(body["pStart"], 1009n, 2n);
      const searchRaw = body["searchCellBits"];
      const searchCellBits =
        typeof searchRaw === "number" && Number.isFinite(searchRaw) ? searchRaw : undefined;

      const landed = mintAndLandPlace({
        ...(presetId !== undefined ? { presetId } : {}),
        ...(baseSpecs !== undefined ? { baseSpecs } : {}),
        timeline,
        mode,
        pStart,
        ...(typeof body["text"] === "string" ? { text: body["text"] } : {}),
        ...(typeof body["centerPeriod"] === "number" ? { centerPeriod: body["centerPeriod"] } : {}),
        ...(typeof body["centerIndex"] === "number" ? { centerIndex: body["centerIndex"] } : {}),
        ...(searchCellBits !== undefined ? { searchCellBits } : {}),
      });
      const persisted = persistLandedMints([landed], "mint-close", `Minted ${landed.label}`);
      sendJson(res, 200, {
        ...persisted.packets[0]!,
        snapshotCid: persisted.snapshotCid,
        dag: dagStore.getSummary(),
      });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/mint-sequence") {
      const body = await readJsonBody(req);
      const text = typeof body["text"] === "string" ? body["text"] : "";
      const profileRaw = body["profile"];
      const profile =
        typeof profileRaw === "string" || (profileRaw && typeof profileRaw === "object")
          ? (profileRaw as Parameters<typeof mintSequenceAndLand>[0]["profile"])
          : undefined;
      const chunkModeRaw = body["chunkMode"];
      const chunkMode =
        chunkModeRaw === "chars" || chunkModeRaw === "words" || chunkModeRaw === "auto"
          ? chunkModeRaw
          : "auto";
      const timeline = parseTimelineBall(body);
      const presetId = typeof body["presetId"] === "string" ? body["presetId"] : undefined;
      const baseSpecs = parseBaseSpecs(body["baseSpecs"]);
      const pStart = parseBigIntParam(body["pStart"], 1009n, 2n);
      const searchRaw = body["searchCellBits"];
      const searchCellBits =
        typeof searchRaw === "number" && Number.isFinite(searchRaw) ? searchRaw : undefined;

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
      const persisted = persistLandedMints(
        results,
        "mint-close",
        `Sequence "${text.slice(0, 24)}" (${results.length} mints)`,
      );
      sendJson(res, 200, {
        mints: persisted.packets,
        snapshotCid: persisted.snapshotCid,
        dag: dagStore.getSummary(),
      });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/visit") {
      // Optional Layer-1 empty-payload visit mint (.1(0) tip) on container frontier handoff
      const body = await readJsonBody(req);
      const baseSpecs = parseBaseSpecs(body["baseSpecs"]) ?? [];
      const timeline = parseTimelineBall(body);
      const pStart = parseBigIntParam(body["pStart"], 1009n, 2n);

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
      const persisted = persistLandedMints(
        [visitPacket],
        "visit-handoff",
        `Visited container ${landed.containerLabel}`,
        true,
      );
      sendJson(res, 200, {
        mint: persisted.packets[0]!,
        snapshotCid: persisted.snapshotCid,
        dag: dagStore.getSummary(),
      });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/ingest/file") {
      // Phase 8C: Chunk binary/image/audio/text file into Layer-1 IPLD blocks and mint 36-byte AESA CID pointer!
      const body = await readJsonBody(req, Math.ceil(MAX_MEDIA_BYTES * 1.45) + 65536);
      const dataBase64 = typeof body["dataBase64"] === "string" ? body["dataBase64"] : "";
      if (!dataBase64) throw new Error("dataBase64 is required");
      const filename =
        typeof body["filename"] === "string" && body["filename"].trim()
          ? body["filename"].trim().slice(0, 160)
          : "upload.bin";
      const mimeType =
        typeof body["mimeType"] === "string" && body["mimeType"].trim()
          ? body["mimeType"].trim()
          : "application/octet-stream";

      const bytes = new Uint8Array(Buffer.from(dataBase64, "base64"));
      const storedMedia = storeMediaPayload(dagStore, { bytes, mimeType, filename });
      const mediaInfo = toLandedMediaInfo(storedMedia.manifestCid, storedMedia.manifest);

      const presetId = typeof body["presetId"] === "string" ? body["presetId"] : undefined;
      const baseSpecs = parseBaseSpecs(body["baseSpecs"]);
      const timeline = parseTimelineBall(body);
      const pStart = parseBigIntParam(body["pStart"], 1009n, 2n);
      const searchRaw = body["searchCellBits"];
      const searchCellBits =
        typeof searchRaw === "number" && Number.isFinite(searchRaw) ? searchRaw : undefined;

      const icon =
        mediaInfo.kind === "image"
          ? "🖼"
          : mediaInfo.kind === "audio"
            ? "🎵"
            : mediaInfo.kind === "video"
              ? "🎬"
              : "📦";

      const landed = mintAndLandPlace({
        ...(presetId !== undefined ? { presetId } : {}),
        ...(baseSpecs !== undefined ? { baseSpecs } : {}),
        timeline,
        mode: "bytes",
        rawBytes: storedMedia.leafBytes,
        labelOverride: `${icon} ${filename}`,
        media: mediaInfo,
        pStart,
        ...(searchCellBits !== undefined ? { searchCellBits } : {}),
      });
      const persisted = persistLandedMints(
        [landed],
        "mint-close",
        `Ingested ${mediaInfo.kind} ${filename} (${bytes.length}B, ${storedMedia.manifest.chunks.length} chunks)`,
      );
      sendJson(res, 200, {
        ...persisted.packets[0]!,
        snapshotCid: persisted.snapshotCid,
        dag: dagStore.getSummary(),
      });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/ingest/urls/car') {
      const bytes = skyArchives.export(url.searchParams.get('root') ?? '', cid => dagStore.getRawBlock(cid));
      res.writeHead(200, { 'content-type': 'application/vnd.ipld.car', 'cache-control': 'no-store' });
      res.end(bytes);
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/ingest/urls') {
      if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) {
        sendJson(res, 403, { error: 'Use the local viewer to open sources' });
        return;
      }
      const body = await readJsonBody(req, Math.ceil(MAX_SKY_CAR_BYTES * 4 / 3) + 65536);
      if (!Array.isArray(body.urls) || body.urls.some(u => typeof u !== 'string') ||
          (body.files !== undefined && !Array.isArray(body.files)) ||
          (body.extractLinks !== undefined && typeof body.extractLinks !== 'boolean') ||
          (body.workspace !== undefined && typeof body.workspace !== 'string')) throw new Error('Invalid URL batch');
      const files = (body.files ?? []).map(file => {
        if (typeof file?.name !== 'string' || typeof file.dataBase64 !== 'string') throw new Error('Invalid document');
        const bytes = Buffer.from(file.dataBase64, 'base64');
        if (bytes.toString('base64') !== file.dataBase64) throw new Error('Invalid document encoding');
        return { name: file.name, bytes: new Uint8Array(bytes) };
      });
      const stream = req.headers.accept === 'application/x-ndjson';
      const write = (data: SkyBatch) => {
        if (!res.headersSent) res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' });
        res.write(JSON.stringify(data) + '\n');
      };
      const result = await ingestSkyBatch({ urls: body.urls, files,
        workspace: body.workspace ?? dagStore.getActiveWorkspace(), extractLinks: body.extractLinks !== false }, {
        putBlock: (cid, bytes) => dagStore.putRawBlock(cid, bytes),
        async fetchUrl(target) {
          const { manifestCid } = await fetchAndStoreUrlSnapshot(dagStore, target, { maxBytes: MAX_MEDIA_BYTES });
          const verified = loadMediaContent(dagStore, manifestCid);
          if (!verified) throw new Error('Missing URL snapshot');
          return { manifestCid, ...verified };
        },
      }, stream ? write : undefined);
      skyArchives.remember(result);
      if (stream) { write(result); res.end(); }
      else sendJson(res, 200, result);
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/ingest/url") {
      // Phase 8C: Fetch http(s) URL -> snapshot & chunk into Layer-1 IPLD -> mint 36-byte AESA CID pointer!
      const body = await readJsonBody(req);
      const targetUrl = typeof body["url"] === "string" ? body["url"].trim() : "";
      if (!targetUrl) throw new Error("url is required");

      const storedMedia = await fetchAndStoreUrlSnapshot(dagStore, targetUrl);
      const mediaInfo = toLandedMediaInfo(storedMedia.manifestCid, storedMedia.manifest);

      const presetId = typeof body["presetId"] === "string" ? body["presetId"] : undefined;
      const baseSpecs = parseBaseSpecs(body["baseSpecs"]);
      const timeline = parseTimelineBall(body);
      const pStart = parseBigIntParam(body["pStart"], 1009n, 2n);
      const searchRaw = body["searchCellBits"];
      const searchCellBits =
        typeof searchRaw === "number" && Number.isFinite(searchRaw) ? searchRaw : undefined;

      const title = (storedMedia.manifest.urlMeta?.title || targetUrl).slice(0, 64);
      const landed = mintAndLandPlace({
        ...(presetId !== undefined ? { presetId } : {}),
        ...(baseSpecs !== undefined ? { baseSpecs } : {}),
        timeline,
        mode: "bytes",
        rawBytes: storedMedia.leafBytes,
        labelOverride: `🔗 ${title}`,
        media: mediaInfo,
        pStart,
        ...(searchCellBits !== undefined ? { searchCellBits } : {}),
      });
      const persisted = persistLandedMints(
        [landed],
        "mint-close",
        `Ingested URL ${targetUrl} (${storedMedia.manifest.byteLength}B)`,
      );
      sendJson(res, 200, {
        ...persisted.packets[0]!,
        snapshotCid: persisted.snapshotCid,
        dag: dagStore.getSummary(),
      });
      return;
    }

    if (req.method === "GET" && url.pathname.startsWith("/api/media/")) {
      const rest = url.pathname.slice("/api/media/".length);
      if (rest.endsWith("/manifest")) {
        const mCid = rest.slice(0, -"/manifest".length);
        const manifest = loadMediaManifest(dagStore, mCid);
        if (!manifest) {
          sendJson(res, 404, { error: "media manifest not found" });
          return;
        }
        sendJson(res, 200, { manifestCid: mCid, manifest });
        return;
      }
      const mCid = rest;
      const loaded = loadMediaContent(dagStore, mCid);
      if (!loaded) {
        sendJson(res, 404, { error: "media content not found" });
        return;
      }
      // Serve raw HTML snapshots as text/plain when viewed inline to avoid active script execution
      const safeMime =
        loaded.manifest.mimeType === "text/html" ||
        loaded.manifest.mimeType === "application/xhtml+xml" ||
        loaded.manifest.mimeType === "image/svg+xml"
          ? "text/plain; charset=utf-8"
          : loaded.manifest.mimeType;
      res.writeHead(200, {
        "content-type": safeMime,
        "content-length": String(loaded.bytes.length),
        "cache-control": "public, max-age=31536000, immutable",
        "x-content-type-options": "nosniff",
        "content-disposition": `inline; filename="${loaded.manifest.filename.replace(/["\r\n]/g, "_")}"`,
      });
      res.end(Buffer.from(loaded.bytes));
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/dag/summary") {
      sendJson(res, 200, dagStore.getSummary());
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/dag/snapshots") {
      const ws = url.searchParams.get("workspace") ?? undefined;
      sendJson(res, 200, {
        workspace: ws ?? dagStore.getActiveWorkspace(),
        snapshots: dagStore.listSnapshots(ws),
        dag: dagStore.getSummary(),
      });
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/dag/export") {
      const cid = url.searchParams.get("cid") ?? undefined;
      sendJson(res, 200, dagStore.exportBundle(cid ?? dagStore.getHeadCid()));
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/dag/workspace") {
      const body = await readJsonBody(req);
      const name = typeof body["name"] === "string" ? body["name"] : "default";
      dagStore.switchWorkspace(name);
      sendJson(res, 200, await loadActiveWorkspaceInit());
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/dag/absorb") {
      const body = await readJsonBody(req);
      const snapB64 = typeof body["snapshotBase64"] === "string" ? body["snapshotBase64"] : "";
      if (!snapB64) throw new Error("snapshotBase64 is required");
      const snapshotBytes = new Uint8Array(Buffer.from(snapB64, "base64"));
      const rawMintMap = (body["mints"] as Record<string, string> | undefined) ?? {};
      const mintBlocks: Record<string, Uint8Array> = {};
      for (const [k, v] of Object.entries(rawMintMap)) {
        if (typeof v === "string") mintBlocks[k] = new Uint8Array(Buffer.from(v, "base64"));
      }
      const resAbsorb = dagStore.absorbPeerSnapshot({
        snapshotBytes,
        mintBlocks,
        ...(typeof body["note"] === "string" ? { note: body["note"] } : {}),
      });
      sendJson(res, 200, {
        ...resAbsorb,
        dag: dagStore.getSummary(),
      });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/dag/sync-pull") {
      const body = await readJsonBody(req);
      const peerUrl = typeof body["peerUrl"] === "string" ? body["peerUrl"].trim() : "";
      if (!peerUrl) throw new Error("peerUrl is required (e.g. http://127.0.0.1:4180)");
      const bearerToken =
        typeof body["bearerToken"] === "string" && body["bearerToken"].trim()
          ? body["bearerToken"].trim()
          : undefined;
      const note =
        typeof body["note"] === "string" && body["note"].trim()
          ? body["note"].trim()
          : undefined;
      const syncResult = await apiService.syncPullFromPeer(peerUrl, {
        ...(bearerToken !== undefined ? { bearerToken } : {}),
        ...(note !== undefined ? { note } : {}),
      });
      const baseSpecs = parseBaseSpecs(body["baseSpecs"]) ?? [];
      const timeline = parseTimelineBall(body);
      const frame = loadLazyFrame(dagStore, {
        activeBases: baseSpecs,
        timeline,
        cache: landingCache,
      });
      sendJson(res, 200, {
        sync: syncResult,
        dag: dagStore.getSummary(),
        frame: {
          ...frame.frame,
          plan: frame.plan,
          portals: frame.portals,
          mints: frame.mints,
          containers: frame.containers,
          totalActiveMints: frame.totalActiveMints,
          activeOffset: frame.activeOffset,
          hasMoreActiveMints: frame.hasMoreActiveMints,
          totalWorkspaceMints: frame.totalWorkspaceMints,
          totalWorkspaceWireBytes: frame.totalWorkspaceWireBytes,
        },
      });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/dag/broker-discover") {
      const body = await readJsonBody(req);
      const brokerUrl = typeof body["brokerUrl"] === "string" ? body["brokerUrl"].trim() : "";
      if (!brokerUrl) throw new Error("brokerUrl is required (e.g. http://127.0.0.1:4180)");
      const bearerToken =
        typeof body["bearerToken"] === "string" && body["bearerToken"].trim()
          ? body["bearerToken"].trim()
          : undefined;
      const discovered = await apiService.discoverFromBroker(brokerUrl, {
        topK: typeof body["topK"] === "number" ? body["topK"] : 5,
        minSimilarity: typeof body["minSimilarity"] === "number" ? body["minSimilarity"] : 0.2,
        autoSync: body["autoSync"] !== false,
        ...(bearerToken !== undefined ? { bearerToken, peerBearerToken: bearerToken } : {}),
      });
      const baseSpecs = parseBaseSpecs(body["baseSpecs"]) ?? [];
      const timeline = parseTimelineBall(body);
      const frame = loadLazyFrame(dagStore, {
        activeBases: baseSpecs,
        timeline,
        cache: landingCache,
      });
      sendJson(res, 200, {
        discovered,
        dag: dagStore.getSummary(),
        frame: {
          ...frame.frame,
          plan: frame.plan,
          portals: frame.portals,
          mints: frame.mints,
          containers: frame.containers,
          totalActiveMints: frame.totalActiveMints,
          activeOffset: frame.activeOffset,
          hasMoreActiveMints: frame.hasMoreActiveMints,
          totalWorkspaceMints: frame.totalWorkspaceMints,
          totalWorkspaceWireBytes: frame.totalWorkspaceWireBytes,
        },
      });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/local-minibrot") {
      const body = await readJsonBody(req);
      const centerRe = Number(body["centerRe"] ?? -0.5);
      const centerIm = Number(body["centerIm"] ?? 0);
      const halfW = Number(body["halfW"] ?? 0.5);
      const hit = findLocalMinibrotAtViewport({ centerRe, centerIm, halfW });
      sendJson(res, 200, hit ?? { found: false });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/allocate-named-base") {
      const body = await readJsonBody(req);
      const label = typeof body["label"] === "string" ? body["label"].trim() : "";
      const occupiedStepKeys = Array.isArray(body["occupiedStepKeys"])
        ? body["occupiedStepKeys"].filter((x): x is string => typeof x === "string")
        : [];
      const hit = allocateNamedBaseMinibrot({ label, occupiedStepKeys });
      sendJson(res, 200, hit);
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/frame") {
      const body = await readJsonBody(req);
      const baseSpecs = parseBaseSpecs(body["baseSpecs"]) ?? [];
      const timeline = parseTimelineBall(body);
      const maxPortalsRaw = body["maxPortals"];
      const maxPortals =
        typeof maxPortalsRaw === "number" && Number.isFinite(maxPortalsRaw)
          ? maxPortalsRaw
          : undefined;
      const maxActiveRaw = body["maxActiveMints"];
      const maxActiveMints =
        typeof maxActiveRaw === "number" && Number.isFinite(maxActiveRaw)
          ? maxActiveRaw
          : undefined;
      const offsetRaw = body["activeOffset"];
      const activeOffset =
        typeof offsetRaw === "number" && Number.isFinite(offsetRaw)
          ? offsetRaw
          : undefined;
      const lazy = loadLazyFrame(dagStore, {
        activeBases: baseSpecs,
        timeline,
        ...(maxPortals !== undefined ? { maxPortals } : {}),
        ...(maxActiveMints !== undefined ? { maxActiveMints } : {}),
        ...(activeOffset !== undefined ? { activeOffset } : {}),
        cache: landingCache,
      });
      const civicCorpus = await resolveServerCorpusForFrame(baseSpecs).catch(() => null);
      const merged = await mergeCivicAtlasIntoFrame({
        session: civicCorpus?.session ?? null,
        catalog: serverCatalog,
        ensureSliceLoaded: (sid) =>
          civicCorpus ? ensureServerSliceLoaded(civicCorpus, sid) : Promise.resolve(),
        activeBases: baseSpecs,
        existingPortals: lazy.portals,
        existingMints: lazy.mints,
        existingContainers: lazy.containers,
        totalActiveMints: lazy.totalActiveMints,
        totalWorkspaceMints: lazy.totalWorkspaceMints,
        totalWorkspaceWireBytes: lazy.totalWorkspaceWireBytes,
        landingCache,
        ...(maxPortals !== undefined ? { maxPortals } : {}),
      });
      sendJson(res, 200, {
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
      });
      return;
    }

    if (req.method === "GET" && url.pathname.startsWith("/api/mint/") && url.pathname.endsWith("/rays")) {
      const cid = decodeURIComponent(
        url.pathname.slice("/api/mint/".length, -"/rays".length),
      );
      const traced = loadMintRaysByCid(dagStore, cid);
      if (!traced) {
        sendJson(res, 404, { error: "mint not found" });
        return;
      }
      sendJson(res, 200, traced);
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/perturb-tile") {
      const body = await readJsonBody(req);
      const packet = buildPerturbationTilePacket({
        centerRe:
          typeof body["centerRe"] === "string" || typeof body["centerRe"] === "number"
            ? body["centerRe"]
            : -0.5,
        centerIm:
          typeof body["centerIm"] === "string" || typeof body["centerIm"] === "number"
            ? body["centerIm"]
            : 0,
        halfW: Number(body["halfW"] ?? 1e-12),
        width: Number(body["width"] ?? 320),
        height: Number(body["height"] ?? 220),
        maxIter: Number(body["maxIter"] ?? 1200),
      });
      sendJson(res, 200, packet);
      return;
    }

    // -----------------------------------------------------------------------
    // Civic Legislation Atlas API (`/api/civic/*`)
    // -----------------------------------------------------------------------

    if (req.method === "GET" && url.pathname === "/api/civic/status") {
      const ok = await ensureServerCivicBoot().catch(() => false);
      if (!ok) {
        sendJson(res, 200, { available: false, atlasDir: civicAtlasDir });
        return;
      }
      const primary = getPrimaryServerCorpus();
      const loadedSlices: string[] = [];
      const allSlices = [];
      for (const c of serverCorpora.values()) {
        loadedSlices.push(...c.session.getLoadedSliceIds());
        allSlices.push(...c.session.index.slices);
      }
      sendJson(res, 200, {
        available: true,
        federated: Boolean(serverCatalog),
        corpusId: serverCatalog ? "uk-all" : (primary?.corpusId ?? "uk"),
        generatedAt: serverCatalog?.generatedAt ?? primary?.session.index.generatedAt ?? "",
        rootSnapshotCid: primary?.session.rootSnapshotCid ?? "",
        totals: serverCatalog?.totals ?? primary?.session.index.totals,
        corpora: serverCatalog?.corpora ?? [],
        loadedCorpora: [...serverCorpora.keys()].sort(),
        slices: allSlices,
        loadedSlices: loadedSlices.sort(),
        manifest: primary?.manifest ?? null,
        catalog: serverCatalog,
      });
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/civic/search") {
      const ok = await ensureServerCivicBoot().catch(() => false);
      if (!ok) {
        sendJson(res, 404, { error: "Civic atlas not found. Run `npm run emit:uk` first." });
        return;
      }
      const q = url.searchParams.get("q") ?? "";
      const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit") ?? 30) || 30));
      const xmlOnly = url.searchParams.get("xmlOnly") === "1";
      let type = url.searchParams.get("type") || undefined;
      const yearMinRaw = url.searchParams.get("yearMin");
      const yearMaxRaw = url.searchParams.get("yearMax");

      const typeOp = q.match(/\btype:([a-z]+)\b/i);
      if (typeOp) type = typeOp[1]!.toLowerCase();
      const idPrefix = q.trim().match(/^([a-z]{2,6})\//i);
      if (!type && idPrefix && serverCatalog?.corpora.some((c) => c.type === idPrefix[1]!.toLowerCase())) {
        type = idPrefix[1]!.toLowerCase();
      }
      const cleanedQ = q.replace(/\btype:[a-z]+\b/gi, " ").trim();

      if (type) await ensureServerCorpusByType(type);
      const targets = type
        ? (serverCorpora.get(type) ? [serverCorpora.get(type)!] : [])
        : [...serverCorpora.values()];

      const t0 = performance.now();
      const allHits: L0ActSearchHit[] = [];
      for (const c of targets) {
        allHits.push(
          ...c.session.searchActs(cleanedQ, {
            limit,
            xmlOnly,
            ...(type ? { type } : {}),
            ...(yearMinRaw ? { yearMin: Number(yearMinRaw) } : {}),
            ...(yearMaxRaw ? { yearMax: Number(yearMaxRaw) } : {}),
          }),
        );
      }
      allHits.sort((a, b) => (b.score !== a.score ? b.score - a.score : b.act.year - a.act.year));
      sendJson(res, 200, {
        query: q,
        elapsedMs: Math.round((performance.now() - t0) * 100) / 100,
        searchedCorpora: targets.map((c) => c.type),
        hits: allHits.slice(0, limit),
      });
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/civic/fulltext") {
      const ok = await ensureServerCivicBoot().catch(() => false);
      if (!ok) {
        sendJson(res, 404, { error: "Civic atlas not found" });
        return;
      }
      const q = (url.searchParams.get("q") ?? "").trim();
      if (!q) {
        sendJson(res, 200, { query: "", elapsedMs: 0, searchedSlices: [], hits: [] });
        return;
      }
      const limit = Math.min(80, Math.max(1, Number(url.searchParams.get("limit") ?? 25) || 25));
      const slicesParam = url.searchParams.get("slices");
      const yearParam = url.searchParams.get("year");
      const reqType = url.searchParams.get("type") || undefined;
      if (reqType) await ensureServerCorpusByType(reqType);
      const targets = reqType
        ? (serverCorpora.get(reqType) ? [serverCorpora.get(reqType)!] : [])
        : [...serverCorpora.values()];

      const explicitSlices = slicesParam
        ? slicesParam.split(",").map((s) => s.trim()).filter(Boolean)
        : [];
      const searchedSlices: string[] = [];
      const mergedHits: L1SectionSearchHit[] = [];
      const t0 = performance.now();

      for (const corpus of targets) {
        let targetSlices: string[] = [];
        if (explicitSlices.length > 0) {
          targetSlices = explicitSlices.filter((sid) => corpus.session.getSliceDescriptor(sid) !== null);
        } else if (yearParam && /^\d{4}$/.test(yearParam)) {
          const y = Number(yearParam);
          targetSlices = corpus.session.index.slices
            .filter((s) => s.years.includes(y))
            .slice(0, 6)
            .map((s) => s.sliceId);
        } else {
          const l0 = corpus.session.searchActs(q, { xmlOnly: true, limit: 25 });
          const set = new Set<string>(corpus.session.getLoadedSliceIds().slice(0, 3));
          for (const h of l0) {
            if (h.act.sliceId) set.add(h.act.sliceId);
            if (set.size >= 6) break;
          }
          if (set.size === 0) {
            for (const s of corpus.session.index.slices.slice(0, 4)) set.add(s.sliceId);
          }
          targetSlices = [...set];
        }
        for (const sid of targetSlices) {
          await ensureServerSliceLoaded(corpus, sid);
          searchedSlices.push(sid);
        }
        if (targetSlices.length > 0) {
          mergedHits.push(...corpus.session.searchSections(q, { sliceIds: targetSlices, limit }));
        }
      }

      mergedHits.sort((a, b) => b.score - a.score);
      const loadedSlices: string[] = [];
      for (const c of serverCorpora.values()) loadedSlices.push(...c.session.getLoadedSliceIds());
      sendJson(res, 200, {
        query: q,
        elapsedMs: Math.round((performance.now() - t0) * 100) / 100,
        searchedSlices,
        loadedSlices: loadedSlices.sort(),
        hits: mergedHits.slice(0, limit),
      });
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/civic/act") {
      const idPath = (url.searchParams.get("id") ?? "").trim();
      const corpus = await resolveServerCorpusForActId(idPath);
      if (!corpus) {
        sendJson(res, 404, { error: `Act "${idPath}" not found in atlas` });
        return;
      }
      const entry = corpus.session.getActEntry(idPath);
      if (!entry) {
        sendJson(res, 404, { error: `Act "${idPath}" not found in atlas` });
        return;
      }
      if (entry.sliceId) {
        await ensureServerSliceLoaded(corpus, entry.sliceId);
      }
      await ensureServerGraphLoaded(corpus).catch(() => {});
      const bundle = corpus.session.getActBundle(idPath);
      const graph = corpus.session.getActGraph(idPath);
      sendJson(res, 200, {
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
      });
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/civic/section") {
      const uri = (url.searchParams.get("uri") ?? "").trim();
      const cid = (url.searchParams.get("cid") ?? "").trim();
      if (uri) {
        const hashIdx = uri.indexOf("#");
        const actId = hashIdx > 0 ? uri.slice(0, hashIdx) : uri;
        const corpus = await resolveServerCorpusForActId(actId);
        if (!corpus) {
          sendJson(res, 404, { error: `Section "${uri}" not found` });
          return;
        }
        const entry = corpus.session.getActEntry(actId);
        if (entry?.sliceId) await ensureServerSliceLoaded(corpus, entry.sliceId);
        const resolved = corpus.session.getSectionByCanonicalUri(uri);
        if (!resolved) {
          sendJson(res, 404, { error: `Section "${uri}" not found` });
          return;
        }
        sendJson(res, 200, {
          sectionBlockCid: resolved.sectionBlockCid,
          section: resolved.section,
          actIdPath: resolved.act.idPath,
        });
        return;
      }
      if (cid) {
        await ensureServerCivicBoot().catch(() => false);
        const sliceId = url.searchParams.get("sliceId");
        for (const corpus of serverCorpora.values()) {
          if (sliceId && corpus.session.getSliceDescriptor(sliceId)) {
            await ensureServerSliceLoaded(corpus, sliceId);
          }
          const section = corpus.session.getSectionBlock(cid);
          if (section) {
            sendJson(res, 200, { sectionBlockCid: cid, section });
            return;
          }
        }
        sendJson(res, 404, { error: `Section CID "${cid}" not loaded` });
        return;
      }
      sendJson(res, 400, { error: "uri or cid query parameter required" });
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/civic/receipt") {
      const uri = (url.searchParams.get("uri") ?? "").trim();
      const hashIdx = uri.indexOf("#");
      if (hashIdx <= 0) {
        sendJson(res, 400, { error: "Expected canonical URI like ukpga/1998/42#section-6" });
        return;
      }
      const actId = uri.slice(0, hashIdx);
      const corpus = await resolveServerCorpusForActId(actId);
      if (!corpus) {
        sendJson(res, 404, { error: `Act not found for ${uri}` });
        return;
      }
      const entry = corpus.session.getActEntry(actId);
      if (!entry?.sliceId) {
        sendJson(res, 404, { error: `Act not found for ${uri}` });
        return;
      }
      await ensureServerSliceLoaded(corpus, entry.sliceId);
      const receipt = corpus.session.exportSectionReceiptCar(uri);
      const safeName = `${uri.replace(/[^a-zA-Z0-9_-]+/g, "_")}.receipt.car`;
      res.writeHead(200, {
        "content-type": "application/vnd.ipld.car",
        "content-disposition": `attachment; filename="${safeName}"`,
        "content-length": String(receipt.carBytes.byteLength),
        "x-aesa-root-cid": receipt.rootSnapshotCid,
        "x-aesa-mint-cid": receipt.actMintCid,
        "x-aesa-section-cid": receipt.sectionBlockCid,
        "cache-control": "no-store",
      });
      res.end(Buffer.from(receipt.carBytes));
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/civic/pin-act") {
      const body = await readJsonBody(req);
      const idPath = typeof body["idPath"] === "string" ? body["idPath"].trim() : "";
      const corpus = await resolveServerCorpusForActId(idPath);
      if (!corpus) {
        sendJson(res, 404, { error: `Act "${idPath}" not found` });
        return;
      }
      const entry = corpus.session.getActEntry(idPath);
      if (!entry?.sliceId || !entry.actMintCid || !entry.bundleCid) {
        sendJson(res, 404, { error: `Act "${idPath}" has no verifiable Layer-0 mint` });
        return;
      }
      await ensureServerSliceLoaded(corpus, entry.sliceId);
      const actMintWire = corpus.session.getBlock(entry.actMintCid);
      const anchorMintWire = entry.anchorMintCid ? corpus.session.getBlock(entry.anchorMintCid) : null;
      const bundleRaw = corpus.session.getBlock(entry.bundleCid);
      if (!actMintWire || !bundleRaw) {
        sendJson(res, 500, { error: "Act blocks missing from loaded slice" });
        return;
      }
      const baseLabels = [...labelsForCivicAct(entry)];
      const importedMintCids: string[] = [];
      dagStore.withIndexBatch(() => {
        const storedPtr = dagStore.putMint(actMintWire, {
          label: `${entry.idPath} — ${entry.title}`,
          containerLabel: baseLabels.join(" / "),
          baseLabels,
        });
        importedMintCids.push(storedPtr.cid);
        if (anchorMintWire) {
          const storedAnchor = dagStore.putMint(anchorMintWire, {
            label: `⚖ ${entry.idPath} (${entry.year})`,
            containerLabel: baseLabels.join(" / "),
            baseLabels,
          });
          importedMintCids.push(storedAnchor.cid);
        }
        dagStore.appendSnapshot({
          trigger: "witness-absorb",
          mintCIDs: importedMintCids,
          note: `Pinned civic statute ${entry.idPath} (${entry.title})`,
        });
      });

      const baseSpecs = entry.baseCoords.map((pair, idx) => {
        const [B0, B1] = pair.split(":");
        return { B0: B0!, B1: B1!, label: baseLabels[idx] ?? `b${idx}` };
      });
      const lazy = loadLazyFrame(dagStore, {
        activeBases: baseSpecs,
        timeline: ROOT_TIMELINE,
        cache: landingCache,
      });
      sendJson(res, 200, {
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
      });
      return;
    }

    sendJson(res, 404, { error: "not found" });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (res.headersSent) res.end(JSON.stringify({ error: message }) + '\n');
    else sendJson(res, 400, { error: message });
  }
});

const port = parsePort();
server.listen(port, "127.0.0.1", () => {
  const s = dagStore.getSummary();
  console.log(
    `Æsahættr viewer (core v0.4 / Layer-1 DAG @ ${storeDir}, ws="${s.activeWorkspace}", ${s.totalBlocks} blocks) listening at http://127.0.0.1:${port}`,
  );
});
