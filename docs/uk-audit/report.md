# What can we reconstruct from the UK Law Atlas?

**15 December 2026 atlas · 25 December audit · 18 corpora · 746 slices**

We searched 533,518 section references for parallel changes **within the same slice**, a partition of the archive. Of 3,888 questions replayed offline, the reader left **3,796 unanswered**, found **91 leads** and reproduced **1 wording discrepancy**. These are results of one search and narrow reading rules, not a count of errors in UK law. No cross-slice pair search, legal opinion or estimate of recall.

The most common warning came from our choice of editions. In 2,111 questions, **both** subjects changed the presence of a `/welsh/` marker in the source URL between editions. All 2,111 flagged cases ended unanswered. We checked the paths after the run and kept the results. A URL is not a language test; the other 1,777 questions are not certified comparable.

## The words missing from the original evidence

**[Case baguqeerabbbpn4gncgv2rti343mj4w7wf4cb56ybaljqggukqx53owgczfvq](receipts/baguqeerabbbpn4gncgv2rti343mj4w7wf4cb56ybaljqggukqx53owgczfvq/recipe.json)** · Scotland Act 1998 §57(2) and Northern Ireland Act 1998 §24(1)(b).

**Instruction.** Schedule 3 of the European Union (Withdrawal) Act 2018, paragraph 1(a), says to omit “or with EU law” from the Scottish provision. Those words are not in the enacted text. Paragraph 3(a) omits the Northern Irish provision itself. The explanation that the same words were struck from both fails the second instruction.

**Reconstruction.** The [original inquiry](receipts/baguqeerabbbpn4gncgv2rti343mj4w7wf4cb56ybaljqggukqx53owgczfvq/inquiry.json) and its receipt suggest an intervening change in terminology. A plausible substitution is not a dated copy. The original receipt remains incomplete.

**Publisher text, read separately.** The [eight additional readings](receipts/readings.json) include source URLs, acquisition times, XML digests and derived running text. Both provisions say “Community law” on 21 April 2011, “EU law” on 22 April and still “EU law” on 30 December 2020. On 31 December the Scottish sentence remains without that phrase; the Northern Irish paragraph is represented by dots. The dots are an editorial omission marker, not words enacted by Parliament.

**Revised interpretation.** The intermediate wording is now witnessed on those dates. Four snapshots per provision cannot establish every step, sole cause or hour of legal effect. The supplement does not overwrite the original finding or count as another inquiry.

## A false lead and a correction to our reader

**[Case baguqeera22nluca6zm7zwbiywqo46c3q6iobbcspbkyfjlabx3unf4l45xza](receipts/baguqeera22nluca6zm7zwbiywqo46c3q6iobbcspbkyfjlabx3unf4l45xza/recipe.json)** · Welsh instruments 2022/1259 regulation 13 and 2022/639 regulation 7. The [question](receipts/baguqeera22nluca6zm7zwbiywqo46c3q6iobbcspbkyfjlabx3unf4l45xza/inquiry.json) includes a shared loss of “the repayment”. But one heading changes from “Notice of recovery of payment” to “Hysbysiad am adennill taliad”. A lost English phrase across languages does not establish a common repeal. Whether there was also an amendment remains open.

**Our correction.** The inventory found 76 repeated address groups within slices. For example, `ukpga/1978/5#section-28` in `ukpga-1970s-p03` refers to two different blocks. A map keyed only by address could keep whichever arrived last. We now preserve competing identifiers in the [exceptions register](exceptions.json) and exclude ambiguous references. This is a correction to selection, not a claim about why those variants exist.

## What entered the search

1. **Inventory.** 116,318 instrument entries: 35,323 PDF-only (not read) and 80,995 indexed XML bundles, of which 550 lack an enacted link. We reconciled 2,781,305 indexed graph edges, not an independent extraction of citations.
2. **Eligibility.** 840,311 indexed references include 70,395 schedules and 0 prelims. Of 769,916 section references, 251 were ambiguous, 210,703 shorter than 200 and 25,444 longer than 4,096 UTF-16 units of Markdown, in that order. 25 slices had no eligible query. 43,089 eligible queries lacked a usable enacted counterpart but still searched.
3. **Search.** Under `reciprocal-delta-v1`, take the first other instrument in the top 10 BM25 hits and require it to pick the original section back. 150,950 searches found no other instrument; 280,388 were not reciprocal. The remaining searches formed 51,090 pairs. Exclude 377 with direct citations, leaving 50,713. Of these 3,579 lacked a counterpart on at least one side.
4. **Change.** Of 47,134 pairs with both counterparts, 3,894 shared a gain or loss of adjacent lowercase ASCII words after removing the first heading. Only then did we inspect editorial amendment annotations (F-notes): 434 shared a target, 6 only local targets. This left 428 external-target questions and 3,460 without a common target. Resolution could consult other slices.
5. **Replay.** 3,888 scheduled; 0 resolution failures, 0 replay failures. 0 missing indexes and 0 budget drops. 175 evidence archives exceeded the 4 MiB inquiry allowance: local replay only, no dispatch.
6. **Outstanding evidence.** 161 cases generated 230 subscriptions to 150 distinct needs. 8 dated readings held, 0 fixed requests pending, 0 conflicts. We still need to identify 137 instruments and 5 editions. No planning rule applied to 3,727 cases; silence is not closure.

## Check the record

- [Counts and frozen SHA-256 pins](counts.json) by corpus. Sum [slice rows](slices.jsonl) for probe counts; join [case rows](cases.jsonl) by slice and count outcomes by inquiry CID. Each JSONL line is one record. Flags, oversized cases and open needs can overlap.
- [Review sample](sample.jsonl): 674 minimum-hash selections across populated corpus, decade and disposition groups, seed `12F.4-within-v1`. Not an error-rate estimate.
- [Offline replay and full rerun](../../CHRONOSCOPE.md#uk-audit-replay). The [checksums](SHA256SUMS) cover the report, ledgers and two selected receipts, not the full archive. Roots come from the pinned inventory, not the resolver. Replaying these examples is not rerunning all 3,888 cases. Content integrity does not authenticate a publisher.

**Reuse and review.** Contains public sector information from legislation.gov.uk, © Crown copyright and database right, licensed under the [Open Government Licence v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/) except where otherwise stated. See [source terms](https://www.legislation.gov.uk/contributors). No official endorsement. Public legislation, derived records and source metadata only; no acquisition headers, operator logs or investigator notes. Machine checks do not grant publication approval. Record human sign-off separately in the release commit.
