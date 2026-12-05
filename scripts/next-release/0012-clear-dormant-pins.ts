/**
 * Clear every dormant per-record rate (issue #208).
 *
 * STAGED FOR THE NEXT RELEASE: move this file to `migrations/0012-clear-dormant-pins.ts`
 * only after the release that adds `rate_pins_cleared` (and `migrations/0011`) is live.
 * Run in that same release, the previous release, still serving during the build, would
 * read these rows in its activity feed, take the payload for a record snapshot and fail.
 * Until it runs, dormant pins are ignored by `resolveRate` and cleared by any 結算貨幣 change.
 *
 * A record's own rate (`fx_rate` / `fx_quote`) used to go dormant when the group's 結算貨幣
 * changed, to come back if it was changed back. From this release a new 結算貨幣 clears them
 * instead, so the ones already dormant (`fx_quote` ≠ the group's settlement currency) are
 * cleared here too. Each group with any gets one `rate_pins_cleared` row holding every record's
 * old rate, so the numbers can still be looked up; no person did this, so `actor_id` is NULL,
 * which `migrations/0011-audit-actor-nullable.ts` allows.
 *
 * `updated_at` is left alone: a group with no audit rows takes its 最近更新 from it.
 *
 * Idempotent: a rerun finds nothing dormant and writes nothing. Works against the previous
 * release (the one that adds `rate_pins_cleared`): its feed reads these rows, and a cleared
 * rate is what it already did with a dormant one (convert at the group or market rate).
 */
import type { MigrationSql } from "../migrate";

export default async function up(sql: MigrationSql) {
  const [{ exists }] = await sql`
    SELECT to_regclass('public.expenses') IS NOT NULL
       AND to_regclass('public.record_audit_log') IS NOT NULL AS exists`;
  if (!exists) return;

  await sql`
    WITH dormant AS (
      SELECT e.id, e.group_id, e.type, e.currency, e.fx_rate, e.fx_quote,
             g.settlement_currency
        FROM expenses e
        JOIN groups g ON g.id = e.group_id
       WHERE e.fx_rate IS NOT NULL
         AND e.fx_quote IS NOT NULL
         AND e.fx_quote <> g.settlement_currency
    ),
    cleared AS (
      UPDATE expenses
         SET fx_rate = NULL, fx_quote = NULL
        FROM dormant
       WHERE expenses.id = dormant.id
      RETURNING dormant.*
    )
    INSERT INTO record_audit_log
      (group_id, record_id, record_type, action, actor_id, source, before, after)
    SELECT group_id, NULL, 'group', 'rate_pins_cleared', NULL, 'app', NULL,
           jsonb_build_object(
             'kind', 'ratePinsCleared',
             'cause', 'dormant_cleared',
             'base', NULL,
             'quote', max(settlement_currency),
             'rate', NULL,
             'cleared', jsonb_agg(
               jsonb_build_object(
                 'id', id, 'currency', currency, 'rate', fx_rate::float8, 'quote', fx_quote
               ) ORDER BY id),
             'expenseIds',
               coalesce(jsonb_agg(id ORDER BY id) FILTER (WHERE type <> 'settlement'), '[]'::jsonb),
             'settlementIds',
               coalesce(jsonb_agg(id ORDER BY id) FILTER (WHERE type = 'settlement'), '[]'::jsonb)
           )
      FROM cleared
     GROUP BY group_id`;
}
