import { addDaysIso, projectPaydays } from "@budget/engine";
import { CADENCE_LABELS } from "@/lib/constants.js";
import { formatPayday } from "@/lib/plans.js";

/** @import { Cadence, IsoDate } from "@budget/engine" */

/** @typedef {{ id: string, personId: string, anchorDate: IsoDate, cadence: Cadence, isPrimary: boolean }} PaySchedule */

/** Radix Select can't hold an empty value, so "same as the household" is this. */
export const HOUSEHOLD_PAYDAY = "__household";

// Past any cadence's next twelve paydays (every 6 months needs ~6 years, but a
// list that long is no use to anyone; the date picker is there for the rest).
const WINDOW_DAYS = 800;

/**
 * The next paydays from `today`, including today if it is one.
 *
 * @param {Pick<PaySchedule, "anchorDate" | "cadence"> | null} schedule
 * @param {IsoDate} today
 * @param {number} [count]
 * @returns {IsoDate[]}
 */
export function comingPaydays(schedule, today, count = 12) {
  if (!schedule) return [];
  try {
    return projectPaydays(schedule, { from: today, to: addDaysIso(today, WINDOW_DAYS) }).slice(0, count);
  } catch {
    return [];
  }
}

/**
 * The schedule a variant is paid on: its own, else the household's primary.
 *
 * @param {{ payScheduleId: string | null }} variant
 * @param {PaySchedule[]} schedules
 * @returns {PaySchedule | null}
 */
export function scheduleForVariant(variant, schedules) {
  const own = variant.payScheduleId ? schedules.find((s) => s.id === variant.payScheduleId) : undefined;
  return own ?? schedules.find((s) => s.isPrimary) ?? null;
}

/**
 * "Ruth, Fortnightly": how a pay schedule is named in a list.
 *
 * @param {PaySchedule} schedule
 * @param {{ id: string, name: string }[]} people
 */
export function scheduleLabel(schedule, people) {
  const who = people.find((p) => p.id === schedule.personId)?.name ?? "Unknown person";
  return `${who}, ${CADENCE_LABELS[schedule.cadence]}`;
}

/**
 * Which payday a variant is on right now, in words.
 *
 * @param {{ payScheduleId: string | null }} variant
 * @param {PaySchedule[]} schedules live pay schedules
 * @param {{ id: string, name: string }[]} people
 * @param {{ locale: string, today: IsoDate }} options
 */
export function variantPaydaySentence(variant, schedules, people, { locale, today }) {
  const own = variant.payScheduleId ? (schedules.find((s) => s.id === variant.payScheduleId) ?? null) : null;
  const schedule = own ?? schedules.find((s) => s.isPrimary) ?? null;
  if (!schedule) return "No pay schedule is set up yet, so there is no payday.";
  const next = comingPaydays(schedule, today, 1)[0];
  const nextText = next ? `, next ${formatPayday(next, locale, today)}` : "";
  const label = scheduleLabel(schedule, people);
  return own
    ? `Its own payday: ${label}${nextText}.`
    : `The household's payday: ${label}${nextText}.`;
}

/**
 * The search for "Preview a plan": the variant's income, from its next start
 * when it is scheduled later, and its own plan when it has one in use.
 * Running or unscheduled: no date, so the page opens on today.
 *
 * @param {{
 *   variantId: string,
 *   entries: { variantId: string, startsOn: IsoDate, endsOn: IsoDate | null }[],
 *   today: IsoDate,
 *   planId: string | null,
 * }} input
 * @returns {{ income: string, on?: IsoDate, plan?: string }}
 */
export function previewSearch({ variantId, entries, today, planId }) {
  const mine = entries.filter((e) => e.variantId === variantId);
  const running = mine.some((e) => e.startsOn <= today && (e.endsOn === null || e.endsOn > today));
  const next = running
    ? undefined
    : mine
        .map((e) => e.startsOn)
        .filter((d) => d > today)
        .sort()[0];
  return {
    income: variantId,
    ...(next ? { on: next } : {}),
    ...(planId ? { plan: planId } : {}),
  };
}

/**
 * The cadence the per-pay figures in a comparison are in, when both variants
 * share one. Otherwise null: the comparison is per month.
 *
 * @param {{ payCadence: Cadence | null }} a
 * @param {{ payCadence: Cadence | null }} b
 * @returns {Cadence | null}
 */
export function sharedPayCadence(a, b) {
  return a.payCadence !== null && a.payCadence === b.payCadence ? a.payCadence : null;
}
