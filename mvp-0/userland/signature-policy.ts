/** Shared wire conventions. No Node imports: the browser worker uses these too. */
export const SUPPORTED_SIGNATURE_ALGORITHMS = [
  "ml-dsa-87", "ml-dsa-65", "ml-dsa-44", "slh-dsa-sha2-128s", "ed25519",
] as const;
export type SignatureAlgorithm = (typeof SUPPORTED_SIGNATURE_ALGORITHMS)[number];
export const DEFAULT_SIGNATURE_ALGORITHM = "ml-dsa-87" satisfies SignatureAlgorithm;
export const WITNESS_SNAPSHOT_DOMAIN = "aesa:l1:witness-snapshot:v1:";

export function isSignatureAlgorithm(value: unknown): value is SignatureAlgorithm {
  return SUPPORTED_SIGNATURE_ALGORITHMS.some((name) => name === value);
}

export function parseSignatureAlgorithm(value: unknown = DEFAULT_SIGNATURE_ALGORITHM): SignatureAlgorithm {
  if (!isSignatureAlgorithm(value)) {
    throw new Error(`Expected signature algorithm: ${SUPPORTED_SIGNATURE_ALGORITHMS.join(" | ")}`);
  }
  return value;
}

/** Input to SHA-256 for the existing short witness ID, not a trust anchor. */
export function authorKeyIdBytes(algorithm: SignatureAlgorithm, spki: Uint8Array): Uint8Array {
  const prefix = new TextEncoder().encode(`aesa:key:${algorithm}:`);
  const bytes = new Uint8Array(prefix.length + spki.length);
  bytes.set(prefix);
  bytes.set(spki, prefix.length);
  return bytes;
}
