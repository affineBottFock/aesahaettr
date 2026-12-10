# Æsahættr (`mvp-0`)

Reference TypeScript implementation of **Æsahættr** (`core/` v0.4 + derived `numerics/` + Layer-1 IPLD Witness DAG + `CutProfile` v1 + bounded `#v1` REST/JSON-RPC/`0x84` stream API + AEAD payload vaults + lazy `#camSphere` viewer + headless `aesa` CLI).

For the full project overview, formal paper, and distilled architecture docs, see [`../README.md`](../README.md) and [`../PAPER.md`](../PAPER.md).

## Layout

```text
index.ts       Embeddable SDK entry point (`openAesaNode`) + package subpath exports
spec/          Frozen v0.4 glossary, laws, and wire conventions
core/          Layer 0 — 13 pure-bigint files, zero numerics/external imports
numerics/      Derived geometry (ray landing, Newton + soft ball cert, Green potential, FrameStack, perturbation, H³/S³)
storage/       Layer 1 — crash-safe atomic CIDv1 IPLD blockstore, batched WitnessDagStore, DFT wave headers, AESA media chunking
session/       Bounded pagination (`bounds.ts`), frame `ProjectionPlan` (`open-chi` / `shared-chi-fallback`), deny-all gatekeeper
userland/      Deterministic `CutProfile` v1 (`cut.ts`), AEAD payload encryption (`crypto.ts`: AES-256-GCM + scrypt), & envelopes (Ed25519, ML-DSA-44/65, SLH-DSA)
api/           Versioned REST v1 + JSON-RPC 2.0 + `0x84` anchor-relative streams + media serving + incremental delta sync
cli/           Headless scriptable `aesa` CLI (`npm run aesa`)
view/          Interactive lazy-loaded #camSphere SO⁺(3,1) sky-dome & 2D explorer + disposable sidecar landing cache
tests/vectors/ 26 verification suites
```

## Commands

```bash
npm install
npm run typecheck        # strict TypeScript check across all layers
npm run check:boundary   # enforces core/ purity (zero numerics/external imports)
npm test                 # runs all test suites
npm run bench            # end-to-end storage, encryption, 0x84 stream, HTTP delta sync & lazy-frame benchmark
npm run view             # starts #camSphere explorer at http://127.0.0.1:4173
npm run api              # starts headless REST v1 + JSON-RPC server at http://127.0.0.1:4180
npm run aesa -- --help   # headless CLI (mint, cut, verify, frame, query, keygen, spectrum, export, import, sync, serve, status)
```

## Embedding in an App

```ts
import { openAesaNode } from "./index.ts";

const node = openAesaNode({ storeDir: ".aesa-store" });
const minted = node.api.mintCut({ text: "hello world", profile: "aesa-cut-v1-default" });
const listener = await node.listen({ port: 4180, bearerToken: process.env.AESA_API_TOKEN });
```

Package subpath exports are available for `./core`, `./storage`, `./session`, `./userland`, `./api`, and `./numerics`.
