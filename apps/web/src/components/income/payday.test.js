import { describe, expect, it } from "vitest";
import {
  comingPaydays,
  previewSearch,
  scheduleForVariant,
  scheduleLabel,
  sharedPayCadence,
  variantPaydaySentence,
} from "./payday.js";

const today = "2026-12-16";
const options = { locale: "en-AU", today };
const people = [
  { id: "p1", name: "Ruth" },
  { id: "p2", name: "Sam" },
];
const fortnightly = { id: "s1", personId: "p1", anchorDate: "2026-12-02", cadence: /** @type {const} */ ("fortnightly"), isPrimary: true };
const monthly = { id: "s2", personId: "p2", anchorDate: "2026-12-20", cadence: /** @type {const} */ ("monthly"), isPrimary: false };

describe("coming paydays", () => {
  it("lists the next twelve, starting today when today is one", () => {
    const list = comingPaydays(fortnightly, today);
    expect(list).toHaveLength(12);
    expect(list.slice(0, 3)).toEqual(["2026-12-16", "2026-12-30", "2027-01-13"]);
  });

  it("is empty without a schedule", () => {
    expect(comingPaydays(null, today)).toEqual([]);
  });
});

describe("which schedule a variant is paid on", () => {
  it("is its own, else the primary, else none", () => {
    const schedules = [fortnightly, monthly];
    expect(scheduleForVariant({ payScheduleId: "s2" }, schedules)).toBe(monthly);
    expect(scheduleForVariant({ payScheduleId: null }, schedules)).toBe(fortnightly);
    expect(scheduleForVariant({ payScheduleId: "gone" }, schedules)).toBe(fortnightly);
    expect(scheduleForVariant({ payScheduleId: null }, [monthly])).toBeNull();
  });

  it("names a schedule by person and cadence", () => {
    expect(scheduleLabel(monthly, people)).toBe("Sam, Monthly");
  });

  it("says which payday it currently is", () => {
    const schedules = [fortnightly, monthly];
    expect(variantPaydaySentence({ payScheduleId: null }, schedules, people, options)).toBe(
      "The household's payday: Ruth, Fortnightly, next Wed 16 Dec.",
    );
    expect(variantPaydaySentence({ payScheduleId: "s2" }, schedules, people, options)).toBe(
      "Its own payday: Sam, Monthly, next Sun 20 Dec.",
    );
    expect(variantPaydaySentence({ payScheduleId: null }, [], people, options)).toBe(
      "No pay schedule is set up yet, so there is no payday.",
    );
  });
});

describe("the Preview a plan link", () => {
  const entries = [
    { variantId: "a", startsOn: "2026-01-01", endsOn: "2026-12-30" },
    { variantId: "b", startsOn: "2026-12-30", endsOn: null },
  ];

  it("carries no date while the variant is running", () => {
    expect(previewSearch({ variantId: "a", entries, today, planId: null })).toEqual({ income: "a" });
  });

  it("carries its next start when it is scheduled later", () => {
    expect(previewSearch({ variantId: "b", entries, today, planId: null })).toEqual({ income: "b", on: "2026-12-30" });
  });

  it("carries no date when it isn't scheduled, and its plan when it has one", () => {
    expect(previewSearch({ variantId: "c", entries, today, planId: "plan-1" })).toEqual({ income: "c", plan: "plan-1" });
  });
});

describe("comparing two variants", () => {
  it("is per pay only when both are paid on the same cycle", () => {
    expect(sharedPayCadence({ payCadence: "fortnightly" }, { payCadence: "fortnightly" })).toBe("fortnightly");
    expect(sharedPayCadence({ payCadence: "fortnightly" }, { payCadence: "monthly" })).toBeNull();
    expect(sharedPayCadence({ payCadence: null }, { payCadence: null })).toBeNull();
  });
});
