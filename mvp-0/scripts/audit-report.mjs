// This interpretation belongs to one pinned run, not arbitrary input data.
export function render({ inventory:i, kinds, totals:t, corpora, witnesses:w, examples, policy, seed, sampleSize, limits }, exceptions) {
  const n = value => value.toLocaleString('en-GB');
  const p = t.probes, o = t.outcomes;
  const paired = examples.discrepancy_found, welsh = examples.abstained_unanswered;
  return `# What can we reconstruct from the UK Law Atlas?

**15 December 2026 atlas · 25 December audit · ${corpora.length} corpora · ${n(i.slices)} slices**

We searched ${n(p.eligibleQueries)} section references for parallel changes **within the same slice**, a partition of the archive. Of ${n(t.replayed)} questions replayed offline, the reader left **${n(o.abstained_unanswered)} unanswered**, found **${n(o.supported_lead)} leads** and reproduced **${n(o.discrepancy_found)} wording discrepancy**. These are results of one search and narrow reading rules, not a count of errors in UK law. No cross-slice pair search, legal opinion or estimate of recall.

The most common warning came from our choice of editions. In ${n(t.welshPathChanges.both)} questions, **both** subjects changed the presence of a \`/welsh/\` marker in the source URL between editions. All ${n(t.flaggedOutcomes.abstained_unanswered)} flagged cases ended unanswered. We checked the paths after the run and kept the results. A URL is not a language test; the other ${n(t.welshPathChanges.neither)} questions are not certified comparable.

## The words missing from the original evidence

**[Case ${paired}](receipts/${paired}/recipe.json)** · Scotland Act 1998 §57(2) and Northern Ireland Act 1998 §24(1)(b).

**Instruction.** Schedule 3 of the European Union (Withdrawal) Act 2018, paragraph 1(a), says to omit “or with EU law” from the Scottish provision. Those words are not in the enacted text. Paragraph 3(a) omits the Northern Irish provision itself. The explanation that the same words were struck from both fails the second instruction.

**Reconstruction.** The [original inquiry](receipts/${paired}/inquiry.json) and its receipt suggest an intervening change in terminology. A plausible substitution is not a dated copy. The original receipt remains incomplete.

**Publisher text, read separately.** The [eight additional readings](receipts/readings.json) include source URLs, acquisition times, XML digests and derived running text. Both provisions say “Community law” on 21 April 2011, “EU law” on 22 April and still “EU law” on 30 December 2020. On 31 December the Scottish sentence remains without that phrase; the Northern Irish paragraph is represented by dots. The dots are an editorial omission marker, not words enacted by Parliament.

**Revised interpretation.** The intermediate wording is now witnessed on those dates. Four snapshots per provision cannot establish every step, sole cause or hour of legal effect. The supplement does not overwrite the original finding or count as another inquiry.

## A false lead and a correction to our reader

**[Case ${welsh}](receipts/${welsh}/recipe.json)** · Welsh instruments 2022/1259 regulation 13 and 2022/639 regulation 7. The [question](receipts/${welsh}/inquiry.json) includes a shared loss of “the repayment”. But one heading changes from “Notice of recovery of payment” to “Hysbysiad am adennill taliad”. A lost English phrase across languages does not establish a common repeal. Whether there was also an amendment remains open.

**Our correction.** The inventory found ${n(exceptions.repeated.length)} repeated address groups within slices. For example, \`ukpga/1978/5#section-28\` in \`ukpga-1970s-p03\` refers to two different blocks. A map keyed only by address could keep whichever arrived last. We now preserve competing identifiers in the [exceptions register](exceptions.json) and exclude ambiguous references. This is a correction to selection, not a claim about why those variants exist.

## What entered the search

1. **Inventory.** ${n(i.acts)} instrument entries: ${n(i.pdfOnlyActs)} PDF-only (not read) and ${n(i.xmlActs)} indexed XML bundles, of which ${n(p.actsWithoutEnacted)} lack an enacted link. We reconciled ${n(i.citationEdges)} indexed graph edges, not an independent extraction of citations.
2. **Eligibility.** ${n(i.sections)} indexed references include ${n(kinds.schedule)} schedules and ${n(kinds.prelims)} prelims. Of ${n(kinds.section)} section references, ${n(p.ambiguousSections)} were ambiguous, ${n(p.tooShort)} shorter than ${limits.minMarkdownLen} and ${n(p.tooLong)} longer than ${n(limits.maxMarkdownLen)} UTF-16 units of Markdown, in that order. ${n(exceptions.noEligibleQuery.length)} slices had no eligible query. ${n(p.eligibleWithoutEnacted)} eligible queries lacked a usable enacted counterpart but still searched.
3. **Search.** Under \`${policy}\`, take the first other instrument in the top ${limits.topK} BM25 hits and require it to pick the original section back. ${n(p.noExternalHit)} searches found no other instrument; ${n(p.externalNotMutual)} were not reciprocal. The remaining searches formed ${n(p.mutualPairs)} pairs. Exclude ${n(p.excludedByDirectCitation)} with direct citations, leaving ${n(p.uncitedMutualPairs)}. Of these ${n(p.pairsWithoutBothEnacted)} lacked a counterpart on at least one side.
4. **Change.** Of ${n(p.withBothEnacted)} pairs with both counterparts, ${n(p.withSharedDelta)} shared a gain or loss of adjacent lowercase ASCII words after removing the first heading. Only then did we inspect editorial amendment annotations (F-notes): ${n(p.withSharedFNoteTarget)} shared a target, ${n(p.sharedDeltaLocalOnly)} only local targets. This left ${n(p.withSharedFNoteTarget-p.sharedDeltaLocalOnly)} external-target questions and ${n(p.withSharedDelta-p.withSharedFNoteTarget)} without a common target. Resolution could consult other slices.
5. **Replay.** ${n(t.scheduled)} scheduled; ${n(t.resolveFailed)} resolution failures, ${n(t.replayFailed)} replay failures. ${n(t.missingIndexes)} missing indexes and ${n(p.droppedPairsByBudget + p.droppedInquiriesByBudget)} budget drops. ${n(t.overInquiryBytes)} evidence archives exceeded the 4 MiB inquiry allowance: local replay only, no dispatch.
6. **Outstanding evidence.** ${n(t.withRule)} cases generated ${n(t.subscriptions)} subscriptions to ${n(exceptions.needs.length)} distinct needs. ${n(w.observed)} dated readings held, ${n(w.pending)} fixed requests pending, ${n(w.compare)} conflicts. We still need to identify ${n(w.discover_instrument)} instruments and ${n(w.discover_edition)} editions. No planning rule applied to ${n(t.withoutRule)} cases; silence is not closure.

## Check the record

- [Counts and frozen SHA-256 pins](counts.json) by corpus. Sum [slice rows](slices.jsonl) for probe counts; join [case rows](cases.jsonl) by slice and count outcomes by inquiry CID. Each JSONL line is one record. Flags, oversized cases and open needs can overlap.
- [Review sample](sample.jsonl): ${n(sampleSize)} minimum-hash selections across populated corpus, decade and disposition groups, seed \`${seed}\`. Not an error-rate estimate.
- [Offline replay and full rerun](../../CHRONOSCOPE.md#uk-audit-replay). The [checksums](SHA256SUMS) cover the report, ledgers and two selected receipts, not the full archive. Roots come from the pinned inventory, not the resolver. Replaying these examples is not rerunning all ${n(t.replayed)} cases. Content integrity does not authenticate a publisher.

**Reuse and review.** Contains public sector information from legislation.gov.uk, © Crown copyright and database right, licensed under the [Open Government Licence v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/) except where otherwise stated. See [source terms](https://www.legislation.gov.uk/contributors). No official endorsement. Public legislation, derived records and source metadata only; no acquisition headers, operator logs or investigator notes. Machine checks do not grant publication approval. Record human sign-off separately in the release commit.
`;
}
