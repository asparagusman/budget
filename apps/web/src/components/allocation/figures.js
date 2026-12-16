import {
  HOUSEHOLD_LINE_IDS,
  composeAllocationLines,
  computeAllocation,
  diffAllocations,
  equivalent,
  householdStageGoals,
} from "@budget/engine";
import { accountName } from "@/components/allocation-proportion-bar.jsx";
import { draftLineToEngine } from "@/lib/allocation-draft.js";

/** @import { AllocationResult, Cadence, Cents, TransferDelta } from "@budget/engine" */
/** @import { DraftLine } from "@/lib/allocation-draft.js" */
/** @import { Account, AllocationInputs, CurrentTransfers } from "./allocation-types.js" */

// Reading what the engine said. Nothing in here adds, subtracts or divides
// money: every figure is picked out of an `AllocationResult`, or comes from
// `equivalent` / `diffAllocations` / `computeAllocation`. The screens call
// these, so no component does money arithmetic of its own.

/** The Monthly / Fortnightly / Weekly switch's choices. */
/** @type {Cadence[]} */
export const VIEW_CADENCES = ["monthly", "fortnightly", "weekly"];

/**
 * One section's figures out of the engine's result.
 *
 * @param {AllocationResult} result
 * @param {number} stage
 */
export function sectionResult(result, stage) {
  return result.stages.find((s) => s.stage === stage) ?? null;
}

/**
 * One of the three lines the app builds itself, as the engine resolved it.
 *
 * @param {AllocationResult} result
 * @param {keyof typeof HOUSEHOLD_LINE_IDS} which
 */
export function householdLine(result, which) {
  return result.lines.find((l) => l.lineId === HOUSEHOLD_LINE_IDS[which]) ?? null;
}

/**
 * A figure in the cadence being viewed. The engine's lines and stages carry
 * all three, so this picks one rather than converting.
 *
 * @param {{ perMonthCents: Cents, perPayCents: Cents, perWeekCents: Cents }} figures
 * @param {Cadence} view
 * @param {Cadence} payCadence
 * @returns {Cents}
 */
export function inCadence(figures, view, payCadence) {
  // Monthly before per-pay, deliberately: a fortnightly-paid household viewing
  // monthly must get the per-month figure, and `view === payCadence` checked
  // first would hand back the fortnight for every cadence it was asked for.
  if (view === "weekly") return figures.perWeekCents;
  if (view === "monthly") return figures.perMonthCents;
  if (view === payCadence) return figures.perPayCents;
  // Only reachable when the household is paid on some other cadence and the
  // operator asks for fortnightly. `equivalent` is the engine's own.
  return equivalent(figures.perMonthCents, "monthly", view);
}

/**
 * The same, for a figure the engine gives per month and per pay only (a goal
 * gap, a shortfall): the weekly one is the engine's conversion of the monthly.
 *
 * @param {{ perMonthCents: Cents, perPayCents: Cents }} figures
 * @param {Cadence} view
 * @param {Cadence} payCadence
 */
export function inCadencePair(figures, view, payCadence) {
  return inCadence(
    { ...figures, perWeekCents: equivalent(figures.perMonthCents, "monthly", "weekly") },
    view,
    payCadence,
  );
}

/**
 * A transfer's figures with the weekly one the engine's conversion of the
 * monthly.
 *
 * @param {{ perMonthCents: Cents, perPayCents: Cents }} transfer
 */
export function transferFigures(transfer) {
  return { ...transfer, perWeekCents: equivalent(transfer.perMonthCents, "monthly", "weekly") };
}

/**
 * The result of dividing this income with these lines, worked out here with the
 * same pure engine the API calls. That is why there is no recalculate button:
 * every keystroke is a compute.
 *
 * Fixed costs, essentials and leftover are composed around the middle lines
 * exactly as the server does, and the household's goals measure costs and
 * leftover without moving a cent.
 *
 * @param {AllocationInputs} inputs
 * @param {DraftLine[]} lines
 * @returns {AllocationResult | null} null until an account is flagged as the one pay lands in
 */
export function computeForLines(inputs, lines) {
  if (!inputs.incomeLandingAccountId) return null;
  return computeAllocation({
    grossPerMonthCents: inputs.grossPerMonthCents,
    payCadence: inputs.payCadence,
    fixedTotalPerMonthCents: inputs.fixedTotalPerMonthCents,
    variableEssentialsPerMonthCents: inputs.variableEssentialsPerMonthCents,
    variableNonEssentialPerMonthCents: inputs.variableNonEssentialPerMonthCents,
    incomeLandingAccountId: inputs.incomeLandingAccountId,
    lines: composeAllocationLines({
      middleLines: lines.map(draftLineToEngine),
      incomeLandingAccountId: inputs.incomeLandingAccountId,
      spendingAccountId: inputs.spendingAccountId,
    }),
    stageGoals: householdStageGoals({ costsGoalPct: inputs.costsGoalPct, leftoverGoalPct: inputs.leftoverGoalPct }),
  });
}

/**
 * What the bank holds, as an `AllocationResult`, so the comparison is still
 * `diffAllocations`, which reads `transfers` alone. `lineIds` is empty because
 * the record never said which lines fed each transfer.
 *
 * @param {CurrentTransfers} current
 * @returns {AllocationResult}
 */
export function currentAsResult(current) {
  return {
    lines: [],
    stages: [],
    transfers: current.transfers.map((t) => ({
      accountId: t.accountId,
      perMonthCents: t.perMonthCents,
      perPayCents: t.perPayCents,
      lineIds: [],
      isNoOp: t.isNoOp,
    })),
    unallocatedPerMonthCents: 0,
    goodLifeFidelityCents: 0,
    overAllocation: null,
  };
}

/**
 * The pay cadence "now" is in. A recorded figure carries its own; a recomputed
 * one is in the cadence of what is in force today, which the preview reports as
 * `now`. Null when the screen can't say, and then no difference is claimed.
 *
 * @param {CurrentTransfers | null} current
 * @param {Cadence | null} nowCadence the cadence of what is in force today
 * @returns {Cadence | null}
 */
export function currentCadence(current, nowCadence) {
  if (!current) return null;
  if (current.source === "applied") return current.applied?.payCadence ?? null;
  // `cadence_changed`: the record is in the old cadence and the transfers are
  // today's figures, so the two aren't in one unit.
  if (current.reason === "cadence_changed") return null;
  return nowCadence;
}

/**
 * The change from what the bank holds to what the screen shows, per
 * destination, or null where there is nothing in the same unit to compare:
 * nothing at the bank, or a record in another pay cadence.
 *
 * @param {{ current: CurrentTransfers | null, shown: AllocationResult | null, shownCadence: Cadence, nowCadence: Cadence | null }} args
 * @returns {TransferDelta[] | null}
 */
export function diffAgainstCurrent({ current, shown, shownCadence, nowCadence }) {
  if (!current || !shown) return null;
  if (currentCadence(current, nowCadence) !== shownCadence) return null;
  return diffAllocations(currentAsResult(current), shown);
}

/**
 * The transfer table's rows: one per destination, with what the bank holds
 * ("now"), what the screen's plan makes it ("then") and the engine's delta.
 * Actionable destinations first, then the income-landing account, which reads
 * "stays put": money that stays where it landed is not a transfer to make.
 *
 * A destination archived since keeps the name the record gave it.
 *
 * @param {{
 *   current: CurrentTransfers | null,
 *   shown: AllocationResult | null,
 *   diff: TransferDelta[] | null,
 *   accounts: Account[],
 * }} args
 */
export function buildTransferRows({ current, shown, diff, accounts }) {
  const recordedNames = new Map(
    (current?.applied?.transfers ?? []).map((t) => [t.accountId, t.accountName]),
  );
  const ids = Array.from(
    new Set([...(current?.transfers ?? []).map((t) => t.accountId), ...(shown?.transfers ?? []).map((t) => t.accountId)]),
  );

  const rows = ids.map((accountId) => {
    const now = current?.transfers.find((t) => t.accountId === accountId) ?? null;
    const then = shown?.transfers.find((t) => t.accountId === accountId) ?? null;
    const delta = diff?.find((d) => d.accountId === accountId) ?? null;
    const live = accounts.some((a) => a.id === accountId);
    return {
      accountId,
      name: live
        ? accountName(accounts, accountId)
        : (now?.accountName ?? recordedNames.get(accountId) ?? accountName(accounts, accountId)),
      nowPerPayCents: now?.perPayCents ?? null,
      thenPerPayCents: then?.perPayCents ?? null,
      thenPerMonthCents: then?.perMonthCents ?? now?.perMonthCents ?? 0,
      deltaPerPayCents: delta?.deltaPerPayCents ?? null,
      isNoOp: (then ?? now)?.isNoOp ?? false,
      sortOrder: accounts.find((a) => a.id === accountId)?.sortOrder ?? 0,
    };
  });

  return rows.sort(
    (a, b) => Number(a.isNoOp) - Number(b.isNoOp) || a.sortOrder - b.sortOrder || a.name.localeCompare(b.name),
  );
}

/** @typedef {ReturnType<typeof buildTransferRows>[number]} TransferRow */

/**
 * The transfers that would be edited at the bank: not the one that stays put,
 * and with an amount that differs.
 *
 * @param {TransferRow[]} rows
 */
export function changedRows(rows) {
  return rows.filter((r) => !r.isNoOp && r.deltaPerPayCents !== null && r.deltaPerPayCents !== 0);
}

/**
 * Whether two results say the same thing, line for line and transfer for
 * transfer. Line ids are left out: the two sides come from different places
 * (stored rows here, a draft there) and name their lines differently.
 *
 * @param {AllocationResult | null} a
 * @param {AllocationResult | null} b
 */
export function sameFigures(a, b) {
  if (!a || !b) return a === b;
  if (a.lines.length !== b.lines.length || a.transfers.length !== b.transfers.length) return false;
  const lineKey = (/** @type {AllocationResult} */ r) =>
    JSON.stringify(r.lines.map((l) => [l.perMonthCents, l.perPayCents, l.goalPerMonthCents]));
  const transferKey = (/** @type {AllocationResult} */ r) =>
    JSON.stringify(r.transfers.map((t) => [t.accountId, t.perMonthCents, t.perPayCents]));
  const stageKey = (/** @type {AllocationResult} */ r) =>
    JSON.stringify(r.stages.map((s) => [s.stage, s.subtotalPerMonthCents, s.goalPct]));
  return lineKey(a) === lineKey(b) && transferKey(a) === transferKey(b) && stageKey(a) === stageKey(b);
}

/** @typedef {{ cents: Cents, goalPct: number | null, actualPct: number | null }} ComparisonSide */

/**
 * @param {AllocationResult} result
 * @param {number} stage
 * @param {Cadence} view
 * @param {Cadence} payCadence
 * @returns {ComparisonSide | null}
 */
function stageSide(result, stage, view, payCadence) {
  const s = sectionResult(result, stage);
  if (!s) return null;
  return {
    cents: inCadence(
      { perMonthCents: s.subtotalPerMonthCents, perPayCents: s.subtotalPerPayCents, perWeekCents: s.subtotalPerWeekCents },
      view,
      payCadence,
    ),
    goalPct: s.goalPct,
    actualPct: s.actualPct,
  };
}

/**
 * @param {AllocationResult["lines"][number] | undefined} resolved
 * @param {number | null} goalPct
 * @param {Cadence} view
 * @param {Cadence} payCadence
 * @returns {ComparisonSide | null}
 */
function lineSide(resolved, goalPct, view, payCadence) {
  if (!resolved) return null;
  return { cents: inCadence(resolved, view, payCadence), goalPct, actualPct: resolved.actualPct };
}

/**
 * What is in force today beside what is on screen: costs, each middle line
 * (matched by name, in the order on screen, then any only in force today), and
 * leftover, with their goals. Each side is read in its own pay cadence, since
 * the previewed income may be paid differently. No difference is computed: the
 * two figures are shown, and `differs` only says they aren't the same.
 *
 * @param {{
 *   now: { inputs: AllocationInputs, lines: { id: string, stage: number, label: string, goalPct: number | null }[], result: AllocationResult },
 *   result: AllocationResult, inputs: AllocationInputs, lines: DraftLine[], view: Cadence,
 * }} args
 * @returns {{ key: string, label: string, now: ComparisonSide | null, preview: ComparisonSide | null, differs: boolean }[]}
 */
export function comparisonRows({ now, result, inputs, lines, view }) {
  const nowById = new Map(now.result.lines.map((l) => [l.lineId, l]));
  const previewById = new Map(result.lines.map((l) => [l.lineId, l]));
  /** @type {{ key: string, label: string, now: ComparisonSide | null, preview: ComparisonSide | null }[]} */
  const rows = [
    {
      key: "costs",
      label: "Costs",
      now: stageSide(now.result, 1, view, now.inputs.payCadence),
      preview: stageSide(result, 1, view, inputs.payCadence),
    },
  ];

  /** @type {Map<string, number>} */
  const seen = new Map();
  /** @param {string} label */
  const keyFor = (label) => {
    const n = (seen.get(label) ?? 0) + 1;
    seen.set(label, n);
    return `${label}#${n}`;
  };
  const nowMiddle = new Map(
    now.lines
      .filter((l) => l.stage === 2)
      .map((l) => [keyFor(l.label), l]),
  );
  seen.clear();
  for (const line of lines) {
    const key = keyFor(line.label || "Untitled");
    const nowLine = nowMiddle.get(key);
    nowMiddle.delete(key);
    const goal = line.goalPctText.trim() === "" ? null : Number(line.goalPctText);
    rows.push({
      key,
      label: line.label || "Untitled",
      now: nowLine ? lineSide(nowById.get(nowLine.id), nowLine.goalPct, view, now.inputs.payCadence) : null,
      preview: lineSide(previewById.get(line.id), goal === null || Number.isNaN(goal) ? null : goal, view, inputs.payCadence),
    });
  }
  for (const [key, nowLine] of nowMiddle) {
    rows.push({
      key: `now:${key}`,
      label: nowLine.label,
      now: lineSide(nowById.get(nowLine.id), nowLine.goalPct, view, now.inputs.payCadence),
      preview: null,
    });
  }

  rows.push({
    key: "leftover",
    label: "Leftover",
    now: stageSide(now.result, 3, view, now.inputs.payCadence),
    preview: stageSide(result, 3, view, inputs.payCadence),
  });

  return rows.map((r) => ({ ...r, differs: r.now?.cents !== r.preview?.cents || r.now?.goalPct !== r.preview?.goalPct }));
}
