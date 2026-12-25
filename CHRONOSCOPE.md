# Chronoscope

**Two Acts lose “Community law”. Did the same instruction remove it from both?**

No. The European Union (Withdrawal) Act 2018, Schedule 3 paragraph 1(a), tells the reader to omit “or with EU law” from Scotland Act 1998 §57(2). Those words aren’t in the enacted text. Paragraph 3(a) omits Northern Ireland Act 1998 §24(1)(b) itself. It quotes no words to delete. A common change of terminology could explain the readings without making the two operations the same.

The bundled passages are a **synthetic teaching fixture**, not publisher XML. Replay checks the two specific paragraph forms. A mention elsewhere in the schedule is only a lead.

Chronoscope lets one reader send another the question, the passages and the steps needed to check a comparison. The second reader can reproduce the discrepancy without downloading the full atlas. They can also see where the evidence runs out.

**[Open the interactive demo](https://aesahaettr.com/chronoscope.html)** or open [`site/chronoscope.html`](./site/chronoscope.html) locally. The first case uses a fictional gate invoice to show which conclusions depend on which records. Select **UK legislation** to replay the example below, inspect the eight passages and download the evidence. Unchecking a reading changes the evidence available to the phrase comparison, not the contents of the archive.

## 1. Replay the example offline

From a fresh checkout, run this at the repository root with Bash and Node.js 24 or newer. The fixture is included. No package installation, network connection or AI service is needed.

```bash
bash mvp-0/scripts/demo-chronoscope-offline.sh
```

Look for these lines during the first offline replay:

```text
inquiry binding: MATCHED
verified provisions: 8/8 | quotes: 7/7 (verified) | discrepancies reproduced: 1/1 (verified)
inferred candidate sequences (unwitnessed): 1 | missing premises: 1
```

**What matched?** The evidence covers the versions named in the original inquiry. The replay checks the passages against the selected snapshots and finds the same wording mismatch.

**What’s missing?** A 2011 order offers a possible explanation. We don’t have the intermediate text needed to establish the sequence. The replay verifies neither the publisher’s identity nor the law in force today.

The demo supplies its own snapshot identifiers (*roots*). For an independent check, obtain the roots you trust separately from the evidence package. A, B and C below are roles played by local scripts. The final step switches from legislation to this repository and asks which claims depend on a changed file.

For the [conformance checks and replay benchmark](./docs/08-conformance.md), run `npm ci` and `npm run --silent verify:substrate` inside `mvp-0/`. For help adapting the handoff to a public corpus, see [pilot scope and contact](./FUNDING.md).

### Walkthrough

In ~1.5 seconds against the committed 92 KB offline fixture (`mvp-0/fixtures/chronoscope-uk-mini/`) and this repository itself (`repo-aesa`), the script runs:

1. **§1 Before/after comparison + versioned normalization (`scripts/query-uk.mjs compare`)**:
   - **HRA §11** (`ukpga/1998/42#section-11`): raw diff catches CLML heading punctuation & label newline drift → `civic-reading-norm-v1` classifies `formatting_only_under_norm_v1` without overwriting the raw comparison.
   - **HRA §6** (`ukpga/1998/42#section-6`): statutory omission marker `. . . .` is explicitly preserved as `4 __omitted__` (`substantive_change`), never collapsed as whitespace.
   - **Scotland §57** (`ukpga/1998/46#section-57 --withhold-from`): produces `status: "incomplete"`, `rawDiff: null`, and an explicit missing-input question — never fabricates deletion.
2. **§2 Role A — single-shard discovery (`scripts/probe-parallels.mjs`)**:
   - Runs frozen `reciprocal-delta-v1` on `ukpga-1998` alone; discovers the uncited parallel pair Scotland Act 1998 §57 ↔ Northern Ireland Act 1998 §24 losing `"community law"` and emits a non-executing (`authority: "none"`) `aesa-civic-inquiry-v1` referencing out-of-shard `ukpga/2018/16`.
3. **§3 Role B — multi-shard resolution + Role C — offline replay (`scripts/resolve-inquiry.mjs`)**:
   - **Role B** verifies that its loaded shard matches A's inquiry root and section CIDs, resolves across `ukpga-1998`, `ukpga-2018`, and `uksi-2011`, distinguishes Scotland’s quoted operand from Northern Ireland’s whole-provision omission in `ukpga/2018/16#schedule-3`, surfaces `uksi/2011/1043` arts 2, 3, 6 as an explanation to check, and exports one deduplicated CAR (`19,440 B` / 22 blocks vs `34,359 B` / 43 naive single-clause receipt blocks).
   - **Role C** verifies and replays the CAR + recipe in a clean process with **zero atlas access** against caller-pinned `pinned-roots.json` and A's original inquiry (`--inquiry`), checking inquiry-to-package binding, inclusion, literal quotes, and discrepancy reproduction (8/8 provisions, 7/7 quotes, 1/1 discrepancy reproduced in ~15 ms). Also demonstrates delta transfer (`--have-car` / `--local-car`: `13,469 B` when C can reuse five blocks from the six-block Scotland §57 receipt; the display anchor is separate).
4. **§4 Corpus Two (`repo-aesa`) + Observer-Owned Selective Re-Evaluation (`scripts/chronoscope-repo.mjs`)**:
   - Scans this repository as Corpus Two (`cap:0a-graph` through `cap:4-observer-ledger`, connecting each documented capability anchor below → implementation module → CLI script → regression test).
   - Seeds file-presence chains honestly as `mapped` (reserving `verified` for scoped execution runs) and demonstrates `relevant` (prompts **1/7** affected capability, skips 6), `duplicate` (prompts **0/7**), `unrelated` (prompts **0/7**), and `contradictory` (prompts **1/7**, preserving every historical conclusion revision via `supersedesConclusionCid`). Revert handling (`A -> B -> B -> A`) is covered in `tests/vectors/chronoscope-observer.test.ts`.

### UK audit replay

**[What can we reconstruct from the UK Law Atlas?](./docs/uk-audit/report.md)** The 15 December 2026 snapshot yielded 3,888 within-slice questions across 746 slices. The report separates what replay verified from what remains unexplained. It includes the original Scotland / Northern Ireland discrepancy, eight dated readings and a Welsh case where the reader abstained. Unlike the miniature above, these are real archive receipts.

From `mvp-0/` with Node.js 24+ and dependencies installed (`npm ci` once), run `npm run replay:audit` offline. It checks the pinned report manifest, both original inquiries against inventory roots, and the dated XML extracts against the saved readings. No atlas, model or live publisher is needed. Verify the release pin independently if you do not trust the checkout. The SHA-256 of `docs/uk-audit/SHA256SUMS` is `6e5e5a61a14124c7e3bd743ab3040603b899791dc9d90c75dcd1f74ae4c1d2f4`.

**Full reproduction** needs the separate pinned atlas, several GiB of free disk and new output paths. From the same directory, set `ATLAS` to the directory containing `atlas-catalog.json`. The revision argument is the original experiment label; the scripts also bind source hashes. A change to the pinned experiment must not silently replace the report.

```sh
set -eu
out=$(mktemp -d)
set -- --atlas "$ATLAS" --pins fixtures/uk-2026-12-15.pins.json --revision cb543c4
node scripts/inventory-uk.mjs "$@" --out "$out/inventory"
inv=$out/inventory/coverage.json
node scripts/shift-uk.mjs "$@" --inventory "$inv" --seed 12F.4-within-v1 \
  --inventory-sha256 270ca870901f8b59280e1364c9f1d38cc81688dec6d1ae92866f931116db07d9 --out "$out/within"
node scripts/audit-uk.mjs --inventory "$inv" --shift "$out/within" --out "$out/report"
diff -r ../docs/uk-audit "$out/report"
```

The generator accepts only this completed run. It rechecks all case acknowledgements and evidence, uses the public eight-source manifest in `fixtures/uk-audit-dates/`, and omits bulk case archives and machine-specific logs. The original atlas-only outcome and later dated supplement remain separate. For publication, the human maintainer should review the scope, attribution, source metadata and exceptions, then record approval of the manifest digest in the release commit.

### Earlier two-corpus measurements (requires separate local corpus)

The demo above runs offline from a fresh checkout using the bundled fixture. The measurements below were recorded against a separate local full UK legislation atlas (`../data/uk/atlas`, `uk-ukpga` + `uk-uksi`, not included in this repository; full published archive and WebSeed `.torrent` hosted at [Internet Archive (`aesa-uk-law-atlas-v1`)](https://archive.org/details/aesa-uk-law-atlas-v1)):

- **Role A (`ukpga-1998`)**: `1,368` queries → `97` mutual uncited pairs → `82` with enacted versions → `13` shared deltas → `6` shared F-note targets → `13` non-executing inquiries (`6.7 s`).
- **Role B**: resolves Scotland §57 ↔ NI §24 across 3 slices (`ukpga-1998`, `ukpga-2018`, `uksi-2011-p01`) into **2,720,531 B** (23 unique blocks) vs **5,305,811 B** (49 blocks) naive (**48.7% saved**); delta transfer **1,669,029 B** (**68.5% saved**).
- **Role C**: zero-atlas offline replay of all 9 provisions, 9 quotes, and 1 discrepancy in **55.2 ms** (delta: **37.5 ms**).

---

## 2. CLI Reference (Run from `mvp-0/`)

Syntax examples below require the indicated inputs. For the bundled offline fixture, `<corpus-dir>` is `fixtures/chronoscope-uk-mini/ukpga` (or `.../uksi`) and `<atlas-root>` is `fixtures/chronoscope-uk-mini`; substitute your local atlas paths when querying a separate full corpus:

| Stage | Command | Inputs / Purpose |
| --- | --- | --- |
| §0 | `node scripts/query-uk.mjs graph ukpga/1998/42 --atlas <corpus-dir> --limit 1 --json` | Needs corpus dir (e.g. `fixtures/chronoscope-uk-mini/ukpga`) — split graph hydration + CID verification |
| §0 | `node scripts/query-uk.mjs section "ukpga/1998/46#section-57" --atlas <corpus-dir> --variant enacted --json` | Needs corpus dir — exact enacted single-hop lookup |
| §0 | `node scripts/query-uk.mjs verify <receipt.car> <uri> --root <cid> --json` | Needs exported receipt CAR + caller-pinned root — zero-atlas offline verifier |
| §1 | `node scripts/query-uk.mjs compare <uri> --atlas <corpus-dir> --normalize --json` | Needs corpus dir — raw before/after + versioned normalized reading |
| §2 | `node scripts/probe-parallels.mjs --atlas <corpus-dir> --slice ukpga-1998 --inquiries-out /tmp/inq.jsonl` | Needs corpus dir — frozen `reciprocal-delta-v1` probe & inquiry emitter |
| §3 | `node scripts/resolve-inquiry.mjs resolve --atlas <atlas-root> --inquiry /tmp/inq.jsonl --out-car /tmp/ev.car --out-recipe /tmp/r.json` | Needs atlas root (e.g. `fixtures/chronoscope-uk-mini`) + inquiry JSONL — Role B resolver + deduplicated CAR |
| §3 | `node scripts/resolve-inquiry.mjs replay --car /tmp/ev.car --recipe /tmp/r.json --roots <roots.json> --inquiry /tmp/inq.jsonl` | Needs CAR, recipe, pinned roots (e.g. `fixtures/chronoscope-uk-mini/pinned-roots.json`) & inquiry (zero atlas access) — Role C replay |
| §4 | `node scripts/chronoscope-repo.mjs graph cap:0a-graph --json` | Runs on this repo — Corpus Two capability → impl → CLI → test graph |
| §4 | `node scripts/chronoscope-repo.mjs seed-ledger --ledger /tmp/l.json && node scripts/chronoscope-repo.mjs diff-scan --ledger /tmp/l.json` | Runs on this repo — observer-owned selective re-evaluation |

---

## 3. Documented Capability Anchors (Corpus Two · `repo-aesa`)

`chronoscope/repo-corpus.ts` witnesses these seven capability chains directly from this document to their implementation modules, CLI scripts, and regression tests:

- **`cap:0a-graph`** — Split graph hydration & CID check without silent empty answers (`query-uk.mjs graph`).
- **`cap:0c-versions`** — Revised + enacted single-hop resolution without substitution (`query-uk.mjs section --variant enacted`).
- **`cap:0d-receipt`** — Offline single-section verification against caller-pinned root (`query-uk.mjs verify`).
- **`cap:1-compare`** — Raw before/after comparison + separate versioned normalized reading (`query-uk.mjs compare --normalize`).
- **`cap:2-reciprocal-delta`** — Frozen `reciprocal-delta-v1` bounded JSONL probe & non-executing inquiries (`probe-parallels.mjs`).
- **`cap:3-evidence-package`** — Multi-shard inquiry resolution, inquiry-to-package binding, deduplicated CAR export & offline replay (`resolve-inquiry.mjs`).
- **`cap:4-observer-ledger`** — Observer-owned premise → dependent selective re-evaluation & repository corpus (`chronoscope-repo.mjs`).

---

## 4. What Chronoscope Verifies (and Does Not Claim)

- **Verifies:** Cryptographic block inclusion under caller-pinned slice roots (snapshot → Layer-0 member mint groove → 36-byte `AESA` pointer → Act bundle → section block), inquiry-to-evidence scope consistency (`rootSnapshotCid` and all 4 subject section CIDs), literal quote presence/absence, and terminology discrepancy reproduction — offline, with zero atlas access.
- **Keeps explicit:** Missing premises, unwitnessed intermediate versions, abstained/unanswered inquiries (`abstained_unanswered`), scope mismatches (`scope_mismatch`), and budget truncation (`budget_bytes_reached` / `budget_candidates_reached`).
- **Does not claim:** Publisher identity, legal effect or force of law, or a general automated method of legislative history discovery. File presence in a seeded repo ledger is marked `mapped`, not `verified`, until a scoped execution is recorded.

---

## 5. Architectural Boundaries

### Ordinary Reads vs. Deliberate Observations vs. Layer-0 Mints

1. **Ordinary Read (ephemeral, zero write):** Calling `query-uk.mjs section`, `search`, or `graph` leaves **no** mint and **no** ledger entry (preserving itinerary privacy and avoiding probe bloat).
2. **Deliberate Observation — Local Content (Layer-1 `dag-json`, zero Layer-0 mint required):**
   An observation becomes *deliberate* when an observer commits a premise, comparison, inquiry, or conclusion to replayable state (`aesa-civic-compare-raw-v1`, `aesa-civic-inquiry-v1`, `aesa-civic-evidence-package-v1`, `aesa-chronoscope-observation-v1`, `aesa-chronoscope-conclusion-v1`), each content-addressed by deterministic CIDv1. Proposition, derivation, and attestation stay separate as content.
3. **Anchored Publication (Layer-0 `Mint` + `WitnessSnapshot`):**
   A Layer-0 `|p, a⟩` mint (`core/record`) is minted only when a publisher or observer explicitly chooses to commit content CIDs onto a Prüfer timeline lens `⟨Q, r|` (e.g., publishing a slice snapshot or an opt-in ledger checkpoint).

### Branch-Local Recursive Time Without a Global Clock

Orthogonal algebraic branching already lives in `core/time/prufer.ts` ($`\hat{\mathbb{Z}} \cong \mathbb{Z}_2 \times \hat{\mathbb{Z}}_{\text{odd}}`$), paired with Layer-1 causal DAG links (`prevCIDs` / `supersedesConclusionCid`) and domain timestamps kept strictly as content:

| Need | Mechanism | Layer |
| --- | --- | --- |
| Disambiguate parallel observer lineages without a central clock | Prüfer `TimelineBall` $`U(r, Q)`$ in $`\hat{\mathbb{Z}}_{\text{odd}}`$ (`core/time/prufer.ts`) | Layer-0 (frozen) |
| Record observer-local succession & cross-branch causal joins | `WitnessSnapshot.prevCIDs` + `ObserverConclusionV1.supersedesConclusionCid` | Layer-1 |
| Replay an earlier view deterministically | Pin `sliceRoots` + `inquiryCid` + `packageCid` / `artifactCid` + `recipeId` | Layer-1 |
| Represent legal effective dates, enactment dates, fetch timestamps | Content metadata fields (`variant`, `fetchedAt`, `observedAt`, `effectiveDate`) | Domain content (never `core/`) |
