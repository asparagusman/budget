import { Link } from "@tanstack/react-router";
import { ALLOCATION_SECTIONS, splitLeftover } from "@budget/engine";
import { PencilIcon } from "lucide-react";
import { Button } from "@/components/ui/button.jsx";
import { accountName } from "@/components/allocation-proportion-bar.jsx";
import { GoodLifeFidelity } from "@/components/good-life-fidelity.jsx";
import { Money } from "@/components/money.jsx";
import { CADENCE_PERIOD_NOUNS } from "@/lib/constants.js";
import { GoalField } from "./goal-field.jsx";
import { householdLine, inCadence, inCadencePair, sectionResult } from "./figures.js";

/** @import { AllocationResult, Cadence } from "@budget/engine" */
/** @import { Account, AllocationInputs } from "./allocation-types.js" */

/**
 * "65.8% of pay. $612.45 over the 50% goal." — the section's own measure, from
 * the engine. Amber only on the side that isn't wanted: over the goal for
 * costs, under it for leftover.
 *
 * @param {{
 *   stage: AllocationResult["stages"][number], view: Cadence, payCadence: Cadence, underIsGood: boolean,
 * }} props
 */
function Measure({ stage, view, payCadence, underIsGood }) {
  const { actualPct, goalPct, goalGapPerMonthCents, goalGapPerPayCents } = stage;
  // Goal less actual, so positive means under.
  const gap =
    goalGapPerMonthCents !== null && goalGapPerPayCents !== null
      ? inCadencePair({ perMonthCents: goalGapPerMonthCents, perPayCents: goalGapPerPayCents }, view, payCadence)
      : null;
  return (
    <p className="text-sm text-text-muted">
      {actualPct !== null ? `${actualPct.toFixed(1)}% of pay. ` : ""}
      {goalPct === null || gap === null ? (
        "No goal set."
      ) : gap === 0 ? (
        `On the ${goalPct}% goal.`
      ) : (
        <span className={gap > 0 === underIsGood ? undefined : "text-warning-strong"}>
          <Money value={Math.abs(gap)} /> {gap > 0 ? "under" : "over"} the {goalPct}% goal.
        </span>
      )}
    </p>
  );
}

/**
 * Costs: read-only. Fixed costs and essentials are kept on their own screens
 * and never typed here; the goal is the household's and is only measured, no
 * transfer is based on it.
 *
 * @param {{
 *   result: AllocationResult, inputs: AllocationInputs, accounts: Account[],
 *   view: Cadence, payCadence: Cadence,
 *   onGoalCommit: (next: number | null) => void,
 * }} props
 */
export function CostsSection({ result, inputs, accounts, view, payCadence, onGoalCommit }) {
  const section = ALLOCATION_SECTIONS[0];
  const stage = sectionResult(result, 1);
  const fixed = householdLine(result, "fixed");
  const essentials = householdLine(result, "essentials");
  const noun = CADENCE_PERIOD_NOUNS[view][0];
  const landing = inputs.incomeLandingAccountId;
  const spending = inputs.spendingAccountId ?? landing;

  /**
   * @param {{ to: string, label: string, line: AllocationResult["lines"][number] | null, accountId: string | null, stays: boolean }} row
   */
  const row = ({ to, label, line, accountId, stays }) => (
    <li key={to} className="flex items-baseline justify-between gap-3 py-2">
      <div className="min-w-0">
        <Link to={to} className="text-sm font-medium text-text underline decoration-border underline-offset-4 hover:decoration-text">
          {label}
        </Link>
        <p className="truncate text-xs text-text-muted">
          {accountId ? `To ${accountName(accounts, accountId)}` : "No account set"}
          {stays ? ", stays put" : ""}
        </p>
      </div>
      <p className="shrink-0 text-sm font-semibold text-text tabular-nums">
        {line ? <Money value={inCadence(line, view, payCadence)} tween /> : "—"}
        <span className="text-xs font-normal text-text-subtle">/{noun}</span>
      </p>
    </li>
  );

  return (
    <section aria-labelledby="allocation-costs-heading" className="flex flex-col gap-2 rounded-(--radius-card) bg-surface p-4 shadow-(--shadow-card) md:p-5">
      <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h2 id="allocation-costs-heading" className="flex items-baseline gap-2 text-base font-semibold text-text">
            <span className="text-text-subtle">{section?.letter}</span>
            {section?.name}
          </h2>
          <p className="text-xs text-text-muted">{section?.blurb}</p>
        </div>
        <GoalField label="Costs goal" value={inputs.costsGoalPct} onCommit={onGoalCommit} />
      </header>
      <ul className="flex flex-col divide-y divide-border">
        {row({
          to: "/costs/fixed",
          label: "Fixed costs",
          line: fixed,
          accountId: landing,
          stays: true,
        })}
        {row({
          to: "/costs/variable",
          label: "Essentials",
          line: essentials,
          accountId: spending,
          stays: spending === landing,
        })}
      </ul>
      {stage ? <Measure stage={stage} view={view} payCadence={payCadence} underIsGood /> : null}
    </section>
  );
}

/**
 * Leftover: one figure with its goal, then the notional splits. It is the
 * result, not a choice, and nothing is sent anywhere because of the splits.
 * The Good Life comparison stays here, measured against this figure.
 *
 * @param {{
 *   result: AllocationResult, inputs: AllocationInputs, accounts: Account[],
 *   view: Cadence, payCadence: Cadence,
 *   onGoalCommit: (next: number | null) => void,
 *   onEditSplits: () => void,
 * }} props
 */
export function LeftoverSection({ result, inputs, accounts, view, payCadence, onGoalCommit, onEditSplits }) {
  const section = ALLOCATION_SECTIONS[2];
  const stage = sectionResult(result, 3);
  const leftover = householdLine(result, "leftover");
  const noun = CADENCE_PERIOD_NOUNS[view][0];
  const figure = leftover ? inCadence(leftover, view, payCadence) : 0;
  const splits = splitLeftover(figure, inputs.leftoverSplits);
  // Where it lands, with the essentials: the engine's own transfer for the
  // account, never the halves re-added here.
  const transfer = result.transfers.find((t) => leftover && t.lineIds.includes(leftover.lineId));
  const shares = inputs.leftoverSplits.reduce((sum, s) => sum + s.share, 0);

  return (
    <section aria-labelledby="allocation-leftover-heading" className="flex flex-col gap-3 rounded-(--radius-card) bg-surface p-4 shadow-(--shadow-card) md:p-5">
      <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h2 id="allocation-leftover-heading" className="flex items-baseline gap-2 text-base font-semibold text-text">
            <span className="text-text-subtle">{section?.letter}</span>
            {section?.name}
          </h2>
          <p className="text-xs text-text-muted">{section?.blurb}</p>
        </div>
        <GoalField label="Leftover goal" value={inputs.leftoverGoalPct} onCommit={onGoalCommit} />
      </header>

      <div>
        <p className="text-2xl font-bold tracking-tight text-text tabular-nums">
          <Money value={figure} tween />
          <span className="ml-1.5 text-sm font-medium text-text-muted">/{noun}</span>
        </p>
        {stage ? <Measure stage={stage} view={view} payCadence={payCadence} underIsGood={false} /> : null}
        {transfer ? (
          <p className="text-xs text-text-muted">
            Goes to {accountName(accounts, transfer.accountId)}
            {transfer.isNoOp ? ", where your pay lands, so it stays put" : ", together with the essentials"}.
          </p>
        ) : null}
      </div>

      <div className="flex flex-col gap-1.5 rounded-lg bg-surface-muted p-3 text-sm">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-medium text-text-muted">What it&apos;s for, roughly</h3>
          <Button size="sm" variant="ghost" onClick={onEditSplits}>
            <PencilIcon />
            Edit splits
          </Button>
        </div>
        {splits.length > 0 ? (
          <>
            <ul className="flex flex-col gap-0.5">
              {splits.map((split, i) => (
                <li key={`${split.label}:${i}`} className="flex items-baseline justify-between gap-3">
                  <span className="min-w-0 truncate text-text">
                    {split.label} <span className="text-xs text-text-subtle">{split.share}%</span>
                  </span>
                  <span className="shrink-0 font-medium text-text tabular-nums">
                    <Money value={split.cents} />
                  </span>
                </li>
              ))}
            </ul>
            <p className="text-xs text-text-subtle">
              A gauge, not a rule: nothing is sent anywhere because of it.
              {shares !== 100 ? " The shares don't add to 100, so they are divided in proportion." : ""}
            </p>
          </>
        ) : (
          <p className="text-text-muted">No splits set. Add some to see roughly what the leftover covers.</p>
        )}
      </div>

      <p className="text-sm text-text">
        <GoodLifeFidelity
          cents={result.goodLifeFidelityCents}
          targetPerMonthCents={inputs.variableNonEssentialPerMonthCents}
        />
      </p>
    </section>
  );
}
