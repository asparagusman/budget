import { Money } from "@/components/money.jsx";
import { CADENCE_PERIOD_NOUNS } from "@/lib/constants.js";
import { formatPayday } from "@/lib/plans.js";
import { cn } from "@/lib/utils.js";

/** @import { Cadence } from "@budget/engine" */
/** @import { ComparisonSide } from "./figures.js" */

/**
 * @param {{ side: ComparisonSide | null }} props
 */
function Side({ side }) {
  if (!side) return <span className="text-right text-text-subtle">Not there</span>;
  return (
    <span className="flex flex-col items-end">
      <span className="font-medium text-text tabular-nums">
        <Money value={side.cents} />
      </span>
      <span className="text-right text-xs text-text-muted tabular-nums">
        {side.actualPct !== null ? `${side.actualPct.toFixed(1)}%` : "—"}
        {side.goalPct !== null ? (
          <span className="max-sm:block">
            <span className="max-sm:hidden">, </span>goal {side.goalPct}%
          </span>
        ) : null}
      </span>
    </span>
  );
}

/**
 * What is in force today, beside what is on screen, when the two aren't the
 * same: another plan, another income, another day, or edits not applied. Shown
 * as figures side by side, never as a verdict.
 *
 * @param {{
 *   nowLabel: string, previewLabel: string, view: Cadence,
 *   rows: { key: string, label: string, now: ComparisonSide | null, preview: ComparisonSide | null, differs: boolean }[],
 * }} props
 */
export function NowBeside({ nowLabel, previewLabel, view, rows }) {
  const noun = CADENCE_PERIOD_NOUNS[view][0];
  return (
    <section
      aria-labelledby="allocation-now-heading"
      className="flex flex-col gap-3 rounded-(--radius-card) bg-surface p-4 shadow-(--shadow-card) md:p-5"
    >
      <header>
        <h2 id="allocation-now-heading" className="text-base font-semibold text-text">
          Now beside this preview
        </h2>
        <p className="text-xs text-text-muted">Both sides are per {noun}.</p>
      </header>
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(5.5rem,28%)_minmax(5.5rem,28%)] items-start gap-x-3 gap-y-2 text-sm">
        <span />
        <span className="text-right text-xs font-medium text-text-muted">{nowLabel}</span>
        <span className="text-right text-xs font-medium text-text-muted">{previewLabel}</span>
        {rows.map((row) => (
          <div key={row.key} className="col-span-3 grid grid-cols-subgrid items-start border-t border-border pt-2">
            <span className={cn("min-w-0 break-words", row.differs ? "font-medium text-text" : "text-text-muted")}>
              {row.label}
            </span>
            <Side side={row.now} />
            <Side side={row.preview} />
          </div>
        ))}
      </div>
    </section>
  );
}

/**
 * The two column headings.
 *
 * @param {{ nowOn: string, previewOn: string, today: string, previewName: string, nowPlanName: string, nowVariantName: string | null }} args
 * @param {string} locale
 */
export function comparisonLabels({ nowOn, previewOn, today, previewName, nowPlanName, nowVariantName }, locale) {
  return {
    nowLabel: `Now: ${nowPlanName}${nowVariantName ? ` (${nowVariantName})` : ""}, ${formatPayday(nowOn, locale, today)}`,
    previewLabel: `Preview: ${previewName}, ${formatPayday(previewOn, locale, today)}`,
  };
}
