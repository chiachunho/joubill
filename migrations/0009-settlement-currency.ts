/**
 * groups.default_currency → groups.settlement_currency (issue #201: 預設貨幣 is now 結算貨幣).
 *
 * Runs in the build while the previous release is still live, so it only adds and
 * backfills: `default_currency` stays (schema.ts declares it as `defaultCurrencyLegacy`,
 * deprecated) until the next release drops it together with the trigger. Idempotent.
 *
 * The previous release keeps reading and writing `default_currency` until the new one is
 * promoted, and the new release writes only `settlement_currency`.
 * `groups_sync_settlement_currency` keeps the two equal in both directions, so a group created
 * or switched to another currency during the deploy keeps it on both sides.
 *
 * On INSERT neither side can tell which column the writer named, since each release leaves
 * the other column at its default 'TWD'. The two only differ when one of them was given a
 * currency other than that default, so the one that isn't 'TWD' is the one that was meant.
 */
import type { MigrationSql } from "../scripts/migrate";

export default async function up(sql: MigrationSql) {
  // A brand-new database has no tables yet: db:push creates them in their final shape.
  const [{ exists }] = await sql`SELECT to_regclass('public.groups') IS NOT NULL AS exists`;
  if (!exists) return;

  // db:push (which would add it) runs afterwards, and the trigger and the backfill read it.
  await sql`ALTER TABLE groups ADD COLUMN IF NOT EXISTS settlement_currency varchar(3) NOT NULL DEFAULT 'TWD'`;

  await sql`
    CREATE OR REPLACE FUNCTION groups_sync_settlement_currency() RETURNS trigger AS $$
    BEGIN
      IF TG_OP = 'INSERT' THEN
        IF NEW.settlement_currency IS DISTINCT FROM NEW.default_currency THEN
          IF NEW.settlement_currency = 'TWD' THEN
            -- previous release: it named only default_currency
            NEW.settlement_currency := NEW.default_currency;
          ELSE
            NEW.default_currency := NEW.settlement_currency;
          END IF;
        END IF;
      ELSIF NEW.settlement_currency IS DISTINCT FROM OLD.settlement_currency THEN
        NEW.default_currency := NEW.settlement_currency;
      ELSIF NEW.default_currency IS DISTINCT FROM OLD.default_currency THEN
        -- previous release edited only default_currency
        NEW.settlement_currency := NEW.default_currency;
      END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql
  `;
  await sql`DROP TRIGGER IF EXISTS groups_sync_settlement_currency ON groups`;
  await sql`
    CREATE TRIGGER groups_sync_settlement_currency BEFORE INSERT OR UPDATE ON groups
    FOR EACH ROW EXECUTE FUNCTION groups_sync_settlement_currency()
  `;

  // After the trigger exists, so no row can slip between the two. The backfill writes
  // settlement_currency, which the trigger copies back onto default_currency unchanged.
  const filled = await sql`
    UPDATE groups
    SET    settlement_currency = default_currency
    WHERE  settlement_currency IS DISTINCT FROM default_currency
    RETURNING id
  `;
  console.log(`[0009-settlement-currency] backfilled ${filled.length} group row(s).`);
}
