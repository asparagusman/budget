/**
 * Everything that reads from a schedule, a variant or a payday. One list, because
 * a change to any of them moves all of it: which variant runs when, which
 * plan comes with it, every per-pay figure, the dashboard's transfers, and what
 * each goal is funded by.
 * "pay-schedules" covers its segments key too.
 */
export const INCOME_QUERY_KEYS = [
  "variant-schedule",
  "income-variants",
  "income-resolve",
  "pay-schedules",
  "allocation-plans",
  "allocation-preview",
  "dashboard",
  "goals",
  "projections",
  "house",
];

/**
 * Returned as one promise, so a mutation can hand it back from `onSuccess` and
 * not settle until fresh data is in.
 *
 * @param {{ invalidateQueries: (filters: { queryKey: string[] }) => Promise<unknown> }} queryClient
 */
export function invalidateIncomeData(queryClient) {
  return Promise.all(INCOME_QUERY_KEYS.map((key) => queryClient.invalidateQueries({ queryKey: [key] })));
}
