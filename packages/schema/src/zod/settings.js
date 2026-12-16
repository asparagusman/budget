import { z } from "zod";

// One notional leftover split. Display only: no transfer is made from it.
export const leftoverSplitSchema = z.object({
  label: z.string().trim().min(1).max(80),
  share: z.number().gt(0).max(100),
});

/** @typedef {z.infer<typeof leftoverSplitSchema>} LeftoverSplit */

// Every settings key any phase has introduced so far. GET /settings returns
// all of these (merged over the defaults seed.js loads unconditionally);
// PATCH accepts any subset. Later phases append their own keys here rather
// than inventing a second settings route.
export const updateSettingsSchema = z
  .object({
    currency: z.string().trim().length(3, "Use a 3-letter currency code."),
    locale: z.string().trim().min(2).max(35),
    billsBufferCents: z.number().int().min(0),
    historyLookbackDefault: z.number().int().min(1).max(24),
    // Null means "no override" — the balance curve then opens from the
    // income-landing account's own latest snapshot. Explicitly nullable
    // rather than absent-means-clear, because `.partial()` already gives
    // absent the meaning "don't touch this key".
    billsOpeningBalanceCents: z.number().int().nullable(),
    // The household's goals for the two measured-only sections. Null clears
    // the goal. Nothing is ever sent to an account because of them.
    costsGoalPct: z.number().min(0).max(100).nullable(),
    leftoverGoalPct: z.number().min(0).max(100).nullable(),
    // How the leftover is notionally split, display only. Shares are
    // percentages of the leftover and need not add to 100.
    leftoverSplits: z.array(leftoverSplitSchema).max(12),
  })
  .partial()
  .refine((value) => Object.keys(value).length > 0, {
    message: "At least one field is required.",
  });

/** @typedef {z.infer<typeof updateSettingsSchema>} UpdateSettingsInput */
