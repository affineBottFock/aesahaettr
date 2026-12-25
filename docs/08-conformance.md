# What can a second reader check?

Start with the [Chronoscope walkthrough](../CHRONOSCOPE.md). The example reproduces a wording discrepancy and leaves a gap in the history. A passing result **requires** the gap to remain visible.

## Reproduce the checks

Use a full public checkout, Node.js 24+, npm and Bash. The first command uses only bundled files. Dependency installation may need the network; the full test suite uses temporary directories and local sockets. No paid services, credentials or external atlas are needed.

```bash
bash mvp-0/scripts/demo-chronoscope-offline.sh
cd mvp-0
npm ci
npm run --silent verify:substrate > verification.json
```

Check the exit status first. Success requires `ok: true`. Progress goes to stderr; stdout is a single JSON report. On a failed step, look for `failed` and the diagnostic on stderr. The redirect is optional; keep local reports out of commits. To investigate a failure, run the relevant check separately from the package directory:

- `node scripts/seal-identity.mjs --verify` checks the bundled signed statements against the bundled public keys. This does **not** sign or authenticate the checkout.
- `bash scripts/demo-chronoscope-offline.sh` exercises comparison, discovery, full and delta replay, then repository observation. The release check expects seven mapped capabilities and review counts of 1, 0, 0, 1 for a relevant, repeated, unrelated and contradictory observation respectively. Mapping a dependency does not execute its test.
- `node scripts/probe-distinction.mjs --json` emits the observations, minimal witnesses and recovery costs below.
- `npm test` runs TypeScript, the frozen-core import boundary check, the Markdown math delimiter check (`check:math`), and Vitest. The release command requires a nonempty suite with every test passing. The JSON counts come from this run, not a stored total.
- `npm run check:bend` (when the Bend 2 toolchain is installed) runs `bend --check-only` across all 16 Bend 2 modules (53 law declarations, including `observation.bend`, `community_loss.bend`, `deliberation.bend`, and `inspection.bend`).
- `npm run --silent bench:replay` rebuilds the evidence and measures replay. The broader `npm run bench` is separate and is not a release gate.

## What is exhaustive?

**Evidence availability.** The mini fixture supplies eight receipts: Scotland §57 and Northern Ireland §24, each enacted and revised; Withdrawal Act schedule 3 as enacted; and articles 2, 3 and 6 of the 2011 Order as revised. The probe checks nine predicates on all 256 subsets. One question is whether either section lost the literal phrase “Community law”. Either enacted/revised pair suffices here. Starting with both pairs, four minimal ways of losing the proof exist: remove one receipt from each pair. An unknown answer is not a negative answer.

**Text decisions.** `tests/vectors/community-loss.test.ts` separately varies the phrase in four readings. For each of the 81 combinations of present, absent or unobserved, the test enumerates the compatible complete assignments among 16 possibilities. The decision must agree with all of them or abstain if they disagree. This says nothing about the legal effect of the wording.

**Independent reuse.** Two Northern Ireland archives supply different readings. Neither contains the other section block. A later reader uses a deduplicated CAR and separate index, verifies both receipts against its own pin and rejects a contrary interpretation. This is local replay, not a test of whether a network will locate the archives.

## How to read the benchmark

Each run generates an inquiry, a full CAR, a local Scotland §57 receipt, a delta CAR and their recipes. For each case, one untimed warm-up precedes seven measured calls to `verifyAndReplayEvidencePackageOffline`. The report includes raw samples, median milliseconds, Node/OS/CPU metadata and the benchmark process's peak RSS in KiB. RSS includes setup in that process, not its child processes; it is not the verifier's incremental allocation. Input generation, disk reads, process startup and preloading the receiver's verified blocks are outside the replay timer. Full runs precede delta runs; timings are descriptive, not a speed guarantee.

Every sample checks inquiry binding, eight provisions, seven quotes, one discrepancy, one candidate sequence and one missing premise. For the bundled fixture:

- Separate standalone receipts total **34,359 B**. The full evidence CAR is **19,440 B** in 22 blocks.
- The receiver's standalone receipt has six blocks. Five overlap the full CAR; the optional display anchor is not needed. The delta is **13,469 B** in 17 blocks. The benchmark checks that its CIDs are exactly the missing set.
- These are CAR sizes, **not** all-in wire costs. The JSON reports recipe, inquiry and existing receipt sizes separately. The recipient also needs trusted root identifiers. The full and delta recipes differ.

## Where the guarantees stop

- **Identity is not availability.** A verified block matches its content address. A reader can name a missing block only if its address survives. Recovering an intermediate snapshot may reveal a further gap. A complete traversal from one root says nothing about unreferenced records, other roots or media outside the traversal.
- **Discovery is not adoption.** A rebuilt catalogue can list foreign, unsigned and competing snapshots without choosing them as local history. A surviving local identity and a unique signed tip in a workspace allow an inference, not proof of the observer's last private selection. A missing head is not proof of an empty universe. See [storage and recovery](./03-layer1-witness-and-sync.md).
- **Evidence is not authority.** The demo supplies pins for reproducibility. Independent use requires selecting trusted roots and keeping the original inquiry. A verified quotation does not authenticate its publisher, establish causation, or prove the law in force today.
- **Local tests are not deployment guarantees.** Discovery ranks candidates, not truth. Limited search, missing providers and exhausted budgets can leave questions unanswered. Local relay and synchronization regressions do not certify production privacy, availability, payment settlement or capacity under load.
