import { diffAllocations } from "@budget/engine";
import { BANK_RECORD_KEY, bankRecordSchema, settings } from "@budget/schema";
import { eq } from "drizzle-orm";
import { todayIso } from "./dates.js";

/** @import { AllocationResult, Cadence, Cents, IsoDate, Transfer } from "@budget/engine" */
/** @import { BankRecord } from "@budget/schema" */

// The bank record is what the household last told the bank: one for the whole
// household, kept as a settings row rather than on a plan or a version. A
// version stores rules, and every figure they resolve to moves when a bill
// does; the bank doesn't. So "what the bank is doing" is read back from here and
// never recomputed, and the only way to change it is to say so (applying or
// using a plan, or "Set at the bank").

/**
 * The record, or null when none has been written or the stored JSON doesn't
 * parse. An unparseable row reads as "not recorded" for the same reason a bad
 * applied snapshot does: a guess passed off as a record is worse than none.
 *
 * @param {import("@budget/schema").Db | import("@budget/schema").Tx} db
 * @returns {Promise<BankRecord | null>}
 */
export async function readBankRecord(db) {
  const row = await db.query.settings.findFirst({ where: (s, { eq: eqCol }) => eqCol(s.key, BANK_RECORD_KEY) });
  if (!row) return null;
  const parsed = bankRecordSchema.safeParse(row.value);
  return parsed.success ? parsed.data : null;
}

/**
 * What the bank holds on `on`: the record once it has started, until then what
 * was there before it, or null when the household never said.
 *
 * @param {BankRecord | null} record
 * @param {IsoDate} on
 * @returns {BankRecord | null}
 */
export function bankRecordOn(record, on) {
  if (!record) return null;
  const { before, ...amounts } = record;
  if (amounts.from <= on) return amounts;
  return before && before.from <= on ? { version: 1, ...before } : null;
}

/**
 * Records what the household told the bank. Amounts that start later are kept
 * beside what the bank has now, and telling the bank about now leaves what is
 * already set to start later alone: each is its own standing order at the bank,
 * and neither statement is about the other.
 *
 * @param {import("@budget/schema").Db | import("@budget/schema").Tx} tx
 * @param {BankRecord} record
 */
export async function writeBankRecord(tx, record) {
  const today = todayIso();
  const held = await readBankRecord(tx);
  const { before: _, ...amounts } = record;
  const { version: __, ...current } = bankRecordOn(held, today) ?? { version: 1, from: null };
  const value = bankRecordSchema.parse(
    amounts.from > today
      ? { ...amounts, before: current.from === null ? null : current }
      : held && held.from > today
        ? { ...held, before: { ...amounts, version: undefined } }
        : amounts,
  );
  const existing = await tx.query.settings.findFirst({ where: (s, { eq: eqCol }) => eqCol(s.key, BANK_RECORD_KEY) });
  if (existing) {
    await tx.update(settings).set({ value, updatedAt: new Date() }).where(eq(settings.key, BANK_RECORD_KEY));
  } else {
    await tx.insert(settings).values({ key: BANK_RECORD_KEY, value });
  }
}

/**
 * The record's transfers in the engine's own `AllocationResult` shape, so the
 * comparison is `diffAllocations` rather than a subtraction written here.
 * `diffAllocations` reads `transfers` and nothing else, so the rest of `live`
 * rides along untouched.
 *
 * @param {BankRecord["snapshot"]} snapshot
 * @param {AllocationResult} live
 * @returns {AllocationResult}
 */
export function snapshotAsResult(snapshot, live) {
  /** @type {Transfer[]} */
  const transfers = snapshot.transfers.map((t) => ({
    accountId: t.accountId,
    perMonthCents: t.perMonthCents,
    perPayCents: t.perPayCents,
    lineIds: [],
    isNoOp: t.isNoOp,
  }));
  return { ...live, transfers };
}

/**
 * @typedef {{
 *   accountId: string,
 *   accountName: string,
 *   fromPerPayCents: Cents | null,
 *   toPerPayCents: Cents | null,
 *   deltaPerPayCents: Cents | null,
 * }} BankChange
 *
 * @typedef {{
 *   status: "recorded" | "not_recorded" | "cadence_changed" | "set_ahead",
 *   recordedOn: IsoDate | null,
 *   from: IsoDate | null,
 *   aheadFrom: IsoDate | null,
 *   payCadence: Cadence,
 *   recordedPayCadence: Cadence | null,
 *   changes: BankChange[],
 * }} BankComparison
 *
 * - `recordedOn` — the day the record was made; `from` — the day it takes (or
 *   took) effect at the bank.
 * - `aheadFrom` — the day other amounts already set at the bank start, when
 *   that is after `on`.
 * - `payCadence` — the cadence `live` is in; `recordedPayCadence` the record's.
 * - `changes` — one row per standing order that would need editing. With
 *   `cadence_changed` both figures are given and `deltaPerPayCents` is null:
 *   the two aren't in the same unit, so there is nothing true to subtract.
 */

/**
 * The live result beside the record.
 *
 * - `not_recorded` — no record: nothing to compare against, no changes.
 * - `set_ahead` — the only record starts after `on`: what the bank has until
 *   then was never recorded, so there is nothing to compare.
 * - `cadence_changed` — the record is in another pay cadence from `live`.
 * - `recorded` — same cadence; `changes` is the per-destination difference.
 *
 * Zero deltas are left out, and so is money that stays in the landing account on
 * both sides: nothing at the bank sends it anywhere.
 *
 * @param {{
 *   record: BankRecord | null,
 *   live: AllocationResult,
 *   payCadence: Cadence,
 *   on: IsoDate,
 *   nameOf: (accountId: string) => string | null | undefined,
 * }} args
 * @returns {BankComparison}
 */
export function compareWithBank({ record, live, payCadence, on, nameOf }) {
  if (!record) {
    return {
      status: "not_recorded",
      recordedOn: null,
      from: null,
      aheadFrom: null,
      payCadence,
      recordedPayCadence: null,
      changes: [],
    };
  }

  const aheadFrom = record.from > on ? record.from : null;
  const held = bankRecordOn(record, on);
  const { snapshot, from } = held ?? record;
  const base = {
    recordedOn: snapshot.appliedOn,
    from,
    aheadFrom,
    payCadence,
    recordedPayCadence: snapshot.payCadence,
  };
  if (!held) return { status: "set_ahead", ...base, changes: [] };

  const recordedTransfers = new Map(snapshot.transfers.map((t) => [t.accountId, t]));
  const liveTransfers = new Map(live.transfers.map((t) => [t.accountId, t]));
  const cadenceChanged = snapshot.payCadence !== payCadence;

  /** @type {BankChange[]} */
  const changes = [];
  for (const delta of diffAllocations(snapshotAsResult(snapshot, live), live)) {
    const before = recordedTransfers.get(delta.accountId);
    const after = liveTransfers.get(delta.accountId);
    const staysBefore = !before || before.isNoOp;
    const staysAfter = !after || after.isNoOp;
    if (staysBefore && staysAfter) continue;

    if (!cadenceChanged && delta.deltaPerPayCents === 0) continue;
    changes.push({
      accountId: delta.accountId,
      accountName: nameOf(delta.accountId) ?? before?.accountName ?? "",
      fromPerPayCents: delta.fromPerPayCents,
      toPerPayCents: delta.toPerPayCents,
      deltaPerPayCents: cadenceChanged ? null : delta.deltaPerPayCents,
    });
  }

  return { status: cadenceChanged ? "cadence_changed" : "recorded", ...base, changes };
}
