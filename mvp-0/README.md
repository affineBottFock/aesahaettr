# Æsahættr (`mvp-0`)

Reference TypeScript implementation of **Æsahættr** (`core/` v0.4 frozen + derived `numerics/` with directed-rounding interval Krawczyk certification + formally checked Bend 2 kernel & zero-import `aesa-verifier.wasm` + Layer-1 IPLD Witness DAG, CAR v1, Cross-Profile Indexer & Spectral Broker + live libp2p mesh & IPFS bridge + Blind Witness Relay + `CutProfile` v1 + bounded `#v1` REST/JSON-RPC/`0x84` stream API + AEAD payload vaults + dual-runtime Node & zero-server static browser `#camSphere` viewer + headless `aesa` CLI).

For the full project overview, formal paper, and distilled architecture docs, see [`../README.md`](../README.md) and [`../PAPER.md`](../PAPER.md).

## Layout

```text
index.ts       Embeddable SDK entry point (`openAesaNode`) + package subpath exports
spec/          Frozen v0.4 glossary, laws, and wire conventions
core/          Layer 0 — 13 pure-bigint files, zero numerics/external imports
numerics/      Derived geometry (directed-rounding interval arithmetic, Krawczyk certifier, ray landing, Green potential, FrameStack, perturbation, H³/S³)
storage/       Layer 1 — atomic CIDv1 IPLD blockstore, CAR v1, batched WitnessDagStore, CrossProfileIndexer, SpectralBroker, DFT wave headers, AESA media
transport/     Live libp2p mesh (TCP/Noise/Yamux/GossipSub/mDNS + /aesa/v1/car-sync/1.0.0) & Kubo/IPFS gateway bridge
relay/         Multi-tenant Blind Witness Relay (HTTP 402 L402/XMR402 rails, strict AENC blind mode, quotas) & encrypted folder sync (`aesa watch`)
session/       Bounded pagination (`bounds.ts`), frame `ProjectionPlan` (`open-chi` / `shared-chi-fallback`), deny-all gatekeeper
userland/      Deterministic `CutProfile` v1 (`cut.ts`), self-hosting mathematical quine (`self-quine.ts`), AEAD payload encryption (`crypto.ts`: AES-256-GCM + scrypt), & envelopes (Ed25519, ML-DSA-44/65, SLH-DSA)
api/           Versioned REST v1 + JSON-RPC 2.0 + `0x84` & CAR v1 streams + broker/indexer/certify routes + incremental delta sync
cli/           Headless scriptable `aesa` CLI (`npm run aesa`)
view/          Dual-runtime #camSphere SO⁺(3,1) sky-dome & 2D explorer (`backend.js` over Node HTTP OR zero-server Web Worker + IndexedDB `browser-worker.ts`/`browser-store.ts`) + $0 serverless WebRTC/Nostr P2P swarm (`swarm-client.ts`/`swarm-protocol.ts`/`nostr-sign.ts`) + pointer/checksum inspector & Base Document Reader (`pointer-utils.js`) + browser WASM verifier + broker discovery + disposable landing cache
scripts/       Build & utility scripts (`build-site.mjs` for static browser bundle, `mint-self.mjs` for self-hosting `site/aesa-core.car`, `bench.ts`, `check-boundary.ts`, `seal-identity.mjs`)
bend/          11 formally checked Bend 2 modules (`ALL PROOFS CHECK`), freestanding zero-import `wasm/aesa-verifier.wasm` (32 KiB Brotli) & TS loader (`wasm-verifier.ts`)
tests/vectors/ 35 verification suites (160 tests)
```

## Commands

```bash
npm install
npm run typecheck        # strict TypeScript check across all layers
npm run check:boundary   # enforces core/ purity (zero numerics/external imports)
npm test                 # runs all 35 test suites (160 tests)
npm run mint:self        # mints all 13 frozen core/ files into site/aesa-core.car + SHA-256 round-trip check
npm run build:wasm       # rebuilds bend/wasm/aesa-verifier.wasm from Bend 2 (requires bend, clang, wasm-ld)
npm run build:site       # builds zero-server static #camSphere bundle (site/aesa-worker.js, site/aesa-swarm.js, genesis.car, viewer/*)
npm run bench            # end-to-end storage, AEAD, 0x84, Krawczyk, indexer, CAR v1, HTTP & libp2p benchmark
npm run view             # starts #camSphere explorer at http://127.0.0.1:4173
npm run api              # starts headless REST v1 + JSON-RPC server at http://127.0.0.1:4180
npm run aesa -- --help   # headless CLI (mint, cut, verify, certify, index, announce, discover, export, import, ipfs-push/pull, mesh, sync, serve, relay, watch)
```

## Embedding in an App

```ts
import { openAesaNode } from "./index.ts";

const node = openAesaNode({
  storeDir: ".aesa-store",
  p2p: { listenAddrs: ["/ip4/0.0.0.0/tcp/0"], enableMdns: true },
});
const minted = node.api.mintCut({ text: "hello world", profile: "aesa-cut-v1-default" });
const listener = await node.listen({ port: 4180, bearerToken: process.env.AESA_API_TOKEN });
await node.startP2p();
await node.p2p.publishBeacon();
```

Package subpath exports are available for `./core`, `./storage`, `./transport`, `./relay`, `./session`, `./userland`, `./api`, `./numerics`, and `./bend/wasm`.
