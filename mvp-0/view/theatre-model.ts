import { createGoalProfile, DEFAULT_TOOTHPICK_WORLD } from '../chronoscope/deliberation.ts';
import { compareInspectionHistories, deliberateInspection, inspectLocally, sealLocalArchive } from '../chronoscope/inspection.ts';

const world = { ...DEFAULT_TOOTHPICK_WORLD, worldId: 'world:bywater-v1', settlement: 'settlement:bywater' };

// The five beats include a reveal within Act I. Never encode a decision in a cue.
export const cues = ['curtain', 'reveal', 'knowledge', 'care', 'reconcile'] as const;
export type Cue = typeof cues[number];
export interface Choices {
  shared: boolean;
  read: boolean;
  protect: boolean;
  reduced: boolean;
}
export function preset(cue: Cue): Choices {
  return {
    shared: true, read: cue !== 'curtain' && cue !== 'reveal',
    protect: cue !== 'care' && cue !== 'reconcile', reduced: true,
  };
}

// Only Act IV is editable. An invalid bookmark can't alter a scripted scene.
export function fromHash(hash: string): { cue: Cue; choices: Choices } {
  if (/^#reconcile-[01]{4}$/.test(hash)) {
    const bits = hash.slice(-4);
    return { cue: 'reconcile', choices: {
      shared: bits[0] === '1', read: bits[1] === '1', protect: bits[2] === '1', reduced: bits[3] === '1',
    } };
  }
  const cue = cues.find(name => `#${name}` === hash) ?? 'curtain';
  return { cue, choices: preset(cue) };
}
export function bookmark(choices: Choices): string {
  return '#reconcile-' + [choices.shared, choices.read, choices.protect, choices.reduced].map(Number).join('');
}

export function perform(choices: Choices) {
  // No replenishment during this shift. The local reports are conditional on
  // drawing from the same aquifer; only the survey settles that connection.
  const safety = (draw: number) => world.initialSupply - draw >= world.minReserve ? 'established' : 'refuted';
  const archive = sealLocalArchive({
    feasible: 'established', reserveSafeFull: safety(world.fullRunDraw),
    reserveSafeReduced: safety(world.reducedRunDraw), coupled: choices.shared ? 'established' : 'refuted',
  }, {
    feasible: 'mill:maintenance-log', reserveSafeFull: 'mill:full-draw',
    reserveSafeReduced: 'mill:reduced-draw', coupled: 'valley:water-survey',
  }, world);
  function observe(observerId: string, read: boolean, protectReserve: boolean) {
    const trace = inspectLocally(archive, {
      question: 'fullHarmsReserve', initial: ['feasible', 'reserveSafeFull', 'reserveSafeReduced'],
      budget: Number(read), radius: 1,
    });
    const profile = createGoalProfile({
      observerId, protectReserve, preferProduction: true, allowReduced: choices.reduced, explorationRadius: 1,
    });
    // Scenario time, not visitor time: rewinding must reproduce the same CIDs.
    const history = deliberateInspection(trace, profile, '2026-12-23T00:00:00Z');
    return { trace, profile, history };
  }
  const a = observe('Bree', true, true);
  const b = observe('Dale', choices.read, choices.protect);
  const comparison = compareInspectionHistories({ archive, ...a }, { archive, ...b });
  return { a, b, comparison };
}
