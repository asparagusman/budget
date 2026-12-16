import { settings } from "@budget/schema";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb } from "../test/db.js";
import { bankRecordOn, compareWithBank, readBankRecord, writeBankRecord } from "./bank.js";

/** @import { Db, BankRecord } from "@budget/schema" */

const LANDING = "20000000-0000-4000-8000-000000000001";
const SPENDING = "20000000-0000-4000-8000-000000000002";
const SAVINGS = "20000000-0000-4000-8000-000000000003";
const NAMES = new Map([
  [LANDING, "Everyday"],
  [SPENDING, "Spending"],
  [SAVINGS, "Savings"],
]);
/** @param {string} id */
const nameOf = (id) => NAMES.get(id);

/**
 * @param {Record<string, number>} perPay account id -> per pay
 * @param {{ cadence?: "fortnightly" | "monthly", from?: string }} [options]
 * @returns {BankRecord}
 */
function record(perPay, { cadence = "fortnightly", from = "2026-03-13" } = {}) {
  return {
    version: 1,
    from: /** @type {any} */ (from),
    planId: "30000000-0000-4000-8000-000000000001",
    versionId: "30000000-0000-4000-8000-000000000002",
    snapshot: {
      version: 1,
      payCadence: cadence,
      hasPrimaryPaySchedule: true,
      computedOn: /** @type {any} */ (from),
      appliedOn: /** @type {any} */ (from),
      grossPerMonthCents: 1_000_000,
      transfers: Object.entries(perPay).map(([accountId, perPayCents]) => ({
        accountId,
        accountName: NAMES.get(accountId) ?? "",
        perPayCents,
        perMonthCents: perPayCents * 2,
        isNoOp: accountId === LANDING,
      })),
    },
  };
}

/**
 * @param {Record<string, number>} perPay
 * @returns {any}
 */
function live(perPay) {
  return {
    lines: [],
    stages: [],
    unallocatedPerMonthCents: 0,
    goodLifeFidelityCents: 0,
    overAllocation: null,
    transfers: Object.entries(perPay).map(([accountId, perPayCents]) => ({
      accountId,
      perPayCents,
      perMonthCents: perPayCents * 2,
      lineIds: [],
      isNoOp: accountId === LANDING,
    })),
  };
}

const ON = /** @type {any} */ ("2026-04-01");

describe("compareWithBank", () => {
  it("has nothing to compare without a record", () => {
    const out = compareWithBank({ record: null, live: live({ [SAVINGS]: 100 }), payCadence: "fortnightly", on: ON, nameOf });
    expect(out).toMatchObject({ status: "not_recorded", recordedOn: null, from: null, changes: [] });
  });

  it("lists the standing orders that moved, left out when they did not", () => {
    const out = compareWithBank({
      record: record({ [LANDING]: 500, [SPENDING]: 300, [SAVINGS]: 200 }),
      live: live({ [LANDING]: 450, [SPENDING]: 250, [SAVINGS]: 200 }),
      payCadence: "fortnightly",
      on: ON,
      nameOf,
    });
    expect(out.status).toBe("recorded");
    expect(out.recordedOn).toBe("2026-03-13");
    expect(out.from).toBe("2026-03-13");
    // The landing account moved too, but nothing at the bank sends money there;
    // the unchanged Savings order is not a change.
    expect(out.changes).toEqual([
      { accountId: SPENDING, accountName: "Spending", fromPerPayCents: 300, toPerPayCents: 250, deltaPerPayCents: -50 },
    ]);
  });

  it("names a destination that is new and one that has gone", () => {
    const out = compareWithBank({
      record: record({ [LANDING]: 500, [SAVINGS]: 200 }),
      live: live({ [LANDING]: 500, [SPENDING]: 200 }),
      payCadence: "fortnightly",
      on: ON,
      nameOf,
    });
    expect(out.changes).toEqual([
      { accountId: SAVINGS, accountName: "Savings", fromPerPayCents: 200, toPerPayCents: null, deltaPerPayCents: -200 },
      { accountId: SPENDING, accountName: "Spending", fromPerPayCents: null, toPerPayCents: 200, deltaPerPayCents: 200 },
    ]);
  });

  it("reads a record dated after today as set ahead, with nothing to do yet", () => {
    const out = compareWithBank({
      record: record({ [SAVINGS]: 200 }, { from: "2026-04-15" }),
      live: live({ [SAVINGS]: 999 }),
      payCadence: "fortnightly",
      on: ON,
      nameOf,
    });
    expect(out.status).toBe("set_ahead");
    expect(out.from).toBe("2026-04-15");
    expect(out.changes).toEqual([]);
  });

  it("gives both figures and no delta when the cadence changed, and still skips the landing account", () => {
    const out = compareWithBank({
      record: record({ [LANDING]: 500, [SAVINGS]: 200 }),
      live: live({ [LANDING]: 900, [SAVINGS]: 400 }),
      payCadence: "monthly",
      on: ON,
      nameOf,
    });
    expect(out.status).toBe("cadence_changed");
    expect(out.recordedPayCadence).toBe("fortnightly");
    expect(out.payCadence).toBe("monthly");
    expect(out.changes).toEqual([
      { accountId: SAVINGS, accountName: "Savings", fromPerPayCents: 200, toPerPayCents: 400, deltaPerPayCents: null },
    ]);
  });
});

describe("the stored record", () => {
  /** @type {Db} */
  let db;
  /** @type {() => Promise<void>} */
  let close;

  beforeAll(async () => {
    ({ db, close } = await createTestDb());
  });
  afterAll(async () => {
    await close();
  });

  it("reads as null before anything is written", async () => {
    expect(await readBankRecord(db)).toBeNull();
  });

  it("round-trips, and a second write replaces the first", async () => {
    const first = record({ [SAVINGS]: 200 });
    await writeBankRecord(db, first);
    expect(await readBankRecord(db)).toEqual(first);

    const second = record({ [SAVINGS]: 250 }, { from: "2026-05-01" });
    await db.transaction((tx) => writeBankRecord(tx, second));
    expect(await readBankRecord(db)).toEqual(second);
    expect((await db.query.settings.findMany({ where: (s, { eq: eqCol }) => eqCol(s.key, "bankTransfers") })).length).toBe(1);
  });

  it("keeps what the bank has now and what is set to start later side by side", async () => {
    const FUTURE = "2099-01-06";
    const LATER = "2099-02-03";
    const now = record({ [SAVINGS]: 200 });
    await writeBankRecord(db, now);

    // Telling the bank about January doesn't erase what it has today.
    const ahead = record({ [SAVINGS]: 300 }, { from: FUTURE });
    await writeBankRecord(db, ahead);
    const held = await readBankRecord(db);
    expect(bankRecordOn(held, ON)).toEqual(now);
    expect(bankRecordOn(held, /** @type {any} */ (FUTURE))).toEqual(ahead);
    const today = compareWithBank({ record: held, live: live({ [SAVINGS]: 250 }), payCadence: "fortnightly", on: ON, nameOf });
    expect(today).toMatchObject({ status: "recorded", from: now.from, aheadFrom: FUTURE });
    expect(today.changes.map((c) => c.deltaPerPayCents)).toEqual([50]);

    // Telling it about today leaves January alone.
    const again = record({ [SAVINGS]: 250 }, { from: "2026-04-01" });
    await writeBankRecord(db, again);
    expect(bankRecordOn(await readBankRecord(db), /** @type {any} */ ("2026-04-02"))).toEqual(again);
    expect(bankRecordOn(await readBankRecord(db), /** @type {any} */ (FUTURE))).toEqual(ahead);

    // A second future date replaces the first: the bank has one set of later
    // amounts, and today's still stands.
    const moved = record({ [SAVINGS]: 310 }, { from: LATER });
    await writeBankRecord(db, moved);
    expect(bankRecordOn(await readBankRecord(db), /** @type {any} */ (FUTURE))).toEqual(again);
    expect(bankRecordOn(await readBankRecord(db), /** @type {any} */ (LATER))).toEqual(moved);
  });

  it("has nothing for today when only a later start was ever recorded", async () => {
    await db.delete(settings).where(eq(settings.key, "bankTransfers"));
    await writeBankRecord(db, record({ [SAVINGS]: 300 }, { from: "2099-01-06" }));
    expect(bankRecordOn(await readBankRecord(db), ON)).toBeNull();
  });

  it("reads an unparseable row as null rather than guessing", async () => {
    await db.update(settings).set({ value: { version: 1, from: "soon" } }).where(eq(settings.key, "bankTransfers"));
    expect(await readBankRecord(db)).toBeNull();
  });
});
