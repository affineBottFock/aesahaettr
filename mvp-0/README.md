# Æsahættr (`mvp-0`)

Working on the implementation? Start here for the package layout, layer boundaries, local checks, and build commands.

For the project overview, offline walkthrough, and technical paper, see [`../README.md`](../README.md), [`../CHRONOSCOPE.md`](../CHRONOSCOPE.md), and [`../PAPER.md`](../PAPER.md).

## Architecture Layers

```text
┌─────────────────────────────────────────────────────────────────────────┐
│  #userLand / Transport / Relay / Session / View / API / CLI (`index.ts`)│
│    • view/        — Lazy #camSphere SL(2,ℂ) explorer + browser WASM     │
│    • civic/       — Statutory atlas queries, diffs & CAR evidence pkgs  │
│    • chronoscope/ — Observer-owned selective re-evaluation & repo graph │
│    • relay/       — Blind Witness Relay (HTTP 402 L402/XMR402, AENC)    │
│    • transport/   — libp2p (TCP/Noise/Yamux/GossipSub/mDNS) + IPFS      │
│    • session/     — Bounded paging, ProjectionPlan (open-χ), gatekeeper │
│    • api/         — Compressed REST v1, JSON-RPC 2.0, 0x84 & CAR streams│
│    • cli/         — Headless `aesa` CLI (`mint`, `relay`, `watch`, …)   │
│    • userland/    — CutProfile v1, AES-256-GCM vaults, Ed25519 / PQ sigs│
├─────────────────────────────────────────────────────────────────────────┤
│  Layer 1 — Content-Addressed Storage, Indexer & Broker (`storage/`)     │
│    • Atomic CIDv1 (`raw` 0x55 + `dag-json` 0x0129) + standard CAR v1    │
│    • Append-only causal WitnessDagStore + offline equivocation proofs   │
│    • Disposable CrossProfileIndexer + zero-trust SpectralBroker         │
│    • Compact 32-bin DFT wave headers (`SpectralDigest`) + AESA media    │
├─────────────────────────────────────────────────────────────────────────┤
│  Derived Geometry (`numerics/`)                                         │
│    • Directed-rounding IEEE-754 interval arithmetic + Krawczyk proofs   │
│    • Ray landing, Newton, Green potential G_M(c), FrameStack, H³ / S³   │
├─────────────────────────────────────────────────────────────────────────┤
│  Layer 0 — Frozen Pure-Integer Core (`core/`, v0.4, 0 external deps)    │
│    • word · codec · combinatorics (Lavaurs/Schleicher) · tuning         │
│    • address · time (BPSW primes, Φ v2 groove, Prüfer CRT) · record v4  │
└─────────────────────────────────────────────────────────────────────────┘
```

## Layout

```text
index.ts       Embeddable SDK entry point (`openAesaNode`) + package subpath exports
spec/          Frozen v0.4 glossary, laws, and wire conventions
core/          Layer 0 — 13 pure-bigint files, zero numerics/external imports
numerics/      Derived geometry (directed-rounding interval arithmetic, Krawczyk certifier, ray landing, Green potential, FrameStack, perturbation, H³/S³)
storage/       Layer 1 — atomic CIDv1 IPLD blockstore, CAR v1, batched WitnessDagStore, CrossProfileIndexer, SpectralBroker, DFT wave headers, AESA media
civic/         Statutory shard reader, raw/normalized clause diff, reciprocal-delta probe, multi-shard inquiry resolver & deduplicated CAR evidence packages
chronoscope/   Observer-owned premise → dependent selective re-evaluation ledger, deliberation & bounded-inspection kernels (`deliberation.ts`, `inspection.ts`), & Corpus Two repository capability graph (`repo-aesa`)
fixtures/      Committed offline fixtures (`chronoscope-uk-mini/` 92 KB fixture + pinned roots)
transport/     Live libp2p mesh (TCP/Noise/Yamux/GossipSub/mDNS + /aesa/v1/car-sync/1.0.0) & Kubo/IPFS gateway bridge
relay/         Multi-tenant Blind Witness Relay (HTTP 402 L402/XMR402 rails, strict AENC blind mode, quotas) & encrypted folder sync (`aesa watch`)
session/       Bounded pagination (`bounds.ts`), frame `ProjectionPlan` (`open-chi` / `shared-chi-fallback`), deny-all gatekeeper
userland/      Deterministic `CutProfile` v1 (`cut.ts`), self-hosting mathematical quine (`self-quine.ts`), AEAD payload encryption (`crypto.ts`: AES-256-GCM + scrypt), & envelopes (ML-DSA-87 by default for new Node identities; ML-DSA-44/65, SLH-DSA and Ed25519 supported)
api/           Versioned REST v1 + JSON-RPC 2.0 + `0x84` & CAR v1 streams + broker/indexer/certify routes + incremental delta sync
cli/           Headless scriptable `aesa` CLI (`npm run aesa`)
view/          Dual-runtime #camSphere SO⁺(3,1) sky-dome & 2D explorer (`backend.js` over Node HTTP OR zero-server Web Worker + IndexedDB `browser-worker.ts`/`browser-store.ts`) + universal record constellations, authored neighbourhood compositions, Deliberation Theatre (`theatre-sky.js`), Sources overlay & portable inquiry CARs (`constellation.ts`, `composition.ts`, `sky-ingest.ts`, `sky-inquiry-record.ts`, `sky-inspect.ts`, `sky-inspector.js`, `sky-outbox.js`) + $0 serverless WebRTC/Nostr P2P swarm (`swarm-client.ts`/`swarm-protocol.ts`/`nostr-sign.ts`) + pointer/checksum inspector & Base Document Reader (`pointer-utils.js`) + browser WASM verifier + broker discovery + disposable landing cache
scripts/       Offline demo (`demo-chronoscope-offline.sh`), Chronoscope CLIs (`query-uk.mjs`, `probe-parallels.mjs`, `resolve-inquiry.mjs`, `chronoscope-repo.mjs`), site, Chronoscope, Theatre & quine builders (`build-site.mjs`, `build-chronoscope.mjs`, `build-theatre.mjs`, `mint-self.mjs`), `bench.ts`, `check-boundary.mjs`, `check-bend.mjs`, `fix-math-md.mjs`, `seal-identity.mjs`
bend/          16 formally checked Bend 2 modules (53 laws, `ALL PROOFS CHECK`), freestanding zero-import `wasm/aesa-verifier.wasm` (32 KiB Brotli) & TS loader (`wasm-verifier.ts`)
tests/vectors/ Verification test suites covering Layer 0, numerics, Layer 1, relay, P2P, WASM, Chronoscope §1–§4, deliberation/inspection, Theatre, and sky constellations/inquiries
```

## Commands

Requires **Node.js >= 24**.

### Read-Only Checks & Demos

```bash
./scripts/demo-chronoscope-offline.sh   # offline Chronoscope §1–§4 demo (works before npm install)
npm ci                                  # install the locked dependencies
npm run --silent verify:substrate       # combined checks and JSON replay benchmark
npm run --silent bench:replay           # only the mini-fixture benchmark (no install needed)
node scripts/probe-distinction.mjs      # 256 evidence subsets × 9 checks; add --json for all states
npm run typecheck                       # strict TypeScript check across all layers
npm run check:boundary                  # enforces core/ purity (zero numerics/external imports)
npm run check:math                      # verifies Markdown math delimiters across docs
npm run check:bend                      # checks all 16 Bend 2 modules / 53 laws (requires bend)
npm test                                # runs pretest checks and all verification suites
npm run bench                           # end-to-end storage, AEAD, 0x84, Krawczyk, indexer, CAR v1, HTTP & libp2p benchmark
```

The [conformance guide](../docs/08-conformance.md) defines the measured work and expected results. The combined command requires the repository’s `identity/` and documentation alongside this package. Its progress goes to stderr; stdout is JSON.

### Interactive Services & CLI

```bash
npm run view                            # starts local #camSphere explorer at http://127.0.0.1:4173
npm run api                             # starts headless REST v1 + JSON-RPC server at http://127.0.0.1:4180
npm run aesa -- --help                  # headless CLI (mint, cut, verify, certify, index, announce, discover, export, import, ipfs-push/pull, mesh, sync, serve, relay, watch)
```

### Artifact-Writing Builds

```bash
npm run mint:self                       # writes ../site/aesa-core.car (all 13 frozen core/ files + SHA-256 round-trip check)
npm run build:wasm                      # rebuilds bend/wasm/aesa-verifier.wasm from Bend 2 (requires bend, clang, wasm-ld)
npm run build:chronoscope               # rebuild only ../site/chronoscope.html, including the offline UK example
npm run build:theatre                   # rebuild ../site/theatre.html plus viewer Theatre and Sources lenses
npm run build:site                      # build the viewer, Chronoscope, and Theatre; also regenerates ../site/genesis.car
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
