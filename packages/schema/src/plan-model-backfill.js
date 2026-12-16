// Moves an existing household onto the plan model (plans in use, a spending
// account, household goals and splits, a bank record). It runs twice: at the
// end of the migration that adds the columns, and after a restore of a backup
// taken before them, whose rows arrive with the defaults.
//
// Plain SQL, one statement per entry, no parameters and no psql features, so
// the same text runs inside the migration file and through
// `tx.execute(sql.raw(statement))`. `apps/api/src/lib/plan-model-backfill.test.js`
// fails when the migration file stops containing every statement verbatim.
//
// Every statement does nothing when its target is already set, so a second run
// changes nothing and a household that has already chosen is never overruled.
// Each tolerates an empty database, no schedule, several entries covering
// today, archived plans and accounts, a null `applied_snapshot` and a
// reference version with no essentials line.

// The version steps 3 to 6 read from: the active version of a live plan in
// use, preferring the variant scheduled today (a schedule entry runs from its
// start to the day before its end), then the latest applied. Written out in
// each statement so a statement stands on its own.
const REFERENCE_VERSION = `(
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
  )`;

/**
 * SQL statements, in the order they must run.
 *
 * @type {string[]}
 */
export const PLAN_MODEL_BACKFILL = [
  // 1. Each variant's live plan with the latest-applied active version goes in
  // use, but only when nothing is in use yet.
  `UPDATE allocation_plans p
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
  )`,

  // 3. The spending account is where the reference version sent essentials,
  // unless that is the landing account (then essentials never left it).
  `UPDATE accounts a
SET is_spending = true
WHERE NOT EXISTS (SELECT 1 FROM accounts x WHERE x.is_spending AND x.archived_at IS NULL)
  AND a.archived_at IS NULL
  AND NOT a.is_income_landing
  AND a.id = (
    SELECT l.account_id
    FROM allocation_lines l
    WHERE l.version_id = ${REFERENCE_VERSION}
      AND l.basis = 'from_variable_essentials'
    ORDER BY l.stage, l.sort_order, l.id
    LIMIT 1
  )`,

  // 4. The household goals, from the reference version's section goals.
  `INSERT INTO settings (key, value)
SELECT 'costsGoalPct', to_jsonb(g.goal_pct::float8)
FROM allocation_stage_goals g
WHERE g.version_id = ${REFERENCE_VERSION} AND g.stage = 1
ON CONFLICT (key) DO NOTHING`,

  `INSERT INTO settings (key, value)
SELECT 'leftoverGoalPct', to_jsonb(g.goal_pct::float8)
FROM allocation_stage_goals g
WHERE g.version_id = ${REFERENCE_VERSION} AND g.stage = 3
ON CONFLICT (key) DO NOTHING`,

  // 5. The leftover splits, from the stage 3 lines that divided what was left.
  // Capped to what the settings schema accepts (12 splits, 80 characters, a
  // share of at most 100) so a long-standing plan can't write a value the
  // settings route would then refuse to read back.
  `INSERT INTO settings (key, value)
SELECT 'leftoverSplits',
  jsonb_agg(jsonb_build_object('label', t.label, 'share', t.share) ORDER BY t.position)
FROM (
  SELECT
    left(btrim(l.label), 80) AS label,
    least(l.value::float8, 100) AS share,
    row_number() OVER (ORDER BY l.sort_order, l.id) AS position
  FROM allocation_lines l
  WHERE l.version_id = ${REFERENCE_VERSION}
    AND l.stage = 3
    AND l.basis IN ('pct_of_remaining', 'sweep')
    AND l.value > 0
    AND btrim(l.label) <> ''
) t
WHERE t.position <= 12
HAVING count(*) > 0
ON CONFLICT (key) DO NOTHING`,

  // 6. The bank record, from what the reference version recorded when it was
  // applied. A version never applied has none, and nothing is inserted.
  `INSERT INTO settings (key, value)
SELECT 'bankTransfers',
  jsonb_build_object(
    'version', 1,
    'from', v.applied_snapshot ->> 'appliedOn',
    'planId', v.plan_id,
    'versionId', v.id,
    'snapshot', v.applied_snapshot
  )
FROM allocation_versions v
WHERE v.id = ${REFERENCE_VERSION}
  AND v.applied_snapshot IS NOT NULL
  AND (v.applied_snapshot ->> 'appliedOn') IS NOT NULL
ON CONFLICT (key) DO NOTHING`,
];
