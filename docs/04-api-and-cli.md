# 04 — Machine-Friendly API, SDK & Headless CLI Reference

*Implemented in `mvp-0/index.ts`, `mvp-0/api/service.ts`, `mvp-0/api/server.ts`, `mvp-0/session/bounds.ts`, and `mvp-0/cli/aesa.ts`.*

**Transport & security guardrails:** `api` and `view` bind to `127.0.0.1` by default, with optional `--host` (or `AESA_HOST`), `--token` (or `AESA_API_TOKEN`, timing-safe `Authorization: Bearer` enforcement on `/v1/*`), `--cors` (or `AESA_CORS_ORIGIN`), bounded request/page caps (`session/bounds.ts`), and strict SSRF URL guards. Node signing keys live under `.aesa-store/`. Multi-machine WAN/IPFS/libp2p discovery remains Future Work.

---

## 1. REST v1, `0x84` Streams & JSON-RPC 2.0 Server

Start a headless node backed by any `.aesa-store` directory:

```bash
cd mvp-0
npm run api -- --port 4180 --store .aesa-store --alg ed25519 --token "$AESA_API_TOKEN"
# Post-quantum signing:
npm run api -- --port 4180 --store .aesa-store --alg ml-dsa-65
```

### REST v1 Endpoints

| Method & Path | Description |
| --- | --- |
| `GET /v1/health` | Node health, API/core versions, active store summary & author key ID (always open for liveness probes) |
| `POST /v1/mint` | Mint `text`, `bytes` (base64), or Lavaurs `center` into DAG (+ optional `encryptKey` / `passphrase`) & cut signed `mint-close` snapshot |
| `POST /v1/mint/cut` | Deterministically cut & batch-mint payloads under any `CutProfile` v1 (`token`, `grapheme`, `grapheme-branching`, `explode`, `line`, `atom`, `media`) with optional AEAD encryption |
| `GET /v1/cut-profiles` | List all built-in `CutProfile` v1 definitions and their canonical `cutProfileCid`s |
| `POST /v1/verify` | Verify raw v4 `wireHex` or `wireBase64` (+ optional Prüfer `modulus`/`residue` check, local media lookup & optional decryption) |
| `GET /v1/frame` | Bounded cursor-paginated frame projection (`?bases=&maxPortals=&limit=&cursor=&modulus=&residue=`) returning active mints + `ProjectionPlan` child portals |
| `GET /v1/query` | Bounded cursor-paginated mint query (`?modulus=&residue=&depth=&maxDepth=&kind=&text=&workspace=&limit=&cursor=`) |
| `GET /v1/media/:cid` | Serve verified reassembled `AESA` media payload bytes with immutable `Cache-Control` and `ETag` headers |
| `GET /v1/spectrum` | Return latest `SpectralDigest` wave header for $O(1)$ gossip comparison |
| `GET /v1/snapshots` | List causal `WitnessSnapshot` history (`prevCIDs`, `mintCIDs`, `spectrum`, `witnessSig`) |
| `GET /v1/equivocations` | List any cryptographically proven offline forks across all witnessed authors |
| `GET /v1/export` | Export bounded, cursor-paginated `aesa-dag-bundle-v1` (with incremental `?since=<headCid>` delta pages & `?media=1` media blocks) or high-density `0x84` anchor-relative wire stream (`?format=0x84`, ~7.7× smaller than JSON) |
| `POST /v1/import` | Verify CIDs + signatures, absorb bundle (including media manifests/chunks), causally pin `headCid`, and return any `equivocations` |
| `POST /v1/sync/pull` | Probe remote peer's `/v1/spectrum`, skip if head unchanged (0 pages), otherwise pull incremental `/v1/export?since=` pages, verify, pin causally, and report resonance + forks |
| `POST /v1/rpc` | Standard JSON-RPC 2.0 dispatch (`aesa.health`, `aesa.mint`, `aesa.mintCut`, `aesa.cutProfiles`, `aesa.verify`, `aesa.frame`, `aesa.query`, `aesa.media`, `aesa.spectrum`, `aesa.snapshots`, `aesa.export`, `aesa.exportRelative`, `aesa.import`, `aesa.syncPull`, `aesa.equivocations`) |

### JSON-RPC 2.0 Example
```bash
curl -s http://127.0.0.1:4180/v1/rpc \
  -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"aesa.mintCut","params":{"text":"hello world","profile":"aesa-cut-v1-default","modulus":"3","residue":"1"}}'
```

---

## 2. Headless `aesa` CLI

Every command outputs structured JSON to stdout for piping into `jq`, scripts, or autonomous agents (except `--format 0x84` raw binary streams):

```bash
npm run aesa -- status [--store dir]
npm run aesa -- keygen
npm run aesa -- mint <text> [--p 1009] [--modulus Q --residue r] [--base B0:B1[:label]] [--key <b64url> | --passphrase <pw>] [--store dir]
npm run aesa -- cut <text> [--profile aesa-cut-v1-default|...] [--file path] [--base B0:B1[:label]] [--key <b64url> | --passphrase <pw>] [--store dir]
npm run aesa -- verify <wireHex> [--modulus Q --residue r] [--key <b64url> | --passphrase <pw>] [--store dir]
npm run aesa -- frame [--base B0:B1[:label]] [--maxPortals N] [--modulus Q --residue r] [--store dir]
npm run aesa -- query [--modulus Q --residue r] [--depth N] [--maxDepth N] [--text substr] [--limit N] [--cursor <cid>] [--key <b64url> | --passphrase <pw>] [--store dir]
npm run aesa -- spectrum [--store dir]
npm run aesa -- export [--format json|0x84] [--base B0:B1[:label]] [--subtree] [--out file] [--store dir]
npm run aesa -- import <bundle.json> [--no-pin] [--store dir]
npm run aesa -- sync <http://peer-host:port> [--token <secret>] [--store dir]
npm run aesa -- serve [--host 127.0.0.1] [--port 4180] [--token <secret>] [--cors <origin>] [--store dir] [--alg ed25519|ml-dsa-65]
```

Exit codes: `0` on success, `1` on verification/command error, `2` if `import` or `sync` detects cryptographic equivocation.

---

## 3. Embeddable TypeScript SDK (`mvp-0/index.ts`)

```ts
import { openAesaNode } from "./index.ts";

const node = openAesaNode({ storeDir: ".aesa-store" });
const minted = node.api.mintCut({ text: "hello world", profile: "aesa-cut-v1-default" });
const listener = await node.listen({ port: 4180, bearerToken: process.env.AESA_API_TOKEN });
```

Package subpath exports are provided for `./core`, `./storage`, `./session`, `./userland`, `./api`, and `./numerics`.
