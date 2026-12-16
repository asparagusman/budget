import {
  addDaysIso,
  equivalent,
  projectPaydays,
  projectPaydaysAcross,
  resolveCycle,
} from "@budget/engine";
import { incomeVariants, paySchedules, variableActuals, variantSchedule } from "@budget/schema";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { payScheduleForVariant, payScheduleOn } from "../lib/income.js";
import { createTestDb } from "../test/db.js";
import { HOUSEHOLD_IDS, seedHousehold } from "../test/household.js";
import { createFixedCostsRoutes } from "./fixed-costs.js";
import { createIncomeRoutes } from "./income.js";
import { createIncomeVariantsRoutes } from "./income-variants.js";
import { createPaySchedulesRoutes } from "./pay-schedules.js";
import { createVariableActualsRoutes } from "./variable-actuals.js";
import { createVariableCostsRoutes } from "./variable-costs.js";
import { createVariantScheduleRoutes } from "./variant-schedule.js";

/** @import { Db } from "@budget/schema" */
/** @import { PaySchedule } from "@budget/engine" */

const USUAL = HOUSEHOLD_IDS.usual;
const LEAVE = HOUSEHOLD_IDS.leave;
// The household's primary payday: fortnightly from Friday 2026-01-02, so
// 2026-12-18 and 2027-01-01 are paydays.
const PRIMARY = /** @type {PaySchedule} */ ({ anchorDate: "2026-01-02", cadence: "fortnightly" });
const CHANGE = "2026-12-30";

/**
 * Every route this suite touches, mounted where src/index.js mounts them and
 * with no auth middleware, as the other read-app suites do.
 *
 * @param {Db} db
 */
function createApp(db) {
  return new Hono()
    .route("/income", createIncomeRoutes({ db }))
    .route("/income-variants", createIncomeVariantsRoutes({ db }))
    .route("/variant-schedule", createVariantScheduleRoutes({ db }))
    .route("/pay-schedules", createPaySchedulesRoutes({ db }))
    .route("/fixed-costs", createFixedCostsRoutes({ db }))
    .route("/variable-costs", createVariableCostsRoutes({ db }))
    .route("/variable-actuals", createVariableActualsRoutes({ db }));
}

/**
 * @param {Hono} app
 * @param {string} method
 * @param {string} path
 * @param {unknown} [body]
 * @returns {Promise<{ status: number, body: any }>}
 */
async function call(app, method, path, body) {
  const res = await app.request(path, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

/**
 * The stored schedule, as plain [variant, start, end] triples, oldest first.
 *
 * @param {Db} db
 */
async function scheduleRows(db) {
  const rows = await db.query.variantSchedule.findMany({ orderBy: (s, { asc }) => [asc(s.startsOn), asc(s.id)] });
  return rows.map((r) => [r.variantId === USUAL ? "usual" : r.variantId === LEAVE ? "leave" : "other", r.startsOn, r.endsOn]);
}

/** @param {Db} db */
async function auditCount(db) {
  return (await db.query.auditLog.findMany({})).length;
}

/**
 * A second pay schedule for the household's own person.
 *
 * @param {Db} db
 * @param {"monthly" | "fortnightly"} cadence
 * @param {string} anchorDate
 */
async function addPaySchedule(db, cadence, anchorDate) {
  const [row] = await db
    .insert(paySchedules)
    .values({ personId: HOUSEHOLD_IDS.ada, anchorDate, cadence, isPrimary: false })
    .returning();
  return /** @type {NonNullable<typeof row>} */ (row);
}

describe("paydays and the income schedule", () => {
  /** @type {Db} */
  let db;
  /** @type {() => Promise<void>} */
  let close;
  /** @type {Hono} */
  let app;

  beforeEach(async () => {
    ({ db, close } = await createTestDb());
    await seedHousehold(db);
    app = createApp(db);
  });

  afterEach(async () => {
    await close();
  });

  /**
   * Usual until CHANGE, then Parental leave open-ended, as a household that has
   * scheduled the switch would have.
   */
  async function handover() {
    await db.delete(variantSchedule);
    await db.insert(variantSchedule).values([
      { variantId: USUAL, startsOn: "2025-07-01", endsOn: CHANGE },
      { variantId: LEAVE, startsOn: CHANGE, endsOn: null },
    ]);
  }

  describe("with no variant on a payday of its own", () => {
    it("has one unbounded segment: the primary", async () => {
      const { body } = await call(app, "GET", "/pay-schedules/segments");
      expect(body.segments).toEqual([{ from: null, to: null, schedule: PRIMARY }]);
    });

    it("keeps every cycle boundary exactly what resolveCycle says", async () => {
      for (const on of ["2026-03-13", "2026-03-12", "2026-06-30", "2026-12-31", "2027-02-10"]) {
        const { body } = await call(app, "GET", `/variable-costs/cycles?periods=12&on=${on}`);
        let expected = resolveCycle(PRIMARY, on);
        for (const cycle of body.cycles) {
          expect([cycle.cycleStart, cycle.cycleEnd]).toEqual([expected.cycleStart, expected.cycleEnd]);
          expected = resolveCycle(PRIMARY, addDaysIso(expected.cycleStart, -1));
        }
        expect(body.cycles).toHaveLength(12);
      }
    });

    it("draws the balance curve's paydays from the primary, as before", async () => {
      const window = { from: "2026-03-13", to: "2027-03-13" };
      const { body } = await call(app, "GET", `/fixed-costs/balance-curve?from=${window.from}&to=${window.to}`);
      const drawn = body.points.filter((/** @type {any} */ p) => p.event === "payday").map((/** @type {any} */ p) => p.date);
      expect(drawn).toEqual(projectPaydays(PRIMARY, window));
    });

    it("keeps the per-pay figures in the household's cadence", async () => {
      const { body } = await call(app, "GET", "/fixed-costs/summary?from=2026-03-13&to=2027-03-13");
      expect(body.contribution.perPayCents).not.toBeNull();
      expect(body.warnings.map((/** @type {any} */ w) => w.code)).not.toContain("no_primary_pay_schedule");
    });

    it("lists variants as before, with the new fields and hasPrimaryPaySchedule", async () => {
      const { body } = await call(app, "GET", "/income-variants");
      expect(body.hasPrimaryPaySchedule).toBe(true);
      const usual = body.variants.find((/** @type {any} */ v) => v.id === USUAL);
      expect(usual.payScheduleId).toBeNull();
      expect(usual.payCadence).toBe("fortnightly");
      expect(usual.totals.totalCents.perPay).toBe(
        equivalent(300_000, "fortnightly", "fortnightly") +
          equivalent(220_000, "fortnightly", "fortnightly") +
          equivalent(60_000, "quarterly", "fortnightly"),
      );
    });

    it("answers payScheduleOn and payScheduleForVariant with the primary", async () => {
      expect(await payScheduleOn(db, "2026-05-01")).toEqual(PRIMARY);
      expect(await payScheduleForVariant(db, LEAVE)).toEqual(PRIMARY);
    });
  });

  describe("adding to the schedule", () => {
    it("ends the open-ended entry the day a future variant starts", async () => {
      const { status, body } = await call(app, "POST", "/variant-schedule", { variantId: LEAVE, startsOn: CHANGE });
      expect(status).toBe(201);
      expect(body.scheduleEntry).toMatchObject({ variantId: LEAVE, startsOn: CHANGE, endsOn: null });
      expect(body.updated).toHaveLength(1);
      expect(body.updated[0]).toMatchObject({ variantId: USUAL, endsOn: CHANGE });
      expect(body.created).toEqual([]);
      expect(await scheduleRows(db)).toEqual([
        ["usual", "2025-07-01", CHANGE],
        ["leave", CHANGE, null],
      ]);
    });

    it("brings the old variant back after a temporary one", async () => {
      const { status, body } = await call(app, "POST", "/variant-schedule", {
        variantId: LEAVE,
        startsOn: CHANGE,
        endsOn: "2027-01-13",
      });
      expect(status).toBe(201);
      expect(body.created).toHaveLength(1);
      expect(body.created[0]).toMatchObject({ variantId: USUAL, startsOn: "2027-01-13", endsOn: null });
      expect(await scheduleRows(db)).toEqual([
        ["usual", "2025-07-01", CHANGE],
        ["leave", CHANGE, "2027-01-13"],
        ["usual", "2027-01-13", null],
      ]);
    });

    it("writes an audit row for every entry it changed, not just the one asked for", async () => {
      await call(app, "POST", "/variant-schedule", { variantId: LEAVE, startsOn: CHANGE, endsOn: "2027-01-13" });
      const rows = await db.query.auditLog.findMany({});
      const byAction = rows.map((r) => r.action).sort();
      // The new entry, the shortened one, and the continuation.
      expect(byAction).toEqual(["variant_schedule.create", "variant_schedule.create", "variant_schedule.update"]);
      const shortened = rows.find((r) => r.action === "variant_schedule.update");
      expect(shortened?.metadata).toMatchObject({ from: { endsOn: null }, to: { endsOn: CHANGE } });
    });

    it("refuses an end that isn't after the start, plainly", async () => {
      const { status, body } = await call(app, "POST", "/variant-schedule", {
        variantId: LEAVE,
        startsOn: CHANGE,
        endsOn: CHANGE,
      });
      expect(status).toBe(400);
      expect(body.error.message).toBe("The end date must be after the start date.");
      expect(await scheduleRows(db)).toEqual([["usual", "2025-07-01", null]]);
    });

    it("answers an unknown variant with 404", async () => {
      const { status } = await call(app, "POST", "/variant-schedule", {
        variantId: "10000000-0000-4000-8000-0000000009ff",
        startsOn: CHANGE,
      });
      expect(status).toBe(404);
    });

    describe("conflicts", () => {
      beforeEach(handover);

      it("same day: names the entry that already starts then", async () => {
        const { status, body } = await call(app, "POST", "/variant-schedule", { variantId: USUAL, startsOn: CHANGE });
        expect(status).toBe(409);
        expect(body.error.code).toBe("schedule_conflict");
        expect(body.error.message).toBe("Parental leave already starts on 30 Dec 2026. Change or remove that entry first.");
        expect(body.conflicts[0]).toMatchObject({ reason: "same_day", variantName: "Parental leave" });
      });

      it("starts within: an entry starts inside the range given", async () => {
        const { status, body } = await call(app, "POST", "/variant-schedule", {
          variantId: LEAVE,
          startsOn: "2026-12-01",
          endsOn: "2027-01-13",
        });
        expect(status).toBe(409);
        expect(body.error.message).toBe(
          "Parental leave already starts on 30 Dec 2026, inside that range. Change or remove that entry first.",
        );
        expect(body.conflicts[0].reason).toBe("starts_within");
      });

      it("already running: the same variant is already on that day", async () => {
        const { status, body } = await call(app, "POST", "/variant-schedule", { variantId: USUAL, startsOn: "2026-08-05" });
        expect(status).toBe(409);
        expect(body.error.message).toBe("Usual is already running on 5 Aug 2026.");
        expect(body.conflicts[0].reason).toBe("already_running");
      });

      it("a failed add changes nothing: no entries, no audit rows", async () => {
        const rowsBefore = await scheduleRows(db);
        const auditBefore = await auditCount(db);
        for (const attempt of [
          { variantId: USUAL, startsOn: CHANGE },
          { variantId: USUAL, startsOn: "2026-08-05" },
        ]) {
          expect((await call(app, "POST", "/variant-schedule", attempt)).status).toBe(409);
        }
        expect(await scheduleRows(db)).toEqual(rowsBefore);
        expect(await auditCount(db)).toBe(auditBefore);
      });
    });
  });

  describe("moving and deleting", () => {
    beforeEach(handover);

    it("keeps the handover joined when the later entry moves", async () => {
      const leave = await db.query.variantSchedule.findFirst({ where: (s, { eq: eqCol }) => eqCol(s.variantId, LEAVE) });
      const { status, body } = await call(app, "PATCH", `/variant-schedule/${leave?.id}`, { startsOn: "2027-01-13" });
      expect(status).toBe(200);
      expect(body.scheduleEntry).toMatchObject({ startsOn: "2027-01-13" });
      expect(body.updated[0]).toMatchObject({ variantId: USUAL, endsOn: "2027-01-13" });
      expect(await scheduleRows(db)).toEqual([
        ["usual", "2025-07-01", "2027-01-13"],
        ["leave", "2027-01-13", null],
      ]);
      // The shortened-then-lengthened entry is in the audit log too.
      const rows = await db.query.auditLog.findMany({});
      expect(rows.filter((r) => r.action === "variant_schedule.update")).toHaveLength(2);
    });

    it("answers a move that crosses another entry with a conflict and changes nothing", async () => {
      await db.insert(variantSchedule).values([
        { variantId: USUAL, startsOn: "2027-03-03", endsOn: "2027-03-20" },
        { variantId: LEAVE, startsOn: "2027-03-20", endsOn: null },
      ]);
      await db.update(variantSchedule).set({ endsOn: "2027-03-03" }).where(eq(variantSchedule.startsOn, CHANGE));
      const before = await scheduleRows(db);
      const leave = await db.query.variantSchedule.findFirst({ where: (s, { eq: eqCol }) => eqCol(s.startsOn, CHANGE) });
      const { status, body } = await call(app, "PATCH", `/variant-schedule/${leave?.id}`, {
        startsOn: CHANGE,
        endsOn: "2027-04-07",
      });
      expect(status).toBe(409);
      expect(body.error.message).toContain("already starts on 3 Mar 2027");
      expect(await scheduleRows(db)).toEqual(before);
    });

    it("carries the next entry along when a temporary one is stretched", async () => {
      await db.insert(variantSchedule).values({ variantId: USUAL, startsOn: "2027-03-03", endsOn: null });
      await db.update(variantSchedule).set({ endsOn: "2027-03-03" }).where(eq(variantSchedule.startsOn, CHANGE));
      const leave = await db.query.variantSchedule.findFirst({ where: (s, { eq: eqCol }) => eqCol(s.startsOn, CHANGE) });
      const { status } = await call(app, "PATCH", `/variant-schedule/${leave?.id}`, { endsOn: "2027-02-10" });
      expect(status).toBe(200);
      expect(await scheduleRows(db)).toEqual([
        ["usual", "2025-07-01", CHANGE],
        ["leave", CHANGE, "2027-02-10"],
        ["usual", "2027-02-10", null],
      ]);
    });

    it("refuses a move whose end isn't after its start", async () => {
      const leave = await db.query.variantSchedule.findFirst({ where: (s, { eq: eqCol }) => eqCol(s.variantId, LEAVE) });
      const { status, body } = await call(app, "PATCH", `/variant-schedule/${leave?.id}`, { endsOn: "2026-12-01" });
      expect(status).toBe(400);
      expect(body.error.message).toBe("The end date must be after the start date.");
    });

    it("lets the previous entry carry on when one is deleted", async () => {
      const leave = await db.query.variantSchedule.findFirst({ where: (s, { eq: eqCol }) => eqCol(s.variantId, LEAVE) });
      const { status, body } = await call(app, "DELETE", `/variant-schedule/${leave?.id}`);
      expect(status).toBe(200);
      expect(body.ok).toBe(true);
      expect(body.deleted).toEqual([leave?.id]);
      expect(await scheduleRows(db)).toEqual([["usual", "2025-07-01", null]]);
      const rows = await db.query.auditLog.findMany({});
      expect(rows.map((r) => r.action).sort()).toEqual(["variant_schedule.delete", "variant_schedule.update"]);
    });

    it("answers an unknown entry with 404 before touching anything", async () => {
      const id = "10000000-0000-4000-8000-0000000009aa";
      expect((await call(app, "PATCH", `/variant-schedule/${id}`, { startsOn: CHANGE })).status).toBe(404);
      expect((await call(app, "DELETE", `/variant-schedule/${id}`)).status).toBe(404);
    });

    it("moves nothing for a PATCH of notes alone, or of the stored dates, even over an existing overlap", async () => {
      // Overlapping data the operator didn't make now: two open entries.
      await db.delete(variantSchedule);
      await db.insert(variantSchedule).values([
        { variantId: USUAL, startsOn: "2025-07-01", endsOn: null },
        { variantId: LEAVE, startsOn: CHANGE, endsOn: null },
      ]);
      const before = await scheduleRows(db);
      const leave = await db.query.variantSchedule.findFirst({ where: (s, { eq: eqCol }) => eqCol(s.variantId, LEAVE) });

      const notes = await call(app, "PATCH", `/variant-schedule/${leave?.id}`, { notes: "Starts after the baby" });
      expect(notes.status).toBe(200);
      expect(notes.body.scheduleEntry.notes).toBe("Starts after the baby");
      expect(notes.body.updated).toEqual([]);

      const same = await call(app, "PATCH", `/variant-schedule/${leave?.id}`, { startsOn: CHANGE, endsOn: null });
      expect(same.status).toBe(200);
      expect(same.body.updated).toEqual([]);

      expect(await scheduleRows(db)).toEqual(before);
    });
  });

  describe("a variant on its own monthly payday", () => {
    /** @type {string} */
    let monthlyId;

    beforeEach(async () => {
      monthlyId = (await addPaySchedule(db, "monthly", "2027-01-15")).id;
      const patched = await call(app, "PATCH", `/income-variants/${LEAVE}`, { payScheduleId: monthlyId });
      expect(patched.status).toBe(200);
    });

    it("gives it monthly per-pay totals, and the others keep the household's", async () => {
      const { body } = await call(app, "GET", "/income-variants");
      const leave = body.variants.find((/** @type {any} */ v) => v.id === LEAVE);
      const usual = body.variants.find((/** @type {any} */ v) => v.id === USUAL);
      expect(leave.payScheduleId).toBe(monthlyId);
      expect(leave.payCadence).toBe("monthly");
      expect(leave.totals.totalCents.perPay).toBe(leave.totals.totalCents.perMonth);
      expect(usual.payCadence).toBe("fortnightly");
      expect(usual.totals.totalCents.perPay).not.toBe(usual.totals.totalCents.perMonth);
      expect(body.hasPrimaryPaySchedule).toBe(true);
    });

    it("is agreed with by income/resolve on a day it is scheduled", async () => {
      await handover();
      const list = await call(app, "GET", "/income-variants");
      const resolved = await call(app, "GET", "/income/resolve?on=2027-01-20");
      expect(resolved.body.variantId).toBe(LEAVE);
      expect(resolved.body.variant.payCadence).toBe("monthly");
      expect(resolved.body.variant.totals).toEqual(list.body.variants.find((/** @type {any} */ v) => v.id === LEAVE).totals);
    });

    it("is refused for a pay schedule that doesn't exist or is archived", async () => {
      const missing = await call(app, "PATCH", `/income-variants/${USUAL}`, {
        payScheduleId: "10000000-0000-4000-8000-0000000009bb",
      });
      expect(missing.status).toBe(404);
      const spare = await addPaySchedule(db, "fortnightly", "2026-01-09");
      await db.update(paySchedules).set({ archivedAt: new Date() }).where(eq(paySchedules.id, spare.id));
      expect((await call(app, "PATCH", `/income-variants/${USUAL}`, { payScheduleId: spare.id })).status).toBe(404);
      expect((await call(app, "POST", "/income-variants", { name: "New", payScheduleId: spare.id })).status).toBe(404);
    });

    it("is copied by Duplicate", async () => {
      const { status, body } = await call(app, "POST", `/income-variants/${LEAVE}/duplicate`);
      expect(status).toBe(201);
      expect(body.variant.payScheduleId).toBe(monthlyId);
      expect(body.variant.payCadence).toBe("monthly");
    });

    it("can't have its pay schedule archived while it is live", async () => {
      const refused = await call(app, "DELETE", `/pay-schedules/${monthlyId}`);
      expect(refused.status).toBe(400);
      expect(refused.body.error.code).toBe("referenced");
      expect(refused.body.error.message).toContain("Parental leave");
      expect((await db.query.paySchedules.findFirst({ where: (p, { eq: eqCol }) => eqCol(p.id, monthlyId) }))?.archivedAt).toBeNull();

      // Pointed back at the household's, nothing uses it any more.
      await call(app, "PATCH", `/income-variants/${LEAVE}`, { payScheduleId: null });
      expect((await call(app, "DELETE", `/pay-schedules/${monthlyId}`)).status).toBe(200);
    });

    it("counts only while it isn't archived", async () => {
      expect(await payScheduleForVariant(db, LEAVE)).toEqual({ anchorDate: "2027-01-15", cadence: "monthly" });
      await db.update(incomeVariants).set({ archivedAt: new Date() }).where(eq(incomeVariants.id, LEAVE));
      expect(await payScheduleForVariant(db, LEAVE)).toEqual(PRIMARY);

      // An archived variant's schedule entry no longer moves the payday either.
      await handover();
      expect(await payScheduleOn(db, "2027-01-20")).toEqual(PRIMARY);
    });

    it("also frees an archived variant's schedule to be archived", async () => {
      await db.update(incomeVariants).set({ archivedAt: new Date() }).where(eq(incomeVariants.id, LEAVE));
      expect((await call(app, "DELETE", `/pay-schedules/${monthlyId}`)).status).toBe(200);
    });
  });

  describe("across a change of payday", () => {
    /** @type {string} */
    let monthlyId;

    beforeEach(async () => {
      monthlyId = (await addPaySchedule(db, "monthly", "2027-01-15")).id;
      await call(app, "PATCH", `/income-variants/${LEAVE}`, { payScheduleId: monthlyId });
      await db.insert(variableActuals).values([
        { categoryId: HOUSEHOLD_IDS.groceries, cycleStart: "2026-12-04", amountCents: 70_000 },
        { categoryId: HOUSEHOLD_IDS.groceries, cycleStart: "2026-12-18", amountCents: 71_000 },
      ]);
    });

    it("lists segments: the primary until the change, the variant's own after", async () => {
      expect((await call(app, "POST", "/variant-schedule", { variantId: LEAVE, startsOn: CHANGE })).status).toBe(201);
      const { body } = await call(app, "GET", "/pay-schedules/segments");
      expect(body.segments).toEqual([
        { from: null, to: CHANGE, schedule: PRIMARY },
        { from: CHANGE, to: null, schedule: { anchorDate: "2027-01-15", cadence: "monthly" } },
      ]);
    });

    it("leaves the cycles before the change where recorded history found them", async () => {
      const before = await call(app, "GET", "/variable-costs/cycles?periods=8&on=2026-12-20");
      expect((await call(app, "POST", "/variant-schedule", { variantId: LEAVE, startsOn: CHANGE })).status).toBe(201);
      const after = await call(app, "GET", "/variable-costs/cycles?periods=8&on=2027-02-10");

      // The cycle that holds the change runs from the last household payday
      // before it to the first of the new one; the one after is monthly.
      expect(after.body.cycles[0]).toMatchObject({ cycleStart: "2027-01-15", cycleEnd: "2027-02-15" });
      expect(after.body.cycles[1]).toMatchObject({ cycleStart: "2026-12-18", cycleEnd: "2027-01-15" });

      // Every older cycle is exactly what it was before the change was made.
      const unchanged = after.body.cycles.slice(2);
      expect(unchanged.length).toBe(6);
      for (const cycle of unchanged) {
        const earlier = before.body.cycles.find((/** @type {any} */ c) => c.cycleStart === cycle.cycleStart);
        expect(earlier, cycle.cycleStart).toBeDefined();
        expect([cycle.cycleStart, cycle.cycleEnd]).toEqual([earlier.cycleStart, earlier.cycleEnd]);
      }

      // And the history recorded against them is still attached.
      const grocery = (/** @type {any} */ cycle) =>
        cycle.entries.find((/** @type {any} */ e) => e.categoryId === HOUSEHOLD_IDS.groceries).amountCents;
      expect(grocery(after.body.cycles[1])).toBe(71_000);
      expect(grocery(after.body.cycles.find((/** @type {any} */ c) => c.cycleStart === "2026-12-04"))).toBe(70_000);
    });

    it("flags a recorded cycle that no payday of the new schedule lands on, and only that", async () => {
      await call(app, "POST", "/variant-schedule", { variantId: LEAVE, startsOn: CHANGE });
      await db.insert(variableActuals).values([
        { categoryId: HOUSEHOLD_IDS.groceries, cycleStart: "2027-01-15", amountCents: 1 },
        // A primary payday after the change: the household is now monthly.
        { categoryId: HOUSEHOLD_IDS.groceries, cycleStart: "2027-01-29", amountCents: 2 },
      ]);
      const { body } = await call(app, "GET", "/variable-actuals?from=2026-12-01&to=2027-02-01");
      /** @type {Record<string, boolean>} */
      const orphan = Object.fromEntries(body.variableActuals.map((/** @type {any} */ r) => [r.cycleStart, r.isOrphanCycle]));
      expect(orphan).toEqual({ "2026-12-04": false, "2026-12-18": false, "2027-01-15": false, "2027-01-29": true });
    });

    it("expresses the per-pay costs in the cadence in force on the date asked about", async () => {
      await call(app, "POST", "/variant-schedule", { variantId: LEAVE, startsOn: CHANGE });
      const fortnightly = await call(app, "GET", "/fixed-costs/summary?from=2026-12-01&to=2027-11-30");
      const monthly = await call(app, "GET", "/fixed-costs/summary?from=2027-02-01&to=2028-01-31");
      // The costs are worked out the same way; only the payday they're in differs.
      // A monthly payday means a pay is about a month; a fortnightly one, about
      // half of that. (Not exact: each counts the paydays that fall in its window.)
      const ratio = (/** @type {any} */ r) => r.body.contribution.perPayCents / r.body.contribution.perMonthCents;
      expect(ratio(monthly)).toBeGreaterThan(0.95);
      expect(ratio(monthly)).toBeLessThan(1.05);
      expect(ratio(fortnightly)).toBeLessThan(0.55);
    });

    it("draws the curve's paydays across a change that keeps the cadence", async () => {
      const shifted = await addPaySchedule(db, "fortnightly", "2027-01-06");
      await call(app, "PATCH", `/income-variants/${LEAVE}`, { payScheduleId: shifted.id });
      await call(app, "POST", "/variant-schedule", { variantId: LEAVE, startsOn: CHANGE });
      const window = { from: "2026-12-01", to: "2027-03-01" };
      const segments = (await call(app, "GET", "/pay-schedules/segments")).body.segments;

      const { body } = await call(app, "GET", `/fixed-costs/balance-curve?from=${window.from}&to=${window.to}`);
      const drawn = body.points.filter((/** @type {any} */ p) => p.event === "payday").map((/** @type {any} */ p) => p.date);
      expect(drawn).toEqual(projectPaydaysAcross(segments, window));
      // Which is not just the primary carrying on.
      expect(drawn).not.toEqual(projectPaydays(PRIMARY, window));
      expect(drawn).toContain("2027-01-06");
    });

    it("keeps the start's schedule for the curve when the cadence changes inside it", async () => {
      await call(app, "POST", "/variant-schedule", { variantId: LEAVE, startsOn: CHANGE });
      const window = { from: "2026-12-01", to: "2027-03-01" };
      const { body } = await call(app, "GET", `/fixed-costs/balance-curve?from=${window.from}&to=${window.to}`);
      const drawn = body.points.filter((/** @type {any} */ p) => p.event === "payday").map((/** @type {any} */ p) => p.date);
      expect(drawn).toEqual(projectPaydays(PRIMARY, window));
    });
  });

  describe("payScheduleOn", () => {
    /** @type {string} */
    let monthlyId;
    const MONTHLY = /** @type {PaySchedule} */ ({ anchorDate: "2027-01-15", cadence: "monthly" });

    beforeEach(async () => {
      monthlyId = (await addPaySchedule(db, "monthly", "2027-01-15")).id;
      await db.update(incomeVariants).set({ payScheduleId: monthlyId }).where(eq(incomeVariants.id, LEAVE));
      await db.delete(variantSchedule);
    });

    it("falls back to the primary in a gap", async () => {
      await db.insert(variantSchedule).values([
        { variantId: LEAVE, startsOn: "2027-01-01", endsOn: "2027-02-01" },
        { variantId: LEAVE, startsOn: "2027-03-01", endsOn: null },
      ]);
      expect(await payScheduleOn(db, "2027-01-20")).toEqual(MONTHLY);
      expect(await payScheduleOn(db, "2027-02-10")).toEqual(PRIMARY);
      expect(await payScheduleOn(db, "2027-03-05")).toEqual(MONTHLY);
    });

    it("falls back to the primary in an overlap rather than pick a winner", async () => {
      const other = await addPaySchedule(db, "fortnightly", "2027-01-08");
      await db.update(incomeVariants).set({ payScheduleId: other.id }).where(eq(incomeVariants.id, USUAL));
      await db.insert(variantSchedule).values([
        { variantId: LEAVE, startsOn: "2027-01-01", endsOn: null },
        { variantId: USUAL, startsOn: "2027-02-01", endsOn: null },
      ]);
      expect(await payScheduleOn(db, "2027-01-20")).toEqual(MONTHLY);
      expect(await payScheduleOn(db, "2027-02-10")).toEqual(PRIMARY);
    });

    it("is null with no primary and nothing scheduled to carry its own", async () => {
      await db.update(paySchedules).set({ isPrimary: false }).where(eq(paySchedules.id, HOUSEHOLD_IDS.paySchedule));
      await db.insert(variantSchedule).values({ variantId: LEAVE, startsOn: "2027-01-01", endsOn: "2027-02-01" });
      expect(await payScheduleOn(db, "2027-01-20")).toEqual(MONTHLY);
      expect(await payScheduleOn(db, "2027-03-01")).toBeNull();
      expect(await payScheduleForVariant(db, USUAL)).toBeNull();
    });
  });
});
