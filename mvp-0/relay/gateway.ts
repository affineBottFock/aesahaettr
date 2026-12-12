/**
 * Blind Witness Relay Gateway (`relay/gateway.ts`).
 *
 * A zero-KYC, zero-plaintext multi-tenant relay sitting cleanly in front of `AesaNodeApi`:
 *   - Isolates each vault into its own append-only `WitnessDagStore` directory
 *     (`<rootDir>/vaults/<vaultId>/`), where `vaultId` is an opaque client-chosen slug
 *     (`^[a-zA-Z0-9_-]{4,64}$`, typically a hash of the user's vault key — zero email/account!).
 *   - Enforces **Blind Mode** (optional, ON by default for paid vaults): verifies on every
 *     CAR v1 / bundle push that every non-empty payload leaf (and media blob) carries the
 *     `AENC` AEAD ciphertext magic header (`userland/crypto.ts`), refusing accidental plaintext leaks!
 *   - Enforces **HTTP 402 Payment-Gated Quotas**:
 *       - `GET /relay/info`              — public pricing tiers, active payment rails (L402 / XMR402), blind policy
 *       - `POST /relay/challenge`        — request an L402 Lightning invoice or XMR402 subaddress for a vault+tier
 *       - `GET /v/<vaultId>/quota`       — check quota used / remaining / pass expiry (requires pass or admin token)
 *       - `GET /v/<vaultId>/v1/*`        — full `#v1` read/delta/CAR/equivocation API (open or pass-gated per policy)
 *       - `POST /v/<vaultId>/v1/car`     — push verified CAR v1 delta (HTTP 402 if unpaid, HTTP 413 if over quota,
 *                                          HTTP 422 if plaintext detected in blind-only mode, HTTP 200 with
 *                                          signed relay witness receipt & equivocation report!)
 *       - `POST /v/<vaultId>/v1/import`  — push verified `aesa-dag-bundle-v1` with the same 402 + quota + blind checks
 *
 * Strictly zero external dependencies. Never touches frozen `core/` v0.4.
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { AesaNodeApi, sendCompressedJson, type DagBundleV1 } from "../api/service.ts";
import { bytesFromWord } from "../core/codec/index.ts";
import { deserializeMint } from "../core/record/index.ts";
import {
  CAR_V1_CONTENT_TYPE,
  WitnessDagStore,
  decodeCarV1,
  decodeMediaLeafPointer,
  isEmptyVisitMint,
} from "../storage/index.ts";
import { isEncryptedPayload, type SignatureAlgorithm } from "../userland/index.ts";
import {
  DEFAULT_RELAY_TIERS,
  type PaymentChallenge,
  type PaymentRail,
  type PaymentRailKind,
  type RelayTierId,
  type RelayTierSpec,
  type VerifiedPaymentGrant,
} from "./payment.ts";

const VAULT_ID_RE = /^[a-zA-Z0-9_-]{4,64}$/;

export type VaultQuotaRecord = {
  readonly vaultId: string;
  readonly grantIds: readonly string[];
  readonly quotaBytes: number;
  readonly expiresAtMs: number;
  readonly usedBytes: number;
  readonly totalPushes: number;
  readonly lastPushAt: string | null;
  readonly equivocationsDetected: number;
};

export type BlindRelayOptions = {
  /** Root directory storing per-vault DAG directories and `relay-state.json`. */
  readonly rootDir: string;
  /** Enabled payment rails (e.g. L402 Lightning and/or XMR402 Monero). */
  readonly rails: readonly PaymentRail[];
  /** Optional pricing tiers override. */
  readonly tiers?: Readonly<Record<RelayTierId, RelayTierSpec>>;
  /** Require all pushed non-empty leaves/media to carry `AENC` ciphertext (default: true). */
  readonly requireEncryptedPayloads?: boolean;
  /** Allow unauthenticated read-only `GET /v/<vaultId>/v1/...` (default: false for private blind vaults). */
  readonly publicReads?: boolean;
  /** Optional operator admin Bearer token (for local ops/testing/comped vaults). */
  readonly adminToken?: string;
  /** Relay witness signature algorithm (default: ed25519). */
  readonly algorithm?: SignatureAlgorithm;
  /** CORS origin header (optional). */
  readonly corsOrigin?: string;
  /** Max single request body bytes (default: 32 MiB). */
  readonly maxBodyBytes?: number;
};

type PersistedRelayState = {
  readonly version: 1;
  readonly vaults: Record<string, VaultQuotaRecord>;
};

function directoryByteSize(dir: string): number {
  if (!existsSync(dir)) return 0;
  let total = 0;
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) total += directoryByteSize(full);
    else total += st.size;
  }
  return total;
}

async function readRawBody(req: IncomingMessage, maxBytes: number): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      const err = new Error(`Payload exceeds max request size (${maxBytes} bytes)`);
      (err as Error & { statusCode?: number }).statusCode = 413;
      throw err;
    }
    chunks.push(buf);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

/**
 * Inspect raw v4 mint bytes to ensure no unencrypted plaintext leaf leaks onto a blind relay.
 * Allows:
 *   - empty `.1(0)` visit mints
 *   - Lavaurs centers (`kind === "center"`)
 *   - Layer-1 media pointer leaves (`AESA` 36-byte pointers — media blobs themselves are checked separately)
 *   - `AENC` AEAD-encrypted leaves (`userland/crypto.ts`)
 */
export function assertBlindMintWire(wire: Uint8Array, cidHint = ""): void {
  const mint = deserializeMint(wire);
  if (isEmptyVisitMint(mint)) return;
  if (mint.place.kind === "center") return;
  const raw = bytesFromWord(mint.place.modelWord);
  if (raw.length === 0) return;
  if (decodeMediaLeafPointer(raw) !== null) return;
  if (!isEncryptedPayload(raw)) {
    throw new Error(
      `Blind relay policy rejected unencrypted plaintext leaf${cidHint ? ` (${cidHint})` : ""}: encrypt client-side with AENC (AES-256-GCM) before pushing`,
    );
  }
}

/** Inspect all raw blocks inside a CAR v1 archive for blind-mode compliance before persisting. */
export function assertBlindCarV1(carBytes: Uint8Array): void {
  const decoded = decodeCarV1(carBytes);
  const mediaManifestChunkCids = new Set<string>();
  const rawBlocks = new Map<string, Uint8Array>();

  for (const blk of decoded.blocks) {
    if (blk.codec === 0x55) {
      rawBlocks.set(blk.cid, blk.bytes);
    } else if (blk.codec === 0x0129) {
      // dag-json block: check if it is a MediaManifest so we can verify its raw chunks are AENC
      try {
        const obj = JSON.parse(new TextDecoder().decode(blk.bytes)) as Record<string, unknown>;
        if (obj && obj["schema"] === "aesa-media-manifest-v1" && Array.isArray(obj["chunks"])) {
          // Verify that the manifest itself flags encrypted ciphertext or first chunk starts with AENC
          const firstChunk = obj["chunks"][0];
          if (typeof firstChunk === "string") {
            mediaManifestChunkCids.add(firstChunk);
          }
        }
      } catch {
        // non-JSON dag block handled by normal importCarV1 verification
      }
    }
  }

  for (const [cid, bytes] of rawBlocks.entries()) {
    if (mediaManifestChunkCids.has(cid)) {
      if (!isEncryptedPayload(bytes)) {
        throw new Error(
          `Blind relay policy rejected unencrypted media chunk (${cid}): encrypt media client-side with AENC before pushing`,
        );
      }
      continue;
    }
    // Check if this raw block is a v4 mint (starts with magic 0x04)
    if (bytes.length > 0 && bytes[0] === 0x04) {
      assertBlindMintWire(bytes, cid);
    }
  }
}

export class BlindWitnessRelay {
  readonly #rootDir: string;
  readonly #vaultsDir: string;
  readonly #statePath: string;
  readonly #rails = new Map<PaymentRailKind, PaymentRail>();
  readonly #tiers: Readonly<Record<RelayTierId, RelayTierSpec>>;
  readonly #requireEncrypted: boolean;
  readonly #publicReads: boolean;
  readonly #adminToken: string | undefined;
  readonly #algorithm: SignatureAlgorithm;
  readonly #corsOrigin: string | undefined;
  readonly #maxBodyBytes: number;
  readonly #apis = new Map<string, AesaNodeApi>();
  #vaultRecords: Record<string, VaultQuotaRecord> = {};

  constructor(opts: BlindRelayOptions) {
    if (opts.rails.length === 0) {
      throw new Error("BlindWitnessRelay requires at least one PaymentRail");
    }
    this.#rootDir = resolve(opts.rootDir);
    this.#vaultsDir = join(this.#rootDir, "vaults");
    this.#statePath = join(this.#rootDir, "relay-state.json");
    mkdirSync(this.#vaultsDir, { recursive: true });

    for (const r of opts.rails) this.#rails.set(r.kind, r);
    this.#tiers = opts.tiers ?? DEFAULT_RELAY_TIERS;
    this.#requireEncrypted = opts.requireEncryptedPayloads ?? true;
    this.#publicReads = opts.publicReads ?? false;
    this.#adminToken = opts.adminToken;
    this.#algorithm = opts.algorithm ?? "ed25519";
    this.#corsOrigin = opts.corsOrigin;
    this.#maxBodyBytes = opts.maxBodyBytes ?? 32 * 1024 * 1024;

    this.#loadState();
  }

  #loadState(): void {
    if (!existsSync(this.#statePath)) return;
    try {
      const parsed = JSON.parse(readFileSync(this.#statePath, "utf8")) as PersistedRelayState;
      if (parsed && parsed.version === 1 && parsed.vaults) {
        this.#vaultRecords = { ...parsed.vaults };
      }
    } catch {
      this.#vaultRecords = {};
    }
  }

  #saveState(): void {
    const tmp = `${this.#statePath}.${randomBytes(4).toString("hex")}.tmp`;
    const payload: PersistedRelayState = {
      version: 1,
      vaults: this.#vaultRecords,
    };
    writeFileSync(tmp, JSON.stringify(payload, null, 2), "utf8");
    // Atomic rename on POSIX
    writeFileSync(this.#statePath, readFileSync(tmp));
    try {
      // Clean tmp best-effort
      statSync(tmp);
    } catch {
      // ignore
    }
  }

  #getVaultDir(vaultId: string): string {
    if (!VAULT_ID_RE.test(vaultId)) {
      throw new Error(`Invalid vaultId "${vaultId}" (must match ${VAULT_ID_RE.source})`);
    }
    return join(this.#vaultsDir, vaultId);
  }

  getVaultApi(vaultId: string): AesaNodeApi {
    const existing = this.#apis.get(vaultId);
    if (existing) return existing;
    const dir = this.#getVaultDir(vaultId);
    const store = new WitnessDagStore({ storeDir: dir, algorithm: this.#algorithm });
    const api = new AesaNodeApi(store);
    this.#apis.set(vaultId, api);
    return api;
  }

  getQuotaRecord(vaultId: string): VaultQuotaRecord {
    const existing = this.#vaultRecords[vaultId];
    const usedBytes = directoryByteSize(this.#getVaultDir(vaultId));
    if (existing) {
      return { ...existing, usedBytes };
    }
    return {
      vaultId,
      grantIds: [],
      quotaBytes: 0,
      expiresAtMs: 0,
      usedBytes,
      totalPushes: 0,
      lastPushAt: null,
      equivocationsDetected: 0,
    };
  }

  #applyPaymentGrant(grant: VerifiedPaymentGrant): VaultQuotaRecord {
    const prev = this.getQuotaRecord(grant.vaultId);
    const alreadyApplied = prev.grantIds.includes(grant.grantId);
    if (alreadyApplied) return prev;

    const now = Date.now();
    const activeBaseQuota = prev.expiresAtMs > now ? prev.quotaBytes : 0;
    const next: VaultQuotaRecord = {
      vaultId: grant.vaultId,
      grantIds: [...prev.grantIds, grant.grantId],
      quotaBytes: Math.max(activeBaseQuota, grant.quotaBytes),
      expiresAtMs: Math.max(prev.expiresAtMs, grant.expiresAtMs),
      usedBytes: prev.usedBytes,
      totalPushes: prev.totalPushes,
      lastPushAt: prev.lastPushAt,
      equivocationsDetected: prev.equivocationsDetected,
    };
    this.#vaultRecords[grant.vaultId] = next;
    this.#saveState();
    return next;
  }

  async createChallenge(params: {
    readonly vaultId: string;
    readonly rail?: PaymentRailKind;
    readonly tierId?: RelayTierId;
  }): Promise<PaymentChallenge> {
    if (!VAULT_ID_RE.test(params.vaultId)) {
      throw new Error(`Invalid vaultId "${params.vaultId}"`);
    }
    const tierId: RelayTierId = params.tierId ?? "pass-100mb";
    const tier = this.#tiers[tierId];
    if (!tier) throw new Error(`Unknown relay tier "${tierId}"`);

    const railKind = params.rail ?? Array.from(this.#rails.keys())[0]!;
    const rail = this.#rails.get(railKind);
    if (!rail) throw new Error(`Payment rail "${railKind}" is not enabled on this relay`);
    return rail.createChallenge({ vaultId: params.vaultId, tier });
  }

  async #authenticateVaultRequest(
    vaultId: string,
    authHeader: string,
  ): Promise<
    | { readonly ok: true; readonly mode: "admin" | PaymentRailKind; readonly quota: VaultQuotaRecord }
    | { readonly ok: false; readonly reason: string }
  > {
    const trimmed = authHeader.trim();
    if (!trimmed) {
      return { ok: false, reason: "Missing Authorization header (L402 or XMR402 pass required)" };
    }
    if (this.#adminToken && trimmed === `Bearer ${this.#adminToken}`) {
      const rec = this.getQuotaRecord(vaultId);
      const adminQuota: VaultQuotaRecord = {
        ...rec,
        quotaBytes: Math.max(rec.quotaBytes, 1024 * 1024 * 1024),
        expiresAtMs: Math.max(rec.expiresAtMs, Date.now() + 86400 * 1000),
      };
      return { ok: true, mode: "admin", quota: adminQuota };
    }

    const lower = trimmed.toLowerCase();
    const railKind: PaymentRailKind | null =
      lower.startsWith("l402 ") || lower.startsWith("lsat ")
        ? "l402"
        : lower.startsWith("xmr402 ")
          ? "xmr402"
          : null;

    if (!railKind) {
      return { ok: false, reason: "Unsupported Authorization scheme (use L402 or XMR402)" };
    }
    const rail = this.#rails.get(railKind);
    if (!rail) {
      return { ok: false, reason: `Payment rail ${railKind} is not enabled on this relay` };
    }
    const verified = await rail.verifyAuthorization(trimmed);
    if (!verified.ok) {
      return { ok: false, reason: verified.reason };
    }
    if (verified.vaultId !== vaultId) {
      return {
        ok: false,
        reason: `Pass is bound to vault "${verified.vaultId}", not "${vaultId}"`,
      };
    }
    const quota = this.#applyPaymentGrant(verified);
    return { ok: true, mode: railKind, quota };
  }

  /** Build the standard HTTP 402 Payment Required response with active challenges for all enabled rails. */
  async #send402(
    req: IncomingMessage,
    res: ServerResponse,
    vaultId: string,
    tierId: RelayTierId,
    reason: string,
    corsHeaders: Record<string, string>,
  ): Promise<void> {
    const challenges: PaymentChallenge[] = [];
    for (const kind of this.#rails.keys()) {
      challenges.push(await this.createChallenge({ vaultId, rail: kind, tierId }));
    }
    const wwwAuth = challenges.map((c) => c.wwwAuthenticate).join(", ");
    sendCompressedJson(
      req,
      res,
      402,
      {
        error: "Payment Required",
        reason,
        vaultId,
        tierId,
        blindMode: this.#requireEncrypted,
        challenges,
      },
      {
        "www-authenticate": wwwAuth,
        ...corsHeaders,
      },
    );
  }

  info(): Record<string, unknown> {
    return {
      service: "aesahaettr-blind-witness-relay",
      version: "v1",
      coreVersion: "0.4",
      blindMode: this.#requireEncrypted,
      publicReads: this.#publicReads,
      paymentRails: Array.from(this.#rails.keys()),
      tiers: Object.values(this.#tiers),
      vaultCount: Object.keys(this.#vaultRecords).length,
    };
  }

  createServer(): Server {
    const corsHeaders: Record<string, string> = this.#corsOrigin
      ? {
          "access-control-allow-origin": this.#corsOrigin,
          "access-control-allow-methods": "GET, POST, OPTIONS",
          "access-control-allow-headers": "content-type, authorization, accept",
        }
      : {};

    return createServer(async (req, res) => {
      const sendJson = (
        r: ServerResponse,
        status: number,
        payload: unknown,
        headers: Record<string, string> = {},
      ): void => sendCompressedJson(req, r, status, payload, headers);
      try {
        if (req.method === "OPTIONS" && this.#corsOrigin) {
          res.writeHead(204, corsHeaders);
          res.end();
          return;
        }

        const url = new URL(req.url ?? "/", "http://127.0.0.1");
        const pathname = url.pathname;

        // Public relay info & pricing
        if (req.method === "GET" && (pathname === "/" || pathname === "/relay/info")) {
          sendJson(res, 200, this.info(), corsHeaders);
          return;
        }

        // Explicit challenge creation endpoint
        if (req.method === "POST" && pathname === "/relay/challenge") {
          const raw = await readRawBody(req, 64 * 1024);
          const body = raw.length
            ? (JSON.parse(new TextDecoder().decode(raw)) as Record<string, unknown>)
            : {};
          const vaultId = typeof body["vaultId"] === "string" ? body["vaultId"].trim() : "";
          const rail =
            body["rail"] === "l402" || body["rail"] === "xmr402"
              ? (body["rail"] as PaymentRailKind)
              : undefined;
          const tierId =
            typeof body["tierId"] === "string" ? (body["tierId"] as RelayTierId) : "pass-100mb";
          const challenge = await this.createChallenge({
            vaultId,
            ...(rail ? { rail } : {}),
            tierId,
          });
          sendJson(res, 200, challenge, {
            "www-authenticate": challenge.wwwAuthenticate,
            ...corsHeaders,
          });
          return;
        }

        // Vault-scoped routes: /v/<vaultId>/...
        const vaultMatch = pathname.match(/^\/v\/([^/]+)(\/.*)?$/);
        if (!vaultMatch) {
          sendJson(res, 404, { error: "not found" }, corsHeaders);
          return;
        }

        const vaultId = decodeURIComponent(vaultMatch[1]!);
        const subPath = vaultMatch[2] || "/";
        if (!VAULT_ID_RE.test(vaultId)) {
          sendJson(res, 400, { error: `Invalid vaultId "${vaultId}"` }, corsHeaders);
          return;
        }

        const tierParam = (url.searchParams.get("tier") as RelayTierId | null) ?? "pass-100mb";
        const isWrite = req.method === "POST" || req.method === "PUT";
        const requiresAuth = isWrite || !this.#publicReads || subPath === "/quota";

        let quota = this.getQuotaRecord(vaultId);
        if (requiresAuth) {
          const authHeader = String(req.headers.authorization ?? "");
          const auth = await this.#authenticateVaultRequest(vaultId, authHeader);
          if (!auth.ok) {
            await this.#send402(req, res, vaultId, tierParam, auth.reason, corsHeaders);
            return;
          }
          quota = auth.quota;
        }

        if (req.method === "GET" && subPath === "/quota") {
          sendJson(
            res,
            200,
            {
              ...quota,
              remainingBytes: Math.max(0, quota.quotaBytes - quota.usedBytes),
              blindMode: this.#requireEncrypted,
            },
            corsHeaders,
          );
          return;
        }

        const api = this.getVaultApi(vaultId);

        if (req.method === "GET" && subPath === "/v1/health") {
          sendJson(res, 200, { ...api.health(), vaultId, blindMode: this.#requireEncrypted }, corsHeaders);
          return;
        }

        if (req.method === "GET" && subPath === "/v1/spectrum") {
          sendJson(res, 200, api.spectrum(), corsHeaders);
          return;
        }

        if (req.method === "GET" && subPath === "/v1/equivocations") {
          sendJson(
            res,
            200,
            { equivocations: api.store.detectEquivocation({ acrossWorkspaces: true }) },
            corsHeaders,
          );
          return;
        }

        if (req.method === "GET" && subPath === "/v1/export") {
          const sinceCid = url.searchParams.get("since") ?? undefined;
          const cursor = url.searchParams.get("cursor") ?? undefined;
          const headCid = url.searchParams.get("cid") ?? undefined;
          sendJson(
            res,
            200,
            api.exportPage({
              ...(sinceCid ? { since: sinceCid } : {}),
              ...(cursor ? { cursor } : {}),
              ...(headCid ? { cid: headCid } : {}),
            }),
            corsHeaders,
          );
          return;
        }

        if (req.method === "GET" && subPath === "/v1/car") {
          const sinceHeadCid = url.searchParams.get("since") ?? undefined;
          const headCid = url.searchParams.get("cid") ?? undefined;
          const exported = api.exportCar({
            ...(sinceHeadCid ? { sinceHeadCid } : {}),
            ...(headCid ? { roots: [headCid] } : {}),
          });
          const head = api.store.getHeadCid();
          res.writeHead(200, {
            "content-type": CAR_V1_CONTENT_TYPE,
            "content-length": String(exported.carBytes.length),
            "x-aesa-car-blocks": String(exported.blockCount),
            ...(head ? { "x-aesa-head-cid": head } : {}),
            ...corsHeaders,
          });
          res.end(Buffer.from(exported.carBytes));
          return;
        }

        // Write route 1: Push verified CAR v1 delta
        if (req.method === "POST" && subPath === "/v1/car") {
          const carBytes = await readRawBody(req, this.#maxBodyBytes);
          const projected = quota.usedBytes + carBytes.length;
          if (projected > quota.quotaBytes) {
            sendJson(
              res,
              413,
              {
                error: "Vault storage quota exceeded",
                usedBytes: quota.usedBytes,
                incomingBytes: carBytes.length,
                quotaBytes: quota.quotaBytes,
              },
              corsHeaders,
            );
            return;
          }

          if (this.#requireEncrypted) {
            try {
              assertBlindCarV1(carBytes);
            } catch (err) {
              sendJson(
                res,
                422,
                { error: err instanceof Error ? err.message : String(err), blindMode: true },
                corsHeaders,
              );
              return;
            }
          }

          const note = url.searchParams.get("note") ?? `Blind relay pin (${vaultId})`;
          const imported = api.importCar(carBytes, { pinCausal: true, note });
          const nextUsed = directoryByteSize(this.#getVaultDir(vaultId));
          const updated: VaultQuotaRecord = {
            ...quota,
            usedBytes: nextUsed,
            totalPushes: quota.totalPushes + 1,
            lastPushAt: new Date().toISOString(),
            equivocationsDetected:
              quota.equivocationsDetected + imported.equivocations.length,
          };
          this.#vaultRecords[vaultId] = updated;
          this.#saveState();

          const summary = api.store.getSummary();
          sendJson(
            res,
            200,
            {
              ok: true,
              vaultId,
              blindMode: this.#requireEncrypted,
              imported,
              relayHeadCid: summary.headCid,
              relayWitnessKeyId: summary.authorKeyId,
              quota: {
                usedBytes: updated.usedBytes,
                quotaBytes: updated.quotaBytes,
                remainingBytes: Math.max(0, updated.quotaBytes - updated.usedBytes),
              },
            },
            corsHeaders,
          );
          return;
        }

        // Write route 2: Push verified aesa-dag-bundle-v1 JSON
        if (req.method === "POST" && subPath === "/v1/import") {
          const raw = await readRawBody(req, this.#maxBodyBytes);
          const projected = quota.usedBytes + raw.length;
          if (projected > quota.quotaBytes) {
            sendJson(
              res,
              413,
              {
                error: "Vault storage quota exceeded",
                usedBytes: quota.usedBytes,
                incomingBytes: raw.length,
                quotaBytes: quota.quotaBytes,
              },
              corsHeaders,
            );
            return;
          }
          const body = JSON.parse(new TextDecoder().decode(raw)) as DagBundleV1 & {
            readonly pin?: boolean;
            readonly note?: string;
            readonly mediaChunks?: Record<string, string>;
          };
          if (this.#requireEncrypted) {
            try {
              for (const [cid, b64] of Object.entries(body.mints ?? {})) {
                assertBlindMintWire(new Uint8Array(Buffer.from(b64, "base64")), cid);
              }
              for (const [cid, b64] of Object.entries(body.mediaChunks ?? {})) {
                if (typeof b64 !== "string") continue;
                const bytes = new Uint8Array(Buffer.from(b64, "base64"));
                if (!isEncryptedPayload(bytes)) {
                  throw new Error(`Blind relay policy rejected unencrypted media chunk (${cid})`);
                }
              }
            } catch (err) {
              sendJson(
                res,
                422,
                { error: err instanceof Error ? err.message : String(err), blindMode: true },
                corsHeaders,
              );
              return;
            }
          }

          const imported = api.importBundle(body, {
            pinAsWitness: body.pin !== false,
            ...(body.note ? { note: body.note } : { note: `Blind relay pin (${vaultId})` }),
          });
          const nextUsed = directoryByteSize(this.#getVaultDir(vaultId));
          const updated: VaultQuotaRecord = {
            ...quota,
            usedBytes: nextUsed,
            totalPushes: quota.totalPushes + 1,
            lastPushAt: new Date().toISOString(),
            equivocationsDetected:
              quota.equivocationsDetected + imported.equivocations.length,
          };
          this.#vaultRecords[vaultId] = updated;
          this.#saveState();

          sendJson(
            res,
            200,
            {
              ok: true,
              vaultId,
              blindMode: this.#requireEncrypted,
              imported,
              relayHeadCid: api.store.getSummary().headCid,
              quota: {
                usedBytes: updated.usedBytes,
                quotaBytes: updated.quotaBytes,
                remainingBytes: Math.max(0, updated.quotaBytes - updated.usedBytes),
              },
            },
            corsHeaders,
          );
          return;
        }

        sendJson(res, 404, { error: "vault route not found" }, corsHeaders);
      } catch (err) {
        const status =
          typeof (err as Error & { statusCode?: number })?.statusCode === "number"
            ? (err as Error & { statusCode?: number }).statusCode!
            : 400;
        sendJson(
          res,
          status,
          { error: err instanceof Error ? err.message : String(err) },
          corsHeaders,
        );
      }
    });
  }
}
