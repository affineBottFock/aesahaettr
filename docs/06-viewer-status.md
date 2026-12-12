# 06 — Interactive Viewer Scope (`mvp-0/view/`)

*Companion to `PAPER.md` geometry sections, `docs/02-geometry-and-camsphere.md`, `mvp-0/session/projection.ts`, and `mvp-0/view/`.*

The interactive explorer (`#camSphere`, Bulk Ball $H^3$, 2D plane, Hopf $S^3$) is a **local geometric witness** for Layer-0 addresses and Layer-1 persistence. It demonstrates lazy frame landing, `CutProfile` v1 minting, Prüfer filtering, soft-rebase descent, Lorentz flight, and live HTTP delta peer sync. Layer 0 (`core/`) and Layer 1 (`storage/`) remain the authoritative proof of the spacetime model.

**Scope of this release (`v0.3b`):** lazy-loaded frame navigation, in-browser zero-import Bend 2 WASM verification (`view/wasm-client.js` + static `site/verify.html`), optional Bearer auth + `--host` / `--cors` guardrails (`docs/04-api-and-cli.md`), and live HTTP delta sync with peer wave-resonance and equivocation reporting.

---

## 1. Implemented capabilities

- **Lazy frame loading (`view/frame-loader.ts` + `view/landing-cache.ts`):** Boot fetches only the active container frame via `/v1/frame` instead of decoding the entire workspace. Ray-landed `f64` geometry is persisted in a disposable sidecar cache (`landing-cache.v1.json`) keyed by `(mintCid, frameKey, numericsVersion)` so cold reloads skip redundant Newton landing.
- **In-browser zero-import WASM verifier (`view/wasm-client.js` + `site/verify.html`):** Loads freestanding `aesa-verifier.wasm` (`WebAssembly.Module.imports(mod).length === 0`, zero libc/WASI) directly in the browser to independently re-verify the selected molecule or every molecule in the active frame against the formally checked Bend 2 kernel, alongside a standalone tamper-lab & 1,024-molecule batch benchmark at `aesahaettr.com/verify.html`.
- **Full `CutProfile` v1 picker:** Omnibar supports `aesa-cut-v1-default` (token), `grapheme`, `grapheme-branching`, `explode`, `line`, `atom`, and media CID ingest with zero silent truncation.
- **Dense-frame pagination & screen-space LOD:** Frames stream across bounded cursor pages (`Load more` / auto-page) with a `5px` screen-space cell culling pass to keep dense constellations responsive.
- **Inspector diagnostics:** Displays local/flat bit budgets (`Word Bits`), click-to-copy lossless v4 `Wire` hex, Prüfer timeline/groove verdict, and independent browser WASM verification status without bloating scene payloads with decimal rational expansions.
- **In-UI Peer Sync & Spectral Broker Discover:** Resources → Peer Sync panel triggers direct `/v1/sync/pull` OR remote Spectral Broker discovery (`/api/dag/broker-discover`, auto-syncing resonant peers) with optional Bearer token, displaying spectral cosine similarity, delta blocks pulled, and any cryptographic equivocation alerts.
- **All four view modes & soft-rebase:** `#camSphere` $\mathrm{SL}(2,\mathbb{C})$ sky-dome, Bulk Ball $H^3$, 2D plane, and Hopf $S^3$ project the same Layer-0 addresses with `FrameStack` Ctrl / portal descent across unbounded nesting.

---

## 2. Lineage projection & Portal Policy (`session/projection.ts`)

At active container depth $d$ (`state.baseSpecs.length`), `buildProjectionPlan` classifies molecules relative to the current frame:

| Relation to active frame | Presentation |
| --- | --- |
| Same `baseSpecs` (depth $d$) | Individual markers (bounded cursor pages + 5px LOD culling) |
| Strict descendants (depth $> d$, prefix match) | Collapsed to a **child portal** at the next step's `localCenter`, with aggregate mint count |
| Ancestors / off-lineage | Outer concentric sky shell (unboosted head rotation); not the live boost frame |

### Open-χ Portal Identity (`open-chi` vs `shared-chi-fallback`)

Portal keys incorporate `(nextBaseB0, nextBaseB1, nestLabel)` rather than collapsing all period-2 `χn` steps into a single bucket. When the distinct child portal count stays within `maxPortals`, each `χn` nest step renders as its own distinct portal (`open-chi` mode); if a frame exceeds `maxPortals`, excess `χn` steps fall back cleanly to a shared bucket (`shared-chi-fallback`) to preserve render budgets.

Descendants are never removed from the store when the observer ascends: re-entering a portal or selecting a row in **Populated Bases** restores the deeper constellation. In 2D local-rebase mode, drawing further restricts to the active container; Sky-Dome portals remain the primary depth browser.

---

## 3. Non-goals for this release

- Full-text cross-workspace search, multi-select bulk editing, and cross-depth simultaneous rendering of every nested leaf from Root.
- Dedicated live libp2p topology graph visualization inside `#camSphere` (headless `aesa mesh` and `/v1/p2p/status` cover libp2p mesh management in this release).
- **Next viewer milestone (in progress):** pure-static browser runtime (`view/backend.js` + Web Worker running `core/` + `numerics/` + IndexedDB + Web Crypto + `aesa-verifier.wasm`) so `aesahaettr.com` boots directly into a live `#camSphere` seeded from a signed `genesis.car` and optionally connects to a public Blind Witness Relay feed.

The Layer-0 claim (geometry as identity), Prüfer timelines, and Layer-1 witness protocol do not depend on completing those `#userLand` items.
