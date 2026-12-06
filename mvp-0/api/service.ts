/**
 * Phase 8D — Machine-Friendly Versioned REST & JSON-RPC 2.0 API (`mvp-0/api/service.ts`).
 *
 * Exposes a clean, headless, scriptable Layer-1 + `core/` v4 API backed by `WitnessDagStore`:
 *   - REST v1 routes:
 *       GET  /v1/health             — node status, core version, store summary
 *       POST /v1/mint               — mint text / raw bytes / Lavaurs center into DAG + cut snapshot
 *       POST /v1/verify             — verify standalone v4 wire bytes (hex/base64) + optional Prüfer lens
 *       GET  /v1/query              — query persisted mints filtered by Prüfer lens ⟨Q, r|, base depth/label, text, or kind
 *       GET  /v1/spectrum           — current wave header (`SpectralDigest`) + optional cosine comparison
 *       GET  /v1/snapshots          — list causal witness snapshots (`prevCIDs`, `mintCIDs`, `spectrum`, `witnessSig`)
 *       GET  /v1/export             — export portable self-verifying `aesa-dag-bundle-v1`
 *       POST /v1/import             — import & verify a full `aesa-dag-bundle-v1` (with causal pinning + equivocation check!)
 *       POST /v1/sync/pull          — pull & causally witness a remote Æsahættr peer's head snapshot over HTTP!
 *       GET  /v1/equivocations      — list any cryptographically proven offline history forks
 *       POST /v1/rpc                — JSON-RPC 2.0 dispatch (`aesa.mint`, `aesa.verify`, `aesa.query`,
 *                                     `aesa.spectrum`, `aesa.export`, `aesa.import`, `aesa.syncPull`, `aesa.summary`)
 *
 * Zero external dependencies. Keeps `core/` 100% pure, frozen, and identity-free.
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import {
  type Address,
  addressFromModelWord,
  centerFromLavaurs,
  modelLeafFromBytes,
  tunedLeafFromBytes,
} from "../core/address/index.ts";
import { bytesFromWord, rationalToString } from "../core/codec/index.ts";
import {
  type Mint,
  type TimelineBall,
  ROOT_TIMELINE,
  createMint,
  deserializeMint,
  serializeMint,
  serializeRelativeMint,
  verifyMintGroove,
} from "../core/record/index.ts";
import {
  createTimelineBall,
  defaultCellBits,
  findEraNear,
  formatTimelineBall,
  inTimelineBall,
  resolveExactMicro,
} from "../core/time/index.ts";
import { type Alphabet, alphabetFromRootPair } from "../core/tuning/index.ts";
import { toRational } from "../core/word/index.ts";
import {
  CODEC_DAG_JSON,
  CODEC_RAW,
  type EquivocationProof,
  type SpectralDigest,
  WitnessDagStore,
  computeCidV1,
  decodeMediaLeafPointer,
  isEmptyVisitMint,
  loadMediaManifest,
  spectralSimilarity,
  verifyWitnessSnapshotSignature,
} from "../storage/index.ts";

export const API_VERSION = "v1" as const;

export type ApiBaseSpec = {
  readonly B0: string;
  readonly B1: string;
  readonly label?: string;
};

export type ApiMintSummary = {
  readonly cid: string;
  readonly p: string;
  readonly kind: Address["kind"];
  readonly depth: number;
  readonly bases: readonly ApiBaseSpec[];
  readonly decodedUtf8: string | null;
  readonly isVisit: boolean;
  readonly mediaManifestCid: string | null;
  readonly wireBytes: number;
  readonly relativeWireBytes: number;
  readonly wireHex: string;
  readonly matchedDepth: number;
  readonly consistent: boolean;
  readonly modelMatesRationals: readonly string[];
  readonly label?: string;
  readonly containerLabel?: string;
};

export type DagBundleV1 = {
  readonly version: 1;
  readonly format: "aesa-dag-bundle-v1";
  readonly headCid: string | null;
  readonly workspace: string;
  readonly snapshots: Readonly<Record<string, string>>;
  readonly mints: Readonly<Record<string, string>>;
};

export type ImportBundleResult = {
  readonly importedSnapshots: number;
  readonly importedMints: number;
  readonly headCid: string | null;
  readonly witnessSnapshotCid: string | null;
  readonly equivocations: readonly EquivocationProof[];
};

function bytesToHex(b: Uint8Array): string {
  return Buffer.from(b).toString("hex");
}

function decodeWireBytes(input: { readonly wireHex?: string; readonly wireBase64?: string }): Uint8Array {
  if (input.wireHex) {
    const clean = input.wireHex.trim().replace(/^0x/i, "");
    if (!/^[0-9a-fA-F]+$/.test(clean) || clean.length % 2 !== 0) {
      throw new Error("Invalid wireHex string");
    }
    return new Uint8Array(Buffer.from(clean, "hex"));
  }
  if (input.wireBase64) {
    return new Uint8Array(Buffer.from(input.wireBase64.trim(), "base64"));
  }
  throw new Error("Provide either wireHex or wireBase64");
}

function parseBases(specs?: readonly ApiBaseSpec[]): Alphabet[] {
  if (!specs || specs.length === 0) return [];
  return specs.map((s) => alphabetFromRootPair(s.B0, s.B1));
}

function parseTimeline(modulusRaw?: string | number | bigint, residueRaw?: string | number | bigint): TimelineBall {
  if (modulusRaw === undefined || modulusRaw === "" || modulusRaw === null) return ROOT_TIMELINE;
  const q = BigInt(modulusRaw);
  if (q <= 1n) return ROOT_TIMELINE;
  const r = residueRaw === undefined || residueRaw === "" ? 1n : BigInt(residueRaw);
  return createTimelineBall(q, r);
}

/** Build a deterministic machine-readable summary for any stored `Mint`. */
export function summarizeStoredMint(
  store: WitnessDagStore,
  cid: string,
  mint: Mint,
  wireBytes: Uint8Array,
): ApiMintSummary {
  const verify = verifyMintGroove(mint);
  const exact = resolveExactMicro(verify.cell, mint.place);
  const relWire = serializeRelativeMint(mint, mint.place.bases);
  const meta = store.getMintMeta(cid);

  let decodedUtf8: string | null = null;
  let mediaManifestCid: string | null = null;
  if (mint.place.kind !== "center") {
    try {
      const raw = bytesFromWord(mint.place.modelWord);
      const ptr = decodeMediaLeafPointer(raw);
      if (ptr) {
        mediaManifestCid = ptr.manifestCid;
      } else {
        decodedUtf8 = new TextDecoder().decode(raw);
      }
    } catch {
      decodedUtf8 = null;
    }
  }

  return {
    cid,
    p: mint.p.toString(),
    kind: mint.place.kind,
    depth: mint.place.bases.length,
    bases: mint.place.bases.map((b, i) => ({
      B0: b.B0,
      B1: b.B1,
      ...(meta?.baseLabels?.[i] !== undefined ? { label: meta.baseLabels[i]! } : {}),
    })),
    decodedUtf8,
    isVisit: isEmptyVisitMint(mint),
    mediaManifestCid,
    wireBytes: wireBytes.length,
    relativeWireBytes: relWire.length,
    wireHex: bytesToHex(wireBytes),
    matchedDepth: exact.matchedDepth,
    consistent: verify.consistent,
    modelMatesRationals: mint.place.modelMates.map((m) => rationalToString(toRational(m))),
    ...(meta?.label !== undefined ? { label: meta.label } : {}),
    ...(meta?.containerLabel !== undefined ? { containerLabel: meta.containerLabel } : {}),
  };
}

/**
 * Pure programmatic Layer-1 API facade used identically by:
 *   - HTTP REST + JSON-RPC server (`createAesaApiServer`)
 *   - `aesa` CLI (`cli/aesa.ts`)
 *   - 2-node local HTTP sync tests (`tests/vectors/p2p-sync.test.ts`)
 */
export class AesaNodeApi {
  readonly store: WitnessDagStore;

  constructor(store: WitnessDagStore) {
    this.store = store;
  }

  health() {
    return {
      ok: true,
      apiVersion: API_VERSION,
      coreVersion: "0.4",
      recordVersion: 4,
      dag: this.store.getSummary(),
    };
  }

  /** Mint a new v4 molecule, persist its lossless bytes to the DAG, and cut a signed `mint-close` snapshot. */
  mint(params: {
    readonly mode?: "text" | "center" | "bytes";
    readonly text?: string;
    readonly bytesBase64?: string;
    readonly centerPeriod?: number;
    readonly centerIndex?: number;
    readonly bases?: readonly ApiBaseSpec[];
    readonly modulus?: string | number | bigint;
    readonly residue?: string | number | bigint;
    readonly pStart?: string | number | bigint;
    readonly searchCellBits?: number;
    readonly note?: string;
    readonly workspace?: string;
  }): {
    readonly mint: ApiMintSummary;
    readonly snapshotCid: string;
    readonly timeline: string;
  } {
    const mode = params.mode ?? "text";
    const bases = parseBases(params.bases);
    const timeline = parseTimeline(params.modulus, params.residue);
    const pStart = params.pStart !== undefined ? BigInt(params.pStart) : 1009n;
    const minL = defaultCellBits(pStart < 2n ? 2n : pStart);
    const cellBits = Math.max(minL, params.searchCellBits ?? minL);

    let place: Address;
    let label: string;
    if (mode === "center") {
      const period = Math.max(1, Math.min(8, Math.trunc(params.centerPeriod ?? 3)));
      const idx = Math.max(0, Math.trunc(params.centerIndex ?? 0));
      const baseCenter = centerFromLavaurs(period, idx);
      place =
        bases.length === 0
          ? baseCenter
          : addressFromModelWord("center", baseCenter.modelWord, bases);
      label = `Center p=${period}#${idx}`;
    } else if (mode === "bytes") {
      const raw = new Uint8Array(Buffer.from(params.bytesBase64 ?? "", "base64"));
      place = bases.length === 0 ? modelLeafFromBytes(raw) : tunedLeafFromBytes(raw, bases);
      label = `[${raw.length}B]`;
    } else {
      const text = params.text ?? "";
      const raw = new TextEncoder().encode(text);
      place = bases.length === 0 ? modelLeafFromBytes(raw) : tunedLeafFromBytes(raw, bases);
      label = text.length === 0 ? "∅ (visit)" : `"${text}"`;
    }

    const era = findEraNear(place, pStart < 2n ? 2n : pStart, { cellBits, timeline });
    if (!era) {
      throw new Error(`No matching prime era found from p=${pStart} on ${formatTimelineBall(timeline)}`);
    }

    const m = createMint({ p: era.cell.p, place });
    const wire = serializeMint(m);
    const containerLabel =
      bases.length === 0
        ? "Root M"
        : (params.bases ?? []).map((b) => b.label ?? `P${b.B0.length}`).join(" → ");

    const stored = this.store.putMint(wire, {
      label,
      containerLabel,
      timelineModulus: timeline.modulus.toString(),
      timelineResidue: timeline.residue.toString(),
      isVisit: isEmptyVisitMint(m),
      baseLabels: (params.bases ?? []).map((b) => b.label),
    });

    const snap = this.store.appendSnapshot({
      trigger: isEmptyVisitMint(m) ? "visit-handoff" : "mint-close",
      mintCIDs: [stored.cid],
      ...(params.workspace !== undefined ? { workspace: params.workspace } : {}),
      note: params.note ?? `API mint ${label}`,
    });

    return {
      mint: summarizeStoredMint(this.store, stored.cid, stored.mint, stored.wireBytes),
      snapshotCid: snap.cid,
      timeline: formatTimelineBall(timeline),
    };
  }

  /** Verify standalone raw v4 wire bytes (with optional Prüfer lens check and media-manifest lookup). */
  verify(params: {
    readonly wireHex?: string;
    readonly wireBase64?: string;
    readonly modulus?: string | number | bigint;
    readonly residue?: string | number | bigint;
  }): {
    readonly valid: boolean;
    readonly cid: string | null;
    readonly consistent: boolean;
    readonly inTimeline: boolean;
    readonly timeline: string;
    readonly p: string | null;
    readonly matchedDepth: number | null;
    readonly decodedUtf8: string | null;
    readonly mediaManifestCid: string | null;
    readonly mediaPresentLocally: boolean;
    readonly error?: string;
  } {
    const timeline = parseTimeline(params.modulus, params.residue);
    try {
      const wire = decodeWireBytes(params);
      const cid = computeCidV1(wire, CODEC_RAW);
      const mint = deserializeMint(wire);
      const res = verifyMintGroove(mint, { timeline });
      const exact = resolveExactMicro(res.cell, mint.place);
      const inTl = inTimelineBall(mint.p, timeline);

      let decodedUtf8: string | null = null;
      let mediaManifestCid: string | null = null;
      if (mint.place.kind !== "center") {
        const raw = bytesFromWord(mint.place.modelWord);
        const ptr = decodeMediaLeafPointer(raw);
        if (ptr) mediaManifestCid = ptr.manifestCid;
        else decodedUtf8 = new TextDecoder().decode(raw);
      }

      return {
        valid: res.consistent && inTl,
        cid,
        consistent: res.consistent,
        inTimeline: inTl,
        timeline: formatTimelineBall(timeline),
        p: mint.p.toString(),
        matchedDepth: exact.matchedDepth,
        decodedUtf8,
        mediaManifestCid,
        mediaPresentLocally: mediaManifestCid ? loadMediaManifest(this.store, mediaManifestCid) !== null : false,
      };
    } catch (err) {
      return {
        valid: false,
        cid: null,
        consistent: false,
        inTimeline: false,
        timeline: formatTimelineBall(timeline),
        p: null,
        matchedDepth: null,
        decodedUtf8: null,
        mediaManifestCid: null,
        mediaPresentLocally: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /** Query persisted mints in the active (or specified) workspace by Prüfer lens, depth, kind, or substring. */
  query(params: {
    readonly workspace?: string;
    readonly modulus?: string | number | bigint;
    readonly residue?: string | number | bigint;
    readonly depth?: number;
    readonly kind?: Address["kind"];
    readonly textContains?: string;
    readonly includeVisits?: boolean;
  } = {}): {
    readonly workspace: string;
    readonly timeline: string;
    readonly total: number;
    readonly mints: readonly ApiMintSummary[];
  } {
    const workspace = params.workspace ?? this.store.getActiveWorkspace();
    const headCid = this.store.getHeadCid(workspace);
    const timeline = parseTimeline(params.modulus, params.residue);
    const needle = params.textContains?.toLowerCase();

    const stored = this.store.collectReachableMints(headCid);
    const out: ApiMintSummary[] = [];

    for (const rec of stored) {
      if (!inTimelineBall(rec.mint.p, timeline)) continue;
      if (params.depth !== undefined && rec.mint.place.bases.length !== params.depth) continue;
      if (params.kind !== undefined && rec.mint.place.kind !== params.kind) continue;
      if (params.includeVisits === false && isEmptyVisitMint(rec.mint)) continue;

      const summary = summarizeStoredMint(this.store, rec.cid, rec.mint, rec.wireBytes);
      if (needle) {
        const hay = `${summary.decodedUtf8 ?? ""} ${summary.label ?? ""} ${summary.containerLabel ?? ""}`.toLowerCase();
        if (!hay.includes(needle)) continue;
      }
      out.push(summary);
    }

    // Sort by ascending prime p (canonical Prüfer replay order)
    out.sort((a, b) => (BigInt(a.p) < BigInt(b.p) ? -1 : BigInt(a.p) > BigInt(b.p) ? 1 : 0));

    return {
      workspace,
      timeline: formatTimelineBall(timeline),
      total: out.length,
      mints: out,
    };
  }

  /** Inspect this node's latest wave header (`SpectralDigest`) and optionally score similarity against a peer digest. */
  spectrum(compareWith?: SpectralDigest): {
    readonly headCid: string | null;
    readonly spectrum: SpectralDigest | null;
    readonly similarity?: number;
  } {
    const summary = this.store.getSummary();
    const spec = summary.latestSpectrum;
    return {
      headCid: summary.headCid,
      spectrum: spec,
      ...(spec && compareWith ? { similarity: spectralSimilarity(spec, compareWith) } : {}),
    };
  }

  exportBundle(cid?: string): DagBundleV1 {
    return this.store.exportBundle(cid ?? this.store.getHeadCid());
  }

  /**
   * Import a portable `aesa-dag-bundle-v1` (from file or peer HTTP export):
   *   1. Integrity-checks every raw v4 mint block CID + `verifyMintGroove`.
   *   2. Integrity-checks every `dag-json` snapshot CID + verifies its cryptographic signature.
   *   3. Pins the imported `headCid` into our local causal DAG via a `witness-absorb` snapshot
   *      (unless `pinAsWitness === false` or `headCid` is already our ancestor).
   *   4. Runs `detectEquivocation()` across the merged DAG so any offline history fork by a
   *      remote author is surfaced immediately!
   */
  importBundle(
    bundle: DagBundleV1,
    opts: { readonly pinAsWitness?: boolean; readonly note?: string; readonly workspace?: string } = {},
  ): ImportBundleResult {
    if (!bundle || bundle.format !== "aesa-dag-bundle-v1" || bundle.version !== 1) {
      throw new Error("Unsupported bundle format (expected aesa-dag-bundle-v1)");
    }

    let importedMints = 0;
    let importedSnapshots = 0;

    // 1. Import & verify all raw v4 mint blocks first
    for (const [cid, b64] of Object.entries(bundle.mints)) {
      const raw = new Uint8Array(Buffer.from(b64, "base64"));
      const actualCid = computeCidV1(raw, CODEC_RAW);
      if (actualCid !== cid) {
        throw new Error(`Mint block CID mismatch: expected ${cid}, got ${actualCid}`);
      }
      if (!this.store.hasBlock(cid)) {
        this.store.putMint(raw);
        importedMints++;
      }
    }

    // 2. Import & verify all snapshot blocks (CID + witness signature)
    const snapEntries: Array<{ cid: string; bytes: Uint8Array }> = [];
    for (const [cid, b64] of Object.entries(bundle.snapshots)) {
      const raw = new Uint8Array(Buffer.from(b64, "base64"));
      const actualCid = computeCidV1(raw, CODEC_DAG_JSON);
      if (actualCid !== cid) {
        throw new Error(`Snapshot block CID mismatch: expected ${cid}, got ${actualCid}`);
      }
      const parsed = JSON.parse(new TextDecoder().decode(raw));
      const sig = verifyWitnessSnapshotSignature(parsed);
      if (sig.signed && !sig.valid) {
        throw new Error(`Invalid witness signature on imported snapshot ${cid}`);
      }
      snapEntries.push({ cid, bytes: raw });
    }

    // Write snapshots into blockstore and register them in DAG index via absorb/put
    for (const entry of snapEntries) {
      if (!this.store.hasBlock(entry.cid)) {
        this.store.putRawBlock(entry.cid, entry.bytes);
        importedSnapshots++;
      }
      // Ensure snapshot CID is indexed for equivocation detection & listing
      this.registerSnapshotInIndex(entry.cid);
    }

    let witnessSnapshotCid: string | null = null;
    const pinAsWitness = opts.pinAsWitness !== false;
    if (pinAsWitness && bundle.headCid && this.store.hasBlock(bundle.headCid)) {
      const localHead = this.store.getHeadCid(opts.workspace);
      const alreadyAncestor =
        localHead !== null && this.store.collectAncestorSnapshotCids(localHead).has(bundle.headCid);
      if (!alreadyAncestor) {
        const snap = this.store.appendSnapshot({
          trigger: "witness-absorb",
          mintCIDs: [],
          extraPrevCIDs: [bundle.headCid],
          ...(opts.workspace !== undefined ? { workspace: opts.workspace } : {}),
          note: opts.note ?? `Witnessed imported bundle head ${bundle.headCid.slice(0, 18)}…`,
        });
        witnessSnapshotCid = snap.cid;
      }
    }

    return {
      importedSnapshots,
      importedMints,
      headCid: bundle.headCid,
      witnessSnapshotCid,
      equivocations: this.store.detectEquivocation({ acrossWorkspaces: true }),
    };
  }

  private registerSnapshotInIndex(cid: string): void {
    // WitnessDagStore tracks snapshots in listSnapshots(); if absent, use internal index via absorb or helper
    const known = this.store.listSnapshots().some((s) => s.cid === cid);
    if (!known) {
      this.store.registerExternalSnapshotCid(cid);
    }
  }

  /**
   * Pull a remote Æsahættr peer's wave spectrum & DAG bundle over HTTP (`GET <peerUrl>/v1/export`),
   * verify all v4 mints & signatures, causally pin their head in our DAG, and report spectral
   * resonance + any detected equivocation!
   */
  async syncPullFromPeer(
    peerBaseUrl: string,
    opts: { readonly fetchFn?: typeof fetch; readonly note?: string } = {},
  ): Promise<
    ImportBundleResult & {
      readonly peerUrl: string;
      readonly peerHeadCid: string | null;
      readonly spectralResonance: number | null;
    }
  > {
    const fetchFn = opts.fetchFn ?? fetch;
    const base = peerBaseUrl.replace(/\/+$/, "");

    // Gossip check: compare wave spectrum before pulling blocks (lightweight wave header)
    const localSpecBefore = this.store.getSummary().latestSpectrum;
    let spectralResonance: number | null = null;
    try {
      const specRes = await fetchFn(`${base}/v1/spectrum`);
      if (specRes.ok) {
        const peerSpecBody = (await specRes.json()) as { spectrum?: SpectralDigest | null };
        if (localSpecBefore && peerSpecBody.spectrum) {
          spectralResonance = spectralSimilarity(localSpecBefore, peerSpecBody.spectrum);
        }
      }
    } catch {
      // non-fatal gossip probe
    }

    const expRes = await fetchFn(`${base}/v1/export`);
    if (!expRes.ok) {
      throw new Error(`Peer export failed with HTTP ${expRes.status}`);
    }
    const bundle = (await expRes.json()) as DagBundleV1;
    const imported = this.importBundle(bundle, {
      pinAsWitness: true,
      note: opts.note ?? `Synced peer ${base} (${bundle.headCid?.slice(0, 16) ?? "empty"})`,
    });

    return {
      ...imported,
      peerUrl: base,
      peerHeadCid: bundle.headCid,
      spectralResonance,
    };
  }

  /** Dispatch a standard JSON-RPC 2.0 request object. */
  async handleJsonRpc(req: {
    readonly jsonrpc?: string;
    readonly id?: string | number | null;
    readonly method?: string;
    readonly params?: Record<string, unknown>;
  }): Promise<Record<string, unknown>> {
    const id = req.id ?? null;
    if (req.jsonrpc !== "2.0" || typeof req.method !== "string") {
      return { jsonrpc: "2.0", id, error: { code: -32600, message: "Invalid JSON-RPC 2.0 request" } };
    }
    const p = req.params ?? {};
    try {
      let result: unknown;
      switch (req.method) {
        case "aesa.health":
        case "aesa.summary":
          result = this.health();
          break;
        case "aesa.mint":
          result = this.mint(p as Parameters<AesaNodeApi["mint"]>[0]);
          break;
        case "aesa.verify":
          result = this.verify(p as Parameters<AesaNodeApi["verify"]>[0]);
          break;
        case "aesa.query":
          result = this.query(p as Parameters<AesaNodeApi["query"]>[0]);
          break;
        case "aesa.spectrum":
          result = this.spectrum(p["compareWith"] as SpectralDigest | undefined);
          break;
        case "aesa.export":
          result = this.exportBundle(typeof p["cid"] === "string" ? p["cid"] : undefined);
          break;
        case "aesa.import":
          result = this.importBundle(p["bundle"] as DagBundleV1, {
            ...(typeof p["pinAsWitness"] === "boolean" ? { pinAsWitness: p["pinAsWitness"] } : {}),
            ...(typeof p["note"] === "string" ? { note: p["note"] } : {}),
          });
          break;
        case "aesa.syncPull":
          result = await this.syncPullFromPeer(String(p["peerUrl"] ?? ""));
          break;
        case "aesa.equivocations":
          result = { equivocations: this.store.detectEquivocation({ acrossWorkspaces: true }) };
          break;
        default:
          return {
            jsonrpc: "2.0",
            id,
            error: { code: -32601, message: `Method not found: ${req.method}` },
          };
      }
      return { jsonrpc: "2.0", id, result };
    } catch (err) {
      return {
        jsonrpc: "2.0",
        id,
        error: {
          code: -32000,
          message: err instanceof Error ? err.message : String(err),
        },
      };
    }
  }
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(payload));
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > 8 * 1024 * 1024) throw new Error("request body too large");
    chunks.push(buf);
  }
  const txt = Buffer.concat(chunks).toString("utf8");
  return txt.trim() ? (JSON.parse(txt) as Record<string, unknown>) : {};
}

/** Create a standalone headless Æsahættr REST v1 + JSON-RPC 2.0 HTTP server. */
export function createAesaApiServer(api: AesaNodeApi): Server {
  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");

      if (req.method === "GET" && url.pathname === "/v1/health") {
        sendJson(res, 200, api.health());
        return;
      }
      if (req.method === "POST" && url.pathname === "/v1/mint") {
        const body = await readBody(req);
        sendJson(res, 200, api.mint(body as Parameters<AesaNodeApi["mint"]>[0]));
        return;
      }
      if (req.method === "POST" && url.pathname === "/v1/verify") {
        const body = await readBody(req);
        sendJson(res, 200, api.verify(body as Parameters<AesaNodeApi["verify"]>[0]));
        return;
      }
      if (req.method === "GET" && url.pathname === "/v1/query") {
        const qMod = url.searchParams.get("modulus") ?? undefined;
        const qRes = url.searchParams.get("residue") ?? undefined;
        const qDepth = url.searchParams.get("depth");
        const qKind = url.searchParams.get("kind") as Address["kind"] | null;
        const qText = url.searchParams.get("text") ?? undefined;
        const qWs = url.searchParams.get("workspace") ?? undefined;
        sendJson(
          res,
          200,
          api.query({
            ...(qWs ? { workspace: qWs } : {}),
            ...(qMod ? { modulus: qMod } : {}),
            ...(qRes ? { residue: qRes } : {}),
            ...(qDepth !== null ? { depth: Number(qDepth) } : {}),
            ...(qKind ? { kind: qKind } : {}),
            ...(qText ? { textContains: qText } : {}),
          }),
        );
        return;
      }
      if (req.method === "GET" && url.pathname === "/v1/spectrum") {
        sendJson(res, 200, api.spectrum());
        return;
      }
      if (req.method === "GET" && url.pathname === "/v1/snapshots") {
        const ws = url.searchParams.get("workspace") ?? undefined;
        sendJson(res, 200, {
          workspace: ws ?? api.store.getActiveWorkspace(),
          snapshots: api.store.listSnapshots(ws),
        });
        return;
      }
      if (req.method === "GET" && url.pathname === "/v1/equivocations") {
        sendJson(res, 200, {
          equivocations: api.store.detectEquivocation({ acrossWorkspaces: true }),
        });
        return;
      }
      if (req.method === "GET" && url.pathname === "/v1/export") {
        const cid = url.searchParams.get("cid") ?? undefined;
        sendJson(res, 200, api.exportBundle(cid));
        return;
      }
      if (req.method === "POST" && url.pathname === "/v1/import") {
        const body = await readBody(req);
        const bundle = (body["bundle"] ?? body) as DagBundleV1;
        sendJson(
          res,
          200,
          api.importBundle(bundle, {
            ...(typeof body["pinAsWitness"] === "boolean"
              ? { pinAsWitness: body["pinAsWitness"] }
              : {}),
            ...(typeof body["note"] === "string" ? { note: body["note"] } : {}),
          }),
        );
        return;
      }
      if (req.method === "POST" && url.pathname === "/v1/sync/pull") {
        const body = await readBody(req);
        const peerUrl = String(body["peerUrl"] ?? "").trim();
        if (!peerUrl) throw new Error("peerUrl is required");
        sendJson(
          res,
          200,
          await api.syncPullFromPeer(peerUrl, {
            ...(typeof body["note"] === "string" ? { note: body["note"] } : {}),
          }),
        );
        return;
      }
      if (req.method === "POST" && url.pathname === "/v1/rpc") {
        const body = await readBody(req);
        sendJson(res, 200, await api.handleJsonRpc(body));
        return;
      }

      sendJson(res, 404, { error: "not found" });
    } catch (err) {
      sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
    }
  });
}
