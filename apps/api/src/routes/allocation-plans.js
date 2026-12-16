import { mustAt, resolveVariant } from "@budget/engine";
import {
  allocationPlans,
  allocationPlansQuerySchema,
  applyAllocationDraftSchema,
  createAllocationPlanSchema,
  stashAllocationLinesSchema,
  updateAllocationPlanSchema,
} from "@budget/schema";
import { zValidator } from "@hono/zod-validator";
import { and, eq, isNull } from "drizzle-orm";
import { Hono } from "hono";
import {
  applyPlan,
  checkLines,
  discardDraft,
  findDraftSeed,
  findVersionByStatus,
  insertDraftVersion,
  loadScheduleEntries,
  serializeVersionById,
  staysInUseOn,
  variantEffect,
  versionsForPlan,
} from "../lib/allocation.js";
import { getUserId } from "../lib/app-env.js";
import { writeAuditLog } from "../lib/audit.js";
import { todayIso } from "../lib/dates.js";
import { handleValidation } from "../lib/validation.js";

/** @import { StoredAllocationVersion } from "../lib/allocation.js" */

/**
 * The summary a plan list needs about one of its versions — enough to render
 * "v3 · active since 14 Mar" without pulling every line of every version.
 *
 * @param {StoredAllocationVersion} version
 */
function versionSummary(version) {
  return {
    id: version.id,
    version: version.version,
    status: version.status,
    note: version.note,
    createdAt: version.createdAt.toISOString(),
    activatedAt: version.activatedAt ? version.activatedAt.toISOString() : null,
  };
}

/**
 * @param {import("@budget/schema").Db} db
 * @param {string} id
 */
async function findPlan(db, id) {
  return (
    (await db.query.allocationPlans.findFirst({ where: (p, { eq: eqCol }) => eqCol(p.id, id) })) ?? null
  );
}

/** @param {string} message */
const notFound = (message) => ({ error: { code: "not_found", message } });

// An archived plan can still be read, but nothing may start from it: a tab left
// open on one would otherwise put it in use and take the live plan out.
const ARCHIVED = notFound("This plan is archived, so it can't be changed or used.");

/**
 * @param {import("@budget/schema").Db} db
 * @param {Awaited<ReturnType<typeof applyPlan>>} applied
 */
async function applyResponse(db, applied) {
  if (!applied) return null;
  return {
    plan: applied.plan,
    version: await serializeVersionById(db, applied.version),
    effect: { running: applied.effect.running, startsOn: applied.effect.startsOn },
  };
}

/**
 * @param {{ db: import("@budget/schema").Db }} deps
 */
export function createAllocationPlansRoutes({ db }) {
  const app = new Hono();

  /**
   * @param {import("hono").Context} c
   * @param {NonNullable<Awaited<ReturnType<typeof applyPlan>>>} applied
   */
  async function auditApplied(c, applied) {
    const actorId = getUserId(c);
    if (applied.appliedDraft) {
      await writeAuditLog(db, {
        actorId,
        action: "allocation_version.apply",
        entityType: "allocation_version",
        entityId: applied.version.id,
        metadata: {
          planId: applied.plan.id,
          version: applied.version.version,
          archivedVersionId: applied.archivedVersionId,
          // The figures that were (or should now be) typed into the bank —
          // the one part of an apply that is money rather than a status flip.
          appliedTransfers: applied.recorded
            ? applied.recorded.transfers.map((t) => ({ accountId: t.accountId, perPayCents: t.perPayCents }))
            : null,
          payCadence: applied.recorded?.payCadence ?? null,
          inUse: applied.plan.isInUse,
        },
      });
    }
    if (applied.becameInUse) {
      await writeAuditLog(db, {
        actorId,
        action: "allocation_plan.use",
        entityType: "allocation_plan",
        entityId: applied.plan.id,
        metadata: {
          incomeVariantId: applied.plan.incomeVariantId,
          running: applied.effect.running,
          startsOn: applied.effect.startsOn,
        },
      });
    }
  }

  return app
    // Every plan with its active and draft version summaries — one request
    // for the plan selector and the "you have unapplied changes" state
    // (phases/08-allocation.md "API"), plus what each plan's variant is doing
    // on `on`: running, starting later, or not scheduled at all.
    .get("/", zValidator("query", allocationPlansQuerySchema, handleValidation), async (c) => {
      const on = c.req.valid("query").on ?? todayIso();

      const [plans, versions, variants, entries] = await Promise.all([
        db.query.allocationPlans.findMany({
          where: (p, { isNull: isNullCol }) => isNullCol(p.archivedAt),
          orderBy: (p, { asc }) => [asc(p.name)],
        }),
        db.query.allocationVersions.findMany(),
        db.query.incomeVariants.findMany(),
        loadScheduleEntries(db),
      ]);

      const variantNameById = new Map(variants.map((v) => [v.id, v.name]));
      const variantOrderById = new Map(variants.map((v) => [v.id, v.sortOrder]));
      const inUseByVariant = new Map(plans.filter((p) => p.isInUse).map((p) => [p.incomeVariantId, p]));

      // Ordered by the income variant's own order first, so the household's
      // usual plan leads and the exception plans follow — the same order they
      // read in on /income. Plans carry no sort order of their own; the
      // variant they divide is the thing being sequenced.
      const ordered = [...plans].sort(
        (a, b) =>
          (variantOrderById.get(a.incomeVariantId) ?? 0) - (variantOrderById.get(b.incomeVariantId) ?? 0) ||
          a.name.localeCompare(b.name),
      );

      // A gap or an overlap resolves to no variant. The one plan in use then
      // still decides the transfers (`resolveActiveAllocation`), so its variant
      // is the one running; with several in use, nothing is.
      const inUseVariantIds = Array.from(inUseByVariant.keys());
      const runningVariantId =
        resolveVariant(entries, on).variantId ?? (inUseVariantIds.length === 1 ? mustAt(inUseVariantIds, 0, "variant") : null);
      const runningInUse = runningVariantId ? (inUseByVariant.get(runningVariantId) ?? null) : null;

      return c.json({
        plans: ordered.map((plan) => {
          const own = versions.filter((v) => v.planId === plan.id);
          const active = own.find((v) => v.status === "active") ?? null;
          const draft = own.find((v) => v.status === "draft") ?? null;
          const effect = variantEffect(entries, plan.incomeVariantId, on, inUseVariantIds);
          const inUsePlan = inUseByVariant.get(plan.incomeVariantId) ?? null;
          return {
            id: plan.id,
            name: plan.name,
            incomeVariantId: plan.incomeVariantId,
            // Archived variants still render a name on a historic plan
            // rather than an empty cell (phases/04-accounts-people.md's same
            // rule for archived accounts).
            incomeVariantName: variantNameById.get(plan.incomeVariantId) ?? null,
            isInUse: plan.isInUse,
            variantRunning: effect.running,
            variantStartsOn: effect.startsOn,
            inUsePlan: inUsePlan ? { id: inUsePlan.id, name: inUsePlan.name } : null,
            activeVersion: active ? versionSummary(active) : null,
            draftVersion: draft ? versionSummary(draft) : null,
            versionCount: own.length,
          };
        }),
        running: runningVariantId
          ? {
              variantId: runningVariantId,
              variantName: variantNameById.get(runningVariantId) ?? null,
              planId: runningInUse?.id ?? null,
            }
          : null,
      });
    })

    // A new plan starts with an open draft rather than an active version, and
    // is never in use: it must not take the place of the plan a variant is
    // running until someone uses it. The draft holds `lines` if given, else
    // the middle lines of `copyFromPlanId` (its draft as it stands, else its
    // applied version, else its newest one), else nothing.
    .post("/", zValidator("json", createAllocationPlanSchema, handleValidation), async (c) => {
      const { name, incomeVariantId, copyFromPlanId, lines } = c.req.valid("json");

      const variant = await db.query.incomeVariants.findFirst({
        where: (v, { eq: eqCol }) => eqCol(v.id, incomeVariantId),
      });
      if (!variant) return c.json(notFound("Income variant not found."), 404);

      /** @type {StoredAllocationVersion | null} */
      let source = null;
      /** @type {string | null} */
      let copiedFrom = null;
      if (!lines && copyFromPlanId) {
        const from = await findPlan(db, copyFromPlanId);
        if (!from) return c.json(notFound("Allocation plan to copy not found."), 404);
        source = (await findVersionByStatus(db, from.id, "draft")) ?? (await findDraftSeed(db, from.id));
        copiedFrom = from.name;
      }

      if (lines) {
        const problem = await checkLines(db, lines);
        if (problem) return c.json({ error: { code: problem.code, message: problem.message } }, problem.status);
      }

      const userId = getUserId(c);
      const { plan, draft } = await db.transaction(async (tx) => {
        const created = await tx.insert(allocationPlans).values({ name, incomeVariantId }).returning();
        const plan = mustAt(created, 0, "created allocation plan");
        const draft = await insertDraftVersion(tx, {
          planId: plan.id,
          source,
          lines,
          createdBy: userId,
          note: copiedFrom ? `Copied from "${copiedFrom}".` : null,
        });
        return { plan, draft };
      });

      await writeAuditLog(db, {
        actorId: userId,
        action: "allocation_plan.create",
        entityType: "allocation_plan",
        entityId: plan.id,
        metadata: { name, incomeVariantId, copyFromPlanId: copyFromPlanId ?? null, lineCount: lines?.length ?? null },
      });

      return c.json({ plan, draft: await serializeVersionById(db, draft) }, 201);
    })

    // Changing the variant moves the plan to another income. It stays in use
    // only if it was and the new variant has none in use already; otherwise it
    // lands not in use, and nothing the new variant runs changes.
    .patch("/:id", zValidator("json", updateAllocationPlanSchema, handleValidation), async (c) => {
      const id = c.req.param("id");
      const data = c.req.valid("json");

      if (data.incomeVariantId) {
        const variant = await db.query.incomeVariants.findFirst({
          where: (v, { eq: eqCol }) => eqCol(v.id, data.incomeVariantId ?? ""),
        });
        if (!variant) return c.json(notFound("Income variant not found."), 404);
      }

      const updated = await db.transaction(async (tx) => {
        const [current] = await tx.select().from(allocationPlans).where(eq(allocationPlans.id, id)).for("update");
        if (!current || current.archivedAt) return null;

        /** @type {Partial<typeof allocationPlans.$inferInsert>} */
        const set = { ...data };
        if (data.incomeVariantId && data.incomeVariantId !== current.incomeVariantId) {
          set.isInUse = await staysInUseOn(tx, current, data.incomeVariantId);
        }
        const rows = await tx.update(allocationPlans).set(set).where(eq(allocationPlans.id, id)).returning();
        return rows[0] ?? null;
      });
      if (!updated) return c.json(notFound("Allocation plan not found."), 404);

      await writeAuditLog(db, {
        actorId: getUserId(c),
        action: "allocation_plan.update",
        entityType: "allocation_plan",
        entityId: id,
        metadata: data,
      });

      return c.json({ plan: updated });
    })

    // Archive, never a hard delete — an applied allocation is the record of
    // what the standing transfers were, and that has to survive the operator
    // tidying up their plan list. An archived plan is no longer in use.
    .delete("/:id", async (c) => {
      const id = c.req.param("id");
      const [archived] = await db
        .update(allocationPlans)
        .set({ archivedAt: new Date(), isInUse: false })
        .where(and(eq(allocationPlans.id, id), isNull(allocationPlans.archivedAt)))
        .returning();
      if (!archived) return c.json(notFound("Allocation plan not found."), 404);

      await writeAuditLog(db, {
        actorId: getUserId(c),
        action: "allocation_plan.archive",
        entityType: "allocation_plan",
        entityId: id,
      });

      return c.json({ ok: true });
    })

    // History, newest first, with each version's lines — the timeline can
    // diff any two versions client-side without a request per version.
    // Discarded versions are included and say so.
    .get("/:id/versions", async (c) => {
      const id = c.req.param("id");
      const plan = await findPlan(db, id);
      if (!plan) return c.json(notFound("Allocation plan not found."), 404);

      const [versions, users] = await Promise.all([versionsForPlan(db, id), db.query.users.findMany()]);
      const nameById = new Map(users.map((u) => [u.id, u.displayName]));

      const withLines = [];
      for (const version of versions) {
        withLines.push(
          await serializeVersionById(db, version, {
            createdByName: version.createdBy ? nameById.get(version.createdBy) ?? null : null,
          }),
        );
      }

      return c.json({ versions: withLines });
    })

    // Idempotent: a draft already open is returned as-is rather than forked.
    // Two people editing the same plan share one draft — this household has
    // two users on one dataset (phases/08-allocation.md "Constraints").
    .post("/:id/draft", async (c) => {
      const id = c.req.param("id");
      const plan = await findPlan(db, id);
      if (!plan) return c.json(notFound("Allocation plan not found."), 404);
      if (plan.archivedAt) return c.json(ARCHIVED, 404);

      const userId = getUserId(c);
      const { draft, created, source } = await db.transaction(async (tx) => {
        // The plan row is the lock two devices opening a draft at once queue on.
        await tx.select({ id: allocationPlans.id }).from(allocationPlans).where(eq(allocationPlans.id, id)).for("update");
        const existing = await findVersionByStatus(tx, id, "draft");
        if (existing) return { draft: existing, created: false, source: null };

        // Copy from the applied version, or — for a plan whose applied version
        // was archived without a replacement, or that was never applied — from
        // the newest one that wasn't thrown away, which is the operator's most
        // recent intent either way. Nothing at all opens empty.
        const source = await findDraftSeed(tx, id);
        const draft = await insertDraftVersion(tx, { planId: id, source, createdBy: userId });
        return { draft, created: true, source };
      });

      if (!created) return c.json({ draft: await serializeVersionById(db, draft), created: false });

      await writeAuditLog(db, {
        actorId: userId,
        action: "allocation_version.draft_create",
        entityType: "allocation_version",
        entityId: draft.id,
        metadata: { planId: id, basedOnVersionId: source?.id ?? null },
      });

      return c.json({ draft: await serializeVersionById(db, draft), created: true }, 201);
    })

    // Discard. An unchanged draft is a copy and is deleted; one with edits is
    // kept in the history, marked discarded, so it can be restored.
    .delete("/:id/draft", async (c) => {
      const id = c.req.param("id");

      const outcome = await db.transaction(async (tx) => {
        await tx.select({ id: allocationPlans.id }).from(allocationPlans).where(eq(allocationPlans.id, id)).for("update");
        const draft = await findVersionByStatus(tx, id, "draft");
        if (!draft) return null;
        return { draft, stashed: await discardDraft(tx, draft) };
      });
      if (!outcome) return c.json(notFound("There are no changes to discard."), 404);

      await writeAuditLog(db, {
        actorId: getUserId(c),
        action: "allocation_version.discard",
        entityType: "allocation_version",
        entityId: outcome.draft.id,
        metadata: { planId: id, version: outcome.draft.version, kept: outcome.stashed !== null },
      });

      return c.json({ ok: true, stashedVersion: outcome.stashed?.version ?? null });
    })

    // "Use theirs": this device's lines make way for the other device's copy.
    // They go into the history as set aside, so the choice can be taken back.
    .post("/:id/stash", zValidator("json", stashAllocationLinesSchema, handleValidation), async (c) => {
      const id = c.req.param("id");
      const { lines } = c.req.valid("json");
      const plan = await findPlan(db, id);
      if (!plan) return c.json(notFound("Allocation plan not found."), 404);

      const problem = await checkLines(db, lines);
      if (problem) return c.json({ error: { code: problem.code, message: problem.message } }, problem.status);

      const stashed = await db.transaction(async (tx) => {
        await tx.select({ id: allocationPlans.id }).from(allocationPlans).where(eq(allocationPlans.id, id)).for("update");
        return insertDraftVersion(tx, {
          planId: id,
          lines,
          createdBy: getUserId(c),
          note: "Set aside for the other device's copy.",
          setAside: true,
        });
      });

      await writeAuditLog(db, {
        actorId: getUserId(c),
        action: "allocation_version.stash",
        entityType: "allocation_version",
        entityId: stashed.id,
        metadata: { planId: id, version: stashed.version },
      });

      return c.json({ stashedVersion: stashed.version }, 201);
    })

    // Use this plan for its variant: apply its draft if it has one, put it in
    // use (clearing the variant's other plan) and, if the variant is running on
    // `on`, record the amounts at the bank. A plan that is not running yet is in
    // use for when it is; nothing at the bank changes until then.
    .post("/:id/use", zValidator("json", applyAllocationDraftSchema, handleValidation), async (c) => {
      const id = c.req.param("id");
      const body = c.req.valid("json");
      const on = body.on ?? todayIso();

      const plan = await findPlan(db, id);
      if (!plan) return c.json(notFound("Allocation plan not found."), 404);
      if (plan.archivedAt) return c.json(ARCHIVED, 404);

      const applied = await applyPlan(db, { plan, on, note: body.note, makeInUse: true });
      if (!applied) {
        return c.json(
          {
            error: {
              code: "nothing_to_use",
              message: "This plan has no lines saved yet — add some, or copy another plan, before using it.",
            },
          },
          400,
        );
      }

      await auditApplied(c, applied);
      return c.json(await applyResponse(db, applied));
    })

    // Apply. Never validates the allocation first: a plan whose leftover is
    // negative is the operator's call to make, and this app does not resolve
    // conflicts on their behalf (phases/README.md "The one rule").
    //
    // Nor does it require the draft to differ from the active version. A
    // draft with no line edits, applied after a bill or an income line moved,
    // is exactly how the operator records the new standing-order amounts —
    // the preview diffs it against what the bank was last told and names the
    // orders to edit (phases/08-allocation.md "Preview panel").
    //
    // Puts the plan in use only if it already is or its variant has none: an
    // edit to a plan that isn't in use must not displace the one that is.
    .post("/:id/draft/apply", zValidator("json", applyAllocationDraftSchema, handleValidation), async (c) => {
      const id = c.req.param("id");
      const body = c.req.valid("json");
      const on = body.on ?? todayIso();

      const plan = await findPlan(db, id);
      if (!plan) return c.json(notFound("Allocation plan not found."), 404);
      if (plan.archivedAt) return c.json(ARCHIVED, 404);
      const draft = await findVersionByStatus(db, id, "draft");
      if (!draft) return c.json(notFound("There are no changes to apply."), 404);

      const applied = await applyPlan(db, { plan, on, note: body.note, makeInUse: "if_free" });
      if (!applied) return c.json(notFound("There are no changes to apply."), 404);

      await auditApplied(c, applied);
      return c.json(await applyResponse(db, applied));
    });

}
