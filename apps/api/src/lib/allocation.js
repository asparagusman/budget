import {
  addDaysIso,
  composeAllocationLines,
  computeAllocation,
  diffAllocations,
  equivalent,
  householdStageGoals,
  mustAt,
  mustGet,
  resolveVariant,
} from "@budget/engine";
import {
  allocationLines,
  allocationPlans,
  allocationVersions,
  appliedSnapshotSchema,
  incomeVariants,
  leftoverSplitSchema,
} from "@budget/schema";
import { and, desc, eq, inArray, isNull, ne } from "drizzle-orm";
import { snapshotAsResult, writeBankRecord } from "./bank.js";
import { computeContribution, projectActiveBills } from "./bills.js";
import { todayIso } from "./dates.js";
import { computeVariantTotals, payScheduleForVariant, payScheduleOn } from "./income.js";
import { summarizeVariableCosts } from "./variable-costs.js";

/** @import { AllocationLine, AllocationResult, Cadence, Cents, IsoDate } from "@budget/engine" */
/** @import { AppliedSnapshot, BankRecord } from "@budget/schema" */

/**
 * @typedef {{
 *   id: string,
 *   versionId: string,
 *   stage: number,
 *   category: string | null,
 *   label: string,
 *   basis: AllocationLine["basis"],
 *   value: number | null,
 *   goalPct: number | null,
 *   accountId: string,
 *   sortOrder: number,
 * }} StoredAllocationLine An `allocation_lines` row as Drizzle returns it.
 *
 * `category` is still on the row and is deliberately never read — see the
 * column's own comment in packages/schema/src/tables/allocation.js. Rows at
 * stage 1 and 3 are old history: a plan holds its middle section (stage 2)
 * only, and the rest is built on every compute.
 */

/**
 * @typedef {{
 *   id: string,
 *   planId: string,
 *   version: number,
 *   status: "draft" | "active" | "archived",
 *   basedOnVersionId: string | null,
 *   note: string | null,
 *   createdBy: string | null,
 *   createdAt: Date,
 *   activatedAt: Date | null,
 *   discardedAt: Date | null,
 *   revision: number,
 *   appliedSnapshot?: unknown,
 * }} StoredAllocationVersion
 *
 * `appliedSnapshot` is raw jsonb — read it through `readAppliedSnapshot`,
 * never directly.
 */

/** @typedef {import("@budget/schema").Db | import("@budget/schema").Tx} DbOrTx */

// Four years, and the number is load-bearing. `billsContribution`
// annualises a window as `total * 365.25 / days`, which only divides exactly
// when the window is a whole multiple of 365.25 days — 1461 is the smallest
// one that is also a whole number of calendar years (four years always
// contain exactly one leap day). At 365 days the same call inflates every
// figure by 0.07%: harmless on the /costs/fixed insight screen, $2/month of
// invented cost here, where the output is a transfer amount typed into a
// bank. On a 1461-day window every month-based cadence lands on its exact
// conventional rate (a monthly bill 48 times, quarterly 16, yearly 4), so
// the fixed total the allocation deducts matches the sum of the bills'
// own monthly equivalents to the cent. No window does that for a weekly or
// fortnightly bill — 1461 days holds 104 or 105 fortnights depending on
// `on` — so the engine prices those at 52 or 26 a year instead of counting
// them, and the transfer no longer moves when nothing but the date has
// (`billsContribution`).
//
// It looks FORWARD from `on` rather than straddling it: money set aside now
// pays bills that haven't happened yet, so an escalating bill's future
// amount is the one to fund, and a past actual (which a straddling window
// would average in) is not. The trade-off is that a steeply escalating bill
// reads as its four-year average rather than today's amount — deliberately
// the conservative direction.
const FIXED_COST_WINDOW_DAYS = 1461;

// What the household's goals read as before anyone has set them.
const DEFAULT_COSTS_GOAL_PCT = 50;
const DEFAULT_LEFTOVER_GOAL_PCT = 10;

/**
 * The household's cost and leftover goals and the notional leftover splits,
 * from settings. A key that was never written falls back to the default; a key
 * written as null is a goal the household cleared, and stays cleared.
 *
 * @param {DbOrTx} db
 */
async function loadHouseholdPlanSettings(db) {
  const rows = await db.query.settings.findMany({
    where: (s, { inArray: inArrayCol }) => inArrayCol(s.key, ["costsGoalPct", "leftoverGoalPct", "leftoverSplits"]),
  });
  const byKey = new Map(rows.map((r) => [r.key, r.value]));

  /**
   * @param {string} key
   * @param {number} fallback
   * @returns {number | null}
   */
  const goal = (key, fallback) => {
    if (!byKey.has(key)) return fallback;
    const value = byKey.get(key);
    return typeof value === "number" ? value : null;
  };

  const splits = leftoverSplitSchema.array().safeParse(byKey.get("leftoverSplits"));
  return {
    costsGoalPct: goal("costsGoalPct", DEFAULT_COSTS_GOAL_PCT),
    leftoverGoalPct: goal("leftoverGoalPct", DEFAULT_LEFTOVER_GOAL_PCT),
    leftoverSplits: splits.success ? splits.data : [],
  };
}

/**
 * Everything `AllocationInput` needs except the plan's own gross and lines —
 * assembled from the phases that own each figure, never recomputed here
 * (phases/08-allocation.md "/allocation/compute": "It computes nothing
 * itself").
 *
 * The pay schedule comes from `variantId` when one is given (previewing a
 * variant on the payday it would really arrive on), else from the variant the
 * schedule resolves for `on`, else from whatever payday is ours on `on`.
 * `variantId` on the result is the variant that choice was made for.
 *
 * `payCadence` falls back to monthly when no pay schedule exists, with a
 * warning, rather than failing the whole request: the per-month figures are
 * still true and the screen stays usable. Same convention as income's "no pay
 * schedule -> per-pay is null", except the engine has no null cadence to hand
 * it.
 *
 * @param {import("@budget/schema").Db} db
 * @param {IsoDate} on
 * @param {{ variantId?: string | null }} [options]
 */
export async function loadAllocationContext(db, on, { variantId = null } = {}) {
  const window = { from: on, to: addDaysIso(on, FIXED_COST_WINDOW_DAYS) };

  const [landingAccount, spendingAccount, scheduleRows, variableSummary, projected, household] = await Promise.all([
    db.query.accounts.findFirst({
      where: (a, { and: andCol, eq: eqCol, isNull: isNullCol }) =>
        andCol(eqCol(a.isIncomeLanding, true), isNullCol(a.archivedAt)),
    }),
    db.query.accounts.findFirst({
      where: (a, { and: andCol, eq: eqCol, isNull: isNullCol }) =>
        andCol(eqCol(a.isSpending, true), isNullCol(a.archivedAt)),
    }),
    db.query.variantSchedule.findMany({}),
    summarizeVariableCosts(db, on),
    projectActiveBills(db, window),
    loadHouseholdPlanSettings(db),
  ]);

  const resolution = resolveVariant(
    scheduleRows.map((row) => ({ variantId: row.variantId, startsOn: row.startsOn, endsOn: row.endsOn })),
    on,
  );
  const payVariantId = variantId ?? resolution.variantId;
  const paySchedule = payVariantId ? await payScheduleForVariant(db, payVariantId) : await payScheduleOn(db, on);

  /** @type {{ code: string, message: string }[]} */
  const warnings = [];
  if (!paySchedule) {
    warnings.push({
      code: "no_primary_pay_schedule",
      message: "No primary pay schedule is set — transfer amounts are shown per month, not per pay.",
    });
  }
  if (!landingAccount) {
    warnings.push({
      code: "no_income_landing_account",
      message: "No account is flagged as income landing — mark one in Accounts before allocating.",
    });
  }
  if (!spendingAccount) {
    warnings.push({
      code: "no_spending_account",
      message:
        "No account is flagged as the spending account — essentials and the leftover stay in the income-landing account until you mark one in Accounts.",
    });
  }
  // Only the bill warnings that name a real problem with the data; a missing
  // pay schedule is already covered above, and variable-cost budget gaps
  // reach the operator on their own screen.
  warnings.push(...projected.warnings.map((w) => ({ code: w.code, message: w.message })));

  const fixedContribution = computeContribution(projected.allInstances, window, paySchedule);

  return {
    on,
    window,
    paySchedule,
    payCadence: /** @type {Cadence} */ (paySchedule?.cadence ?? "monthly"),
    hasPrimaryPaySchedule: paySchedule !== null,
    incomeLandingAccountId: landingAccount?.id ?? null,
    spendingAccountId: spendingAccount?.id ?? null,
    costsGoalPct: household.costsGoalPct,
    leftoverGoalPct: household.leftoverGoalPct,
    leftoverSplits: household.leftoverSplits,
    variantId: payVariantId,
    fixedTotalPerMonthCents: fixedContribution.perMonthCents,
    // The same `computeContribution` call the monthly figure above comes from,
    // exposed rather than recomputed: the dashboard reports a per-pay bills
    // contribution and must show the cent /costs/fixed shows
    // (phases/10-dashboard.md "The dashboard computes nothing"). Null when no
    // pay schedule is set, the repo-wide convention for a per-pay figure with
    // no cadence to express it in.
    fixedTotalPerPayCents: fixedContribution.perPayCents,
    variableEssentialsPerMonthCents: variableSummary.essentialPerMonthCents,
    variableNonEssentialPerMonthCents: variableSummary.nonEssentialPerMonthCents,
    // Phase 07's whole summary, not just the two totals the engine deducts —
    // the dashboard reports the trailing average against budget, and a second
    // `summarizeVariableCosts` call for it would be four more queries for data
    // already in hand.
    variableSummary,
    resolvedVariantId: resolution.variantId,
    resolutionDiagnostics: resolution.diagnostics,
    warnings,
  };
}

/** @typedef {Awaited<ReturnType<typeof loadAllocationContext>>} AllocationContext */

/**
 * A variant's gross per month — phase 05's own totals helper, so the figure
 * matches what /income reports for the same variant to the cent.
 *
 * @param {import("@budget/schema").Db} db
 * @param {string} variantId
 * @returns {Promise<Cents>}
 */
export async function variantGrossPerMonthCents(db, variantId) {
  const lines = await db.query.incomeLines.findMany({
    where: (l, { eq: eqCol }) => eqCol(l.variantId, variantId),
  });
  return computeVariantTotals(lines, null).totalCents.perMonth;
}

const INJECTED_BASES = /** @type {const} */ (["from_fixed_costs", "from_variable_essentials"]);

/** @param {AllocationLine["basis"]} basis */
export function isInjectedBasis(basis) {
  return /** @type {readonly string[]} */ (INJECTED_BASES).includes(basis);
}

/**
 * The rows a plan actually holds: its middle section. Old rows at stage 1 and 3
 * (and anything carrying an injected basis) stay in the table as history and
 * are never read as part of a plan.
 *
 * @template {{ stage: number, basis: AllocationLine["basis"] }} T
 * @param {T[]} rows
 * @returns {T[]}
 */
export function middleLineRows(rows) {
  return rows.filter((row) => row.stage === 2 && !isInjectedBasis(row.basis));
}

/**
 * Stored rows -> the engine's pure `AllocationLine` shape, in evaluation
 * order (stage, then the operator's own ordering within it).
 *
 * @param {StoredAllocationLine[]} rows
 * @returns {AllocationLine[]}
 */
export function toEngineLines(rows) {
  return [...rows]
    .sort((a, b) => a.stage - b.stage || a.sortOrder - b.sortOrder || a.label.localeCompare(b.label))
    .map((row) => ({
      id: row.id,
      stage: row.stage,
      label: row.label,
      basis: row.basis,
      value: row.value,
      goalPct: row.goalPct,
      accountId: row.accountId,
    }));
}

/**
 * The full list the engine divides: the plan's middle lines with the fixed
 * costs, essentials and leftover lines built around them.
 *
 * @param {AllocationContext} context
 * @param {StoredAllocationLine[]} lineRows
 * @returns {AllocationLine[]}
 */
export function versionLines(context, lineRows) {
  return composeAllocationLines({
    middleLines: toEngineLines(middleLineRows(lineRows)),
    // Guarded by the caller, which refuses the request when no account is
    // flagged — an empty string here would silently invent a destination.
    incomeLandingAccountId: /** @type {string} */ (context.incomeLandingAccountId),
    spendingAccountId: context.spendingAccountId,
  });
}

/**
 * @param {StoredAllocationLine} row
 */
export function serializeLine(row) {
  return {
    id: row.id,
    versionId: row.versionId,
    stage: row.stage,
    label: row.label,
    basis: row.basis,
    value: row.value,
    goalPct: row.goalPct,
    accountId: row.accountId,
    sortOrder: row.sortOrder,
  };
}

/**
 * Timestamps go out as ISO strings rather than `Date`s: the RPC client reads
 * these back off `res.json()`, where a Date has already become a string
 * anyway — sending one keeps the type honest about what actually arrives.
 *
 * Only the middle lines go out: the editor must never see, or save back, the
 * old stage 1 and 3 rows.
 *
 * @param {StoredAllocationVersion} version
 * @param {StoredAllocationLine[]} lineRows
 * @param {{ createdByName?: string | null }} [extra]
 */
export function serializeVersion(version, lineRows, extra = {}) {
  return {
    id: version.id,
    planId: version.planId,
    version: version.version,
    status: version.status,
    basedOnVersionId: version.basedOnVersionId,
    note: version.note,
    createdBy: version.createdBy,
    createdByName: extra.createdByName ?? null,
    createdAt: version.createdAt.toISOString(),
    activatedAt: version.activatedAt ? version.activatedAt.toISOString() : null,
    // Set when a draft with edits was thrown away; the history marks it and
    // offers Restore.
    discardedAt: version.discardedAt ? version.discardedAt.toISOString() : null,
    // Counts saves of a draft; a save sends the one it started from.
    revision: version.revision,
    lines: [...middleLineRows(lineRows)]
      .sort((a, b) => a.sortOrder - b.sortOrder || a.label.localeCompare(b.label))
      .map(serializeLine),
    // What the standing transfers were set to when this version was applied.
    // Null for a draft, for a version applied while its variant wasn't running,
    // and for one applied before amounts were recorded — "not recorded", never
    // a recomputation passed off as one.
    applied: readAppliedSnapshot(version),
  };
}

/**
 * The engine call, and the only place in `apps/api` that makes it. Returns
 * `AllocationResult` verbatim — no post-processing, no arithmetic of its own
 * (phases/08-allocation.md: "No allocation arithmetic exists outside
 * packages/engine"). The cost and leftover goals are the household's.
 *
 * @param {AllocationContext} context
 * @param {Cents} grossPerMonthCents
 * @param {StoredAllocationLine[]} lineRows
 * @returns {AllocationResult}
 */
export function computeVersionAllocation(context, grossPerMonthCents, lineRows) {
  return computeAllocation({
    grossPerMonthCents,
    payCadence: context.payCadence,
    fixedTotalPerMonthCents: context.fixedTotalPerMonthCents,
    variableEssentialsPerMonthCents: context.variableEssentialsPerMonthCents,
    variableNonEssentialPerMonthCents: context.variableNonEssentialPerMonthCents,
    incomeLandingAccountId: /** @type {string} */ (context.incomeLandingAccountId),
    lines: versionLines(context, lineRows),
    stageGoals: householdStageGoals({
      costsGoalPct: context.costsGoalPct,
      leftoverGoalPct: context.leftoverGoalPct,
    }),
  });
}

/**
 * The assembled inputs, echoed back so the screen can state what the
 * numbers were computed from — and assert the transfer total against gross
 * — without a second round trip or a conversion of its own.
 *
 * @param {AllocationContext} context
 * @param {Cents} grossPerMonthCents
 */
export function serializeInputs(context, grossPerMonthCents) {
  return {
    on: context.on,
    payCadence: context.payCadence,
    hasPrimaryPaySchedule: context.hasPrimaryPaySchedule,
    grossPerMonthCents,
    grossPerPayCents: equivalent(grossPerMonthCents, "monthly", context.payCadence),
    fixedTotalPerMonthCents: context.fixedTotalPerMonthCents,
    variableEssentialsPerMonthCents: context.variableEssentialsPerMonthCents,
    variableNonEssentialPerMonthCents: context.variableNonEssentialPerMonthCents,
    incomeLandingAccountId: context.incomeLandingAccountId,
    spendingAccountId: context.spendingAccountId,
    costsGoalPct: context.costsGoalPct,
    leftoverGoalPct: context.leftoverGoalPct,
    leftoverSplits: context.leftoverSplits,
    variantId: context.variantId,
    resolvedVariantId: context.resolvedVariantId,
    resolutionDiagnostics: context.resolutionDiagnostics,
    fixedCostWindow: context.window,
  };
}

const BASES_NEEDING_VALUE = /** @type {const} */ ([
  "pct_of_gross",
  "pct_of_remaining",
  "fixed_amount",
  "sweep",
]);

/**
 * Whether a line's `value` is required, and what it must look like, depends
 * on its `basis` — a semantic rule rather than a shape rule, so it lives
 * here rather than in Zod (same split as bills' `amountModelFieldError`).
 *
 * @param {{ label: string, basis: AllocationLine["basis"], value: number | null }} line
 */
export function basisValueError(line) {
  if (isInjectedBasis(line.basis)) return null;

  if (/** @type {readonly string[]} */ (BASES_NEEDING_VALUE).includes(line.basis) && line.value === null) {
    return `"${line.label}" needs a value.`;
  }
  if (
    (line.basis === "pct_of_gross" || line.basis === "pct_of_remaining") &&
    line.value !== null &&
    line.value > 100
  ) {
    return `"${line.label}" is a percentage — 100 is the most it can be.`;
  }
  if (line.basis === "fixed_amount" && line.value !== null && !Number.isInteger(line.value)) {
    return `"${line.label}" is a fixed amount in whole cents.`;
  }
  return null;
}

/**
 * The first problem with a set of lines about to be saved, as an
 * `invalid_request` message — or a 404 when a destination account has gone.
 * One check for the three places lines come in (PUT lines, creating a plan
 * with lines, and import), so they can't drift.
 *
 * @param {import("@budget/schema").Db | import("@budget/schema").Tx} db
 * @param {{ label: string, basis: AllocationLine["basis"], value: number | null, accountId: string }[]} lines
 * @returns {Promise<{ status: 400 | 404, code: "invalid_request" | "not_found", message: string } | null>}
 */
export async function checkLines(db, lines) {
  for (const line of lines) {
    const valueError = basisValueError(line);
    if (valueError) return { status: 400, code: "invalid_request", message: valueError };
  }
  const accountIds = Array.from(new Set(lines.map((l) => l.accountId)));
  if (accountIds.length > 0) {
    const accounts = await db.query.accounts.findMany({ where: (a, { inArray: inArrayCol }) => inArrayCol(a.id, accountIds) });
    if (accounts.length !== accountIds.length) {
      return { status: 404, code: "not_found", message: "A destination account no longer exists." };
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Schedule and the plan in use
// ---------------------------------------------------------------------------

/**
 * @param {DbOrTx} db
 */
export async function loadScheduleEntries(db) {
  const rows = await db.query.variantSchedule.findMany({});
  return rows.map((row) => ({ variantId: row.variantId, startsOn: row.startsOn, endsOn: row.endsOn }));
}

/**
 * Whether a variant is running on `on`, and if not, when it next starts.
 *
 * When the schedule names no variant (nothing scheduled, a gap or an overlap),
 * `resolveActiveAllocation` uses the plan in use if there is only one. So the
 * variant counts as running here too, unless another has a plan in use: saying
 * "nothing changes until it's scheduled" of a plan that decides today's
 * transfers would be false.
 *
 * @param {{ variantId: string, startsOn: IsoDate, endsOn: IsoDate | null }[]} entries
 * @param {string} variantId
 * @param {IsoDate} on
 * @param {string[]} inUseVariantIds the variants with a plan in use
 * @returns {{ running: boolean, startsOn: IsoDate | null }}
 */
export function variantEffect(entries, variantId, on, inUseVariantIds) {
  const resolved = resolveVariant(entries, on).variantId;
  const running = resolved === null ? inUseVariantIds.every((id) => id === variantId) : resolved === variantId;
  if (running) return { running: true, startsOn: null };
  const later = entries
    .filter((e) => e.variantId === variantId && e.startsOn > on)
    .map((e) => e.startsOn)
    .sort();
  return { running: false, startsOn: later[0] ?? null };
}

/**
 * Old stage 1 and 3 rows that a plan still holds and that moved money
 * differently from today's model. Two ways they can:
 *
 * - a line sent money somewhere else: a stage 1 line that isn't an injected
 *   total, or a stage 1 or 3 line to another account than the one costs and
 *   leftover now go to;
 * - money that stayed where the pay lands now moves: the plan had no essentials
 *   line, or its leftover lines didn't take everything that was left. Only when
 *   the spending account isn't the landing one, or it still goes nowhere.
 *
 * The rows are ignored either way, and the household should know its transfers
 * changed because of it. A plan with no old rows was made in today's model and
 * has nothing to say.
 *
 * @param {import("@budget/schema").Db} db
 * @param {AllocationContext} context
 * @param {StoredAllocationLine[]} lineRows
 * @returns {Promise<{ code: string, message: string } | null>}
 */
export async function ignoredLinesWarning(db, context, lineRows) {
  const landing = context.incomeLandingAccountId;
  const spendingOrLanding = context.spendingAccountId ?? landing;

  const ignored = lineRows.filter((row) => {
    if (row.stage === 2) return false;
    if (row.stage === 1) {
      if (!isInjectedBasis(row.basis)) return true;
      const expected = row.basis === "from_fixed_costs" ? landing : spendingOrLanding;
      return row.accountId !== expected;
    }
    return row.accountId !== spendingOrLanding;
  });

  const hasOldRows = lineRows.some((row) => row.stage !== 2);
  const spendingIsElsewhere = spendingOrLanding !== landing;
  const leftoverRows = lineRows.filter((row) => row.stage === 3);
  // A percentage in the last section is of what that section starts with, so
  // lines adding to 100 take everything, as a sweep does.
  const tookAllLeftover =
    leftoverRows.some((row) => row.basis === "sweep") ||
    (leftoverRows.length > 0 &&
      leftoverRows.every((row) => row.basis === "pct_of_remaining") &&
      leftoverRows.reduce((sum, row) => sum + Number(row.value ?? 0), 0) >= 100);
  const stayed = [];
  if (hasOldRows && spendingIsElsewhere) {
    if (!lineRows.some((row) => row.stage === 1 && row.basis === "from_variable_essentials")) stayed.push("the essentials");
    if (!tookAllLeftover) stayed.push("some of the leftover");
  }
  if (ignored.length === 0 && stayed.length === 0) return null;

  const sentences = [];
  if (ignored.length > 0) {
    const accounts = await db.query.accounts.findMany({
      where: (a, { inArray: inArrayCol }) => inArrayCol(a.id, ignored.map((r) => r.accountId)),
    });
    const nameById = new Map(accounts.map((a) => [a.id, a.name]));
    const list = ignored.map((r) => `"${r.label}" (to ${nameById.get(r.accountId) ?? "another account"})`).join(", ");
    sentences.push(
      `This plan still holds old cost or leftover lines that are no longer used: ${list}. Costs and leftover are now worked out for you and go to the spending account, so that money no longer goes where those lines said.`,
    );
  }
  if (stayed.length > 0) {
    sentences.push(
      `This plan used to leave ${stayed.join(" and ")} in the account your pay lands in. All of it now goes to the spending account, so check that transfer.`,
    );
  }
  return { code: "ignored_lines", message: sentences.join(" ") };
}

/**
 * Whether a plan being moved to another income stays in use: only if it was,
 * and that income has no plan in use already. Locks the income first, so this
 * and `applyPlan` queue rather than both see it free. Call inside a
 * transaction that already holds the plan's row.
 *
 * @param {import("@budget/schema").Tx} tx
 * @param {{ id: string, isInUse: boolean }} plan
 * @param {string} incomeVariantId
 */
export async function staysInUseOn(tx, plan, incomeVariantId) {
  await tx.select({ id: incomeVariants.id }).from(incomeVariants).where(eq(incomeVariants.id, incomeVariantId)).for("update");
  if (!plan.isInUse) return false;
  const taken = await tx
    .select({ id: allocationPlans.id })
    .from(allocationPlans)
    .where(
      and(
        eq(allocationPlans.incomeVariantId, incomeVariantId),
        eq(allocationPlans.isInUse, true),
        isNull(allocationPlans.archivedAt),
        ne(allocationPlans.id, plan.id),
      ),
    );
  return taken.length === 0;
}

/**
 * The household's allocation in force on `context.on`: the plan in use for the
 * variant the schedule resolves, if it has an active version. Phase 09's goal
 * contributions and projections both hang off it: an account's contribution is
 * that allocation's transfer to it, and nothing else.
 *
 * Never guesses which plan applies. If the resolved variant has no plan in use,
 * or nothing is scheduled while several plans are in use, this returns no
 * allocation and a warning saying so — contributions then read as zero, which
 * is honest, where picking a plan by name order would quietly attribute money
 * to the wrong destinations (phases/README.md "The one rule": conflicts are
 * surfaced, not resolved). Nothing scheduled and exactly one plan in use is
 * not a conflict — there is only one answer, so it is used, on its own
 * variant's income.
 *
 * `lines` are the composed lines the result was computed from.
 *
 * @param {import("@budget/schema").Db} db
 * @param {AllocationContext} context
 */
export async function resolveActiveAllocation(db, context) {
  const [plans, activeVersions] = await Promise.all([
    db.query.allocationPlans.findMany({
      where: (p, { and: andCol, eq: eqCol, isNull: isNullCol }) => andCol(eqCol(p.isInUse, true), isNullCol(p.archivedAt)),
    }),
    db.query.allocationVersions.findMany({ where: (v, { eq: eqCol }) => eqCol(v.status, "active") }),
  ]);
  const activeByPlan = new Map(activeVersions.map((v) => [v.planId, v]));

  /**
   * @param {string} code
   * @param {string} message
   */
  const none = (code, message) => ({
    plan: /** @type {null} */ (null),
    version: /** @type {null} */ (null),
    result: /** @type {null} */ (null),
    lines: /** @type {null} */ (null),
    grossPerMonthCents: /** @type {Cents} */ (0),
    warning: /** @type {{ code: string, message: string } | null} */ ({ code, message }),
  });
  const noActive = () =>
    none("no_active_allocation", "No plan is in use yet, so contributions to goals show as zero. Use one on Allocation.");

  let plan = null;
  if (context.resolvedVariantId) {
    plan = plans.find((p) => p.incomeVariantId === context.resolvedVariantId) ?? null;
    if (!plan) {
      const variant = await db.query.incomeVariants.findFirst({
        where: (v, { eq: eqCol }) => eqCol(v.id, context.resolvedVariantId ?? ""),
      });
      return none(
        "no_plan_for_variant",
        `On ${context.on} the income schedule runs ${variant?.name ?? "a variant"}, which has no plan in use. Contributions show as zero rather than using another variant's plan — use a plan for it on Allocation.`,
      );
    }
  } else if (plans.length === 1) {
    plan = mustAt(plans, 0, "plan in use");
  } else if (plans.length === 0) {
    return noActive();
  } else {
    return none(
      "ambiguous_active_allocation",
      `${plans.length} variants have a plan in use and the income schedule doesn't say which runs on ${context.on}. Contributions show as zero rather than being guessed — add a schedule entry on Income to say which variant is running.`,
    );
  }

  const version = activeByPlan.get(plan.id) ?? null;
  if (!version) return noActive();

  const [lineRows, grossPerMonthCents] = await Promise.all([
    linesForVersion(db, version.id),
    variantGrossPerMonthCents(db, plan.incomeVariantId),
  ]);

  const ignored = await ignoredLinesWarning(db, context, lineRows);
  return {
    plan,
    version,
    // Without an income-landing account the engine has no destination for
    // money nobody allocated, so there is nothing to compute — the same guard
    // /allocation/compute makes, minus the 400: goals are still readable.
    result: context.incomeLandingAccountId
      ? computeVersionAllocation(context, grossPerMonthCents, lineRows)
      : null,
    lines: context.incomeLandingAccountId ? versionLines(context, lineRows) : null,
    grossPerMonthCents,
    /** @type {{ code: string, message: string } | null} */
    warning: context.incomeLandingAccountId
      ? ignored
      : {
          code: "no_income_landing_account",
          message: "Mark an account as income landing in Accounts to see what each goal is currently funded by.",
        },
  };
}

/**
 * What is in force on `on`, with the variant's name: the one call the
 * dashboard's figures, `/allocation/bank` and the preview's `now` all share.
 *
 * @param {import("@budget/schema").Db} db
 * @param {IsoDate} on
 */
export async function loadInForce(db, on) {
  const context = await loadAllocationContext(db, on);
  const allocation = await resolveActiveAllocation(db, context);
  const variant = allocation.plan
    ? ((await db.query.incomeVariants.findFirst({
        where: (v, { eq: eqCol }) => eqCol(v.id, allocation.plan?.incomeVariantId ?? ""),
      })) ?? null)
    : null;
  return { context, allocation, variant };
}

// ---------------------------------------------------------------------------
// Version lifecycle. Draft creation lives here rather than in a route file
// because several endpoints need exactly the same copy-on-write —
// POST /allocation-plans/:id/draft, POST /allocation-versions/:id/revert, and
// creating a plan — and a second, subtly different copy of it is how a
// "reverted" draft quietly loses a line's goal.
// ---------------------------------------------------------------------------

/**
 * Every row of a version, old stage 1 and 3 rows included — callers that mean
 * "the plan's lines" go through `middleLineRows`.
 *
 * @param {DbOrTx} db
 * @param {string} versionId
 */
export async function linesForVersion(db, versionId) {
  return db.query.allocationLines.findMany({
    where: (l, { eq: eqCol }) => eqCol(l.versionId, versionId),
    orderBy: (l, { asc }) => [asc(l.stage), asc(l.sortOrder)],
  });
}

/**
 * `serializeVersion` with its lines fetched for you. Every route that returns
 * a version goes through this rather than fetching the lines alone.
 *
 * @param {DbOrTx} db
 * @param {StoredAllocationVersion} version
 * @param {{ createdByName?: string | null }} [extra]
 */
export async function serializeVersionById(db, version, extra = {}) {
  return serializeVersion(version, await linesForVersion(db, version.id), extra);
}

/**
 * @param {DbOrTx} db
 * @param {string} planId
 * @param {"draft" | "active"} status
 */
export async function findVersionByStatus(db, planId, status) {
  return (
    (await db.query.allocationVersions.findFirst({
      where: (v, { and: andCol, eq: eqCol }) => andCol(eqCol(v.planId, planId), eqCol(v.status, status)),
    })) ?? null
  );
}

/**
 * The newest version a new draft may be seeded from: by number, whatever its
 * status, but never one that was thrown away. What a plan whose active
 * version has been archived out from under it should seed its next draft from.
 *
 * @param {DbOrTx} db
 * @param {string} planId
 */
export async function findNewestVersion(db, planId) {
  return (
    (await db.query.allocationVersions.findFirst({
      where: (v, { and: andCol, eq: eqCol, isNull: isNullCol }) => andCol(eqCol(v.planId, planId), isNullCol(v.discardedAt)),
      orderBy: (v, { desc: descCol }) => [descCol(v.version)],
    })) ?? null
  );
}

/**
 * Where a new draft of `planId` starts when nothing else says: the applied
 * version, else the newest one that wasn't thrown away, else nothing.
 *
 * @param {DbOrTx} db
 * @param {string} planId
 */
export async function findDraftSeed(db, planId) {
  return (await findVersionByStatus(db, planId, "active")) ?? (await findNewestVersion(db, planId));
}

/**
 * @param {string} versionId
 * @param {{ label: string, basis: AllocationLine["basis"], value: number | null, goalPct?: number | null, accountId: string, sortOrder: number }} line
 */
function lineValues(versionId, line) {
  return {
    versionId,
    stage: 2,
    label: line.label,
    basis: line.basis,
    value: isInjectedBasis(line.basis) ? null : line.value,
    goalPct: line.goalPct ?? null,
    accountId: line.accountId,
    sortOrder: line.sortOrder,
  };
}

/**
 * Inserts a draft in the caller's transaction. Lines come from `lines`, else
 * the middle lines of `source`, else it starts empty. Version numbers count
 * every version, thrown-away ones included, so a number is never reused.
 *
 * `basedOnVersionId` is only set when `source` is a version of this same plan:
 * a copy of another plan's lines has no base to be "unchanged" from.
 *
 * @param {import("@budget/schema").Tx} tx
 * @param {{
 *   planId: string,
 *   source?: StoredAllocationVersion | null,
 *   lines?: { label: string, basis: AllocationLine["basis"], value: number | null, goalPct?: number | null, accountId: string, sortOrder: number }[],
 *   createdBy: string | null,
 *   note?: string | null,
 *   setAside?: boolean,
 * }} args `setAside` puts it straight into the history as thrown-away lines,
 *   leaving the plan's open draft alone.
 */
export async function insertDraftVersion(tx, { planId, source = null, lines, createdBy, note = null, setAside = false }) {
  const sourceRows = !lines && source ? middleLineRows(await linesForVersion(tx, source.id)) : [];
  const [latest] = await tx
    .select({ version: allocationVersions.version })
    .from(allocationVersions)
    .where(eq(allocationVersions.planId, planId))
    .orderBy(desc(allocationVersions.version))
    .limit(1);

  const created = await tx
    .insert(allocationVersions)
    .values({
      planId,
      version: (latest?.version ?? 0) + 1,
      ...(setAside ? { status: /** @type {const} */ ("archived"), discardedAt: new Date() } : { status: /** @type {const} */ ("draft") }),
      basedOnVersionId: source && source.planId === planId ? source.id : null,
      note,
      createdBy,
    })
    .returning();
  const draft = mustAt(created, 0, "created draft version");

  const values = lines ?? sourceRows;
  if (values.length > 0) {
    await tx.insert(allocationLines).values(values.map((line) => lineValues(draft.id, line)));
  }
  return draft;
}

/**
 * Copy-on-write: a new `draft` version of `planId`, its lines copied from
 * `source` (a brand-new plan passes null and gets an empty draft). Runs in one
 * transaction so a failure part-way never leaves a draft holding half a plan.
 *
 * @param {import("@budget/schema").Db} db
 * @param {Parameters<typeof insertDraftVersion>[1]} args
 */
export async function createDraftVersion(db, args) {
  return db.transaction((tx) => insertDraftVersion(tx, args));
}

/**
 * Whether two sets of rows hold the same middle section: label, basis, value,
 * goal, account and position, ignoring ids and the numbers sort order happens
 * to carry.
 *
 * @param {StoredAllocationLine[]} a
 * @param {StoredAllocationLine[]} b
 */
function sameMiddleLines(a, b) {
  /** @param {StoredAllocationLine[]} rows */
  const ordered = (rows) =>
    middleLineRows(rows).sort((x, y) => x.sortOrder - y.sortOrder || x.label.localeCompare(y.label));
  const left = ordered(a);
  const right = ordered(b);
  return (
    left.length === right.length &&
    left.every((row, i) => {
      const other = mustAt(right, i, "line");
      return (
        row.label === other.label &&
        row.basis === other.basis &&
        row.value === other.value &&
        row.goalPct === other.goalPct &&
        row.accountId === other.accountId
      );
    })
  );
}

/**
 * Throws away an open draft without losing work. A draft that never differed
 * from the version it started on is deleted outright — it is not history, it is
 * a copy. One with edits is kept as an archived version marked `discardedAt`,
 * so the history can restore it.
 *
 * Returns the stashed version, or null when the row was deleted.
 *
 * @param {import("@budget/schema").Tx} tx
 * @param {StoredAllocationVersion} draft
 * @returns {Promise<StoredAllocationVersion | null>}
 */
export async function discardDraft(tx, draft) {
  const draftRows = await linesForVersion(tx, draft.id);
  const baseRows = draft.basedOnVersionId ? await linesForVersion(tx, draft.basedOnVersionId) : [];

  if (sameMiddleLines(draftRows, baseRows)) {
    await tx.delete(allocationVersions).where(eq(allocationVersions.id, draft.id));
    return null;
  }
  const updated = await tx
    .update(allocationVersions)
    .set({ status: "archived", discardedAt: new Date() })
    .where(eq(allocationVersions.id, draft.id))
    .returning();
  return mustAt(updated, 0, "discarded version");
}

// ---------------------------------------------------------------------------
// Applied amounts. A version stores rules (basis + value), and every figure
// they resolve to moves when a bill, a budget or an income line does. The
// bank does not: a standing order says what it said on the day it was typed
// in. So the amounts are recorded when a plan takes effect, and everything that
// reports "what the bank is doing" reads the bank record back rather than
// recomputing.
// ---------------------------------------------------------------------------

/**
 * The amounts stored on a version when it was applied, or null when there are
 * none: a draft, a version applied while its variant wasn't running, a version
 * applied before amounts were recorded, or a row whose jsonb does not parse.
 * All read the same way — "not recorded".
 *
 * @param {{ appliedSnapshot?: unknown }} version
 * @returns {AppliedSnapshot | null}
 */
export function readAppliedSnapshot(version) {
  if (version.appliedSnapshot == null) return null;
  const parsed = appliedSnapshotSchema.safeParse(version.appliedSnapshot);
  return parsed.success ? parsed.data : null;
}

/**
 * What to record when `version` takes effect: its transfers resolved exactly
 * the way the preview the operator just read resolved them — same gross, same
 * engine call, on the plan's own variant's payday — for the date that preview
 * was computed for.
 *
 * Null without an income-landing account. The engine has no destination for
 * unallocated money without one, so there is nothing true to record.
 *
 * @param {import("@budget/schema").Db} db
 * @param {{ plan: { incomeVariantId: string }, version: StoredAllocationVersion, on: IsoDate }} args
 * @returns {Promise<AppliedSnapshot | null>}
 */
export async function resolveAppliedSnapshot(db, { plan, version, on }) {
  const context = await loadAllocationContext(db, on, { variantId: plan.incomeVariantId });
  if (!context.incomeLandingAccountId) return null;

  const [lineRows, grossPerMonthCents] = await Promise.all([
    linesForVersion(db, version.id),
    variantGrossPerMonthCents(db, plan.incomeVariantId),
  ]);
  const result = computeVersionAllocation(context, grossPerMonthCents, lineRows);

  const accountIds = result.transfers.map((t) => t.accountId);
  const accounts =
    accountIds.length > 0
      ? await db.query.accounts.findMany({ where: (a, { inArray: inArrayCol }) => inArrayCol(a.id, accountIds) })
      : [];
  // Lines reference accounts by foreign key and accounts are only ever
  // archived, so every destination resolves to a row.
  const nameById = new Map(accounts.map((a) => [a.id, a.name]));

  return {
    version: 1,
    payCadence: context.payCadence,
    hasPrimaryPaySchedule: context.hasPrimaryPaySchedule,
    computedOn: on,
    appliedOn: todayIso(),
    grossPerMonthCents,
    transfers: result.transfers.map((t) => ({
      accountId: t.accountId,
      accountName: mustGet(nameById, t.accountId, "transfer destination"),
      perPayCents: t.perPayCents,
      perMonthCents: t.perMonthCents,
      isNoOp: t.isNoOp,
    })),
  };
}

/**
 * @typedef {{
 *   accountId: string,
 *   accountName: string | null,
 *   perPayCents: Cents,
 *   perMonthCents: Cents,
 *   isNoOp: boolean,
 * }} CurrentTransfer
 *
 * `accountName` is the name recorded at the bank record, or null for a
 * recomputed row (the screen already holds the live names).
 */

/**
 * @typedef {{
 *   source: "applied" | "recomputed",
 *   reason: "not_recorded" | "cadence_changed" | null,
 *   applied: AppliedSnapshot | null,
 *   transfers: CurrentTransfer[],
 *   drift: import("@budget/engine").TransferDelta[] | null,
 * }} CurrentTransfers
 *
 * - `reason` — why `source` is "recomputed": nothing has been recorded, or the
 *   record is in another pay cadence. Null when `source` is "applied".
 * - `drift` — live − recorded for the plan's applied version, so the screen can
 *   say a standing order has gone stale without anyone opening a draft. Null
 *   unless `source` is "applied".
 */

/**
 * What the preview's "Current" column is: the bank record when there is one in
 * the previewed income's cadence (source "applied", what is actually at the
 * bank); a record in another cadence is kept but not compared
 * (`cadence_changed`); with none, whatever is in force today, recomputed.
 * Neither: null.
 *
 * `baseline` is the same choice in `AllocationResult` shape, for
 * `diffAllocations`, and null when there is nothing in the right cadence to
 * compare against.
 *
 * @param {{
 *   record: BankRecord | null,
 *   payCadence: Cadence,
 *   inForce: { result: AllocationResult, payCadence: Cadence } | null,
 *   target: AllocationResult | null,
 *   applied: AllocationResult | null,
 * }} args `target` is what to compare against (draft, else active); `applied`
 *   is the plan's own applied result, for the drift.
 * @returns {{ current: CurrentTransfers, baseline: AllocationResult | null } | null}
 */
export function resolveCurrentForPreview({ record, payCadence, inForce, target, applied }) {
  /** @param {AllocationResult} result */
  const recomputedTransfers = (result) =>
    result.transfers.map((t) => ({
      accountId: t.accountId,
      accountName: null,
      perPayCents: t.perPayCents,
      perMonthCents: t.perMonthCents,
      isNoOp: t.isNoOp,
    }));

  if (record) {
    const snapshot = record.snapshot;
    if (snapshot.payCadence === payCadence) {
      return {
        current: {
          source: "applied",
          reason: null,
          applied: snapshot,
          transfers: snapshot.transfers,
          drift: applied ? diffAllocations(snapshotAsResult(snapshot, applied), applied) : null,
        },
        baseline: target ? snapshotAsResult(snapshot, target) : null,
      };
    }
    return {
      current: {
        source: "recomputed",
        reason: "cadence_changed",
        applied: snapshot,
        transfers: inForce ? recomputedTransfers(inForce.result) : [],
        drift: null,
      },
      baseline: null,
    };
  }

  if (!inForce) return null;
  return {
    current: {
      source: "recomputed",
      reason: "not_recorded",
      applied: null,
      transfers: recomputedTransfers(inForce.result),
      drift: null,
    },
    baseline: inForce.payCadence === payCadence ? inForce.result : null,
  };
}

/**
 * Newest first — the shape the version timeline renders.
 *
 * @param {import("@budget/schema").Db} db
 * @param {string} planId
 */
export async function versionsForPlan(db, planId) {
  return db
    .select()
    .from(allocationVersions)
    .where(eq(allocationVersions.planId, planId))
    .orderBy(desc(allocationVersions.version));
}

// ---------------------------------------------------------------------------
// Using a plan. Everything that changes which plan a variant runs, or applies a
// draft, goes through `applyPlan` so the pieces — promote the draft, clear the
// variant's other plan, record the bank — land together or not at all.
// ---------------------------------------------------------------------------

/**
 * Applies the plan's draft if it has one, puts it in use when asked (clearing
 * the variant's other plan), and — only when the variant is running on `on`
 * and the plan is in use afterwards — records the amounts on the version and in
 * the bank record. Otherwise `applied_snapshot` stays null and the bank record
 * is untouched: nothing at the bank changes until the variant runs.
 *
 * `makeInUse` is true (use it, whatever else is in use), false, or `"if_free"`
 * (only when the variant has no other plan in use). Returns null when the plan
 * has neither a draft nor an active version.
 *
 * Race-safe: the plan and then its variant's row are locked for the length of
 * the transaction, so two uses of different plans of one variant run one after
 * the other and the partial unique index never sees both set. The old plan is
 * cleared before the new one is set.
 *
 * The snapshot is resolved before the transaction (PGlite and a pooled
 * connection both dislike a second query path from inside one) from the same
 * inputs the preview used. A save from another device can land in between, so
 * the transaction first locks the version it is about to apply and checks it is
 * still the one the snapshot describes; if it isn't, the whole thing starts
 * again. The record of what the bank was told must never describe other lines
 * than the ones applied.
 *
 * @param {import("@budget/schema").Db} db
 * @param {{
 *   plan: { id: string },
 *   on: IsoDate,
 *   note?: string | null,
 *   makeInUse: boolean | "if_free",
 * }} args
 */
export async function applyPlan(db, args) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const outcome = await tryApplyPlan(db, args);
    if (outcome !== "changed") return outcome;
  }
  throw new Error(`Plan ${args.plan.id} kept changing while it was being applied.`);
}

/**
 * One attempt of `applyPlan`: "changed" when the version read for the snapshot
 * isn't the one there once it is locked.
 *
 * @param {import("@budget/schema").Db} db
 * @param {Parameters<typeof applyPlan>[1]} args
 */
async function tryApplyPlan(db, { plan: { id: planId }, on, note, makeInUse }) {
  const plan = await db.query.allocationPlans.findFirst({ where: (p, { eq: eqCol }) => eqCol(p.id, planId) });
  if (!plan) return null;
  const [entries, inUsePlans] = await Promise.all([
    loadScheduleEntries(db),
    db.query.allocationPlans.findMany({
      where: (p, { and: andCol, eq: eqCol, isNull: isNullCol }) => andCol(eqCol(p.isInUse, true), isNullCol(p.archivedAt)),
    }),
  ]);
  const effect = variantEffect(entries, plan.incomeVariantId, on, inUsePlans.map((p) => p.incomeVariantId));

  const source =
    (await findVersionByStatus(db, plan.id, "draft")) ?? (await findVersionByStatus(db, plan.id, "active"));
  if (!source) return null;
  const snapshot = effect.running ? await resolveAppliedSnapshot(db, { plan, version: source, on }) : null;

  return db.transaction(async (tx) => {
    const [fresh] = await tx.select().from(allocationPlans).where(eq(allocationPlans.id, plan.id)).for("update");
    if (!fresh || fresh.archivedAt) return null;
    await tx.select({ id: incomeVariants.id }).from(incomeVariants).where(eq(incomeVariants.id, fresh.incomeVariantId)).for("update");

    const [draft, active] = await Promise.all([
      findVersionByStatus(tx, plan.id, "draft"),
      findVersionByStatus(tx, plan.id, "active"),
    ]);
    const [locked] = await tx
      .select({ id: allocationVersions.id, status: allocationVersions.status, revision: allocationVersions.revision })
      .from(allocationVersions)
      .where(eq(allocationVersions.id, source.id))
      .for("update");
    if (
      (draft ?? active)?.id !== source.id ||
      locked?.status !== source.status ||
      locked.revision !== source.revision ||
      fresh.incomeVariantId !== plan.incomeVariantId
    ) {
      return /** @type {const} */ ("changed");
    }

    let inUse = fresh.isInUse;
    let becameInUse = false;
    if (makeInUse && !fresh.isInUse) {
      const others = await tx
        .select({ id: allocationPlans.id })
        .from(allocationPlans)
        .where(
          and(
            eq(allocationPlans.incomeVariantId, fresh.incomeVariantId),
            eq(allocationPlans.isInUse, true),
            isNull(allocationPlans.archivedAt),
            ne(allocationPlans.id, fresh.id),
          ),
        );
      if (makeInUse === true || others.length === 0) {
        if (others.length > 0) {
          await tx
            .update(allocationPlans)
            .set({ isInUse: false })
            .where(inArray(allocationPlans.id, others.map((o) => o.id)));
        }
        await tx.update(allocationPlans).set({ isInUse: true }).where(eq(allocationPlans.id, fresh.id));
        inUse = true;
        becameInUse = true;
      }
    }

    const recorded = inUse && effect.running ? snapshot : null;

    /** @type {StoredAllocationVersion | null} */
    let version = active;
    let archivedVersionId = null;
    if (draft) {
      if (active) {
        await tx
          .update(allocationVersions)
          .set({ status: "archived" })
          .where(and(eq(allocationVersions.id, active.id), eq(allocationVersions.status, "active")));
        archivedVersionId = active.id;
      }
      const updated = await tx
        .update(allocationVersions)
        .set({
          status: "active",
          activatedAt: new Date(),
          // An empty note in the confirmation dialog leaves whatever the draft
          // already carried (e.g. "Reverted from v3") rather than blanking it.
          note: note === undefined || note === null ? draft.note : note,
          appliedSnapshot: recorded,
        })
        .where(eq(allocationVersions.id, draft.id))
        .returning();
      version = mustAt(updated, 0, "applied version");
    } else if (active && recorded) {
      const updated = await tx
        .update(allocationVersions)
        .set({ appliedSnapshot: recorded })
        .where(eq(allocationVersions.id, active.id))
        .returning();
      version = mustAt(updated, 0, "recorded version");
    }
    if (!version) return null;

    if (recorded) {
      await writeBankRecord(tx, { version: 1, from: on, planId: fresh.id, versionId: version.id, snapshot: recorded });
    }

    return {
      plan: { ...fresh, isInUse: inUse },
      version,
      appliedDraft: draft !== null,
      archivedVersionId,
      becameInUse,
      recorded,
      effect,
    };
  });
}
