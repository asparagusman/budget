import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api } from "@/lib/api.js";
import { readApiError } from "@/lib/api-error.js";
import { invalidateAllocation } from "./allocation-queries.js";

/** @import { Preview, Version } from "./allocation-types.js" */
/** @import { Plan } from "@/lib/plans.js" */

/**
 * @template T
 * @param {Response} res
 * @returns {Promise<T>}
 */
async function json(res) {
  if (!res.ok) throw new Error(await readApiError(res));
  return /** @type {T} */ (/** @type {unknown} */ (await res.json()));
}

/**
 * Everything that changes a plan or what it divides, other than typing lines
 * (that is `useDraftEditor`). Each one refreshes what depends on it: the plans
 * and previews and versions here, and the dashboard, goals, projections, house
 * and settings when it can move a transfer.
 *
 * Callers add their own success and error handling through `mutateAsync`.
 */
export function usePlanActions() {
  const queryClient = useQueryClient();

  // Use a plan (applying its open changes first) or apply the open changes to
  // a plan already in use. `on` is always the browser's today: that is the day
  // the amounts at the bank are recorded for, whatever is being previewed.
  const applyPlan = useMutation({
    mutationFn: async (
      /** @type {{ kind: "use" | "apply", planId: string, today: string, note: string | null }} */ args,
    ) => {
      const body = { param: { id: args.planId }, json: { on: args.today, note: args.note } };
      const res =
        args.kind === "use"
          ? await api["allocation-plans"][":id"].use.$post(body)
          : await api["allocation-plans"][":id"].draft.apply.$post(body);
      return json(res).then(
        (r) =>
          /** @type {{ plan: Plan, version: Version, effect: { running: boolean, startsOn: string | null } }} */ (
            /** @type {unknown} */ (r)
          ),
      );
    },
    onSuccess: () => invalidateAllocation(queryClient),
  });

  const discardChanges = useMutation({
    mutationFn: async (/** @type {string} */ planId) =>
      json(await api["allocation-plans"][":id"].draft.$delete({ param: { id: planId } })).then(
        (r) => /** @type {{ ok: true, stashedVersion: number | null }} */ (/** @type {unknown} */ (r)),
      ),
    onSuccess: () => invalidateAllocation(queryClient),
  });

  const archivePlan = useMutation({
    mutationFn: async (/** @type {string} */ planId) =>
      json(await api["allocation-plans"][":id"].$delete({ param: { id: planId } })),
    onSuccess: () => invalidateAllocation(queryClient),
  });

  const updatePlan = useMutation({
    mutationFn: async (
      /** @type {{ planId: string, patch: { name?: string, incomeVariantId?: string } }} */ args,
    ) => json(await api["allocation-plans"][":id"].$patch({ param: { id: args.planId }, json: args.patch })),
    onSuccess: () => invalidateAllocation(queryClient),
  });

  const createPlan = useMutation({
    mutationFn: async (
      /** @type {{
       *   name: string, incomeVariantId: string, copyFromPlanId?: string,
       *   lines?: { label: string, basis: "pct_of_gross" | "pct_of_remaining" | "fixed_amount" | "sweep", value: number | null, goalPct: number | null, accountId: string, sortOrder: number }[],
       * }} */ body,
    ) =>
      json(await api["allocation-plans"].$post({ json: body })).then(
        (r) => /** @type {{ plan: Plan, draft: Version }} */ (/** @type {unknown} */ (r)),
      ),
    // Not resolved until the plans have been read again, so a caller that
    // navigates to the new plan next finds it in the list.
    onSuccess: () => invalidateAllocation(queryClient, { scope: "plan" }),
  });

  // Load or Restore: seeds a new draft from an old version. An open draft is
  // kept in the history first, and `stashedVersion` says which.
  const loadVersion = useMutation({
    mutationFn: async (/** @type {string} */ versionId) =>
      json(await api["allocation-versions"][":id"].revert.$post({ param: { id: versionId } })).then(
        (r) => /** @type {{ draft: Version, stashedVersion: number | null }} */ (/** @type {unknown} */ (r)),
      ),
    onSuccess: () => invalidateAllocation(queryClient, { scope: "plan" }),
  });

  // The household's goals and splits. The previews carry them in `inputs`, so
  // they are patched in at once and the figures move as the goal is typed, then
  // read again.
  const saveSettings = useMutation({
    mutationFn: async (
      /** @type {{ costsGoalPct?: number | null, leftoverGoalPct?: number | null, leftoverSplits?: { label: string, share: number }[] }} */ patch,
    ) => json(await api.settings.$patch({ json: patch })),
    onMutate: (patch) => {
      queryClient.setQueriesData({ queryKey: ["allocation-preview"] }, (/** @type {Preview | undefined} */ old) =>
        old ? { ...old, inputs: { ...old.inputs, ...patch } } : old,
      );
    },
    // The figures go back to what is saved when the previews are read again.
    onError: (err) => toast.error(`Couldn't save that: ${err.message}`),
    onSettled: () => invalidateAllocation(queryClient),
  });

  return { applyPlan, discardChanges, archivePlan, updatePlan, createPlan, loadVersion, saveSettings };
}
