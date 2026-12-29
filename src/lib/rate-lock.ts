import { and, type AnyColumn, eq, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";

import { db } from "@/db";
import { deletedRecords, expenses, groups } from "@/db/schema";
import { ConflictError } from "@/lib/auth/errors";
import { currentLedger } from "@/lib/ledger";

import { getRate, type GroupRateContext } from "./fx";
import type { SettlementMode } from "./settlement-mode";

export { affectedCurrencyFor } from "./fx-shared";

type DbTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * SQL condition for "this record has no pin that applies against `quote`":
 * no pin at all, or a dormant pin stamped for a different quote currency.
 * Single source of truth for both the lock queries and the affected-record
 * counts in the rates API — keep them counting the same set.
 */
export function noApplicablePin(cols: { fxRate: AnyColumn; fxQuote: AnyColumn }, quote: string) {
  return or(isNull(cols.fxRate), isNull(cols.fxQuote), ne(cols.fxQuote, quote));
}

/** The deleted records in `currency` whose own rate for `quote` is, or isn't, there (`target`). */
function deletedIn(groupId: number, currency: string, quote: string, target: LockTarget) {
  const expense = sql`${deletedRecords.data}->'expense'`;
  const pinned = sql`(${expense}->>'fxQuote' = ${quote} AND ${expense}->>'fxRate' IS NOT NULL)`;
  return and(
    eq(deletedRecords.groupId, groupId),
    sql`${expense}->>'currency' = ${currency}`,
    target === "pinned" ? pinned : sql`${pinned} IS NOT TRUE`,
  );
}

/** `deleted_records.data` with this rate of its own, or none. */
function withPin(pin: { fxRate: string | null; fxQuote: string | null }) {
  return sql`jsonb_set(${deletedRecords.data}, '{expense}', (${deletedRecords.data}->'expense') || ${JSON.stringify(pin)}::jsonb)`;
}

type IdsByRate = Array<{ ids: number[]; rate: string }>;

/**
 * Which records a lock pins: `unpinned`, those with no rate of their own for the quote (a rate
 * lock); `pinned`, those with one, whose rate is overwritten (a switch from 保留各幣別 back to
 * 合併換算 that keeps them at the rate they use there, issue #208).
 */
export type LockTarget = "unpinned" | "pinned";

export type RateLockPlan = {
  /** The currency whose records are being pinned. */
  base: string;
  /** Omitted = `unpinned`. */
  target?: LockTarget;
  quote: string;
  expenseUpdates: IdsByRate;
  settlementUpdates: IdsByRate;
  /**
   * Deleted records, which get the same rate as their neighbours so that restoring one brings
   * the balance back to what it was. Written, but neither counted nor logged: nobody sees them.
   */
  deletedUpdates?: IdsByRate;
  lockedExpenses: number;
  lockedSettlements: number;
};

/** Every record id a plan will rewrite, split by kind — for the audit log. */
export function lockedIds(plan: RateLockPlan): {
  expenseIds: number[];
  settlementIds: number[];
} {
  return {
    expenseIds: plan.expenseUpdates.flatMap((u) => u.ids),
    settlementIds: plan.settlementUpdates.flatMap((u) => u.ids),
  };
}

/**
 * Resolve the pins needed to freeze every record (expense + settlement) in
 * `currency` at its CURRENT effective rate against `quote` — the group rate
 * from `rateCtx.overrides` or the per-day market rate. Records with an applicable pin
 * are left alone; dormant pins get overwritten. Deleted records that can be restored are
 * planned the same way. Run this BEFORE changing or
 * deleting the group rate (network/cache lookups happen here, not inside the
 * write transaction). Throws when a market rate can't be resolved.
 */
export async function planRateLock(
  groupId: number,
  currency: string,
  quote: string,
  rateCtx: GroupRateContext,
  target: LockTarget = "unpinned",
): Promise<RateLockPlan> {
  const which =
    target === "unpinned"
      ? noApplicablePin(expenses, quote)
      : and(eq(expenses.fxQuote, quote), isNotNull(expenses.fxRate));
  // Both real expenses and repayments live in `expenses`; `type` tells them
  // apart so the rates UI can keep reporting the two counts separately.
  const [expenseRows, settlementRows, deletedRows] = await Promise.all([
    db
      .select({ id: expenses.id, at: expenses.spentAt })
      .from(expenses)
      .where(
        and(
          currentLedger(groupId),
          // Refunds are converted like the expenses they came back on.
          inArray(expenses.type, ["expense", "refund"]),
          eq(expenses.currency, currency),
          which,
        ),
      ),
    db
      .select({ id: expenses.id, at: expenses.spentAt })
      .from(expenses)
      .where(
        and(
          currentLedger(groupId),
          eq(expenses.type, "settlement"),
          eq(expenses.currency, currency),
          which,
        ),
      ),
    db
      .select({
        id: deletedRecords.recordId,
        at: sql<string>`${deletedRecords.data}->'expense'->>'spentAt'`,
      })
      .from(deletedRecords)
      .where(deletedIn(groupId, currency, quote, target)),
  ]);

  const rateByDay = new Map<string, number>();
  async function rateFor(day: string): Promise<number> {
    let r = rateByDay.get(day);
    if (r === undefined) {
      r = await getRate(currency, quote, day, rateCtx);
      rateByDay.set(day, r);
    }
    return r;
  }

  async function groupByRate(rows: Array<{ id: number; at: string }>): Promise<IdsByRate> {
    const idsByRate = new Map<string, number[]>();
    for (const row of rows) {
      const key = String(await rateFor(row.at));
      const ids = idsByRate.get(key) ?? [];
      ids.push(row.id);
      idsByRate.set(key, ids);
    }
    return Array.from(idsByRate.entries()).map(([rate, ids]) => ({ ids, rate }));
  }

  return {
    base: currency,
    target,
    quote,
    expenseUpdates: await groupByRate(expenseRows),
    settlementUpdates: await groupByRate(settlementRows),
    deletedUpdates: await groupByRate(deletedRows),
    lockedExpenses: expenseRows.length,
    lockedSettlements: settlementRows.length,
  };
}

/** A record as it is inside the write transaction, read back to re-check the plan against it. */
export type LockCandidate = {
  id: number;
  currency: string;
  fxRate: string | null;
  fxQuote: string | null;
};

/**
 * Whether a plan still fits the group it was made for. The plan is made outside the write
 * transaction (it fetches market rates), so the settlement currency or 結算方式 may have changed
 * meanwhile: a pin written for the old quote would be dormant the moment it lands, and under
 * 保留各幣別 there is nothing to lock.
 */
export function planFitsGroup(
  plan: Pick<RateLockPlan, "quote">,
  group: { settlementCurrency: string; settlementMode: SettlementMode },
): boolean {
  return group.settlementMode === "merged" && group.settlementCurrency === plan.quote;
}

/**
 * The plan cut down to the records that still qualify, as they are now: still in the plan's
 * currency (one moved to another currency would get this currency's rate), and still without
 * a pin of their own for the plan's quote (one typed meanwhile is the person's, not the lock's),
 * or, for a `pinned` plan, still with one. Mirrors `noApplicablePin`. A record that is gone simply
 * drops out.
 */
export function prunePlan(plan: RateLockPlan, current: LockCandidate[]): RateLockPlan {
  const hasPin = (r: LockCandidate) =>
    r.fxRate != null && r.fxQuote != null && r.fxQuote === plan.quote;
  const wanted = (plan.target ?? "unpinned") === "pinned";
  const still = new Set(
    current.filter((r) => r.currency === plan.base && hasPin(r) === wanted).map((r) => r.id),
  );
  const prune = (updates: IdsByRate): IdsByRate =>
    updates
      .map((u) => ({ rate: u.rate, ids: u.ids.filter((id) => still.has(id)) }))
      .filter((u) => u.ids.length > 0);
  const expenseUpdates = prune(plan.expenseUpdates);
  const settlementUpdates = prune(plan.settlementUpdates);
  const total = (updates: IdsByRate) => updates.reduce((sum, u) => sum + u.ids.length, 0);
  return {
    ...plan,
    expenseUpdates,
    settlementUpdates,
    lockedExpenses: total(expenseUpdates),
    lockedSettlements: total(settlementUpdates),
  };
}

/**
 * Write the pins from a plan, inside the same transaction as the rate change, and return what
 * was actually written (log and report that, not the plan).
 *
 * The plan was made before the transaction, so this re-checks it under row locks first: the
 * group row (`FOR UPDATE`, the lock `applySettlementChange` takes too) must still be on
 * 合併換算 in the plan's quote, else `ConflictError`; and each record is re-read `FOR UPDATE`
 * and kept only if `prunePlan` still finds it lockable. Without this, a record whose currency
 * was changed between planning and writing got the old currency's rate, and a rate typed
 * meanwhile was overwritten (issue #208).
 */
export async function applyRateLock(
  tx: DbTransaction,
  groupId: number,
  plan: RateLockPlan,
): Promise<RateLockPlan> {
  return (await writeLock(tx, groupId, plan)).written;
}

/**
 * Write a `pinned` plan: overwrite those records' own rates, as `applyRateLock` writes a lock, and
 * return what each one was, so the caller can log it as cleared (`rate_pins_cleared`).
 */
export async function applyPinOverwrite(
  tx: DbTransaction,
  groupId: number,
  plan: RateLockPlan,
): Promise<{ written: RateLockPlan; previous: ClearedPin[] }> {
  const { written, current } = await writeLock(tx, groupId, plan);
  const ids = new Set([...lockedIds(written).expenseIds, ...lockedIds(written).settlementIds]);
  return {
    written,
    previous: current
      .filter((r) => ids.has(r.id))
      .map((r) => ({
        id: r.id,
        type: r.type,
        currency: r.currency,
        rate: Number(r.fxRate),
        quote: r.fxQuote!,
      })),
  };
}

async function writeLock(
  tx: DbTransaction,
  groupId: number,
  plan: RateLockPlan,
): Promise<{ written: RateLockPlan; current: Array<LockCandidate & { type: string }> }> {
  await lockGroupFor(tx, groupId, plan.quote);

  const ids = [...lockedIds(plan).expenseIds, ...lockedIds(plan).settlementIds];
  const current =
    ids.length === 0
      ? []
      : await tx
          .select({
            id: expenses.id,
            type: expenses.type,
            currency: expenses.currency,
            fxRate: expenses.fxRate,
            fxQuote: expenses.fxQuote,
          })
          .from(expenses)
          .where(and(currentLedger(groupId), inArray(expenses.id, ids)))
          .for("update");
  const written = prunePlan(plan, current);

  for (const u of [...written.expenseUpdates, ...written.settlementUpdates]) {
    await tx
      .update(expenses)
      .set({ fxRate: u.rate, fxQuote: written.quote, updatedAt: new Date() })
      .where(and(currentLedger(groupId), inArray(expenses.id, u.ids)));
  }
  for (const u of plan.deletedUpdates ?? []) {
    await tx
      .update(deletedRecords)
      .set({ data: withPin({ fxRate: u.rate, fxQuote: plan.quote }) })
      .where(
        and(
          deletedIn(groupId, plan.base, plan.quote, plan.target ?? "unpinned"),
          inArray(deletedRecords.recordId, u.ids),
        ),
      );
  }
  return { written, current };
}

/**
 * Lock the group row (`FOR UPDATE`, the lock `applySettlementChange` takes too) and check it is
 * still on 合併換算 in `quote`, else `ConflictError`. What a lock or a pin clear decided outside
 * the transaction holds only while that is so.
 */
async function lockGroupFor(tx: DbTransaction, groupId: number, quote: string): Promise<void> {
  const [group] = await tx
    .select({
      settlementCurrency: groups.settlementCurrency,
      settlementMode: groups.settlementMode,
    })
    .from(groups)
    .where(eq(groups.id, groupId))
    .for("update");
  if (!group || !planFitsGroup({ quote }, group)) {
    throw new ConflictError("the group's settings changed while saving; reload and try again");
  }
}

export { EXISTING_CHOICES, type ExistingChoice } from "./rate-draft";

export type ClearedPin = {
  id: number;
  type: string;
  currency: string;
  rate: number;
  quote: string;
};

/**
 * Clear every applicable per-record rate in `currency` (those for `quote`, the settlement
 * currency), inside the rate change's transaction, and return what each one was so the caller
 * can log it. Deleted records lose theirs too, unlogged. Checks the group is still on 合併換算 in `quote` first.
 */
export async function clearPins(
  tx: DbTransaction,
  groupId: number,
  currency: string,
  quote: string,
): Promise<ClearedPin[]> {
  await lockGroupFor(tx, groupId, quote);
  await tx
    .update(deletedRecords)
    .set({ data: withPin({ fxRate: null, fxQuote: null }) })
    .where(deletedIn(groupId, currency, quote, "pinned"));
  const rows = await tx
    .select({
      id: expenses.id,
      type: expenses.type,
      currency: expenses.currency,
      fxRate: expenses.fxRate,
      fxQuote: expenses.fxQuote,
    })
    .from(expenses)
    .where(
      and(
        currentLedger(groupId),
        eq(expenses.currency, currency),
        eq(expenses.fxQuote, quote),
        isNotNull(expenses.fxRate),
      ),
    )
    .for("update");
  if (rows.length === 0) return [];
  await tx
    .update(expenses)
    .set({ fxRate: null, fxQuote: null, updatedAt: new Date() })
    .where(
      and(
        currentLedger(groupId),
        inArray(
          expenses.id,
          rows.map((r) => r.id),
        ),
      ),
    );
  return rows.map((r) => ({
    id: r.id,
    type: r.type,
    currency: r.currency,
    rate: Number(r.fxRate),
    quote: r.fxQuote!,
  }));
}

/** The id lists a cleared-pins log row carries, split like a rate lock's. */
export function clearedIds(cleared: ClearedPin[]): {
  expenseIds: number[];
  settlementIds: number[];
} {
  return {
    expenseIds: cleared.filter((c) => c.type !== "settlement").map((c) => c.id),
    settlementIds: cleared.filter((c) => c.type === "settlement").map((c) => c.id),
  };
}
