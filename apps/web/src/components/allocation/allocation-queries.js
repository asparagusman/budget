import { queryOptions } from "@tanstack/react-query";
import { api } from "@/lib/api.js";
import { ApiError, apiErrorFrom, readApiError } from "@/lib/api-error.js";

/** @import { Version, Preview } from "./allocation-types.js" */

/**
 * The preview for one plan on one income and date.
 *
 * `variantId` is the income previewed when it isn't the plan's own (null
 * otherwise, and then not sent). `today` is the browser's day: what is in force
 * now, and which variant is running, are counted from it, and the server's own
 * clock can sit in another zone.
 *
 * Every part of the key is something the answer depends on, so a plan, an
 * income or a date that isn't the one on screen is never read back from here.
 *
 * @param {{ planId: string, on: string, variantId: string | null, today: string }} args
 */
export function previewQueryOptions({ planId, on, variantId, today }) {
  return queryOptions({
    queryKey: ["allocation-preview", planId, on, variantId, today],
    queryFn: async () => {
      const res = await api.allocation.preview.$get({
        query: { planId, on, today, ...(variantId ? { variantId } : {}) },
      });
      // With its code: "no income-landing account yet" is a setup step with a
      // place to go and fix it, not a failure to retry.
      if (!res.ok) throw await apiErrorFrom(res);
      return /** @type {Preview} */ (/** @type {unknown} */ (await res.json()));
    },
    retry: false,
  });
}

/** @param {string} planId */
export function versionsQueryOptions(planId) {
  return queryOptions({
    queryKey: ["allocation-versions", planId],
    queryFn: async () => {
      const res = await api["allocation-plans"][":id"].versions.$get({ param: { id: planId } });
      if (!res.ok) throw new Error(await readApiError(res));
      return /** @type {Version[]} */ (/** @type {unknown} */ ((await res.json()).versions));
    },
  });
}

/**
 * Said when a save is refused because another device saved first. Carries the
 * server's copy, which the 409 body includes, so "Keep mine" can resend from
 * its revision and "Use theirs" can load it.
 */
export class DraftChangedError extends ApiError {
  /** @param {string} message @param {Version} version */
  constructor(message, version) {
    super(message, { status: 409, code: "draft_changed" });
    this.version = version;
  }
}

/**
 * An error response, as an `ApiError`, or as a `DraftChangedError` when it is
 * the 409 that carries the other device's version.
 *
 * @param {Response} res
 */
export async function saveErrorFrom(res) {
  if (res.status === 409) {
    try {
      const body = await res.clone().json();
      if (body?.error?.code === "draft_changed" && body.version) {
        return new DraftChangedError(body.error.message ?? "This plan was changed on another device.", body.version);
      }
    } catch {
      // Not the body we expected; the plain error below says what it can.
    }
  }
  return await apiErrorFrom(res);
}

/**
 * Everything that reads a plan or what it divides, after something changed it.
 * Prefix keys, so every date, income and cadence of each is refreshed:
 * allocation-plans and -preview and -versions are this screen's; the dashboard
 * (what's in force, what to change at the bank), goals and projections
 * (contributions come from the plan in use), house and settings read it too.
 *
 * @param {import("@tanstack/react-query").QueryClient} queryClient
 * @param {{ scope?: "plan" | "everything" }} [options] `plan` is an edit that
 *   changes nothing in force (a draft saved, a plan renamed); `everything` is
 *   anything that can move a transfer.
 */
export function invalidateAllocation(queryClient, { scope = "everything" } = {}) {
  const keys = ["allocation-plans", "allocation-preview", "allocation-versions"];
  if (scope === "everything") keys.push("dashboard", "goals", "projections", "net-worth", "house", "settings");
  return Promise.all(keys.map((key) => queryClient.invalidateQueries({ queryKey: [key] })));
}
