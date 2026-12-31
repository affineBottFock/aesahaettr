#!/usr/bin/env node
/**
 * Headless, scriptable `aesa` CLI for Æsahættr.
 *
 * Commands (all emit clean JSON to stdout for pipes / agents / scripts, except raw binary streams):
 *   aesa mint <text> [--p 1009] [--modulus Q --residue r] [--base B0:B1[:label]] [--store dir] [--alg name]
 *   aesa cut <text> [--profile id] [--file path] [--p 1009] [--modulus Q --residue r] [--base B0:B1[:label]] [--store dir]
 *   aesa verify <wireHex> [--modulus Q --residue r] [--store dir]
 *   aesa frame [--base B0:B1[:label]] [--maxPortals N] [--modulus Q --residue r] [--store dir]
 *   aesa query [--modulus Q --residue r] [--depth N] [--text substr] [--store dir]
 *   aesa spectrum [--store dir]
 *   aesa export [--format json|0x84] [--base B0:B1[:label]] [--subtree] [--out file] [--store dir]
 *   aesa import <bundle.json> [--no-pin] [--store dir]
 *   aesa sync <http://peer-host:port> [--token SECRET] [--store dir]
 *   aesa serve [--port 4180] [--host 127.0.0.1] [--token SECRET] [--cors '*'] [--store dir] [--alg name]
 *   aesa status [--store dir]
 */

import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import {
  type ApiBaseSpec,
  type DagBundleV1,
  AesaNodeApi,
  createAesaApiServer,
} from "../api/index.ts";
import { WitnessDagStore } from "../storage/index.ts";
import { pullCarFromIpfs, pushCarToKubo } from "../transport/ipfs-bridge.ts";
import {
  BlindVaultSyncClient,
  BlindWitnessRelay,
  createLightningL402Rail,
  createLocalPaymentRails,
  createMoneroXmr402Rail,
  loadOrCreateRelayRootSecret,
  type PaymentRail,
  type PaymentRailKind,
  type RelayTierId,
} from "../relay/index.ts";
import {
  DEFAULT_SIGNATURE_ALGORITHM,
  SUPPORTED_SIGNATURE_ALGORITHMS,
  parseSignatureAlgorithm,
  decodeVaultKey,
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
      if (next !== undefined && !next.startsWith("--")) {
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
    "  aesa mint <text> [--p 1009] [--modulus Q --residue r] [--base B0:B1[:label]] [--key-file path | --key B64|HEX | --passphrase P] [--store .aesa-store]",
    "  aesa cut <text> [--profile aesa-cut-v1-default|...] [--file path] [--base B0:B1[:label]] [--key-file path | --key B64|HEX | --passphrase P] [--store .aesa-store]",
    "  aesa verify <wireHex> [--modulus Q --residue r] [--key-file path | --key B64|HEX | --passphrase P] [--store .aesa-store]",
    "  aesa certify [--center B0:B1 | --text str | --cert-file path] [--base B0:B1[:label]] [--kind center|misiurewicz --period P --preperiod M --re X --im Y]",
    "  aesa frame [--base B0:B1[:label]] [--maxPortals N] [--modulus Q --residue r] [--store .aesa-store]",
    "  aesa query [--modulus Q --residue r] [--depth N] [--maxDepth N] [--text substr] [--key-file path | --key B64|HEX | --passphrase P] [--wire] [--limit N] [--cursor cid] [--store .aesa-store]",
    "  aesa keygen [--out path]",
    "  aesa spectrum [--store .aesa-store]",
    "  aesa export [--format json|0x84|car] [--base B0:B1[:label]] [--subtree] [--out file] [--store .aesa-store]",
    "  aesa import <bundle.json|witness.car> [--format car] [--no-pin] [--store .aesa-store]",
    "  aesa ipfs-push <http://127.0.0.1:5001> [--store .aesa-store]",
    "  aesa ipfs-pull <rootCid> [--gateway https://ipfs.io | --kubo http://127.0.0.1:5001] [--store .aesa-store]",
    "  aesa mesh [--listen /ip4/0.0.0.0/tcp/0] [--bootstrap <multiaddr>] [--mdns] [--min-sim 0.2] [--http-port 4180] [--store .aesa-store]",
    "  aesa sync <http://127.0.0.1:4180> [--token SECRET] [--store .aesa-store]",
    "  aesa index [--rebuild] [--source-sha256 HEX] [--profile ID] [--groove-l L --groove-cell C] [--modulus Q --residue r] [--store .aesa-store]",
    "  aesa announce <http://broker-host:port> [--endpoint URL] [--modulus Q --residue r] [--ttl 3600] [--token SECRET] [--store .aesa-store]",
    "  aesa discover <http://broker-host:port> [--top 5] [--min-sim 0.3] [--modulus Q --residue r] [--auto-sync] [--token SECRET] [--store .aesa-store]",
    "  aesa serve [--port 4180] [--host 127.0.0.1] [--token SECRET] [--cors '*'] [--store .aesa-store] [--alg name]",
    "  aesa relay [--port 4202] [--host 127.0.0.1] [--root .aesa-relay] [--monero-rpc URL] [--monero-user U --monero-pass P] [--monero-account 0] [--monero-min-conf 1] [--phoenixd-url URL --phoenixd-pass P] [--lnbits-url URL --lnbits-key K] [--mock-rails] [--admin-token SECRET] [--public-reads] [--allow-plaintext] [--cors '*']",
    "  aesa buy-pass --relay <url> --vault <id> [--rail xmr402|l402] [--tier pass-100mb] [--poll] [--interval 5000] [--timeout 1800] [--out .aesa-pass]",
    "  aesa watch <folderDir> --relay <url> --vault <id> (--auth <header> | --auth-file <path>) (--key-file path | --key B64|HEX | --passphrase P) [--interval 5000] [--once]",
    "  aesa status [--store .aesa-store]",
    `  --alg ${SUPPORTED_SIGNATURE_ALGORITHMS.join("|")} (new identities only; default ${DEFAULT_SIGNATURE_ALGORITHM})`,
  ].join("\n");
}

function readKeyFile(pathSpec: string): string {
  const fullPath = resolve(pathSpec);
  const raw = readFileSync(fullPath, "utf8").trim();
  if (!raw) throw new Error(`Key file is empty: ${fullPath}`);
  if (raw.startsWith("{")) {
    const parsed = JSON.parse(raw) as { keyBase64Url?: string; keyHex?: string };
    const val = parsed.keyBase64Url ?? parsed.keyHex;
    if (!val || typeof val !== "string") {
      throw new Error(`JSON key file missing keyBase64Url/keyHex: ${fullPath}`);
    }
    return val.trim();
  }
  return raw;
}

async function main(): Promise<void> {
  const { positional, flags, bases } = parseArgs(process.argv.slice(2));
  const cmd = positional[0];
  if (!cmd || cmd === "help" || flags["help"]) {
    console.log(usage());
    return;
  }

  if (cmd === "keygen") {
    const key = generateVaultKey();
    const keyBase64Url = encodeVaultKey(key);
    const keyHex = Buffer.from(key).toString("hex");
    if (flags["out"] === true || (typeof flags["out"] === "string" && flags["out"].trim() === "")) {
      throw new Error("Empty --out path for keygen");
    }
    if (typeof flags["out"] === "string") {
      const outPath = resolve(flags["out"]);
      mkdirSync(dirname(outPath), { recursive: true });
      writeFileSync(outPath, `${keyBase64Url}\n`, { mode: 0o600 });
      try {
        chmodSync(outPath, 0o600);
      } catch {
        // ignore chmod errors on filesystems that don't support POSIX modes
      }
      console.log(
        JSON.stringify(
          {
            algorithm: "aes-256-gcm",
            savedTo: outPath,
            mode: "0600",
          },
          null,
          2,
        ),
      );
      return;
    }
    console.log(
      JSON.stringify(
        {
          algorithm: "aes-256-gcm",
          keyBase64Url,
          keyHex,
        },
        null,
        2,
      ),
    );
    return;
  }

  const alg = parseSignatureAlgorithm(flags["alg"]);

  if (flags["key"] === true || (typeof flags["key"] === "string" && flags["key"].trim() === "")) {
    throw new Error(
      "Empty --key value (did an environment variable like \"$KEY\" expand to empty in this shell?)",
    );
  }
  if (
    flags["key-file"] === true ||
    (typeof flags["key-file"] === "string" && flags["key-file"].trim() === "")
  ) {
    throw new Error("Empty --key-file path");
  }
  const keyFilePath =
    typeof flags["key-file"] === "string"
      ? flags["key-file"]
      : process.env["AESA_VAULT_KEY_FILE"] ?? undefined;
  const vaultKey =
    typeof flags["key"] === "string"
      ? flags["key"]
      : keyFilePath
        ? readKeyFile(keyFilePath)
        : process.env["AESA_VAULT_KEY"] ?? undefined;
  const passphrase =
    typeof flags["passphrase"] === "string"
      ? flags["passphrase"]
      : process.env["AESA_PASSPHRASE"] ?? process.env["AESA_VAULT_PASSPHRASE"] ?? undefined;

  if (cmd === "relay") {
    const port = Number(typeof flags["port"] === "string" ? flags["port"] : 4202);
    const host = typeof flags["host"] === "string" ? flags["host"] : "127.0.0.1";
    const rootDir = resolve(
      typeof flags["root"] === "string" ? flags["root"] : process.env["AESA_RELAY_ROOT"] ?? ".aesa-relay",
    );
    const adminToken =
      typeof flags["admin-token"] === "string"
        ? flags["admin-token"]
        : process.env["AESA_RELAY_ADMIN_TOKEN"];
    const corsOrigin =
      typeof flags["cors"] === "string" ? flags["cors"] : process.env["AESA_CORS_ORIGIN"];
    const moneroRpcUrl =
      typeof flags["monero-rpc"] === "string"
        ? flags["monero-rpc"]
        : process.env["AESA_MONERO_RPC_URL"];
    const moneroUser =
      typeof flags["monero-user"] === "string"
        ? flags["monero-user"]
        : process.env["AESA_MONERO_RPC_USER"];
    const moneroPass =
      typeof flags["monero-pass"] === "string"
        ? flags["monero-pass"]
        : process.env["AESA_MONERO_RPC_PASS"];
    const moneroAccount = Number(
      typeof flags["monero-account"] === "string"
        ? flags["monero-account"]
        : process.env["AESA_MONERO_ACCOUNT"] ?? 0,
    );
    const moneroMinConf = Number(
      typeof flags["monero-min-conf"] === "string"
        ? flags["monero-min-conf"]
        : process.env["AESA_MONERO_MIN_CONF"] ?? 1,
    );
    const phoenixdUrl =
      typeof flags["phoenixd-url"] === "string"
        ? flags["phoenixd-url"]
        : process.env["AESA_PHOENIXD_URL"];
    const phoenixdPass =
      typeof flags["phoenixd-pass"] === "string"
        ? flags["phoenixd-pass"]
        : process.env["AESA_PHOENIXD_PASS"];
    const lnbitsUrl =
      typeof flags["lnbits-url"] === "string"
        ? flags["lnbits-url"]
        : process.env["AESA_LNBITS_URL"];
    const lnbitsKey =
      typeof flags["lnbits-key"] === "string"
        ? flags["lnbits-key"]
        : process.env["AESA_LNBITS_INVOICE_KEY"];

    const rootSecret = loadOrCreateRelayRootSecret(rootDir);
    const rails: PaymentRail[] = [];
    const railLabels: string[] = [];

    if (moneroRpcUrl) {
      const live = createMoneroXmr402Rail({
        rootSecret,
        rpc: {
          url: moneroRpcUrl,
          ...(moneroUser !== undefined ? { username: moneroUser } : {}),
          ...(moneroPass !== undefined ? { password: moneroPass } : {}),
        },
        accountIndex: moneroAccount,
        minConfirmations: moneroMinConf,
      });
      // Sanity-ping view-only monero-wallet-rpc on boot so misconfigurations fail loud and early
      const ver = await live.rpc.getVersion();
      const height = await live.rpc.getHeight();
      rails.push(live.rail);
      railLabels.push(`xmr402(live rpc v${ver.version}, height=${height}, minConf=${live.minConfirmations})`);
    }

    if (phoenixdUrl && lnbitsUrl) {
      throw new Error("Configure only one live Lightning backend at a time (either phoenixd OR lnbits)");
    }

    if (phoenixdUrl) {
      if (!phoenixdPass) {
        throw new Error("phoenixd backend requires --phoenixd-pass or AESA_PHOENIXD_PASS");
      }
      const liveLn = createLightningL402Rail({
        backend: "phoenixd",
        rootSecret,
        phoenixd: { url: phoenixdUrl, password: phoenixdPass },
      });
      const info = await liveLn.client.getInfo();
      rails.push(liveLn.rail);
      railLabels.push(`l402(live ${info.label})`);
    } else if (lnbitsUrl) {
      if (!lnbitsKey) {
        throw new Error("LNbits backend requires --lnbits-key or AESA_LNBITS_INVOICE_KEY");
      }
      const liveLn = createLightningL402Rail({
        backend: "lnbits",
        rootSecret,
        lnbits: { url: lnbitsUrl, invoiceKey: lnbitsKey },
      });
      const info = await liveLn.client.getInfo();
      rails.push(liveLn.rail);
      railLabels.push(`l402(live ${info.label})`);
    }

    if (rails.length === 0 || Boolean(flags["mock-rails"])) {
      const mock = createLocalPaymentRails(rootSecret);
      if (!rails.some((r) => r.kind === "l402")) {
        rails.push(mock.l402);
        railLabels.push("l402(mock)");
      }
      if (!rails.some((r) => r.kind === "xmr402")) {
        rails.push(mock.xmr402);
        railLabels.push("xmr402(mock)");
      }
    }

    const relay = new BlindWitnessRelay({
      rootDir,
      rootSecret,
      rails,
      requireEncryptedPayloads: !Boolean(flags["allow-plaintext"]),
      publicReads: Boolean(flags["public-reads"]),
      algorithm: alg,
      ...(adminToken ? { adminToken } : {}),
      ...(corsOrigin ? { corsOrigin } : {}),
    });
    const server = relay.createServer();
    server.listen(port, host, () => {
      console.log(
        `Æsahættr Blind Witness Relay listening at http://${host}:${port} (root=${rootDir}, blind=${!Boolean(flags["allow-plaintext"])}, rails=${railLabels.join(",")})`,
      );
    });
    return;
  }

  if (cmd === "buy-pass") {
    const relayUrl =
      (typeof flags["relay"] === "string" ? flags["relay"] : process.env["AESA_RELAY_URL"])?.replace(/\/+$/, "");
    const vaultId = typeof flags["vault"] === "string" ? flags["vault"] : process.env["AESA_VAULT_ID"];
    const tierId = (typeof flags["tier"] === "string" ? flags["tier"] : "pass-100mb") as RelayTierId;
    const railFlag = typeof flags["rail"] === "string" ? flags["rail"].toLowerCase() : "xmr402";
    if (railFlag !== "xmr402" && railFlag !== "l402") {
      throw new Error(`Unsupported --rail "${railFlag}" (expected xmr402 or l402)`);
    }
    const rail: PaymentRailKind = railFlag;
    const poll = Boolean(flags["poll"]);
    const outPath = typeof flags["out"] === "string" ? resolve(flags["out"]) : null;
    const intervalMs = Math.max(
      1000,
      Number(typeof flags["interval"] === "string" ? flags["interval"] : rail === "l402" ? 2000 : 5000),
    );
    const timeoutSec = Math.max(
      10,
      Number(typeof flags["timeout"] === "string" ? flags["timeout"] : 1800),
    );

    if (!relayUrl || !vaultId) {
      throw new Error(
        "Usage: aesa buy-pass --relay <url> --vault <id> [--rail xmr402|l402] [--tier pass-10mb|pass-100mb|pass-1gb] [--poll] [--out .aesa-pass]",
      );
    }

    const chalRes = await fetch(`${relayUrl}/relay/challenge`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ vaultId, rail, tierId }),
    });
    if (!chalRes.ok) {
      throw new Error(`Challenge request failed (HTTP ${chalRes.status}): ${await chalRes.text()}`);
    }
    const chal = (await chalRes.json()) as {
      rail: PaymentRailKind;
      challengeId: string;
      macaroon: string;
      tier: { priceSats?: number; label?: string };
      // XMR402
      subaddress?: string;
      amountPiconero?: string;
      amountXmr?: string;
      moneroUri?: string;
      // L402
      invoice?: string;
      paymentHash?: string;
      expiresAt: string;
    };

    console.error(`\n[${rail}] Blind Witness Relay Pass Challenge`);
    console.error(`  Vault ID    : ${vaultId}`);
    console.error(`  Tier        : ${tierId}`);
    if (rail === "l402") {
      console.error(`  Amount      : ${chal.tier?.priceSats ?? "?"} sats`);
      console.error(`  BOLT11      : ${chal.invoice ?? "(missing)"}`);
      if (chal.paymentHash) console.error(`  PaymentHash : ${chal.paymentHash}`);
    } else {
      console.error(`  Amount      : ${chal.amountXmr ?? chal.amountPiconero} XMR (${chal.amountPiconero} piconero)`);
      console.error(`  Subaddress  : ${chal.subaddress ?? "(missing)"}`);
      if (chal.moneroUri) console.error(`  Monero URI  : ${chal.moneroUri}`);
    }
    console.error(`  Expires At  : ${chal.expiresAt}\n`);

    if (!poll) {
      console.log(JSON.stringify(chal, null, 2));
      return;
    }

    console.error(
      `[${rail}] Waiting for ${rail === "l402" ? "Lightning" : "Monero"} payment (polling every ${(intervalMs / 1000).toFixed(1)}s)...`,
    );
    const deadline = Date.now() + timeoutSec * 1000;
    while (Date.now() < deadline) {
      const claimRes = await fetch(`${relayUrl}/relay/claim`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: chal.macaroon }),
      });
      const claimJson = (await claimRes.json()) as {
        paid?: boolean;
        rail?: string;
        authorization?: string;
        token?: string;
        txid?: string;
        paymentHash?: string;
        confirmations?: number;
        minConfirmations?: number;
        receivedPiconero?: string;
        receivedSats?: number;
        requiredSats?: number;
        reason?: string;
        error?: string;
      };
      if (claimRes.status === 200 && claimJson.paid && claimJson.authorization) {
        if (outPath) {
          mkdirSync(dirname(outPath), { recursive: true });
          writeFileSync(outPath, `${claimJson.authorization}\n`, { encoding: "utf8", mode: 0o600 });
          try {
            chmodSync(outPath, 0o600);
          } catch {
            // non-POSIX
          }
          console.error(`[${rail}] Payment confirmed! Saved Bearer pass (0600) -> ${outPath}`);
        } else {
          console.error(`[${rail}] Payment confirmed!`);
        }
        console.log(JSON.stringify(claimJson, null, 2));
        return;
      }
      if (claimRes.status !== 202) {
        throw new Error(`Claim failed (HTTP ${claimRes.status}): ${claimJson.error ?? claimJson.reason ?? "unknown"}`);
      }
      if (rail === "l402") {
        console.error(
          `[l402] Pending: ${claimJson.reason ?? "waiting"} (received=${claimJson.receivedSats ?? 0}/${claimJson.requiredSats ?? "?"} sats)`,
        );
      } else {
        console.error(
          `[xmr402] Pending: ${claimJson.reason ?? "waiting"} (received=${claimJson.receivedPiconero ?? "0"}, conf=${claimJson.confirmations ?? 0}/${claimJson.minConfirmations ?? 1})`,
        );
      }
      await new Promise((r) => setTimeout(r, intervalMs));
    }
    throw new Error(`Timed out after ${timeoutSec}s waiting for ${rail === "l402" ? "Lightning" : "Monero"} payment confirmation`);
  }

  if (cmd === "watch") {
    const folderDir = positional[1];
    const relayUrl = typeof flags["relay"] === "string" ? flags["relay"] : process.env["AESA_RELAY_URL"];
    const vaultId = typeof flags["vault"] === "string" ? flags["vault"] : process.env["AESA_VAULT_ID"];
    const authFile = typeof flags["auth-file"] === "string" ? flags["auth-file"] : process.env["AESA_RELAY_AUTH_FILE"];
    const authHeader =
      typeof flags["auth"] === "string"
        ? flags["auth"]
        : authFile
          ? readFileSync(resolve(authFile), "utf8").trim()
          : process.env["AESA_RELAY_AUTH"];

    if (!folderDir || !relayUrl || !vaultId || !authHeader || (!vaultKey && !passphrase)) {
      throw new Error(
        "Usage: aesa watch <folderDir> --relay <url> --vault <id> (--auth <header> | --auth-file <path>) (--key-file path | --key B64|HEX | --passphrase P) [--interval 5000] [--once]",
      );
    }
    const keyMaterial = vaultKey ? { key: decodeVaultKey(vaultKey) } : { passphrase: passphrase! };
    const client = new BlindVaultSyncClient({
      folderDir: resolve(folderDir),
      ...(typeof flags["store"] === "string" ? { storeDir: resolve(flags["store"]) } : {}),
      relayUrl,
      vaultId,
      authHeader,
      keyMaterial,
    });

    const runCycle = async () => {
      const res = await client.syncOnce();
      console.log(JSON.stringify(res));
      return res;
    };

    await runCycle();
    if (flags["once"]) return;

    const intervalMs = Math.max(1000, Number(typeof flags["interval"] === "string" ? flags["interval"] : 5000));
    setInterval(() => {
      runCycle().catch((err) => {
        console.error(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
      });
    }, intervalMs);
    return;
  }

  const storeDir = resolve(
    typeof flags["store"] === "string"
      ? flags["store"]
      : process.env["AESA_STORE"] ?? ".aesa-store",
  );
  const store = new WitnessDagStore({ storeDir, algorithm: alg });
  const api = new AesaNodeApi(store);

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
      ...(flags["wire"] === true || flags["include-wire"] === true ? { includeWire: true } : {}),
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
    if (format === "car" || format === "carv1") {
      const exported = api.exportCar({
        ...(typeof flags["cid"] === "string" ? { roots: [flags["cid"]] } : {}),
        ...(typeof flags["since"] === "string" ? { sinceHeadCid: flags["since"] } : {}),
        includeMedia: !flags["no-media"],
      });
      if (typeof flags["out"] === "string") {
        writeFileSync(resolve(flags["out"]), exported.carBytes);
        console.log(
          JSON.stringify(
            {
              exportedTo: resolve(flags["out"]),
              format: "car-v1",
              roots: exported.roots,
              blockCount: exported.blockCount,
              byteLength: exported.carBytes.length,
            },
            null,
            2,
          ),
        );
      } else {
        process.stdout.write(Buffer.from(exported.carBytes));
      }
      return;
    }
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
    if (!inFile) throw new Error("Usage: aesa import <bundle.json|witness.car>");
    const absPath = resolve(inFile);
    const fmt = typeof flags["format"] === "string" ? flags["format"].toLowerCase() : "";
    if (fmt === "car" || fmt === "carv1" || absPath.toLowerCase().endsWith(".car")) {
      const bytes = new Uint8Array(readFileSync(absPath));
      const res = api.importCar(bytes, { pinCausal: !flags["no-pin"] });
      console.log(JSON.stringify(res, null, 2));
      if (res.equivocations.length > 0) process.exitCode = 2;
      return;
    }
    const bundle = JSON.parse(readFileSync(absPath, "utf8")) as DagBundleV1;
    const res = api.importBundle(bundle, {
      pinAsWitness: !flags["no-pin"],
    });
    console.log(JSON.stringify(res, null, 2));
    if (res.equivocations.length > 0) process.exitCode = 2;
    return;
  }

  if (cmd === "ipfs-push") {
    const kuboUrl = positional[1] ?? "http://127.0.0.1:5001";
    const bearerToken =
      typeof flags["token"] === "string" ? flags["token"] : process.env["AESA_API_TOKEN"];
    const res = await pushCarToKubo(store, kuboUrl, {
      ...(bearerToken ? { bearerToken } : {}),
      includeMedia: !flags["no-media"],
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (cmd === "ipfs-pull") {
    const rootCid = positional[1];
    if (!rootCid) throw new Error("Usage: aesa ipfs-pull <rootCid> [--gateway URL | --kubo URL]");
    const gatewayUrl = typeof flags["gateway"] === "string" ? flags["gateway"] : undefined;
    const kuboRpcUrl = typeof flags["kubo"] === "string" ? flags["kubo"] : undefined;
    const res = await pullCarFromIpfs(store, rootCid, {
      ...(gatewayUrl ? { gatewayUrl } : {}),
      ...(kuboRpcUrl ? { kuboRpcUrl } : {}),
      ...(!gatewayUrl && !kuboRpcUrl ? { gatewayUrl: "https://ipfs.io" } : {}),
      pinCausal: !flags["no-pin"],
    });
    api.indexer.syncFromStore(store);
    console.log(JSON.stringify(res, null, 2));
    if (res.equivocations.length > 0) process.exitCode = 2;
    return;
  }

  if (cmd === "mesh") {
    const listenRaw = typeof flags["listen"] === "string" ? flags["listen"] : "/ip4/0.0.0.0/tcp/0";
    const listenAddrs = listenRaw.split(",").map((s) => s.trim()).filter(Boolean);
    const bootstrapAddrs =
      typeof flags["bootstrap"] === "string"
        ? flags["bootstrap"].split(",").map((s) => s.trim()).filter(Boolean)
        : [];
    const pruferTopics =
      flags["modulus"] !== undefined && flags["residue"] !== undefined
        ? [{ modulus: String(flags["modulus"]), residue: String(flags["residue"]) }]
        : [];
    const { AesaP2pNode } = await import("../transport/libp2p-node.ts");
    const p2p = new AesaP2pNode(api, {
      listenAddrs,
      bootstrapAddrs,
      enableMdns: Boolean(flags["mdns"]),
      minSimilarity: flags["min-sim"] !== undefined ? Number(flags["min-sim"]) : 0,
      pruferTopics,
      announceIntervalMs: flags["announce-ms"] !== undefined ? Number(flags["announce-ms"]) : 15_000,
    });
    const st = await p2p.start();
    if (store.getHeadCid()) {
      await p2p.publishBeacon().catch(() => {});
    }
    let httpUrl: string | null = null;
    if (flags["http-port"] !== undefined) {
      const port = Number(flags["http-port"]);
      const host = typeof flags["host"] === "string" ? flags["host"] : "127.0.0.1";
      const srv = createAesaApiServer(api, { getP2pStatus: () => p2p.status() });
      await new Promise<void>((resP) => srv.listen(port, host, () => resP()));
      httpUrl = `http://${host}:${port}`;
    }
    console.log(JSON.stringify({ mesh: st, httpUrl, store: storeDir }, null, 2));
    p2p.onSync(({ beacon, result }) => {
      console.error(
        `[aesa-mesh] synced ${result.importedMints} mints from ${beacon.authorKeyId} (head=${beacon.headCid.slice(0, 18)}…)`,
      );
    });
    p2p.onEquivocation((proof) => {
      console.error(
        `[aesa-mesh] EQUIVOCATION DETECTED author=${proof.authorKeyId} headA=${proof.headA.slice(0, 16)} headB=${proof.headB.slice(0, 16)}`,
      );
    });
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

  if (cmd === "index") {
    if (flags["rebuild"]) {
      console.log(JSON.stringify({ rebuilt: true, ...api.indexRebuild() }, null, 2));
      return;
    }
    const res = api.indexLookup({
      ...(typeof flags["source-sha256"] === "string" ? { sourceSha256: flags["source-sha256"] } : {}),
      ...(typeof flags["profile"] === "string" ? { profile: flags["profile"] } : {}),
      ...(flags["groove-l"] !== undefined ? { grooveL: Number(flags["groove-l"]) } : {}),
      ...(flags["groove-cell"] !== undefined ? { grooveCell: Number(flags["groove-cell"]) } : {}),
      ...(flags["modulus"] !== undefined ? { modulus: String(flags["modulus"]) } : {}),
      ...(flags["residue"] !== undefined ? { residue: String(flags["residue"]) } : {}),
      ...(flags["limit"] !== undefined ? { limit: Number(flags["limit"]) } : {}),
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (cmd === "announce") {
    const brokerUrl = positional[1];
    if (!brokerUrl) throw new Error("Usage: aesa announce <http://broker-host:port> [--endpoint URL]");
    const bearerToken =
      typeof flags["token"] === "string" ? flags["token"] : process.env["AESA_API_TOKEN"];
    const endpoints =
      typeof flags["endpoint"] === "string"
        ? flags["endpoint"].split(",").map((s) => s.trim()).filter(Boolean)
        : [];
    const pruferHints =
      flags["modulus"] !== undefined && flags["residue"] !== undefined
        ? [{ modulus: String(flags["modulus"]), residue: String(flags["residue"]) }]
        : [];
    const res = await api.announceToBroker(brokerUrl, {
      endpoints,
      pruferHints,
      ...(flags["ttl"] !== undefined ? { ttlSec: Number(flags["ttl"]) } : {}),
      ...(bearerToken ? { bearerToken } : {}),
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (cmd === "discover") {
    const brokerUrl = positional[1];
    if (!brokerUrl) throw new Error("Usage: aesa discover <http://broker-host:port> [--auto-sync]");
    const bearerToken =
      typeof flags["token"] === "string" ? flags["token"] : process.env["AESA_API_TOKEN"];
    const res = await api.discoverFromBroker(brokerUrl, {
      ...(flags["top"] !== undefined ? { topK: Number(flags["top"]) } : {}),
      ...(flags["min-sim"] !== undefined ? { minSimilarity: Number(flags["min-sim"]) } : {}),
      ...(flags["modulus"] !== undefined ? { modulus: String(flags["modulus"]) } : {}),
      ...(flags["residue"] !== undefined ? { residue: String(flags["residue"]) } : {}),
      ...(flags["require-prufer"] ? { requirePruferCompatible: true } : {}),
      autoSync: Boolean(flags["auto-sync"]),
      ...(bearerToken ? { bearerToken, peerBearerToken: bearerToken } : {}),
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (cmd === "certify") {
    if (typeof flags["cert-file"] === "string") {
      const cert = JSON.parse(readFileSync(resolve(flags["cert-file"]), "utf8"));
      const res = api.certifyLandmark({ certificate: cert });
      console.log(JSON.stringify(res, null, 2));
      if (!res.ok) process.exitCode = 1;
      return;
    }
    if (typeof flags["center"] === "string") {
      const parts = flags["center"].split(":");
      if (parts.length < 2) throw new Error("Invalid --center (expected B0:B1)");
      const res = api.certifyLandmark({ center: { B0: parts[0]!, B1: parts[1]! } });
      console.log(JSON.stringify(res, null, 2));
      if (!res.ok) process.exitCode = 1;
      return;
    }
    if (typeof flags["kind"] === "string") {
      const kind = flags["kind"] as "center" | "misiurewicz";
      const period = Number(flags["period"]);
      const preperiod =
        flags["preperiod"] !== undefined ? Number(flags["preperiod"]) : undefined;
      const re = Number(flags["re"] ?? 0);
      const im = Number(flags["im"] ?? 0);
      const res = api.certifyLandmark({
        kind,
        period,
        ...(preperiod !== undefined ? { preperiod } : {}),
        guess: { re, im },
      });
      console.log(JSON.stringify(res, null, 2));
      if (!res.ok) process.exitCode = 1;
      return;
    }
    const text =
      typeof flags["text"] === "string" ? flags["text"] : positional[1];
    if (text === undefined) {
      throw new Error("Usage: aesa certify [--center B0:B1 | --text str | --cert-file path]");
    }
    const res = api.certifyLandmark({
      text,
      ...(bases.length > 0 ? { bases } : {}),
    });
    console.log(JSON.stringify(res, null, 2));
    if (!res.ok) process.exitCode = 1;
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
