import { describe, expect, it } from "vitest";
import { lineShortfall, sectionGoal } from "./section-words.js";

/** @param {Partial<Parameters<typeof sectionGoal>[0]>} over */
function group(over) {
  return {
    key: "saving",
    perPayCents: 100_000,
    goalPerMonthCents: 260_000,
    goalPerPayCents: 120_000,
    goalGapPerMonthCents: 26_000,
    goalGapPerPayCents: 12_000,
    lineShortfallPerMonthCents: 0,
    lineShortfallPerPayCents: 0,
    ...over,
  };
}

describe("sectionGoal", () => {
  it("reads per pay when there is a pay schedule", () => {
    expect(sectionGoal(group({}))).toEqual({
      goalCents: 120_000,
      distanceCents: 12_000,
      direction: "under",
      good: false,
      perPay: true,
    });
  });

  it("reads per month without one", () => {
    expect(sectionGoal(group({ perPayCents: null, goalPerPayCents: null, goalGapPerPayCents: null }))).toMatchObject({
      goalCents: 260_000,
      distanceCents: 26_000,
      perPay: false,
    });
  });

  it("is good to be under the cost goal and not under the saving goal", () => {
    const under = { goalGapPerPayCents: 12_000 };
    expect(sectionGoal(group({ key: "needs", ...under }))?.good).toBe(true);
    expect(sectionGoal(group({ key: "saving", ...under }))?.good).toBe(false);
    expect(sectionGoal(group({ key: "leftover", ...under }))?.good).toBe(false);
  });

  it("is bad to be over the cost goal and fine to be over the saving goal", () => {
    const over = { goalGapPerPayCents: -12_000 };
    expect(sectionGoal(group({ key: "needs", ...over }))).toMatchObject({ direction: "over", distanceCents: 12_000, good: false });
    expect(sectionGoal(group({ key: "saving", ...over }))?.good).toBe(true);
    expect(sectionGoal(group({ key: "leftover", ...over }))?.good).toBe(true);
  });

  it("is on the goal at zero, whichever section", () => {
    for (const key of ["needs", "saving", "leftover"]) {
      expect(sectionGoal(group({ key, goalGapPerPayCents: 0 }))).toMatchObject({ direction: "on", good: true });
    }
  });

  it("is null without a goal", () => {
    expect(sectionGoal(group({ goalPerPayCents: null, goalGapPerPayCents: null }))).toBeNull();
  });
});

describe("lineShortfall", () => {
  it("is the figure in the pay's own period, only when it is above zero", () => {
    expect(lineShortfall(group({ lineShortfallPerPayCents: 4_000, lineShortfallPerMonthCents: 8_000 }))).toBe(4_000);
    expect(lineShortfall(group({ perPayCents: null, lineShortfallPerMonthCents: 8_000 }))).toBe(8_000);
    expect(lineShortfall(group({}))).toBeNull();
  });
});
