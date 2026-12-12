/**
 * Blind Folder / Vault Sync Engine (`relay/sync.ts`).
 *
 * Turns any local directory (e.g. an Obsidian vault, research notes folder, or config dir)
 * into a client-side AES-256-GCM encrypted, content-addressed, witness-pinned replica
 * synced via CAR v1 deltas through a Blind Witness Relay!
 *
 * Wire invariant (strictly outside frozen `core/` v0.4):
 *   - Every synced file is packed as a compact JSON envelope:
 *       `{ schema: "aesa-vault-file-v1", relPath, deleted, mtimeMs, sha256Hex, contentBase64 }`
 *     and sealed with `sealPayload()` (`AENC` AES-256-GCM) BEFORE minting:
 *       - Small files (<= 3 KiB sealed) live directly inside an encrypted `.w1` leaf (`api.mint`).
 *       - Larger files live in encrypted Layer-1 `MediaManifest` chunks pointed to by a 36-byte
 *         `AESA` leaf pointer (`storeMediaPayload` with pre-encrypted `AENC` payload!).
 *   - The Blind Witness Relay NEVER sees filenames, folder structure, or plaintext bytes —
 *     only `AENC` ciphertext + valid `core/` v0.4 prime grooves + signed Witness DAG snapshots!
 *   - Pull from relay (`pullFromRelay`): fetches CAR v1 delta (`?since=<lastRelayHead>`), verifies
 *     every v4 wire molecule & witness signature locally, detects offline equivocations, decrypts
 *     entries with the local vault key, and materializes only newer/changed files onto disk.
 */

import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { createHash } from "node:crypto";
import { AesaNodeApi } from "../api/service.ts";
import { bytesFromWord } from "../core/codec/index.ts";
import { deserializeMint } from "../core/record/index.ts";
import {
  CAR_V1_CONTENT_TYPE,
  WitnessDagStore,
  decodeMediaLeafPointer,
  loadMediaContent,
  storeMediaPayload,
} from "../storage/index.ts";
import {
  type SealKeyMaterial,
  isEncryptedPayload,
  openPayload,
  sealPayload,
} from "../userland/crypto.ts";

export const VAULT_FILE_SCHEMA = "aesa-vault-file-v1" as const;

export type VaultFileEnvelope = {
  readonly schema: typeof VAULT_FILE_SCHEMA;
  readonly relPath: string;
  readonly deleted: boolean;
  readonly mtimeMs: number;
  readonly byteLength: number;
  readonly sha256Hex: string;
  readonly contentBase64?: string;
};

type SyncCursorState = {
  readonly version: 1;
  readonly vaultId: string;
  readonly lastPushedHeadCid: string | null;
  readonly lastPulledRelayHeadCid: string | null;
  readonly files: Record<
    string,
    {
      readonly sha256Hex: string;
      readonly mtimeMs: number;
      readonly deleted: boolean;
      readonly mintCid: string;
    }
  >;
};

export type BlindSyncOptions = {
  /** Local directory to mirror (e.g. Obsidian vault or notes directory). */
  readonly folderDir: string;
  /** Local Witness DAG store directory (defaults to `<folderDir>/.aesa-vault-store`). */
  readonly storeDir?: string;
  /** Relay base URL (e.g. `http://127.0.0.1:4202`). */
  readonly relayUrl: string;
  /** Opaque vault identifier on the relay (`^[a-zA-Z0-9_-]{4,64}$`). */
  readonly vaultId: string;
  /** Authorization header value (`L402 <mac>:<preimage>`, `XMR402 <tok>:<txid>:<proof>`, or `Bearer <admin>`). */
  readonly authHeader: string;
  /** Client-side AEAD encryption key or passphrase (NEVER leaves the client!). */
  readonly keyMaterial: SealKeyMaterial;
  /** Directory/file names to ignore (defaults skip `.git`, `.aesa-*`, `node_modules`, `.obsidian/workspace*`). */
  readonly ignoreNames?: readonly string[];
  /** Optional custom fetch implementation. */
  readonly fetchImpl?: typeof fetch;
};

export type BlindSyncCycleResult = {
  readonly vaultId: string;
  readonly scannedFiles: number;
  readonly mintedChanges: number;
  readonly pushedBlocks: number;
  readonly pulledMints: number;
  readonly restoredFiles: number;
  readonly deletedFiles: number;
  readonly equivocations: number;
  readonly localHeadCid: string | null;
  readonly relayHeadCid: string | null;
};

const DEFAULT_IGNORES = new Set([
  ".git",
  ".aesa-vault-store",
  ".aesa-store",
  ".aesa-sync-state.json",
  "node_modules",
  ".DS_Store",
]);

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function toPosixRel(rootDir: string, fullPath: string): string {
  return relative(rootDir, fullPath).split(sep).join("/");
}

function safeResolveInside(rootDir: string, relPosix: string): string {
  if (!relPosix || relPosix.startsWith("/") || relPosix.includes("..")) {
    throw new Error(`Unsafe vault relative path "${relPosix}"`);
  }
  const dest = resolve(rootDir, ...relPosix.split("/"));
  const normRoot = resolve(rootDir);
  if (dest !== normRoot && !dest.startsWith(normRoot + sep)) {
    throw new Error(`Path traversal blocked for "${relPosix}"`);
  }
  return dest;
}

export class BlindVaultSyncClient {
  readonly #folderDir: string;
  readonly #storeDir: string;
  readonly #cursorPath: string;
  readonly #relayBase: string;
  readonly #vaultId: string;
  readonly #authHeader: string;
  readonly #keyMaterial: SealKeyMaterial;
  readonly #ignores: Set<string>;
  readonly #fetchFn: typeof fetch;
  readonly #store: WitnessDagStore;
  readonly #api: AesaNodeApi;
  #cursor: SyncCursorState;
  #nextP: bigint = 1009n;

  constructor(opts: BlindSyncOptions) {
    this.#folderDir = resolve(opts.folderDir);
    mkdirSync(this.#folderDir, { recursive: true });
    this.#storeDir = resolve(opts.storeDir ?? join(this.#folderDir, ".aesa-vault-store"));
    this.#cursorPath = join(this.#storeDir, "sync-cursor.json");
    this.#relayBase = opts.relayUrl.replace(/\/+$/, "");
    this.#vaultId = opts.vaultId;
    this.#authHeader = opts.authHeader;
    this.#keyMaterial = opts.keyMaterial;
    this.#ignores = new Set([...DEFAULT_IGNORES, ...(opts.ignoreNames ?? [])]);
    this.#fetchFn = opts.fetchImpl ?? fetch;

    this.#store = new WitnessDagStore({ storeDir: this.#storeDir });
    this.#api = new AesaNodeApi(this.#store);
    this.#cursor = this.#loadCursor();
  }

  get store(): WitnessDagStore {
    return this.#store;
  }

  get api(): AesaNodeApi {
    return this.#api;
  }

  #loadCursor(): SyncCursorState {
    if (existsSync(this.#cursorPath)) {
      try {
        const parsed = JSON.parse(readFileSync(this.#cursorPath, "utf8")) as SyncCursorState;
        if (parsed && parsed.version === 1 && parsed.vaultId === this.#vaultId) {
          return parsed;
        }
      } catch {
        // reset cursor
      }
    }
    return {
      version: 1,
      vaultId: this.#vaultId,
      lastPushedHeadCid: null,
      lastPulledRelayHeadCid: null,
      files: {},
    };
  }

  #saveCursor(): void {
    mkdirSync(dirname(this.#cursorPath), { recursive: true });
    writeFileSync(this.#cursorPath, JSON.stringify(this.#cursor, null, 2), "utf8");
  }

  #scanFolder(): Map<string, { readonly bytes: Uint8Array; readonly sha256Hex: string; readonly mtimeMs: number }> {
    const out = new Map<string, { readonly bytes: Uint8Array; readonly sha256Hex: string; readonly mtimeMs: number }>();

    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        if (this.#ignores.has(name) || name.startsWith(".aesa-") || name.endsWith(".tmp")) continue;
        const full = join(dir, name);
        if (full === this.#storeDir) continue;
        const st = statSync(full);
        if (st.isDirectory()) {
          walk(full);
        } else if (st.isFile()) {
          const rel = toPosixRel(this.#folderDir, full);
          const bytes = new Uint8Array(readFileSync(full));
          out.set(rel, {
            bytes,
            sha256Hex: sha256(bytes),
            mtimeMs: Math.floor(st.mtimeMs),
          });
        }
      }
    };

    walk(this.#folderDir);
    return out;
  }

  #mintEncryptedEnvelope(env: VaultFileEnvelope): string {
    const jsonBytes = new TextEncoder().encode(JSON.stringify(env));
    const sealed = sealPayload(jsonBytes, this.#keyMaterial, { aad: this.#vaultId });

    // Inline small encrypted envelopes directly in a .w1 leaf; chunk larger ones into encrypted MediaManifest
    let minted: ReturnType<AesaNodeApi["mint"]>;
    if (sealed.length <= 2400) {
      minted = this.#api.mint({
        mode: "bytes",
        bytesBase64: Buffer.from(sealed).toString("base64"),
        pStart: this.#nextP.toString(),
      });
    } else {
      const stored = storeMediaPayload(this.#store, {
        bytes: sealed,
        mimeType: "application/vnd.aesa.aenc",
        filename: "vault-entry.aenc",
      });
      minted = this.#api.mint({
        mode: "bytes",
        bytesBase64: Buffer.from(stored.leafBytes).toString("base64"),
        pStart: this.#nextP.toString(),
      });
    }
    this.#nextP = BigInt(minted.mint.p) + 1n;
    return minted.mint.cid;
  }

  /** Scan local folder, encrypt any new/modified/deleted files, and mint them into the local DAG. */
  commitLocalChanges(): { readonly scannedFiles: number; readonly mintedChanges: number } {
    const onDisk = this.#scanFolder();
    let mintedChanges = 0;

    // 1. New or modified files
    for (const [relPath, info] of onDisk.entries()) {
      const prev = this.#cursor.files[relPath];
      if (prev && !prev.deleted && prev.sha256Hex === info.sha256Hex) continue;
      const env: VaultFileEnvelope = {
        schema: VAULT_FILE_SCHEMA,
        relPath,
        deleted: false,
        mtimeMs: info.mtimeMs,
        byteLength: info.bytes.length,
        sha256Hex: info.sha256Hex,
        contentBase64: Buffer.from(info.bytes).toString("base64"),
      };
      const mintCid = this.#mintEncryptedEnvelope(env);
      this.#cursor.files[relPath] = {
        sha256Hex: info.sha256Hex,
        mtimeMs: info.mtimeMs,
        deleted: false,
        mintCid,
      };
      mintedChanges++;
    }

    // 2. Deleted files (previously tracked, now absent)
    for (const [relPath, prev] of Object.entries(this.#cursor.files)) {
      if (prev.deleted) continue;
      if (onDisk.has(relPath)) continue;
      const now = Date.now();
      const env: VaultFileEnvelope = {
        schema: VAULT_FILE_SCHEMA,
        relPath,
        deleted: true,
        mtimeMs: now,
        byteLength: 0,
        sha256Hex: "",
      };
      const mintCid = this.#mintEncryptedEnvelope(env);
      this.#cursor.files[relPath] = {
        sha256Hex: "",
        mtimeMs: now,
        deleted: true,
        mintCid,
      };
      mintedChanges++;
    }

    if (mintedChanges > 0) this.#saveCursor();
    return { scannedFiles: onDisk.size, mintedChanges };
  }

  /** Push local CAR v1 delta to the Blind Witness Relay. */
  async pushToRelay(): Promise<{
    readonly pushedBlocks: number;
    readonly relayHeadCid: string | null;
    readonly equivocations: number;
  }> {
    const localHead = this.#store.getHeadCid();
    if (!localHead || localHead === this.#cursor.lastPushedHeadCid) {
      return {
        pushedBlocks: 0,
        relayHeadCid: this.#cursor.lastPulledRelayHeadCid,
        equivocations: 0,
      };
    }

    const car = this.#api.exportCar({
      ...(this.#cursor.lastPushedHeadCid ? { sinceHeadCid: this.#cursor.lastPushedHeadCid } : {}),
    });
    if (car.blockCount === 0) {
      return {
        pushedBlocks: 0,
        relayHeadCid: this.#cursor.lastPulledRelayHeadCid,
        equivocations: 0,
      };
    }

    const res = await this.#fetchFn(`${this.#relayBase}/v/${encodeURIComponent(this.#vaultId)}/v1/car`, {
      method: "POST",
      headers: {
        "content-type": CAR_V1_CONTENT_TYPE,
        authorization: this.#authHeader,
      },
      body: Buffer.from(car.carBytes),
    });

    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      throw new Error(`Relay CAR push failed (${res.status}): ${JSON.stringify(data)}`);
    }

    const relayHeadCid = typeof data["relayHeadCid"] === "string" ? data["relayHeadCid"] : null;
    const imported = data["imported"] as { readonly equivocations?: readonly unknown[] } | undefined;
    this.#cursor = {
      ...this.#cursor,
      lastPushedHeadCid: localHead,
    };
    this.#saveCursor();

    return {
      pushedBlocks: car.blockCount,
      relayHeadCid,
      equivocations: imported?.equivocations?.length ?? 0,
    };
  }

  /** Pull remote CAR v1 delta from the Blind Witness Relay and materialize decrypted updates to disk. */
  async pullFromRelay(): Promise<{
    readonly pulledMints: number;
    readonly restoredFiles: number;
    readonly deletedFiles: number;
    readonly equivocations: number;
    readonly relayHeadCid: string | null;
  }> {
    const qs = this.#cursor.lastPulledRelayHeadCid
      ? `?since=${encodeURIComponent(this.#cursor.lastPulledRelayHeadCid)}`
      : "";
    const res = await this.#fetchFn(
      `${this.#relayBase}/v/${encodeURIComponent(this.#vaultId)}/v1/car${qs}`,
      {
        method: "GET",
        headers: { authorization: this.#authHeader },
      },
    );
    if (!res.ok) {
      const txt = await res.text().catch(() => "");
      throw new Error(`Relay CAR pull failed (${res.status}): ${txt}`);
    }

    const relayHeadCid = res.headers.get("x-aesa-head-cid") ?? this.#cursor.lastPulledRelayHeadCid;
    const carBytes = new Uint8Array(await res.arrayBuffer());
    if (carBytes.length === 0) {
      return { pulledMints: 0, restoredFiles: 0, deletedFiles: 0, equivocations: 0, relayHeadCid };
    }

    const imported = this.#api.importCar(carBytes, {
      pinCausal: true,
      note: `Pulled blind vault delta (${this.#vaultId})`,
    });

    // Walk all stored mints to extract the latest encrypted vault envelope per relPath
    const latestByPath = new Map<string, { readonly env: VaultFileEnvelope; readonly mintCid: string }>();
    const allMints = this.#store.collectReachableMints();
    for (const rec of allMints) {
      const mint = rec.mint;
      let sealedBytes: Uint8Array | null = null;
      try {
        if (mint.place.kind === "center") continue;
        const leafRaw = bytesFromWord(mint.place.modelWord);
        const mediaPtr = decodeMediaLeafPointer(leafRaw);
        if (mediaPtr) {
          const loaded = loadMediaContent(this.#store, mediaPtr.manifestCid);
          if (loaded && isEncryptedPayload(loaded.bytes)) {
            sealedBytes = loaded.bytes;
          }
        } else if (isEncryptedPayload(leafRaw)) {
          sealedBytes = leafRaw;
        }
      } catch {
        continue;
      }
      if (!sealedBytes) continue;

      let env: VaultFileEnvelope;
      try {
        const plain = openPayload(sealedBytes, this.#keyMaterial, { aad: this.#vaultId });
        const parsed = JSON.parse(new TextDecoder().decode(plain)) as VaultFileEnvelope;
        if (!parsed || parsed.schema !== VAULT_FILE_SCHEMA || typeof parsed.relPath !== "string") {
          continue;
        }
        env = parsed;
      } catch {
        continue;
      }

      const existing = latestByPath.get(env.relPath);
      if (!existing || env.mtimeMs >= existing.env.mtimeMs) {
        latestByPath.set(env.relPath, { env, mintCid: rec.cid });
      }
    }

    let restoredFiles = 0;
    let deletedFiles = 0;

    for (const [relPath, { env, mintCid }] of latestByPath.entries()) {
      const cur = this.#cursor.files[relPath];
      if (cur && cur.mintCid === mintCid) continue;
      if (cur && cur.mtimeMs > env.mtimeMs) continue;

      const fullDest = safeResolveInside(this.#folderDir, relPath);
      if (env.deleted) {
        if (existsSync(fullDest)) {
          unlinkSync(fullDest);
          deletedFiles++;
        }
        this.#cursor.files[relPath] = {
          sha256Hex: "",
          mtimeMs: env.mtimeMs,
          deleted: true,
          mintCid,
        };
      } else if (typeof env.contentBase64 === "string") {
        const bytes = new Uint8Array(Buffer.from(env.contentBase64, "base64"));
        const existingBytes = existsSync(fullDest) ? new Uint8Array(readFileSync(fullDest)) : null;
        if (!existingBytes || sha256(existingBytes) !== env.sha256Hex) {
          mkdirSync(dirname(fullDest), { recursive: true });
          const tmp = `${fullDest}.${Date.now()}.tmp`;
          writeFileSync(tmp, bytes);
          renameSync(tmp, fullDest);
          restoredFiles++;
        }
        this.#cursor.files[relPath] = {
          sha256Hex: env.sha256Hex,
          mtimeMs: env.mtimeMs,
          deleted: false,
          mintCid,
        };
      }
    }

    this.#cursor = {
      ...this.#cursor,
      lastPulledRelayHeadCid: relayHeadCid,
      lastPushedHeadCid: this.#store.getHeadCid(),
    };
    this.#saveCursor();

    return {
      pulledMints: imported.importedMints,
      restoredFiles,
      deletedFiles,
      equivocations: imported.equivocations.length,
      relayHeadCid,
    };
  }

  /** Run one complete bidirectional sync cycle: commit local changes -> push delta -> pull remote delta. */
  async syncOnce(): Promise<BlindSyncCycleResult> {
    const local = this.commitLocalChanges();
    const pushed = await this.pushToRelay();
    const pulled = await this.pullFromRelay();
    return {
      vaultId: this.#vaultId,
      scannedFiles: local.scannedFiles,
      mintedChanges: local.mintedChanges,
      pushedBlocks: pushed.pushedBlocks,
      pulledMints: pulled.pulledMints,
      restoredFiles: pulled.restoredFiles,
      deletedFiles: pulled.deletedFiles,
      equivocations: pushed.equivocations + pulled.equivocations,
      localHeadCid: this.#store.getHeadCid(),
      relayHeadCid: pulled.relayHeadCid ?? pushed.relayHeadCid,
    };
  }
}
