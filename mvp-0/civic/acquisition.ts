// A civic subscription is not a Sky question. Derive it from a pinned replay,
// never from a resolver's missing-premise prose or a saved findings summary.
import { computeDagJsonCid as cid } from '../chronoscope/observer.ts';
import { recipeFor, type Address, type Match } from '../chronoscope/witness.ts';
import { CIVIC_INQUIRY_TYPE, RECIPROCAL_DELTA_POLICY_V1, type CivicInquiryV1 } from './reciprocal-delta.ts';
import { candidateAddresses, RESOLVER_RECIPE_V2, SCOPED_LEAD_RECIPE, verifyAndReplayEvidencePackageOffline } from './evidence-package.ts';
import type { AdjacentSubstitution } from './targeted-omissions.ts';

// Explicit sampling policy for the original pair only, not inferred dates of effect.
export const pairedDates = ['2011-04-21', '2011-04-22', '2020-12-30', '2020-12-31'] as const;
export function sectionSource(subject: string, version: string) {
  const match = /^(ukpga\/\d{4}\/\d+)#section-(\d+[A-Za-z]*)(?:-[a-zA-Z0-9]+)*$/.exec(subject);
  if (!match) throw Error('Unknown UK provision target');
  return `https://www.legislation.gov.uk/${match[1]}/section/${match[2]}/${version}/data.xml`;
}

type Origin = {
  inquiryCid: string; corpusId: string; sliceId: string; rootSnapshotCid: string;
  policyId: string; recipeId: string; target: string;
} & ({ scheduleBlockCid: string; scheduleSlice: string; scheduleRoot: string; paragraph: string }
  | { requestedSubRefs: readonly string[] });
export type Need =
  | { kind: 'acquire'; target: Address; recipe: string; source: string }
  | { kind: 'discover_instrument'; subject: string; version: null; evidenceClass: 'operative_instruction';
      recipe: 'uk-instrument-discovery-v1'; source: null }
  | { kind: 'discover_edition'; subject: string; version: null; evidenceClass: 'published_provision_text';
      recipe: 'uk-edition-discovery-v1'; source: null };
export type Subscription = { id: string; origin: Origin; need: Need };
export type CaseNeeds = {
  inquiryCid: string; packageCid: string; outcome: string;
  localSubstitutions: readonly AdjacentSubstitution[]; subscriptions: Subscription[];
};
type Replay = Parameters<typeof verifyAndReplayEvidencePackageOffline>[0];
export async function caseNeeds(input: Replay & { expectedInquiry: CivicInquiryV1 }): Promise<CaseNeeds> {
  const { expectedInquiry: inquiry, recipe } = input;
  const report = await verifyAndReplayEvidencePackageOffline(input);
  if (!report.inquiryBinding.checked || !report.inquiryBinding.matched || !report.allProvisionsVerified ||
      !report.allExactQuotesVerified || !report.allDiscrepanciesReproduced || report.inquiryOutcome === 'scope_mismatch' ||
      inquiry.type !== CIVIC_INQUIRY_TYPE || inquiry.version !== 1 || inquiry.authority !== 'none' ||
      inquiry.policyId !== RECIPROCAL_DELTA_POLICY_V1) throw Error('Need planning requires a matched civic replay');
  const { inquiryCid, policyId, inputs: { corpusId, sliceId, rootSnapshotCid } } = inquiry;
  const { recipeId, packageCid } = recipe;
  const subscriptions: Subscription[] = [];
  const localSubstitutions = report.adjacentSubstitutions ?? [];
  const result = { inquiryCid, packageCid, outcome: report.inquiryOutcome, localSubstitutions, subscriptions };
  // A failed resolver lookup is a hint to investigate, not a verified absence.
  // Constrain even these non-dispatchable hints to the original candidate list.
  const addresses = candidateAddresses(inquiry);
  for (const { lookup } of recipe.missingPremises) {
    if (!lookup) continue;
    if (!addresses.some(a => cid(a) === cid(lookup)) || recipe.provisions.some(p => p.canonicalUri.startsWith(`${lookup.instrument}#`)))
      throw Error('Unbound or already supplied instrument lookup');
    const origin = { inquiryCid, corpusId, sliceId, rootSnapshotCid, policyId, recipeId,
      target:lookup.instrument, requestedSubRefs:lookup.subRefs };
    const need: Need = { kind:'discover_instrument', subject:lookup.instrument, version:null,
      evidenceClass:'operative_instruction', recipe:'uk-instrument-discovery-v1', source:null };
    subscriptions.push({ id:cid({ origin, need }), origin, need });
  }
  const paired = recipeId === RESOLVER_RECIPE_V2 && report.inquiryOutcome === 'discrepancy_found';
  const scoped = recipeId === SCOPED_LEAD_RECIPE && report.verifiedScopedLead;
  if (!paired && !scoped) return result; // No typed rule; never treat silence as a complete case.
  const scheduleBlockCid = scoped ? scoped.amendingSectionBlockCid : recipe.discrepancies[0]!.amendingSectionBlockCid;
  const claims = recipe.provisions.filter(p => p.role === 'amending_instrument' && p.sectionBlockCid === scheduleBlockCid);
  if (claims.length !== 1) throw Error('Ambiguous schedule origin');
  const { sliceId: scheduleSlice, rootSnapshotCid: scheduleRoot } = claims[0]!;
  function subscribe(op: { target: string; paragraph: string }, need: Need) {
    const origin = { inquiryCid, corpusId, sliceId, rootSnapshotCid, policyId, recipeId, scheduleBlockCid,
      scheduleSlice, scheduleRoot, paragraph: op.paragraph, target: op.target };
    subscriptions.push({ id: cid({ origin, need }), origin, need });
  }
  if (paired) {
    for (const op of report.discrepancyChecks[0]!.operations) for (const version of pairedDates) {
      const target: Address = { subject: op.target, version, evidenceClass: 'published_provision_text' };
      subscribe(op, { kind: 'acquire', target, recipe: recipeFor(target), source: sectionSource(op.target, version) });
    }
  } else {
    // The omissions and substitutions address different subsections. Their
    // instructions are held; the versions to compare at each anchor are not.
    for (const op of [...report.verifiedScopedLead!.operations, ...localSubstitutions]) {
      subscribe(op, { kind: 'discover_edition', subject: op.target, version: null,
        evidenceClass: 'published_provision_text', recipe: 'uk-edition-discovery-v1', source: null });
    }
  }
  return result;
}

export type NeedGroup = {
  id: string; need: Need; subscribers: Subscription[];
  status: 'pending' | 'observed' | 'compare' | 'discovery';
  blockCids: string[]; returnCids: string[];
};
const byId = (a: { id: string }, b: { id: string }) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

/** Rebuild from the same subscriptions on every arrival. Only pass returns
 * from replayBook (hash, address and CLML checked), never imported verdicts.
 * Retirement is keyed to a subscription, not to the shared acquisition. */
export function reconcileNeeds(cases: readonly CaseNeeds[], returns: Iterable<Match>, retired: ReadonlySet<string> = new Set()) {
  const groups = new Map<string, NeedGroup>();
  const known = new Set<string>();
  for (const c of cases) for (const sub of c.subscriptions) {
    const { origin, need } = sub;
    if (origin.inquiryCid !== c.inquiryCid || cid({ origin, need }) !== sub.id) throw Error('Changed civic subscription');
    if (known.has(sub.id)) continue;
    known.add(sub.id);
    if (retired.has(sub.id)) continue;
    const id = cid(need);
    let group = groups.get(id);
    if (!group) {
      group = { id, need, subscribers: [], status: need.kind === 'acquire' ? 'pending' : 'discovery', blockCids: [], returnCids: [] };
      groups.set(id, group);
    }
    group.subscribers.push(sub);
  }
  for (const id of retired) if (!known.has(id)) throw Error('Unknown retired subscription');
  for (const { id, record } of returns) {
    if (record.contribution !== 'observation') continue;
    const group = groups.get(cid({ kind: 'acquire', target: record.target, recipe: recipeFor(record.target), source: record.source }));
    if (!group || group.returnCids.includes(id)) continue;
    group.returnCids.push(id);
    if (!group.blockCids.includes(record.blockCid)) group.blockCids.push(record.blockCid);
    group.status = group.blockCids.length > 1 ? 'compare' : 'observed';
  }
  const rows = [...groups.values()].sort(byId);
  for (const row of rows) {
    row.subscribers.sort(byId);
    row.blockCids.sort();
    row.returnCids.sort();
  }
  return { rows, retired: [...retired].sort(), queue: rows.filter(r => r.status === 'pending').map(r => r.id),
    discovery: rows.filter(r => r.status === 'discovery').map(r => r.id) };
}
