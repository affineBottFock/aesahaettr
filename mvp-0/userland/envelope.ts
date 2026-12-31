/**
 * Thin `#userLand` cryptographic authorship envelope (strictly outside `core/`).
 *
 * Implements the clean Layer-0 / `#userLand` boundary (`docs/05-identity-and-commitments.md`,
 * `docs/03-layer1-witness-and-sync.md`, `spec/laws.md` §8):
 *   - `core/` remains 100% hash-free, key-free, identity-free, and pure-`bigint`.
 *   - Raw v4 `Mint` molecules `|p, a⟩` carry NO timeline or owner tag.
 *   - `#userLand` wraps raw v4 `serializeMint` / `serializeInvite` / Layer-1 snapshot bytes
 *     with an algorithm-tagged signature (`ed25519`, post-quantum `ml-dsa-44`, `ml-dsa-65`, `ml-dsa-87`,
 *     or `slh-dsa-sha2-128s` via Node 24's native `node:crypto`) so observers can swap to
 *     or pair with PQ signatures with ZERO changes to `core/`.
 *   - `deriveTimelineBallFromPubKey(pubKeySpkiDer, modulus)`: deterministically maps an
 *     author's public key to a unit residue `r ∈ (Z/QZ)^×` (default odd prime-power
 *     modulus `Q = 3^10 = 59,049`).
 */

import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  verify,
} from "node:crypto";
import {
  type Invite,
  type Mint,
  type TimelineBall,
  deserializeInvite,
  deserializeMint,
  replayTimeline,
  resolveInvite,
  serializeInvite,
  serializeMint,
  verifyMintGroove,
} from "../core/record/index.ts";
import {
  assertValidTimelineBall,
  bigintGcd,
  createTimelineBall,
  inTimelineBall,
} from "../core/time/index.ts";

import {
  DEFAULT_SIGNATURE_ALGORITHM,
  authorKeyIdBytes,
  isSignatureAlgorithm,
  parseSignatureAlgorithm,
  type SignatureAlgorithm,
} from "./signature-policy.ts";
export * from "./signature-policy.ts";

export const ENVELOPE_VERSION = 2 as const;

/** Default odd prime-power modulus for derived peer `#userLand` lenses (`3^10 = 59,049`, 39,366 unit residues). */
export const DEFAULT_USERLAND_MODULUS = 59049n; // 3^10

export type AuthorKeyPair = {
  readonly algorithm: SignatureAlgorithm;
  /** DER-encoded SPKI public key bytes. */
  readonly publicKeyDer: Uint8Array;
  /** DER-encoded PKCS#8 private key bytes. */
  readonly privateKeyDer: Uint8Array;
  /** Stable short observer key fingerprint (`sha256(alg || pubKey)` hex prefix). */
  readonly keyId: string;
  /** Convenience Prüfer `TimelineBall` lens `⟨Q, r|` derived from `publicKeyDer`. */
  readonly defaultTimeline: TimelineBall;
};

export type SignedEnvelope = {
  readonly version: typeof ENVELOPE_VERSION;
  readonly kind: "mint" | "invite" | "snapshot";
  /** Algorithm tag (defaults to `"ed25519"` for backwards compatibility with M7 envelopes). */
  readonly algorithm?: SignatureAlgorithm;
  /** Raw `core/record` v4 wire bytes (or canonical Layer-1 snapshot bytes). */
  readonly payload: Uint8Array;
  /** DER-encoded SPKI public key of the author. */
  readonly authorPublicKey: Uint8Array;
  /** Signature over `domainSeparator || payload`. */
  readonly signature: Uint8Array;
};

const MINT_DOMAIN = new TextEncoder().encode("aesa:v4:mint:");
const INVITE_DOMAIN = new TextEncoder().encode("aesa:v4:invite:");
const SNAPSHOT_DOMAIN = new TextEncoder().encode("aesa:l1:snapshot:");

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

/** Stable observer fingerprint (`sha256("aesa:key:" || alg || ":" || spkiDer)`). */
export function computeAuthorKeyId(
  publicKeyDer: Uint8Array,
  algorithm?: SignatureAlgorithm,
): string {
  const alg = algorithm ?? parseSignatureAlgorithm(createPublicKey({
    key: Buffer.from(publicKeyDer), format: "der", type: "spki",
  }).asymmetricKeyType);
  const digest = createHash("sha256").update(authorKeyIdBytes(alg, publicKeyDer)).digest("hex");
  return `${alg}:${digest.slice(0, 16)}`;
}

/** Check whether the current Node runtime supports a given signature algorithm natively. */
export function isSignatureAlgorithmSupported(algorithm: SignatureAlgorithm): boolean {
  if (!isSignatureAlgorithm(algorithm)) return false;
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    generateKeyPairSync(algorithm as any);
    return true;
  } catch {
    return false;
  }
}

/**
 * Generate a fresh author identity + its default derived Prüfer `TimelineBall`.
 * No fallback if the runtime cannot generate the requested key.
 */
export function generateAuthorKeyPair(
  modulus: bigint = DEFAULT_USERLAND_MODULUS,
  algorithm: SignatureAlgorithm = DEFAULT_SIGNATURE_ALGORITHM,
): AuthorKeyPair {
  parseSignatureAlgorithm(algorithm);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { publicKey, privateKey } = generateKeyPairSync(algorithm as any);
  const publicKeyDer = new Uint8Array(
    publicKey.export({ format: "der", type: "spki" }) as Buffer,
  );
  const privateKeyDer = new Uint8Array(
    privateKey.export({ format: "der", type: "pkcs8" }) as Buffer,
  );
  return {
    algorithm,
    publicKeyDer,
    privateKeyDer,
    keyId: computeAuthorKeyId(publicKeyDer, algorithm),
    defaultTimeline: deriveTimelineBallFromPubKey(publicKeyDer, { modulus }),
  };
}

/** Check persisted key material before attributing any new records to this identity. */
export function assertAuthorKeyPair(author: Pick<AuthorKeyPair, "algorithm" | "privateKeyDer" | "publicKeyDer">): void {
  const key = createPrivateKey({ key: Buffer.from(author.privateKeyDer), format: "der", type: "pkcs8" });
  if (!isSignatureAlgorithm(author.algorithm) || key.asymmetricKeyType !== author.algorithm ||
      !createPublicKey(key).export({ format: "der", type: "spki" }).equals(author.publicKeyDer)) {
    throw new Error("Witness identity algorithm or public/private key mismatch");
  }
}

/** Sign arbitrary domain-separated bytes with any supported `AuthorKeyPair` (Ed25519 / ML-DSA / SLH-DSA). */
export function signDomainBytes(
  domain: Uint8Array,
  payload: Uint8Array,
  author: Pick<AuthorKeyPair, "privateKeyDer" | "algorithm">,
): Uint8Array {
  const privKey = createPrivateKey({
    key: Buffer.from(author.privateKeyDer),
    format: "der",
    type: "pkcs8",
  });
  if (!isSignatureAlgorithm(author.algorithm) || privKey.asymmetricKeyType !== author.algorithm) {
    throw new Error("Signing key does not match the declared algorithm");
  }
  const msg = concatBytes(domain, payload);
  return new Uint8Array(sign(null, msg, privKey));
}

/** Verify arbitrary domain-separated bytes against a DER-encoded SPKI public key. */
export function verifyDomainBytes(
  domain: Uint8Array,
  payload: Uint8Array,
  authorPublicKey: Uint8Array,
  signature: Uint8Array,
  algorithm?: SignatureAlgorithm,
): boolean {
  try {
    const pubKey = createPublicKey({
      key: Buffer.from(authorPublicKey),
      format: "der",
      type: "spki",
    });
    if (!isSignatureAlgorithm(pubKey.asymmetricKeyType) ||
        (algorithm !== undefined && pubKey.asymmetricKeyType !== algorithm)) return false;
    const msg = concatBytes(domain, payload);
    return verify(null, msg, pubKey, signature);
  } catch {
    return false;
  }
}

/**
 * Deterministically derive a valid Prüfer `TimelineBall` (`gcd(r, Q) === 1n`) from an
 * author's public key and an odd modulus `Q >= 3n` (default `3^10 = 59,049`).
 * Optional `channelIndex` lets one author open multiple independent Prüfer channels.
 */
export function deriveTimelineBallFromPubKey(
  publicKeyDer: Uint8Array,
  opts: { readonly modulus?: bigint; readonly channelIndex?: number } = {},
): TimelineBall {
  const modulus = opts.modulus ?? DEFAULT_USERLAND_MODULUS;
  if (modulus < 3n || (modulus & 1n) === 0n) {
    throw new Error(`modulus must be an odd bigint >= 3 (got ${modulus})`);
  }
  const channelIndex = opts.channelIndex ?? 0;

  for (let attempt = 0; attempt < 256; attempt++) {
    const h = createHash("sha256");
    h.update("aesa:prufer-lens:v4:");
    h.update(publicKeyDer);
    h.update(`:${modulus.toString()}:${channelIndex}:${attempt}`);
    const digest = h.digest();
    let raw = 0n;
    for (let i = 0; i < digest.length; i++) {
      raw = (raw << 8n) | BigInt(digest[i]!);
    }
    const cand = raw % modulus;
    if (cand > 0n && bigintGcd(cand, modulus) === 1n) {
      return createTimelineBall(modulus, cand);
    }
  }
  return createTimelineBall(modulus, 1n);
}

/** Sign a v4 `Mint` molecule with an author keypair (zero modifications to `core/` bytes). */
export function signMint(mint: Mint, author: AuthorKeyPair): SignedEnvelope {
  const payload = serializeMint(mint);
  const sig = signDomainBytes(MINT_DOMAIN, payload, author);
  return {
    version: ENVELOPE_VERSION,
    kind: "mint",
    algorithm: author.algorithm,
    payload,
    authorPublicKey: new Uint8Array(author.publicKeyDer),
    signature: sig,
  };
}

/** Sign a v4 `Invite` handshake with an author keypair. */
export function signInvite(invite: Invite, author: AuthorKeyPair): SignedEnvelope {
  const payload = serializeInvite(invite);
  const sig = signDomainBytes(INVITE_DOMAIN, payload, author);
  return {
    version: ENVELOPE_VERSION,
    kind: "invite",
    algorithm: author.algorithm,
    payload,
    authorPublicKey: new Uint8Array(author.publicKeyDer),
    signature: sig,
  };
}

/** Sign canonical Layer-1 witness snapshot bytes with an author keypair (Ed25519 or PQ ML-DSA/SLH-DSA). */
export function signSnapshotBytes(
  canonicalSnapshotBytes: Uint8Array,
  author: AuthorKeyPair,
): SignedEnvelope {
  const sig = signDomainBytes(SNAPSHOT_DOMAIN, canonicalSnapshotBytes, author);
  return {
    version: ENVELOPE_VERSION,
    kind: "snapshot",
    algorithm: author.algorithm,
    payload: new Uint8Array(canonicalSnapshotBytes),
    authorPublicKey: new Uint8Array(author.publicKeyDer),
    signature: sig,
  };
}

function verifyEnvelopeSignature(domain: Uint8Array, env: SignedEnvelope): boolean {
  // Only the original Ed25519 envelopes predate algorithm tags.
  const algorithm = env.algorithm === undefined ? "ed25519" : env.algorithm;
  return verifyDomainBytes(domain, env.payload, env.authorPublicKey, env.signature, algorithm);
}

/** Verify a `SignedEnvelope` for canonical Layer-1 snapshot bytes. */
export function verifySnapshotEnvelope(env: SignedEnvelope): boolean {
  if (env.version !== ENVELOPE_VERSION || env.kind !== "snapshot") return false;
  return verifyEnvelopeSignature(SNAPSHOT_DOMAIN, env);
}

export type VerifiedSignedMint = {
  readonly signatureValid: boolean;
  readonly grooveConsistent: boolean;
  readonly inAuthorTimeline: boolean;
  readonly mint: Mint | null;
  readonly expectedTimeline: TimelineBall;
};

/**
 * Verify a `SignedEnvelope` for a v4 `Mint` molecule:
 *   1. Checks signature (Ed25519 / ML-DSA / SLH-DSA) over domain-separated raw v4 bytes.
 *   2. Deserializes the v4 `Mint` via `core/record` (enforcing primality, Lavaurs alphabets, etc.).
 *   3. Checks `verifyMintGroove(mint).consistent`.
 *   4. Checks whether `mint.p` lies in `expectedTimeline` (defaults to the author's derived Prüfer ball).
 */
export function verifySignedMint(
  env: SignedEnvelope,
  opts: {
    readonly timeline?: TimelineBall;
    readonly modulus?: bigint;
    readonly channelIndex?: number;
  } = {},
): VerifiedSignedMint {
  const expectedTimeline =
    opts.timeline ??
    deriveTimelineBallFromPubKey(env.authorPublicKey, {
      ...(opts.modulus !== undefined ? { modulus: opts.modulus } : {}),
      ...(opts.channelIndex !== undefined ? { channelIndex: opts.channelIndex } : {}),
    });
  assertValidTimelineBall(expectedTimeline);

  if (env.version !== ENVELOPE_VERSION || env.kind !== "mint") {
    return {
      signatureValid: false,
      grooveConsistent: false,
      inAuthorTimeline: false,
      mint: null,
      expectedTimeline,
    };
  }

  const signatureValid = verifyEnvelopeSignature(MINT_DOMAIN, env);

  let mint: Mint | null = null;
  let grooveConsistent = false;
  try {
    mint = deserializeMint(env.payload);
    grooveConsistent = verifyMintGroove(mint).consistent;
  } catch {
    mint = null;
    grooveConsistent = false;
  }

  return {
    signatureValid,
    grooveConsistent,
    inAuthorTimeline: mint !== null && inTimelineBall(mint.p, expectedTimeline),
    mint,
    expectedTimeline,
  };
}

/** Verify a `SignedEnvelope` for a v4 `Invite` and resolve it cleanly from Bob's `0`. */
export function verifySignedInvite(env: SignedEnvelope): {
  readonly signatureValid: boolean;
  readonly inGroove: boolean;
  readonly invite: Invite | null;
} {
  if (env.version !== ENVELOPE_VERSION || env.kind !== "invite") {
    return { signatureValid: false, inGroove: false, invite: null };
  }
  const signatureValid = verifyEnvelopeSignature(INVITE_DOMAIN, env);

  let invite: Invite | null = null;
  let inGroove = false;
  try {
    invite = deserializeInvite(env.payload);
    inGroove = resolveInvite(invite).inGroove;
  } catch {
    invite = null;
    inGroove = false;
  }

  return { signatureValid, inGroove, invite };
}

/**
 * Demultiplex and replay an author's authenticated Prüfer timeline from an untrusted mixed bag
 * of signed envelopes (e.g. Alice + Bob + forged spammers in the same viewport).
 */
export function replayAuthenticatedTimeline(
  envelopes: readonly SignedEnvelope[],
  authorPublicKey: Uint8Array,
  timeline: TimelineBall,
): Mint[] {
  assertValidTimelineBall(timeline);
  const validMints: Mint[] = [];
  for (const env of envelopes) {
    if (env.authorPublicKey.length !== authorPublicKey.length) continue;
    let sameKey = true;
    for (let i = 0; i < authorPublicKey.length; i++) {
      if (env.authorPublicKey[i] !== authorPublicKey[i]) {
        sameKey = false;
        break;
      }
    }
    if (!sameKey) continue;
    const res = verifySignedMint(env, { timeline });
    if (res.signatureValid && res.grooveConsistent && res.inAuthorTimeline && res.mint) {
      validMints.push(res.mint);
    }
  }
  return replayTimeline(validMints, timeline).map((e) => e.mint);
}
