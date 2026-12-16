import { describe, expect, it } from "vitest";
import {
  describeScheduleChange,
  describeScheduleRemoval,
  planInUseFor,
  planSentence,
} from "./schedule-effect.js";

const NAMES = /** @type {Record<string, string>} */ ({ bal: "PL Balanced", gov: "PL Gov", hol: "Holiday" });
const nameOf = (/** @type {string} */ id) => NAMES[id] ?? "Another income";
// Dates read as they are, so a sentence's date is easy to check.
const format = (/** @type {string} */ iso) => iso;
const words = { nameOf, format };

/** @param {string} id @param {string} variantId @param {string} startsOn @param {string | null} endsOn */
const entry = (id, variantId, startsOn, endsOn) => ({ id, variantId, startsOn, endsOn });

describe("adding an entry", () => {
  it("says which entry ends, and when", () => {
    const entries = [entry("e1", "bal", "2026-01-01", null)];
    const out = describeScheduleChange({ ...words, entries, variantId: "gov", startsOn: "2026-12-30", endsOn: null });
    expect(out.status).toBe("ok");
    expect(out.sentences).toEqual(["PL Balanced ends 2026-12-30."]);
  });

  it("says which one picks up again after a fixed stretch", () => {
    const entries = [entry("e1", "bal", "2026-01-01", null)];
    const out = describeScheduleChange({
      ...words,
      entries,
      variantId: "gov",
      startsOn: "2026-12-30",
      endsOn: "2027-01-13",
    });
    expect(out.sentences).toEqual(["PL Balanced ends 2026-12-30.", "PL Balanced picks up again 2027-01-13."]);
  });

  it("says when the one that carries on afterwards stops, if it does", () => {
    const entries = [entry("e1", "bal", "2026-01-01", "2027-06-01")];
    const out = describeScheduleChange({
      ...words,
      entries,
      variantId: "gov",
      startsOn: "2026-12-30",
      endsOn: "2027-01-13",
    });
    expect(out.sentences).toContain("PL Balanced picks up again 2027-01-13 and stops 2027-06-01.");
  });

  it("says where an open-ended entry stops because another starts", () => {
    const entries = [entry("e1", "bal", "2026-01-01", "2026-12-30"), entry("e2", "gov", "2026-12-30", null)];
    const out = describeScheduleChange({ ...words, entries, variantId: "hol", startsOn: "2026-06-01", endsOn: null });
    expect(out.status).toBe("ok");
    expect(out.sentences).toEqual(["PL Balanced ends 2026-06-01.", "Holiday stops 2026-12-30, when PL Gov starts."]);
  });

  it("says nothing else changes when the schedule is empty", () => {
    const out = describeScheduleChange({ ...words, entries: [], variantId: "gov", startsOn: "2026-12-30", endsOn: null });
    expect(out).toMatchObject({ status: "ok", sentences: ["Nothing else changes."] });
  });
});

describe("conflicts", () => {
  it("names the entry that starts the same day", () => {
    const entries = [entry("e2", "gov", "2026-12-30", null)];
    const out = describeScheduleChange({ ...words, entries, variantId: "bal", startsOn: "2026-12-30", endsOn: null });
    expect(out.status).toBe("conflict");
    expect(out.sentences).toEqual(["PL Gov already starts on 2026-12-30. Change or remove that entry first."]);
  });

  it("names the entry that starts inside the range", () => {
    const entries = [entry("e2", "gov", "2026-12-30", null)];
    const out = describeScheduleChange({
      ...words,
      entries,
      variantId: "bal",
      startsOn: "2026-12-01",
      endsOn: "2027-01-13",
    });
    expect(out.status).toBe("conflict");
    expect(out.sentences).toEqual([
      "PL Gov already starts on 2026-12-30, inside that range. Change or remove that entry first.",
    ]);
  });

  it("says the same income is already running", () => {
    const entries = [entry("e1", "bal", "2026-01-01", null)];
    const out = describeScheduleChange({ ...words, entries, variantId: "bal", startsOn: "2026-12-30", endsOn: null });
    expect(out.status).toBe("conflict");
    expect(out.sentences).toEqual(["PL Balanced is already running on 2026-12-30."]);
  });

  it("turns an end that isn't after the start into a field message, not a crash", () => {
    const entries = [entry("e1", "bal", "2026-01-01", null)];
    const out = describeScheduleChange({
      ...words,
      entries,
      variantId: "gov",
      startsOn: "2026-12-30",
      endsOn: "2026-12-30",
    });
    expect(out).toEqual({ status: "bad_range", sentences: ["The end date must be after the start date."], plan: null });
  });
});

describe("moving an entry", () => {
  it("says the entry before it follows the new start", () => {
    const entries = [entry("e1", "bal", "2026-01-01", "2026-12-30"), entry("e2", "gov", "2026-12-30", null)];
    const out = describeScheduleChange({
      ...words,
      entries,
      entryId: "e2",
      variantId: "gov",
      startsOn: "2027-01-13",
      endsOn: null,
    });
    expect(out.status).toBe("ok");
    expect(out.sentences).toEqual(["PL Balanced ends 2027-01-13."]);
  });

  it("announces no change, and no conflict, when the dates are as stored", () => {
    // Old data can already overlap; replanning it would blame the operator.
    const entries = [entry("e1", "bal", "2026-01-01", null), entry("e2", "gov", "2026-06-01", null)];
    const out = describeScheduleChange({
      ...words,
      entries,
      entryId: "e2",
      variantId: "gov",
      startsOn: "2026-06-01",
      endsOn: null,
    });
    expect(out).toEqual({ status: "unchanged", sentences: ["The dates stay as they are."], plan: null });
  });
});

describe("deleting an entry", () => {
  it("says what carries on instead", () => {
    const entries = [
      entry("e1", "bal", "2026-01-01", "2026-12-30"),
      entry("e2", "gov", "2026-12-30", "2027-01-13"),
      entry("e3", "hol", "2027-01-13", null),
    ];
    const out = describeScheduleRemoval({ ...words, entries, id: "e2" });
    expect(out).toEqual({ sentences: ["PL Balanced carries on until 2027-01-13."], carriesOn: true, merged: false });
  });

  it("says when the entry after it is merged in", () => {
    const entries = [
      entry("e1", "bal", "2026-01-01", "2026-12-30"),
      entry("e2", "gov", "2026-12-30", "2027-01-13"),
      entry("e3", "bal", "2027-01-13", null),
    ];
    const out = describeScheduleRemoval({ ...words, entries, id: "e2" });
    expect(out.merged).toBe(true);
    expect(out.sentences).toEqual([
      "PL Balanced carries on with no end date, joined with the PL Balanced entry that follows.",
    ]);
  });

  it("says when nothing takes its place", () => {
    const entries = [entry("e2", "gov", "2026-12-30", null)];
    expect(describeScheduleRemoval({ ...words, entries, id: "e2" })).toEqual({
      sentences: ["Nothing carries on in its place, so no income is scheduled from 2026-12-30 on."],
      carriesOn: false,
      merged: false,
    });
    const bounded = [entry("e2", "gov", "2026-12-30", "2027-01-13")];
    expect(describeScheduleRemoval({ ...words, entries: bounded, id: "e2" }).sentences).toEqual([
      "Nothing carries on in its place, so no income is scheduled from 2026-12-30 until 2027-01-13.",
    ]);
  });
});

describe("the plan that comes with a variant", () => {
  const plans = [
    { id: "p1", name: "PL (Gov)", incomeVariantId: "gov", isInUse: true },
    { id: "p2", name: "Old", incomeVariantId: "gov", isInUse: false },
  ];

  it("finds the plan in use, never one that isn't", () => {
    expect(planInUseFor(plans, "gov")?.id).toBe("p1");
    expect(planInUseFor(plans, "bal")).toBeNull();
  });

  it("says which plan, or that there is none", () => {
    expect(planSentence("PL Gov", plans[0] ?? null)).toBe('Uses the plan "PL (Gov)".');
    expect(planSentence("PL Gov", null)).toBe("PL Gov has no plan in use yet.");
  });
});
