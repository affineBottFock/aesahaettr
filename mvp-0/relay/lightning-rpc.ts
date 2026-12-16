/**
 * Zero-dependency Lightning L402 Backends (`relay/lightning-rpc.ts`).
 *
 * Supports two battle-tested Lightning backends with zero external npm dependencies:
 *
 *   1. **`phoenixd`** (ACINQ's self-custodial single-binary Lightning daemon)
 *      - Auth: HTTP Basic (`:${password}`)
 *      - Create invoice: `POST /createinvoice` (application/x-www-form-urlencoded)
 *          `amountSat=<n>&description=<memo>` -> `{ paymentHash, serialized, ... }`
 *      - Check payment:  `GET /payments/incoming/<paymentHash>`
 *          -> `{ isPaid, receivedSat, preimage, ... }`
 *      - Sanity ping:    `GET /getinfo` -> `{ nodeId, chain, version, ... }`
 *
 *   2. **`LNbits`** (REST Wallet API — works with any self-hosted or hosted LNbits wallet)
 *      - Auth: `X-Api-Key: <invoice/read key>` (read-only invoice key only — NEVER admin key!)
 *      - Create invoice: `POST /api/v1/payments` (application/json)
 *          `{ out: false, amount: <sats>, memo: <memo> }` -> `{ payment_hash, payment_request }` (or `bolt11`)
 *      - Check payment:  `GET /api/v1/payments/<payment_hash>`
 *          -> `{ paid: boolean, preimage?: string, details?: { amount, ... } }`
 *      - Sanity ping:    `GET /api/v1/wallet` -> `{ id, name, balance }`
 *
 * Both backends seamlessly feed `L402PaymentRail`:
 *   - **Path A (Native L402 / Agentic HTTP 402):** Client pays BOLT11 invoice, obtains the
 *     32-byte SHA-256 preimage from their Lightning wallet, and sends
 *     `Authorization: L402 <macaroon>:<preimage>` directly (zero RPC round-trips on verify!).
 *   - **Path B (Zero-Friction Browser & CLI Polling):** Client pays BOLT11 invoice from *any*
 *     Lightning wallet (Phoenix, Zeus, Blink, Alby, Stacker News) and polls `POST /relay/claim`
 *     with `{ token: macaroon }`; the relay checks invoice settlement on `phoenixd` or `LNbits`
 *     and mints a stateless 30-day `Bearer bwr1.<...>` pass (plus returns the preimage if available).
 */

import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import {
  L402PaymentRail,
  type L402InvoiceCheckResult,
  type RelayTierId,
  type RelayTierSpec,
} from "./payment.ts";

export type LightningBackendKind = "phoenixd" | "lnbits";

export type LightningBackendInfo = {
  readonly backend: LightningBackendKind;
  readonly label: string;
  readonly nodeId?: string;
  readonly chain?: string;
  readonly version?: string;
  readonly walletName?: string;
};

export interface LightningBackendClient {
  readonly kind: LightningBackendKind;
  getInfo(): Promise<LightningBackendInfo>;
  createInvoice(params: {
    readonly amountSats: number;
    readonly memo: string;
  }): Promise<{ readonly paymentHashHex: string; readonly bolt11: string }>;
  checkInvoice(paymentHashHex: string): Promise<L402InvoiceCheckResult>;
}

export class LightningRpcError extends Error {
  readonly backend: LightningBackendKind;
  readonly statusCode: number;
  constructor(backend: LightningBackendKind, statusCode: number, message: string) {
    super(`${backend} HTTP ${statusCode}: ${message}`);
    this.name = "LightningRpcError";
    this.backend = backend;
    this.statusCode = statusCode;
  }
}

type RawHttpResult = {
  readonly status: number;
  readonly body: string;
};

function httpJsonRequest(params: {
  readonly url: URL;
  readonly method: "GET" | "POST";
  readonly headers: Record<string, string>;
  readonly body?: string;
  readonly timeoutMs: number;
}): Promise<RawHttpResult> {
  const { url, method, headers, body, timeoutMs } = params;
  const reqFn = url.protocol === "https:" ? httpsRequest : httpRequest;
  const payload = body !== undefined ? Buffer.from(body, "utf8") : undefined;
  const finalHeaders: Record<string, string> = {
    accept: "application/json",
    ...headers,
    ...(payload !== undefined ? { "content-length": String(payload.length) } : {}),
  };

  return new Promise((resolvePromise, rejectPromise) => {
    const req = reqFn(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80,
        path: `${url.pathname}${url.search}`,
        method,
        headers: finalHeaders,
        timeout: timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
        res.on("end", () => {
          resolvePromise({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("timeout", () => {
      req.destroy(new Error(`Lightning backend request timed out after ${timeoutMs}ms`));
    });
    req.on("error", rejectPromise);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

function joinUrl(base: URL, relPath: string): URL {
  const basePath = base.pathname.replace(/\/+$/, "");
  const cleanRel = relPath.startsWith("/") ? relPath : `/${relPath}`;
  const out = new URL(base.toString());
  out.pathname = `${basePath}${cleanRel}`;
  out.search = "";
  return out;
}

function parseJsonOrThrow(backend: LightningBackendKind, res: RawHttpResult): Record<string, unknown> {
  if (res.status < 200 || res.status >= 300) {
    throw new LightningRpcError(backend, res.status, res.body.slice(0, 300) || "request failed");
  }
  try {
    const parsed = JSON.parse(res.body) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Expected JSON object");
    }
    return parsed as Record<string, unknown>;
  } catch (err) {
    throw new LightningRpcError(
      backend,
      res.status,
      `Invalid JSON response: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

// ---------------------------------------------------------------------------
// 1. phoenixd Client (ACINQ single-binary self-custodial LN daemon)
// ---------------------------------------------------------------------------

export type PhoenixdClientOptions = {
  /** Base URL of phoenixd HTTP API, e.g. `http://127.0.0.1:9740`. */
  readonly url: string;
  /** `http-password` from `~/.phoenix/phoenix.conf`. */
  readonly password: string;
  /** Optional invoice expiry in seconds (default: 3600). */
  readonly expirySeconds?: number;
  /** Request timeout in ms (default: 15_000). */
  readonly timeoutMs?: number;
};

export class PhoenixdClient implements LightningBackendClient {
  readonly kind = "phoenixd" as const;
  readonly #baseUrl: URL;
  readonly #authHeader: string;
  readonly #expirySeconds: number;
  readonly #timeoutMs: number;

  constructor(opts: PhoenixdClientOptions) {
    if (!opts.password) {
      throw new Error("PhoenixdClient requires non-empty `password` (http-password from phoenix.conf)");
    }
    this.#baseUrl = new URL(opts.url);
    this.#authHeader = `Basic ${Buffer.from(`:${opts.password}`, "utf8").toString("base64")}`;
    this.#expirySeconds = opts.expirySeconds ?? 3600;
    this.#timeoutMs = opts.timeoutMs ?? 15_000;
  }

  async getInfo(): Promise<LightningBackendInfo> {
    const res = await httpJsonRequest({
      url: joinUrl(this.#baseUrl, "/getinfo"),
      method: "GET",
      headers: { authorization: this.#authHeader },
      timeoutMs: this.#timeoutMs,
    });
    const json = parseJsonOrThrow("phoenixd", res);
    const nodeId = typeof json["nodeId"] === "string" ? json["nodeId"] : undefined;
    const chain = typeof json["chain"] === "string" ? json["chain"] : undefined;
    const version = typeof json["version"] === "string" ? json["version"] : undefined;
    return {
      backend: "phoenixd",
      label: `phoenixd(${chain ?? "mainnet"}${version ? ` v${version}` : ""})`,
      ...(nodeId ? { nodeId } : {}),
      ...(chain ? { chain } : {}),
      ...(version ? { version } : {}),
    };
  }

  async createInvoice(params: {
    readonly amountSats: number;
    readonly memo: string;
  }): Promise<{ readonly paymentHashHex: string; readonly bolt11: string }> {
    const form = new URLSearchParams();
    form.set("amountSat", String(Math.max(1, Math.floor(params.amountSats))));
    form.set("description", params.memo.slice(0, 128));
    form.set("expirySeconds", String(this.#expirySeconds));

    const res = await httpJsonRequest({
      url: joinUrl(this.#baseUrl, "/createinvoice"),
      method: "POST",
      headers: {
        authorization: this.#authHeader,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: form.toString(),
      timeoutMs: this.#timeoutMs,
    });
    const json = parseJsonOrThrow("phoenixd", res);
    const paymentHashHex = String(json["paymentHash"] ?? "").toLowerCase();
    const bolt11 = String(json["serialized"] ?? "");
    if (!/^[0-9a-f]{64}$/.test(paymentHashHex) || !bolt11) {
      throw new LightningRpcError(
        "phoenixd",
        res.status,
        `Unexpected /createinvoice payload: ${res.body.slice(0, 200)}`,
      );
    }
    return { paymentHashHex, bolt11 };
  }

  async checkInvoice(paymentHashHex: string): Promise<L402InvoiceCheckResult> {
    const cleanHash = paymentHashHex.trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(cleanHash)) {
      return { paid: false, reason: "Invalid paymentHash format" };
    }
    const res = await httpJsonRequest({
      url: joinUrl(this.#baseUrl, `/payments/incoming/${cleanHash}`),
      method: "GET",
      headers: { authorization: this.#authHeader },
      timeoutMs: this.#timeoutMs,
    });
    if (res.status === 404) {
      return { paid: false, reason: "Invoice not found on phoenixd" };
    }
    const json = parseJsonOrThrow("phoenixd", res);
    const isPaid = Boolean(json["isPaid"]);
    const receivedSat = typeof json["receivedSat"] === "number" ? json["receivedSat"] : undefined;
    const preimage =
      typeof json["preimage"] === "string" && /^[0-9a-fA-F]{64}$/.test(json["preimage"])
        ? json["preimage"].toLowerCase()
        : undefined;
    if (!isPaid) {
      return {
        paid: false,
        ...(receivedSat !== undefined ? { receivedSats: receivedSat } : {}),
        reason: "Waiting for Lightning invoice settlement",
      };
    }
    return {
      paid: true,
      ...(receivedSat !== undefined ? { receivedSats: receivedSat } : {}),
      ...(preimage ? { preimageHex: preimage } : {}),
    };
  }
}

// ---------------------------------------------------------------------------
// 2. LNbits Client (Invoice/Read API Key — strictly non-spending!)
// ---------------------------------------------------------------------------

export type LnbitsClientOptions = {
  /** Base URL of the LNbits instance, e.g. `https://legend.lnbits.com` or `http://127.0.0.1:5000`. */
  readonly url: string;
  /** LNbits **Invoice/Read Key** (`X-Api-Key`). Never use the Admin Key! */
  readonly invoiceKey: string;
  /** Optional invoice expiry in seconds (default: 3600). */
  readonly expirySeconds?: number;
  /** Request timeout in ms (default: 15_000). */
  readonly timeoutMs?: number;
};

export class LnbitsClient implements LightningBackendClient {
  readonly kind = "lnbits" as const;
  readonly #baseUrl: URL;
  readonly #invoiceKey: string;
  readonly #expirySeconds: number;
  readonly #timeoutMs: number;

  constructor(opts: LnbitsClientOptions) {
    if (!opts.invoiceKey) {
      throw new Error("LnbitsClient requires non-empty `invoiceKey` (LNbits Invoice/Read key)");
    }
    this.#baseUrl = new URL(opts.url);
    this.#invoiceKey = opts.invoiceKey;
    this.#expirySeconds = opts.expirySeconds ?? 3600;
    this.#timeoutMs = opts.timeoutMs ?? 15_000;
  }

  async getInfo(): Promise<LightningBackendInfo> {
    const res = await httpJsonRequest({
      url: joinUrl(this.#baseUrl, "/api/v1/wallet"),
      method: "GET",
      headers: { "x-api-key": this.#invoiceKey },
      timeoutMs: this.#timeoutMs,
    });
    const json = parseJsonOrThrow("lnbits", res);
    const walletName = typeof json["name"] === "string" ? json["name"] : undefined;
    return {
      backend: "lnbits",
      label: `lnbits(${walletName ?? this.#baseUrl.hostname})`,
      ...(walletName ? { walletName } : {}),
    };
  }

  async createInvoice(params: {
    readonly amountSats: number;
    readonly memo: string;
  }): Promise<{ readonly paymentHashHex: string; readonly bolt11: string }> {
    const res = await httpJsonRequest({
      url: joinUrl(this.#baseUrl, "/api/v1/payments"),
      method: "POST",
      headers: {
        "x-api-key": this.#invoiceKey,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        out: false,
        amount: Math.max(1, Math.floor(params.amountSats)),
        memo: params.memo.slice(0, 128),
        expiry: this.#expirySeconds,
      }),
      timeoutMs: this.#timeoutMs,
    });
    const json = parseJsonOrThrow("lnbits", res);
    const paymentHashHex = String(json["payment_hash"] ?? "").toLowerCase();
    // LNbits v1.0+ returns `bolt11` (older versions returned `payment_request`)
    const bolt11 = String(json["bolt11"] ?? json["payment_request"] ?? "");
    if (!/^[0-9a-f]{64}$/.test(paymentHashHex) || !bolt11) {
      throw new LightningRpcError(
        "lnbits",
        res.status,
        `Unexpected /api/v1/payments payload: ${res.body.slice(0, 200)}`,
      );
    }
    return { paymentHashHex, bolt11 };
  }

  async checkInvoice(paymentHashHex: string): Promise<L402InvoiceCheckResult> {
    const cleanHash = paymentHashHex.trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(cleanHash)) {
      return { paid: false, reason: "Invalid paymentHash format" };
    }
    const res = await httpJsonRequest({
      url: joinUrl(this.#baseUrl, `/api/v1/payments/${cleanHash}`),
      method: "GET",
      headers: { "x-api-key": this.#invoiceKey },
      timeoutMs: this.#timeoutMs,
    });
    if (res.status === 404) {
      return { paid: false, reason: "Invoice not found on LNbits" };
    }
    const json = parseJsonOrThrow("lnbits", res);
    const paid = Boolean(json["paid"]);
    const preimageRaw =
      typeof json["preimage"] === "string"
        ? json["preimage"]
        : typeof (json["details"] as Record<string, unknown> | undefined)?.["preimage"] === "string"
          ? String((json["details"] as Record<string, unknown>)["preimage"])
          : undefined;
    const preimage =
      preimageRaw && /^[0-9a-fA-F]{64}$/.test(preimageRaw) ? preimageRaw.toLowerCase() : undefined;

    const details = json["details"] as Record<string, unknown> | undefined;
    const msat = typeof details?.["amount"] === "number" ? details["amount"] : undefined;
    const receivedSats = msat !== undefined ? Math.floor(Math.abs(msat) / 1000) : undefined;

    if (!paid) {
      return {
        paid: false,
        ...(receivedSats !== undefined ? { receivedSats } : {}),
        reason: "Waiting for Lightning invoice settlement",
      };
    }
    return {
      paid: true,
      ...(receivedSats !== undefined ? { receivedSats } : {}),
      ...(preimage ? { preimageHex: preimage } : {}),
    };
  }
}

// ---------------------------------------------------------------------------
// Factory: Live L402PaymentRail wired to phoenixd or LNbits
// ---------------------------------------------------------------------------

export type LiveLightningRailConfig =
  | {
      readonly backend: "phoenixd";
      readonly rootSecret: Uint8Array;
      readonly phoenixd: PhoenixdClientOptions;
      readonly tiers?: Readonly<Record<RelayTierId, RelayTierSpec>>;
    }
  | {
      readonly backend: "lnbits";
      readonly rootSecret: Uint8Array;
      readonly lnbits: LnbitsClientOptions;
      readonly tiers?: Readonly<Record<RelayTierId, RelayTierSpec>>;
    };

export function createLightningL402Rail(config: LiveLightningRailConfig): {
  readonly rail: L402PaymentRail;
  readonly client: LightningBackendClient;
} {
  const client: LightningBackendClient =
    config.backend === "phoenixd"
      ? new PhoenixdClient(config.phoenixd)
      : new LnbitsClient(config.lnbits);

  const rail = new L402PaymentRail({
    rootSecret: config.rootSecret,
    ...(config.tiers ? { tiers: config.tiers } : {}),
    createInvoice: ({ amountSats, memo }) => client.createInvoice({ amountSats, memo }),
    checkInvoicePaid: ({ paymentHashHex }) => client.checkInvoice(paymentHashHex),
  });

  return { rail, client };
}
