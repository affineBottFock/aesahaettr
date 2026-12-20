import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { CivicAtlasSession } from "../../civic/atlas-reader.ts";
import { buildDeduplicatedEvidenceCar } from "../../civic/evidence-package.ts";
import { verifySectionReceiptCar } from "../../civic/receipt.ts";
import { decodeCarV1, encodeCarV1 } from "../../storage/car.ts";
import { checkMiniLossAnswer, communityLoss } from "../../scripts/community-loss.ts";

const keys = ["S0", "S1", "N0", "N1"] as const;

it("uses only conclusions shared by all completions of the available text", () => {
  // Independent oracle: enumerate all 16 Boolean worlds compatible with each
  // of the 3^4 possible observations, including non-loss and unknown cases.
  for (let state = 0; state < 81; state++) {
    const observations = new Map<string, string>();
    for (const [i, key] of keys.entries()) {
      const digit = Math.floor(state / 3 ** i) % 3;
      if (digit) observations.set(key, digit === 1 ? "other text" : "Community law");
    }
    const outcomes = new Set<boolean>();
    for (let world = 0; world < 16; world++) {
      const present = keys.map((_, i) => Boolean(world & (1 << i)));
      if (keys.some((k, i) => observations.has(k) && present[i] !== (observations.get(k) === "Community law"))) continue;
      outcomes.add((world & 3) === 1 || (world & 12) === 4);
    }
    expect(communityLoss(observations), `state ${state}`).toBe(outcomes.size === 1 ? [...outcomes][0] : null);
  }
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
  expect(archives.reduce((n, car) => n + car.length, 0)).toBe(8765);
  expect(handoff.car.length).toBe(5561); // CAR only; the optional index is separate.
  archives.length = 0;
  blocks.clear();
  texts.clear();

  // D has its own pin, question and literal checks; no atlas, source peers or C's state.
  const local = new Map(decodeCarV1(handoff.car).blocks.map(b => [b.cid, b]));
  const readings = variants.map((variant, i) => {
    const receipt = encodeCarV1([rootSnapshotCid], handoff.index[i]!.map(cid => local.get(cid)!));
    return verifySectionReceiptCar(receipt, expected(variant)).section.markdown;
  });
  expect(readings[0]).toContain("or with Community law");
  expect(readings[1]).not.toContain("Community law");
  expect(readings.every(text => text.includes("Community law"))).toBe(false);
});
