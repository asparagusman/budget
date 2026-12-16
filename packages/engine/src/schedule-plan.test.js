import { describe, expect, it } from "vitest";
import { planScheduleAdd, planScheduleMove, planScheduleRemove } from "./calendar.js";

/** @import { ScheduleEntry, SchedulePlan } from "./calendar.js" */

/**
 * @param {string} id
 * @param {string} variantId
 * @param {string} startsOn
 * @param {string | null} endsOn
 * @returns {ScheduleEntry}
 */
const e = (id, variantId, startsOn, endsOn) => ({ id, variantId, startsOn, endsOn });

/** @param {ScheduleEntry[]} list */
function overlapsAny(list) {
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const x = /** @type {ScheduleEntry} */ (list[i]);
      const y = /** @type {ScheduleEntry} */ (list[j]);
      if ((x.endsOn === null || x.endsOn > y.startsOn) && (y.endsOn === null || y.endsOn > x.startsOn)) return true;
    }
  }
  return false;
}

/**
 * Applies a plan the way the API will, so tests can inspect the schedule after.
 *
 * @param {ScheduleEntry[]} entries
 * @param {SchedulePlan} plan
 * @param {ScheduleEntry | { id: string }} [self] entry to write with the plan's own dates
 */
function apply(entries, plan, self) {
  const byId = new Map(entries.map((x) => [x.id, x]));
  for (const id of plan.deletes) byId.delete(id);
  for (const u of plan.updates) byId.set(u.id, u);
  let n = 0;
  const out = Array.from(byId.values());
  for (const c of plan.creates) out.push({ id: `new${n++}`, ...c });
  if (self) {
    const base = "variantId" in self ? self : byId.get(self.id);
    if (base) {
      const rest = out.filter((x) => x.id !== self.id);
      rest.push({ ...base, startsOn: plan.startsOn, endsOn: plan.endsOn });
      return rest;
    }
  }
  return out;
}

describe("planScheduleAdd", () => {
  it("ends the entry that was running on the day the new one starts", () => {
    const entries = [e("a", "usual", "2026-01-01", null)];
    const plan = planScheduleAdd(entries, { variantId: "gov", startsOn: "2026-06-10", endsOn: null });
    expect(plan).toEqual({
      startsOn: "2026-06-10",
      endsOn: null,
      updates: [e("a", "usual", "2026-01-01", "2026-06-10")],
      creates: [],
      deletes: [],
      conflicts: [],
    });
  });

  it("creates the continuation when adding inside an open-ended entry with an explicit end", () => {
    const entries = [e("a", "usual", "2026-01-01", null)];
    const plan = planScheduleAdd(entries, { variantId: "gov", startsOn: "2026-06-10", endsOn: "2026-06-24" });
    expect(plan.updates).toEqual([e("a", "usual", "2026-01-01", "2026-06-10")]);
    expect(plan.creates).toEqual([{ variantId: "usual", startsOn: "2026-06-24", endsOn: null }]);
    expect(plan.conflicts).toEqual([]);
  });

  it("creates a continuation that keeps the original end of a bounded entry", () => {
    const entries = [e("a", "usual", "2026-01-01", "2026-12-01")];
    const plan = planScheduleAdd(entries, { variantId: "gov", startsOn: "2026-06-10", endsOn: "2026-06-24" });
    expect(plan.creates).toEqual([{ variantId: "usual", startsOn: "2026-06-24", endsOn: "2026-12-01" }]);
  });

  it("stops the continuation at the next entry", () => {
    const entries = [e("a", "usual", "2026-01-01", null), e("b", "other", "2026-09-01", null)];
    const plan = planScheduleAdd(entries, { variantId: "gov", startsOn: "2026-06-10", endsOn: "2026-06-24" });
    expect(plan.creates).toEqual([{ variantId: "usual", startsOn: "2026-06-24", endsOn: "2026-09-01" }]);
  });

  it("makes no continuation when the new entry ends where the next one starts", () => {
    const entries = [e("a", "usual", "2026-01-01", null), e("b", "other", "2026-06-24", null)];
    const plan = planScheduleAdd(entries, { variantId: "gov", startsOn: "2026-06-10", endsOn: "2026-06-24" });
    expect(plan.creates).toEqual([]);
    expect(plan.conflicts).toEqual([]);
  });

  it("makes no continuation when the covering entry ended inside the new range", () => {
    const entries = [e("a", "usual", "2026-01-01", "2026-06-17")];
    const plan = planScheduleAdd(entries, { variantId: "gov", startsOn: "2026-06-10", endsOn: "2026-06-24" });
    expect(plan.updates).toEqual([e("a", "usual", "2026-01-01", "2026-06-10")]);
    expect(plan.creates).toEqual([]);
  });

  it("ends an open-ended add where the next entry starts, and says so", () => {
    const entries = [e("a", "usual", "2026-01-01", "2026-03-01"), e("b", "gov", "2026-09-01", null)];
    const plan = planScheduleAdd(entries, { variantId: "other", startsOn: "2026-05-01", endsOn: null });
    expect(plan.endsOn).toBe("2026-09-01");
    expect(plan.updates).toEqual([]);
    expect(plan.creates).toEqual([]);
    expect(plan.conflicts).toEqual([]);
  });

  it("starts at the end of an earlier entry with nothing to change", () => {
    const entries = [e("a", "usual", "2026-01-01", "2026-06-10")];
    const plan = planScheduleAdd(entries, { variantId: "gov", startsOn: "2026-06-10", endsOn: null });
    expect(plan.updates).toEqual([]);
    expect(plan.conflicts).toEqual([]);
  });

  it("treats endsOn as exclusive: an entry starting on the end day is not inside the range", () => {
    const entries = [e("b", "other", "2026-06-24", null)];
    const plan = planScheduleAdd(entries, { variantId: "gov", startsOn: "2026-06-10", endsOn: "2026-06-24" });
    expect(plan.conflicts).toEqual([]);
  });

  it("is a conflict when an entry starts the same day", () => {
    const entries = [e("a", "usual", "2026-06-10", null)];
    const plan = planScheduleAdd(entries, { variantId: "gov", startsOn: "2026-06-10", endsOn: null });
    expect(plan.conflicts).toEqual([{ ...e("a", "usual", "2026-06-10", null), reason: "same_day" }]);
    expect(plan.updates).toEqual([]);
    expect(plan.creates).toEqual([]);
    expect(plan.deletes).toEqual([]);
  });

  it("is a conflict when an entry starts inside an explicit range", () => {
    const entries = [e("a", "usual", "2026-01-01", "2026-06-12"), e("b", "other", "2026-06-17", null)];
    const plan = planScheduleAdd(entries, { variantId: "gov", startsOn: "2026-06-10", endsOn: "2026-06-24" });
    expect(plan.conflicts).toEqual([{ ...e("b", "other", "2026-06-17", null), reason: "starts_within" }]);
    expect(plan.updates).toEqual([]);
  });

  it("is a conflict when the same variant is already running on the start day", () => {
    const entries = [e("a", "usual", "2026-01-01", null)];
    const plan = planScheduleAdd(entries, { variantId: "usual", startsOn: "2026-06-10", endsOn: null });
    expect(plan.conflicts).toEqual([{ ...e("a", "usual", "2026-01-01", null), reason: "already_running" }]);
    expect(plan.creates).toEqual([]);
  });

  it("is not already running when the same variant ended before the start", () => {
    const entries = [e("a", "usual", "2026-01-01", "2026-06-10")];
    const plan = planScheduleAdd(entries, { variantId: "usual", startsOn: "2026-06-10", endsOn: null });
    expect(plan.conflicts).toEqual([]);
  });

  it("ends every entry covering the start in existing overlapping data, with no continuation", () => {
    const entries = [e("a", "usual", "2026-01-01", null), e("b", "other", "2026-03-01", "2026-12-01")];
    const plan = planScheduleAdd(entries, { variantId: "gov", startsOn: "2026-06-10", endsOn: "2026-06-24" });
    expect(plan.updates).toEqual([
      e("a", "usual", "2026-01-01", "2026-06-10"),
      e("b", "other", "2026-03-01", "2026-06-10"),
    ]);
    expect(plan.creates).toEqual([]);
    expect(plan.conflicts).toEqual([]);
  });

  it("compares ISO dates as strings and rejects an end that is not after the start", () => {
    expect(() => planScheduleAdd([], { variantId: "x", startsOn: "2026-06-10", endsOn: "2026-06-10" })).toThrow(RangeError);
    expect(() => planScheduleAdd([], { variantId: "x", startsOn: "2026-06-10", endsOn: "2026-06-09" })).toThrow(RangeError);
    // Year, month and day all compare correctly as text.
    const plan = planScheduleAdd([e("a", "u", "2025-12-31", null)], { variantId: "g", startsOn: "2026-01-01", endsOn: null });
    expect(plan.updates).toEqual([e("a", "u", "2025-12-31", "2026-01-01")]);
  });

  it("adds to an empty schedule with nothing to change", () => {
    expect(planScheduleAdd([], { variantId: "g", startsOn: "2026-01-01", endsOn: null })).toEqual({
      startsOn: "2026-01-01",
      endsOn: null,
      updates: [],
      creates: [],
      deletes: [],
      conflicts: [],
    });
  });

  it("never mutates its input", () => {
    const entries = [e("a", "usual", "2026-01-01", null)];
    const copy = structuredClone(entries);
    planScheduleAdd(entries, { variantId: "gov", startsOn: "2026-06-10", endsOn: "2026-06-24" });
    expect(entries).toEqual(copy);
  });
});

describe("planScheduleMove", () => {
  it("keeps the handover joined when the start moves later", () => {
    const entries = [e("a", "usual", "2026-01-01", "2026-06-10"), e("b", "gov", "2026-06-10", null)];
    const plan = planScheduleMove(entries, "b", { startsOn: "2026-06-24", endsOn: null });
    expect(plan.startsOn).toBe("2026-06-24");
    expect(plan.updates).toEqual([e("a", "usual", "2026-01-01", "2026-06-24")]);
    expect(plan.conflicts).toEqual([]);
  });

  it("keeps the handover joined when the start moves earlier", () => {
    const entries = [e("a", "usual", "2026-01-01", "2026-06-10"), e("b", "gov", "2026-06-10", null)];
    const plan = planScheduleMove(entries, "b", { startsOn: "2026-05-27", endsOn: null });
    expect(plan.updates).toEqual([e("a", "usual", "2026-01-01", "2026-05-27")]);
    expect(apply(entries, plan, entries[1])).toEqual(
      expect.arrayContaining([e("a", "usual", "2026-01-01", "2026-05-27"), e("b", "gov", "2026-05-27", null)]),
    );
  });

  it("leaves the entry itself out when checking: moving onto its own start is fine", () => {
    const entries = [e("b", "gov", "2026-06-10", null)];
    const plan = planScheduleMove(entries, "b", { startsOn: "2026-06-10", endsOn: "2026-07-01" });
    expect(plan.conflicts).toEqual([]);
    expect(plan.endsOn).toBe("2026-07-01");
  });

  it("works like an add otherwise: an earlier open-ended entry ends where it now starts", () => {
    const entries = [e("a", "usual", "2026-01-01", null), e("b", "gov", "2026-09-01", "2026-10-01")];
    const plan = planScheduleMove(entries, "b", { startsOn: "2026-06-10", endsOn: "2026-06-24" });
    expect(plan.updates).toEqual([e("a", "usual", "2026-01-01", "2026-06-10")]);
    expect(plan.creates).toEqual([{ variantId: "usual", startsOn: "2026-06-24", endsOn: null }]);
  });

  it("conflicts with an entry that starts the same day or inside the range", () => {
    const entries = [e("a", "usual", "2026-01-01", "2026-06-10"), e("b", "gov", "2026-06-10", null), e("c", "x", "2026-08-01", null)];
    const sameDay = planScheduleMove(entries, "b", { startsOn: "2026-08-01", endsOn: null });
    expect(sameDay.conflicts).toEqual([{ ...e("c", "x", "2026-08-01", null), reason: "same_day" }]);
    expect(sameDay.updates).toEqual([]);
    const within = planScheduleMove(entries, "b", { startsOn: "2026-07-01", endsOn: "2026-09-01" });
    expect(within.conflicts).toEqual([{ ...e("c", "x", "2026-08-01", null), reason: "starts_within" }]);
  });

  it("does not mutate its input and throws for an unknown id", () => {
    const entries = [e("a", "usual", "2026-01-01", "2026-06-10"), e("b", "gov", "2026-06-10", null)];
    const copy = structuredClone(entries);
    planScheduleMove(entries, "b", { startsOn: "2026-06-24", endsOn: null });
    expect(entries).toEqual(copy);
    expect(() => planScheduleMove(entries, "nope", { startsOn: "2026-06-24", endsOn: null })).toThrow();
  });
});

describe("planScheduleMove at the end handover", () => {
  // A runs, B is a temporary entry, and A carries on after it (what an add inside A leaves).
  const entries = [
    e("a", "usual", "2026-01-01", "2026-06-10"),
    e("b", "gov", "2026-06-10", "2026-06-24"),
    e("c", "usual", "2026-06-24", null),
  ];

  it("lets the continuation follow when the end is extended", () => {
    const plan = planScheduleMove(entries, "b", { startsOn: "2026-06-10", endsOn: "2026-07-08" });
    expect(plan.conflicts).toEqual([]);
    expect(plan.endsOn).toBe("2026-07-08");
    expect(plan.updates).toEqual([e("c", "usual", "2026-07-08", null)]);
  });

  it("lets the continuation follow when the end is shortened, leaving no gap", () => {
    const plan = planScheduleMove(entries, "b", { startsOn: "2026-06-10", endsOn: "2026-06-17" });
    expect(plan.conflicts).toEqual([]);
    expect(plan.updates).toEqual([e("c", "usual", "2026-06-17", null)]);
  });

  it("keeps a bounded continuation's own end", () => {
    const bounded = [entries[0], entries[1], e("c", "usual", "2026-06-24", "2026-09-01")].filter(Boolean);
    const plan = planScheduleMove(/** @type {ScheduleEntry[]} */ (bounded), "b", { startsOn: "2026-06-10", endsOn: "2026-08-01" });
    expect(plan.updates).toEqual([e("c", "usual", "2026-08-01", "2026-09-01")]);
  });

  it("reports a conflict, and deletes nothing, when the new end reaches the end of the next entry", () => {
    const bounded = /** @type {ScheduleEntry[]} */ ([entries[0], entries[1], e("c", "usual", "2026-06-24", "2026-09-01")]);
    for (const end of ["2026-09-01", "2026-10-01"]) {
      const plan = planScheduleMove(bounded, "b", { startsOn: "2026-06-10", endsOn: end });
      expect(plan.conflicts).toEqual([{ ...e("c", "usual", "2026-06-24", "2026-09-01"), reason: "starts_within" }]);
      expect([plan.updates, plan.creates, plan.deletes]).toEqual([[], [], []]);
    }
  });

  it("with no new end it stops where the next entry starts", () => {
    const plan = planScheduleMove(entries, "b", { startsOn: "2026-06-12", endsOn: null });
    expect(plan.endsOn).toBe("2026-06-24");
    expect(plan.conflicts).toEqual([]);
    expect(plan.updates).toEqual([e("a", "usual", "2026-01-01", "2026-06-12")]);
  });

  it("applies both handovers when the start moves as well", () => {
    const plan = planScheduleMove(entries, "b", { startsOn: "2026-06-03", endsOn: "2026-07-01" });
    expect(plan.conflicts).toEqual([]);
    expect(plan.updates).toEqual([
      e("a", "usual", "2026-01-01", "2026-06-03"),
      e("c", "usual", "2026-07-01", null),
    ]);
    const after = apply(entries, plan, entries[1]);
    expect(after).toEqual(
      expect.arrayContaining([
        e("a", "usual", "2026-01-01", "2026-06-03"),
        e("b", "gov", "2026-06-03", "2026-07-01"),
        e("c", "usual", "2026-07-01", null),
      ]),
    );
  });

  it("leaves non-overlapping data when B jumps entirely past its old end", () => {
    const plan = planScheduleMove(entries, "b", { startsOn: "2026-08-01", endsOn: "2026-08-15" });
    expect(plan.conflicts).toEqual([]);
    const after = apply(entries, plan, entries[1]);
    expect(overlapsAny(after)).toBe(false);
    expect(after).toEqual(expect.arrayContaining([e("b", "gov", "2026-08-01", "2026-08-15")]));
  });

  it("reports conflicts as stored, not as adjusted", () => {
    const withLater = /** @type {ScheduleEntry[]} */ ([...entries.slice(0, 2), e("c", "usual", "2026-06-24", "2026-07-02")]);
    const plan = planScheduleMove(withLater, "b", { startsOn: "2026-06-10", endsOn: "2026-07-02" });
    expect(plan.conflicts.map((x) => [x.id, x.startsOn, x.endsOn])).toEqual([["c", "2026-06-24", "2026-07-02"]]);
  });

  it("does not mutate its input", () => {
    const copy = structuredClone(entries);
    planScheduleMove(entries, "b", { startsOn: "2026-06-03", endsOn: "2026-07-01" });
    expect(entries).toEqual(copy);
  });
});

describe("planScheduleRemove", () => {
  it("lets the previous entry carry on to the removed entry's end", () => {
    const entries = [e("a", "usual", "2026-01-01", "2026-06-10"), e("b", "gov", "2026-06-10", "2026-07-01"), e("c", "other", "2026-07-01", null)];
    const plan = planScheduleRemove(entries, "b");
    expect(plan.updates).toEqual([e("a", "usual", "2026-01-01", "2026-07-01")]);
    expect(plan.deletes).toEqual(["b"]);
    expect(plan.creates).toEqual([]);
    expect(plan.conflicts).toEqual([]);
  });

  it("carries on open-ended when the removed entry was open-ended", () => {
    const entries = [e("a", "usual", "2026-01-01", "2026-06-10"), e("b", "gov", "2026-06-10", null)];
    const plan = planScheduleRemove(entries, "b");
    expect(plan.updates).toEqual([e("a", "usual", "2026-01-01", null)]);
  });

  it("merges when the same variant follows directly", () => {
    const entries = [
      e("a", "usual", "2026-01-01", "2026-06-10"),
      e("b", "gov", "2026-06-10", "2026-07-01"),
      e("c", "usual", "2026-07-01", "2026-12-01"),
    ];
    const plan = planScheduleRemove(entries, "b");
    expect(plan.updates).toEqual([e("a", "usual", "2026-01-01", "2026-12-01")]);
    expect(plan.deletes).toEqual(["b", "c"]);
    expect(apply(entries, plan)).toEqual([e("a", "usual", "2026-01-01", "2026-12-01")]);
  });

  it("merges into an open end", () => {
    const entries = [e("a", "usual", "2026-01-01", "2026-06-10"), e("b", "gov", "2026-06-10", "2026-07-01"), e("c", "usual", "2026-07-01", null)];
    const plan = planScheduleRemove(entries, "b");
    expect(plan.updates).toEqual([e("a", "usual", "2026-01-01", null)]);
    expect(plan.deletes).toEqual(["b", "c"]);
  });

  it("does not merge a different variant that follows", () => {
    const entries = [e("a", "usual", "2026-01-01", "2026-06-10"), e("b", "gov", "2026-06-10", "2026-07-01"), e("c", "other", "2026-07-01", null)];
    expect(planScheduleRemove(entries, "b").deletes).toEqual(["b"]);
  });

  it("removes with nothing to carry on when no entry ended where this one started", () => {
    const entries = [e("a", "usual", "2026-01-01", "2026-05-01"), e("b", "gov", "2026-06-10", null)];
    const plan = planScheduleRemove(entries, "b");
    expect(plan.updates).toEqual([]);
    expect(plan.deletes).toEqual(["b"]);
  });

  it("does not mutate its input and throws for an unknown id", () => {
    const entries = [e("a", "usual", "2026-01-01", "2026-06-10"), e("b", "gov", "2026-06-10", null)];
    const copy = structuredClone(entries);
    planScheduleRemove(entries, "b");
    expect(entries).toEqual(copy);
    expect(() => planScheduleRemove(entries, "nope")).toThrow();
  });
});

describe("planScheduleAdd keeps a non-overlapping schedule non-overlapping", () => {
  /** @param {number} seed */
  function rng(seed) {
    let s = seed >>> 0;
    return () => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return s / 2 ** 32;
    };
  }
  /** @param {number} day */
  const date = (day) => `2026-${String(1 + Math.floor(day / 28)).padStart(2, "0")}-${String(1 + (day % 28)).padStart(2, "0")}`;
  const variants = ["a", "b", "c", "d"];

  /** @param {ScheduleEntry[]} list */
  function overlaps(list) {
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const x = /** @type {ScheduleEntry} */ (list[i]);
        const y = /** @type {ScheduleEntry} */ (list[j]);
        const xEndsAfterYStarts = x.endsOn === null || x.endsOn > y.startsOn;
        const yEndsAfterXStarts = y.endsOn === null || y.endsOn > x.startsOn;
        if (xEndsAfterYStarts && yEndsAfterXStarts) return true;
      }
    }
    return false;
  }

  it("holds for random schedules and adds", () => {
    const next = rng(77);
    let applied = 0;
    let refused = 0;
    for (let run = 0; run < 600; run++) {
      // Build a non-overlapping schedule from sorted random cut points, with gaps.
      const cuts = Array.from({ length: 1 + Math.floor(next() * 6) }, () => Math.floor(next() * 300)).sort((p, q) => p - q);
      const unique = Array.from(new Set(cuts));
      /** @type {ScheduleEntry[]} */
      let entries = [];
      for (let i = 0; i < unique.length; i++) {
        const start = /** @type {number} */ (unique[i]);
        const following = unique[i + 1];
        const end = following === undefined ? (next() < 0.5 ? null : start + 1 + Math.floor(next() * 40)) : next() < 0.3 ? start + 1 + Math.floor(next() * (following - start)) : following;
        entries.push(e(`e${i}`, /** @type {string} */ (variants[Math.floor(next() * variants.length)]), date(start), end === null ? null : date(Math.min(end, following ?? end))));
      }
      expect(overlaps(entries)).toBe(false);

      for (let step = 0; step < 4; step++) {
        const start = Math.floor(next() * 320);
        const explicit = next() < 0.5;
        const endsOn = explicit ? date(start + 1 + Math.floor(next() * 60)) : null;
        const variantId = /** @type {string} */ (variants[Math.floor(next() * variants.length)]);
        const plan = planScheduleAdd(entries, { variantId, startsOn: date(start), endsOn });
        if (plan.conflicts.length > 0) {
          refused++;
          expect([plan.updates, plan.creates, plan.deletes]).toEqual([[], [], []]);
          continue;
        }
        applied++;
        const after = apply(entries, plan);
        after.push({ id: `n${run}-${step}`, variantId, startsOn: plan.startsOn, endsOn: plan.endsOn });
        expect(overlaps(after)).toBe(false);
        entries = after;
      }
    }
    // Make sure the property test exercised both branches.
    expect(applied).toBeGreaterThan(200);
    expect(refused).toBeGreaterThan(20);
  });
});

describe("planScheduleMove keeps a non-overlapping schedule non-overlapping", () => {
  /** @param {number} seed */
  function rng(seed) {
    let s = seed >>> 0;
    return () => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return s / 2 ** 32;
    };
  }
  /** @param {number} day */
  const date = (day) => `2026-${String(1 + Math.floor(day / 28)).padStart(2, "0")}-${String(1 + (day % 28)).padStart(2, "0")}`;
  const variants = ["a", "b", "c"];

  it("holds for random conflict-free moves", () => {
    const next = rng(4242);
    let moved = 0;
    let refused = 0;
    for (let run = 0; run < 800; run++) {
      // A chain of entries, joined or with gaps, sometimes ending open.
      const count = 2 + Math.floor(next() * 4);
      /** @type {ScheduleEntry[]} */
      let entries = [];
      let day = Math.floor(next() * 20);
      for (let i = 0; i < count; i++) {
        const length = 3 + Math.floor(next() * 40);
        const last = i === count - 1;
        const open = last && next() < 0.5;
        entries.push(e(`e${i}`, /** @type {string} */ (variants[Math.floor(next() * variants.length)]), date(day), open ? null : date(day + length)));
        day += length + (next() < 0.6 ? 0 : Math.floor(next() * 10));
      }
      expect(overlapsAny(entries)).toBe(false);

      for (let step = 0; step < 3; step++) {
        const target = /** @type {ScheduleEntry} */ (entries[Math.floor(next() * entries.length)]);
        const start = Math.floor(next() * 330);
        const endsOn = next() < 0.7 ? date(start + 1 + Math.floor(next() * 50)) : null;
        const plan = planScheduleMove(entries, target.id, { startsOn: date(start), endsOn });
        if (plan.conflicts.length > 0) {
          refused++;
          expect([plan.updates, plan.creates, plan.deletes]).toEqual([[], [], []]);
          continue;
        }
        moved++;
        const after = apply(entries, plan, target);
        expect(overlapsAny(after)).toBe(false);
        entries = after;
      }
    }
    expect(moved).toBeGreaterThan(300);
    expect(refused).toBeGreaterThan(20);
  });
});
