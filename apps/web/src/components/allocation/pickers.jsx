import { Button } from "@/components/ui/button.jsx";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select.jsx";
import { FieldRow } from "@/components/field-row.jsx";
import { CADENCE_LABELS } from "@/lib/constants.js";
import { formatPayday, planStatusShort } from "@/lib/plans.js";
import { useSettings } from "@/lib/settings.jsx";
import { cn } from "@/lib/utils.js";
import { VIEW_CADENCES } from "./figures.js";

/** @import { Cadence, IsoDate } from "@budget/engine" */
/** @import { Plan } from "@/lib/plans.js" */

/**
 * Plan, Income, From: what is being looked at, said once at the top. They open
 * on the plan in use now; choosing a plan clears the other two so it is shown
 * on its own income and from the day it starts.
 *
 * @param {{
 *   plans: Plan[], plan: Plan | null,
 *   variants: { id: string, name: string }[], incomeId: string | null,
 *   on: IsoDate, fromDays: IsoDate[], today: IsoDate,
 *   onPlan: (planId: string) => void,
 *   onIncome: (variantId: string) => void,
 *   onFrom: (on: IsoDate) => void,
 * }} props
 */
export function PlanPickers({ plans, plan, variants, incomeId, on, fromDays, today, onPlan, onIncome, onFrom }) {
  const { locale } = useSettings();
  // The day on screen is always one of the choices, even a day the URL named
  // that isn't a payday.
  const days = fromDays.includes(on) ? fromDays : [...fromDays, on].sort();
  // What is in use first, then what starts next; the rest keep their order.
  const rank = (/** @type {Plan} */ p) => (!p.isInUse ? 3 : p.variantRunning ? 0 : p.variantStartsOn ? 1 : 2);
  const ordered = [...plans].sort(
    (a, b) => rank(a) - rank(b) || (rank(a) === 1 ? (a.variantStartsOn ?? "").localeCompare(b.variantStartsOn ?? "") : 0),
  );

  return (
    <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
      <FieldRow label="Plan" htmlFor="allocation-plan" className="w-full sm:w-60">
        <Select value={plan?.id ?? ""} onValueChange={onPlan}>
          <SelectTrigger id="allocation-plan" className="w-full">
            <SelectValue placeholder="Choose a plan" />
          </SelectTrigger>
          <SelectContent>
            {ordered.map((p) => (
              <SelectItem key={p.id} value={p.id}>
                {p.name} · {planStatusShort(p, { locale, today })}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </FieldRow>
      <FieldRow label="Income" htmlFor="allocation-income" className="w-[calc(50%-0.5rem)] sm:w-56">
        <Select value={incomeId ?? ""} onValueChange={onIncome}>
          <SelectTrigger id="allocation-income" className="w-full">
            <SelectValue placeholder="Choose an income" />
          </SelectTrigger>
          <SelectContent>
            {variants.map((v) => (
              <SelectItem key={v.id} value={v.id}>
                {v.name}
                {plan && v.id === plan.incomeVariantId ? " (this plan's)" : ""}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </FieldRow>
      <FieldRow label="From" htmlFor="allocation-from" className="w-[calc(50%-0.5rem)] sm:w-44">
        <Select value={on} onValueChange={onFrom}>
          <SelectTrigger id="allocation-from" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {days.map((day) => (
              <SelectItem key={day} value={day}>
                {day === today ? `Today, ${formatPayday(day, locale, today)}` : formatPayday(day, locale, today)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </FieldRow>
    </div>
  );
}

/**
 * The Monthly / Fortnightly / Weekly switch: the cadence every figure on screen
 * is read in. One column and a switch is the spreadsheet's three columns with
 * two thirds less to read past.
 *
 * @param {{ view: Cadence, onChange: (view: Cadence) => void }} props
 */
export function ViewSwitch({ view, onChange }) {
  return (
    <FieldRow label="Show amounts" htmlFor="allocation-view" className="w-auto">
      <div
        id="allocation-view"
        role="group"
        aria-label="Show amounts"
        className="flex rounded-(--radius-control) bg-surface-muted p-0.5"
      >
        {VIEW_CADENCES.map((cadence) => (
          <button
            key={cadence}
            type="button"
            aria-pressed={view === cadence}
            onClick={() => onChange(cadence)}
            className={cn(
              "rounded-[calc(var(--radius-control)-2px)] px-2.5 py-1 text-xs font-medium focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--accent)",
              view === cadence ? "bg-accent-brand-soft text-accent-brand" : "text-text-muted hover:text-text",
            )}
          >
            {CADENCE_LABELS[cadence]}
          </button>
        ))}
      </div>
    </FieldRow>
  );
}

/**
 * "Previewing on {variant}. This plan is for {own}." with the two ways out:
 * keep it as a plan of its own, or go back.
 *
 * @param {{
 *   variantName: string, ownName: string,
 *   onSaveAsNew: () => void, onReset: () => void,
 * }} props
 */
export function PreviewBanner({ variantName, ownName, onSaveAsNew, onReset }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-(--radius-control) bg-surface-muted px-3 py-2 text-sm">
      <p className="text-text">
        Previewing on <strong>{variantName}</strong>. This plan is for <strong>{ownName}</strong>.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" onClick={onSaveAsNew}>
          Save as a new plan for {variantName}
        </Button>
        <Button size="sm" variant="ghost" onClick={onReset}>
          Reset
        </Button>
      </div>
    </div>
  );
}
