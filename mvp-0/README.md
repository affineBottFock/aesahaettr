# mvp-0

Reference TypeScript implementation of **Æsahættr** (`core/` v0.4 + derived `numerics/` + Layer-1 IPLD Witness DAG + `#camSphere` Lorentz viewer + REST/JSON-RPC API + headless `aesa` CLI).

For the full project overview, formal paper, and distilled architecture docs, see [`../README.md`](../README.md) and [`../PAPER.md`](../PAPER.md).

## Layout

```text
spec/          Frozen v0.4 glossary, laws, and wire conventions
core/          Layer 0 — 13 pure-bigint files, zero numerics/external imports
numerics/      Derived geometry (ray landing, Newton + soft ball cert, Green potential, FrameStack, perturbation, H³/S³)
storage/       Layer 1 — CIDv1 IPLD blockstore, WitnessDagStore, DFT wave headers, AESA media chunking
userland/      Optional cryptographic envelopes (Ed25519, ML-DSA-44/65, SLH-DSA)
api/           Versioned REST v1 + JSON-RPC 2.0 server (`npm run api`)
cli/           Headless scriptable `aesa` CLI (`npm run aesa`)
view/          Interactive #camSphere SO⁺(3,1) Lorentz sky-dome & 2D explorer (`npm run view`)
tests/vectors/ 21 verification suites (95 tests)
```

## Commands

```bash
npm install
npm run typecheck        # strict TypeScript check across all layers
npm run check:boundary   # enforces core/ purity (zero numerics/external imports)
npm test                 # runs all 21 suites / 95 tests
npm run view             # starts #camSphere explorer at http://127.0.0.1:4173
npm run api              # starts headless REST v1 + JSON-RPC server at http://127.0.0.1:4180
npm run aesa -- --help   # headless CLI
```
