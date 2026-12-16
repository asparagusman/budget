// Types only. The shapes `/allocation` reads, as the API sends them
// (apps/api/src/routes/allocation*.js). Kept in one place so the files in this
// folder share them.

/** @import { AllocationResult, Basis, Cadence, Cents, TransferDelta } from "@budget/engine" */
/** @import { Plan, BankComparison } from "@/lib/plans.js" */

/** @typedef {{ id: string, name: string, sortOrder: number, isIncomeLanding: boolean, isSpending: boolean }} Account */

/** @typedef {{ id: string, name: string }} VariantRef */

/**
 * @typedef {{
 *   id: string, versionId: string, stage: number, label: string, basis: Basis,
 *   value: number | null, goalPct: number | null, accountId: string, sortOrder: number,
 * }} ServerLine
 */

/**
 * What the standing transfers were set to when a version was applied — the
 * amounts at the bank. Recorded once and never recomputed.
 *
 * @typedef {{
 *   version: 1, payCadence: Cadence, hasPrimaryPaySchedule: boolean,
 *   computedOn: string, appliedOn: string, grossPerMonthCents: Cents,
 *   transfers: { accountId: string, accountName: string, perPayCents: Cents, perMonthCents: Cents, isNoOp: boolean }[],
 * }} AppliedSnapshot
 */

/**
 * One version of a plan. Middle lines only; no stage goals.
 *
 * @typedef {{
 *   id: string, planId: string, version: number, status: "draft" | "active" | "archived",
 *   basedOnVersionId: string | null, note: string | null, createdBy: string | null,
 *   createdByName: string | null, createdAt: string, activatedAt: string | null,
 *   discardedAt: string | null, revision: number,
 *   lines: ServerLine[], applied: AppliedSnapshot | null,
 * }} Version
 */

/**
 * The preview's "Current": the amounts the household last told the bank
 * (`source: "applied"`), or — when there are none to compare, `reason` says why
 * — today's figures for what is in force.
 *
 * @typedef {{
 *   source: "applied" | "recomputed",
 *   reason: "not_recorded" | "cadence_changed" | null,
 *   applied: AppliedSnapshot | null,
 *   transfers: { accountId: string, accountName: string | null, perPayCents: Cents, perMonthCents: Cents, isNoOp: boolean }[],
 *   drift: TransferDelta[] | null,
 * }} CurrentTransfers
 */

/**
 * @typedef {{
 *   on: string, payCadence: Cadence, hasPrimaryPaySchedule: boolean,
 *   grossPerMonthCents: Cents, grossPerPayCents: Cents,
 *   fixedTotalPerMonthCents: Cents, variableEssentialsPerMonthCents: Cents,
 *   variableNonEssentialPerMonthCents: Cents,
 *   incomeLandingAccountId: string | null, spendingAccountId: string | null,
 *   costsGoalPct: number | null, leftoverGoalPct: number | null,
 *   leftoverSplits: { label: string, share: number }[],
 *   variantId: string | null, resolvedVariantId: string | null,
 * }} AllocationInputs
 */

/** @typedef {{ code: string, message: string }} Warning */

/**
 * What is in force today, on today's income: the plan, its composed lines and
 * the result.
 *
 * @typedef {{
 *   on: string, plan: { id: string, name: string }, variant: { id: string, name: string | null },
 *   inputs: AllocationInputs,
 *   lines: { id: string, stage: number, label: string, basis: Basis, value: number | null, goalPct: number | null, accountId: string }[],
 *   result: AllocationResult,
 * }} NowInForce
 */

/**
 * @typedef {{
 *   plan: { id: string, name: string, incomeVariantId: string, incomeVariantName: string | null, isInUse: boolean },
 *   variant: { id: string, name: string | null },
 *   inputs: AllocationInputs,
 *   active: { version: Version, result: AllocationResult } | null,
 *   draft: { version: Version, result: AllocationResult } | null,
 *   current: CurrentTransfers | null,
 *   diff: TransferDelta[] | null,
 *   now: NowInForce | null,
 *   warnings: Warning[],
 * }} Preview
 */

export {};
