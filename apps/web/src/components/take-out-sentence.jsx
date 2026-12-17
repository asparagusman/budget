import { Money } from "@/components/money.jsx";

/** @import { Cents } from "@budget/engine" */

/**
 * How much could come out of the bills account today, in one sentence: an
 * amount, how far short it is, or neither. The figures are the balance
 * curve's, worked out by the API; this only words them, and it is the one
 * wording both the curve on /costs/fixed and the dashboard use.
 *
 * `accountName` names the account where the surroundings don't already.
 *
 * @param {{
 *   withdrawableCents: Cents,
 *   shortfallCents: Cents,
 *   bufferCents: Cents,
 *   accountName?: string | null,
 * }} props
 */
export function TakeOutSentence({ withdrawableCents, shortfallCents, bufferCents, accountName = null }) {
  const buffer = <Money value={bufferCents} className="font-medium text-text" />;

  if (withdrawableCents > 0) {
    return (
      <p className="text-sm text-text-muted">
        You could take out <Money value={withdrawableCents} className="text-base font-semibold text-text" />{" "}
        {accountName ? `from ${accountName} ` : ""}now and {accountName ? "it" : "the account"} would still stay above its{" "}
        {buffer} buffer for the next twelve months.
      </p>
    );
  }
  if (shortfallCents > 0) {
    return (
      <p className="text-sm text-text-muted">
        Nothing to take out — {accountName ?? "this account"} is{" "}
        <Money value={shortfallCents} className="font-medium text-text" /> short of staying above its {buffer} buffer
        {accountName ? " for the next twelve months" : ""}.
      </p>
    );
  }
  return (
    <p className="text-sm text-text-muted">
      {accountName ? `Nothing to take out of ${accountName}` : "No more to take out"} — the lowest point sits right on the{" "}
      {buffer} buffer.
    </p>
  );
}
