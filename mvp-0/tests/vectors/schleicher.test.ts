import { describe, expect, it } from "vitest";
import {
  angledInternalAddress,
  formatAngledAddress,
  kneadingSequence,
} from "../../core/combinatorics/index.ts";

describe("Schleicher internal address", () => {
  it("22/127 → 1_{1/3} → 3_{1/2} → 5_{1/2} → 7", () => {
    const theta = { num: 22n, den: 127n };
    const nu = kneadingSequence(theta, { period: 7 });
    // Paper: 110101*
    expect(nu).toBe("110101*");
    const steps = angledInternalAddress(theta, 7);
    expect(formatAngledAddress(steps)).toBe(
      "1_{1/3} → 3_{1/2} → 5_{1/2} → 7",
    );
  });
});
