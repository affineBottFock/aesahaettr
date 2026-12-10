#!/usr/bin/env node
/**
 * Headless, scriptable `aesa` CLI for Æsahættr.
 *
 * Commands (all emit clean JSON to stdout for pipes / agents / scripts, except raw binary streams):
 *   aesa mint <text> [--p 1009] [--modulus Q --residue r] [--base B0:B1[:label]] [--store dir] [--alg ed25519|ml-dsa-65]
 *   aesa cut <text> [--profile id] [--file path] [--p 1009] [--modulus Q --residue r] [--base B0:B1[:label]] [--store dir]
 *   aesa verify <wireHex> [--modulus Q --residue r] [--store dir]
 *   aesa frame [--base B0:B1[:label]] [--maxPortals N] [--modulus Q --residue r] [--store dir]
 *   aesa query [--modulus Q --residue r] [--depth N] [--text substr] [--store dir]
 *   aesa spectrum [--store dir]
 *   aesa export [--format json|0x84] [--base B0:B1[:label]] [--subtree] [--out file] [--store dir]
 *   aesa import <bundle.json> [--no-pin] [--store dir]
 *   aesa sync <http://peer-host:port> [--token SECRET] [--store dir]
 *   aesa serve [--port 4180] [--host 127.0.0.1] [--token SECRET] [--cors '*'] [--store dir] [--alg ed25519|ml-dsa-65]
 *   aesa status [--store dir]
 */

import { readFileSync, writeFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import {
  type ApiBaseSpec,
  type DagBundleV1,
  AesaNodeApi,
  createAesaApiServer,
} from "../api/index.ts";
import { WitnessDagStore } from "../storage/index.ts";
import {
  type SignatureAlgorithm,
  encodeVaultKey,
  generateVaultKey,
} from "../userland/index.ts";

function parseArgs(argv: readonly string[]): {
  readonly positional: string[];
  readonly flags: Record<string, string | boolean>;
  readonly bases: ApiBaseSpec[];
} {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  const bases: ApiBaseSpec[] = [];

  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i]!;
    if (tok === "--base" && argv[i + 1]) {
      const spec = argv[++i]!;
      const parts = spec.split(":");
      if (parts.length < 2) throw new Error(`Invalid --base "${spec}" (expected B0:B1[:label])`);
      bases.push({
        B0: parts[0]!,
        B1: parts[1]!,
        ...(parts[2] ? { label: parts.slice(2).join(":") } : {}),
      });
    } else if (tok.startsWith("--")) {
      const key = tok.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(tok);
    }
  }
  return { positional, flags, bases };
}

function usage(): string {
  return [
    "aesa — headless Æsahættr CLI (core v0.4 / Layer-1 IPLD Witness DAG)",
    "",
    "Usage:",
    "  aesa mint <text> [--p 1009] [--modulus Q --residue r] [--base B0:B1[:label]] [--key B64|HEX | --passphrase P] [--store .aesa-store]",
    "  aesa cut <text> [--profile aesa-cut-v1-default|...] [--file path] [--base B0:B1[:label]] [--key B64|HEX | --passphrase P] [--store .aesa-store]",
    "  aesa verify <wireHex> [--modulus Q --residue r] [--key B64|HEX | --passphrase P] [--store .aesa-store]",
    "  aesa frame [--base B0:B1[:label]] [--maxPortals N] [--modulus Q --residue r] [--store .aesa-store]",
    "  aesa query [--modulus Q --residue r] [--depth N] [--maxDepth N] [--text substr] [--key B64|HEX | --passphrase P] [--limit N] [--cursor cid] [--store .aesa-store]",
    "  aesa keygen",
    "  aesa spectrum [--store .aesa-store]",
    "  aesa export [--format json|0x84] [--base B0:B1[:label]] [--subtree] [--out file] [--store .aesa-store]",
    "  aesa import <bundle.json> [--no-pin] [--store .aesa-store]",
    "  aesa sync <http://127.0.0.1:4180> [--token SECRET] [--store .aesa-store]",
    "  aesa serve [--port 4180] [--host 127.0.0.1] [--token SECRET] [--cors '*'] [--store .aesa-store] [--alg ed25519|ml-dsa-65]",
    "  aesa status [--store .aesa-store]",
  ].join("\n");
}

async function main(): Promise<void> {
  const { positional, flags, bases } = parseArgs(process.argv.slice(2));
  const cmd = positional[0];
  if (!cmd || cmd === "help" || flags["help"]) {
    console.log(usage());
    return;
  }

  const storeDir = resolve(
    typeof flags["store"] === "string"
      ? flags["store"]
      : process.env["AESA_STORE"] ?? ".aesa-store",
  );
  const alg = (typeof flags["alg"] === "string" ? flags["alg"] : "ed25519") as SignatureAlgorithm;
  const store = new WitnessDagStore({ storeDir, algorithm: alg });
  const api = new AesaNodeApi(store);

  if (cmd === "keygen") {
    const key = generateVaultKey();
    console.log(
      JSON.stringify(
        {
          algorithm: "aes-256-gcm",
          keyBase64Url: encodeVaultKey(key),
          keyHex: Buffer.from(key).toString("hex"),
        },
        null,
        2,
      ),
    );
    return;
  }

  const vaultKey =
    typeof flags["key"] === "string" ? flags["key"] : process.env["AESA_VAULT_KEY"] ?? undefined;
  const passphrase =
    typeof flags["passphrase"] === "string"
      ? flags["passphrase"]
      : process.env["AESA_PASSPHRASE"] ?? undefined;

  if (cmd === "status" || cmd === "health") {
    console.log(JSON.stringify(api.health(), null, 2));
    return;
  }

  if (cmd === "mint") {
    const text = positional.slice(1).join(" ");
    const res = api.mint({
      mode: "text",
      text,
      ...(bases.length > 0 ? { bases } : {}),
      ...(typeof flags["p"] === "string" ? { pStart: flags["p"] } : {}),
      ...(typeof flags["modulus"] === "string" ? { modulus: flags["modulus"] } : {}),
      ...(typeof flags["residue"] === "string" ? { residue: flags["residue"] } : {}),
      ...(typeof flags["note"] === "string" ? { note: flags["note"] } : {}),
      ...(vaultKey ? { encryptKey: vaultKey } : {}),
      ...(passphrase ? { passphrase } : {}),
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (cmd === "cut") {
    const filePath = typeof flags["file"] === "string" ? resolve(flags["file"]) : null;
    const text = filePath ? undefined : positional.slice(1).join(" ");
    const bytesBase64 = filePath ? readFileSync(filePath).toString("base64") : undefined;
    const res = api.mintCut({
      ...(text !== undefined ? { text } : {}),
      ...(bytesBase64 !== undefined ? { bytesBase64 } : {}),
      ...(filePath ? { filename: basename(filePath) } : {}),
      ...(typeof flags["mime"] === "string" ? { mimeType: flags["mime"] } : {}),
      ...(typeof flags["profile"] === "string" ? { profile: flags["profile"] } : {}),
      ...(bases.length > 0 ? { bases } : {}),
      ...(typeof flags["p"] === "string" ? { pStart: flags["p"] } : {}),
      ...(typeof flags["modulus"] === "string" ? { modulus: flags["modulus"] } : {}),
      ...(typeof flags["residue"] === "string" ? { residue: flags["residue"] } : {}),
      ...(typeof flags["note"] === "string" ? { note: flags["note"] } : {}),
      ...(vaultKey ? { encryptKey: vaultKey } : {}),
      ...(passphrase ? { passphrase } : {}),
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (cmd === "frame") {
    const res = api.frame({
      ...(typeof flags["workspace"] === "string" ? { workspace: flags["workspace"] } : {}),
      ...(bases.length > 0 ? { bases } : {}),
      ...(typeof flags["maxPortals"] === "string" ? { maxPortals: Number(flags["maxPortals"]) } : {}),
      ...(typeof flags["modulus"] === "string" ? { modulus: flags["modulus"] } : {}),
      ...(typeof flags["residue"] === "string" ? { residue: flags["residue"] } : {}),
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (cmd === "verify") {
    const wireHex = positional[1];
    if (!wireHex) throw new Error("Usage: aesa verify <wireHex>");
    const res = api.verify({
      wireHex,
      ...(typeof flags["modulus"] === "string" ? { modulus: flags["modulus"] } : {}),
      ...(typeof flags["residue"] === "string" ? { residue: flags["residue"] } : {}),
      ...(vaultKey ? { decryptKey: vaultKey } : {}),
      ...(passphrase ? { passphrase } : {}),
    });
    console.log(JSON.stringify(res, null, 2));
    if (!res.valid) process.exitCode = 1;
    return;
  }

  if (cmd === "query") {
    const res = api.query({
      ...(typeof flags["workspace"] === "string" ? { workspace: flags["workspace"] } : {}),
      ...(typeof flags["modulus"] === "string" ? { modulus: flags["modulus"] } : {}),
      ...(typeof flags["residue"] === "string" ? { residue: flags["residue"] } : {}),
      ...(typeof flags["depth"] === "string" ? { depth: Number(flags["depth"]) } : {}),
      ...(typeof flags["maxDepth"] === "string" ? { maxDepth: Number(flags["maxDepth"]) } : {}),
      ...(typeof flags["text"] === "string" ? { textContains: flags["text"] } : {}),
      ...(typeof flags["cursor"] === "string" ? { cursor: flags["cursor"] } : {}),
      ...(typeof flags["limit"] === "string" ? { limit: Number(flags["limit"]) } : {}),
      ...(vaultKey ? { decryptKey: vaultKey } : {}),
      ...(passphrase ? { passphrase } : {}),
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (cmd === "spectrum") {
    console.log(JSON.stringify(api.spectrum(), null, 2));
    return;
  }

  if (cmd === "export") {
    const format = typeof flags["format"] === "string" ? flags["format"].toLowerCase() : "json";
    if (format === "0x84" || format === "relative") {
      const stream = api.exportRelativeStream({
        ...(typeof flags["workspace"] === "string" ? { workspace: flags["workspace"] } : {}),
        ...(typeof flags["cid"] === "string" ? { cid: flags["cid"] } : {}),
        ...(bases.length > 0 ? { bases } : {}),
        includeSubtree: Boolean(flags["subtree"]),
        ...(typeof flags["modulus"] === "string" ? { modulus: flags["modulus"] } : {}),
        ...(typeof flags["residue"] === "string" ? { residue: flags["residue"] } : {}),
        ...(typeof flags["cursor"] === "string" ? { cursor: flags["cursor"] } : {}),
        ...(typeof flags["limit"] === "string" ? { limit: Number(flags["limit"]) } : {}),
      });
      if (typeof flags["out"] === "string") {
        writeFileSync(resolve(flags["out"]), stream.bytes);
        console.log(
          JSON.stringify(
            {
              exportedTo: resolve(flags["out"]),
              format: "0x84",
              headCid: stream.headCid,
              count: stream.count,
              totalInFrame: stream.totalInFrame,
              byteLength: stream.bytes.length,
              nextCursor: stream.nextCursor,
            },
            null,
            2,
          ),
        );
      } else {
        process.stdout.write(Buffer.from(stream.bytes));
      }
      return;
    }

    const bundle = api.exportBundle(typeof flags["cid"] === "string" ? flags["cid"] : undefined);
    const json = JSON.stringify(bundle, null, 2) + "\n";
    if (typeof flags["out"] === "string") {
      writeFileSync(resolve(flags["out"]), json, "utf8");
      console.log(
        JSON.stringify(
          {
            exportedTo: resolve(flags["out"]),
            headCid: bundle.headCid,
            snapshots: Object.keys(bundle.snapshots).length,
            mints: Object.keys(bundle.mints).length,
            mediaBlocks: Object.keys(bundle.media ?? {}).length,
          },
          null,
          2,
        ),
      );
    } else {
      process.stdout.write(json);
    }
    return;
  }

  if (cmd === "import") {
    const inFile = positional[1];
    if (!inFile) throw new Error("Usage: aesa import <bundle.json>");
    const bundle = JSON.parse(readFileSync(resolve(inFile), "utf8")) as DagBundleV1;
    const res = api.importBundle(bundle, {
      pinAsWitness: !flags["no-pin"],
    });
    console.log(JSON.stringify(res, null, 2));
    if (res.equivocations.length > 0) process.exitCode = 2;
    return;
  }

  if (cmd === "sync") {
    const peerUrl = positional[1];
    if (!peerUrl) throw new Error("Usage: aesa sync <http://peer-host:port>");
    const bearerToken =
      typeof flags["token"] === "string" ? flags["token"] : process.env["AESA_API_TOKEN"];
    const res = await api.syncPullFromPeer(peerUrl, {
      ...(bearerToken ? { bearerToken } : {}),
    });
    console.log(JSON.stringify(res, null, 2));
    if (res.equivocations.length > 0) process.exitCode = 2;
    return;
  }

  if (cmd === "serve") {
    const port = Number(typeof flags["port"] === "string" ? flags["port"] : 4180);
    const host = typeof flags["host"] === "string" ? flags["host"] : "127.0.0.1";
    const bearerToken =
      typeof flags["token"] === "string" ? flags["token"] : process.env["AESA_API_TOKEN"];
    const corsOrigin =
      typeof flags["cors"] === "string" ? flags["cors"] : process.env["AESA_CORS_ORIGIN"];
    const server = createAesaApiServer(api, {
      ...(bearerToken ? { bearerToken } : {}),
      ...(corsOrigin ? { corsOrigin } : {}),
    });
    server.listen(port, host, () => {
      const s = store.getSummary();
      console.log(
        `Æsahættr API listening at http://${host}:${port} (store=${storeDir}, key=${s.authorKeyId}, auth=${bearerToken ? "bearer" : "open"})`,
      );
    });
    return;
  }

  throw new Error(`Unknown command "${cmd}". Run "aesa --help".`);
}

main().catch((err) => {
  console.error(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
  process.exit(1);
});
