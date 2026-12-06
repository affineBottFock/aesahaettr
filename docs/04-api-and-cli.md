# 04 — Machine-Friendly API & Headless CLI Reference

*Implemented in `mvp-0/api/service.ts`, `mvp-0/api/server.ts`, and `mvp-0/cli/aesa.ts`.*

**Local demo threat model:** `api` / `view` listen on `127.0.0.1` only, with **no authentication**. Node signing keys live under `.aesa-store/`. This surface is protocol groundwork for local use; public exposure would require an additional auth/TLS layer. Multi-machine IPFS/libp2p transport is Future Work.

---

## 1. REST v1 & JSON-RPC 2.0 Server

Start a headless node backed by any `.aesa-store` directory:

```bash
cd mvp-0
npm run api -- --port 4180 --store .aesa-store --alg ed25519
# Post-quantum signing:
npm run api -- --port 4180 --store .aesa-store --alg ml-dsa-65
```

### REST v1 Endpoints

| Method & Path | Description |
| --- | --- |
| `GET /v1/health` | Node health, API/core versions, active store summary & author key ID |
| `POST /v1/mint` | Mint `text`, `bytes` (base64), or Lavaurs `center` into DAG + cut signed `mint-close` snapshot |
| `POST /v1/verify` | Verify raw v4 `wireHex` or `wireBase64` (+ optional Prüfer `modulus`/`residue` check & local media lookup) |
| `GET /v1/query` | Query reachable mints filtered by `?modulus=&residue=&depth=&kind=&text=&workspace=` |
| `GET /v1/spectrum` | Return latest `SpectralDigest` wave header for $O(1)$ gossip comparison |
| `GET /v1/snapshots` | List causal `WitnessSnapshot` history (`prevCIDs`, `mintCIDs`, `spectrum`, `witnessSig`) |
| `GET /v1/equivocations` | List any cryptographically proven offline forks across all witnessed authors |
| `GET /v1/export` | Export portable self-verifying `aesa-dag-bundle-v1` (all reachable snapshots + raw v4 mint blocks) |
| `POST /v1/import` | Verify CIDs + signatures, absorb bundle, causally pin `headCid`, and return any `equivocations` |
| `POST /v1/sync/pull` | Probe remote peer's `/v1/spectrum`, pull `/v1/export`, verify, pin causally, and report resonance + forks |
| `POST /v1/rpc` | Standard JSON-RPC 2.0 dispatch (`aesa.health`, `aesa.mint`, `aesa.verify`, `aesa.query`, `aesa.spectrum`, `aesa.export`, `aesa.import`, `aesa.syncPull`, `aesa.equivocations`) |

### JSON-RPC 2.0 Example
```bash
curl -s http://127.0.0.1:4180/v1/rpc \
  -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"aesa.mint","params":{"text":"hello","modulus":"3","residue":"1"}}'
```

---

## 2. Headless `aesa` CLI

Every command outputs structured JSON to stdout for piping into `jq`, scripts, or autonomous agents:

```bash
npm run aesa -- status [--store dir]
npm run aesa -- mint <text> [--p 1009] [--modulus Q --residue r] [--base B0:B1[:label]] [--store dir]
npm run aesa -- verify <wireHex> [--modulus Q --residue r] [--store dir]
npm run aesa -- query [--modulus Q --residue r] [--depth N] [--text substr] [--store dir]
npm run aesa -- spectrum [--store dir]
npm run aesa -- export [--out bundle.json] [--store dir]
npm run aesa -- import <bundle.json> [--no-pin] [--store dir]
npm run aesa -- sync <http://peer-host:port> [--store dir]
npm run aesa -- serve [--port 4180] [--store dir] [--alg ed25519|ml-dsa-65]
```

Exit codes: `0` on success, `1` on verification/command error, `2` if `import` or `sync` detects cryptographic equivocation.
