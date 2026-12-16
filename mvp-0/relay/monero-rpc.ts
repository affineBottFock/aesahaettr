/**
 * Zero-dependency Monero `monero-wallet-rpc` JSON-RPC 2.0 Client + Live XMR402 Rail Factory
 * (`relay/monero-rpc.ts`).
 *
 * Strictly view-only & zero external dependencies:
 *   - NEVER exposes or calls any spend/transfer RPC methods (`transfer`, `sweep_all`, etc.).
 *     The relay operator only ever loads a view-only Monero wallet on the server.
 *   - Full RFC 7616 / RFC 2617 HTTP Digest Access Authentication (`MD5` and `SHA-256`, `qop=auth`,
 *     automatic `401 WWW-Authenticate: Digest` challenge-response retry) — required whenever
 *     `monero-wallet-rpc` is started with `--rpc-login user:pass`.
 *   - Exact uint64 `BigInt` piconero arithmetic (`1 XMR = 1_000_000_000_000` piconero).
 *   - Supports BOTH verification paths seamlessly:
 *       1. Path A (Stateless Cryptographic Proof): `check_tx_proof` (`OutProofV2`) for CLI/agents.
 *       2. Path B (Zero-Friction Wallet Polling): `get_transfers` on the challenge's dedicated
 *          subaddress `(accountIndex, subaddrIndex)` so normal users on Cake Wallet / Feather / GUI
 *          simply scan a `monero:` QR code and send XMR!
 */

import { createHash, randomBytes } from "node:crypto";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import {
  type RelayTierId,
  type RelayTierSpec,
  Xmr402PaymentRail,
  type XmrSubaddressCheckResult,
} from "./payment.ts";

export const PICONERO_PER_XMR = 1_000_000_000_000n;

/**
 * Format an exact uint64 piconero string/BigInt as a human/URI decimal XMR string
 * (e.g. `15000000000n` -> `"0.015"`, `1000000000000n` -> `"1"`). Never uses IEEE-754 floats.
 */
export function formatPiconeroAsXmr(piconero: string | bigint): string {
  const val = typeof piconero === "bigint" ? piconero : BigInt(piconero);
  if (val < 0n) throw new RangeError("piconero amount cannot be negative");
  const whole = val / PICONERO_PER_XMR;
  const frac = val % PICONERO_PER_XMR;
  if (frac === 0n) return whole.toString();
  const fracStr = frac.toString().padStart(12, "0").replace(/0+$/, "");
  return `${whole.toString()}.${fracStr}`;
}

/**
 * Build a standard `monero:` payment URI accepted by Cake Wallet, Feather, Monero GUI, etc.
 */
export function formatMoneroUri(params: {
  readonly subaddress: string;
  readonly amountPiconero: string | bigint;
  readonly description?: string;
}): string {
  const amountXmr = formatPiconeroAsXmr(params.amountPiconero);
  const query = new URLSearchParams();
  query.set("tx_amount", amountXmr);
  if (params.description) {
    query.set("tx_description", params.description);
  }
  return `monero:${params.subaddress}?${query.toString()}`;
}

// ---------------------------------------------------------------------------
// RFC 7616 / RFC 2617 HTTP Digest Auth Helpers
// ---------------------------------------------------------------------------

type DigestChallenge = {
  readonly realm: string;
  readonly nonce: string;
  readonly opaque?: string;
  readonly qop?: string;
  readonly algorithm: string;
};

function parseDigestChallenge(headerValue: string): DigestChallenge | null {
  const trimmed = headerValue.trim();
  if (!/^Digest\s+/i.test(trimmed)) return null;
  const body = trimmed.replace(/^Digest\s+/i, "");
  const params: Record<string, string> = {};
  const re = /([a-zA-Z0-9_-]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^,\s]+))/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body)) !== null) {
    const key = m[1]!.toLowerCase();
    const val = (m[2] !== undefined ? m[2].replace(/\\(.)/g, "$1") : m[3]!) ?? "";
    params[key] = val;
  }
  if (!params["realm"] || !params["nonce"]) return null;
  return {
    realm: params["realm"]!,
    nonce: params["nonce"]!,
    ...(params["opaque"] ? { opaque: params["opaque"] } : {}),
    ...(params["qop"] ? { qop: params["qop"] } : {}),
    algorithm: (params["algorithm"] ?? "MD5").toUpperCase(),
  };
}

function digestHash(algorithm: string, data: string): string {
  const algo = algorithm.startsWith("SHA-256") ? "sha256" : "md5";
  return createHash(algo).update(data, "utf8").digest("hex");
}

function buildDigestAuthHeader(params: {
  readonly challenge: DigestChallenge;
  readonly username: string;
  readonly password: string;
  readonly method: string;
  readonly uri: string;
  readonly nc: number;
}): string {
  const { challenge, username, password, method, uri, nc } = params;
  const algo = challenge.algorithm;
  const cnonce = randomBytes(8).toString("hex");
  const ncHex = nc.toString(16).padStart(8, "0");

  let ha1 = digestHash(algo, `${username}:${challenge.realm}:${password}`);
  if (algo.endsWith("-SESS")) {
    ha1 = digestHash(algo, `${ha1}:${challenge.nonce}:${cnonce}`);
  }
  const ha2 = digestHash(algo, `${method}:${uri}`);

  // Pick qop=auth if offered by server
  const qopChoices = (challenge.qop ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const useQop = qopChoices.includes("auth");

  const response = useQop
    ? digestHash(algo, `${ha1}:${challenge.nonce}:${ncHex}:${cnonce}:auth:${ha2}`)
    : digestHash(algo, `${ha1}:${challenge.nonce}:${ha2}`);

  const fields: string[] = [
    `username="${username}"`,
    `realm="${challenge.realm}"`,
    `nonce="${challenge.nonce}"`,
    `uri="${uri}"`,
    `algorithm=${algo}`,
    `response="${response}"`,
  ];
  if (useQop) {
    fields.push(`qop=auth`, `nc=${ncHex}`, `cnonce="${cnonce}"`);
  }
  if (challenge.opaque) {
    fields.push(`opaque="${challenge.opaque}"`);
  }
  return `Digest ${fields.join(", ")}`;
}

// ---------------------------------------------------------------------------
// Monero Wallet RPC Client (strictly view-only methods)
// ---------------------------------------------------------------------------

export type MoneroRpcOptions = {
  /** Full RPC endpoint URL, e.g. `http://127.0.0.1:38083/json_rpc` (stagenet) or `:18083/json_rpc` (mainnet). */
  readonly url: string;
  /** Optional `--rpc-login` username (Digest Auth). */
  readonly username?: string;
  /** Optional `--rpc-login` password (Digest Auth). */
  readonly password?: string;
  /** Request timeout in ms (default: 15_000). */
  readonly timeoutMs?: number;
};

export type MoneroCreateAddressResult = {
  readonly address: string;
  readonly addressIndex: number;
};

export type MoneroCheckTxProofResult = {
  readonly good: boolean;
  readonly receivedPiconero: bigint;
  readonly confirmations: number;
  readonly inPool: boolean;
};

export type MoneroIncomingTransfer = {
  readonly txid: string;
  readonly amountPiconero: bigint;
  readonly confirmations: number;
  readonly inPool: boolean;
  readonly height: number;
  readonly timestamp: number;
  readonly subaddrMajor: number;
  readonly subaddrMinor: number;
};

export type MoneroSubaddressTransfersResult = {
  readonly confirmedPiconero: bigint;
  readonly poolPiconero: bigint;
  readonly totalPiconero: bigint;
  readonly maxConfirmations: number;
  readonly minConfirmedConfirmations: number;
  readonly transfers: readonly MoneroIncomingTransfer[];
};

export class MoneroRpcError extends Error {
  readonly code: number;
  readonly method: string;
  constructor(method: string, code: number, message: string) {
    super(`monero-wallet-rpc ${method} error (${code}): ${message}`);
    this.name = "MoneroRpcError";
    this.code = code;
    this.method = method;
  }
}

export class MoneroWalletRpcClient {
  readonly #url: URL;
  readonly #username: string | undefined;
  readonly #password: string | undefined;
  readonly #timeoutMs: number;
  #rpcId = 1;
  #lastChallenge: DigestChallenge | null = null;
  #nonceCount = 0;

  constructor(opts: MoneroRpcOptions) {
    const parsed = new URL(opts.url);
    if (!parsed.pathname || parsed.pathname === "/") {
      parsed.pathname = "/json_rpc";
    }
    this.#url = parsed;
    this.#username = opts.username ?? (parsed.username ? decodeURIComponent(parsed.username) : undefined);
    this.#password = opts.password ?? (parsed.password ? decodeURIComponent(parsed.password) : undefined);
    this.#timeoutMs = Math.max(1000, opts.timeoutMs ?? 15_000);
  }

  #postRaw(bodyText: string, authHeader?: string): Promise<{
    readonly status: number;
    readonly headers: Record<string, string | string[] | undefined>;
    readonly body: string;
  }> {
    return new Promise((resolvePromise, rejectPromise) => {
      const bodyBuf = Buffer.from(bodyText, "utf8");
      const reqFn = this.#url.protocol === "https:" ? httpsRequest : httpRequest;
      const headers: Record<string, string> = {
        "content-type": "application/json",
        "content-length": String(bodyBuf.byteLength),
        accept: "application/json",
      };
      if (authHeader) {
        headers["authorization"] = authHeader;
      }

      const req = reqFn(
        {
          protocol: this.#url.protocol,
          hostname: this.#url.hostname,
          port: this.#url.port || (this.#url.protocol === "https:" ? 443 : 80),
          path: `${this.#url.pathname}${this.#url.search}`,
          method: "POST",
          headers,
          timeout: this.#timeoutMs,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c: Buffer) => chunks.push(c));
          res.on("end", () => {
            resolvePromise({
              status: res.statusCode ?? 0,
              headers: res.headers,
              body: Buffer.concat(chunks).toString("utf8"),
            });
          });
        },
      );

      req.on("timeout", () => {
        req.destroy(new Error(`monero-wallet-rpc timeout after ${this.#timeoutMs}ms`));
      });
      req.on("error", rejectPromise);
      req.write(bodyBuf);
      req.end();
    });
  }

  async call<TResult>(method: string, params?: Record<string, unknown>): Promise<TResult> {
    const id = String(this.#rpcId++);
    const bodyText = JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      ...(params ? { params } : {}),
    });
    const uri = `${this.#url.pathname}${this.#url.search}`;

    // Use cached digest challenge if available to save a round trip
    let authHeader: string | undefined;
    if (this.#username !== undefined && this.#password !== undefined && this.#lastChallenge) {
      this.#nonceCount += 1;
      authHeader = buildDigestAuthHeader({
        challenge: this.#lastChallenge,
        username: this.#username,
        password: this.#password,
        method: "POST",
        uri,
        nc: this.#nonceCount,
      });
    }

    let res = await this.#postRaw(bodyText, authHeader);

    // Handle HTTP 401 Digest Auth challenge-response
    if (res.status === 401 && this.#username !== undefined && this.#password !== undefined) {
      const wwwAuthRaw = res.headers["www-authenticate"];
      const wwwAuth = Array.isArray(wwwAuthRaw) ? wwwAuthRaw[0] ?? "" : wwwAuthRaw ?? "";
      const challenge = parseDigestChallenge(wwwAuth);
      if (!challenge) {
        throw new Error(`monero-wallet-rpc returned HTTP 401 without a valid Digest challenge: ${wwwAuth}`);
      }
      this.#lastChallenge = challenge;
      this.#nonceCount = 1;
      const retryAuth = buildDigestAuthHeader({
        challenge,
        username: this.#username,
        password: this.#password,
        method: "POST",
        uri,
        nc: this.#nonceCount,
      });
      res = await this.#postRaw(bodyText, retryAuth);
    }

    if (res.status < 200 || res.status >= 300) {
      throw new Error(`monero-wallet-rpc HTTP ${res.status} on ${method}: ${res.body.slice(0, 300)}`);
    }

    // Parse large uint64 fields safely: quote bare integer values for known piconero keys
    // before JSON.parse so values > 2^53 (~9007 XMR) never lose precision!
    const safeBody = res.body.replace(
      /"(amount|received|balance|unlocked_balance|fee)"\s*:\s*(\d+)/g,
      '"$1":"$2"',
    );
    const parsed = JSON.parse(safeBody) as {
      readonly result?: TResult;
      readonly error?: { readonly code: number; readonly message: string };
    };
    if (parsed.error) {
      throw new MoneroRpcError(method, parsed.error.code, parsed.error.message);
    }
    return parsed.result as TResult;
  }

  async getVersion(): Promise<{ readonly version: number; readonly release: boolean }> {
    const res = await this.call<{ version: number; release?: boolean }>("get_version");
    return { version: res.version, release: Boolean(res.release) };
  }

  async getHeight(): Promise<number> {
    const res = await this.call<{ height: number }>("get_height");
    return res.height;
  }

  async getAddress(accountIndex = 0): Promise<{ readonly address: string }> {
    const res = await this.call<{ address: string }>("get_address", {
      account_index: accountIndex,
    });
    return { address: res.address };
  }

  async createAddress(params: {
    readonly accountIndex?: number;
    readonly label?: string;
  } = {}): Promise<MoneroCreateAddressResult> {
    const res = await this.call<{ address: string; address_index: number }>("create_address", {
      account_index: params.accountIndex ?? 0,
      ...(params.label ? { label: params.label } : {}),
    });
    return {
      address: res.address,
      addressIndex: res.address_index,
    };
  }

  async checkTxProof(params: {
    readonly txid: string;
    readonly address: string;
    readonly message: string;
    readonly signature: string;
  }): Promise<MoneroCheckTxProofResult> {
    const res = await this.call<{
      good: boolean;
      received: string | number;
      confirmations: number;
      in_pool: boolean;
    }>("check_tx_proof", {
      txid: params.txid,
      address: params.address,
      message: params.message,
      signature: params.signature,
    });
    return {
      good: Boolean(res.good),
      receivedPiconero: BigInt(res.received ?? 0),
      confirmations: Number(res.confirmations ?? 0),
      inPool: Boolean(res.in_pool),
    };
  }

  async getTransfersForSubaddress(params: {
    readonly accountIndex?: number;
    readonly subaddrIndex: number;
    readonly includePool?: boolean;
  }): Promise<MoneroSubaddressTransfersResult> {
    const accountIndex = params.accountIndex ?? 0;
    const includePool = params.includePool ?? true;
    const res = await this.call<{
      in?: Array<{
        txid: string;
        amount: string | number;
        confirmations?: number;
        height?: number;
        timestamp?: number;
        subaddr_index?: { major: number; minor: number };
      }>;
      pool?: Array<{
        txid: string;
        amount: string | number;
        confirmations?: number;
        height?: number;
        timestamp?: number;
        subaddr_index?: { major: number; minor: number };
      }>;
    }>("get_transfers", {
      in: true,
      pool: includePool,
      account_index: accountIndex,
      subaddr_indices: [params.subaddrIndex],
    });

    const transfers: MoneroIncomingTransfer[] = [];
    let confirmedPiconero = 0n;
    let poolPiconero = 0n;
    let maxConfirmations = 0;
    let minConfirmedConfirmations = Number.POSITIVE_INFINITY;

    const pushList = (
      list: NonNullable<typeof res.in> | undefined,
      inPool: boolean,
    ) => {
      if (!Array.isArray(list)) return;
      for (const tx of list) {
        const major = tx.subaddr_index?.major ?? accountIndex;
        const minor = tx.subaddr_index?.minor ?? params.subaddrIndex;
        // Defensive filter in case an older RPC version ignores subaddr_indices
        if (major !== accountIndex || minor !== params.subaddrIndex) continue;
        const amt = BigInt(tx.amount ?? 0);
        const conf = inPool ? 0 : Math.max(0, Number(tx.confirmations ?? 0));
        transfers.push({
          txid: tx.txid.toLowerCase(),
          amountPiconero: amt,
          confirmations: conf,
          inPool,
          height: Number(tx.height ?? 0),
          timestamp: Number(tx.timestamp ?? 0),
          subaddrMajor: major,
          subaddrMinor: minor,
        });
        if (inPool) {
          poolPiconero += amt;
        } else {
          confirmedPiconero += amt;
          if (conf > maxConfirmations) maxConfirmations = conf;
          if (conf < minConfirmedConfirmations) minConfirmedConfirmations = conf;
        }
      }
    };

    pushList(res.in, false);
    if (includePool) pushList(res.pool, true);

    return {
      confirmedPiconero,
      poolPiconero,
      totalPiconero: confirmedPiconero + poolPiconero,
      maxConfirmations,
      minConfirmedConfirmations: Number.isFinite(minConfirmedConfirmations) ? minConfirmedConfirmations : 0,
      transfers,
    };
  }
}

// ---------------------------------------------------------------------------
// Live XMR402 Rail Factory (wires MoneroWalletRpcClient -> Xmr402PaymentRail)
// ---------------------------------------------------------------------------

export type MoneroXmr402RailOptions = {
  /** Persistent 32-byte HMAC secret for signing challenges and passes. */
  readonly rootSecret: Uint8Array;
  /** Pre-constructed RPC client (or supply `rpc` connection options). */
  readonly client?: MoneroWalletRpcClient;
  /** Connection options if `client` is not supplied. */
  readonly rpc?: MoneroRpcOptions;
  /** Monero wallet account index to mint subaddresses under (default: 0). */
  readonly accountIndex?: number;
  /**
   * Minimum block confirmations required to consider a payment settled (default: 1).
   * Set to `0` to accept instant mempool (0-conf) payments for small passes.
   */
  readonly minConfirmations?: number;
  /** Optional pricing tiers override. */
  readonly tiers?: Readonly<Record<RelayTierId, RelayTierSpec>>;
};

export function createMoneroXmr402Rail(opts: MoneroXmr402RailOptions): {
  readonly rail: Xmr402PaymentRail;
  readonly rpc: MoneroWalletRpcClient;
  readonly accountIndex: number;
  readonly minConfirmations: number;
} {
  const rpc = opts.client ?? (opts.rpc ? new MoneroWalletRpcClient(opts.rpc) : null);
  if (!rpc) {
    throw new Error("createMoneroXmr402Rail requires either `client` or `rpc` options");
  }
  const accountIndex = opts.accountIndex ?? 0;
  const minConfirmations = Math.max(0, Math.floor(opts.minConfirmations ?? 1));

  const rail = new Xmr402PaymentRail({
    rootSecret: opts.rootSecret,
    ...(opts.tiers ? { tiers: opts.tiers } : {}),

    allocateSubaddress: async ({ vaultId, challengeId }) => {
      const created = await rpc.createAddress({
        accountIndex,
        label: `bwr:${vaultId}:${challengeId}`,
      });
      return {
        subaddress: created.address,
        subaddrIndex: created.addressIndex,
      };
    },

    verifyTxProof: async ({ subaddress, amountPiconero, txid, proof, challengeId }) => {
      const required = BigInt(amountPiconero);
      const check = await rpc.checkTxProof({
        txid,
        address: subaddress,
        message: challengeId,
        signature: proof,
      });
      if (!check.good) {
        return { paid: false, reason: "Invalid Monero tx proof signature" };
      }
      if (check.receivedPiconero < required) {
        return {
          paid: false,
          confirmations: check.confirmations,
          reason: `Underpaid XMR (${check.receivedPiconero.toString()} < ${required.toString()} piconero)`,
        };
      }
      if (minConfirmations > 0 && (check.inPool || check.confirmations < minConfirmations)) {
        return {
          paid: false,
          confirmations: check.confirmations,
          reason: `Waiting for confirmations (${check.confirmations}/${minConfirmations})`,
        };
      }
      return {
        paid: true,
        confirmations: check.confirmations,
      };
    },

    checkSubaddressPayment: async ({ subaddrIndex, amountPiconero }): Promise<XmrSubaddressCheckResult> => {
      const required = BigInt(amountPiconero);
      const res = await rpc.getTransfersForSubaddress({
        accountIndex,
        subaddrIndex,
        includePool: true,
      });

      // Sum only transfers that satisfy `minConfirmations`
      let qualifying = 0n;
      const qualifyingTxids: string[] = [];
      let bestConfs = 0;

      for (const tx of res.transfers) {
        if (tx.confirmations > bestConfs) bestConfs = tx.confirmations;
        if (minConfirmations === 0 || (!tx.inPool && tx.confirmations >= minConfirmations)) {
          qualifying += tx.amountPiconero;
          qualifyingTxids.push(tx.txid);
        }
      }

      if (qualifying >= required && qualifyingTxids.length > 0) {
        return {
          paid: true,
          receivedPiconero: qualifying.toString(),
          poolPiconero: res.poolPiconero.toString(),
          confirmations: bestConfs,
          minConfirmations,
          txid: qualifyingTxids[0]!,
        };
      }

      const reason =
        res.totalPiconero >= required
          ? `Payment detected in mempool/unconfirmed (${bestConfs}/${minConfirmations} confirmations)`
          : res.totalPiconero > 0n
            ? `Partial payment received (${res.totalPiconero.toString()}/${required.toString()} piconero)`
            : "No payment detected on subaddress yet";

      return {
        paid: false,
        receivedPiconero: res.totalPiconero.toString(),
        poolPiconero: res.poolPiconero.toString(),
        confirmations: bestConfs,
        minConfirmations,
        reason,
      };
    },
  });

  return { rail, rpc, accountIndex, minConfirmations };
}
