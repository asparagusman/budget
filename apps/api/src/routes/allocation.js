import { diffAllocations } from "@budget/engine";
import {
  allocationComputeQuerySchema,
  allocationPreviewQuerySchema,
  allocationVersions,
  recordBankTransfersSchema,
} from "@budget/schema";
import { zValidator } from "@hono/zod-validator";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import {
  computeVersionAllocation,
  findVersionByStatus,
  ignoredLinesWarning,
  linesForVersion,
  loadAllocationContext,
  loadInForce,
  resolveAppliedSnapshot,
  resolveCurrentForPreview,
  serializeInputs,
  serializeVersion,
  variantGrossPerMonthCents,
} from "../lib/allocation.js";
import { getUserId } from "../lib/app-env.js";
import { writeAuditLog } from "../lib/audit.js";
import { bankRecordOn, compareWithBank, readBankRecord, writeBankRecord } from "../lib/bank.js";
import { todayIso } from "../lib/dates.js";
import { handleValidation } from "../lib/validation.js";

/** @import { AllocationContext } from "../lib/allocation.js" */

/**
 * @param {import("@budget/schema").Db} db
 * @param {string} id
 */
async function findPlan(db, id) {
  return (
    (await db.query.allocationPlans.findFirst({ where: (p, { eq: eqCol }) => eqCol(p.id, id) })) ?? null
  );
}

/**
 * @param {import("@budget/schema").Db} db
 * @param {string} id
 */
async function findVariant(db, id) {
  return (
    (await db.query.incomeVariants.findFirst({ where: (v, { eq: eqCol }) => eqCol(v.id, id) })) ?? null
  );
}

const NO_LANDING = {
  error: {
    code: "no_income_landing_account",
    message: "Mark an account as income landing in Accounts before allocating.",
  },
};

/**
 * @param {{ db: import("@budget/schema").Db }} deps
 */
export function createAllocationRoutes({ db }) {
  const app = new Hono();

  /**
   * @param {AllocationContext} context
   * @param {import("@budget/engine").Cents} grossPerMonthCents
   * @param {import("../lib/allocation.js").StoredAllocationVersion} version
   */
  async function resolveVersionPayload(context, grossPerMonthCents, version) {
    const lineRows = await linesForVersion(db, version.id);
    return {
      version: serializeVersion(version, lineRows),
      result: computeVersionAllocation(context, grossPerMonthCents, lineRows),
    };
  }

  return app
    // Assembles `AllocationInput` from the phases that own each figure and
    // hands the engine's `AllocationResult` back verbatim. It computes
    // nothing itself (phases/08-allocation.md "/allocation/compute").
    .get("/compute", zValidator("query", allocationComputeQuerySchema, handleValidation), async (c) => {
      const { versionId } = c.req.valid("query");
      const on = c.req.valid("query").on ?? todayIso();

      const version = await db.query.allocationVersions.findFirst({
        where: (v, { eq: eqCol }) => eqCol(v.id, versionId),
      });
      if (!version) {
        return c.json({ error: { code: "not_found", message: "Allocation version not found." } }, 404);
      }
      const plan = await findPlan(db, version.planId);
      if (!plan) {
        return c.json({ error: { code: "not_found", message: "Allocation plan not found." } }, 404);
      }

      // The plan's own variant: its income and its payday, as /use records it.
      const context = await loadAllocationContext(db, on, { variantId: plan.incomeVariantId });
      if (!context.incomeLandingAccountId) return c.json(NO_LANDING, 400);

      const grossPerMonthCents = await variantGrossPerMonthCents(db, plan.incomeVariantId);
      const payload = await resolveVersionPayload(context, grossPerMonthCents, version);

      return c.json({
        plan: { id: plan.id, name: plan.name, incomeVariantId: plan.incomeVariantId },
        inputs: serializeInputs(context, grossPerMonthCents),
        version: payload.version,
        result: payload.result,
        warnings: context.warnings,
      });
    })

    // One request powers the whole editing experience: the assembled inputs,
    // both versions computed on the chosen income and its payday, what is at
    // the bank, what is in force today, and the transfer-by-transfer diff from
    // the bank to the draft (phases/08-allocation.md "/allocation/preview").
    //
    // `inputs` is the same for both versions by construction — one household,
    // one date, one income — which is what lets the editor recompute the draft
    // locally through the same engine on every keystroke instead of asking the
    // server again. The preview is live because the arithmetic is pure, not
    // because this endpoint is fast.
    .get("/preview", zValidator("query", allocationPreviewQuerySchema, handleValidation), async (c) => {
      const { planId, variantId } = c.req.valid("query");
      const today = c.req.valid("query").today ?? todayIso();
      const on = c.req.valid("query").on ?? today;

      const plan = await findPlan(db, planId);
      if (!plan) {
        return c.json({ error: { code: "not_found", message: "Allocation plan not found." } }, 404);
      }
      const [planVariant, incomeVariant] = await Promise.all([
        findVariant(db, plan.incomeVariantId),
        variantId && variantId !== plan.incomeVariantId ? findVariant(db, variantId) : null,
      ]);
      if (variantId && variantId !== plan.incomeVariantId && !incomeVariant) {
        return c.json({ error: { code: "not_found", message: "Income variant not found." } }, 404);
      }
      // The income used: the one asked for, else the plan's own. It needn't be
      // scheduled — its own payday is used either way.
      const income = incomeVariant ?? planVariant;
      const incomeId = income?.id ?? plan.incomeVariantId;

      const context = await loadAllocationContext(db, on, { variantId: incomeId });
      if (!context.incomeLandingAccountId) return c.json(NO_LANDING, 400);

      const grossPerMonthCents = await variantGrossPerMonthCents(db, incomeId);
      const [activeVersion, draftVersion] = await Promise.all([
        findVersionByStatus(db, planId, "active"),
        findVersionByStatus(db, planId, "draft"),
      ]);

      const active = activeVersion ? await resolveVersionPayload(context, grossPerMonthCents, activeVersion) : null;
      const draft = draftVersion ? await resolveVersionPayload(context, grossPerMonthCents, draftVersion) : null;

      // What is in force today, by the one call the dashboard makes. Today, not
      // `on`: "now" is what the bank is doing, whatever date is being previewed.
      const inForce = await loadInForce(db, today);
      const nowAllocation = inForce.allocation;
      const now =
        nowAllocation.plan && nowAllocation.version && nowAllocation.result && nowAllocation.lines
          ? {
              on: today,
              plan: { id: nowAllocation.plan.id, name: nowAllocation.plan.name },
              variant: {
                id: nowAllocation.plan.incomeVariantId,
                name: inForce.variant?.name ?? null,
              },
              inputs: serializeInputs(inForce.context, nowAllocation.grossPerMonthCents),
              lines: nowAllocation.lines,
              result: nowAllocation.result,
            }
          : null;

      // "Current" is what the bank was last told, the household's one record,
      // whichever plan is being previewed. `active.result` stays today's
      // recomputation of the active version (the editor's starting point), so
      // the two are separate fields rather than one quietly standing in for the
      // other.
      const target = draft ?? active;
      const resolved = resolveCurrentForPreview({
        // As the bank will have it on the day being previewed: amounts already
        // set to start then are not still to be changed.
        record: bankRecordOn(await readBankRecord(db), on),
        payCadence: context.payCadence,
        inForce: now ? { result: now.result, payCadence: inForce.context.payCadence } : null,
        target: target?.result ?? null,
        applied: active?.result ?? null,
      });

      const warnings = [...context.warnings];
      if (plan.isInUse && activeVersion) {
        const ignored = await ignoredLinesWarning(db, context, await linesForVersion(db, activeVersion.id));
        if (ignored) warnings.push(ignored);
      }

      return c.json({
        plan: {
          id: plan.id,
          name: plan.name,
          incomeVariantId: plan.incomeVariantId,
          incomeVariantName: planVariant?.name ?? null,
          isInUse: plan.isInUse,
        },
        variant: { id: incomeId, name: income?.name ?? null },
        inputs: serializeInputs(context, grossPerMonthCents),
        active,
        draft,
        current: resolved?.current ?? null,
        // Null rather than an empty array when there is nothing to compare:
        // a first-ever plan has no active version, and "no changes" and "no
        // baseline to change from" must not look the same on screen. Also null
        // across pay cadences, where a difference is not a difference.
        diff: resolved?.baseline && target ? diffAllocations(resolved.baseline, target.result) : null,
        now,
        warnings,
      });
    })

    // "Set at the bank": records what is in force on `on` as what the bank now
    // holds, from that day. Nothing else changes a plan or its lines — the
    // record is the household's statement that it has told the bank.
    .post("/bank", zValidator("json", recordBankTransfersSchema, handleValidation), async (c) => {
      const body = c.req.valid("json");
      const on = body.on ?? todayIso();

      const { context, allocation } = await loadInForce(db, on);
      if (!allocation.plan || !allocation.version || !allocation.result) {
        return c.json(
          {
            error: {
              code: "nothing_in_force",
              message: `No plan is in force on ${on}, so there is nothing to record.`,
            },
          },
          400,
        );
      }
      const { plan, version, result } = allocation;

      const snapshot = await resolveAppliedSnapshot(db, { plan, version, on });
      if (!snapshot) return c.json(NO_LANDING, 400);

      /** @type {import("@budget/schema").BankRecord} */
      const record = { version: 1, from: on, planId: plan.id, versionId: version.id, snapshot };
      await db.transaction(async (tx) => {
        await writeBankRecord(tx, record);
        // The version records the amounts it was first told to the bank with;
        // one that never was (applied while its variant wasn't running) gets
        // them now. One that already has them keeps them.
        if (version.appliedSnapshot == null) {
          await tx.update(allocationVersions).set({ appliedSnapshot: snapshot }).where(eq(allocationVersions.id, version.id));
        }
      });

      await writeAuditLog(db, {
        actorId: getUserId(c),
        action: "allocation.bank_record",
        entityType: "allocation_version",
        entityId: version.id,
        metadata: {
          planId: plan.id,
          from: on,
          transfers: snapshot.transfers.map((t) => ({ accountId: t.accountId, perPayCents: t.perPayCents })),
          payCadence: snapshot.payCadence,
        },
      });

      const accounts = await db.query.accounts.findMany();
      const nameById = new Map(accounts.map((a) => [a.id, a.name]));
      return c.json({
        bank: compareWithBank({
          record,
          live: result,
          payCadence: context.payCadence,
          on,
          nameOf: (accountId) => nameById.get(accountId),
        }),
        record,
      });
    });
}
