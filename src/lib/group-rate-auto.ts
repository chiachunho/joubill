import { and, eq, or } from "drizzle-orm";

import { db } from "@/db";
import { groupExchangeRates, groups } from "@/db/schema";

import { marketRate } from "./fx";
import { logGroupRateCreated, type Actor } from "./record-mutation";
import { currenciesNeedingRate } from "./settlement-mode";

/**
 * A group rate a write brings in under 保留各幣別: `base` → the settlement currency at today's
 * market rate. `rate` is null when one was needed but none could be created (usually the market
 * rate could not be fetched; after a write, also a failed insert), in which case no rate exists
 * yet (the record converts at each day's market rate until a later write creates it).
 */
export type NewGroupRate = { base: string; quote: string; rate: number | null };

/**
 * Whether a write in `currency` would give the group a new rate: the group is on 保留各幣別,
 * `currency` is foreign, and the group has no rate for it in either direction. Returns the
 * pair and the zone today's market rate is read in, or null when nothing would be created.
 */
async function rateNeeded(
  groupId: number,
  currency: string,
): Promise<{ base: string; quote: string; timeZone: string } | null> {
  const [group] = await db
    .select({
      mode: groups.settlementMode,
      settlementCurrency: groups.settlementCurrency,
      timeZone: groups.timezone,
    })
    .from(groups)
    .where(eq(groups.id, groupId));
  if (!group || group.mode !== "per_currency") return null;
  const sc = group.settlementCurrency;
  const base = currency.toUpperCase();
  if (base === sc) return null;

  const existing = await db
    .select({ id: groupExchangeRates.id })
    .from(groupExchangeRates)
    .where(
      and(
        eq(groupExchangeRates.groupId, groupId),
        or(
          and(eq(groupExchangeRates.base, base), eq(groupExchangeRates.quote, sc)),
          and(eq(groupExchangeRates.base, sc), eq(groupExchangeRates.quote, base)),
        ),
      ),
    )
    .limit(1);
  if (currenciesNeedingRate(group.mode, sc, [base], () => existing.length > 0).length === 0) {
    return null;
  }
  return { base, quote: sc, timeZone: group.timeZone };
}

/**
 * What `ensureGroupRate` would create for a write in `currency`, without writing anything:
 * the MCP write tools' dry runs list it so the agent can tell the user before confirming.
 * A market rate that can't be fetched comes back as `rate: null`. A database error is thrown,
 * not swallowed: a dry run that quietly listed nothing would let the user confirm a write
 * that then creates a rate they were never shown (the tool answers an error and the agent
 * retries the dry run).
 */
export async function plannedGroupRate(
  groupId: number,
  currency: string,
): Promise<NewGroupRate | null> {
  const need = await rateNeeded(groupId, currency);
  if (!need) return null;
  const rate = await marketRate(need.base, need.quote, need.timeZone).catch(() => null);
  return { base: need.base, quote: need.quote, rate };
}

/**
 * 保留各幣別 (issue #201): give a foreign currency its group rate the first time the group
 * uses it, at today's market rate, so every record in it converts at that one rate.
 *
 * Call it after any write that can bring a currency into the group: creating a record, or an
 * edit that changes its currency. That is `src/lib/records/` (expense, settlement, refund) and
 * the bot paths that write `expenses` themselves (`/add`, the ☰ 調整 currency buttons and the
 * ForceReply currency reply). Under 合併換算, for the settlement currency, or when the group
 * already has a rate for it (either direction), it does nothing.
 *
 * Never throws and never fails the write it follows: when the market rate can't be fetched the
 * record is kept, its currency converts at that day's market rate meanwhile (`resolveRate`
 * falls through to it), and the next write in that currency tries again. Two members recording
 * the same new currency at once insert one row: the unique key `(group_id, base, quote)` and
 * `ON CONFLICT DO NOTHING` let only the first one in, and only that one is logged.
 *
 * Returns the rate it created; `rate: null` when one was needed but couldn't be created (the
 * market rate couldn't be fetched, or the insert failed); null when nothing was needed (or
 * another write created it first).
 */
export async function ensureGroupRate(
  groupId: number,
  currency: string,
  actor: Actor,
): Promise<NewGroupRate | null> {
  let need: Awaited<ReturnType<typeof rateNeeded>> = null;
  try {
    need = await rateNeeded(groupId, currency);
    if (!need) return null;

    const rate = await marketRate(need.base, need.quote, need.timeZone);
    const [inserted] = await db
      .insert(groupExchangeRates)
      .values({
        groupId,
        base: need.base,
        quote: need.quote,
        rate: String(rate),
        createdBy: actor.userId,
      })
      .onConflictDoNothing()
      .returning({ id: groupExchangeRates.id });
    if (!inserted) return null;

    const created = { base: need.base, quote: need.quote, rate };
    await logGroupRateCreated(groupId, actor, created);
    return created;
  } catch (err) {
    console.warn(`[fx] could not create the ${currency} group rate for group ${groupId}:`, err);
    return need ? { base: need.base, quote: need.quote, rate: null } : null;
  }
}
