import { Link } from "@tanstack/react-router";
import { AlertTriangleIcon } from "lucide-react";
import { Button } from "@/components/ui/button.jsx";
import { Money } from "@/components/money.jsx";
import { Notice, NoticeList } from "@/components/notice.jsx";
import { CADENCE_PERIOD_NOUNS } from "@/lib/constants.js";
import { formatPayday } from "@/lib/plans.js";
import { useSettings } from "@/lib/settings.jsx";

/** @import { AllocationResult, Cadence } from "@budget/engine" */
/** @import { Warning } from "./allocation-types.js" */

// The server's warnings, in plain words, each with the screen that fixes it
// where there is one. The message the API sends stays the wording; the link is
// what this adds.
/** @type {Record<string, { to: string, label: string }>} */
const FIXES = {
  no_spending_account: { to: "/accounts", label: "Mark the spending account" },
  no_income_landing_account: { to: "/accounts", label: "Mark the account your pay lands in" },
  no_primary_pay_schedule: { to: "/income", label: "Set a pay schedule" },
};

/**
 * What the preview warned about: no spending account, old lines being ignored,
 * a bill with no due date. Nothing here blocks anything.
 *
 * @param {{ warnings: Warning[] }} props
 */
export function PreviewWarnings({ warnings }) {
  if (warnings.length === 0) return null;
  return (
    <NoticeList
      items={warnings.map((w) => {
        const fix = FIXES[w.code];
        return {
          key: `${w.code}:${w.message}`,
          content: (
            <span>
              {w.message}
              {fix ? (
                <>
                  {" "}
                  <Button asChild variant="link" className="h-auto p-0 align-baseline text-sm">
                    <Link to={fix.to}>{fix.label}</Link>
                  </Button>
                </>
              ) : null}
            </span>
          ),
        };
      })}
    />
  );
}

/**
 * A variant that is running, or about to run, with no plan in use. The app
 * does not divide another variant's income in its place, so the household is
 * told and offered the quick way out.
 *
 * @param {{
 *   items: { variantId: string, name: string, startsOn: string | null }[],
 *   today: string,
 *   canCopy: boolean,
 *   onCopy: (variantId: string) => void,
 * }} props
 */
export function NoPlanNotices({ items, today, canCopy, onCopy }) {
  const { locale } = useSettings();
  if (items.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      {items.map((item) => (
        <Notice key={item.variantId}>
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <p>
              {item.startsOn === null
                ? `${item.name} is running now and has no plan in use, so none of its pay is being divided.`
                : `${item.name} starts ${formatPayday(item.startsOn, locale, today)} and has no plan in use.`}
            </p>
            {canCopy ? (
              <Button size="sm" variant="outline" onClick={() => onCopy(item.variantId)}>
                Copy a plan for {item.name}
              </Button>
            ) : null}
          </div>
        </Notice>
      ))}
    </div>
  );
}

/**
 * The warning that stays now that "unallocated" is gone: costs and the plan
 * together come to more than the pay. Said in the pay's own cadence, from the
 * engine's own figure. Nothing is rebalanced.
 *
 * @param {{ result: AllocationResult, payCadence: Cadence, hasPrimaryPaySchedule: boolean }} props
 */
export function OverAllocationNotice({ result, payCadence, hasPrimaryPaySchedule }) {
  const over = result.overAllocation;
  const negative = over ? over.negativeLineIds.length : result.lines.filter((l) => l.perMonthCents < 0).length;
  if (!over && negative === 0) return null;
  const noun = hasPrimaryPaySchedule ? CADENCE_PERIOD_NOUNS[payCadence][0] : "month";
  return (
    <div role="alert" className="flex items-start gap-2 rounded-(--radius-card) bg-warning-soft p-4 text-sm text-text">
      <AlertTriangleIcon className="mt-0.5 size-4 shrink-0 text-warning-strong" aria-hidden="true" />
      <p>
        {over && over.shortfallPerMonthCents > 0 ? (
          <>
            Costs and this plan come to{" "}
            <Money
              value={hasPrimaryPaySchedule ? over.shortfallPerPayCents : over.shortfallPerMonthCents}
              className="font-medium"
            />{" "}
            per {noun} more than the pay they divide.{" "}
          </>
        ) : (
          <>Costs and this plan come to more than the pay they divide. </>
        )}
        {negative > 0 ? `${negative} line${negative === 1 ? "" : "s"} below 0. ` : ""}
        Nothing is rebalanced for you.
      </p>
    </div>
  );
}
