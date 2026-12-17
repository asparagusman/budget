import { useMemo, useState } from "react";
import { Money } from "@/components/money.jsx";
import { colorFor, entityColors, partColors } from "@/lib/entity-colors.js";
import { cn } from "@/lib/utils.js";

/** @import { AllocationResult } from "@budget/engine" */

/** @typedef {{ id: string, name: string }} FlowAccount */

// Drawn by hand, and kept free of any chart import, so /allocation can show a
// pie without pulling in Recharts, the app's largest chunk, for nine arcs
// (.claude/plans/perf-inp-plan.md, P2 #15).

/**
 * @param {FlowAccount[]} accounts
 * @param {string} accountId
 */
export function accountName(accounts, accountId) {
  return accounts.find((a) => a.id === accountId)?.name ?? "Unknown account";
}

const RADIUS = 50;

/**
 * A point on the pie's edge, `turn` of the way round clockwise from the top.
 *
 * @param {number} turn 0 to 1
 */
function edge(turn) {
  const angle = turn * 2 * Math.PI;
  return `${(RADIUS * Math.sin(angle)).toFixed(3)} ${(-RADIUS * Math.cos(angle)).toFixed(3)}`;
}

/**
 * A share of the whole, in words. Rounded, and never "0%" for a real slice.
 *
 * @param {number} share 0 to 1
 */
function shareText(share) {
  const pct = Math.round(share * 100);
  return pct === 0 ? "<1%" : `${pct}%`;
}

/**
 * @typedef {{ id: string, label: string, color: string, cents: number, shownCents?: number }} PieSlice
 */

/**
 * A pie, biggest slice first from the top, with a list in the same order
 * carrying the names, amounts and shares. The slices are the engine's own
 * cents; the only arithmetic here is turning them into angles and shares.
 * Pointing at a slice or its row picks out both. The list sits beside the pie
 * where there is room and under it where there isn't.
 *
 * @param {{ title: string, slices: PieSlice[], noun: string }} props `cents`
 *   sizes a slice; `shownCents` is the amount to print when that is in another
 *   period. `noun` is the period the printed amounts are for.
 */
function SharePie({ title, slices, noun }) {
  const [picked, setPicked] = useState(/** @type {string | null} */ (null));

  const sorted = slices.filter((s) => s.cents > 0).sort((a, b) => b.cents - a.cents);
  const total = sorted.reduce((sum, s) => sum + s.cents, 0);
  let before = 0;
  const arcs = sorted.map((slice) => {
    const from = before / total;
    before += slice.cents;
    const to = before / total;
    return { ...slice, share: to - from, d: `M0 0L${edge(from)}A${RADIUS} ${RADIUS} 0 ${to - from > 0.5 ? 1 : 0} 1 ${edge(to)}Z` };
  });
  // A slice that has gone while it was pointed at mustn't fade the rest.
  const active = arcs.some((a) => a.id === picked) ? picked : null;

  return (
    <div className="@container flex flex-col gap-4">
      <h3 className="text-sm font-semibold text-text">
        {title} <span className="text-xs font-normal text-text-subtle">per {noun}</span>
      </h3>
      <div className="flex flex-col gap-4 @min-[28rem]:flex-row @min-[28rem]:items-center @min-[28rem]:gap-6">
        {/* Hidden from a screen reader: the list says all of it. */}
        <svg viewBox="-51 -51 102 102" className="mx-auto size-48 shrink-0" aria-hidden="true" onPointerLeave={() => setPicked(null)}>
          {arcs.length === 1 ? (
            // One slice starts and ends at the same point, which draws nothing.
            <circle r={RADIUS} fill={arcs[0]?.color} />
          ) : (
            arcs.map((arc) => (
              <path
                key={arc.id}
                d={arc.d}
                fill={arc.color}
                className={cn("stroke-surface transition-opacity", active !== null && active !== arc.id && "opacity-30")}
                strokeWidth={0.8}
                strokeLinejoin="round"
                onPointerEnter={() => setPicked(arc.id)}
              />
            ))
          )}
        </svg>
        <ul className="flex min-w-0 flex-1 flex-col text-sm" onPointerLeave={() => setPicked(null)}>
          {arcs.map((arc) => (
            <li
              key={arc.id}
              className={cn(
                "-mx-2 flex items-center gap-2 rounded-(--radius-control) px-2 py-1",
                active === arc.id && "bg-surface-muted",
              )}
              onPointerEnter={() => setPicked(arc.id)}
            >
              <span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: arc.color }} aria-hidden="true" />
              <span className="min-w-0 flex-1 break-words text-text">{arc.label}</span>
              <span className="shrink-0 text-text-muted tabular-nums">
                <Money value={arc.shownCents ?? arc.cents} />
              </span>
              <span className="w-9 shrink-0 text-right text-text-muted tabular-nums">{shareText(arc.share)}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/**
 * Which accounts the whole pay lands in, costs included.
 *
 * @param {{
 *   result: AllocationResult, accounts: FlowAccount[], noun: string,
 *   shown: (transfer: AllocationResult["transfers"][number]) => number,
 * }} props `shown` is a transfer's amount in the period the page is showing.
 */
export function AccountsPie({ result, accounts, noun, shown }) {
  // The same colour per account as every other chart in the app.
  const colors = useMemo(() => entityColors(accounts.map((a) => a.id)), [accounts]);
  return (
    <SharePie
      title="Where the money goes"
      noun={noun}
      slices={result.transfers.map((t) => ({
        id: t.accountId,
        label: accountName(accounts, t.accountId),
        color: colorFor(colors, t.accountId),
        cents: t.perMonthCents,
        shownCents: shown(t),
      }))}
    />
  );
}

/**
 * How Save, Invest & Give divides between its own lines. Costs and leftover
 * aren't in it: they are not part of what a plan divides. Nothing with fewer
 * than two lines to compare.
 *
 * @param {{
 *   lines: { id: string, label: string, accountId: string | null, perMonthCents: number, shownCents: number }[],
 *   accounts: FlowAccount[], noun: string,
 * }} props
 */
export function LinesPie({ lines, accounts, noun }) {
  const owners = useMemo(() => entityColors(accounts.map((a) => a.id)), [accounts]);
  if (lines.filter((l) => l.perMonthCents > 0).length < 2) return null;
  const colors = partColors(lines.map((l) => ({ id: l.id, ownerId: l.accountId })), owners);
  return (
    <div className="border-t border-border pt-4">
      <SharePie
        title="How it divides"
        noun={noun}
        slices={lines.map((l) => ({
          id: l.id,
          label: l.label.trim() || "No name yet",
          color: colorFor(colors, l.id),
          cents: l.perMonthCents,
          shownCents: l.shownCents,
        }))}
      />
    </div>
  );
}
