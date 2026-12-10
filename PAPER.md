# Æsahættr: A Pure-Integer Combinatorial Spacetime for Content-Addressed Places, Profinite Timelines, and Consensus-Free Witnessing

> *"This knowledge is not for free — it changes both, and the mirror ripples in acknowledgment. Its chaotic workings make it a certainty that every bite of the apple induces correlated ripples. It also guarantees the impossibility of reconstructing the apple by interpreting the ripples in the mirror."*
> — *Genesis: A Theological Story* (`docs/00-genesis.md`)

**Authors:** ABF (`affineBottFock`), Gemini 4 Neon, & Grok Build (xAI)  
**Project:** `aesahaettr.com`  
**Status:** Technical Paper (v0.4 Core / M8 Reference Implementation)

---

## Abstract

Decentralized spatial and archival systems routinely couple three concerns that do not belong together: (1) *where* a piece of data sits (often represented by fragile floating-point coordinates or arbitrary server-assigned IDs), (2) *when* an event occurred (typically enforced by a global total-ordering blockchain or trusted wall clock), and (3) *who* authored it (baked into every wire record).

We present **Æsahættr**, a strictly layered architecture that separates **mathematical immutability (Layer 0)** from **derived geometric visualization** and **historical social immutability (Layer 1)**. Layer 0 (`core/`, v0.4) is a zero-dependency, pure arbitrary-precision integer (`bigint`) specification that maps arbitrary finite byte strings and nested containers onto exact combinatorial addresses of the quadratic Mandelbrot set $M$ via Lavaurs characteristic root-ray pairs and associative tuning. Time is anchored directly to the prime numbers $\mathbb{P}$ without `prev` hash-chains or global ordinals; the canonical profinite splitting $\widehat{\mathbb{Z}} \cong \mathbb{Z}_2 \times \widehat{\mathbb{Z}}_{\text{odd}}$ couples each prime $p$ to a deterministic spatial groove cell $\Phi_L(p)$ in $\mathbb{Z}_2$ while reserving $\widehat{\mathbb{Z}}_{\text{odd}}$ for orthogonal **Prüfer temporal lenses** $U(r, Q)$ that provide disjoint forks, hierarchical time dilation, and Chinese Remainder Theorem (CRT) meeting channels. Standalone `v4` molecules $|p, a\rangle$ carry zero owner identity and zero timeline tags on wire.

Above this frozen core, we construct: (i) a derived geometric engine (`numerics/`) and interactive first-person celestial viewer (`#camSphere`) driven by the exact group isomorphism $\mathrm{Isom}^+(\mathbb{H}^3) \cong \mathrm{PSL}(2,\mathbb{C}) \cong \mathrm{SO}^+(3,1)$ paired with `FrameStack` soft-rebasing for unbounded fractal depth; and (ii) a Layer-1 content-addressed IPLD Witness DAG (`storage/` & `userland/`) supporting cost-of-observation causal pinning, cryptographically provable offline equivocation detection without global consensus, post-quantum observer envelopes (`ML-DSA-44`, `ML-DSA-65`, `SLH-DSA`), compact 32-bin DFT wave headers for $O(1)$ gossip similarity, and 36-byte deterministic media indirection pointers. We evaluate the complete TypeScript reference implementation (`mvp-0`), verified by a mechanically enforced purity boundary (`13` core files, zero external/numeric imports) and `26` automated test suites (`119` passing tests) including crash-safe batched storage, `CutProfile` v1 deterministic cutting, `AES-256-GCM` / `scrypt` AEAD payload vaults, `0x84` anchor-relative wire streams, and live **two-node HTTP** incremental `?since=` delta sync with media replication and equivocation proofs. Wide-area / IPFS / libp2p discovery remains Future Work built on this protocol groundwork.

---

## 1. Introduction & Motivation

Content-addressed networks such as IPFS solve *exact identity* for opaque byte blobs, but hash digests destroy spatial and semantic locality: flipping a single bit teleports a blob to an unrelated point in a flat 256-bit namespace. Conversely, spatial indexes and virtual worlds rely on floating-point coordinates (`IEEE-754 f64`) that exhaust precision near $10^{-15}$ and cannot serve as deterministic, cross-platform equality keys. Meanwhile, decentralized state systems frequently conflate *verifying an artifact* with *ordering global history*, paying the latency, energy, and governance cost of global consensus even when observers only need local causal accountability.

Æsahættr addresses these tensions through four architectural principles:

1. **Geometry is canonical integer identity.** Every finite payload and every nested container has an exact, deterministic combinatorial address in the quadratic Mandelbrot set $M$, computed solely in arbitrary-precision integer arithmetic (`bigint`). Derived floating-point coordinates never participate in equality.
2. **Profinite spacetime without `prev` pointers in `core/`.** A prime tick $p \in \mathbb{P}$ binds to space through $\mathbb{Z}_2$ and to observer-selected temporal topologies through $\widehat{\mathbb{Z}}_{\text{odd}}$, giving every spacetime molecule $|p, a\rangle$ local anti-spoofing verification without global state or wire-level user identity.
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
- **Centers / Containers (Lavaurs root pairs):** A hyperbolic component of exact period $n \ge 1$ is uniquely identified by its Lavaurs characteristic root-ray pair $(B_0, B_1)$ of binary blocks of length $n$ (`core/combinatorics/`). Every tuning alphabet accepted by `core/` must pass `isValidRootPair(B0, B1)` locally in pure `bigint` arithmetic (verified against Lavaurs Corollary 3.3 counts $\nu(n)$ for all periods $n = 1 \dots 12$).

### 2.2 Associative Tuning and Factorized Addresses

Entering a baby Mandelbrot copy $M_A$ anchored at root pair $A = (B_0, B_1)$ acts on any model word $w$ by symbol substitution (`core/tuning/`):

$$\hat{T}_A(0) = B_0, \qquad \hat{T}_A(1) = B_1, \qquad \hat{T}_A |w\rangle = |A \cdot w\rangle$$

Tuning is associative and strictly order-preserving on $\mathbb{R}/\mathbb{Z}$. Crucially, naïvely expanding nested tuning chains produces exponential bit blowup ($|B_0|^d$ at nesting depth $d$). Æsahættr therefore stores every `Address` (`core/address/`) in **factorized form**:

$$a = \bigl(\text{kind} \in \{\text{model-leaf},\, \text{center},\, \text{tuned-leaf}\},\; \text{bases} = [A_1, \dots, A_d],\; \text{modelWord}\bigr)$$

Containment, wake membership, and cross-base equivalence operate directly on the factorized representation via lazy bit-stream comparison without ever flattening deep chains.

### 2.3 Direct Prime Axis and Profinite Splitting

Rather than tracking a global ordinal $n = \pi(p)$ or embedding `prev` hash links in `core/`, ticks are prime integers $p \ge 2$ directly (`#0Timeline`). Local primality (`core/time/primes.ts`) is enforced via deterministic 12-base Miller–Rabin (provably exact for all $p < 3.317 \times 10^{24} \approx 2^{81}$) combined with a strong Lucas probable-prime test (**strengthened Baillie–PSW**) for all $p \ge 2^{81}$.

The profinite integers split canonically into two algebraically orthogonal rings:

$$\widehat{\mathbb{Z}} \;=\; \varprojlim_n \mathbb{Z}/n\mathbb{Z} \;\cong\; \underbrace{\mathbb{Z}_2}_{\text{spatial groove }\Phi_L(p)} \;\times\; \underbrace{\prod_{q \ge 3\text{ odd prime}} \mathbb{Z}_q}_{\text{Prüfer temporal topology }\widehat{\mathbb{Z}}_{\text{odd}}}$$

1. **Spatial Groove $\Phi_L(p)$ in $\mathbb{Z}_2$ (`PHI_VERSION = 2`, `bitrev-dyadic`):**
   $$\Phi_L(2) = 0, \qquad \Phi_L(p) = \mathrm{rev}_L\!\left(\frac{p - 1}{2}\right) \in \{0, \dots, 2^L - 1\} \quad (p \ge 3)$$
   where $\mathrm{rev}_L$ reverses the lowest $L$ bits. The groove is strictly prefix-nested across $L$, and the protocol pins the cell width deterministically from $p$ with **zero wire overhead**:
   $$L(p) = \mathrm{clamp}\!\left(\left\lfloor \frac{\mathrm{bitLength}(p)}{4} \right\rfloor,\; 4,\; 12\right)$$
   Pinning $L(p)$ eliminates sender-controlled lightcone inflation: an adversary cannot claim a looser cell width on wire to forge groove consistency.

2. **Prüfer Temporal Lenses in $\widehat{\mathbb{Z}}_{\text{odd}}$ (`core/time/prufer.ts`):**
   A temporal branch is a clopen ball:
   $$U(r, Q) = \{ p \in \mathbb{P} : p \equiv r \pmod Q \}, \qquad Q \ge 1 \text{ odd},\; \gcd(r, Q) = 1$$
   with `ROOT_TIMELINE` $= U(0, 1)$. This topology yields four algebraic properties with zero protocol special-casing:
   - **CRT space–time orthogonality:** Because $\gcd(Q, 2^{L+1}) = 1$ for every odd $Q$, any temporal lens $U(r, Q)$ and spatial groove cell $\Phi_L(p)$ combine into a unique arithmetic progression modulo $Q \cdot 2^{L+1}$, guaranteeing infinitely many valid primes by Dirichlet's theorem (`findEraNear`).
   - **Disjoint forks:** Distinct residues $r_1 \not\equiv r_2 \pmod q$ modulo the same odd prime $q$ share zero primes.
   - **Synchronous meeting channels:** Coprime lenses $U(r_A, Q_A)$ and $U(r_B, Q_B)$ intersect infinitely often at $U(r_{AB}, \mathrm{lcm}(Q_A, Q_B))$.
   - **Hierarchical dilation:** Divisibility $Q_1 \mid Q_2$ nests sub-timelines and naturally dilates tick density by $1/\varphi(Q)$ (checked against the Bombieri–Vinogradov equidistribution regime $Q \cdot 2^{L+1} \le \sqrt{p}$).

### 2.4 Wire Format (`RECORD_VERSION = 4`) and Local Anti-Spoofing

`core/record/` defines three canonical binary frames using unsigned LEB128 `varUint` integers:

- **Standalone Mint `|p, a⟩` (`0x04`):** `0x04 || varUint(p) || FactorizedAddressBody(place)`. Contains **no timeline tag and no owner ID**. A single molecule simultaneously passes every Prüfer lens $\langle Q, r|$ satisfying $p \equiv r \pmod Q$.
- **Anchor-Relative Mint (`0x84`):** Encodes `{ popCount, pushBases }` relative to a session anchor stack `anchorBases`, bounding per-mint wire cost to $O(1)$ bytes even at fractal nesting depth $10^6$.
- **Handshake Invite (`0x04`):** `(⟨Q, r|, |p, a⟩)` explicitly introduces a peer to a Prüfer lens alongside a witnessing molecule $p \in U(r, Q)$.

Every create, deserialize, and verify call enforces five local invariants without network access: (1) `isPrimeBigInt(p)`, (2) valid Prüfer `TimelineBall` on Invites, (3) `isValidRootPair` on every base alphabet, (4) protocol-pinned $L(p)$ groove consistency, and (5) strict `AddressKind` / word / padding / DoS bounds.

---

## 3. Minimal Bra-Ket Grammar, Derived Geometry & Lorentz `#camSphere`

### 3.1 Separating Objective State from Subjective Observation

To make the Layer-0 / `#userLand` boundary explicit in both prose and code, Æsahættr adopts a four-symbol Bra-Ket notation mapped 1-to-1 to concrete types:

- **Ket $|p, a\rangle$:** Objective, identity-free `core/` `Mint`.
- **Bra $\langle Q, r|$ or $\langle H, q|$:** Subjective observer lens (`TimelineBall` polarizer or `#camSphere` frustum anchored at container $H$).
- **Operators $\hat{T}_A, \hat{\Pi}_{Q,r}, \hat{M}_H^{-1}$:** Lavaurs tuning, Prüfer projection ($\hat{\Pi}^2 = \hat{\Pi}$), and hyperbolic rebase.
- **Bracket $\langle \text{lens} \mid \text{state}\rangle$:** Subjective evaluation or viewport projection:

$$\text{pixel} \;=\; \underbrace{\langle H, q \mid}_{\text{\#camSphere frustum}} \;\underbrace{\hat{M}_H^{-1}}_{\text{soft-rebase}} \;\underbrace{\hat{\Pi}_{Q,r}}_{\text{Prüfer polarizer}} \;\underbrace{|p, a\rangle}_{\text{raw core/ Mint}}$$

### 3.2 Derived Geometry (`numerics/`)

`mvp-0/numerics/` computes derived coordinates strictly outside equality:
- **Ray landing & soft ball certification (`ray.ts`, `newton.ts`):** Traces external rays to $\partial M$ and refines hyperbolic centers / Misiurewicz points with deflated Newton in `f64`. When convergence is tight, a **Kantorovich-style sampled-ball check** (`certifyBallHolomorphic`) returns a practical `certifiedRadius` (second-derivative margin + contraction sampled on 8 boundary points). This is *not* yet Moore/Rump interval-arithmetic Krawczyk; see Future Work.
- **Green's potential & 3D lifts:** Maps escape potential $G_M(c)$ and local scale altitude into the Poincaré Bulk Ball $B^3 \cong \mathbb{H}^3$ and Hopf fibration $S^3 \to S^2$.
- **Soft-rebasing (`FrameStack`):** Descending into a baby copy $M_A$ resets the local straightened coordinate frame to `halfW = 1.9`, eliminating `f64` underflow across arbitrary nesting depths. For deep 2D boundary zooms past `halfW < 1e-13`, BigInt reference-orbit perturbation (`perturbation/`) renders smooth escape tiles cleanly.
 
### 3.3 Exact SL(2, ℂ) Double-Cover Lorentz Sky Camera (`#camSphere`)

Early 3D prototypes that placed mints on an interior ball shell ($r \approx 0.75$) and translated the camera via gyrovector Möbius addition (`mobiusAddB3`) encountered two fundamental failures: (i) the observer flew *past* the interior shell at $\approx 3\times$ zoom, flipping tight sibling constellations behind the camera before they could separate; and (ii) composing boosts as $a \in B^3$ suffered catastrophic $1 - |a|^2 \to 0$ `f64` cancellation past rapidity $\rho \approx 15$ alongside Wigner–Thomas rotation drift.

`#camSphere` (`mvp-0/view/lorentz.js`) resolves both issues using the exact group isomorphism

$$\mathrm{Isom}^+(\mathbb{H}^3) \;\cong\; \mathrm{PSL}(2, \mathbb{C}) \;\cong\; \mathrm{SO}^+(3, 1)$$

while storing the camera in the **numerically stabler double-cover representation** $M \in \mathrm{SL}(2,\mathbb{C})$ (flat 8 real components of a $2\times 2$ complex matrix with $\det M = 1$), rather than a $4\times 4$ matrix $L \in \mathrm{SO}^+(3,1)$. Matrix entries then grow only as $e^{\rho/2}$ instead of $e^{\rho}$, which avoids the Minkowski Gram–Schmidt cancellation cliff that destroys a stored $4\times 4$ $L$ around $\rho \approx 18$ when $\gamma^2 \sim 10^{16}$ exhausts `f64` significand bits.

Active-container molecules, child portals, groove rays, and the stereographically wrapped Mandelbrot boundary live on the celestial boundary $S^2 = \partial\mathbb{H}^3$ as unit directions $\mathbf{s}$. Projection lifts $\mathbf{s}$ to a spinor $u \in \mathbb{C}^2$, applies $v = M u$, and recovers the camera direction via the Hopf map (with a Doppler / conformal stretch factor from the same evaluation):

$$\mathbf{d}_{\text{cam}} = \frac{\bigl(2\mathrm{Re}(\bar v_0 v_1),\; 2\mathrm{Im}(\bar v_0 v_1),\; |v_0|^2 - |v_1|^2\bigr)}{|v_0|^2 + |v_1|^2}$$

Head rotations left-multiply by $\mathrm{SU}(2)$ elements (unit quaternions), forward/backward flight left-multiplies by Hermitian boosts $B_z(\Delta\rho)$, and floating-point drift is corrected by the exact renormalization $M \leftarrow M / \sqrt{\det M}$ (inverse is the ordinary $\mathrm{SL}(2,\mathbb{C})$ inverse). Flying into a constellation produces exact **relativistic aberration of starlight** — conformal magnification $e^{+\rho}$ ahead with zero FOV distortion — verified jitter-free through $\rho \approx 32$ ($\sim 10^{14}\times$ in `f64`) before `FrameStack` hands off to deeper containers. Exact polar decomposition $M = U\cdot B$ with $U \in \mathrm{SU}(2)$ recovers pure head orientation $q_{\text{cam}}$ to render parent/outer-lineage molecules on a concentric outer ancestor shell so spatial context never disappears.

---

## 4. Layer 1: Mutual Witnessing, Wave Headers & Multimedia Indirection

Layer 0 proves that a molecule is *mathematically valid* forever, but pure arithmetic cannot stop an offline actor from discarding an unshared molecule and publishing a conflicting history. Layer 1 (`mvp-0/storage/` & `mvp-0/userland/`) provides **historical immutability** without global consensus.

### 4.1 Content-Addressed IPLD Witness DAG (`storage/dag.ts`)

Every persisted artifact is addressed by deterministic **CIDv1 base32** (`storage/cid.ts`): raw v4 molecules and media chunks use `CODEC_RAW` (`0x55`, `bafkrei...`); canonical JCS-ordered `WitnessSnapshot` and `MediaManifest` blocks use `CODEC_DAG_JSON` (`0x0129`, `baguqee...`).

Each `WitnessSnapshot` commits to `{ version, trigger, workspace, createdAt, prevCIDs, mintCIDs, spectrum, witnessSig? }`, cut automatically at publication boundaries (`mint-close`, `witness-absorb`, `visit-handoff`, or voluntary `checkpoint`).

- **Cost of observation = causal pinning:** When Peer B pulls or imports Peer A's snapshot $S_A$, Peer B verifies every mint's CID and groove proof, verifies $S_A$'s signature, and appends `CID(S_A)` into Peer B's own `prevCIDs`.
- **Provable offline equivocation (`detectEquivocation`):** If an author keypair signs two snapshot tips $S_1, S_2$ such that neither descends from the other in the `prevCIDs` DAG, any peer holding both tips constructs a self-contained cryptographic **equivocation proof** (`EquivocationProof`) — enabling local quarantine or reputation penalties in `#userLand` without a blockchain or global clock.
- **Non-destructive workspaces:** Switching workspaces moves the active head pointer while leaving all previously minted CID blocks immutable on disk.

### 4.2 Post-Quantum `#userLand` Envelopes (`userland/envelope.ts`)

Authorship is strictly optional and algorithm-agile. Using Node 24's native `node:crypto`, snapshot envelopes support `ed25519` alongside NIST post-quantum standards **`ml-dsa-44`**, **`ml-dsa-65`** (FIPS 204), and **`slh-dsa-sha2-128s`** (FIPS 205), with zero modifications to `core/` v4 wire bytes.

### 4.3 Particle / Wave Duality (`storage/spectrum.ts`)

Lossless v4 blocks act as the *particle* layer. Alongside them, every snapshot carries a compact fixed-size **wave header** (`SpectralDigest`): a 32-bin circular angle histogram of model angles in $[0, 1)$ transformed via normalized DFT power harmonics, plus nesting-depth profile and empty-visit fraction. Peers compare wave headers in $O(1)$ via cosine similarity (`spectralSimilarity`) to measure sky resonance before transferring full IPLD bundles.

### 4.4 Multimedia Payloads via 36-Byte Pointer Indirection (`storage/media.ts`)

Embedding raw megabyte media directly as external angles would create millions of dyadic bits. Instead, Layer 1 splits arbitrary files, images, audio, video, or fetched URL snapshots into deterministic **256 KiB `raw` chunks** indexed by a canonical `dag-json` `MediaManifest`, and mints a fixed **36-byte deterministic leaf payload** into `core/`:

$$\text{leaf} = \underbrace{\texttt{0x41 0x45 0x53 0x41}}_{\text{magic }\texttt{"AESA"}} \;\|\; \mathrm{SHA\text{-}256}(\text{canonical } \text{MediaManifest bytes})$$

The resulting `core/` v4 wire record stays **~53 bytes**, while any peer deterministically reconstructs the exact `MediaManifest` CIDv1 (`decodeMediaLeafPointer`) and reassembles the full payload byte-for-byte.

### 4.5 Transport Scope in `mvp-0` (Hardened HTTP Groundwork, Not Yet a WAN Mesh)

The witness *protocol* (atomic batched CIDv1 blocks, signed snapshots, spectral gossip headers, incremental `?since=` delta export/import with media chunk replication, `/v1/sync/pull`, `0x84` anchor-relative streams, AEAD payload vaults, equivocation proofs) is implemented and tested end-to-end. The HTTP transport supports optional timing-safe Bearer authentication (`--token`), CORS origin allowlists (`--cors`), bounded request/page limits, and explicit non-loopback host binding (`--host`), while keeping node signing keys in `.aesa-store/`. Wide-area peer discovery and gossip routing (IPFS / libp2p mesh) remain Future Work (§6).

---

## 5. Implementation & Empirical Verification

The reference implementation (`mvp-0/`) is written in strict TypeScript on Node.js ≥ 24 with zero runtime dependencies outside the Node standard library.

| Layer | Directory | Responsibility | Purity / Verification |
| --- | --- | --- | --- |
| **Layer 0** | `core/` | 13 files (4,237 LOC): `word`, `codec`, `combinatorics`, `tuning`, `address`, `time`, `record` v4 | Enforced by `npm run check:boundary`: **0** numerics/external imports |
| **Geometry** | `numerics/` | Ray landing, Newton + soft ball certification, Green potential, `FrameStack`, BigInt perturbation, $\mathbb{H}^3$ / Hopf $S^3$ | Verified across deep nesting & perturbation tile suites |
| **Layer 1 & `#userLand`** | `storage/`, `session/`, `userland/` | Atomic batched CIDv1 IPLD blockstore, `WitnessDagStore`, DFT wave headers, `AESA` media chunking, `CutProfile` v1, `AES-256-GCM` AEAD vaults, Ed25519 / PQ envelopes, `ProjectionPlan` | Verified across crash-safe persistence reboots, PQ signatures, AEAD tamper rejection & fork proofs |
| **Interfaces** | `api/`, `cli/`, `view/`, `index.ts` | Bounded REST v1 + JSON-RPC 2.0 + `0x84` streams + Bearer/CORS guardrails, embeddable `openAesaNode` SDK, headless `aesa` CLI, lazy `#camSphere` $\mathrm{SL}(2,\mathbb{C})$ explorer | Verified via live 2-node HTTP delta sync, streaming, benchmark & CLI pipeline tests |

**Verification Suite Results (`npm run typecheck && npm run check:boundary && npm test && npm run bench`):**
- **26 / 26 test suites, 119 / 119 tests passing** (full suite runtime ~6–8 s, dominated by exhaustive period 1–12 Lavaurs pairing verification).
- **Combinatorics & Tuning:** Exact Lavaurs pair counts matching Corollary 3.3 for periods $n = 1 \dots 12$; exact center-partner lookup for periods $2 \dots 9$; deep nested tuning and lazy equality verified without flat expansion.
- **Spacetime & Prüfer CRT:** Cosmic-depth AP-jump minting at $p \sim 10^{26}$ within Bombieri–Vinogradov bounds; disjoint forks vs. synchronous CRT intersections $U(1, 3) \cap U(2, 5) = U(7, 15)$; anti-spoofing rejection of composite ticks, forged cell widths, invalid root pairs, and malformed padding.
- **Lorentz / spinor camera:** $\det M = 1$ renormalization, $M M^{-1} = I$, conformal $e^\rho$ magnification, and polar $M = U\cdot B$ verified through $\rho \approx 32$ (past the old $4\times 4$ Gram–Schmidt cliff at $\rho \approx 18$).
- **2-Node HTTP Delta Sync, Encryption & Equivocation (`tests/vectors/p2p-sync.test.ts`, `tests/vectors/encryption.test.ts`, `scripts/bench.ts`):** Two live HTTP nodes (Node A using `ed25519`, Node B using post-quantum `ml-dsa-44`) mint on distinct Prüfer lenses, replicate blind `AENC` v1 AEAD ciphertexts and `AESA` media chunks via incremental `?since=` delta pulls (~5,388 mints/s batched writes, `0x84` stream 7.7× smaller than JSON, 0-page no-op sync), verify cross-node wire records via JSON-RPC 2.0, execute the full headless CLI `keygen → cut → verify → export → import → query` pipeline, and deterministically detect cryptographic equivocation when Author A signs a conflicting fork dropping an earlier witnessed snapshot.

---

## 6. Threat Model, Limitations & Future Work

- **Prüfer Dilation & Wire Scaling:** Multiplying many distinct odd primes $Q = q_1 q_2 \cdots q_d$ dilates local tick density by $1/\varphi(Q)$ and pushes the Bombieri–Vinogradov threshold $(Q \cdot 2^{L+1})^2$ upward. Shallow independent observers should partition residues within a shared modulus $Q$ (or prime-power tree $q^k$) rather than stacking distinct prime factors arbitrarily.
- **Sybil Bounds on Anonymous Visit Mass:** Because Layer-0 molecules are identity-free, raw counts of anonymous empty visit mints (`|p, (bases, .1(0))⟩`) cannot serve as Sybil-resistant popularity without `#userLand` weighting by witnessed peer diversity, author reputation, or groove tightness.
- **Equivocation Scope:** Provable equivocation requires a signed `#userLand` witness envelope; completely unsigned molecules remain mathematically verifiable in Layer 0 but cannot prove that two divergent histories came from the same actor.
- **Future Work:**
  1. **Grow Layer-1 transport from localhost groundwork to a real mesh:** multi-machine WAN deployment over native IPFS / libp2p (gossipsub / bitswap) using existing `SpectralDigest` wave headers as cheap peer/topic resonance filters, plus authenticated sync, private-network SSRF guards on URL ingest, and non-plaintext key storage. The current 2-node HTTP loop already exercises the witness/DAG semantics that a public mesh must preserve.
  2. Optional ECPP primality certificates if deployment ticks ever exceed the $2^{81}$ deterministic Miller–Rabin ceiling and require proof beyond strengthened Baillie–PSW.
  3. Porting frozen Layer 0 (`core/` v0.4) to **Bend 2** with kernel-checked invariants (`bend --verdict`) and cross-validating compiled `.mjs` / native outputs byte-for-byte against all 95 reference vectors.
  4. **Upgrade landmark geometry certification to true interval-arithmetic Krawczyk** (Moore/Rump-style enclosures with directed rounding): replace the present `f64` Kantorovich / 8-point sampled-ball check with a rigorous operator $K(B)$ proving $K(B)\subset B$ and uniqueness of the root in $B$. The soft `certifiedRadius` path remains useful for interactive UX; the interval path is the public commitment to the highest verification standard for published numeric witnesses.

---

## 7. Authorship Attestation

Layer 0 remains identity-free. Separately, this release publishes under `identity/` **ABF identity keys** (Ed25519 and ML-DSA-65 SPKI) with detached dual signatures over a fixed authorship statement binding the author handle, domain `aesahaettr.com`, and repository. Verification: `node mvp-0/scripts/seal-identity.mjs --verify`. See `docs/05-identity-and-commitments.md`.

*(Appendix only, not a product claim: the same folder holds a blind SHA-256 reservation that would let ABF refute spoof “official” cryptographic assets if that ever became necessary. Æsahættr has no token/ICO roadmap.)*

---

## Acknowledgments

Æsahættr originated from an iterative design dialogue led by **ABF** (`affineBottFock`), who formulated the core cosmological intuition, topological constraints, and architectural direction. **Gemini 4 Neon** and **Grok Build** (xAI) co-developed the formal specifications, proofs, reference implementation (`mvp-0`), tooling, and technical documentation across the milestone push.
