/**
 * Allow `record_audit_log.actor_id` to be NULL (issue #208).
 *
 * Only the next release's migration that clears dormant per-record rates writes a row with
 * no person behind it (staged in `scripts/next-release/0012-clear-dormant-pins.ts`). That
 * clearing can't run in this release: its `rate_pins_cleared` rows would reach the previous
 * release, still serving while this one builds, whose activity feed can't read them.
 *
 * Relaxing a constraint works against both releases: nothing writes NULL yet.
 * Idempotent: dropping NOT NULL twice is a no-op.
 */
import type { MigrationSql } from "../scripts/migrate";

export default async function up(sql: MigrationSql) {
  const [{ exists }] = await sql`
    SELECT to_regclass('public.record_audit_log') IS NOT NULL AS exists`;
  if (!exists) return;
  await sql`ALTER TABLE record_audit_log ALTER COLUMN actor_id DROP NOT NULL`;
}
