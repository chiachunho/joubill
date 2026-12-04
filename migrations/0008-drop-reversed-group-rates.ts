/**
 * Group custom rates stored the other way round (issue #196 review): a row whose `base` is the
 * group's default currency, e.g. TWD→JPY 4.5 in a TWD group. These come from groups that changed
 * their default currency before saving a new one began deleting the rates quoted in the old one.
 * The 貨幣與匯率 list shows only rates quoted in the default currency, so it could neither show
 * nor delete them, while `buildOverrideMap` still derived their inverse and kept converting
 * records with it. They are deleted, as saving a new default currency now does: records in that
 * currency fall back to the market rate (or their own pinned rate), and the group can set a rate
 * again in the list.
 *
 * Idempotent (a rerun finds none), and safe while the previous release serves: it only removes
 * rows, which the old code reads like any other rate change.
 */
import type { MigrationSql } from "../scripts/migrate";

export default async function up(sql: MigrationSql) {
  // A brand-new database has no tables yet: db:push creates them.
  const [{ exists }] =
    await sql`SELECT to_regclass('public.group_exchange_rates') IS NOT NULL AS exists`;
  if (!exists) return;

  // The group's currency column was renamed after this ran (0009 added `settlement_currency`,
  // 0010 dropped `default_currency`), so read whichever this database has: a database still
  // behind runs this before 0009, and the E2E spec reruns it on one that is past 0010.
  const [{ renamed }] = await sql`
    SELECT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'groups' AND column_name = 'settlement_currency'
    ) AS renamed`;
  if (renamed) {
    await sql`
      DELETE FROM group_exchange_rates r
      USING groups g
      WHERE r.group_id = g.id
        AND r.base = g.settlement_currency
        AND r.quote <> g.settlement_currency`;
  } else {
    await sql`
      DELETE FROM group_exchange_rates r
      USING groups g
      WHERE r.group_id = g.id
        AND r.base = g.default_currency
        AND r.quote <> g.default_currency`;
  }
}
