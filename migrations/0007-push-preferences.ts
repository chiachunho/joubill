/**
 * Push preferences (個人設定 → 通知): which kinds of change to be pushed about, and whether a
 * group with a Telegram chat pushes by default.
 *
 * `users.push_*` are plain additive columns (`db:push` would add them too; they are here so the
 * backfill below can rely on the order). `group_members.push_follows_default` is TRUE for a new
 * membership: it takes `users.push_telegram_default` into account until the member chooses
 * for themselves. Every row that exists now was pushed under the old rules, so it is set FALSE:
 * nobody's groups change under them the day this ships.
 *
 * Idempotent, and safe against the previous release still serving: the column is added with
 * DEFAULT false (every existing row gets FALSE), and only then does the default become TRUE for
 * rows inserted from now on. A rerun finds the column and changes nothing.
 */
import type { MigrationSql } from "../scripts/migrate";

export default async function up(sql: MigrationSql) {
  // A brand-new database has no tables yet: db:push creates them in their final shape.
  const [{ exists }] = await sql`SELECT to_regclass('public.group_members') IS NOT NULL AS exists`;
  if (!exists) return;

  await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS push_on_shared boolean NOT NULL DEFAULT true`;
  await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS push_on_repayment boolean NOT NULL DEFAULT true`;
  await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS push_on_mine_changed boolean NOT NULL DEFAULT true`;
  await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS push_on_shared_changed boolean NOT NULL DEFAULT true`;
  await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS push_telegram_default boolean NOT NULL DEFAULT false`;
  await sql`ALTER TABLE group_members ADD COLUMN IF NOT EXISTS push_follows_default boolean NOT NULL DEFAULT false`;
  await sql`ALTER TABLE group_members ALTER COLUMN push_follows_default SET DEFAULT true`;
}
