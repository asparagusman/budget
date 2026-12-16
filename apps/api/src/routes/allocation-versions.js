import { allocationLines, allocationPlans, allocationVersions, replaceAllocationLinesSchema } from "@budget/schema";
import { zValidator } from "@hono/zod-validator";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import {
  checkLines,
  discardDraft,
  findVersionByStatus,
  insertDraftVersion,
  serializeVersion,
  serializeVersionById,
} from "../lib/allocation.js";
import { getUserId } from "../lib/app-env.js";
import { writeAuditLog } from "../lib/audit.js";
import { handleValidation } from "../lib/validation.js";

/**
 * @param {import("@budget/schema").Db} db
 * @param {string} id
 */
async function findVersion(db, id) {
  return (
    (await db.query.allocationVersions.findFirst({ where: (v, { eq: eqCol }) => eqCol(v.id, id) })) ?? null
  );
}

/**
 * @param {{ db: import("@budget/schema").Db }} deps
 */
export function createAllocationVersionsRoutes({ db }) {
  const app = new Hono();

  return app
    // Bulk replace, draft only. An active or archived version's lines are
    // immutable and the API is where that's enforced — immutability is what
    // makes the history trustworthy (phases/08-allocation.md "Constraints").
    .put("/:id/lines", zValidator("json", replaceAllocationLinesSchema, handleValidation), async (c) => {
      const id = c.req.param("id");
      const { lines, baseRevision } = c.req.valid("json");

      const version = await findVersion(db, id);
      if (!version) {
        return c.json({ error: { code: "not_found", message: "Allocation version not found." } }, 404);
      }
      if (version.status !== "draft") {
        return c.json(
          {
            error: {
              code: "immutable_version",
              message: `Version ${version.version} is ${version.status} — open a draft to make changes.`,
            },
          },
          400,
        );
      }

      const problem = await checkLines(db, lines);
      if (problem) return c.json({ error: { code: problem.code, message: problem.message } }, problem.status);

      // The version row is locked for the whole save, so two devices saving at
      // once run one after the other and the second sees the first's revision:
      // the check and the write are one step, not a read then a write. Lines
      // are always stored at stage 2, and whatever old stage 1 or 3 rows the
      // draft was copied with are cleared — a plan holds its middle only.
      const outcome = await db.transaction(async (tx) => {
        const [locked] = await tx.select().from(allocationVersions).where(eq(allocationVersions.id, id)).for("update");
        if (!locked) return { kind: /** @type {const} */ ("gone") };
        if (locked.status !== "draft") return { kind: /** @type {const} */ ("immutable"), version: locked };
        if (baseRevision !== locked.revision) {
          return { kind: /** @type {const} */ ("stale"), version: locked };
        }

        await tx.delete(allocationLines).where(eq(allocationLines.versionId, id));
        const saved =
          lines.length === 0
            ? []
            : await tx
                .insert(allocationLines)
                .values(
                  lines.map((line) => ({
                    versionId: id,
                    stage: 2,
                    label: line.label,
                    basis: line.basis,
                    value: line.value,
                    goalPct: line.goalPct ?? null,
                    accountId: line.accountId,
                    sortOrder: line.sortOrder,
                  })),
                )
                .returning();
        const [updated] = await tx
          .update(allocationVersions)
          .set({ revision: locked.revision + 1 })
          .where(eq(allocationVersions.id, id))
          .returning();
        return { kind: /** @type {const} */ ("saved"), version: updated ?? locked, saved };
      });

      if (outcome.kind === "gone") {
        return c.json({ error: { code: "not_found", message: "Allocation version not found." } }, 404);
      }
      if (outcome.kind === "immutable") {
        return c.json(
          {
            error: {
              code: "immutable_version",
              message: `Version ${outcome.version.version} is ${outcome.version.status} — open a draft to make changes.`,
            },
          },
          400,
        );
      }
      if (outcome.kind === "stale") {
        return c.json(
          {
            error: {
              code: "draft_changed",
              message: "This plan was changed on another device since you opened it.",
            },
            version: await serializeVersionById(db, outcome.version),
          },
          409,
        );
      }

      await writeAuditLog(db, {
        actorId: getUserId(c),
        action: "allocation_version.lines_replace",
        entityType: "allocation_version",
        entityId: id,
        metadata: { planId: version.planId, lineCount: outcome.saved.length, revision: outcome.version.revision },
      });

      return c.json({ version: serializeVersion(outcome.version, outcome.saved) });
    })

    // Revert seeds a NEW draft from an old version — it never mutates history.
    // Edits that are open on the plan aren't refused or overwritten: they go
    // into the history first (kept if they differ from where they started,
    // dropped if not), and `stashedVersion` says which. Works on a discarded
    // version too, which is how a discarded edit comes back.
    .post("/:id/revert", async (c) => {
      const id = c.req.param("id");

      const source = await findVersion(db, id);
      if (!source) {
        return c.json({ error: { code: "not_found", message: "Allocation version not found." } }, 404);
      }

      const userId = getUserId(c);
      const { draft, stashed } = await db.transaction(async (tx) => {
        // Queues two devices acting on one plan, so the one-draft index is
        // never what decides between them.
        await tx.select({ id: allocationPlans.id }).from(allocationPlans).where(eq(allocationPlans.id, source.planId)).for("update");
        const existing = await findVersionByStatus(tx, source.planId, "draft");
        // Loading the draft that is already open is nothing to do.
        if (existing && existing.id === source.id) return { draft: existing, stashed: null };
        const stashed = existing ? await discardDraft(tx, existing) : null;
        const draft = await insertDraftVersion(tx, {
          planId: source.planId,
          source,
          createdBy: userId,
          note: `Reverted from v${source.version}.`,
        });
        return { draft, stashed };
      });

      await writeAuditLog(db, {
        actorId: userId,
        action: "allocation_version.revert",
        entityType: "allocation_version",
        entityId: draft.id,
        metadata: {
          planId: source.planId,
          revertedFromVersionId: source.id,
          revertedFrom: source.version,
          stashedVersion: stashed?.version ?? null,
        },
      });

      return c.json({ draft: await serializeVersionById(db, draft), stashedVersion: stashed?.version ?? null }, 201);
    });
}
