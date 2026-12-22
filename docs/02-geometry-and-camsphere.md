# 02 — Derived Geometry, Bra-Ket Grammar & Lorentz `#camSphere`

*Companion to `PAPER.md` §3 and `mvp-0/numerics/` / `mvp-0/view/`.*

Everything in `mvp-0/numerics/` and `mvp-0/view/` is **derived projection**: it turns exact Layer-0 integers into certified complex coordinates, hyperbolic trajectories, and interactive frames — and **never** feeds back into equality or consensus.

---

## 1. Minimal Bra-Ket Grammar

To keep the boundary between objective math (`core/`) and subjective observation (`#userLand`) impossible to blur, Æsahættr uses four exact symbols that map 1-to-1 to code:

| Symbol | Meaning | Exact Code Mapping |
| --- | --- | --- |
| **Ket** `\|p, a⟩` | Objective, identity-free spacetime molecule | `Mint` (`core/record/`) |
| **Bra** `⟨Q, r\|` or `⟨H, q\|` | Observer lens / camera instrument | `TimelineBall` polarizer or `#camSphere` anchored at `H` |
| **Operator** `Ô` | Exact algebraic or geometric transform | Tuning $`\hat{T}_A`$, polarizer $`\hat{\Pi}_{Q,r}`$, hyperbolic rebase $`\hat{M}_H^{-1}`$ |
| **Bracket** `⟨lens \| state⟩` | Subjective readout / projection | `inTimelineBall(p, lens)` or projected viewport pixel |

The entire rendering pipeline is one right-to-left composition:

$$\text{pixel} \;=\; \underbrace{\langle H, q \mid}_{\text{\#camSphere frustum}} \;\underbrace{\hat{M}_H^{-1}}_{\text{soft-rebase to } r=0} \;\underbrace{\hat{\Pi}_{Q,r}}_{\text{Prüfer polarizer}} \;\underbrace{|p, a\rangle}_{\text{raw core/ Mint}}$$

---

## 2. Derived Geometry (`mvp-0/numerics/`)

- **Ray Landing & Rigorous Interval-Arithmetic Krawczyk Certification:** Traces rational external rays to $\partial M$ (`numerics/ray.ts`) and refines centers / Misiurewicz points with deflated Newton (`numerics/newton.ts`). Solved landmarks are rigorously certified via directed-rounding IEEE-754 interval arithmetic (`numerics/interval.ts`) and the Moore/Rump complex Krawczyk operator (`numerics/krawczyk.ts`: $K(B) \subset \mathrm{int}(B)$ with exact sub-period exclusion), emitting independently verifiable `KrawczykCertificate`s (`POST /v1/certify`, `aesa certify`).
- **Green's Function Potential** $G_M(c)$: Maps escape potential and scale altitude smoothly to radial depth in the Poincaré Bulk Ball $\mathbb{H}^3$ and phase lift in the Hopf fibration $S^3 \to S^2$.
- **Soft-Rebasing (`FrameStack`):** Because every tuned baby copy $M_A$ is quasiconformally homeomorphic to $M$, descending into a container rebases coordinates locally to `halfW = 1.9` — preventing `f64` exhaustion at arbitrary nesting depth.
- **BigInt Perturbation Tiles:** For ultra-deep 2D zooms past the `f64` wall (`halfW < 1e-13`), a high-precision reference orbit computes escape bands cleanly on the server.

---

## 3. Exact SL(2, ℂ) Double-Cover Lorentz Sky Camera (`#camSphere`)

The Poincaré Ball $\mathbb{H}^3$ has celestial boundary $\partial\mathbb{H}^3 = S^2 \cong \mathbb{C}\mathbb{P}^1$ (the Riemann sphere carrying the stereographically wrapped Mandelbrot plane). Its orientation-preserving isometry group has three isomorphic realizations:

$$\mathrm{Isom}^+(\mathbb{H}^3) \;\cong\; \mathrm{PSL}(2, \mathbb{C}) \;\cong\; \mathrm{SO}^+(3, 1)$$

`#camSphere` (`mvp-0/view/lorentz.js`) stores the observer as the **double-cover** matrix $M \in \mathrm{SL}(2,\mathbb{C})$ (8 real components, $\det M = 1$), not a $4\times 4$ $L \in \mathrm{SO}^+(3,1)$. Same physics, half the exponential growth ($e^{\rho/2}$ vs $e^{\rho}$), and no Minkowski Gram–Schmidt blowup around $\rho \approx 18$.

- **Projection:** stereographic lift $c \mapsto \mathbf{s} \in S^2$, spinor lift $\mathbf{s} \mapsto u \in \mathbb{C}^2$, $v = M u$, Hopf map back to camera direction $\mathbf{d}_{\text{cam}}$ (Doppler / conformal stretch from the same evaluation).
- **Head rotation:** left-multiply by $\mathrm{SU}(2)$ (unit quaternion).
- **Forward / backward flight:** left-multiply by Hermitian boost $B_z(\Delta\rho)$; renormalize $M \leftarrow M / \sqrt{\det M}$.
- **Why** $S^2$ + $\mathrm{SL}(2,\mathbb{C})$ **instead of interior ball translation:** the observer never flies past a finite shell, never hits $1-\lvert a\rvert^2\to 0$, and stays jitter-free through tested $\rho \approx 32$ ($\sim 10^{14}\times$) before `FrameStack` soft-rebases into the next baby container.
- **Outer ancestor shell:** polar decomposition $M = U\cdot B$ with $U \in \mathrm{SU}(2)$ recovers pure head orientation $q_{\text{cam}}$ for parent/outer-lineage molecules on a concentric outer sky shell.
- **Explode chars (viewer mint):** with *Explode chars* (`aesa-cut-v1-explode`), each UTF-8 grapheme becomes its own `.w1` molecule; after every 256 molecules in the active container the mint path soft-rebases one nested P2 step deeper (`χ1`, `χ2`, …) and continues until the full payload is minted — never truncating.
- **Parent-frame visibility & portal policy (`session/projection.ts`):** deeper molecules collapse into clickable child portals (mint-count badges + labels) in both 3D `#camSphere` and 2D Plane views, with `open-chi` keeping distinct `χn` steps separate up to `maxPortals` before falling back to `shared-chi-fallback`. See [`06-viewer-status.md`](./06-viewer-status.md).
