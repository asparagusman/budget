import { OCCURRENCES_PER_YEAR } from "@budget/engine";

// apps/web never imports @budget/schema — that would pull drizzle-orm into
// the client bundle — so the account_type enum's values are intentionally
// duplicated here rather than derived. Keep this list in sync with
// packages/schema/src/tables/accounts.js.
export const ACCOUNT_TYPES = /** @type {const} */ (["transaction", "savings", "investment", "external"]);

/** @type {Record<(typeof ACCOUNT_TYPES)[number], string>} */
export const ACCOUNT_TYPE_LABELS = {
  transaction: "Transaction",
  savings: "Savings",
  investment: "Investment",
  external: "External",
};

// Cadence values come straight from @budget/engine (a legitimate runtime
// dependency, unlike @budget/schema) rather than being duplicated — this
// object's keys are packages/engine/src/cadence.js's `Cadence` union.
export const CADENCES = /** @type {(import("@budget/engine").Cadence)[]} */ (Object.keys(OCCURRENCES_PER_YEAR));

/** @type {Record<import("@budget/engine").Cadence, string>} */
export const CADENCE_LABELS = {
  weekly: "Weekly",
  fortnightly: "Fortnightly",
  monthly: "Monthly",
  every_2_months: "Every 2 months",
  quarterly: "Quarterly",
  every_6_months: "Every 6 months",
  yearly: "Yearly",
};

// The noun for ONE period of each cadence — "per fortnight", not "per
// fortnightly". Spelled out rather than derived from CADENCE_LABELS: "every 2
// months" has no singular a suffix rule would find, and a duration in the
// wrong unit is the exact mistake that made the source spreadsheet understate
// every emergency-fund timeline by half (phases/09-goals-projections.md
// "/goals").
/** @type {Record<import("@budget/engine").Cadence, [string, string]>} */
export const CADENCE_PERIOD_NOUNS = {
  weekly: ["week", "weeks"],
  fortnightly: ["fortnight", "fortnights"],
  monthly: ["month", "months"],
  every_2_months: ["two-month period", "two-month periods"],
  quarterly: ["quarter", "quarters"],
  every_6_months: ["half-year", "half-years"],
  yearly: ["year", "years"],
};

// `@budget/schema` isn't a dependency here either (same reasoning as
// ACCOUNT_TYPES above) — kept in sync by hand with
// packages/schema/src/tables/bills.js's `amountModel` enum.
export const AMOUNT_MODELS = /** @type {const} */ (["flat", "seasonal", "rolling_average", "escalating"]);

/** @type {Record<(typeof AMOUNT_MODELS)[number], string>} */
export const AMOUNT_MODEL_LABELS = {
  flat: "Flat",
  seasonal: "Seasonal",
  rolling_average: "Rolling average",
  escalating: "Escalating",
};

export const MONTH_LABELS = /** @type {const} */ ([
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
]);
