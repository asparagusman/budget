import {
  accounts,
  allocationLines,
  allocationPlans,
  allocationVersions,
  incomeLines,
  incomeVariants,
  settings,
  variantSchedule,
} from "@budget/schema";
import { and, eq, ne } from "drizzle-orm";
import { Hono } from "hono";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { loadAllocationContext, loadInForce, resolveActiveAllocation } from "../lib/allocation.js";
import { readBankRecord } from "../lib/bank.js";
import { createTestDb } from "../test/db.js";
import { HOUSEHOLD_IDS as ID, ON, seedHousehold } from "../test/household.js";
import { createAllocationPlansRoutes } from "./allocation-plans.js";
import { createAllocationVersionsRoutes } from "./allocation-versions.js";
import { createAllocationRoutes } from "./allocation.js";

/** @import { Db } from "@budget/schema" */

// The plan model at route level: plans, which one is in use for a variant, the
// draft/discard/restore cycle, and the guard against two devices saving over
// each other. One database for the file; `afterEach` puts the household back,
// so each `it` starts from the seeded Usual plan in use and nothing else.

/** @type {Db} */
let db;
/** @type {() => Promise<void>} */
let close;
/** @type {import("hono").Hono} */
let app;

const LEAVE_START = "2026-04-01";
const CONTRACT = "10000000-0000-4000-8000-000000000207";

beforeAll(async () => {
  ({ db, close } = await createTestDb());
  await seedHousehold(db);
  app = new Hono()
    .route("/allocation-plans", createAllocationPlansRoutes({ db }))
    .route("/allocation-versions", createAllocationVersionsRoutes({ db }))
    .route("/allocation", createAllocationRoutes({ db }));
  // "Today" is ON for the whole file, so a plan used "now" is a plan used on a
  // day the fixture's schedule covers, whenever the suite is run.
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
  await db
    .update(allocationPlans)
    .set({ isInUse: true, archivedAt: null, incomeVariantId: ID.usual, name: "Usual plan" })
    .where(eq(allocationPlans.id, ID.plan));
  await db.update(allocationVersions).set({ status: "active", appliedSnapshot: null }).where(eq(allocationVersions.id, ID.activeVersion));
  await db.delete(allocationLines).where(eq(allocationLines.versionId, ID.activeVersion));
  await db.insert(allocationLines).values([
    { versionId: ID.activeVersion, stage: 2, label: "Mojo", basis: "pct_of_gross", value: 10, accountId: ID.mojo, sortOrder: 0 },
    { versionId: ID.activeVersion, stage: 2, label: "House deposit", basis: "fixed_amount", value: 80_000, accountId: ID.savings, sortOrder: 1 },
  ]);
  await db.delete(settings).where(eq(settings.key, "bankTransfers"));
  await db.delete(variantSchedule);
  await db.insert(variantSchedule).values({ variantId: ID.usual, startsOn: "2025-07-01", endsOn: null });
  await db.delete(incomeLines).where(eq(incomeLines.variantId, CONTRACT));
  await db.delete(incomeVariants).where(eq(incomeVariants.id, CONTRACT));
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

const LINES = [
  { label: "Mojo", basis: "pct_of_gross", value: 10, goalPct: null, accountId: ID.mojo, sortOrder: 0 },
  { label: "House deposit", basis: "fixed_amount", value: 80_000, goalPct: null, accountId: ID.savings, sortOrder: 1 },
];

/** @param {any} lines */
const shape = (lines) =>
  lines.map((/** @type {any} */ l) => [l.label, l.basis, l.value, l.accountId]);

const listPlans = (on = ON) => send("GET", `/allocation-plans?on=${on}`);

/** @param {any} list @param {string} id */
const planIn = (list, id) => list.plans.find((/** @type {any} */ p) => p.id === id);

/** A second plan for a variant, as a copy of the Usual plan's lines. */
async function copyPlan(name = "Copy", incomeVariantId = ID.usual) {
  return send("POST", "/allocation-plans", { name, incomeVariantId, copyFromPlanId: ID.plan });
}

/** Usual until the leave variant starts on LEAVE_START. */
async function scheduleLeaveFromApril() {
  await db.delete(variantSchedule);
  await db.insert(variantSchedule).values([
    { variantId: ID.usual, startsOn: "2025-07-01", endsOn: LEAVE_START },
    { variantId: ID.leave, startsOn: LEAVE_START, endsOn: null },
  ]);
}

async function inUseCount(variantId = ID.usual) {
  const rows = await db.query.allocationPlans.findMany({
    where: (p, { and: andCol, eq: eqCol, isNull: isNullCol }) =>
      andCol(eqCol(p.incomeVariantId, variantId), eqCol(p.isInUse, true), isNullCol(p.archivedAt)),
  });
  return rows.length;
}

describe("copying a plan to another variant", () => {
  it("opens a draft with the copied middle lines, and using it never needs a line typed", async () => {
    const created = await send("POST", "/allocation-plans", {
      name: "Leave plan",
      incomeVariantId: ID.leave,
      copyFromPlanId: ID.plan,
    });
    expect(created.plan.isInUse).toBe(false);
    expect(created.draft.status).toBe("draft");
    expect(shape(created.draft.lines)).toEqual(shape(LINES));
    expect(created.draft.note).toContain("Usual plan");

    const used = await send("POST", `/allocation-plans/${created.plan.id}/use`, { on: ON });
    expect(used.plan.isInUse).toBe(true);
    expect(used.version.status).toBe("active");
    expect(shape(used.version.lines)).toEqual(shape(LINES));
    // Leave isn't scheduled on ON, so it is in use for when it is.
    expect(used.effect).toEqual({ running: false, startsOn: null });
    expect(used.version.applied).toBeNull();

    const list = await listPlans();
    expect(planIn(list, created.plan.id)).toMatchObject({ isInUse: true, variantRunning: false, variantStartsOn: null });
    // The plan the household is on is untouched.
    expect(planIn(list, ID.plan)).toMatchObject({ isInUse: true, variantRunning: true });
    expect(list.running).toEqual({ variantId: ID.usual, variantName: "Usual", planId: ID.plan });
  });

  it("copies the draft as it stands, edits and all, and takes explicit lines over a copy", async () => {
    const { draft } = await send("POST", `/allocation-plans/${ID.plan}/draft`);
    await send("PUT", `/allocation-versions/${draft.id}/lines`, { baseRevision: 0,
      lines: [{ ...LINES[0], value: 12 }],
    });
    const copy = await send("POST", "/allocation-plans", { name: "Edited copy", incomeVariantId: ID.usual, copyFromPlanId: ID.plan });
    expect(shape(copy.draft.lines)).toEqual([["Mojo", "pct_of_gross", 12, ID.mojo]]);

    const explicit = await send("POST", "/allocation-plans", {
      name: "Typed",
      incomeVariantId: ID.usual,
      copyFromPlanId: ID.plan,
      lines: [LINES[1]],
    });
    expect(shape(explicit.draft.lines)).toEqual(shape([LINES[1]]));
  });

  it("refuses lines that are wrong, and a destination that is gone", async () => {
    const wrong = await call("POST", "/allocation-plans", {
      name: "Bad",
      incomeVariantId: ID.usual,
      lines: [{ ...LINES[0], value: 150 }],
    });
    expect(wrong.status).toBe(400);
    const gone = await call("POST", "/allocation-plans", {
      name: "Bad",
      incomeVariantId: ID.usual,
      lines: [{ ...LINES[0], accountId: "10000000-0000-4000-8000-0000000009ff" }],
    });
    expect(gone.status).toBe(404);
    expect((await db.query.allocationPlans.findMany()).length).toBe(1);
  });
});

describe("a new plan never displaces the one in use", () => {
  it("is created not in use, and applying it leaves the variant's plan where it was", async () => {
    const created = await send("POST", "/allocation-plans", { name: "Experiment", incomeVariantId: ID.usual });
    expect(created.plan.isInUse).toBe(false);
    expect(created.draft.lines).toEqual([]);

    await send("PUT", `/allocation-versions/${created.draft.id}/lines`, { baseRevision: 0, lines: LINES });
    const applied = await send("POST", `/allocation-plans/${created.plan.id}/draft/apply`, { on: ON });
    expect(applied.plan.isInUse).toBe(false);
    expect(applied.version.status).toBe("active");
    // Not in use, so nothing was recorded at the bank for it.
    expect(applied.version.applied).toBeNull();
    expect(await readBankRecord(db)).toBeNull();

    const list = await listPlans();
    expect(planIn(list, created.plan.id)).toMatchObject({ isInUse: false, inUsePlan: { id: ID.plan, name: "Usual plan" } });
    expect(list.running.planId).toBe(ID.plan);

    const context = await loadAllocationContext(db, ON);
    const inForce = await resolveActiveAllocation(db, context);
    expect(inForce.plan?.id).toBe(ID.plan);
  });

  it("takes the place of a variant that has no plan in use, when applied", async () => {
    const created = await send("POST", "/allocation-plans", { name: "Leave", incomeVariantId: ID.leave });
    await send("PUT", `/allocation-versions/${created.draft.id}/lines`, { baseRevision: 0, lines: LINES });
    const applied = await send("POST", `/allocation-plans/${created.plan.id}/draft/apply`, { on: ON });
    expect(applied.plan.isInUse).toBe(true);
    expect(await inUseCount(ID.leave)).toBe(1);
  });
});

describe("using a plan", () => {
  it("clears the variant's other plan in use", async () => {
    const other = await copyPlan("Second Usual");
    expect(await inUseCount()).toBe(1);

    const used = await send("POST", `/allocation-plans/${other.plan.id}/use`, { on: ON });
    expect(used.plan.isInUse).toBe(true);
    expect(used.effect).toEqual({ running: true, startsOn: null });

    const list = await listPlans();
    expect(planIn(list, ID.plan)).toMatchObject({ isInUse: false, inUsePlan: { id: other.plan.id } });
    expect(planIn(list, other.plan.id).isInUse).toBe(true);
    expect(await inUseCount()).toBe(1);
    // Running today, so the bank record follows.
    expect(await readBankRecord(db)).toMatchObject({ planId: other.plan.id, from: ON });

    // And back again.
    await send("POST", `/allocation-plans/${ID.plan}/use`, { on: ON });
    expect(planIn(await listPlans(), ID.plan).isInUse).toBe(true);
    expect(await inUseCount()).toBe(1);
  });

  it("settles two uses at once on exactly one plan", async () => {
    const a = await copyPlan("A");
    const b = await copyPlan("B");
    const [first, second] = await Promise.all([
      call("POST", `/allocation-plans/${a.plan.id}/use`, { on: ON }),
      call("POST", `/allocation-plans/${b.plan.id}/use`, { on: ON }),
    ]);
    expect([first.status, second.status]).toEqual([200, 200]);
    expect(await inUseCount()).toBe(1);
  });

  it("leaves the bank and today's allocation alone when its variant starts later, then is in force on the start date", async () => {
    await scheduleLeaveFromApril();
    await send("POST", "/allocation/bank", { on: ON });
    const before = await readBankRecord(db);
    expect(before).toMatchObject({ planId: ID.plan, from: ON });
    const todayBefore = await loadInForce(db, ON);

    const leave = await send("POST", "/allocation-plans", { name: "Leave", incomeVariantId: ID.leave, copyFromPlanId: ID.plan });
    const used = await send("POST", `/allocation-plans/${leave.plan.id}/use`, { on: ON });
    expect(used.plan.isInUse).toBe(true);
    expect(used.effect).toEqual({ running: false, startsOn: LEAVE_START });
    expect(used.version.applied).toBeNull();
    expect(planIn(await listPlans(), leave.plan.id)).toMatchObject({ variantRunning: false, variantStartsOn: LEAVE_START });

    // Nothing at the bank, and today's allocation is the same plan and figures.
    expect(await readBankRecord(db)).toEqual(before);
    const todayAfter = await loadInForce(db, ON);
    expect(todayAfter.allocation.plan?.id).toBe(ID.plan);
    expect(todayAfter.allocation.result).toEqual(todayBefore.allocation.result);

    // On the start date the variant runs, with its plan.
    const onStart = await loadInForce(db, LEAVE_START);
    expect(onStart.allocation.plan?.id).toBe(leave.plan.id);
    expect(onStart.variant?.name).toBe("Parental leave");
    expect(planIn(await listPlans(LEAVE_START), leave.plan.id)).toMatchObject({ variantRunning: true, variantStartsOn: null });
  });

  it("says nothing_to_use for a plan with no lines saved and no draft, and reopens an empty draft", async () => {
    const created = await send("POST", "/allocation-plans", { name: "Blank", incomeVariantId: ID.usual });
    const discarded = await send("DELETE", `/allocation-plans/${created.plan.id}/draft`);
    // A blank draft is a copy of nothing: deleted, not kept.
    expect(discarded.stashedVersion).toBeNull();

    const refused = await call("POST", `/allocation-plans/${created.plan.id}/use`, { on: ON });
    expect(refused.status).toBe(400);
    expect(refused.body.error.code).toBe("nothing_to_use");

    const reopened = await call("POST", `/allocation-plans/${created.plan.id}/draft`);
    expect(reopened.status).toBe(201);
    expect(reopened.body.draft.lines).toEqual([]);
    expect(reopened.body.draft.version).toBe(1);
  });

  it("archiving a plan takes it out of use", async () => {
    await send("DELETE", `/allocation-plans/${ID.plan}`);
    const row = await db.query.allocationPlans.findFirst({ where: (p, { eq: eqCol }) => eqCol(p.id, ID.plan) });
    expect(row?.isInUse).toBe(false);
    expect(row?.archivedAt).not.toBeNull();
    expect(await inUseCount()).toBe(0);
  });
});

describe("moving a plan to another variant", () => {
  it("lands not in use when the new variant already has a plan in use", async () => {
    const leave = await copyPlan("Leave plan", ID.leave);
    await send("POST", `/allocation-plans/${leave.plan.id}/use`, { on: ON });

    const moved = await send("PATCH", `/allocation-plans/${ID.plan}`, { incomeVariantId: ID.leave });
    expect(moved.plan.incomeVariantId).toBe(ID.leave);
    expect(moved.plan.isInUse).toBe(false);
    expect(await inUseCount(ID.leave)).toBe(1);
    expect(planIn(await listPlans(), leave.plan.id).isInUse).toBe(true);
  });

  it("stays in use when the new variant has none, and a plan not in use stays out", async () => {
    await db.insert(incomeVariants).values({ id: CONTRACT, name: "Contract", sortOrder: 2 });
    const moved = await send("PATCH", `/allocation-plans/${ID.plan}`, { incomeVariantId: CONTRACT });
    expect(moved.plan.isInUse).toBe(true);
    expect(await inUseCount(CONTRACT)).toBe(1);

    const spare = await copyPlan("Spare", ID.usual);
    const movedSpare = await send("PATCH", `/allocation-plans/${spare.plan.id}`, { incomeVariantId: ID.leave });
    expect(movedSpare.plan.isInUse).toBe(false);

    // A rename alone touches nothing else.
    const renamed = await send("PATCH", `/allocation-plans/${spare.plan.id}`, { name: "Renamed" });
    expect(renamed.plan).toMatchObject({ name: "Renamed", isInUse: false, incomeVariantId: ID.leave });
  });
});

describe("discarding a draft", () => {
  /** @param {string} planId */
  const versionsOf = async (planId) => (await send("GET", `/allocation-plans/${planId}/versions`)).versions;

  it("keeps an edited draft in the history, marked discarded, and restores it", async () => {
    const { draft } = await send("POST", `/allocation-plans/${ID.plan}/draft`);
    expect(shape(draft.lines)).toEqual(shape(LINES));
    await send("PUT", `/allocation-versions/${draft.id}/lines`, { baseRevision: 0, lines: [{ ...LINES[0], value: 12 }, LINES[1]] });

    const discarded = await send("DELETE", `/allocation-plans/${ID.plan}/draft`);
    expect(discarded.stashedVersion).toBe(draft.version);
    const stashed = (await versionsOf(ID.plan)).find((/** @type {any} */ v) => v.id === draft.id);
    expect(stashed.status).toBe("archived");
    expect(stashed.discardedAt).not.toBeNull();

    // The next draft starts from what is applied, never from the discarded one.
    const fresh = (await send("POST", `/allocation-plans/${ID.plan}/draft`)).draft;
    expect(fresh.version).toBe(draft.version + 1);
    expect(shape(fresh.lines)).toEqual(shape(LINES));

    // Restore opens the discarded edit as a draft again. The draft it replaces
    // was unchanged, so nothing is left behind for it.
    const restored = await send("POST", `/allocation-versions/${draft.id}/revert`);
    expect(restored.stashedVersion).toBeNull();
    expect(restored.draft.lines.map((/** @type {any} */ l) => l.value)).toEqual([12, 80_000]);
    // The unchanged draft was deleted, so its number is free again; the
    // discarded one still holds its own.
    expect(restored.draft.version).toBe(fresh.version);
    expect((await versionsOf(ID.plan)).map((/** @type {any} */ v) => v.version).sort()).toEqual([1, 2, 3]);
  });

  it("leaves no junk version behind when the draft never changed", async () => {
    const before = (await versionsOf(ID.plan)).length;
    await send("POST", `/allocation-plans/${ID.plan}/draft`);
    expect((await versionsOf(ID.plan)).length).toBe(before + 1);

    const discarded = await send("DELETE", `/allocation-plans/${ID.plan}/draft`);
    expect(discarded.stashedVersion).toBeNull();
    expect((await versionsOf(ID.plan)).length).toBe(before);
    expect((await call("DELETE", `/allocation-plans/${ID.plan}/draft`)).status).toBe(404);
  });

  it("counts a draft as changed when the lines were changed back only in order", async () => {
    const { draft } = await send("POST", `/allocation-plans/${ID.plan}/draft`);
    await send("PUT", `/allocation-versions/${draft.id}/lines`, { baseRevision: 0,
      lines: [
        { ...LINES[1], sortOrder: 0 },
        { ...LINES[0], sortOrder: 1 },
      ],
    });
    expect((await send("DELETE", `/allocation-plans/${ID.plan}/draft`)).stashedVersion).toBe(draft.version);
  });

  it("stashes open edits when an old version is loaded, instead of refusing", async () => {
    // v1 is applied; v2 replaces it.
    const { draft: d2 } = await send("POST", `/allocation-plans/${ID.plan}/draft`);
    await send("PUT", `/allocation-versions/${d2.id}/lines`, { baseRevision: 0, lines: [{ ...LINES[0], value: 15 }, LINES[1]] });
    await send("POST", `/allocation-plans/${ID.plan}/draft/apply`, { on: ON });

    // Edits open on top of v2, then v1 is loaded.
    const { draft: d3 } = await send("POST", `/allocation-plans/${ID.plan}/draft`);
    await send("PUT", `/allocation-versions/${d3.id}/lines`, { baseRevision: 0, lines: [{ ...LINES[0], value: 20 }] });

    const loaded = await call("POST", `/allocation-versions/${ID.activeVersion}/revert`);
    expect(loaded.status).toBe(201);
    expect(loaded.body.stashedVersion).toBe(d3.version);
    expect(loaded.body.draft.note).toBe("Reverted from v1.");
    expect(loaded.body.draft.lines.map((/** @type {any} */ l) => l.value)).toEqual([10, 80_000]);

    const versions = await versionsOf(ID.plan);
    const stashed = versions.find((/** @type {any} */ v) => v.id === d3.id);
    expect(stashed.discardedAt).not.toBeNull();
    expect(stashed.lines.map((/** @type {any} */ l) => l.value)).toEqual([20]);
    // One draft, and it is the loaded one.
    expect(versions.filter((/** @type {any} */ v) => v.status === "draft").map((/** @type {any} */ v) => v.id)).toEqual([loaded.body.draft.id]);
  });

  it("loading the draft that is already open changes nothing", async () => {
    const { draft } = await send("POST", `/allocation-plans/${ID.plan}/draft`);
    const again = await send("POST", `/allocation-versions/${draft.id}/revert`);
    expect(again.draft.id).toBe(draft.id);
    expect(again.stashedVersion).toBeNull();
  });
});

describe("saving lines from two devices", () => {
  it("refuses a stale baseRevision with 409 and changes nothing", async () => {
    const { draft } = await send("POST", `/allocation-plans/${ID.plan}/draft`);
    expect(draft.revision).toBe(0);

    const first = await send("PUT", `/allocation-versions/${draft.id}/lines`, { lines: [LINES[0]], baseRevision: 0 });
    expect(first.version.revision).toBe(1);

    const stale = await call("PUT", `/allocation-versions/${draft.id}/lines`, { lines: [LINES[1]], baseRevision: 0 });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe("draft_changed");
    // Their copy comes back with the 409 so the screen can offer both.
    expect(stale.body.version.revision).toBe(1);
    expect(shape(stale.body.version.lines)).toEqual(shape([LINES[0]]));

    const stored = await db.query.allocationLines.findMany({ where: (l, { eq: eqCol }) => eqCol(l.versionId, draft.id) });
    expect(stored.map((l) => l.label)).toEqual(["Mojo"]);
    expect((await db.query.allocationVersions.findFirst({ where: (v, { eq: eqCol }) => eqCol(v.id, draft.id) }))?.revision).toBe(1);

    const next = await send("PUT", `/allocation-versions/${draft.id}/lines`, { lines: [LINES[0], LINES[1]], baseRevision: 1 });
    expect(next.version.revision).toBe(2);
    // A tab still open from before revisions existed can't see this, so it is
    // told to reload rather than allowed to overwrite it.
    const old = await call("PUT", `/allocation-versions/${draft.id}/lines`, { lines: [LINES[1]] });
    expect(old.status).toBe(400);
    expect(JSON.stringify(old.body)).toContain("Reload it");
  });

  it("keeps the lines a device gives up, beside the other device's open changes", async () => {
    const { draft } = await send("POST", `/allocation-plans/${ID.plan}/draft`);
    await send("PUT", `/allocation-versions/${draft.id}/lines`, { lines: [LINES[0]], baseRevision: 0 });

    const { stashedVersion } = await send("POST", `/allocation-plans/${ID.plan}/stash`, { lines: [LINES[1]] });
    const { versions } = await send("GET", `/allocation-plans/${ID.plan}/versions`);
    const kept = versions.find((/** @type {any} */ v) => v.version === stashedVersion);
    expect(kept.status).toBe("archived");
    expect(kept.discardedAt).not.toBeNull();
    expect(shape(kept.lines)).toEqual(shape([LINES[1]]));
    // Their open changes are untouched, and ours can be brought back.
    expect(shape(versions.find((/** @type {any} */ v) => v.status === "draft").lines)).toEqual(shape([LINES[0]]));
    const restored = await send("POST", `/allocation-versions/${kept.id}/revert`);
    expect(shape(restored.draft.lines)).toEqual(shape([LINES[1]]));
  });

  it("lets exactly one of two saves from the same revision through", async () => {
    const { draft } = await send("POST", `/allocation-plans/${ID.plan}/draft`);
    const results = await Promise.all([
      call("PUT", `/allocation-versions/${draft.id}/lines`, { lines: [LINES[0]], baseRevision: 0 }),
      call("PUT", `/allocation-versions/${draft.id}/lines`, { lines: [LINES[1]], baseRevision: 0 }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const winner = results.find((r) => r.status === 200);
    const stored = await db.query.allocationLines.findMany({ where: (l, { eq: eqCol }) => eqCol(l.versionId, draft.id) });
    expect(stored.map((l) => l.label)).toEqual([winner?.body.version.lines[0].label]);
  });

  it("stores stage 2 whatever was sent, and clears old stage 1 and 3 rows on the draft", async () => {
    await db.insert(allocationLines).values([
      { versionId: ID.activeVersion, stage: 1, label: "Bills", basis: "from_fixed_costs", accountId: ID.everyday, sortOrder: 5 },
      { versionId: ID.activeVersion, stage: 3, label: "Spending", basis: "sweep", value: 1, accountId: ID.everyday, sortOrder: 6 },
    ]);
    const { draft } = await send("POST", `/allocation-plans/${ID.plan}/draft`);
    // The old rows aren't copied into the draft, nor shown by the active version.
    const stored = await db.query.allocationLines.findMany({ where: (l, { eq: eqCol }) => eqCol(l.versionId, draft.id) });
    expect(stored.map((l) => l.stage)).toEqual([2, 2]);

    await db.insert(allocationLines).values({ versionId: draft.id, stage: 3, label: "Old", basis: "sweep", value: 1, accountId: ID.everyday, sortOrder: 9 });
    const saved = await send("PUT", `/allocation-versions/${draft.id}/lines`, { baseRevision: 0, lines: LINES });
    expect(saved.version.lines.every((/** @type {any} */ l) => l.stage === 2)).toBe(true);
    const after = await db.query.allocationLines.findMany({ where: (l, { eq: eqCol }) => eqCol(l.versionId, draft.id) });
    expect(after.map((l) => l.stage)).toEqual([2, 2]);

    const history = (await send("GET", `/allocation-plans/${ID.plan}/versions`)).versions;
    expect(history.find((/** @type {any} */ v) => v.id === ID.activeVersion).lines.map((/** @type {any} */ l) => l.label)).toEqual([
      "Mojo",
      "House deposit",
    ]);
  });

  it("will not save into a version that is applied", async () => {
    const refused = await call("PUT", `/allocation-versions/${ID.activeVersion}/lines`, { baseRevision: 0, lines: LINES });
    expect(refused.status).toBe(400);
    expect(refused.body.error.code).toBe("immutable_version");
  });
});

describe("the plan list around a gap or an overlap in the schedule", () => {
  it("says nothing is running, and keeps each plan's own start", async () => {
    // Two plans in use, so when the schedule doesn't say there is no answer.
    const leave = await send("POST", "/allocation-plans", { name: "Leave", incomeVariantId: ID.leave, copyFromPlanId: ID.plan });
    await send("POST", `/allocation-plans/${leave.plan.id}/use`, { on: ON });
    await db.delete(variantSchedule);
    await db.insert(variantSchedule).values([
      { variantId: ID.usual, startsOn: "2026-03-01", endsOn: "2026-04-01" },
      { variantId: ID.leave, startsOn: "2026-04-10", endsOn: null },
    ]);
    // A gap between the two on 2026-04-05.
    const gap = await listPlans("2026-04-05");
    expect(gap.running).toBeNull();
    expect(planIn(gap, ID.plan)).toMatchObject({ variantRunning: false, variantStartsOn: null });

    // An overlap: both cover 2026-03-20.
    await db.delete(variantSchedule);
    await db.insert(variantSchedule).values([
      { variantId: ID.usual, startsOn: "2026-03-01", endsOn: null },
      { variantId: ID.leave, startsOn: "2026-03-10", endsOn: null },
    ]);
    const overlap = await listPlans("2026-03-20");
    expect(overlap.running).toBeNull();
    expect(planIn(overlap, ID.plan).variantRunning).toBe(false);
  });

  it("calls the only plan in use running when nothing is scheduled, because it decides the transfers", async () => {
    await db.delete(variantSchedule);
    const none = await listPlans(ON);
    expect(none.running).toMatchObject({ variantId: ID.usual, planId: ID.plan });
    expect(planIn(none, ID.plan).variantRunning).toBe(true);
    // And using it again records the amounts, as it does for a scheduled one.
    const applied = await send("POST", `/allocation-plans/${ID.plan}/use`, { on: ON });
    expect(applied.effect.running).toBe(true);
    expect(await readBankRecord(db)).toMatchObject({ planId: ID.plan, from: ON });
  });
});

describe("an archived plan", () => {
  it("can't be used, applied, edited or moved, and the plan in use stays in use", async () => {
    const old = await send("POST", "/allocation-plans", { name: "Old", incomeVariantId: ID.usual, copyFromPlanId: ID.plan });
    await send("DELETE", `/allocation-plans/${old.plan.id}`);

    const refused = await Promise.all([
      call("POST", `/allocation-plans/${old.plan.id}/use`, { on: ON }),
      call("POST", `/allocation-plans/${old.plan.id}/draft/apply`, { on: ON }),
      call("POST", `/allocation-plans/${old.plan.id}/draft`),
      call("PATCH", `/allocation-plans/${old.plan.id}`, { incomeVariantId: ID.leave }),
    ]);
    expect(refused.map((r) => r.status)).toEqual([404, 404, 404, 404]);
    const list = await listPlans(ON);
    expect(planIn(list, ID.plan).isInUse).toBe(true);
    expect(await readBankRecord(db)).toBeNull();
  });
});
