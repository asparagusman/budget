ALTER TABLE "accounts" ADD COLUMN "is_spending" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "allocation_plans" ADD COLUMN "is_in_use" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "allocation_versions" ADD COLUMN "discarded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "allocation_versions" ADD COLUMN "revision" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "income_variants" ADD COLUMN "pay_schedule_id" uuid;--> statement-breakpoint
ALTER TABLE "income_variants" ADD CONSTRAINT "income_variants_pay_schedule_id_pay_schedules_id_fk" FOREIGN KEY ("pay_schedule_id") REFERENCES "public"."pay_schedules"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "accounts_spending_unique" ON "accounts" USING btree ("is_spending") WHERE "accounts"."is_spending" AND "accounts"."archived_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "allocation_plans_in_use_unique" ON "allocation_plans" USING btree ("income_variant_id") WHERE "allocation_plans"."is_in_use" AND "allocation_plans"."archived_at" IS NULL;--> statement-breakpoint
UPDATE allocation_plans p
SET is_in_use = true
WHERE NOT EXISTS (SELECT 1 FROM allocation_plans u WHERE u.is_in_use AND u.archived_at IS NULL)
  AND p.archived_at IS NULL
  AND p.id = (
    SELECT c.id
    FROM allocation_plans c
    JOIN allocation_versions cv ON cv.plan_id = c.id AND cv.status = 'active'
    WHERE c.income_variant_id = p.income_variant_id AND c.archived_at IS NULL
    ORDER BY cv.activated_at DESC NULLS LAST, c.id
    LIMIT 1
  );--> statement-breakpoint
UPDATE accounts a
SET is_spending = true
WHERE NOT EXISTS (SELECT 1 FROM accounts x WHERE x.is_spending AND x.archived_at IS NULL)
  AND a.archived_at IS NULL
  AND NOT a.is_income_landing
  AND a.id = (
    SELECT l.account_id
    FROM allocation_lines l
    WHERE l.version_id = (
    SELECT rv.id
    FROM allocation_versions rv
    JOIN allocation_plans rp ON rp.id = rv.plan_id
    WHERE rv.status = 'active' AND rp.is_in_use AND rp.archived_at IS NULL
    ORDER BY
      EXISTS (
        SELECT 1 FROM variant_schedule s
        WHERE s.variant_id = rp.income_variant_id
          AND s.starts_on <= current_date
          AND (s.ends_on IS NULL OR s.ends_on > current_date)
      ) DESC,
      rv.activated_at DESC NULLS LAST,
      rv.id
    LIMIT 1
  )
      AND l.basis = 'from_variable_essentials'
    ORDER BY l.stage, l.sort_order, l.id
    LIMIT 1
  );--> statement-breakpoint
INSERT INTO settings (key, value)
SELECT 'costsGoalPct', to_jsonb(g.goal_pct::float8)
FROM allocation_stage_goals g
WHERE g.version_id = (
    SELECT rv.id
    FROM allocation_versions rv
    JOIN allocation_plans rp ON rp.id = rv.plan_id
    WHERE rv.status = 'active' AND rp.is_in_use AND rp.archived_at IS NULL
    ORDER BY
      EXISTS (
        SELECT 1 FROM variant_schedule s
        WHERE s.variant_id = rp.income_variant_id
          AND s.starts_on <= current_date
          AND (s.ends_on IS NULL OR s.ends_on > current_date)
      ) DESC,
      rv.activated_at DESC NULLS LAST,
      rv.id
    LIMIT 1
  ) AND g.stage = 1
ON CONFLICT (key) DO NOTHING;--> statement-breakpoint
INSERT INTO settings (key, value)
SELECT 'leftoverGoalPct', to_jsonb(g.goal_pct::float8)
FROM allocation_stage_goals g
WHERE g.version_id = (
    SELECT rv.id
    FROM allocation_versions rv
    JOIN allocation_plans rp ON rp.id = rv.plan_id
    WHERE rv.status = 'active' AND rp.is_in_use AND rp.archived_at IS NULL
    ORDER BY
      EXISTS (
        SELECT 1 FROM variant_schedule s
        WHERE s.variant_id = rp.income_variant_id
          AND s.starts_on <= current_date
          AND (s.ends_on IS NULL OR s.ends_on > current_date)
      ) DESC,
      rv.activated_at DESC NULLS LAST,
      rv.id
    LIMIT 1
  ) AND g.stage = 3
ON CONFLICT (key) DO NOTHING;--> statement-breakpoint
INSERT INTO settings (key, value)
SELECT 'leftoverSplits',
  jsonb_agg(jsonb_build_object('label', t.label, 'share', t.share) ORDER BY t.position)
FROM (
  SELECT
    left(btrim(l.label), 80) AS label,
    least(l.value::float8, 100) AS share,
    row_number() OVER (ORDER BY l.sort_order, l.id) AS position
  FROM allocation_lines l
  WHERE l.version_id = (
    SELECT rv.id
    FROM allocation_versions rv
    JOIN allocation_plans rp ON rp.id = rv.plan_id
    WHERE rv.status = 'active' AND rp.is_in_use AND rp.archived_at IS NULL
    ORDER BY
      EXISTS (
        SELECT 1 FROM variant_schedule s
        WHERE s.variant_id = rp.income_variant_id
          AND s.starts_on <= current_date
          AND (s.ends_on IS NULL OR s.ends_on > current_date)
      ) DESC,
      rv.activated_at DESC NULLS LAST,
      rv.id
    LIMIT 1
  )
    AND l.stage = 3
    AND l.basis IN ('pct_of_remaining', 'sweep')
    AND l.value > 0
    AND btrim(l.label) <> ''
) t
WHERE t.position <= 12
HAVING count(*) > 0
ON CONFLICT (key) DO NOTHING;--> statement-breakpoint
INSERT INTO settings (key, value)
SELECT 'bankTransfers',
  jsonb_build_object(
    'version', 1,
    'from', v.applied_snapshot ->> 'appliedOn',
    'planId', v.plan_id,
    'versionId', v.id,
    'snapshot', v.applied_snapshot
  )
FROM allocation_versions v
WHERE v.id = (
    SELECT rv.id
    FROM allocation_versions rv
    JOIN allocation_plans rp ON rp.id = rv.plan_id
    WHERE rv.status = 'active' AND rp.is_in_use AND rp.archived_at IS NULL
    ORDER BY
      EXISTS (
        SELECT 1 FROM variant_schedule s
        WHERE s.variant_id = rp.income_variant_id
          AND s.starts_on <= current_date
          AND (s.ends_on IS NULL OR s.ends_on > current_date)
      ) DESC,
      rv.activated_at DESC NULLS LAST,
      rv.id
    LIMIT 1
  )
  AND v.applied_snapshot IS NOT NULL
  AND (v.applied_snapshot ->> 'appliedOn') IS NOT NULL
ON CONFLICT (key) DO NOTHING;
