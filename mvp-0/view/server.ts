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
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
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
  loadMediaContent,
  loadMediaManifest,
  storeMediaPayload,
} from "../storage/index.ts";
import { AesaNodeApi } from "../api/service.ts";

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
  "/swarm-ui.js": { file: "swarm-ui.js", mime: "application/javascript; charset=utf-8" },
  "/ui.js": { file: "ui.js", mime: "application/javascript; charset=utf-8" },
  "/app.js": { file: "app.js", mime: "application/javascript; charset=utf-8" },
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

/** Seed the default workspace with the M7/M8 showcase mints on first-ever boot (when store is empty). */
function ensureDefaultWorkspaceSeeded(): void {
  if (dagStore.getSummary().totalSnapshots === 0 && dagStore.getActiveWorkspace() === "default") {
    const showcase = buildInitialShowcase();
    persistLandedMints(showcase.mints, "genesis", "Initial Æsahættr genesis snapshot");
  }
}

/**
 * Load ONLY the active root frame (`baseSpecs = []`) on boot — never ray-lands nested subtrees
 * or ships heavy `rayPaths`/`localRayPaths` in bulk init.
 */
function loadActiveWorkspaceInit(opts: {
  readonly baseSpecs?: readonly BasePairSpec[];
  readonly timeline?: TimelineBall;
  readonly maxPortals?: number;
} = {}) {
  ensureDefaultWorkspaceSeeded();
  const presets = getTimelinePresets();
  const lensPresets = getPruferLensPresets();
  const wakes = getLandmarkWakes();

  const lazy = loadLazyFrame(dagStore, {
    activeBases: opts.baseSpecs ?? [],
    timeline: opts.timeline ?? ROOT_TIMELINE,
    ...(opts.maxPortals !== undefined ? { maxPortals: opts.maxPortals } : {}),
    cache: landingCache,
  });

  const anchorP = lazy.mints.length > 0 ? BigInt(lazy.mints[lazy.mints.length - 1]!.p) : 1009n;
  const groove = buildGrooveState({
    presetId: "root",
    ...(lazy.activeBases.length > 0 ? { baseSpecs: lazy.activeBases } : {}),
    p: anchorP,
    cellBits: 5,
  });

  return {
    serverVersion: "m8-v4",
    presets,
    lensPresets,
    wakes,
    groove,
    mints: lazy.mints,
    frame: lazy.frame,
    plan: lazy.plan,
    portals: lazy.portals,
    containers: lazy.containers,
    totalActiveMints: lazy.totalActiveMints,
    activeOffset: lazy.activeOffset,
    hasMoreActiveMints: lazy.hasMoreActiveMints,
    totalWorkspaceMints: lazy.totalWorkspaceMints,
    totalWorkspaceWireBytes: lazy.totalWorkspaceWireBytes,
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
      sendJson(res, 200, loadActiveWorkspaceInit());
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
      sendJson(res, 200, loadActiveWorkspaceInit());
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
      sendJson(res, 200, {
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

    sendJson(res, 404, { error: "not found" });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    sendJson(res, 400, { error: message });
  }
});

const port = parsePort();
server.listen(port, "127.0.0.1", () => {
  const s = dagStore.getSummary();
  console.log(
    `Æsahættr viewer (core v0.4 / Layer-1 DAG @ ${storeDir}, ws="${s.activeWorkspace}", ${s.totalBlocks} blocks) listening at http://127.0.0.1:${port}`,
  );
});
