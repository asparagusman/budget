/** @import { Cents } from "@budget/engine" */

/**
 * A setup step's `href` ("/income#pay-schedules") as the path and hash a
 * router `<Link>` takes separately.
 *
 * @param {string} href
 * @returns {{ to: string, hash: string | undefined }}
 */
export function splitHref(href) {
  const at = href.indexOf("#");
  return at === -1 ? { to: href, hash: undefined } : { to: href.slice(0, at), hash: href.slice(at + 1) };
}

// The pure parts of the import screen's two read-outs: what a re-import
// would overwrite, and the transfer reconciliation after a commit.

/**
 * The overwrites a re-import will actually make with the rows as they are
 * ticked now. Each one names the preview rows that cause it (a plan's are its
 * lines), so it drops out the moment none of them is selected — listing a
 * change the operator has already opted out of would be warning about
 * nothing.
 *
 * @template {{ rowKeys: string[] }} T
 * @param {T[]} overwrites
 * @param {ReadonlySet<string>} selected
 * @returns {T[]}
 */
export function visibleOverwrites(overwrites, selected) {
  return overwrites.filter((overwrite) => overwrite.rowKeys.some((key) => selected.has(key)));
}

/**
 * @typedef {{
 *   key: string,
 *   name: string,
 *   sheetLabels: string[],
 *   spreadsheetCents: Cents | null,
 *   importedCents: Cents | null,
 *   isNoOp: boolean,
 * }} TransferRow
 * One account's line in the reconciliation: what the workbook sent it beside
 * what the app now sends it. `null` on a side that has no transfer to this
 * account at all, which is different from a transfer of $0.
 */

/**
 * Lines the workbook's transfer list up against the app's, account by
 * account.
 *
 * They used to be two independent columns — the workbook's labels in its
 * order, the app's accounts in the engine's — so reading one transfer across
 * meant matching names by eye, and an account the import created read as
 * "New account". Now each row is one account: the app's transfers in the
 * engine's order, each with the workbook rows that were mapped to the same
 * account summed beside it, then any workbook row that landed nowhere.
 *
 * @param {{
 *   spreadsheetTransfers: { label: string, amountCents: Cents, accountId: string | null, accountName: string | null }[],
 *   importedTransfers: { accountId: string, accountName: string | null, destinations: string[], perPayCents: Cents, isNoOp: boolean }[],
 * }} plan
 * @returns {TransferRow[]}
 */
export function transferRows(plan) {
  /** @type {Map<string, { label: string, amountCents: Cents, accountName: string | null }[]>} */
  const sheetByAccount = new Map();
  /** @type {TransferRow[]} */
  const unmapped = [];
  for (const [index, transfer] of plan.spreadsheetTransfers.entries()) {
    if (transfer.accountId === null) {
      unmapped.push({
        key: `sheet:${index}`,
        name: transfer.label,
        sheetLabels: [transfer.label],
        spreadsheetCents: transfer.amountCents,
        importedCents: null,
        isNoOp: false,
      });
      continue;
    }
    const list = sheetByAccount.get(transfer.accountId) ?? [];
    list.push(transfer);
    sheetByAccount.set(transfer.accountId, list);
  }

  /** @type {TransferRow[]} */
  const rows = plan.importedTransfers.map((transfer) => {
    const sheet = sheetByAccount.get(transfer.accountId) ?? [];
    sheetByAccount.delete(transfer.accountId);
    return {
      key: transfer.accountId,
      name: transfer.accountName ?? transfer.destinations.join(", "),
      sheetLabels: sheet.map((t) => t.label),
      spreadsheetCents: sheet.length > 0 ? sheet.reduce((sum, t) => sum + t.amountCents, 0) : null,
      importedCents: transfer.perPayCents,
      isNoOp: transfer.isNoOp,
    };
  });

  // Workbook transfers to an account the app sends nothing to.
  for (const [accountId, sheet] of sheetByAccount) {
    rows.push({
      key: accountId,
      name: sheet[0]?.accountName ?? sheet.map((t) => t.label).join(", "),
      sheetLabels: sheet.map((t) => t.label),
      spreadsheetCents: sheet.reduce((sum, t) => sum + t.amountCents, 0),
      importedCents: null,
      isNoOp: false,
    });
  }

  return [...rows, ...unmapped];
}

// What each row of a workbook plan sheet becomes. Only the middle section
// (stage 2, Save, Invest & Give) is stored as plan lines. The cost rows
// (stage 1) and leftover rows (stage 3) are built by the app on every
// calculation, so they are never written; two of them still have one effect
// each, below.

/**
 * @typedef {{
 *   key: string,
 *   stage: number,
 *   basis: string,
 *   value?: number | null,
 *   destinationKey: string | null,
 * }} ReviewPlanLine
 */

/**
 * @param {{ stage: number }} line
 * @returns {boolean} true when the row is imported as a plan line
 */
export function isPlanLine(line) {
  return line.stage === 2;
}

/**
 * The essentials row. Not a plan line, but its destination is the account
 * essentials are sent to, so it picks the spending account when none is set.
 *
 * @param {{ stage: number, basis: string }} line
 */
export function isEssentialsRow(line) {
  return line.stage !== 2 && line.basis === "from_variable_essentials";
}

/**
 * A leftover row the import saves as a leftover split: a share of what's left.
 *
 * @param {{ stage: number, basis: string, value?: number | null }} line
 */
export function isLeftoverSplitRow(line) {
  return line.stage === 3 && line.basis === "pct_of_remaining" && (line.value ?? 0) > 0;
}

/**
 * Splits a sheet's rows by what the import does with them.
 *
 * @template {{ stage: number, basis: string, value?: number | null }} T
 * @param {T[]} lines
 * @returns {{ planLines: T[], essentials: T[], leftoverSplits: T[], ignored: T[] }}
 */
export function groupPlanRows(lines) {
  return {
    planLines: lines.filter(isPlanLine),
    essentials: lines.filter(isEssentialsRow),
    leftoverSplits: lines.filter(isLeftoverSplitRow),
    ignored: lines.filter((l) => !isPlanLine(l) && !isEssentialsRow(l) && !isLeftoverSplitRow(l)),
  };
}

/**
 * The destinations the operator has to map before importing, and the one
 * that is optional. A destination is required only when a ticked plan line
 * (or a ticked balance) sends money there; a destination that only cost or
 * leftover rows use needs nothing. The essentials row's destination is
 * optional: mapping it lets the import set the spending account.
 *
 * @param {{
 *   plans: { lines: ReviewPlanLine[] }[],
 *   balances: { key: string, destinationKey: string }[],
 * }} preview
 * @param {ReadonlySet<string>} selected
 * @returns {{ required: Set<string>, optional: Set<string> }}
 */
export function destinationNeeds(preview, selected) {
  /** @type {Set<string>} */
  const required = new Set();
  /** @type {Set<string>} */
  const optional = new Set();
  for (const plan of preview.plans) {
    for (const line of plan.lines) {
      if (!selected.has(line.key) || !line.destinationKey) continue;
      if (isPlanLine(line)) required.add(line.destinationKey);
      else if (isEssentialsRow(line)) optional.add(line.destinationKey);
    }
  }
  for (const balance of preview.balances) {
    if (selected.has(balance.key)) required.add(balance.destinationKey);
  }
  for (const key of required) optional.delete(key);
  return { required, optional };
}

/**
 * How many ticked rows become records. Cost and leftover rows are ticked so
 * their one effect can happen, but they aren't plan lines and aren't counted.
 *
 * @param {{ plans: { lines: { key: string, stage: number }[] }[] }} preview
 * @param {ReadonlySet<string>} selected
 */
export function importedRowCount(preview, selected) {
  const notPlanLines = new Set(preview.plans.flatMap((p) => p.lines.filter((l) => !isPlanLine(l)).map((l) => l.key)));
  let count = 0;
  for (const key of selected) if (!notPlanLines.has(key)) count++;
  return count;
}
