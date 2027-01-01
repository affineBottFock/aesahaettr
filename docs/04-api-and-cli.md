# 04 — Machine-Friendly API, SDK & Headless CLI Reference

*Implemented in `mvp-0/index.ts`, `mvp-0/api/service.ts`, `mvp-0/api/server.ts`, `mvp-0/session/bounds.ts`, and `mvp-0/cli/aesa.ts`.*

**Transport & security guardrails:** `api`, `relay`, and `view` bind to `127.0.0.1` by default, with optional `--host` (or `AESA_HOST`), `--token` (or `AESA_API_TOKEN`, timing-safe `Authorization: Bearer` enforcement on `/v1/*`), `--cors` (or `AESA_CORS_ORIGIN`), automatic `br`/`gzip` HTTP response compression (`Accept-Encoding` negotiation with `Vary: Accept-Encoding`), bounded request/page caps (`session/bounds.ts`), strict SSRF URL guards, standard IPLD CAR v1 (`application/vnd.ipld.car`), Kubo/IPFS gateway bridge, and live libp2p GossipSub mesh (`aesa mesh`). Node signing keys live under `.aesa-store/`.

---

## 1. REST v1, `0x84` Streams & JSON-RPC 2.0 Server

Start a headless node backed by any `.aesa-store` directory:

```bash
cd mvp-0
npm run api -- --port 4180 --store .aesa-store --token "$AESA_API_TOKEN"
```

New stores default to `ml-dsa-87` (FIPS 204). Use a current Node 24 release with native ML-DSA support. `--alg` selects a key **only when creating an identity**. Check `aesa status --store .aesa-store` for the actual algorithm. To migrate, start a separate store, authenticate its new public key with peers and retain the old store for history. A new workspace in the same store is not a key rotation. Protect `identity.json`: it contains the unencrypted private key. New files use mode `0600` on POSIX; check permissions on older stores.

### REST v1 Endpoints

| Method & Path | Description |
| --- | --- |
| `GET /v1/health` | Node health, API/core versions, active store summary & author key ID (always open for liveness probes) |
| `POST /v1/mint` | Mint `text`, `bytes` (base64), or Lavaurs `center` into DAG (+ optional `encryptKey` / `passphrase`) & cut signed `mint-close` snapshot |
| `POST /v1/mint/cut` | Deterministically cut & batch-mint payloads under any `CutProfile` v1 (`token`, `grapheme`, `grapheme-branching`, `explode`, `line`, `atom`, `media`) with optional AEAD encryption |
| `GET /v1/cut-profiles` | List all built-in `CutProfile` v1 definitions and their canonical `cutProfileCid`s |
| `POST /v1/verify` | Verify raw v4 `wireHex` or `wireBase64` (+ optional Prüfer `modulus`/`residue` check, local media lookup & optional decryption) |
| `POST /v1/certify` | Rigorously certify any Lavaurs center, Misiurewicz word, or existing `KrawczykCertificate` via directed-rounding interval arithmetic |
| `GET /v1/index/lookup` | Query the disposable cross-profile / groove / Prüfer sidecar index (`?sourceSha256=&profile=&grooveL=&grooveCell=&modulus=&residue=`) |
| `POST /v1/index/rebuild` | Wipe and rebuild the disposable cross-profile sidecar index from the authoritative IPLD DAG |
| `POST /v1/broker/announce` | Verify and ingest a signed zero-plaintext `SpectralBeacon` into the local zero-trust broker |
| `GET /v1/broker/peers` | List active verified peer beacons and any beacon-level divergence alerts |
| `POST /v1/broker/match` | Rank active broker peers in $O(N)$ by compact DFT wave similarity + optional Prüfer CRT compatibility |
| `GET /v1/p2p/status` | Live libp2p mesh status (PeerId, bound multiaddrs, connected peers, subscribed GossipSub topics, CAR sync & equivocation counters) |
| `GET /v1/frame` | Bounded cursor-paginated frame projection (`?bases=&maxPortals=&limit=&cursor=&modulus=&residue=`) returning active mints + `ProjectionPlan` child portals |
| `GET /v1/query` | Bounded cursor-paginated compact mint query (`?modulus=&residue=&depth=&maxDepth=&kind=&text=&workspace=&includeWire=&limit=&cursor=`); deduplicates deep container paths via `baseTable` / `baseRef` and omits null/false defaults |
| `GET /v1/media/:cid` | Serve verified reassembled `AESA` media payload bytes with immutable `Cache-Control` and `ETag` headers |
| `GET /v1/spectrum` | Return latest `SpectralDigest` wave header for $O(1)$ gossip comparison |
| `GET /v1/snapshots` | List causal `WitnessSnapshot` history (`prevCIDs`, `mintCIDs`, `spectrum`, `witnessSig`) |
| `GET /v1/equivocations` | List any cryptographically proven offline forks across all witnessed authors |
| `GET /v1/export` | Export bounded `aesa-dag-bundle-v1` (`?since=`), high-density `0x84` anchor-relative wire stream (`?format=0x84`), or standard IPLD **CAR v1** (`?format=car`, `application/vnd.ipld.car`) |
| `POST /v1/import` | Verify & absorb JSON bundle OR standard IPLD **CAR v1** (`Content-Type: application/vnd.ipld.car`), causally pin `headCid`, and return any `equivocations` |
| `POST /v1/sync/pull` | Probe remote peer's `/v1/spectrum`, skip if head unchanged (0 pages), otherwise pull incremental `/v1/export?since=` pages, verify, pin causally, and report resonance + forks |
| `POST /v1/rpc` | Standard JSON-RPC 2.0 dispatch (`aesa.health`, `aesa.mint`, `aesa.mintCut`, `aesa.cutProfiles`, `aesa.verify`, `aesa.certify`, `aesa.indexLookup`, `aesa.indexRebuild`, `aesa.brokerAnnounce`, `aesa.brokerPeers`, `aesa.brokerMatch`, `aesa.frame`, `aesa.query`, `aesa.media`, `aesa.spectrum`, `aesa.snapshots`, `aesa.export`, `aesa.exportRelative`, `aesa.import`, `aesa.syncPull`, `aesa.equivocations`) |

### JSON-RPC 2.0 Example
```bash
curl -s http://127.0.0.1:4180/v1/rpc \
  -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"aesa.mintCut","params":{"text":"hello world","profile":"aesa-cut-v1-default","modulus":"3","residue":"1"}}'
```

---

## 2. Headless `aesa` CLI

For `export` without `--out`, stdout carries the payload: a JSON bundle for `--format json` (the default), binary CAR v1 for `--format car`, or a binary relative mint stream for `--format 0x84`. With `--out file`, all three write the payload to the file and print a JSON report to stdout. When piping or redirecting stdout, use `npm run --silent aesa -- …` to suppress npm’s banner.

```bash
npm run aesa -- status [--store dir]
npm run aesa -- keygen [--out path]
npm run aesa -- mint <text> [--p 1009] [--modulus Q --residue r] [--base B0:B1[:label]] [--key-file path | --key <b64url> | --passphrase <pw>] [--store dir]
npm run aesa -- cut <text> [--profile aesa-cut-v1-default|...] [--file path] [--base B0:B1[:label]] [--key-file path | --key <b64url> | --passphrase <pw>] [--store dir]
npm run aesa -- verify <wireHex> [--modulus Q --residue r] [--key-file path | --key <b64url> | --passphrase <pw>] [--store dir]
npm run aesa -- certify [--center B0:B1 | --text str | --cert-file path | --kind center|misiurewicz --period p --re x --im y]
npm run aesa -- index [--rebuild] [--source-sha256 HEX] [--profile ID] [--groove-l L --groove-cell C] [--modulus Q --residue r] [--store dir]
npm run aesa -- announce <http://broker-host:port> [--endpoint URL] [--modulus Q --residue r] [--ttl 3600] [--store dir]
npm run aesa -- discover <http://broker-host:port> [--top 5] [--min-sim 0.3] [--auto-sync] [--store dir]
npm run aesa -- frame [--base B0:B1[:label]] [--maxPortals N] [--modulus Q --residue r] [--store dir]
npm run aesa -- query [--modulus Q --residue r] [--depth N] [--maxDepth N] [--text substr] [--wire] [--limit N] [--cursor <cid>] [--key-file path | --key <b64url> | --passphrase <pw>] [--store dir]
npm run aesa -- spectrum [--store dir]
npm run aesa -- export [--format json|0x84|car] [--base B0:B1[:label]] [--subtree] [--out file] [--store dir]
npm run aesa -- import <bundle.json|witness.car> [--format car] [--no-pin] [--store dir]
npm run aesa -- ipfs-push <http://127.0.0.1:5001> [--store dir]
npm run aesa -- ipfs-pull <rootCid> [--gateway https://ipfs.io | --kubo http://127.0.0.1:5001] [--store dir]
npm run aesa -- mesh [--listen /ip4/0.0.0.0/tcp/0] [--bootstrap <multiaddr>] [--mdns] [--min-sim 0.2] [--http-port 4180] [--store dir]
npm run aesa -- sync <http://peer-host:port> [--token <secret>] [--store dir]
npm run aesa -- serve [--host 127.0.0.1] [--port 4180] [--token <secret>] [--cors <origin>] [--store dir] [--alg ml-dsa-87|ml-dsa-65|ml-dsa-44|slh-dsa-sha2-128s|ed25519]
npm run aesa -- relay [--host 127.0.0.1] [--port 4202] [--root .aesa-relay] [--admin-token <secret>] [--public-reads] [--allow-plaintext] [--cors <origin>]
npm run aesa -- watch <folderDir> --relay <url> --vault <id> --auth <L402|XMR402|Bearer header> (--key-file path | --key <b64url> | --passphrase <pw>) [--interval 5000] [--once]
```

**Vault key resolution order:** `--key` → `--key-file` (or `AESA_VAULT_KEY_FILE`) → `AESA_VAULT_KEY`. Prefer `aesa keygen --out <path>` (`0600` file) + `--key-file <path>` so keys never appear in shell history or `ps`.

Exit codes: `0` on success, `1` on verification/command error, `2` if `import` or `sync` detects cryptographic equivocation.

### Walkthrough: Encrypted Mint, `0x84` Stream, and Two-Node Delta Sync

Run from `mvp-0/`. Each walkthrough uses an isolated temp directory (`mktemp -d`) so runs never collide.

```bash
DEMO_DIR=$(mktemp -d)

# Generate a 256-bit #userLand vault key file (0600 permissions)
npm run aesa -- keygen --out "$DEMO_DIR/aesa.key"

# Terminal 1: start Node A with Bearer auth (prints listening URL on 127.0.0.1:4181)
npm run aesa -- serve --port 4181 --token demo-secret --store "$DEMO_DIR/node-a"

# Terminal 2: start Node B with post-quantum ML-DSA-65 witness signatures (127.0.0.1:4182)
npm run aesa -- serve --port 4182 --store "$DEMO_DIR/node-b" --alg ml-dsa-65

# Terminal 3: cut & mint encrypted tokens on Node A inside period-2 copy on Prüfer lens ⟨3, 1|
npm run aesa -- cut "hello private spacetime" --profile aesa-cut-v1-default \
  --key-file "$DEMO_DIR/aesa.key" --modulus 3 --residue 1 --base 01:10:P2 \
  --store "$DEMO_DIR/node-a"

# Incremental ?since= delta-pull + media replication from Node A into Node B
# Expected output: JSON summary with imported snapshot/mint counts and exit code 0
npm run aesa -- sync http://127.0.0.1:4181 --token demo-secret --store "$DEMO_DIR/node-b"

# Query & decrypt on Node B through the ⟨3, 1| Prüfer polarizer (add --wire for raw v4 wireHex)
# Expected output: the decrypted tokens "hello", "private", "spacetime"
npm run aesa -- query --modulus 3 --residue 1 --key-file "$DEMO_DIR/aesa.key" \
  --store "$DEMO_DIR/node-b"

# Clean up when finished (stop Terminals 1 & 2 first)
rm -rf "$DEMO_DIR"
```

---

## 3. Blind Witness Relay (BWR) & Encrypted Folder Sync (`relay/`)

Multi-tenant blind relay gateway (`relay/gateway.ts`, `relay/payment.ts`, `relay/sync.ts`) with automatic `br`/`gzip` JSON compression, isolated per-vault `WitnessDagStore`s (`<rootDir>/vaults/<vaultId>/`), strict `AENC` blind enforcement, storage quotas, and pluggable zero-KYC HTTP `402` rails (`L402` Lightning + `XMR402` Monero).

### Relay HTTP Endpoints

| Method & Path | Auth | Description |
| --- | --- | --- |
| `GET /` or `GET /relay/info` | Public | Relay metadata, `blindMode`, `publicReads`, active payment rails, pricing tiers, and vault count |
| `POST /relay/challenge` | Public | Request an explicit `L402` or `XMR402` payment challenge for `{ vaultId, rail?, tierId? }` (returns `WWW-Authenticate` header + JSON challenge) |
| `GET /v/<vaultId>/quota` | Required | Return vault quota usage (`usedBytes`, `quotaBytes`, `remainingBytes`, `expiresAtMs`, `totalPushes`, `equivocationsDetected`) |
| `GET /v/<vaultId>/v1/health` | Policy\* | Vault store health, head CID, `vaultId`, and `blindMode` |
| `GET /v/<vaultId>/v1/spectrum` | Policy\* | Vault's latest 32-bin DFT `SpectralDigest` wave header |
| `GET /v/<vaultId>/v1/equivocations` | Policy\* | List any cryptographically proven equivocations inside the vault DAG |
| `GET /v/<vaultId>/v1/export` | Policy\* | Incremental JSON `aesa-dag-page-v1` export (`?since=&cursor=&cid=`) |
| `GET /v/<vaultId>/v1/car` | Policy\* | Incremental standard IPLD **CAR v1** (`application/vnd.ipld.car`, `?since=&cid=`, with `X-Aesa-Head-Cid` & `X-Aesa-Car-Blocks` headers) |
| `POST /v/<vaultId>/v1/car` | Required | Push verified CAR v1 delta; enforces quota (`413`), strict `AENC` blind check (`422`), causal relay pinning, and returns `{ ok, imported, relayHeadCid, relayWitnessKeyId, quota }` |
| `POST /v/<vaultId>/v1/import` | Required | Push verified `aesa-dag-bundle-v1` JSON with the same `402` / `413` / `422` enforcement and causal witness receipt |

*\*Reads on `/v/<vaultId>/v1/*` require a valid pass by default, or are open when the relay is started with `--public-reads` (`publicReads: true`).*

Storage and adoption are separate. For CAR and JSON bundle imports, inspect `missingMintCids` and `missingPrevCids` on the import result. A successful transfer need not advance the receiving history: `pinnedHeadCid` (CAR) or `witnessSnapshotCid` (bundle) can be null. The default blind-mode check recognizes envelope framing, including the first chunk of a multi-chunk encrypted file; it is not a proof of confidentiality. See [storage, recovery and relay limits](./03-layer1-witness-and-sync.md).

### Auth Headers & Status Codes
- **`Authorization: L402 <macaroon>:<preimage_hex>`** — Lightning pass bound to `vaultId` + `tierId` (`SHA256(preimage) === paymentHash`).
- **`Authorization: XMR402 <challenge>:<txid>:<tx_proof>`** — Monero pass bound to `vaultId`, subaddress, and exact piconero amount.
- **`Authorization: Bearer <admin-token>`** — Operator/dev bypass when `--admin-token` is configured.
- **Status codes:** `402` Payment Required (with `L402` + `XMR402` `WWW-Authenticate` challenges), `413` Vault storage quota exceeded, `422` Plaintext leaf or media chunk rejected by blind policy.

### Encrypted Folder Sync (`aesa watch`)
`BlindVaultSyncClient` (`relay/sync.ts`) syncs any local folder (e.g., an Obsidian vault or notes tree) bidirectionally across machines through a relay. Every file's relative path, mtime, SHA-256, deletion tombstone, and content bytes are sealed client-side inside `AENC` (`AES-256-GCM`, `aad = vaultId`) before minting and pushing CAR v1 deltas — the relay never sees filenames, directory trees, or plaintext.

#### Walkthrough: Local Blind Witness Relay + Two-Folder Sync

Run from `mvp-0/`. `--admin-token` bypasses HTTP `402` payment challenges for local testing; plaintext pushes are still rejected with HTTP `422` unless `--allow-plaintext` is passed.

```bash
BWR_DIR=$(mktemp -d)
mkdir -p "$BWR_DIR/vault-a" "$BWR_DIR/vault-b"

# Terminal 1: start a local Blind Witness Relay (prints listening URL on 127.0.0.1:4202)
npm run aesa -- relay --port 4202 --root "$BWR_DIR/relay" --admin-token devsecret

# Terminal 2: generate a vault key and push Folder A -> Relay
# Expected output: pushes encrypted CAR delta and prints relayHeadCid + quota usage
npm run aesa -- keygen --out "$BWR_DIR/vault.key"
echo "hello blind witness" > "$BWR_DIR/vault-a/note.md"
npm run aesa -- watch "$BWR_DIR/vault-a" --relay http://127.0.0.1:4202 \
  --vault myvault01 --auth "Bearer devsecret" --key-file "$BWR_DIR/vault.key" --once

# Pull & decrypt Folder B <- Relay (same shell or Terminal 3)
# Expected output: pulls CAR delta, writes note.md, and cat prints "hello blind witness"
npm run aesa -- watch "$BWR_DIR/vault-b" --relay http://127.0.0.1:4202 \
  --vault myvault01 --auth "Bearer devsecret" --key-file "$BWR_DIR/vault.key" --once
cat "$BWR_DIR/vault-b/note.md"

# Clean up when finished (stop Terminal 1 first)
rm -rf "$BWR_DIR"
```

---

## 4. Embeddable TypeScript SDK (`mvp-0/index.ts`)

```ts
import { openAesaNode } from "./index.ts";

const node = openAesaNode({ storeDir: ".aesa-store" });
const minted = node.api.mintCut({ text: "hello world", profile: "aesa-cut-v1-default" });
const listener = await node.listen({ port: 4180, bearerToken: process.env.AESA_API_TOKEN });
```

Package subpath exports are provided for `./core`, `./storage`, `./transport`, `./relay`, `./session`, `./userland`, `./api`, `./numerics`, and `./bend/wasm`.
