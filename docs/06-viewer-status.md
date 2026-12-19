# 06 — Interactive Viewer Scope (`mvp-0/view/`)

*Companion to `PAPER.md` geometry sections, `docs/02-geometry-and-camsphere.md`, `mvp-0/session/projection.ts`, and `mvp-0/view/`.*

The interactive explorer (`#camSphere`, Bulk Ball $H^3$, 2D plane, Hopf $S^3$) is a **local geometric witness** for Layer-0 addresses and Layer-1 persistence. It demonstrates lazy frame landing, `CutProfile` v1 minting, Prüfer filtering, soft-rebase descent, Lorentz flight, and live HTTP delta peer sync. Layer 0 (`core/`) and Layer 1 (`storage/`) remain the authoritative proof of the spacetime model.

**Scope of this release (`v0.3e`):** dual-runtime `#camSphere` running identically against a local Node server (`npm run view`) or **100% client-side as a zero-server static site** (`site/index.html` + `site/aesa-worker.js` + `site/aesa-swarm.js` + IndexedDB Witness DAG + self-hosting kernel quine `site/aesa-core.car` + `#m=<wireHex>` shareable star permalinks), **`$0` serverless browser-to-browser P2P swarm** (WebRTC DataChannels + public Nostr NIP-78 signaling & chunked async wire dead-drops + same-origin `BroadcastChannel` + zero-click `?room=<slug>` auto-join & Copy Room Link, verifying every incoming v4 molecule via `aesa-verifier.wasm` and Layer-0 `core/`), **actionable Pointer & Checksum Cards** (`magnet:`, `ipfs://`, `sha256:`, `blake3:`, CID, URL, `[[wikilinks]]`, zero-upload local SHA-256 verification, and `Shift+drop` 0-byte pointer minting), **Spatial Knowledge & Artifact Vault Drop** (`.md`, whole Obsidian folders via `webkitGetAsEntry()`, `SHA256SUMS`, `manifest.json`, `.car`), **Base Document Reader Overlay (`D`)** recomposing any base's molecules by ascending prime $p$ into readable Markdown, manifests, or verbatim `.ts` code with scroll capture, clickable `[[wikilink]]` portal jumps, and `← Back` navigation, deterministic named-base minibrot allocation (`allocateNamedBaseMinibrot`) with persistent custom base labels and clickable portals in both 3D `#camSphere` and 2D Plane, lazy-loaded frame navigation, keyboard descent/ascent (`Shift+Enter` / `Alt+Enter`) & viewport-scoped worldlines (`W`) with off-screen destination edge labels, in-browser zero-import Bend 2 WASM verification (`view/wasm-client.js` + static `site/verify.html`), optional Bearer auth + `--host` / `--cors` guardrails (`docs/04-api-and-cli.md`), and live HTTP / CAR delta sync with peer wave-resonance and equivocation reporting.

---

## First flight

- **Start:** Open [`aesahaettr.com`](https://aesahaettr.com) (or run `npm run view` from `mvp-0/`). The static site opens in minimal **Black Sky** with the mint input already focused — type something and press **Enter** to place it in the sky. Everything minted stays local in your browser's IndexedDB.
- **Move & read:** Drag to look around, scroll to zoom, press **`Shift+Enter`** (or click a portal) to enter a nested container, and **`Alt+Enter`** (or **`↑ Ascend`** in the HUD) to step back out. Press **`D`** to read the active base as a document, **`B`** to toggle Black Sky, and **`Æ`** (or **`H`** / **`?`**) for controls and standalone tools.
- **Local vs. network:** Minting, reading, `.car` drop, and WASM verification are 100% local and offline. Clicking **`⚖ Law Atlas`** fetches legislation shards on demand; opening `?room=<slug>` or clicking **Join Swarm** connects browser-to-browser via WebRTC and public Nostr signaling relays.

---

## 1. Implemented capabilities

- **Dual-runtime backend (`view/backend.js`, `view/browser-worker.ts`, `view/browser-store.ts`):** Transparently routes the exact same `#camSphere` UI to either the local Node HTTP server or an in-browser ES-module Web Worker bundling Layer-0 `core/` v0.4, `numerics/`, `CutProfile` v1, CAR v1, and an IndexedDB-backed IPLD Witness DAG (with a pure-TS FIPS 180-4 SHA-256 fallback in `storage/cid-codec.ts` when `crypto.subtle` is absent on non-secure origins). Supports drag-and-drop `.car` import/export (including auto-labeling self-describing quine manifests), persists custom base labels across reloads, supports local sky reset, and resolves `#m=<wireHex>` shareable star permalinks.
- **`$0` Serverless Browser P2P Swarm & Room Permalinks (`view/swarm-client.ts`, `view/swarm-protocol.ts`, `view/nostr-sign.ts`, `view/swarm-ui.js`, `site/aesa-swarm.js`):** Zero-server browser-to-browser sync over WebRTC DataChannels (with public Nostr relay WebSocket SDP/ICE signaling + ephemeral NIP-78 chunked wire dead-drops for offline/async catch-up + zero-latency same-origin `BroadcastChannel`). Opening `?room=<slug>` (or `#room=<slug>`, optionally combined with `#m=<wireHex>`) auto-joins the room on boot and updates the HUD room badge (`⚡ <room> · N P2P`) with a 1-click **Copy Link** button. Peers exchange compact `SpectralDigest` beacons and v4 wire molecules + base-label hints, independently verified via `aesa-verifier.wasm` (zero imports) and Layer-0 `core/` before entering the local Witness DAG.
- **Actionable Pointer Cards & Zero-Upload SHA-256 Verifier (`view/pointer-utils.js`, `view/ui.js`):** Recognizes `magnet:?`, `ipfs://`, `ipns://`, `ar://`, `sha256:`, `blake3:`, IPFS CIDs, `https://`, and `[[wikilinks]]` inside minted molecules (strictly sanitized against XSS), rendering one-click Copy, safe Open, clickable `Jump to [[Note]] ↗`, and client-side zero-upload **Verify Local File** (`✓ SHA-256 MATCH` / `✗ MISMATCH` with pure-JS FIPS 180-4 fallback for HTTP/LAN/.onion). Holding `Shift` while dropping any local file (or clicking **Hash File → Pointer**) mints a ~220 B checksum leaf without storing a single payload byte.
- **Spatial Vault Drop, Base Document Reader Overlay (`D`) & Self-Hosting Quine (`userland/self-quine.ts`, `site/aesa-core.car`):**
  - Drop `.md` notes, entire **Obsidian folders** (recursively via `webkitGetAsEntry()`), `SHA256SUMS`, `manifest.json`, or `.car` archives onto the stage to materialize collision-free named minibrot trees.
  - Press **`D`** (or click **`📄 Read`** in the HUD) to open the translucent glass **Base Document Reader Overlay**, which recomposes the active container's molecules strictly by ascending prime $p$ into rendered Markdown, checksum manifests, flowing text, or verbatim `.ts` code (`decodedUtf8`). Includes scroll capture, click-to-focus star coupling, live `[[wikilink]]` portal jumps, **`← Back` / `↑ Up`** history navigation, inline SHA-256 verification, `Raw`/`Rendered` toggle, `Copy`, and `Download`.
  - **`npm run mint:self` → `site/aesa-core.car` (182 KiB):** Mints all 13 frozen `core/` TypeScript files + `aesa-verifier.wasm.sha256` under ONE root portal (`Root M → aesahaettr`) with a self-describing on-wire `MANIFEST` and 100% SHA-256 round-trip verification. Dropping `site/aesa-core.car` onto `#camSphere` auto-labels every module portal so the entire kernel can be browsed, verified, synced over WebRTC, and downloaded straight out of the Mandelbrot set.
- **Collision-free Named Base Allocation & 2D/3D Portals (`view/scene.ts`, `view/render2d.js`, `view/render3d.js`):** Typing a new `BaseLabel` deterministically allocates a distinct, unoccupied primitive Mandelbrot minibrot (periods 3–7) so separate named bases never overwrite or merge into each other. Clickable child container portals render with mint-count badges and labels in both 3D `#camSphere` and 2D Plane views.
- **Lazy frame loading (`view/frame-loader.ts` + `view/landing-cache.ts`):** Boot fetches only the active container frame via `/v1/frame` instead of decoding the entire workspace. Ray-landed `f64` geometry is persisted in a disposable sidecar cache (`landing-cache.v1.json` on Node, in-memory map in the browser worker) keyed by `(mintCid, frameKey, numericsVersion)` so cold reloads skip redundant Newton landing.
- **In-browser zero-import WASM verifier (`view/wasm-client.js` + `site/verify.html`):** Loads freestanding `aesa-verifier.wasm` (`WebAssembly.Module.imports(mod).length === 0`, zero libc/WASI) directly in the browser to independently re-verify the selected molecule or every molecule in the active frame against the formally checked Bend 2 kernel, alongside a standalone tamper-lab & 1,024-molecule batch benchmark at `aesahaettr.com/verify.html`.
- **Full `CutProfile` v1 picker & keyboard flight controls:** Press **`/`** to focus the omnibar (`Esc` to exit) with `aesa-cut-v1-default` (token), `grapheme`, `grapheme-branching`, `explode`, `line`, `atom`, and media CID ingest with zero silent truncation. Press **`Shift+Enter`** to descend into the focused child portal / base, **`Alt+Enter`** to ascend to the parent base, **`W`** to toggle viewport-scoped worldlines with off-screen destination edge badges (`← / → "label" (p=...)`), **`Space`** to lock onto the crosshair target, **`M`** for Dev Inspector / Minimalist mode, **`B`** for Black Sky, and **`H`** (or **`?`** / **`Æ`**) for the compact HUD info, spinoffs, and keybindings popover.
- **Dense-frame pagination & screen-space LOD:** Frames stream across bounded cursor pages (`Load more` / auto-page) with a `5px` screen-space cell culling pass to keep dense constellations responsive.
- **Inspector diagnostics:** Displays local/flat bit budgets (`Word Bits`), click-to-copy lossless v4 `Wire` hex, Prüfer timeline/groove verdict, and independent browser WASM verification status without bloating scene payloads with decimal rational expansions.
- **In-UI Peer Sync & Spectral Broker Discover:** Resources → Peer Sync panel triggers direct `/v1/sync/pull`, CORS-enabled `.car` archive pull, OR remote Spectral Broker discovery (`/api/dag/broker-discover`, auto-syncing resonant peers) with optional Bearer token, displaying spectral cosine similarity, delta blocks pulled, and any cryptographic equivocation alerts.
- **All four view modes & soft-rebase:** `#camSphere` $\mathrm{SL}(2,\mathbb{C})$ sky-dome, Bulk Ball $H^3$, 2D plane, and Hopf $S^3$ project the same Layer-0 addresses with `FrameStack` `Shift+Enter` / `Ctrl` / portal descent across unbounded nesting.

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

The Layer-0 claim (geometry as identity), Prüfer timelines, and Layer-1 witness protocol do not depend on completing those `#userLand` items.