import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  accounts,
  allocationLines,
  allocationPlans,
  allocationStageGoals,
  allocationVersions,
  appliedSnapshotSchema,
  bankRecordSchema,
  incomeVariants,
  leftoverSplitSchema,
  PLAN_MODEL_BACKFILL,
  settings,
  updateSettingsSchema,
  variantSchedule,
} from "@budget/schema";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { createTestDb } from "../test/db.js";

/** @import { Db } from "@budget/schema" */

/** @type {Db} */
let db;
/** @type {() => Promise<void>} */
let close;
/** @type {string} */
let today;

beforeAll(async () => {
  ({ db, close } = await createTestDb());
});

afterAll(async () => {
  await close();
});

beforeEach(async () => {
  await db.execute(
    sql.raw(
      `truncate table "settings", "allocation_plans", "allocation_versions", "allocation_lines", "allocation_stage_goals", "variant_schedule", "income_variants", "accounts" cascade`,
    ),
  );
  const rows = await db.execute(sql.raw(`select to_char(current_date, 'YYYY-MM-DD') as d`));
  today = String(/** @type {{ d: string }} */ (rows.rows[0]).d);
});

/** The migration's own statements, the way restore runs them. */
async function runBackfill() {
  await db.transaction(async (tx) => {
    for (const statement of PLAN_MODEL_BACKFILL) await tx.execute(sql.raw(statement));
  });
}

/** @param {number} days @returns {Promise<string>} */
async function dayOffset(days) {
  const rows = await db.execute(sql.raw(`select to_char(current_date + ${days}, 'YYYY-MM-DD') as d`));
  return String(/** @type {{ d: string }} */ (rows.rows[0]).d);
}

/** @param {string} name */
async function addVariant(name) {
  const [row] = await db.insert(incomeVariants).values({ name }).returning();
  if (!row) throw new Error("no variant");
  return row.id;
}

/** @param {string} name @param {{ landing?: boolean, spending?: boolean, archived?: boolean }} [flags] */
async function addAccount(name, flags = {}) {
  const [row] = await db
    .insert(accounts)
    .values({
      name,
      type: "transaction",
      isIncomeLanding: flags.landing ?? false,
      isSpending: flags.spending ?? false,
      archivedAt: flags.archived ? new Date() : null,
    })
    .returning();
  if (!row) throw new Error("no account");
  return row.id;
}

/** @param {string} variantId @param {string} name @param {{ archived?: boolean, inUse?: boolean }} [flags] */
async function addPlan(variantId, name, flags = {}) {
  const [row] = await db
    .insert(allocationPlans)
    .values({
      name,
      incomeVariantId: variantId,
      archivedAt: flags.archived ? new Date() : null,
      isInUse: flags.inUse ?? false,
    })
    .returning();
  if (!row) throw new Error("no plan");
  return row.id;
}

/**
 * @param {string} accountId
 * @param {string} appliedOn
 */
function snapshotFor(accountId, appliedOn) {
  return {
    version: /** @type {const} */ (1),
    payCadence: /** @type {const} */ ("fortnightly"),
    hasPrimaryPaySchedule: true,
    computedOn: appliedOn,
    appliedOn,
    grossPerMonthCents: 1_000_000,
    transfers: [{ accountId, accountName: "Somewhere", perPayCents: 12_300, perMonthCents: 26_650, isNoOp: false }],
  };
}

/**
 * An active version with the lines and goals a pre-change plan carried.
 *
 * @param {string} planId
 * @param {{
 *   activatedAt?: string | null,
 *   snapshot?: ReturnType<typeof snapshotFor> | null,
 *   lines?: { stage: number, basis: "from_fixed_costs" | "from_variable_essentials" | "pct_of_gross" | "pct_of_remaining" | "fixed_amount" | "sweep", label: string, value?: number | null, accountId: string }[],
 *   goals?: { 1?: number, 3?: number },
 * }} [options]
 */
async function addActiveVersion(planId, options = {}) {
  const [version] = await db
    .insert(allocationVersions)
    .values({
      planId,
      version: 1,
      status: "active",
      activatedAt: options.activatedAt === null ? null : new Date(options.activatedAt ?? "2026-01-01T00:00:00Z"),
      appliedSnapshot: options.snapshot ?? null,
    })
    .returning();
  if (!version) throw new Error("no version");
  const lines = options.lines ?? [];
  if (lines.length > 0) {
    await db.insert(allocationLines).values(
      lines.map((line, i) => ({
        versionId: version.id,
        stage: line.stage,
        basis: line.basis,
        label: line.label,
        value: line.value ?? null,
        accountId: line.accountId,
        sortOrder: i,
      })),
    );
  }
  for (const stage of /** @type {const} */ ([1, 3])) {
    const goal = options.goals?.[stage];
    if (goal !== undefined) await db.insert(allocationStageGoals).values({ versionId: version.id, stage, goalPct: goal });
  }
  return version.id;
}

/** @param {string} variantId @param {string} startsOn @param {string | null} [endsOn] */
async function schedule(variantId, startsOn, endsOn = null) {
  await db.insert(variantSchedule).values({ variantId, startsOn, endsOn });
}

async function inUsePlanIds() {
  const rows = await db.select({ id: allocationPlans.id }).from(allocationPlans).where(eq(allocationPlans.isInUse, true));
  return rows.map((r) => r.id).sort();
}

async function spendingAccountIds() {
  const rows = await db.select({ id: accounts.id }).from(accounts).where(eq(accounts.isSpending, true));
  return rows.map((r) => r.id);
}

/** @param {string} key */
async function setting(key) {
  const [row] = await db.select().from(settings).where(eq(settings.key, key));
  return row?.value;
}

async function allSettings() {
  const rows = await db.select().from(settings);
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}

describe("PLAN_MODEL_BACKFILL", () => {
  it("is a list of plain statements, without parameters or psql commands", () => {
    expect(PLAN_MODEL_BACKFILL.length).toBeGreaterThan(0);
    for (const statement of PLAN_MODEL_BACKFILL) {
      expect(statement).not.toMatch(/\$\d/);
      expect(statement).not.toMatch(/^\\/m);
      expect(statement).not.toMatch(/;\s*$/);
    }
  });

  it("is a no-op on an empty database", async () => {
    await runBackfill();
    expect(await allSettings()).toEqual({});
    expect(await inUsePlanIds()).toEqual([]);
    expect(await spendingAccountIds()).toEqual([]);
  });

  describe("plans in use", () => {
    it("puts the latest-applied plan of each variant in use, ties by plan id", async () => {
      const usual = await addVariant("Usual");
      const gov = await addVariant("PL Gov");
      const older = await addPlan(usual, "Older");
      const newer = await addPlan(usual, "Newer");
      const govOnly = await addPlan(gov, "Gov plan");
      await addActiveVersion(older, { activatedAt: "2026-01-01T00:00:00Z" });
      await addActiveVersion(newer, { activatedAt: "2026-03-01T00:00:00Z" });
      await addActiveVersion(govOnly, { activatedAt: "2025-01-01T00:00:00Z" });
      // Same instant: the lower plan id wins, whichever was inserted first.
      const tieVariant = await addVariant("Tie");
      const tieA = await addPlan(tieVariant, "Tie A");
      const tieB = await addPlan(tieVariant, "Tie B");
      await addActiveVersion(tieA, { activatedAt: "2026-02-01T00:00:00Z" });
      await addActiveVersion(tieB, { activatedAt: "2026-02-01T00:00:00Z" });

      await runBackfill();

      expect(await inUsePlanIds()).toEqual([newer, govOnly, [tieA, tieB].sort()[0]].sort());
    });

    it("never puts an archived plan in use, even when it is the newest", async () => {
      const variant = await addVariant("Usual");
      const live = await addPlan(variant, "Live");
      const archived = await addPlan(variant, "Archived", { archived: true });
      await addActiveVersion(live, { activatedAt: "2026-01-01T00:00:00Z" });
      await addActiveVersion(archived, { activatedAt: "2026-06-01T00:00:00Z" });

      await runBackfill();

      expect(await inUsePlanIds()).toEqual([live]);
    });

    it("skips a plan with no active version", async () => {
      const variant = await addVariant("Usual");
      await addPlan(variant, "Empty");
      await runBackfill();
      expect(await inUsePlanIds()).toEqual([]);
    });

    it("leaves things alone when a live plan is already in use", async () => {
      const usual = await addVariant("Usual");
      const gov = await addVariant("PL Gov");
      const chosen = await addPlan(usual, "Chosen", { inUse: true });
      const other = await addPlan(gov, "Other");
      await addActiveVersion(chosen);
      await addActiveVersion(other);

      await runBackfill();

      expect(await inUsePlanIds()).toEqual([chosen]);
    });

    it("runs when the only plan in use has been archived", async () => {
      const variant = await addVariant("Usual");
      await addPlan(variant, "Gone", { archived: true, inUse: true });
      const live = await addPlan(variant, "Live");
      await addActiveVersion(live);

      await runBackfill();

      expect(await inUsePlanIds()).toContain(live);
    });
  });

  describe("the spending account", () => {
    it("finds the account on the essentials line, and never the landing account", async () => {
      const landing = await addAccount("Income + Bills", { landing: true });
      const spending = await addAccount("2UP");
      const variant = await addVariant("Usual");
      const plan = await addPlan(variant, "Usual");
      await addActiveVersion(plan, {
        lines: [
          { stage: 1, basis: "from_fixed_costs", label: "Fixed", accountId: landing },
          { stage: 1, basis: "from_variable_essentials", label: "Variable", accountId: spending },
        ],
      });

      await runBackfill();

      expect(await spendingAccountIds()).toEqual([spending]);
    });

    it("sets none when essentials stayed in the landing account", async () => {
      const landing = await addAccount("Income + Bills", { landing: true });
      const variant = await addVariant("Usual");
      const plan = await addPlan(variant, "Usual");
      await addActiveVersion(plan, {
        lines: [{ stage: 1, basis: "from_variable_essentials", label: "Variable", accountId: landing }],
      });

      await runBackfill();

      expect(await spendingAccountIds()).toEqual([]);
    });

    it("sets none for an archived account or a version with no essentials line", async () => {
      const archived = await addAccount("Old", { archived: true });
      const other = await addAccount("Other");
      const variant = await addVariant("Usual");
      const plan = await addPlan(variant, "Usual");
      await addActiveVersion(plan, {
        lines: [{ stage: 1, basis: "from_variable_essentials", label: "Variable", accountId: archived }],
      });
      await runBackfill();
      expect(await spendingAccountIds()).toEqual([]);

      const second = await addVariant("Second");
      const secondPlan = await addPlan(second, "Second");
      await addActiveVersion(secondPlan, { lines: [{ stage: 2, basis: "pct_of_gross", label: "Save", value: 5, accountId: other }] });
      await runBackfill();
      expect(await spendingAccountIds()).toEqual([]);
    });

    it("leaves an existing spending account alone", async () => {
      const landing = await addAccount("Income + Bills", { landing: true });
      const chosen = await addAccount("Chosen", { spending: true });
      const fromPlan = await addAccount("From the plan");
      const variant = await addVariant("Usual");
      const plan = await addPlan(variant, "Usual");
      await addActiveVersion(plan, {
        lines: [
          { stage: 1, basis: "from_fixed_costs", label: "Fixed", accountId: landing },
          { stage: 1, basis: "from_variable_essentials", label: "Variable", accountId: fromPlan },
        ],
      });

      await runBackfill();

      expect(await spendingAccountIds()).toEqual([chosen]);
    });
  });

  describe("the reference version", () => {
    /**
     * Two variants, each with one plan that sends essentials to its own account,
     * and goals that differ so the source can be told apart.
     */
    async function twoVariants() {
      const landing = await addAccount("Income + Bills", { landing: true });
      const accountA = await addAccount("Account A");
      const accountB = await addAccount("Account B");
      const variantA = await addVariant("A");
      const variantB = await addVariant("B");
      const planA = await addPlan(variantA, "Plan A");
      const planB = await addPlan(variantB, "Plan B");
      const snapA = snapshotFor(accountA, "2026-02-01");
      const snapB = snapshotFor(accountB, "2026-03-01");
      const lineSet = (/** @type {string} */ account, /** @type {string} */ prefix) => [
        { stage: 1, basis: /** @type {const} */ ("from_fixed_costs"), label: "Fixed", accountId: landing },
        { stage: 1, basis: /** @type {const} */ ("from_variable_essentials"), label: "Variable", accountId: account },
        { stage: 2, basis: /** @type {const} */ ("pct_of_gross"), label: `${prefix} save`, value: 5, accountId: account },
        { stage: 3, basis: /** @type {const} */ ("pct_of_remaining"), label: `${prefix} one`, value: 60, accountId: account },
        { stage: 3, basis: /** @type {const} */ ("pct_of_remaining"), label: `${prefix} two`, value: 40, accountId: account },
      ];
      // B applied later, so without a schedule B is the reference.
      const versionA = await addActiveVersion(planA, {
        activatedAt: "2026-02-01T00:00:00Z",
        snapshot: snapA,
        goals: { 1: 45, 3: 12 },
        lines: lineSet(accountA, "A"),
      });
      const versionB = await addActiveVersion(planB, {
        activatedAt: "2026-03-01T00:00:00Z",
        snapshot: snapB,
        goals: { 1: 50, 3: 10 },
        lines: lineSet(accountB, "B"),
      });
      return { accountA, accountB, variantA, variantB, planA, planB, versionA, versionB, snapA, snapB };
    }

    it("without a schedule, takes goals, splits, the bank record and the account from the latest applied plan", async () => {
      const x = await twoVariants();

      await runBackfill();

      expect(await spendingAccountIds()).toEqual([x.accountB]);
      expect(await setting("costsGoalPct")).toBe(50);
      expect(await setting("leftoverGoalPct")).toBe(10);
      expect(await setting("leftoverSplits")).toEqual([
        { label: "B one", share: 60 },
        { label: "B two", share: 40 },
      ]);
      expect(await setting("bankTransfers")).toEqual({
        version: 1,
        from: "2026-03-01",
        planId: x.planB,
        versionId: x.versionB,
        snapshot: x.snapB,
      });
    });

    it("prefers the plan for the variant scheduled today, even when another was applied later", async () => {
      const x = await twoVariants();
      await schedule(x.variantA, await dayOffset(-10), await dayOffset(10));
      // Not today yet, so it must not count.
      await schedule(x.variantB, await dayOffset(10), null);

      await runBackfill();

      expect(await spendingAccountIds()).toEqual([x.accountA]);
      expect(await setting("costsGoalPct")).toBe(45);
      expect(await setting("leftoverGoalPct")).toBe(12);
      expect(await setting("leftoverSplits")).toEqual([
        { label: "A one", share: 60 },
        { label: "A two", share: 40 },
      ]);
      expect(bankRecordSchema.parse(await setting("bankTransfers")).planId).toBe(x.planA);
    });

    it("treats an entry as running up to the day before it ends", async () => {
      const x = await twoVariants();
      await schedule(x.variantA, await dayOffset(-10), today);
      await runBackfill();
      // A ended today, so B (latest applied) is the reference.
      expect(await spendingAccountIds()).toEqual([x.accountB]);
    });

    it("copes with several schedule entries covering today", async () => {
      const x = await twoVariants();
      await schedule(x.variantA, await dayOffset(-5), null);
      await schedule(x.variantB, await dayOffset(-3), null);
      await schedule(x.variantA, await dayOffset(-1), await dayOffset(4));

      await runBackfill();

      // Both are scheduled, so the latest applied of the two wins.
      expect(await spendingAccountIds()).toEqual([x.accountB]);
      expect(bankRecordSchema.parse(await setting("bankTransfers")).planId).toBe(x.planB);
    });

    it("writes values the settings and bank schemas accept", async () => {
      await twoVariants();
      await runBackfill();

      const values = await allSettings();
      expect(updateSettingsSchema.safeParse({
        costsGoalPct: values.costsGoalPct,
        leftoverGoalPct: values.leftoverGoalPct,
        leftoverSplits: values.leftoverSplits,
      }).success).toBe(true);
      expect(z.array(leftoverSplitSchema).safeParse(values.leftoverSplits).success).toBe(true);
      const record = bankRecordSchema.parse(values.bankTransfers);
      expect(appliedSnapshotSchema.parse(record.snapshot).appliedOn).toBe(record.from);
    });

    it("inserts nothing for goals, splits or the bank record the version does not have", async () => {
      const landing = await addAccount("Income + Bills", { landing: true });
      const spending = await addAccount("2UP");
      const variant = await addVariant("Usual");
      const plan = await addPlan(variant, "Usual");
      await addActiveVersion(plan, {
        snapshot: null,
        goals: { 1: 50 },
        lines: [
          { stage: 1, basis: "from_fixed_costs", label: "Fixed", accountId: landing },
          { stage: 1, basis: "from_variable_essentials", label: "Variable", accountId: spending },
          { stage: 3, basis: "pct_of_remaining", label: "Zero", value: 0, accountId: spending },
        ],
      });

      await runBackfill();

      expect(await allSettings()).toEqual({ costsGoalPct: 50 });
    });

    it("keeps only splits the settings schema would accept", async () => {
      const spending = await addAccount("2UP");
      const variant = await addVariant("Usual");
      const plan = await addPlan(variant, "Usual");
      await addActiveVersion(plan, {
        lines: [
          { stage: 3, basis: "sweep", label: "x".repeat(120), value: 5000, accountId: spending },
          ...Array.from({ length: 14 }, (_, i) => ({
            stage: 3,
            basis: /** @type {const} */ ("pct_of_remaining"),
            label: `Split ${i}`,
            value: 1,
            accountId: spending,
          })),
          { stage: 3, basis: "pct_of_gross", label: "Not a split", value: 5, accountId: spending },
        ],
      });

      await runBackfill();

      const splits = z.array(leftoverSplitSchema).max(12).parse(await setting("leftoverSplits"));
      expect(splits).toHaveLength(12);
      expect(splits[0]).toEqual({ label: "x".repeat(80), share: 100 });
      expect(splits.map((s) => s.label)).not.toContain("Not a split");
    });

    it("leaves existing goals, splits and bank record alone", async () => {
      await twoVariants();
      await db.insert(settings).values([
        { key: "costsGoalPct", value: 33 },
        // A JSON null, which is how a cleared goal is stored.
        { key: "leftoverGoalPct", value: sql`'null'::jsonb` },
        { key: "leftoverSplits", value: [{ label: "Mine", share: 100 }] },
        { key: "bankTransfers", value: { chosen: true } },
      ]);

      await runBackfill();

      expect(await setting("costsGoalPct")).toBe(33);
      expect(await setting("leftoverGoalPct")).toBeNull();
      expect(await setting("leftoverSplits")).toEqual([{ label: "Mine", share: 100 }]);
      expect(await setting("bankTransfers")).toEqual({ chosen: true });
    });
  });

  it("changes nothing when run a second time", async () => {
    const landing = await addAccount("Income + Bills", { landing: true });
    const spending = await addAccount("2UP");
    const variant = await addVariant("Usual");
    const plan = await addPlan(variant, "Usual");
    await addActiveVersion(plan, {
      snapshot: snapshotFor(spending, "2026-02-01"),
      goals: { 1: 50, 3: 10 },
      lines: [
        { stage: 1, basis: "from_fixed_costs", label: "Fixed", accountId: landing },
        { stage: 1, basis: "from_variable_essentials", label: "Variable", accountId: spending },
        { stage: 3, basis: "pct_of_remaining", label: "Rest", value: 100, accountId: spending },
      ],
    });

    await runBackfill();
    const first = {
      settings: await allSettings(),
      plans: await db.select().from(allocationPlans),
      accounts: await db.select().from(accounts),
    };
    const stamps = await db.select({ key: settings.key, updatedAt: settings.updatedAt }).from(settings);

    await runBackfill();

    expect(await allSettings()).toEqual(first.settings);
    expect(await db.select().from(allocationPlans)).toEqual(first.plans);
    expect(await db.select().from(accounts)).toEqual(first.accounts);
    expect(await db.select({ key: settings.key, updatedAt: settings.updatedAt }).from(settings)).toEqual(stamps);
    expect(Object.keys(first.settings).sort()).toEqual(["bankTransfers", "costsGoalPct", "leftoverGoalPct", "leftoverSplits"]);
  });

  it("is contained, statement for statement, in the migration file", () => {
    const file = fileURLToPath(
      new URL("../../../../packages/schema/migrations/0017_plans_in_use_and_paydays.sql", import.meta.url),
    );
    const migration = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
    let from = 0;
    for (const statement of PLAN_MODEL_BACKFILL) {
      const at = migration.indexOf(`${statement.replace(/\r\n/g, "\n")};`, from);
      // In order, each followed by its own terminator.
      expect(at, statement.slice(0, 60)).toBeGreaterThanOrEqual(from);
      from = at + statement.length;
    }
  });
});

describe("the partial unique indexes", () => {
  it("refuse a second live plan in use for one variant", async () => {
    const variant = await addVariant("Usual");
    await addPlan(variant, "One", { inUse: true });
    await expect(addPlan(variant, "Two", { inUse: true })).rejects.toThrow();
  });

  it("allow one in use per variant, and any number not in use", async () => {
    const usual = await addVariant("Usual");
    const gov = await addVariant("PL Gov");
    await addPlan(usual, "One", { inUse: true });
    await addPlan(gov, "Two", { inUse: true });
    await addPlan(usual, "Three");
    await addPlan(usual, "Four");
    expect(await inUsePlanIds()).toHaveLength(2);
  });

  it("do not count an archived plan in use", async () => {
    const variant = await addVariant("Usual");
    await addPlan(variant, "Archived", { inUse: true, archived: true });
    await addPlan(variant, "Live", { inUse: true });
    await addPlan(variant, "Archived too", { inUse: true, archived: true });
    expect(await inUsePlanIds()).toHaveLength(3);
  });

  it("refuse a second live spending account", async () => {
    await addAccount("One", { spending: true });
    await expect(addAccount("Two", { spending: true })).rejects.toThrow();
  });

  it("do not count an archived spending account", async () => {
    await addAccount("Old", { spending: true, archived: true });
    await addAccount("Live", { spending: true });
    await addAccount("Older", { spending: true, archived: true });
    expect(await spendingAccountIds()).toHaveLength(3);
  });
});
