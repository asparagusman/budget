import {
  accounts,
  allocationLines,
  allocationPlans,
  incomeLines,
  incomeVariants,
  paySchedules,
  settings,
  variantSchedule,
} from "@budget/schema";
import { and, eq, ne } from "drizzle-orm";
import { Hono } from "hono";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { loadAllocationContext, loadInForce, resolveActiveAllocation, variantGrossPerMonthCents } from "../lib/allocation.js";
import { compareWithBank, readBankRecord } from "../lib/bank.js";
import { todayIso } from "../lib/dates.js";
import { createTestDb } from "../test/db.js";
import { HOUSEHOLD_IDS as ID, ON, seedHousehold } from "../test/household.js";
import { createAllocationPlansRoutes } from "./allocation-plans.js";
import { createAllocationVersionsRoutes } from "./allocation-versions.js";
import { createAllocationRoutes } from "./allocation.js";

/** @import { Db } from "@budget/schema" */

// The preview, the bank record and the warnings the model adds. One database
// for the file; `afterEach` puts the household back to the seeded Usual plan in
// use with nothing recorded.

/** @type {Db} */
let db;
/** @type {() => Promise<void>} */
let close;
/** @type {import("hono").Hono} */
let app;

const LEAVE_START = "2026-04-01";
const CONTRACT = "10000000-0000-4000-8000-000000000207";
const CONTRACT_SCHEDULE = "10000000-0000-4000-8000-000000000011";

beforeAll(async () => {
  ({ db, close } = await createTestDb());
  await seedHousehold(db);
  app = new Hono()
    .route("/allocation-plans", createAllocationPlansRoutes({ db }))
    .route("/allocation-versions", createAllocationVersionsRoutes({ db }))
    .route("/allocation", createAllocationRoutes({ db }));
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 2, 13, 12, 0, 0));
});

afterAll(async () => {
  vi.useRealTimers();
  await close();
});

afterEach(async () => {
  await db.delete(allocationPlans).where(ne(allocationPlans.id, ID.plan));
  await db.update(allocationPlans).set({ isInUse: true, archivedAt: null }).where(eq(allocationPlans.id, ID.plan));
  await db.delete(allocationLines).where(eq(allocationLines.versionId, ID.activeVersion));
  await db.insert(allocationLines).values([
    { versionId: ID.activeVersion, stage: 2, label: "Mojo", basis: "pct_of_gross", value: 10, accountId: ID.mojo, sortOrder: 0 },
    { versionId: ID.activeVersion, stage: 2, label: "House deposit", basis: "fixed_amount", value: 80_000, accountId: ID.savings, sortOrder: 1 },
  ]);
  await db.delete(settings).where(eq(settings.key, "bankTransfers"));
  await db.delete(variantSchedule);
  await db.insert(variantSchedule).values({ variantId: ID.usual, startsOn: "2025-07-01", endsOn: null });
  await db.update(incomeVariants).set({ payScheduleId: null });
  await db.delete(incomeLines).where(eq(incomeLines.variantId, CONTRACT));
  await db.delete(incomeVariants).where(eq(incomeVariants.id, CONTRACT));
  await db.delete(paySchedules).where(eq(paySchedules.id, CONTRACT_SCHEDULE));
  await db.update(paySchedules).set({ cadence: "fortnightly" }).where(eq(paySchedules.id, ID.paySchedule));
  await db.update(accounts).set({ isSpending: false });
});

/**
 * @param {string} method
 * @param {string} path
 * @param {unknown} [json]
 * @returns {Promise<{ status: number, body: any }>}
 */
async function call(method, path, json) {
  const res = await app.request(path, {
    method,
    headers: { "content-type": "application/json" },
    body: json === undefined ? undefined : JSON.stringify(json),
  });
  return { status: res.status, body: await res.json() };
}

/**
 * @param {string} method
 * @param {string} path
 * @param {unknown} [json]
 * @returns {Promise<any>}
 */
async function send(method, path, json) {
  const { status, body } = await call(method, path, json);
  if (status >= 400) throw new Error(`${method} ${path} -> ${status}: ${JSON.stringify(body)}`);
  return body;
}

/**
 * @param {string} planId
 * @param {Record<string, string>} [query]
 */
const preview = (planId, query = {}) =>
  send("GET", `/allocation/preview?${new URLSearchParams({ planId, on: ON, ...query })}`);

/** @param {any} value */
const viaJson = (value) => JSON.parse(JSON.stringify(value));

/** @param {any} payload @param {string} accountId */
const transferTo = (payload, accountId) => payload.transfers.find((/** @type {any} */ t) => t.accountId === accountId);

/** @param {any} body @param {string} code */
const warningOf = (body, code) => body.warnings.find((/** @type {any} */ w) => w.code === code) ?? null;

async function scheduleLeaveFromApril() {
  await db.delete(variantSchedule);
  await db.insert(variantSchedule).values([
    { variantId: ID.usual, startsOn: "2025-07-01", endsOn: LEAVE_START },
    { variantId: ID.leave, startsOn: LEAVE_START, endsOn: null },
  ]);
}

describe("preview", () => {
  it("names the plan, the income it is on and what is in force today, in composed lines", async () => {
    const view = await preview(ID.plan);
    expect(view.plan).toEqual({
      id: ID.plan,
      name: "Usual plan",
      incomeVariantId: ID.usual,
      incomeVariantName: "Usual",
      isInUse: true,
    });
    expect(view.variant).toEqual({ id: ID.usual, name: "Usual" });
    expect(view.draft).toBeNull();
    expect(view.active.version.lines.map((/** @type {any} */ l) => l.label)).toEqual(["Mojo", "House deposit"]);

    expect(view.now.on).toBe(ON);
    expect(view.now.plan).toEqual({ id: ID.plan, name: "Usual plan" });
    expect(view.now.variant).toEqual({ id: ID.usual, name: "Usual" });
    expect(view.now.lines.map((/** @type {any} */ l) => l.id)).toEqual([
      "household:fixed",
      "household:essentials",
      view.now.lines[2].id,
      view.now.lines[3].id,
      "household:leftover",
    ]);
    // Household goals, not a plan's own.
    expect(view.inputs).toMatchObject({ costsGoalPct: 50, leftoverGoalPct: 10, variantId: ID.usual });
    expect(view.active.result.stages.find((/** @type {any} */ s) => s.stage === 1).goalPct).toBe(50);
    expect(view.active.result.stages.find((/** @type {any} */ s) => s.stage === 3).goalPct).toBe(10);
  });

  it("has `now` equal to the dashboard's resolveActiveAllocation for today, whatever date is previewed", async () => {
    const today = todayIso();
    expect(today).toBe(ON);
    const context = await loadAllocationContext(db, today);
    const inForce = await resolveActiveAllocation(db, context);

    for (const query of /** @type {Record<string, string>[]} */ ([{}, { on: "2026-06-26" }])) {
      const view = await preview(ID.plan, query);
      expect(view.now.on).toBe(today);
      expect(view.now.result).toEqual(viaJson(inForce.result));
      expect(view.now.lines).toEqual(viaJson(inForce.lines));
      expect(view.now.inputs.grossPerMonthCents).toBe(inForce.grossPerMonthCents);
    }

    // And previewing a plan that is not in use doesn't change what is in force.
    const copy = await send("POST", "/allocation-plans", { name: "Leave", incomeVariantId: ID.leave, copyFromPlanId: ID.plan });
    const other = await preview(copy.plan.id);
    expect(other.plan.isInUse).toBe(false);
    expect(other.now.plan.id).toBe(ID.plan);
    expect(other.now.result).toEqual(viaJson(inForce.result));
  });

  it("previews a plan on a variant that isn't scheduled, on that variant's own income and payday", async () => {
    await db.insert(incomeVariants).values({ id: CONTRACT, name: "Contract", sortOrder: 2 });
    await db.insert(incomeLines).values({ variantId: CONTRACT, personId: ID.ada, amountCents: 150_000, cadence: "fortnightly", sortOrder: 0 });
    const own = await variantGrossPerMonthCents(db, CONTRACT);
    const usual = await variantGrossPerMonthCents(db, ID.usual);
    expect(own).not.toBe(usual);

    const view = await preview(ID.plan, { variantId: CONTRACT });
    expect(view.variant).toEqual({ id: CONTRACT, name: "Contract" });
    expect(view.plan.incomeVariantId).toBe(ID.usual);
    expect(view.inputs).toMatchObject({ grossPerMonthCents: own, variantId: CONTRACT, resolvedVariantId: ID.usual });
    expect(view.active.result.transfers.reduce((/** @type {number} */ sum, /** @type {any} */ t) => sum + t.perMonthCents, 0)).toBe(own);
    // What is in force today is still the Usual income.
    expect(view.now.inputs.grossPerMonthCents).toBe(usual);

    // On its own monthly payday: a different cadence, so no diff against a
    // fortnightly recomputation, and "now" stays fortnightly.
    await db.insert(paySchedules).values({
      id: CONTRACT_SCHEDULE,
      personId: ID.ben,
      anchorDate: "2026-01-31",
      cadence: "monthly",
      isPrimary: false,
    });
    await db.update(incomeVariants).set({ payScheduleId: CONTRACT_SCHEDULE }).where(eq(incomeVariants.id, CONTRACT));
    const monthly = await preview(ID.plan, { variantId: CONTRACT });
    expect(monthly.inputs.payCadence).toBe("monthly");
    expect(monthly.now.inputs.payCadence).toBe("fortnightly");
    expect(monthly.current.source).toBe("recomputed");
    expect(monthly.diff).toBeNull();

    const missing = await call("GET", `/allocation/preview?planId=${ID.plan}&on=${ON}&variantId=10000000-0000-4000-8000-0000000009ee`);
    expect(missing.status).toBe(404);
  });

  it("reads Current from the one bank record, whichever plan is previewed", async () => {
    const before = await preview(ID.plan);
    expect(before.current).toMatchObject({ source: "recomputed", reason: "not_recorded", applied: null });
    expect(before.current.transfers.map((/** @type {any} */ t) => t.accountId).sort()).toEqual(
      before.now.result.transfers.map((/** @type {any} */ t) => t.accountId).sort(),
    );

    await send("POST", "/allocation/bank", { on: ON });
    const recorded = await preview(ID.plan);
    expect(recorded.current).toMatchObject({ source: "applied", reason: null });
    expect(recorded.current.applied.computedOn).toBe(ON);
    expect(recorded.diff.every((/** @type {any} */ d) => d.deltaPerPayCents === 0)).toBe(true);

    const copy = await send("POST", "/allocation-plans", { name: "Leave", incomeVariantId: ID.leave, copyFromPlanId: ID.plan });
    const other = await preview(copy.plan.id);
    expect(other.current.applied).toEqual(recorded.current.applied);
  });

  it("keeps a record in another cadence, and compares nothing across it", async () => {
    await send("POST", "/allocation/bank", { on: ON });
    await db.update(paySchedules).set({ cadence: "monthly" }).where(eq(paySchedules.id, ID.paySchedule));

    const view = await preview(ID.plan);
    expect(view.current).toMatchObject({ source: "recomputed", reason: "cadence_changed" });
    expect(view.current.applied.payCadence).toBe("fortnightly");
    expect(view.diff).toBeNull();
  });

  it("diffs a draft against the bank, not against itself", async () => {
    await send("POST", "/allocation/bank", { on: ON });
    const { draft } = await send("POST", `/allocation-plans/${ID.plan}/draft`);
    await send("PUT", `/allocation-versions/${draft.id}/lines`, { baseRevision: 0,
      lines: [
        { label: "Mojo", basis: "pct_of_gross", value: 12, accountId: ID.mojo, sortOrder: 0 },
        { label: "House deposit", basis: "fixed_amount", value: 80_000, accountId: ID.savings, sortOrder: 1 },
      ],
    });
    const view = await preview(ID.plan);
    const mojo = view.diff.find((/** @type {any} */ d) => d.accountId === ID.mojo);
    expect(mojo.deltaPerPayCents).toBeGreaterThan(0);
    expect(view.diff.find((/** @type {any} */ d) => d.accountId === ID.savings).deltaPerPayCents).toBe(0);
  });
});

describe("the bank record", () => {
  it("records what is in force, before and after a switch, and reads as set ahead until then", async () => {
    await scheduleLeaveFromApril();
    const leave = await send("POST", "/allocation-plans", { name: "Leave", incomeVariantId: ID.leave, copyFromPlanId: ID.plan });
    await send("POST", `/allocation-plans/${leave.plan.id}/use`, { on: ON });

    const first = await send("POST", "/allocation/bank", { on: ON });
    expect(first.bank).toMatchObject({ status: "recorded", from: ON, changes: [] });
    expect(first.record).toMatchObject({ planId: ID.plan, from: ON });
    const usualRecord = await readBankRecord(db);
    expect(usualRecord?.snapshot.transfers.length).toBeGreaterThan(0);

    // The leave variant's income is different, so on its start the bank holds
    // the wrong orders: that is what the dashboard lists.
    const atStart = await loadInForce(db, LEAVE_START);
    expect(atStart.allocation.plan?.id).toBe(leave.plan.id);
    const changes = compareWithBank({
      record: usualRecord,
      live: /** @type {any} */ (atStart.allocation.result),
      payCadence: atStart.context.payCadence,
      on: /** @type {any} */ (LEAVE_START),
      nameOf: () => "",
    });
    expect(changes.status).toBe("recorded");
    expect(changes.changes.length).toBeGreaterThan(0);

    // Set at the bank for the start date.
    const second = await send("POST", "/allocation/bank", { on: LEAVE_START });
    expect(second.bank).toMatchObject({ status: "recorded", from: LEAVE_START, changes: [] });
    expect(second.record.planId).toBe(leave.plan.id);
    const record = await readBankRecord(db);
    expect(record).toMatchObject({ planId: leave.plan.id, from: LEAVE_START });

    // What the bank has until then is still known, and the later amounts are
    // said beside it: neither statement erased the other.
    const today = await loadInForce(db, ON);
    const ahead = compareWithBank({
      record,
      live: /** @type {any} */ (today.allocation.result),
      payCadence: today.context.payCadence,
      on: ON,
      nameOf: () => "",
    });
    expect(ahead).toMatchObject({ status: "recorded", from: ON, aheadFrom: LEAVE_START, changes: [] });
    // The preview compares each day with what the bank will have on it.
    expect((await preview(ID.plan)).current).toMatchObject({ source: "applied" });
    const atLeave = await send("GET", `/allocation/preview?planId=${leave.plan.id}&on=${LEAVE_START}&today=${ON}`);
    expect(atLeave.diff.every((/** @type {any} */ d) => d.deltaPerPayCents === 0)).toBe(true);

    // The leave version had never been recorded; it now holds its amounts.
    const leaveVersion = await db.query.allocationVersions.findFirst({
      where: (v, { and: andCol, eq: eqCol }) => andCol(eqCol(v.planId, leave.plan.id), eqCol(v.status, "active")),
    });
    expect(leaveVersion?.appliedSnapshot).not.toBeNull();
  });

  it("refuses with 400 when nothing is in force that day", async () => {
    await send("DELETE", `/allocation-plans/${ID.plan}`);
    const refused = await call("POST", "/allocation/bank", { on: ON });
    expect(refused.status).toBe(400);
    expect(refused.body.error.code).toBe("nothing_in_force");
    expect(await readBankRecord(db)).toBeNull();
  });

  it("refuses when several variants have a plan in use and the schedule says none is running", async () => {
    const leave = await send("POST", "/allocation-plans", { name: "Leave", incomeVariantId: ID.leave, copyFromPlanId: ID.plan });
    await send("POST", `/allocation-plans/${leave.plan.id}/use`, { on: ON });
    // Before the schedule begins nothing is scheduled: two plans, no answer.
    const refused = await call("POST", "/allocation/bank", { on: "2020-01-01" });
    expect(refused.status).toBe(400);
    const context = await loadAllocationContext(db, /** @type {any} */ ("2020-01-01"));
    expect((await resolveActiveAllocation(db, context)).warning?.code).toBe("ambiguous_active_allocation");
  });

  it("says which variant has no plan in use", async () => {
    await scheduleLeaveFromApril();
    const context = await loadAllocationContext(db, /** @type {any} */ (LEAVE_START));
    const resolved = await resolveActiveAllocation(db, context);
    expect(resolved.plan).toBeNull();
    expect(resolved.warning?.code).toBe("no_plan_for_variant");
    expect(resolved.warning?.message).toContain("Parental leave");
  });
});

describe("what the model ignores and what it assumes", () => {
  it("warns about an old line that sent money elsewhere, and still ignores it", async () => {
    // Old rows that still point where today's model sends the money are fine.
    await db.insert(allocationLines).values([
      { versionId: ID.activeVersion, stage: 1, label: "Bills", basis: "from_fixed_costs", accountId: ID.everyday, sortOrder: 5 },
      { versionId: ID.activeVersion, stage: 3, label: "Spending", basis: "sweep", value: 1, accountId: ID.everyday, sortOrder: 6 },
    ]);
    expect(warningOf(await preview(ID.plan), "ignored_lines")).toBeNull();

    await db.insert(allocationLines).values([
      { versionId: ID.activeVersion, stage: 3, label: "Investing", basis: "sweep", value: 1, accountId: ID.unrecorded, sortOrder: 7 },
      { versionId: ID.activeVersion, stage: 1, label: "Odd cost", basis: "pct_of_gross", value: 5, accountId: ID.mojo, sortOrder: 8 },
    ]);
    const view = await preview(ID.plan);
    const ignored = warningOf(view, "ignored_lines");
    expect(ignored.message).toContain('"Investing" (to Shares)');
    expect(ignored.message).toContain('"Odd cost" (to Mojo)');
    expect(ignored.message).not.toContain("Bills");
    expect(ignored.message).not.toContain('"Spending"');

    // The dashboard's call carries it too, and no money goes to Shares.
    const context = await loadAllocationContext(db, /** @type {any} */ (ON));
    const resolved = await resolveActiveAllocation(db, context);
    expect(resolved.warning?.code).toBe("ignored_lines");
    expect(transferTo(view.active.result, ID.unrecorded)).toBeUndefined();
    expect(view.active.version.lines.map((/** @type {any} */ l) => l.label)).toEqual(["Mojo", "House deposit"]);

    // Money that used to stay where the pay lands, and now moves, is said too:
    // no essentials line, and leftover lines that took only part of the rest.
    await db.update(accounts).set({ isSpending: true }).where(eq(accounts.id, ID.savings));
    await db.delete(allocationLines).where(and(eq(allocationLines.versionId, ID.activeVersion), ne(allocationLines.stage, 2)));
    await db.insert(allocationLines).values([
      { versionId: ID.activeVersion, stage: 3, label: "Fun", basis: "pct_of_remaining", value: 40, accountId: ID.savings, sortOrder: 9 },
    ]);
    const part = warningOf(await preview(ID.plan), "ignored_lines");
    expect(part.message).toContain("the essentials and some of the leftover");
    expect(part.message).not.toContain("Fun");
    await db.update(allocationLines).set({ value: 100 }).where(eq(allocationLines.label, "Fun"));
    await db.insert(allocationLines).values([
      { versionId: ID.activeVersion, stage: 1, label: "Food", basis: "from_variable_essentials", accountId: ID.savings, sortOrder: 4 },
    ]);
    expect(warningOf(await preview(ID.plan), "ignored_lines")).toBeNull();
    await db.delete(allocationLines).where(eq(allocationLines.label, "Food"));

    // A plan that isn't in use isn't warned about.
    await db.update(allocationPlans).set({ isInUse: false }).where(eq(allocationPlans.id, ID.plan));
    expect(warningOf(await preview(ID.plan), "ignored_lines")).toBeNull();
  });

  it("keeps essentials and leftover in the landing account, with a warning, when no account is for spending", async () => {
    const view = await preview(ID.plan);
    expect(warningOf(view, "no_spending_account")).not.toBeNull();
    expect(view.inputs.spendingAccountId).toBeNull();

    const landing = transferTo(view.active.result, ID.everyday);
    expect(landing.isNoOp).toBe(true);
    expect(landing.lineIds).toEqual(["household:fixed", "household:essentials", "household:leftover"]);
    expect(view.active.result.transfers.map((/** @type {any} */ t) => t.accountId).sort()).toEqual(
      [ID.everyday, ID.mojo, ID.savings].sort(),
    );

    // Flag one and the same money moves there, and the warning goes.
    await db.update(accounts).set({ isSpending: true }).where(eq(accounts.id, ID.unrecorded));
    const flagged = await preview(ID.plan);
    expect(warningOf(flagged, "no_spending_account")).toBeNull();
    expect(flagged.inputs.spendingAccountId).toBe(ID.unrecorded);
    expect(transferTo(flagged.active.result, ID.unrecorded).lineIds).toEqual(["household:essentials", "household:leftover"]);
    expect(transferTo(flagged.active.result, ID.everyday).lineIds).toEqual(["household:fixed"]);
    expect(transferTo(flagged.active.result, ID.unrecorded).perMonthCents).toBeGreaterThan(0);
  });
});
