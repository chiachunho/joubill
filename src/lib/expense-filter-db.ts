/**
 * The record list's filters in SQL (see `expense-filter.ts` for the rules). Kept apart from
 * the pure module, which the page imports, because this one needs the database.
 */

import {
  and,
  count,
  countDistinct,
  eq,
  gte,
  inArray,
  lte,
  ne,
  type SQL,
  sql,
  sum,
} from "drizzle-orm";

import { db } from "@/db";
import { expensePayers, expenses, expenseSplits, groups } from "@/db/schema";
import type { ExpenseFacetsResponse, ExpenseListSummary, ExpenseSum } from "@/lib/api-types";
import { todayIn } from "@/lib/day";
import {
  dateFilterRange,
  type ExpenseListQuery,
  type FilterDimension,
  RECORD_TYPES,
} from "@/lib/expense-filter";
import { loadGroupRateContext, resolveRate } from "@/lib/fx";
import { ledgerOf } from "@/lib/ledger";
import { n } from "@/lib/money";

/** `archiveId` picks one archive (封存, issue #210); absent = the group's current ledger. */
export type FilterContext = {
  groupId: number;
  userId: number;
  today: string;
  archiveId?: number | null;
};

/** The group's today, for 本月 / 上個月, and its settlement currency, for the totals. */
export async function loadFilterGroup(
  groupId: number,
): Promise<{ today: string; settlementCurrency: string }> {
  const [g] = await db
    .select({ timeZone: groups.timezone, settlementCurrency: groups.settlementCurrency })
    .from(groups)
    .where(eq(groups.id, groupId));
  return { today: todayIn(g.timeZone), settlementCurrency: g.settlementCurrency };
}

// A payer or split row of 0 is someone who neither paid nor owes; `isRelatedToUser` has
// always read it that way, and the filters follow.
const paidBy = (userIds: number[]) =>
  sql`exists (select 1 from ${expensePayers} where ${expensePayers.expenseId} = ${expenses.id} and ${inArray(expensePayers.payerId, userIds)} and ${expensePayers.amount} <> 0)`;
const sharedBy = (userIds: number[]) =>
  sql`exists (select 1 from ${expenseSplits} where ${expenseSplits.expenseId} = ${expenses.id} and ${inArray(expenseSplits.debtorId, userIds)} and ${expenseSplits.amount} <> 0)`;

/**
 * The WHERE conditions for a list query, the group included. `omit` leaves one dimension
 * out, for its facet counts ("how many would there be if only this option were picked").
 */
export function filterConditions(
  q: ExpenseListQuery,
  ctx: FilterContext,
  omit?: FilterDimension,
): SQL[] {
  const f = q.filter;
  const out: SQL[] = [ledgerOf(ctx.groupId, ctx.archiveId)];
  if (f.date && omit !== "date") {
    const { from, to } = dateFilterRange(f.date, ctx.today);
    if (from) out.push(gte(expenses.spentAt, from));
    if (to) out.push(lte(expenses.spentAt, to));
  }
  if (f.payers.length && omit !== "payer") out.push(paidBy(f.payers));
  if (f.sharers.length && omit !== "sharer") out.push(sharedBy(f.sharers));
  if (f.currencies.length && omit !== "currency") {
    out.push(inArray(expenses.currency, f.currencies));
  }
  if (f.types.length && omit !== "type") out.push(inArray(expenses.type, f.types));
  if (f.note && omit !== "note") {
    out.push(f.note === "yes" ? sql`${expenses.note} is not null` : sql`${expenses.note} is null`);
  }
  if (q.involvesMe) {
    out.push(sql`(${paidBy([ctx.userId])} or ${sharedBy([ctx.userId])})`);
  }
  return out;
}

async function countWhere(conds: SQL[]): Promise<number> {
  const [row] = await db
    .select({ value: count() })
    .from(expenses)
    .where(and(...conds));
  return row?.value ?? 0;
}

function toRecord(rows: { key: string | number; value: number }[]): Record<string, number> {
  return Object.fromEntries(rows.map((r) => [String(r.key), r.value]));
}

/**
 * The number beside each option in the filter panel: for one option, how many records
 * there would be with that option alone picked in its dimension and every other dimension
 * as it is. Plus `matched` for the panel's 顯示 N 筆 and the group's currencies in use,
 * which decide whether 幣別 is offered at all.
 */
export async function loadExpenseFacets(
  q: ExpenseListQuery,
  ctx: FilterContext,
): Promise<ExpenseFacetsResponse> {
  const without = (d: FilterDimension) => and(...filterConditions(q, ctx, d));
  const thisMonth = dateFilterRange({ kind: "preset", preset: "this_month" }, ctx.today);
  const lastMonth = dateFilterRange({ kind: "preset", preset: "last_month" }, ctx.today);
  const between = (r: { from: string | null; to: string | null }) =>
    sql<number>`count(*) filter (where ${expenses.spentAt} between ${r.from} and ${r.to})::int`;

  const [matched, used, dateRow, payers, sharers, currencies, types, noteRow] = await Promise.all([
    countWhere(filterConditions(q, ctx)),
    db
      .selectDistinct({ currency: expenses.currency })
      .from(expenses)
      .where(ledgerOf(ctx.groupId, ctx.archiveId)),
    db
      .select({
        all: sql<number>`count(*)::int`,
        thisMonth: between(thisMonth),
        lastMonth: between(lastMonth),
      })
      .from(expenses)
      .where(without("date")),
    // Records, not rows: split rows have no unique key, so one person can hold two.
    db
      .select({ key: expensePayers.payerId, value: countDistinct(expenses.id) })
      .from(expensePayers)
      .innerJoin(expenses, eq(expenses.id, expensePayers.expenseId))
      .where(and(without("payer"), ne(expensePayers.amount, "0")))
      .groupBy(expensePayers.payerId),
    db
      .select({ key: expenseSplits.debtorId, value: countDistinct(expenses.id) })
      .from(expenseSplits)
      .innerJoin(expenses, eq(expenses.id, expenseSplits.expenseId))
      .where(and(without("sharer"), ne(expenseSplits.amount, "0")))
      .groupBy(expenseSplits.debtorId),
    db
      .select({ key: expenses.currency, value: count() })
      .from(expenses)
      .where(without("currency"))
      .groupBy(expenses.currency),
    db
      .select({ key: expenses.type, value: count() })
      .from(expenses)
      .where(without("type"))
      .groupBy(expenses.type),
    db
      .select({
        all: sql<number>`count(*)::int`,
        yes: sql<number>`count(*) filter (where ${expenses.note} is not null)::int`,
      })
      .from(expenses)
      .where(without("note")),
  ]);

  const typeCounts = toRecord(types);
  return {
    matched,
    currenciesUsed: used.map((u) => u.currency).sort(),
    date: {
      all: dateRow[0]?.all ?? 0,
      this_month: dateRow[0]?.thisMonth ?? 0,
      last_month: dateRow[0]?.lastMonth ?? 0,
    },
    payer: toRecord(payers),
    sharer: toRecord(sharers),
    currency: toRecord(currencies),
    type: Object.fromEntries(RECORD_TYPES.map((t) => [t, typeCounts[t] ?? 0])),
    note: {
      all: noteRow[0]?.all ?? 0,
      yes: noteRow[0]?.yes ?? 0,
      no: (noteRow[0]?.all ?? 0) - (noteRow[0]?.yes ?? 0),
    },
  };
}

type SumAcc = { converted: number; byCurrency: Map<string, number> };

function finishSum(acc: SumAcc | null, settlementCurrency: string): ExpenseSum | null {
  if (!acc) return null;
  const byCurrency = [...acc.byCurrency.entries()]
    .map(([currency, amount]) => ({ currency, amount: Math.round(amount * 100) / 100 }))
    // The settlement currency first, as `byCurrency` reads elsewhere, then by code.
    .sort((a, b) =>
      a.currency === settlementCurrency
        ? -1
        : b.currency === settlementCurrency
          ? 1
          : a.currency.localeCompare(b.currency),
    );
  return { converted: Math.round(acc.converted * 100) / 100, byCurrency };
}

/**
 * The line under a filtered list: how many records match and what they add up to. Each
 * kind is summed apart (支出、退稅、還款 are different things, and netting them hides
 * what matched), plus the viewer's net, the sum of what 淨額 shows on each row. Converted
 * the same way as the balance (`resolveRate`), so a filter for every record of one
 * currency agrees with what the balance makes of them.
 */
export async function loadExpenseSummary(
  q: ExpenseListQuery,
  ctx: FilterContext,
  settlementCurrency: string,
): Promise<ExpenseListSummary> {
  const where = and(...filterConditions(q, ctx));
  // The viewer's legs, joined rather than as correlated subqueries in the select list:
  // Drizzle writes a single-table select's columns unqualified, so a subquery there
  // would compare the inner table's own columns and quietly sum nothing.
  const [rows, paidRows, owedRows, rateCtx] = await Promise.all([
    db
      .select({
        id: expenses.id,
        type: expenses.type,
        amount: expenses.amount,
        currency: expenses.currency,
        fxRate: expenses.fxRate,
        fxQuote: expenses.fxQuote,
        archivedRate: expenses.archivedRate,
        spentAt: expenses.spentAt,
      })
      .from(expenses)
      .where(where),
    db
      .select({ id: expensePayers.expenseId, amount: sum(expensePayers.amount) })
      .from(expensePayers)
      .innerJoin(expenses, eq(expenses.id, expensePayers.expenseId))
      .where(and(where, eq(expensePayers.payerId, ctx.userId)))
      .groupBy(expensePayers.expenseId),
    db
      .select({ id: expenseSplits.expenseId, amount: sum(expenseSplits.amount) })
      .from(expenseSplits)
      .innerJoin(expenses, eq(expenses.id, expenseSplits.expenseId))
      .where(and(where, eq(expenseSplits.debtorId, ctx.userId)))
      .groupBy(expenseSplits.expenseId),
    loadGroupRateContext(ctx.groupId),
  ]);
  const mine = new Map<number, number>();
  for (const r of paidRows) mine.set(r.id, (mine.get(r.id) ?? 0) + n(r.amount ?? "0"));
  for (const r of owedRows) mine.set(r.id, (mine.get(r.id) ?? 0) - n(r.amount ?? "0"));

  const rates = new Map<string, Promise<number>>();
  const rateOf = (r: (typeof rows)[number]) => {
    const key = `${r.currency}|${r.spentAt}|${r.fxRate ?? ""}|${r.fxQuote ?? ""}|${r.archivedRate ?? ""}`;
    let rate = rates.get(key);
    if (!rate) {
      rate = resolveRate(r, settlementCurrency, r.spentAt, rateCtx);
      rates.set(key, rate);
    }
    return rate;
  };

  const empty = {
    matched: rows.length,
    currency: settlementCurrency,
    expenses: null,
    refunds: null,
    settlements: null,
    net: null,
  };
  let rateOfRow: number[];
  try {
    rateOfRow = await Promise.all(rows.map(rateOf));
  } catch (err) {
    // A rate that can't be fetched costs the totals, not the count: the line still says
    // how many records matched.
    console.error("[expenses] summary rates", err);
    return empty;
  }

  const byKind: Record<string, SumAcc | null> = { expense: null, refund: null, settlement: null };
  const net: SumAcc = { converted: 0, byCurrency: new Map() };
  const add = (acc: SumAcc, currency: string, amount: number, rate: number) => {
    acc.converted += amount * rate;
    acc.byCurrency.set(currency, (acc.byCurrency.get(currency) ?? 0) + amount);
  };
  for (const [i, r] of rows.entries()) {
    add(
      (byKind[r.type] ??= { converted: 0, byCurrency: new Map() }),
      r.currency,
      n(r.amount),
      rateOfRow[i],
    );
    const m = mine.get(r.id) ?? 0;
    if (m !== 0) add(net, r.currency, m, rateOfRow[i]);
  }

  return {
    ...empty,
    expenses: finishSum(byKind.expense, settlementCurrency),
    refunds: finishSum(byKind.refund, settlementCurrency),
    settlements: finishSum(byKind.settlement, settlementCurrency),
    net: finishSum(net, settlementCurrency),
  };
}
