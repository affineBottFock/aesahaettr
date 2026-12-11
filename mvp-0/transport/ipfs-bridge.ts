/**
 * Kubo RPC & Trustless IPFS Gateway CAR v1 Bridge (`transport/ipfs-bridge.ts`).
 *
 * Strictly Layer-1 / outside `core/` — zero extra dependencies (uses native Node 24 `fetch`):
 *   - Push any Æsahættr Witness DAG (as standard IPLD CAR v1) to a local or remote Kubo
 *     daemon via `POST /api/v0/dag/import?pin-roots=true`.
 *   - Fetch any Witness DAG by root CID from a Kubo RPC (`POST /api/v0/dag/export?arg=<cid>`)
 *     or any trustless IPFS Gateway (`GET /ipfs/<cid>?format=car`), verify every block's
 *     CIDv1 SHA-256 multihash & witness signatures, and import/pin locally.
 */

import {
  CAR_V1_CONTENT_TYPE,
  type ImportCarV1Result,
  type WitnessDagStore,
  exportCarV1,
  importCarV1,
  isValidCidV1,
} from "../storage/index.ts";

export type IpfsPushResult = {
  readonly kuboRpcUrl: string;
  readonly roots: readonly string[];
  readonly blockCount: number;
  readonly carBytes: number;
  readonly kuboResponse: unknown;
};

export type IpfsPullResult = ImportCarV1Result & {
  readonly sourceUrl: string;
  readonly carBytes: number;
};

/**
 * Export the local `WitnessDagStore` to CAR v1 and push it into a Kubo IPFS node via
 * `/api/v0/dag/import` (`multipart/form-data`, `pin-roots=true`).
 */
export async function pushCarToKubo(
  store: WitnessDagStore,
  kuboRpcUrl: string,
  opts: {
    readonly roots?: readonly string[];
    readonly sinceHeadCid?: string | null;
    readonly includeMedia?: boolean;
    readonly pinRoots?: boolean;
    readonly bearerToken?: string;
    readonly fetchImpl?: typeof fetch;
  } = {},
): Promise<IpfsPushResult> {
  const fetchFn = opts.fetchImpl ?? fetch;
  const base = kuboRpcUrl.replace(/\/+$/, "");
  const exported = exportCarV1(store, {
    ...(opts.roots !== undefined ? { roots: opts.roots } : {}),
    ...(opts.sinceHeadCid !== undefined ? { sinceHeadCid: opts.sinceHeadCid } : {}),
    ...(opts.includeMedia !== undefined ? { includeMedia: opts.includeMedia } : {}),
  });

  if (exported.roots.length === 0) {
    throw new Error("Cannot push empty WitnessDagStore to IPFS (no root snapshot yet)");
  }

  const form = new FormData();
  const blob = new Blob([new Uint8Array(exported.carBytes)], { type: CAR_V1_CONTENT_TYPE });
  form.append("file", blob, `${exported.roots[0]}.car`);

  const pinFlag = opts.pinRoots !== false ? "true" : "false";
  const headers: Record<string, string> = {};
  if (opts.bearerToken) headers["authorization"] = `Bearer ${opts.bearerToken}`;

  const res = await fetchFn(`${base}/api/v0/dag/import?pin-roots=${pinFlag}`, {
    method: "POST",
    headers,
    body: form,
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    throw new Error(`Kubo /api/v0/dag/import failed (${res.status}): ${txt}`);
  }

  const text = await res.text();
  // Kubo returns NDJSON lines (one JSON object per imported root)
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const parsed = lines.map((line) => {
    try {
      return JSON.parse(line);
    } catch {
      return line;
    }
  });

  return {
    kuboRpcUrl: base,
    roots: exported.roots,
    blockCount: exported.blockCount,
    carBytes: exported.carBytes.length,
    kuboResponse: parsed.length === 1 ? parsed[0] : parsed,
  };
}

/**
 * Fetch a standard CAR v1 archive for `rootCid` from a trustless IPFS HTTP Gateway
 * (`/ipfs/<cid>?format=car`) OR a Kubo RPC endpoint (`/api/v0/dag/export?arg=<cid>`),
 * verify every block's CIDv1 SHA-256 multihash & witness signature, and import into `store`.
 */
export async function pullCarFromIpfs(
  store: WitnessDagStore,
  rootCid: string,
  opts: {
    readonly gatewayUrl?: string;
    readonly kuboRpcUrl?: string;
    readonly pinCausal?: boolean;
    readonly note?: string;
    readonly bearerToken?: string;
    readonly fetchImpl?: typeof fetch;
  },
): Promise<IpfsPullResult> {
  if (!isValidCidV1(rootCid)) {
    throw new Error(`Invalid CIDv1 rootCid: ${rootCid}`);
  }
  const fetchFn = opts.fetchImpl ?? fetch;
  const headers: Record<string, string> = { accept: CAR_V1_CONTENT_TYPE };
  if (opts.bearerToken) headers["authorization"] = `Bearer ${opts.bearerToken}`;

  let sourceUrl: string;
  let method: "GET" | "POST";
  if (opts.kuboRpcUrl) {
    const base = opts.kuboRpcUrl.replace(/\/+$/, "");
    sourceUrl = `${base}/api/v0/dag/export?arg=${encodeURIComponent(rootCid)}`;
    method = "POST";
  } else if (opts.gatewayUrl) {
    const base = opts.gatewayUrl.replace(/\/+$/, "");
    sourceUrl = `${base}/ipfs/${encodeURIComponent(rootCid)}?format=car`;
    method = "GET";
  } else {
    throw new Error("pullCarFromIpfs requires either `gatewayUrl` or `kuboRpcUrl`");
  }

  const res = await fetchFn(sourceUrl, { method, headers });
  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    throw new Error(`IPFS CAR fetch failed (${res.status}) from ${sourceUrl}: ${txt}`);
  }
  const carBytes = new Uint8Array(await res.arrayBuffer());
  const imported = importCarV1(store, carBytes, {
    ...(opts.pinCausal !== undefined ? { pinCausal: opts.pinCausal } : {}),
    note: opts.note ?? `Imported CAR v1 ${rootCid.slice(0, 18)}… from IPFS`,
  });

  return {
    ...imported,
    sourceUrl,
    carBytes: carBytes.length,
  };
}
