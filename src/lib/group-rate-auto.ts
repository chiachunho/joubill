import { and, eq, or } from "drizzle-orm";

import { db } from "@/db";
import { groupExchangeRates, groups } from "@/db/schema";

import { marketRate } from "./fx";
import { logGroupRateCreated, type Actor } from "./record-mutation";
import { currenciesNeedingRate } from "./settlement-mode";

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
 * Returns the rate it created, or null.
 */
export async function ensureGroupRate(
  groupId: number,
  currency: string,
  actor: Actor,
): Promise<{ base: string; quote: string; rate: number } | null> {
  try {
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

    const rate = await marketRate(base, sc, group.timeZone);
    const [inserted] = await db
      .insert(groupExchangeRates)
      .values({ groupId, base, quote: sc, rate: String(rate), createdBy: actor.userId })
      .onConflictDoNothing()
      .returning({ id: groupExchangeRates.id });
    if (!inserted) return null;

    const created = { base, quote: sc, rate };
    await logGroupRateCreated(groupId, actor, created);
    return created;
  } catch (err) {
    console.warn(`[fx] could not create the ${currency} group rate for group ${groupId}:`, err);
    return null;
  }
}
