import { useEffect, useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { addDaysIso } from "@budget/engine";
import { Button } from "@/components/ui/button.jsx";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.jsx";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select.jsx";
import { Switch } from "@/components/ui/switch.jsx";
import { Textarea } from "@/components/ui/textarea.jsx";
import { DatePicker } from "@/components/date-picker.jsx";
import { FieldRow } from "@/components/field-row.jsx";
import { InlineError } from "@/components/notice.jsx";
import { formatIsoDate } from "@/lib/dates.js";
import { formatPayday } from "@/lib/plans.js";
import { useSettings } from "@/lib/settings.jsx";
import { comingPaydays, scheduleForVariant } from "./payday.js";
import { describeScheduleChange, planInUseFor, planSentence } from "./schedule-effect.js";

/** @import { IsoDate } from "@budget/engine" */
/** @import { PaySchedule } from "./payday.js" */

/** @typedef {{ id: string, variantId: string, startsOn: string, endsOn: string | null, notes: string | null }} ScheduleEntry */
/** @typedef {{ id: string, name: string, payScheduleId: string | null }} FormVariant */
/** @typedef {{ variantId: string, startsOn: string, endsOn: string | null, notes: string | null }} ScheduleFormData */

/** Radix Select can't hold an empty value, so "Another date…" is this. */
const OTHER_DATE = "__other";

/**
 * The fields, what saving will do, and the buttons. Split from the dialog so
 * the dialog's open/close handling stays out of the way, and so a test can
 * render it alone. Mounted fresh each time the dialog opens, so its state
 * starts from `entry` every time.
 *
 * @param {{
 *   entry: ScheduleEntry | null,
 *   entries: ScheduleEntry[],
 *   variants: FormVariant[],
 *   paySchedules: PaySchedule[],
 *   plans: { id: string, name: string, incomeVariantId: string, isInUse: boolean }[] | undefined,
 *   today: IsoDate,
 *   submitting: boolean,
 *   onSubmit: (data: ScheduleFormData) => Promise<void>,
 *   onDelete: (() => void) | null,
 * }} props `plans` is undefined while they load: the plan line is left out rather
 *   than saying "no plan" before it knows.
 */
export function ScheduleEntryForm({ entry, entries, variants, paySchedules, plans, today, submitting, onSubmit, onDelete }) {
  const { locale } = useSettings();
  const [variantId, setVariantId] = useState(entry?.variantId ?? variants[0]?.id ?? "");
  // Null until the operator picks: until then the start is the variant's next
  // payday, which can change under them if its pay schedule loads late.
  const [pickedStart, setPickedStart] = useState(/** @type {string | null} */ (null));
  const [otherDate, setOtherDate] = useState(false);
  const [hasEnd, setHasEnd] = useState(entry ? entry.endsOn !== null : false);
  const [endsOn, setEndsOn] = useState(entry?.endsOn ?? "");
  const [notes, setNotes] = useState(entry?.notes ?? "");
  const [error, setError] = useState(/** @type {string | null} */ (null));

  const variant = variants.find((v) => v.id === variantId) ?? null;
  const variantLabel = variant?.name ?? "This income";
  const schedule = variant ? scheduleForVariant(variant, paySchedules) : null;
  const paydays = useMemo(() => comingPaydays(schedule, today), [schedule, today]);

  const startsOn = pickedStart ?? entry?.startsOn ?? paydays[0] ?? today;
  const startIsOther = otherDate || !paydays.includes(startsOn);
  const endValue = hasEnd && endsOn ? endsOn : null;
  const endMissing = hasEnd && !endsOn;

  const outcome = useMemo(
    () =>
      variantId && !endMissing
        ? describeScheduleChange({
            entries,
            entryId: entry?.id ?? null,
            variantId,
            startsOn,
            endsOn: endValue,
            nameOf: (id) => variants.find((v) => v.id === id)?.name ?? "Another income",
            format: (iso) => formatPayday(iso, locale, today),
          })
        : null,
    [entries, entry, variantId, startsOn, endValue, endMissing, variants, locale, today],
  );

  // A server message belongs to the dates it answered; once they change it is
  // stale.
  useEffect(() => setError(null), [variantId, startsOn, hasEnd, endsOn]);

  const blocked = outcome?.status === "conflict" || outcome?.status === "bad_range";
  const plan = plans && variantId ? planInUseFor(plans, variantId) : null;

  /** @param {string} id */
  function chooseVariant(id) {
    setVariantId(id);
    // A payday picked for the old variant may not be one of this one's.
    if (!otherDate) setPickedStart(null);
  }

  /** @param {string} value */
  function chooseStart(value) {
    if (value === OTHER_DATE) {
      setOtherDate(true);
      setPickedStart(startsOn);
    } else {
      setOtherDate(false);
      setPickedStart(value);
    }
  }

  /** @param {boolean} on */
  function toggleEnd(on) {
    setHasEnd(on);
    if (on && !endsOn) {
      // The payday after the start is where the next pay starts a new run.
      setEndsOn(paydays.find((d) => d > startsOn) ?? addDaysIso(startsOn, 14));
    }
  }

  /** @param {import("react").FormEvent} e */
  async function handleSubmit(e) {
    e.preventDefault();
    setError(null);
    if (!variantId) {
      setError("Choose an income.");
      return;
    }
    if (blocked || endMissing) return;
    try {
      await onSubmit({ variantId, startsOn, endsOn: endValue, notes: notes.trim() || null });
    } catch (err) {
      // The server has the last word: if it disagrees with the sentence above
      // (someone else changed the schedule), its message is what to read.
      setError(/** @type {Error} */ (err).message);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-4">
      {!entry ? (
        <FieldRow label="Income" htmlFor="entry-variant">
          <Select value={variantId} onValueChange={chooseVariant}>
            <SelectTrigger id="entry-variant" className="w-full">
              <SelectValue placeholder="Choose an income" />
            </SelectTrigger>
            <SelectContent>
              {variants.map((v) => (
                <SelectItem key={v.id} value={v.id}>
                  {v.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </FieldRow>
      ) : (
        <p className="text-sm font-medium text-text">{variantLabel}</p>
      )}

      <FieldRow
        label="Starts"
        htmlFor="entry-starts-choice"
        hint={
          paydays.length > 0
            ? `${variantLabel} is paid on these days. Choose "Another date…" for a day in the past.`
            : "There is no pay schedule for this income yet, so choose any date."
        }
      >
        <Select value={startIsOther ? OTHER_DATE : startsOn} onValueChange={chooseStart}>
          <SelectTrigger id="entry-starts-choice" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {paydays.map((d) => (
              <SelectItem key={d} value={d}>
                {formatPayday(d, locale, today)}
              </SelectItem>
            ))}
            <SelectItem value={OTHER_DATE}>Another date…</SelectItem>
          </SelectContent>
        </Select>
        {startIsOther ? (
          <DatePicker id="entry-starts" ariaLabel="Start date" value={startsOn} onChange={(d) => setPickedStart(d)} />
        ) : null}
      </FieldRow>

      <FieldRow
        label="End date"
        htmlFor="entry-has-end"
        hint={hasEnd ? undefined : `Leave off and ${variantLabel} runs until another income starts.`}
      >
        <Switch id="entry-has-end" aria-label="Set an end date" checked={hasEnd} onCheckedChange={toggleEnd} />
      </FieldRow>
      {/* The end is the first day it no longer applies, but reads as the last
          day it does: "ends 30 Jun" beside "starts 1 Jul" once left 30 June
          with no income at all. Said where the date is chosen, with the last
          day it does cover. */}
      {hasEnd ? (
        <FieldRow
          label="Stops on"
          htmlFor="entry-ends"
          error={outcome?.status === "bad_range" ? outcome.sentences[0] : undefined}
          hint={
            <>
              The first day {variantLabel} no longer applies.
              {endValue && endValue > startsOn
                ? ` The last day it covers is ${formatIsoDate(addDaysIso(endValue, -1), locale)}.`
                : ""}{" "}
              To hand over without a gap, use the day the next income starts.
            </>
          }
        >
          <DatePicker id="entry-ends" ariaLabel="End date" value={endsOn} onChange={setEndsOn} />
        </FieldRow>
      ) : null}

      <FieldRow label="Notes" htmlFor="entry-notes" hint="Optional.">
        <Textarea id="entry-notes" value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} />
      </FieldRow>

      {outcome && outcome.status !== "bad_range" ? (
        <div
          aria-live="polite"
          data-testid="schedule-effect"
          className="flex flex-col gap-2 rounded-(--radius-control) bg-surface-muted p-3 text-sm text-text"
        >
          <p className="text-xs font-medium tracking-wide text-text-subtle uppercase">
            {outcome.status === "conflict" ? "This can't be saved" : "If you save"}
          </p>
          <ul className="flex flex-col gap-1">
            {outcome.sentences.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ul>
          {outcome.status !== "conflict" && plans ? (
            <p className="border-t border-border pt-2 text-text-muted">
              {planSentence(variantLabel, plan)}{" "}
              {plan ? null : (
                <Button asChild variant="link" className="h-auto p-0 align-baseline">
                  <Link to="/allocation" search={{ income: variantId }}>
                    Copy a plan for {variantLabel}
                  </Link>
                </Button>
              )}
            </p>
          ) : null}
        </div>
      ) : null}

      {error ? <InlineError>{error}</InlineError> : null}
      <DialogFooter className={onDelete ? "sm:justify-between!" : undefined}>
        {onDelete ? (
          <Button type="button" variant="ghost" className="text-text-muted hover:text-text" onClick={onDelete}>
            Delete
          </Button>
        ) : null}
        <Button type="submit" disabled={submitting || !variantId || blocked || endMissing}>
          {submitting ? "Saving…" : "Save"}
        </Button>
      </DialogFooter>
    </form>
  );
}

/**
 * @param {{
 *   open: boolean,
 *   onOpenChange: (open: boolean) => void,
 * } & Parameters<typeof ScheduleEntryForm>[0]} props
 */
export function ScheduleEntryFormDialog({ open, onOpenChange, onSubmit, ...form }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{form.entry ? "Edit schedule entry" : "Add schedule entry"}</DialogTitle>
          <DialogDescription>Says which income runs from a day, and what happens to the one before.</DialogDescription>
        </DialogHeader>
        <ScheduleEntryForm
          {...form}
          onSubmit={async (data) => {
            await onSubmit(data);
            onOpenChange(false);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
