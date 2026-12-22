# Laws (v0.4)

Integer angle laws forced by the quadratic Mandelbrot set, paired with the arithmetic half-dimension (`Φ` v2 = `bitrev-dyadic` on $`\mathbb{Z}_2`$, direct prime-`p` ticks, `δ ≡ 0`), **Prüfer temporal topology** ($`\widehat{\mathbb{Z}}_{\text{odd}}`$), and **identity-free spacetime molecules** (`RECORD_VERSION = 4`). Supersedes v0.3's opaque `timeline: bigint` tag. Public companions: `docs/01-core-spacetime.md`, `docs/05-identity-and-commitments.md`, `PAPER.md`, `spec/conventions.md`, `spec/glossary.md`.

## What a place is (Space)

1. **Bits are angle digits.** Degree 2 forces the doubling map. A binary expansion is the itinerary under it.
2. **Periodic word `.(v)` (odd denominator in reduced form) names a center / container** via its root ray pair.
3. **Preperiodic word `.u(v)` (even denominator factors) names a Misiurewicz / leaf.**
4. **Terminated dyadic `.w1`** encodes an arbitrary finite bit string as the exact tip `(2N+1)/2^(L+1)` (MSB-first `N`, length `L`). The final `1` is the terminator; without it, trailing zeros and length collide.
5. **Tuning** at a period-`p` center with Lavaurs root blocks `B0`, `B1` is the substitution `0 ↦ B0`, `1 ↦ B1` on any `.u(v)`. Every tuning `Alphabet` in core must be a genuine Lavaurs characteristic root pair (`isValidRootPair(B0, B1)`). Tuning is associative and strictly order-preserving; containment and equality operate on factorized `bases · modelWord` without flat expansion.
6. **Equality is integer only.** No floats, no ε-buckets. Derived geometry (`numerics/` — complex coordinates, Green's function potential `G_M(c)`, hyperbolic scale, straightening frames, Poincaré Bulk Ball $\mathbb{H}^3$, Hopf $S^3$ lift) never participates in equality.
7. **Co-landing certificate** is the unordered finite set of angles at the place (cardinality 1 for an untuned dyadic writing-class, 2 for a root pair or tuned tip, ≥3 for a branch point). v0.4 implements the 1–2 cases; the type is already the general set.

## Spacetime: half-dimension without `prev` & Prüfer Temporal Topology

8. **Ban on `prev`, hashes, and mandatory owner identity in `core/`.** No `prev` links, no DAG/tree identity, no cryptographic hashes, and no mandatory author/owner tags on `Mint` molecules in `core/`. Sovereignty & cryptographic authorship live strictly in `#userLand` envelopes (`docs/05-identity-and-commitments.md`, `userland/`).
9. **Eternal arithmetic axis (`#0Timeline`, direct prime ticks).** A tick is a prime integer `p ≥ 2` directly (no ordinal `n = π(p)` lookup or prime sieve on the critical path). Primality is verified locally by a uniform pure-`bigint` law: deterministic 12-base Miller–Rabin (provably exact for `p < 3.317 × 10^24 ≈ 2^81`) combined with the strong Lucas test (**strengthened Baillie–PSW**) for all `p ≥ 2^81`.
10. **Canonical profinite splitting** ($`\widehat{\mathbb{Z}} \cong \mathbb{Z}_2 \times \widehat{\mathbb{Z}}_{\text{odd}}`$):
    - **The 2-adic factor** $`\mathbb{Z}_2`$ **owns the spatial groove** $`\Phi_L(p)`$ (`PHI_VERSION = 2`, `bitrev-dyadic`):
      - Genesis tick `p = 2 ↦ cellIndex = 0` (`"0".repeat(L)`).
      - Odd prime `p ≥ 3`: `Φ_L(p) = rev_L((p − 1) >> 1) ∈ {0, …, 2^L − 1}`.
      - Strictly prefix-nested across `L`.
    - **The odd-profinite factor** $`\widehat{\mathbb{Z}}_{\text{odd}}`$ **owns orthogonal temporal lenses (`TimelineBall`):**
      - A temporal branch is a clopen ball `U(r, Q) = { p ∈ P : p ≡ r (mod Q) }` with odd `Q ≥ 1n`, `0 ≤ r < Q`, `gcd(r, Q) = 1` (`ROOT_TIMELINE = U(0, 1)` = `#0Timeline`).
      - **CRT orthogonality:** `gcd(Q, 2^{L+1}) = 1` for every odd `Q`, so spatial grooves and temporal lenses never conflict; AP-jump steps along `p ≡ a (mod Q · 2^{L+1})`.
      - **Forks & Meetings:** distinct residues modulo the same prime `q` are strictly disjoint forks (zero shared ticks); coprime moduli `Q_A, Q_B` intersect infinitely often at `U(r_{AB}, lcm(Q_A, Q_B))` (synchronous meeting channels).
      - **Hierarchy & Dilation:** divisibility `Q_1 | Q_2` nests timelines hierarchically and induces natural tick dilation `1 / φ(Q)`.
11. **Protocol-pinned cell width `L(p)` & `δ ≡ 0`.**
    - Observer offset `δ` is absent from core (`δ ≡ 0`).
    - Cell width `L` is **not carried on wire records**; it is derived deterministically from `p`:
      `L_default(p) = clamp(floor(bitLength(p) / 4), 4, 12)`.
    - Advisory Bombieri–Vinogradov check accounts for both factors: `Q · 2^{L+1} ≤ √p`.
12. **Identity-free `Mint` molecules, Handshake `Invite`s, & Anchor-Relative Deltas (v0.4):**
    - **Mint molecule (`RECORD_VERSION = 4`):** `|p, a⟩ = { version: 4, p, place }` — **zero** `timeline` tag and **zero** owner ID on wire. A single molecule simultaneously belongs to every Prüfer lens `⟨Q, r|` satisfying `p % Q === r`.
    - **Handshake Invite (`RECORD_VERSION = 4`):** `(⟨Q, r|, |p, a⟩) = { version: 4, timeline: TimelineBall, p, place }` with `p ∈ timeline`.
    - **Anchor-Relative Mint frame (`0x84`):** encodes `{ popCount, pushBases }` relative to a session anchor `anchorBases`, keeping per-mint wire size $O(1)$ even at nesting depth $10^6$.
    - **Core anti-spoofing invariants** (enforced locally at create/deserialize/verify):
      1. `isPrimeBigInt(p)` — rejects composite or `< 2` ticks.
      2. Valid Prüfer `TimelineBall` (`Q ≥ 1n` odd, `gcd(r, Q) = 1`, `p ∈ U(r, Q)` on `Invite`).
      3. `isValidRootPair(A.B0, A.B1)` on every `Alphabet` in `place.bases`.
      4. Protocol-pinned `L = defaultCellBits(p)` — eliminates sender-controlled lightcone inflation.
      5. Strict `AddressKind` ↔ `modelWord` ↔ `bases` invariants and wire DoS bounds.
13. **Minimal Bra-Ket Grammar & Layer Split:**
    - **Ket `|p, a⟩`:** objective, identity-free `core/` `Mint` molecule.
    - **Bra `⟨Q, r|` / `⟨H, q|`:** observer lens (`TimelineBall` polarizer / `#camSphere` quaternion frustum anchored at `H`).
    - **Operators:** Lavaurs tuning $`\hat{T}_A`$, Prüfer polarizer $`\hat{\Pi}_{Q,r}`$, hyperbolic rebase $`\hat{M}_H^{-1} \in \mathrm{PSL}(2,\mathbb{C})`$.
    - **Groove consistency ≠ cryptographic authorship.** Unforgeable authorship lives strictly in `#userLand` signature envelopes (`userland/envelope.ts`).

## Explicitly out of v0.4 core

These capabilities live strictly *outside* `core/` (never imported by `core/` and never participating in Layer-0 equality):

- Branch-point co-landing with ≥3 rays (same `CoLandingCertificate` type; deferred tests).
- `numerics/` derived geometry (implemented in `numerics/`): ray landing, Newton + soft ball certification, **directed-rounding IEEE-754 interval arithmetic & Moore/Rump complex Krawczyk certification (`numerics/interval.ts`, `numerics/krawczyk.ts`)**, Green potential `G_M(c)`, straightening frames, perturbation, Poincaré Bulk Ball ($\mathbb{H}^3 / B^3$), Hopf $S^3 \to S^2$ lift.
- Layer-1 persistence, cryptographic authorship / signing (`storage/`, `userland/envelope.ts`), `#userLand` transport/gossip (`transport/`), and Blind Witness Relay (`relay/`).
- Optional ECPP primality certificates if ticks ever exceed $2^{81}$ and a future core version upgrades beyond strengthened BPSW.
