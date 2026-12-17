import { ChevronDownIcon, ChevronUpIcon, CopyIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button.jsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip.jsx";
import { AccountsPie } from "@/components/allocation-pie.jsx";
import { Delta } from "@/components/delta.jsx";
import { Money } from "@/components/money.jsx";
import { Notice } from "@/components/notice.jsx";
import { ScrollArea } from "@/components/scroll-area.jsx";
import { copyText } from "@/lib/copy-text.js";
import { CADENCE_LABELS, CADENCE_PERIOD_NOUNS } from "@/lib/constants.js";
import { formatIsoDate } from "@/lib/dates.js";
import { useFlashOnChange } from "@/lib/motion.js";
import { formatPayday } from "@/lib/plans.js";
import { useSettings } from "@/lib/settings.jsx";
import { useTodayIso } from "@/lib/use-today.js";
import { cn } from "@/lib/utils.js";
import { changedRows, inCadencePair } from "./figures.js";

/** @import { AllocationResult, Cadence, Cents } from "@budget/engine" */
/** @import { Account, AllocationInputs, CurrentTransfers } from "./allocation-types.js" */
/** @import { TransferRow } from "./figures.js" */

/**
 * What "now" is, said once above the rows: the amounts the household last told
 * the bank, or — when there are none to compare — why not.
 *
 * @param {{ current: CurrentTransfers | null, inputs: AllocationInputs }} props
 */
export function NowExplanation({ current, inputs }) {
  const { locale } = useSettings();
  const today = useTodayIso();
  if (!current) {
    return <p className="text-xs text-text-muted">Nothing is in use yet, so there is nothing to compare with.</p>;
  }
  if (current.source === "applied" && current.applied && current.applied.computedOn > today) {
    return (
      <p className="text-xs text-text-muted">
        &ldquo;Now&rdquo; is what you&apos;ve already set at the bank to start {formatPayday(current.applied.computedOn, locale, today)}.
      </p>
    );
  }
  if (current.source === "applied" && current.applied) {
    return (
      <p className="text-xs text-text-muted">
        &ldquo;Now&rdquo; is what you last told the bank, on {formatIsoDate(current.applied.appliedOn, locale)}.
      </p>
    );
  }
  if (current.reason === "cadence_changed" && current.applied) {
    return (
      <Notice compact>
        The amounts at the bank were set {CADENCE_LABELS[current.applied.payCadence].toLowerCase()}, but pay is now{" "}
        {CADENCE_LABELS[inputs.payCadence].toLowerCase()}, so the two can&apos;t be compared. Both are shown, with no
        difference.
      </Notice>
    );
  }
  return (
    <p className="text-xs text-text-muted">
      The amounts at the bank aren&apos;t recorded yet, so &ldquo;now&rdquo; is worked out from the plan in use today.
    </p>
  );
}

/**
 * One destination: what the bank holds, what this plan makes it, and the
 * change. A row that really changes is marked in words as well as tint.
 *
 * @param {{ row: TransferRow, onCopy: (cents: Cents) => void }} props
 */
function TransferRowItem({ row, onCopy }) {
  const changed = !row.isNoOp && row.deltaPerPayCents !== null && row.deltaPerPayCents !== 0;
  const flashing = useFlashOnChange(row.thenPerPayCents);

  return (
    <li
      className={cn(
        "flex flex-col gap-0.5 py-2",
        changed && "-mx-2 rounded-(--radius-control) bg-warning-soft px-2",
        flashing && "animate-row-flash",
      )}
    >
      <div className="flex items-baseline justify-between gap-2">
        <p className={cn("min-w-0 truncate text-sm font-medium", row.isNoOp ? "text-text-muted" : "text-text")} title={row.name}>
          {row.name}
        </p>
        {row.isNoOp ? (
          <p className="shrink-0 text-xs text-text-muted">stays put</p>
        ) : (
          <p className="flex shrink-0 items-center gap-1 whitespace-nowrap">
            <span className="text-sm font-semibold text-text">
              {row.thenPerPayCents !== null ? <Money value={row.thenPerPayCents} tween /> : "—"}
            </span>
            {row.thenPerPayCents !== null ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    size="icon"
                    variant="ghost"
                    className="size-6"
                    aria-label={`Copy ${row.name} amount`}
                    onClick={() => onCopy(/** @type {Cents} */ (row.thenPerPayCents))}
                  >
                    <CopyIcon className="size-3.5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Copy {(row.thenPerPayCents / 100).toFixed(2)}</TooltipContent>
              </Tooltip>
            ) : null}
          </p>
        )}
      </div>
      {row.isNoOp ? null : changed && row.nowPerPayCents === null ? (
        <p className="text-xs text-text-muted">A new transfer</p>
      ) : changed ? (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-text-muted">
          <span>
            Now <Money value={/** @type {Cents} */ (row.nowPerPayCents)} />
            {row.thenPerPayCents === null ? ", and it stops" : ""}
          </span>
          {row.thenPerPayCents === null ? null : (
            <Delta value={/** @type {Cents} */ (row.deltaPerPayCents)} kind="cents" />
          )}
        </p>
      ) : row.deltaPerPayCents === 0 ? (
        <p className="text-xs text-text-subtle">No change</p>
      ) : row.nowPerPayCents !== null ? (
        // Two pay cadences: both figures, and no difference claimed.
        <p className="text-xs text-text-muted">
          Now <Money value={row.nowPerPayCents} />
        </p>
      ) : null}
    </li>
  );
}

/**
 * The reason this screen exists: what every standing bank order should be set
 * to. Exact cents, copyable, with the unchanged rows visibly quiet so only the
 * ones that need editing draw the eye.
 *
 * @param {{
 *   rows: TransferRow[], inputs: AllocationInputs, current: CurrentTransfers | null,
 *   thenLabel: string, totalPerPayCents: Cents,
 * }} props `thenLabel` says which plan, day and income the amounts are for.
 */
export function TransfersPanel({ rows, inputs, current, thenLabel, totalPerPayCents }) {
  const noun = inputs.hasPrimaryPaySchedule ? CADENCE_PERIOD_NOUNS[inputs.payCadence][0] : "month";
  const toChange = changedRows(rows).length;

  /** @param {Cents} cents */
  async function copyAmount(cents) {
    // Exactly what gets typed into the bank: no symbol, no thousands separator.
    try {
      await copyText((cents / 100).toFixed(2));
      toast.success("Amount copied.");
    } catch {
      toast.error("Couldn't copy — your browser blocked clipboard access.");
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold text-text">Transfers</h2>
        {current && toChange > 0 ? <p className="text-xs text-text-muted">{toChange} to change</p> : null}
      </div>
      <p className="text-xs text-text-muted">Per {noun}, {thenLabel}.</p>
      <NowExplanation current={current} inputs={inputs} />

      <ul className="flex flex-col divide-y divide-border">
        {rows.map((row) => (
          <TransferRowItem key={row.accountId} row={row} onCopy={copyAmount} />
        ))}
        <li className="flex items-baseline justify-between gap-3 border-t border-border pt-2">
          <span className="text-xs font-medium text-text-muted">Total, per {noun}</span>
          <span className="text-sm font-semibold text-text">
            <Money value={totalPerPayCents} tween />
          </span>
        </li>
      </ul>
    </div>
  );
}

/**
 * The side panel: the transfers, and the shape of the division.
 *
 * @param {{
 *   rows: TransferRow[], inputs: AllocationInputs, result: AllocationResult, accounts: Account[],
 *   view: Cadence, current: CurrentTransfers | null, thenLabel: string, totalPerPayCents: Cents,
 * }} props
 */
export function PreviewPanel({ rows, inputs, result, accounts, view, current, thenLabel, totalPerPayCents }) {
  return (
    <div className="flex flex-col gap-6">
      <TransfersPanel
        rows={rows}
        inputs={inputs}
        current={current}
        thenLabel={thenLabel}
        totalPerPayCents={totalPerPayCents}
      />
      <AccountsPie
        result={result}
        accounts={accounts}
        noun={CADENCE_PERIOD_NOUNS[view][0]}
        shown={(t) => inCadencePair(t, view, inputs.payCadence)}
      />
    </div>
  );
}

/**
 * Mobile preview. Deliberately not a modal sheet: it has to be peekable while a
 * field is being edited, and a focus trap would take the operator out of the
 * input they're typing in.
 *
 * @param {{ open: boolean, onToggle: () => void, summary: import("react").ReactNode, children: import("react").ReactNode }} props
 */
export function MobilePreviewDrawer({ open, onToggle, summary, children }) {
  return (
    <div className="fixed inset-x-0 bottom-0 z-30 px-2 lg:hidden">
      <div className="mx-auto max-w-2xl overflow-hidden rounded-t-(--radius-card) border border-border bg-surface pb-[env(safe-area-inset-bottom)] shadow-(--shadow-raised)">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--accent)"
        >
          <span className="min-w-0 text-sm">{summary}</span>
          {open ? (
            <ChevronDownIcon className="size-4 shrink-0 text-text-muted" aria-hidden="true" />
          ) : (
            <ChevronUpIcon className="size-4 shrink-0 text-text-muted" aria-hidden="true" />
          )}
        </button>
        {open ? (
          <ScrollArea className="max-h-[55vh] border-t border-border">
            <div className="px-4 py-4">{children}</div>
          </ScrollArea>
        ) : null}
      </div>
    </div>
  );
}
