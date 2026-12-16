import { describe, expect, it } from "vitest";
import {
  ALLOCATION_SECTIONS,
  HOUSEHOLD_LINE_IDS,
  composeAllocationLines,
  computeAllocation,
  householdStageGoals,
  splitLeftover,
} from "./allocation.js";
import { toCents } from "./money.js";
import { mustAt, mustFind } from "./invariant.js";

/** @import { AllocationInput, AllocationLine } from "./allocation.js" */

/**
 * @param {string} id
 * @param {AllocationLine["basis"]} basis
 * @param {number | null} value
 * @param {string} accountId
 * @param {number | null} [goalPct]
 * @returns {AllocationLine}
 */
function middle(id, basis, value, accountId, goalPct = null) {
  return { id, stage: 2, label: id, basis, value, goalPct, accountId };
}

describe("ALLOCATION_SECTIONS", () => {
  it("names the sections for the household model and keeps keys, stages and letters", () => {
    expect(ALLOCATION_SECTIONS.map((s) => [s.stage, s.key, s.letter, s.name])).toEqual([
      [1, "needs", "A", "Costs"],
      [2, "saving", "B", "Save, Invest & Give"],
      [3, "leftover", "C", "Leftover"],
    ]);
  });
});

describe("composeAllocationLines", () => {
  const mid = [
    middle("save", "pct_of_gross", 10, "save"),
    middle("buffer", "fixed_amount", 20000, "buffer"),
  ];

  it("builds fixed, essentials, the middle lines in order, then leftover", () => {
    const lines = composeAllocationLines({
      middleLines: mid,
      incomeLandingAccountId: "bills",
      spendingAccountId: "spending",
    });
    expect(lines.map((l) => l.id)).toEqual([
      HOUSEHOLD_LINE_IDS.fixed,
      HOUSEHOLD_LINE_IDS.essentials,
      "save",
      "buffer",
      HOUSEHOLD_LINE_IDS.leftover,
    ]);
    expect(lines[0]).toMatchObject({ label: "Fixed costs", stage: 1, basis: "from_fixed_costs", accountId: "bills" });
    expect(lines[1]).toMatchObject({ label: "Essentials", stage: 1, basis: "from_variable_essentials", accountId: "spending" });
    expect(lines[4]).toMatchObject({ label: "Leftover", stage: 3, basis: "sweep", value: 1, accountId: "spending" });
  });

  it("keeps essentials and leftover in the landing account when there is no spending account", () => {
    const lines = composeAllocationLines({
      middleLines: mid,
      incomeLandingAccountId: "bills",
      spendingAccountId: null,
    });
    expect(lines.map((l) => l.accountId)).toEqual(["bills", "bills", "save", "buffer", "bills"]);
  });

  it("drops lines that are not stage 2 or carry an injected basis", () => {
    const lines = composeAllocationLines({
      middleLines: [
        { ...middle("old1", "pct_of_gross", 5, "x"), stage: 1 },
        { ...middle("old3", "pct_of_remaining", 50, "x"), stage: 3 },
        middle("injected_fixed", "from_fixed_costs", null, "x"),
        middle("injected_ess", "from_variable_essentials", null, "x"),
        middle("keep", "pct_of_gross", 7, "k"),
      ],
      incomeLandingAccountId: "bills",
      spendingAccountId: "spending",
    });
    expect(lines.map((l) => l.id)).toEqual([
      HOUSEHOLD_LINE_IDS.fixed,
      HOUSEHOLD_LINE_IDS.essentials,
      "keep",
      HOUSEHOLD_LINE_IDS.leftover,
    ]);
  });

  it("does not mutate its input", () => {
    const input = { middleLines: mid.map((l) => ({ ...l })), incomeLandingAccountId: "bills", spendingAccountId: "s" };
    const copy = structuredClone(input);
    composeAllocationLines(input);
    expect(input).toEqual(copy);
  });
});

describe("householdStageGoals", () => {
  it("gives costs stage 1 and leftover stage 3, and nothing for a goal that isn't set", () => {
    expect(householdStageGoals({ costsGoalPct: 50, leftoverGoalPct: 10 })).toEqual([
      { stage: 1, goalPct: 50 },
      { stage: 3, goalPct: 10 },
    ]);
    expect(householdStageGoals({ costsGoalPct: null, leftoverGoalPct: 10 })).toEqual([{ stage: 3, goalPct: 10 }]);
    expect(householdStageGoals({ costsGoalPct: 50, leftoverGoalPct: null })).toEqual([{ stage: 1, goalPct: 50 }]);
    expect(householdStageGoals({ costsGoalPct: null, leftoverGoalPct: null })).toEqual([]);
  });

  it("keeps 0 as a goal of nothing, distinct from no goal", () => {
    expect(householdStageGoals({ costsGoalPct: 0, leftoverGoalPct: 0 })).toEqual([
      { stage: 1, goalPct: 0 },
      { stage: 3, goalPct: 0 },
    ]);
  });
});

describe("splitLeftover", () => {
  it("splits by share and adds back to the leftover to the cent", () => {
    const parts = splitLeftover(100001, [
      { label: "Buffer", share: 50 },
      { label: "Fun", share: 30 },
      { label: "Holidays", share: 20 },
    ]);
    expect(parts.map((p) => p.label)).toEqual(["Buffer", "Fun", "Holidays"]);
    expect(parts.reduce((a, p) => a + p.cents, 0)).toBe(100001);
    expect(mustAt(parts, 0).cents).toBe(50001);
    expect(mustAt(parts, 0).share).toBe(50);
  });

  it("returns zeros for a zero or negative leftover", () => {
    const splits = [{ label: "A", share: 1 }, { label: "B", share: 3 }];
    expect(splitLeftover(0, splits).map((p) => p.cents)).toEqual([0, 0]);
    expect(splitLeftover(-5000, splits).map((p) => p.cents)).toEqual([0, 0]);
  });

  it("returns nothing for no splits", () => {
    expect(splitLeftover(10000, [])).toEqual([]);
  });
});

describe("goal gaps", () => {
  /** @type {AllocationInput} */
  const input = {
    grossPerMonthCents: toCents(10000),
    payCadence: "fortnightly",
    fixedTotalPerMonthCents: toCents(3000),
    variableEssentialsPerMonthCents: toCents(2000),
    variableNonEssentialPerMonthCents: 0,
    incomeLandingAccountId: "bills",
    lines: composeAllocationLines({
      middleLines: [
        middle("save", "pct_of_gross", 8, "save", 10),
        middle("invest", "pct_of_gross", 12, "invest", 10),
        middle("give", "pct_of_gross", 1, "give", null),
      ],
      incomeLandingAccountId: "bills",
      spendingAccountId: "spending",
    }),
    stageGoals: householdStageGoals({ costsGoalPct: 40, leftoverGoalPct: 10 }),
  };

  it("measures each line's goal minus actual, positive meaning short", () => {
    const r = computeAllocation(input);
    const save = mustFind(r.lines, (l) => l.lineId === "save");
    const invest = mustFind(r.lines, (l) => l.lineId === "invest");
    const give = mustFind(r.lines, (l) => l.lineId === "give");
    expect(save.goalGapPerMonthCents).toBe(toCents(200));
    expect(invest.goalGapPerMonthCents).toBe(toCents(-200));
    expect(save.goalGapPerPayCents).toBe((save.goalPerPayCents ?? 0) - save.perPayCents);
    expect(give.goalGapPerMonthCents).toBeNull();
    expect(give.goalGapPerPayCents).toBeNull();
  });

  it("is null for the composed cost lines, which carry no goal of their own", () => {
    const r = computeAllocation(input);
    const fixed = mustFind(r.lines, (l) => l.lineId === HOUSEHOLD_LINE_IDS.fixed);
    expect(fixed.goalGapPerMonthCents).toBeNull();
  });

  it("measures a section's goal minus its subtotal, and sums only the short lines", () => {
    const r = computeAllocation(input);
    const costs = mustFind(r.stages, (s) => s.stage === 1);
    // 50% of pay in costs against a 40% goal: 10 points over, so the gap is negative.
    expect(costs.goalGapPerMonthCents).toBe(toCents(4000) - toCents(5000));
    expect(costs.lineShortfallPerMonthCents).toBe(0);
    expect(costs.lineShortfallPerPayCents).toBe(0);

    const saving = mustFind(r.stages, (s) => s.stage === 2);
    // Goals 10% + 10% = 20%, actual 21%: the section is over, yet save is $200 short.
    expect(saving.goalGapPerMonthCents).toBe(toCents(2000) - toCents(2100));
    expect(saving.lineShortfallPerMonthCents).toBe(toCents(200));
    const save = mustFind(r.lines, (l) => l.lineId === "save");
    expect(saving.lineShortfallPerPayCents).toBe(save.goalGapPerPayCents);

    const leftover = mustFind(r.stages, (s) => s.stage === 3);
    expect(leftover.goalGapPerMonthCents).toBe(toCents(1000) - toCents(2900));
  });

  it("has null gaps and a zero shortfall for a section with no goal", () => {
    const r = computeAllocation({ ...input, stageGoals: [], lines: input.lines.filter((l) => l.stage !== 2) });
    const costs = mustFind(r.stages, (s) => s.stage === 1);
    expect(costs.goalGapPerMonthCents).toBeNull();
    expect(costs.goalGapPerPayCents).toBeNull();
    expect(costs.lineShortfallPerMonthCents).toBe(0);
  });
});

describe("migration equivalence: stored leftover lines vs composed ones", () => {
  /** Deterministic PRNG so a failure is reproducible. @param {number} seed */
  function rng(seed) {
    let s = seed >>> 0;
    return () => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return s / 2 ** 32;
    };
  }

  /**
   * @param {AllocationLine[]} lines
   * @param {number} gross
   * @param {number} fixed
   * @param {number} essentials
   * @param {import("./cadence.js").Cadence} cadence
   * @returns {AllocationInput}
   */
  function inputFor(lines, gross, fixed, essentials, cadence) {
    return {
      grossPerMonthCents: gross,
      payCadence: cadence,
      fixedTotalPerMonthCents: fixed,
      variableEssentialsPerMonthCents: essentials,
      variableNonEssentialPerMonthCents: 12345,
      incomeLandingAccountId: "landing",
      lines,
    };
  }

  /** @param {import("./allocation.js").AllocationResult} r */
  function shape(r) {
    return r.transfers.map((t) => ({
      accountId: t.accountId,
      perMonthCents: t.perMonthCents,
      perPayCents: t.perPayCents,
      isNoOp: t.isNoOp,
    }));
  }

  /**
   * @param {AllocationLine[]} mid
   * @returns {AllocationLine[]}
   */
  function storedLines(mid) {
    return [
      { id: "f", stage: 1, label: "Fixed", basis: "from_fixed_costs", value: null, goalPct: null, accountId: "landing" },
      { id: "e", stage: 1, label: "Essentials", basis: "from_variable_essentials", value: null, goalPct: null, accountId: "spending" },
      ...mid,
      { id: "l1", stage: 3, label: "Leftover A", basis: "pct_of_remaining", value: 50, goalPct: null, accountId: "spending" },
      { id: "l2", stage: 3, label: "Leftover B", basis: "pct_of_remaining", value: 50, goalPct: null, accountId: "spending" },
    ];
  }

  /** @param {() => number} next */
  function randomMiddle(next) {
    const n = 1 + Math.floor(next() * 5);
    /** @type {AllocationLine[]} */
    const lines = [];
    const accounts = ["save", "invest", "give", "spending", "landing"];
    for (let i = 0; i < n; i++) {
      const kind = Math.floor(next() * 3);
      const account = mustAt(accounts, Math.floor(next() * accounts.length));
      if (kind === 0) {
        lines.push(middle(`m${i}`, "pct_of_gross", Math.round(next() * 2000) / 100, account, next() < 0.5 ? 5 : null));
      } else if (kind === 1) {
        lines.push(middle(`m${i}`, "pct_of_remaining", Math.round(next() * 6000) / 100, account));
      } else {
        lines.push(middle(`m${i}`, "fixed_amount", Math.floor(next() * 90000), account));
      }
    }
    return lines;
  }

  it("gives identical transfers across many grosses, percentages and cadences", () => {
    const next = rng(20261216);
    const cadences = /** @type {const} */ (["weekly", "fortnightly", "monthly"]);
    let compared = 0;
    for (let i = 0; i < 400; i++) {
      // Odd cents on purpose: that is where apportioning could drift.
      const gross = 300000 + Math.floor(next() * 1200000) + (next() < 0.5 ? 1 : 0);
      const fixed = Math.floor(next() * 400000) + 1;
      const essentials = Math.floor(next() * 300000) + 1;
      const cadence = mustAt(cadences, i % cadences.length);
      const mid = randomMiddle(next);

      const stored = computeAllocation(inputFor(storedLines(mid), gross, fixed, essentials, cadence));
      const composed = computeAllocation(
        inputFor(
          composeAllocationLines({ middleLines: mid, incomeLandingAccountId: "landing", spendingAccountId: "spending" }),
          gross,
          fixed,
          essentials,
          cadence,
        ),
      );
      expect(shape(composed)).toEqual(shape(stored));
      compared++;
    }
    expect(compared).toBe(400);
  });

  it("matches with the named mix: % of gross, % of remaining and a fixed amount", () => {
    const mid = [
      middle("a", "pct_of_gross", 10, "save"),
      middle("b", "pct_of_remaining", 15.5, "invest"),
      middle("c", "fixed_amount", 33333, "give"),
    ];
    for (const gross of [1000001, 833333, 654321, 999999]) {
      const stored = computeAllocation(inputFor(storedLines(mid), gross, 200001, 150003, "fortnightly"));
      const composed = computeAllocation(
        inputFor(
          composeAllocationLines({ middleLines: mid, incomeLandingAccountId: "landing", spendingAccountId: "spending" }),
          gross,
          200001,
          150003,
          "fortnightly",
        ),
      );
      expect(shape(composed)).toEqual(shape(stored));
    }
  });

  it("matches when costs exceed pay", () => {
    const mid = [middle("a", "pct_of_gross", 10, "save"), middle("b", "pct_of_remaining", 20, "invest")];
    const stored = computeAllocation(inputFor(storedLines(mid), 400001, 300000, 250001, "fortnightly"));
    const composed = computeAllocation(
      inputFor(
        composeAllocationLines({ middleLines: mid, incomeLandingAccountId: "landing", spendingAccountId: "spending" }),
        400001,
        300000,
        250001,
        "fortnightly",
      ),
    );
    expect(stored.overAllocation).not.toBeNull();
    expect(composed.overAllocation).not.toBeNull();
    expect(shape(composed)).toEqual(shape(stored));
  });

  it("matches with an empty middle", () => {
    const stored = computeAllocation(inputFor(storedLines([]), 500003, 100000, 100000, "monthly"));
    const composed = computeAllocation(
      inputFor(
        composeAllocationLines({ middleLines: [], incomeLandingAccountId: "landing", spendingAccountId: "spending" }),
        500003,
        100000,
        100000,
        "monthly",
      ),
    );
    expect(shape(composed)).toEqual(shape(stored));
  });
});
