/**
 * Allow `record_audit_log.actor_id` to be NULL (issue #208).
 *
 * Only the migration that clears dormant per-record rates writes a row with no person
 * behind it (`migrations/0012-clear-dormant-pins.ts`). That clearing ships a release after
 * this one: its `rate_pins_cleared` rows would otherwise reach the previous release, still
 * serving while this one builds, whose activity feed can't read them.
 *
 * Relaxing a constraint works against both releases: nothing wrote NULL in the release that
 * shipped this.
 * Idempotent: dropping NOT NULL twice is a no-op.
 */
import type { MigrationSql } from "../scripts/migrate";

export default async function up(sql: MigrationSql) {
  const [{ exists }] = await sql`
    SELECT to_regclass('public.record_audit_log') IS NOT NULL AS exists`;
  if (!exists) return;
  await sql`ALTER TABLE record_audit_log ALTER COLUMN actor_id DROP NOT NULL`;
}
