import { z } from "zod";
import { cadence } from "../tables/pay-schedules.js";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD.");

const allocationPlanFields = {
  name: z.string().trim().min(1, "Name is required").max(160),
  incomeVariantId: z.string().uuid(),
};

// PATCH /allocation-plans/:id — all fields optional so a caller can send
// just one. Changing `incomeVariantId` is legitimate (the operator renamed
// or reorganised their variants) and never rewrites a version's own numbers.
export const updateAllocationPlanSchema = z
  .object(allocationPlanFields)
  .partial()
  .refine((value) => Object.keys(value).length > 0, {
    message: "At least one field is required.",
  });

/** @typedef {z.infer<typeof updateAllocationPlanSchema>} UpdateAllocationPlanInput */

// `value`'s meaning depends on `basis` (percentage / cents per month /
// weight) — see packages/schema/src/tables/allocation.js. Which bases
// require it and which forbid it is a semantic rule rather than a shape
// rule, so it lives in apps/api/src/lib/allocation.js's `basisValueError`,
// the same split as bills' `amountModelFieldError`. `max` keeps a value
// inside numeric(12,4); negatives are rejected outright — an allocation line
// that takes money back out of a destination is not a thing this app models.
//
// A plan stores its middle section only, so there is no `stage` and the two
// `from_*` bases are not accepted: costs and leftover are built on every
// compute. `sweep` stays only so a plan that already holds one still saves.
const allocationLineFields = {
  label: z.string().trim().min(1, "Label is required").max(160),
  basis: z.enum(["pct_of_gross", "pct_of_remaining", "fixed_amount", "sweep"]),
  value: z.number().min(0).max(99_999_999).nullable(),
  goalPct: z.number().min(0).max(100).nullable().optional(),
  accountId: z.string().uuid(),
  sortOrder: z.number().int().default(0),
};

export const allocationLineSchema = z.object(allocationLineFields);

// `lines` and `copyFromPlanId` are the two ways to start a plan with
// something in it; with neither the plan opens empty. They are not on the
// PATCH schema: a plan's lines change through its draft.
export const createAllocationPlanSchema = z.object({
  ...allocationPlanFields,
  copyFromPlanId: z.string().uuid().optional(),
  lines: z.array(allocationLineSchema).max(200).optional(),
});

// PUT /allocation-versions/:id/lines — a bulk replace of one draft's lines,
// never a per-line PATCH. The editor holds the whole draft in memory and
// autosaves it, and a partial write would let a reorder land half-applied.
export const replaceAllocationLinesSchema = z.object({
  lines: z.array(allocationLineSchema).max(200),
  // The `revision` the save started from. Different from the stored one means
  // another device saved since, and the API answers 409 `draft_changed`.
  // Required: only a tab still open from before this existed leaves it out, and
  // that tab would overwrite whatever it can't see.
  baseRevision: z
    .number({ error: "This page is out of date. Reload it, then make the change again." })
    .int()
    .min(0),
});

// POST /allocation-plans/:id/stash — lines one device is giving up for another
// device's copy, kept in the plan's history instead of being dropped.
export const stashAllocationLinesSchema = z.object({
  lines: z.array(allocationLineSchema).max(200),
});

/** @typedef {z.infer<typeof createAllocationPlanSchema>} CreateAllocationPlanInput */

/** @typedef {z.infer<typeof replaceAllocationLinesSchema>} ReplaceAllocationLinesInput */

/** @typedef {z.infer<typeof replaceAllocationLinesSchema>["lines"][number]} AllocationLineInput */

// POST /allocation-plans/:id/draft/apply — the note is the operator's own
// "why", stored on the version that becomes active. `on` is the date the
// preview being applied was computed for (the screen can preview a future
// cycle); the transfer amounts recorded at apply are resolved for that date.
// Optional, and defaulted to today in the handler — a schema-level default
// would freeze the date at module load.
export const applyAllocationDraftSchema = z.object({
  note: z.string().trim().max(2000).nullable().optional(),
  on: isoDate.optional(),
});

/** @typedef {z.infer<typeof applyAllocationDraftSchema>} ApplyAllocationDraftInput */

// The standing-transfer amounts stored on a version when it is applied
// (`allocation_versions.applied_snapshot`, see tables/allocation.js for why
// it is jsonb). jsonb has no shape of its own in the database, so every read
// parses it through this — a row that does not match reads as "not recorded"
// rather than handing an unchecked blob to code that types money into a
// sentence.
export const appliedTransferSchema = z.object({
  accountId: z.string().uuid(),
  // The account's name on the day it was applied, copied rather than joined:
  // a record of what the bank was told must not change when an account is
  // renamed or archived afterwards.
  accountName: z.string(),
  perPayCents: z.number().int(),
  perMonthCents: z.number().int(),
  // The income-landing account's "transfer" — money that stays where it
  // landed, so never a standing order to edit.
  isNoOp: z.boolean(),
});

export const appliedSnapshotSchema = z.object({
  // Bumped if the shape ever changes, so an old row can be told apart from a
  // malformed one.
  version: z.literal(1),
  // The cadence `perPayCents` is in. A later change of the primary schedule's
  // cadence is NOT converted across — the figures were typed into the bank at
  // this cadence, and the plan needs re-applying to say what they are now.
  payCadence: z.enum(cadence.enumValues),
  // False when no primary pay schedule existed at apply, so `payCadence` was
  // the monthly fallback rather than a real pay cycle.
  hasPrimaryPaySchedule: z.boolean(),
  // The date the amounts were resolved for (the preview's `on`).
  computedOn: isoDate,
  // The server's calendar day when the operator pressed Apply.
  appliedOn: isoDate,
  grossPerMonthCents: z.number().int(),
  transfers: z.array(appliedTransferSchema),
});

/** @typedef {z.infer<typeof appliedTransferSchema>} AppliedTransfer */
/** @typedef {z.infer<typeof appliedSnapshotSchema>} AppliedSnapshot */

// GET /allocation/compute — `on` is optional and defaults to today in the
// handler (a schema-level default would freeze the date at module load).
// It lets the operator preview against a future date, so a plan can be
// checked against the income variant that will be active then rather than
// the one active today.
export const allocationComputeQuerySchema = z.object({
  versionId: z.string().uuid(),
  on: isoDate.optional(),
});

/** @typedef {z.infer<typeof allocationComputeQuerySchema>} AllocationComputeQuery */

// `variantId` previews the plan on another variant's income and payday.
export const allocationPreviewQuerySchema = z.object({
  planId: z.string().uuid(),
  on: isoDate.optional(),
  variantId: z.string().uuid().optional(),
  // The browser's own calendar day, for what is in force now. The server's
  // clock can sit in another zone, and on a payday morning it would still say
  // the variant that ended yesterday.
  today: isoDate.optional(),
});

/** @typedef {z.infer<typeof allocationPreviewQuerySchema>} AllocationPreviewQuery */

export const allocationPlansQuerySchema = z.object({
  on: isoDate.optional(),
});

/** @typedef {z.infer<typeof allocationPlansQuerySchema>} AllocationPlansQuery */

// POST /allocation/bank — records what the bank is now set to. `on` defaults
// to today in the handler.
export const recordBankTransfersSchema = z.object({
  on: isoDate.optional(),
});

/** @typedef {z.infer<typeof recordBankTransfersSchema>} RecordBankTransfersInput */

// The settings key holding what the household last told the bank, one for
// the whole household rather than one per plan. Dashboard drift and the
// "Transfers to change" list compare the live figures against it.
export const BANK_RECORD_KEY = "bankTransfers";

// `from` is the day the amounts took (or take) effect at the bank. A record made
// ahead of a payday starts later than today, and until it does the bank still
// holds what it held: that is `before`. Without it, saying "set for 6 January"
// would erase what the bank has now, and with it any change still to be made.
// The snapshot is the same shape a version stores at apply.
const bankAmounts = {
  from: isoDate,
  planId: z.string().uuid(),
  versionId: z.string().uuid(),
  snapshot: appliedSnapshotSchema,
};
export const bankRecordSchema = z.object({
  version: z.literal(1),
  ...bankAmounts,
  before: z.object(bankAmounts).nullable().optional(),
});

/** @typedef {z.infer<typeof bankRecordSchema>} BankRecord */
