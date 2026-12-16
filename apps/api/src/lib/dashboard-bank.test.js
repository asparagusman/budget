import { addDaysIso } from "@budget/engine";
import {
  accounts,
  allocationPlans,
  allocationVersions,
  bills,
  incomeVariants,
  paySchedules,
  settings,
  variantSchedule,
} from "@budget/schema";
import { and, eq, ne } from "drizzle-orm";
import { Hono } from "hono";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createAllocationPlansRoutes } from "../routes/allocation-plans.js";
import { createAllocationRoutes } from "../routes/allocation.js";
import { createDashboardRoutes } from "../routes/dashboard.js";
import { createTestDb } from "../test/db.js";
import { HOUSEHOLD_IDS as ID, ON, seedHousehold } from "../test/household.js";
import { loadInForce } from "./allocation.js";
import { readBankRecord } from "./bank.js";

/** @import { Db } from "@budget/schema" */

// What the dashboard says about the bank and about the next change of income.
// One database for the file; `afterEach` puts the household back, so each `it`
// starts from the seeded Usual plan in use, no bank record and no spending
// account. "Today" is ON for the whole file.

/** @type {Db} */
let db;
/** @type {() => Promise<void>} */
let close;
/** @type {import("hono").Hono} */
let app;

const LEAVE_START = "2026-04-01";
// More than 60 days after ON.
const FAR_START = "2026-06-01";
const MONTHLY_SCHEDULE = "10000000-0000-4000-8000-000000000011";

beforeAll(async () => {
  ({ db, close } = await createTestDb());
  await seedHousehold(db);
  app = new Hono()
    .route("/allocation-plans", createAllocationPlansRoutes({ db }))
    .route("/allocation", createAllocationRoutes({ db }))
    .route("/dashboard", createDashboardRoutes({ db }));
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 2, 13, 12, 0, 0));
});

afterAll(async () => {
  vi.useRealTimers();
  await close();
});

afterEach(async () => {
  await db.delete(allocationPlans).where(ne(allocationPlans.id, ID.plan));
  await db.delete(allocationVersions).where(and(eq(allocationVersions.planId, ID.plan), ne(allocationVersions.id, ID.activeVersion)));
  await db.update(allocationVersions).set({ appliedSnapshot: null }).where(eq(allocationVersions.id, ID.activeVersion));
  await db.update(allocationPlans).set({ isInUse: true }).where(eq(allocationPlans.id, ID.plan));
  await db.delete(settings).where(eq(settings.key, "bankTransfers"));
  await db.delete(variantSchedule);
  await db.insert(variantSchedule).values({ variantId: ID.usual, startsOn: "2025-07-01", endsOn: null });
  await db.update(incomeVariants).set({ payScheduleId: null });
  await db.delete(paySchedules).where(eq(paySchedules.id, MONTHLY_SCHEDULE));
  await db.update(bills).set({ baseAmountCents: 42_000 }).where(eq(bills.id, ID.power));
  await db.update(accounts).set({ isSpending: false });
});

/**
 * @param {string} method
 * @param {string} path
 * @param {unknown} [json]
 * @returns {Promise<any>}
 */
async function send(method, path, json) {
  const res = await app.request(path, {
    method,
    headers: { "content-type": "application/json" },
    body: json === undefined ? undefined : JSON.stringify(json),
  });
  const body = await res.json();
  if (res.status >= 400) throw new Error(`${method} ${path} -> ${res.status}: ${JSON.stringify(body)}`);
  return body;
}

/** @param {string} on */
const dashboardOn = (on) => send("GET", `/dashboard?on=${on}`);

/** @param {string} on */
const record = (on) => send("POST", "/allocation/bank", { on });

/** Usual until `startsOn`, then the leave variant. */
async function scheduleLeaveFrom(startsOn = LEAVE_START) {
  await db.delete(variantSchedule);
  await db.insert(variantSchedule).values([
    { variantId: ID.usual, startsOn: "2025-07-01", endsOn: startsOn },
    { variantId: ID.leave, startsOn, endsOn: null },
  ]);
}

/** A plan for the leave variant, copied from Usual's and put in use. */
async function useLeavePlan() {
  const leave = await send("POST", "/allocation-plans", {
    name: "Leave plan",
    incomeVariantId: ID.leave,
    copyFromPlanId: ID.plan,
  });
  await send("POST", `/allocation-plans/${leave.plan.id}/use`, { on: ON });
  return leave.plan;
}

/**
 * @param {any[]} changes
 * @param {string} accountId
 */
const changeFor = (changes, accountId) => changes.find((/** @type {any} */ c) => c.accountId === accountId);

/** @param {any} transfers */
const withoutBank = (transfers) =>
  transfers.map((/** @type {any} */ { appliedPerPayCents, driftPerPayCents, ...transfer }) => transfer);

const BANNED_WORDS = /draft|active version|stage|sweep/i;

describe("the bank record on the dashboard", () => {
  it("shows a drift after a bill moves, and recording it clears it", async () => {
    // Leftover goes to the spending account, so a bill that moves is a real
    // change to a bank order only once one is flagged.
    await db.update(accounts).set({ isSpending: true }).where(eq(accounts.id, ID.unrecorded));
    await record(ON);

    const settled = await dashboardOn(ON);
    expect(settled.bank).toMatchObject({ status: "recorded", changes: [] });
    for (const t of settled.allocation.transfers) {
      expect(t.driftPerPayCents).toBe(0);
      expect(t.appliedPerPayCents).toBe(t.perPayCents);
    }

    await db.update(bills).set({ baseAmountCents: 90_000 }).where(eq(bills.id, ID.power));

    const drifted = await dashboardOn(ON);
    const change = changeFor(drifted.bank.changes, ID.unrecorded);
    expect(drifted.bank.status).toBe("recorded");
    expect(drifted.bank.changes).toHaveLength(1);
    expect(change.accountName).toBe("Shares");
    // Costs went up, so what is left over for spending went down.
    expect(change.deltaPerPayCents).toBeLessThan(0);
    expect(change.toPerPayCents - change.fromPerPayCents).toBe(change.deltaPerPayCents);
    const transfer = drifted.allocation.transfers.find((/** @type {any} */ t) => t.accountId === ID.unrecorded);
    expect(transfer.appliedPerPayCents).toBe(change.fromPerPayCents);
    expect(transfer.driftPerPayCents).toBe(change.deltaPerPayCents);

    // Recording it is the only way the list clears.
    const recorded = await record(ON);
    expect(recorded.bank.changes).toEqual([]);
    const cleared = await dashboardOn(ON);
    expect(cleared.bank).toMatchObject({ status: "recorded", changes: [] });
    expect(cleared.allocation.transfers.every((/** @type {any} */ t) => t.driftPerPayCents === 0)).toBe(true);
  });

  it("has no comparison to make until something is recorded", async () => {
    const dashboard = await dashboardOn(ON);

    expect(dashboard.bank).toMatchObject({ status: "not_recorded", changes: [] });
    expect(dashboard.allocation.applied.status).toBe("not_recorded");
    expect(dashboard.allocation.transfers.every((/** @type {any} */ t) => t.appliedPerPayCents === null)).toBe(true);
  });

  it("gives both figures and no difference across a change of pay cadence", async () => {
    await record(ON);
    // Same plan, now paid monthly: the record is fortnightly.
    await db.insert(paySchedules).values({
      id: MONTHLY_SCHEDULE,
      personId: ID.ada,
      anchorDate: "2026-01-02",
      cadence: "monthly",
      isPrimary: false,
    });
    await db.update(incomeVariants).set({ payScheduleId: MONTHLY_SCHEDULE }).where(eq(incomeVariants.id, ID.usual));

    const dashboard = await dashboardOn(ON);
    expect(dashboard.bank.status).toBe("cadence_changed");
    expect(dashboard.bank.changes.length).toBeGreaterThan(0);
    for (const c of dashboard.bank.changes) expect(c.deltaPerPayCents).toBeNull();
    expect(dashboard.bank).toMatchObject({ recordedPayCadence: "fortnightly", payCadence: "monthly" });
    // A record in another cadence is not compared transfer by transfer.
    expect(dashboard.allocation.transfers.every((/** @type {any} */ t) => t.driftPerPayCents === null)).toBe(true);
  });

  it("words the unapplied-changes warning without the jargon", async () => {
    await db.insert(allocationVersions).values({
      planId: ID.plan,
      version: 2,
      status: "draft",
      basedOnVersionId: ID.activeVersion,
    });
    const dashboard = await dashboardOn(ON);
    const warning = dashboard.warnings.find((/** @type {any} */ w) => w.code === "unapplied_draft");

    expect(warning.message).toContain("haven't been applied yet");
    expect(warning.message).not.toMatch(BANNED_WORDS);
  });
});

describe("what the household is told is coming up", () => {
  it("lists what a scheduled variant with a plan changes, against what is in force today", async () => {
    await scheduleLeaveFrom();
    const leave = await useLeavePlan();

    const dashboard = await dashboardOn(ON);
    const { upcoming } = dashboard;
    expect(upcoming).toMatchObject({
      startsOn: LEAVE_START,
      variant: { id: ID.leave, name: "Parental leave" },
      plan: { id: leave.id, name: "Leave plan" },
      payCadence: "fortnightly",
      alreadySet: false,
    });

    const then = await loadInForce(db, LEAVE_START);
    const thenMojo = then.allocation.result?.transfers.find((t) => t.accountId === ID.mojo);
    const nowMojo = dashboard.allocation.transfers.find((/** @type {any} */ t) => t.accountId === ID.mojo);
    const mojo = changeFor(upcoming.changes, ID.mojo);
    // Less pay, so the same share of it is less.
    expect(mojo).toEqual({
      accountId: ID.mojo,
      accountName: "Mojo",
      fromPerPayCents: nowMojo.perPayCents,
      toPerPayCents: thenMojo?.perPayCents,
      deltaPerPayCents: /** @type {number} */ (thenMojo?.perPayCents) - nowMojo.perPayCents,
    });
    expect(mojo.deltaPerPayCents).toBeLessThan(0);
    // The fixed amount doesn't move, and money that stays put isn't a bank order.
    expect(changeFor(upcoming.changes, ID.savings)).toBeUndefined();
    expect(changeFor(upcoming.changes, ID.everyday)).toBeUndefined();
  });

  it("compares with the bank record when there is one", async () => {
    await scheduleLeaveFrom();
    await useLeavePlan();
    await record(ON);
    // The bank was told today's figures, then a bill moved: the record is what
    // the next change is measured against, not today's recomputation.
    await db.update(bills).set({ baseAmountCents: 90_000 }).where(eq(bills.id, ID.power));
    await db.update(accounts).set({ isSpending: true }).where(eq(accounts.id, ID.unrecorded));

    const dashboard = await dashboardOn(ON);
    const recorded = await readBankRecord(db);
    const recordedMojo = recorded?.snapshot.transfers.find((t) => t.accountId === ID.mojo);
    const mojo = changeFor(dashboard.upcoming.changes, ID.mojo);

    expect(mojo.fromPerPayCents).toBe(recordedMojo?.perPayCents);
    expect(dashboard.upcoming.alreadySet).toBe(false);
  });

  it("says so when the variant has no plan in use", async () => {
    await scheduleLeaveFrom();

    const { upcoming } = await dashboardOn(ON);
    expect(upcoming).toMatchObject({
      startsOn: LEAVE_START,
      variant: { id: ID.leave, name: "Parental leave" },
      plan: null,
      alreadySet: false,
      changes: [],
    });
  });

  it("looks no further than 60 days ahead", async () => {
    await scheduleLeaveFrom(FAR_START);
    await useLeavePlan();
    expect(FAR_START > addDaysIso(ON, 60)).toBe(true);

    expect((await dashboardOn(ON)).upcoming).toBeNull();
    // Inside the window from a later day.
    expect((await dashboardOn(addDaysIso(FAR_START, -30))).upcoming?.startsOn).toBe(FAR_START);
  });

  it("is null when nothing changes, and a change into a gap is not a change", async () => {
    expect((await dashboardOn(ON)).upcoming).toBeNull();

    await db.delete(variantSchedule);
    await db.insert(variantSchedule).values({ variantId: ID.usual, startsOn: "2025-07-01", endsOn: LEAVE_START });
    expect((await dashboardOn(ON)).upcoming).toBeNull();
  });

  it("lists both figures with no difference when the variant's payday is monthly", async () => {
    await db.insert(paySchedules).values({
      id: MONTHLY_SCHEDULE,
      personId: ID.ben,
      anchorDate: "2026-01-01",
      cadence: "monthly",
      isPrimary: false,
    });
    await db.update(incomeVariants).set({ payScheduleId: MONTHLY_SCHEDULE }).where(eq(incomeVariants.id, ID.leave));
    await scheduleLeaveFrom();
    await useLeavePlan();

    const { upcoming } = await dashboardOn(ON);
    expect(upcoming.payCadence).toBe("monthly");
    const mojo = changeFor(upcoming.changes, ID.mojo);
    expect(mojo.fromPerPayCents).toBeGreaterThan(0);
    expect(mojo.toPerPayCents).toBeGreaterThan(0);
    expect(mojo.deltaPerPayCents).toBeNull();
    expect(upcoming.changes.every((/** @type {any} */ c) => c.deltaPerPayCents === null)).toBe(true);
  });

  it("is already set when the bank was told for that day, and says nothing is due today", async () => {
    await scheduleLeaveFrom();
    await useLeavePlan();
    await record(LEAVE_START);

    const dashboard = await dashboardOn(ON);
    expect(dashboard.bank).toMatchObject({ status: "set_ahead", changes: [] });
    expect(dashboard.upcoming).toMatchObject({ startsOn: LEAVE_START, alreadySet: true, changes: [] });
    // Today's figures read as not drifted: the record isn't in effect yet.
    expect(dashboard.allocation.transfers.every((/** @type {any} */ t) => t.driftPerPayCents === null)).toBe(true);
  });
});

describe("setting a future change at the bank while today's is outstanding", () => {
  it("still lists today's, and says the future one is set", async () => {
    await db.update(accounts).set({ isSpending: true }).where(eq(accounts.id, ID.savings));
    await record(ON);
    await db.update(bills).set({ baseAmountCents: 52_000 }).where(eq(bills.id, ID.power));
    await scheduleLeaveFrom();
    await useLeavePlan();
    expect((await dashboardOn(ON)).bank.changes.length).toBeGreaterThan(0);

    await record(LEAVE_START);
    const dashboard = await dashboardOn(ON);
    expect(dashboard.bank).toMatchObject({ status: "recorded", from: ON, aheadFrom: LEAVE_START });
    expect(dashboard.bank.changes.length).toBeGreaterThan(0);
    expect(dashboard.allocation.transfers.some((/** @type {any} */ t) => t.driftPerPayCents)).toBe(true);
    expect(dashboard.upcoming).toMatchObject({ alreadySet: true, changes: [] });

    // Catching up on today leaves the future one set.
    await record(ON);
    const after = await dashboardOn(ON);
    expect(after.bank.changes).toEqual([]);
    expect(after.upcoming.alreadySet).toBe(true);
  });

  it("is not called set when the change is moved to an earlier day than the bank was told", async () => {
    await record(ON);
    await scheduleLeaveFrom("2026-04-10");
    await useLeavePlan();
    await record("2026-04-10");
    await scheduleLeaveFrom(LEAVE_START);

    const { upcoming, bank } = await dashboardOn(ON);
    expect(upcoming).toMatchObject({ startsOn: LEAVE_START, alreadySet: false });
    expect(upcoming.changes.length).toBeGreaterThan(0);
    expect(bank.aheadFrom).toBe("2026-04-10");
  });
});

describe("on the day a scheduled variant starts", () => {
  it("brings its plan with it, with no action taken", async () => {
    await scheduleLeaveFrom();
    const leave = await useLeavePlan();
    await record(ON);

    const before = await dashboardOn(ON);
    expect(before.allocation.planId).toBe(ID.plan);

    const dashboard = await dashboardOn(LEAVE_START);
    expect(dashboard.variant.name).toBe("Parental leave");
    expect(dashboard.allocation).toMatchObject({ planId: leave.id, planName: "Leave plan", variantName: "Parental leave" });
    expect(dashboard.upcoming).toBeNull();
    // The bank still holds what it was told for Usual, and the list says what
    // has to change, from the record.
    expect(dashboard.bank.status).toBe("recorded");
    expect(changeFor(dashboard.bank.changes, ID.mojo).fromPerPayCents).toBe(
      before.allocation.transfers.find((/** @type {any} */ t) => t.accountId === ID.mojo).perPayCents,
    );
    // The cycle on the start date is the new variant's.
    expect(dashboard.cycle.cycleStart <= LEAVE_START).toBe(true);
  });

  it("agrees with the preview's now for the same day, to the cent", async () => {
    await scheduleLeaveFrom();
    const leave = await useLeavePlan();

    for (const [day, planId] of /** @type {const} */ ([
      [ON, ID.plan],
      [LEAVE_START, leave.id],
    ])) {
      const dashboard = await dashboardOn(day);
      const preview = await send("GET", `/allocation/preview?planId=${planId}&on=${day}&today=${day}`);

      expect(preview.now.plan.id).toBe(dashboard.allocation.planId);
      expect(withoutBank(dashboard.allocation.transfers)).toEqual(preview.now.result.transfers);
      expect(dashboard.allocation.stages).toEqual(preview.now.result.stages);
      expect(dashboard.allocation.resolvedLines).toEqual(preview.now.result.lines);
      expect(dashboard.allocation.lines).toEqual(preview.now.lines);
    }
  });
});

describe("the cycle across a change of payday", () => {
  it("ends the old cycle where the new payday starts, and steps on from there", async () => {
    // Usual is fortnightly (paydays 13 and 27 March, 10 April). Leave is paid
    // monthly from 1 April, so the cycle that holds 30 March ends on the 1st,
    // not on 10 April.
    await db.insert(paySchedules).values({
      id: MONTHLY_SCHEDULE,
      personId: ID.ben,
      anchorDate: LEAVE_START,
      cadence: "monthly",
      isPrimary: false,
    });
    await db.update(incomeVariants).set({ payScheduleId: MONTHLY_SCHEDULE }).where(eq(incomeVariants.id, ID.leave));
    await scheduleLeaveFrom();

    const dashboard = await dashboardOn("2026-03-30");
    expect(dashboard.cycle).toMatchObject({
      cycleStart: "2026-03-27",
      cycleEnd: LEAVE_START,
      nextOn: LEAVE_START,
      previousOn: "2026-03-26",
      payCadence: "fortnightly",
    });

    const next = await dashboardOn(LEAVE_START);
    expect(next.cycle).toMatchObject({ cycleStart: LEAVE_START, payCadence: "monthly" });
  });
});

describe("what the allocation payload gives the hero card", () => {
  it("lines up the breakdown, the flow lines and the leftover splits", async () => {
    await db.insert(settings).values({
      key: "leftoverSplits",
      value: [
        { label: "Fun", share: 50 },
        { label: "Holidays", share: 50 },
      ],
    });
    try {
      const { allocation } = await dashboardOn(ON);

      expect(allocation.variantName).toBe("Usual");
      expect(allocation.lines.map((/** @type {any} */ l) => l.id).slice(0, 2)).toEqual(["household:fixed", "household:essentials"]);
      expect(allocation.lines.at(-1).id).toBe("household:leftover");
      expect(allocation.resolvedLines.map((/** @type {any} */ r) => r.lineId)).toEqual(
        allocation.lines.map((/** @type {any} */ l) => l.id),
      );
      expect(allocation.breakdown.map((/** @type {any} */ b) => b.lineCount)).toEqual([2, 2, 1]);
      const [costs, , leftover] = allocation.breakdown;
      expect(costs.goalPct).toBe(50);
      expect(costs.goalGapPerMonthCents).toBe(costs.goalPerMonthCents - costs.perMonthCents);
      expect(leftover.goalPct).toBe(10);

      // The splits add back to the leftover, per month and per pay.
      const [fun, holidays] = allocation.leftoverSplits;
      expect(fun.label).toBe("Fun");
      expect(fun.perMonthCents + holidays.perMonthCents).toBe(leftover.perMonthCents);
      expect(fun.perPayCents + holidays.perPayCents).toBe(leftover.perPayCents);
    } finally {
      await db.delete(settings).where(eq(settings.key, "leftoverSplits"));
    }
  });
});
