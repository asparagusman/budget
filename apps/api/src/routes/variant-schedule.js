import { mustAt, planScheduleAdd, planScheduleMove, planScheduleRemove } from "@budget/engine";
import { createVariantScheduleSchema, updateVariantScheduleSchema, variantSchedule } from "@budget/schema";
import { zValidator } from "@hono/zod-validator";
import { eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { getUserId } from "../lib/app-env.js";
import { writeAuditLog } from "../lib/audit.js";
import { loadDateFormatter } from "../lib/income.js";
import { handleValidation } from "../lib/validation.js";

/** @import { Db } from "@budget/schema" */
/** @import { IsoDate, ScheduleConflict, SchedulePlan } from "@budget/engine" */

/** @typedef {typeof variantSchedule.$inferSelect} ScheduleRow */

const BAD_RANGE = {
  error: { code: "invalid_range", message: "The end date must be after the start date." },
};

/**
 * Entries as the engine's planners read them.
 *
 * @param {Pick<Db, "query">} db
 */
async function loadEntries(db) {
  const rows = await db.query.variantSchedule.findMany({ orderBy: (s, { asc }) => [asc(s.startsOn)] });
  return rows.map((r) => ({ id: r.id, variantId: r.variantId, startsOn: r.startsOn, endsOn: r.endsOn }));
}

/**
 * Said for a person, not a program: which entry is in the way, and what to do.
 *
 * @param {Db} db
 * @param {ScheduleConflict[]} conflicts
 * @param {IsoDate} startsOn the start the operator asked for
 */
async function conflictResponse(db, conflicts, startsOn) {
  const [format, variants] = await Promise.all([
    loadDateFormatter(db),
    db.query.incomeVariants.findMany({
      where: (v, { inArray: inArrayCol }) => inArrayCol(v.id, conflicts.map((c) => c.variantId)),
    }),
  ]);
  const nameOf = new Map(variants.map((v) => [v.id, v.name]));
  const described = conflicts.map((conflict) => {
    const name = nameOf.get(conflict.variantId) ?? "Another income";
    const message =
      conflict.reason === "already_running"
        ? `${name} is already running on ${format(startsOn)}.`
        : conflict.reason === "starts_within"
          ? `${name} already starts on ${format(conflict.startsOn)}, inside that range. Change or remove that entry first.`
          : `${name} already starts on ${format(conflict.startsOn)}. Change or remove that entry first.`;
    return { ...conflict, variantName: name, message };
  });
  return {
    error: {
      code: "schedule_conflict",
      message: described.map((d) => d.message).join(" "),
    },
    conflicts: described,
  };
}

/**
 * Applies a planned change in the caller's transaction: the entry itself
 * (`target`: an existing id, or null to insert), then every other entry the
 * plan moves, deletes or creates.
 *
 * @param {Parameters<Parameters<Db["transaction"]>[0]>[0]} tx
 * @param {SchedulePlan} plan
 * @param {{ id: string | null, variantId: string, notes?: string | null }} target
 */
async function applyPlan(tx, plan, target) {
  /** @type {ScheduleRow} */
  let entry;
  if (target.id === null) {
    const [row] = await tx
      .insert(variantSchedule)
      .values({ variantId: target.variantId, startsOn: plan.startsOn, endsOn: plan.endsOn, notes: target.notes ?? null })
      .returning();
    entry = mustAt([row], 0, "created schedule entry");
  } else {
    /** @type {Partial<ScheduleRow>} */
    const set = { startsOn: plan.startsOn, endsOn: plan.endsOn };
    if (target.notes !== undefined) set.notes = target.notes;
    const [row] = await tx.update(variantSchedule).set(set).where(eq(variantSchedule.id, target.id)).returning();
    entry = mustAt([row], 0, "moved schedule entry");
  }

  /** @type {ScheduleRow[]} */
  const updated = [];
  for (const u of plan.updates) {
    const [row] = await tx
      .update(variantSchedule)
      .set({ startsOn: u.startsOn, endsOn: u.endsOn })
      .where(eq(variantSchedule.id, u.id))
      .returning();
    updated.push(mustAt([row], 0, "updated schedule entry"));
  }

  const others = plan.deletes.filter((id) => id !== target.id);
  const removed = others.length > 0 ? await tx.delete(variantSchedule).where(inArray(variantSchedule.id, others)).returning() : [];

  /** @type {ScheduleRow[]} */
  const created = [];
  if (plan.creates.length > 0) {
    created.push(...(await tx.insert(variantSchedule).values(plan.creates).returning()));
  }
  return { entry, updated, created, removed };
}

/**
 * One audit row for each entry a change touched, not just the one asked for:
 * the entries it shortened, extended, created or merged away changed too.
 *
 * @param {Db} db
 * @param {string | null} actorId
 * @param {{ before: ScheduleRow[], updated: ScheduleRow[], created: ScheduleRow[], removed: ScheduleRow[] }} changes
 * @param {string} because the entry the operator acted on
 */
async function auditSideEffects(db, actorId, { before, updated, created, removed }, because) {
  for (const row of updated) {
    const was = before.find((b) => b.id === row.id);
    await writeAuditLog(db, {
      actorId,
      action: "variant_schedule.update",
      entityType: "variant_schedule",
      entityId: row.id,
      metadata: {
        because,
        from: was ? { startsOn: was.startsOn, endsOn: was.endsOn } : null,
        to: { startsOn: row.startsOn, endsOn: row.endsOn },
      },
    });
  }
  for (const row of created) {
    await writeAuditLog(db, {
      actorId,
      action: "variant_schedule.create",
      entityType: "variant_schedule",
      entityId: row.id,
      metadata: { because, variantId: row.variantId, startsOn: row.startsOn, endsOn: row.endsOn },
    });
  }
  for (const row of removed) {
    await writeAuditLog(db, {
      actorId,
      action: "variant_schedule.delete",
      entityType: "variant_schedule",
      entityId: row.id,
      metadata: { because, variantId: row.variantId, startsOn: row.startsOn, endsOn: row.endsOn },
    });
  }
}

/**
 * @param {{ db: Db }} deps
 */
export function createVariantScheduleRoutes({ db }) {
  const app = new Hono();

  /** @param {Pick<Db, "query">} handle @param {string[]} ids */
  const rowsById = async (handle, ids) =>
    ids.length === 0 ? [] : handle.query.variantSchedule.findMany({ where: (s, { inArray: inArrayCol }) => inArrayCol(s.id, ids) });

  return app
    .get("/", async (c) => {
      const rows = await db.query.variantSchedule.findMany({
        orderBy: (s, { asc }) => [asc(s.startsOn)],
      });
      return c.json({ variantSchedule: rows });
    })

    // What saving does is decided by `planScheduleAdd`, the same function the
    // form uses to say so first: the entry running at that date ends there,
    // so two entries never both stay open and leave the app picking neither.
    .post("/", zValidator("json", createVariantScheduleSchema, handleValidation), async (c) => {
      const data = c.req.valid("json");
      const endsOn = data.endsOn ?? null;
      if (endsOn !== null && endsOn <= data.startsOn) return c.json(BAD_RANGE, 400);

      const variant = await db.query.incomeVariants.findFirst({
        where: (v, { eq: eqCol }) => eqCol(v.id, data.variantId),
      });
      if (!variant) {
        return c.json({ error: { code: "not_found", message: "Income variant not found." } }, 404);
      }

      const result = await db.transaction(async (tx) => {
        const entries = await loadEntries(tx);
        const plan = planScheduleAdd(entries, { variantId: data.variantId, startsOn: data.startsOn, endsOn });
        if (plan.conflicts.length > 0) return { entry: null, conflicts: plan.conflicts };
        const before = await rowsById(tx, plan.updates.map((u) => u.id));
        const applied = await applyPlan(tx, plan, { id: null, variantId: data.variantId, notes: data.notes });
        return { ...applied, before, conflicts: [] };
      });
      if (result.entry === null) return c.json(await conflictResponse(db, result.conflicts, data.startsOn), 409);

      const actorId = getUserId(c);
      await writeAuditLog(db, {
        actorId,
        action: "variant_schedule.create",
        entityType: "variant_schedule",
        entityId: result.entry.id,
        metadata: { ...data, startsOn: result.entry.startsOn, endsOn: result.entry.endsOn },
      });
      await auditSideEffects(db, actorId, result, result.entry.id);

      return c.json({ scheduleEntry: result.entry, updated: result.updated, created: result.created }, 201);
    })

    // No `variantId` here — see zod/variant-schedule.js.
    .patch("/:id", zValidator("json", updateVariantScheduleSchema, handleValidation), async (c) => {
      const id = c.req.param("id");
      const data = c.req.valid("json");

      const existing = await db.query.variantSchedule.findFirst({ where: (s, { eq: eqCol }) => eqCol(s.id, id) });
      if (!existing) {
        return c.json({ error: { code: "not_found", message: "Schedule entry not found." } }, 404);
      }

      const startsOn = data.startsOn ?? existing.startsOn;
      const endsOn = data.endsOn === undefined ? existing.endsOn : data.endsOn;
      const actorId = getUserId(c);

      // Dates the same as stored (or only notes sent) move nothing, even where
      // the stored schedule already overlaps: replanning it would "fix" entries
      // the operator didn't touch.
      if (startsOn === existing.startsOn && endsOn === existing.endsOn) {
        if (data.notes === undefined) return c.json({ scheduleEntry: existing, updated: [], created: [] });
        const [row] = await db.update(variantSchedule).set({ notes: data.notes }).where(eq(variantSchedule.id, id)).returning();
        await writeAuditLog(db, {
          actorId,
          action: "variant_schedule.update",
          entityType: "variant_schedule",
          entityId: id,
          metadata: data,
        });
        return c.json({ scheduleEntry: mustAt([row], 0, "updated schedule entry"), updated: [], created: [] });
      }

      if (endsOn !== null && endsOn <= startsOn) return c.json(BAD_RANGE, 400);

      const result = await db.transaction(async (tx) => {
        const entries = await loadEntries(tx);
        const plan = planScheduleMove(entries, id, { startsOn, endsOn });
        if (plan.conflicts.length > 0) return { entry: null, conflicts: plan.conflicts };
        const before = await rowsById(tx, plan.updates.map((u) => u.id));
        const applied = await applyPlan(tx, plan, { id, variantId: existing.variantId, notes: data.notes });
        return { ...applied, before, conflicts: [] };
      });
      if (result.entry === null) return c.json(await conflictResponse(db, result.conflicts, startsOn), 409);

      await writeAuditLog(db, {
        actorId,
        action: "variant_schedule.update",
        entityType: "variant_schedule",
        entityId: id,
        metadata: { ...data, from: { startsOn: existing.startsOn, endsOn: existing.endsOn } },
      });
      await auditSideEffects(db, actorId, result, id);

      return c.json({ scheduleEntry: result.entry, updated: result.updated, created: result.created });
    })

    // Hard delete — a schedule entry is genuinely disposable, same as a
    // balance snapshot (phases/README.md "Database"). The entry before it
    // carries on through the time it leaves behind, so deleting doesn't open a
    // gap.
    .delete("/:id", async (c) => {
      const id = c.req.param("id");
      const existing = await db.query.variantSchedule.findFirst({ where: (s, { eq: eqCol }) => eqCol(s.id, id) });
      if (!existing) {
        return c.json({ error: { code: "not_found", message: "Schedule entry not found." } }, 404);
      }

      const result = await db.transaction(async (tx) => {
        const entries = await loadEntries(tx);
        const plan = planScheduleRemove(entries, id);
        const before = await rowsById(tx, plan.updates.map((u) => u.id));
        /** @type {ScheduleRow[]} */
        const updated = [];
        for (const u of plan.updates) {
          const [row] = await tx
            .update(variantSchedule)
            .set({ startsOn: u.startsOn, endsOn: u.endsOn })
            .where(eq(variantSchedule.id, u.id))
            .returning();
          updated.push(mustAt([row], 0, "updated schedule entry"));
        }
        const removed = await tx.delete(variantSchedule).where(inArray(variantSchedule.id, plan.deletes)).returning();
        return { before, updated, removed };
      });

      const actorId = getUserId(c);
      await writeAuditLog(db, {
        actorId,
        action: "variant_schedule.delete",
        entityType: "variant_schedule",
        entityId: id,
      });
      await auditSideEffects(
        db,
        actorId,
        { before: result.before, updated: result.updated, created: [], removed: result.removed.filter((r) => r.id !== id) },
        id,
      );

      return c.json({ ok: true, updated: result.updated, deleted: result.removed.map((r) => r.id) });
    });
}
