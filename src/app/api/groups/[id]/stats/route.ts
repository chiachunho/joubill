import { and, eq, gte, lte, min } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";

import { db } from "@/db";
import { expensePayers, expenses, expenseSplits, groups, users } from "@/db/schema";
import { archiveBasics } from "@/lib/archives";
import { assertGroupMember, getAuth } from "@/lib/auth";
import { withAuth } from "@/lib/auth/route";
import { dayInZone, isDay, todayIn } from "@/lib/day";
import { loadGroupRateContext, resolveRate } from "@/lib/fx";
import { ledgerOf } from "@/lib/ledger";
import { n } from "@/lib/money";
import { requireId } from "@/lib/route-params";
import {
  computeNetTrend,
  monthKeysBetween,
  monthKeyToDay,
  type NetLeg,
  recentMonthKeys,
  resolveStatsRange,
  type StatsRangeKey,
} from "@/lib/stats-core";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

/** Hard cap on how many bars the monthly chart renders — "全部" on an old
 *  group still shows only the most recent MAX_MONTHS; the net-trend line and
 *  the ranking block are unaffected and cover the full selected window. */
const MAX_MONTHS = 24;

const querySchema = z.object({
  range: z.enum(["1m", "3m", "6m", "1y", "all", "custom"]).default("6m"),
  // Bare "YYYY-MM-DD" days, inclusive: a record's date has no time and no zone,
  // so a day the viewer picked needs no translation (`customRangeToQuery`).
  from: z.string().refine(isDay).optional(),
  to: z.string().refine(isDay).optional(),
});

export const GET = withAuth(async (req: Request, { params }: Params) => {
  const auth = await getAuth(req);
  const groupId = requireId((await params).id, "group id");
  await assertGroupMember(auth.user.id, groupId);

  const url = new URL(req.url);
  const userIdParam = url.searchParams.get("userId");
  const parsed = querySchema.safeParse({
    range: url.searchParams.get("range") ?? undefined,
    from: url.searchParams.get("from") ?? undefined,
    to: url.searchParams.get("to") ?? undefined,
  });
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid query params" }, { status: 400 });
  }
  const { range, from: customFrom, to: customTo } = parsed.data;
  const selectedUserId = userIdParam != null ? requireId(userIdParam, "userId") : auth.user.id;
  // Already proven a member above when selectedUserId === auth.user.id (the
  // common case: viewing your own stats) — skip the redundant lookup.
  if (selectedUserId !== auth.user.id) {
    await assertGroupMember(selectedUserId, groupId);
  }

  const [group] = await db.select().from(groups).where(eq(groups.id, groupId));
  if (!group) return NextResponse.json({ error: "group not found" }, { status: 404 });

  // `archive=<id>` reads one archive (封存, issue #210): its records at their frozen rates, in
  // the archive's own settlement currency, and the presets count back from its last day rather
  // than today, so 1 個月 means the archive's last month. Without it, the current ledger.
  const rawArchive = url.searchParams.get("archive");
  const archiveId = rawArchive != null ? requireId(rawArchive, "archive id") : null;
  const archive = archiveId != null ? await archiveBasics(groupId, archiveId) : null;
  const quote = archive ? archive.currency : group.settlementCurrency;
  const ledger = ledgerOf(groupId, archiveId);

  const rateCtx = await loadGroupRateContext(groupId);
  let resolved: { from: string | null; to: string; monthsBack?: number };
  try {
    resolved = resolveStatsRange(
      range as StatsRangeKey,
      archive ? archive.toDay : todayIn(rateCtx.timeZone),
      customFrom,
      customTo,
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "invalid range" },
      { status: 400 },
    );
  }
  const resolvedTo = resolved.to;

  // effectiveFrom anchors the net trend (settlement-inclusive — a settlement
  // is a real balance-changing event, so "all" history starts there, not at
  // the first *expense*). earliestExpenseDate is only for bounding the
  // monthly chart/ranking on "all", so a group whose very first record
  // happens to be a settlement doesn't get padded with zero-filled months
  // before any real expense existed.
  let effectiveFrom = resolved.from;
  let earliestExpenseDate: string | null = null;
  if (!effectiveFrom) {
    const [[earliestAny], [earliestExpense]] = await Promise.all([
      db
        .select({ earliest: min(expenses.spentAt) })
        .from(expenses)
        .where(ledger),
      db
        .select({ earliest: min(expenses.spentAt) })
        .from(expenses)
        .where(and(ledger, eq(expenses.type, "expense"))),
    ]);
    effectiveFrom = earliestAny?.earliest ?? dayInZone(group.createdAt, rateCtx.timeZone);
    // A record can be future-dated (no validation prevents it) — if the
    // "earliest" record somehow lands after `to` (=now for "all"), clamp so
    // monthKeysBetween/monthKeys[0] below never see an inverted range.
    if (effectiveFrom > resolvedTo) effectiveFrom = resolvedTo;
    earliestExpenseDate = earliestExpense?.earliest ?? effectiveFrom;
    if (earliestExpenseDate > resolvedTo) earliestExpenseDate = resolvedTo;
  }

  // Per-request memoization: many rows share the same (currency, quote, day),
  // so this both avoids redundant `getRate` DB/API round-trips and lets every
  // loop below resolve its rates in parallel instead of one `await` at a time.
  const rateCache = new Map<string, Promise<number>>();
  function cachedRate(
    record: {
      currency: string;
      fxRate: string | number | null;
      fxQuote: string | null;
      archivedRate?: string | null;
    },
    day: string,
  ): Promise<number> {
    const key = `${record.currency}|${day}|${record.fxRate ?? ""}|${record.fxQuote ?? ""}|${record.archivedRate ?? ""}`;
    let rate = rateCache.get(key);
    if (!rate) {
      rate = resolveRate(record, quote, day, rateCtx);
      rateCache.set(key, rate);
    }
    return rate;
  }

  // Monthly chart / ranking share one window, built differently per range:
  //   - presets (1m/3m/6m/1y): the last `monthsBack` *calendar* months ending
  //     at `to`'s month — always exactly N, matching the help doc's "選 6
  //     個月會看到 6 根長條". This is deliberately NOT the same window as
  //     the net trend's exact day-count `effectiveFrom`: a bar chart reads
  //     "6 個月" as 6 labeled months, a continuous trend line as 6 months
  //     of days — two reasonable, different interpretations of the words.
  //   - all: from the earliest *expense* (not the settlement-inclusive
  //     effectiveFrom), so idle months before any real expense don't show
  //     up as a run of zero-filled bars.
  //   - custom: the viewer's exact picked window (no "N months" promise).
  // Monthly and the ranking always share this window with each other.
  let allMonthKeys: string[];
  let rangeQueryStart: string;
  if (resolved.monthsBack !== undefined) {
    allMonthKeys = recentMonthKeys(resolvedTo, resolved.monthsBack);
    rangeQueryStart = monthKeyToDay(allMonthKeys[0]);
  } else if (range === "all") {
    allMonthKeys = monthKeysBetween(earliestExpenseDate!, resolvedTo);
    rangeQueryStart = earliestExpenseDate!;
  } else {
    allMonthKeys = monthKeysBetween(effectiveFrom, resolvedTo);
    rangeQueryStart = effectiveFrom;
  }
  const isCapped = allMonthKeys.length > MAX_MONTHS;
  const monthKeys = isCapped ? allMonthKeys.slice(-MAX_MONTHS) : allMonthKeys;
  const monthlyQueryStart = isCapped ? monthKeyToDay(monthKeys[0]) : rangeQueryStart;

  // All five row queries are independent of each other — one Promise.all so
  // a slow connection pays for one round trip, not two sequential ones.
  const [expenseRows, memberSplitRows, payerRowsInRange, netPaidRows, netSplitRows] =
    await Promise.all([
      db
        .select({
          amount: expenses.amount,
          currency: expenses.currency,
          spentAt: expenses.spentAt,
          fxRate: expenses.fxRate,
          fxQuote: expenses.fxQuote,
          archivedRate: expenses.archivedRate,
        })
        .from(expenses)
        .where(
          and(
            ledger,
            eq(expenses.type, "expense"),
            gte(expenses.spentAt, monthlyQueryStart),
            lte(expenses.spentAt, resolvedTo),
          ),
        ),
      db
        .select({
          amount: expenseSplits.amount,
          currency: expenses.currency,
          spentAt: expenses.spentAt,
          fxRate: expenses.fxRate,
          fxQuote: expenses.fxQuote,
          archivedRate: expenses.archivedRate,
        })
        .from(expenseSplits)
        .innerJoin(expenses, eq(expenses.id, expenseSplits.expenseId))
        .where(
          and(
            ledger,
            eq(expenses.type, "expense"),
            eq(expenseSplits.debtorId, selectedUserId),
            gte(expenses.spentAt, monthlyQueryStart),
            lte(expenses.spentAt, resolvedTo),
          ),
        ),
      db
        .select({
          amount: expensePayers.amount,
          currency: expenses.currency,
          spentAt: expenses.spentAt,
          fxRate: expenses.fxRate,
          fxQuote: expenses.fxQuote,
          archivedRate: expenses.archivedRate,
          payerId: expensePayers.payerId,
          payerDisplayName: users.displayName,
          payerFirstName: users.firstName,
          payerLastName: users.lastName,
          payerUsername: users.username,
        })
        .from(expensePayers)
        .innerJoin(expenses, eq(expenses.id, expensePayers.expenseId))
        .innerJoin(users, eq(users.id, expensePayers.payerId))
        .where(
          and(
            ledger,
            eq(expenses.type, "expense"),
            gte(expenses.spentAt, monthlyQueryStart),
            lte(expenses.spentAt, resolvedTo),
          ),
        ),
      // Net trend needs the selected member's full history up to `to` (both
      // expenses and settlements) so the running total is never reset to 0 —
      // resolveStatsRange/computeNetTrend anchor the visible window at `from`.
      db
        .select({
          amount: expensePayers.amount,
          currency: expenses.currency,
          spentAt: expenses.spentAt,
          fxRate: expenses.fxRate,
          fxQuote: expenses.fxQuote,
          archivedRate: expenses.archivedRate,
        })
        .from(expensePayers)
        .innerJoin(expenses, eq(expenses.id, expensePayers.expenseId))
        .where(
          and(ledger, eq(expensePayers.payerId, selectedUserId), lte(expenses.spentAt, resolvedTo)),
        ),
      db
        .select({
          amount: expenseSplits.amount,
          currency: expenses.currency,
          spentAt: expenses.spentAt,
          fxRate: expenses.fxRate,
          fxQuote: expenses.fxQuote,
          archivedRate: expenses.archivedRate,
        })
        .from(expenseSplits)
        .innerJoin(expenses, eq(expenses.id, expenseSplits.expenseId))
        .where(
          and(
            ledger,
            eq(expenseSplits.debtorId, selectedUserId),
            lte(expenses.spentAt, resolvedTo),
          ),
        ),
    ]);

  // Refunds (issue #178) give back part of what was spent: a refund lowers the group's
  // total by its amount and the selected member's share by what they got back (their
  // payer leg). Same window as the expense rows. The ranking stays who fronted money.
  const neg = <T extends { amount: string }>(r: T): T => ({ ...r, amount: String(-n(r.amount)) });
  const refundWindow = and(
    ledger,
    eq(expenses.type, "refund"),
    gte(expenses.spentAt, monthlyQueryStart),
    lte(expenses.spentAt, resolvedTo),
  );
  const [refundRows, memberRefundRows] = await Promise.all([
    db
      .select({
        amount: expenses.amount,
        currency: expenses.currency,
        spentAt: expenses.spentAt,
        fxRate: expenses.fxRate,
        fxQuote: expenses.fxQuote,
        archivedRate: expenses.archivedRate,
      })
      .from(expenses)
      .where(refundWindow),
    db
      .select({
        amount: expensePayers.amount,
        currency: expenses.currency,
        spentAt: expenses.spentAt,
        fxRate: expenses.fxRate,
        fxQuote: expenses.fxQuote,
        archivedRate: expenses.archivedRate,
      })
      .from(expensePayers)
      .innerJoin(expenses, eq(expenses.id, expensePayers.expenseId))
      .where(and(refundWindow, eq(expensePayers.payerId, selectedUserId))),
  ]);
  const spendRows = [...expenseRows, ...refundRows.map(neg)];
  const shareRows = [...memberSplitRows, ...memberRefundRows.map(neg)];

  // Resolve every row's FX rate up front, in parallel (deduped by cachedRate)
  // — then aggregate synchronously below so no two rows racing on the same
  // accumulator can interleave between a read and its write.
  const [expenseRates, memberSplitRates, payerRates, netPaidRates, netSplitRates] =
    await Promise.all([
      Promise.all(spendRows.map((r) => cachedRate(r, r.spentAt))),
      Promise.all(shareRows.map((r) => cachedRate(r, r.spentAt))),
      Promise.all(payerRowsInRange.map((r) => cachedRate(r, r.spentAt))),
      Promise.all(netPaidRows.map((r) => cachedRate(r, r.spentAt))),
      Promise.all(netSplitRows.map((r) => cachedRate(r, r.spentAt))),
    ]);

  // Monthly group total + the selected member's monthly share, zero-filled.
  const monthly = monthKeys.map((month) => ({ month, groupTotal: 0, memberShare: 0 }));
  const monthIndex = new Map(monthly.map((m, idx) => [m.month, idx]));
  spendRows.forEach((r, i) => {
    const idx = monthIndex.get(r.spentAt.slice(0, 7));
    if (idx !== undefined)
      monthly[idx].groupTotal =
        Math.round((monthly[idx].groupTotal + n(r.amount) * expenseRates[i]) * 100) / 100;
  });
  shareRows.forEach((r, i) => {
    const idx = monthIndex.get(r.spentAt.slice(0, 7));
    if (idx !== undefined)
      monthly[idx].memberShare =
        Math.round((monthly[idx].memberShare + n(r.amount) * memberSplitRates[i]) * 100) / 100;
  });

  // Ranking ("誰付得最多"): each member's payer contribution within the range.
  const byPayerMap = new Map<
    number,
    {
      userId: number;
      displayName: string | null;
      firstName: string;
      lastName: string | null;
      username: string | null;
      total: number;
    }
  >();
  payerRowsInRange.forEach((r, i) => {
    const cur = byPayerMap.get(r.payerId) ?? {
      userId: r.payerId,
      displayName: r.payerDisplayName,
      firstName: r.payerFirstName,
      lastName: r.payerLastName,
      username: r.payerUsername,
      total: 0,
    };
    cur.total += n(r.amount) * payerRates[i];
    byPayerMap.set(r.payerId, cur);
  });
  const byPayer = Array.from(byPayerMap.values())
    .map((p) => ({ ...p, total: Math.round(p.total * 100) / 100 }))
    .sort((a, b) => b.total - a.total);

  // Net trend: paid legs positive, split legs negative, both currency-normalised.
  const netLegs: NetLeg[] = [
    ...netPaidRows.map((r, i) => ({ date: r.spentAt, amount: n(r.amount) * netPaidRates[i] })),
    ...netSplitRows.map((r, i) => ({ date: r.spentAt, amount: -n(r.amount) * netSplitRates[i] })),
  ];
  const netTrend = computeNetTrend(netLegs, effectiveFrom, resolvedTo);

  return NextResponse.json({
    currency: quote,
    selectedUserId,
    range: { key: range, from: effectiveFrom, to: resolvedTo },
    monthly,
    netTrend,
    byPayer,
  });
});
