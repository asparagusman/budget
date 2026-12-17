import { memo, useRef, useState } from "react";
import { ChevronDownIcon, ChevronUpIcon, GripVerticalIcon, MoreVerticalIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { ALLOCATION_SECTIONS } from "@budget/engine";
import { Button } from "@/components/ui/button.jsx";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.jsx";
import { Input } from "@/components/ui/input.jsx";
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@/components/ui/input-group.jsx";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select.jsx";
import { LinesPie } from "@/components/allocation-pie.jsx";
import { InlineError } from "@/components/notice.jsx";
import { Money } from "@/components/money.jsx";
import { CADENCE_PERIOD_NOUNS } from "@/lib/constants.js";
import { useFlashOnChange } from "@/lib/motion.js";
import { useNumericText } from "@/lib/use-numeric-text.js";
import { cn } from "@/lib/utils.js";
import { inCadence, inCadencePair, sectionResult } from "./figures.js";

/** @import { AllocationResult, Basis, Cadence } from "@budget/engine" */
/** @import { DraftLine, LineProblem } from "@/lib/allocation-draft.js" */
/** @import { Account } from "./allocation-types.js" */

const SECTION = ALLOCATION_SECTIONS[1];

/** @type {Record<string, string>} */
export const BASIS_LABELS = {
  pct_of_gross: "% of pay",
  pct_of_remaining: "% left after costs",
  fixed_amount: "Fixed amount",
  sweep: "Everything left",
};

/** The three choices. "Everything left" is offered only to a line that has it. */
const BASIS_CHOICES = /** @type {Basis[]} */ (["pct_of_gross", "pct_of_remaining", "fixed_amount"]);

// The editor's column template, shared by every row so the figures line up the
// way the spreadsheet's do. A container query, not a media query: what decides
// whether the table fits is the width of the section, which the sidebar and
// the transfers panel both change without the viewport moving. Below the
// threshold a row becomes stacked lines, so there is never a sideways scroll
// to reach an amount.
const ROW_GRID = [
  "@min-[40rem]:grid @min-[40rem]:items-center @min-[40rem]:gap-1.5",
  // Name · Basis · Value · Goal · Destination · amount · menu.
  "@min-[40rem]:grid-cols-[minmax(0,1fr)_9rem_5.5rem_4.5rem_7.5rem_5.5rem_1.75rem]",
].join(" ");

// What a dragged line is labelled with, so a row reacts to another line and to
// nothing else: text dragged out of a field is not a line being moved.
const LINE_DRAG_TYPE = "application/x-budget-line";

/**
 * @param {{ line: DraftLine, invalid: boolean, onChange: (patch: Partial<DraftLine>) => void }} props
 */
function LineValueInput({ line, invalid, onChange }) {
  const isPercent = line.basis === "pct_of_gross" || line.basis === "pct_of_remaining";
  const isMoney = line.basis === "fixed_amount";
  // One step is one of whatever the column is counting — a percentage point or
  // a dollar — with Shift for ten and Alt for a tenth.
  const numeric = useNumericText({
    value: line.valueText,
    onChange: (valueText) => onChange({ valueText }),
    step: 1,
    min: 0,
    max: isPercent ? 100 : undefined,
  });

  return (
    <InputGroup className="h-8 w-28 min-w-0 @min-[40rem]:w-full">
      {isMoney ? (
        <InputGroupAddon>
          <InputGroupText className="text-xs">$</InputGroupText>
        </InputGroupAddon>
      ) : null}
      <InputGroupInput
        aria-label={`${line.label || "Line"} value`}
        aria-invalid={invalid || undefined}
        className="text-right tabular-nums"
        {...numeric}
      />
      {isPercent ? (
        <InputGroupAddon align="inline-end">
          <InputGroupText className="text-xs">%</InputGroupText>
        </InputGroupAddon>
      ) : null}
      {/* A fixed amount is always per month, whatever the page is showing. */}
      {isMoney ? (
        <InputGroupAddon align="inline-end">
          <InputGroupText className="text-xs">/mo</InputGroupText>
        </InputGroupAddon>
      ) : null}
    </InputGroup>
  );
}

/**
 * How far a line is from its goal, in words (never by colour alone) and in the
 * cadence on screen: "Goal 10%, $860 per fortnight. $86 short."
 *
 * @param {{ resolved: AllocationResult["lines"][number], goalPctText: string, view: Cadence, payCadence: Cadence }} props
 */
function GoalStatus({ resolved, goalPctText, view, payCadence }) {
  if (
    resolved.goalPerMonthCents === null ||
    resolved.goalPerPayCents === null ||
    resolved.goalGapPerMonthCents === null ||
    resolved.goalGapPerPayCents === null
  ) {
    return null;
  }
  const noun = CADENCE_PERIOD_NOUNS[view][0];
  const goal = inCadencePair(
    { perMonthCents: resolved.goalPerMonthCents, perPayCents: resolved.goalPerPayCents },
    view,
    payCadence,
  );
  const gap = inCadencePair(
    { perMonthCents: resolved.goalGapPerMonthCents, perPayCents: resolved.goalGapPerPayCents },
    view,
    payCadence,
  );
  return (
    <p className="text-xs text-text-muted @min-[40rem]:col-span-full @min-[40rem]:pl-5">
      Goal {goalPctText}%, <Money value={goal} /> per {noun}.{" "}
      {gap > 0 ? (
        <span className="font-medium text-text">
          <Money value={gap} /> short per {noun}.
        </span>
      ) : gap < 0 ? (
        <span>
          <Money value={Math.abs(gap)} /> over per {noun}.
        </span>
      ) : (
        <span>On goal.</span>
      )}
    </p>
  );
}

/**
 * @typedef {{
 *   line: DraftLine, resolved: AllocationResult["lines"][number] | undefined, accounts: Account[],
 *   view: Cadence, payCadence: Cadence, isDragTarget: boolean, problem: LineProblem | null,
 *   onChange: (id: string, patch: Partial<DraftLine>) => void, onRemove: (id: string) => void,
 *   onMove: (id: string, direction: -1 | 1) => void,
 *   onDragStart: (id: string) => void, onDragOver: (id: string) => void, onDrop: (id: string) => void,
 *   onDragEnd: () => void,
 * }} MiddleLineRowProps
 */

/**
 * One editable line, as one row. Drag it by the grip to reorder, or use the
 * row menu — the same moves without a pointer, since a drag handle alone is
 * not keyboard reachable.
 *
 * Only the grip is draggable, never the row. A draggable row takes every press
 * and drag inside it, so highlighting the digits in a field moved the line.
 *
 * `problem` is why the line can't be saved yet ("Needs a value."), shown under
 * the row it belongs to. While any line has one the draft is not autosaved —
 * sending it would only be refused — and the status line above says so.
 */
const MiddleLineRow = memo(function MiddleLineRow(/** @type {MiddleLineRowProps} */ {
  line,
  resolved,
  accounts,
  view,
  payCadence,
  isDragTarget,
  problem,
  onChange,
  onRemove,
  onMove,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
}) {
  const rowRef = useRef(/** @type {HTMLDivElement | null} */ (null));
  const [typing, setTyping] = useState(false);
  const goalNumeric = useNumericText({
    value: line.goalPctText,
    onChange: (goalPctText) => onChange(line.id, { goalPctText }),
    step: 1,
    min: 0,
    max: 100,
  });
  // Undo/redo confirmation. Keyed on the line's own stored inputs, and
  // suppressed while this row has focus, so the flash fires exactly when a
  // value here changed WITHOUT the operator touching it — which is what an
  // undo looks like from the row's point of view.
  const flashing = useFlashOnChange(
    `${line.basis}|${line.valueText}|${line.goalPctText}|${line.accountId}|${line.label}`,
    { enabled: !typing },
  );
  const basisChoices = line.basis === "sweep" ? [...BASIS_CHOICES, /** @type {Basis} */ ("sweep")] : BASIS_CHOICES;

  return (
    <div
      ref={rowRef}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes(LINE_DRAG_TYPE)) return;
        e.preventDefault();
        onDragOver(line.id);
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.types.includes(LINE_DRAG_TYPE)) return;
        e.preventDefault();
        onDrop(line.id);
      }}
      // Focus-within, tracked in state rather than read from CSS, because it
      // gates the tween: this row's own figure must not count up to each
      // keystroke while the operator is typing the percentage that drives it.
      onFocusCapture={() => setTyping(true)}
      onBlurCapture={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setTyping(false);
      }}
      className={cn(
        "group flex flex-col gap-2 rounded-(--radius-control) px-1 py-2 hover:bg-surface-muted",
        ROW_GRID,
        isDragTarget && "outline-2 -outline-offset-2 outline-(--accent)",
        flashing && "animate-row-flash",
      )}
    >
      <div className="flex min-w-0 items-center gap-1">
        {/* Padded out over the gaps either side: the icon alone is a 16px
            target, and this is the only place a drag can start. */}
        <span
          draggable
          onDragStart={(e) => {
            e.dataTransfer.setData(LINE_DRAG_TYPE, line.id);
            // The whole line follows the pointer, not just the grip.
            const row = rowRef.current;
            if (row) {
              const box = row.getBoundingClientRect();
              e.dataTransfer.setDragImage(row, e.clientX - box.left, e.clientY - box.top);
            }
            onDragStart(line.id);
          }}
          onDragEnd={onDragEnd}
          className="-mx-1 hidden h-8 shrink-0 cursor-grab items-center px-1 text-text-subtle opacity-0 group-hover:opacity-100 @min-[40rem]:flex"
          aria-hidden="true"
        >
          <GripVerticalIcon className="size-4" />
        </span>
        <Input
          aria-label="Name"
          aria-invalid={problem?.field === "label" || undefined}
          className="h-8 min-w-0 flex-1"
          value={line.label}
          placeholder="Name"
          title={line.label}
          onChange={(e) => onChange(line.id, { label: e.target.value })}
        />
      </div>

      <div className="flex flex-wrap items-center gap-2 @min-[40rem]:contents">
        <Select value={line.basis} onValueChange={(v) => onChange(line.id, { basis: /** @type {Basis} */ (v) })}>
          <SelectTrigger
            className="h-8 w-44 min-w-0 @min-[40rem]:w-full"
            aria-label={`${line.label || "Line"} basis`}
            aria-invalid={problem?.field === "basis" || undefined}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {basisChoices.map((basis) => (
              <SelectItem key={basis} value={basis}>
                {BASIS_LABELS[basis]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <LineValueInput line={line} invalid={problem?.field === "value"} onChange={(patch) => onChange(line.id, patch)} />

        <InputGroup className="h-8 w-28 min-w-0 @min-[40rem]:w-full">
          {/* The wide layout has a heading for this column; on its own, "10 %"
              beside the line's own percentage says nothing. */}
          <InputGroupAddon className="@min-[40rem]:hidden">
            <InputGroupText className="text-xs">Goal</InputGroupText>
          </InputGroupAddon>
          <InputGroupInput
            aria-label={`${line.label || "Line"} goal percent of pay`}
            aria-invalid={problem?.field === "goal" || undefined}
            placeholder="none"
            className="text-right tabular-nums"
            {...goalNumeric}
          />
          <InputGroupAddon align="inline-end">
            <InputGroupText className="text-xs">%</InputGroupText>
          </InputGroupAddon>
        </InputGroup>

        <Select value={line.accountId} onValueChange={(v) => onChange(line.id, { accountId: v })}>
          <SelectTrigger
            className="h-8 w-40 min-w-0 @min-[40rem]:w-full"
            aria-label={`${line.label || "Line"} destination`}
            aria-invalid={problem?.field === "destination" || undefined}
          >
            <SelectValue placeholder="Destination" />
          </SelectTrigger>
          <SelectContent>
            {accounts.map((/** @type {Account} */ account) => (
              <SelectItem key={account.id} value={account.id}>
                {account.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <p
          className={cn(
            "ml-auto font-semibold tabular-nums @min-[40rem]:text-right",
            // No bank transfer can be negative: a line resolving below zero is
            // the plan committing more than it has.
            resolved && resolved.perMonthCents < 0 ? "text-warning-strong" : "text-text",
          )}
        >
          {resolved ? <Money value={inCadence(resolved, view, payCadence)} tween={!typing} /> : "—"}
        </p>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              size="icon"
              variant="ghost"
              className="size-7 shrink-0"
              aria-label={`Actions for ${line.label || "this line"}`}
            >
              <MoreVerticalIcon />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-auto min-w-40">
            <DropdownMenuItem onSelect={() => onMove(line.id, -1)}>
              <ChevronUpIcon />
              Move up
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onMove(line.id, 1)}>
              <ChevronDownIcon />
              Move down
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onRemove(line.id)}>
              <Trash2Icon />
              Remove line
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {resolved && line.goalPctText.trim() !== "" ? (
        <GoalStatus resolved={resolved} goalPctText={line.goalPctText} view={view} payCadence={payCadence} />
      ) : null}

      {problem ? (
        // The whole width of the row in the wide grid, so the reason sits under
        // the fields it is about rather than squeezed into a column.
        <InlineError size="xs" className="@min-[40rem]:col-span-full @min-[40rem]:pl-5">
          {problem.message} Changes are saved once it&apos;s fixed.
        </InlineError>
      ) : null}
    </div>
  );
});

/**
 * Save, Invest & Give: the only section a plan holds, and the only one edited
 * here. Each line shows its goal and how far off it is per pay; the footer
 * shows the total still needed beside what's left over. Shown only; nothing is
 * filled in automatically.
 *
 * @param {{
 *   lines: DraftLine[], result: AllocationResult, accounts: Account[],
 *   view: Cadence, payCadence: Cadence,
 *   problems: { byLine: Map<string, LineProblem> } | null,
 *   dragTargetId: string | null,
 *   onChange: (id: string, patch: Partial<DraftLine>) => void, onRemove: (id: string) => void,
 *   onMove: (id: string, direction: -1 | 1) => void, onAddLine: () => void,
 *   onDragStart: (id: string) => void, onDragOver: (id: string) => void, onDrop: (id: string) => void,
 *   onDragEnd: () => void,
 * }} props
 */
export function MiddleSection({
  lines,
  result,
  accounts,
  view,
  payCadence,
  problems,
  dragTargetId,
  onChange,
  onRemove,
  onMove,
  onAddLine,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
}) {
  const stage = sectionResult(result, 2);
  const costs = sectionResult(result, 1);
  const resolvedById = new Map(result.lines.map((l) => [l.lineId, l]));
  const noun = CADENCE_PERIOD_NOUNS[view][0];
  const usesAfterCosts = lines.some((l) => l.basis === "pct_of_remaining");

  return (
    <section aria-labelledby="allocation-middle-heading" className="@container flex flex-col gap-3 rounded-(--radius-card) bg-surface p-4 shadow-(--shadow-card) md:p-5">
      <header className="min-w-0">
        <h2 id="allocation-middle-heading" className="flex items-baseline gap-2 text-base font-semibold text-text">
          <span className="text-text-subtle">{SECTION?.letter}</span>
          {SECTION?.name}
        </h2>
        <p className="text-xs text-text-muted">{SECTION?.blurb}</p>
        {usesAfterCosts && costs ? (
          <p className="mt-0.5 text-xs text-text-subtle">
            &ldquo;% left after costs&rdquo; is out of{" "}
            <Money
              value={inCadence(
                {
                  perMonthCents: costs.remainingPerMonthCents,
                  perPayCents: costs.remainingPerPayCents,
                  perWeekCents: costs.remainingPerWeekCents,
                },
                view,
                payCadence,
              )}
              className="font-medium text-text-muted"
            />{" "}
            per {noun}, what costs leave.
          </p>
        ) : null}
      </header>

      {lines.length > 0 ? (
        <div
          className={cn("hidden border-b border-border pb-1.5 text-xs font-medium text-text-subtle", ROW_GRID)}
          aria-hidden="true"
        >
          <span className="pl-5">Name</span>
          <span>Basis</span>
          <span className="text-right">Value</span>
          <span className="text-right">Goal</span>
          <span>Goes to</span>
          <span className="text-right">/{noun}</span>
          <span />
        </div>
      ) : null}

      <div className="flex flex-col divide-y divide-border @min-[40rem]:divide-y-0">
        {lines.map((line) => (
          <MiddleLineRow
            key={line.id}
            line={line}
            resolved={resolvedById.get(line.id)}
            accounts={accounts}
            view={view}
            payCadence={payCadence}
            isDragTarget={dragTargetId === line.id}
            problem={problems?.byLine.get(line.id) ?? null}
            onChange={onChange}
            onRemove={onRemove}
            onMove={onMove}
            onDragStart={onDragStart}
            onDragOver={onDragOver}
            onDrop={onDrop}
            onDragEnd={onDragEnd}
          />
        ))}
        {lines.length === 0 ? (
          <p className="px-1 py-3 text-sm text-text-muted">
            No lines yet. With none, everything costs leave is leftover.
          </p>
        ) : null}
      </div>

      {stage ? (
        <dl className="flex flex-col gap-1.5 border-t border-border pt-3 text-sm @min-[40rem]:pr-8">
          <div className="flex items-baseline justify-between gap-3">
            <dt className="font-medium text-text">Set aside</dt>
            <dd className="text-right font-semibold text-text tabular-nums">
              <Money
                value={inCadence(
                  {
                    perMonthCents: stage.subtotalPerMonthCents,
                    perPayCents: stage.subtotalPerPayCents,
                    perWeekCents: stage.subtotalPerWeekCents,
                  },
                  view,
                  payCadence,
                )}
                tween
              />
              <span className="text-xs font-normal text-text-subtle">/{noun}</span>
              {stage.actualPct !== null ? (
                <span className="ml-2 text-xs font-normal text-text-muted">{stage.actualPct.toFixed(1)}% of pay</span>
              ) : null}
            </dd>
          </div>
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <dt className="text-text-muted">Still needed to reach every goal</dt>
            <dd className="text-right text-text tabular-nums">
              <Money
                value={inCadencePair(
                  { perMonthCents: stage.lineShortfallPerMonthCents, perPayCents: stage.lineShortfallPerPayCents },
                  view,
                  payCadence,
                )}
                tween
              />
              <span className="text-xs text-text-subtle">/{noun}</span>
            </dd>
          </div>
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <dt className="text-text-muted">Left over</dt>
            <dd className="text-right text-text tabular-nums">
              <Money
                value={inCadence(
                  {
                    perMonthCents: stage.remainingPerMonthCents,
                    perPayCents: stage.remainingPerPayCents,
                    perWeekCents: stage.remainingPerWeekCents,
                  },
                  view,
                  payCadence,
                )}
                tween
              />
              <span className="text-xs text-text-subtle">/{noun}</span>
            </dd>
          </div>
        </dl>
      ) : null}

      <div>
        <Button size="sm" variant="outline" onClick={onAddLine}>
          <PlusIcon />
          Add a line
        </Button>
      </div>

      <LinesPie
        accounts={accounts}
        noun={noun}
        lines={lines.map((line) => {
          const resolved = resolvedById.get(line.id);
          return {
            id: line.id,
            label: line.label,
            accountId: line.accountId || null,
            perMonthCents: resolved?.perMonthCents ?? 0,
            shownCents: resolved ? inCadencePair(resolved, view, payCadence) : 0,
          };
        })}
      />
    </section>
  );
}
