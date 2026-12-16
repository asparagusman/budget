/** @import { Cents } from "@budget/engine" */

/**
 * @typedef {{
 *   key: string,
 *   perPayCents: Cents | null,
 *   goalPerMonthCents: Cents | null, goalPerPayCents: Cents | null,
 *   goalGapPerMonthCents: Cents | null, goalGapPerPayCents: Cents | null,
 *   lineShortfallPerMonthCents: Cents, lineShortfallPerPayCents: Cents | null,
 * }} GoalFigures
 */

/**
 * One section's actual against its goal, as the three things a sentence needs:
 * the goal, how far off it is (always positive), and which side.
 *
 * The API's gap is goal minus actual, so positive means short ("under"). In the
 * pay's own period when there is a pay schedule, else per month. Whether that
 * side is good depends on the section: being under the cost goal is what you
 * want, being under the saving or leftover goal is not. One flag per section,
 * here, so the two never get the same colour by accident.
 *
 * Only the sign is read: no money is added or divided.
 *
 * @param {GoalFigures} group
 * @returns {{
 *   goalCents: Cents, distanceCents: Cents,
 *   direction: "on" | "under" | "over", good: boolean, perPay: boolean,
 * } | null} null when the section has no goal
 */
export function sectionGoal(group) {
  const perPay = group.perPayCents !== null;
  const gap = perPay ? group.goalGapPerPayCents : group.goalGapPerMonthCents;
  const goal = perPay ? group.goalPerPayCents : group.goalPerMonthCents;
  if (gap === null || goal === null) return null;

  const direction = gap === 0 ? "on" : gap > 0 ? "under" : "over";
  const underIsGood = group.key === "needs";
  const good = direction === "on" || (direction === "under") === underIsGood;
  return { goalCents: goal, distanceCents: /** @type {Cents} */ (Math.abs(gap)), direction, good, perPay };
}

/**
 * How much the lines that are under their own goals fall short in total, or
 * null when none do. The section total can hide a short line behind one that
 * is over.
 *
 * @param {GoalFigures} group
 * @returns {Cents | null}
 */
export function lineShortfall(group) {
  const cents = group.perPayCents !== null ? group.lineShortfallPerPayCents : group.lineShortfallPerMonthCents;
  return cents !== null && cents > 0 ? cents : null;
}
