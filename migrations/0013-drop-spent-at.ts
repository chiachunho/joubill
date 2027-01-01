/**
 * Drop expenses.spent_at and the trigger 0004 installed for the deploy window (issue #144).
 *
 * Every release since 0004 dates records by `spent_date` alone, so nothing that will be live
 * after this build needs the old column. The trigger goes first: its function reads the
 * column. `expenses_group_spent_idx` and `expenses_group_list_idx` contain the column, so
 * Postgres drops them with it. Idempotent, and a no-op on a fresh database (db:push creates
 * `expenses` without the column).
 *
 * The release still serving while this build runs declares the column in its schema, and
 * Drizzle names every declared column in an insert, a bare `.returning()` and a full-row
 * select. So there, creating any record, opening an expense or a refund, exporting and the
 * bot's receipt button all fail from here until this release is promoted. That is the build's
 * length, as with every earlier column drop (0002, 0010), but a build that fails after this
 * step leaves it failing until one succeeds, and a rollback to that release fails the same way.
 */
import type { MigrationSql } from "../scripts/migrate";

export default async function up(sql: MigrationSql) {
  const [{ exists }] = await sql`SELECT to_regclass('public.expenses') IS NOT NULL AS exists`;
  if (exists) {
    await sql`DROP TRIGGER IF EXISTS expenses_sync_spent ON expenses`;
    await sql`ALTER TABLE expenses DROP COLUMN IF EXISTS spent_at`;
  }
  await sql`DROP FUNCTION IF EXISTS expenses_sync_spent()`;
}
