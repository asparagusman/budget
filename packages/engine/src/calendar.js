import {
  addDays,
  addMonths,
  differenceInCalendarDays,
  differenceInCalendarMonths,
} from "date-fns";
import { OCCURRENCES_PER_YEAR } from "./cadence.js";
import { mustAt } from "./invariant.js";

/** @import { Cadence } from "./cadence.js" */

/** Calendar date, no timezone, ever. 'YYYY-MM-DD'. A bill due on the 14th is
 * due on the 14th everywhere.
 *
 * @typedef {string} IsoDate
 */

/**
 * Half-open: [from, to).
 *
 * @typedef {{ from: IsoDate, to: IsoDate }} DateWindow
 */

/** @typedef {{ anchorDate: IsoDate, cadence: Cadence }} PaySchedule */

// Internal only: Date is used purely as a calendar-arithmetic scratchpad.
// Every value is constructed and read back through *local* getters/setters
// only — never UTC, never toISOString — so the machine's timezone can never
// leak into a result. As long as construction and reading stay on the same
// side of that line, the actual local offset is irrelevant.
/** @param {IsoDate} iso */
function parseIsoDate(iso) {
  const parts = iso.split("-");
  const y = Number(parts[0]);
  const m = Number(parts[1]);
  const d = Number(parts[2]);
  return new Date(y, m - 1, d);
}

/** @param {Date} date */
function formatIsoDate(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** @type {Partial<Record<Cadence, number>>} */
const DAYS_PER_OCCURRENCE = {
  weekly: 7,
  fortnightly: 14,
};

/** @type {Partial<Record<Cadence, number>>} */
const MONTHS_PER_OCCURRENCE = {
  monthly: 1,
  every_2_months: 2,
  quarterly: 3,
  every_6_months: 6,
  yearly: 12,
};

/**
 * Months-per-occurrence for a cadence not measured in days. Throws rather
 * than coercing, so a cadence added to the union but missing from both tables
 * fails loudly instead of silently producing NaN dates.
 *
 * @param {Cadence} cadence
 */
function monthsPerOccurrence(cadence) {
  const months = MONTHS_PER_OCCURRENCE[cadence];
  if (months === undefined) {
    throw new Error(`No occurrence interval defined for cadence ${cadence}.`);
  }
  return months;
}

/**
 * Returns the date of the k-th occurrence (k may be negative) counted from
 * the schedule's anchor. Always computed directly from the anchor — never by
 * chaining off the previous occurrence — so a monthly series anchored on the
 * 31st lands on the last day of a shorter month without permanently dragging
 * the anchor day backwards in later months.
 *
 * @param {Date} anchor
 * @param {Cadence} cadence
 * @param {number} k
 */
function occurrenceDate(anchor, cadence, k) {
  const days = DAYS_PER_OCCURRENCE[cadence];
  if (days !== undefined) return addDays(anchor, k * days);
  return addMonths(anchor, k * monthsPerOccurrence(cadence));
}

/** Rough (possibly off-by-a-few) occurrence index nearest `target`, used only
 * as a starting point for the exact walk below.
 *
 * @param {Date} anchor
 * @param {Cadence} cadence
 * @param {Date} target
 */
function estimateIndex(anchor, cadence, target) {
  const days = DAYS_PER_OCCURRENCE[cadence];
  if (days !== undefined) {
    return Math.floor(differenceInCalendarDays(target, anchor) / days);
  }
  return Math.floor(
    differenceInCalendarMonths(target, anchor) / monthsPerOccurrence(cadence),
  );
}

const MAX_WALK = 1_000_000;

/** Every payday in `window`, ascending, as `[from, to)`.
 *
 * @param {PaySchedule} schedule
 * @param {DateWindow} window
 */
export function projectPaydays(schedule, window) {
  const anchor = parseIsoDate(schedule.anchorDate);
  const fromDate = parseIsoDate(window.from);
  const toDate = parseIsoDate(window.to);
  /** @param {number} k */
  const dateAt = (k) => occurrenceDate(anchor, schedule.cadence, k);

  // Start a little before the estimate and walk to the true first occurrence
  // on or after `from` — the estimate can be off by one due to month-end
  // clamping, so don't trust it beyond "roughly here".
  let k = estimateIndex(anchor, schedule.cadence, fromDate) - 2;
  let guard = 0;
  while (dateAt(k) < fromDate) {
    k++;
    if (++guard > MAX_WALK)
      throw new Error("projectPaydays: runaway forward search");
  }
  while (k > 0 && dateAt(k - 1) >= fromDate) {
    k--;
    if (++guard > MAX_WALK)
      throw new Error("projectPaydays: runaway backward search");
  }

  /** @type {IsoDate[]} */
  const results = [];
  guard = 0;
  for (let d = dateAt(k); d < toDate; d = dateAt(++k)) {
    results.push(formatIsoDate(d));
    if (++guard > MAX_WALK)
      throw new Error("projectPaydays: runaway collection");
  }
  return results;
}

/**
 * @param {PaySchedule} schedule
 * @param {DateWindow} window
 */
export function countPaydays(schedule, window) {
  return projectPaydays(schedule, window).length;
}

/** Length of `window` in calendar days (`to - from`, matching the half-open
 * `[from, to)` convention).
 *
 * @param {DateWindow} window
 */
export function windowLengthDays(window) {
  return differenceInCalendarDays(
    parseIsoDate(window.to),
    parseIsoDate(window.from),
  );
}

/** `date` shifted by `days` calendar days (negative moves backward).
 *
 * @param {IsoDate} date
 * @param {number} days
 */
export function addDaysIso(date, days) {
  return formatIsoDate(addDays(parseIsoDate(date), days));
}

/** Calendar days from `from` to `to` (`to - from`).
 *
 * @param {IsoDate} from
 * @param {IsoDate} to
 */
export function daysBetween(from, to) {
  return differenceInCalendarDays(parseIsoDate(to), parseIsoDate(from));
}

/** How many whole periods of `cadence` fit between two dates — 39 fortnights,
 * about 18 months.
 *
 * Exists so a duration is never expressed in a unit nobody used: the source
 * spreadsheet labelled a column of fortnights "Weeks to save" and understated
 * every emergency-fund timeline by half (phases/09-goals-projections.md
 * "/goals"). Callers ask for periods of a named cadence and label the answer
 * with that cadence's own name, so the two can't drift apart.
 *
 * Uses the conventional average period length (365.25 / occurrences per year)
 * rather than walking a real schedule — this answers "how long", not "which
 * dates"; `projectPaydays` is the one that lands on actual days.
 *
 * @param {IsoDate} from
 * @param {IsoDate} to
 * @param {Cadence} cadence
 */
export function periodsBetween(from, to, cadence) {
  const days = daysBetween(from, to);
  return Math.round(days / (365.25 / OCCURRENCES_PER_YEAR[cadence]));
}

/** The pay cycle (payday-to-payday window) that `on` falls inside. If `on`
 * lands exactly on a payday, that payday is the cycle start.
 *
 * @param {PaySchedule} primary
 * @param {IsoDate} on
 */
export function resolveCycle(primary, on) {
  const anchor = parseIsoDate(primary.anchorDate);
  const onDate = parseIsoDate(on);
  /** @param {number} k */
  const dateAt = (k) => occurrenceDate(anchor, primary.cadence, k);

  let k = estimateIndex(anchor, primary.cadence, onDate);
  let guard = 0;
  while (dateAt(k) > onDate) {
    k--;
    if (++guard > MAX_WALK)
      throw new Error("resolveCycle: runaway backward search");
  }
  while (dateAt(k + 1) <= onDate) {
    k++;
    if (++guard > MAX_WALK)
      throw new Error("resolveCycle: runaway forward search");
  }

  return {
    cycleStart: formatIsoDate(dateAt(k)),
    cycleEnd: formatIsoDate(dateAt(k + 1)),
  };
}

/**
 * @typedef {{
 *   variantId: string,
 *   startsOn: IsoDate,
 *   endsOn: IsoDate | null
 * }} VariantScheduleEntry
 *
 * - `endsOn` — null = open-ended, still in effect.
 */

/**
 * @typedef {{ kind: "overlap", variantIds: string[], from: IsoDate, to: IsoDate }
 *   | { kind: "gap", from: IsoDate, to: IsoDate }} VariantDiagnostic
 */

/**
 * @typedef {{
 *   variantId: string | null,
 *   diagnostics: VariantDiagnostic[]
 * }} VariantResolution
 */

/**
 * Resolves which income variant is in effect on `on`. Never guesses: if more
 * than one entry covers the date, `variantId` is `null` and an `overlap`
 * diagnostic is reported instead of silently picking one; if none covers it,
 * `variantId` is `null` with a `gap` diagnostic. Exactly one covering entry
 * resolves cleanly with no diagnostics.
 *
 * Diagnostic ranges are bounded by the neighbouring entries actually present
 * in `entries`. Where a gap or overlap is open-ended on one side (no
 * neighbouring entry to bound it), that side is reported as `on` itself —
 * this only ever surfaces as an operator-facing warning, never as a value
 * fed back into a calculation, so an unbounded side collapsing to the query
 * date is an acceptable, clearly-flagged approximation.
 *
 * The `@returns` is load-bearing: without it every `kind: "overlap"` literal
 * below widens to `string`, and callers that switch on it (the dashboard's
 * warnings strip) lose the discriminated union.
 *
 * @param {VariantScheduleEntry[]} entries
 * @param {IsoDate} on
 * @returns {VariantResolution}
 */
export function resolveVariant(entries, on) {
  const onDate = parseIsoDate(on);
  const covering = entries.filter((e) => {
    const start = parseIsoDate(e.startsOn);
    if (start > onDate) return false;
    if (e.endsOn === null) return true;
    return onDate < parseIsoDate(e.endsOn);
  });

  if (covering.length === 1) {
    const only = mustAt(covering, 0, "covering variant");
    return { variantId: only.variantId, diagnostics: [] };
  }

  if (covering.length > 1) {
    const starts = covering.map((e) => parseIsoDate(e.startsOn));
    const from = formatIsoDate(
      new Date(Math.max(...starts.map((d) => d.getTime()))),
    );
    // TS 5.5+ infers a type predicate for this filter, so the following map
    // sees IsoDate rather than IsoDate | null — no assertion needed.
    const boundedEnds = covering
      .map((e) => e.endsOn)
      .filter((endsOn) => endsOn !== null)
      .map((endsOn) => parseIsoDate(endsOn));
    const to =
      boundedEnds.length > 0
        ? formatIsoDate(
            new Date(Math.min(...boundedEnds.map((d) => d.getTime()))),
          )
        : on;
    return {
      variantId: null,
      diagnostics: [
        {
          kind: "overlap",
          variantIds: covering.map((e) => e.variantId),
          from,
          to,
        },
      ],
    };
  }

  // No entry covers `on` — find the nearest bounding neighbours, if any.
  const previousEnds = entries
    .map((e) => e.endsOn)
    .filter((endsOn) => endsOn !== null)
    .map((endsOn) => parseIsoDate(endsOn))
    .filter((d) => d <= onDate);
  const nextStarts = entries
    .map((e) => parseIsoDate(e.startsOn))
    .filter((d) => d > onDate);

  const from =
    previousEnds.length > 0
      ? formatIsoDate(
          new Date(Math.max(...previousEnds.map((d) => d.getTime()))),
        )
      : on;
  const to =
    nextStarts.length > 0
      ? formatIsoDate(new Date(Math.min(...nextStarts.map((d) => d.getTime()))))
      : on;

  return { variantId: null, diagnostics: [{ kind: "gap", from, to }] };
}

/**
 * A stretch of time with one pay schedule, half-open [from, to). Null on either
 * side means unbounded.
 *
 * @typedef {{ from: IsoDate | null, to: IsoDate | null, schedule: PaySchedule }} PaySegment
 */

/** @param {PaySchedule} a @param {PaySchedule} b */
function sameSchedule(a, b) {
  return a.anchorDate === b.anchorDate && a.cadence === b.cadence;
}

/**
 * Turns "which pay schedule applies when" into ordered, non-overlapping
 * segments, so paydays can be drawn across a change of schedule.
 *
 * Each entry is a stretch of days (`endsOn` exclusive, null = open-ended) that
 * may carry its own schedule. On any day exactly one entry covering it, with a
 * schedule, wins. Otherwise the fallback (the household's primary schedule)
 * applies — that covers a gap, an entry with no schedule of its own, and
 * overlapping entries, where guessing a winner would be worse than saying
 * "the household's own payday". With no fallback either, the day is simply not
 * in any segment: the caller is told there is no payday rather than handed an
 * invented one. Neighbours that end up sharing a schedule are merged, so a
 * change that changes nothing leaves one segment.
 *
 * @param {{
 *   entries: { startsOn: IsoDate, endsOn: IsoDate | null, schedule: PaySchedule | null }[],
 *   fallback: PaySchedule | null
 * }} args
 * @returns {PaySegment[]}
 */
export function buildPaySegments({ entries, fallback }) {
  const boundaries = Array.from(
    new Set(entries.flatMap((e) => (e.endsOn === null ? [e.startsOn] : [e.startsOn, e.endsOn]))),
  ).sort();

  // Elementary pieces: before the first boundary, between each pair, after the last.
  /** @type {{ from: IsoDate | null, to: IsoDate | null }[]} */
  const pieces = [];
  if (boundaries.length === 0) pieces.push({ from: null, to: null });
  else {
    pieces.push({ from: null, to: mustAt(boundaries, 0, "first boundary") });
    for (let i = 0; i + 1 < boundaries.length; i++) {
      pieces.push({ from: mustAt(boundaries, i, "boundary"), to: mustAt(boundaries, i + 1, "boundary") });
    }
    pieces.push({ from: mustAt(boundaries, boundaries.length - 1, "last boundary"), to: null });
  }

  /** @type {PaySegment[]} */
  const segments = [];
  for (const piece of pieces) {
    // A piece lies wholly inside or wholly outside each entry, because every
    // entry edge is a boundary, so testing the piece's start is enough.
    const covering =
      piece.from === null
        ? []
        : entries.filter(
            (e) => e.startsOn <= (piece.from ?? "") && (e.endsOn === null || (piece.from ?? "") < e.endsOn),
          );
    const only = covering.length === 1 ? mustAt(covering, 0, "covering entry") : null;
    const schedule = only?.schedule ?? fallback;
    if (schedule === null) continue;

    const last = segments[segments.length - 1];
    if (last !== undefined && last.to === piece.from && sameSchedule(last.schedule, schedule)) {
      last.to = piece.to;
    } else {
      segments.push({ from: piece.from, to: piece.to, schedule });
    }
  }
  return segments;
}

/** @param {PaySegment} segment @param {IsoDate} on */
function segmentCovers(segment, on) {
  return (segment.from === null || segment.from <= on) && (segment.to === null || on < segment.to);
}

/**
 * The pay schedule in force on `on`, or null when the segments leave that day
 * uncovered.
 *
 * @param {PaySegment[]} segments
 * @param {IsoDate} on
 * @returns {PaySchedule | null}
 */
export function payScheduleAt(segments, on) {
  return segments.find((s) => segmentCovers(s, on))?.schedule ?? null;
}

/**
 * Every payday in `window` across a change of schedule, ascending. Each
 * segment contributes the paydays of its own schedule that fall inside both it
 * and the window, so a schedule never reaches past the day it stopped applying.
 * One unbounded segment gives exactly `projectPaydays`.
 *
 * @param {PaySegment[]} segments
 * @param {DateWindow} window
 * @returns {IsoDate[]}
 */
export function projectPaydaysAcross(segments, window) {
  /** @type {IsoDate[]} */
  const results = [];
  for (const segment of segments) {
    const from = segment.from !== null && segment.from > window.from ? segment.from : window.from;
    const to = segment.to !== null && segment.to < window.to ? segment.to : window.to;
    if (from >= to) continue;
    results.push(...projectPaydays(segment.schedule, { from, to }));
  }
  return results;
}

/**
 * The pay cycle that `on` falls inside, across a change of schedule. Null when
 * no schedule covers `on`.
 *
 * Within one schedule this is `resolveCycle`. Across a change, the cycle runs
 * from the last payday before the change to the first payday after it — one
 * longer or shorter cycle rather than two truncated ones — because money is
 * transferred per payday, and a cycle that started or ended on a day nothing
 * was paid would have no figure to show. The last payday before `on` is looked
 * for in earlier segments when the current one hasn't had a payday yet, and the
 * next one in later segments when the current one ends first.
 *
 * @param {PaySegment[]} segments
 * @param {IsoDate} on
 * @returns {{ cycleStart: IsoDate, cycleEnd: IsoDate } | null}
 */
export function resolveCycleAcross(segments, on) {
  const index = segments.findIndex((s) => segmentCovers(s, on));
  if (index < 0) return null;
  const current = mustAt(segments, index, "current segment");
  const own = resolveCycle(current.schedule, on);

  let cycleStart = own.cycleStart;
  if (current.from !== null && cycleStart < current.from) {
    // This segment's schedule hasn't paid yet; the cycle began under an earlier one.
    for (let i = index - 1; i >= 0; i--) {
      const earlier = mustAt(segments, i, "earlier segment");
      if (earlier.to === null) break;
      const candidate = resolveCycle(earlier.schedule, addDaysIso(earlier.to, -1)).cycleStart;
      if (earlier.from === null || candidate >= earlier.from) {
        cycleStart = candidate;
        break;
      }
    }
  }

  let cycleEnd = own.cycleEnd;
  if (current.to !== null && cycleEnd >= current.to) {
    // This segment stops before its next payday; the next one comes from a later segment.
    for (let i = index + 1; i < segments.length; i++) {
      const later = mustAt(segments, i, "later segment");
      if (later.from === null) break;
      const firstCycle = resolveCycle(later.schedule, later.from);
      const candidate = firstCycle.cycleStart === later.from ? later.from : firstCycle.cycleEnd;
      if (later.to === null || candidate < later.to) {
        cycleEnd = candidate;
        break;
      }
    }
  }

  return { cycleStart, cycleEnd };
}

/**
 * A stored schedule row: which variant, from when, until when (exclusive, null =
 * open-ended).
 *
 * @typedef {{ id: string, variantId: string, startsOn: IsoDate, endsOn: IsoDate | null }} ScheduleEntry
 */

/**
 * @typedef {ScheduleEntry & { reason: "same_day" | "starts_within" | "already_running" }} ScheduleConflict
 *
 * - `same_day` — an existing entry starts the same day.
 * - `starts_within` — an existing entry starts inside the range given.
 * - `already_running` — the same variant is already running on the start day.
 */

/**
 * What saving a schedule change will do, worked out before anything is saved.
 *
 * - `startsOn` / `endsOn` — the entry as it will be stored; `endsOn` is
 *   filled in when it was left open but a later entry stops it.
 * - `updates` — other entries whose dates change.
 * - `creates` — new entries (no id), such as the continuation of an entry that
 *   was cut in two.
 * - `deletes` — ids to remove. For a remove, this includes the removed entry.
 * - `conflicts` — the entries that block the change. When any, the other lists
 *   are empty.
 *
 * @typedef {{
 *   startsOn: IsoDate,
 *   endsOn: IsoDate | null,
 *   updates: ScheduleEntry[],
 *   creates: { variantId: string, startsOn: IsoDate, endsOn: IsoDate | null }[],
 *   deletes: string[],
 *   conflicts: ScheduleConflict[]
 * }} SchedulePlan
 */

/**
 * Plans adding a variant to the schedule, so the form can say what will
 * happen ("PL Balanced ends Wed 30 Dec") and the API can do exactly that.
 *
 * Before this, two entries could both stay open and the app then picked
 * neither. Now a new entry takes over from whatever was running: that entry
 * ends the day the new one starts. If it was running past the new entry's end —
 * a one-off fortnight of another income in the middle of a long run — the rest
 * is kept as a continuation, stopping at the next entry. An entry left open
 * ends where the next one starts, so a later change is never silently hidden.
 *
 * It refuses, rather than guesses, when an existing entry starts the same day or
 * inside an explicit range, or the same variant is already running. Dates are
 * ISO strings compared as strings. Pure: nothing is mutated.
 *
 * @param {ScheduleEntry[]} entries
 * @param {{ variantId: string, startsOn: IsoDate, endsOn?: IsoDate | null }} entry
 * @returns {SchedulePlan}
 */
export function planScheduleAdd(entries, { variantId, startsOn, endsOn = null }) {
  if (endsOn !== null && endsOn <= startsOn) {
    throw new RangeError("planScheduleAdd: endsOn must be after startsOn.");
  }

  /** @type {ScheduleConflict[]} */
  const conflicts = [];
  for (const e of entries) {
    if (e.startsOn === startsOn) conflicts.push({ ...e, reason: "same_day" });
    else if (endsOn !== null && e.startsOn > startsOn && e.startsOn < endsOn) {
      conflicts.push({ ...e, reason: "starts_within" });
    } else if (
      e.variantId === variantId &&
      e.startsOn < startsOn &&
      (e.endsOn === null || e.endsOn > startsOn)
    ) {
      conflicts.push({ ...e, reason: "already_running" });
    }
  }

  const laterStarts = entries.map((e) => e.startsOn).filter((d) => d > startsOn).sort();
  const effectiveEnd = endsOn ?? laterStarts[0] ?? null;

  if (conflicts.length > 0) {
    return { startsOn, endsOn: effectiveEnd, updates: [], creates: [], deletes: [], conflicts };
  }

  const covering = entries.filter(
    (e) => e.startsOn < startsOn && (e.endsOn === null || e.endsOn > startsOn),
  );
  const updates = covering.map((e) => ({ ...e, endsOn: startsOn }));

  /** @type {SchedulePlan["creates"]} */
  const creates = [];
  const only = covering.length === 1 ? mustAt(covering, 0, "covering entry") : null;
  if (only !== null && effectiveEnd !== null && (only.endsOn === null || only.endsOn > effectiveEnd)) {
    const nextStart = entries
      .filter((e) => e.id !== only.id && e.startsOn >= effectiveEnd)
      .map((e) => e.startsOn)
      .sort()[0];
    const continuationEnd =
      only.endsOn === null
        ? (nextStart ?? null)
        : nextStart !== undefined && nextStart < only.endsOn
          ? nextStart
          : only.endsOn;
    if (continuationEnd === null || continuationEnd > effectiveEnd) {
      creates.push({ variantId: only.variantId, startsOn: effectiveEnd, endsOn: continuationEnd });
    }
  }

  return { startsOn, endsOn: effectiveEnd, updates, creates, deletes: [], conflicts: [] };
}

/**
 * Plans moving an existing entry to new dates. Same rules as adding it, with the
 * entry itself left out of the schedule, plus one: an entry that ended exactly
 * where this one started was handed over to it, so it follows the new start and
 * the two stay joined instead of leaving a gap or an overlap behind. The same goes
 * for the far end: when a temporary entry is stretched or shortened (leave
 * extended by a fortnight), the entry that carried on from its old end starts
 * where the new end is, as long as that leaves it some time. If the new end
 * reaches or passes the end of that entry it is reported as a conflict, never
 * deleted. An open-ended move just stops where the next entry starts, as an add
 * does. Neither handover applies when the whole entry jumps past its old range,
 * where stretching a neighbour across the gap could swallow other entries.
 *
 * @param {ScheduleEntry[]} entries
 * @param {string} id
 * @param {{ startsOn: IsoDate, endsOn?: IsoDate | null }} to
 * @returns {SchedulePlan}
 */
export function planScheduleMove(entries, id, { startsOn, endsOn = null }) {
  const moving = entries.find((e) => e.id === id);
  if (moving === undefined) throw new Error(`planScheduleMove: no entry ${id}.`);
  const rest = entries.filter((e) => e.id !== id);

  // Handovers only follow a move that stays within the old range's reach: if
  // the start jumps past anything that starts after the old start, dragging a
  // neighbour along would cover that entry.
  const jumpsPast = rest.some((e) => e.startsOn > moving.startsOn && e.startsOn < startsOn);
  const followers = jumpsPast
    ? []
    : rest.filter((e) => e.endsOn === moving.startsOn && e.startsOn < startsOn);
  const followerIds = new Set(followers.map((e) => e.id));
  const successors =
    endsOn === null || moving.endsOn === null || startsOn >= moving.endsOn
      ? []
      : rest.filter(
          (e) =>
            e.startsOn === moving.endsOn &&
            (e.endsOn === null || endsOn < e.endsOn) &&
            // Pulling it earlier must not run it over anything else in between.
            !rest.some(
              (o) =>
                o.id !== e.id &&
                o.startsOn < e.startsOn &&
                (o.endsOn === null || o.endsOn > endsOn),
            ),
        );
  const successorIds = new Set(successors.map((e) => e.id));
  const adjusted = rest.map((e) => {
    if (followerIds.has(e.id)) return { ...e, endsOn: startsOn };
    if (successorIds.has(e.id)) return { ...e, startsOn: endsOn ?? e.startsOn };
    return e;
  });

  const plan = planScheduleAdd(adjusted, { variantId: moving.variantId, startsOn, endsOn });
  if (plan.conflicts.length > 0) {
    // Report the conflicting entries as they are stored, not as adjusted.
    const original = new Map(rest.map((e) => [e.id, e]));
    return {
      ...plan,
      conflicts: plan.conflicts.map((c) => ({ ...(original.get(c.id) ?? c), reason: c.reason })),
    };
  }

  const merged = new Map(entries.map((e) => [e.id, e]));
  /** @type {Map<string, ScheduleEntry>} */
  const changed = new Map(followers.map((e) => [e.id, { ...e, endsOn: startsOn }]));
  for (const e of successors) changed.set(e.id, { ...e, startsOn: endsOn ?? e.startsOn });
  for (const u of plan.updates) changed.set(u.id, u);
  const updates = Array.from(changed.values()).filter((u) => {
    const before = merged.get(u.id);
    return before === undefined || before.endsOn !== u.endsOn || before.startsOn !== u.startsOn;
  });
  return { ...plan, updates };
}

/**
 * Plans removing an entry. The entry that ended where this one started carries
 * on to this one's end, so removing a stretch gives the time back to what was
 * running before rather than leaving a hole. If what follows directly is then
 * the same variant again, the two are merged into one, since two entries for one
 * unbroken run would only be clutter in the list.
 *
 * `deletes` contains the removed entry itself, plus the one merged away.
 *
 * @param {ScheduleEntry[]} entries
 * @param {string} id
 * @returns {SchedulePlan}
 */
export function planScheduleRemove(entries, id) {
  const removed = entries.find((e) => e.id === id);
  if (removed === undefined) throw new Error(`planScheduleRemove: no entry ${id}.`);
  const rest = entries.filter((e) => e.id !== id);

  const previous = rest.filter((e) => e.endsOn === removed.startsOn);
  const updates = new Map(
    previous.map((e) => /** @type {[string, ScheduleEntry]} */ ([e.id, { ...e, endsOn: removed.endsOn }])),
  );
  /** @type {string[]} */
  const deletes = [id];

  if (removed.endsOn !== null) {
    for (const p of previous) {
      const next = rest.find((e) => e.startsOn === removed.endsOn && e.variantId === p.variantId);
      if (next !== undefined && !deletes.includes(next.id)) {
        updates.set(p.id, { ...p, endsOn: next.endsOn });
        deletes.push(next.id);
        break;
      }
    }
  }

  return {
    startsOn: removed.startsOn,
    endsOn: removed.endsOn,
    updates: Array.from(updates.values()),
    creates: [],
    deletes,
    conflicts: [],
  };
}
