import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { toast } from "sonner";
import { Button } from "@/components/ui/button.jsx";
import { Card } from "@/components/dashboard/card.jsx";
import { Money } from "@/components/money.jsx";
import { api } from "@/lib/api.js";
import { readApiError } from "@/lib/api-error.js";
import { CADENCE_LABELS, CADENCE_PERIOD_NOUNS } from "@/lib/constants.js";
import { formatPayday } from "@/lib/plans.js";
import { useSettings } from "@/lib/settings.jsx";

/** @import { Cadence, Cents, IsoDate } from "@budget/engine" */
/** @import { BankChange, BankComparison } from "@/lib/plans.js" */

/**
 * The income that takes over next, and what it would change at the bank.
 * `plan` is null when that income has no plan in use.
 *
 * @typedef {{
 *   startsOn: IsoDate,
 *   variant: { id: string, name: string | null },
 *   plan: { id: string, name: string } | null,
 *   payCadence: Cadence,
 *   fromPayCadence: Cadence,
 *   alreadySet: boolean,
 *   changes: BankChange[],
 * }} DashUpcoming
 */

// Everything the bank record, the plan list, the goals and the dashboard read
// from. The record lives in settings, so that goes too.
const REFRESH_KEYS = ["dashboard", "allocation-preview", "allocation-plans", "goals", "settings"];

/**
 * Whether the block has anything to say. The dashboard asks this too, so the
 * standing-transfers card knows whether the change is already listed above it.
 *
 * @param {{ bank: BankComparison | null, upcoming: DashUpcoming | null }} data
 */
export function hasTransfersToChange({ bank, upcoming }) {
  if (upcoming) return true;
  if (!bank) return false;
  return bank.status !== "recorded" || bank.changes.length > 0 || bank.aheadFrom !== null;
}

/**
 * Real bank changes, as opposed to "not recorded" or "set ahead".
 *
 * @param {BankComparison | null} bank
 */
export function hasBankChanges(bank) {
  return bank !== null && (bank.changes.length > 0 || bank.status === "cadence_changed");
}

/** @param {Cadence} cadence */
function per(cadence) {
  return CADENCE_PERIOD_NOUNS[cadence][0];
}

/**
 * Records what the household says is at the bank. It never moves money, and
 * says so beside the button.
 *
 * @param {{ on: IsoDate, variant?: "default" | "outline", children: import("react").ReactNode }} props
 */
function SetAtBank({ on, variant = "default", children }) {
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: async () => {
      const res = await api.allocation.bank.$post({ json: { on } });
      if (!res.ok) throw new Error(await readApiError(res));
      return res.json();
    },
    onSuccess: async () => {
      // Held until fresh data is in, so the block is gone (or says "already
      // set") by the time the button comes back from pending.
      await Promise.all(REFRESH_KEYS.map((key) => queryClient.invalidateQueries({ queryKey: [key] })));
      toast.success("Recorded. No money was moved.");
    },
  });

  return (
    <div className="flex flex-col items-start gap-2 sm:flex-row sm:items-center sm:gap-3">
      <Button variant={variant} disabled={mutation.isPending} onClick={() => mutation.mutate()}>
        {mutation.isPending ? "Saving…" : "Set at the bank"}
      </Button>
      <p className="text-xs text-text-muted">{children}</p>
      {mutation.isError ? (
        <p role="alert" className="text-xs font-medium text-warning-strong sm:basis-full">
          {mutation.error.message} Nothing was recorded.
        </p>
      ) : null}
    </div>
  );
}

/**
 * One amount, or "none" where there was no order.
 *
 * @param {{ cents: Cents | null, cadence?: Cadence }} props
 */
function Amount({ cents, cadence }) {
  if (cents === null) return <span className="text-text-muted">none</span>;
  return <Money value={cents} cadence={cadence ? per(cadence) : undefined} />;
}

/**
 * What to do at the bank for one account, in a few words.
 *
 * @param {{ change: BankChange, cadence: Cadence }} props
 */
function WhatToDo({ change, cadence }) {
  const noFrom = !change.fromPerPayCents;
  const noTo = !change.toPerPayCents;
  if (noFrom && !noTo) return <>Set up a new order.</>;
  if (noTo && !noFrom) return <>Stop this order.</>;
  if (change.deltaPerPayCents === null) return <>Change it to the new amount.</>;
  return (
    <>
      {change.deltaPerPayCents > 0 ? "Raise" : "Lower"} it by{" "}
      <Money value={/** @type {Cents} */ (Math.abs(change.deltaPerPayCents))} className="font-medium text-text" /> per{" "}
      {per(cadence)}.
    </>
  );
}

/**
 * The transfers to edit at the bank: account, amount now, amount then, and what
 * to do. Across a change of pay frequency the two amounts aren't comparable,
 * so each carries its own frequency and no difference is shown.
 *
 * @param {{ changes: BankChange[], fromCadence: Cadence, toCadence: Cadence }} props
 */
function ChangeList({ changes, fromCadence, toCadence }) {
  const sameCadence = fromCadence === toCadence;
  return (
    <ul className="flex flex-col divide-y divide-border">
      {changes.map((change) => (
        <li key={change.accountId} className="flex flex-col gap-0.5 py-2 first:pt-0 last:pb-0">
          <p className="text-sm text-text">
            <span className="font-medium">{change.accountName}</span>
            {": "}
            <Amount cents={change.fromPerPayCents} cadence={sameCadence ? undefined : fromCadence} />
            <span aria-hidden="true"> → </span>
            <span className="sr-only"> to </span>
            <Amount cents={change.toPerPayCents} cadence={sameCadence ? undefined : toCadence} />
          </p>
          <p className="text-xs text-text-muted">
            <WhatToDo change={change} cadence={toCadence} />
          </p>
        </li>
      ))}
    </ul>
  );
}

/**
 * Standing orders that no longer match the plan.
 *
 * @param {{ bank: BankComparison, today: IsoDate, locale: string }} props
 */
function BankChanges({ bank, today, locale }) {
  const told = bank.recordedOn ? formatPayday(bank.recordedOn, locale, today) : null;
  const cadenceChanged = bank.status === "cadence_changed";
  const recordedCadence = bank.recordedPayCadence ?? bank.payCadence;

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-text">
        {cadenceChanged
          ? `Pay is now ${CADENCE_LABELS[bank.payCadence].toLowerCase()}, but the bank was told ${CADENCE_LABELS[recordedCadence].toLowerCase()} amounts${told ? ` on ${told}` : ""}. Change these at the bank, then press Set at the bank.`
          : `These no longer match what the bank was told${told ? ` on ${told}` : ""}. Change them at the bank, then press Set at the bank.`}
      </p>
      <ChangeList changes={bank.changes} fromCadence={recordedCadence} toCadence={bank.payCadence} />
      <SetAtBank on={today}>It only records what the bank now has. It doesn&apos;t move any money.</SetAtBank>
    </div>
  );
}

/**
 * The household has never said what's at the bank. Quieter than a real change:
 * there may be nothing to do.
 *
 * @param {{ today: IsoDate }} props
 */
function NotRecorded({ today }) {
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-text-muted">
        The amounts at the bank haven&apos;t been recorded yet. If your standing orders already match the Standing
        transfers card, record them.
      </p>
      <SetAtBank on={today} variant="outline">
        It only records what the bank has. It doesn&apos;t move any money.
      </SetAtBank>
    </div>
  );
}

/**
 * What changes when the next income takes over.
 *
 * @param {{ upcoming: DashUpcoming, today: IsoDate, locale: string }} props
 */
function ComingUp({ upcoming, today, locale }) {
  const date = formatPayday(upcoming.startsOn, locale, today);
  const variantName = upcoming.variant.name ?? "another income";

  return (
    <div className="flex flex-col gap-3">
      <h3 className="text-sm font-medium text-text">
        From {date}: {variantName}
        {upcoming.plan ? `, with the plan "${upcoming.plan.name}"` : ""}
      </h3>

      {upcoming.plan === null ? (
        <p className="text-sm text-text-muted">
          {variantName} has no plan in use, so nothing is set for it.{" "}
          <Link
            to="/allocation"
            search={{ income: upcoming.variant.id }}
            className="font-medium text-text underline underline-offset-2"
          >
            Copy a plan for {variantName}
          </Link>
        </p>
      ) : upcoming.alreadySet ? (
        <p className="text-sm text-text-muted">Already set at the bank for this.</p>
      ) : upcoming.changes.length === 0 ? (
        <p className="text-sm text-text-muted">The transfers stay the same.</p>
      ) : (
        <>
          <ChangeList changes={upcoming.changes} fromCadence={upcoming.fromPayCadence} toCadence={upcoming.payCadence} />
          <SetAtBank on={upcoming.startsOn}>
            Press it once your standing orders are set to start on {date}. It only records them; it doesn&apos;t move
            any money.
          </SetAtBank>
        </>
      )}
    </div>
  );
}

/**
 * Standing orders to edit at the bank, and the button that says they've been
 * edited. Shown only when looking at today: the bank record is about now, and
 * "set it" on another day would record a date the household isn't on.
 *
 * `id` is what the dashboard's two bank warnings link to.
 *
 * @param {{
 *   bank: BankComparison | null,
 *   upcoming: DashUpcoming | null,
 *   today: IsoDate,
 *   on: IsoDate,
 * }} props
 */
export function TransfersToChange({ bank, upcoming, today, on }) {
  const { locale } = useSettings();
  if (on !== today || !hasTransfersToChange({ bank, upcoming })) return null;

  const showChanges = hasBankChanges(bank);
  // "Already set for Wed 30 Dec" is said once: the coming-up part already says
  // it when that is the date.
  const aheadFrom = upcoming?.alreadySet ? null : (bank?.aheadFrom ?? null);
  const alreadySet = aheadFrom ? (
    <p className="py-4 text-sm text-text-muted first:pt-0 last:pb-0">
      Already set at the bank for {formatPayday(aheadFrom, locale, today)}
    </p>
  ) : null;
  // In date order, whichever comes first.
  const aheadIsFirst = aheadFrom !== null && (!upcoming || aheadFrom < upcoming.startsOn);
  const showNotRecorded = bank?.status === "not_recorded";

  return (
    <Card id="transfers-to-change" title="Transfers to change">
      <div className="flex flex-col divide-y divide-border">
        {bank && showChanges ? (
          <div className="py-4 first:pt-0 last:pb-0">
            <BankChanges bank={bank} today={today} locale={locale} />
          </div>
        ) : null}
        {showNotRecorded ? (
          <div className="py-4 first:pt-0 last:pb-0">
            <NotRecorded today={today} />
          </div>
        ) : null}
        {aheadIsFirst ? alreadySet : null}
        {upcoming ? (
          <div className="py-4 first:pt-0 last:pb-0">
            <ComingUp upcoming={upcoming} today={today} locale={locale} />
          </div>
        ) : null}
        {aheadIsFirst ? null : alreadySet}
      </div>
    </Card>
  );
}
