import { useState } from "react";
import { CheckIcon, HistoryIcon, PencilIcon, RotateCcwIcon, Trash2Icon, XIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge.jsx";
import { Button } from "@/components/ui/button.jsx";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select.jsx";
import { accountName } from "@/components/allocation-proportion-bar.jsx";
import { Money } from "@/components/money.jsx";
import { CADENCE_PERIOD_NOUNS } from "@/lib/constants.js";
import { formatIsoDate, localIsoDate } from "@/lib/dates.js";
import { formatMoney } from "@/lib/format-money.js";
import { useSettings } from "@/lib/settings.jsx";
import { BASIS_LABELS } from "./middle-section.jsx";

/** @import { Account, AppliedSnapshot, ServerLine, Version } from "./allocation-types.js" */

/**
 * What each version is, in words and an icon, so applied, discarded and current
 * are told apart without relying on colour.
 *
 * @param {Version} version
 */
export function versionKind(version) {
  if (version.status === "draft") return /** @type {const} */ ({ key: "current", label: "Current changes", Icon: PencilIcon });
  if (version.status === "active") return /** @type {const} */ ({ key: "applied", label: "Applied", Icon: CheckIcon });
  if (version.discardedAt) return /** @type {const} */ ({ key: "discarded", label: "Discarded", Icon: Trash2Icon });
  return /** @type {const} */ ({ key: "earlier", label: "Applied earlier", Icon: HistoryIcon });
}

/**
 * What one version set the standing transfers to when it was applied — the
 * record, by the names the accounts had then, not a recomputation.
 *
 * @param {{ snapshot: AppliedSnapshot }} props
 */
function AppliedAmounts({ snapshot }) {
  const { locale } = useSettings();
  const cadence = snapshot.hasPrimaryPaySchedule ? CADENCE_PERIOD_NOUNS[snapshot.payCadence][0] : "month";
  const orders = snapshot.transfers.filter((t) => !t.isNoOp);

  return (
    <div className="flex w-full flex-col gap-1.5 rounded-lg bg-surface-muted p-3 text-xs">
      <p className="text-text-muted">
        Told to the bank {formatIsoDate(snapshot.appliedOn, locale)}
        {snapshot.computedOn !== snapshot.appliedOn
          ? `, with the figures for ${formatIsoDate(snapshot.computedOn, locale)}`
          : ""}{" "}
        · per {cadence}
      </p>
      {orders.length === 0 ? (
        <p className="text-text-muted">No standing transfers — everything stayed in the income account.</p>
      ) : (
        <ul className="flex flex-col gap-0.5">
          {orders.map((transfer) => (
            <li key={transfer.accountId} className="flex items-baseline justify-between gap-3">
              <span className="min-w-0 truncate text-text">{transfer.accountName}</span>
              <span className="shrink-0 font-medium text-text tabular-nums">
                <Money value={transfer.perPayCents} />
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * A line-level diff between two versions. Compares the stored inputs (basis,
 * value, destination, goal), not resolved amounts — those depend on income and
 * costs at a date, and two versions of a plan are not necessarily comparable
 * that way.
 *
 * @param {{ left: Version, right: Version, accounts: Account[] }} props
 */
function VersionDiff({ left, right, accounts }) {
  const { currency, locale } = useSettings();

  /** @param {ServerLine} line */
  const describeValue = (line) => {
    if (line.value === null) return "";
    if (line.basis === "fixed_amount") return ` ${formatMoney(line.value, { currency, locale })}/month`;
    return ` ${line.value}${line.basis === "pct_of_gross" || line.basis === "pct_of_remaining" ? "%" : ""}`;
  };
  /** @param {ServerLine} line */
  const describe = (line) =>
    `${BASIS_LABELS[line.basis] ?? line.basis}${describeValue(line)} → ${accountName(accounts, line.accountId)}${line.goalPct !== null ? ` (goal ${line.goalPct}%)` : ""}`;

  /** @param {ServerLine[]} lines */
  const byKey = (lines) => {
    /** @type {Map<string, number>} */
    const seen = new Map();
    return new Map(
      lines.map((l) => {
        const n = (seen.get(l.label) ?? 0) + 1;
        seen.set(l.label, n);
        return [`${l.label}#${n}`, l];
      }),
    );
  };
  const leftByKey = byKey(left.lines);
  const rightByKey = byKey(right.lines);
  const keys = Array.from(new Set([...leftByKey.keys(), ...rightByKey.keys()])).sort();

  const changes = keys
    .map((k) => {
      const a = leftByKey.get(k);
      const b = rightByKey.get(k);
      if (a && b && describe(a) === describe(b)) return null;
      return { k, a, b };
    })
    .filter((entry) => entry !== null);

  if (changes.length === 0) {
    return <p className="text-xs text-text-muted">These two versions have identical lines.</p>;
  }

  return (
    <ul className="flex flex-col gap-1.5 text-xs">
      {changes.map(({ k, a, b }) => (
        <li key={k} className="flex flex-col gap-0.5">
          <span className="font-medium text-text">{(a ?? b)?.label || "Untitled"}</span>
          <span className="text-text-muted">
            v{left.version}: {a ? describe(a) : <em>absent</em>}
          </span>
          <span className="text-text-muted">
            v{right.version}: {b ? describe(b) : <em>absent</em>}
          </span>
        </li>
      ))}
    </ul>
  );
}

/**
 * The plan's versions, newest first. **Load** puts one back as the open changes
 * (anything open is kept as a version of its own first); a discarded one says so
 * and offers **Restore**.
 *
 * @param {{
 *   versions: Version[], accounts: Account[],
 *   onLoad: (version: Version) => void, loading: boolean,
 * }} props
 */
export function VersionHistory({ versions, accounts, onLoad, loading }) {
  const { locale } = useSettings();
  const [compare, setCompare] = useState(/** @type {[string, string] | null} */ (null));
  // The version whose applied amounts are open — one at a time, so the list
  // stays a list.
  const [amountsFor, setAmountsFor] = useState(/** @type {string | null} */ (null));

  const left = compare ? (versions.find((v) => v.id === compare[0]) ?? null) : null;
  const right = compare ? (versions.find((v) => v.id === compare[1]) ?? null) : null;

  return (
    <section
      aria-labelledby="allocation-history-heading"
      className="flex flex-col gap-3 rounded-(--radius-card) bg-surface p-4 shadow-(--shadow-card) md:p-5"
    >
      <div className="flex items-center gap-2">
        <HistoryIcon className="size-4 text-text-muted" aria-hidden="true" />
        <h2 id="allocation-history-heading" className="text-base font-semibold text-text">
          History
        </h2>
      </div>

      <ol className="flex flex-col divide-y divide-border">
        {versions.map((version) => {
          const kind = versionKind(version);
          return (
            <li key={version.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2.5">
              <div className="min-w-0">
                <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-text">
                  v{version.version}
                  <Badge variant={kind.key === "applied" ? "default" : kind.key === "current" ? "attention" : "outline"}>
                    <kind.Icon aria-hidden="true" />
                    {kind.label}
                  </Badge>
                  <span className="text-xs font-normal text-text-muted">
                    {version.lines.length} line{version.lines.length === 1 ? "" : "s"}
                  </span>
                </p>
                {/* Local dates. The timestamps are UTC, and the first ten
                    characters of one are the UTC date — in Sydney, yesterday
                    for anything done before mid-morning. */}
                <p className="text-xs text-text-muted">
                  {version.createdByName ?? "Seeded"} · {formatIsoDate(localIsoDate(version.createdAt), locale)}
                  {version.activatedAt ? ` · applied ${formatIsoDate(localIsoDate(version.activatedAt), locale)}` : ""}
                  {version.discardedAt ? ` · discarded ${formatIsoDate(localIsoDate(version.discardedAt), locale)}` : ""}
                  {version.note ? ` · ${version.note}` : ""}
                </p>
              </div>
              {/* `ml-auto`: when the row wraps on a phone, the actions keep to
                  the right edge they sit on everywhere else. */}
              <div className="ml-auto flex items-center gap-2">
                {version.applied ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-expanded={amountsFor === version.id}
                    onClick={() => setAmountsFor((open) => (open === version.id ? null : version.id))}
                  >
                    Amounts
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    const other = versions.find((v) => v.id !== version.id);
                    setCompare(other ? [version.id, other.id] : null);
                  }}
                >
                  Compare
                </Button>
                {version.status !== "draft" ? (
                  <Button size="sm" variant="outline" disabled={loading} onClick={() => onLoad(version)}>
                    <RotateCcwIcon />
                    {kind.key === "discarded" ? "Restore" : "Load"}
                  </Button>
                ) : null}
              </div>
              {version.applied && amountsFor === version.id ? <AppliedAmounts snapshot={version.applied} /> : null}
            </li>
          );
        })}
      </ol>

      {left && right ? (
        <div className="flex flex-col gap-2 rounded-lg bg-surface-muted p-3">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <Select value={left.id} onValueChange={(v) => setCompare([v, right.id])}>
              <SelectTrigger className="h-8 w-28" aria-label="Compare from">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {versions.map((v) => (
                  <SelectItem key={v.id} value={v.id}>
                    v{v.version}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <span className="text-text-muted">with</span>
            <Select value={right.id} onValueChange={(v) => setCompare([left.id, v])}>
              <SelectTrigger className="h-8 w-28" aria-label="Compare to">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {versions.map((v) => (
                  <SelectItem key={v.id} value={v.id}>
                    v{v.version}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button size="sm" variant="ghost" onClick={() => setCompare(null)}>
              <XIcon />
              Close
            </Button>
          </div>
          <VersionDiff left={left} right={right} accounts={accounts} />
        </div>
      ) : null}
    </section>
  );
}
