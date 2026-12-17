import { balanceCurveQuerySchema, fixedCostsSummaryQuerySchema } from "@budget/schema";
import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { loadBalanceCurve } from "../lib/balance-curve.js";
import { payScheduleOn } from "../lib/income.js";
import { billFigures, computeContribution, projectActiveBills, sumBillFigures } from "../lib/bills.js";
import { handleValidation } from "../lib/validation.js";

/**
 * @param {{ db: import("@budget/schema").Db }} deps
 */
export function createFixedCostsRoutes({ db }) {
  const app = new Hono();

  return app
    // The headline number, per phases/06-fixed-costs.md "API" — everything
    // else on /costs/fixed is either raw bill data or this endpoint's
    // per-category breakdown, never a separately-computed total.
    .get("/summary", zValidator("query", fixedCostsSummaryQuerySchema, handleValidation), async (c) => {
      const window = c.req.valid("query");
      // Per-pay figures are in the cadence of the payday in force when the
      // window opens; the costs themselves are calculated exactly as before.
      const paySchedule = await payScheduleOn(db, window.from);

      const categories = await db.query.costCategories.findMany({
        where: (cat, { and: andCol, eq: eqCol, isNull: isNullCol }) =>
          andCol(isNullCol(cat.archivedAt), eqCol(cat.kind, "fixed")),
        orderBy: (cat, { asc }) => [asc(cat.sortOrder), asc(cat.name)],
      });
      const { bills, instancesByBill, allInstances, warnings } = await projectActiveBills(db, window);

      if (!paySchedule) {
        warnings.push({
          code: "no_primary_pay_schedule",
          message: "Set a primary pay schedule to see per-pay figures.",
        });
      }

      // Every figure on /costs/fixed resolves through one bill's projected
      // instances — the amount its row prints, the subtotal above it, and the
      // annual equivalent beside it. The screen used to derive rows itself
      // from `baseAmountCents * occurrences`, which silently disagreed with
      // these subtotals for any bill whose amount model actually did
      // something (see `billFigures`).
      const byBill = bills.map((bill) =>
        billFigures(bill, instancesByBill.get(bill.id) ?? [], window, paySchedule),
      );

      // Each category's subtotal is derived from bill membership, never a
      // stored range (phases/06-fixed-costs.md "Category subtotals are
      // derived") — and specifically it is the sum of the rows printed under
      // it, so the two can never disagree.
      const byCategory = categories.map((cat) => {
        const rows = byBill.filter((b) => b.categoryId === cat.id);
        const totals = sumBillFigures(rows, paySchedule);
        return {
          categoryId: cat.id,
          name: cat.name,
          perYearCents: totals.perYearCents,
          perMonthCents: totals.perMonthCents,
          perPayCents: totals.perPayCents,
          billCount: rows.length,
        };
      });

      return c.json({
        window,
        contribution: computeContribution(allInstances, window, paySchedule),
        byBill,
        byCategory,
        billCount: bills.length,
        warnings,
      });
    })

    // Insight only, never the contribution figure itself (phases/
    // 06-fixed-costs.md "What this phase must not do") — a separate endpoint
    // keeps that physically impossible to blur.
    .get("/balance-curve", zValidator("query", balanceCurveQuerySchema, handleValidation), async (c) => {
      const { from, to, opening } = c.req.valid("query");
      const curve = await loadBalanceCurve(db, { window: { from, to }, opening });
      if (!curve) {
        return c.json(
          { error: { code: "no_primary_schedule", message: "Set a primary pay schedule first." } },
          400,
        );
      }
      return c.json(curve);
    });
}
