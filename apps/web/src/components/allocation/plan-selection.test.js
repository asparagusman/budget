import { describe, expect, it } from "vitest";
import { chooseSelectedPlan, defaultOn, scheduledVariantOn } from "./plan-selection.js";

/** @param {Record<string, unknown>} over */
const plan = (over) => /** @type {any} */ ({ id: "p", name: "P", incomeVariantId: "v", isInUse: false, variantRunning: false, variantStartsOn: null, ...over });

describe("chooseSelectedPlan", () => {
  it("opens on the plan in use for the running variant, not a newer empty one", () => {
    const payload = /** @type {any} */ ({
      plans: [plan({ id: "new" }), plan({ id: "used", isInUse: true, variantRunning: true })],
      running: { variantId: "v", variantName: "V", planId: "used" },
    });
    expect(chooseSelectedPlan(payload, undefined).plan?.id).toBe("used");
  });

  it("honours ?plan=, and reports one that is not in the list", () => {
    const payload = /** @type {any} */ ({ plans: [plan({ id: "a" }), plan({ id: "b" })], running: null });
    expect(chooseSelectedPlan(payload, "b")).toMatchObject({ plan: { id: "b" }, missing: false });
    expect(chooseSelectedPlan(payload, "zzz").missing).toBe(true);
  });
});

describe("defaultOn", () => {
  it("is today when the variant runs, else the day it starts, else today", () => {
    expect(defaultOn(plan({ variantRunning: true }), "2026-12-16")).toBe("2026-12-16");
    expect(defaultOn(plan({ variantStartsOn: "2026-12-30" }), "2026-12-16")).toBe("2026-12-30");
    expect(defaultOn(plan({}), "2026-12-16")).toBe("2026-12-16");
  });
});

describe("scheduledVariantOn", () => {
  it("names the variant scheduled that day, and nothing for a gap", () => {
    const entries = [{ variantId: "a", startsOn: "2026-12-01", endsOn: "2026-12-20" }];
    expect(scheduledVariantOn(/** @type {any} */ (entries), "2026-12-10")).toBe("a");
    expect(scheduledVariantOn(/** @type {any} */ (entries), "2026-12-25")).toBeNull();
  });
});
