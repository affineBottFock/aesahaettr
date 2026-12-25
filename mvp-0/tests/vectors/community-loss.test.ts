import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { isBendInstalled, loadBendModule } from "../../bend/bridge.ts";
import { CivicAtlasSession } from "../../civic/atlas-reader.ts";
import { buildDeduplicatedEvidenceCar } from "../../civic/evidence-package.ts";
import { verifySectionReceiptCar } from "../../civic/receipt.ts";
import { decodeCarV1, encodeCarV1 } from "../../storage/car.ts";
import { checkMiniLossAnswer, communityLoss } from "../../scripts/community-loss.ts";

const keys = ["S0", "S1", "N0", "N1"] as const;

function* completionOracle() {
  // Independent oracle: enumerate all 16 Boolean worlds compatible with each
  // of the 3^4 possible observations, including non-loss and unknown cases.
  for (let state = 0; state < 81; state++) {
    const observations = new Map<string, string>();
    for (const [i, key] of keys.entries()) {
      const digit = Math.floor(state / 3 ** i) % 3;
      if (digit) observations.set(key, digit === 1 ? "other text" : "Community law");
    }
    const outcomes = new Set<boolean>();
    const compatible = new Set<number>();
    for (let world = 0; world < 16; world++) {
      const present = keys.map((_, i) => Boolean(world & (1 << i)));
      if (keys.some((k, i) => observations.has(k) && present[i] !== (observations.get(k) === "Community law"))) continue;
      compatible.add(world);
      outcomes.add((world & 3) === 1 || (world & 12) === 4);
    }
    yield { state, observations, compatible, expected: outcomes.size === 1 ? [...outcomes][0]! : null };
  }
}

it("uses only conclusions shared by all completions of the available text", () => {
  for (const { state, observations, expected } of completionOracle()) {
    expect(communityLoss(observations), `state ${state}`).toBe(expected);
  }
});

it.skipIf(!isBendInstalled())("Bend agrees on all 81 states, their completions and compatible extensions", async () => {
  const B = await loadBendModule("community_loss");
  const cases = Array.from(completionOracle(), entry => {
    const reading = (key: string) => ({ $: !entry.observations.has(key) ? "Unknown"
      : entry.observations.get(key) === "Community law" ? "Established" : "Refuted" });
    const evidence = { $: "Readings", s0: reading("S0"), s1: reading("S1"), n0: reading("N0"), n1: reading("N1") };
    return { ...entry, evidence, decision: B["Loss.decide"]!(evidence) };
  });
  expect(cases).toHaveLength(81);
  let extensions = 0;
  for (const { state, observations, compatible, expected, evidence, decision } of cases) {
    const label = `state ${state}`;
    expect(decision.$, label).toBe(expected === null ? "Unknown" : expected ? "Established" : "Refuted");
    const worlds = new Set<number>();
    for (let bits = 0; bits < 16; bits++) {
      const w = B["Loss.complete"]!(evidence, { $: "Texts", s0: !!(bits & 1), s1: !!(bits & 2), n0: !!(bits & 4), n1: !!(bits & 8) });
      const mask = Number(w.s0) + 2 * Number(w.s1) + 4 * Number(w.n0) + 8 * Number(w.n1);
      worlds.add(mask);
      expect(B["Loss.holds"]!(w), label).toBe((mask & 3) === 1 || (mask & 12) === 4);
    }
    expect(worlds, label).toEqual(compatible);
    for (const target of [false, true]) {
      const witness = B["Loss.complete"]!(evidence, B["Loss.seed"]!(target));
      expect(B["Loss.holds"]!(witness), label).toBe(expected ?? target);
    }
    for (const more of cases) {
      if (keys.some(k => observations.has(k) && observations.get(k) !== more.observations.get(k))) continue;
      extensions++;
      expect(B["Loss.extend"]!(evidence, more.evidence), label).toEqual(more.evidence);
      if (expected !== null) expect(more.decision, label).toEqual(decision);
    }
  }
  expect(extensions).toBe(5 ** 4); // per reading: missing → any, absent/present → itself
});

it("flags lucky guesses, wrong answers and missed proofs separately", () => {
  expect(checkMiniLossAnswer(["S0", "N1"], true).falseReassurance).toBe(true);
  expect(checkMiniLossAnswer(["S0", "S1"], false).falseReassurance).toBe(true);
  expect(checkMiniLossAnswer(["N0", "N1"], null).missedProof).toBe(true);
  expect(checkMiniLossAnswer([], null)).toEqual({ falseReassurance: false, missedProof: false });
});

const read = (name: string) => readFileSync(new URL(`../../fixtures/chronoscope-uk-mini/${name}`, import.meta.url));
const rootSnapshotCid: string = JSON.parse(read("pinned-roots.json").toString())["ukpga-1998"];
const canonicalUri = "ukpga/1998/47#section-24";
const variants = ["enacted", "revised"] as const;
const expected = (variant: typeof variants[number]) => ({ canonicalUri, variant, rootSnapshotCid });

async function separateArchives() {
  const session = await CivicAtlasSession.fromIndexCarBytes(read("ukpga/uk-ukpga-index.car"));
  await session.loadSliceCarBytes("ukpga-1998", read("ukpga/slices/ukpga-1998.car"));
  return variants.map(variant => buildDeduplicatedEvidenceCar([{
    session, canonicalUri, variant, role: variant === "enacted" ? "subject_b_enacted" : "subject_b_revised",
  }]).carBytes);
}

it("C needs both archives; D can use C's index without accepting C's interpretation", async () => {
  const archives = await separateArchives();
  const texts = new Map<string, string>();
  const blocks = new Map<string, Uint8Array>();
  const index = variants.map((variant, i) => {
    const car = archives[i]!;
    const result = verifySectionReceiptCar(car, expected(variant));
    const key = `N${i}`;
    const text = result.section.markdown;
    expect(communityLoss(new Map([[key, text]]))).toBeNull();
    texts.set(key, text);
    return decodeCarV1(car).blocks.map(block => {
      blocks.set(block.cid, block.bytes);
      return block.cid;
    });
  });
  expect(communityLoss(texts)).toBe(true);
  expect(checkMiniLossAnswer([...texts.keys()], true).falseReassurance).toBe(false);
  // Each source lacks the other variant's section block, not just its label.
  expect(index[0]).not.toContain(verifySectionReceiptCar(archives[1]!, expected("revised")).sectionBlockCid);
  expect(index[1]).not.toContain(verifySectionReceiptCar(archives[0]!, expected("enacted")).sectionBlockCid);
  const handoff = {
    car: encodeCarV1([rootSnapshotCid], [...blocks].map(([cid, bytes]) => ({ cid, bytes }))),
    index: structuredClone(index), opinion: "Both versions contain Community law",
  };
  expect(archives.reduce((n, car) => n + car.length, 0)).toBe(8802);
  expect(handoff.car.length).toBe(5598); // CAR only; the optional index is separate.
  archives.length = 0;
  blocks.clear();
  texts.clear();

  // D has its own pin, question and literal checks; no atlas, source peers or C's state.
  const local = new Map(decodeCarV1(handoff.car).blocks.map(b => [b.cid, b]));
  const readings = variants.map((variant, i) => {
    const receipt = encodeCarV1([rootSnapshotCid], handoff.index[i]!.map(cid => local.get(cid)!));
    return verifySectionReceiptCar(receipt, expected(variant)).section.markdown;
  });
  expect(readings[0]).toContain("(b) is incompatible with Community law;");
  expect(readings[1]).toContain("(b) . . . .");
  expect(readings[1]).not.toContain("Community law");
  expect(readings.every(text => text.includes("Community law"))).toBe(false);
});
