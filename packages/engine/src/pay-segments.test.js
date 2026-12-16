import { describe, expect, it } from "vitest";
import {
  buildPaySegments,
  payScheduleAt,
  projectPaydays,
  projectPaydaysAcross,
  resolveCycle,
  resolveCycleAcross,
} from "./calendar.js";

/** @import { PaySchedule, PaySegment } from "./calendar.js" */

/** @type {PaySchedule} */
const FORTNIGHTLY_WED = { anchorDate: "2026-01-07", cadence: "fortnightly" }; // a Wednesday
/** @type {PaySchedule} */
const MONTHLY_15 = { anchorDate: "2026-01-15", cadence: "monthly" };

/** @param {PaySchedule} schedule @returns {PaySegment[]} */
const unbounded = (schedule) => [{ from: null, to: null, schedule }];

describe("one unbounded segment matches the single-schedule functions exactly", () => {
  /** @type {PaySchedule[]} */
  const schedules = [
    { anchorDate: "2026-01-01", cadence: "weekly" },
    { anchorDate: "2026-01-01", cadence: "fortnightly" },
    { anchorDate: "2026-01-15", cadence: "monthly" },
    { anchorDate: "2026-01-31", cadence: "monthly" },
    { anchorDate: "2024-02-29", cadence: "monthly" },
    { anchorDate: "2026-03-10", cadence: "yearly" },
    { anchorDate: "2026-01-30", cadence: "every_2_months" },
    { anchorDate: "2026-05-20", cadence: "quarterly" },
    { anchorDate: "2026-05-20", cadence: "fortnightly" }, // dates before the anchor below
  ];
  const probes = [
    "2019-06-30", "2025-12-18", "2026-01-01", "2026-01-14", "2026-01-15", "2026-01-31",
    "2026-02-27", "2026-02-28", "2026-03-10", "2026-03-31", "2026-05-19", "2026-05-20",
    "2026-12-31", "2028-02-29", "2030-07-04",
  ];

  for (const schedule of schedules) {
    it(`resolveCycleAcross == resolveCycle for ${schedule.cadence} anchored ${schedule.anchorDate}`, () => {
      for (const on of probes) {
        expect(resolveCycleAcross(unbounded(schedule), on)).toEqual(resolveCycle(schedule, on));
      }
    });

    it(`projectPaydaysAcross == projectPaydays for ${schedule.cadence} anchored ${schedule.anchorDate}`, () => {
      const windows = [
        { from: "2025-11-01", to: "2026-03-01" },
        { from: "2026-01-31", to: "2026-02-01" },
        { from: "2026-02-01", to: "2026-02-01" },
        { from: "2019-01-01", to: "2020-01-01" },
        { from: "2026-05-20", to: "2027-05-21" },
      ];
      for (const w of windows) {
        expect(projectPaydaysAcross(unbounded(schedule), w)).toEqual(projectPaydays(schedule, w));
      }
    });
  }
});

describe("buildPaySegments", () => {
  it("is one unbounded segment from the fallback alone", () => {
    expect(buildPaySegments({ entries: [], fallback: MONTHLY_15 })).toEqual(unbounded(MONTHLY_15));
  });

  it("is nothing with no entries and no fallback", () => {
    expect(buildPaySegments({ entries: [], fallback: null })).toEqual([]);
  });

  it("changes from fortnightly Wednesdays to monthly on the 15th", () => {
    const segments = buildPaySegments({
      entries: [
        { startsOn: "2026-01-01", endsOn: "2026-06-15", schedule: FORTNIGHTLY_WED },
        { startsOn: "2026-06-15", endsOn: null, schedule: MONTHLY_15 },
      ],
      fallback: null,
    });
    expect(segments).toEqual([
      { from: "2026-01-01", to: "2026-06-15", schedule: FORTNIGHTLY_WED },
      { from: "2026-06-15", to: null, schedule: MONTHLY_15 },
    ]);
    expect(payScheduleAt(segments, "2025-12-31")).toBeNull();
    expect(payScheduleAt(segments, "2026-01-01")).toBe(FORTNIGHTLY_WED);
    expect(payScheduleAt(segments, "2026-06-14")).toBe(FORTNIGHTLY_WED);
    expect(payScheduleAt(segments, "2026-06-15")).toBe(MONTHLY_15);
    expect(payScheduleAt(segments, "2040-01-01")).toBe(MONTHLY_15);
  });

  it("draws paydays across that change, each schedule inside its own days", () => {
    const segments = buildPaySegments({
      entries: [
        { startsOn: "2026-05-01", endsOn: "2026-06-15", schedule: FORTNIGHTLY_WED },
        { startsOn: "2026-06-15", endsOn: null, schedule: MONTHLY_15 },
      ],
      fallback: null,
    });
    expect(projectPaydaysAcross(segments, { from: "2026-05-01", to: "2026-08-01" })).toEqual([
      "2026-05-13", "2026-05-27", "2026-06-10", "2026-06-15", "2026-07-15",
    ]);
  });

  it("changes to a different fortnightly weekday", () => {
    /** @type {PaySchedule} */
    const thursdays = { anchorDate: "2026-06-18", cadence: "fortnightly" };
    const segments = buildPaySegments({
      entries: [
        { startsOn: "2026-01-01", endsOn: "2026-06-18", schedule: FORTNIGHTLY_WED },
        { startsOn: "2026-06-18", endsOn: null, schedule: thursdays },
      ],
      fallback: null,
    });
    expect(segments).toHaveLength(2);
    expect(projectPaydaysAcross(segments, { from: "2026-06-01", to: "2026-07-20" })).toEqual([
      "2026-06-10", "2026-06-18", "2026-07-02", "2026-07-16",
    ]);
  });

  it("merges neighbours that share a schedule", () => {
    const segments = buildPaySegments({
      entries: [
        { startsOn: "2026-01-01", endsOn: "2026-03-01", schedule: { ...MONTHLY_15 } },
        { startsOn: "2026-03-01", endsOn: null, schedule: { ...MONTHLY_15 } },
      ],
      fallback: null,
    });
    expect(segments).toEqual([{ from: "2026-01-01", to: null, schedule: MONTHLY_15 }]);
  });

  it("fills a gap, and the time outside every entry, with the fallback", () => {
    const segments = buildPaySegments({
      entries: [
        { startsOn: "2026-02-01", endsOn: "2026-03-01", schedule: FORTNIGHTLY_WED },
        { startsOn: "2026-05-01", endsOn: "2026-06-01", schedule: FORTNIGHTLY_WED },
      ],
      fallback: MONTHLY_15,
    });
    expect(segments).toEqual([
      { from: null, to: "2026-02-01", schedule: MONTHLY_15 },
      { from: "2026-02-01", to: "2026-03-01", schedule: FORTNIGHTLY_WED },
      { from: "2026-03-01", to: "2026-05-01", schedule: MONTHLY_15 },
      { from: "2026-05-01", to: "2026-06-01", schedule: FORTNIGHTLY_WED },
      { from: "2026-06-01", to: null, schedule: MONTHLY_15 },
    ]);
  });

  it("uses the fallback for an entry that has no schedule of its own", () => {
    const segments = buildPaySegments({
      entries: [{ startsOn: "2026-02-01", endsOn: null, schedule: null }],
      fallback: MONTHLY_15,
    });
    expect(segments).toEqual(unbounded(MONTHLY_15));
  });

  it("uses the fallback where entries overlap, rather than picking one", () => {
    const segments = buildPaySegments({
      entries: [
        { startsOn: "2026-01-01", endsOn: "2026-04-01", schedule: FORTNIGHTLY_WED },
        { startsOn: "2026-03-01", endsOn: "2026-06-01", schedule: { anchorDate: "2026-03-05", cadence: "weekly" } },
      ],
      fallback: MONTHLY_15,
    });
    expect(payScheduleAt(segments, "2026-02-15")).toEqual(FORTNIGHTLY_WED);
    expect(payScheduleAt(segments, "2026-03-15")).toEqual(MONTHLY_15);
    expect(payScheduleAt(segments, "2026-05-15")).toEqual({ anchorDate: "2026-03-05", cadence: "weekly" });
  });

  it("leaves days uncovered when there is no fallback", () => {
    const segments = buildPaySegments({
      entries: [{ startsOn: "2026-02-01", endsOn: "2026-03-01", schedule: FORTNIGHTLY_WED }],
      fallback: null,
    });
    expect(segments).toEqual([{ from: "2026-02-01", to: "2026-03-01", schedule: FORTNIGHTLY_WED }]);
    expect(payScheduleAt(segments, "2026-01-31")).toBeNull();
    expect(payScheduleAt(segments, "2026-03-01")).toBeNull();
    expect(resolveCycleAcross(segments, "2026-04-01")).toBeNull();
    expect(projectPaydaysAcross(segments, { from: "2026-01-01", to: "2026-06-01" })).toEqual(
      projectPaydays(FORTNIGHTLY_WED, { from: "2026-02-01", to: "2026-03-01" }),
    );
  });

  it("does not mutate its input", () => {
    const input = {
      entries: [{ startsOn: "2026-02-01", endsOn: null, schedule: FORTNIGHTLY_WED }],
      fallback: MONTHLY_15,
    };
    const copy = structuredClone(input);
    buildPaySegments(input);
    expect(input).toEqual(copy);
  });
});

describe("resolveCycleAcross over a change", () => {
  const segments = buildPaySegments({
    entries: [
      { startsOn: "2026-01-01", endsOn: "2026-06-20", schedule: FORTNIGHTLY_WED },
      { startsOn: "2026-06-20", endsOn: null, schedule: MONTHLY_15 },
    ],
    fallback: null,
  });

  it("runs from the last payday before the change to the first after it", () => {
    // Fortnightly Wednesdays: ... 10 Jun, then the change on 20 Jun (which would
    // have paid 24 Jun). Monthly from 20 Jun: the next payday is 15 Jul.
    expect(resolveCycleAcross(segments, "2026-06-18")).toEqual({ cycleStart: "2026-06-10", cycleEnd: "2026-07-15" });
    expect(resolveCycleAcross(segments, "2026-06-25")).toEqual({ cycleStart: "2026-06-10", cycleEnd: "2026-07-15" });
  });

  it("leaves cycles away from the change alone", () => {
    expect(resolveCycleAcross(segments, "2026-03-10")).toEqual(resolveCycle(FORTNIGHTLY_WED, "2026-03-10"));
    expect(resolveCycleAcross(segments, "2026-08-20")).toEqual(resolveCycle(MONTHLY_15, "2026-08-20"));
  });

  it("starts the cycle on the change day when it is itself a payday", () => {
    const joined = buildPaySegments({
      entries: [
        { startsOn: "2026-01-01", endsOn: "2026-06-15", schedule: FORTNIGHTLY_WED },
        { startsOn: "2026-06-15", endsOn: null, schedule: MONTHLY_15 },
      ],
      fallback: null,
    });
    expect(resolveCycleAcross(joined, "2026-06-15")).toEqual({ cycleStart: "2026-06-15", cycleEnd: "2026-07-15" });
    expect(resolveCycleAcross(joined, "2026-06-14")).toEqual({ cycleStart: "2026-06-10", cycleEnd: "2026-06-15" });
  });
});
