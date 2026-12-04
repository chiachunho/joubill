/**
 * Drop groups.default_currency and the trigger 0009 installed for the deploy window (issue #201).
 *
 * The release before this one (0009) already reads and writes only `settlement_currency`, so
 * nothing that will be live after this build needs the old column. The trigger goes first:
 * its function reads the column. Idempotent, and a no-op on a fresh database (db:push
 * creates `groups` without the column).
 *
 * The release still serving while this build runs declares the column in its schema, so its
 * full-row selects of `groups` fail from here until this release is promoted. That window is
 * the build's length, as with every earlier column drop (0002).
 */
import type { MigrationSql } from "../scripts/migrate";

export default async function up(sql: MigrationSql) {
  const [{ exists }] = await sql`SELECT to_regclass('public.groups') IS NOT NULL AS exists`;
  if (exists) {
    await sql`DROP TRIGGER IF EXISTS groups_sync_settlement_currency ON groups`;
    await sql`ALTER TABLE groups DROP COLUMN IF EXISTS default_currency`;
  }
  await sql`DROP FUNCTION IF EXISTS groups_sync_settlement_currency()`;
}
