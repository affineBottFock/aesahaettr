# 06 — Interactive Viewer Scope (`mvp-0/view/`)

*Companion to `PAPER.md` geometry sections, `docs/02-geometry-and-camsphere.md`, and `mvp-0/view/`.*

The interactive explorer (`#camSphere`, Bulk Ball $H^3$, 2D plane, Hopf $S^3$) is a **local geometric witness** for Layer-0 addresses and Layer-1 persistence. It demonstrates minting, Prüfer filtering, soft-rebase descent, and Lorentz flight. It is **not** a product-complete UI: density and nesting are handled by deliberate collapse rules documented below. Layer 0 (`core/`) and Layer 1 (`storage/`) remain the authoritative proof of the spacetime model; viewer UX refinements are Future Work in `#userLand`.

**Scope of this release:** mint, inspect, and navigate molecules on `127.0.0.1` with no auth. WAN-facing `view` / `api` exposure is out of scope (`docs/04-api-and-cli.md`).

---

## 1. Implemented capabilities

- Text, explode-char, and media-CID leaves mint to exact places on $M$ and reload from the Witness DAG.
- Prüfer lenses $\langle Q, r|$ filter the in-memory / persisted stream.
- All four view modes project the same Layer-0 addresses (`view/lorentz.js`, `view/render3d.js`, `view/render2d.js`).
- `FrameStack` soft-rebase with Ctrl / portal descent supports unbounded nesting without an in-chart `f64` cliff.
- **Explode chars:** one `.w1` molecule per UTF-8 grapheme for the full payload. After `EXPLODE_CHARS_PER_BASE` (256) molecules in the active container, the mint path appends a nested period-2 step (`χ1`, `χ2`, …) and continues. Explode **off** uses phrase chunking (33–2400 chars) or Layer-1 CID ingest (>2400).

---

## 2. Lineage projection: active frame, portals, ancestors

At active container depth $d$ (`state.baseSpecs.length`), molecules are classified relative to the current frame (`view/state.js`, `view/render3d.js`):

| Relation to active frame                       | Presentation                                                                                                          |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Same `baseSpecs` (depth $d$)                   | Individual markers (LOD labels as configured)                                                                         |
| Strict descendants (depth $> d$, prefix match) | Collapsed to a **child portal** at the next step’s `localCenter`, with aggregate mint count (`getActiveChildPortals`) |
| Ancestors / off-lineage                        | Outer concentric sky shell (unboosted head rotation); not the live boost frame                                        |

Descendants are not removed from the store when the observer ascends: re-entering a portal or selecting a row in **Populated Bases** restores the deeper constellation. Collapse is the density policy for this release so large workspaces do not fill the celestial sphere with every nested leaf at once.

In 2D local-rebase mode, drawing further restricts to the active container; Sky-Dome portals remain the primary depth browser.

---

## 3. Explode overflow and portal identity

Long explode sequences nest via repeated period-2 alphabets labeled `χn`. Child portals are keyed by the next Lavaurs pair `${B0}:${B1}`. Because every `χn` reuses the same period-2 roots, a parent frame currently presents **one** portal for the entire χ chain (large count), rather than distinct portals per nest step. Display labels compact trailing χ steps (`formatContainerLabel`); portal keys do not yet incorporate label or depth.

| Mechanism                    | Role in `mvp-0`                                       |
| ---------------------------- | ----------------------------------------------------- |
| Descendant → portal collapse | Intended density rule                                 |
| Shared P2 key across `χn`    | Known limitation of the current explode overflow path |

Follow-ups (viewer-only, no `core/` change): key portals by nest label/depth, or mint overflow into sibling batch containers instead of a linear same-alphabet stack. Painting every nested leaf as an individual marker from Root remains a larger declutter / projection task and is **not** part of this freeze.

---

## 4. Operator notes

1. Short explode payloads remain in-frame constellations under the active base.
2. Long explode runs introduce `χ*` depths; the parent frame shows a portal (and Resource Manager / Populated Bases entries), not per-character labels for every nested leaf.
3. Enter the portal or jump via Populated Bases to inspect a batch.
4. Prefer Sky-Dome for multi-depth browsing when 2D local-rebase hides off-container markers.

---

## 5. Non-goals for this freeze

- Product-level search, multi-select, and cross-depth declutter of every molecule simultaneously.
- Distinct sibling portals for each explode nest step without entering the child frame.
- Authenticated or WAN-exposed `view` / `api` listeners.

The Layer-0 claim (geometry as identity), Prüfer timelines, and Layer-1 witness protocol do not depend on completing those `#userLand` items.
