import { planScheduleAdd, planScheduleMove, planScheduleRemove } from "@budget/engine";

/** @import { IsoDate, ScheduleConflict, SchedulePlan } from "@budget/engine" */

// The sentences under the schedule form and in the delete confirmation: what
// saving will do, said before it's done. The engine's planners decide; this
// only words their answer, so the form, the confirmation and the API can't
// disagree about what happens. No dates are formatted here: callers pass
// `format`, so "Wed 30 Dec" is spelled in one place (`formatPayday`).

/** @typedef {{ id: string, variantId: string, startsOn: IsoDate, endsOn: IsoDate | null }} Entry */

/**
 * `ok` — saving works; the sentences say what moves.
 * `conflict` — saving is blocked; the sentences say by what.
 * `bad_range` — the end isn't after the start.
 * `unchanged` — editing an entry without touching its dates.
 *
 * @typedef {{ status: "ok" | "conflict" | "bad_range" | "unchanged", sentences: string[], plan: SchedulePlan | null }} ScheduleOutcome
 */

/**
 * @typedef {{
 *   entries: Entry[],
 *   nameOf: (variantId: string) => string,
 *   format: (iso: IsoDate) => string,
 * }} Words
 */

/** @param {ScheduleConflict} conflict @param {IsoDate} startsOn @param {Words} words */
function conflictSentence(conflict, startsOn, { nameOf, format }) {
  const name = nameOf(conflict.variantId);
  if (conflict.reason === "already_running") return `${name} is already running on ${format(startsOn)}.`;
  if (conflict.reason === "starts_within") {
    return `${name} already starts on ${format(conflict.startsOn)}, inside that range. Change or remove that entry first.`;
  }
  return `${name} already starts on ${format(conflict.startsOn)}. Change or remove that entry first.`;
}

/**
 * What saving a new entry (`entryId` null) or moving one will do.
 *
 * @param {Words & {
 *   entryId?: string | null,
 *   variantId: string,
 *   startsOn: IsoDate,
 *   endsOn: IsoDate | null,
 * }} input
 * @returns {ScheduleOutcome}
 */
export function describeScheduleChange({ entries, entryId = null, variantId, startsOn, endsOn, nameOf, format }) {
  const words = { entries, nameOf, format };
  const existing = entryId === null ? null : (entries.find((e) => e.id === entryId) ?? null);

  // Dates as stored: the server moves nothing, even where old data already
  // overlaps, so the form must not announce a change (or a conflict) either.
  if (existing && existing.startsOn === startsOn && existing.endsOn === endsOn) {
    return { status: "unchanged", sentences: ["The dates stay as they are."], plan: null };
  }

  /** @type {SchedulePlan} */
  let plan;
  try {
    plan = existing
      ? planScheduleMove(entries, existing.id, { startsOn, endsOn })
      : planScheduleAdd(entries, { variantId, startsOn, endsOn });
  } catch (err) {
    // The planners refuse an end that isn't after the start. A field error,
    // never a crash.
    if (err instanceof RangeError) {
      return { status: "bad_range", sentences: ["The end date must be after the start date."], plan: null };
    }
    throw err;
  }

  if (plan.conflicts.length > 0) {
    return {
      status: "conflict",
      sentences: plan.conflicts.map((c) => conflictSentence(c, startsOn, words)),
      plan,
    };
  }

  /** @type {string[]} */
  const sentences = [];
  const before = new Map(entries.map((e) => [e.id, e]));

  for (const u of plan.updates) {
    const was = before.get(u.id);
    const name = nameOf(u.variantId);
    if (was && was.startsOn !== u.startsOn) sentences.push(`${name} now starts ${format(u.startsOn)}.`);
    if (!was || was.endsOn !== u.endsOn) {
      sentences.push(u.endsOn ? `${name} ends ${format(u.endsOn)}.` : `${name} carries on with no end date.`);
    }
  }

  for (const c of plan.creates) {
    sentences.push(
      `${nameOf(c.variantId)} picks up again ${format(c.startsOn)}${c.endsOn ? ` and stops ${format(c.endsOn)}` : ""}.`,
    );
  }

  // Left open, but another entry starts later: it stops there, so a later
  // change is never hidden behind this one.
  if (endsOn === null && plan.endsOn !== null) {
    const next = entries.find((e) => e.id !== entryId && e.startsOn === plan.endsOn);
    sentences.push(
      next
        ? `${nameOf(variantId)} stops ${format(plan.endsOn)}, when ${nameOf(next.variantId)} starts.`
        : `${nameOf(variantId)} stops ${format(plan.endsOn)}.`,
    );
  }

  if (sentences.length === 0) sentences.push("Nothing else changes.");
  return { status: "ok", sentences, plan };
}

/**
 * What deleting an entry hands back, and to whom.
 *
 * @param {Words & { id: string }} input
 * @returns {{ sentences: string[], carriesOn: boolean, merged: boolean }}
 */
export function describeScheduleRemoval({ entries, id, nameOf, format }) {
  const removed = entries.find((e) => e.id === id);
  if (!removed) return { sentences: [], carriesOn: false, merged: false };
  const plan = planScheduleRemove(entries, id);
  const merged = plan.deletes.length > 1;

  if (plan.updates.length === 0) {
    const range = removed.endsOn
      ? `from ${format(removed.startsOn)} until ${format(removed.endsOn)}`
      : `from ${format(removed.startsOn)} on`;
    return {
      sentences: [`Nothing carries on in its place, so no income is scheduled ${range}.`],
      carriesOn: false,
      merged: false,
    };
  }

  const sentences = plan.updates.map((u) => {
    const name = nameOf(u.variantId);
    const until = u.endsOn ? `until ${format(u.endsOn)}` : "with no end date";
    return merged
      ? `${name} carries on ${until}, joined with the ${name} entry that follows.`
      : `${name} carries on ${until}.`;
  });
  return { sentences, carriesOn: true, merged };
}

/**
 * Which plan a variant uses.
 *
 * @template {{ incomeVariantId: string, isInUse: boolean }} P
 * @param {P[]} plans
 * @param {string} variantId
 * @returns {P | null}
 */
export function planInUseFor(plans, variantId) {
  return plans.find((p) => p.incomeVariantId === variantId && p.isInUse) ?? null;
}

/**
 * The plan that comes with a variant, or that it has none yet.
 *
 * @param {string} variantName
 * @param {{ name: string } | null} plan
 */
export function planSentence(variantName, plan) {
  return plan ? `Uses the plan "${plan.name}".` : `${variantName} has no plan in use yet.`;
}
