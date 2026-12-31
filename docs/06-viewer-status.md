# 06 — Interactive Viewer Scope (`mvp-0/view/`)

*Companion to `PAPER.md` geometry sections, `docs/02-geometry-and-camsphere.md`, `mvp-0/session/projection.ts`, and `mvp-0/view/`.*

The interactive explorer (`#camSphere`, Bulk Ball $H^3$, 2D plane, Hopf $S^3$) is a **local geometric witness** for Layer-0 addresses and Layer-1 persistence. It demonstrates lazy frame landing, `CutProfile` v1 minting, Prüfer filtering, soft-rebase descent, Lorentz flight, and live HTTP delta peer sync. Layer 0 (`core/`) and Layer 1 (`storage/`) remain the authoritative proof of the spacetime model.

**Scope of this release (`v0.3e`):** one `#camSphere` viewer shell running against a local Node server (`npm run view`) or **100% client-side as a zero-server static site** (`site/index.html` + `site/aesa-worker.js` + `site/aesa-swarm.js` + IndexedDB Witness DAG + self-hosting kernel quine `site/aesa-core.car` + `#m=<wireHex>` shareable star permalinks), **opt-in browser Swarm** (signed book catalogs, selective WebRTC downloads and separate two-way workspace sync), **shared reader and search** (local collections, offered titles and loaded UK indexes), **actionable Pointer & Checksum Cards** (`magnet:`, `ipfs://`, `sha256:`, `blake3:`, CID, URL, `[[wikilinks]]`, zero-upload local SHA-256 verification, and `Shift+drop` 0-byte pointer minting), **Spatial Knowledge & Artifact Vault Drop** (`.md`, whole Obsidian folders via `webkitGetAsEntry()`, `SHA256SUMS`, `manifest.json`, `.car`), **Base Document Reader Overlay (`D`)** recomposing any base's molecules by ascending prime $p$ into readable Markdown, manifests, or verbatim `.ts` code with scroll capture, clickable `[[wikilink]]` portal jumps, and `← Back` navigation, deterministic named-base minibrot allocation (`allocateNamedBaseMinibrot`) with persistent custom base labels and clickable portals in both 3D `#camSphere` and 2D Plane, lazy-loaded frame navigation, keyboard descent/ascent (`Shift+Enter` / `Alt+Enter`) & viewport-scoped worldlines (`W`) with off-screen destination edge labels, in-browser zero-import Bend 2 WASM verification (`view/wasm-client.js` + static `site/verify.html`), optional Bearer auth + `--host` / `--cors` guardrails (`docs/04-api-and-cli.md`), and live HTTP / CAR delta sync with peer wave-resonance and equivocation reporting.

---

## First flight

- **Start:** Open [`aesahaettr.com`](https://aesahaettr.com) (or run `npm run view` from `mvp-0/`). The static site opens in minimal mode. Press **`/`** to focus the input, type something and press **Enter** to place it in the sky. The static viewer stores mints in IndexedDB. Mounting a book collection does not mint it or publish it.
- **Move & read:** Drag to look around, scroll to zoom, press **`Shift+Enter`** (or click a portal) to enter a nested container, and **`Alt+Enter`** (or **`↑ Ascend`** in the HUD) to step back out. Press **`D`** to browse child portals, open structured documents or read the active base’s own text, **`B`** to toggle Black Sky, and **`Æ`** (or **`H`** / **`?`**) for controls and standalone tools.
- **Search (`Ctrl/Cmd+K`):** Search mounted collections, room titles, base names, current star labels and loaded UK indexes together. Choose **Tab only** before typing to keep a query off the Node server. **Filter by source** lists mounted collections and, when the atlas is available, UK titles and UK clauses. Selecting a UK filter reveals the year field. Selecting a local collection switches to **Tab only**. The static viewer runs queries locally but normally loads an atlas catalog and initial index at startup (`?atlas=off` disables this). Typing and hovering do not download missing texts. **Search more** can fetch additional UK indexes or slices.

### Follow a book room link

On the **static viewer**, the link opens Swarm with the room name filled in. Select **Browse room**. You don’t need a local library, a torrent client or two-way workspace sync.

- **Read:** Pick a title → **Open in tab** → confirm. If another person adds books later, choose **Include new offers**. Search (`Ctrl/Cmd+K`) finds offered titles before download and passages after opening.
- **Help the next reader:** Choose **Re-seed tab copies…**, check the list and confirm. This offers all currently verified tab copies not already shared, not future downloads. To offer just one, start with only that book open in a fresh room session. Keep the tab open and the device awake.
- **Keep a copy:** Use **Save as…** or **Download**. A disk-only save does not start seeding. After disconnecting, reopen the saved JSON by itself in **Sources → Choose files → Land sources**. You can share it again later.

Anyone with the room name can offer a book. Verification checks the bytes against the offer, not the publisher’s identity or rights. Public relays can retain book headers. WebRTC can reveal network addresses.

### Share one book on the static site

1. Drop the Many Copies portable reader folder onto the sky or into **Sources**, or use **Choose folder**. Check the book and reading path counts, then choose **Open in this tab**. Only the root `library.json` is read, not the HTML or other files. If folders aren’t supported, choose `library.json` alone with **Choose files → Land sources**. This is the readable collection, not a torrent or catalog backup. You can read it without joining a room.
2. Open **Swarm**, choose a room and click **Browse room**. Use **Copy room link** to invite a reader. A `?room=<slug>` or `#room=<slug>` link only fills in the room name. Both people must choose to browse. Relays see connections and room names; a name is not a password.
3. Under **Sharing from you**, choose the book or collection, confirm **Share…** and leave the tab open. Signed headers go to public relays. **Stop** revokes an offer, not copies or announcements already received. WebRTC signaling can expose addresses and the requested digest. Share only material you have permission to distribute.
4. Before posting the link publicly, have someone on a different network open one book, save it, disconnect and reopen it in Sources. Have a second person re-seed it and check that a fresh reader can still fetch it after you disconnect. A room link locates peers; it does not host the books.

**For a book-only invitation**, append `&atlas=off` to the `?room=…` link from **Copy room link**. This skips the default UK atlas download. Copy room link does not include this setting or custom relay addresses. Use the default relays unless you arrange otherwise.

### Contribute a short text

Paste this example into the empty **Sources** text box, replacing the title, slug and page with your own. Choose **Land sources**. No file or account is required. This uses the same book format as the portable reader; a plain text drop, PDF or URL does not create a Swarm book.

```json
{
  "paths": [{"id": "community-texts", "title": "Community texts"}],
  "books": [{
    "slug": "a-light-in-the-window",
    "title": "A light in the window",
    "groups": ["community-texts"],
    "chapters": [{"title": "Opening", "pages": ["I left the light on for the next reader."]}]
  }]
}
```

Keep the path ID and title together so contributions land on the same shelf. Use a distinct slug for your work. For another page, add a second quoted string to `pages`. Use `\n` for a line break and `\"` for a quote inside a string. Check your title in Search, then return to **Swarm → Browse room** (if not already connected) → **Sharing from you** → select your title → **Share…**. Check the room and title before confirming. Share only work you have permission to distribute.

Reopening the same library leaves its offers alone. Replacing it with a different library asks first and stops the old offers. Use another tab for the example if you’re already seeding. **About Many Copies** links to the project from Sources and the collection base. The reader distinguishes the format from the book’s stated source and rights. Neither the format nor a matching digest proves who published it.

### Saving and availability

**Available here** means a mounted file matches the room’s edition, serialized book SHA-256, byte count, metadata and reading paths. Search shows both sources on one result. Reading uses the local copy without a peer request, a second room cache entry or permission to share. An explicit save still writes a file. Leaving the local collection removes that shortcut, not an independently downloaded room copy. The browser doesn’t search your disk for other matches.

**Open in tab** verifies length, SHA-256, metadata and edition. **Disconnect** removes the room collection and its tab copies. **Save all to folder…** writes one standalone JSON per book to an empty folder, one at a time; completed files survive cancellation. Disk saves bypass IndexedDB and reuse verified tab copies. Native pickers require a supporting browser on HTTPS or localhost; otherwise use **Download** for one book. The limit is 16 MiB per transferred book; the room reading cache holds up to 64 MiB of book bytes.

**Troubleshooting:** If no relay connects, click **Retry relays** or disconnect to edit relay addresses. If no books appear, check that both readers use the same room and at least one common relay, and that the sender confirmed **Share…**. A listed title can outlive its peer. If there is no current offer, ask the sender to share again. Even a current offer cannot guarantee that the two networks allow a direct WebRTC connection.

---

## 1. Implemented capabilities

- **Dual-runtime backend (`view/backend.js`, `view/browser-worker.ts`, `view/browser-store.ts`):** Transparently routes the exact same `#camSphere` UI to either the local Node HTTP server or an in-browser ES-module Web Worker bundling Layer-0 `core/` v0.4, `numerics/`, `CutProfile` v1, CAR v1, and an IndexedDB-backed IPLD Witness DAG (with a pure-TS FIPS 180-4 SHA-256 fallback in `storage/cid-codec.ts` when `crypto.subtle` is absent on non-secure origins). Supports drag-and-drop `.car` import/export (including auto-labeling self-describing quine manifests), persists custom base labels across reloads, supports local sky reset, and resolves `#m=<wireHex>` shareable star permalinks.
- **Browser Swarm (`view/swarm-client.ts`, `view/swarm-protocol.ts`, `view/swarm-ui.js`):** Browsing subscribes to signed Nostr catalog events on a separate topic. Requested books travel over ordered WebRTC DataChannels. **Relays and workspace sync → Start two-way sync…** is a different operation: it advertises workspace metadata, exchanges the active workspace history and future mints, and merges incoming updates, including over same-origin `BroadcastChannel`. Peer CAR export excludes the global media registry. Mounted books are not included. Publishing mint data directly to public relays is an additional opt-in. Turning off relay publication does not stop two-way sync; use **Disconnect**. The Node viewer has **Peer Sync**, not browser Swarm.
- **Actionable Pointer Cards & Zero-Upload SHA-256 Verifier (`view/pointer-utils.js`, `view/ui.js`):** Recognizes `magnet:?`, `ipfs://`, `ipns://`, `ar://`, `sha256:`, `blake3:`, IPFS CIDs, `https://`, and `[[wikilinks]]` inside minted molecules (strictly sanitized against XSS), rendering one-click Copy, safe Open, clickable `Jump to [[Note]] ↗`, and client-side zero-upload **Verify Local File** (`✓ SHA-256 MATCH` / `✗ MISMATCH` with pure-JS FIPS 180-4 fallback for HTTP/LAN/.onion). Holding `Shift` while dropping any local file (or clicking **Hash File → Pointer**) mints a ~220 B checksum leaf without storing a single payload byte.
- **Spatial Vault Drop, Base Document Reader Overlay (`D`) & Self-Hosting Quine (`userland/self-quine.ts`, `site/aesa-core.car`):**
  - Drop `.md` notes, **Obsidian folders**, `manifest.json`, or `.car` archives onto the stage. Drop one folder at a time. If there’s no recognized entry at its root (`library.json`, `SHA256SUMS`, `SHA256SUMS.txt`, or `checksums.txt`), **Import as workspace files** explicitly enables recursive import (up to 64 files). A broken or ambiguous collection never falls back to that import automatically.
- **Metadata-only Manifests & Local Copy Checks (`view/collection-manifest.ts`, `view/collection-coverage.ts`, `view/manifest-sky.ts`, `view/collection-check.ts`, `view/collection-worker.js`):** Drop a `SHA256SUMS` / `*.sha256` file or a multi-file v1 `.torrent` (or a folder containing `SHA256SUMS`) into **Sources** or onto the sky to mount an **unchecked** metadata-only reference collection in the current tab — no payload reads, no trackers, no Swarm offers, and no workspace minting. Open any listed file to see its verification spans and neighbor-file dependencies, then choose **Check local copy…** to preview exact byte ranges and run a one-shot, cancelable Web Worker check (`256 KiB` slices with pre/post snapshot validation; zero upload).
  - Press **`D`** (or click **`📄 Read`** in the HUD) to open the translucent glass **Base Document Reader Overlay**, which recomposes the active container's molecules strictly by ascending prime $p$ into rendered Markdown, checksum manifests, flowing text, or verbatim `.ts` code (`decodedUtf8`). Includes scroll capture, click-to-focus star coupling, live `[[wikilink]]` portal jumps, **`← Back` / `↑ Up`** history navigation, inline SHA-256 verification, `Raw`/`Rendered` toggle, `Copy`, and `Download`.
  - **`npm run mint:self` → `site/aesa-core.car` (182 KiB):** Mints all 13 frozen `core/` TypeScript files + `aesa-verifier.wasm.sha256` under ONE root portal (`Root M → aesahaettr`) with a self-describing on-wire `MANIFEST` and 100% SHA-256 round-trip verification. Dropping `site/aesa-core.car` onto `#camSphere` auto-labels every module portal so the entire kernel can be browsed, verified, synced over WebRTC, and downloaded straight out of the Mandelbrot set.
- **Collision-free Named Base Allocation & 2D/3D Portals (`view/scene.ts`, `view/render2d.js`, `view/render3d.js`):** Typing a new `BaseLabel` deterministically allocates a distinct, unoccupied primitive Mandelbrot minibrot (periods 3–7) so separate named bases never overwrite or merge into each other. Clickable child container portals render with mint-count badges and labels in both 3D `#camSphere` and 2D Plane views.
- **Lazy frame loading (`view/frame-loader.ts` + `view/landing-cache.ts`):** Boot fetches only the active container frame via `/v1/frame` instead of decoding the entire workspace. Ray-landed `f64` geometry is persisted in a disposable sidecar cache (`landing-cache.v1.json` on Node, in-memory map in the browser worker) keyed by `(mintCid, frameKey, numericsVersion)` so cold reloads skip redundant Newton landing.
- **In-browser zero-import WASM verifier (`view/wasm-client.js` + `site/verify.html`):** Loads freestanding `aesa-verifier.wasm` (`WebAssembly.Module.imports(mod).length === 0`, zero libc/WASI) directly in the browser to independently re-verify the selected molecule or every molecule in the active frame against the formally checked Bend 2 kernel, alongside a standalone tamper-lab & 1,024-molecule batch benchmark at `aesahaettr.com/verify.html`.
- **Full `CutProfile` v1 picker & keyboard flight controls:** Press **`/`** to focus the omnibar (`Esc` to exit) with `aesa-cut-v1-default` (token), `grapheme`, `grapheme-branching`, `explode`, `line`, `atom`, and media CID ingest with zero silent truncation. Press **`Shift+Enter`** to descend into the focused child portal / base, **`Alt+Enter`** to ascend to the parent base, **`W`** to toggle viewport-scoped worldlines with off-screen destination edge badges (`← / → "label" (p=...)`), **`Space`** to lock onto the crosshair target, **`M`** for Dev Inspector / Minimalist mode, **`B`** for Black Sky, and **`H`** (or **`?`** / **`Æ`**) for the compact HUD info, spinoffs, and keybindings popover.
- **Dense-frame pagination & screen-space LOD:** Frames stream across bounded cursor pages (`Load more` / auto-page) with a `5px` screen-space cell culling pass to keep dense constellations responsive.
- **Inspector diagnostics:** Displays local/flat bit budgets (`Word Bits`), click-to-copy lossless v4 `Wire` hex, Prüfer timeline/groove verdict, and independent browser WASM verification status without bloating scene payloads with decimal rational expansions.
- **In-UI Peer Sync & Spectral Broker Discover:** Resources → Peer Sync panel triggers direct `/v1/sync/pull`, CORS-enabled `.car` archive pull, OR remote Spectral Broker discovery (`/api/dag/broker-discover`, auto-syncing resonant peers) with optional Bearer token, displaying spectral cosine similarity, delta blocks pulled, and any cryptographic equivocation alerts.
- **All four view modes & soft-rebase:** `#camSphere` $\mathrm{SL}(2,\mathbb{C})$ sky-dome, Bulk Ball $H^3$, 2D plane, and Hopf $S^3$ project the same Layer-0 addresses with `FrameStack` `Shift+Enter` / `Ctrl` / portal descent across unbounded nesting, preserving upper-sky lineage context (`skyLineage`, projected on head rotation rather than forward flight) and zoom-to-read leaf approach for centered text leaves and Acts.
- **Universal Constellations, Authored Neighbourhoods & Deliberation Theatre (`view/constellation.ts`, `view/composition.ts`, `view/theatre-sky.js`, `site/theatre.html`):** Projects arbitrary `aesa-*` DAG records, deliberation histories, and URL/document batches through the shared `#camSphere` sky renderer with distinct causal, membership, citation, subject, and comparison edges. Authored neighbourhood compositions (`aesa-sky-composition-v1`: Root, Basilica, Rabbit, Airplane) steer star flocking without altering record identity or becoming deliberation premises. Single-pin walks trace upstream/downstream provenance with prioritised edge opacity (`edgeOpacity`) and an edge-visibility toggle (`edgesHidden`); two-pin focus (`Shift+Click` or **Compare with**) highlights shared ancestors and exclusive frontier rings.
- **One-Sky Sources Overlay & Portable Offline Inquiry Exchange (`view/sky-ingest.ts`, `view/sky-inquiry-record.ts`, `view/sky-inspect.ts`, `view/sky-inspector.js`, `view/sky-outbox.js`, `view/sky-inquiry.js`):**
  - **One sky overlay:** Paints source constellations and inquiry notes directly over the active workspace sky while keeping the omnibar, lineage breadcrumb, and unrelated mints available (`Insert selected mint` inserts a wire reference into a draft without marking it consulted).
  - **Batch ingestion & honest boundaries:** Ingests up to 32 local files (`.md`, `.txt`, `.json`, `.car`) or explicit HTTP(S) URLs into a sealed `aesa-url-constellation-v1` receipt with explicit failure recording and zero background crawling. In static browser mode, third-party URLs must permit CORS; blocked URLs are reported cleanly.
  - **Search, semantic diff & passage-anchored notes:** Search and filter stars (`unresolved`, `isolated`, `shared`, `revisions`, `unanswered`, `unmarked`) as pure navigation highlights; compare two stars semantically (replaying canonical inspection histories, observer decisions, reply corroboration via `classifySupport`, or shared document citations/headings/terms); read documents/notes in movable floating cards, select exact UTF-16 passages (`Ask about selection`), and land unsigned `aesa-sky-inquiry-v1` questions, checks, or replies (`Anonymous` if no label is given) with strictly explicit `consultedCids`.
  - **Offline CAR exchange & opt-in local folder watch:** Export and reopen complete exchange CARs offline (`Save CAR` keeps the base root immutable and appends notes as additional CAR roots). Where supported by the browser, **Watch folder** polls a chosen folder read-only for matching CAR updates; **Auto-save on land** is a separate explicit opt-in that writes a fresh unique snapshot CAR only on local note landing (never on import, keystroke, or receipt; full snapshots accumulate and presence is not advertised).

---

### Follow a reference without sending the source

Choose **Copy reference** on a document, page, clause, manifest entry or Sky card. For a passage, select words in the Sky card and choose **Copy selection reference**. On a question, **Copy reference** addresses the note itself; **Copy passage reference** addresses the original words without the note. Paste the `aesa:1:` address in **Search** (Ctrl/⌘+K) and press Enter. It is a local lookup, not a web URL or a request to join a discussion.

The other reader needs the matching book mounted or already downloaded, the exact manifest mounted, the Act and clause already opened in this tab, or the same standalone text open via **Discuss text**. A note address requires the record in the loaded inquiry. Missing material is reported, never downloaded by following an address. A reader address carries commitments, positions and optional UTF-16 offsets, not the title, path, words or conversation. Someone with a candidate copy can test for a match.

**Open in reader** on a question returns to the referenced section and highlights the exact range. A highlighted Markdown clause shows its source spelling so formatting cannot move the selection. Standalone text opens on the Sky card instead. Note counts on **Discuss** and in the outline reflect direct subjects in the currently loaded inquiry, including replies, not a search for public discussions.

### Discuss the same passage from two copies

Open a Many Copies page or UK clause and choose **Discuss** beside it. **Discuss document** in the header addresses the whole edition instead. For a standalone UTF-8 `.txt` or `.md` file or paste, use **Sources → Discuss text** instead of **Land sources**. The text stays in this tab. Select words on the Sky card, choose **Ask about selection**, then **Land note**.

In another tab, open the same target and choose **Link tabs** in both, or use **Save CAR** on one side and **Load update** on the other. The address does not deliver messages by itself. The exchange carries the reference, section position and length, selected offsets and landed notes, not the original text, filename or reading path. Anyone with a candidate copy can check for a match. Anything you type or quote in a note travels with it. Worker jobs separately disclose the extracts you choose.

Opening the CAR alone shows the discussion without the missing text. To check a selection, use the matching local copy. Selection offsets refer to the original text (raw Markdown for clauses), not rendered HTML. Even different line endings matter. Structured sources supply a stable, version-specific `edition` key and section IDs; a revised edition, changed section or repeated page at a different position gets a separate thread. Manifest entries keep their existing **Discuss reference** and **Check local copy** actions.

### One worker, one draft

Choose **Sources → Try a worker · UK law example**. This uses two teaching extracts, not a certified legal record. The offline rehearsal exercises the handoff without answering the question. For your own material, land a question and choose **Assign** on its card. Select text in a document or note and choose **Add passage to job**. Check the ordered passages and **Preview request**. The 6 KiB limit includes instructions and JSON. Narrow the selection if needed; no silent truncation.

- **Local Ollama:** install `ollama pull qwen3:4b-instruct-2507-q4_K_M` and run the viewer on localhost. Choose Local Ollama, preview, then send once. The browser posts directly to loopback with a two-minute timeout. No service is started, no key is read and no fallback is attempted.
- **External worker:** save the job JSON, keep the session open and load the returned draft JSON. From the package directory, `node scripts/sky-worker.mjs ollama < job.json > draft.json` performs one local call; replace `ollama` with `fixture` to rehearse offline. The worker gets `jobId` and `request`, not the collection. Return the same `jobId` and a `draft` matching `request.format`.
- **Review:** quoted text must occur in its numbered extract. Only cited records become the proposed reply’s `consultedCids`. Check the reasoning yourself. Approval lands an ordinary unsigned reply. Save the full CAR and the separate local receipt to reconstruct the approved request and reply offline. The receipt includes references, ranges, the answer and quotes; treat it as sensitive. Replay cannot prove delivery, model identity or truth.
- **Link tabs:** opt in on both tabs of the same origin, browser profile and sealed collection. All landed notes (including quoted passages and references) are shared on a same-origin BroadcastChannel, not just the selected question. No authentication or confidentiality against other code on that origin. No source files, drafts, receipts or private marks are sent. Opening the link exchanges existing notes; subsequent local landings announce the current note set without echo writes. Activity is session-only. Save a CAR for durability. This is not cross-device sync or an agent connection.

### Follow the evidence in a reply

Open **Details → Evidence** on a newly approved worker reply. Each citation has a portable address, in citation order. Two citations can point to different places in one record. A unique quotation selects those words within the supplied extract. If the quotation occurs more than once there, the address selects the entire extract rather than guessing. The footer still reports the supplied range. Missing text does not block other citations. Historical replies without these addresses keep their original IDs; use the corresponding viewer version or newer to open exchanges containing the new field.

**Offline exercise, Node 24, from the package directory:** run `node scripts/sky-meeting.mjs` for a private draft, then add `--release-a` to let a second process review a synthetic collection. Add `--release-b` to include the second reading in the exchange. Compare with `--latest` (different first reading), `--incomplete` (missing end of register), or `--later` (different delivery date). Each run starts fresh; the flags authorize local fixture landings only. Add `--car` to emit the binary CAR instead of the host's JSON summary. It includes the synthetic source documents and released turns, not private drafts or receipts. Pipe that output to `node scripts/sky-meeting.mjs inspect` for a separate offline challenge. These readers use fixed rules, not a model or a peer network.

### Which conclusion changes on the return trip?

Run `node scripts/sky-meeting.mjs --release-a --release-b --release-return`. A fresh process reconstructs A's two standing interests from the original reading. The €540 invoice was €60 above the selected €480 quote. That subtraction still holds. B cites a later €540 quote. Under this fixture's last-quote rule, Chronoscope reopens only the current comparison (€0). The rule is a local choice, not a judgment about which contract applies.

- With `--same-price`, both quotes say €480. The comparison remains €60 but gets a new revision because its premise moved to the second occurrence. Add `--latest` and no revision is needed.
- With `--incomplete`, the current comparison is suspended. Without `--release-b`, A sees no objection. Without `--release-return`, the return stays in the host preview, outside the CAR.
- Pipe the four-turn run with `--car` to `node scripts/sky-meeting.mjs inspect` to recalculate the response and match `verifiedReturn` against the landed note. The CAR carries the evidence and replies, not a running process or the private ledger. Replay uses the same deterministic rules, not proof of identity or autonomous learning.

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