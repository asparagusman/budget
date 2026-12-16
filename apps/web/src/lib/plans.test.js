import { describe, expect, it } from "vitest";
import { defaultPlan, formatPayday, planEffectText, planStatusShort, planStatusText } from "./plans.js";

const options = { locale: "en-AU", today: "2026-12-16" };

/** @param {Partial<import("./plans.js").Plan>} over @returns {import("./plans.js").Plan} */
const plan = (over = {}) => ({
  id: "p1",
  name: "PL (Gov)",
  incomeVariantId: "v1",
  incomeVariantName: "PL Gov",
  isInUse: false,
  variantRunning: false,
  variantStartsOn: null,
  inUsePlan: null,
  activeVersion: null,
  draftVersion: null,
  versionCount: 1,
  ...over,
});

describe("what a plan says about itself", () => {
  it("covers every state", () => {
    expect(planStatusText(plan({ isInUse: true, variantRunning: true }), options)).toBe("In use now, for PL Gov");
    expect(planStatusText(plan({ isInUse: true, variantStartsOn: "2026-12-30" }), options)).toBe(
      "Starts Wed 30 Dec, with PL Gov",
    );
    expect(planStatusText(plan({ isInUse: true }), options)).toBe("Set for PL Gov, which isn't scheduled");
    expect(planStatusText(plan({ inUsePlan: { id: "p2", name: "Other" } }), options)).toBe(
      'Not in use. PL Gov uses "Other"',
    );
    expect(planStatusText(plan(), options)).toBe("Not in use. PL Gov has no plan in use");
  });

  it("never says a plan is in use because its variant is running", () => {
    expect(planStatusShort(plan({ variantRunning: true }), options)).toBe("Not in use");
  });

  it("says when pressing the button takes effect", () => {
    expect(planEffectText(plan({ variantRunning: true }), 3, options)).toBe("Changes 3 transfers now");
    expect(planEffectText(plan({ variantRunning: true }), 1, options)).toBe("Changes 1 transfer now");
    expect(planEffectText(plan({ variantRunning: true }), 0, options)).toBe("No transfer amounts change");
    expect(planEffectText(plan({ variantStartsOn: "2026-12-30" }), 3, options)).toBe("Nothing changes until Wed 30 Dec");
    expect(planEffectText(plan(), 3, options)).toBe("Nothing changes until PL Gov is scheduled");
  });

  it("gives the year only when it isn't this one", () => {
    expect(formatPayday("2026-12-30", "en-AU", "2026-12-16")).toBe("Wed 30 Dec");
    expect(formatPayday("2027-01-13", "en-AU", "2026-12-16")).toBe("Wed 13 Jan 2027");
  });
});

describe("defaultPlan", () => {
  it("opens on the plan in use now, not a newer one for the same variant", () => {
    const fresh = plan({ id: "new", variantRunning: true });
    const real = plan({ id: "real", isInUse: true, variantRunning: true });
    const running = { variantId: "v1", variantName: "PL Gov", planId: "real" };
    expect(defaultPlan({ plans: [fresh, real], running })?.id).toBe("real");
  });

  it("opens on a plan in use elsewhere when the running variant has none", () => {
    const fresh = plan({ id: "new", variantRunning: true });
    const real = plan({ id: "real", isInUse: true, incomeVariantId: "v2" });
    const running = { variantId: "v1", variantName: "PL Gov", planId: null };
    expect(defaultPlan({ plans: [fresh, real], running })?.id).toBe("real");
    expect(defaultPlan({ plans: [fresh], running: null })?.id).toBe("new");
    expect(defaultPlan({ plans: [], running: null })).toBeNull();
  });
});
