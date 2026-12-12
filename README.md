# Æsahættr

> **A pure-integer combinatorial spacetime for content-addressed places, profinite prime timelines, Lorentz celestial navigation, and consensus-free mutual witnessing.**

![2D Mandelbrot plane with minted molecules](static/2D_plane.jpg)

*Æsahættr* — the Subtle Knife: one edge cuts through any substance, the other slices open portals between parallel worlds.

**Æsahættr** maps arbitrary data, media, and nested spaces onto the **combinatorics of the quadratic Mandelbrot set $M$** — using **zero floating-point numbers, zero hashes, zero `prev` chains, and zero mandatory user identities** inside its frozen mathematical core.

Every record is a self-verifying **spacetime molecule** $|p, a\rangle$ pairing:
- a **prime tick** $p \in \mathbb{P}$ coupled to space via the 2-adic bit-reversal groove $\Phi_L(p)$ and filterable along orthogonal **Prüfer timelines** $\langle Q, r| \subset \widehat{\mathbb{Z}}_{\text{odd}}$, and
- an exact **factorized combinatorial address** $a = \text{bases} \cdot \text{modelWord}$ in $M$ (via Lavaurs root pairs and associative tuning).

Everything else — 2D/3D geometry, $\mathrm{SL}(2,\mathbb{C})$ Lorentz sky-dome flight (`#camSphere`), Layer-1 IPLD Witness DAG persistence, post-quantum signatures (`ML-DSA`, `SLH-DSA`), multimedia chunk indirection, and local witness sync — lives strictly *outside* `core/`.

This `v0.3d` (`mvp-0` / `core/` v0.4 frozen) release ships a **zero-server browser-native `#camSphere` universe in a static page (`aesahaettr.com` / `site/`)** with a **$0 serverless browser-to-browser P2P swarm (`site/aesa-swarm.js`: WebRTC DataChannels + public Nostr NIP-78 signaling & chunked wire dead-drops + same-origin `BroadcastChannel`)** — running the exact frozen Layer-0 `core/` v0.4 + `numerics/` + `CutProfile` v1 + IndexedDB IPLD Witness DAG + CAR v1 codec inside a Web Worker (`site/aesa-worker.js`, `0` `node:*` imports) alongside the **zero-import Bend 2 WebAssembly verifier (`aesa-verifier.wasm`, 32 KiB Brotli)**, seeded from a signed `genesis.car` with `#m=<wireHex>` shareable star permalinks and clickable 2D/3D named-base portals — plus **rigorous interval-arithmetic Krawczyk certification**, a **disposable cross-profile & spectral broker layer**, **standard IPLD CAR v1 archives + Kubo/IPFS gateway bridge**, a **live libp2p mesh (`TCP` + `Noise` + `Yamux` + `GossipSub` + `mDNS` + `/aesa/v1/car-sync/1.0.0`)**, and a **multi-tenant Blind Witness Relay (`relay/`, HTTP 402 `L402`/`XMR402`, strict `AENC` blind mode, encrypted folder sync via `aesa watch`)**. See [viewer scope](./docs/06-viewer-status.md) and Status below.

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
│  #userLand / Transport / Relay / Session / View / API / CLI (`index.ts`)│
│    • view/      — Lazy #camSphere SL(2,ℂ) explorer + browser WASM check │
│    • relay/     — Blind Witness Relay (HTTP 402 L402/XMR402, AENC sync) │
│    • transport/ — libp2p (TCP/Noise/Yamux/GossipSub/mDNS) + IPFS bridge │
│    • session/   — Bounded paging, ProjectionPlan (open-χ), gatekeeper   │
│    • api/       — Compressed REST v1, JSON-RPC 2.0, 0x84 & CAR streams  │
│    • cli/       — Headless `aesa` CLI (`mint`, `relay`, `watch`, …)     │
│    • userland/  — CutProfile v1, AES-256-GCM vaults, Ed25519 / PQ sigs  │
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
npm test                 # 32 test suites, 144 tests (core, interval Krawczyk, broker/indexer, CAR v1, libp2p mesh, blind relay, Bend 2 + WASM)
npm run bench            # end-to-end storage, AEAD, 0x84 stream, Krawczyk, indexer, CAR v1, HTTP & libp2p benchmark
```

### 2. Launch the `#camSphere` interactive explorer (local Node OR static browser bundle)
```bash
npm run view
# Open http://127.0.0.1:4173

# Or build the zero-server static browser bundle into ../site/ (runs 100% client-side in a Web Worker + IndexedDB + WASM):
npm run build:site
```
- **Press `/`** anywhere on the stage to focus the floating omnibar (`Esc` to return to flight), pick any `CutProfile` v1 preset (`token`, `grapheme`, `grapheme-branching`, `explode`, `line`, `atom`), drag-and-drop a media file or `.car` witness archive, or paste an `https://` URL (local Node viewer).
- **Drag** to look around the celestial sphere; **scroll** (or `Shift`/`Alt` + arrows) to fly via exact $\mathrm{SL}(2,\mathbb{C})$ boosts.
- **Press `Shift+Enter`** to descend into the focused child portal / base (or hold `Ctrl` + zoom), and **`Alt+Enter`** to ascend to the parent container.
- **Press `W`** to toggle viewport-scoped worldlines with off-screen destination edge labels; **`Space`** to lock onto the crosshair target; **`M`** for Dev Inspector / Minimalist mode; **`B`** for Black Sky; **`H`** for the static landing overlay.
- Open **Resources → Peer Sync** to delta-pull from a remote node or CORS-enabled CAR endpoint and inspect live wave resonance & equivocation checks.

### 3. Mint, encrypt, stream (`0x84`), and delta-sync two nodes from the CLI
```bash
# Generate a 256-bit #userLand vault key file (saved with 0600 permissions — works across terminals)
npm run aesa -- keygen --out /tmp/aesa/aesa.key

# Terminal 1 & 2 (or background with `&`): start Node A (with Bearer token) and Node B (post-quantum ML-DSA-65)
npm run aesa -- serve --port 4181 --token demo-secret --store /tmp/aesa/node-a
npm run aesa -- serve --port 4182 --store /tmp/aesa/node-b --alg ml-dsa-65

# Cut & mint encrypted tokens on Node A (inside period-2 baby copy on Prüfer lens ⟨3, 1|)
npm run aesa -- cut "hello private spacetime" --profile aesa-cut-v1-default --key-file /tmp/aesa/aesa.key --modulus 3 --residue 1 --base 01:10:P2 --store /tmp/aesa/node-a

# Incremental ?since= delta-pull + media replication from Node A into Node B
npm run aesa -- sync http://127.0.0.1:4181 --token demo-secret --store /tmp/aesa/node-b

# Query & decrypt on Node B through the ⟨3, 1| Prüfer polarizer (add --wire to include raw v4 wireHex)
npm run aesa -- query --modulus 3 --residue 1 --key-file /tmp/aesa/aesa.key --store /tmp/aesa/node-b
```

### 4. Blind Witness Relay (BWR) & Encrypted Folder Sync
A multi-tenant blind relay (`relay/`) enforces `AENC` AES-256-GCM encryption on every pushed CAR v1 block (HTTP `422` on plaintext), per-vault storage quotas (HTTP `413`), and zero-KYC `HTTP 402` payment rails (`L402` Lightning + `XMR402` Monero). The relay never sees filenames, directory trees, or plaintext bytes:

```bash
# Terminal 1: start a local Blind Witness Relay (admin token bypasses 402 for local testing)
npm run aesa -- relay --port 4202 --root /tmp/aesa/relay --admin-token devsecret

# Terminal 2: generate a vault key file and sync Folder A -> Relay
mkdir -p /tmp/aesa/vault-a /tmp/aesa/vault-b
npm run aesa -- keygen --out /tmp/aesa/vault.key
echo "hello blind witness" > /tmp/aesa/vault-a/note.md
npm run aesa -- watch /tmp/aesa/vault-a --relay http://127.0.0.1:4202 --vault myvault01 --auth "Bearer devsecret" --key-file /tmp/aesa/vault.key --once

# Terminal 3 (or same shell): sync Folder B <- Relay (pulls & decrypts Folder A verbatim)
npm run aesa -- watch /tmp/aesa/vault-b --relay http://127.0.0.1:4202 --vault myvault01 --auth "Bearer devsecret" --key-file /tmp/aesa/vault.key --once
cat /tmp/aesa/vault-b/note.md

# Clean up all local demo artifacts when done:
rm -rf /tmp/aesa
```

---
![Serverless WebRTC + Nostr P2P swarm syncing live across browsers](static/swarm.jpg)

## Documentation & Paper

| Document | Contents |
| --- | --- |
| [`docs/00-genesis.md`](./docs/00-genesis.md) | *A Theological Story* — the philosophical intuition behind Æsahættr and how it maps to the architecture |
| [`docs/01-core-spacetime.md`](./docs/01-core-spacetime.md) | Pure-integer Mandelbrot combinatorics, Lavaurs tuning, $\Phi$ v2 groove, Prüfer $\widehat{\mathbb{Z}}_{\text{odd}}$ timelines, and v4 wire conventions |
| [`docs/02-geometry-and-camsphere.md`](./docs/02-geometry-and-camsphere.md) | Derived `numerics/`, minimal Bra-Ket grammar, $\mathrm{SO}^+(3,1)$ Lorentz sky camera, and `FrameStack` soft-rebasing |
| [`docs/03-layer1-witness-and-sync.md`](./docs/03-layer1-witness-and-sync.md) | Layer-1 IPLD Witness DAG, causal pinning, equivocation proofs, DFT wave headers, PQ envelopes, media indirection, libp2p mesh, and Blind Witness Relay (BWR) |
| [`docs/04-api-and-cli.md`](./docs/04-api-and-cli.md) | REST v1, JSON-RPC 2.0, Blind Witness Relay routes, and headless `aesa` CLI reference |
| [`docs/05-identity-and-commitments.md`](./docs/05-identity-and-commitments.md) | ABF identity public keys and signed authorship (plus a quiet defensive name-reservation appendix) |
| [`docs/06-viewer-status.md`](./docs/06-viewer-status.md) | Interactive viewer scope: lazy frames, lineage portals, browser WASM verifier, and `#userLand` non-goals |
| [`identity/`](./identity/) | Public keys, fingerprints, and detached authorship signatures (`node mvp-0/scripts/seal-identity.mjs --verify`) |
| [`PAPER.md`](./PAPER.md) | Formal technical paper: combinatorial spacetime, profinite timelines, Lorentz navigation, and consensus-free mutual witnessing |
| [`site/`](./site/) | Zero-server `aesahaettr.com` static `#camSphere` universe (`aesa-worker.js` + `aesa-swarm.js` WebRTC/Nostr P2P + `genesis.car` + IndexedDB DAG + `verify.html` zero-import WASM verifier) |

Authoritative frozen core specification: [`mvp-0/spec/laws.md`](./mvp-0/spec/laws.md), [`mvp-0/spec/conventions.md`](./mvp-0/spec/conventions.md), [`mvp-0/spec/glossary.md`](./mvp-0/spec/glossary.md).

---
## Status & Credits

- **License:** [MIT](./LICENSE) — free to use, modify, and redistribute; official project authority remains bound by [`identity/`](./identity/).
- **Layer 0 (`core/` v0.4):** Frozen, 13 files, 0 external/numeric imports, exact integer arithmetic verified through period 12 Lavaurs pairing and cosmic-depth CRT AP-jumps.
- **Derived Geometry (`numerics/`):** Directed-rounding IEEE-754 interval arithmetic (`interval.ts`) + Moore/Rump complex Krawczyk certification (`krawczyk.ts`: `K(B) ⊂ int(B)`, exact sub-period exclusion, independently verifiable `KrawczykCertificate` via `POST /v1/certify` & `aesa certify`), local primitive minibrot finder, BigInt perturbation tiles, exact $\mathrm{SL}(2,\mathbb{C})$ Lorentz helpers + `FrameStack` soft-rebasing.
- **Viewer & Static Browser Universe (`view/` + `site/`):** Dual-runtime `#camSphere` (`view/backend.js`) running identically over local Node HTTP (`npm run view`) or **100% client-side in a static page** (`npm run build:site` → `site/aesa-worker.js` Web Worker + `view/browser-store.ts` IndexedDB IPLD Witness DAG + CAR v1 import/export + pure-TS SHA-256 fallback when `crypto.subtle` is absent + signed `site/genesis.car` + `#m=<wireHex>` shareable star permalinks). Includes lazy frame landing (`session/projection.ts` `open-chi` / `shared-chi-fallback`), disposable sidecar landing cache, full `CutProfile` v1 picker, keyboard descent/ascent (`Shift+Enter` / `Alt+Enter`), viewport-scoped worldlines (`W`) with off-screen destination edge labels, in-UI Peer Sync & Spectral Broker Discover, in-browser zero-import `aesa-verifier.wasm` verification (`view/wasm-client.js`), and dense-frame pagination + 5px screen-space LOD culling. Details: [`docs/06-viewer-status.md`](./docs/06-viewer-status.md).
- **Layer 1, `#userLand`, `#v1`, Transport & Relay (`storage/`, `transport/`, `relay/`, `session/`, `userland/`, `api/`, `cli/`, `index.ts`):** Atomic crash-safe batched IPLD CIDv1 Witness DAG (`withIndexBatch`, multi-process `heads.json` hot-reload), standard IPLD **CAR v1** export/import (`storage/car.ts`, `application/vnd.ipld.car`), **Kubo RPC / trustless IPFS Gateway bridge** (`transport/ipfs-bridge.ts`), live **libp2p mesh** (`transport/libp2p-node.ts`: TCP + Noise + Yamux + GossipSub + mDNS + `/aesa/v1/car-sync/1.0.0` + equivocation gossip + HTTP fallback), **Blind Witness Relay** (`relay/`: multi-tenant isolated vaults, strict `AENC` blind-mode enforcement, per-vault quotas, pluggable zero-KYC HTTP `402` `L402`/`XMR402` payment rails, and two-way encrypted folder sync via `aesa watch`), disposable **Cross-Profile Indexer** (`storage/indexer.ts`) & zero-trust **Spectral Broker** (`storage/broker.ts`), deterministic `CutProfile` v1, `AES-256-GCM` + `scrypt` AEAD payload vaults (`aesa keygen --out` + `--key-file`), Ed25519 / PQ `ML-DSA` / `SLH-DSA` envelopes, 36-byte `AESA` media chunk indirection, `br`/`gzip`-compressed bounded REST v1 + JSON-RPC 2.0 + `0x84` streams, embeddable `openAesaNode` SDK, and headless `aesa` CLI.
- **Verified Bend 2 Kernel & Zero-Import WASM (`bend/`):** 11 Bend 2 modules passing `bend --check-only` (`ALL PROOFS CHECK`) covering full Baillie-PSW (12-base Miller–Rabin + Selfridge Strong Lucas), $O(n^2)$ Milnor/Schleicher/Lavaurs root pairs, $\Phi$ v2 groove, Prüfer CRT, v4 Mint/Invite/`0x84` RelativeMint decoding, and fork-join parallel batch verification; compiled directly to a freestanding zero-import `aesa-verifier.wasm` (`bend/wasm/aesa-verifier.wasm`, `250.0 KiB` raw / `32.0 KiB` Brotli, zero libc/WASI) with browser + Node loader (`bend/wasm-verifier.ts`) and static browser playground (`site/verify.html`).
- **Next milestone:** $0 serverless browser-to-browser P2P swarm (WebRTC DataChannels + public Nostr/WebTorrent rendezvous exchanging `aesa-verifier.wasm`-checked `SpectralDigest` beacons and CAR v1 deltas tab-to-tab), optional private Blind Witness Relay vault sync, and WAN libp2p relay hardening (Circuit Relay v2 / AutoNAT / WebTransport).
- **Authors:** Conceived, directed, and architected by **ABF** (`affineBottFock`). Mathematical formalization, implementation, and documentation co-authored with **Gemini 4 Neon** and **Grok Build** (xAI).
- **Identity:** ABF Ed25519 + ML-DSA-65 public keys and authorship signatures in [`identity/`](./identity/). (A sealed defensive reservation against spoof “official” assets exists in the same folder; it is not a product roadmap.)

![Sky-dome ASCII worldline](static/sky_dome_ascii_worldline_crop.jpg)