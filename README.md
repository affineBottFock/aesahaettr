# Æsahættr

> **A pure-integer combinatorial spacetime for content-addressed places, profinite prime timelines, Lorentz celestial navigation, and consensus-free mutual witnessing.**

![2D Mandelbrot plane with minted molecules](static/2D_plane.jpg)

*Æsahættr* — the Subtle Knife: one edge cuts through any substance, the other slices open portals between parallel worlds.

**Æsahættr** maps arbitrary data, media, and nested spaces onto the **combinatorics of the quadratic Mandelbrot set $M$** — using **zero floating-point numbers, zero hashes, zero `prev` chains, and zero mandatory user identities** inside its frozen mathematical core.

Every record is a self-verifying **spacetime molecule** $|p, a\rangle$ pairing:
- a **prime tick** $p \in \mathbb{P}$ coupled to space via the 2-adic bit-reversal groove $\Phi_L(p)$ and filterable along orthogonal **Prüfer timelines** $\langle Q, r| \subset \widehat{\mathbb{Z}}_{\text{odd}}$, and
- an exact **factorized combinatorial address** $a = \text{bases} \cdot \text{modelWord}$ in $M$ (via Lavaurs root pairs and associative tuning).

Everything else — 2D/3D geometry, $\mathrm{SL}(2,\mathbb{C})$ Lorentz sky-dome flight (`#camSphere`), Layer-1 IPLD Witness DAG persistence, post-quantum signatures (`ML-DSA`, `SLH-DSA`), multimedia chunk indirection, and local witness sync — lives strictly *outside* `core/`.

This `v0.2` (`mvp-0` / `core/` v0.4) release is a **local-first reference implementation**: Layer 0 (`core/` v0.4) stays frozen and untouched, while Layer 1 (`storage/`), `#userLand` (`CutProfile` v1, `AES-256-GCM` AEAD vaults), bounded `#v1` (`0x84` streams, incremental `?since=` delta sync, media replication, optional Bearer auth + CORS + `--host`), and the lazy-loaded `#camSphere` viewer (`ProjectionPlan`, disposable landing cache, dense-frame pagination & LOD culling) bring the substrate up to production-grade local and multi-machine HTTP sync. Wide-area IPFS / libp2p discovery remains Future Work (see [viewer scope](./docs/06-viewer-status.md) and Status below).

---

## Why Æsahættr Exists (5 Ideas in 60 Seconds)

1. **Geometry is identity (`core/`, 100% pure `bigint`).**
   Arbitrary byte strings terminate as exact dyadic external angles `.w1(0)` on $\partial M$; hyperbolic centers are named by their exact Lavaurs root-ray pairs `.(B0, B1)`. Nesting inside a baby Mandelbrot copy is algebraic substitution (`0 ↦ B0`, `1 ↦ B1`). Two observers independently naming the same data in the same container derive the **exact same canonical address** with zero central registry and zero floating-point rounding.
2. **Spacetime without a global blockchain** ($\widehat{\mathbb{Z}} \cong \mathbb{Z}_2 \times \widehat{\mathbb{Z}}_{\text{odd}}$).
   - The $\mathbb{Z}_2$ factor binds every prime tick $p$ to a spatial groove cell $\Phi_L(p) = \mathrm{rev}_L((p-1)/2)$ with protocol-pinned width $L(p)$ (zero wire overhead, anti-spoofing verified locally).
   - The orthogonal odd-profinite factor $\widehat{\mathbb{Z}}_{\text{odd}}$ supplies **Prüfer temporal lenses** $U(r, Q) = \{p \in \mathbb{P} : p \equiv r \pmod Q\}$. Distinct residues mod the same prime are strictly disjoint forks; coprime moduli intersect infinitely often via CRT (`U(r_A, Q_A) ∩ U(r_B, Q_B)` = synchronous meeting channels).
   - Molecules $|p, a\rangle$ (`RECORD_VERSION = 4`) carry **no owner ID and no timeline tag on wire** — observers choose which lenses $\langle Q, r|$ to hold.
3. **Exact $\mathrm{SL}(2,\mathbb{C})$ celestial flight (`#camSphere`).**
   The Mandelbrot plane lifts stereographically onto the celestial sphere $S^2 = \partial\mathbb{H}^3$. With $\mathrm{Isom}^+(\mathbb{H}^3) \cong \mathrm{PSL}(2,\mathbb{C}) \cong \mathrm{SO}^+(3,1)$, the camera stores the stabler double cover $M \in \mathrm{SL}(2,\mathbb{C})$: flying forward is **relativistic aberration of starlight** — conformal $e^\rho$ magnification through $\rho \approx 32$ in `f64`, then `FrameStack` soft-rebasing for unbounded fractal depth.
4. **Historical immutability by mutual witnessing, not global consensus (Layer 1).**
   Pure math makes molecules *timelessly* verifiable, while Layer 1 content-addressed IPLD snapshots (`prevCIDs`, lossless `v4` wire blocks, compact DFT wave headers, optional post-quantum `ML-DSA-65` / `SLH-DSA` envelopes) make history *socially* tamper-evident. Observing a peer pins their snapshot CID into the observer's causal DAG; offline rewrites produce **cryptographically provable equivocation** on reconnect.
5. **Strict, mechanically enforced layer boundary.**
   `core/` has **zero** imports from `numerics/`, `storage/`, `view/`, or any external package (`npm run check:boundary`). Core v0.4 wire molecules are portable across runtimes, languages, and future proof-carrying kernels.

```text
┌─────────────────────────────────────────────────────────────────────────┐
│  #userLand / Session / View / API / CLI / SDK (`index.ts`)              │
│    • view/      — Lazy #camSphere SL(2,ℂ) explorer + landing cache      │
│    • session/   — Bounded paging, ProjectionPlan (open-χ), gatekeeper   │
│    • api/       — Bounded REST v1, JSON-RPC 2.0, 0x84 streams, auth     │
│    • cli/       — Headless `aesa` CLI (`mint`, `cut`, `frame`, `sync`…) │
│    • userland/  — CutProfile v1, AES-256-GCM vaults, Ed25519 / PQ sigs  │
├─────────────────────────────────────────────────────────────────────────┤
│  Layer 1 — Content-Addressed Storage & Witness DAG (`storage/`)         │
│    • Atomic crash-safe CIDv1 (`raw` 0x55 + `dag-json` 0x0129) + batches │
│    • Append-only causal WitnessDagStore + offline equivocation proofs   │
│    • Compact 32-bin DFT wave headers (`SpectralDigest`) for O(1) gossip │
│    • 36-byte `AESA` media pointer indirection (256 KiB chunked CIDs)    │
├─────────────────────────────────────────────────────────────────────────┤
│  Derived Geometry (`numerics/`)                                         │
│    • Ray landing, Newton + soft ball cert, Green potential G_M(c)       │
│    • FrameStack soft-rebasing, BigInt perturbation tiles, H³ & Hopf S³  │
├─────────────────────────────────────────────────────────────────────────┤
│  Layer 0 — Frozen Pure-Integer Core (`core/`, v0.4, 0 external deps)    │
│    • word · codec · combinatorics (Lavaurs/Schleicher) · tuning         │
│    • address · time (BPSW primes, Φ v2 groove, Prüfer CRT) · record v4  │
└─────────────────────────────────────────────────────────────────────────┘
```

---
![Sky-dome ASCII constellation (Black Sky)](static/sky_dome_ascii_crop.jpg)
## Quickstart

**Requirements:** Node.js ≥ 24 (uses native `--experimental-strip-types` and native `node:crypto` Ed25519 / ML-DSA / SLH-DSA / AES-256-GCM / scrypt).

```bash
cd mvp-0
npm install
```

### 1. Verify the math, boundary, tests & benchmark
```bash
npm run typecheck
npm run check:boundary   # verifies 13 core/ files have zero numerics/external imports
npm test                 # 26 test suites, 119 tests (core, numerics, Lorentz, CutProfile, DAG, AEAD, 2-node delta sync)
npm run bench            # end-to-end storage, AEAD encryption, 0x84 stream, HTTP delta sync & lazy-frame benchmark
```

### 2. Launch the `#camSphere` interactive explorer
```bash
npm run view
# Open http://127.0.0.1:4173
```
- **Start typing anywhere** on the stage to pop open the floating omnibar, pick any `CutProfile` v1 preset (`token`, `grapheme`, `grapheme-branching`, `explode`, `line`, `atom`), drag-and-drop a file, or paste an `https://` URL.
- **Drag** to look around the celestial sphere; **scroll** (or `Shift`/`Alt` + arrows) to fly via exact $\mathrm{SL}(2,\mathbb{C})$ boosts.
- **Hold `Ctrl` + zoom** to discover and soft-rebase into deeper baby Mandelbrot containers seamlessly.
- Open **Resources → Peer Sync** to delta-pull from a remote node and inspect live wave resonance & equivocation checks.
- Press **`M`** for Minimalist mode, **`B`** for Black Sky, **`Space`** to lock onto the crosshair target.

### 3. Mint, encrypt, stream (`0x84`), and delta-sync two nodes from the CLI
```bash
# Generate an optional 256-bit #userLand vault key
KEY=$(npm run --silent aesa -- keygen | node -e "console.log(JSON.parse(require('fs').readFileSync(0,'utf8')).keyBase64Url)")

# Start Node A (with Bearer token) and Node B (post-quantum ML-DSA-65)
npm run aesa -- serve --port 4181 --token demo-secret --store /tmp/aesa-a
npm run aesa -- serve --port 4182 --store /tmp/aesa-b --alg ml-dsa-65

# Cut & mint encrypted tokens on Node A (inside period-2 baby copy on Prüfer lens ⟨3, 1|)
npm run aesa -- cut "hello private spacetime" --profile aesa-cut-v1-default --key "$KEY" --modulus 3 --residue 1 --base 01:10:P2 --store /tmp/aesa-a

# Incremental ?since= delta-pull + media replication from Node A into Node B
npm run aesa -- sync http://127.0.0.1:4181 --token demo-secret --store /tmp/aesa-b

# Query & decrypt on Node B through the ⟨3, 1| Prüfer polarizer
npm run aesa -- query --modulus 3 --residue 1 --key "$KEY" --store /tmp/aesa-b
```

---
![Hopf S³ GodMode constellation](static/hopf_god_crop.jpg)

## Documentation & Paper

| Document | Contents |
| --- | --- |
| [`docs/00-genesis.md`](./docs/00-genesis.md) | *A Theological Story* — the philosophical intuition behind Æsahættr and how it maps to the architecture |
| [`docs/01-core-spacetime.md`](./docs/01-core-spacetime.md) | Pure-integer Mandelbrot combinatorics, Lavaurs tuning, $\Phi$ v2 groove, Prüfer $\widehat{\mathbb{Z}}_{\text{odd}}$ timelines, and v4 wire conventions |
| [`docs/02-geometry-and-camsphere.md`](./docs/02-geometry-and-camsphere.md) | Derived `numerics/`, minimal Bra-Ket grammar, $\mathrm{SO}^+(3,1)$ Lorentz sky camera, and `FrameStack` soft-rebasing |
| [`docs/03-layer1-witness-and-sync.md`](./docs/03-layer1-witness-and-sync.md) | Layer-1 IPLD Witness DAG, cost-of-observation causal pinning, offline equivocation proofs, DFT wave headers, PQ envelopes, and media CID indirection |
| [`docs/04-api-and-cli.md`](./docs/04-api-and-cli.md) | REST v1, JSON-RPC 2.0, and headless `aesa` CLI reference |
| [`docs/05-identity-and-commitments.md`](./docs/05-identity-and-commitments.md) | ABF identity public keys and signed authorship (plus a quiet defensive name-reservation appendix) |
| [`docs/06-viewer-status.md`](./docs/06-viewer-status.md) | Interactive viewer scope: implemented capabilities, lineage portals, explode overflow limits, and `#userLand` non-goals |
| [`identity/`](./identity/) | Public keys, fingerprints, and detached authorship signatures (`node mvp-0/scripts/seal-identity.mjs --verify`) |
| [`PAPER.md`](./PAPER.md) | Formal technical paper: combinatorial spacetime, profinite timelines, Lorentz navigation, and consensus-free mutual witnessing |
| [`site/`](./site/) | Static landing for `aesahaettr.com` |

Authoritative frozen core specification: [`mvp-0/spec/laws.md`](./mvp-0/spec/laws.md), [`mvp-0/spec/conventions.md`](./mvp-0/spec/conventions.md), [`mvp-0/spec/glossary.md`](./mvp-0/spec/glossary.md).

---
## Status & Credits

- **License:** [MIT](./LICENSE) — free to use, modify, and redistribute; official project authority remains bound by [`identity/`](./identity/).
- **Layer 0 (`core/` v0.4):** Frozen, 13 files, 0 external/numeric imports, exact integer arithmetic verified through period 12 Lavaurs pairing and cosmic-depth CRT AP-jumps.
- **Derived Geometry (`numerics/`):** Newton + soft ball certification (`certifiedRadius`), local primitive minibrot finder, BigInt perturbation tiles, exact $\mathrm{SL}(2,\mathbb{C})$ Lorentz helpers + `FrameStack` soft-rebasing. Interval-arithmetic Krawczyk is Future Work.
- **Viewer (`view/` / `#userLand`):** Lazy frame landing backed by `session/projection.ts` (`open-chi` per-nest portals with `shared-chi-fallback` under `maxPortals`), disposable sidecar landing cache, full `CutProfile` v1 picker, in-UI Peer Sync & Wave Resonance panel, and dense-frame pagination + 5px screen-space LOD culling. Details: [`docs/06-viewer-status.md`](./docs/06-viewer-status.md).
- **Layer 1, `#userLand` & `#v1` (`storage/`, `session/`, `userland/`, `api/`, `cli/`, `index.ts`):** Atomic crash-safe batched IPLD CIDv1 Witness DAG (`withIndexBatch`), deterministic `CutProfile` v1 (`cutPayload`), `AES-256-GCM` + `scrypt` AEAD payload vaults, Ed25519 / PQ `ML-DSA` / `SLH-DSA` envelopes, 36-byte `AESA` media chunk indirection + `/v1/media/:cid` serving, bounded REST v1 + JSON-RPC 2.0 + `0x84` anchor-relative streams, Bearer/CORS guardrails, incremental `?since=` delta sync with provable equivocation detection, embeddable `openAesaNode` SDK, and `aesa` CLI.
- **Next milestones:** WAN / IPFS / libp2p transport & gossip discovery on the existing witness protocol; spectral broker / cross-profile indexer; true interval Krawczyk; verified Bend 2 port of `core/`.
- **Authors:** Conceived, directed, and architected by **ABF** (`affineBottFock`). Mathematical formalization, implementation, and documentation co-authored with **Gemini 4 Neon** and **Grok Build** (xAI).
- **Identity:** ABF Ed25519 + ML-DSA-65 public keys and authorship signatures in [`identity/`](./identity/). (A sealed defensive reservation against spoof “official” assets exists in the same folder; it is not a product roadmap.)

![Sky-dome ASCII worldline](static/sky_dome_ascii_worldline_crop.jpg)