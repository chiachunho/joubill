import { eq } from "drizzle-orm";

import { db } from "@/db";
import { expensePayers, expenses, expenseSplits } from "@/db/schema";
import { currentLedger } from "@/lib/ledger";

import { type GroupRateContext, loadGroupRateContext, resolveRate } from "./fx";
import { n } from "./money";
import { type BalanceLeg, foldBalances, type GroupBalance } from "./settlement-mode";

export type { NetBalance, Transfer } from "./settlement-core";
export { minimizeTransfers } from "./settlement-core";
export type { CurrencyAmount, GroupBalance } from "./settlement-mode";

/**
 * Compute net balances for every user in the group, normalised to `quoteCurrency`.
 *
 *   net(user) = sum(paid) - sum(owed)
 *
 * Repayments are stored as `type='settlement'` expenses (sole payer = sender,
 * sole debtor = receiver), so they flow through the same payer/split legs below
 * and need no separate handling.
 *
 * Each leg is multiplied by the FX rate from its own currency to `quoteCurrency`,
 * using the FX rate as of `spent_date` (so historical expenses don't silently
 * rewrite history when rates move). Rate priority per leg:
 * pinned per-expense rate > group custom rate > cached market rate; under 保留各幣別
 * the pin is skipped (`resolveRate`).
 *
 * Each balance also carries `byCurrency`, the same legs summed in their own currency.
 *
 * `opts.rateCtx` replaces the group's stored rate context: the settings preview passes a
 * draft mode and draft rates through here, so the preview and the real balance are the same
 * computation and can't disagree.
 */
export async function computeGroupBalances(
  groupId: number,
  quoteCurrency: string,
  opts: { rateCtx?: GroupRateContext } = {},
): Promise<GroupBalance[]> {
  const rateCtx = opts.rateCtx ?? (await loadGroupRateContext(groupId));
  const legs: BalanceLeg[] = [];

  const paidRows = await db
    .select({
      payerId: expensePayers.payerId,
      amount: expensePayers.amount,
      currency: expenses.currency,
      spentAt: expenses.spentAt,
      fxRate: expenses.fxRate,
      fxQuote: expenses.fxQuote,
    })
    .from(expensePayers)
    .innerJoin(expenses, eq(expenses.id, expensePayers.expenseId))
    .where(currentLedger(groupId));
  for (const r of paidRows) {
    const rate = await resolveRate(r, quoteCurrency, r.spentAt, rateCtx);
    legs.push({ userId: r.payerId, currency: r.currency, amount: n(r.amount), rate });
  }

  const owedRows = await db
    .select({
      debtorId: expenseSplits.debtorId,
      amount: expenseSplits.amount,
      currency: expenses.currency,
      spentAt: expenses.spentAt,
      fxRate: expenses.fxRate,
      fxQuote: expenses.fxQuote,
    })
    .from(expenseSplits)
    .innerJoin(expenses, eq(expenses.id, expenseSplits.expenseId))
    .where(currentLedger(groupId));
  for (const r of owedRows) {
    const rate = await resolveRate(r, quoteCurrency, r.spentAt, rateCtx);
    legs.push({ userId: r.debtorId, currency: r.currency, amount: -n(r.amount), rate });
  }

  return foldBalances(legs, quoteCurrency);
}
