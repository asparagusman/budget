import { Link } from "@tanstack/react-router";
import { daysBetween } from "@budget/engine";
import { Button } from "@/components/ui/button.jsx";
import { Money } from "@/components/money.jsx";
import { TakeOutSentence } from "@/components/take-out-sentence.jsx";
import { formatIsoDate } from "@/lib/dates.js";
import { useSettings } from "@/lib/settings.jsx";
import { cn } from "@/lib/utils.js";

/** @import { Cents, IsoDate } from "@budget/engine" */

/**
 * What the balance curve on /costs/fixed says could come out of the bills
 * account today. `source` is where its starting balance came from: the
 * account's latest recorded balance, or a figure saved on the curve.
 *
 * @typedef {{
 *   withdrawableCents: Cents,
 *   shortfallCents: Cents,
 *   bufferCents: Cents,
 *   openingBalanceCents: Cents,
 *   source: "override" | "account" | "none",
 *   accountName: string | null,
 *   asAt: IsoDate | null,
 * }} DashTakeOut
 */

/**
 * How much could come out of the bills account, what balance that is based on,
 * and a way to see it on the curve. Nothing is moved or saved from here: the
 * button opens the curve with the amount already taken out, as a what-if.
 *
 * Shown only when looking at today. The curve starts from the account's latest
 * balance, so "you could take out" on any other date would be a guess.
 *
 * @param {{ takeOut: DashTakeOut | null, staleAfterDays: number, today: IsoDate, on: IsoDate }} props
 */
export function TakeOut({ takeOut, staleAfterDays, today, on }) {
  const { locale } = useSettings();
  if (on !== today || !takeOut) return null;

  const canTake = takeOut.withdrawableCents > 0;
  // An old balance makes the amount above it wrong, so it is said here too,
  // beside the figure someone might act on.
  const isStale =
    takeOut.source === "account" && takeOut.asAt !== null && daysBetween(takeOut.asAt, today) > staleAfterDays;

  return (
    <section
      aria-label="Bills account"
      className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-(--radius-card) bg-surface p-4 shadow-(--shadow-card) md:px-5"
    >
      <div className="min-w-0">
        <TakeOutSentence {...takeOut} />
        <p className={cn("mt-1 text-xs", isStale ? "text-warning-strong" : "text-text-muted")}>
          {takeOut.source === "override" ? (
            <>
              Based on the <Money value={takeOut.openingBalanceCents} /> starting balance saved on Fixed Costs.
            </>
          ) : (
            <>
              Based on its <Money value={takeOut.openingBalanceCents} /> balance
              {takeOut.asAt ? `, recorded ${formatIsoDate(takeOut.asAt, locale)}` : ""}
              {isStale ? " — worth a refresh first" : ""}.
            </>
          )}
        </p>
      </div>
      <Button asChild size="sm" variant="outline">
        <Link to="/costs/fixed" search={{ curve: canTake ? "take-out" : "open" }}>
          {canTake ? "Preview taking it out" : "See the balance curve"}
        </Link>
      </Button>
    </section>
  );
}
