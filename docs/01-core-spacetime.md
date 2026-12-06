# 01 — Core Combinatorial Spacetime (Layer 0, v0.4)

*Companion to `mvp-0/spec/laws.md`, `mvp-0/spec/conventions.md`, and `PAPER.md`.*

Layer 0 (`mvp-0/core/`) defines **objective spacetime states** $|p, a\rangle$ using only exact arbitrary-precision integer arithmetic (`bigint`). It never imports floating-point geometry, cryptographic hashes, storage, or network identity.

---

## 1. Space: Exact Addresses on the Mandelbrot Set $M$

Under the quadratic family $f_c(z) = z^2 + c$, external rays at rational angles $\theta \in [0, 1)$ under angle doubling $\theta \mapsto 2\theta \pmod 1$ partition $M$ combinatorially:

- **Canonical Word `.u(v)` (`core/word/`):** Every rational external angle has a unique reduced preperiodic binary expansion `.u(v)` (preperiod length $|u|$, minimal period $|v|$).
- **Leaves (arbitrary data payloads, `core/codec/`):** Any finite byte sequence of length $L$ bits (MSB-first, UTF-8 for text) encodes canonically as the terminated dyadic angle:
  $$\theta(w) = .w1(0) = \frac{2N + 1}{2^{L+1}}$$
  The trailing `1` terminator prevents collisions between trailing zero bits and byte length. The empty payload `""` ($L = 0$) maps to the unique tip $\frac{1}{2} = .1(0)$ (used in Layer 1 for empty visit markers).
- **Centers / Containers (`core/combinatorics/`):** A hyperbolic component of exact period $n$ is named by its unique **Lavaurs characteristic root ray pair** $(B_0, B_1)$ of binary blocks of length $n$ (`isValidRootPair(B0, B1)`).
- **Associative Tuning (`core/tuning/`, `core/address/`):** Entering a child baby Mandelbrot copy $M_A$ anchored at root pair $A = (B_0, B_1)$ acts by symbol substitution $0 \mapsto B_0$, $1 \mapsto B_1$ on any model word:
  $$\hat{T}_A |w\rangle = |A \cdot w\rangle$$
  Addresses stay **factorized** on wire and in memory as `(kind, bases: Alphabet[], modelWord: Word)`, avoiding exponential flat expansion at deep nesting levels while supporting exact lazy cross-base equality.

---

## 2. Time & Coupling: Canonical Profinite Splitting $\widehat{\mathbb{Z}} \cong \mathbb{Z}_2 \times \widehat{\mathbb{Z}}_{\text{odd}}$

Rather than using `prev` hash-pointers or a global block height, Æsahættr uses the **prime numbers $\mathbb{P}$ directly** as an eternal, observer-independent arithmetic axis (`#0Timeline`), verified locally in pure `bigint` via deterministic 12-base Miller–Rabin (exact for $p < 3.317 \times 10^{24}$) combined with a strong Lucas test (**strengthened Baillie–PSW**).

The profinite integers split canonically into two algebraically orthogonal factors:

$$\widehat{\mathbb{Z}} \;\cong\; \underbrace{\mathbb{Z}_2}_{\text{spatial groove }\Phi_L(p)} \;\times\; \underbrace{\widehat{\mathbb{Z}}_{\text{odd}}}_{\text{Prüfer temporal lenses } U(r, Q)}$$

### 2.1 The $\mathbb{Z}_2$ Spatial Groove (`PHI_VERSION = 2`, `bitrev-dyadic`)
Every prime $p \ge 2$ opens a deterministic dyadic spatial cell of width $2^{-L}$ on $S^1$:
- Genesis tick: $p = 2 \mapsto \Phi_L(2) = 0$.
- Odd prime $p \ge 3$: $\Phi_L(p) = \mathrm{rev}_L\!\left(\frac{p - 1}{2}\right) \in \{0, \dots, 2^L - 1\}$.
- **Protocol-pinned width (0 wire bytes):** $L(p) = \operatorname{clamp}(\lfloor \operatorname{bitLength}(p) / 4 \rfloor,\; 4,\; 12)$. Because $L(p)$ is derived strictly from $p$ rather than sent by the mint author, senders cannot spoof or inflate their lightcone cell.

### 2.2 The $\widehat{\mathbb{Z}}_{\text{odd}}$ Prüfer Temporal Topology (`core/time/prufer.ts`)
A temporal lens is a clopen ball:
$$U(r, Q) = \{p \in \mathbb{P} : p \equiv r \pmod Q\}, \qquad Q \ge 1 \text{ odd},\; \gcd(r, Q) = 1$$
- **Root `#0Timeline`:** $U(0, 1)$ (all primes).
- **Strictly disjoint forks:** Distinct residues $r_1 \not\equiv r_2 \pmod q$ for the same odd prime $q$ share **zero** primes.
- **Synchronous meeting channels:** Coprime lenses $U(r_A, Q_A)$ and $U(r_B, Q_B)$ intersect infinitely often (by CRT + Dirichlet) at $U(r_{AB}, \operatorname{lcm}(Q_A, Q_B))$.
- **Hierarchy & natural dilation:** Divisibility $Q_1 \mid Q_2$ nests timelines hierarchically and dilates local tick density by $1/\varphi(Q)$.
- **CRT space–time orthogonality:** Because $\gcd(Q, 2^{L+1}) = 1$ for every odd $Q$, any temporal lens $U(r, Q)$ and any spatial groove cell $\Phi_L(p)$ combine into a unique arithmetic progression modulo $Q \cdot 2^{L+1}$ (`findEraNear`).

---

## 3. Wire Format (`RECORD_VERSION = 4`) & Anti-Spoofing Invariants

| Record | Wire Layout | Purpose |
| --- | --- | --- |
| **Mint** `\|p, a⟩` | `0x04`, `varUint(p)`, `FactorizedAddressBody(place)` | Identity-free, timeline-free atomic spacetime molecule |
| **Anchor-Relative Mint** | `0x84`, `varUint(p)`, `kind`, `varUint(pop)`, `varUint(push)`, `Alphabet*`, `Word` | $O(1)$ per-mint wire size even at depth $10^6$ |
| **Handshake Invite** `(⟨Q,r\|, \|p,a⟩)` | `0x04`, `TimelineBall(Q, r?)`, `varUint(p)`, `FactorizedAddressBody(place)` | Explicit observer-lens introduction with `p ∈ U(r, Q)` |

Every create, deserialize, and verify call enforces five local invariants without network access:
1. `isPrimeBigInt(p)` (rejects composites and $p < 2$).
2. Valid Prüfer `TimelineBall` on Invites (`Q` odd, `gcd(r, Q) = 1`, `p % Q === r`).
3. `isValidRootPair(B0, B1)` on every `Alphabet` in `place.bases`.
4. Protocol-pinned `L = defaultCellBits(p)` during `verifyMintGroove`.
5. Strict `AddressKind ↔ modelWord ↔ bases` consistency and wire DoS bounds.
