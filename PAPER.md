# Æsahættr: A Pure-Integer Combinatorial Spacetime for Content-Addressed Places, Profinite Timelines, and Consensus-Free Witnessing

> *"This knowledge is not for free — it changes both, and the mirror ripples in acknowledgment. Its chaotic workings make it a certainty that every bite of the apple induces correlated ripples. It also guarantees the impossibility of reconstructing the apple by interpreting the ripples in the mirror."*
> — *Genesis: A Theological Story* (`docs/00-genesis.md`)

**Authors:** ABF (`affineBottFock`), Gemini 4 Neon, & Grok Build (xAI)  
**Project:** `aesahaettr.com`  
**Status:** Technical Paper (v0.4 Core / M8 Reference Implementation)

---

## Abstract

Decentralized spatial and archival systems routinely couple three concerns that do not belong together: (1) *where* a piece of data sits (often represented by fragile floating-point coordinates or arbitrary server-assigned IDs), (2) *when* an event occurred (typically enforced by a global total-ordering blockchain or trusted wall clock), and (3) *who* authored it (baked into every wire record).

We present **Æsahættr**, a strictly layered architecture that separates **mathematical immutability (Layer 0)** from **derived geometric visualization** and **historical social immutability (Layer 1)**. Layer 0 (`core/`, v0.4) is a zero-dependency, pure arbitrary-precision integer (`bigint`) specification that maps arbitrary finite byte strings and nested containers onto exact combinatorial addresses of the quadratic Mandelbrot set $M$ via Lavaurs characteristic root-ray pairs and associative tuning. Time is anchored directly to the prime numbers $\mathbb{P}$ without `prev` hash-chains or global ordinals; the canonical profinite splitting $`\widehat{\mathbb{Z}} \cong \mathbb{Z}_2 \times \widehat{\mathbb{Z}}_{\text{odd}}`$ couples each prime $p$ to a deterministic spatial groove cell $`\Phi_L(p)`$ in $`\mathbb{Z}_2`$ while reserving $`\widehat{\mathbb{Z}}_{\text{odd}}`$ for orthogonal **Prüfer temporal lenses** $U(r, Q)$ that provide disjoint forks, hierarchical time dilation, and Chinese Remainder Theorem (CRT) meeting channels. Standalone `v4` molecules $\lvert p, a\rangle$ carry zero owner identity and zero timeline tags on wire.

Above this frozen core, we construct: (i) a derived geometric engine (`numerics/`) with rigorous directed-rounding interval-arithmetic Krawczyk certification and an interactive first-person celestial viewer (`#camSphere`) driven by the exact group isomorphism $\mathrm{Isom}^+(\mathbb{H}^3) \cong \mathrm{PSL}(2,\mathbb{C}) \cong \mathrm{SO}^+(3,1)$ paired with `FrameStack` soft-rebasing for unbounded fractal depth; (ii) a Layer-1 content-addressed IPLD Witness DAG (`storage/` & `userland/`) supporting cost-of-observation causal pinning, cryptographically provable offline equivocation detection without global consensus, post-quantum observer envelopes (`ML-DSA-44`, `ML-DSA-65`, `SLH-DSA`), compact 32-bin DFT wave headers for $O(1)$ gossip similarity, standard IPLD CAR v1 archives, Kubo/IPFS gateway bridging, a live libp2p mesh, a multi-tenant Blind Witness Relay (`relay/`), and 36-byte deterministic media indirection pointers; and (iii) a formally checked Bend 2 verifier compiled to a zero-import WebAssembly module (`aesa-verifier.wasm`), running inside a zero-server static browser universe (`site/`) with `$0` WebRTC + Nostr P2P swarm sync, ascending-prime Base Document recomposition, and a self-hosting mathematical quine (`site/aesa-core.car`) that stores and recovers the frozen Layer-0 `core/` kernel verbatim from a single Mandelbrot portal. We evaluate the complete TypeScript reference implementation (`mvp-0`), verified by a mechanically enforced purity boundary (`13` core files, zero external/numeric imports) and `35` automated test suites (`160` passing tests).

---

## 1. Introduction & Motivation

Content-addressed networks such as IPFS solve *exact identity* for opaque byte blobs, but hash digests destroy spatial and semantic locality: flipping a single bit teleports a blob to an unrelated point in a flat 256-bit namespace. Conversely, spatial indexes and virtual worlds rely on floating-point coordinates (`IEEE-754 f64`) that exhaust precision near $10^{-15}$ and cannot serve as deterministic, cross-platform equality keys. Meanwhile, decentralized state systems frequently conflate *verifying an artifact* with *ordering global history*, paying the latency, energy, and governance cost of global consensus even when observers only need local causal accountability.

Æsahættr addresses these tensions through four architectural principles:

1. **Geometry is canonical integer identity.** Every finite payload and every nested container has an exact, deterministic combinatorial address in the quadratic Mandelbrot set $M$, computed solely in arbitrary-precision integer arithmetic (`bigint`). Derived floating-point coordinates never participate in equality.
2. **Profinite spacetime without `prev` pointers in `core/`.** A prime tick $p \in \mathbb{P}$ binds to space through $`\mathbb{Z}_2`$ and to observer-selected temporal topologies through $`\widehat{\mathbb{Z}}_{\text{odd}}`$, giving every spacetime molecule $\lvert p, a\rangle$ local anti-spoofing verification without global state or wire-level user identity.
3. **Relativistic celestial navigation.** Lifting $M$ onto $S^2 = \partial\mathbb{H}^3$ and navigating with the double cover $M \in \mathrm{SL}(2,\mathbb{C})\twoheadrightarrow\mathrm{SO}^+(3,1)$ eliminates perspective FOV distortion, interior-shell clipping, and `f64` Möbius cancellation.
4. **Historical immutability via mutual witnessing.** Layer 0 establishes *mathematical* immutability (a molecule is a timeless arithmetic fact). Layer 1 establishes *historical* immutability: peers publish content-addressed causal snapshots (`prevCIDs`), pin observed peers into their own lightcones, and prove offline history rewrites cryptographically upon reconnect — with zero global ledger.

---

## 2. Layer 0: Pure-Integer Combinatorial Spacetime (`core/`, v0.4)

Layer 0 (`mvp-0/core/`) is frozen behind a static boundary checker forbidding imports from `numerics/`, `storage/`, `userland/`, `view/`, or external packages.

### 2.1 Canonical External Angles and Terminated Dyadic Leaves

Under the quadratic polynomial $f_c(z) = z^2 + c$, rational external angles $\theta \in [0, 1)$ evolve under the doubling map $\sigma(\theta) = 2\theta \bmod 1$ and admit unique reduced preperiodic binary expansions `.u(v)` (`core/word/`), represented purely by `(preperiod: number, period: number, bits: bigint)`.

- **Leaves (arbitrary finite payloads):** Any $L$-bit byte string (MSB-first, UTF-8 for text) representing integer $N \in [0, 2^L - 1]$ maps injectively to the terminated dyadic Misiurewicz external angle:

$$\theta(w) = .w1(0) = \frac{2N + 1}{2^{L+1}}$$

  The mandatory trailing `1` bit disambiguates length from trailing zero bytes. The empty payload (`""`, $L = 0$) maps to the unique root tip $\frac{1}{2} = .1(0)$, which Layer 1 reuses as a canonical empty visit marker.
- **Centers / Containers (Lavaurs root pairs):** A hyperbolic component of exact period $n \ge 1$ is uniquely identified by its Lavaurs characteristic root-ray pair $`(B_0, B_1)`$ of binary blocks of length $n$ (`core/combinatorics/`). Every tuning alphabet accepted by `core/` must pass `isValidRootPair(B0, B1)` locally in pure `bigint` arithmetic (verified against Lavaurs Corollary 3.3 counts $\nu(n)$ for all periods $n = 1 \dots 12$).

### 2.2 Associative Tuning and Factorized Addresses

Entering a baby Mandelbrot copy $`M_A`$ anchored at root pair $`A = (B_0, B_1)`$ acts on any model word $w$ by symbol substitution (`core/tuning/`):

$$\hat{T}_A(0) = B_0, \qquad \hat{T}_A(1) = B_1, \qquad \hat{T}_A |w\rangle = |A \cdot w\rangle$$

Tuning is associative and strictly order-preserving on $\mathbb{R}/\mathbb{Z}$. Crucially, naïvely expanding nested tuning chains produces exponential bit blowup ($\lvert B_0\rvert^d$ at nesting depth $d$). Æsahættr therefore stores every `Address` (`core/address/`) in **factorized form**:

$$a = \bigl(\text{kind} \in \{\text{model-leaf},\, \text{center},\, \text{tuned-leaf}\},\; \text{bases} = [A_1, \dots, A_d],\; \text{modelWord}\bigr)$$

Containment, wake membership, and cross-base equivalence operate directly on the factorized representation via lazy bit-stream comparison without ever flattening deep chains.

### 2.3 Direct Prime Axis and Profinite Splitting

Rather than tracking a global ordinal $n = \pi(p)$ or embedding `prev` hash links in `core/`, ticks are prime integers $p \ge 2$ directly (`#0Timeline`). Local primality (`core/time/primes.ts`) is enforced via deterministic 12-base Miller–Rabin (provably exact for all $p < 3.317 \times 10^{24} \approx 2^{81}$) combined with a strong Lucas probable-prime test (**strengthened Baillie–PSW**) for all $p \ge 2^{81}$.

The profinite integers split canonically into two algebraically orthogonal rings:

$$\widehat{\mathbb{Z}} \;=\; \varprojlim_n \mathbb{Z}/n\mathbb{Z} \;\cong\; \underbrace{\mathbb{Z}_2}_{\text{spatial groove }\Phi_L(p)} \;\times\; \underbrace{\prod_{q \ge 3\text{ odd prime}} \mathbb{Z}_q}_{\text{Prüfer temporal topology }\widehat{\mathbb{Z}}_{\text{odd}}}$$

1. **Spatial Groove** $`\Phi_L(p)`$ in $`\mathbb{Z}_2`$ (`PHI_VERSION = 2`, `bitrev-dyadic`):

$$\Phi_L(2) = 0, \qquad \Phi_L(p) = \mathrm{rev}_L\!\left(\frac{p - 1}{2}\right) \in \{0, \dots, 2^L - 1\} \quad (p \ge 3)$$

   where $\mathrm{rev}_L$ reverses the lowest $L$ bits. The groove is strictly prefix-nested across $L$, and the protocol pins the cell width deterministically from $p$ with **zero wire overhead**:

$$L(p) = \mathrm{clamp}\!\left(\left\lfloor \frac{\mathrm{bitLength}(p)}{4} \right\rfloor,\; 4,\; 12\right)$$

   Pinning $L(p)$ eliminates sender-controlled lightcone inflation: an adversary cannot claim a looser cell width on wire to forge groove consistency.

2. **Prüfer Temporal Lenses** in $`\widehat{\mathbb{Z}}_{\text{odd}}`$ (`core/time/prufer.ts`):
   A temporal branch is a clopen ball:

$$U(r, Q) = \{ p \in \mathbb{P} : p \equiv r \pmod Q \}, \qquad Q \ge 1 \text{ odd},\; \gcd(r, Q) = 1$$

   with `ROOT_TIMELINE` $= U(0, 1)$. This topology yields four algebraic properties with zero protocol special-casing:
   - **CRT space–time orthogonality:** Because $\gcd(Q, 2^{L+1}) = 1$ for every odd $Q$, any temporal lens $U(r, Q)$ and spatial groove cell $`\Phi_L(p)`$ combine into a unique arithmetic progression modulo $Q \cdot 2^{L+1}$, guaranteeing infinitely many valid primes by Dirichlet's theorem (`findEraNear`).
   - **Disjoint forks:** Distinct residues $`r_1 \not\equiv r_2 \pmod q`$ modulo the same odd prime $q$ share zero primes.
   - **Synchronous meeting channels:** Coprime lenses $`U(r_A, Q_A)`$ and $`U(r_B, Q_B)`$ intersect infinitely often at $`U(r_{AB}, \mathrm{lcm}(Q_A, Q_B))`$.
   - **Hierarchical dilation:** Divisibility $`Q_1 \mid Q_2`$ nests sub-timelines and naturally dilates tick density by $1/\varphi(Q)$ (checked against the Bombieri–Vinogradov equidistribution regime $Q \cdot 2^{L+1} \le \sqrt{p}$).

### 2.4 Wire Format (`RECORD_VERSION = 4`) and Local Anti-Spoofing

`core/record/` defines three canonical binary frames using unsigned LEB128 `varUint` integers:

- **Standalone Mint `|p, a⟩` (`0x04`):** `0x04 || varUint(p) || FactorizedAddressBody(place)`. Contains **no timeline tag and no owner ID**. A single molecule simultaneously passes every Prüfer lens $\langle Q, r\rvert$ satisfying $p \equiv r \pmod Q$.
- **Anchor-Relative Mint (`0x84`):** Encodes `{ popCount, pushBases }` relative to a session anchor stack `anchorBases`, bounding per-mint wire cost to $O(1)$ bytes even at fractal nesting depth $10^6$.
- **Handshake Invite (`0x04`):** `(⟨Q, r|, |p, a⟩)` explicitly introduces a peer to a Prüfer lens alongside a witnessing molecule $p \in U(r, Q)$.

Every create, deserialize, and verify call enforces five local invariants without network access: (1) `isPrimeBigInt(p)`, (2) valid Prüfer `TimelineBall` on Invites, (3) `isValidRootPair` on every base alphabet, (4) protocol-pinned $L(p)$ groove consistency, and (5) strict `AddressKind` / word / padding / DoS bounds.

---

## 3. Minimal Bra-Ket Grammar, Derived Geometry & Lorentz `#camSphere`

### 3.1 Separating Objective State from Subjective Observation

To make the Layer-0 / `#userLand` boundary explicit in both prose and code, Æsahættr adopts a four-symbol Bra-Ket notation mapped 1-to-1 to concrete types:

- **Ket** $`\lvert p, a\rangle`$: Objective, identity-free `core/` `Mint`.
- **Bra** $`\langle Q, r\rvert`$ or $`\langle H, q\rvert`$: Subjective observer lens (`TimelineBall` polarizer or `#camSphere` frustum anchored at container $H$).
- **Operators** $`\hat{T}_A, \hat{\Pi}_{Q,r}, \hat{M}_H^{-1}`$: Lavaurs tuning, Prüfer projection ($\hat{\Pi}^2 = \hat{\Pi}$), and hyperbolic rebase.
- **Bracket** $`\langle \text{lens} \mid \text{state}\rangle`$: Subjective evaluation or viewport projection:

$$\text{pixel} \;=\; \underbrace{\langle H, q \mid}_{\text{\#camSphere frustum}} \;\underbrace{\hat{M}_H^{-1}}_{\text{soft-rebase}} \;\underbrace{\hat{\Pi}_{Q,r}}_{\text{Prüfer polarizer}} \;\underbrace{\lvert p, a\rangle}_{\text{raw core/ Mint}}$$

### 3.2 Derived Geometry (`numerics/`)

`mvp-0/numerics/` computes derived coordinates strictly outside equality:
- **Ray landing & rigorous interval-arithmetic Krawczyk certification (`ray.ts`, `newton.ts`, `interval.ts`, `krawczyk.ts`):** Traces external rays to $\partial M$ and refines hyperbolic centers / Misiurewicz points with deflated Newton in `f64`. Every solved landmark is then rigorously certified via a zero-dependency **directed-rounding IEEE-754 interval arithmetic** engine (`nextDown`/`nextUp` binary64 ULP stepping) evaluating the Moore/Rump complex Krawczyk operator:

$$K(B) \;=\; c_0 - Y \cdot F([c_0]) + \bigl(1 - Y \cdot F'(B)\bigr)(B - c_0)$$

  Confirming $K(B) \subset \mathrm{int}(B)$ (with exact sub-period exclusion $0 \notin f_B^d(0)$ for all proper divisors $d \mid p$) proves existence, uniqueness, and simplicity of the root $c^* \in B$, outputting a self-contained, independently verifiable `KrawczykCertificate` (`verifyKrawczykCertificate()`, exposed via `POST /v1/certify` and `aesa certify`).
- **Green's potential & 3D lifts:** Maps escape potential $G_M(c)$ and local scale altitude into the Poincaré Bulk Ball $B^3 \cong \mathbb{H}^3$ and Hopf fibration $S^3 \to S^2$.
- **Soft-rebasing (`FrameStack`):** Descending into a baby copy $M_A$ resets the local straightened coordinate frame to `halfW = 1.9`, eliminating `f64` underflow across arbitrary nesting depths. For deep 2D boundary zooms past `halfW < 1e-13`, BigInt reference-orbit perturbation (`perturbation/`) renders smooth escape tiles cleanly.
 
### 3.3 Exact SL(2, ℂ) Double-Cover Lorentz Sky Camera (`#camSphere`)

Early 3D prototypes that placed mints on an interior ball shell ($r \approx 0.75$) and translated the camera via gyrovector Möbius addition (`mobiusAddB3`) encountered two fundamental failures: (i) the observer flew *past* the interior shell at $\approx 3\times$ zoom, flipping tight sibling constellations behind the camera before they could separate; and (ii) composing boosts as $a \in B^3$ suffered catastrophic $1 - \lvert a\rvert^2 \to 0$ `f64` cancellation past rapidity $\rho \approx 15$ alongside Wigner–Thomas rotation drift.

`#camSphere` (`mvp-0/view/lorentz.js`) resolves both issues using the exact group isomorphism

$$\mathrm{Isom}^+(\mathbb{H}^3) \;\cong\; \mathrm{PSL}(2, \mathbb{C}) \;\cong\; \mathrm{SO}^+(3, 1)$$

while storing the camera in the **numerically stabler double-cover representation** $M \in \mathrm{SL}(2,\mathbb{C})$ (flat 8 real components of a $2\times 2$ complex matrix with $\det M = 1$), rather than a $4\times 4$ matrix $L \in \mathrm{SO}^+(3,1)$. Matrix entries then grow only as $e^{\rho/2}$ instead of $e^{\rho}$, which avoids the Minkowski Gram–Schmidt cancellation cliff that destroys a stored $4\times 4$ $L$ around $\rho \approx 18$ when $\gamma^2 \sim 10^{16}$ exhausts `f64` significand bits.

Active-container molecules, child portals, groove rays, and the stereographically wrapped Mandelbrot boundary live on the celestial boundary $S^2 = \partial\mathbb{H}^3$ as unit directions $\mathbf{s}$. Projection lifts $\mathbf{s}$ to a spinor $u \in \mathbb{C}^2$, applies $v = M u$, and recovers the camera direction via the Hopf map (with a Doppler / conformal stretch factor from the same evaluation):

$$\mathbf{d}_{\text{cam}} = \frac{\bigl(2\mathrm{Re}(\bar v_0 v_1),\; 2\mathrm{Im}(\bar v_0 v_1),\; |v_0|^2 - |v_1|^2\bigr)}{|v_0|^2 + |v_1|^2}$$

Head rotations left-multiply by $\mathrm{SU}(2)$ elements (unit quaternions), forward/backward flight left-multiplies by Hermitian boosts $`B_z(\Delta\rho)`$, and floating-point drift is corrected by the exact renormalization $M \leftarrow M / \sqrt{\det M}$ (inverse is the ordinary $\mathrm{SL}(2,\mathbb{C})$ inverse). Flying into a constellation produces exact **relativistic aberration of starlight** — conformal magnification $e^{+\rho}$ ahead with zero FOV distortion — verified jitter-free through $\rho \approx 32$ ($\sim 10^{14}\times$ in `f64`) before `FrameStack` hands off to deeper containers. Exact polar decomposition $M = U\cdot B$ with $U \in \mathrm{SU}(2)$ recovers pure head orientation $`q_{\text{cam}}`$ to render parent/outer-lineage molecules on a concentric outer ancestor shell so spatial context never disappears.

---

## 4. Layer 1: Mutual Witnessing, Wave Headers & Multimedia Indirection

Layer 0 proves that a molecule is *mathematically valid* forever, but pure arithmetic cannot stop an offline actor from discarding an unshared molecule and publishing a conflicting history. Layer 1 (`mvp-0/storage/` & `mvp-0/userland/`) provides **historical immutability** without global consensus.

### 4.1 Content-Addressed IPLD Witness DAG (`storage/dag.ts`)

Every persisted artifact is addressed by deterministic **CIDv1 base32** (`storage/cid.ts`): raw v4 molecules and media chunks use `CODEC_RAW` (`0x55`, `bafkrei...`); canonical JCS-ordered `WitnessSnapshot` and `MediaManifest` blocks use `CODEC_DAG_JSON` (`0x0129`, `baguqee...`).

Each `WitnessSnapshot` commits to `{ version, trigger, workspace, createdAt, prevCIDs, mintCIDs, spectrum, witnessSig? }`, cut automatically at publication boundaries (`mint-close`, `witness-absorb`, `visit-handoff`, or voluntary `checkpoint`).

- **Cost of observation = causal pinning:** When Peer B pulls or imports Peer A's snapshot $`S_A`$, Peer B verifies every mint's CID and groove proof, verifies $`S_A`$'s signature, and appends `CID(S_A)` into Peer B's own `prevCIDs`.
- **Provable offline equivocation (`detectEquivocation`):** If an author keypair signs two snapshot tips $`S_1, S_2`$ such that neither descends from the other in the `prevCIDs` DAG, any peer holding both tips constructs a self-contained cryptographic **equivocation proof** (`EquivocationProof`) — enabling local quarantine or reputation penalties in `#userLand` without a blockchain or global clock.
- **Non-destructive workspaces:** Switching workspaces moves the active head pointer while leaving all previously minted CID blocks immutable on disk.

### 4.2 Post-Quantum `#userLand` Envelopes (`userland/envelope.ts`)

Authorship is strictly optional and algorithm-agile. Using Node 24's native `node:crypto`, snapshot envelopes support `ed25519` alongside NIST post-quantum standards **`ml-dsa-44`**, **`ml-dsa-65`** (FIPS 204), and **`slh-dsa-sha2-128s`** (FIPS 205), with zero modifications to `core/` v4 wire bytes.

### 4.3 Particle / Wave Duality (`storage/spectrum.ts`)

Lossless v4 blocks act as the *particle* layer. Alongside them, every snapshot carries a compact fixed-size **wave header** (`SpectralDigest`): a 32-bin circular angle histogram of model angles in $[0, 1)$ transformed via normalized DFT power harmonics, plus nesting-depth profile and empty-visit fraction. Peers compare wave headers in $O(1)$ via cosine similarity (`spectralSimilarity`) to measure sky resonance before transferring full IPLD bundles.

### 4.4 Multimedia Payloads via 36-Byte Pointer Indirection (`storage/media.ts`)

Embedding raw megabyte media directly as external angles would create millions of dyadic bits. Instead, Layer 1 splits arbitrary files, images, audio, video, or fetched URL snapshots into deterministic **256 KiB `raw` chunks** indexed by a canonical `dag-json` `MediaManifest`, and mints a fixed **36-byte deterministic leaf payload** into `core/`:

$$\text{leaf} = \underbrace{\texttt{0x41 0x45 0x53 0x41}}_{\text{magic }\texttt{"AESA"}} \;\|\; \mathrm{SHA\text{-}256}(\text{canonical } \text{MediaManifest bytes})$$

The resulting `core/` v4 wire record stays **~53 bytes**, while any peer deterministically reconstructs the exact `MediaManifest` CIDv1 (`decodeMediaLeafPointer`) and reassembles the full payload byte-for-byte.

### 4.5 Cross-Profile Indexing, Spectral Rendezvous, CAR v1 & Live libp2p Mesh

Layer 1 now pairs the witness DAG with four interoperable distribution primitives strictly outside `core/`:

- **Disposable Cross-Profile Indexer (`storage/indexer.ts`):** Sidecar index linking multiple `CutProfile` cuts of the same payload via `sourceSha256`, protocol-pinned 2-adic spatial groove cells `(L, cellIndex)`, and odd-prime Prüfer residues `(q, r)` (`GET /v1/index/lookup`, `POST /v1/index/rebuild`, `aesa index`). Fully disposable and rebuildable from the IPLD blockstore at any time.
- **Zero-Trust Spectral Broker (`storage/broker.ts`):** Self-verifying signed `SpectralBeacon` announcements (`Ed25519` / `ML-DSA` / `SLH-DSA`, zero plaintext) carrying only `headCid`, `SpectralDigest`, Prüfer CRT hints, and reachable endpoints. Ranks resonant peers in $O(N)$ via `spectralSimilarity`, filters by Prüfer CRT compatibility, and flags concurrent head divergence (`POST /v1/broker/announce`, `POST /v1/broker/match`, `aesa announce` / `discover`).
- **Standard IPLD CAR v1 & IPFS Bridge (`storage/car.ts`, `transport/ipfs-bridge.ts`):** Zero-dependency standard CAR v1 (`application/vnd.ipld.car`) export/import with per-block CIDv1 SHA-256 multihash verification, compatible with Kubo (`ipfs dag import` / `/api/v0/dag/import`) and trustless IPFS gateways (`/ipfs/<cid>?format=car`).
- **Real libp2p Mesh (`transport/libp2p-node.ts`):** Live `TCP` + `Noise` + `Yamux` + `GossipSub` + `mDNS` / `Bootstrap` peer mesh subscribing to `/aesa/v1/beacons`, optional Prüfer-lens topics `/aesa/v1/prufer/<Q>/<r>`, and `/aesa/v1/equivocations`. Resonant peers auto-sync CAR v1 deltas directly over encrypted `/aesa/v1/car-sync/1.0.0` streams (with seamless HTTP `/v1/sync/pull` fallback) and propagate verified `EquivocationProof`s across the mesh.

---

## 5. Implementation & Empirical Verification

The reference implementation (`mvp-0/`) is written in strict TypeScript on Node.js ≥ 24. `core/` v0.4, `numerics/`, and `storage/` have **zero** external runtime dependencies; `transport/` layers standard `libp2p` modules strictly outside the frozen core boundary.

| Layer | Directory | Responsibility | Purity / Verification |
| --- | --- | --- | --- |
| **Layer 0** | `core/` | 13 files (4,237 LOC): `word`, `codec`, `combinatorics`, `tuning`, `address`, `time`, `record` v4 | Enforced by `npm run check:boundary`: **0** numerics/external imports |
| **Verified Kernel & WASM** | `bend/` | 16 Bend 2 modules, 53 law declarations (Baillie-PSW Strong Lucas, Lavaurs root pairs, $\Phi$ v2, Prüfer CRT, observation/evidence-loss/deliberation/bounded-inspection laws, v4 + `0x84` codec, fork-join batch) + freestanding `wasm/aesa-verifier.wasm` (0 imports, 32 KiB Brotli) | `bend --check-only` (`ALL PROOFS CHECK`) + byte-for-byte TS/WASM parity & 1,024-molecule batch |
| **Geometry** | `numerics/` | Directed-rounding IEEE-754 interval arithmetic, Moore/Rump Krawczyk certifier, ray landing, Green potential, `FrameStack`, BigInt perturbation, $\mathbb{H}^3$ / Hopf $S^3$ | Verified across ULP soundness, periods 1–7 centers, Misiurewicz points & tamper rejection |
| **Layer 1 & `#userLand`** | `storage/`, `session/`, `userland/` | Atomic batched CIDv1 IPLD blockstore, CAR v1, `WitnessDagStore`, `CrossProfileIndexer`, `SpectralBroker`, DFT wave headers, `AESA` media chunking, `CutProfile` v1, `AES-256-GCM` AEAD vaults, Ed25519 / PQ envelopes, `ProjectionPlan` | Verified across crash-safe reboots, cold index rebuilds, PQ signatures, CAR integrity & fork proofs |
| **Transport & Interfaces** | `transport/`, `relay/`, `api/`, `cli/`, `view/`, `index.ts` | Live libp2p mesh (TCP/Noise/Yamux/GossipSub/mDNS + `/aesa/v1/car-sync/1.0.0`), Kubo/IPFS bridge, multi-tenant Blind Witness Relay (`HTTP 402` `L402`/`XMR402`, strict `AENC` blind mode, `aesa watch`), bounded REST v1 + JSON-RPC 2.0 + `0x84`/CAR streams, `openAesaNode` SDK, headless `aesa` CLI, dual-runtime Node & zero-server static browser `#camSphere` $\mathrm{SL}(2,\mathbb{C})$ explorer (`aesa-worker.js` + IndexedDB + CAR v1) | Verified via live 3-node libp2p mesh sync, blind relay folder sync, equivocation gossip, broker discovery, HTTP delta sync, static Web Worker bundle & benchmark |

**Verification Suite Results (`npm run check:bend && npm run --silent verify:substrate`):**
- **57 / 57 test suites, 292 / 292 tests passing** (covering frozen `core/` v0.4, interval Krawczyk, indexer/broker, CAR v1, live 3-node libp2p mesh, multi-tenant Blind Witness Relay & encrypted `aesa watch` sync, Bend 2 proof-checked parity, standalone zero-import WASM verification, `$0` WebRTC + Nostr P2P swarm protocol, content-pointer / Markdown / Base Reader recomposition, the self-hosting `core/` source quine round-trip, Chronoscope §1–§4 replay & 256-subset evidence lattice, deliberation & bounded-inspection kernels, Deliberation Theatre, and one-sky Sources / portable inquiry CARs).
- **Self-Hosting Mathematical Quine (`userland/self-quine.ts`, `tests/vectors/self-quine.test.ts`, `npm run mint:self`):** All 13 frozen `core/` TypeScript files plus `aesa-verifier.wasm.sha256` (139.2 KiB source) mint in pure integer arithmetic (~2.3 s) under a single root minibrot (`Root M → aesahaettr`) with a self-describing on-wire `MANIFEST` and export to standard IPLD CAR v1 (`site/aesa-core.car`, 182.3 KiB, 319 v4 molecules). Cold re-import into an empty store recovers every source file byte-for-byte identically (100% SHA-256 match) in ascending prime $p$ order without out-of-band metadata.
- **Verified Bend 2 Kernel & Zero-Import WASM (`tests/vectors/bend-core.test.ts`, `tests/vectors/wasm-verifier.test.ts`, `npm run check:bend`):** All 16 Bend 2 modules (53 law declarations) pass `bend --check-only` (`ALL PROOFS CHECK`), matching `core/` v0.4 byte-for-byte across Baillie-PSW (including $> 2^{81}$ Strong Lucas cosmic primes), all period 2–6 Lavaurs root pairs + forged pairs, Prüfer CRT intersections, v4 Mint/Invite/`0x84` RelativeMint decoding, fork-join batches, and the observation, evidence-loss, deliberation, and bounded-inspection laws. The freestanding `wasm32` build (`bend/wasm/aesa-verifier.wasm`, `250.0 KiB` raw / `32.0 KiB` Brotli, zero external imports) verifies a 1,024-molecule mixed batch cleanly inside linear memory in both Node 24 and browsers.
- **Combinatorics & Tuning:** Exact Lavaurs pair counts matching Corollary 3.3 for periods $n = 1 \dots 12$; exact center-partner lookup for periods $2 \dots 9$; deep nested tuning and lazy equality verified without flat expansion.
- **Interval Krawczyk Certification (`tests/vectors/krawczyk.test.ts`):** Directed-rounding ULP enclosure soundness verified across cancellation and subnormals; period 1–7 centers and Misiurewicz landmarks certified in ~0.12 ms/cert (`rigorousRadius ~ 10^{-15}`, `contractionBound ~ 10^{-14}`); tampered, sub-period, and multi-root boxes deterministically rejected.
- **Spacetime & Prüfer CRT:** Cosmic-depth AP-jump minting at $p \sim 10^{26}$ within Bombieri–Vinogradov bounds; disjoint forks vs. synchronous CRT intersections $U(1, 3) \cap U(2, 5) = U(7, 15)$; anti-spoofing rejection of composite ticks, forged cell widths, invalid root pairs, and malformed padding.
- **Lorentz / spinor camera:** $\det M = 1$ renormalization, $M M^{-1} = I$, conformal $e^\rho$ magnification, and polar $M = U\cdot B$ verified through $\rho \approx 32$ (past the old $4\times 4$ Gram–Schmidt cliff at $\rho \approx 18$).
- **Cross-Profile Indexer, Spectral Broker, CAR v1 & Live 3-Node libp2p Mesh (`tests/vectors/broker-indexer.test.ts`, `tests/vectors/car-libp2p.test.ts`, `scripts/bench.ts`):** 1,000-mint batched flush at ~4,750 mints/s, cross-profile cold rebuild in ~56 ms (0.6 ms lookup), CAR v1 1,036-block export in ~25 ms and verified import in ~105 ms, and direct Noise/Yamux libp2p CAR stream sync of 1,033 mints in ~214 ms; live 3-node GossipSub mesh auto-syncs AEAD-sealed payloads and propagates `EquivocationProof`s across peers upon forked-history detection.

---

## 6. Threat Model, Limitations & Future Work

- **Prüfer Dilation & Wire Scaling:** Multiplying many distinct odd primes $`Q = q_1 q_2 \cdots q_d`$ dilates local tick density by $1/\varphi(Q)$ and pushes the Bombieri–Vinogradov threshold $(Q \cdot 2^{L+1})^2$ upward. Shallow independent observers should partition residues within a shared modulus $Q$ (or prime-power tree $q^k$) rather than stacking distinct prime factors arbitrarily.
- **Sybil Bounds on Anonymous Visit Mass:** Because Layer-0 molecules are identity-free, raw counts of anonymous empty visit mints (`|p, (bases, .1(0))⟩`) cannot serve as Sybil-resistant popularity without `#userLand` weighting by witnessed peer diversity, author reputation, or groove tightness.
- **Equivocation Scope:** Provable equivocation requires a signed `#userLand` witness envelope; completely unsigned molecules remain mathematically verifiable in Layer 0 but cannot prove that two divergent histories came from the same actor.
- **Future Work:**
  1. **Expanded Bend 2 Layer-1 proofs & browser-side vault tooling:** extend formal Bend 2 verification (`bend --verdict`) from Layer-0 grooves/codecs into selected Layer-1 CAR/Merkle checks, add 1-click `.tar` directory extraction for multi-file containers inside `#camSphere`, and wire optional browser-side Blind Witness Relay encrypted vault sync.
  2. **NAT traversal & relay hardening for public internet meshes:** add libp2p Circuit Relay v2 / AutoNAT / WebSocket-TLS / WebTransport listeners and encrypted at-rest keystore support (`identity.json` sealing) for unattended public deployments.
  3. Optional ECPP primality certificates if deployment ticks ever exceed the $2^{81}$ deterministic Miller–Rabin ceiling and require proof beyond strengthened Baillie–PSW.

---

## 7. Authorship Attestation

Layer 0 remains identity-free. Separately, this release publishes under `identity/` **ABF identity keys** (Ed25519 and ML-DSA-65 SPKI) with detached dual signatures over a fixed authorship statement binding the author handle, domain `aesahaettr.com`, and repository. Verification: `node mvp-0/scripts/seal-identity.mjs --verify`. See `docs/05-identity-and-commitments.md`.

*(Appendix only, not a product claim: the same folder holds a blind SHA-256 reservation that would let ABF refute spoof “official” cryptographic assets if that ever became necessary. Æsahættr has no token/ICO roadmap.)*

---

## Acknowledgments

Æsahættr originated from an iterative design dialogue led by **ABF** (`affineBottFock`), who formulated the core cosmological intuition, topological constraints, and architectural direction. **Gemini 4 Neon** and **Grok Build** (xAI) co-developed the formal specifications, proofs, reference implementation (`mvp-0`), tooling, and technical documentation across the milestone push.
