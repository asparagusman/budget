import { buildPaySegments, equivalent, payScheduleAt } from "@budget/engine";

/** @import { Cadence, Cents, IsoDate, PaySchedule, PaySegment } from "@budget/engine" */

/**
 * Reads the household's transfer cadence from the primary pay schedule
 * (phase 04) — null if none is set yet, in which case per-pay totals can't
 * be computed at all (phases/05-income.md "API": "If none is set, return
 * the totals in monthly only and have the UI prompt the operator to set
 * one.").
 *
 * @param {import("@budget/schema").Db} db
 * @returns {Promise<Cadence | null>}
 */
export async function getPrimaryPayCadence(db) {
  const primary = await db.query.paySchedules.findFirst({
    where: (p, { and: andCol, eq: eqCol, isNull: isNullCol }) =>
      andCol(eqCol(p.isPrimary, true), isNullCol(p.archivedAt)),
  });
  return primary?.cadence ?? null;
}

/**
 * Full primary pay schedule (anchor + cadence) — phase 06 needs the anchor
 * as well to project paydays for its balance curve, where
 * `getPrimaryPayCadence` above (all income's per-pay totals need) isn't
 * enough.
 *
 * @param {import("@budget/schema").Db} db
 * @returns {Promise<PaySchedule | null>}
 */
export async function getPrimaryPaySchedule(db) {
  const primary = await db.query.paySchedules.findFirst({
    where: (p, { and: andCol, eq: eqCol, isNull: isNullCol }) =>
      andCol(eqCol(p.isPrimary, true), isNullCol(p.archivedAt)),
  });
  return primary ? { anchorDate: primary.anchorDate, cadence: primary.cadence } : null;
}

/** @param {{ anchorDate: IsoDate, cadence: Cadence }} row @returns {PaySchedule} */
function toSchedule(row) {
  return { anchorDate: row.anchorDate, cadence: row.cadence };
}

/**
 * Which pay schedule a variant runs on: its own while neither it nor the
 * schedule is archived, otherwise the household's primary. One read of the
 * schedules serves every variant, so a list of them costs one query.
 *
 * @param {import("@budget/schema").Db} db
 */
export async function loadPayScheduleLookup(db) {
  const rows = await db.query.paySchedules.findMany({
    where: (p, { isNull: isNullCol }) => isNullCol(p.archivedAt),
  });
  const primaryRow = rows.find((r) => r.isPrimary);
  /** @type {PaySchedule | null} */
  const primary = primaryRow ? toSchedule(primaryRow) : null;
  const byId = new Map(rows.map((r) => [r.id, toSchedule(r)]));
  /**
   * The variant's own schedule, null when it has none (or it is archived).
   *
   * @param {{ payScheduleId?: string | null, archivedAt?: Date | null }} variant
   * @returns {PaySchedule | null}
   */
  const own = (variant) => {
    if (variant.archivedAt || !variant.payScheduleId) return null;
    return byId.get(variant.payScheduleId) ?? null;
  };
  return {
    primary,
    own,
    /** @param {{ payScheduleId?: string | null, archivedAt?: Date | null }} variant */
    forVariant: (variant) => own(variant) ?? primary,
  };
}

/**
 * The household's paydays as segments: a schedule entry whose variant has its
 * own live schedule contributes that schedule for its dates, and the primary
 * covers everything else (gaps, overlaps, variants without one). With no
 * variant on its own schedule this is one unbounded segment of the primary, so
 * every figure is what it was before variants had paydays.
 *
 * @param {import("@budget/schema").Db} db
 * @returns {Promise<PaySegment[]>}
 */
export async function loadPaySegments(db) {
  const [lookup, entryRows, variants] = await Promise.all([
    loadPayScheduleLookup(db),
    db.query.variantSchedule.findMany({}),
    db.query.incomeVariants.findMany({}),
  ]);
  const variantById = new Map(variants.map((v) => [v.id, v]));
  return buildPaySegments({
    entries: entryRows.map((e) => {
      const variant = variantById.get(e.variantId);
      return { startsOn: e.startsOn, endsOn: e.endsOn, schedule: variant ? lookup.own(variant) : null };
    }),
    fallback: lookup.primary,
  });
}

/**
 * Our payday on `on`: the schedule of whichever variant is running that day if
 * it has its own, else the primary. Null when neither exists.
 *
 * @param {import("@budget/schema").Db} db
 * @param {IsoDate} on
 * @returns {Promise<PaySchedule | null>}
 */
export async function payScheduleOn(db, on) {
  return payScheduleAt(await loadPaySegments(db), on);
}

/**
 * A variant's own live schedule, else the primary. For previewing a variant on
 * the payday it would really arrive on, whether or not it is scheduled.
 *
 * @param {import("@budget/schema").Db} db
 * @param {string} variantId
 * @returns {Promise<PaySchedule | null>}
 */
export async function payScheduleForVariant(db, variantId) {
  const [lookup, variant] = await Promise.all([
    loadPayScheduleLookup(db),
    db.query.incomeVariants.findFirst({ where: (v, { eq: eqCol }) => eqCol(v.id, variantId) }),
  ]);
  return variant ? lookup.forVariant(variant) : lookup.primary;
}

/**
 * A calendar date the way API messages show it: "30 Dec 2026", in the
 * household's locale and in UTC so the server's zone can't move it a day.
 *
 * @param {import("@budget/schema").Db} db
 * @returns {Promise<(iso: IsoDate) => string>}
 */
export async function loadDateFormatter(db) {
  const row = await db.query.settings.findFirst({ where: (s, { eq: eqCol }) => eqCol(s.key, "locale") });
  const locale = typeof row?.value === "string" ? row.value : "en-AU";
  const day = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  return (iso) => day.format(new Date(`${iso}T00:00:00Z`));
}

/** @typedef {{ perPay: Cents | null, perMonth: Cents, perYear: Cents }} CadenceTotals */

/**
 * Every figure here comes from the engine's `equivalent()` — this function
 * only sums what `equivalent()` already converted, never its own cadence
 * arithmetic (phases/README.md "Money", phases/05-income.md "API": "never
 * recomputed in a component").
 *
 * `totalCents` is the SUM of `perPersonCents`, not a separate conversion of
 * the combined raw amount. The two can differ by a cent right at a rounding
 * boundary — `equivalent()` rounds each conversion to the nearest cent, and
 * rounding two numbers then adding them doesn't always equal rounding their
 * sum — but a header total that doesn't reconcile with the breakdown under
 * it reads as a bug, so internal consistency wins here.
 *
 * @param {{ personId: string, amountCents: Cents, cadence: Cadence }[]} lines
 * @param {Cadence | null} payCadence
 */
export function computeVariantTotals(lines, payCadence) {
  /** @type {Record<string, CadenceTotals>} */
  const perPersonCents = {};

  for (const line of lines) {
    const existing = perPersonCents[line.personId] ?? {
      perPay: payCadence ? 0 : null,
      perMonth: 0,
      perYear: 0,
    };
    perPersonCents[line.personId] = {
      perPay: payCadence
        ? /** @type {Cents} */ (existing.perPay) + equivalent(line.amountCents, line.cadence, payCadence)
        : null,
      perMonth: existing.perMonth + equivalent(line.amountCents, line.cadence, "monthly"),
      perYear: existing.perYear + equivalent(line.amountCents, line.cadence, "yearly"),
    };
  }

  const totalCents = Object.values(perPersonCents).reduce(
    (acc, t) => ({
      perPay: payCadence ? /** @type {Cents} */ (acc.perPay) + /** @type {Cents} */ (t.perPay) : null,
      perMonth: acc.perMonth + t.perMonth,
      perYear: acc.perYear + t.perYear,
    }),
    /** @type {CadenceTotals} */ ({ perPay: payCadence ? 0 : null, perMonth: 0, perYear: 0 }),
  );

  return { perPersonCents, totalCents };
}

/**
 * Shared response shape for a variant — the list endpoint, the create/update
 * responses and `/income/resolve` all return exactly this, so the frontend
 * never has to know about more than one variant shape.
 *
 * `payCadence` is the cadence the per-pay totals are in: the variant's own
 * schedule's if it has one, else the household's. Callers work it out (see
 * `loadPayScheduleLookup`), so the totals and the cadence reported beside them
 * can't disagree.
 *
 * @param {{ id: string, name: string, notes: string | null, sortOrder: number, payScheduleId?: string | null }} variant
 * @param {{ id: string, variantId: string, personId: string, label: string | null, amountCents: Cents, cadence: Cadence, notes: string | null, sortOrder: number }[]} lines
 * @param {Cadence | null} payCadence
 */
export function serializeVariant(variant, lines, payCadence) {
  return {
    id: variant.id,
    name: variant.name,
    notes: variant.notes,
    sortOrder: variant.sortOrder,
    payScheduleId: variant.payScheduleId ?? null,
    payCadence,
    lines,
    totals: computeVariantTotals(lines, payCadence),
  };
}
