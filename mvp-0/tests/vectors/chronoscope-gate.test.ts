import { expect, it } from 'vitest';
import { startCase, updateCase, caseArchive, papers, type Action } from '../../chronoscope/gate-story.ts';
import { getConclusionHistory, computeDagJsonCid } from '../../chronoscope/observer.ts';
import { decodeCarV1 } from '../../storage/car.ts';
import { decodeCarV1BrowserSafe } from '../../civic/atlas-reader.ts';

it('selectively revises the charge and retains the original after withholding, restoration and conflicting copies', () => {
  let state = startCase();
  const original = state.ledger.headByConclusionId.charge;
  const arrival = state.ledger.headByConclusionId.arrival;
  const act = (action: Action) => {
    state = updateCase(state, action);
    return state.ledger.events.at(-1)!;
  };
  expect(act('quote').promptedConclusionIds).toEqual(['charge']);
  expect(act('quote').classification).toBe('relevant');
  expect(act('repeat').classification).toBe('duplicate');
  expect(act('weather').classification).toBe('unrelated');
  expect(act('conflict').classification).toBe('contradictory');
  const history = getConclusionHistory(state.ledger, 'charge');
  expect(history[0]!.conclusionCid).toBe(original);
  expect(history.map(h => h.status)).toEqual(['verified', 'incomplete', 'verified', 'contradicted']);
  expect(history.slice(1).map(h => h.supersedesConclusionCid)).toEqual(history.slice(0, -1).map(h => h.conclusionCid));
  expect(state.ledger.headByConclusionId.arrival).toBe(arrival);
  expect(decodeCarV1(caseArchive(state)).blocks).toHaveLength(5);
  expect(act('ticket').promptedConclusionIds).toEqual(['arrival']);
  act('conflict');
  expect(getConclusionHistory(state.ledger, 'charge').at(-1)!.status).toBe('verified');
});

it('exports exactly the selected documents in a hash-checked CAR for all eight subsets', async () => {
  const keys = ['quote', 'invoice', 'ticket'] as const;
  for (let mask = 0; mask < 8; mask++) {
    let state = startCase();
    const selected = [];
    for (const [i, key] of keys.entries()) {
      if (mask & (1 << i)) selected.push(computeDagJsonCid(papers[key]));
      else state = updateCase(state, key);
    }
    const bytes = caseArchive(state);
    const car = await decodeCarV1BrowserSafe(bytes, { verifyHashes: true });
    const [index, ...docs] = car.blocks;
    expect(car.roots).toEqual([index!.cid]);
    expect(JSON.parse(new TextDecoder().decode(index!.bytes)).documents).toEqual(selected);
    expect(docs.map(b => b.cid)).toEqual(selected);
    expect(decodeCarV1(bytes).blocks.map(b => b.cid)).toEqual([index!.cid, ...selected]);
  }
});
