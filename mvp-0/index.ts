/**
 * Embeddable Æsahættr Node SDK (`mvp-0/index.ts`).
 *
 * Single ergonomic entry point for applications built on top of Æsahættr:
 *   - `openAesaNode({ storeDir, algorithm, ... })` opens (or creates) a Layer-1 Witness DAG,
 *     wraps it in `AesaNodeApi`, and optionally starts an HTTP REST v1 / JSON-RPC 2.0 server.
 *   - Re-exports key subsystems cleanly without crossing the frozen `core/` v0.4 boundary.
 */

import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  type AesaApiServerOptions,
  AesaNodeApi,
  createAesaApiServer,
} from "./api/index.ts";
import { WitnessDagStore } from "./storage/index.ts";
import { AesaP2pNode, type AesaP2pOptions } from "./transport/index.ts";
import type { AuthorKeyPair, SignatureAlgorithm } from "./userland/index.ts";

export * as core from "./core/index.ts";
export * as storage from "./storage/index.ts";
export * as session from "./session/index.ts";
export * as userland from "./userland/index.ts";
export * as api from "./api/index.ts";
export * as numerics from "./numerics/index.ts";
export * as transport from "./transport/index.ts";
export * as relay from "./relay/index.ts";

export { AesaNodeApi, createAesaApiServer } from "./api/index.ts";
export type {
  AesaApiServerOptions,
  ApiBaseSpec,
  ApiMintSummary,
  DagBundleV1,
  DagPageV1,
  ImportBundleResult,
  RelativeMintStreamResult,
} from "./api/index.ts";
export { WitnessDagStore } from "./storage/index.ts";
export {
  BUILTIN_CUT_PROFILES,
  CUT_PROFILE_DEFAULT,
  type CutProfileV1,
  computeCutProfileCid,
  cutPayload,
} from "./userland/index.ts";

export type OpenAesaNodeOptions = {
  /** Directory for `.aesa-store/` on disk, or `null` / omitted for ephemeral in-memory mode. */
  readonly storeDir?: string | null;
  readonly algorithm?: SignatureAlgorithm;
  readonly author?: AuthorKeyPair;
  readonly defaultWorkspace?: string;
  /** Optional libp2p mesh configuration (created lazily and started via `handle.startP2p()`). */
  readonly p2p?: AesaP2pOptions;
};

export type AesaNodeHandle = {
  readonly store: WitnessDagStore;
  readonly api: AesaNodeApi;
  readonly p2p: AesaP2pNode;
  /** Start the libp2p TCP/Noise/Yamux/GossipSub mesh node. */
  readonly startP2p: () => ReturnType<AesaP2pNode["start"]>;
  /** Start a REST v1 + JSON-RPC 2.0 HTTP listener for this node (optional Bearer auth & CORS). */
  readonly listen: (
    opts?: AesaApiServerOptions & { readonly port?: number; readonly host?: string },
  ) => Promise<{
    readonly server: Server;
    readonly url: string;
    readonly port: number;
    readonly close: () => Promise<void>;
  }>;
};

/** Open an embeddable Æsahættr node (disk-backed or in-memory). */
export function openAesaNode(opts: OpenAesaNodeOptions = {}): AesaNodeHandle {
  const store = new WitnessDagStore({
    storeDir: opts.storeDir ?? null,
    ...(opts.algorithm !== undefined ? { algorithm: opts.algorithm } : {}),
    ...(opts.author !== undefined ? { author: opts.author } : {}),
    ...(opts.defaultWorkspace !== undefined ? { defaultWorkspace: opts.defaultWorkspace } : {}),
  });
  const nodeApi = new AesaNodeApi(store);
  const p2pNode = new AesaP2pNode(nodeApi, opts.p2p);

  return {
    store,
    api: nodeApi,
    p2p: p2pNode,
    startP2p: () => p2pNode.start(),
    async listen(listenOpts = {}) {
      const host = listenOpts.host ?? "127.0.0.1";
      const port = listenOpts.port ?? 0;
      const server = createAesaApiServer(nodeApi, {
        ...(listenOpts.bearerToken !== undefined ? { bearerToken: listenOpts.bearerToken } : {}),
        ...(listenOpts.corsOrigin !== undefined ? { corsOrigin: listenOpts.corsOrigin } : {}),
        getP2pStatus: listenOpts.getP2pStatus ?? (() => p2pNode.status()),
      });
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, host, () => {
          server.off("error", reject);
          resolve();
        });
      });
      const boundPort = (server.address() as AddressInfo).port;
      const url = `http://${host}:${boundPort}`;
      return {
        server,
        url,
        port: boundPort,
        close: () => new Promise<void>((resolve) => server.close(() => resolve())),
      };
    },
  };
}
