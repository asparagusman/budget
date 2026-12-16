import { addDaysIso, projectPaydaysAcross, resolveVariant } from "@budget/engine";
import { defaultPlan } from "@/lib/plans.js";

/** @import { IsoDate, PaySegment } from "@budget/engine" */
/** @import { Plan, PlansPayload } from "@/lib/plans.js" */

// Which plan, from which day, on whose income: the questions the three
// pickers at the top of /allocation answer, and what follows from the answers.
// Pure, so each rule is tested without a page.

/**
 * The plan the URL asks for, else the one to open on. `missing` is a `?plan=`
 * that no live plan has — archived since, or not loaded yet — which is told
 * apart from "no plan asked for" so the page can wait for a refetch instead of
 * opening on a different plan's lines.
 *
 * @param {PlansPayload} payload
 * @param {string | undefined} planParam
 * @returns {{ plan: Plan | null, missing: boolean }}
 */
export function chooseSelectedPlan(payload, planParam) {
  if (planParam) {
    const asked = payload.plans.find((p) => p.id === planParam);
    if (asked) return { plan: asked, missing: false };
    return { plan: defaultPlan(payload), missing: true };
  }
  return { plan: defaultPlan(payload), missing: false };
}

/**
 * The day a plan is read from when none is chosen: today if its variant is
 * running, else the day it next starts, else today. Choosing a plan lands
 * here, so what is on screen is what that plan will do first.
 *
 * @param {Plan} plan
 * @param {IsoDate} today
 * @returns {IsoDate}
 */
export function defaultOn(plan, today) {
  if (plan.variantRunning) return today;
  return plan.variantStartsOn ?? today;
}

/**
 * Today and the next paydays after it, for the From picker.
 *
 * @param {PaySegment[]} segments
 * @param {IsoDate} today
 * @param {number} [count]
 * @returns {IsoDate[]}
 */
export function fromOptions(segments, today, count = 12) {
  // ~40 days a payday covers even a household paid every two months; the slice
  // is what limits a weekly one.
  const paydays = projectPaydaysAcross(segments, { from: today, to: addDaysIso(today, count * 40) });
  return [today, ...paydays.filter((d) => d > today).slice(0, count)];
}

/**
 * Which variant the schedule says is running on a day, or null when it says
 * nothing (a gap) or two at once (an overlap): then no income is changed by
 * choosing that day.
 *
 * @param {{ variantId: string, startsOn: IsoDate, endsOn: IsoDate | null }[]} entries
 * @param {IsoDate} on
 */
export function scheduledVariantOn(entries, on) {
  return resolveVariant(
    entries.map((e) => ({ variantId: e.variantId, startsOn: e.startsOn, endsOn: e.endsOn })),
    on,
  ).variantId;
}

/**
 * Variants that are running now or start later with no plan in use. Each is a
 * notice with "Copy a plan for {variant}": the app no longer divides some other
 * variant's income in its place.
 *
 * @param {{
 *   plans: Plan[],
 *   entries: { variantId: string, startsOn: IsoDate, endsOn: IsoDate | null }[],
 *   today: IsoDate,
 *   variantNames: Map<string, string>,
 * }} args
 * @returns {{ variantId: string, name: string, startsOn: IsoDate | null }[]}
 */
export function variantsWithoutPlan({ plans, entries, today, variantNames }) {
  const withPlan = new Set(plans.filter((p) => p.isInUse).map((p) => p.incomeVariantId));
  /** @type {Map<string, IsoDate | null>} */
  const found = new Map();
  const runningId = scheduledVariantOn(entries, today);
  if (runningId && !withPlan.has(runningId)) found.set(runningId, null);
  for (const entry of [...entries].sort((a, b) => a.startsOn.localeCompare(b.startsOn))) {
    if (entry.startsOn <= today || withPlan.has(entry.variantId) || found.has(entry.variantId)) continue;
    found.set(entry.variantId, entry.startsOn);
  }
  return [...found].map(([variantId, startsOn]) => ({
    variantId,
    name: variantNames.get(variantId) ?? "a variant",
    startsOn,
  }));
}

/**
 * What moving a plan to another variant does, in the words the confirmation
 * uses. The API keeps it in use only if it was and the new variant has no plan
 * in use already.
 *
 * @param {{ plan: Plan, newVariantId: string, newVariantName: string, plans: Plan[] }} args
 * @returns {string}
 */
export function changeVariantText({ plan, newVariantId, newVariantName, plans }) {
  const old = plan.incomeVariantName ?? "Its current variant";
  if (!plan.isInUse) return `Nothing in use changes. "${plan.name}" will be a plan for ${newVariantName}.`;
  const taken = plans.find((p) => p.id !== plan.id && p.isInUse && p.incomeVariantId === newVariantId);
  if (taken) {
    return `"${plan.name}" won't be in use: ${newVariantName} already uses "${taken.name}". ${old} will have no plan in use.`;
  }
  return `"${plan.name}" stays in use, now for ${newVariantName}. ${old} will have no plan in use.`;
}

/**
 * What archiving says, when it matters: a plan in use leaves its variant with
 * none.
 *
 * @param {Plan} plan
 * @returns {string}
 */
export function archiveText(plan) {
  const variant = plan.incomeVariantName ?? "Its variant";
  return plan.isInUse
    ? `${variant} will have no plan in use. Its history stays, but it can't be brought back from here.`
    : "Its history stays, but it can't be brought back from here.";
}
