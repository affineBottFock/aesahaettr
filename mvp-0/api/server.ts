#!/usr/bin/env node
/**
 * Standalone headless Æsahættr API server (`npm run api`).
 *
 * Usage:
 *   node --experimental-strip-types api/server.ts \
 *     [--port 4180] [--host 127.0.0.1] [--store .aesa-store] \
 *     [--alg ml-dsa-87|ml-dsa-65|ml-dsa-44|slh-dsa-sha2-128s|ed25519] [--token SECRET] [--cors '*']
 */

import { resolve } from "node:path";
import { WitnessDagStore } from "../storage/index.ts";
import { parseSignatureAlgorithm } from "../userland/index.ts";
import { AesaNodeApi, createAesaApiServer } from "./service.ts";

function argVal(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  return idx !== -1 && process.argv[idx + 1] ? process.argv[idx + 1] : undefined;
}

const port = Number(argVal("--port") ?? process.env["PORT"] ?? 4180);
const host = argVal("--host") ?? process.env["AESA_HOST"] ?? "127.0.0.1";
const storeDir = resolve(argVal("--store") ?? process.env["AESA_STORE"] ?? ".aesa-store");
const alg = parseSignatureAlgorithm(process.argv.includes("--alg") ? argVal("--alg") ?? "" : undefined);
const bearerToken = argVal("--token") ?? process.env["AESA_API_TOKEN"] ?? undefined;
const corsOrigin = argVal("--cors") ?? process.env["AESA_CORS_ORIGIN"] ?? undefined;

const store = new WitnessDagStore({ storeDir, algorithm: alg });
const api = new AesaNodeApi(store);
const server = createAesaApiServer(api, {
  ...(bearerToken ? { bearerToken } : {}),
  ...(corsOrigin ? { corsOrigin } : {}),
});

server.listen(port, host, () => {
  const s = store.getSummary();
  console.log(
    `Æsahættr API (v1 REST + JSON-RPC 2.0, store=${storeDir}, key=${s.authorKeyId}, blocks=${s.totalBlocks}, auth=${bearerToken ? "bearer" : "open"}) listening at http://${host}:${port}`,
  );
});
