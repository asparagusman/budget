import {
  equivalent,
  payScheduleAt,
  projectPaydays,
  projectPaydaysAcross,
  requiredOpeningBalanceCents,
  simulateBalance,
  withdrawableCents,
} from "@budget/engine";
import { loadAllocationContext } from "./allocation.js";
import { getBillsBufferCents, projectActiveBills, resolveOpeningBalance } from "./bills.js";
import { loadPaySegments } from "./income.js";

/** @import { Cents, DateWindow } from "@budget/engine" */
/** @import { AllocationContext } from "./allocation.js" */

/**
 * The bills account's simulated balance across `window`, and what that says
 * about today: how much could come out, or how much is missing. Null without a
 * pay schedule, since there are then no paydays to credit.
 *
 * Shared by `/fixed-costs/balance-curve` and the dashboard, so the figure the
 * dashboard quotes is the one the curve it links to is drawn from.
 *
 * @param {import("@budget/schema").Db} db
 * @param {{
 *   window: DateWindow,
 *   opening?: Cents,
 *   context?: AllocationContext,
 * }} args
 *   `opening` is an unsaved what-if: it drives the curve, but
 *   `savedOpeningBalance` still reports what the screen would fall back to, and
 *   where it came from, so no assumed figure is ever presented as fact. Without
 *   it the curve starts from the saved figure — an override if one is set,
 *   otherwise the income-landing account's own latest balance.
 *   `context` is the allocation context for `window.from`, when the caller has
 *   already loaded it.
 */
export async function loadBalanceCurve(db, { window, opening, context }) {
  const segments = await loadPaySegments(db);
  const paySchedule = payScheduleAt(segments, window.from);
  if (!paySchedule) return null;

  const [savedOpeningBalance, { bills, allInstances }, { fixedTotalPerMonthCents }, bufferCents] = await Promise.all([
    resolveOpeningBalance(db),
    projectActiveBills(db, window),
    context ?? loadAllocationContext(db, window.from),
    getBillsBufferCents(db),
  ]);
  const openingBalanceCents = opening ?? savedOpeningBalance.openingBalanceCents;

  // Each payday credits what the plan actually transfers for bills: its
  // `from_fixed_costs` line is `fixedTotalPerMonthCents`, averaged over
  // the allocation's own four-year window, then converted to the pay
  // cadence by `equivalent()` — the engine's `ResolvedLine.perPayCents`
  // for that line, to the cent. Averaging this curve's own shorter window
  // instead credited a figure nobody transfers: with a car loan ending
  // eight months in, $1,107.69 a fortnight against a real $969.23, which
  // understated the opening balance the account needs by ~$2,077.
  const perPayCents = equivalent(fixedTotalPerMonthCents, "monthly", paySchedule.cadence);
  // Paydays are drawn across a change of payday. `simulateBalance` credits
  // one amount on every payday, so that only holds while the cadence stays
  // the same; if it changes inside the window the schedule in force at its
  // start is used throughout, as before.
  const sameCadence = segments
    .filter((s) => (s.from === null || s.from < window.to) && (s.to === null || s.to > window.from))
    .every((s) => s.schedule.cadence === paySchedule.cadence);
  const paydays = sameCadence ? projectPaydaysAcross(segments, window) : projectPaydays(paySchedule, window);
  const points = simulateBalance(allInstances, perPayCents, paydays, openingBalanceCents);
  const requiredCents = requiredOpeningBalanceCents(allInstances, perPayCents, paydays, bufferCents);

  return {
    window,
    points,
    billCount: bills.length,
    bufferCents,
    withdrawableCents: withdrawableCents(points, openingBalanceCents, bufferCents),
    // The other side of `withdrawableCents`: at most one of the two is above
    // zero, and both are zero when the lowest point sits right on the buffer.
    shortfallCents: Math.max(0, requiredCents - openingBalanceCents),
    contributionPerPayCents: perPayCents,
    requiredOpeningBalanceCents: requiredCents,
    openingBalanceCents,
    savedOpeningBalance,
  };
}
