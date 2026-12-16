/**
 * Blind Witness Relay — Pluggable HTTP 402 Payment Rails (`relay/payment.ts`).
 *
 * Strictly zero-KYC, zero-knowledge-paywalling:
 *   - Reading/verifying public proofs can remain open; storage quota & bandwidth passes
 *     are purchased anonymously via Lightning L402 or Monero XMR402.
 *   - Supports three pluggable rails under one clean interface:
 *       1. `L402Rail`: Standard Lightning HTTP 402 (`WWW-Authenticate: L402 macaroon="...", invoice="..."`,
 *          verified by `Authorization: L402 <macaroon>:<preimage_hex>` where `SHA256(preimage) === paymentHash`).
 *          Works directly with any Lightning backend (LND / CLN / Phoenixd / LNbits) via a tiny `createInvoice` hook,
 *          and ships a deterministic HMAC-bound macaroon mint/verifier with zero external dependencies.
 *       2. `Xmr402Rail`: Monero HTTP 402 (`WWW-Authenticate: XMR402 subaddress="...", amount_piconero="...", challenge="..."`,
 *          verified by `Authorization: XMR402 <challenge>:<txid>:<tx_proof_or_key>` via a pluggable `verifyPayment` hook
 *          such as `monero-wallet-rpc` `check_tx_proof` / `check_tx_key`).
 *       3. `Mock402Rail`: Deterministic local rail implementing real cryptographic L402 (HMAC macaroon + SHA-256 preimage)
 *          and XMR402 challenges for instant offline tests, benchmarks, and local dogfooding.
 */

import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export type PaymentRailKind = "l402" | "xmr402";

export type RelayTierId = "pass-10mb" | "pass-100mb" | "pass-1gb";

export type RelayTierSpec = {
  readonly id: RelayTierId;
  readonly label: string;
  readonly quotaBytes: number;
  readonly ttlSeconds: number;
  readonly priceSats: number;
  readonly pricePiconero: string; // exact uint64 string (1 XMR = 1e12 piconero)
};

export const DEFAULT_RELAY_TIERS: Readonly<Record<RelayTierId, RelayTierSpec>> = {
  "pass-10mb": {
    id: "pass-10mb",
    label: "10 MiB / 30d Blind Vault Pass",
    quotaBytes: 10 * 1024 * 1024,
    ttlSeconds: 30 * 86400,
    priceSats: 2_000,
    pricePiconero: "15000000000", // 0.015 XMR
  },
  "pass-100mb": {
    id: "pass-100mb",
    label: "100 MiB / 30d Blind Vault Pass",
    quotaBytes: 100 * 1024 * 1024,
    ttlSeconds: 30 * 86400,
    priceSats: 10_000,
    pricePiconero: "50000000000", // 0.05 XMR
  },
  "pass-1gb": {
    id: "pass-1gb",
    label: "1 GiB / 30d Blind Vault Pass",
    quotaBytes: 1024 * 1024 * 1024,
    ttlSeconds: 30 * 86400,
    priceSats: 50_000,
    pricePiconero: "250000000000", // 0.25 XMR
  },
};

export type PaymentChallenge = {
  readonly rail: PaymentRailKind;
  readonly challengeId: string;
  readonly vaultId: string;
  readonly tier: RelayTierSpec;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly wwwAuthenticate: string;
  // L402 fields
  readonly macaroon?: string;
  readonly paymentHash?: string;
  readonly invoice?: string;
  // XMR402 fields
  readonly subaddress?: string;
  readonly subaddrIndex?: number;
  readonly amountPiconero?: string;
  readonly amountXmr?: string;
  readonly moneroUri?: string;
};

export type VerifiedPaymentGrant = {
  readonly ok: true;
  readonly rail: PaymentRailKind;
  readonly grantId: string;
  readonly vaultId: string;
  readonly tier: RelayTierSpec;
  readonly quotaBytes: number;
  readonly expiresAtMs: number;
  readonly paymentProofId: string; // paymentHash (L402) or txid (XMR402)
};

export type PaymentVerificationResult =
  | VerifiedPaymentGrant
  | { readonly ok: false; readonly reason: string };

export interface PaymentRail {
  readonly kind: PaymentRailKind;
  createChallenge(params: {
    readonly vaultId: string;
    readonly tier: RelayTierSpec;
  }): Promise<PaymentChallenge>;
  verifyAuthorization(authHeader: string): Promise<PaymentVerificationResult>;
}

// ---------------------------------------------------------------------------
// HMAC-Signed Stateless Macaroon Helpers (zero dependencies)
// ---------------------------------------------------------------------------

type MacaroonPayload = {
  readonly v: 1;
  readonly rail: PaymentRailKind;
  readonly cid: string;
  readonly vaultId: string;
  readonly tierId: RelayTierId;
  readonly quotaBytes: number;
  readonly expMs: number;
  readonly paymentHash?: string;
  readonly amountPiconero?: string;
  readonly subaddress?: string;
  readonly subaddrIndex?: number;
};

const PICONERO_DIVISOR = 1_000_000_000_000n;

function piconeroToXmrDecimal(piconero: string): string {
  const val = BigInt(piconero);
  const whole = val / PICONERO_DIVISOR;
  const frac = val % PICONERO_DIVISOR;
  if (frac === 0n) return whole.toString();
  return `${whole.toString()}.${frac.toString().padStart(12, "0").replace(/0+$/, "")}`;
}

export type SignedRelayPassPayload = {
  readonly v: 1;
  readonly kind: "bwr-pass";
  readonly rail: PaymentRailKind;
  readonly grantId: string;
  readonly vaultId: string;
  readonly tierId: RelayTierId;
  readonly quotaBytes: number;
  readonly expMs: number;
  readonly proofId: string;
};

/**
 * Mint a stateless HMAC-SHA256 bearer pass (`bwr1.<b64url>.<sig>`) after verifying
 * an L402 or XMR402 payment. Clients pass `Authorization: Bearer bwr1.<...>` on every
 * subsequent sync tick so the relay verifies passes locally in microseconds with zero RPC load!
 */
export function issueRelayBearerPass(
  secret: Uint8Array,
  grant: VerifiedPaymentGrant,
): string {
  const payload: SignedRelayPassPayload = {
    v: 1,
    kind: "bwr-pass",
    rail: grant.rail,
    grantId: grant.grantId,
    vaultId: grant.vaultId,
    tierId: grant.tier.id,
    quotaBytes: grant.quotaBytes,
    expMs: grant.expiresAtMs,
    proofId: grant.paymentProofId,
  };
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = createHmac("sha256", secret).update(`bwr1:${body}`).digest("base64url");
  return `bwr1.${body}.${sig}`;
}

export function verifyRelayBearerPass(
  secret: Uint8Array,
  token: string,
): SignedRelayPassPayload | null {
  if (!token.startsWith("bwr1.")) return null;
  const rest = token.slice(5);
  const dot = rest.indexOf(".");
  if (dot <= 0 || dot === rest.length - 1) return null;
  const body = rest.slice(0, dot);
  const sig = rest.slice(dot + 1);
  const expected = createHmac("sha256", secret).update(`bwr1:${body}`).digest("base64url");
  const a = Buffer.from(sig, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as SignedRelayPassPayload;
    if (
      parsed.v !== 1 ||
      parsed.kind !== "bwr-pass" ||
      !parsed.vaultId ||
      !parsed.grantId ||
      typeof parsed.expMs !== "number"
    ) {
      return null;
    }
    if (Date.now() > parsed.expMs) return null;
    return parsed;
  } catch {
    return null;
  }
}

function signTokenPayload(secret: Uint8Array, payload: MacaroonPayload): string {
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${sig}`;
}

export function peekChallengeTokenRail(
  secret: Uint8Array,
  token: string,
): PaymentRailKind | null {
  const payload = verifyTokenPayload(secret, token.trim());
  return payload ? payload.rail : null;
}

function verifyTokenPayload(secret: Uint8Array, token: string): MacaroonPayload | null {
  const dot = token.indexOf(".");
  if (dot <= 0 || dot === token.length - 1) return null;
  const body = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = createHmac("sha256", secret).update(body).digest("base64url");
  const a = Buffer.from(sig, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as MacaroonPayload;
    if (parsed.v !== 1 || !parsed.vaultId || !parsed.tierId || typeof parsed.expMs !== "number") {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// 1. Lightning L402 Rail (SHA-256 preimage verification + HMAC macaroon)
// ---------------------------------------------------------------------------

export type L402InvoiceFactory = (params: {
  readonly amountSats: number;
  readonly memo: string;
  readonly vaultId: string;
  readonly tier: RelayTierSpec;
}) => Promise<{ readonly paymentHashHex: string; readonly bolt11: string }>;

export type L402InvoiceCheckResult = {
  readonly paid: boolean;
  readonly receivedSats?: number;
  readonly preimageHex?: string;
  readonly reason?: string;
};

export type L402InvoicePaymentChecker = (params: {
  readonly paymentHashHex: string;
  readonly amountSats: number;
  readonly challengeId: string;
}) => Promise<L402InvoiceCheckResult>;

export type L402ClaimResult =
  | {
      readonly ok: true;
      readonly paid: true;
      readonly grant: VerifiedPaymentGrant;
      readonly receivedSats?: number;
      readonly preimageHex?: string;
    }
  | {
      readonly ok: true;
      readonly paid: false;
      readonly vaultId: string;
      readonly paymentHash: string;
      readonly requiredSats: number;
      readonly receivedSats: number;
      readonly reason: string;
    }
  | {
      readonly ok: false;
      readonly reason: string;
    };

export class L402PaymentRail implements PaymentRail {
  readonly kind = "l402" as const;
  readonly #secret: Uint8Array;
  readonly #createInvoice: L402InvoiceFactory;
  readonly #checkInvoicePaid: L402InvoicePaymentChecker | undefined;
  readonly #tiers: Readonly<Record<RelayTierId, RelayTierSpec>>;

  constructor(opts: {
    readonly rootSecret: Uint8Array;
    readonly createInvoice: L402InvoiceFactory;
    readonly checkInvoicePaid?: L402InvoicePaymentChecker;
    readonly tiers?: Readonly<Record<RelayTierId, RelayTierSpec>>;
  }) {
    if (opts.rootSecret.length < 16) {
      throw new Error("L402PaymentRail rootSecret must be at least 16 bytes");
    }
    this.#secret = opts.rootSecret;
    this.#createInvoice = opts.createInvoice;
    this.#checkInvoicePaid = opts.checkInvoicePaid;
    this.#tiers = opts.tiers ?? DEFAULT_RELAY_TIERS;
  }

  get supportsInvoiceClaim(): boolean {
    return this.#checkInvoicePaid !== undefined;
  }

  /**
   * Zero-friction Path B payment check: verifies via the Lightning backend whether the
   * BOLT11 invoice bound to `token` (macaroon) has settled, so any standard Lightning
   * wallet (Phoenix, Zeus, Blink, Alby, Stacker News) can pay without manually extracting
   * a preimage!
   */
  async claimByChallengeToken(token: string): Promise<L402ClaimResult> {
    if (!this.#checkInvoicePaid) {
      return { ok: false, reason: "This L402 rail does not support invoice polling claims" };
    }
    const payload = verifyTokenPayload(this.#secret, token.trim());
    if (!payload || payload.rail !== "l402" || !payload.paymentHash) {
      return { ok: false, reason: "Invalid or forged L402 challenge macaroon" };
    }
    if (Date.now() > payload.expMs) {
      return { ok: false, reason: "L402 challenge expired" };
    }
    const tier = this.#tiers[payload.tierId] ?? {
      id: payload.tierId,
      label: payload.tierId,
      quotaBytes: payload.quotaBytes,
      ttlSeconds: Math.max(60, Math.floor((payload.expMs - Date.now()) / 1000)),
      priceSats: 0,
      pricePiconero: "0",
    };
    const status = await this.#checkInvoicePaid({
      paymentHashHex: payload.paymentHash,
      amountSats: tier.priceSats,
      challengeId: payload.cid,
    });
    if (!status.paid) {
      return {
        ok: true,
        paid: false,
        vaultId: payload.vaultId,
        paymentHash: payload.paymentHash,
        requiredSats: tier.priceSats,
        receivedSats: status.receivedSats ?? 0,
        reason: status.reason ?? "Waiting for Lightning payment",
      };
    }
    return {
      ok: true,
      paid: true,
      ...(status.receivedSats !== undefined ? { receivedSats: status.receivedSats } : {}),
      ...(status.preimageHex ? { preimageHex: status.preimageHex } : {}),
      grant: {
        ok: true,
        rail: "l402",
        grantId: `l402:${payload.cid}`,
        vaultId: payload.vaultId,
        tier,
        quotaBytes: payload.quotaBytes,
        expiresAtMs: payload.expMs,
        paymentProofId: payload.paymentHash,
      },
    };
  }

  async createChallenge(params: {
    readonly vaultId: string;
    readonly tier: RelayTierSpec;
  }): Promise<PaymentChallenge> {
    const now = Date.now();
    const challengeId = randomBytes(12).toString("hex");
    const inv = await this.#createInvoice({
      amountSats: params.tier.priceSats,
      memo: `Blind Witness Relay ${params.tier.id} (${params.vaultId})`,
      vaultId: params.vaultId,
      tier: params.tier,
    });
    const paymentHash = inv.paymentHashHex.toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(paymentHash)) {
      throw new Error("L402 invoice factory returned invalid 32-byte hex paymentHash");
    }
    const expMs = now + params.tier.ttlSeconds * 1000;
    const macaroon = signTokenPayload(this.#secret, {
      v: 1,
      rail: "l402",
      cid: challengeId,
      vaultId: params.vaultId,
      tierId: params.tier.id,
      quotaBytes: params.tier.quotaBytes,
      expMs,
      paymentHash,
    });

    return {
      rail: "l402",
      challengeId,
      vaultId: params.vaultId,
      tier: params.tier,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(expMs).toISOString(),
      macaroon,
      paymentHash,
      invoice: inv.bolt11,
      wwwAuthenticate: `L402 macaroon="${macaroon}", invoice="${inv.bolt11}"`,
    };
  }

  async verifyAuthorization(authHeader: string): Promise<PaymentVerificationResult> {
    const m = authHeader.trim().match(/^(?:L402|LSAT)\s+([^:\s]+):([0-9a-fA-F]{64})$/i);
    if (!m) {
      return { ok: false, reason: "Malformed L402 Authorization header (expected L402 <macaroon>:<64-hex-preimage>)" };
    }
    const macaroon = m[1]!;
    const preimageHex = m[2]!.toLowerCase();
    const payload = verifyTokenPayload(this.#secret, macaroon);
    if (!payload || payload.rail !== "l402" || !payload.paymentHash) {
      return { ok: false, reason: "Invalid or forged L402 macaroon signature" };
    }
    if (Date.now() > payload.expMs) {
      return { ok: false, reason: "L402 pass expired" };
    }
    const actualHash = createHash("sha256")
      .update(Buffer.from(preimageHex, "hex"))
      .digest("hex");
    if (actualHash !== payload.paymentHash) {
      return { ok: false, reason: "L402 preimage does not match invoice paymentHash" };
    }
    const tier = this.#tiers[payload.tierId] ?? {
      id: payload.tierId,
      label: payload.tierId,
      quotaBytes: payload.quotaBytes,
      ttlSeconds: Math.max(60, Math.floor((payload.expMs - Date.now()) / 1000)),
      priceSats: 0,
      pricePiconero: "0",
    };
    return {
      ok: true,
      rail: "l402",
      grantId: `l402:${payload.cid}`,
      vaultId: payload.vaultId,
      tier,
      quotaBytes: payload.quotaBytes,
      expiresAtMs: payload.expMs,
      paymentProofId: payload.paymentHash,
    };
  }
}

// ---------------------------------------------------------------------------
// 2. Monero XMR402 Rail (Subaddress challenge + tx proof / tx key verifier)
// ---------------------------------------------------------------------------

export type XmrSubaddressFactory = (params: {
  readonly vaultId: string;
  readonly challengeId: string;
  readonly amountPiconero: string;
}) => Promise<{ readonly subaddress: string; readonly subaddrIndex?: number }>;

export type XmrProofVerifier = (params: {
  readonly subaddress: string;
  readonly amountPiconero: string;
  readonly txid: string;
  readonly proof: string;
  readonly challengeId: string;
}) => Promise<{ readonly paid: boolean; readonly confirmations?: number; readonly reason?: string }>;

export type XmrSubaddressCheckResult = {
  readonly paid: boolean;
  readonly receivedPiconero: string;
  readonly poolPiconero: string;
  readonly confirmations: number;
  readonly minConfirmations: number;
  readonly txid?: string;
  readonly reason?: string;
};

export type XmrSubaddressPaymentChecker = (params: {
  readonly subaddress: string;
  readonly subaddrIndex: number;
  readonly amountPiconero: string;
  readonly challengeId: string;
}) => Promise<XmrSubaddressCheckResult>;

export type XmrClaimResult =
  | {
      readonly ok: true;
      readonly paid: true;
      readonly grant: VerifiedPaymentGrant;
      readonly receivedPiconero: string;
      readonly confirmations: number;
      readonly minConfirmations: number;
    }
  | {
      readonly ok: true;
      readonly paid: false;
      readonly vaultId: string;
      readonly subaddress: string;
      readonly requiredPiconero: string;
      readonly receivedPiconero: string;
      readonly poolPiconero: string;
      readonly confirmations: number;
      readonly minConfirmations: number;
      readonly reason: string;
    }
  | {
      readonly ok: false;
      readonly reason: string;
    };

export class Xmr402PaymentRail implements PaymentRail {
  readonly kind = "xmr402" as const;
  readonly #secret: Uint8Array;
  readonly #allocateSubaddress: XmrSubaddressFactory;
  readonly #verifyTxProof: XmrProofVerifier;
  readonly #checkSubaddressPayment: XmrSubaddressPaymentChecker | undefined;
  readonly #tiers: Readonly<Record<RelayTierId, RelayTierSpec>>;

  constructor(opts: {
    readonly rootSecret: Uint8Array;
    readonly allocateSubaddress: XmrSubaddressFactory;
    readonly verifyTxProof: XmrProofVerifier;
    readonly checkSubaddressPayment?: XmrSubaddressPaymentChecker;
    readonly tiers?: Readonly<Record<RelayTierId, RelayTierSpec>>;
  }) {
    if (opts.rootSecret.length < 16) {
      throw new Error("Xmr402PaymentRail rootSecret must be at least 16 bytes");
    }
    this.#secret = opts.rootSecret;
    this.#allocateSubaddress = opts.allocateSubaddress;
    this.#verifyTxProof = opts.verifyTxProof;
    this.#checkSubaddressPayment = opts.checkSubaddressPayment;
    this.#tiers = opts.tiers ?? DEFAULT_RELAY_TIERS;
  }

  get supportsSubaddressClaim(): boolean {
    return this.#checkSubaddressPayment !== undefined;
  }

  async createChallenge(params: {
    readonly vaultId: string;
    readonly tier: RelayTierSpec;
  }): Promise<PaymentChallenge> {
    const now = Date.now();
    const challengeId = randomBytes(12).toString("hex");
    const alloc = await this.#allocateSubaddress({
      vaultId: params.vaultId,
      challengeId,
      amountPiconero: params.tier.pricePiconero,
    });
    const expMs = now + params.tier.ttlSeconds * 1000;
    const macaroon = signTokenPayload(this.#secret, {
      v: 1,
      rail: "xmr402",
      cid: challengeId,
      vaultId: params.vaultId,
      tierId: params.tier.id,
      quotaBytes: params.tier.quotaBytes,
      expMs,
      amountPiconero: params.tier.pricePiconero,
      subaddress: alloc.subaddress,
      ...(alloc.subaddrIndex !== undefined ? { subaddrIndex: alloc.subaddrIndex } : {}),
    });

    const amountXmr = piconeroToXmrDecimal(params.tier.pricePiconero);
    const moneroUri = `monero:${alloc.subaddress}?tx_amount=${amountXmr}&tx_description=${encodeURIComponent(
      `Blind Witness Relay ${params.tier.id} (${params.vaultId})`,
    )}`;

    return {
      rail: "xmr402",
      challengeId,
      vaultId: params.vaultId,
      tier: params.tier,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(expMs).toISOString(),
      macaroon,
      subaddress: alloc.subaddress,
      ...(alloc.subaddrIndex !== undefined ? { subaddrIndex: alloc.subaddrIndex } : {}),
      amountPiconero: params.tier.pricePiconero,
      amountXmr,
      moneroUri,
      wwwAuthenticate:
        `XMR402 token="${macaroon}", subaddress="${alloc.subaddress}", amount_piconero="${params.tier.pricePiconero}"`,
    };
  }

  /**
   * Zero-friction Path B payment check: verifies whether the dedicated subaddress bound to
   * `token` has received `>= amountPiconero` with sufficient confirmations.
   */
  async claimByChallengeToken(token: string): Promise<XmrClaimResult> {
    if (!this.#checkSubaddressPayment) {
      return { ok: false, reason: "This XMR402 rail does not support subaddress polling claims" };
    }
    const payload = verifyTokenPayload(this.#secret, token.trim());
    if (!payload || payload.rail !== "xmr402" || !payload.subaddress || !payload.amountPiconero) {
      return { ok: false, reason: "Invalid or forged XMR402 challenge token" };
    }
    if (Date.now() > payload.expMs) {
      return { ok: false, reason: "XMR402 challenge expired" };
    }
    if (payload.subaddrIndex === undefined) {
      return { ok: false, reason: "XMR402 challenge token does not contain a subaddress index" };
    }
    const status = await this.#checkSubaddressPayment({
      subaddress: payload.subaddress,
      subaddrIndex: payload.subaddrIndex,
      amountPiconero: payload.amountPiconero,
      challengeId: payload.cid,
    });
    if (!status.paid || !status.txid) {
      return {
        ok: true,
        paid: false,
        vaultId: payload.vaultId,
        subaddress: payload.subaddress,
        requiredPiconero: payload.amountPiconero,
        receivedPiconero: status.receivedPiconero,
        poolPiconero: status.poolPiconero,
        confirmations: status.confirmations,
        minConfirmations: status.minConfirmations,
        reason: status.reason ?? "Waiting for payment",
      };
    }
    const tier = this.#tiers[payload.tierId] ?? {
      id: payload.tierId,
      label: payload.tierId,
      quotaBytes: payload.quotaBytes,
      ttlSeconds: Math.max(60, Math.floor((payload.expMs - Date.now()) / 1000)),
      priceSats: 0,
      pricePiconero: payload.amountPiconero,
    };
    return {
      ok: true,
      paid: true,
      receivedPiconero: status.receivedPiconero,
      confirmations: status.confirmations,
      minConfirmations: status.minConfirmations,
      grant: {
        ok: true,
        rail: "xmr402",
        grantId: `xmr402:${payload.cid}`,
        vaultId: payload.vaultId,
        tier,
        quotaBytes: payload.quotaBytes,
        expiresAtMs: payload.expMs,
        paymentProofId: status.txid,
      },
    };
  }

  async verifyAuthorization(authHeader: string): Promise<PaymentVerificationResult> {
    const m = authHeader.trim().match(/^XMR402\s+([^:\s]+):([0-9a-fA-F]{64}):([^\s]+)$/i);
    if (!m) {
      return {
        ok: false,
        reason: "Malformed XMR402 Authorization header (expected XMR402 <token>:<64-hex-txid>:<tx_proof>)",
      };
    }
    const token = m[1]!;
    const txid = m[2]!.toLowerCase();
    const proof = m[3]!;
    const payload = verifyTokenPayload(this.#secret, token);
    if (!payload || payload.rail !== "xmr402" || !payload.subaddress || !payload.amountPiconero) {
      return { ok: false, reason: "Invalid or forged XMR402 challenge token" };
    }
    if (Date.now() > payload.expMs) {
      return { ok: false, reason: "XMR402 pass expired" };
    }
    const check = await this.#verifyTxProof({
      subaddress: payload.subaddress,
      amountPiconero: payload.amountPiconero,
      txid,
      proof,
      challengeId: payload.cid,
    });
    if (!check.paid) {
      return { ok: false, reason: check.reason ?? "Monero tx proof verification failed" };
    }
    const tier = this.#tiers[payload.tierId] ?? {
      id: payload.tierId,
      label: payload.tierId,
      quotaBytes: payload.quotaBytes,
      ttlSeconds: Math.max(60, Math.floor((payload.expMs - Date.now()) / 1000)),
      priceSats: 0,
      pricePiconero: payload.amountPiconero,
    };
    return {
      ok: true,
      rail: "xmr402",
      grantId: `xmr402:${payload.cid}`,
      vaultId: payload.vaultId,
      tier,
      quotaBytes: payload.quotaBytes,
      expiresAtMs: payload.expMs,
      paymentProofId: txid,
    };
  }
}

// ---------------------------------------------------------------------------
// 3. Local Dev/Test Simulator Helpers (Real Cryptographic L402 & XMR402)
// ---------------------------------------------------------------------------

export type LocalMockSettlementBook = {
  /** Maps paymentHashHex -> preimageHex for local L402 simulation/testing. */
  readonly l402Preimages: Map<string, string>;
  /** Maps `${subaddress}|${txid}|${proof}` -> amountPiconero for local XMR402 testing. */
  readonly xmrReceipts: Map<string, string>;
  /** Mark a local L402 challenge paid and return its real SHA-256 preimage. */
  settleL402(paymentHashHex: string): string;
  /** Record a mock Monero tx settlement and return `{ txid, proof }`. */
  settleXmr(subaddress: string, amountPiconero: string): { readonly txid: string; readonly proof: string };
};

export function createLocalPaymentRails(rootSecret: Uint8Array = randomBytes(32)): {
  readonly l402: L402PaymentRail;
  readonly xmr402: Xmr402PaymentRail;
  readonly book: LocalMockSettlementBook;
} {
  const l402Preimages = new Map<string, string>();
  const l402Settled = new Map<string, { preimageHex: string; amountSats: number }>();
  const l402Amounts = new Map<string, number>();
  const xmrReceipts = new Map<string, string>();
  const xmrSubaddressPayments = new Map<string, { txid: string; amountPiconero: string }>();
  let nextSubaddrIdx = 1;

  const l402 = new L402PaymentRail({
    rootSecret,
    createInvoice: async ({ amountSats }) => {
      const preimage = randomBytes(32);
      const preimageHex = preimage.toString("hex");
      const paymentHashHex = createHash("sha256").update(preimage).digest("hex");
      l402Preimages.set(paymentHashHex, preimageHex);
      l402Amounts.set(paymentHashHex, amountSats);
      return {
        paymentHashHex,
        bolt11: `lnbc${amountSats}n1p0mock${paymentHashHex.slice(0, 24)}`,
      };
    },
    checkInvoicePaid: async ({ paymentHashHex }) => {
      const rec = l402Settled.get(paymentHashHex.toLowerCase());
      if (!rec) {
        return { paid: false, receivedSats: 0, reason: "Waiting for Lightning payment" };
      }
      return { paid: true, receivedSats: rec.amountSats, preimageHex: rec.preimageHex };
    },
  });

  const xmr402 = new Xmr402PaymentRail({
    rootSecret,
    allocateSubaddress: async ({ challengeId }) => ({
      subaddress: `88MockXmrSub${challengeId.padEnd(83, "a").slice(0, 83)}`,
      subaddrIndex: nextSubaddrIdx++,
    }),
    verifyTxProof: async ({ subaddress, amountPiconero, txid, proof }) => {
      const key = `${subaddress}|${txid}|${proof}`;
      const paidAmt = xmrReceipts.get(key);
      if (!paidAmt) return { paid: false, reason: "Unknown or unpaid Monero tx proof" };
      if (BigInt(paidAmt) < BigInt(amountPiconero)) {
        return { paid: false, reason: `Underpaid XMR (${paidAmt} < ${amountPiconero} piconero)` };
      }
      return { paid: true, confirmations: 1 };
    },
    checkSubaddressPayment: async ({ subaddress, amountPiconero }) => {
      const rec = xmrSubaddressPayments.get(subaddress);
      if (!rec) {
        return {
          paid: false,
          receivedPiconero: "0",
          poolPiconero: "0",
          confirmations: 0,
          minConfirmations: 1,
          reason: "No payment detected on subaddress yet",
        };
      }
      if (BigInt(rec.amountPiconero) < BigInt(amountPiconero)) {
        return {
          paid: false,
          receivedPiconero: rec.amountPiconero,
          poolPiconero: "0",
          confirmations: 1,
          minConfirmations: 1,
          reason: `Partial payment received (${rec.amountPiconero}/${amountPiconero} piconero)`,
        };
      }
      return {
        paid: true,
        receivedPiconero: rec.amountPiconero,
        poolPiconero: "0",
        confirmations: 1,
        minConfirmations: 1,
        txid: rec.txid,
      };
    },
  });

  const book: LocalMockSettlementBook = {
    l402Preimages,
    xmrReceipts,
    settleL402(paymentHashHex: string): string {
      const key = paymentHashHex.toLowerCase();
      const p = l402Preimages.get(key);
      if (!p) throw new Error(`Unknown local L402 paymentHash ${paymentHashHex}`);
      l402Settled.set(key, { preimageHex: p, amountSats: l402Amounts.get(key) ?? 0 });
      return p;
    },
    settleXmr(subaddress: string, amountPiconero: string): { readonly txid: string; readonly proof: string } {
      const txid = randomBytes(32).toString("hex");
      const proof = `OutProofV2${randomBytes(16).toString("hex")}`;
      xmrReceipts.set(`${subaddress}|${txid}|${proof}`, amountPiconero);
      xmrSubaddressPayments.set(subaddress, { txid, amountPiconero });
      return { txid, proof };
    },
  };

  return { l402, xmr402, book };
}
