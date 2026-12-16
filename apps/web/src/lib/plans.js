import { getDateFormat } from "@/lib/dates.js";

/** @import { Cadence, Cents, IsoDate, PaySegment } from "@budget/engine" */

// What a plan is doing, in the words every screen uses for it. One place,
// because the page, the plan picker, the income screen and the dashboard all
// say it, and a household that opens the app once a month has to recognise
// the same sentence each time.

/**
 * @typedef {{
 *   id: string, version: number, status: "draft" | "active" | "archived",
 *   note: string | null, createdAt: string, activatedAt: string | null,
 * }} VersionSummary
 */

/**
 * One plan from `GET /allocation-plans`.
 *
 * - `variantRunning` / `variantStartsOn` — whether the variant it's for is
 *   running today, or when it next starts (null when it isn't scheduled).
 * - `inUsePlan` — the plan that variant uses, which may be this one.
 *
 * @typedef {{
 *   id: string, name: string,
 *   incomeVariantId: string, incomeVariantName: string | null,
 *   isInUse: boolean, variantRunning: boolean, variantStartsOn: IsoDate | null,
 *   inUsePlan: { id: string, name: string } | null,
 *   activeVersion: VersionSummary | null, draftVersion: VersionSummary | null,
 *   versionCount: number,
 * }} Plan
 */

/**
 * `running` is null when the schedule doesn't say which variant is on today;
 * its `planId` is null when that variant has no plan in use.
 *
 * @typedef {{
 *   plans: Plan[],
 *   running: { variantId: string, variantName: string | null, planId: string | null } | null,
 * }} PlansPayload
 */

/**
 * One transfer to edit at the bank. `deltaPerPayCents` is null across a change
 * of pay frequency, where the two figures aren't in the same unit.
 *
 * @typedef {{
 *   accountId: string, accountName: string,
 *   fromPerPayCents: Cents | null, toPerPayCents: Cents | null, deltaPerPayCents: Cents | null,
 * }} BankChange
 */

/**
 * @typedef {{
 *   status: "recorded" | "not_recorded" | "cadence_changed" | "set_ahead",
 *   recordedOn: IsoDate | null, from: IsoDate | null, aheadFrom: IsoDate | null,
 *   payCadence: Cadence, recordedPayCadence: Cadence | null,
 *   changes: BankChange[],
 * }} BankComparison
 */

/** @typedef {{ segments: PaySegment[] }} PaySegmentsPayload */

/**
 * "Wed 30 Dec", with the year only when it isn't this one. A payday is
 * recognised by its weekday, so every date a plan starts on carries it.
 *
 * @param {IsoDate} iso
 * @param {string} locale
 * @param {IsoDate} today
 */
export function formatPayday(iso, locale, today) {
  const sameYear = iso.slice(0, 4) === today.slice(0, 4);
  const parts = getDateFormat(locale, {
    weekday: "short",
    day: "numeric",
    month: "short",
    ...(sameYear ? {} : { year: "numeric" }),
  }).formatToParts(new Date(`${iso}T00:00:00`));
  // Joined by hand: en-AU puts a comma after the weekday, which reads as a
  // pause in the middle of "Starts Wed, 30 Dec, with PL Gov".
  return parts
    .filter((p) => p.type !== "literal")
    .map((p) => p.value)
    .join(" ");
}

/** @param {{ incomeVariantName: string | null }} plan */
function variantOf(plan) {
  return plan.incomeVariantName ?? "its income variant";
}

/**
 * The sentence under the plan's name.
 *
 * @param {Plan} plan
 * @param {{ locale: string, today: IsoDate }} options
 */
export function planStatusText(plan, { locale, today }) {
  const variant = variantOf(plan);
  if (plan.isInUse) {
    if (plan.variantRunning) return `In use now, for ${variant}`;
    if (plan.variantStartsOn) return `Starts ${formatPayday(plan.variantStartsOn, locale, today)}, with ${variant}`;
    return `Set for ${variant}, which isn't scheduled`;
  }
  return plan.inUsePlan
    ? `Not in use. ${variant} uses "${plan.inUsePlan.name}"`
    : `Not in use. ${variant} has no plan in use`;
}

/**
 * The same state in the two or three words that fit beside a name in a list.
 *
 * @param {Plan} plan
 * @param {{ locale: string, today: IsoDate }} options
 */
export function planStatusShort(plan, { locale, today }) {
  if (!plan.isInUse) return "Not in use";
  if (plan.variantRunning) return "In use";
  if (plan.variantStartsOn) return `Starts ${formatPayday(plan.variantStartsOn, locale, today)}`;
  return "Not scheduled";
}

/**
 * What pressing the button does, and when. Said before it's pressed: the
 * question the old Apply button never answered.
 *
 * @param {Plan} plan
 * @param {number | null} changedTransfers null when what the bank has can't be
 *   compared (never recorded, or in another pay frequency)
 * @param {{ locale: string, today: IsoDate }} options
 */
export function planEffectText(plan, changedTransfers, { locale, today }) {
  if (plan.variantRunning) {
    if (changedTransfers === null) return "Sets your transfers now";
    if (changedTransfers === 0) return "No transfer amounts change";
    return `Changes ${changedTransfers} transfer${changedTransfers === 1 ? "" : "s"} now`;
  }
  if (plan.variantStartsOn) return `Nothing changes until ${formatPayday(plan.variantStartsOn, locale, today)}`;
  return `Nothing changes until ${variantOf(plan)} is scheduled`;
}

/**
 * The plan to open on. The one in use now, else one that's set to be used,
 * else the first. Never one picked because its variant happens to match: that
 * is how a new, empty plan once hid the real one.
 *
 * @param {PlansPayload} payload
 * @returns {Plan | null}
 */
export function defaultPlan({ plans, running }) {
  return (
    (running?.planId ? plans.find((p) => p.id === running.planId) : undefined) ??
    plans.find((p) => p.isInUse) ??
    plans[0] ??
    null
  );
}
