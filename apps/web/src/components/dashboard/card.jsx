import { useId } from "react";
import { Link } from "@tanstack/react-router";
import { cn } from "@/lib/utils.js";

/**
 * Every card on the dashboard: one surface, one radius, one shadow, and a quiet
 * "View →" into the screen that owns the figures (phases/10-dashboard.md
 * "Layout").
 *
 * @param {{
 *   title: import("react").ReactNode,
 *   to?: string,
 *   toLabel?: string,
 *   aside?: import("react").ReactNode,
 *   className?: string,
 *   id?: string,
 *   children: import("react").ReactNode,
 * }} props
 */
export function Card({ title, to, toLabel = "View", aside, className, id, children }) {
  const titleId = useId();
  return (
    <section
      id={id}
      aria-labelledby={titleId}
      className={cn(
        // `flex-1` fills the grid cell the card sits in, so two cards sharing
        // a row end on the same line instead of leaving a ragged hole.
        // `scroll-mt` keeps a card reached by a #link clear of the sticky bar.
        "flex flex-1 scroll-mt-20 flex-col gap-4 rounded-(--radius-card) bg-surface p-4 shadow-(--shadow-card) md:p-5",
        className,
      )}
    >
      {/* Wraps rather than truncates: at 320px the aside ("8 orders", the
          14-day total) is the wide half, and squeezing the card's own name
          down to "Standing trans…" loses more than dropping to two lines
          does. */}
      <header className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <h2 id={titleId} className="min-w-0 truncate text-sm font-semibold text-text">{title}</h2>
        <div className="flex shrink-0 items-center gap-2">
          {aside}
          {to ? (
            <Link
              to={to}
              data-touch-target
              className="inline-flex items-center justify-end rounded-(--radius-control) text-xs font-medium text-text-muted transition-colors hover:text-accent-brand focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--accent)"
            >
              {toLabel} <span aria-hidden="true">→</span>
            </Link>
          ) : null}
        </div>
      </header>
      {children}
    </section>
  );
}
