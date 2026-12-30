# Æsahættr

**If we each put the same word on a map, will it land in the same place?**

Æsahættr uses the Mandelbrot set as a map for data. If we choose the same container and encode the same bytes, we’ll calculate the same address independently.

*We can agree on a place without sharing history.*

**[Open the sky](https://aesahaettr.com)** · Type something. Press **Enter**. You’ve just *minted* a record in your browser. Drag to look around, or press `Æ` (`H`) in the corner for controls and tools.

[![Characters arranged across the sky in Æsahættr’s Black Sky view](./static/sky_dome_ascii_crop.jpg)](https://aesahaettr.com)

**The DB is its own interface.** In the sky, open **Theatre** ([standalone](https://aesahaettr.com/theatre.html) or inside `#camSphere`) and choose **Act III**. Switch from **Canonical** to **By observer**. The references to Bree’s and Dale’s decisions move into different neighbourhoods. The water survey they both read is still one record. Select a star to trace its inputs, or open **Sources** to drop local files, CARs, or URLs into the same sky, compare two stars, select exact passages, and exchange portable offline inquiry notes (`aesa-sky-inquiry-v1`).

**Got a book room link?** Choose **Browse room**, pick a title and **Open in tab**. No library file or workspace sync needed. To help the next reader, choose **Re-seed tab copies…** and keep the tab open. [Share a Many Copies collection](./docs/06-viewer-status.md#share-one-book-on-the-static-site) or [add your own short text](./docs/06-viewer-status.md#contribute-a-short-text). Opening a room link alone does not join or publish anything.

**Read locally.** Drop your Many Copies reader folder onto the sky, check the preview and choose **Open in this tab**. Or open `library.json` by itself in **Sources**. Press `Ctrl/Cmd+K` to search the books and loaded UK indexes together. Swarm can stay off. Opening the folder neither copies it to disk nor shares it.

*Press `B` outside the Theatre to toggle Black Sky. Changing the view leaves the addresses intact.*

**tldr:** Core spec ([`laws.md`](./mvp-0/spec/laws.md) · [`conventions.md`](./mvp-0/spec/conventions.md) · [`glossary.md`](./mvp-0/spec/glossary.md)) · [Paper](./PAPER.md) · [Chronoscope](./CHRONOSCOPE.md) · [WASM verifier](https://aesahaettr.com/verify.html) · [Implementation](./mvp-0/README.md)

## Why the Mandelbrot set?

The Mandelbrot set contains smaller copies of itself. Æsahættr uses each copy as a container with its own map and a precise rule for translating local addresses back to the parent map.

Take the first letter of **Æsahættr**. Its UTF-8 bytes give us an angle of `100109/131072` of a turn on the outer map. What happens if we put `Æ` inside the period-two copy?

Replace each `0` in the angle’s terminating binary expansion with `01` and each `1` with `10`, including the trailing zeros. The new angle is `33290125555/51539607552`. It lies between `1/3` and `2/3`, the angles of the two external rays that meet at the root of that copy.

That substitution is called **tuning**. It works without drawing a single pixel. We can keep the path through the copies and the local address separately, even when the viewer can no longer resolve the difference.

<details>
<summary>Recover the letter and check the nested angle yourself (Node.js 24+, no install)</summary>

From the repository root:

```bash
(
cd mvp-0 || exit 1
node --input-type=module -e '
import { bytesFromWord } from "./core/codec/index.ts";
import { fromRational, toRational } from "./core/word/index.ts";
import { tune, PERIOD2_ALPHABET } from "./core/tuning/index.ts";
const local = fromRational(100109n, 131072n);
const { num, den } = toRational(tune(local, PERIOD2_ALPHABET));
console.log(new TextDecoder().decode(bytesFromWord(local)));
console.log(`${num}/${den}`, den < 3n * num && 3n * num < 2n * den);
'
)
```

You should see `Æ`, then `33290125555/51539607552 true`. The last check compares integers, so there’s no rounding. Try `33419n` instead of `100109n` to recover `AE`.

This example encodes the bytes directly. A record can also hold a pointer to a larger file. To read that file, you still need the referenced bytes.

</details>

## What did I know when I made that choice?

An address lets us find the same bytes. It doesn’t tell us who saw them, what else they knew, or why they reached a conclusion.

Æsahættr lets each observer keep a history of the records they choose to preserve. They can share a snapshot so someone else can check the evidence, even if the two disagree about what it means. **Chronoscope** follows the next question: *if the evidence changes, which conclusions should I revisit?*

**[Try Chronoscope in your browser](https://aesahaettr.com/chronoscope.html).** Remove a quote from a fictional invoice dispute, then check a real wording change in UK legislation. Both examples run locally. You can also open [`site/chronoscope.html`](./site/chronoscope.html) from a checkout without an internet connection.

For the command-line examples, run this from the repository root with Bash and Node.js 24 or newer. No package install or account required.

```bash
bash mvp-0/scripts/demo-chronoscope-offline.sh
```

- **Two Acts of Parliament.** In the synthetic teaching example both say “Community law”. A later instruction removes “or with EU law” from Scotland’s text; a different one removes Northern Ireland’s whole §24(1)(b). Look for `discrepancy_found`: the replay checks both instructions, but the example lacks the intermediate editions.
- **This repository.** A simulated edit to one source file flags one of seven documented capabilities for review. Repeating the observation flags none. The demo identifies what to recheck; it doesn’t run those tests.

[Read the UK audit and replay two real cases](./docs/uk-audit/report.md) · [Inspect the evidence and the limits of the check](./CHRONOSCOPE.md) · [Browse the live UK Law Atlas](https://aesahaettr.com) via **Search** inside the viewer. The live atlas fetches data; the demo uses bundled excerpts.

**Check the implementation.** From `mvp-0/`, run `npm ci` followed by `npm run --silent verify:substrate`. The [conformance guide](./docs/08-conformance.md) explains the finite experiments, raw benchmark samples and what a passing run cannot establish.

**Have a question that needs a reproducible answer?** [Commission a small Chronoscope pilot or sponsor public work](./FUNDING.md). You can run the checks yourself without paying or signing up.

## Tools & Spinoffs

Built on the same frozen core (`core/` v0.4) and Layer-1 CAR witness format — usable on their own:

- **Zero-import WASM Verifier** ([`verify.html`](https://aesahaettr.com/verify.html) · [`site/verify.html`](./site/verify.html)) — standalone browser and Node checker compiled from formally checked Bend 2 modules (`aesa-verifier.wasm`, 32 KiB Brotli, zero libc/WASI).
- **Deliberation Theatre** ([`theatre.html`](https://aesahaettr.com/theatre.html) · [`site/theatre.html`](./site/theatre.html)) — self-contained offline replay of *The mill at Bywater*, separating evidence possession, bounded inspection, acknowledgement, and care across two observer histories.
- **Chronoscope** ([`CHRONOSCOPE.md`](./CHRONOSCOPE.md)) — offline evidence packaging, cross-shard inquiry replay, and observer-owned selective re-evaluation for the supported legislative and repository examples.
- **Blind Witness Relay (BWR)** ([`docs/04-api-and-cli.md`](./docs/04-api-and-cli.md#3-blind-witness-relay-bwr--encrypted-folder-sync-relay)) — ciphertext-only CAR v1 relay with zero-KYC HTTP `402` rails (`L402`/`XMR402`) and two-way encrypted folder sync (`aesa watch`).

## Explore further

- **Navigate:** [Viewer controls](./docs/06-viewer-status.md) · [Geometry and camera](./docs/02-geometry-and-camsphere.md)
- **Understand:** [Why Æsahættr exists](./docs/00-genesis.md) · [Addresses and timelines](./docs/01-core-spacetime.md) · [Witnesses and shared histories](./docs/03-layer1-witness-and-sync.md) · [Paper](./PAPER.md)
- **Build:** [Implementation and tests](./mvp-0/README.md) · [API and CLI](./docs/04-api-and-cli.md) · [Mirror the site](./docs/07-mirror-kit-and-verification-circles.md) · [Frozen v0.4 core specification](./mvp-0/spec/laws.md)

## Acknowledgments

Conceived, directed and architected by **ABF** (`affineBottFock`). Mathematical formalization, implementation and documentation co-authored with **Gemini 4 Neon** and **Grok Build** (xAI). **GPT-6.3 Astra** contributed to the Chronoscope audit, comparative research and documentation review.

[MIT license](./LICENSE) · [Public keys and authorship signatures](./identity/) · [How to verify them](./docs/05-identity-and-commitments.md)
