#!/usr/bin/env node
/**
 * Standalone headless Æsahættr API server (`npm run api`).
 *
 * Usage:
 *   node --experimental-strip-types api/server.ts [--port 4180] [--store .aesa-store] [--alg ed25519|ml-dsa-65]
 */

import { resolve } from "node:path";
import { WitnessDagStore } from "../storage/index.ts";
import type { SignatureAlgorithm } from "../userland/index.ts";
import { AesaNodeApi, createAesaApiServer } from "./service.ts";

function argVal(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  return idx !== -1 && process.argv[idx + 1] ? process.argv[idx + 1] : undefined;
}

const port = Number(argVal("--port") ?? process.env["PORT"] ?? 4180);
const storeDir = resolve(argVal("--store") ?? process.env["AESA_STORE"] ?? ".aesa-store");
const alg = (argVal("--alg") ?? "ed25519") as SignatureAlgorithm;

const store = new WitnessDagStore({ storeDir, algorithm: alg });
const api = new AesaNodeApi(store);
const server = createAesaApiServer(api);

server.listen(port, "127.0.0.1", () => {
  const s = store.getSummary();
  console.log(
    `Æsahættr API (v1 REST + JSON-RPC 2.0, store=${storeDir}, key=${s.authorKeyId}, blocks=${s.totalBlocks}) listening at http://127.0.0.1:${port}`,
  );
});
