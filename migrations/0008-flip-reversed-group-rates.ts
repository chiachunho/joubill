/**
 * Group custom rates stored the other way round (issue #196 review): a row whose `base` is the
 * group's default currency, e.g. TWD→JPY 4.5 in a TWD group. These come from groups that changed
 * their default currency before saving a new one began deleting the rates quoted in the old one.
 * `buildOverrideMap` still derives their inverse, so they keep converting records, but the
 * 貨幣與匯率 list shows only rates quoted in the default currency and could neither show nor
 * delete them. Each is turned around into the direction the list shows (JPY→TWD 1/4.5).
 *
 * An explicit row for the same pair already wins over a derived inverse in `buildOverrideMap`,
 * so where both exist the reversed one changed nothing and is dropped. The flipped rate is the
 * same number to the column's 10 decimals, so balances don't move.
 *
 * Idempotent (a rerun finds no reversed row), and safe while the previous release serves: it
 * reads every row through `buildOverrideMap`, which gives the same result either way round.
 */
import type { MigrationSql } from "../scripts/migrate";

export default async function up(sql: MigrationSql) {
  // A brand-new database has no tables yet: db:push creates them.
  const [{ exists }] =
    await sql`SELECT to_regclass('public.group_exchange_rates') IS NOT NULL AS exists`;
  if (!exists) return;

  await sql`
    DELETE FROM group_exchange_rates r
    USING groups g
    WHERE r.group_id = g.id
      AND r.base = g.default_currency
      AND r.quote <> g.default_currency
      AND EXISTS (
        SELECT 1 FROM group_exchange_rates f
        WHERE f.group_id = r.group_id AND f.base = r.quote AND f.quote = r.base
      )`;

  await sql`
    UPDATE group_exchange_rates r
    SET base = r.quote, quote = r.base, rate = round(1 / r.rate, 10), updated_at = now()
    FROM groups g
    WHERE r.group_id = g.id
      AND r.base = g.default_currency
      AND r.quote <> g.default_currency
      AND r.rate > 0`;
}
